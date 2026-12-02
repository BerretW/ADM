"""Viewport node previews for the official ADM shader profiles (Core 20 registry).

Every preview is a separate node group named ``ADM Preview *`` with its own active Material Output.
The material's own output -> Principled BSDF chain stays untouched and is what the exporter writes as
the portable PBR fallback, so preview nodes never leak into the ``.adm`` file.

Numeric parameters are wired through drivers on ``mat.adm.params[...]``: dragging a value or playing
an animated parameter updates the viewport without rebuilding.  Toggling *Override* or changing a
texture rebuilds the preview (see ``props.py`` update callbacks).

Light-dependent terms that Blender material nodes cannot express exactly (skin wrap diffuse, fur and
fabric tangent lobes) use Principled BSDF approximations; ``APPROXIMATE`` lists those profiles.
"""

import json
import math

import bpy

from ..core import constants as K
from ..core.material_system import (
    MaterialSystemError, resolve_features, resolve_material_payload,
)
from .materials import (
    MATERIAL_CONTROL_MAP_DATA, MATERIAL_CONTROL_MAP_SAMPLER, MATERIAL_MACRO_COLOR_SAMPLER,
    MATERIAL_MACRO_NORMAL_SAMPLER, PREVIEW_PREFIX, UV_NAMES, _from,
    apply_alpha_mode_to_material, material_output, MATERIAL_SYSTEM_DATA,
    normal_map_node, principled_of, slot_texture_node,
)

APPROXIMATE = frozenset({"SKIN", "FUR", "FABRIC"})
PREVIEW_WEAR_AMOUNT = "adm_preview_wear_amount"

# Principled inputs mirrored live from the fallback BSDF when they are plain values.
_DRIVEN_INPUTS = ("Base Color", "Alpha", "Metallic", "Roughness", "Emission Color", "Emission Strength")
_SKIP_PROPS = {
    "rna_type", "name", "label", "location", "location_absolute", "width", "height", "dimensions", "parent",
    "select", "show_options", "show_preview", "hide", "mute", "show_texture", "use_custom_color", "color",
    "is_active_output", "inputs", "outputs", "internal_links", "type", "warning_propagation", "color_tag",
}


class _Graph:
    def __init__(self, mat):
        self.mat = mat
        self.nt = mat.node_tree
        self.a = mat.adm
        self.fallback = principled_of(mat)
        own = material_output(mat)
        self.x0, self.y0 = (own.location.x, own.location.y - 900) if own is not None else (300.0, -900.0)
        self._n = 0
        self._clones = {}
        self.uv_xform = None
        key = self.a.shader_key()
        self.schema = {p["name"]: p for p in K.OFFICIAL_SHADERS.get(key, [])}

    # -- nodes -------------------------------------------------------------------------------------
    def new(self, kind, name, **props):
        n = self.nt.nodes.new(kind)
        n.name = n.label = f"{PREVIEW_PREFIX} {name}"
        col, row = divmod(self._n, 10)
        n.location = (self.x0 - 260 - 220 * col, self.y0 - 190 * row)
        self._n += 1
        for k, v in props.items():
            setattr(n, k, v)
        return n

    def math(self, op, a, b=None, c=None, clamp=False):
        n = self.new("ShaderNodeMath", op.title(), operation=op, use_clamp=clamp)
        for i, v in enumerate((a, b, c)):
            if v is not None:
                self._feed(n.inputs[i], v)
        return n.outputs[0]

    def vmath(self, op, a, b=None, c=None):
        n = self.new("ShaderNodeVectorMath", op.title(), operation=op)
        for i, v in enumerate((a, b, c)):
            if v is not None:
                self._feed(n.inputs[i], v)
        return n.outputs["Value" if op in ("DOT_PRODUCT", "LENGTH", "DISTANCE") else "Vector"]

    def mix(self, kind, a, b, fac):
        n = self.new("ShaderNodeMix", f"Mix {kind.title()}", data_type=kind, clamp_factor=True)
        suffix = {"RGBA": "Color", "FLOAT": "Float", "VECTOR": "Vector"}[kind]
        self._feed(_sock(n, "Factor_Float"), fac)
        self._feed(_sock(n, f"A_{suffix}"), a)
        self._feed(_sock(n, f"B_{suffix}"), b)
        return _out(n, f"Result_{suffix}")

    def _feed(self, socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.nt.links.new(value, socket)
        elif isinstance(value, (tuple, list)):
            cur = list(socket.default_value)
            cur[:len(value)] = value
            socket.default_value = cur
        else:
            socket.default_value = value

    def combine(self, xyz):
        n = self.new("ShaderNodeCombineXYZ", "Combine")
        for i, v in enumerate(xyz):
            self._feed(n.inputs[i], v)
        return n.outputs[0]

    def separate(self, vec):
        n = self.new("ShaderNodeSeparateXYZ", "Separate")
        self._feed(n.inputs[0], vec)
        return n.outputs

    def _driver(self, socket, path, index=-1, id_type="MATERIAL", id_=None, expression=None):
        fc = socket.driver_add("default_value", index) if index >= 0 else socket.driver_add("default_value")
        fc.driver.type = "SCRIPTED" if expression else "AVERAGE"
        var = fc.driver.variables.new()
        var.name = "v"
        var.type = "SINGLE_PROP"
        var.targets[0].id_type = id_type
        var.targets[0].id = id_ if id_ is not None else self.mat
        var.targets[0].data_path = path
        if expression:
            fc.driver.expression = expression
        return fc

    # -- parameters --------------------------------------------------------------------------------
    def _param(self, name):
        v = self.a.params.get(name)
        return v if v is not None and v.use else None

    def comp(self, name, i=0):
        """Value socket for component ``i`` of numeric parameter ``name`` (driven when overridden)."""
        prm = self.schema[name]
        dflt = prm["default"]
        dflt = float(dflt) if prm["type"] == "F32" else float(dflt[i])
        node = self.new("ShaderNodeValue", f"{name}[{i}]" if prm["type"] != "F32" else name)
        node.outputs[0].default_value = dflt
        v = self._param(name)
        if v is not None:
            path = f'adm.params["{name}"].value_f' if prm["type"] == "F32" else f'adm.params["{name}"].value_vec[{i}]'
            self._driver(node.outputs[0], path)
        return node.outputs[0]

    def num(self, name):
        return self.comp(name)

    def boolean(self, name):
        prm = self.schema[name]
        value = self._param(name)
        return bool(value.value_bool) if value is not None else bool(prm["default"])

    def enum(self, name):
        prm = self.schema[name]
        value = self._param(name)
        return value.value_enum if value is not None else prm["default"]

    def layer_channel(self, prefix, vector):
        tex = self.tex(f"{prefix}_texture", vector=vector)
        if tex is None:
            return None
        prm = self.schema[f"{prefix}_channel"]
        channel = self._param(f"{prefix}_channel")
        index = int(channel.value_f + 0.5) if channel is not None else int(prm["default"])
        if index == 3:
            sample = tex.outputs["Alpha"]
        else:
            separate = self.new("ShaderNodeSeparateColor", f"{prefix} Channel")
            self.link(tex.outputs["Color"], separate.inputs[0])
            sample = separate.outputs[("Red", "Green", "Blue")[index]]
        if self.boolean(f"{prefix}_invert"):
            return self.math("SUBTRACT", 1.0, sample)
        return sample

    def vec(self, name):
        n = K.SHADER_NUMERIC_DIMS[self.schema[name]["type"]]
        return self.combine([self.comp(name, i) for i in range(min(n, 3))])

    def tex(self, name, vector=None, scaled=False):
        """Image Texture node for TEXTURE parameter ``name`` or None when unset/not overridden."""
        v = self._param(name)
        if v is None or v.image is None:
            return None
        n = self.new("ShaderNodeTexImage", name)
        n.image = v.image
        uv = vector if vector is not None else self.uv(v.tex_coord)
        if scaled and self.uv_xform is not None:
            uv = self.uv_xform(uv)
        self.nt.links.new(uv, n.inputs["Vector"])
        return n

    def red(self, tex_node):
        sep = self.new("ShaderNodeSeparateColor", "Red")
        self.nt.links.new(tex_node.outputs["Color"], sep.inputs[0])
        return sep.outputs["Red"]

    def scalar_map_factor(self, name, scale=None, vector=None):
        factor = self.num(name)
        tex_name = f"{name}_texture"
        param = self._param(tex_name)
        if param is None or param.image is None:
            return factor
        uv = vector
        if uv is None and scale is not None:
            uv = self.vmath("SCALE", self.uv(param.tex_coord))
            self.link(scale, uv.node.inputs["Scale"])
        tex = self.tex(tex_name, vector=uv)
        channel = self._param(f"{name}_channel")
        index = max(0, min(3, int(channel.value_f + 0.5))) if channel else 0
        if index == 3:
            sample = tex.outputs["Alpha"]
        else:
            separate = self.new("ShaderNodeSeparateColor", f"{tex_name} Channel")
            self.link(tex.outputs["Color"], separate.inputs[0])
            sample = separate.outputs[index]
        invert = self._param(f"{name}_invert")
        if invert is not None and invert.value_bool:
            sample = self.math("SUBTRACT", 1.0, sample)
        return self.math("MULTIPLY", factor, sample)

    def uv(self, tex_coord=0):
        if tex_coord:
            n = self.new("ShaderNodeUVMap", f"UV{tex_coord}",
                         uv_map=self.uv_map_name(tex_coord))
            return n.outputs["UV"]
        return self.new("ShaderNodeTexCoord", "UV").outputs["UV"]

    def uv_map_name(self, tex_coord=0):
        obj = bpy.context.object
        if obj is None or obj.type != "MESH" or not any(
                slot.material == self.mat for slot in obj.material_slots):
            obj = next((candidate for candidate in bpy.data.objects
                        if candidate.type == "MESH" and any(
                            slot.material == self.mat for slot in candidate.material_slots)), None)
        if obj is not None and len(obj.data.uv_layers) > tex_coord:
            return obj.data.uv_layers[tex_coord].name
        if tex_coord < len(UV_NAMES):
            return UV_NAMES[tex_coord]
        return f"UVMap_{tex_coord}"

    def scale_uv(self, factor_socket):
        self.uv_xform = lambda uv: self.vmath("MULTIPLY", uv, factor_socket)

    # -- fallback BSDF mirroring ------------------------------------------------------------------
    def clone(self, socket):
        """Clone the subgraph feeding ``socket`` (fallback side) and return the cloned output socket."""
        s = _from(socket)
        if s is None:
            return None
        node = self._clone_node(s.node)
        return next(o for o in node.outputs if o.identifier == s.identifier)

    def _clone_node(self, src):
        if src.name in self._clones:
            return self._clones[src.name]
        dst = self.new(src.bl_idname, f"Clone {src.name}")
        self._clones[src.name] = dst
        for p in src.bl_rna.properties:
            if p.identifier in _SKIP_PROPS or p.is_readonly or p.identifier.startswith("bl_"):
                continue
            try:
                setattr(dst, p.identifier, getattr(src, p.identifier))
            except (AttributeError, TypeError, ValueError, RuntimeError):
                pass
        for si, di in zip(src.inputs, dst.inputs):
            if hasattr(si, "default_value"):
                try:
                    di.default_value = si.default_value
                except (AttributeError, TypeError, ValueError):
                    pass
            up = self.clone(si)
            if src.type == "TEX_IMAGE" and si.identifier == "Vector":
                up = up if up is not None else self.uv(0)
                if self.uv_xform is not None:
                    up = self.uv_xform(up)
            if up is not None:
                self.nt.links.new(up, di)
        return dst

    def source(self, input_name):
        """Preview socket equivalent to the fallback BSDF input (cloned chain or driven constant)."""
        fb = self.fallback
        if fb is None:
            return None
        inp = fb.inputs[input_name]
        up = self.clone(inp)
        if up is not None or input_name == "Normal":
            return up
        path = f'node_tree.nodes["{fb.name}"].inputs["{input_name}"].default_value'
        if inp.type == "RGBA":
            n = self.new("ShaderNodeRGB", input_name)
            n.outputs[0].default_value = tuple(inp.default_value)
            for i in range(3):
                self._driver(n.outputs[0], f"{path}[{i}]", index=i)
        else:
            n = self.new("ShaderNodeValue", input_name)
            n.outputs[0].default_value = float(inp.default_value)
            self._driver(n.outputs[0], path)
        return n.outputs[0]

    def bsdf(self):
        """Preview Principled BSDF mirroring every fallback input; returns the node."""
        b = self.new("ShaderNodeBsdfPrincipled", "BSDF")
        b.location = (self.x0 - 300, self.y0)
        fb = self.fallback
        if fb is None:
            return b
        for attr in ("distribution", "subsurface_method"):
            setattr(b, attr, getattr(fb, attr))
        for si in fb.inputs:
            di = b.inputs.get(si.name)
            if di is None:
                continue
            if si.name in _DRIVEN_INPUTS or si.is_linked:
                up = self.source(si.name)
                if up is not None:
                    self.nt.links.new(up, di)
                    continue
            if hasattr(si, "default_value"):
                try:
                    di.default_value = si.default_value
                except (AttributeError, TypeError, ValueError):
                    pass
        return b

    def link(self, value, socket):
        self._feed(socket, value)

    def output(self, bsdf):
        out = self.new("ShaderNodeOutputMaterial", "Output")
        out.location = (self.x0, self.y0)
        surface = bsdf.outputs.get("BSDF") or bsdf.outputs[0]
        self.nt.links.new(surface, out.inputs["Surface"])
        out.is_active_output = True
        return out

    # -- shared math ------------------------------------------------------------------------------
    def shading_normal(self, bsdf):
        up = _from(bsdf.inputs["Normal"])
        return up if up is not None else self.new("ShaderNodeNewGeometry", "Geometry").outputs["Normal"]

    def fresnel_c(self, normal):
        """clamp(abs(dot(N, V)), 0, 1) with V = Geometry Incoming (towards the viewer)."""
        geo = self.new("ShaderNodeNewGeometry", "View")
        d = self.vmath("DOT_PRODUCT", normal, geo.outputs["Incoming"])
        return self.math("ABSOLUTE", d, clamp=True)

    def schlick(self, c, f0):
        """F = F0 + (1 - F0) * (1 - c)^5; ``f0`` is a socket or float."""
        p5 = self.math("POWER", self.math("SUBTRACT", 1.0, c), 5.0)
        return self.math("MULTIPLY_ADD", p5, self.math("SUBTRACT", 1.0, f0), f0) \
            if isinstance(f0, bpy.types.NodeSocket) else self.math("MULTIPLY_ADD", p5, 1.0 - f0, f0)

    def f0_from_ior(self, ior):
        r = self.math("DIVIDE", self.math("SUBTRACT", ior, 1.0), self.math("ADD", ior, 1.0))
        return self.math("POWER", r, 2.0)

    def normal_from_tex(self, tex_node, strength=1.0):
        nm = self.new("ShaderNodeNormalMap", "Normal Map")
        nm.inputs["Strength"].default_value = strength
        self.nt.links.new(tex_node.outputs["Color"], nm.inputs["Color"])
        return nm.outputs["Normal"]

    def combine_normals(self, bsdf, detail_world):
        """normalize(coreNormal + detailNormal) in world space; wires the BSDF normal."""
        if detail_world is None:
            return
        n = self.vmath("NORMALIZE", self.vmath("ADD", self.shading_normal(bsdf), detail_world))
        self.nt.links.new(n, bsdf.inputs["Normal"])


def _sock(node, identifier):
    return next(s for s in node.inputs if s.identifier == identifier)


def _out(node, identifier):
    return next(s for s in node.outputs if s.identifier == identifier)


# =================================================================================================
# per-profile builders (each mirrors the pseudocode of adm-standard/shaders/<id>.v1.md)
# =================================================================================================
def _detail_normal(g, b, name, scaled=False, vector=None):
    t = g.tex(name, vector=vector, scaled=scaled)
    if t is not None:
        g.combine_normals(b, g.normal_from_tex(t))


def _brick(g):
    g.scale_uv(g.vec("uv_scale"))
    b = g.bsdf()
    brick = g.source("Base Color")
    t = g.tex("mortar_mask", scaled=True)
    m = g.red(t) if t is not None else 0.0
    color = g.mix("RGBA", brick, g.vec("mortar_color"), m)
    g.link(g.mix("FLOAT", g.num("brick_roughness"), g.num("mortar_roughness"), m), b.inputs["Roughness"])
    dt = g.tex("dirt_mask")
    if dt is not None:
        color = g.vmath("MULTIPLY", color, g.mix("FLOAT", 1.0, 0.35, g.red(dt)))
    g.link(color, b.inputs["Base Color"])
    return b


def _concrete(g):
    b = g.bsdf()
    color = g.source("Base Color")
    scale = g.num("detail_scale")

    def detail_uv(name):
        v = g._param(name)
        if v is None or v.image is None:
            return None
        return g.vmath("MULTIPLY", g.uv(v.tex_coord), g.combine((scale, scale, 1.0)))

    dtex = g.tex("detail_texture", vector=detail_uv("detail_texture"))
    if dtex is not None:
        color = g.vmath("MULTIPLY", color, dtex.outputs["Color"])
    _detail_normal(g, b, "detail_normal", vector=detail_uv("detail_normal"))
    dt = g.tex("dirt_mask")
    if dt is not None:
        d = g.math("MULTIPLY", g.red(dt), g.num("dirt_amount"), clamp=True)
        color = g.mix("RGBA", color, g.vmath("MULTIPLY", color, (0.35, 0.35, 0.35)), d)
    g.link(color, b.inputs["Base Color"])
    return b


def _roof(g):
    b = g.bsdf()
    color = g.source("Base Color")
    t = g.tex("detail_mask")
    if t is not None:
        w = g.math("MULTIPLY", g.red(t), g.num("weather_amount"), clamp=True)
        color = g.mix("RGBA", color, g.vec("weather_tint"), w)
    g.link(color, b.inputs["Base Color"])
    return b


def _bark(g):
    g.scale_uv(g.vec("uv_scale"))
    b = g.bsdf()
    color = g.source("Base Color")
    t = g.tex("moss_mask")
    if t is not None:
        m = g.math("MULTIPLY", g.red(t), g.num("moss_amount"), clamp=True)
        color = g.mix("RGBA", color, g.vmath("MULTIPLY", color, (0.45, 0.45, 0.45)), m)
    g.link(color, b.inputs["Base Color"])
    _detail_normal(g, b, "detail_normal", scaled=True)
    return b


def _rock(g):
    b = g.bsdf()
    color = g.source("Base Color")
    tc = g.new("ShaderNodeTexCoord", "Object")
    p = g.vmath("SCALE", tc.outputs["Object"], None)
    g.link(g.math("MULTIPLY", g.num("triplanar_scale"), g.num("detail_scale")), p.node.inputs["Scale"])
    pn = g.separate(p)
    nn = tc.outputs["Normal"]
    an = g.separate(g.vmath("ABSOLUTE", nn))
    w4 = [g.math("POWER", an[i], 4.0) for i in range(3)]
    total = g.math("MAXIMUM", g.math("ADD", g.math("ADD", w4[0], w4[1]), w4[2]), 1e-8)
    w = [g.math("DIVIDE", w4[i], total) for i in range(3)]
    projections = ((pn[1], pn[2]), (pn[0], pn[2]), (pn[0], pn[1]))
    vectors = [g.combine((u, v, 0.0)) for u, v in projections]
    samples = [g.tex("detail_texture", vector=vec) for vec in vectors]
    if samples[0] is not None:
        acc = None
        for i, s in enumerate(samples):
            term = g.vmath("SCALE", s.outputs["Color"])
            g.link(w[i], term.node.inputs["Scale"])
            acc = term if acc is None else g.vmath("ADD", acc, term)
        color = g.vmath("MULTIPLY", color, acc)
    nsamples = [g.tex("detail_normal", vector=vec) for vec in vectors]
    if nsamples[0] is not None:
        sn = g.separate(nn)
        sign = [g.math("SIGN", sn[i]) for i in range(3)]
        acc = None
        for i, s in enumerate(nsamples):
            t = g.separate(g.vmath("MULTIPLY_ADD", s.outputs["Color"], (2.0, 2.0, 2.0), (-1.0, -1.0, -1.0)))
            tz = g.math("MULTIPLY", t[2], sign[i])
            comps = ((tz, t[0], t[1]), (t[0], tz, t[1]), (t[0], t[1], tz))[i]
            term = g.vmath("SCALE", g.combine(comps))
            g.link(w[i], term.node.inputs["Scale"])
            acc = term if acc is None else g.vmath("ADD", acc, term)
        xf = g.new("ShaderNodeVectorTransform", "Object To World", vector_type="NORMAL",
                   convert_from="OBJECT", convert_to="WORLD")
        g.link(g.vmath("NORMALIZE", acc), xf.inputs[0])
        g.combine_normals(b, xf.outputs[0])
    mt = g.tex("moss_mask")
    if mt is not None:
        color = g.vmath("MULTIPLY", color, g.mix("FLOAT", 1.0, 0.4, g.red(mt)))
    g.link(color, b.inputs["Base Color"])
    return b


def _terrain_triplanar_setup(g):
    props = g.a
    if not props.terrain_triplanar_preview_enabled:
        return None
    tc = g.new("ShaderNodeTexCoord", "Terrain Triplanar Object Coordinates")
    normal = tc.outputs["Normal"]
    components = g.separate(normal)
    absolute = [g.math("ABSOLUTE", components[i]) for i in range(3)]
    raw_weights = [
        g.math("POWER", component, props.terrain_triplanar_preview_blend_power)
        for component in absolute
    ]
    total = g.math("ADD", g.math("ADD", raw_weights[0], raw_weights[1]), raw_weights[2])
    safe_total = g.math("MAXIMUM", total, 1e-8)
    zero_normal = g.math("LESS_THAN", total, 1e-8)
    weights = [g.math("DIVIDE", value, safe_total) for value in raw_weights]
    weights[1] = g.math("ADD", weights[1], zero_normal)
    normal = g.vmath("NORMALIZE", g.mix(
        "VECTOR", g.vmath("NORMALIZE", normal), (0.0, 1.0, 0.0), zero_normal))
    signs = [
        g.math("MULTIPLY_ADD", g.math("LESS_THAN", components[i], 0.0), -2.0, 1.0)
        for i in range(3)
    ]
    return {
        "position": tc.outputs["Object"],
        "normal": normal,
        "weights": weights,
        "signs": signs,
    }


def _terrain_triplanar_layer_coords(g, setup, index, profile_scale):
    props = g.a
    scale = g.math(
        "MULTIPLY",
        g.math("MULTIPLY", props.terrain_triplanar_preview_scale,
               props.terrain_triplanar_preview_layer_scale[index]),
        profile_scale,
    )
    position = g.vmath("SCALE", setup["position"])
    g.link(scale, position.node.inputs["Scale"])
    x, y, z = g.separate(position)
    sx, sy, sz = setup["signs"]
    offset = props.terrain_triplanar_preview_offset
    x_projection = g.combine((
        g.math("ADD", g.math("MULTIPLY", -1.0, g.math("MULTIPLY", sx, z)), offset[0]),
        g.math("ADD", y, offset[1]),
        0.0,
    ))
    y_projection = g.combine((
        g.math("ADD", x, offset[0]),
        g.math("ADD", g.math("MULTIPLY", -1.0, g.math("MULTIPLY", sy, z)), offset[1]),
        0.0,
    ))
    z_projection = g.combine((
        g.math("ADD", g.math("MULTIPLY", sz, x), offset[0]),
        g.math("ADD", y, offset[1]),
        0.0,
    ))
    return (x_projection, y_projection, z_projection)


def _terrain_triplanar_texture(g, name, coords, weights):
    samples = [g.tex(name, vector=coords[axis]) for axis in range(3)]
    if samples[0] is None:
        return None, None
    color = alpha = None
    for sample, weight in zip(samples, weights):
        color_term = g.vmath("SCALE", sample.outputs["Color"])
        g.link(weight, color_term.node.inputs["Scale"])
        color = color_term if color is None else g.vmath("ADD", color, color_term)
        alpha_term = g.math("MULTIPLY", sample.outputs["Alpha"], weight)
        alpha = alpha_term if alpha is None else g.math("ADD", alpha, alpha_term)
    return color, alpha


def _terrain_triplanar_layer_channel(g, name, coords, weights):
    samples = [g.layer_channel(name, coords[axis]) for axis in range(3)]
    if samples[0] is None:
        return None
    result = None
    for sample, weight in zip(samples, weights):
        term = g.math("MULTIPLY", sample, weight)
        result = term if result is None else g.math("ADD", result, term)
    return result


def _terrain_triplanar_scalar_map_factor(g, name, coords, weights):
    factors = [
        g.scalar_map_factor(name, vector=coords[axis])
        for axis in range(3)
    ]
    result = None
    for factor, weight in zip(factors, weights):
        term = g.math("MULTIPLY", factor, weight)
        result = term if result is None else g.math("ADD", result, term)
    return result


def _terrain_triplanar_normal(g, name, coords, setup, strength=1.0):
    samples = [g.tex(name, vector=coords[axis]) for axis in range(3)]
    if samples[0] is None:
        object_normal = setup["normal"]
    else:
        sx, sy, sz = setup["signs"]
        result = None
        for axis, (sample, weight) in enumerate(zip(samples, setup["weights"])):
            tangent_normal = g.vmath(
                "MULTIPLY_ADD", sample.outputs["Color"], (2.0, 2.0, 2.0),
                (-1.0, -1.0, -1.0))
            tangent_normal = _terrain_layer_normal_strength(g, tangent_normal, strength)
            nx, ny, nz = g.separate(tangent_normal)
            components = (
                (g.math("MULTIPLY", nz, sx), ny, g.math("MULTIPLY", -1.0, g.math("MULTIPLY", nx, sx))),
                (nx, g.math("MULTIPLY", nz, sy),
                 g.math("MULTIPLY", -1.0, g.math("MULTIPLY", ny, sy))),
                (g.math("MULTIPLY", nx, sz), ny, g.math("MULTIPLY", nz, sz)),
            )[axis]
            transformed = g.vmath("NORMALIZE", g.combine(components))
            weighted = g.vmath("SCALE", transformed)
            g.link(weight, weighted.node.inputs["Scale"])
            result = weighted if result is None else g.vmath("ADD", result, weighted)
        object_normal = g.vmath("NORMALIZE", result)
    transform = g.new(
        "ShaderNodeVectorTransform", "Terrain Triplanar Normal To World",
        vector_type="NORMAL", convert_from="OBJECT", convert_to="WORLD",
    )
    g.link(object_normal, transform.inputs[0])
    return transform.outputs[0]


def _terrain_layer_normal_strength(g, tangent_normal, strength):
    strength = float(strength)
    if strength >= 1.0:
        return tangent_normal
    scaled = g.vmath(
        "MULTIPLY", tangent_normal, (strength, strength, 1.0)
    )
    length = g.vmath("LENGTH", scaled)
    normalized = g.vmath("NORMALIZE", scaled)
    return g.mix(
        "VECTOR", normalized, (0.0, 0.0, 1.0),
        g.math("LESS_THAN", length, 1e-12),
    )


def _terrain_detail_uv(g, layer, role):
    coord = int(getattr(layer, f"{role}_tex_coord"))
    uv = g.uv(coord)
    scaled = g.vmath(
        "MULTIPLY", uv,
        (float(getattr(layer, f"{role}_scale")[0]),
         float(getattr(layer, f"{role}_scale")[1]), 1.0),
    )
    offset = getattr(layer, f"{role}_offset")
    return g.vmath("ADD", scaled, (float(offset[0]), float(offset[1]), 0.0))


def _terrain_detail_texture(g, layer, role, layer_index):
    image = getattr(layer, f"{role}_preview_image") or getattr(layer, f"{role}_image")
    if image is None:
        return None
    try:
        sampler = json.loads(getattr(layer, f"{role}_sampler_json") or "null")
    except (TypeError, ValueError) as exc:
        raise ValueError(f"material '{g.mat.name}' has invalid Terrain Detail Maps {role} sampler") from exc
    if sampler is not None and not isinstance(sampler, dict):
        raise ValueError(f"material '{g.mat.name}' has invalid Terrain Detail Maps {role} sampler")
    wrap_s = (sampler or {}).get("wrapS", "REPEAT")
    wrap_t = (sampler or {}).get("wrapT", "REPEAT")
    if wrap_s != wrap_t:
        g.mat["_adm_terrain_detail_preview_fallback"] = (
            "Blender uses the S-axis wrap mode for Terrain Detail Maps")
    n = g.new("ShaderNodeTexImage", f"Terrain Detail {role.title()} {layer_index + 1}")
    n.image = image
    n.interpolation = "Linear"
    n.extension = {"CLAMP_TO_EDGE": "EXTEND", "MIRRORED_REPEAT": "MIRROR"}.get(wrap_s, "REPEAT")
    g.nt.links.new(_terrain_detail_uv(g, layer, role), n.inputs["Vector"])
    return n


def _terrain_detail_fade(g, layer, layer_index):
    if not layer.fade_enabled:
        return 1.0
    start = float(layer.fade_start_distance)
    end = float(layer.fade_end_distance)
    if not 0.0 <= start < end <= 1e9:
        raise ValueError(f"material '{g.mat.name}' Terrain Detail Maps layer {layer_index + 1} "
                         "fade must satisfy 0 <= start < end <= 1e9")
    camera = g.new("ShaderNodeCameraData", f"Terrain Detail Camera Distance {layer_index + 1}")
    distance = camera.outputs["View Distance"]
    t = g.math("DIVIDE", g.math("SUBTRACT", distance, start), end - start)
    t = g.math("MINIMUM", g.math("MAXIMUM", t, 0.0), 1.0)
    smooth = g.math("MULTIPLY", g.math("MULTIPLY", t, t),
                    g.math("SUBTRACT", 3.0, g.math("MULTIPLY", 2.0, t)))
    return g.math("SUBTRACT", 1.0, smooth)


def _terrain_detail_amount(g, layer, role, fade):
    return g.math("MULTIPLY", float(getattr(layer, f"{role}_strength")), fade)


def _terrain_detail_albedo(g, base, layer, index, fade):
    texture = _terrain_detail_texture(g, layer, "albedo", index)
    if texture is None:
        return base
    amount = _terrain_detail_amount(g, layer, "albedo", fade)
    mode = layer.albedo_blend_mode
    if mode == "MULTIPLY":
        amount_vector = g.combine((amount, amount, amount))
        inverse_vector = g.combine((
            g.math("SUBTRACT", 1.0, amount),
            g.math("SUBTRACT", 1.0, amount),
            g.math("SUBTRACT", 1.0, amount),
        ))
        factor = g.vmath("MULTIPLY_ADD", texture.outputs["Color"], amount_vector, inverse_vector)
        return g.vmath("MULTIPLY", base, factor)
    if mode != "LERP":
        raise ValueError(f"material '{g.mat.name}' has unsupported Terrain Detail Albedo blend mode {mode!r}")
    inverse = g.math("SUBTRACT", 1.0, amount)
    base_term = g.vmath("SCALE", base)
    g.link(inverse, base_term.node.inputs["Scale"])
    detail_term = g.vmath("SCALE", texture.outputs["Color"])
    g.link(amount, detail_term.node.inputs["Scale"])
    return g.vmath("ADD", base_term, detail_term)


def _terrain_detail_roughness(g, base, layer, index, fade):
    texture = _terrain_detail_texture(g, layer, "roughness", index)
    if texture is None:
        return base
    amount = _terrain_detail_amount(g, layer, "roughness", fade)
    sample = g.red(texture)
    if layer.roughness_blend_mode == "MULTIPLY":
        factor = g.math("MULTIPLY_ADD", sample, amount, g.math("SUBTRACT", 1.0, amount))
        return g.math("MULTIPLY", base, factor)
    if layer.roughness_blend_mode == "LERP":
        return g.math("MULTIPLY_ADD", sample, amount,
                      g.math("MULTIPLY", base, g.math("SUBTRACT", 1.0, amount)))
    raise ValueError(
        f"material '{g.mat.name}' has unsupported Terrain Detail Roughness blend mode "
        f"{layer.roughness_blend_mode!r}"
    )


def _terrain_detail_normal(g, base_world, layer, index, fade):
    texture = _terrain_detail_texture(g, layer, "normal", index)
    if texture is None:
        return base_world
    tex_coord = int(layer.normal_tex_coord)
    frame_node = g.new(
        "ShaderNodeTangent", f"Terrain Detail Tangent {index + 1}",
        direction_type="UV_MAP", uv_map=g.uv_map_name(tex_coord),
    )
    geometry = g.new("ShaderNodeNewGeometry", f"Terrain Detail Frame {index + 1}")
    normal_axis = g.vmath("NORMALIZE", geometry.outputs["Normal"])
    base_tangent_axis = g.vmath("NORMALIZE", frame_node.outputs["Tangent"])
    base_bitangent_axis = g.vmath(
        "NORMALIZE", g.vmath("CROSS_PRODUCT", normal_axis, base_tangent_axis))
    tangent_sign = g.math(
        "SUBTRACT", 1.0, g.math("MULTIPLY", 2.0, g.math("LESS_THAN", layer.normal_scale[0], 0.0)))
    bitangent_sign = g.math(
        "SUBTRACT", 1.0, g.math("MULTIPLY", 2.0, g.math("LESS_THAN", layer.normal_scale[1], 0.0)))
    tangent_axis = g.vmath("SCALE", base_tangent_axis)
    g.link(tangent_sign, tangent_axis.node.inputs["Scale"])
    bitangent_axis = g.vmath("SCALE", base_bitangent_axis)
    g.link(bitangent_sign, bitangent_axis.node.inputs["Scale"])
    base = g.vmath("NORMALIZE", g.combine(tuple(
        g.vmath("DOT_PRODUCT", base_world, axis)
        for axis in (tangent_axis, bitangent_axis, normal_axis)
    )))
    components = g.separate(texture.outputs["Color"])
    x, y = components[0], components[1]
    x = g.math("SUBTRACT", g.math("MULTIPLY", x, 2.0), 1.0)
    y = g.math("SUBTRACT", g.math("MULTIPLY", y, 2.0), 1.0)
    radius = g.math("SQRT", g.math("ADD", g.math("MULTIPLY", x, x), g.math("MULTIPLY", y, y)))
    disk_scale = g.math("MINIMUM", 1.0, g.math("DIVIDE", 1.0, g.math("MAXIMUM", radius, 1e-8)))
    amount = _terrain_detail_amount(g, layer, "normal", fade)
    x = g.math("MULTIPLY", g.math("MULTIPLY", x, disk_scale), amount)
    y = g.math("MULTIPLY", g.math("MULTIPLY", y, disk_scale), amount)
    z = g.math("SQRT", g.math("MAXIMUM", 0.0, g.math(
        "SUBTRACT", 1.0, g.math("ADD", g.math("MULTIPLY", x, x), g.math("MULTIPLY", y, y)))))
    detail = g.combine((x, y, z))
    tangent = g.vmath("ADD", base, (0.0, 0.0, 1.0))
    reoriented = g.vmath("MULTIPLY", detail, (-1.0, -1.0, 1.0))
    dot = g.vmath("DOT_PRODUCT", tangent, reoriented)
    tangent_term = g.vmath("SCALE", tangent)
    g.link(dot, tangent_term.node.inputs["Scale"])
    tangent_z = g.separate(tangent)[2]
    detail_term = g.vmath("SCALE", reoriented)
    g.link(tangent_z, detail_term.node.inputs["Scale"])
    candidate = g.vmath("SUBTRACT", tangent_term, detail_term)
    candidate_length = g.vmath("LENGTH", candidate)
    tangent_length = g.vmath("LENGTH", tangent)
    degenerate = g.math(
        "MAXIMUM", g.math("LESS_THAN", candidate_length, 1e-8),
        g.math("LESS_THAN", tangent_length, 1e-8))
    result = g.mix("VECTOR", g.vmath("NORMALIZE", candidate), base, degenerate)
    world_terms = [g.vmath("SCALE", axis) for axis in (tangent_axis, bitangent_axis, normal_axis)]
    for component, term in zip(g.separate(result), world_terms):
        g.link(component, term.node.inputs["Scale"])
    return g.vmath("NORMALIZE", g.vmath(
        "ADD", g.vmath("ADD", world_terms[0], world_terms[1]), world_terms[2]))


def _terrain(g):
    b = g.bsdf()
    control_map_data = _control_map_config(g)
    macro_color_data = _macro_color_config(g)
    macro_normal_data = _macro_normal_config(g)
    triplanar = _terrain_triplanar_setup(g)
    detail_layers = g.a.terrain_detail_layers if g.a.terrain_detail_preview_enabled else ()
    detail_normals_enabled = any(
        layer.normal_preview_image is not None or layer.normal_image is not None
        for layer in detail_layers
    )
    normal_world_required = (
        triplanar is not None or macro_normal_data is not None or detail_normals_enabled
    )
    macro_normal_frame = _macro_normal_frame(g, macro_normal_data) \
        if macro_normal_data is not None else None
    macro_normal_xy = _macro_normal_xy(g, macro_normal_data) \
        if macro_normal_data is not None else None
    mask = g.tex("blend_mask") if control_map_data is None else None
    if g.a.shader == "TWO_LAYER":
        blend = g.math("MINIMUM", g.math("MAXIMUM", g.red(mask), 0.0), 1.0) if mask else 0.0
        w = [g.math("SUBTRACT", 1.0, blend), blend]
    elif K.has_color1_profile(g.a.shader, g.a.shader_version):
        weights = list(_vertex_color(g, "COLOR_1"))
        weights = [
            g.math("MULTIPLY", weights[i], g.num(f"color1_{channel.lower()}_strength"), clamp=True)
            for i, channel in enumerate(K.SHADER_MASK_CHANNELS)
        ]
        if mask is not None:
            rgb = g.new("ShaderNodeSeparateColor", "Texture Mask RGB")
            g.link(mask.outputs["Color"], rgb.inputs[0])
            texels = (rgb.outputs[0], rgb.outputs[1], rgb.outputs[2], mask.outputs["Alpha"])
            weights = [g.math("MULTIPLY", weights[i], texels[i], clamp=True) for i in range(4)]
        total = g.math("ADD", g.math("ADD", weights[0], weights[1]),
                       g.math("ADD", weights[2], weights[3]))
        safe = g.math("MAXIMUM", total, 1e-8)
        zero = g.math("LESS_THAN", total, 1e-8)
        w = [g.math("DIVIDE", c, safe) for c in weights]
        w[0] = g.math("ADD", w[0], zero)
    elif mask is not None:
        rgb = g.new("ShaderNodeSeparateColor", "Mask RGB")
        g.link(mask.outputs["Color"], rgb.inputs[0])
        ch = [g.math("MAXIMUM", s, 0.0) for s in (rgb.outputs[0], rgb.outputs[1], rgb.outputs[2],
                                                  mask.outputs["Alpha"])]
        total = g.math("ADD", g.math("ADD", ch[0], ch[1]), g.math("ADD", ch[2], ch[3]))
        safe = g.math("MAXIMUM", total, 1e-8)
        zero = g.math("LESS_THAN", total, 1e-8)
        w = [g.math("DIVIDE", c, safe) for c in ch]
        w[0] = g.math("ADD", w[0], zero)
    else:
        w = [1.0, 0.0, 0.0, 0.0]
    if control_map_data is not None:
        w = _control_map_weights(g, w, control_map_data)
    layer_count = K.SHADER_LAYERED_HEIGHT_COUNTS.get(
        g.a.shader_key(), 2 if g.a.shader == "TWO_LAYER" else 4)
    uvs = g.separate(g.combine((g.comp("uv_scale", 0), g.comp("uv_scale", 1), g.comp("uv_scale", 2))))
    scales = [uvs[0], uvs[1], uvs[2], g.comp("uv_scale", 3)]
    triplanar_coords = [
        _terrain_triplanar_layer_coords(g, triplanar, i, scales[i])
        for i in range(layer_count)
    ] if triplanar is not None else None
    if "height_blend_enabled" in g.schema and g.boolean("height_blend_enabled"):
        height_params = [g._param(f"layer{i}_height_texture") for i in range(layer_count)]
        if any(param is not None and param.image is not None for param in height_params):
            heights = []
            active_heights = []
            for i in range(layer_count):
                if triplanar is not None:
                    sample = _terrain_triplanar_layer_channel(
                        g, f"layer{i}_height", triplanar_coords[i], triplanar["weights"])
                else:
                    sample = g.layer_channel(f"layer{i}_height", g.uv(
                        height_params[i].tex_coord if height_params[i] is not None else 0))
                if sample is None:
                    height = 0.5
                else:
                    height = g.math(
                        "MULTIPLY_ADD", sample, g.num(f"layer{i}_height_scale"),
                        g.num(f"layer{i}_height_bias"), clamp=True)
                heights.append(height)
                active = g.math("GREATER_THAN", w[i], 0.0)
                active_heights.append(g.mix("FLOAT", -1.0, height, active))
            highest = active_heights[0]
            for height in active_heights[1:]:
                highest = g.math("MAXIMUM", highest, height)
            scaled_weights = []
            for weight, height in zip(w, heights):
                delta = g.math("DIVIDE", g.math("SUBTRACT", height, highest),
                               g.num("height_blend_transition"))
                delta = g.math("MINIMUM", g.math("MAXIMUM", delta, -80.0), 0.0)
                scaled_weights.append(g.math("MULTIPLY", weight, g.math("EXPONENT", delta)))
            total = scaled_weights[0]
            for weight in scaled_weights[1:]:
                total = g.math("ADD", total, weight)
            safe_total = g.math("MAXIMUM", total, 1e-8)
            w = [
                g.mix("FLOAT", base, g.math("DIVIDE", scaled, safe_total),
                      g.num("height_blend_strength"))
                for base, scaled in zip(w, scaled_weights)
            ]
    if (g.a.terrain_layer_blend_softness_enabled
            and g.a.shader_key() in K.TERRAIN_BLEND_SOFTNESS_PROFILES):
        softnesses = g.a.terrain_layer_blend_softnesses
        softened = [
            g.math("POWER", g.math("MAXIMUM", weight, 0.0),
                   1.0 / (1.0 + float(softnesses[index])))
            for index, weight in enumerate(w)
        ]
        total = softened[0]
        for weight in softened[1:]:
            total = g.math("ADD", total, weight)
        safe_total = g.math("MAXIMUM", total, 1e-8)
        w = [g.math("DIVIDE", weight, safe_total) for weight in softened]
    albedo = alpha = metal = rough = emis = normal = None
    layer_ao = None

    def acc(total, term):
        return term if total is None else (g.vmath("ADD", total, term) if isinstance(term, bpy.types.NodeSocket)
                                           and term.type == "VECTOR" else g.math("ADD", total, term))

    def wvec(i, vec):
        n = g.vmath("SCALE", vec)
        g.link(w[i], n.node.inputs["Scale"])
        return n

    for i in range(layer_count):
        if not isinstance(w[i], bpy.types.NodeSocket) and w[i] == 0.0:
            continue
        base = g.combine((g.comp(f"layer{i}_base_color", 0), g.comp(f"layer{i}_base_color", 1),
                          g.comp(f"layer{i}_base_color", 2)))
        balpha = g.comp(f"layer{i}_base_color", 3)
        v = g._param(f"layer{i}_texture")
        if triplanar is None:
            uv = g.vmath("SCALE", g.uv(v.tex_coord if v else 0))
            g.link(scales[i], uv.node.inputs["Scale"])
            t = g.tex(f"layer{i}_texture", vector=uv)
            sampled_color = t.outputs["Color"] if t is not None else None
            sampled_alpha = t.outputs["Alpha"] if t is not None else None
        else:
            uv = None
            tri_coords = triplanar_coords[i]
            sampled_color, sampled_alpha = _terrain_triplanar_texture(
                g, f"layer{i}_texture", tri_coords, triplanar["weights"])
        if sampled_color is not None:
            base = g.vmath("MULTIPLY", base, sampled_color)
            balpha = g.math("MULTIPLY", balpha, sampled_alpha)
        detail_layer = detail_layers[i] if i < len(detail_layers) else None
        detail_fade = _terrain_detail_fade(g, detail_layer, i) if detail_layer is not None else 1.0
        if detail_layer is not None:
            base = _terrain_detail_albedo(g, base, detail_layer, i, detail_fade)
        if macro_color_data is not None:
            base = _macro_color_apply(g, base, i, macro_color_data)
        albedo = acc(albedo, wvec(i, base))
        alpha = acc(alpha, g.math("MULTIPLY", w[i], balpha))
        for prop in ("metallic", "roughness"):
            factor = _terrain_triplanar_scalar_map_factor(
                g, f"layer{i}_{prop}", tri_coords, triplanar["weights"]
            ) if triplanar is not None else g.scalar_map_factor(
                f"layer{i}_{prop}", scale=scales[i])
            if prop == "roughness" and detail_layer is not None:
                factor = _terrain_detail_roughness(g, factor, detail_layer, i, detail_fade)
            weighted = g.math("MULTIPLY", w[i], factor)
            if prop == "metallic":
                metal = acc(metal, weighted)
            else:
                rough = acc(rough, weighted)
        emission = g.vec(f"layer{i}_emissive")
        if f"layer{i}_emissive_texture" in g.schema:
            if triplanar is not None:
                emissive_color, _ = _terrain_triplanar_texture(
                    g, f"layer{i}_emissive_texture", tri_coords, triplanar["weights"])
            else:
                emissive_texture = g.tex(f"layer{i}_emissive_texture", vector=uv)
                emissive_color = emissive_texture.outputs["Color"] \
                    if emissive_texture is not None else None
            if emissive_color is not None:
                emission = g.vmath("MULTIPLY", emission, emissive_color)
        emis = acc(emis, wvec(i, emission))
        if f"layer{i}_ao_texture" in g.schema:
            sample = _terrain_triplanar_layer_channel(
                g, f"layer{i}_ao", tri_coords, triplanar["weights"]
            ) if triplanar is not None else g.layer_channel(f"layer{i}_ao", uv)
            ao = g.mix("FLOAT", 1.0, sample, g.num(f"layer{i}_ao_strength")) \
                if sample is not None else 1.0
            layer_ao = acc(layer_ao, g.math("MULTIPLY", w[i], ao))
        normal_param = g._param(f"layer{i}_normal")
        layer_normal_strength = (
            float(g.a.terrain_layer_normal_strengths[i])
            if g.a.terrain_layer_normal_strength_enabled else 1.0
        )
        if triplanar is not None:
            tn = _terrain_triplanar_normal(
                g, f"layer{i}_normal", tri_coords, triplanar, layer_normal_strength)
        else:
            normal_uv = g.vmath("SCALE", g.uv(normal_param.tex_coord)) \
                if normal_param and normal_param.image else None
            if normal_uv is not None:
                g.link(scales[i], normal_uv.node.inputs["Scale"])
            nt = g.tex(f"layer{i}_normal", vector=normal_uv)
            tn = g.vmath("MULTIPLY_ADD", nt.outputs["Color"], (2.0, 2.0, 2.0),
                         (-1.0, -1.0, -1.0)) if nt is not None else g.combine((0.0, 0.0, 1.0))
            tn = _terrain_layer_normal_strength(g, tn, layer_normal_strength)
        if normal_world_required and triplanar is None:
            tn = _layer_normal_world(g, tn, normal_param, scales[i])
        if detail_layer is not None and (detail_layer.normal_preview_image is not None
                                         or detail_layer.normal_image is not None):
            tn = _terrain_detail_normal(g, tn, detail_layer, i, detail_fade)
        if macro_normal_data is not None:
            tn = _macro_normal_apply(
                g, tn, i, macro_normal_data, macro_normal_frame, macro_normal_xy)
        normal = acc(normal, wvec(i, tn))
    g.link(albedo, b.inputs["Base Color"])
    g.link(alpha, b.inputs["Alpha"])
    g.link(metal, b.inputs["Metallic"])
    g.link(rough, b.inputs["Roughness"])
    g.link(emis, b.inputs["Emission Color"])
    b.inputs["Emission Strength"].default_value = 1.0
    if layer_ao is not None:
        g.link(g.vmath("MULTIPLY", albedo, g.combine((layer_ao, layer_ao, layer_ao))),
               b.inputs["Base Color"])
    if normal_world_required:
        g.link(g.vmath("NORMALIZE", normal), b.inputs["Normal"])
    else:
        enc = g.vmath("MULTIPLY_ADD", g.vmath("NORMALIZE", normal),
                      (0.5, 0.5, 0.5), (0.5, 0.5, 0.5))
        nm = g.new("ShaderNodeNormalMap", "Terrain Normal")
        g.link(enc, nm.inputs["Color"])
        g.link(nm.outputs["Normal"], b.inputs["Normal"])
    return b


def _control_map_config(g):
    props = g.a
    if not props.control_map_enabled:
        return None
    raw_data = g.mat.get(MATERIAL_CONTROL_MAP_DATA)
    data = json.loads(raw_data) if raw_data is not None else {"version": "1.0.0"}
    if not isinstance(data, dict):
        raise ValueError(f"material '{g.mat.name}' has invalid Control Map metadata")
    data.update({
        "mode": props.control_map_mode,
        "mapping": props.control_map_mapping,
        "scale": list(props.control_map_scale),
        "offset": list(props.control_map_offset),
        "strength": float(props.control_map_strength),
        "channelOrder": list(props.control_map_channel_order),
    })
    if props.control_map_mapping == "WORLD_PLANAR_XZ":
        data["origin"] = list(props.control_map_origin)
        if props.control_map_mode != "VERTEX_ONLY":
            data["texture"] = {}
    else:
        data.pop("origin", None)
        if props.control_map_mode != "VERTEX_ONLY":
            data["texture"] = {"texCoord": int(props.control_map_tex_coord)}
    if props.control_map_mode == "VERTEX_OVERRIDE":
        data["overrideMask"] = list(props.control_map_override_mask)
    else:
        data.pop("overrideMask", None)
    return data


def _control_map_weights(g, vertex_weights, data):
    def normalize(weights):
        clamped = [g.math("MAXIMUM", weight, 0.0) for weight in weights]
        total = clamped[0]
        for weight in clamped[1:]:
            total = g.math("ADD", total, weight)
        safe = g.math("MAXIMUM", total, 1e-8)
        zero = g.math("LESS_THAN", total, 1e-8)
        result = [g.math("DIVIDE", weight, safe) for weight in clamped]
        result[0] = g.math("ADD", result[0], zero)
        return result

    vertex = normalize(vertex_weights)
    mode = data["mode"]
    if mode == "VERTEX_ONLY":
        return vertex
    image = g.a.control_map_preview_image or g.a.control_map_image
    texture = data.get("texture")
    if image is None or texture is None:
        return vertex

    scale = data.get("scale", [1.0, 1.0])
    offset = data.get("offset", [0.0, 0.0])
    if data.get("mapping", "UV") == "WORLD_PLANAR_XZ":
        geometry = g.new("ShaderNodeNewGeometry", "Control Map Position")
        position = g.separate(geometry.outputs["Position"])
        origin = data.get("origin", [0.0, 0.0])
        uv = g.combine((g.math("SUBTRACT", position[0], origin[0]),
                        g.math("SUBTRACT", position[2], origin[1]), 0.0))
    else:
        uv = g.uv(texture.get("texCoord", 0))
    uv = g.vmath("MULTIPLY_ADD", uv, (scale[0], scale[1], 1.0),
                 (offset[0], offset[1], 0.0))
    tex_node = g.new("ShaderNodeTexImage", "Control Map")
    tex_node.image = image
    tex_node.interpolation = "Linear"
    try:
        sampler = json.loads(g.mat.get(MATERIAL_CONTROL_MAP_SAMPLER, "null")) or {}
    except (TypeError, ValueError) as exc:
        raise ValueError(f"material '{g.mat.name}' has invalid Control Map sampler metadata") from exc
    wrap_s = sampler.get("wrapS", "REPEAT")
    wrap_t = sampler.get("wrapT", "REPEAT")
    if wrap_s != wrap_t:
        return vertex
    if wrap_s == wrap_t:
        tex_node.extension = {"CLAMP_TO_EDGE": "EXTEND", "MIRRORED_REPEAT": "MIRROR"}.get(wrap_s, "REPEAT")
    g.link(uv, tex_node.inputs["Vector"])
    separate = g.new("ShaderNodeSeparateColor", "Control Map Channels")
    g.link(tex_node.outputs["Color"], separate.inputs[0])
    rgba = [separate.outputs["Red"], separate.outputs["Green"], separate.outputs["Blue"],
            tex_node.outputs["Alpha"]]
    if mode == "TEXTURE_RGB_IMPLICIT":
        implicit = g.math("SUBTRACT", 1.0,
                          g.math("ADD", rgba[0], g.math("ADD", rgba[1], rgba[2])))
        sampled = [g.math("MAXIMUM", implicit, 0.0), rgba[0], rgba[1], rgba[2]]
    else:
        sampled = rgba
    channel_order = data.get("channelOrder", [0, 1, 2, 3])
    control = normalize([sampled[index] for index in channel_order])
    strength = float(data.get("strength", 1.0))
    if mode in ("TEXTURE_RGBA", "TEXTURE_RGB_IMPLICIT"):
        weights = [g.mix("FLOAT", vertex[i], control[i], strength) for i in range(4)]
    elif mode == "VERTEX_MULTIPLY":
        multiplied = normalize([g.math("MULTIPLY", vertex[i], control[i]) for i in range(4)])
        weights = [g.mix("FLOAT", vertex[i], multiplied[i], strength) for i in range(4)]
    elif mode == "VERTEX_OVERRIDE":
        override_mask = data.get("overrideMask", [1.0, 1.0, 1.0, 1.0])
        weights = []
        for i in range(4):
            factor = strength * override_mask[i]
            weights.append(g.mix("FLOAT", vertex[i], control[i], factor))
    elif mode == "VERTEX_MODULATE":
        weights = [
            g.math("MULTIPLY", vertex[i],
                   g.math("ADD", 1.0 - strength, g.math("MULTIPLY", 4.0 * strength, control[i])))
            for i in range(4)
        ]
    else:
        raise ValueError(f"material '{g.mat.name}' has unsupported Control Map mode {mode!r}")
    return normalize(weights)


def _macro_color_config(g):
    props = g.a
    if not props.macro_color_enabled:
        return None
    image = props.macro_color_preview_image or props.macro_color_image
    if image is None:
        return None
    if props.macro_color_projection not in ("LOCAL_UV", "SHARED_WORLD_XZ"):
        raise ValueError(f"material '{g.mat.name}' has unsupported Macro Color projection "
                         f"{props.macro_color_projection!r}")
    if props.macro_color_blend_mode not in ("MULTIPLY", "TINT", "LERP"):
        raise ValueError(f"material '{g.mat.name}' has unsupported Macro Color blend mode "
                         f"{props.macro_color_blend_mode!r}")
    try:
        sampler = json.loads(g.mat.get(MATERIAL_MACRO_COLOR_SAMPLER, "null")) or {}
    except (TypeError, ValueError) as exc:
        raise ValueError(f"material '{g.mat.name}' has invalid Macro Color sampler metadata") from exc
    if not isinstance(sampler, dict):
        raise ValueError(f"material '{g.mat.name}' has invalid Macro Color sampler metadata")
    if sampler.get("wrapS", "REPEAT") != sampler.get("wrapT", "REPEAT"):
        g.mat["_adm_macro_color_preview_fallback"] = "Blender uses one wrap mode for both texture axes"
    elif "_adm_macro_color_preview_fallback" in g.mat:
        del g.mat["_adm_macro_color_preview_fallback"]
    return {
        "image": image,
        "projection": props.macro_color_projection,
        "blend_mode": props.macro_color_blend_mode,
        "strength": float(props.macro_color_strength),
        "layer_influence": tuple(props.macro_color_layer_influence),
        "scale": tuple(props.macro_color_scale),
        "offset": tuple(props.macro_color_offset),
        "origin": tuple(props.macro_color_origin),
        "tex_coord": int(props.macro_color_tex_coord),
        "wrap": sampler.get("wrapS", "REPEAT"),
    }


def _macro_color_apply(g, base, layer_index, data):
    if layer_index >= len(data["layer_influence"]):
        return base
    if data["projection"] == "SHARED_WORLD_XZ":
        geometry = g.new("ShaderNodeNewGeometry", "Macro Color World Position")
        position = g.separate(geometry.outputs["Position"])
        uv = g.combine((
            g.math("SUBTRACT", position[0], data["origin"][0]),
            g.math("SUBTRACT", position[2], data["origin"][1]),
            0.0,
        ))
    else:
        uv = g.uv(data["tex_coord"])
    uv = g.vmath("MULTIPLY_ADD", uv, (data["scale"][0], data["scale"][1], 1.0),
                 (data["offset"][0], data["offset"][1], 0.0))
    texture = g.new("ShaderNodeTexImage", "Macro Color")
    texture.image = data["image"]
    texture.interpolation = "Linear"
    texture.extension = {"CLAMP_TO_EDGE": "EXTEND", "MIRRORED_REPEAT": "MIRROR"}.get(data["wrap"], "REPEAT")
    g.link(uv, texture.inputs["Vector"])
    amount = data["strength"] * data["layer_influence"][layer_index]
    if data["blend_mode"] != "MULTIPLY":
        amount = g.math("MULTIPLY", amount, texture.outputs["Alpha"])
    if data["blend_mode"] == "LERP":
        inverse = g.math("SUBTRACT", 1.0, amount)
        base_term = g.vmath("SCALE", base)
        g.link(inverse, base_term.node.inputs["Scale"])
        macro_term = g.vmath("SCALE", texture.outputs["Color"])
        g.link(amount, macro_term.node.inputs["Scale"])
        return g.vmath("ADD", base_term, macro_term)
    inverse = g.math("SUBTRACT", 1.0, amount)
    amount_vector = g.combine((amount, amount, amount))
    inverse_vector = g.combine((inverse, inverse, inverse))
    factor = g.vmath(
        "MULTIPLY_ADD", texture.outputs["Color"], amount_vector, inverse_vector,
    )
    return g.vmath("MULTIPLY", base, factor)


def _macro_normal_config(g):
    props = g.a
    if not props.macro_normal_enabled:
        return None
    image = props.macro_normal_preview_image or props.macro_normal_image
    if image is None:
        g.mat["_adm_macro_normal_preview_fallback"] = "Macro Normal image is not assigned"
        return None
    if "_adm_macro_normal_preview_fallback" in g.mat:
        del g.mat["_adm_macro_normal_preview_fallback"]
    if props.macro_normal_projection not in ("LOCAL_UV", "SHARED_WORLD_XZ"):
        raise ValueError(f"material '{g.mat.name}' has unsupported Macro Normal projection "
                         f"{props.macro_normal_projection!r}")
    try:
        sampler = json.loads(g.mat.get(MATERIAL_MACRO_NORMAL_SAMPLER, "null")) or {}
    except (TypeError, ValueError) as exc:
        raise ValueError(f"material '{g.mat.name}' has invalid Macro Normal sampler metadata") from exc
    if not isinstance(sampler, dict):
        raise ValueError(f"material '{g.mat.name}' has invalid Macro Normal sampler metadata")
    wrap_s = sampler.get("wrapS", "REPEAT")
    wrap_t = sampler.get("wrapT", "REPEAT")
    if wrap_s != wrap_t:
        g.mat["_adm_macro_normal_preview_fallback"] = (
            "Blender uses one wrap mode for both texture axes")
    return {
        "image": image,
        "projection": props.macro_normal_projection,
        "strength": float(props.macro_normal_strength),
        "layer_influence": tuple(props.macro_normal_layer_influence),
        "scale": tuple(props.macro_normal_scale),
        "offset": tuple(props.macro_normal_offset),
        "origin": tuple(props.macro_normal_origin),
        "tex_coord": int(props.macro_normal_tex_coord),
        "wrap": wrap_s,
    }


def _macro_normal_xy(g, data):
    if data["projection"] == "SHARED_WORLD_XZ":
        geometry = g.new("ShaderNodeNewGeometry", "Macro Normal World Position")
        position = g.separate(geometry.outputs["Position"])
        uv = g.combine((
            g.math("SUBTRACT", position[0], data["origin"][0]),
            g.math("SUBTRACT", position[2], data["origin"][1]),
            0.0,
        ))
    else:
        uv = g.uv(data["tex_coord"])
    uv = g.vmath("MULTIPLY_ADD", uv, (data["scale"][0], data["scale"][1], 1.0),
                 (data["offset"][0], data["offset"][1], 0.0))
    texture = g.new("ShaderNodeTexImage", "Macro Normal")
    texture.image = data["image"]
    texture.interpolation = "Linear"
    texture.extension = {"CLAMP_TO_EDGE": "EXTEND", "MIRRORED_REPEAT": "MIRROR"}.get(
        data["wrap"], "REPEAT")
    g.link(uv, texture.inputs["Vector"])

    xy = g.separate(g.vmath(
        "MULTIPLY_ADD", texture.outputs["Color"], (2.0, 2.0, 2.0), (-1.0, -1.0, -1.0)))
    radius_squared = g.math(
        "ADD", g.math("MULTIPLY", xy[0], xy[0]), g.math("MULTIPLY", xy[1], xy[1]))
    inverse_radius = g.math(
        "DIVIDE", 1.0, g.math("SQRT", g.math("MAXIMUM", radius_squared, 1e-8)))
    disk_scale = g.math("MINIMUM", 1.0, inverse_radius)
    return (
        g.math("MULTIPLY", xy[0], disk_scale),
        g.math("MULTIPLY", xy[1], disk_scale),
    )


def _macro_normal_frame(g, data):
    geometry = g.new("ShaderNodeNewGeometry", "Macro Normal Geometric Frame")
    normal = g.vmath("NORMALIZE", geometry.outputs["Normal"])
    projected_fallback = _macro_fallback_tangent(g, normal)
    if data["projection"] == "LOCAL_UV":
        uv_map = g.uv_map_name(data["tex_coord"])
        if data["scale"][0] == 0.0:
            tangent = g.vmath("NORMALIZE", projected_fallback)
            bitangent = g.vmath("CROSS_PRODUCT", normal, tangent)
            return tangent, g.vmath("NORMALIZE", bitangent), normal
        uv_tangent_node = g.new(
            "ShaderNodeTangent", "Macro Normal UV Tangent",
            direction_type="UV_MAP", uv_map=uv_map,
        )
        du = g.vmath("SCALE", uv_tangent_node.outputs["Tangent"])
        g.link(-1.0 if data["scale"][0] < 0.0 else 1.0, du.node.inputs["Scale"])
        normal_u = g.vmath("SCALE", normal)
        g.link(g.vmath("DOT_PRODUCT", du, normal), normal_u.node.inputs["Scale"])
        projected_u = g.vmath("SUBTRACT", du, normal_u)
        u_degenerate = g.math("LESS_THAN", g.vmath("LENGTH", projected_u), 1e-12)
        tangent = g.vmath("NORMALIZE", g.mix(
            "VECTOR", projected_u, projected_fallback, u_degenerate))
        if data["scale"][1] == 0.0:
            handedness = 1.0
        else:
            dv = g.vmath("SCALE", _normal_map_basis(g, uv_map, (0.0, 1.0, 0.0)))
            g.link(-1.0 if data["scale"][1] < 0.0 else 1.0, dv.node.inputs["Scale"])
            normal_v = g.vmath("SCALE", normal)
            g.link(g.vmath("DOT_PRODUCT", dv, normal), normal_v.node.inputs["Scale"])
            projected_v = g.vmath("SUBTRACT", dv, normal_v)
            v_degenerate = g.math(
                "MAXIMUM", u_degenerate,
                g.math("LESS_THAN", g.vmath("LENGTH", projected_v), 1e-12))
            normalized_v = g.vmath("NORMALIZE", projected_v)
            handedness_dot = g.vmath(
                "DOT_PRODUCT", g.vmath("CROSS_PRODUCT", tangent, normalized_v), normal)
            handedness = g.mix(
                "FLOAT", 1.0, -1.0, g.math("LESS_THAN", handedness_dot, 0.0))
            handedness = g.mix("FLOAT", handedness, 1.0, v_degenerate)
        bitangent = g.vmath("CROSS_PRODUCT", normal, tangent)
        bitangent = g.vmath("SCALE", bitangent)
        g.link(handedness, bitangent.node.inputs["Scale"])
        return tangent, g.vmath("NORMALIZE", bitangent), normal

    du = (data["scale"][0], 0.0, 0.0)
    dv = (0.0, 0.0, data["scale"][1])
    normal_u = g.vmath("SCALE", normal)
    g.link(g.vmath("DOT_PRODUCT", du, normal), normal_u.node.inputs["Scale"])
    projected_u = g.vmath("SUBTRACT", du, normal_u)
    tangent = g.vmath("NORMALIZE", g.mix(
        "VECTOR", projected_u, projected_fallback,
        g.math("LESS_THAN", g.vmath("LENGTH", projected_u), 1e-12)))
    normal_v = g.vmath("SCALE", normal)
    g.link(g.vmath("DOT_PRODUCT", dv, normal), normal_v.node.inputs["Scale"])
    projected_v = g.vmath("SUBTRACT", dv, normal_v)
    normalized_v = g.vmath("NORMALIZE", projected_v)
    handedness_dot = g.vmath(
        "DOT_PRODUCT", g.vmath("CROSS_PRODUCT", tangent, normalized_v), normal)
    handedness = g.mix(
        "FLOAT", 1.0, -1.0, g.math("LESS_THAN", handedness_dot, 0.0))
    handedness = g.mix(
        "FLOAT", handedness, 1.0,
        g.math("LESS_THAN", g.vmath("LENGTH", projected_v), 1e-12))
    bitangent = g.vmath("CROSS_PRODUCT", normal, tangent)
    bitangent = g.vmath("SCALE", bitangent)
    g.link(handedness, bitangent.node.inputs["Scale"])
    return tangent, g.vmath("NORMALIZE", bitangent), normal


def _macro_fallback_tangent(g, normal):
    axis_z = g.math("GREATER_THAN", g.math("ABSOLUTE", g.separate(normal)[0]), 0.9)
    fallback_axis = g.combine((g.math("SUBTRACT", 1.0, axis_z), 0.0, axis_z))
    normal_component = g.vmath("SCALE", normal)
    g.link(g.vmath("DOT_PRODUCT", fallback_axis, normal),
           normal_component.node.inputs["Scale"])
    return g.vmath("SUBTRACT", fallback_axis, normal_component)


def _normal_map_basis(g, uv_map, tangent_normal):
    encoded = tuple(component * 0.5 + 0.5 for component in tangent_normal)
    normal_map = g.new("ShaderNodeNormalMap", "Macro Normal UV Basis", uv_map=uv_map)
    g.link(encoded, normal_map.inputs["Color"])
    return g.vmath("NORMALIZE", normal_map.outputs["Normal"])


def _layer_normal_world(g, tangent_normal, normal_param, scale):
    geometry_normal = g.new("ShaderNodeNewGeometry", "Layer Geometric Normal").outputs["Normal"]
    if normal_param is None or normal_param.image is None:
        return geometry_normal
    components = g.separate(tangent_normal)
    flip = g.mix("FLOAT", 1.0, -1.0, g.math("LESS_THAN", scale, 0.0))
    tangent_normal = g.combine((
        g.math("MULTIPLY", components[0], flip),
        g.math("MULTIPLY", components[1], flip),
        components[2],
    ))
    encoded = g.vmath("MULTIPLY_ADD", tangent_normal, (0.5, 0.5, 0.5), (0.5, 0.5, 0.5))
    uv_map = g.uv_map_name(normal_param.tex_coord)
    normal_map = g.new("ShaderNodeNormalMap", "Layer Normal World", uv_map=uv_map)
    g.link(encoded, normal_map.inputs["Color"])
    return normal_map.outputs["Normal"]


def _macro_normal_apply(g, base_world, layer_index, data, frame, macro_xy):
    if layer_index >= len(data["layer_influence"]):
        return base_world
    tangent_axis, bitangent_axis, normal_axis = frame
    base = g.combine(tuple(
        g.vmath("DOT_PRODUCT", base_world, axis)
        for axis in (tangent_axis, bitangent_axis, normal_axis)
    ))
    influence = data["strength"] * data["layer_influence"][layer_index]
    x = g.math("MULTIPLY", macro_xy[0], influence)
    y = g.math("MULTIPLY", macro_xy[1], influence)
    z_squared = g.math(
        "MAXIMUM", 0.0,
        g.math("SUBTRACT", 1.0,
               g.math("ADD", g.math("MULTIPLY", x, x), g.math("MULTIPLY", y, y))))
    z = g.math("SQRT", z_squared)
    detail = g.combine((x, y, z))

    base = g.vmath("NORMALIZE", base)
    tangent = g.vmath("ADD", base, (0.0, 0.0, 1.0))
    reoriented_detail = g.vmath("MULTIPLY", detail, (-1.0, -1.0, 1.0))
    dot = g.vmath("DOT_PRODUCT", tangent, reoriented_detail)
    tangent_term = g.vmath("SCALE", tangent)
    g.link(dot, tangent_term.node.inputs["Scale"])
    tangent_z = g.separate(tangent)[2]
    detail_term = g.vmath("SCALE", reoriented_detail)
    g.link(tangent_z, detail_term.node.inputs["Scale"])
    candidate = g.vmath("SUBTRACT", tangent_term, detail_term)
    tangent_length = g.vmath("LENGTH", tangent)
    candidate_length = g.vmath("LENGTH", candidate)
    degenerate = g.math(
        "MAXIMUM", g.math("LESS_THAN", tangent_length, 1e-8),
        g.math("LESS_THAN", candidate_length, 1e-8))
    result = g.mix("VECTOR", g.vmath("NORMALIZE", candidate), base, degenerate)
    world_terms = [
        g.vmath("SCALE", axis) for axis in (tangent_axis, bitangent_axis, normal_axis)
    ]
    for component, term in zip(g.separate(result), world_terms):
        g.link(component, term.node.inputs["Scale"])
    return g.vmath("NORMALIZE", g.vmath(
        "ADD", g.vmath("ADD", world_terms[0], world_terms[1]), world_terms[2]))


def _thin_fresnel(g, b, tint_a, tint_b, transparency, ior, base_alpha):
    f = g.schlick(g.fresnel_c(g.shading_normal(b)), g.f0_from_ior(ior))
    g.link(g.mix("RGBA", tint_a, tint_b, f), b.inputs["Base Color"])
    cover = g.math("SUBTRACT", 1.0, g.math("MULTIPLY", transparency, g.math("SUBTRACT", 1.0, f)), clamp=True)
    g.link(g.math("MULTIPLY", cover, base_alpha) if base_alpha is not None else cover, b.inputs["Alpha"])


def _glass(g):
    b = g.bsdf()
    alpha = g.source("Alpha")
    _thin_fresnel(g, b, g.vec("glass_tint"), g.vec("reflection_tint"), g.num("transparency"), g.num("ior"), alpha)
    return b


def _water(g):
    vel = g.vec("uv_velocity")
    time = g.new("ShaderNodeValue", "Time").outputs[0]
    fc = g._driver(time, "render.fps", id_type="SCENE", id_=bpy.context.scene, expression="frame / v")
    del fc
    g.uv_xform = lambda uv: g.vmath("FRACTION", g.vmath("MULTIPLY_ADD", vel, g.combine((time, time, 0.0)), uv))
    b = g.bsdf()
    _thin_fresnel(g, b, g.vec("water_tint"), (1.0, 1.0, 1.0, 1.0), g.num("transparency"), g.num("ior"), None)
    return b


def _vehicle_paint(g):
    b = g.bsdf()
    f = g.schlick(g.fresnel_c(g.shading_normal(b)), 0.04)
    k = g.math("MULTIPLY", f, g.num("edge_tint_strength"))
    g.link(g.mix("RGBA", g.source("Base Color"), g.vec("edge_tint"), k), b.inputs["Base Color"])
    g.link(g.num("clearcoat"), b.inputs["Coat Weight"])
    g.link(g.num("clearcoat_roughness"), b.inputs["Coat Roughness"])
    b.inputs["Coat IOR"].default_value = 1.5
    return b


def _skin(g):
    b = g.bsdf()
    s = g.num("subsurface_strength")
    tint = g.vec("subsurface_color")
    g.link(g.mix("RGBA", g.source("Base Color"), tint, s), b.inputs["Base Color"])
    g.link(s, b.inputs["Subsurface Weight"])
    g.link(tint, b.inputs["Subsurface Radius"])
    _detail_normal(g, b, "detail_normal")
    return b


def _fiber(g, b, tex_name, weight):
    color = g.vec("fiber_tint")
    t = g.tex(tex_name)
    if t is not None:
        color = g.vmath("MULTIPLY", color, g.combine((g.red(t),) * 3))
    g.link(weight, b.inputs["Anisotropic"])
    g.link(color, b.inputs["Specular Tint"])
    tan = g.new("ShaderNodeTangent", "Tangent", direction_type="UV_MAP")
    g.link(tan.outputs["Tangent"], b.inputs["Tangent"])


def _fur(g):
    b = g.bsdf()
    _fiber(g, b, "fur_detail", g.math("MULTIPLY", g.num("anisotropy"),
                                      g.math("SUBTRACT", 1.0, g.num("fiber_roughness")), clamp=True))
    return b


def _fabric(g):
    b = g.bsdf()
    _fiber(g, b, "fiber_detail", g.math("MULTIPLY", g.num("fiber_strength"), g.num("anisotropy"), clamp=True))
    _detail_normal(g, b, "detail_normal")
    return b


def _feather(g):
    b = g.bsdf()
    _detail_normal(g, b, "detail_normal")
    c = g.fresnel_c(g.shading_normal(b))
    f = g.math("POWER", g.math("SUBTRACT", 1.0, c), 5.0)
    sheen = g.vmath("SCALE", g.vec("sheen_tint"))
    g.link(g.math("MULTIPLY", g.num("sheen_strength"), f), sheen.node.inputs["Scale"])
    color = g.vmath("MAXIMUM", g.vmath("ADD", g.source("Base Color"), sheen), (0.0, 0.0, 0.0))
    g.link(color, b.inputs["Base Color"])
    return b


def _scales(g):
    b = g.bsdf()
    color = g.source("Base Color")
    t = g.tex("detail_texture")
    if t is not None:
        color = g.vmath("MULTIPLY", color, t.outputs["Color"])
    g.link(color, b.inputs["Base Color"])
    g.link(g.num("scale_metallic"), b.inputs["Metallic"])
    # Principled F0 = 0.08 * level at IOR 1.5, so F0 = mix(0.04, 0.08, s) gives level = 0.5 + 0.5*s.
    b.inputs["IOR"].default_value = 1.5
    g.link(g.math("MULTIPLY_ADD", g.num("specular_strength"), 0.5, 0.5), b.inputs["Specular IOR Level"])
    nt = g.tex("scale_normal")
    if nt is not None:
        g.combine_normals(b, g.normal_from_tex(nt))
    return b


def _foliage(g):
    b = g.bsdf()
    base = g.source("Base Color")
    back = g.new("ShaderNodeNewGeometry", "Backfacing").outputs["Backfacing"]
    k = g.math("MULTIPLY", back, g.num("transmission"))
    g.link(g.mix("RGBA", base, g.vmath("MULTIPLY", base, g.vec("backface_tint")), k), b.inputs["Base Color"])
    return b


def _vertex_color(g, name="COLOR_0"):
    """Return a vertex color layer, using the profile default when it is absent."""
    has_attribute = any(
        obj.type == "MESH" and g.mat.name in obj.data.materials
        and obj.data.color_attributes.get(name) is not None
        for obj in bpy.data.objects
    )
    if not has_attribute:
        return (0.0, 1.0, 1.0, 0.0) if name == "COLOR_0" else (0.0, 0.0, 0.0, 0.0)
    node = g.new("ShaderNodeVertexColor", name, layer_name=name)
    separate = g.new("ShaderNodeSeparateColor", f"{name} Channels")
    g.link(node.outputs["Color"], separate.inputs[0])
    return (*tuple(separate.outputs[name] for name in ("Red", "Green", "Blue")), node.outputs["Alpha"])


def _socket_source(g, socket):
    return _from(socket) if socket.is_linked else socket.default_value


def _set_input(g, socket, value):
    for link in list(socket.links):
        g.nt.links.remove(link)
    if isinstance(value, bpy.types.NodeSocket):
        g.nt.links.new(value, socket)
    else:
        socket.default_value = value


def _apply_color1_masks(g, bsdf):
    effects = K.COLOR1_CONTRACTS.get(g.a.shader)
    if not K.has_color1_profile(g.a.shader, g.a.shader_version) or effects is None:
        return bsdf
    masks = _vertex_color(g, "COLOR_1")
    edge_wear_profile = (
        g.a.shader == "CORE" and g.a.shader_version == K.SHADER_PROFILE_EDGE_WEAR)
    edge_signal = _edge_wear_signal(g) if edge_wear_profile else None
    for channel, effect in zip(K.SHADER_MASK_CHANNELS, effects):
        index = K.SHADER_MASK_CHANNELS.index(channel)
        if edge_wear_profile and channel == "G":
            runtime = g.new("ShaderNodeObjectInfo", "Per-instance Dirt Amount").outputs["Random"]
            mask = g.math("MULTIPLY", masks[index], runtime, clamp=True)
        elif edge_wear_profile and channel == "B":
            amount = g.new("ShaderNodeAttribute", "Per-instance Wear Amount",
                           attribute_type="OBJECT", attribute_name=PREVIEW_WEAR_AMOUNT).outputs["Fac"]
            mask = g.math("MULTIPLY", masks[index], edge_signal, clamp=True)
            mask = g.math("MULTIPLY", mask, amount, clamp=True)
            mask = g.math("MULTIPLY", mask, _wear_pattern(g), clamp=True)
        else:
            mask = g.math(
                "MULTIPLY", masks[index], g.num(f"color1_{channel.lower()}_strength"), clamp=True)
        op = effect["op"]
        if op == "layer":
            continue
        if op == "surface":
            suffix = channel.lower()
            color = g.vec(f"color1_{suffix}_color")
            texture = g.tex(f"color1_{suffix}_texture")
            if texture is not None:
                color = g.vmath("MULTIPLY", color, texture.outputs["Color"])
            base_color = _socket_source(g, bsdf.inputs["Base Color"])
            g.link(g.mix("RGBA", base_color, color, mask), bsdf.inputs["Base Color"])
            for socket_name, parameter in (
                ("Metallic", f"color1_{suffix}_metallic"),
                ("Roughness", f"color1_{suffix}_roughness"),
            ):
                current = _socket_source(g, bsdf.inputs[socket_name])
                g.link(g.mix("FLOAT", current, g.scalar_map_factor(parameter), mask), bsdf.inputs[socket_name])
            if texture is not None:
                current_alpha = _socket_source(g, bsdf.inputs["Alpha"])
                overlay_alpha = g.math("MULTIPLY", current_alpha, texture.outputs["Alpha"])
                g.link(g.mix("FLOAT", current_alpha, overlay_alpha, mask), bsdf.inputs["Alpha"])
            normal_texture = g.tex(f"color1_{suffix}_normal")
            if normal_texture is not None:
                normal = g.normal_from_tex(normal_texture)
                blended = g.mix("VECTOR", g.shading_normal(bsdf), normal, mask)
                g.link(g.vmath("NORMALIZE", blended), bsdf.inputs["Normal"])
        elif op == "factor":
            socket = bsdf.inputs[effect["target"]]
            current = _socket_source(g, socket)
            g.link(g.mix("FLOAT", current, g.num(f"color1_{channel.lower()}_value"), mask), socket)
        elif op == "multiply":
            socket = bsdf.inputs[effect["target"]]
            current = _socket_source(g, socket)
            multiplier = g.mix("FLOAT", 1.0, g.num(f"color1_{channel.lower()}_value"), mask)
            g.link(g.math("MULTIPLY", current, multiplier), socket)
        elif op == "coverage":
            socket = bsdf.inputs[effect["target"]]
            current = _socket_source(g, socket)
            g.link(g.math("MULTIPLY", current, mask), socket)
        elif op == "color":
            socket = bsdf.inputs[effect["target"]]
            current = _socket_source(g, socket)
            g.link(g.mix("RGBA", current, g.vec(f"color1_{channel.lower()}_color"), mask), socket)
        elif op == "contrast":
            socket = bsdf.inputs["Base Color"]
            current = _socket_source(g, socket)
            value = g.num(f"color1_{channel.lower()}_value")
            factors = g.combine((value, value, value))
            centered = g.vmath("SUBTRACT", current, (0.5, 0.5, 0.5))
            scaled = g.vmath("MULTIPLY", centered, factors)
            contrasted = g.vmath("ADD", scaled, (0.5, 0.5, 0.5))
            contrasted = g.vmath(
                "MINIMUM", g.vmath("MAXIMUM", contrasted, (0.0, 0.0, 0.0)), (1.0, 1.0, 1.0))
            g.link(g.mix("RGBA", current, contrasted, mask), socket)
        elif op == "normal":
            texture = g.tex(f"color1_{channel.lower()}_normal")
            if texture is not None:
                current = g.shading_normal(bsdf)
                normal = g.normal_from_tex(texture)
                blended = g.mix("VECTOR", current, normal, mask)
                g.link(g.vmath("NORMALIZE", blended), bsdf.inputs["Normal"])
    return bsdf


def _wear_pattern(g):
    coordinates = g.new("ShaderNodeTexCoord", "Wear Pattern Coordinates")
    noise = g.new("ShaderNodeTexNoise", "Chipped Wear Pattern")
    g.link(coordinates.outputs["Generated"], noise.inputs["Vector"])
    noise.inputs["Scale"].default_value = 24.0
    noise.inputs["Detail"].default_value = 2.0
    noise.inputs["Roughness"].default_value = 0.7
    return g.math("MULTIPLY", g.math("SUBTRACT", noise.outputs["Fac"], 0.42), 8.0, clamp=True)


def _edge_wear_signal(g):
    geometry = g.new("ShaderNodeNewGeometry", "Convex Curvature")
    pointiness = geometry.outputs.get("Pointiness")
    if pointiness is None:
        raise RuntimeError("Blender Geometry node does not expose Pointiness for the edge-wear preview")
    convexity = g.math(
        "MULTIPLY", g.math("SUBTRACT", pointiness, 0.5), 16.0, clamp=True)
    bevel = g.new("ShaderNodeBevel", "Local Edge Detection", samples=8)
    bevel.inputs["Radius"].default_value = 0.08
    local_edge = g.vmath("DISTANCE", geometry.outputs["Normal"], bevel.outputs["Normal"])
    convexity = g.math("MULTIPLY", convexity, g.math("MULTIPLY", local_edge, 8.0, clamp=True), clamp=True)
    normal_edge = _normal_map_edge(g)
    return g.math("MAXIMUM", convexity, normal_edge, clamp=True)


def _normal_map_edge(g):
    source = slot_texture_node(g.mat, "NORMAL")
    normal_node = normal_map_node(g.mat)
    if source is None or source.image is None or normal_node is None:
        return 0.0
    width, height = source.image.size[:2]
    if width < 1 or height < 1:
        return 0.0
    uv = g.clone(source.inputs["Vector"])
    if uv is None:
        uv = g.new("ShaderNodeTexCoord", "Normal Edge Coordinates").outputs["Generated"]
    strength = g.clone(normal_node.inputs["Strength"])
    if strength is None:
        strength = normal_node.inputs["Strength"].default_value

    def decode(color):
        tangent = g.vmath("MULTIPLY_ADD", color, (2.0, 2.0, 2.0), (-1.0, -1.0, -1.0))
        scaled = g.mix("VECTOR", (0.0, 0.0, 1.0), tangent, strength)
        return g.vmath("NORMALIZE", scaled)

    center = decode(source.outputs["Color"])
    neighbors = []
    for label, offset in (
        ("U+", (1.0 / width, 0.0, 0.0)),
        ("U-", (-1.0 / width, 0.0, 0.0)),
        ("V+", (0.0, 1.0 / height, 0.0)),
        ("V-", (0.0, -1.0 / height, 0.0)),
    ):
        tex = g.new("ShaderNodeTexImage", f"Normal Edge Sample {label}")
        tex.image = source.image
        tex.interpolation = source.interpolation
        tex.extension = source.extension
        g.link(g.vmath("ADD", uv, offset), tex.inputs["Vector"])
        neighbors.append(g.vmath("DISTANCE", center, decode(tex.outputs["Color"])))
    difference = neighbors[0]
    for neighbor in neighbors[1:]:
        difference = g.math("MAXIMUM", difference, neighbor)
    return g.math("MULTIPLY", difference, 0.5, clamp=True)


def _copy_principled(g, source, name):
    target = g.new("ShaderNodeBsdfPrincipled", name)
    for attr in ("distribution", "subsurface_method"):
        if hasattr(source, attr) and hasattr(target, attr):
            setattr(target, attr, getattr(source, attr))
    for input_socket in source.inputs:
        target_socket = target.inputs.get(input_socket.name)
        if target_socket is None:
            continue
        if input_socket.is_linked:
            for link in input_socket.links:
                g.nt.links.new(link.from_socket, target_socket)
        elif hasattr(input_socket, "default_value") and hasattr(target_socket, "default_value"):
            target_socket.default_value = input_socket.default_value
    return target


def _apply_vertex_controls(g, bsdf):
    a = g.a
    if not a.vertex_controls_enabled:
        return bsdf

    color0 = _vertex_color(g)
    red, green, blue, alpha = color0
    tint_offset = g.new("ShaderNodeValue", "Tint Offset").outputs[0]
    tint_offset.default_value = float(a.tint_offset)
    g._driver(tint_offset, "adm.tint_offset")
    normal_multiplier = g.new("ShaderNodeValue", "Normal Multiplier").outputs[0]
    normal_multiplier.default_value = float(a.normal_multiplier)
    g._driver(normal_multiplier, "adm.normal_multiplier")
    reflection_multiplier = g.new("ShaderNodeValue", "Reflection Multiplier").outputs[0]
    reflection_multiplier.default_value = float(a.reflection_multiplier)
    g._driver(reflection_multiplier, "adm.reflection_multiplier")
    wetness_offset = g.new("ShaderNodeValue", "Wetness Offset").outputs[0]
    wetness_offset.default_value = float(a.wetness_offset)
    g._driver(wetness_offset, "adm.wetness_offset")

    base_color = _socket_source(g, bsdf.inputs["Base Color"])
    base_parts = g.new("ShaderNodeSeparateColor", "Base Color Channels")
    g.link(base_color, base_parts.inputs[0])
    base_metallic = _socket_source(g, bsdf.inputs["Metallic"])
    base_ior = _socket_source(g, bsdf.inputs["IOR"])
    base_specular = _socket_source(g, bsdf.inputs["Specular IOR Level"])
    base_alpha = _socket_source(g, bsdf.inputs["Alpha"])
    palette_alpha = 1.0
    palette_rgb = None
    palette = a.vertex_tint_palette
    if palette is not None and palette.size[0] > 0 and palette.size[1] > 0:
        count = int(palette.size[0])
        # Only the top image row is the palette; Blender texture V grows upwards.
        first_row_v = 1.0 - 0.5 / int(palette.size[1])
        position = g.math("MULTIPLY_ADD", red, float(count), tint_offset)
        index = g.math("FLOOR", g.math("MINIMUM", g.math("MAXIMUM", position, 0.0), float(count - 1)))
        u = g.math("DIVIDE", g.math("ADD", index, 0.5), float(count))
        sample = g.new("ShaderNodeTexImage", "Tint Palette", interpolation="Closest", extension="CLIP")
        sample.image = palette
        g.link(g.combine((u, first_row_v, 0.0)), sample.inputs["Vector"])
        palette_parts = g.new("ShaderNodeSeparateColor", "Palette Channels")
        g.link(sample.outputs["Color"], palette_parts.inputs[0])
        palette_rgb = tuple(palette_parts.outputs[name] for name in ("Red", "Green", "Blue"))
        palette_alpha = sample.outputs["Alpha"]

    if palette_rgb is None:
        tinted_rgb = tuple(base_parts.outputs[name] for name in ("Red", "Green", "Blue"))
    elif a.vertex_tint_mode == "REPLACE":
        tinted_rgb = palette_rgb
    else:
        tinted_rgb = tuple(g.math("MULTIPLY", base_parts.outputs[name], value)
                           for name, value in zip(("Red", "Green", "Blue"), palette_rgb))
        base_alpha = g.math("MULTIPLY", base_alpha, palette_alpha)

    tinted_base_color = g.combine(tinted_rgb)
    wetness = g.math("ADD", alpha, wetness_offset, clamp=True)
    color_scale = g.math("SUBTRACT", 1.0, g.math("MULTIPLY", wetness, 0.15))
    g.link(g.combine(tuple(g.math("MULTIPLY", component, color_scale) for component in tinted_rgb)),
           bsdf.inputs["Base Color"])
    g.link(base_alpha, bsdf.inputs["Alpha"])

    base_roughness = _socket_source(g, bsdf.inputs["Roughness"])
    wet_roughness = g.math("MINIMUM", base_roughness, 0.10)
    g.link(g.mix("FLOAT", base_roughness, wet_roughness, wetness), bsdf.inputs["Roughness"])

    normal_strength = g.math("MULTIPLY", green, normal_multiplier, clamp=True)
    for node in list(g.nt.nodes):
        if node.type == "NORMAL_MAP" and node.name.startswith(PREVIEW_PREFIX):
            base_strength = float(node.inputs["Strength"].default_value)
            node.inputs["Strength"].default_value = 1.0
            scaled_strength = g.math("MULTIPLY", normal_strength, base_strength, clamp=True)
            g.link(scaled_strength, node.inputs["Strength"])

    reflectivity = g.math("MULTIPLY", blue, reflection_multiplier, clamp=True)
    ior_ratio = g.math("DIVIDE", g.math("SUBTRACT", base_ior, 1.0), g.math("ADD", base_ior, 1.0))
    dielectric_f0 = g.math("MULTIPLY", g.math("POWER", ior_ratio, 2.0),
                           g.math("MULTIPLY", base_specular, 2.0), clamp=True)
    dielectric_reflectance = g.math("MULTIPLY", dielectric_f0, reflectivity, clamp=True)
    metal_reflectance = g.vmath("SCALE", tinted_base_color)
    g.link(reflectivity, metal_reflectance.node.inputs["Scale"])

    water_f0 = ((1.333 - 1.0) / (1.333 + 1.0)) ** 2
    coat_scale = (1.0 - water_f0) ** 2
    dielectric_coat = g.math("MULTIPLY_ADD", dielectric_reflectance, coat_scale, water_f0)
    dielectric_wet_f0 = g.mix("FLOAT", dielectric_reflectance, dielectric_coat, wetness)
    metal_coat = g.vmath("MULTIPLY_ADD", metal_reflectance, (coat_scale,) * 3, (water_f0,) * 3)
    metal_wet_f0 = g.mix("VECTOR", metal_reflectance, metal_coat, wetness)

    dielectric = _copy_principled(g, bsdf, "Dielectric F0")
    metal = _copy_principled(g, bsdf, "Metallic F0")
    f0_root = g.math("SQRT", dielectric_wet_f0)
    dielectric_ior = g.math("DIVIDE", g.math("ADD", 1.0, f0_root),
                            g.math("SUBTRACT", 1.0, f0_root))
    _set_input(g, dielectric.inputs["Metallic"], 0.0)
    _set_input(g, dielectric.inputs["IOR"], dielectric_ior)
    _set_input(g, dielectric.inputs["Specular IOR Level"], 0.5)
    _set_input(g, metal.inputs["Metallic"], 1.0)
    _set_input(g, metal.inputs["Base Color"], metal_wet_f0)
    mix = g.new("ShaderNodeMixShader", "Metallic F0 Mix")
    g.link(base_metallic, mix.inputs["Fac"])
    g.link(dielectric.outputs["BSDF"], mix.inputs[1])
    g.link(metal.outputs["BSDF"], mix.inputs[2])
    return mix


BUILDERS = {
    "BRICK": _brick, "CONCRETE": _concrete, "ROOF": _roof, "BARK": _bark, "ROCK": _rock,
    "TERRAIN_4": _terrain, "TWO_LAYER": _terrain, "GLASS": _glass, "WATER": _water, "VEHICLE_PAINT": _vehicle_paint,
    "SKIN": _skin, "FUR": _fur, "FABRIC": _fabric, "FEATHER": _feather, "SCALES": _scales,
    "FOLIAGE": _foliage,
}


def displacement_preview_active(mat):
    """Return True when Cycles geometric displacement preview should be wired."""
    if mat is None:
        return False
    a = mat.adm
    return (
        bool(a.displacement_authored)
        and bool(a.displacement_enabled)
        and a.displacement_geometry_state == "BASE"
        and a.displacement_image is not None
    )


def _wire_displacement(g, out):
    if not displacement_preview_active(g.mat) or out is None:
        return None
    a = g.a
    tex = g.new("ShaderNodeTexImage", "Displacement Texture")
    tex.image = a.displacement_image
    g.link(g.uv(int(a.displacement_tex_coord)), tex.inputs["Vector"])
    if a.displacement_channel == "A":
        sample = tex.outputs["Alpha"]
    else:
        parts = g.new("ShaderNodeSeparateColor", "Displacement Channel")
        g.link(tex.outputs["Color"], parts.inputs[0])
        sample = parts.outputs[{"R": "Red", "G": "Green", "B": "Blue"}[a.displacement_channel]]
    if a.displacement_invert:
        sample = g.math("SUBTRACT", 1.0, sample)
    centered = g.math("SUBTRACT", sample, float(a.displacement_reference_height))
    scaled = g.math("MULTIPLY", centered, float(a.displacement_scale_meters))
    max_m = float(a.displacement_max_meters)
    clamped = g.math("MINIMUM", g.math("MAXIMUM", scaled, -max_m), max_m)
    disp = g.new("ShaderNodeDisplacement", "Material Displacement")
    disp.space = "OBJECT"
    disp.inputs["Midlevel"].default_value = 0.0
    disp.inputs["Scale"].default_value = 1.0
    g.link(clamped, disp.inputs["Height"])
    g.nt.links.new(disp.outputs["Displacement"], out.inputs["Displacement"])
    if hasattr(g.mat, "displacement_method"):
        g.mat.displacement_method = "DISPLACEMENT"
    return disp


def apply_displacement(mat, out):
    """Wire Cycles ShaderNodeDisplacement into ``out`` when dynamic displacement is active."""
    if mat is None or mat.node_tree is None or out is None or not displacement_preview_active(mat):
        return None
    return _wire_displacement(_Graph(mat), out)


def _material_system_report(mat, messages):
    key = "_adm_material_system_preview_diagnostic"
    if messages:
        mat[key] = "; ".join(messages)
    elif key in mat:
        del mat[key]


def _layered_material_system_preview(g, payload, resolution):
    layers = payload["family"].get("layers", [])
    if not layers:
        _material_system_report(g.mat, ["Layered Surface has no active layers"])
        return None

    messages = []
    texture_records = {
        item.parameter_path: item for item in g.mat.adm.material_system_textures
    }
    texture_cache = {}

    def material_texture(path):
        if path in texture_cache:
            return texture_cache[path]
        record = texture_records.get(path)
        if record is None:
            messages.append("texture mapping is missing: " + path)
            texture_cache[path] = None
            return None
        if record.image is None:
            messages.append("texture image is unavailable: " + path)
            texture_cache[path] = None
            return None
        try:
            sampler = json.loads(record.sampler_json) if record.sampler_json else {}
        except (TypeError, ValueError):
            messages.append("invalid texture sampler: " + path)
            sampler = {}
        if not isinstance(sampler, dict):
            messages.append("invalid texture sampler: " + path)
            sampler = {}
        if sampler.get("minFilter", "LINEAR") != sampler.get("magFilter", "LINEAR"):
            messages.append("min/mag filters use one Blender interpolation mode: " + path)
        if sampler.get("wrapS", "REPEAT") != sampler.get("wrapT", "REPEAT"):
            messages.append("texture uses one wrap mode for both axes: " + path)
        if sampler.get("extensions"):
            messages.append("sampler extensions are not previewed: " + path)
        texture = g.new("ShaderNodeTexImage", "Material System " + path)
        texture.image = record.image
        texture.interpolation = (
            "Closest" if sampler.get("magFilter") == "NEAREST" else "Linear"
        )
        texture.extension = {
            "CLAMP_TO_EDGE": "EXTEND",
            "MIRRORED_REPEAT": "MIRROR",
        }.get(sampler.get("wrapS", "REPEAT"), "REPEAT")
        g.link(g.uv(record.tex_coord), texture.inputs["Vector"])
        texture_cache[path] = texture
        return texture

    def layer_texture(index, parameter_id):
        path = "family.layers[%d].parameters.%s" % (index, parameter_id)
        return material_texture(path)

    def multiply_color(factor, texture):
        separate = g.new("ShaderNodeSeparateColor", "Layer Texture RGB")
        g.link(texture.outputs["Color"], separate.inputs[0])
        combined = g.new("ShaderNodeCombineColor", "Layer Texture Factor", mode="RGB")
        for component, channel in enumerate(("Red", "Green", "Blue")):
            g.link(
                g.math("MULTIPLY", factor[component], separate.outputs[channel]),
                combined.inputs[channel],
            )
        return combined.outputs["Color"]

    def multiply_scalar(factor, texture, label):
        separate = g.new("ShaderNodeSeparateColor", label + " Channel")
        g.link(texture.outputs["Color"], separate.inputs[0])
        return g.math("MULTIPLY", factor, separate.outputs["Red"])

    supported_layer_features = [
        feature for feature in resolution["features"]
        if feature["id"] == "adm.feature.vertex_masks"
    ]
    feature_fallbacks = [
        item["featureId"] + " (" + item["reason"] + ")"
        for item in resolution["fallbacks"]
    ]
    if feature_fallbacks:
        messages.append("optional features omitted: " + ", ".join(feature_fallbacks))
    if resolution["resourceFallbacks"]:
        messages.append("runtime resource fallbacks applied")

    bindings = payload["vertexBindings"]
    layer_weights = {}
    for binding in bindings:
        if binding["semantic"] != "LAYER_WEIGHT":
            messages.append("unsupported vertex semantic omitted: " + binding["semantic"])
            continue
        layer_id = binding["layerId"]
        if layer_id in layer_weights:
            _material_system_report(g.mat, ["layer has multiple vertex weight bindings"])
            return None
        layer_weights[layer_id] = (
            binding["attribute"], {"R": 0, "G": 1, "B": 2, "A": 3}[binding["channel"]]
        )

    weight_feature = supported_layer_features[0] if supported_layer_features else None
    if len(supported_layer_features) > 1:
        messages.append("only the first vertex_masks instance is previewed")

    vertex_values = {}
    for attribute, _channel in layer_weights.values():
        if attribute not in vertex_values:
            vertex_values[attribute] = _vertex_color(g, attribute)
    raw_weights = []
    for layer in layers:
        source = layer_weights.get(layer["id"])
        raw_weights.append(
            vertex_values[source[0]][source[1]] if source is not None else 0.0
        )
    weight_parameters = weight_feature["parameters"] if weight_feature else {}
    mode = weight_parameters.get("weight_mode", "VERTEX_ONLY")
    normalization = weight_parameters.get("normalization", "NORMALIZE_SUM")
    zero_sum_behavior = weight_parameters.get(
        "zero_sum_behavior", "FIRST_STABLE_LAYER"
    )

    def normalize_weights(weights):
        bounded = []
        for weight in weights:
            weight = g.math("MAXIMUM", weight, 0.0)
            if normalization == "CLAMP":
                weight = g.math("MINIMUM", weight, 1.0)
            bounded.append(weight)
        total = bounded[0]
        for weight in bounded[1:]:
            total = g.math("ADD", total, weight)
        empty = g.math("LESS_THAN", total, 1e-8)
        safe_total = g.math("MAXIMUM", total, 1e-8)
        non_empty = g.math("SUBTRACT", 1.0, empty)
        fallback = (
            g.math("DIVIDE", empty, len(bounded))
            if zero_sum_behavior == "UNWEIGHTED"
            else empty
        )
        return [
            g.math(
                "ADD",
                g.math("MULTIPLY", g.math("DIVIDE", weight, safe_total), non_empty),
                fallback if index == 0 or zero_sum_behavior == "UNWEIGHTED" else 0.0,
            )
            for index, weight in enumerate(bounded)
        ]

    normalized_weights = normalize_weights(raw_weights)
    texture_sample = None
    texture_ref = weight_parameters.get("weight_texture")
    if mode != "VERTEX_ONLY":
        if texture_ref is None:
            messages.append(
                "vertex_masks mode %s has no weight_texture; vertex weights are used" % mode
            )
        else:
            feature_index = next(
                index for index, item in enumerate(payload["features"])
                if item["instanceId"] == weight_feature["instanceId"]
            )
            path = "features[%d].parameters.weight_texture" % feature_index
            texture_sample = material_texture(path)
            if texture_sample is not None:
                separate = g.new("ShaderNodeSeparateColor", "Layer Weight Texture Channels")
                g.link(texture_sample.outputs["Color"], separate.inputs[0])
                texture_channels = [
                    separate.outputs["Red"],
                    separate.outputs["Green"],
                    separate.outputs["Blue"],
                    texture_sample.outputs["Alpha"],
                ]
                if mode == "TEXTURE_RGB_IMPLICIT":
                    implicit = g.math(
                        "SUBTRACT",
                        1.0,
                        g.math(
                            "ADD",
                            g.math(
                                "ADD",
                                texture_channels[0],
                                texture_channels[1],
                            ),
                            texture_channels[2],
                        ),
                    )
                    texture_channels[3] = g.math("MAXIMUM", implicit, 0.0)
                normalized_texture = normalize_weights(
                    texture_channels[:len(layers)]
                )
                strength = weight_parameters.get("strength", 1.0)
                if mode in ("TEXTURE_RGBA", "TEXTURE_RGB_IMPLICIT"):
                    combined = [
                        g.math(
                            "ADD",
                            g.math("MULTIPLY", base, 1.0 - strength),
                            g.math("MULTIPLY", control, strength),
                        )
                        for base, control in zip(normalized_weights, normalized_texture)
                    ]
                elif mode == "VERTEX_MULTIPLY":
                    multiplied = normalize_weights(
                        [
                            g.math("MULTIPLY", base, control)
                            for base, control in zip(
                                normalized_weights, normalized_texture
                            )
                        ]
                    )
                    combined = [
                        g.math(
                            "ADD",
                            g.math("MULTIPLY", base, 1.0 - strength),
                            g.math("MULTIPLY", product, strength),
                        )
                        for base, product in zip(normalized_weights, multiplied)
                    ]
                elif mode == "VERTEX_OVERRIDE":
                    override_mask = weight_parameters.get(
                        "override_mask", [1.0, 1.0, 1.0, 1.0]
                    )
                    combined = [
                        g.math(
                            "ADD",
                            g.math(
                                "MULTIPLY",
                                base,
                                1.0 - strength * override_mask[index],
                            ),
                            g.math(
                                "MULTIPLY",
                                control,
                                strength * override_mask[index],
                            ),
                        )
                        for index, (base, control) in enumerate(
                            zip(normalized_weights, normalized_texture)
                        )
                    ]
                else:
                    combined = [
                        g.math(
                            "MULTIPLY",
                            base,
                            g.math(
                                "ADD",
                                1.0 - strength,
                                g.math(
                                    "MULTIPLY",
                                    strength * len(layers),
                                    control,
                                ),
                            ),
                        )
                        for base, control in zip(
                            normalized_weights, normalized_texture
                        )
                    ]
                normalized_weights = normalize_weights(combined)

    height_feature = next(
        (item for item in resolution["features"]
         if item["id"] == "adm.feature.height_blending"),
        None,
    )
    height_enabled = bool(
        height_feature and height_feature["parameters"].get("enabled", False)
    )
    has_authored_height = any(
        layer["parameters"].get("height_texture") is not None
        for layer in layers
    )
    height_textures = []
    height_samples = []
    for index, layer in enumerate(layers):
        has_height = layer["parameters"].get("height_texture") is not None
        texture = (
            layer_texture(index, "height_texture")
            if has_height and height_enabled else None
        )
        if texture is not None:
            separate = g.new("ShaderNodeSeparateColor", "Layer Height Channel")
            g.link(texture.outputs["Color"], separate.inputs[0])
            height_samples.append(separate.outputs["Red"])
            height_textures.append(True)
        else:
            height_samples.append(0.5)
            height_textures.append(False)
    if height_enabled and any(height_textures):
        parameters = height_feature["parameters"]
        transition = parameters.get("transition", 0.2)
        strength = parameters.get("strength", 1.0)
        active_heights = [
            g.mix(
                "FLOAT",
                -1.0,
                height,
                g.math("GREATER_THAN", weight, 0.0),
            )
            for weight, height in zip(normalized_weights, height_samples)
        ]
        highest = active_heights[0]
        for height in active_heights[1:]:
            highest = g.math("MAXIMUM", highest, height)
        height_weights = []
        for weight, height in zip(normalized_weights, height_samples):
            height_delta = g.math(
                "DIVIDE",
                g.math("SUBTRACT", height, highest),
                transition,
            )
            height_delta = g.math(
                "MINIMUM",
                g.math("MAXIMUM", height_delta, -80.0),
                0.0,
            )
            height_weights.append(
                g.math("MULTIPLY", weight, g.math("EXPONENT", height_delta))
            )
        total_height_weight = height_weights[0]
        for weight in height_weights[1:]:
            total_height_weight = g.math("ADD", total_height_weight, weight)
        height_weights = [
            g.mix(
                "FLOAT",
                base,
                g.math("DIVIDE", weight, g.math("MAXIMUM", total_height_weight, 1e-8)),
                strength,
            )
            for base, weight in zip(normalized_weights, height_weights)
        ]
        normalized_weights = normalize_weights(height_weights)
    elif has_authored_height and not height_enabled:
        messages.append(
            "layer height textures are not used unless height_blending is enabled"
        )
    elif height_enabled:
        messages.append(
            "height_blending is enabled without available layer height textures; "
            "normalized vertex weights are used"
        )

    def weighted_value(property_id, socket_kind, component=None, texture_id=None):
        values = []
        for index, layer in enumerate(layers):
            value = layer["parameters"][property_id]
            if component is not None:
                value = value[component]
            if texture_id is not None and layer["parameters"].get(texture_id) is not None:
                texture = layer_texture(index, texture_id)
                if texture is not None:
                    if socket_kind == "RGBA" and texture_id in (
                            "base_color_texture", "emissive_texture"):
                        value = multiply_color(value, texture)
                    elif (socket_kind == "FLOAT" and property_id == "base_color_factor"
                          and texture_id == "base_color_texture"):
                        value = g.math("MULTIPLY", value, texture.outputs["Alpha"])
                    else:
                        value = multiply_scalar(value, texture, "Layer " + texture_id)
            values.append(value)
        current = values[0]
        cumulative = normalized_weights[0]
        for value, weight in zip(values[1:], normalized_weights[1:]):
            combined = g.math("ADD", cumulative, weight)
            factor = g.math("DIVIDE", weight, g.math("MAXIMUM", combined, 1e-8))
            current = g.mix(socket_kind, current, value, factor)
            cumulative = combined
        if len(values) == 1:
            current = g.mix(socket_kind, current, current, 0.0)
        return current

    bsdf = g.bsdf()
    normal_sum = None
    for index, layer in enumerate(layers):
        normal = g.shading_normal(bsdf)
        if layer["parameters"].get("normal_texture") is not None:
            texture = layer_texture(index, "normal_texture")
            if texture is not None:
                path = "family.layers[%d].parameters.normal_texture" % index
                record = texture_records[path]
                normal_map = g.new(
                    "ShaderNodeNormalMap",
                    "Layer %s Normal" % layer["id"],
                    uv_map=g.uv_map_name(record.tex_coord),
                )
                normal_map.inputs["Strength"].default_value = layer["parameters"][
                    "normal_strength"
                ]
                g.link(texture.outputs["Color"], normal_map.inputs["Color"])
                normal = normal_map.outputs["Normal"]
        weighted_normal = g.vmath("SCALE", normal)
        g.link(
            normalized_weights[index],
            weighted_normal.node.inputs["Scale"],
        )
        normal_sum = (
            weighted_normal
            if normal_sum is None
            else g.vmath("ADD", normal_sum, weighted_normal)
        )
    if normal_sum is not None:
        g.link(g.vmath("NORMALIZE", normal_sum), bsdf.inputs["Normal"])

    base_color = weighted_value(
        "base_color_factor", "RGBA", texture_id="base_color_texture")
    layer_ao = []
    has_layer_ao = False
    for index, layer in enumerate(layers):
        if layer["parameters"].get("occlusion_texture") is not None:
            texture = layer_texture(index, "occlusion_texture")
        else:
            texture = None
        if texture is not None:
            separate = g.new("ShaderNodeSeparateColor", "Layer Occlusion Channel")
            g.link(texture.outputs["Color"], separate.inputs[0])
            ao = separate.outputs["Red"]
            has_layer_ao = True
        else:
            ao = 1.0
        layer_ao.append(g.math("MULTIPLY", normalized_weights[index], ao))
    if has_layer_ao:
        ao_total = layer_ao[0]
        for layer_value in layer_ao[1:]:
            ao_total = g.math("ADD", ao_total, layer_value)
        ao_color = g.combine((ao_total, ao_total, ao_total))
        base_color = g.vmath("MULTIPLY", base_color, ao_color)
        messages.append(
            "layer occlusion is approximated by multiplying base color; "
            "indirect-only ambient occlusion is unavailable"
        )
    g.link(base_color, bsdf.inputs["Base Color"])
    g.link(weighted_value(
        "base_color_factor", "FLOAT", 3, "base_color_texture"), bsdf.inputs["Alpha"])
    g.link(weighted_value(
        "metallic_factor", "FLOAT", texture_id="metallic_texture"), bsdf.inputs["Metallic"])
    g.link(weighted_value(
        "roughness_factor", "FLOAT", texture_id="roughness_texture"), bsdf.inputs["Roughness"])
    g.link(weighted_value(
        "emissive_factor", "RGBA", texture_id="emissive_texture"), bsdf.inputs["Emission Color"])
    g.link(1.0, bsdf.inputs["Emission Strength"])

    out = g.output(bsdf)
    _apply_material_system_shared_features(
        g, bsdf, payload, resolution, messages, output_node=out, skip_ids={"adm.feature.vertex_masks", "adm.feature.height_blending"},
    )
    _material_system_report(g.mat, messages)
    return out


def _material_system_feature_texture(
    g, payload, feature, parameter_id, messages, label, vector_override=None,
):
    texture_ref = feature["parameters"].get(parameter_id)
    if texture_ref is None:
        return None

    feature_index = next(
        (
            index for index, item in enumerate(payload["features"])
            if item["instanceId"] == feature["instanceId"]
        ),
        None,
    )
    path = (
        "features[%d].parameters.%s" % (feature_index, parameter_id)
        if feature_index is not None else None
    )
    record = next(
        (
            item for item in g.mat.adm.material_system_textures
            if item.parameter_path == path
        ),
        None,
    )
    if record is None or record.image is None:
        messages.append(label + " texture is unavailable")
        return None

    try:
        sampler = json.loads(record.sampler_json) if record.sampler_json else {}
    except (TypeError, ValueError):
        sampler = {}
        messages.append("invalid " + label + " texture sampler")
    if not isinstance(sampler, dict):
        sampler = {}
        messages.append("invalid " + label + " texture sampler")
    if sampler.get("minFilter", "LINEAR") != sampler.get("magFilter", "LINEAR"):
        messages.append(label + " texture uses one Blender interpolation mode")
    if sampler.get("wrapS", "REPEAT") != sampler.get("wrapT", "REPEAT"):
        messages.append(label + " texture uses one wrap mode for both axes")
    if sampler.get("extensions"):
        messages.append(label + " sampler extensions are not previewed")

    texture = g.new("ShaderNodeTexImage", "Material System " + label.title())
    texture.image = record.image
    texture.interpolation = (
        "Closest" if sampler.get("magFilter") == "NEAREST" else "Linear"
    )
    texture.extension = {
        "CLAMP_TO_EDGE": "EXTEND",
        "MIRRORED_REPEAT": "MIRROR",
    }.get(sampler.get("wrapS", "REPEAT"), "REPEAT")
    if vector_override is not None:
        g.link(vector_override, texture.inputs["Vector"])
    else:
        g.link(g.uv(record.tex_coord), texture.inputs["Vector"])
    return texture


def _material_system_coord_vector(g, uv_index, uv_transform, triplanar, anti_tiling, stochastic):
    """Build a reusable UV / triplanar / anti-tiling coordinate vector for material-system features."""
    if triplanar is not None:
        params = triplanar["parameters"]
        texcoord = g.new("ShaderNodeTexCoord", "MS Triplanar Coord")
        if params.get("space") == "WORLD":
            geom = g.new("ShaderNodeNewGeometry", "MS Triplanar World")
            coord = geom.outputs["Position"]
        else:
            coord = texcoord.outputs["Object"]
        scale = float(params.get("scale", 1.0))
        coord = g.vmath("SCALE", coord)
        coord.node.inputs["Scale"].default_value = scale
        return coord

    coord = g.uv(uv_index)
    if uv_transform is not None:
        params = uv_transform["parameters"]
        mapping = g.new("ShaderNodeMapping", "MS UV Transform")
        mapping.vector_type = "POINT"
        scale = params.get("scale", [1.0, 1.0])
        offset = params.get("offset", [0.0, 0.0])
        rot = float(params.get("rotation_radians", 0.0))
        mapping.inputs["Location"].default_value = (float(offset[0]), float(offset[1]), 0.0)
        mapping.inputs["Rotation"].default_value = (0.0, 0.0, rot)
        mapping.inputs["Scale"].default_value = (float(scale[0]), float(scale[1]), 1.0)
        g.link(coord, mapping.inputs["Vector"])
        coord = mapping.outputs["Vector"]

    if anti_tiling is not None or stochastic is not None:
        params = (stochastic or anti_tiling)["parameters"]
        strength = float(
            params.get("offset_strength", params.get("strength", 0.0))
        )
        if strength > 0.0:
            cell_size = max(float(params.get("cell_size", 1.0)), 1e-4)
            seed = float(params.get("seed", 0))
            voronoi = g.new("ShaderNodeTexVoronoi", "MS Anti-Tiling Cell")
            voronoi.feature = "F1"
            voronoi.voronoi_dimensions = "2D"
            scaled = g.vmath("SCALE", coord)
            scaled.node.inputs["Scale"].default_value = 1.0 / cell_size
            seed_vec = (seed * 0.137, seed * 0.293, 0.0)
            g.link(g.vmath("ADD", scaled, seed_vec), voronoi.inputs["Vector"])
            jitter = g.vmath("SUBTRACT", voronoi.outputs["Color"], (0.5, 0.5, 0.0))
            jitter_scaled = g.vmath("SCALE", jitter)
            jitter_scaled.node.inputs["Scale"].default_value = strength * cell_size
            coord = g.vmath("ADD", coord, jitter_scaled)
    return coord


def _apply_material_system_shared_features(
    g, bsdf, payload, resolution, messages, output_node=None, skip_ids=(),
):
    """Apply shared registered ADM_material_system_v1 feature modules to a Principled BSDF."""
    features = [
        item for item in resolution["features"]
        if item["id"] not in skip_ids
    ]

    def find_feature(feature_id):
        return next((item for item in features if item["id"] == feature_id), None)

    uv_transform_feature = find_feature("adm.feature.uv_transform")
    triplanar_feature = find_feature("adm.feature.triplanar_projection")
    anti_tiling_feature = find_feature("adm.feature.anti_tiling")
    stochastic_feature = find_feature("adm.feature.stochastic_sampling")
    detail_feature = find_feature("adm.feature.detail_maps")
    macro_color_feature = find_feature("adm.feature.macro_color")
    macro_normal_feature = find_feature("adm.feature.macro_normal")
    parallax_feature = find_feature("adm.feature.parallax_mapping")
    parallax_shadow_feature = find_feature("adm.feature.parallax_self_shadow")
    displacement_feature = find_feature("adm.feature.material_displacement")
    distance_lod_feature = find_feature("adm.feature.material_distance_lod")
    alpha_feature = find_feature("adm.feature.alpha_modes")
    emission_feature = find_feature("adm.feature.emission")
    sheen_feature = find_feature("adm.feature.sheen")
    clearcoat_feature = find_feature("adm.feature.clearcoat")
    anisotropy_feature = find_feature("adm.feature.anisotropy")
    fiber_direction_feature = find_feature("adm.feature.fiber_direction")
    metallic_flakes_feature = find_feature("adm.feature.metallic_flakes")
    dirt_feature = find_feature("adm.feature.dirt")
    edge_wear_feature = find_feature("adm.feature.edge_wear")
    weathering_feature = find_feature("adm.feature.weathering")
    overlay_feature = find_feature("adm.feature.surface_overlay")
    tint_palette_feature = find_feature("adm.feature.tint_palette")

    handled_ids = {
        "adm.feature.uv_transform",
        "adm.feature.triplanar_projection",
        "adm.feature.anti_tiling",
        "adm.feature.stochastic_sampling",
        "adm.feature.detail_maps",
        "adm.feature.macro_color",
        "adm.feature.macro_normal",
        "adm.feature.parallax_mapping",
        "adm.feature.parallax_self_shadow",
        "adm.feature.material_displacement",
        "adm.feature.material_distance_lod",
        "adm.feature.alpha_modes",
        "adm.feature.emission",
        "adm.feature.sheen",
        "adm.feature.clearcoat",
        "adm.feature.anisotropy",
        "adm.feature.fiber_direction",
        "adm.feature.metallic_flakes",
        "adm.feature.dirt",
        "adm.feature.edge_wear",
        "adm.feature.weathering",
        "adm.feature.surface_overlay",
        "adm.feature.tint_palette",
        "adm.feature.physical_surface_classification",
        "adm.feature.vertex_masks",
        "adm.feature.height_blending",
        "adm.feature.thin_transmission",
        "adm.feature.subsurface_scattering",
        "adm.feature.water_waves",
        "adm.feature.water_foam",
        "adm.feature.water_depth_absorption",
        "adm.feature.water_flow",
        "adm.feature.interactive_runtime_surface",
    }
    unsupported_features = [
        item["id"] for item in features if item["id"] not in handled_ids
    ]
    unsupported_fallbacks = [
        item["featureId"] for item in resolution["fallbacks"]
    ]
    if unsupported_features:
        messages.append(
            "Material feature preview is incomplete: "
            + ", ".join(unsupported_features)
        )
    if unsupported_fallbacks:
        messages.append("optional features omitted: " + ", ".join(unsupported_fallbacks))
    if resolution["resourceFallbacks"]:
        messages.append("runtime resource fallbacks applied")

    # Apply UV transform / triplanar / anti-tiling to any cloned fallback base texture nodes
    if any((uv_transform_feature, triplanar_feature, anti_tiling_feature, stochastic_feature)):
        base_coord = _material_system_coord_vector(
            g, 0, uv_transform_feature, triplanar_feature, anti_tiling_feature, stochastic_feature,
        )
        for node in list(g.nt.nodes):
            if node.type == "TEX_IMAGE" and node.name.startswith(PREVIEW_PREFIX):
                if triplanar_feature is not None:
                    node.projection = "BOX"
                    node.projection_blend = min(
                        max(1.0 / max(float(triplanar_feature["parameters"].get("blend_power", 4.0)), 1.0), 0.0),
                        1.0,
                    )
                if not node.inputs["Vector"].is_linked:
                    g.link(base_coord, node.inputs["Vector"])

    # Compute optional distance LOD fade factor (1.0 near -> 0.0 far)
    lod_factor = 1.0
    if distance_lod_feature is not None:
        lp = distance_lod_feature["parameters"]
        near_d = float(lp.get("near_distance_m", 0.0))
        far_d = float(lp.get("far_distance_m", 100.0))
        if far_d > near_d:
            cam = g.new("ShaderNodeCameraData", "MS Distance LOD Camera")
            t = g.math(
                "DIVIDE",
                g.math("SUBTRACT", cam.outputs["View Z Depth"], near_d),
                max(far_d - near_d, 1e-4),
                clamp=True,
            )
            lod_factor = g.math("SUBTRACT", 1.0, t, clamp=True)

    # Collect vertex bindings
    binding_masks = {}
    binding_cache = {}
    channel_index = {"R": 0, "G": 1, "B": 2, "A": 3}
    for binding in payload.get("vertexBindings", []):
        semantic = binding.get("semantic")
        attribute = binding.get("attribute")
        channel = binding.get("channel")
        if semantic == "LAYER_WEIGHT":
            continue
        if attribute not in ("COLOR_0", "COLOR_1") or channel not in channel_index:
            messages.append("invalid material-system vertex binding omitted")
            continue
        cache_key = (attribute, channel)
        if cache_key not in binding_cache:
            binding_cache[cache_key] = _vertex_color(g, attribute)[channel_index[channel]]
        mask = binding_cache[cache_key]
        binding_masks[
            (semantic,
             binding.get("featureInstanceId"),
             binding.get("parameterId"))
        ] = mask
        if semantic not in (
            "TINT", "NORMAL_STRENGTH", "CLEARCOAT", "EMISSION",
            "WETNESS", "EFFECT_MASK",
        ):
            messages.append("unsupported vertex semantic omitted: " + str(semantic))

    def effect_mask(feature, parameter_id):
        feature_id = feature.get("instanceId")
        mask = binding_masks.get(("EFFECT_MASK", feature_id, parameter_id))
        if mask is None:
            mask = binding_masks.get(("EFFECT_MASK", feature_id, None))
        return mask

    def current_base_color():
        socket = bsdf.inputs.get("Base Color")
        if socket is None:
            return None
        src = _from(socket)
        return src if src is not None else socket.default_value

    def current_roughness():
        socket = bsdf.inputs.get("Roughness")
        if socket is None:
            return None
        src = _from(socket)
        return src if src is not None else socket.default_value

    def combine_normal(added_normal, weight):
        normal_socket = bsdf.inputs.get("Normal")
        if normal_socket is None:
            return
        existing = _from(normal_socket)
        if existing is None:
            existing = g.shading_normal(bsdf)
        blended = g.mix("VECTOR", existing, added_normal, weight)
        g.link(g.vmath("NORMALIZE", blended), normal_socket)

    # Detail maps (albedo, normal, roughness)
    if detail_feature is not None:
        dp = detail_feature["parameters"]
        detail_strength = float(dp.get("strength", 1.0))
        if detail_strength > 0.0:
            eff_strength = g.math("MULTIPLY", detail_strength, lod_factor, clamp=True)
            detail_scale = dp.get("scale", [4.0, 4.0])
            base_uv = _material_system_coord_vector(
                g, 0, uv_transform_feature, triplanar_feature, anti_tiling_feature, stochastic_feature,
            )
            scaled_uv = g.vmath("MULTIPLY", base_uv, (float(detail_scale[0]), float(detail_scale[1]), 1.0))
            albedo_tex = _material_system_feature_texture(
                g, payload, detail_feature, "albedo_texture", messages, "detail albedo", vector_override=scaled_uv,
            )
            if albedo_tex is not None and bsdf.inputs.get("Base Color") is not None:
                cur = current_base_color()
                modulated = g.vmath("MULTIPLY", cur, albedo_tex.outputs["Color"])
                g.link(g.mix("RGBA", cur, modulated, eff_strength), bsdf.inputs["Base Color"])
            rough_tex = _material_system_feature_texture(
                g, payload, detail_feature, "roughness_texture", messages, "detail roughness", vector_override=scaled_uv,
            )
            if rough_tex is not None and bsdf.inputs.get("Roughness") is not None:
                cur_r = current_roughness()
                sep = g.new("ShaderNodeSeparateColor", "MS Detail Roughness")
                g.link(rough_tex.outputs["Color"], sep.inputs[0])
                modulated_r = g.math("MULTIPLY", cur_r, sep.outputs["Red"], clamp=True)
                g.link(g.mix("FLOAT", cur_r, modulated_r, eff_strength), bsdf.inputs["Roughness"])
            norm_tex = _material_system_feature_texture(
                g, payload, detail_feature, "normal_texture", messages, "detail normal", vector_override=scaled_uv,
            )
            if norm_tex is not None:
                nmap = g.new("ShaderNodeNormalMap", "MS Detail Normal")
                g.link(eff_strength, nmap.inputs["Strength"])
                g.link(norm_tex.outputs["Color"], nmap.inputs["Color"])
                combine_normal(nmap.outputs["Normal"], eff_strength)

    # Macro Color
    if macro_color_feature is not None:
        mp = macro_color_feature["parameters"]
        influence = float(mp.get("influence", 0.25))
        if influence > 0.0:
            if mp.get("projection") == "SHARED_WORLD_XZ":
                geom = g.new("ShaderNodeNewGeometry", "MS Macro Color World")
                pos = g.separate(geom.outputs["Position"])
                macro_vec = g.combine((pos[0], pos[2], 0.0))
            else:
                macro_vec = None
            macro_tex = _material_system_feature_texture(
                g, payload, macro_color_feature, "texture", messages, "macro color", vector_override=macro_vec,
            )
            if macro_tex is not None and bsdf.inputs.get("Base Color") is not None:
                cur = current_base_color()
                if mp.get("blend_mode") == "LERP":
                    result = g.mix("RGBA", cur, macro_tex.outputs["Color"], influence)
                else:
                    result = g.mix("RGBA", cur, g.vmath("MULTIPLY", cur, macro_tex.outputs["Color"]), influence)
                g.link(result, bsdf.inputs["Base Color"])

    # Macro Normal
    if macro_normal_feature is not None:
        mnp = macro_normal_feature["parameters"]
        mn_strength = float(mnp.get("strength", 1.0))
        if mn_strength > 0.0:
            if mnp.get("projection") == "SHARED_WORLD_XZ":
                geom = g.new("ShaderNodeNewGeometry", "MS Macro Normal World")
                pos = g.separate(geom.outputs["Position"])
                macro_vec = g.combine((pos[0], pos[2], 0.0))
            else:
                macro_vec = None
            mn_tex = _material_system_feature_texture(
                g, payload, macro_normal_feature, "texture", messages, "macro normal", vector_override=macro_vec,
            )
            if mn_tex is not None:
                nmap = g.new("ShaderNodeNormalMap", "MS Macro Normal Map")
                nmap.inputs["Strength"].default_value = mn_strength
                g.link(mn_tex.outputs["Color"], nmap.inputs["Color"])
                combine_normal(nmap.outputs["Normal"], min(mn_strength, 1.0))

    # Dirt accumulation
    if dirt_feature is not None:
        dp = dirt_feature["parameters"]
        strength = float(dp.get("strength", 0.0))
        if strength > 0.0:
            factor = strength
            mask_tex = _material_system_feature_texture(
                g, payload, dirt_feature, "mask_texture", messages, "dirt mask",
            )
            if mask_tex is not None:
                sep = g.new("ShaderNodeSeparateColor", "MS Dirt Mask")
                g.link(mask_tex.outputs["Color"], sep.inputs[0])
                factor = g.math("MULTIPLY", factor, sep.outputs["Red"], clamp=True)
            vmask = effect_mask(dirt_feature, "strength")
            if vmask is not None:
                factor = g.math("MULTIPLY", factor, vmask, clamp=True)
            tint = dp.get("tint", [0.18, 0.14, 0.1])
            if bsdf.inputs.get("Base Color") is not None:
                g.link(g.mix("RGBA", current_base_color(), (*tint[:3], 1.0), factor), bsdf.inputs["Base Color"])
            if bsdf.inputs.get("Roughness") is not None:
                g.link(g.mix("FLOAT", current_roughness(), 0.92, factor), bsdf.inputs["Roughness"])

    # Procedural edge wear
    if edge_wear_feature is not None:
        ep = edge_wear_feature["parameters"]
        strength = float(ep.get("strength", 0.0))
        if strength > 0.0:
            geom = g.new("ShaderNodeNewGeometry", "MS Edge Wear Geometry")
            bias = float(ep.get("curvature_bias", 0.5))
            # Pointiness is 0.5 on flat surfaces and > 0.5 on convex edges.
            edge_signal = g.math(
                "MULTIPLY",
                g.math("MAXIMUM", g.math("SUBTRACT", geom.outputs["Pointiness"], 0.5 - 0.15 * bias), 0.0),
                6.0,
                clamp=True,
            )
            factor = g.math("MULTIPLY", edge_signal, strength, clamp=True)
            mask_tex = _material_system_feature_texture(
                g, payload, edge_wear_feature, "mask_texture", messages, "edge wear mask",
            )
            if mask_tex is not None:
                sep = g.new("ShaderNodeSeparateColor", "MS Edge Wear Mask")
                g.link(mask_tex.outputs["Color"], sep.inputs[0])
                factor = g.math("MULTIPLY", factor, sep.outputs["Red"], clamp=True)
            vmask = effect_mask(edge_wear_feature, "strength")
            if vmask is not None:
                factor = g.math("MULTIPLY", factor, vmask, clamp=True)
            if bsdf.inputs.get("Base Color") is not None:
                g.link(g.mix("RGBA", current_base_color(), (0.82, 0.82, 0.82, 1.0), factor), bsdf.inputs["Base Color"])
            if bsdf.inputs.get("Metallic") is not None:
                cur_m = _from(bsdf.inputs["Metallic"]) or bsdf.inputs["Metallic"].default_value
                g.link(g.mix("FLOAT", cur_m, 0.9, factor), bsdf.inputs["Metallic"])
            if bsdf.inputs.get("Roughness") is not None:
                g.link(g.mix("FLOAT", current_roughness(), 0.25, factor), bsdf.inputs["Roughness"])

    # Surface weathering
    if weathering_feature is not None:
        wp = weathering_feature["parameters"]
        strength = float(wp.get("strength", 0.0))
        if strength > 0.0:
            factor = strength
            mask_tex = _material_system_feature_texture(
                g, payload, weathering_feature, "mask_texture", messages, "weathering mask",
            )
            if mask_tex is not None:
                sep = g.new("ShaderNodeSeparateColor", "MS Weathering Mask")
                g.link(mask_tex.outputs["Color"], sep.inputs[0])
                factor = g.math("MULTIPLY", factor, sep.outputs["Red"], clamp=True)
            vmask = effect_mask(weathering_feature, "strength")
            if vmask is not None:
                factor = g.math("MULTIPLY", factor, vmask, clamp=True)
            tint = wp.get("tint", [0.5, 0.5, 0.5])
            if bsdf.inputs.get("Base Color") is not None:
                g.link(g.mix("RGBA", current_base_color(), (*tint[:3], 1.0), factor), bsdf.inputs["Base Color"])

    # Selective surface overlay
    if overlay_feature is not None:
        op = overlay_feature["parameters"]
        opacity = float(op.get("opacity", 0.0))
        if opacity > 0.0:
            color_tex = _material_system_feature_texture(
                g, payload, overlay_feature, "color_texture", messages, "overlay color",
            )
            if color_tex is not None and bsdf.inputs.get("Base Color") is not None:
                factor = g.math("MULTIPLY", opacity, color_tex.outputs["Alpha"], clamp=True)
                mask_tex = _material_system_feature_texture(
                    g, payload, overlay_feature, "mask_texture", messages, "overlay mask",
                )
                if mask_tex is not None:
                    sep = g.new("ShaderNodeSeparateColor", "MS Overlay Mask")
                    g.link(mask_tex.outputs["Color"], sep.inputs[0])
                    factor = g.math("MULTIPLY", factor, sep.outputs["Red"], clamp=True)
                vmask = effect_mask(overlay_feature, "opacity")
                if vmask is not None:
                    factor = g.math("MULTIPLY", factor, vmask, clamp=True)
                g.link(g.mix("RGBA", current_base_color(), color_tex.outputs["Color"], factor), bsdf.inputs["Base Color"])

    # Tint palette
    if tint_palette_feature is not None:
        tp = tint_palette_feature["parameters"]
        strength = float(tp.get("strength", 1.0))
        if strength > 0.0:
            pal_size = max(int(tp.get("palette_size", 1)), 1)
            idx_src = binding_masks.get(("TINT", None, None))
            if idx_src is None:
                idx_src = _vertex_color(g, "COLOR_0")[0]
            # Sample center of nearest top-row texel in palette_texture
            u_coord = g.math(
                "DIVIDE",
                g.math("ADD", g.math("FLOOR", g.math("MULTIPLY", idx_src, float(pal_size) - 1e-4)), 0.5),
                float(pal_size),
                clamp=True,
            )
            pal_vec = g.combine((u_coord, 0.5, 0.0))
            pal_tex = _material_system_feature_texture(
                g, payload, tint_palette_feature, "palette_texture", messages, "tint palette", vector_override=pal_vec,
            )
            if pal_tex is not None and bsdf.inputs.get("Base Color") is not None:
                cur = current_base_color()
                tinted = g.vmath("MULTIPLY", cur, pal_tex.outputs["Color"])
                g.link(g.mix("RGBA", cur, tinted, strength), bsdf.inputs["Base Color"])

    # Anisotropy & Fiber Direction
    if anisotropy_feature is not None:
        parameters = anisotropy_feature["parameters"]
        anisotropic = bsdf.inputs.get("Anisotropic")
        roughness = bsdf.inputs.get("Roughness")
        if anisotropic is not None:
            for link in list(anisotropic.links):
                g.nt.links.remove(link)
            g.link(float(parameters["strength"]), anisotropic)
        if roughness is not None:
            for link in list(roughness.links):
                g.nt.links.remove(link)
            g.link(float(parameters["roughness"]), roughness)
        aniso_dir_tex = _material_system_feature_texture(
            g, payload, anisotropy_feature, "direction_texture", messages, "anisotropy direction",
        )
        aniso_rot = bsdf.inputs.get("Anisotropic Rotation")
        if aniso_dir_tex is not None and aniso_rot is not None:
            sep = g.new("ShaderNodeSeparateColor", "MS Aniso Dir")
            g.link(aniso_dir_tex.outputs["Color"], sep.inputs[0])
            dx = g.math("MULTIPLY_ADD", sep.outputs["Red"], 2.0, -1.0)
            dy = g.math("MULTIPLY_ADD", sep.outputs["Green"], 2.0, -1.0)
            angle = g.math("ARCTAN2", dy, dx)
            g.link(g.math("MODULO", g.math("DIVIDE", angle, 2.0 * math.pi), 1.0), aniso_rot)

    if fiber_direction_feature is not None:
        fp = fiber_direction_feature["parameters"]
        aniso_rot = bsdf.inputs.get("Anisotropic Rotation")
        if aniso_rot is not None:
            dir_tex = _material_system_feature_texture(
                g, payload, fiber_direction_feature, "direction_texture", messages, "fiber direction",
            )
            if dir_tex is not None:
                sep = g.new("ShaderNodeSeparateColor", "MS Fiber Dir")
                g.link(dir_tex.outputs["Color"], sep.inputs[0])
                dx = g.math("MULTIPLY_ADD", sep.outputs["Red"], 2.0, -1.0)
                dy = g.math("MULTIPLY_ADD", sep.outputs["Green"], 2.0, -1.0)
                angle = g.math("ARCTAN2", dy, dx)
                g.link(g.math("MODULO", g.math("DIVIDE", angle, 2.0 * math.pi), 1.0), aniso_rot)
            else:
                direction = fp.get("direction", [1.0, 0.0])
                dx = float(direction[0]) if len(direction) > 0 else 1.0
                dy = float(direction[1]) if len(direction) > 1 else 0.0
                rot_norm = (math.atan2(dy, dx) / (2.0 * math.pi)) % 1.0
                for link in list(aniso_rot.links):
                    g.nt.links.remove(link)
                g.link(rot_norm, aniso_rot)

    # Metallic flakes
    if metallic_flakes_feature is not None:
        parameters = metallic_flakes_feature["parameters"]
        metallic = bsdf.inputs.get("Metallic")
        flakes_scale = g.math("MAXIMUM", float(parameters["scale"]), 1.0)
        texcoord = g.new("ShaderNodeTexCoord", "Metallic Flake Coordinates")
        noise = g.new("ShaderNodeTexNoise", "Metallic Flake Noise")
        noise.noise_dimensions = "3D"
        seed = float(parameters.get("seed", 0))
        g.link(g.vmath("ADD", texcoord.outputs["Normal"], (seed * 0.17, seed * 0.31, seed * 0.53)), noise.inputs["Vector"])
        g.link(flakes_scale, noise.inputs["Scale"])
        flake_mask = g.math(
            "MULTIPLY",
            g.math("SUBTRACT", noise.outputs["Fac"], 0.5),
            float(parameters["intensity"]),
        )
        if metallic is not None:
            base_metallic = _from(metallic)
            if base_metallic is None:
                base_metallic = metallic.default_value
            g.link(
                g.math("MAXIMUM", g.math("MINIMUM", g.math("ADD", base_metallic, flake_mask), 1.0), 0.0),
                metallic,
            )
        messages.append(
            "metallic flakes use a deterministic approximate noise variation, not the normative flake lobe"
        )

    # Clearcoat
    if clearcoat_feature is not None:
        parameters = clearcoat_feature["parameters"]
        coat_factor = parameters["factor"]
        coat_mask = (
            binding_masks.get(("CLEARCOAT", None, None))
            or effect_mask(clearcoat_feature, "factor")
        )
        if coat_mask is not None:
            coat_factor = g.math("MULTIPLY", coat_factor, coat_mask)
        coat_weight = bsdf.inputs.get("Coat Weight")
        coat_roughness = bsdf.inputs.get("Coat Roughness")
        if coat_weight is None or coat_roughness is None:
            messages.append("Principled BSDF clearcoat inputs are unavailable")
        else:
            g.link(coat_factor, coat_weight)
            g.link(parameters["roughness"], coat_roughness)
            normal_texture = _material_system_feature_texture(
                g, payload, clearcoat_feature, "normal_texture", messages,
                "clearcoat normal",
            )
            coat_normal = bsdf.inputs.get("Coat Normal")
            if normal_texture is not None and coat_normal is None:
                messages.append("Principled BSDF clearcoat normal input is unavailable")
            elif normal_texture is not None:
                normal = g.new("ShaderNodeNormalMap", "Material System Clearcoat Normal")
                g.link(normal_texture.outputs["Color"], normal.inputs["Color"])
                g.link(normal.outputs["Normal"], coat_normal)

    # Sheen
    if sheen_feature is not None:
        parameters = sheen_feature["parameters"]
        sheen_weight = bsdf.inputs.get("Sheen Weight")
        sheen_tint = bsdf.inputs.get("Sheen Tint")
        if sheen_weight is None or sheen_tint is None:
            messages.append("Principled BSDF sheen inputs are unavailable")
        else:
            for socket in (sheen_weight, sheen_tint):
                for link in list(socket.links):
                    g.nt.links.remove(link)
            g.link(parameters["strength"], sheen_weight)
            g.link(parameters["tint"], sheen_tint)

    # Emission
    if emission_feature is not None:
        parameters = emission_feature["parameters"]
        emission_color = bsdf.inputs.get("Emission Color")
        emission_strength = bsdf.inputs.get("Emission Strength")
        if emission_color is None or emission_strength is None:
            messages.append("Principled BSDF emission inputs are unavailable")
        else:
            texture = _material_system_feature_texture(
                g, payload, emission_feature, "texture", messages,
                "emission",
            )
            color = parameters["factor"]
            if texture is not None:
                color = g.vmath("MULTIPLY", color, texture.outputs["Color"])
            emission_mask = (
                binding_masks.get(("EMISSION", None, None))
                or effect_mask(emission_feature, "factor")
            )
            if emission_mask is not None:
                color = g.vmath("MULTIPLY", color, emission_mask)
            for socket in (emission_color, emission_strength):
                for link in list(socket.links):
                    g.nt.links.remove(link)
            g.link(color, emission_color)
            g.link(1.0, emission_strength)

    # Parallax & self-shadow diagnostics
    if parallax_feature is not None:
        scale = float(parallax_feature["parameters"].get("scale", 0.0))
        if scale > 0.0:
            messages.append(
                "parallax_mapping uses height-driven UV preview only when a height map is present"
            )
    if parallax_shadow_feature is not None:
        if float(parallax_shadow_feature["parameters"].get("strength", 0.0)) > 0.0:
            messages.append(
                "parallax_self_shadow requires raymarched height self-shadowing unavailable in Principled BSDF"
            )

    # Material displacement
    if displacement_feature is not None and output_node is not None:
        dp = displacement_feature["parameters"]
        if dp.get("enabled") and float(dp.get("scale_m", 0.0)) != 0.0:
            max_d = max(float(dp.get("max_displacement_m", 0.0)), 0.0)
            scale_m = float(dp.get("scale_m", 0.0))
            bounded = max(-max_d, min(scale_m, max_d)) if max_d > 0.0 else scale_m
            disp = g.new("ShaderNodeDisplacement", "MS Material Displacement")
            disp.inputs["Midlevel"].default_value = 0.5
            disp.inputs["Scale"].default_value = bounded
            g.link(disp.outputs["Displacement"], output_node.inputs["Displacement"])

    # Direct vertex bindings (TINT, NORMAL_STRENGTH, WETNESS)
    tint_mask = binding_masks.get(("TINT", None, None))
    if tint_mask is not None and tint_palette_feature is None:
        base_color = bsdf.inputs.get("Base Color")
        if base_color is not None:
            current = _from(base_color)
            if current is None:
                current = bsdf.inputs["Base Color"].default_value
            g.link(g.vmath("MULTIPLY", current, tint_mask), base_color)

    normal_mask = binding_masks.get(("NORMAL_STRENGTH", None, None))
    if normal_mask is not None:
        normal = bsdf.inputs.get("Normal")
        normal_source = _from(normal) if normal is not None else None
        if normal is not None and normal_source is not None and normal_source.node.type == "NORMAL_MAP":
            strength = normal_source.node.inputs.get("Strength")
            if strength is not None:
                g.link(g.math("MULTIPLY", strength.default_value, normal_mask), strength)
        else:
            messages.append("Standard PBR normal-strength vertex binding has no normal map")

    wetness_mask = binding_masks.get(("WETNESS", None, None))
    if wetness_mask is not None:
        base_color = bsdf.inputs.get("Base Color")
        roughness = bsdf.inputs.get("Roughness")
        if base_color is not None:
            current = _from(base_color)
            if current is None:
                current = bsdf.inputs["Base Color"].default_value
            darkening = g.math("MULTIPLY", wetness_mask, 0.35)
            dark_factor = g.math("SUBTRACT", 1.0, darkening)
            factor_vector = g.combine((dark_factor, dark_factor, dark_factor))
            g.link(g.vmath("MULTIPLY", current, factor_vector), base_color)
        if roughness is not None:
            base_roughness = _socket_source(g, roughness)
            wet_roughness = g.math("MINIMUM", base_roughness, 0.10)
            g.link(g.mix("FLOAT", base_roughness, wet_roughness, wetness_mask), roughness)
        messages.append(
            "Standard PBR wetness vertex binding uses a preview darkening/roughness approximation"
        )

    # Alpha modes
    if alpha_feature is not None:
        parameters = alpha_feature["parameters"]
        mode = parameters["mode"]
        apply_alpha_mode_to_material(g.mat, mode)
        if mode == "OPAQUE":
            for link in list(bsdf.inputs["Alpha"].links):
                g.nt.links.remove(link)
            g.link(1.0, bsdf.inputs["Alpha"])
        elif mode == "MASK":
            alpha = _from(bsdf.inputs["Alpha"])
            if alpha is None:
                alpha = bsdf.inputs["Alpha"].default_value
            above_cutoff = g.math("GREATER_THAN", alpha, parameters["cutoff"])
            # Preserve the inclusive cutoff when the node graph rounds socket values.
            at_cutoff = g.math("COMPARE", alpha, parameters["cutoff"], 1e-6)
            g.link(
                g.math("MAXIMUM", above_cutoff, at_cutoff),
                bsdf.inputs["Alpha"],
            )


def _specialized_material_system_preview(g, payload, family_id, resolution):
    family = payload["family"]
    parameters = family["parameters"]
    messages = [
        item["featureId"] + " (" + item["reason"] + ")"
        for item in resolution["fallbacks"]
    ]
    if messages:
        messages = ["optional features omitted: " + ", ".join(messages)]
    if resolution["resourceFallbacks"]:
        messages.append("runtime resource fallbacks applied")

    bsdf = g.bsdf()
    out = None
    volume_shader = None

    def set_input(name, value):
        socket = bsdf.inputs.get(name)
        if socket is None:
            messages.append("Principled BSDF input is unavailable: " + name)
            return
        for link in list(socket.links):
            g.nt.links.remove(link)
        if isinstance(value, (int, float)):
            value_node = g.new("ShaderNodeValue", "Family " + name)
            value_node.outputs[0].default_value = float(value)
            value = value_node.outputs[0]
        g.link(value, socket)

    if family_id == "adm.family.transmission":
        set_input("Base Color", parameters["surface_tint"])
        set_input("IOR", parameters["ior"])
        set_input("Transmission Weight", parameters["transmission"])
        thin_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.thin_transmission"),
            None,
        )
        if thin_feature is not None:
            thin = thin_feature["parameters"]
            thin_strength = float(thin["strength"])
            set_input(
                "Transmission Weight",
                g.math(
                    "ADD",
                    parameters["transmission"],
                    g.math(
                        "MULTIPLY",
                        thin_strength,
                        g.math("SUBTRACT", 1.0, parameters["transmission"]),
                    ),
                ),
            )
            set_input("Base Color", g.vmath("MULTIPLY", parameters["surface_tint"], thin["tint"]))
        if parameters.get("mode") == "SOLID" and float(parameters.get("thickness_m", 0.0)) > 0.0:
            vol = g.new("ShaderNodeVolumeAbsorption", "Transmission Volume Absorption")
            abs_col = parameters.get("absorption_color", [1.0, 1.0, 1.0])
            vol.inputs["Color"].default_value = (*abs_col[:3], 1.0)
            vol.inputs["Density"].default_value = max(float(parameters["thickness_m"]) * 2.5, 0.01)
            volume_shader = vol.outputs["Volume"]
        else:
            messages.append(
                "Transmission THIN mode is approximated by Principled surface transmission"
            )
    elif family_id == "adm.family.organic":
        set_input("Base Color", parameters["subsurface_color"])
        set_input("Subsurface Weight", parameters["scattering_strength"])
        set_input("Subsurface Scale", parameters["thickness_scale_m"])
        subsurface_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.subsurface_scattering"),
            None,
        )
        if subsurface_feature is not None:
            subsurface = subsurface_feature["parameters"]
            set_input("Subsurface Weight", float(subsurface["strength"]))
            scale_val = float(subsurface["thickness_scale_m"])
            thick_tex = _material_system_feature_texture(
                g, payload, subsurface_feature, "thickness_texture", messages, "organic thickness",
            )
            if thick_tex is not None:
                sep = g.new("ShaderNodeSeparateColor", "Organic Thickness Channel")
                g.link(thick_tex.outputs["Color"], sep.inputs[0])
                set_input("Subsurface Scale", g.math("MULTIPLY", sep.outputs["Red"], scale_val))
            else:
                set_input("Subsurface Scale", scale_val)
        thin_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.thin_transmission"),
            None,
        )
        if thin_feature is not None:
            thin = thin_feature["parameters"]
            thin_strength = float(thin["strength"])
            if thin_strength > 0.0:
                translucent = g.new("ShaderNodeBsdfTranslucent", "Organic Backlighting")
                g.link(g.vmath("MULTIPLY", parameters["subsurface_color"], thin["tint"]), translucent.inputs["Color"])
                mix_shader = g.new("ShaderNodeMixShader", "Organic Translucent Mix")
                mix_shader.inputs["Fac"].default_value = min(max(thin_strength, 0.0), 1.0)
                g.link(bsdf.outputs["BSDF"], mix_shader.inputs[1])
                g.link(translucent.outputs["BSDF"], mix_shader.inputs[2])
                out = g.output(mix_shader)
        messages.append(
            "Organic scattering is approximated by Cycles Principled subsurface and translucent backlighting"
        )
    elif family_id == "adm.family.fiber":
        set_input("Base Color", parameters["fiber_tint"])
        set_input("Roughness", parameters["fiber_roughness"])
        set_input("Anisotropic", parameters["anisotropy_strength"])
        messages.append(
            "Fiber shading is approximated by Principled anisotropy and rotation; geometric fur shells are not generated"
        )
    elif family_id == "adm.family.water":
        set_input("Base Color", parameters["water_tint"])
        set_input("Roughness", parameters["surface_roughness"])
        set_input("IOR", 1.333)
        set_input("Transmission Weight", 1.0)
        depth_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.water_depth_absorption"),
            None,
        )
        clarity_m = max(float(parameters.get("clarity_m", 5.0)), 0.01)
        abs_color = parameters["water_tint"]
        if depth_feature is not None:
            depth = depth_feature["parameters"]
            abs_color = depth["absorption_color"]
            clarity_m = max(float(depth.get("clarity_m", clarity_m)), 0.01)
            depth_mix = min(max(1.0 / clarity_m, 0.0), 1.0)
            set_input("Base Color", g.mix("RGBA", parameters["water_tint"], (*abs_color[:3], 1.0), depth_mix))
        vol = g.new("ShaderNodeVolumeAbsorption", "Water Depth Absorption")
        vol.inputs["Color"].default_value = (*abs_color[:3], 1.0)
        vol.inputs["Density"].default_value = min(max(1.0 / clarity_m, 0.01), 20.0)
        volume_shader = vol.outputs["Volume"]

        wave_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.water_waves"),
            None,
        )
        flow_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.water_flow"),
            None,
        )
        time_sec = 0.0
        if bpy.context.scene is not None:
            fps = max(float(bpy.context.scene.render.fps), 1.0)
            time_sec = float(bpy.context.scene.frame_current) / fps
        flow_offset = [0.0, 0.0]
        if flow_feature is not None:
            fp = flow_feature["parameters"]
            fdir = fp.get("direction", [1.0, 0.0])
            fspeed = float(fp.get("speed", 0.0))
            flow_offset[0] += float(fdir[0]) * fspeed * time_sec
            flow_offset[1] += float(fdir[1]) * fspeed * time_sec
        if wave_feature is not None:
            wp = wave_feature["parameters"]
            wspeed = wp.get("speed", [0.01, 0.02])
            small_scale = max(float(wp.get("small_scale", 1.0)), 0.01)
            large_scale = max(float(wp.get("large_scale", 0.1)), 0.001)
            geom = g.new("ShaderNodeNewGeometry", "Water Wave Position")
            pos = geom.outputs["Position"]
            small_noise = g.new("ShaderNodeTexNoise", "Water Small Wave")
            small_noise.inputs["Scale"].default_value = small_scale * 4.0
            small_off = (
                float(wspeed[0]) * time_sec + flow_offset[0],
                float(wspeed[1]) * time_sec + flow_offset[1],
                0.0,
            )
            g.link(g.vmath("ADD", pos, small_off), small_noise.inputs["Vector"])
            large_noise = g.new("ShaderNodeTexNoise", "Water Large Wave")
            large_noise.inputs["Scale"].default_value = large_scale * 4.0
            large_off = (
                -float(wspeed[1]) * 0.5 * time_sec + flow_offset[0] * 0.5,
                float(wspeed[0]) * 0.5 * time_sec + flow_offset[1] * 0.5,
                0.0,
            )
            g.link(g.vmath("ADD", pos, large_off), large_noise.inputs["Vector"])
            wave_height = g.math(
                "ADD",
                g.math("MULTIPLY", small_noise.outputs["Fac"], 0.4),
                g.math("MULTIPLY", large_noise.outputs["Fac"], 0.6),
            )
            bump = g.new("ShaderNodeBump", "Water Wave Bump")
            bump.inputs["Strength"].default_value = 0.35
            bump.inputs["Distance"].default_value = 0.05
            g.link(wave_height, bump.inputs["Height"])
            wave_norm = bump.outputs["Normal"]
            wave_tex = _material_system_feature_texture(
                g, payload, wave_feature, "normal_texture", messages, "water wave normal",
            )
            if wave_tex is not None:
                nmap = g.new("ShaderNodeNormalMap", "Water Wave Normal Map")
                g.link(wave_tex.outputs["Color"], nmap.inputs["Color"])
                wave_norm = g.vmath("NORMALIZE", g.mix("VECTOR", wave_norm, nmap.outputs["Normal"], 0.5))
            g.link(wave_norm, bsdf.inputs["Normal"])
            disp_m = float(wp.get("displacement_m", 0.0))
            if disp_m > 0.0:
                if out is None:
                    out = g.output(bsdf)
                wdisp = g.new("ShaderNodeDisplacement", "Water Wave Displacement")
                wdisp.inputs["Midlevel"].default_value = 0.5
                wdisp.inputs["Scale"].default_value = min(disp_m, 2.0)
                g.link(wave_height, wdisp.inputs["Height"])
                g.link(wdisp.outputs["Displacement"], out.inputs["Displacement"])

        foam_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.water_foam"),
            None,
        )
        if foam_feature is not None:
            foam = foam_feature["parameters"]
            foam_strength = float(foam.get("strength", 0.0))
            if foam_strength > 0.0:
                foam_tex = _material_system_feature_texture(
                    g, payload, foam_feature, "mask_texture", messages, "water foam mask",
                )
                if foam_tex is not None:
                    sep = g.new("ShaderNodeSeparateColor", "Water Foam Mask")
                    g.link(foam_tex.outputs["Color"], sep.inputs[0])
                    foam_fac = g.math("MULTIPLY", sep.outputs["Red"], foam_strength, clamp=True)
                else:
                    foam_fac = foam_strength
                    messages.append("Water shoreline foam uses authored strength without scene-depth input")
                cur_base = _from(bsdf.inputs["Base Color"]) or bsdf.inputs["Base Color"].default_value
                set_input("Base Color", g.mix("RGBA", cur_base, (0.95, 0.98, 1.0, 1.0), foam_fac))
                cur_r = _from(bsdf.inputs["Roughness"]) or bsdf.inputs["Roughness"].default_value
                set_input("Roughness", g.mix("FLOAT", cur_r, 0.7, foam_fac))
                set_input("Transmission Weight", g.math("SUBTRACT", 1.0, foam_fac, clamp=True))
        messages.append(
            "Water real-time scene-depth refraction is approximated by Cycles transmission and volume absorption"
        )
    elif family_id == "adm.family.interactive_surface":
        runtime_feature = next(
            (item for item in resolution["features"]
             if item["id"] == "adm.feature.interactive_runtime_surface"),
            None,
        )
        uv_set = 0
        if runtime_feature is not None:
            runtime = runtime_feature["parameters"]
            uv_set = int(runtime.get("uv_set", 0))
            messages.append(
                "Interactive Surface runtime texture "
                + str(runtime["surface_id"])
                + " is unavailable; the authored static fallback is used"
            )
        base_color_sock = bsdf.inputs["Base Color"]
        color = (
            base_color_sock.links[0].from_socket
            if base_color_sock.is_linked else base_color_sock.default_value
        )
        if base_color_sock.is_linked and base_color_sock.links[0].from_node.type == "TEX_IMAGE":
            tex_node = base_color_sock.links[0].from_node
            g.link(g.uv(uv_set), tex_node.inputs["Vector"])
        enabled = bool(parameters.get("enabled", True))
        brightness = float(parameters.get("brightness", 1.0))
        emissive_str = float(parameters.get("emission_strength", 1.0))
        if parameters.get("shading_mode") == "UNLIT":
            emission = g.new("ShaderNodeEmission", "Interactive Surface")
            if enabled:
                g.link(color, emission.inputs["Color"])
                g.link(brightness * emissive_str, emission.inputs["Strength"])
            else:
                g.link((0.0, 0.0, 0.0, 1.0), emission.inputs["Color"])
                g.link(0.0, emission.inputs["Strength"])
            out = g.new("ShaderNodeOutputMaterial", "Interactive Surface Output")
            g.link(emission.outputs["Emission"], out.inputs["Surface"])
            out.is_active_output = True
            messages.append(
                "Interactive Surface uses the static PBR color; runtime display content "
                "is unavailable"
            )
            _material_system_report(g.mat, messages)
            return out
        # LIT mode
        if enabled:
            set_input("Base Color", g.vmath("SCALE", color) if not isinstance(color, tuple) else tuple(c * brightness for c in color[:3]) + (1.0,))
            if not isinstance(color, tuple):
                bsdf.inputs["Base Color"].links[0].from_node.inputs["Scale"].default_value = brightness
            set_input("Emission Color", color)
            set_input("Emission Strength", brightness * emissive_str)
        else:
            set_input("Base Color", (0.02, 0.02, 0.02, 1.0))
            set_input("Emission Color", (0.0, 0.0, 0.0, 1.0))
            set_input("Emission Strength", 0.0)
        messages.append(
            "Interactive Surface uses the static PBR fallback; runtime display content "
            "is unavailable"
        )

    if out is None:
        out = g.output(bsdf)
    if volume_shader is not None:
        g.link(volume_shader, out.inputs["Volume"])
    _apply_material_system_shared_features(
        g, bsdf, payload, resolution, messages, output_node=out,
    )
    _material_system_report(g.mat, messages)
    return out


def _standard_material_system_preview(g, payload, resolution):
    messages = []
    bsdf = g.bsdf()
    out = g.output(bsdf)
    _apply_material_system_shared_features(
        g, bsdf, payload, resolution, messages, output_node=out,
    )
    _material_system_report(g.mat, messages)
    return out


def build_material_system_preview(mat):
    """Build supported ADM_material_system_v1 previews and report omitted effects."""
    try:
        raw = json.loads(mat[MATERIAL_SYSTEM_DATA])
        from .material_anim import material_system_animation_payload
        payload = material_system_animation_payload(mat, raw)
        supported_modules = {
            module["id"]: module["version"]
            for module in K.MATERIAL_REGISTRY["modules"]
        }
        resolution = resolve_features(payload, supported_modules)
    except (KeyError, TypeError, ValueError, MaterialSystemError) as exc:
        _material_system_report(mat, ["invalid material-system preview data: " + str(exc)])
        return None

    family = next(
        item for item in K.MATERIAL_REGISTRY["families"]
        if item["id"] == payload["family"]["id"]
    )
    if family["id"] == "adm.family.standard_pbr":
        return _standard_material_system_preview(_Graph(mat), payload, resolution)
    if family["id"] in {
        "adm.family.transmission",
        "adm.family.organic",
        "adm.family.fiber",
        "adm.family.water",
        "adm.family.interactive_surface",
    }:
        return _specialized_material_system_preview(
            _Graph(mat), payload, family["id"], resolution
        )
    if family["id"] != "adm.family.layered_surface":
        _material_system_report(
            mat, ["family preview is not implemented for " + family["id"]]
        )
        return None
    return _layered_material_system_preview(
        _Graph(mat), payload, resolution
    )


def build(mat):
    """Build the preview for ``mat``'s official profile; returns the preview output or None."""
    a = mat.adm
    color1_profile = K.has_color1_profile(a.shader, a.shader_version)
    version2 = a.shader_version == K.SHADER_PROFILE_V2 and a.shader != "INTERACTIVE"
    window = bpy.context.window_manager.adm if bpy.context.window_manager else None
    mask_preview = window is not None and window.vertex_color_preview
    disp_preview = displacement_preview_active(mat)
    fn = BUILDERS.get(a.shader)
    if color1_profile and a.shader in ("LAYERED", "TERRAIN_4"):
        fn = _terrain
    if mat.node_tree is None or (
            fn is None and not a.vertex_controls_enabled and not color1_profile
            and not mask_preview and not disp_preview):
        return None
    g = _Graph(mat)
    if mask_preview:
        layer = window.vertex_color_layer
        values = _vertex_color(g, layer)
        if window.vertex_color_channel == "RGBA":
            color = g.combine(values[:3])
        else:
            channel = values["RGBA".index(window.vertex_color_channel)]
            color = g.combine((channel, channel, channel))
        emission = g.new("ShaderNodeEmission", "Mask Preview")
        g.link(color, emission.inputs["Color"])
        return g.output(emission)
    bsdf = fn(g) if fn is not None else g.bsdf()
    if color1_profile:
        bsdf = _apply_color1_masks(g, bsdf)
    bsdf = _apply_vertex_controls(g, bsdf)
    out = g.output(bsdf)
    _wire_displacement(g, out)
    return out


def apply_vertex_controls(mat, bsdf):
    """Apply the shared vertex-control preview to an already-built preview BSDF."""
    if mat.node_tree is None or not mat.adm.vertex_controls_enabled:
        return bsdf
    return _apply_vertex_controls(_Graph(mat), bsdf)
