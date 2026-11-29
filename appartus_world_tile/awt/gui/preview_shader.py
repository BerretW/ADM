"""VTK material-preview shader extensions."""

from __future__ import annotations

import hashlib
import io
import os

import numpy as np
from PIL import Image

from ..material import MAX_TEXTURE_BYTES, MAX_TEXTURE_PIXELS, MapSlot, normal_preview_array, prepare_texture
from ..bake import _srgb_to_linear


_PARALLAX_GLSL = """
vec2 admUv = tcoordVCVSOutput;
vec2 admDx = dFdx(admUv);
vec2 admDy = dFdy(admUv);
vec3 admPosDx = dFdx(admPositionVC);
vec3 admPosDy = dFdy(admPositionVC);
float admDet = admDx.x * admDy.y - admDx.y * admDy.x;
vec3 admCross = cross(admPosDx, admPosDy);
if (gl_FrontFacing && abs(admDet) > 1e-12 && length(admCross) > 1e-12) {
    vec3 n = normalize(admCross);
    vec3 t0 = (admPosDx * admDy.y - admPosDy * admDx.y) / admDet;
    vec3 b0 = (admPosDy * admDx.x - admPosDx * admDy.x) / admDet;
    vec3 tangent = t0 - n * dot(n, t0);
    if (length(tangent) > 1e-12 && length(b0) > 1e-12) {
        vec3 t = normalize(tangent);
        vec3 b = normalize(cross(n, t)) * (dot(cross(n, t), b0) < 0.0 ? -1.0 : 1.0);
        vec3 v = cameraParallel == 1 ? vec3(0.0, 0.0, 1.0) : normalize(-admPositionVC);
        vec3 view = normalize(vec3(dot(v, t), dot(v, b), dot(v, n)));
        if (view.z > 0.0) {
            vec2 ray = -view.xy / max(view.z, 0.1) * admParallaxScale;
            if (admParallaxMode == 1) {
                float height = clamp(textureGrad(admHeight, admUv, admDx, admDy).r
                                     * admHeightScale + admHeightBias, 0.0, 1.0);
                vec2 offset = ray * (height - 0.5);
                offset *= min(1.0, admParallaxScale / max(length(offset), 1e-12));
                admUv += offset;
            } else {
                ray *= min(1.0, admParallaxScale / max(length(ray), 1e-12));
                int count = int(round(float(admMinSteps) + float(admMaxSteps - admMinSteps)
                                      * (1.0 - clamp(view.z, 0.0, 1.0))));
                float previousDepth = 0.0;
                float height = clamp(textureGrad(admHeight, admUv, admDx, admDy).r
                                     * admHeightScale + admHeightBias, 0.0, 1.0);
                float previousDelta = -(1.0 - height);
                for (int i = 1; i <= 256 && previousDelta < 0.0; ++i) {
                    if (i > count) break;
                    float depth = float(i) / float(count);
                    height = clamp(textureGrad(admHeight, admUv + ray * depth, admDx, admDy).r
                                   * admHeightScale + admHeightBias, 0.0, 1.0);
                    float delta = depth - (1.0 - height);
                    if (delta >= 0.0) {
                        float fraction = clamp(-previousDelta / (delta - previousDelta), 0.0, 1.0);
                        admUv += ray * mix(previousDepth, depth, fraction);
                        break;
                    }
                    previousDepth = depth;
                    previousDelta = delta;
                }
            }
        }
    }
}
//VTK::UniformFlow::Impl
"""


def _mip_chain_bytes(shape, itemsize: int) -> int:
    height, width = shape[:2]
    components = int(np.prod(shape[2:])) if len(shape) > 2 else 1
    total = 0
    while True:
        total += width * height * components * itemsize
        if width == 1 and height == 1:
            return total
        width = max(1, width // 2)
        height = max(1, height // 2)


def _height_samples(slot: MapSlot) -> np.ndarray:
    with open(slot.path, "rb") as stream:
        magic = stream.read(12)
        if magic[:4] in (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"):
            from ..adm_export import _core, _multichannel_tiff16
            _core()
            prepared = _multichannel_tiff16(slot.path, os.path.splitext(os.path.basename(slot.path))[0])
        else:
            prepared = None
        if magic.startswith((b"DDS ", b"\xabKTX 20\xbb\r\n\x1a\n")):
            stream.seek(0)
            data = stream.read(MAX_TEXTURE_BYTES + 1)
            if len(data) > MAX_TEXTURE_BYTES:
                raise ValueError("GPU height texture exceeds the file size limit")
            from ..adm_export import _core
            _core()
            from adm_blender.core import gputex
            try:
                info = gputex.parse(data, gputex.mime_of(data), strict=True)
            except gputex.GpuTextureError:
                info = None
            if info is not None and info["kind"] == "R16":
                if info["width"] * info["height"] > MAX_TEXTURE_PIXELS:
                    raise ValueError(f"Texture dimensions exceed the {MAX_TEXTURE_PIXELS:,}-pixel limit")
                scalar = gputex.decode_scalar_level(data, info).astype(np.float32) / 65535.0
                samples = scalar if slot.channel == 0 else np.full_like(scalar, 1.0 if slot.channel == 3 else 0.0)
                return 1.0 - samples if slot.invert else samples
    if prepared is None:
        prepared = prepare_texture(slot.path)
    png16 = prepared.data.startswith(b"\x89PNG\r\n\x1a\n") and prepared.data[24] == 16
    if png16:
        from vtkmodules.util.numpy_support import vtk_to_numpy
        from vtkmodules.vtkIOImage import vtkPNGReader

        reader = vtkPNGReader()
        try:
            from vtkmodules.vtkIOCore import vtkMemoryResourceStream
        except ImportError:
            vtkMemoryResourceStream = None
        if vtkMemoryResourceStream is not None and hasattr(reader, "SetStream"):
            stream = vtkMemoryResourceStream()
            stream.SetBuffer(prepared.data, len(prepared.data))
            reader.SetStream(stream)
        else:
            reader.SetMemoryBuffer(prepared.data)
            reader.SetMemoryBufferLength(len(prepared.data))
        reader.Update()
        image = reader.GetOutput()
        scalars = image.GetPointData().GetScalars()
        width, height, depth = image.GetDimensions()
        if reader.GetErrorCode() or scalars is None or depth != 1 or (width, height) != (prepared.width, prepared.height):
            raise ValueError(f"Could not decode 16-bit PNG height texture: {slot.path}")
        values = vtk_to_numpy(scalars)
        if values.dtype != np.uint16:
            raise ValueError(f"16-bit PNG height texture lost precision: {slot.path}")
        channels = scalars.GetNumberOfComponents()
        values = values.reshape(height, width, channels)[::-1]
        if slot.channel == 3 and channels in (1, 3):
            samples = np.ones((height, width), dtype=np.float32)
        else:
            channel = (0 if slot.channel < 3 else 1) if channels == 2 else (
                0 if channels == 1 else slot.channel)
            samples = values[..., channel].astype(np.float32) / 65535.0
        return 1.0 - samples if slot.invert else samples
    with Image.open(io.BytesIO(prepared.data)) as image:
        if image.mode in ("I", "I;16", "I;16B", "I;16L"):
            values = np.asarray(image, dtype=np.float32)
            peak = 65535.0 if image.mode.startswith("I;16") or values.max() > 255 else 255.0
            samples = np.ones_like(values) if slot.channel == 3 else values / peak
        else:
            samples = np.asarray(image.convert("RGBA"), dtype=np.float32)[..., slot.channel] / 255.0
    return 1.0 - samples if slot.invert else samples


def _install_view_position(shader, asset_position=False, asset_position_attribute=None):
    shader.AddVertexShaderReplacement(
        "//VTK::Camera::Dec", True, "//VTK::Camera::Dec\nuniform mat4 MCVCMatrix;", False)
    shader.AddVertexShaderReplacement(
        "uniform mat4 MCVCMatrix;", False,
        "#ifndef ADM_MCVC_MATRIX_DECLARED\n#define ADM_MCVC_MATRIX_DECLARED\n"
        "uniform mat4 MCVCMatrix;\n#endif", True)
    declarations = "//VTK::PositionVC::Dec\nout vec3 admPositionVC;"
    if asset_position:
        if asset_position_attribute:
            declarations += "\nin vec3 admAssetPositionMC;"
        declarations += "\nout vec3 admAssetPosition;"
    shader.AddVertexShaderReplacement("//VTK::PositionVC::Dec", True, declarations, False)
    implementation = "//VTK::PositionVC::Impl\nadmPositionVC = (MCVCMatrix * vertexMC).xyz;"
    if asset_position:
        source = "admAssetPositionMC" if asset_position_attribute else "vertexMC.xyz"
        implementation += f"\nadmAssetPosition = {source};"
    shader.AddVertexShaderReplacement(
        "//VTK::PositionVC::Impl", True, implementation, False)


def _observe_self_shadow_shader(mapper, on_change=None):
    from vtkmodules.util.misc import calldata_type
    from vtkmodules.vtkCommonCore import VTK_OBJECT, vtkCommand

    status = {"checked": False, "applied": False}

    def begin(_caller, _event):
        if status["checked"]:
            status["checked"] = False
            if on_change is not None:
                on_change(status)

    @calldata_type(VTK_OBJECT)
    def check(_caller, _event, program=None):
        fragment = program.GetFragmentShader() if program is not None else None
        source = (fragment.GetSource() or "") if fragment is not None else ""
        applied = bool(
            program is not None and program.GetCompiled() and "Lo += admWeight" in source
            and "Lo += radiance * (diffuse + specular) * NdV;" not in source
            and "Lo += radiance * (diffuse + specular) * NdL;" not in source
        )
        changed = not status["checked"] or status["applied"] != applied
        status.update(checked=True, applied=applied)
        if changed and on_change is not None:
            on_change(status)

    mapper.AddObserver(vtkCommand.StartEvent, begin)
    mapper.AddObserver(vtkCommand.UpdateShaderEvent, check)
    return status


def unsupported_material_preview_effects(material):
    """Return enabled material effects that the VTK preview does not render."""
    effects = []
    if material.parallax_self_shadow.enabled:
        effects.append("parallax self-shadow")
    if material.displacement.enabled:
        effects.append("material displacement")
    if material.distance_lod.enabled:
        effects.append("material distance LOD")
    return effects


def install_parallax(actor, pv, surface, material):
    """Apply a per-fragment, view-dependent parallax effect to a single PBR surface."""
    if material.parallax_mode == "NONE" or not surface.height_map.path or surface.parallax_scale == 0:
        return False
    if material.parallax_mode not in ("PARALLAX", "PARALLAX_OCCLUSION"):
        raise ValueError(f"Unknown parallax mode: {material.parallax_mode}")
    if not 1 <= material.parallax_min_steps <= material.parallax_max_steps <= 256:
        raise ValueError("POM steps must satisfy 1 <= minimum <= maximum <= 256")
    material.triplanar.validate()
    height = pv.Texture(_height_samples(surface.height_map))
    height.repeat = True
    height.interpolate = True
    actor.prop.SetTexture("admHeight", height)
    shader = actor.GetShaderProperty()
    uniforms = shader.GetFragmentCustomUniforms()
    uniforms.SetUniformf("admParallaxScale", float(surface.parallax_scale))
    uniforms.SetUniformf("admHeightScale", float(surface.height_scale))
    uniforms.SetUniformf("admHeightBias", float(surface.height_bias))
    uniforms.SetUniformi("admParallaxMode", 1 if material.parallax_mode == "PARALLAX" else 2)
    uniforms.SetUniformi("admMinSteps", int(material.parallax_min_steps))
    uniforms.SetUniformi("admMaxSteps", int(material.parallax_max_steps))
    _install_view_position(shader)
    shader.AddFragmentShaderReplacement(
        "//VTK::PositionVC::Dec", True, "//VTK::PositionVC::Dec\nin vec3 admPositionVC;", False)
    shader.AddFragmentShaderReplacement("//VTK::UniformFlow::Impl", True, _PARALLAX_GLSL, False)
    for name in ("albedoTex", "materialTex", "normalTex", "emissiveTex"):
        shader.AddFragmentShaderReplacement(
            f"texture({name}, tcoordVCVSOutput)", False,
            f"textureGrad({name}, admUv, admDx, admDy)", True,
        )
    return True


_ANTI_TILING_FUNCTIONS = """
struct ADM_anti_tap {
    vec2 uv;
    vec2 dx;
    vec2 dy;
    float weight;
    mat2 transform;
};
uint admAntiHash(uvec2 cell, uint seed) {
    uint h = uint(cell.x) * 0x9E3779B1u;
    h ^= uint(cell.y) * 0x85EBCA77u;
    h ^= seed;
    h ^= h >> 16;
    h *= 0x7FEB352Du;
    h ^= h >> 15;
    h *= 0x846CA68Bu;
    return h ^ (h >> 16);
}
ADM_anti_tap admMakeAntiTap(vec2 uv, vec2 dx, vec2 dy, float cellSize, uint seed,
                            ivec2 cell, float weight) {
    uint h = admAntiHash(uvec2(cell), seed);
    int rotation = int(h & 3u);
    mat2 m = mat2(1.0);
    if (rotation == 1) m = mat2(0.0, 1.0, -1.0, 0.0);
    else if (rotation == 2) m = mat2(-1.0, 0.0, 0.0, -1.0);
    else if (rotation == 3) m = mat2(0.0, -1.0, 1.0, 0.0);
    if ((h & 4u) != 0u) m[0] = -m[0];
    uint r = admAntiHash(uvec2(cell) ^ uvec2(0xA511E9B3u, 0x63D83595u),
                         seed ^ 0x9E3779B9u);
    vec2 offset = vec2(float(r & 0xFFFFu), float(r >> 16)) / 65536.0;
    vec2 q = uv / cellSize;
    vec2 local = q - vec2(cell);
    return ADM_anti_tap(m * local + offset, m * dx / cellSize,
                        m * dy / cellSize, weight, m);
}
void admAntiTaps(vec2 uv, vec2 dx, vec2 dy, float cellSize, uint seed,
                 out ADM_anti_tap a, out ADM_anti_tap b,
                 out ADM_anti_tap c, out ADM_anti_tap d) {
    vec2 q = uv / cellSize;
    ivec2 cell = ivec2(floor(q));
    vec2 f = fract(q);
    vec2 t = f * f * (3.0 - 2.0 * f);
    a = admMakeAntiTap(uv, dx, dy, cellSize, seed, cell,
                       (1.0 - t.x) * (1.0 - t.y));
    b = admMakeAntiTap(uv, dx, dy, cellSize, seed, cell + ivec2(1, 0),
                       t.x * (1.0 - t.y));
    c = admMakeAntiTap(uv, dx, dy, cellSize, seed, cell + ivec2(0, 1),
                       (1.0 - t.x) * t.y);
    d = admMakeAntiTap(uv, dx, dy, cellSize, seed, cell + ivec2(1, 1),
                       t.x * t.y);
}
vec4 admAntiSampleTaps(sampler2D image, ADM_anti_tap a, ADM_anti_tap b,
                       ADM_anti_tap c, ADM_anti_tap d) {
    return a.weight * textureGrad(image, a.uv, a.dx, a.dy)
         + b.weight * textureGrad(image, b.uv, b.dx, b.dy)
         + c.weight * textureGrad(image, c.uv, c.dx, c.dy)
         + d.weight * textureGrad(image, d.uv, d.dx, d.dy);
}
vec4 admAntiSample(sampler2D image, vec2 uv, vec2 dx, vec2 dy,
                   float cellSize, uint seed) {
    ADM_anti_tap a; ADM_anti_tap b; ADM_anti_tap c; ADM_anti_tap d;
    admAntiTaps(uv, dx, dy, cellSize, seed, a, b, c, d);
    return admAntiSampleTaps(image, a, b, c, d);
}
vec3 admAntiNormalTaps(sampler2D image, ADM_anti_tap a, ADM_anti_tap b,
                       ADM_anti_tap c, ADM_anti_tap d, float normalStrength) {
    vec3 na = textureGrad(image, a.uv, a.dx, a.dy).rgb * 2.0 - 1.0;
    vec3 nb = textureGrad(image, b.uv, b.dx, b.dy).rgb * 2.0 - 1.0;
    vec3 nc = textureGrad(image, c.uv, c.dx, c.dy).rgb * 2.0 - 1.0;
    vec3 nd = textureGrad(image, d.uv, d.dx, d.dy).rgb * 2.0 - 1.0;
    na = admScaleTangentNormal(na, normalStrength);
    nb = admScaleTangentNormal(nb, normalStrength);
    nc = admScaleTangentNormal(nc, normalStrength);
    nd = admScaleTangentNormal(nd, normalStrength);
    na.xy = transpose(a.transform) * na.xy;
    nb.xy = transpose(b.transform) * nb.xy;
    nc.xy = transpose(c.transform) * nc.xy;
    nd.xy = transpose(d.transform) * nd.xy;
    vec3 mixed = a.weight * normalize(na) + b.weight * normalize(nb)
               + c.weight * normalize(nc) + d.weight * normalize(nd);
    return length(mixed) > 1e-12 ? normalize(mixed) : vec3(0.0, 0.0, 1.0);
}
vec3 admAntiNormal(sampler2D image, vec2 uv, vec2 dx, vec2 dy,
                   float cellSize, uint seed, float normalStrength) {
    ADM_anti_tap a; ADM_anti_tap b; ADM_anti_tap c; ADM_anti_tap d;
    admAntiTaps(uv, dx, dy, cellSize, seed, a, b, c, d);
    return admAntiNormalTaps(image, a, b, c, d, normalStrength);
}
"""

_STOCHASTIC_FUNCTIONS = """
ADM_anti_tap admMakeStochasticTap(vec2 uv, vec2 dx, vec2 dy, float cellSize,
                                  uint seed, float offsetStrength,
                                  ivec2 cell, float weight) {
    uint r = admAntiHash(uvec2(cell) ^ uvec2(0xA511E9B3u, 0x63D83595u),
                         seed ^ 0x9E3779B9u);
    vec2 offset = offsetStrength * vec2(float(r & 0xFFFFu), float(r >> 16)) / 65536.0;
    vec2 q = uv / cellSize;
    return ADM_anti_tap(q - vec2(cell) + offset, dx / cellSize, dy / cellSize,
                        weight, mat2(1.0));
}
float admStochasticShape(float fraction, float sharpness) {
    float smoothValue = fraction * fraction * (3.0 - 2.0 * fraction);
    float upper = pow(smoothValue, sharpness);
    float lower = pow(1.0 - smoothValue, sharpness);
    return upper / max(upper + lower, 1e-12);
}
void admStochasticTaps(vec2 uv, vec2 dx, vec2 dy, float cellSize, uint seed,
                      float offsetStrength, float sharpness,
                      out ivec2 cellOrigin,
                      out ADM_anti_tap a, out ADM_anti_tap b,
                      out ADM_anti_tap c, out ADM_anti_tap d) {
    vec2 q = uv / cellSize;
    ivec2 cell = ivec2(floor(q));
    cellOrigin = cell;
    vec2 t = vec2(admStochasticShape(fract(q.x), sharpness),
                  admStochasticShape(fract(q.y), sharpness));
    a = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength, cell,
                             (1.0 - t.x) * (1.0 - t.y));
    b = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength,
                             cell + ivec2(1, 0), t.x * (1.0 - t.y));
    c = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength,
                             cell + ivec2(0, 1), (1.0 - t.x) * t.y);
    d = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength,
                             cell + ivec2(1, 1), t.x * t.y);
}
void admStochasticMapTaps(vec2 uv, vec2 dx, vec2 dy, float cellSize, uint seed,
                          float offsetStrength, ivec2 cell, float weightA, float weightB,
                          float weightC, float weightD,
                          out ADM_anti_tap a, out ADM_anti_tap b,
                          out ADM_anti_tap c, out ADM_anti_tap d) {
    a = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength, cell, weightA);
    b = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength,
                             cell + ivec2(1, 0), weightB);
    c = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength,
                             cell + ivec2(0, 1), weightC);
    d = admMakeStochasticTap(uv, dx, dy, cellSize, seed, offsetStrength,
                             cell + ivec2(1, 1), weightD);
}
vec4 admStochasticSampleTaps(sampler2D image, ADM_anti_tap a, ADM_anti_tap b,
                             ADM_anti_tap c, ADM_anti_tap d, vec2 baseUv,
                             vec2 baseDx, vec2 baseDy, float variationStrength) {
    return mix(textureGrad(image, baseUv, baseDx, baseDy),
               admAntiSampleTaps(image, a, b, c, d), variationStrength);
}
vec3 admStochasticNormalTaps(sampler2D image, ADM_anti_tap a, ADM_anti_tap b,
                             ADM_anti_tap c, ADM_anti_tap d, vec2 baseUv,
                             vec2 baseDx, vec2 baseDy, float normalStrength,
                             float variationStrength) {
    vec3 base = textureGrad(image, baseUv, baseDx, baseDy).rgb * 2.0 - 1.0;
    base = admScaleTangentNormal(base, normalStrength);
    vec3 stochastic = admAntiNormalTaps(image, a, b, c, d, normalStrength);
    vec3 mixed = mix(normalize(base), stochastic, variationStrength);
    return length(mixed) > 1e-12 ? normalize(mixed) : vec3(0.0, 0.0, 1.0);
}
"""


_NORMAL_STRENGTH_FUNCTION = """
vec3 admScaleTangentNormal(vec3 normal, float strength) {
    normal = length(normal) > 1e-12 ? normalize(normal) : vec3(0.0, 0.0, 1.0);
    vec3 scaled = vec3(normal.xy * strength, normal.z);
    return length(scaled) > 1e-12 ? normalize(scaled) : vec3(0.0, 0.0, 1.0);
}
"""


_LAYER_FUNCTIONS = """
vec3 admLayerHit(sampler2D heightTex, vec2 uv, vec2 dx, vec2 dy,
                 vec3 view, float scale, float heightScale, float heightBias,
                 int mode, int minSteps, int maxSteps) {
    if (mode == 0 || !gl_FrontFacing || view.z <= 0.0 || scale <= 0.0) return vec3(0.0, 0.0, -1.0);
    vec2 ray = -view.xy / max(view.z, 0.1) * scale;
    float h = clamp(textureGrad(heightTex, uv, dx, dy).r * heightScale + heightBias, 0.0, 1.0);
    if (mode == 1) {
        vec2 offset = ray * (h - 0.5);
        return vec3(offset * min(1.0, scale / max(length(offset), 1e-12)), -1.0);
    }
    ray *= min(1.0, scale / max(length(ray), 1e-12));
    int count = int(round(float(minSteps) + float(maxSteps - minSteps) * (1.0 - clamp(view.z, 0.0, 1.0))));
    float previousDepth = 0.0;
    float previousDelta = -(1.0 - h);
    for (int i = 1; i <= 256 && previousDelta < 0.0; ++i) {
        if (i > count) break;
        float depth = float(i) / float(count);
        h = clamp(textureGrad(heightTex, uv + ray * depth, dx, dy).r * heightScale + heightBias, 0.0, 1.0);
        float delta = depth - (1.0 - h);
        if (delta >= 0.0) {
            float hitDepth = mix(previousDepth, depth, clamp(-previousDelta / (delta - previousDelta), 0.0, 1.0));
            return vec3(ray * hitDepth, hitDepth);
        }
        previousDepth = depth;
        previousDelta = delta;
    }
    return vec3(0.0, 0.0, -1.0);
}
vec2 admLayerOffset(sampler2D heightTex, vec2 uv, vec2 dx, vec2 dy,
                    vec3 view, float scale, float heightScale, float heightBias,
                    int mode, int minSteps, int maxSteps) {
    return admLayerHit(heightTex, uv, dx, dy, view, scale, heightScale, heightBias,
                       mode, minSteps, maxSteps).xy;
}
float admSelfShadow(sampler2D heightTex, vec2 uv, vec2 dx, vec2 dy, float hitDepth,
                    vec3 light, float scale, float heightScale, float heightBias,
                    float shadowStrength, float bias, float minimumLightZ,
                    int minSteps, int maxSteps) {
    if (hitDepth <= 0.0 || light.z <= 0.0 || scale <= 0.0 || shadowStrength <= 0.0) return 1.0;
    int count = int(floor(float(minSteps) + float(maxSteps - minSteps) *
                          (1.0 - min(light.z, 1.0)) + 0.5));
    vec2 ray = light.xy / max(light.z, minimumLightZ) * scale;
    ray *= min(1.0, scale / max(length(ray), 1e-12));
    for (int i = 1; i <= 256; ++i) {
        if (i > count) break;
        float rise = hitDepth * float(i) / float(count);
        float h = clamp(textureGrad(heightTex, uv + ray * rise, dx, dy).r * heightScale + heightBias, 0.0, 1.0);
        if (hitDepth - rise > 1.0 - h + bias) return 1.0 - shadowStrength;
    }
    return 1.0;
}
"""

_LAYER_FRAME = """
vec2 admBaseUv = tcoordVCVSOutput;
vec2 admBaseDx = dFdx(admBaseUv);
vec2 admBaseDy = dFdy(admBaseUv);
vec3 admPosDx = dFdx(admPositionVC);
vec3 admPosDy = dFdy(admPositionVC);
float admDet = admBaseDx.x * admBaseDy.y - admBaseDx.y * admBaseDy.x;
vec3 admCross = cross(admPosDx, admPosDy);
vec3 admBaseT = vec3(1.0, 0.0, 0.0);
vec3 admBaseB = vec3(0.0, 1.0, 0.0);
vec3 admBaseN = vec3(0.0, 0.0, 1.0);
vec3 admView = vec3(0.0);
if (abs(admDet) > 1e-12 && length(admCross) > 1e-12) {
    vec3 n = normalize(admCross);
    vec3 t0 = (admPosDx * admBaseDy.y - admPosDy * admBaseDx.y) / admDet;
    vec3 b0 = (admPosDy * admBaseDx.x - admPosDx * admBaseDy.x) / admDet;
    vec3 tangent = t0 - n * dot(n, t0);
    if (length(tangent) > 1e-12 && length(b0) > 1e-12) {
        vec3 t = normalize(tangent);
        vec3 b = normalize(cross(n, t)) * (dot(cross(n, t), b0) < 0.0 ? -1.0 : 1.0);
        admBaseT = t;
        admBaseB = b;
        admBaseN = n;
        vec3 v = cameraParallel == 1 ? vec3(0.0, 0.0, 1.0) : normalize(-admPositionVC);
        admView = normalize(vec3(dot(v, t), dot(v, b), dot(v, n)));
    }
}
"""


_TRIPLANAR_FRAME = """
vec3 admTriPosDx = dFdx(admAssetPosition);
vec3 admTriPosDy = dFdy(admAssetPosition);
vec3 admTriNormalRaw = cross(admTriPosDx, admTriPosDy);
vec3 admTriNormal = vec3(0.0, 1.0, 0.0);
if (length(admTriNormalRaw) > 1e-12) admTriNormal = normalize(admTriNormalRaw);
if (!gl_FrontFacing) admTriNormal = -admTriNormal;
float admTriSignX = admTriNormal.x < 0.0 ? -1.0 : 1.0;
float admTriSignY = admTriNormal.y < 0.0 ? -1.0 : 1.0;
float admTriSignZ = admTriNormal.z < 0.0 ? -1.0 : 1.0;
vec3 admTriTX = vec3(0.0, 0.0, -admTriSignX);
vec3 admTriBX = vec3(0.0, 1.0, 0.0);
vec3 admTriAX = vec3(admTriSignX, 0.0, 0.0);
vec3 admTriTY = vec3(1.0, 0.0, 0.0);
vec3 admTriBY = vec3(0.0, 0.0, -admTriSignY);
vec3 admTriAY = vec3(0.0, admTriSignY, 0.0);
vec3 admTriTZ = vec3(admTriSignZ, 0.0, 0.0);
vec3 admTriBZ = vec3(0.0, 1.0, 0.0);
vec3 admTriAZ = vec3(0.0, 0.0, admTriSignZ);
vec3 admTriWeightsRaw = pow(abs(admTriNormal), vec3(ADM_TRIPLANAR_BLEND_POWER));
float admTriWeightSum = admTriWeightsRaw.x + admTriWeightsRaw.y + admTriWeightsRaw.z;
vec3 admTriWeights = admTriWeightSum > 1e-12
    ? admTriWeightsRaw / admTriWeightSum : vec3(0.0, 1.0, 0.0);
vec3 admTriViewVC = cameraParallel == 1 ? vec3(0.0, 0.0, 1.0) : normalize(-admPositionVC);
vec3 admTriViewAsset = normalize(inverse(mat3(MCVCMatrix)) * admTriViewVC);
vec3 admTriViewX = vec3(dot(admTriViewAsset, admTriTX),
                        dot(admTriViewAsset, admTriBX), dot(admTriViewAsset, admTriAX));
vec3 admTriViewY = vec3(dot(admTriViewAsset, admTriTY),
                        dot(admTriViewAsset, admTriBY), dot(admTriViewAsset, admTriAY));
vec3 admTriViewZ = vec3(dot(admTriViewAsset, admTriTZ),
                        dot(admTriViewAsset, admTriBZ), dot(admTriViewAsset, admTriAZ));
"""


def install_layered_preview(actor, pv, surfaces, weights, material, *, height_blend, transition, strength,
                            texture_units, vertex_weights=None, uv_scales=None, diagnostic=None,
                            blend_softness=None,
                            texture_cache=None, texture_budget_bytes=None, control_map_pixels=None,
                            asset_position_attribute=None, anti_tiling_seed=None,
                            anti_tiling_cell_size=1.0, anti_tiling_tile_size_m=None,
                            stochastic_seed=None, stochastic_cell_size=1.0,
                            stochastic_offset_strength=0.65, stochastic_blend_sharpness=2.0,
                            stochastic_variation_strength=1.0, stochastic_tile_size_m=None,
                            triplanar_tile_size_m=None, shadow_status_changed=None):
    """Bind independent layer textures and evaluate the material at each fragment."""
    if material.parallax_mode not in ("NONE", "PARALLAX", "PARALLAX_OCCLUSION"):
        raise ValueError(f"Unsupported layered parallax mode: {material.parallax_mode}")
    if not 1 <= material.parallax_min_steps <= material.parallax_max_steps <= 256:
        raise ValueError("POM steps must satisfy 1 <= minimum <= maximum <= 256")
    if len(surfaces) != len(weights) or not 1 <= len(surfaces) <= 4 or sum(weights) <= 0:
        raise ValueError("Layer preview requires one to four surfaces with positive total weight")
    if not np.isfinite(weights).all() or any(weight < 0 for weight in weights):
        raise ValueError("Layer weights must be finite and non-negative")
    if not np.isfinite(transition) or transition <= 0 or not np.isfinite(strength) or not 0 <= strength <= 1:
        raise ValueError("Height transition must be positive and strength must be in 0..1")
    if blend_softness is None:
        blend_softness = [0.0] * len(surfaces)
    if (len(blend_softness) != len(surfaces) or not np.isfinite(blend_softness).all()
            or any(value < 0.0 or value > 1.0 for value in blend_softness)):
        raise ValueError("Layer blend softness must contain one finite value in 0..1 per surface")
    if uv_scales is not None and (len(uv_scales) != len(surfaces)
                                  or not np.isfinite(uv_scales).all()
                                  or any(scale <= 0 for scale in uv_scales)):
        raise ValueError("Layer UV scales must be finite and positive")
    anti_tiling = anti_tiling_seed is not None
    stochastic = stochastic_seed is not None
    triplanar = material.triplanar.enabled
    self_shadow = (material.parallax_self_shadow.enabled and material.parallax_mode == "PARALLAX_OCCLUSION"
                   and not (anti_tiling or stochastic or triplanar) and diagnostic is None)
    if self_shadow:
        material.parallax_self_shadow.validate()
    if sum((anti_tiling, stochastic, triplanar)) > 1:
        raise ValueError(
            "Anti-tiling, stochastic sampling, and triplanar cannot be combined in the terrain preview")
    if triplanar:
        material.triplanar.validate()
        for surface in surfaces:
            scale = surface.triplanar_scale
            if (isinstance(scale, (bool, np.bool_))
                    or not isinstance(scale, (int, float, np.integer, np.floating))
                    or not np.isfinite(scale) or not 0 < scale <= 1e6):
                raise ValueError(
                    f"Surface '{surface.name}': triplanar scale must be finite and in (0,1e6]")
        if asset_position_attribute is None:
            raise ValueError("Triplanar preview requires asset-space point positions")
        if (isinstance(triplanar_tile_size_m, (bool, np.bool_))
                or not isinstance(triplanar_tile_size_m, (int, float, np.integer, np.floating))
                or not np.isfinite(triplanar_tile_size_m) or triplanar_tile_size_m <= 0):
            raise ValueError("Triplanar preview requires a positive tile size")
    sampling_seed = stochastic_seed if stochastic else anti_tiling_seed
    sampling_cell_size = stochastic_cell_size if stochastic else anti_tiling_cell_size
    sampling_tile_size_m = stochastic_tile_size_m if stochastic else anti_tiling_tile_size_m
    if anti_tiling or stochastic:
        feature_name = "Stochastic sampling" if stochastic else "Anti-tiling"
        if type(sampling_seed) is not int or not 0 <= sampling_seed <= 0xFFFFFFFF:
            raise ValueError(f"{feature_name} seed must be an unsigned 32-bit integer")
        if (isinstance(sampling_cell_size, (bool, np.bool_))
                or not isinstance(sampling_cell_size, (int, float, np.integer, np.floating))
                or not np.isfinite(sampling_cell_size)
                or not 0 < sampling_cell_size <= 1e6):
            raise ValueError(f"{feature_name} cell size must be finite and in (0,1e6]")
        if stochastic:
            stochastic_bounds = (
                ("offset strength", stochastic_offset_strength, 0.0, 1.0),
                ("blend sharpness", stochastic_blend_sharpness, 1.0, 8.0),
                ("variation strength", stochastic_variation_strength, 0.0, 1.0),
            )
            for label, value, lower, upper in stochastic_bounds:
                if (isinstance(value, (bool, np.bool_))
                        or not isinstance(value, (int, float, np.integer, np.floating))
                        or not np.isfinite(value) or not lower <= value <= upper):
                    raise ValueError(
                        f"Stochastic sampling {label} must be finite and in [{lower},{upper}]")
        dataset = pv.wrap(actor.mapper.GetInput())
        texcoords = dataset.active_texture_coordinates
        if texcoords is None:
            raise ValueError(f"{feature_name} preview requires finite mesh texture coordinates")
        texcoords = np.asarray(texcoords, dtype=np.float64)
        if texcoords.ndim != 2 or texcoords.shape != (dataset.n_points, 2) or not np.isfinite(texcoords).all():
            raise ValueError(f"{feature_name} preview requires finite 2D mesh texture coordinates")
        source_positions = None
        if asset_position_attribute is not None:
            if (isinstance(sampling_tile_size_m, (bool, np.bool_))
                    or not isinstance(sampling_tile_size_m, (int, float, np.integer, np.floating))
                    or not np.isfinite(sampling_tile_size_m) or sampling_tile_size_m <= 0):
                raise ValueError(f"Shared {feature_name.lower()} coordinates require a positive tile size")
            if asset_position_attribute not in dataset.point_data:
                raise ValueError(f"Missing point-position array: {asset_position_attribute}")
            source_positions = np.asarray(dataset.point_data[asset_position_attribute], dtype=np.float64)
            if source_positions.shape != (dataset.n_points, 3) or not np.isfinite(source_positions).all():
                raise ValueError(f"Shared {feature_name.lower()} positions must be finite 3D points")
        for index, surface in enumerate(surfaces):
            if not np.isfinite(surface.repeat_m) or surface.repeat_m <= 0:
                raise ValueError(f"Surface '{surface.name}' repeat must be positive")
            repeat = uv_scales[index] if uv_scales is not None else 15.0 / surface.repeat_m
            coordinates = (source_positions[:, (0, 2)] * (float(repeat) / float(sampling_tile_size_m))
                           if source_positions is not None else texcoords * float(repeat))
            cell_coords = coordinates / float(sampling_cell_size)
            cell_min = np.floor(cell_coords.min(axis=0))
            cell_max = np.floor(cell_coords.max(axis=0))
            if np.any(cell_min < -0x80000000) or np.any(cell_max >= 0x7FFFFFFF):
                raise ValueError(f"{feature_name} mesh coordinates exceed signed 32-bit cell bounds")
    if diagnostic is not None:
        kind, layer = diagnostic
        stochastic_diagnostic = kind in (
            "stochastic_a", "stochastic_b", "stochastic_c", "stochastic_d")
        if kind not in ("base", "final", "offset", "control") and not stochastic_diagnostic:
            raise ValueError("Unknown layer diagnostic")
        if not 0 <= layer < (
                4 if kind == "control" else len(surfaces)):
            raise ValueError("Unknown layer diagnostic")
        if stochastic_diagnostic and not stochastic:
            raise ValueError("Stochastic diagnostics require stochastic sampling")
    if vertex_weights is not None:
        if not hasattr(actor.mapper, "MapDataArrayToVertexAttribute"):
            raise ValueError("Vertex-weight preview requires a VTK polydata mapper")
        if actor.mapper.GetScalarVisibility():
            raise ValueError("Vertex-weight preview requires scalar coloring to be disabled")
        dataset = pv.wrap(actor.mapper.GetInput())
        if vertex_weights not in dataset.point_data:
            raise ValueError(f"Missing point-weight array: {vertex_weights}")
        values = np.asarray(dataset.point_data[vertex_weights])
        if values.shape != (dataset.n_points, 4) or not np.isfinite(values).all() or np.any(values < 0):
            raise ValueError("Point weights must have four finite non-negative components")
    if control_map_pixels is not None:
        control_map_pixels = np.asarray(control_map_pixels)
        if (control_map_pixels.ndim != 3 or control_map_pixels.shape[2] != 4
                or not 2 <= control_map_pixels.shape[0] <= 4096
                or not 2 <= control_map_pixels.shape[1] <= 4096
                or control_map_pixels.dtype != np.uint8):
            raise ValueError("Control Map preview needs a four-channel 8-bit image from 2 to 4096 pixels per side")
    if diagnostic is not None and diagnostic[0] == "control" and control_map_pixels is None:
        raise ValueError("Control Map channel diagnostics require a Control Map image")
    macro = material.macro_color
    macro_enabled = bool(macro.path)
    if macro_enabled:
        macro.validate()
    macro_normal = material.macro_normal
    macro_normal_enabled = bool(macro_normal.path)
    if macro_normal_enabled:
        macro_normal.validate()
    shared_world_macro = ((macro_enabled and macro.projection == "SHARED_WORLD_XZ")
                          or (macro_normal_enabled and macro_normal.projection == "SHARED_WORLD_XZ"))
    shared_asset_position = (shared_world_macro or triplanar
                             or ((anti_tiling or stochastic)
                                 and asset_position_attribute is not None))

    textures = {}
    lines = [_LAYER_FRAME]
    if triplanar:
        lines.append(_TRIPLANAR_FRAME.replace("ADM_TRIPLANAR_BLEND_POWER",
                                              format(material.triplanar.blend_power, "d")))
    if control_map_pixels is None and vertex_weights is not None:
        components = "rgba"[:len(surfaces)]
        lines.append("float admBaseWeightSum = " + " + ".join(f"admWeightsVC.{c}" for c in components) + ";")

    def number(value):
        value = float(value)
        if not np.isfinite(value):
            raise ValueError("Layer preview settings must be finite")
        text = format(value, ".9g")
        return text if "." in text or "e" in text else text + ".0"

    cached_texture_bytes = (sum(size for _, size in texture_cache.values())
                            if texture_cache is not None else 0)
    allocated_texture_bytes = 0

    def check_budget(size):
        if texture_budget_bytes is not None:
            used = cached_texture_bytes + allocated_texture_bytes
            if used + size > texture_budget_bytes:
                raise ValueError(f"Detailed material exceeds the {texture_budget_bytes // (1024 * 1024):,} MiB "
                                 "decoded texture budget; select fewer tiles or smaller textures")

    def bind(name, pixels, srgb=False, repeat=True):
        nonlocal allocated_texture_bytes
        allocation_bytes = _mip_chain_bytes(pixels.shape, pixels.dtype.itemsize)
        check_budget(allocation_bytes)
        texture = pv.Texture(pixels)
        texture.repeat = repeat
        texture.interpolate = True
        texture.mipmap = True
        texture.SetUseSRGBColorSpace(srgb)
        textures[name] = texture
        allocated_texture_bytes += allocation_bytes

    def color_map(name, path, normal=False):
        key = ("color", path, normal)
        if texture_cache is not None and key in texture_cache:
            textures[name] = texture_cache[key][0]
            return
        if normal:
            pixels = normal_preview_array(path)
        else:
            prepared = prepare_texture(path)
            with Image.open(io.BytesIO(prepared.data)) as image:
                pixels = np.asarray(image.convert("RGBA"))
        bind(name, pixels, not normal)
        if texture_cache is not None:
            texture_cache[key] = (textures[name], _mip_chain_bytes(pixels.shape, pixels.dtype.itemsize))

    def scalar_map(name, slot):
        key = ("scalar", slot.path, slot.channel, slot.invert)
        if texture_cache is not None and key in texture_cache:
            textures[name] = texture_cache[key][0]
            return
        pixels = _height_samples(slot)
        bind(name, pixels)
        if texture_cache is not None:
            texture_cache[key] = (textures[name], _mip_chain_bytes(pixels.shape, pixels.dtype.itemsize))

    def scalar_maps(surface, index):
        groups = {}
        for label, slot in (("Height", surface.height_map), ("Ao", surface.ao_map),
                            ("Roughness", surface.roughness_map), ("Metallic", surface.metallic_map)):
            if slot.path:
                prepared = prepare_texture(slot.path)
                groups.setdefault((prepared.width, prepared.height), []).append((label, slot))
        bindings = {}
        for (width, height), group in groups.items():
            name = f"admLayer{group[0][0]}{index}"
            if len(group) == 1:
                scalar_map(name, group[0][1])
            else:
                key = ("scalar_group", tuple((slot.path, slot.channel, slot.invert) for _, slot in group))
                if texture_cache is not None and key in texture_cache:
                    textures[name] = texture_cache[key][0]
                else:
                    check_budget(_mip_chain_bytes((height, width, 4), np.dtype(np.float32).itemsize))
                    pixels = np.ones((height, width, 4), dtype=np.float32)
                    for component, (_, slot) in enumerate(group):
                        pixels[..., component] = _height_samples(slot)
                    bind(name, pixels)
                    if texture_cache is not None:
                        texture_cache[key] = (textures[name], _mip_chain_bytes(pixels.shape, pixels.dtype.itemsize))
            for component, (label, _) in enumerate(group):
                bindings[label] = (name, "rgba"[component])
        return bindings

    if control_map_pixels is not None:
        control_hash = hashlib.blake2b(control_map_pixels, digest_size=16).hexdigest()
        control_key = ("control_map", control_map_pixels.shape, control_hash)
        if texture_cache is not None and control_key in texture_cache:
            textures["admControlMap"] = texture_cache[control_key][0]
        else:
            bind("admControlMap", control_map_pixels, repeat=False)
            if texture_cache is not None:
                texture_cache[control_key] = (
                    textures["admControlMap"],
                    _mip_chain_bytes(control_map_pixels.shape, control_map_pixels.dtype.itemsize))
        lines += [
            "vec4 admControlWeights = textureGrad(admControlMap, admBaseUv, admBaseDx, admBaseDy);",
            "float admBaseWeightSum = dot(admControlWeights, vec4(1.0));",
        ]
    if macro_enabled:
        color_map("admMacroColor", macro.path)
        if macro.projection == "LOCAL_UV":
            macro_source = "admBaseUv"
        elif macro.projection == "SHARED_WORLD_XZ":
            macro_source = f"(admAssetPosition.xz - vec2({number(macro.origin[0])}, {number(macro.origin[1])}))"
        else:
            raise ValueError(f"Unknown Macro Color projection: {macro.projection}")
        lines += [
            f"vec2 admMacroUv = {macro_source} * vec2({number(macro.scale[0])}, "
            f"{number(macro.scale[1])}) + vec2({number(macro.offset[0])}, {number(macro.offset[1])});",
            "vec2 admMacroDx = dFdx(admMacroUv);",
            "vec2 admMacroDy = dFdy(admMacroUv);",
            "vec4 admMacroSample = textureGrad(admMacroColor, admMacroUv, admMacroDx, admMacroDy);",
        ]
    if macro_normal_enabled:
        color_map("admMacroNormal", macro_normal.path, normal=True)
        if macro_normal.projection == "LOCAL_UV":
            macro_normal_source = "admBaseUv"
        elif macro_normal.projection == "SHARED_WORLD_XZ":
            macro_normal_source = (
                f"(admAssetPosition.xz - vec2({number(macro_normal.origin[0])}, "
                f"{number(macro_normal.origin[1])}))")
        else:
            raise ValueError(f"Unknown Macro Normal projection: {macro_normal.projection}")
        lines += [
            f"vec2 admMacroNormalUv = {macro_normal_source} * vec2("
            f"{number(macro_normal.scale[0])}, {number(macro_normal.scale[1])}) + "
            f"vec2({number(macro_normal.offset[0])}, {number(macro_normal.offset[1])});",
            "vec2 admMacroNormalDx = dFdx(admMacroNormalUv);",
            "vec2 admMacroNormalDy = dFdy(admMacroNormalUv);",
            "vec2 admMacroNormalSample = textureGrad(admMacroNormal, admMacroNormalUv, "
            "admMacroNormalDx, admMacroNormalDy).rg * 2.0 - 1.0;",
            "if (dot(admMacroNormalSample, admMacroNormalSample) > 1.0) "
            "admMacroNormalSample = normalize(admMacroNormalSample);",
            "float admMacroNormalZ = sqrt(max(0.0, 1.0 - dot(admMacroNormalSample, "
            "admMacroNormalSample)));",
            "vec3 admMacroN = admBaseN;",
            "vec3 admMacroT = admBaseT;",
            "vec3 admMacroB = admBaseB;",
            "float admMacroDet = admMacroNormalDx.x * admMacroNormalDy.y - "
            "admMacroNormalDx.y * admMacroNormalDy.x;",
            "vec3 admMacroDpu = vec3(0.0);",
            "vec3 admMacroDpv = vec3(0.0);",
            "if (abs(admMacroDet) > 1e-12) {",
            "  admMacroDpu = (admPosDx * admMacroNormalDy.y - admPosDy * "
            "admMacroNormalDx.y) / admMacroDet;",
            "  admMacroDpv = (admPosDy * admMacroNormalDx.x - admPosDx * "
            "admMacroNormalDy.x) / admMacroDet;",
            "}",
            "vec3 admMacroTangent = admMacroDpu - admMacroN * dot(admMacroDpu, admMacroN);",
            "vec3 admMacroBitangent = admMacroDpv - admMacroN * dot(admMacroDpv, admMacroN);",
            "float admMacroHandedness = 1.0;",
            "if (length(admMacroTangent) > 1e-12) {",
            "  admMacroT = normalize(admMacroTangent);",
            "  if (length(admMacroBitangent) > 1e-12 && "
            "dot(cross(admMacroT, admMacroBitangent), admMacroN) < 0.0) "
            "admMacroHandedness = -1.0;",
            "} else {",
            "  vec3 admMacroWorldX = mat3(MCVCMatrix) * vec3(1.0, 0.0, 0.0);",
            "  vec3 admMacroWorldZ = mat3(MCVCMatrix) * vec3(0.0, 0.0, 1.0);",
            "  vec3 admMacroAxis = abs(dot(normalize(admMacroWorldX), admMacroN)) > 0.9 "
            "? admMacroWorldZ : admMacroWorldX;",
            "  vec3 admMacroFallbackT = admMacroAxis - admMacroN * "
            "dot(admMacroAxis, admMacroN);",
            "  if (length(admMacroFallbackT) <= 1e-12) "
            "admMacroFallbackT = admBaseT - admMacroN * dot(admBaseT, admMacroN);",
            "  if (length(admMacroFallbackT) > 1e-12) "
            "admMacroT = normalize(admMacroFallbackT);",
            "}",
            "admMacroB = admMacroHandedness * normalize(cross(admMacroN, admMacroT));",
        ]

    total = sum(weights)
    mode = {"NONE": 0, "PARALLAX": 1, "PARALLAX_OCCLUSION": 2}[material.parallax_mode]
    shadow_height_textures = []
    def triplanar_sample(name, component, index):
        samples = []
        for axis, channel in zip("XYZ", "xyz"):
            samples.append(
                f"admTriWeights.{channel} * textureGrad({name}, admTriUV{axis}{index} + "
                f"admTriOffset{axis}{index}, admTriDX{axis}{index}, admTriDY{axis}{index}){component}"
            )
        return "(" + " + ".join(samples) + ")"

    for i, (surface, weight) in enumerate(zip(surfaces, weights)):
        if surface.repeat_m <= 0:
            raise ValueError(f"Surface '{surface.name}' repeat must be positive")
        repeat = number(uv_scales[i] if uv_scales is not None else 15.0 / surface.repeat_m)
        if control_map_pixels is not None:
            weight_expr = (f"(admBaseWeightSum > 0.0 ? admControlWeights.{'rgba'[i]} / admBaseWeightSum"
                           f" : {1 if i == 0 else 0}.0)")
        elif vertex_weights is not None:
            weight_expr = (f"(admBaseWeightSum > 0.0 ? admWeightsVC.{'rgba'[i]} / admBaseWeightSum"
                           f" : {1 if i == 0 else 0}.0)")
        else:
            weight_expr = number(weight / total)
        if triplanar:
            projection_scale = (float(repeat) * material.triplanar.scale * surface.triplanar_scale
                                / float(triplanar_tile_size_m))
            tri_scale = number(projection_scale)
            offset = ", ".join(number(value) for value in material.triplanar.offset)
            lines += [
                f"vec2 admUV{i} = admBaseUv;",
                f"vec2 admDX{i} = admBaseDx;",
                f"vec2 admDY{i} = admBaseDy;",
                f"float admWeight{i} = {weight_expr};",
                f"float admBaseWeight{i} = admWeight{i};",
                f"vec2 admOffset{i} = vec2(0.0);",
                f"float admTriScale{i} = {tri_scale};",
                f"vec3 admTriP{i} = admAssetPosition * admTriScale{i};",
            ]
            for axis, tangent, bitangent in (
                ("X", "admTriTX", "admTriBX"),
                ("Y", "admTriTY", "admTriBY"),
                ("Z", "admTriTZ", "admTriBZ"),
            ):
                lines += [
                    f"vec2 admTriUV{axis}{i} = vec2(dot(admTriP{i}, {tangent}), "
                    f"dot(admTriP{i}, {bitangent})) + vec2({offset});",
                    f"vec2 admTriDX{axis}{i} = admTriScale{i} * vec2("
                    f"dot(admTriPosDx, {tangent}), dot(admTriPosDx, {bitangent}));",
                    f"vec2 admTriDY{axis}{i} = admTriScale{i} * vec2("
                    f"dot(admTriPosDy, {tangent}), dot(admTriPosDy, {bitangent}));",
                    f"vec2 admTriOffset{axis}{i} = vec2(0.0);",
                ]
        elif (anti_tiling or stochastic) and asset_position_attribute is not None:
            if sampling_tile_size_m is None or sampling_tile_size_m <= 0:
                raise ValueError("Shared sampling coordinates require a positive tile size")
            uv_expression = (f"admAssetPosition.xz * "
                             f"{number(float(repeat) / float(sampling_tile_size_m))}")
            uv_dx_expression = f"dFdx(admUV{i})"
            uv_dy_expression = f"dFdy(admUV{i})"
        else:
            uv_expression = f"admBaseUv * {repeat}"
            uv_dx_expression = f"admBaseDx * {repeat}"
            uv_dy_expression = f"admBaseDy * {repeat}"
        if not triplanar:
            lines += [f"vec2 admUV{i} = {uv_expression};",
                      f"vec2 admDX{i} = {uv_dx_expression};",
                      f"vec2 admDY{i} = {uv_dy_expression};",
                      f"float admWeight{i} = {weight_expr};",
                      f"float admBaseWeight{i} = admWeight{i};",
                      f"vec2 admOffset{i} = vec2(0.0);"]
        scalar_bindings = scalar_maps(surface, i)
        if self_shadow:
            lines.append(f"float admShadowDepth{i} = -1.0;")
            shadow_height_textures.append(scalar_bindings["Height"][0] if surface.height_map.path else None)
        anti_taps = None
        stochastic_taps = None
        if stochastic:
            stochastic_taps = [f"admTap{i}{suffix}" for suffix in "ABCD"]
            lines.append(f"ivec2 admStochasticCell{i};")
            lines.append("; ".join(
                f"ADM_anti_tap {tap}" for tap in stochastic_taps) + ";")
            lines.append(
                f"admStochasticTaps(admUV{i}, admDX{i}, admDY{i}, "
                f"{number(sampling_cell_size)}, {sampling_seed}u, "
                f"{number(stochastic_offset_strength)}, "
                f"{number(stochastic_blend_sharpness)}, admStochasticCell{i}, "
                f"{', '.join(stochastic_taps)});")
        if surface.height_map.path:
            name, _ = scalar_bindings["Height"]
            if triplanar:
                for axis, view in zip("XYZ", ("admTriViewX", "admTriViewY", "admTriViewZ")):
                    offset_name = f"admTriOffset{axis}{i}"
                    lines.append(
                        f"{offset_name} = admLayerOffset({name}, admTriUV{axis}{i}, "
                        f"admTriDX{axis}{i}, admTriDY{axis}{i}, {view}, "
                        f"{number(surface.parallax_scale)} * admTriScale{i}, "
                        f"{number(surface.height_scale)}, {number(surface.height_bias)}, "
                        f"{mode}, {material.parallax_min_steps}, {material.parallax_max_steps});"
                    )
                lines.append(
                    f"admOffset{i} = admTriWeights.x * admTriOffsetX{i} "
                    f"+ admTriWeights.y * admTriOffsetY{i} "
                    f"+ admTriWeights.z * admTriOffsetZ{i};"
                )
                axis_heights = []
                for axis in "XYZ":
                    height_name = f"admTriHeight{axis}{i}"
                    lines.append(
                        f"float {height_name} = clamp(textureGrad({name}, "
                        f"admTriUV{axis}{i} + admTriOffset{axis}{i}, "
                        f"admTriDX{axis}{i}, admTriDY{axis}{i}).r * "
                        f"{number(surface.height_scale)} + {number(surface.height_bias)}, 0.0, 1.0);"
                    )
                    axis_heights.append(height_name)
                lines.append(
                    f"float admHeight{i} = dot(admTriWeights, vec3("
                    + ", ".join(axis_heights) + "));"
                )
            elif anti_tiling:
                taps = [f"admTap{i}{suffix}" for suffix in "ABCD"]
                anti_taps = ", ".join(taps)
                lines.append("; ".join(f"ADM_anti_tap {tap}" for tap in taps) + ";")
                lines.append(f"admAntiTaps(admUV{i}, admDX{i}, admDY{i}, "
                             f"{number(anti_tiling_cell_size)}, {anti_tiling_seed}u, "
                             f"{', '.join(taps)});")
                if mode != 0 and surface.parallax_scale > 0:
                    offsets = [f"admTapOffset{i}{suffix}" for suffix in "ABCD"]
                    for tap, offset in zip(taps, offsets):
                        lines += [
                            f"vec2 {offset} = admLayerOffset({name}, {tap}.uv, {tap}.dx, {tap}.dy, "
                            f"vec3({tap}.transform * admView.xy, admView.z), "
                            f"{number(surface.parallax_scale / anti_tiling_cell_size)}, "
                            f"{number(surface.height_scale)}, {number(surface.height_bias)}, "
                            f"{mode}, {material.parallax_min_steps}, {material.parallax_max_steps});",
                            f"{tap}.uv += {offset};",
                        ]
                    lines.append(
                        f"admOffset{i} = {number(anti_tiling_cell_size)} * ("
                        + " + ".join(
                            f"{tap}.weight * transpose({tap}.transform) * {offset}"
                            for tap, offset in zip(taps, offsets)
                        ) + ");"
                    )
            elif stochastic:
                lines.append(
                    f"admOffset{i} = admLayerOffset({name}, admUV{i}, admDX{i}, admDY{i}, admView, "
                    f"{number(surface.parallax_scale)}, {number(surface.height_scale)}, "
                    f"{number(surface.height_bias)}, {mode}, {material.parallax_min_steps}, "
                    f"{material.parallax_max_steps});")
                if mode != 0 and surface.parallax_scale > 0:
                    offsets = [f"admTapOffset{i}{suffix}" for suffix in "ABCD"]
                    for tap, offset in zip(stochastic_taps, offsets):
                        lines += [
                            f"vec2 {offset} = admLayerOffset({name}, {tap}.uv, {tap}.dx, {tap}.dy, "
                            f"admView, {number(surface.parallax_scale / sampling_cell_size)}, "
                            f"{number(surface.height_scale)}, {number(surface.height_bias)}, "
                            f"{mode}, {material.parallax_min_steps}, {material.parallax_max_steps});",
                            f"{tap}.uv += {offset};",
                        ]
            elif not triplanar:
                arguments = (f"{name}, admUV{i}, admDX{i}, admDY{i}, admView, "
                             f"{number(surface.parallax_scale)}, {number(surface.height_scale)}, "
                             f"{number(surface.height_bias)}, {mode}, {material.parallax_min_steps}, "
                             f"{material.parallax_max_steps}")
                if self_shadow:
                    lines += [f"vec3 admShadowHit{i} = admLayerHit({arguments});",
                              f"admOffset{i} = admShadowHit{i}.xy;",
                              f"admShadowDepth{i} = admShadowHit{i}.z;"]
                else:
                    lines.append(f"admOffset{i} = admLayerOffset({arguments});")
            if not anti_tiling and not stochastic and not triplanar:
                lines.append(f"admUV{i} += admOffset{i};")
            height_sample = (f"admStochasticSampleTaps({name}, {', '.join(stochastic_taps)}, "
                             f"admUV{i} + admOffset{i}, admDX{i}, admDY{i}, "
                             f"{number(stochastic_variation_strength)}).r"
                             if stochastic else
                             f"admAntiSampleTaps({name}, {anti_taps}).r"
                             if anti_tiling and anti_taps else
                             f"admAntiSample({name}, admUV{i}, admDX{i}, admDY{i}, "
                             f"{number(anti_tiling_cell_size)}, {anti_tiling_seed}u).r"
                             if anti_tiling else
                             f"textureGrad({name}, admUV{i}, admDX{i}, admDY{i}).r")
            if not triplanar:
                lines.append(f"float admHeight{i} = clamp({height_sample} * "
                             f"{number(surface.height_scale)} + {number(surface.height_bias)}, 0.0, 1.0);")
        else:
            lines.append(f"float admHeight{i} = 0.5;")

        for label, slot in (("Ao", surface.ao_map), ("Roughness", surface.roughness_map),
                            ("Metallic", surface.metallic_map)):
            if slot.path:
                name, component = scalar_bindings[label]
                sample = (f"admStochasticSampleTaps({name}, {', '.join(stochastic_taps)}, "
                          f"admUV{i} + admOffset{i}, admDX{i}, admDY{i}, "
                          f"{number(stochastic_variation_strength)}).{component}"
                          if stochastic else
                          f"admAntiSampleTaps({name}, {anti_taps}).{component}"
                          if anti_tiling and anti_taps else
                          f"admAntiSample({name}, admUV{i}, admDX{i}, admDY{i}, "
                          f"{number(anti_tiling_cell_size)}, {anti_tiling_seed}u).{component}"
                          if anti_tiling else
                          triplanar_sample(name, f".{component}", i) if triplanar else
                          f"textureGrad({name}, admUV{i}, admDX{i}, admDY{i}).{component}")
                lines.append(f"float adm{label}{i} = {sample};")
            else:
                lines.append(f"float adm{label}{i} = 1.0;")
        for label, path, normal in (("Albedo", surface.albedo, False), ("Normal", surface.normal, True),
                                    ("Emission", surface.emission, False)):
            if path:
                name = f"admLayer{label}{i}"
                color_map(name, path, normal)
                if stochastic and normal:
                    expr = (f"admStochasticNormalTaps({name}, {', '.join(stochastic_taps)}, "
                            f"admUV{i} + admOffset{i}, admDX{i}, admDY{i}, "
                            f"{number(surface.normal_strength)}, "
                            f"{number(stochastic_variation_strength)})")
                elif stochastic:
                    expr = (f"admStochasticSampleTaps({name}, {', '.join(stochastic_taps)}, "
                            f"admUV{i} + admOffset{i}, admDX{i}, admDY{i}, "
                            f"{number(stochastic_variation_strength)}).rgb")
                elif anti_tiling and normal:
                    expr = (f"admAntiNormalTaps({name}, {anti_taps}, "
                            f"{number(surface.normal_strength)})"
                            if anti_taps else
                            f"admAntiNormal({name}, admUV{i}, admDX{i}, admDY{i}, "
                            f"{number(anti_tiling_cell_size)}, {anti_tiling_seed}u, "
                            f"{number(surface.normal_strength)})")
                elif anti_tiling:
                    expr = (f"admAntiSampleTaps({name}, {anti_taps}).rgb"
                            if anti_taps else
                            f"admAntiSample({name}, admUV{i}, admDX{i}, admDY{i}, "
                            f"{number(anti_tiling_cell_size)}, {anti_tiling_seed}u).rgb")
                elif triplanar and normal:
                    axis_normals = []
                    normal_strength = number(surface.normal_strength)
                    for axis, tangent, bitangent, axis_normal in (
                        ("X", "admTriTX", "admTriBX", "admTriAX"),
                        ("Y", "admTriTY", "admTriBY", "admTriAY"),
                        ("Z", "admTriTZ", "admTriBZ", "admTriAZ"),
                    ):
                        raw = f"admTriNormalRaw{i}{axis}"
                        transformed = f"admTriNormal{i}{axis}"
                        lines += [
                            f"vec3 {raw} = textureGrad({name}, admTriUV{axis}{i} + "
                            f"admTriOffset{axis}{i}, admTriDX{axis}{i}, admTriDY{axis}{i}).rgb * 2.0 - 1.0;",
                            f"{raw} = admScaleTangentNormal({raw}, {normal_strength});",
                            f"vec3 {transformed} = normalize({raw}.x * {tangent} + "
                            f"{raw}.y * {bitangent} + {raw}.z * {axis_normal});",
                        ]
                        axis_normals.append(transformed)
                    tri_normal_asset = f"admTriNormalAsset{i}"
                    tri_normal_view = f"admTriNormalView{i}"
                    lines += [
                        f"vec3 {tri_normal_asset} = normalize(admTriWeights.x * {axis_normals[0]} "
                        f"+ admTriWeights.y * {axis_normals[1]} + admTriWeights.z * {axis_normals[2]});",
                        f"vec3 {tri_normal_view} = normalize(transpose(inverse(mat3(MCVCMatrix))) "
                        f"* {tri_normal_asset});",
                    ]
                    expr = (f"normalize(vec3(dot({tri_normal_view}, admBaseT), "
                            f"dot({tri_normal_view}, admBaseB), dot({tri_normal_view}, admBaseN)))")
                elif triplanar:
                    expr = triplanar_sample(name, ".rgb", i)
                else:
                    expr = f"textureGrad({name}, admUV{i}, admDX{i}, admDY{i}).rgb"
                if normal and not anti_tiling and not stochastic and not triplanar:
                    lines.append(f"vec3 admNormalRaw{i} = {expr} * 2.0 - 1.0;")
                    expr = (f"(length(admNormalRaw{i}) > 1e-12 ? normalize(admNormalRaw{i}) "
                            ": vec3(0.0, 0.0, 1.0))")
            else:
                expr = "vec3(0.0, 0.0, 1.0)" if normal else (
                    "vec3(1.0)" if label == "Albedo" else "vec3(0.0)")
            lines.append(f"vec3 adm{label}{i} = {expr};")
            if (normal and surface.normal_strength != 1.0 and not anti_tiling
                    and not stochastic and not triplanar):
                lines.append(
                    f"admNormal{i} = admScaleTangentNormal(admNormal{i}, "
                    f"{number(surface.normal_strength)});")
        tint = _srgb_to_linear(np.asarray(surface.color, dtype=np.float64) / 255.0)
        lines += [f"admAlbedo{i} *= vec3({', '.join(number(v) for v in tint)});",
                  f"admAo{i} = mix(1.0, admAo{i}, {number(surface.ao_strength)});",
                  f"admRoughness{i} *= {number(surface.roughness)};",
                  f"admMetallic{i} *= {number(surface.metallic)};"]
        detail = surface.detail_maps
        if detail.albedo or detail.normal or detail.roughness:
            detail.validate_settings()
            detail_scale = ", ".join(number(value) for value in detail.scale)
            detail_offset = ", ".join(number(value) for value in detail.offset)
            fade = "1.0"
            if detail.fade_start_distance is not None:
                fade = (f"(1.0 - smoothstep({number(detail.fade_start_distance)}, "
                        f"{number(detail.fade_end_distance)}, length(admPositionVC)))")
            lines += [
                f"vec2 admDetailUv{i} = admBaseUv * vec2({detail_scale}) "
                f"+ vec2({detail_offset});",
                f"vec2 admDetailDx{i} = dFdx(admDetailUv{i});",
                f"vec2 admDetailDy{i} = dFdy(admDetailUv{i});",
                f"float admDetailFade{i} = {fade};",
            ]
            detail_taps = None
            if stochastic:
                detail_taps = [f"admDetailTap{i}{suffix}" for suffix in "ABCD"]
                lines.append("; ".join(
                    f"ADM_anti_tap {tap}" for tap in detail_taps) + ";")
                lines.append(
                    f"admStochasticMapTaps(admDetailUv{i}, admDetailDx{i}, admDetailDy{i}, "
                    f"{number(sampling_cell_size)}, {sampling_seed}u, "
                    f"{number(stochastic_offset_strength)}, admStochasticCell{i}, "
                    f"{', '.join(tap + '.weight' for tap in stochastic_taps)}, "
                    f"{', '.join(detail_taps)});")
                if mode != 0 and surface.height_map.path and surface.parallax_scale > 0:
                    detail_parallax_scale = ", ".join(
                        number(value / float(repeat)) for value in detail.scale)
                    for detail_tap, suffix in zip(detail_taps, "ABCD"):
                        lines.append(
                            f"{detail_tap}.uv += admTapOffset{i}{suffix} "
                            f"* vec2({detail_parallax_scale});")
            if detail.albedo:
                name = f"admLayerDetailAlbedo{i}"
                color_map(name, detail.albedo)
                amount = number(detail.albedo_strength)
                sample = (
                    f"admStochasticSampleTaps({name}, {', '.join(detail_taps)}, "
                    f"admDetailUv{i}, admDetailDx{i}, admDetailDy{i}, "
                    f"{number(stochastic_variation_strength)}).rgb"
                    if stochastic else
                    f"textureGrad({name}, admDetailUv{i}, admDetailDx{i}, admDetailDy{i}).rgb")
                if detail.albedo_blend_mode == "MULTIPLY":
                    lines.append(
                        f"admAlbedo{i} *= mix(vec3(1.0), {sample}, {amount} * admDetailFade{i});"
                    )
                elif detail.albedo_blend_mode == "LERP":
                    lines.append(
                        f"admAlbedo{i} = mix(admAlbedo{i}, {sample}, "
                        f"{amount} * admDetailFade{i});"
                    )
                else:
                    raise ValueError(f"Unknown Detail Albedo blend mode: {detail.albedo_blend_mode}")
            if detail.roughness:
                name = f"admLayerDetailRoughness{i}"
                scalar_map(name, MapSlot(detail.roughness))
                sample = (
                    f"admStochasticSampleTaps({name}, {', '.join(detail_taps)}, "
                    f"admDetailUv{i}, admDetailDx{i}, admDetailDy{i}, "
                    f"{number(stochastic_variation_strength)}).r"
                    if stochastic else
                    f"textureGrad({name}, admDetailUv{i}, admDetailDx{i}, admDetailDy{i}).r")
                amount = number(detail.roughness_strength)
                if detail.roughness_blend_mode == "MULTIPLY":
                    lines.append(
                        f"admRoughness{i} *= mix(1.0, {sample}, "
                        f"{amount} * admDetailFade{i});"
                    )
                elif detail.roughness_blend_mode == "LERP":
                    lines.append(
                        f"admRoughness{i} = mix(admRoughness{i}, {sample}, "
                        f"{amount} * admDetailFade{i});"
                    )
                else:
                    raise ValueError(
                        f"Unknown Detail Roughness blend mode: {detail.roughness_blend_mode}"
                    )
            if detail.normal:
                name = f"admLayerDetailNormal{i}"
                color_map(name, detail.normal, normal=True)
                amount = number(detail.normal_strength)
                detail_normal_sample = (
                    f"admStochasticNormalTaps({name}, {', '.join(detail_taps)}, "
                    f"admDetailUv{i}, admDetailDx{i}, admDetailDy{i}, 1.0, "
                    f"{number(stochastic_variation_strength)}).xy"
                    if stochastic else
                    f"textureGrad({name}, admDetailUv{i}, admDetailDx{i}, admDetailDy{i}).rg * 2.0 - 1.0")
                lines += [
                    f"vec2 admDetailNormalXY{i} = {detail_normal_sample};",
                    f"if (dot(admDetailNormalXY{i}, admDetailNormalXY{i}) > 1.0) "
                    f"admDetailNormalXY{i} = normalize(admDetailNormalXY{i});",
                    f"admDetailNormalXY{i} *= {amount} * admDetailFade{i};",
                    f"vec3 admDetailNormal{i} = vec3(admDetailNormalXY{i}, "
                    f"sqrt(max(0.0, 1.0 - dot(admDetailNormalXY{i}, admDetailNormalXY{i}))));",
                    f"vec3 admDetailRnmT{i} = admNormal{i} + vec3(0.0, 0.0, 1.0);",
                    f"vec3 admDetailRnmU{i} = admDetailNormal{i} * vec3(-1.0, -1.0, 1.0);",
                    f"if (length(admDetailRnmT{i}) > 1e-8) {{",
                    f"  vec3 admDetailRnmResult{i} = admDetailRnmT{i} * "
                    f"dot(admDetailRnmT{i}, admDetailRnmU{i}) "
                    f"- admDetailRnmU{i} * admDetailRnmT{i}.z;",
                    f"  if (length(admDetailRnmResult{i}) > 1e-8) "
                    f"admNormal{i} = normalize(admDetailRnmResult{i});",
                    "}",
                ]

    if len(textures) + 4 > texture_units:
        raise ValueError(f"Layered preview needs {len(textures) + 4} texture units; renderer has {texture_units}")
    count = len(surfaces)
    if height_blend and strength > 0 and any(surface.height_map.path for surface in surfaces):
        lines.append("float admHighest = -1.0;")
        for i in range(count):
            lines.append(f"if (admWeight{i} > 0.0) admHighest = max(admHighest, admHeight{i});")
        for i in range(count):
            lines.append(f"float admQ{i} = admWeight{i} * exp(clamp((admHeight{i} - admHighest) "
                         f"/ {number(transition)}, -80.0, 0.0));")
        lines.append("float admQSum = " + " + ".join(f"admQ{i}" for i in range(count)) + ";")
        for i in range(count):
            lines.append(f"admWeight{i} = mix(admWeight{i}, admQ{i} / admQSum, {number(strength)});")
    lines.append("float admWeightSum = " + " + ".join(f"admWeight{i}" for i in range(count)) + ";")
    for i in range(count):
        lines.append(f"admWeight{i} /= admWeightSum;")
    if any(value != 0.0 for value in blend_softness):
        for i, value in enumerate(blend_softness):
            exponent = 1.0 / (1.0 + float(value))
            lines.append(f"admWeight{i} = pow(max(admWeight{i}, 0.0), {number(exponent)});")
        lines.append("admWeightSum = " + " + ".join(f"admWeight{i}" for i in range(count)) + ";")
        for i in range(count):
            lines.append(f"admWeight{i} /= admWeightSum;")
    if macro_enabled:
        if macro.blend_mode not in ("MULTIPLY", "TINT", "LERP"):
            raise ValueError(f"Unknown Macro Color blend mode: {macro.blend_mode}")
        for i in range(count):
            factor = number(float(macro.strength) * float(macro.layer_influence[i]))
            if macro.blend_mode == "MULTIPLY":
                lines.append(f"admAlbedo{i} *= mix(vec3(1.0), admMacroSample.rgb, {factor});")
            elif macro.blend_mode == "TINT":
                lines.append(f"admAlbedo{i} *= mix(vec3(1.0), admMacroSample.rgb, "
                             f"{factor} * admMacroSample.a);")
            else:
                lines.append(f"admAlbedo{i} = mix(admAlbedo{i}, admMacroSample.rgb, "
                             f"{factor} * admMacroSample.a);")
    if macro_normal_enabled:
        for i in range(len(surfaces)):
            factor = number(float(macro_normal.strength) * float(macro_normal.layer_influence[i]))
            lines += [
                f"vec3 admBaseNormalView{i} = normalize(admBaseT * admNormal{i}.x + "
                f"admBaseB * admNormal{i}.y + admBaseN * admNormal{i}.z);",
                f"vec3 admBaseNormalMacro{i} = normalize(vec3(dot(admBaseNormalView{i}, admMacroT), "
                f"dot(admBaseNormalView{i}, admMacroB), dot(admBaseNormalView{i}, admMacroN)));",
                f"vec3 admDetailNormal{i} = normalize(vec3(admMacroNormalSample * {factor}, "
                f"sqrt(max(0.0, 1.0 - dot(admMacroNormalSample * {factor}, "
                f"admMacroNormalSample * {factor})))));",
                f"vec3 admRnmT{i} = admBaseNormalMacro{i} + vec3(0.0, 0.0, 1.0);",
                f"vec3 admRnmU{i} = admDetailNormal{i} * vec3(-1.0, -1.0, 1.0);",
                f"vec3 admRnmResult{i} = admBaseNormalMacro{i};",
                f"if (length(admRnmT{i}) > 1e-8) {{",
                f"  vec3 admRnmCandidate{i} = admRnmT{i} * dot(admRnmT{i}, admRnmU{i}) "
                f"- admRnmU{i} * admRnmT{i}.z;",
                f"  if (length(admRnmCandidate{i}) > 1e-8) "
                f"admRnmResult{i} = normalize(admRnmCandidate{i});",
                "}",
                f"vec3 admRnmView{i} = admMacroT * admRnmResult{i}.x + "
                f"admMacroB * admRnmResult{i}.y + admMacroN * admRnmResult{i}.z;",
                f"admNormal{i} = normalize(vec3(dot(admRnmView{i}, admBaseT), "
                f"dot(admRnmView{i}, admBaseB), dot(admRnmView{i}, admBaseN)));",
            ]
    lines += ["vec3 admMixedAlbedo = vec3(0.0);", "vec3 admMixedNormal = vec3(0.0);",
              "vec3 admMixedEmission = vec3(0.0);", "vec3 admMixedOrm = vec3(0.0);"]
    for i in range(count):
        lines += [f"admMixedAlbedo += admWeight{i} * admAlbedo{i};",
                  f"admMixedNormal += admWeight{i} * admNormal{i};",
                  f"admMixedEmission += admWeight{i} * admEmission{i};",
                  f"admMixedOrm += admWeight{i} * vec3(admAo{i}, admRoughness{i}, admMetallic{i});"]
    lines.append("admMixedNormal = length(admMixedNormal) > 1e-12 ? normalize(admMixedNormal) : vec3(0.0, 0.0, 1.0);")
    lines.append("//VTK::UniformFlow::Impl")
    for name, texture in textures.items():
        actor.prop.SetTexture(name, texture)
    shader = actor.GetShaderProperty()
    if asset_position_attribute:
        if not shared_asset_position:
            raise ValueError(
                "Asset-position attributes require shared-world Macro, anti-tiling, or stochastic sampling")
        if not hasattr(actor.mapper, "MapDataArrayToVertexAttribute"):
            raise ValueError("Shared-world sampling requires a VTK polydata mapper")
        from vtkmodules.vtkCommonDataModel import vtkDataObject

        dataset = pv.wrap(actor.mapper.GetInput())
        if asset_position_attribute not in dataset.point_data:
            raise ValueError(f"Missing point-position array: {asset_position_attribute}")
        values = np.asarray(dataset.point_data[asset_position_attribute])
        if values.shape != (dataset.n_points, 3) or not np.isfinite(values).all():
            raise ValueError("Shared-world Macro or anti-tiling positions must be finite 3D points")
        actor.mapper.MapDataArrayToVertexAttribute(
            "admAssetPositionMC", asset_position_attribute, vtkDataObject.FIELD_ASSOCIATION_POINTS, -1)
    _install_view_position(
        shader, asset_position=shared_asset_position,
        asset_position_attribute=asset_position_attribute)
    if vertex_weights is not None:
        from vtkmodules.vtkCommonDataModel import vtkDataObject

        actor.mapper.MapDataArrayToVertexAttribute(
            "admWeightsMC", vertex_weights, vtkDataObject.FIELD_ASSOCIATION_POINTS, -1)
        shader.AddVertexShaderReplacement(
            "//VTK::Color::Dec", True,
            "//VTK::Color::Dec\nin vec4 admWeightsMC;\nout vec4 admWeightsVC;", False)
        shader.AddVertexShaderReplacement(
            "//VTK::Color::Impl", True, "//VTK::Color::Impl\nadmWeightsVC = admWeightsMC;", False)
        shader.AddFragmentShaderReplacement(
            "//VTK::Color::Dec", True, "//VTK::Color::Dec\nin vec4 admWeightsVC;", False)
    position_inputs = "in vec3 admPositionVC;"
    if shared_asset_position:
        position_inputs += "\nin vec3 admAssetPosition;"
    if triplanar or macro_normal_enabled:
        position_inputs += "\nuniform mat4 MCVCMatrix;"
    shader.AddFragmentShaderReplacement(
        "//VTK::PositionVC::Dec", True,
        "//VTK::PositionVC::Dec\n" + position_inputs + "\n" + _NORMAL_STRENGTH_FUNCTION + "\n"
        + (_ANTI_TILING_FUNCTIONS if anti_tiling or stochastic else "")
        + (_STOCHASTIC_FUNCTIONS if stochastic else "") + _LAYER_FUNCTIONS, False)
    shader.AddFragmentShaderReplacement("//VTK::UniformFlow::Impl", True, "\n".join(lines), False)
    expressions = {"albedoTex": "vec4(admMixedAlbedo, 1.0)",
                   "materialTex": "vec4(admMixedOrm, 1.0)",
                   "normalTex": "vec4(admMixedNormal * 0.5 + 0.5, 1.0)",
                   "emissiveTex": "vec4(admMixedEmission, 1.0)"}
    if diagnostic is not None:
        kind, layer = diagnostic
        if kind == "control":
            color = f"vec3(admControlWeights.{'rgba'[layer]})"
        elif kind in ("stochastic_a", "stochastic_b", "stochastic_c", "stochastic_d"):
            tap = f"admTap{layer}{kind[-1].upper()}"
            color = (
                f"vec3(0.25 + 0.5 * fract({tap}.uv), "
                f"0.25 + 0.5 * {tap}.weight)")
        elif kind == "offset":
            scale = number(max(float(surfaces[layer].parallax_scale), 1e-12))
            color = f"vec3(clamp(vec2(0.5) + admOffset{layer} / (2.0 * {scale}), 0.0, 1.0), 0.5)"
        else:
            weight = f"admBaseWeight{layer}" if kind == "base" else f"admWeight{layer}"
            color = f"vec3({weight})"
        expressions["albedoTex"] = "vec4(0.0, 0.0, 0.0, 1.0)"
        expressions["emissiveTex"] = f"vec4({color}, 1.0)"
    for name, expr in expressions.items():
        shader.AddFragmentShaderReplacement(f"texture({name}, tcoordVCVSOutput)", False, expr, True)
    if self_shadow:
        shadow = material.parallax_self_shadow

        def direct_light(light):
            output = ["{", f"vec3 admLight = normalize({light});",
                      "vec3 admLightTS = normalize(vec3(dot(admLight, admBaseT), "
                      "dot(admLight, admBaseB), dot(admLight, admBaseN)));"]
            for i, surface in enumerate(surfaces):
                name = shadow_height_textures[i]
                visibility = (f"admSelfShadow({name}, admUV{i}, admDX{i}, admDY{i}, admShadowDepth{i}, "
                              f"admLightTS, {number(surface.parallax_scale)}, {number(surface.height_scale)}, "
                              f"{number(surface.height_bias)}, {number(shadow.strength)}, {number(shadow.bias)}, "
                              f"{number(shadow.minimum_light_z)}, {shadow.min_steps}, {shadow.max_steps})"
                              if name else "1.0")
                output += [
                    "{",
                    f"vec3 admN = normalize(admBaseT * admNormal{i}.x + admBaseB * admNormal{i}.y "
                    f"+ admBaseN * admNormal{i}.z);",
                    "vec3 admH = normalize(V + admLight);",
                    "float admNV = clamp(dot(admN, V), 1e-5, 1.0);",
                    "float admNL = clamp(dot(admN, admLight), 1e-5, 1.0);",
                    "float admNH = clamp(dot(admN, admH), 1e-5, 1.0);",
                    "float admHL = clamp(dot(admH, admLight), 1e-5, 1.0);",
                    f"vec3 admColor = admAlbedo{i} * diffuseColor;",
                    f"float admMetal = admMetallic{i} * metallicUniform;",
                    f"float admRough = admRoughness{i} * roughnessUniform;",
                    "vec3 admF0 = mix(vec3(baseF0Uniform), admColor, admMetal);",
                    "float admF90Scalar = clamp(dot(admF0, vec3(50.0 * 0.33)), 0.0, 1.0);",
                    "vec3 admF90 = mix(vec3(admF90Scalar), edgeTintUniform, admMetal);",
                    "vec3 admF;",
                    "vec3 admSpec = SpecularIsotropic(admNV, admNL, admNH, admHL, admRough, "
                    "admF0, admF90, admF);",
                    "vec3 admDiffuse = (1.0 - admMetal) * (1.0 - admF) * DiffuseLambert(admColor);",
                    f"Lo += admWeight{i} * {visibility} * radiance * (admDiffuse + admSpec) * admNL;",
                    "}",
                ]
            return "\n".join(output + ["}"])

        shader.AddFragmentShaderReplacement(
            "Lo += radiance * (diffuse + specular) * NdV;", False, direct_light("V"), True)
        shader.AddFragmentShaderReplacement(
            "Lo += radiance * (diffuse + specular) * NdL;", False, direct_light("L"), True)
        return _observe_self_shadow_shader(actor.mapper, shadow_status_changed)
