"""Material animation (§15 pbrParameter / shaderParameter, §18.1) <-> Blender actions.

A clip action animates a material through two action slots named after the material:

* ``MATERIAL`` slot -> ``Material.adm`` properties (``adm.layer_factor``, ``adm.params["x"].value_*``,
  ``adm.alpha_cutoff``),
* ``NODETREE`` slot -> the material's Principled BSDF node inputs (portable PBR fallback fields).
"""

import copy
import hashlib
import json
import re

import bpy
from bpy.app.handlers import persistent

from ..core import constants as K
from ..core.material_system import (
    material_system_animation_accessor,
    material_system_animation_decode,
    material_system_animation_encode,
    material_system_animation_parameter_definition,
    resolve_material_payload,
    resolve_material_system_animation_target,
    validate_material_payload,
)
from .materials import ALPHA_CLIP_NODE, _color_inputs, _from, principled_of, trace

PARAM_PATH_RE = re.compile(r'^adm\.params\[(?:"(.+)"|(\d+))\]\.(value_f|value_vec)$')
MATERIAL_SYSTEM_PARAM_PATH_RE = re.compile(
    r'^adm\.material_system_animation_values\["(ms_[0-9a-f]{64})"\]\.(value_f|value_vec)$')
VERTEX_CONTROL_PROP_BY_PARAM = {
    "tintOffset": "tint_offset",
    "normalMultiplier": "normal_multiplier",
    "reflectionMultiplier": "reflection_multiplier",
    "wetnessOffset": "wetness_offset",
}


def param_name_from_path(mat, data_path):
    """Shader parameter name addressed by an F-Curve path (Blender stores collection items by index)."""
    m = PARAM_PATH_RE.match(data_path)
    if not m:
        return None
    if m.group(1) is not None:
        return m.group(1)
    i = int(m.group(2))
    return mat.adm.params[i].name if i < len(mat.adm.params) else None


# ------------------------------------------------------------------------------------------------
# slots
# ------------------------------------------------------------------------------------------------
def find_slot(action, id_type, idb):
    if action is None or idb is None:
        return None
    for s in action.slots:
        if s.target_id_type != id_type:
            continue
        try:
            if idb in s.users():
                return s
        except Exception:
            pass
    name = idb.name if id_type == "MATERIAL" else getattr(idb, "_adm_owner_name", None)
    for s in action.slots:
        if s.target_id_type == id_type and name and s.name_display == name:
            return s
    return None


def material_slots(action, mat):
    """(material slot, node tree slot) of ``mat`` inside ``action``; either may be None."""
    if action is None:
        return None, None
    ms = find_slot(action, "MATERIAL", mat)
    ns = None
    if mat.node_tree is not None:
        for s in action.slots:
            if s.target_id_type != "NODETREE":
                continue
            try:
                if mat.node_tree in s.users():
                    ns = s
                    break
            except Exception:
                pass
        if ns is None:
            ns = next((s for s in action.slots if s.target_id_type == "NODETREE" and s.name_display == mat.name),
                      None)
    return ms, ns


def ensure_material_slots(action, mat, node_tree=True):
    ms, ns = material_slots(action, mat)
    if ms is None:
        ms = action.slots.new(id_type="MATERIAL", name=mat.name)
    if node_tree and ns is None and mat.node_tree is not None:
        ns = action.slots.new(id_type="NODETREE", name=mat.name)
    return ms, ns


def bind_material(mat, action, assign=None):
    """Assign ``action`` with the material's slots to the material and its node tree."""
    ms, ns = ensure_material_slots(action, mat)
    for idb, slot in ((mat, ms), (mat.node_tree, ns)):
        if idb is None or slot is None:
            continue
        if assign is not None:
            assign.assign(idb, action, slot)
        else:
            ad = idb.animation_data or idb.animation_data_create()
            ad.action = action
            ad.action_slot = slot
    return ms, ns


def animated_materials(action):
    """Materials with an animationId that own a slot in ``action``."""
    out = []
    if action is None:
        return out
    for mat in bpy.data.materials:
        if not mat.adm.animation_id.strip():
            continue
        ms, ns = material_slots(action, mat)
        if ms is not None or ns is not None:
            out.append((mat, ms, ns))
    return sorted(out, key=lambda x: x[0].adm.animation_id)


# ------------------------------------------------------------------------------------------------
# PBR sampling (export) - mirrors MaterialExporter factor logic
# ------------------------------------------------------------------------------------------------
def _scalar(f):
    return f[0] if isinstance(f, list) else f


def _normal_map_node(bsdf):
    s = _from(bsdf.inputs["Normal"])
    if s is not None and s.node.type == "NORMAL_MAP":
        return s.node
    return None


def pbr_values(mat):
    """Current (frame-evaluated) PBR fallback factor values of ``mat``."""
    bsdf = principled_of(mat)
    if bsdf is None:
        return {"baseColorFactor": list(mat.diffuse_color), "metallicFactor": mat.metallic,
                "roughnessFactor": mat.roughness, "emissiveFactor": [0.0, 0.0, 0.0],
                "alphaCutoff": mat.adm.alpha_cutoff}
    base = trace(bsdf.inputs["Base Color"])
    factor = list(bsdf.inputs["Base Color"].default_value[:3])
    if base is not None and base["node"] is not None:
        factor = base["factor"] if isinstance(base["factor"], list) else [base["factor"]] * 3
    alpha = float(bsdf.inputs["Alpha"].default_value)
    alpha_tr = trace(bsdf.inputs["Alpha"])
    clip = None
    if alpha_tr is not None:
        alpha = float(alpha_tr["factor"]) if not isinstance(alpha_tr["factor"], list) else 1.0
        clip = alpha_tr["clip"]
    mt = trace(bsdf.inputs["Metallic"])
    rt = trace(bsdf.inputs["Roughness"])
    metallic = float(bsdf.inputs["Metallic"].default_value) if mt is None else float(_scalar(mt["factor"]))
    rough = float(bsdf.inputs["Roughness"].default_value) if rt is None else float(_scalar(rt["factor"]))
    strength = float(bsdf.inputs["Emission Strength"].default_value)
    et = trace(bsdf.inputs["Emission Color"])
    ecol = list(bsdf.inputs["Emission Color"].default_value[:3])
    if et is not None and et["node"] is not None:
        ecol = et["factor"] if isinstance(et["factor"], list) else [et["factor"]] * 3
    out = {
        "baseColorFactor": [float(x) for x in factor] + [alpha],
        "metallicFactor": metallic,
        "roughnessFactor": rough,
        "emissiveFactor": [max(0.0, float(c) * strength) for c in ecol],
        "alphaCutoff": clip if (clip is not None and mat.adm.alpha_mode == "AUTO") else mat.adm.alpha_cutoff,
    }
    nm = _normal_map_node(bsdf)
    if nm is not None:
        out["normalScale"] = max(0.0, float(nm.inputs["Strength"].default_value))
    return out


def shader_param_values(mat, registry):
    """name -> current numeric value list for every animatable parameter of the material's shader."""
    a = mat.adm
    key = a.shader_key()
    params = registry.get(key, {})
    out = {}
    for name, prm in params.items():
        if not prm.get("animatable") or prm.get("type") not in K.SHADER_NUMERIC_DIMS:
            continue
        n = K.SHADER_NUMERIC_DIMS[prm["type"]]
        if key == K.SHADER_LAYERED and name == "layer_factor":
            out[name] = [a.layer_factor]
            continue
        v = a.params.get(name)
        if v is None or not v.use:
            d = prm.get("default")
            out[name] = [float(d)] if n == 1 else [float(x) for x in d]
        else:
            out[name] = [v.value_f] if n == 1 else list(v.value_vec[:n])
    if a.vertex_controls_enabled:
        for name, prop in VERTEX_CONTROL_PROP_BY_PARAM.items():
            out[name] = [float(getattr(a, prop))]
    return out


def animated_shader_params(mat, fcurves):
    names = set()
    for fc in fcurves:
        if fc.data_path == "adm.layer_factor":
            names.add("layer_factor")
        for name, prop in VERTEX_CONTROL_PROP_BY_PARAM.items():
            if fc.data_path == f"adm.{prop}":
                names.add(name)
        name = param_name_from_path(mat, fc.data_path)
        if name:
            names.add(name)
    return names


def material_system_animation_key(target):
    encoded = json.dumps(target, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return "ms_" + hashlib.sha256(encoded).hexdigest()


def ensure_material_system_animation_value(mat, target):
    """Create or retrieve the hidden, keyable Blender value for one stable material-system target."""
    from .materials import MATERIAL_SYSTEM_DATA

    if MATERIAL_SYSTEM_DATA not in mat:
        raise ValueError(f"material '{mat.name}' has no {K.MATERIAL_SYSTEM_EXT} payload")
    payload = json.loads(mat[MATERIAL_SYSTEM_DATA])
    definition, authored_value = resolve_material_system_animation_target(payload, target)
    if mat.adm.animation_id.strip() != target["materialId"]:
        raise ValueError("material animation ID does not match the target")
    name = material_system_animation_key(target)
    entry = mat.adm.material_system_animation_values.get(name)
    if entry is not None:
        if entry.target_json != json.dumps(target, sort_keys=True, separators=(",", ":"), ensure_ascii=False):
            raise ValueError("material-system animation key collision")
        return entry, definition
    entry = mat.adm.material_system_animation_values.add()
    entry.name = name
    entry.target_json = json.dumps(target, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    entry.value_type = definition["type"]
    numeric = material_system_animation_encode(definition, authored_value)
    if definition["type"] in ("F32", "BOOL", "ENUM"):
        entry.value_f = numeric[0]
    else:
        entry.value_vec = tuple(numeric) + (0.0,) * (4 - len(numeric))
    return entry, definition


def material_system_animation_targets(mat):
    """Return registry-backed animatable targets authored by this material."""
    from .materials import MATERIAL_SYSTEM_DATA

    if MATERIAL_SYSTEM_DATA not in mat or not mat.adm.animation_id.strip():
        return []
    payload = resolve_material_payload(json.loads(mat[MATERIAL_SYSTEM_DATA]))
    family_data = payload["family"]
    family = next(
        item for item in K.MATERIAL_REGISTRY["families"]
        if item["id"] == family_data["id"] and item["version"] == family_data["version"]
    )
    common = {
        "kind": "materialSystemParameter",
        "materialId": mat.adm.animation_id.strip(),
        "familyId": family_data["id"],
        "familyVersion": family_data["version"],
    }
    candidates = []

    def add(scope, definitions, owner=None):
        for definition in definitions:
            if not definition.get("animatable"):
                continue
            target = dict(common, scope=scope, parameterId=definition["id"])
            if scope == "layer":
                target["layerId"] = owner["id"]
            elif scope == "feature":
                target.update({
                    "featureId": owner["id"],
                    "featureVersion": owner["version"],
                    "instanceId": owner["instanceId"],
                })
            material_system_animation_accessor(definition)
            resolved_definition, authored_value = resolve_material_system_animation_target(
                payload, target)
            candidates.append((target, resolved_definition, authored_value))

    add("family", family["parameters"])
    for layer in family_data.get("layers", []):
        add("layer", family.get("layerParameters", []), layer)
    for feature in payload["features"]:
        module = next(
            item for item in K.MATERIAL_REGISTRY["modules"]
            if item["id"] == feature["id"] and item["version"] == feature["version"]
        )
        add("feature", module["parameters"], feature)
    return candidates


def material_system_animation_value(entry):
    kind = entry.value_type
    if kind in ("F32", "BOOL", "ENUM"):
        return [float(entry.value_f)]
    dimensions = K.SHADER_NUMERIC_DIMS[kind]
    return [float(value) for value in entry.value_vec[:dimensions]]


def animated_material_system_params(mat, fcurves):
    names = set()
    for curve in fcurves:
        match = MATERIAL_SYSTEM_PARAM_PATH_RE.match(curve.data_path)
        if match:
            names.add(match.group(1))
    return names


def material_system_animation_rows(mat, names=None):
    selected = None if names is None else set(names)
    return {
        entry.name: (json.loads(entry.target_json), material_system_animation_value(entry))
        for entry in mat.adm.material_system_animation_values
        if selected is None or entry.name in selected
    }


def material_system_animation_payload(mat, payload):
    """Apply evaluated animation values to a copy for preview without changing authored data."""
    effective = resolve_material_payload(copy.deepcopy(payload))
    for entry in mat.adm.material_system_animation_values:
        target = json.loads(entry.target_json)
        if target.get("materialId") != mat.adm.animation_id.strip():
            raise ValueError(f"material-system animation value '{entry.name}' has a mismatched material ID")
        definition, _authored = resolve_material_system_animation_target(effective, target)
        value = material_system_animation_decode(
            definition, material_system_animation_value(entry))
        scope = target["scope"]
        parameter_id = target["parameterId"]
        if scope == "family":
            values = effective["family"]["parameters"]
        elif scope == "layer":
            layer = next(layer for layer in effective["family"]["layers"]
                         if layer["id"] == target["layerId"])
            values = layer["parameters"]
        else:
            feature = next(feature for feature in effective["features"]
                           if feature["instanceId"] == target["instanceId"])
            values = feature["parameters"]
        values[parameter_id] = value
    validate_material_payload(effective)
    return effective


def material_system_animation_interpolation(name, fcurves, definition):
    path_prefix = f'adm.material_system_animation_values["{name}"].'
    curves = [curve for curve in fcurves if curve.data_path.startswith(path_prefix)]
    modes = [
        point.interpolation
        for curve in curves
        for point in list(curve.keyframe_points)[:-1]
    ]
    if definition["type"] in ("BOOL", "ENUM"):
        return "STEP" if all(mode == "CONSTANT" for mode in modes) else None
    if not modes:
        return "LINEAR"
    constant_modes = {mode == "CONSTANT" for mode in modes}
    if len(constant_modes) > 1:
        return None
    return "STEP" if constant_modes == {True} else "LINEAR"


@persistent
def _refresh_material_system_animation_previews(_scene, _depsgraph=None):
    from bpy_extras import anim_utils
    from .materials import MATERIAL_SYSTEM_DATA, refresh_shader_preview

    for mat in bpy.data.materials:
        if MATERIAL_SYSTEM_DATA not in mat or not len(mat.adm.material_system_animation_values):
            continue
        animation_data = mat.animation_data
        action = animation_data.action if animation_data else None
        slot = animation_data.action_slot if animation_data and action else None
        if action is None or slot is None:
            continue
        channelbag = anim_utils.action_get_channelbag_for_slot(action, slot)
        if channelbag is None or not any(
                MATERIAL_SYSTEM_PARAM_PATH_RE.match(curve.data_path)
                for curve in channelbag.fcurves):
            continue
        refresh_shader_preview(mat)


def register_animation_preview_handler():
    handler = _refresh_material_system_animation_previews
    if handler not in bpy.app.handlers.frame_change_post:
        bpy.app.handlers.frame_change_post.append(handler)


def unregister_animation_preview_handler():
    handler = _refresh_material_system_animation_previews
    if handler in bpy.app.handlers.frame_change_post:
        bpy.app.handlers.frame_change_post.remove(handler)


# ------------------------------------------------------------------------------------------------
# import: resolve writable sockets/properties for a PBR parameter
# ------------------------------------------------------------------------------------------------
def _socket_path(sock):
    return sock.path_from_id() + ".default_value"


def _factor_socket(nt, target, color):
    """Socket holding the constant factor feeding ``target`` (inserting a multiply node if needed)."""
    if not target.is_linked:
        return target
    s = _from(target)
    walk = s
    guard = 0
    while walk is not None and guard < 8:
        guard += 1
        n = walk.node
        if n.type == "MATH" and n.operation in ("GREATER_THAN", "ROUND"):
            walk = _from(n.inputs[0])
            continue
        if n.type == "MATH" and n.operation == "MULTIPLY":
            a, b = n.inputs[0], n.inputs[1]
            if a.is_linked and not b.is_linked:
                return b
            if b.is_linked and not a.is_linked:
                return a
        if n.type == "MIX" and getattr(n, "data_type", "") == "RGBA" and n.blend_type == "MULTIPLY":
            cols = _color_inputs(n)
            const = [c for c in cols if not c.is_linked]
            if len(const) == 1:
                return const[0]
        break
    # insert a multiply node right before the target socket
    if color:
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs[0].default_value = 1.0
        mix.location = (target.node.location.x - 220, target.node.location.y - 40)
        ca, cb = _color_inputs(mix)[:2]
        nt.links.new(s, ca)
        cb.default_value = (1.0, 1.0, 1.0, 1.0)
        nt.links.new(next(o for o in mix.outputs if o.type == "RGBA"), target)
        return cb
    mul = nt.nodes.new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    mul.location = (target.node.location.x - 220, target.node.location.y - 40)
    nt.links.new(s, mul.inputs[0])
    mul.inputs[1].default_value = 1.0
    nt.links.new(mul.outputs[0], target)
    return mul.inputs[1]


def pbr_write_targets(mat, param):
    """List of ``(id_kind, data_path, array_index, component, scale)`` receiving ADM value[component]*scale.

    Returns None when the material cannot express the parameter.
    """
    if param == "alphaCutoff":
        out = [("MATERIAL", "adm.alpha_cutoff", 0, 0, 1.0)]
        if mat.node_tree is not None:
            node = mat.node_tree.nodes.get(ALPHA_CLIP_NODE)
            if node is not None:
                out.append(("NODETREE", _socket_path(node.inputs[1]), 0, 0, 1.0))
        return out
    bsdf = principled_of(mat)
    if bsdf is None:
        return None
    nt = mat.node_tree
    if param == "baseColorFactor":
        col = _factor_socket(nt, bsdf.inputs["Base Color"], True)
        alpha = _factor_socket(nt, bsdf.inputs["Alpha"], False)
        return [("NODETREE", _socket_path(col), i, i, 1.0) for i in range(3)] + \
               [("NODETREE", _socket_path(alpha), 0, 3, 1.0)]
    if param in ("metallicFactor", "roughnessFactor"):
        sock = _factor_socket(nt, bsdf.inputs["Metallic" if param == "metallicFactor" else "Roughness"], False)
        return [("NODETREE", _socket_path(sock), 0, 0, 1.0)]
    if param == "emissiveFactor":
        st = bsdf.inputs["Emission Strength"]
        if st.is_linked:
            return None
        if st.default_value <= 0.0:
            st.default_value = 1.0
        col = _factor_socket(nt, bsdf.inputs["Emission Color"], True)
        return [("NODETREE", _socket_path(col), i, i, 1.0 / st.default_value) for i in range(3)]
    if param == "normalScale":
        nm = _normal_map_node(bsdf)
        if nm is None or nm.inputs["Strength"].is_linked:
            return None
        return [("NODETREE", _socket_path(nm.inputs["Strength"]), 0, 0, 1.0)]
    return None


def shader_write_targets(mat, param, n):
    """``(data_path, array_index, component)`` for a shader parameter on ``Material.adm``."""
    a = mat.adm
    prop = VERTEX_CONTROL_PROP_BY_PARAM.get(param)
    if prop is not None:
        if not a.vertex_controls_enabled:
            return None
        return [(f"adm.{prop}", 0, 0)]
    if a.shader == "LAYERED" and param == "layer_factor":
        return [("adm.layer_factor", 0, 0)]
    v = a.params.get(param)
    if v is None:
        v = a.params.add()
        v.name = param
    v.use = True
    if n == 1:
        return [(f'adm.params["{param}"].value_f', 0, 0)]
    return [(f'adm.params["{param}"].value_vec', i, i) for i in range(n)]
