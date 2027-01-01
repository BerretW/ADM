"""Renderer-independent scalar contracts for layered material effects."""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass


def _finite(value: float, name: str) -> float:
    value = float(value)
    if not math.isfinite(value):
        raise ValueError(f"{name} must be finite")
    return value


def _unit(value: float, name: str) -> float:
    value = _finite(value, name)
    if not 0.0 <= value <= 1.0:
        raise ValueError(f"{name} must be in 0..1")
    return value


def _srgb_to_linear(value: float) -> float:
    value = _unit(value, "sRGB channel")
    if value <= 0.04045:
        return value / 12.92
    return ((value + 0.055) / 1.055) ** 2.4


def select_channel(sample: Sequence[float] | None, channel: int = 0, invert: bool = False) -> float | None:
    """Return one normalized linear channel, or None when the map is absent."""
    if sample is None:
        return None
    if not isinstance(channel, int) or isinstance(channel, bool) or not 0 <= channel < len(sample):
        raise ValueError("channel must select an available channel")
    value = _unit(sample[channel], "texture channel")
    return 1.0 - value if invert else value


def effective_height(
    sample: Sequence[float] | None,
    channel: int = 0,
    invert: bool = False,
    scale: float = 1.0,
    bias: float = 0.0,
) -> float:
    """Return a linear 0..1 surface height; a missing map is neutral at 0.5."""
    value = select_channel(sample, channel, invert)
    if value is None:
        value = 0.5
    scale = _finite(scale, "height scale")
    bias = _finite(bias, "height bias")
    return min(1.0, max(0.0, value * scale + bias))


def evaluate_layer_ao(
    weights: Sequence[float],
    samples: Sequence[Sequence[float] | None],
    channels: Sequence[int] | None = None,
    inversions: Sequence[bool] | None = None,
    strengths: Sequence[float] | None = None,
) -> float:
    """Mix layer AO by normalized weights; absent maps contribute unoccluded light."""
    count = len(weights)
    if len(samples) != count:
        raise ValueError("weights and AO samples must have equal lengths")
    channels = [0] * count if channels is None else channels
    inversions = [False] * count if inversions is None else inversions
    strengths = [1.0] * count if strengths is None else strengths
    if not all(len(values) == count for values in (channels, inversions, strengths)):
        raise ValueError("AO settings must match the layer count")
    normalized = _normalized_weights(weights)
    total = 0.0
    for weight, sample, channel, invert, strength in zip(
        normalized, samples, channels, inversions, strengths
    ):
        strength = _unit(strength, "AO strength")
        value = select_channel(sample, channel, invert)
        ao = 1.0 if value is None else 1.0 + (value - 1.0) * strength
        total += weight * ao
    return min(1.0, max(0.0, total))


def combine_ao(layer_ao: float, top_level_sample: float | None, strength: float = 1.0) -> float:
    """Multiply layered AO by top-level AO mixed from unoccluded at the given strength."""
    layer_ao = _unit(layer_ao, "layer AO")
    strength = _unit(strength, "top-level AO strength")
    if top_level_sample is None:
        return layer_ao
    top_level_sample = _unit(top_level_sample, "top-level AO")
    return layer_ao * (1.0 + (top_level_sample - 1.0) * strength)


def blend_normals(
    weights: Sequence[float],
    normals: Sequence[Sequence[float] | None],
) -> tuple[float, float, float]:
    """Blend tangent-space layer normals and normalize; absent maps use +Z."""
    if len(weights) != len(normals):
        raise ValueError("weights and normals must have equal lengths")
    normalized = _normalized_weights(weights)
    result = [0.0, 0.0, 0.0]
    for weight, normal in zip(normalized, normals):
        if normal is None:
            vector = (0.0, 0.0, 1.0)
        else:
            if len(normal) != 3:
                raise ValueError("each normal must have three components")
            vector = tuple(_finite(component, "normal component") for component in normal)
            length = math.sqrt(sum(component * component for component in vector))
            if length <= 1e-12:
                raise ValueError("normal must be non-zero")
            vector = tuple(component / length for component in vector)
        for axis in range(3):
            result[axis] += weight * vector[axis]
    length = math.sqrt(sum(component * component for component in result))
    if length <= 1e-12:
        return (0.0, 0.0, 1.0)
    return tuple(component / length for component in result)


def blend_layer_surface(
    weights: Sequence[float],
    base_colors: Sequence[Sequence[float]],
    metallic: Sequence[float],
    roughness: Sequence[float],
    emissive: Sequence[Sequence[float]],
) -> dict[str, float | tuple[float, ...]]:
    """Return weighted linear PBR factors for layers with matching array positions."""
    count = len(weights)
    if count == 0:
        raise ValueError("at least one layer weight is required")
    if any(len(values) != count for values in (base_colors, metallic, roughness, emissive)):
        raise ValueError("layer surface properties must match the weight count")

    normalized = _normalized_weights(weights)

    def blend_scalar(values: Sequence[float], name: str) -> float:
        return sum(weight * _finite(value, name) for weight, value in zip(normalized, values))

    def blend_vector(values: Sequence[Sequence[float]], size: int, name: str) -> tuple[float, ...]:
        if any(len(value) != size for value in values):
            raise ValueError(f"{name} values must have {size} components")
        return tuple(
            sum(weight * _finite(value[axis], name) for weight, value in zip(normalized, values))
            for axis in range(size)
        )

    return {
        "base_color": blend_vector(base_colors, 4, "base color"),
        "metallic": blend_scalar(metallic, "metallic"),
        "roughness": blend_scalar(roughness, "roughness"),
        "emissive": blend_vector(emissive, 3, "emissive"),
    }


def evaluate_standard_pbr(
    base_color: Sequence[float],
    metallic: float,
    roughness: float,
    emissive: Sequence[float] = (0.0, 0.0, 0.0),
    alpha_mode: str = "OPAQUE",
    alpha_cutoff: float = 0.5,
) -> dict[str, float | tuple[float, ...]]:
    """Resolve core PBR factors and alpha coverage without renderer-specific state."""
    if len(base_color) != 4 or len(emissive) != 3:
        raise ValueError("base color must be RGBA and emissive must be RGB")
    color = tuple(_unit(value, "base color") for value in base_color)
    emission = tuple(_finite(value, "emissive factor") for value in emissive)
    if any(value < 0.0 for value in emission):
        raise ValueError("emissive factors must be non-negative")
    metallic = _unit(metallic, "metallic factor")
    roughness = _unit(roughness, "roughness factor")
    cutoff = _unit(alpha_cutoff, "alpha cutoff")
    if alpha_mode not in ("OPAQUE", "MASK", "BLEND"):
        raise ValueError("alpha mode must be OPAQUE, MASK, or BLEND")
    alpha = color[3]
    coverage = 1.0 if alpha_mode == "OPAQUE" else (
        float(alpha >= cutoff) if alpha_mode == "MASK" else alpha
    )
    return {
        "base_color": color,
        "metallic": metallic,
        "roughness": roughness,
        "emissive": emission,
        "alpha": alpha,
        "coverage": coverage,
    }


def evaluate_transmission(
    *,
    mode: str,
    transmission: float,
    ior: float,
    thickness_m: float,
    absorption_color: Sequence[float],
    surface_tint: Sequence[float],
    view_cosine: float,
) -> dict[str, float | tuple[float, ...]]:
    """Return Schlick Fresnel and one-meter-reference Beer-Lambert transmission."""
    if mode not in ("THIN", "SOLID"):
        raise ValueError("transmission mode must be THIN or SOLID")
    if len(absorption_color) != 3 or len(surface_tint) != 3:
        raise ValueError("transmission colors must have three components")
    transmission = _unit(transmission, "transmission")
    ior = _finite(ior, "index of refraction")
    if not 1.0 <= ior <= 2.5:
        raise ValueError("index of refraction must be in 1..2.5")
    thickness = _finite(thickness_m, "transmission thickness")
    if not 0.0 <= thickness <= 100.0:
        raise ValueError("transmission thickness must be in 0..100 meters")
    cosine = _unit(abs(_finite(view_cosine, "view cosine")), "view cosine")
    absorption = tuple(_unit(value, "absorption color") for value in absorption_color)
    tint = tuple(_unit(value, "surface tint") for value in surface_tint)
    f0 = ((ior - 1.0) / (ior + 1.0)) ** 2
    fresnel = f0 + (1.0 - f0) * (1.0 - cosine) ** 5
    optical_distance = thickness if mode == "THIN" else thickness / max(cosine, 1e-3)
    attenuation = tuple(value ** optical_distance for value in absorption)
    transmitted = tuple(
        transmission * (1.0 - fresnel) * retained * color
        for retained, color in zip(attenuation, tint)
    )
    return {
        "fresnel": fresnel,
        "optical_distance_m": optical_distance,
        "attenuation": attenuation,
        "transmitted_color": transmitted,
    }


def evaluate_organic_transport(
    *,
    scattering_strength: float,
    subsurface_color: Sequence[float],
    thickness_m: float,
    light_cosine: float,
) -> tuple[float, float, float]:
    """Return a bounded diffuse-wrap subsurface reference response."""
    if len(subsurface_color) != 3:
        raise ValueError("subsurface color must have three components")
    strength = _unit(scattering_strength, "scattering strength")
    color = tuple(_unit(value, "subsurface color") for value in subsurface_color)
    thickness = _finite(thickness_m, "subsurface thickness")
    if thickness < 0.0:
        raise ValueError("subsurface thickness must be non-negative")
    cosine = _finite(light_cosine, "light cosine")
    if not -1.0 <= cosine <= 1.0:
        raise ValueError("light cosine must be in -1..1")
    backlight = max(0.0, (cosine + 0.5) / 1.5)
    transport = strength * (1.0 - math.exp(-thickness)) * backlight
    return tuple(channel * transport for channel in color)


def evaluate_fiber_response(
    tangent: Sequence[float],
    half_vector: Sequence[float],
    fiber_tint: Sequence[float],
    roughness: float,
    anisotropy_strength: float,
) -> tuple[float, float, float]:
    """Return an anisotropic fiber-lobe reference color in the tangent direction."""
    if len(fiber_tint) != 3:
        raise ValueError("fiber tint must have three components")
    tangent_normalized = _normalized_normal(tangent, "fiber tangent")
    half_normalized = _normalized_normal(half_vector, "half vector")
    tint = tuple(_unit(value, "fiber tint") for value in fiber_tint)
    roughness = _unit(roughness, "fiber roughness")
    anisotropy = _unit(anisotropy_strength, "anisotropy strength")
    alignment = abs(sum(a * b for a, b in zip(tangent_normalized, half_normalized)))
    exponent = 2.0 / max(roughness * roughness, 1e-4) - 2.0
    directional = (1.0 - alignment) ** exponent
    response = (1.0 - anisotropy) + anisotropy * directional
    return tuple(channel * response for channel in tint)


def evaluate_water_depth(
    depth_m: float | None,
    clarity_m: float,
    water_tint: Sequence[float],
) -> dict[str, float | tuple[float, ...] | bool]:
    """Return depth attenuation; missing scene depth uses the shallow-water tint."""
    if len(water_tint) != 3:
        raise ValueError("water tint must have three components")
    tint = tuple(_unit(value, "water tint") for value in water_tint)
    clarity = _finite(clarity_m, "water clarity")
    if not 0.01 <= clarity <= 10000.0:
        raise ValueError("water clarity must be in 0.01..10000 meters")
    if depth_m is None:
        return {
            "depth_tint": tint,
            "transmittance": 1.0,
            "used_depth_fallback": True,
        }
    depth = _finite(depth_m, "scene depth")
    if depth < 0.0:
        raise ValueError("scene depth must be non-negative")
    transmittance = math.exp(-depth / clarity)
    depth_tint = tuple(channel * (1.0 - transmittance) for channel in tint)
    return {
        "depth_tint": depth_tint,
        "transmittance": transmittance,
        "used_depth_fallback": False,
    }


def evaluate_interactive_surface(
    runtime_color: Sequence[float] | None,
    static_color: Sequence[float],
    *,
    enabled: bool,
    runtime_available: bool,
    brightness: float = 1.0,
    emission_strength: float = 1.0,
    shading_mode: str = "UNLIT",
) -> dict[str, float | tuple[float, ...] | str]:
    """Select dynamic or static RGBA input and resolve its declared display mode."""
    if type(enabled) is not bool or type(runtime_available) is not bool:
        raise ValueError("enabled and runtime_available must be booleans")
    if len(static_color) != 4 or (
        runtime_color is not None and len(runtime_color) != 4
    ):
        raise ValueError("interactive colors must be RGBA")
    brightness = _finite(brightness, "brightness")
    emission_strength = _finite(emission_strength, "emission strength")
    if not 0.0 <= brightness <= 16.0 or not 0.0 <= emission_strength <= 16.0:
        raise ValueError("brightness and emission strength must be in 0..16")
    if shading_mode not in ("LIT", "UNLIT"):
        raise ValueError("shading mode must be LIT or UNLIT")
    use_runtime = enabled and runtime_available and runtime_color is not None
    source_color = runtime_color if use_runtime else static_color
    rgba = tuple(_unit(value, "interactive color") for value in source_color)
    color = tuple(channel * brightness for channel in rgba[:3]) + (rgba[3],)
    return {
        "color": color,
        "source": "RUNTIME" if use_runtime else "STATIC",
        "shading_mode": shading_mode,
        "emission_strength": emission_strength if shading_mode == "UNLIT" else 0.0,
    }


def _normalized_weights(weights: Sequence[float]) -> list[float]:
    if not weights:
        raise ValueError("at least one layer weight is required")
    values = [_finite(value, "layer weight") for value in weights]
    if any(value < 0.0 for value in values):
        raise ValueError("layer weights must be non-negative")
    total = sum(values)
    if total <= 0.0:
        return [1.0] + [0.0] * (len(values) - 1)
    return [value / total for value in values]


def material_layer_weights(
    vertex_weights: Sequence[float],
    texture_sample: Sequence[float] | None,
    mode: str = "VERTEX_ONLY",
    strength: float = 1.0,
    override_mask: Sequence[float] = (1.0, 1.0, 1.0, 1.0),
    normalization: str = "NORMALIZE_SUM",
    zero_sum_behavior: str = "FIRST_STABLE_LAYER",
) -> list[float]:
    """Resolve one to four stable layer weights from vertex and texture inputs."""
    modes = {
        "VERTEX_ONLY",
        "TEXTURE_RGBA",
        "TEXTURE_RGB_IMPLICIT",
        "VERTEX_MULTIPLY",
        "VERTEX_OVERRIDE",
        "VERTEX_MODULATE",
    }
    if mode not in modes:
        raise ValueError("unsupported layer weight mode")
    if len(vertex_weights) not in (1, 2, 4):
        raise ValueError("layer weights require one, two, or four layers")
    if normalization not in ("CLAMP", "NORMALIZE_SUM"):
        raise ValueError("unsupported layer weight normalization")
    if zero_sum_behavior not in ("FIRST_STABLE_LAYER", "UNWEIGHTED"):
        raise ValueError("unsupported zero-sum behavior")
    strength = _unit(strength, "layer weight strength")
    if len(override_mask) != 4:
        raise ValueError("layer weight override mask must have four components")
    mask = [_unit(value, "layer weight override mask") for value in override_mask]

    def normalize(values: Sequence[float]) -> list[float]:
        weights = [_finite(value, "layer weight") for value in values]
        if any(value < 0.0 for value in weights):
            raise ValueError("layer weights must be non-negative")
        if normalization == "CLAMP":
            weights = [min(1.0, value) for value in weights]
        total = sum(weights)
        if total <= 0.0:
            if zero_sum_behavior == "UNWEIGHTED":
                return [1.0 / len(weights)] * len(weights)
            return [1.0] + [0.0] * (len(weights) - 1)
        return [value / total for value in weights]

    count = len(vertex_weights)
    base = normalize(vertex_weights)
    if mode == "VERTEX_ONLY" or texture_sample is None:
        return base

    sample = [_unit(value, "layer weight texture sample") for value in texture_sample]
    if mode == "TEXTURE_RGB_IMPLICIT":
        if len(sample) != 3:
            raise ValueError("TEXTURE_RGB_IMPLICIT requires three sampled channels")
        sample = [*sample, max(0.0, 1.0 - sum(sample))]
    elif len(sample) != 4:
        raise ValueError("layer weight texture sample must have four channels")
    control = normalize(sample[:count])

    if mode in ("TEXTURE_RGBA", "TEXTURE_RGB_IMPLICIT"):
        result = [
            (1.0 - strength) * old + strength * new
            for old, new in zip(base, control)
        ]
    elif mode == "VERTEX_MULTIPLY":
        multiplied = normalize([old * new for old, new in zip(base, control)])
        result = [
            (1.0 - strength) * old + strength * new
            for old, new in zip(base, multiplied)
        ]
    elif mode == "VERTEX_OVERRIDE":
        result = [
            old * (1.0 - strength * mask[index])
            + new * strength * mask[index]
            for index, (old, new) in enumerate(zip(base, control))
        ]
    else:
        result = [
            old * (1.0 - strength + strength * count * new)
            for old, new in zip(base, control)
        ]
    return normalize(result)


def terrain_control_map_uv(
    *,
    mapping: str,
    scale: Sequence[float] = (1.0, 1.0),
    offset: Sequence[float] = (0.0, 0.0),
    uv: Sequence[float] | None = None,
    position: Sequence[float] | None = None,
    origin: Sequence[float] = (0.0, 0.0),
) -> tuple[float, float]:
    """Return transformed UV or model-space XZ coordinates for a Control Map."""
    if len(scale) != 2 or len(offset) != 2 or len(origin) != 2:
        raise ValueError("Control Map scale, offset, and origin must have two components")
    sx, sy = (_finite(value, "Control Map scale") for value in scale)
    ox, oy = (_finite(value, "Control Map offset") for value in offset)
    origin_x, origin_y = (_finite(value, "Control Map origin") for value in origin)
    if abs(sx) > 1e6 or abs(sy) > 1e6 or (sx == 0.0 and sy == 0.0):
        raise ValueError("Control Map scale must be bounded and non-zero")
    if abs(ox) > 1e9 or abs(oy) > 1e9 or abs(origin_x) > 1e9 or abs(origin_y) > 1e9:
        raise ValueError("Control Map offset and origin must be bounded")
    if mapping == "UV":
        if uv is None or len(uv) != 2:
            raise ValueError("UV mapping requires two texture coordinates")
        u, v = (_finite(value, "texture coordinate") for value in uv)
        x, y = u, v
    elif mapping == "WORLD_PLANAR_XZ":
        if position is None or len(position) != 3:
            raise ValueError("world-planar mapping requires a three-component position")
        px, _, pz = (_finite(value, "model position") for value in position)
        x, y = px - origin_x, pz - origin_y
    else:
        raise ValueError("mapping must be UV or WORLD_PLANAR_XZ")
    result = (x * sx + ox, y * sy + oy)
    if not all(math.isfinite(value) for value in result):
        raise ValueError("transformed Control Map coordinates must be finite")
    return result


def terrain_macro_color_uv(
    *,
    projection: str,
    scale: Sequence[float] = (1.0, 1.0),
    offset: Sequence[float] = (0.0, 0.0),
    uv: Sequence[float] | None = None,
    position: Sequence[float] | None = None,
    origin: Sequence[float] = (0.0, 0.0),
) -> tuple[float, float]:
    """Return local-UV or shared-world XZ coordinates for a Macro Color map."""
    mapping = {"LOCAL_UV": "UV", "SHARED_WORLD_XZ": "WORLD_PLANAR_XZ"}.get(projection)
    if mapping is None:
        raise ValueError("projection must be LOCAL_UV or SHARED_WORLD_XZ")
    return terrain_control_map_uv(mapping=mapping, scale=scale, offset=offset,
                                  uv=uv, position=position, origin=origin)


def terrain_macro_normal_uv(
    *,
    projection: str,
    scale: Sequence[float] = (1.0, 1.0),
    offset: Sequence[float] = (0.0, 0.0),
    uv: Sequence[float] | None = None,
    position: Sequence[float] | None = None,
    origin: Sequence[float] = (0.0, 0.0),
) -> tuple[float, float]:
    """Return local-UV or shared-world XZ coordinates for a Macro Normal map."""
    return terrain_macro_color_uv(projection=projection, scale=scale, offset=offset,
                                  uv=uv, position=position, origin=origin)


def terrain_control_map_weights(
    vertex_weights: Sequence[float],
    control_sample: Sequence[float] | None,
    mode: str,
    strength: float = 1.0,
    channel_order: Sequence[int] = (0, 1, 2, 3),
    override_mask: Sequence[float] = (1.0, 1.0, 1.0, 1.0),
) -> list[float]:
    """Evaluate one four-layer Control Map sample before height blending."""
    modes = {
        "VERTEX_ONLY",
        "TEXTURE_RGBA",
        "TEXTURE_RGB_IMPLICIT",
        "VERTEX_MULTIPLY",
        "VERTEX_OVERRIDE",
        "VERTEX_MODULATE",
    }
    if mode not in modes:
        raise ValueError("unsupported Control Map mode")
    if len(vertex_weights) != 4:
        raise ValueError("Control Map evaluation requires four vertex weights")
    base = _normalized_weights(vertex_weights)
    strength = _unit(strength, "Control Map strength")
    if len(channel_order) != 4 or any(type(value) is not int for value in channel_order) or \
            sorted(channel_order) != [0, 1, 2, 3]:
        raise ValueError("channel order must be a permutation of 0, 1, 2, 3")
    if len(override_mask) != 4:
        raise ValueError("override mask must have four components")
    mask = [_unit(value, "Control Map override mask") for value in override_mask]
    if mode == "VERTEX_ONLY" or control_sample is None:
        return base

    sample = [_unit(value, "Control Map sample") for value in control_sample]
    if mode == "TEXTURE_RGB_IMPLICIT":
        if len(sample) != 3:
            raise ValueError("TEXTURE_RGB_IMPLICIT requires three sampled channels")
        red, green, blue = sample
        canonical = [max(0.0, 1.0 - red - green - blue), red, green, blue]
    else:
        if len(sample) != 4:
            raise ValueError("Control Map sample must have four channels")
        canonical = sample
    control = _normalized_weights([canonical[index] for index in channel_order])

    if mode in {"TEXTURE_RGBA", "TEXTURE_RGB_IMPLICIT"}:
        result = [(1.0 - strength) * old + strength * new for old, new in zip(base, control)]
    elif mode == "VERTEX_MULTIPLY":
        multiplied = _normalized_weights([old * new for old, new in zip(base, control)])
        result = [(1.0 - strength) * old + strength * new
                  for old, new in zip(base, multiplied)]
    elif mode == "VERTEX_OVERRIDE":
        result = [
            old * (1.0 - strength * weight) + new * strength * weight
            for old, new, weight in zip(base, control, mask)
        ]
    else:
        result = [
            old * (1.0 - strength + strength * 4.0 * new)
            for old, new in zip(base, control)
        ]
    return _normalized_weights(result)


def terrain_macro_color(
    layer_colors: Sequence[Sequence[float]],
    weights: Sequence[float],
    macro_sample_srgb: Sequence[float] | None,
    mode: str = "MULTIPLY",
    strength: float = 1.0,
    layer_influence: Sequence[float] | None = None,
) -> tuple[float, float, float]:
    """Apply one sRGB Macro Color sample to four linear layer albedos."""
    if mode not in {"MULTIPLY", "TINT", "LERP"}:
        raise ValueError("unsupported Macro Color mode")
    if len(layer_colors) != 4 or len(weights) != 4:
        raise ValueError("Macro Color evaluation requires four layer colors and weights")
    if layer_influence is None:
        layer_influence = (1.0, 1.0, 1.0, 1.0)
    if len(layer_influence) != 4:
        raise ValueError("Macro Color layer influence must have four components")
    strength = _unit(strength, "Macro Color strength")
    influences = [_unit(value, "Macro Color layer influence") for value in layer_influence]
    base = []
    for color in layer_colors:
        if len(color) != 3:
            raise ValueError("each Macro Color layer albedo must have three components")
        base.append(tuple(_unit(value, "linear layer albedo") for value in color))
    normalized = _normalized_weights(weights)
    if macro_sample_srgb is None:
        macro = None
        alpha = 1.0
    else:
        if len(macro_sample_srgb) not in (3, 4):
            raise ValueError("Macro Color samples must have three or four components")
        macro = tuple(_srgb_to_linear(value) for value in macro_sample_srgb[:3])
        alpha = _unit(macro_sample_srgb[3], "Macro Color alpha") if len(macro_sample_srgb) == 4 else 1.0

    result = [0.0, 0.0, 0.0]
    for index, (color, weight) in enumerate(zip(base, normalized)):
        amount = strength * influences[index]
        if macro is not None:
            if mode != "MULTIPLY":
                amount *= alpha
            if mode == "LERP":
                shaded = tuple((1.0 - amount) * old + amount * new
                               for old, new in zip(color, macro))
            else:
                shaded = tuple(old * (1.0 - amount + amount * new)
                               for old, new in zip(color, macro))
        else:
            shaded = color
        for channel in range(3):
            result[channel] += weight * shaded[channel]
    return tuple(result)


def _normalized_normal(normal: Sequence[float], name: str) -> tuple[float, float, float]:
    if len(normal) != 3:
        raise ValueError(f"{name} must have three components")
    values = tuple(_finite(value, name) for value in normal)
    length = math.hypot(*values)
    if length <= 1e-12 or not math.isfinite(length):
        raise ValueError(f"{name} must be non-zero")
    return tuple(value / length for value in values)


def reconstruct_bc5_normal(
    sample: Sequence[float],
    strength: float = 1.0,
) -> tuple[float, float, float]:
    """Decode BC5 XY, clamp over-disk samples, and apply tangent-space strength."""
    if len(sample) not in (2, 3):
        raise ValueError("BC5 normal samples must have two channels or reconstructed RGB")
    strength = _unit(strength, "Macro Normal strength")
    x = 2.0 * _unit(sample[0], "BC5 red") - 1.0
    y = 2.0 * _unit(sample[1], "BC5 green") - 1.0
    radius = math.hypot(x, y)
    if radius > 1.0:
        x /= radius
        y /= radius
    x *= strength
    y *= strength
    z = math.sqrt(max(0.0, 1.0 - x * x - y * y))
    return _normalized_normal((x, y, z), "reconstructed BC5 normal")


def reoriented_normal(
    base_normal: Sequence[float],
    detail_normal: Sequence[float],
) -> tuple[float, float, float]:
    """Compose tangent-space normals with reoriented normal mapping (RNM)."""
    base = _normalized_normal(base_normal, "base normal")
    detail = _normalized_normal(detail_normal, "detail normal")
    tangent = (base[0], base[1], base[2] + 1.0)
    tangent_length = math.hypot(*tangent)
    if tangent_length <= 1e-8:
        return base
    reoriented_detail = (-detail[0], -detail[1], detail[2])
    dot = sum(a * b for a, b in zip(tangent, reoriented_detail))
    result = tuple(
        tangent[index] * dot - reoriented_detail[index] * tangent[2]
        for index in range(3)
    )
    length = math.hypot(*result)
    if length <= 1e-8:
        return base
    return tuple(value / length for value in result)


def _blend_macro_normals(
    weights: Sequence[float],
    normals: Sequence[Sequence[float] | None],
) -> tuple[float, float, float]:
    if len(weights) != 4 or len(normals) != 4:
        raise ValueError("Macro Normal blending requires four weights and normals")
    normalized_weights = _normalized_weights(weights)
    vectors = [
        (0.0, 0.0, 1.0) if normal is None else _normalized_normal(normal, "layer normal")
        for normal in normals
    ]
    result = tuple(
        sum(weight * vector[axis] for weight, vector in zip(normalized_weights, vectors))
        for axis in range(3)
    )
    length = math.hypot(*result)
    if length <= 1e-8:
        return (0.0, 0.0, 1.0)
    return tuple(value / length for value in result)


def terrain_macro_normal(
    layer_normals: Sequence[Sequence[float] | None],
    weights: Sequence[float],
    macro_sample: Sequence[float] | None,
    strength: float = 1.0,
    layer_influence: Sequence[float] | None = None,
) -> tuple[float, float, float]:
    """RNM-compose one BC5 Macro Normal sample with four common-frame layer normals."""
    if len(layer_normals) != 4 or len(weights) != 4:
        raise ValueError("Macro Normal evaluation requires four layer normals and weights")
    if layer_influence is None:
        layer_influence = (1.0, 1.0, 1.0, 1.0)
    if len(layer_influence) != 4:
        raise ValueError("Macro Normal layer influence must have four components")
    strength = _unit(strength, "Macro Normal strength")
    influences = [_unit(value, "Macro Normal layer influence") for value in layer_influence]
    normalized_weights = _normalized_weights(weights)
    if macro_sample is None:
        return _blend_macro_normals(normalized_weights, layer_normals)
    adjusted = []
    for normal, influence in zip(layer_normals, influences):
        base = (0.0, 0.0, 1.0) if normal is None else _normalized_normal(normal, "layer normal")
        detail = reconstruct_bc5_normal(macro_sample, strength * influence)
        adjusted.append(reoriented_normal(base, detail))
    return _blend_macro_normals(normalized_weights, adjusted)


def terrain_detail_fade(
    distance: float,
    start_distance: float | None = None,
    end_distance: float | None = None,
) -> float:
    """Return a smooth near-to-far detail fade; omitted distances keep full detail."""
    distance = _finite(distance, "detail distance")
    if distance < 0.0:
        raise ValueError("detail distance must be non-negative")
    if start_distance is None and end_distance is None:
        return 1.0
    if start_distance is None or end_distance is None:
        raise ValueError("detail fade requires both start and end distances")
    start = _finite(start_distance, "detail fade start")
    end = _finite(end_distance, "detail fade end")
    if start < 0.0 or end <= start or end > 1e9:
        raise ValueError("detail fade distances must satisfy 0 <= start < end <= 1e9")
    t = min(1.0, max(0.0, (distance - start) / (end - start)))
    return 1.0 - t * t * (3.0 - 2.0 * t)


def terrain_detail_albedo(
    base_linear: Sequence[float],
    detail_srgb: Sequence[float] | None,
    strength: float = 1.0,
    fade: float = 1.0,
    blend_mode: str = "MULTIPLY",
) -> tuple[float, float, float]:
    """Apply a linearized detail albedo using MULTIPLY or LERP."""
    if len(base_linear) != 3:
        raise ValueError("detail albedo base must have three channels")
    if blend_mode not in {"MULTIPLY", "LERP"}:
        raise ValueError("detail albedo blend mode must be MULTIPLY or LERP")
    base = tuple(_unit(value, "linear base albedo") for value in base_linear)
    amount = _unit(strength, "detail albedo strength") * _unit(fade, "detail fade")
    if detail_srgb is None:
        return base
    if len(detail_srgb) not in (3, 4):
        raise ValueError("detail albedo sample must have three or four channels")
    detail = tuple(_srgb_to_linear(value) for value in detail_srgb[:3])
    if blend_mode == "MULTIPLY":
        return tuple(old * (1.0 - amount + amount * new)
                     for old, new in zip(base, detail))
    return tuple((1.0 - amount) * old + amount * new
                 for old, new in zip(base, detail))


def terrain_detail_roughness(
    base: float,
    detail_sample: Sequence[float] | None,
    strength: float = 1.0,
    fade: float = 1.0,
    blend_mode: str = "MULTIPLY",
) -> float:
    """Apply a linear red-channel detail roughness using MULTIPLY or LERP."""
    base = _unit(base, "base roughness")
    if blend_mode not in {"MULTIPLY", "LERP"}:
        raise ValueError("detail roughness blend mode must be MULTIPLY or LERP")
    amount = _unit(strength, "detail roughness strength") * _unit(fade, "detail fade")
    detail = select_channel(detail_sample, 0)
    if detail is None:
        return base
    if blend_mode == "MULTIPLY":
        return base * (1.0 - amount + amount * detail)
    return (1.0 - amount) * base + amount * detail


def terrain_layer_normal_strength(
    normal_tangent: Sequence[float] | None,
    strength: float = 1.0,
) -> tuple[float, float, float]:
    """Scale a layer normal's tangent XY components before layer blending."""
    strength = _unit(strength, "layer normal strength")
    if normal_tangent is None:
        return (0.0, 0.0, 1.0)
    normal = _normalized_normal(normal_tangent, "layer tangent normal")
    scaled = (normal[0] * strength, normal[1] * strength, normal[2])
    length = math.sqrt(sum(component * component for component in scaled))
    if length <= 1e-12:
        return (0.0, 0.0, 1.0)
    return tuple(component / length for component in scaled)


def terrain_layer_normals(
    weights: Sequence[float],
    normals: Sequence[Sequence[float] | None],
    strengths: Sequence[float] | None = None,
) -> tuple[float, float, float]:
    """Apply each layer's normal strength, then blend in the profile's order."""
    if len(weights) != len(normals):
        raise ValueError("layer weights and normals must have equal lengths")
    if strengths is None:
        strengths = (1.0,) * len(normals)
    if len(strengths) != len(normals):
        raise ValueError("layer normal strengths must match the layer count")
    adjusted = [
        terrain_layer_normal_strength(normal, strength)
        for normal, strength in zip(normals, strengths)
    ]
    return blend_normals(weights, adjusted)


def terrain_detail_normal(
    base_tangent: Sequence[float] | None,
    detail_sample: Sequence[float] | None,
    strength: float = 1.0,
    fade: float = 1.0,
) -> tuple[float, float, float]:
    """Apply a BC5 detail normal to a tangent-space base normal with RNM."""
    base = (0.0, 0.0, 1.0) if base_tangent is None else \
        _normalized_normal(base_tangent, "base tangent normal")
    if detail_sample is None:
        return base
    amount = _unit(strength, "detail normal strength") * _unit(fade, "detail fade")
    detail = reconstruct_bc5_normal(detail_sample, amount)
    return reoriented_normal(base, detail)


def terrain_macro_normal_frame(
    geometric_normal: Sequence[float],
    position_du: Sequence[float],
    position_dv: Sequence[float],
) -> tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]:
    """Build a deterministic tangent frame from macro-map coordinate derivatives."""
    normal = _normalized_normal(geometric_normal, "geometric normal")
    du = tuple(_finite(value, "position derivative") for value in position_du)
    dv = tuple(_finite(value, "position derivative") for value in position_dv)
    if len(du) != 3 or len(dv) != 3:
        raise ValueError("macro coordinate derivatives must have three components")
    dot_u = sum(du[j] * normal[j] for j in range(3))
    projected_u = tuple(du[i] - normal[i] * dot_u for i in range(3))
    if not all(math.isfinite(value) for value in projected_u):
        raise ValueError("macro coordinate derivatives must produce a finite tangent frame")
    tangent_length = math.hypot(*projected_u)
    fallback_tangent = tangent_length <= 1e-12
    if fallback_tangent:
        axis = (1.0, 0.0, 0.0) if abs(normal[0]) < 0.9 else (0.0, 0.0, 1.0)
        projected_u = tuple(axis[i] - normal[i] * sum(axis[j] * normal[j] for j in range(3))
                            for i in range(3))
        tangent_length = math.hypot(*projected_u)
    tangent = tuple(value / tangent_length for value in projected_u)
    dot_v = sum(dv[j] * normal[j] for j in range(3))
    projected_v = tuple(dv[i] - normal[i] * dot_v
                        for i in range(3))
    if not all(math.isfinite(value) for value in projected_v):
        raise ValueError("macro coordinate derivatives must produce a finite tangent frame")
    projected_v_length = math.hypot(*projected_v)
    if fallback_tangent or projected_v_length <= 1e-12:
        handedness = 1.0
    else:
        projected_v = tuple(value / projected_v_length for value in projected_v)
        cross = (
            tangent[1] * projected_v[2] - tangent[2] * projected_v[1],
            tangent[2] * projected_v[0] - tangent[0] * projected_v[2],
            tangent[0] * projected_v[1] - tangent[1] * projected_v[0],
        )
        handedness = -1.0 if sum(cross[i] * normal[i] for i in range(3)) < 0.0 else 1.0
    bitangent = (
        handedness * (normal[1] * tangent[2] - normal[2] * tangent[1]),
        handedness * (normal[2] * tangent[0] - normal[0] * tangent[2]),
        handedness * (normal[0] * tangent[1] - normal[1] * tangent[0]),
    )
    return tangent, bitangent, normal


def normal_to_macro_frame(
    world_normal: Sequence[float],
    frame: Sequence[Sequence[float]],
) -> tuple[float, float, float]:
    """Transform a world normal into a (tangent, bitangent, normal) frame."""
    normal = _normalized_normal(world_normal, "world normal")
    if len(frame) != 3:
        raise ValueError("macro tangent frame must have three axes")
    axes = tuple(_normalized_normal(axis, "macro tangent frame axis") for axis in frame)
    return _normalized_normal(tuple(sum(normal[i] * axis[i] for i in range(3)) for axis in axes),
                              "transformed tangent normal")


def normal_from_macro_frame(
    tangent_normal: Sequence[float],
    frame: Sequence[Sequence[float]],
) -> tuple[float, float, float]:
    """Transform a macro-frame normal back to world space."""
    normal = _normalized_normal(tangent_normal, "tangent normal")
    if len(frame) != 3:
        raise ValueError("macro tangent frame must have three axes")
    axes = tuple(_normalized_normal(axis, "macro tangent frame axis") for axis in frame)
    return _normalized_normal(tuple(
        sum(normal[axis] * frame_axis[component] for axis, frame_axis in enumerate(axes))
        for component in range(3)
    ), "world normal")


def terrain_triplanar_weights(
    geometric_normal: Sequence[float],
    blend_power: int = 4,
) -> tuple[float, float, float]:
    """Return normalized X/Y/Z projection weights from a geometric normal."""
    if len(geometric_normal) != 3:
        raise ValueError("triplanar geometric normal must have three components")
    if type(blend_power) is not int or not 1 <= blend_power <= 16:
        raise ValueError("triplanar blend power must be an integer in 1..16")
    normal = tuple(_finite(value, "triplanar geometric normal") for value in geometric_normal)
    length = math.hypot(*normal)
    if length <= 1e-12:
        return (0.0, 1.0, 0.0)
    weights = [abs(value / length) ** blend_power for value in normal]
    total = sum(weights)
    return tuple(value / total for value in weights)


def terrain_triplanar_frames(
    geometric_normal: Sequence[float],
) -> tuple[
    tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]],
    tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]],
    tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]],
]:
    """Return right-handed tangent/bitangent/normal frames for X, Y, and Z projections."""
    if len(geometric_normal) != 3:
        raise ValueError("triplanar geometric normal must have three components")
    normal = tuple(_finite(value, "triplanar geometric normal") for value in geometric_normal)
    if math.hypot(*normal) <= 1e-12:
        normal = (0.0, 1.0, 0.0)
    signs = tuple(-1.0 if value < 0.0 else 1.0 for value in normal)
    sx, sy, sz = signs
    return (
        ((0.0, 0.0, -sx), (0.0, 1.0, 0.0), (sx, 0.0, 0.0)),
        ((1.0, 0.0, 0.0), (0.0, 0.0, -sy), (0.0, sy, 0.0)),
        ((sz, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, sz)),
    )


def terrain_triplanar_coordinates(
    position: Sequence[float],
    geometric_normal: Sequence[float],
    scale: float = 1.0,
    offset: Sequence[float] = (0.0, 0.0),
) -> tuple[tuple[float, float], tuple[float, float], tuple[float, float]]:
    """Project asset-space position into the three signed, oriented triplanar frames."""
    if len(position) != 3 or len(offset) != 2:
        raise ValueError("triplanar position and offset must have three and two components")
    point = tuple(_finite(value, "triplanar position") for value in position)
    scale = _finite(scale, "triplanar scale")
    shift = tuple(_finite(value, "triplanar offset") for value in offset)
    if not 0.0 < scale <= 1e6:
        raise ValueError("triplanar scale must be in (0,1e6]")
    frames = terrain_triplanar_frames(geometric_normal)
    return tuple(
        tuple(scale * sum(point[axis] * frame_axis[axis] for axis in range(3)) + shift[i]
              for i, frame_axis in enumerate(frame[:2]))
        for frame in frames
    )


def terrain_triplanar_derivatives(
    position_dx: Sequence[float],
    position_dy: Sequence[float],
    geometric_normal: Sequence[float],
    scale: float = 1.0,
) -> tuple[
    tuple[tuple[float, float], tuple[float, float]],
    tuple[tuple[float, float], tuple[float, float]],
    tuple[tuple[float, float], tuple[float, float]],
]:
    """Return per-axis screen derivatives for mip selection in X/Y/Z projection order."""
    if len(position_dx) != 3 or len(position_dy) != 3:
        raise ValueError("triplanar position derivatives must have three components")
    dx = tuple(_finite(value, "triplanar position derivative") for value in position_dx)
    dy = tuple(_finite(value, "triplanar position derivative") for value in position_dy)
    scale = _finite(scale, "triplanar scale")
    if not 0.0 < scale <= 1e6:
        raise ValueError("triplanar scale must be in (0,1e6]")
    frames = terrain_triplanar_frames(geometric_normal)
    return tuple(
        (
            tuple(scale * sum(dx[axis] * frame_axis[axis] for axis in range(3))
                  for frame_axis in frame[:2]),
            tuple(scale * sum(dy[axis] * frame_axis[axis] for axis in range(3))
                  for frame_axis in frame[:2]),
        )
        for frame in frames
    )


def terrain_triplanar_color(
    samples: Sequence[Sequence[float]],
    geometric_normal: Sequence[float],
    blend_power: int = 4,
) -> tuple[float, ...]:
    """Blend three linear color samples using geometric-normal projection weights."""
    if len(samples) != 3 or not samples or not samples[0]:
        raise ValueError("triplanar color requires three non-empty projection samples")
    channels = len(samples[0])
    if any(len(sample) != channels for sample in samples):
        raise ValueError("triplanar projection samples must have equal channel counts")
    values = tuple(
        tuple(_finite(channel, "triplanar color sample") for channel in sample)
        for sample in samples
    )
    weights = terrain_triplanar_weights(geometric_normal, blend_power)
    return tuple(sum(weights[axis] * values[axis][channel] for axis in range(3))
                 for channel in range(channels))


def terrain_triplanar_normal(
    tangent_samples: Sequence[Sequence[float]],
    geometric_normal: Sequence[float],
    blend_power: int = 4,
    normal_strength: float = 1.0,
) -> tuple[float, float, float]:
    """Scale each tangent sample, transform it to asset space, then blend."""
    if len(tangent_samples) != 3:
        raise ValueError("triplanar normal requires three projection samples")
    if len(geometric_normal) != 3:
        raise ValueError("triplanar geometric normal must have three components")
    source_normal = tuple(_finite(value, "triplanar geometric normal") for value in geometric_normal)
    source_length = math.hypot(*source_normal)
    if source_length <= 1e-12:
        source_normal = (0.0, 1.0, 0.0)
    else:
        source_normal = tuple(value / source_length for value in source_normal)
    frames = terrain_triplanar_frames(geometric_normal)
    weights = terrain_triplanar_weights(geometric_normal, blend_power)
    world_samples = [
        normal_from_macro_frame(terrain_layer_normal_strength(sample, normal_strength), frame)
        for sample, frame in zip(tangent_samples, frames)
    ]
    result = tuple(
        sum(weights[axis] * world_samples[axis][component] for axis in range(3))
        for component in range(3)
    )
    if math.hypot(*result) <= 1e-12:
        return source_normal
    return _normalized_normal(result, "triplanar blended normal")


@dataclass(frozen=True)
class TerrainAntiTilingTap:
    """One deterministic anti-tiling sample and its local UV transform."""

    uv: tuple[float, float]
    weight: float
    transform: tuple[tuple[float, float], tuple[float, float]]


@dataclass(frozen=True)
class TerrainStochasticTap:
    """One deterministic translation-only stochastic sample."""

    uv: tuple[float, float]
    weight: float
    cell: tuple[int, int]


def _anti_tiling_hash(cell_x: int, cell_y: int, seed: int) -> int:
    mask = 0xFFFFFFFF
    value = ((cell_x & mask) * 0x9E3779B1) & mask
    value ^= ((cell_y & mask) * 0x85EBCA77) & mask
    value ^= seed
    value ^= value >> 16
    value = (value * 0x7FEB352D) & mask
    value ^= value >> 15
    value = (value * 0x846CA68B) & mask
    return value ^ (value >> 16)


def _anti_tiling_matrix(cell_x: int, cell_y: int, seed: int) -> tuple[
    tuple[float, float], tuple[float, float]
]:
    hash_value = _anti_tiling_hash(cell_x, cell_y, seed)
    rotation = hash_value & 3
    mirror = (hash_value >> 2) & 1
    rotations = (
        ((1.0, 0.0), (0.0, 1.0)),
        ((0.0, -1.0), (1.0, 0.0)),
        ((-1.0, 0.0), (0.0, -1.0)),
        ((0.0, 1.0), (-1.0, 0.0)),
    )
    rotated = rotations[rotation]
    if not mirror:
        return rotated
    return ((-rotated[0][0], rotated[0][1]), (-rotated[1][0], rotated[1][1]))


def _validated_anti_tiling_matrix(
    transform: Sequence[Sequence[float]],
) -> tuple[tuple[float, float], tuple[float, float]]:
    if len(transform) != 2 or any(len(row) != 2 for row in transform):
        raise ValueError("anti-tiling transform must be two-dimensional")
    matrix = tuple(tuple(_finite(value, "anti-tiling transform") for value in row) for row in transform)
    if (not math.isclose(sum(value * value for value in matrix[0]), 1.0, abs_tol=1e-12)
            or not math.isclose(sum(value * value for value in matrix[1]), 1.0, abs_tol=1e-12)
            or not math.isclose(sum(matrix[0][i] * matrix[1][i] for i in range(2)), 0.0, abs_tol=1e-12)):
        raise ValueError("anti-tiling transform must be an orthogonal rotation or reflection")
    return matrix


def terrain_anti_tiling_taps(
    uv: Sequence[float],
    seed: int = 0,
    cell_size: float = 1.0,
) -> tuple[TerrainAntiTilingTap, TerrainAntiTilingTap, TerrainAntiTilingTap, TerrainAntiTilingTap]:
    """Return four deterministic, smoothly weighted cell samples for anti-tiling."""
    if len(uv) != 2:
        raise ValueError("anti-tiling coordinates must have two components")
    if type(seed) is not int or not 0 <= seed <= 0xFFFFFFFF:
        raise ValueError("anti-tiling seed must be an unsigned 32-bit integer")
    cell_size = _finite(cell_size, "anti-tiling cell size")
    if not 0.0 < cell_size <= 1e6:
        raise ValueError("anti-tiling cell size must be in (0,1e6]")
    x, y = (_finite(value, "anti-tiling coordinate") / cell_size for value in uv)
    base_x, base_y = math.floor(x), math.floor(y)
    if any(value < -0x80000000 or value > 0x7FFFFFFF for value in
           (base_x, base_x + 1, base_y, base_y + 1)):
        raise ValueError("anti-tiling cell coordinates must fit signed 32-bit integers")
    fx, fy = x - base_x, y - base_y
    blend_x = fx * fx * (3.0 - 2.0 * fx)
    blend_y = fy * fy * (3.0 - 2.0 * fy)
    cells = (
        (base_x, base_y, (1.0 - blend_x) * (1.0 - blend_y)),
        (base_x + 1, base_y, blend_x * (1.0 - blend_y)),
        (base_x, base_y + 1, (1.0 - blend_x) * blend_y),
        (base_x + 1, base_y + 1, blend_x * blend_y),
    )
    taps = []
    for cell_x, cell_y, weight in cells:
        matrix = _anti_tiling_matrix(cell_x, cell_y, seed)
        hash_value = _anti_tiling_hash(cell_x ^ 0xA511E9B3, cell_y ^ 0x63D83595,
                                       (seed ^ 0x9E3779B9) & 0xFFFFFFFF)
        offset_x = (hash_value & 0xFFFF) / 65536.0
        offset_y = ((hash_value >> 16) & 0xFFFF) / 65536.0
        local_x, local_y = x - cell_x, y - cell_y
        sample_uv = (
            matrix[0][0] * local_x + matrix[0][1] * local_y + offset_x,
            matrix[1][0] * local_x + matrix[1][1] * local_y + offset_y,
        )
        taps.append(TerrainAntiTilingTap(sample_uv, weight, matrix))
    return tuple(taps)


def terrain_stochastic_taps(
    uv: Sequence[float],
    seed: int = 0,
    cell_size: float = 1.0,
    offset_strength: float = 1.0,
    blend_sharpness: float = 1.0,
) -> tuple[TerrainStochasticTap, TerrainStochasticTap, TerrainStochasticTap, TerrainStochasticTap]:
    """Return four deterministic, smoothly weighted translation-only texture samples."""
    if len(uv) != 2 or any(isinstance(value, bool) for value in uv):
        raise ValueError("stochastic sampling coordinates must have two components")
    if type(seed) is not int or not 0 <= seed <= 0xFFFFFFFF:
        raise ValueError("stochastic sampling seed must be an unsigned 32-bit integer")
    if isinstance(cell_size, bool) or isinstance(offset_strength, bool) or isinstance(blend_sharpness, bool):
        raise ValueError("stochastic sampling numeric parameters must not be booleans")
    cell_size = _finite(cell_size, "stochastic sampling cell size")
    if not 0.0 < cell_size <= 1e6:
        raise ValueError("stochastic sampling cell size must be in (0,1e6]")
    offset_strength = _unit(offset_strength, "stochastic sampling offset strength")
    blend_sharpness = _finite(blend_sharpness, "stochastic sampling blend sharpness")
    if not 1.0 <= blend_sharpness <= 8.0:
        raise ValueError("stochastic sampling blend sharpness must be in [1,8]")
    x, y = (_finite(value, "stochastic sampling coordinate") / cell_size for value in uv)
    base_x, base_y = math.floor(x), math.floor(y)
    if any(value < -0x80000000 or value > 0x7FFFFFFF for value in
           (base_x, base_x + 1, base_y, base_y + 1)):
        raise ValueError("stochastic sampling cells must fit signed 32-bit integers")

    def blend_axis(fraction: float) -> float:
        smooth = fraction * fraction * (3.0 - 2.0 * fraction)
        lower = (1.0 - smooth) ** blend_sharpness
        upper = smooth ** blend_sharpness
        return upper / (lower + upper)

    blend_x = blend_axis(x - base_x)
    blend_y = blend_axis(y - base_y)
    cells = (
        (base_x, base_y, (1.0 - blend_x) * (1.0 - blend_y)),
        (base_x + 1, base_y, blend_x * (1.0 - blend_y)),
        (base_x, base_y + 1, (1.0 - blend_x) * blend_y),
        (base_x + 1, base_y + 1, blend_x * blend_y),
    )
    taps = []
    for cell_x, cell_y, weight in cells:
        value = _anti_tiling_hash(
            cell_x ^ 0xA511E9B3,
            cell_y ^ 0x63D83595,
            (seed ^ 0x9E3779B9) & 0xFFFFFFFF,
        )
        offset_x = offset_strength * (value & 0xFFFF) / 65536.0
        offset_y = offset_strength * ((value >> 16) & 0xFFFF) / 65536.0
        taps.append(TerrainStochasticTap(
            (x - cell_x + offset_x, y - cell_y + offset_y),
            weight,
            (cell_x, cell_y),
        ))
    return tuple(taps)


def terrain_stochastic_transform_derivatives(
    duvdx: Sequence[float],
    duvdy: Sequence[float],
    cell_size: float = 1.0,
) -> tuple[tuple[float, float], tuple[float, float]]:
    """Return per-tap derivatives; cell translations do not change their direction."""
    if (len(duvdx) != 2 or len(duvdy) != 2
            or any(isinstance(value, bool) for derivative in (duvdx, duvdy) for value in derivative)
            or isinstance(cell_size, bool)):
        raise ValueError("stochastic sampling derivatives must be two-dimensional")
    cell_size = _finite(cell_size, "stochastic sampling cell size")
    if not 0.0 < cell_size <= 1e6:
        raise ValueError("stochastic sampling cell size must be in (0,1e6]")
    return tuple(
        tuple(_finite(value, "stochastic sampling derivative") / cell_size for value in derivative)
        for derivative in (duvdx, duvdy)
    )


def terrain_stochastic_blend(
    samples: Sequence[Sequence[float]],
    weights: Sequence[float],
    base_sample: Sequence[float],
    variation_strength: float = 1.0,
) -> tuple[float, ...]:
    """Blend four stochastic samples, then crossfade from the unmodified sample."""
    variation_strength = _unit(variation_strength, "stochastic sampling variation strength")
    if isinstance(variation_strength, bool):
        raise ValueError("stochastic sampling variation strength must be numeric, not boolean")
    if (any(isinstance(value, bool) for value in base_sample)
            or any(isinstance(value, bool) for sample in samples for value in sample)
            or any(isinstance(value, bool) for value in weights)):
        raise ValueError("stochastic sampling values must not be booleans")
    stochastic = terrain_anti_tiling_blend(samples, weights)
    if len(base_sample) != len(stochastic):
        raise ValueError("stochastic sampling base and tap samples must have equal channel counts")
    base = tuple(_finite(value, "stochastic sampling base sample") for value in base_sample)
    return tuple(
        (1.0 - variation_strength) * base[channel] + variation_strength * stochastic[channel]
        for channel in range(len(base))
    )


def terrain_stochastic_normal(
    samples: Sequence[Sequence[float]],
    weights: Sequence[float],
    base_sample: Sequence[float],
    variation_strength: float = 1.0,
) -> tuple[float, float, float]:
    """Blend normalized tangent normals across taps and variation strength."""
    if len(base_sample) != 3 or len(samples) != 4 or any(len(sample) != 3 for sample in samples):
        raise ValueError("stochastic normal blending requires four three-component taps and one base normal")
    if (any(isinstance(value, bool) for value in base_sample)
            or any(isinstance(value, bool) for sample in samples for value in sample)
            or any(isinstance(value, bool) for value in weights)):
        raise ValueError("stochastic normal components must not be booleans")
    normalized_base = _normalized_normal(base_sample, "stochastic base normal")
    normalized_samples = tuple(
        _normalized_normal(sample, "stochastic tap normal") for sample in samples
    )
    variation = _unit(variation_strength, "stochastic sampling variation strength")
    if isinstance(variation_strength, bool):
        raise ValueError("stochastic sampling variation strength must not be a boolean")
    stochastic = _normalized_normal(
        terrain_anti_tiling_blend(normalized_samples, weights),
        "stochastic blended normal",
    )
    crossfade = tuple(
        (1.0 - variation) * normalized_base[axis] + variation * stochastic[axis]
        for axis in range(3)
    )
    return _normalized_normal(crossfade, "stochastic crossfade normal")


def terrain_anti_tiling_transform_derivatives(
    duvdx: Sequence[float],
    duvdy: Sequence[float],
    transform: Sequence[Sequence[float]],
    cell_size: float = 1.0,
) -> tuple[tuple[float, float], tuple[float, float]]:
    """Transform UV derivatives per tap for correct mip selection."""
    if len(duvdx) != 2 or len(duvdy) != 2 or len(transform) != 2 \
            or any(len(row) != 2 for row in transform):
        raise ValueError("anti-tiling derivatives and transform must be two-dimensional")
    cell_size = _finite(cell_size, "anti-tiling cell size")
    if not 0.0 < cell_size <= 1e6:
        raise ValueError("anti-tiling cell size must be in (0,1e6]")
    matrix = _validated_anti_tiling_matrix(transform)
    derivatives = tuple(
        tuple(_finite(value, "anti-tiling derivative") for value in derivative)
        for derivative in (duvdx, duvdy)
    )
    return tuple(
        tuple(
            (matrix[row][0] * derivative[0] + matrix[row][1] * derivative[1]) / cell_size
            for row in range(2)
        )
        for derivative in derivatives
    )


def terrain_anti_tiling_normal(
    tangent_normal: Sequence[float],
    transform: Sequence[Sequence[float]],
) -> tuple[float, float, float]:
    """Transform one tangent normal back through its anti-tiling UV isometry."""
    if len(tangent_normal) != 3 or len(transform) != 2 or any(len(row) != 2 for row in transform):
        raise ValueError("anti-tiling normal and UV transform must have three and two-dimensional shapes")
    normal = _normalized_normal(tangent_normal, "anti-tiling tangent normal")
    matrix = _validated_anti_tiling_matrix(transform)
    transformed = (
        matrix[0][0] * normal[0] + matrix[1][0] * normal[1],
        matrix[0][1] * normal[0] + matrix[1][1] * normal[1],
        normal[2],
    )
    return _normalized_normal(transformed, "transformed anti-tiling normal")


def terrain_anti_tiling_blend(
    samples: Sequence[Sequence[float]],
    weights: Sequence[float],
) -> tuple[float, ...]:
    """Blend four equal-width samples with finite non-negative normalized weights."""
    if len(samples) != 4 or len(weights) != 4 or not samples[0]:
        raise ValueError("anti-tiling blend requires four samples and four weights")
    channels = len(samples[0])
    if any(len(sample) != channels for sample in samples):
        raise ValueError("anti-tiling samples must have equal channel counts")
    values = tuple(tuple(_finite(channel, "anti-tiling sample") for channel in sample)
                   for sample in samples)
    blend = [_finite(weight, "anti-tiling weight") for weight in weights]
    if any(weight < 0.0 for weight in blend):
        raise ValueError("anti-tiling weights must be non-negative")
    total = sum(blend)
    if not math.isclose(total, 1.0, rel_tol=0.0, abs_tol=1e-9):
        raise ValueError("anti-tiling weights must sum to one")
    return tuple(sum(blend[tap] * values[tap][channel] for tap in range(4))
                 for channel in range(channels))


def _bounded_offset(x: float, y: float, scale: float) -> tuple[float, float]:
    length = math.hypot(x, y)
    if length > scale:
        return x * scale / length, y * scale / length
    return x, y


def height_blend_weights(
    weights: Sequence[float],
    heights: Sequence[float],
    transition: float = 0.2,
    strength: float = 1.0,
    present: Sequence[bool] | None = None,
) -> list[float]:
    """Blend normalized base weights toward stable height-aware weights.

    Missing maps use neutral height 0.5. If no map is present, this returns the
    normalized base weights unchanged.
    """
    count = len(weights)
    if len(heights) != count or (present is not None and len(present) != count):
        raise ValueError("weights, heights, and presence flags must have equal lengths")
    base = _normalized_weights(weights)
    strength = _unit(strength, "height blend strength")
    transition = _finite(transition, "height blend transition")
    if transition <= 0.0:
        raise ValueError("height blend transition must be positive")
    if strength == 0.0 or present is not None and not any(present):
        return base
    has_height = [True] * count if present is None else list(present)
    values = [
        _unit(value, "surface height") if has_map else 0.5
        for value, has_map in zip(heights, has_height)
    ]
    if sum(value > 0.0 for value in base) == 1:
        return base
    highest = max(height for weight, height in zip(base, values) if weight > 0.0)
    scaled = [
        weight * math.exp(max(-80.0, min(0.0, (height - highest) / transition)))
        for weight, height in zip(base, values)
    ]
    denominator = sum(scaled)
    aware = [value / denominator for value in scaled]
    result = [(1.0 - strength) * old + strength * new for old, new in zip(base, aware)]
    total = sum(result)
    return [value / total for value in result]


def terrain_layer_blend_softness(
    weights: Sequence[float],
    softnesses: Sequence[float],
) -> list[float]:
    """Apply per-layer softness to final normalized terrain weights."""
    if len(weights) != len(softnesses):
        raise ValueError("weights and blend softness values must have equal lengths")
    if not weights:
        raise ValueError("at least one layer weight is required")
    values = [_finite(value, "layer weight") for value in weights]
    if any(value < 0.0 for value in values):
        raise ValueError("layer weights must be non-negative")
    scale = max(values)
    if scale == 0.0:
        base = [1.0] + [0.0] * (len(values) - 1)
    else:
        scaled = [value / scale for value in values]
        total = sum(scaled)
        base = [value / total for value in scaled]
    softness = [_unit(value, "layer blend softness") for value in softnesses]
    if all(value == 0.0 for value in softness) or sum(weight > 0.0 for weight in base) <= 1:
        return base

    scores = [
        math.log(weight) / (1.0 + amount) if weight > 0.0 else -math.inf
        for weight, amount in zip(base, softness)
    ]
    highest = max(scores)
    softened = [
        math.exp(max(-745.0, score - highest)) if math.isfinite(score) else 0.0
        for score in scores
    ]
    total = sum(softened)
    return [value / total for value in softened]


def parallax_offset(
    uv: Sequence[float],
    view_tangent: Sequence[float],
    height: float,
    reference_height: float = 0.5,
    scale: float = 0.05,
    minimum_view_z: float = 0.1,
) -> tuple[float, float]:
    """Return the two-component tangent-UV offset for a single-step parallax ray."""
    if len(uv) != 2 or len(view_tangent) != 3:
        raise ValueError("UV and tangent-space view direction must have 2 and 3 components")
    x, y = (_finite(v, "UV") for v in uv)
    vx, vy, vz = (_finite(v, "view direction") for v in view_tangent)
    height = _unit(height, "surface height")
    reference_height = _unit(reference_height, "reference height")
    scale = _finite(scale, "parallax scale")
    minimum_view_z = _finite(minimum_view_z, "minimum view z")
    if scale < 0.0 or not 0.0 < minimum_view_z <= 1.0:
        raise ValueError("parallax scale must be non-negative and minimum view z must be in (0, 1]")
    length = math.sqrt(vx * vx + vy * vy + vz * vz)
    if length <= 1e-12:
        raise ValueError("view direction must be non-zero")
    vx, vy, vz = vx / length, vy / length, vz / length
    if vz <= 0.0 or scale == 0.0:
        return (0.0, 0.0)
    depth = (height - reference_height) * scale
    denominator = max(vz, minimum_view_z)
    return _bounded_offset(-vx / denominator * depth, -vy / denominator * depth, scale)


def _validate_parallax_inputs(
    uv: Sequence[float],
    view_tangent: Sequence[float],
    scale: float,
    min_steps: int,
    max_steps: int,
    minimum_view_z: float,
) -> tuple[float, float, float, float, float, float, float]:
    if len(uv) != 2 or len(view_tangent) != 3:
        raise ValueError("UV and tangent-space view direction must have 2 and 3 components")
    x, y = (_finite(v, "UV") for v in uv)
    vx, vy, vz = (_finite(v, "view direction") for v in view_tangent)
    scale = _finite(scale, "parallax scale")
    minimum_view_z = _finite(minimum_view_z, "minimum view z")
    if scale < 0.0 or not 0.0 < minimum_view_z <= 1.0:
        raise ValueError("parallax scale must be non-negative and minimum view z must be in (0, 1]")
    if type(min_steps) is not int or type(max_steps) is not int or not 1 <= min_steps <= max_steps <= 256:
        raise ValueError("POM steps must satisfy 1 <= min_steps <= max_steps <= 256")
    return x, y, vx, vy, vz, scale, minimum_view_z


def _parallax_trace(
    uv: Sequence[float],
    view_tangent: Sequence[float],
    sample_height: Callable[[tuple[float, float]], float],
    scale: float = 0.05,
    min_steps: int = 8,
    max_steps: int = 32,
    minimum_view_z: float = 0.1,
) -> tuple[tuple[float, float], float, int]:
    """Return the refined UV offset, normalized hit depth, and step count."""
    x, y, vx, vy, vz, scale, minimum_view_z = _validate_parallax_inputs(
        uv, view_tangent, scale, min_steps, max_steps, minimum_view_z)
    length = math.hypot(vx, vy, vz)
    if length <= 1e-12:
        raise ValueError("view direction must be non-zero")
    vx, vy, vz = vx / length, vy / length, vz / length
    if vz <= 0.0 or scale == 0.0:
        return (0.0, 0.0), 0.0, 0

    cosine = min(1.0, vz)
    count = round(min_steps + (max_steps - min_steps) * (1.0 - cosine))
    denominator = max(minimum_view_z, cosine)
    ray_u, ray_v = _bounded_offset(-vx / denominator * scale, -vy / denominator * scale, scale)
    previous_depth = 0.0
    initial_height = _unit(sample_height((x, y)), "sampled height")
    previous_delta = -(1.0 - initial_height)
    if previous_delta >= 0.0:
        return (0.0, 0.0), 0.0, 0
    for index in range(1, count + 1):
        depth = index / count
        sampled = _unit(sample_height((x + ray_u * depth, y + ray_v * depth)), "sampled height")
        delta = depth - (1.0 - sampled)
        if delta >= 0.0:
            fraction = 0.0 if delta == previous_delta else -previous_delta / (delta - previous_delta)
            refined = previous_depth + (depth - previous_depth) * min(1.0, max(0.0, fraction))
            return (ray_u * refined, ray_v * refined), refined, index
        previous_depth, previous_delta = depth, delta
    return (ray_u, ray_v), 1.0, count


def parallax_occlusion(
    uv: Sequence[float],
    view_tangent: Sequence[float],
    sample_height: Callable[[tuple[float, float]], float],
    scale: float = 0.05,
    min_steps: int = 8,
    max_steps: int = 32,
    minimum_view_z: float = 0.1,
) -> tuple[tuple[float, float], int]:
    """Ray-march a linear height field and return refined UV offset and step count."""
    offset, _hit_depth, steps = _parallax_trace(
        uv, view_tangent, sample_height, scale, min_steps, max_steps,
        minimum_view_z)
    return offset, steps


def parallax_self_shadow(
    uv: Sequence[float],
    view_tangent: Sequence[float],
    light_tangent: Sequence[float],
    sample_height: Callable[[tuple[float, float]], float] | None,
    scale: float = 0.05,
    strength: float = 1.0,
    bias: float = 0.002,
    min_steps: int = 8,
    max_steps: int = 32,
    pom_min_steps: int = 8,
    pom_max_steps: int = 32,
    minimum_view_z: float = 0.1,
    minimum_light_z: float = 0.1,
    enabled: bool = True,
) -> tuple[float, int, int]:
    """Return direct-light visibility and bounded view/light ray step counts."""
    if type(enabled) is not bool:
        raise ValueError("self-shadow enabled must be a boolean")
    if len(uv) != 2 or len(view_tangent) != 3 or len(light_tangent) != 3:
        raise ValueError("UV, view direction, and light direction must have 2, 3, and 3 components")
    if any(isinstance(value, bool) for value in (*uv, *view_tangent, *light_tangent)):
        raise ValueError("UV and tangent-space directions must contain numeric values")
    if any(isinstance(value, bool) for value in
           (scale, strength, bias, minimum_view_z, minimum_light_z)):
        raise ValueError("parallax and self-shadow parameters must be numeric values")
    x, y, _vx, _vy, _vz, scale, minimum_view_z = _validate_parallax_inputs(
        uv, view_tangent, scale, pom_min_steps, pom_max_steps, minimum_view_z)
    lx, ly, lz = (_finite(value, "light direction") for value in light_tangent)
    scale = _finite(scale, "parallax scale")
    strength = _unit(strength, "self-shadow strength")
    bias = _finite(bias, "self-shadow bias")
    minimum_light_z = _finite(minimum_light_z, "minimum light z")
    if not 0.0 <= scale <= 1.0 or not 0.0 <= bias <= 0.1:
        raise ValueError("parallax scale must be in [0,1] and self-shadow bias must be in [0,0.1]")
    if not 0.0 < minimum_light_z <= 1.0:
        raise ValueError("minimum light z must be in (0,1]")
    if type(min_steps) is not int or type(max_steps) is not int or not 1 <= min_steps <= max_steps <= 256:
        raise ValueError("self-shadow steps must satisfy 1 <= min_steps <= max_steps <= 256")
    if math.hypot(lx, ly, lz) <= 1e-12:
        raise ValueError("light direction must be non-zero")
    if sample_height is not None and not callable(sample_height):
        raise ValueError("height sampler must be callable or None")
    if not enabled or sample_height is None or strength == 0.0 or scale == 0.0:
        return 1.0, 0, 0

    offset, hit_depth, view_steps = _parallax_trace(
        (x, y), view_tangent, sample_height, scale, pom_min_steps, pom_max_steps,
        minimum_view_z)
    if hit_depth <= 0.0:
        return 1.0, view_steps, 0

    light_length = math.hypot(lx, ly, lz)
    if light_length <= 1e-12:
        raise ValueError("light direction must be non-zero")
    lx, ly, lz = lx / light_length, ly / light_length, lz / light_length
    if lz <= 0.0:
        return 1.0, view_steps, 0

    light_steps = math.floor(
        min_steps + (max_steps - min_steps) * (1.0 - min(1.0, lz)) + 0.5)
    light_u, light_v = _bounded_offset(
        lx / max(lz, minimum_light_z) * scale,
        ly / max(lz, minimum_light_z) * scale,
        scale)
    hit_uv = (
        _finite(x + offset[0], "POM intersection UV"),
        _finite(y + offset[1], "POM intersection UV"),
    )
    for index in range(1, light_steps + 1):
        rise = hit_depth * index / light_steps
        ray_depth = hit_depth - rise
        sample_uv = (
            _finite(hit_uv[0] + light_u * rise, "light-ray UV"),
            _finite(hit_uv[1] + light_v * rise, "light-ray UV"),
        )
        surface_depth = 1.0 - _unit(
            sample_height(sample_uv), "sampled height")
        if ray_depth > surface_depth + bias:
            return 1.0 - strength, view_steps, index
    return 1.0, view_steps, light_steps


def proposed_layered_shadow_visibility(
    weights: Sequence[float], visibilities: Sequence[float],
) -> float:
    """Evaluate the non-normative blended-material self-shadow proposal."""
    if len(weights) == 0 or len(weights) != len(visibilities):
        raise ValueError("shadow weights and visibilities must have the same non-zero length")
    if any(isinstance(value, bool) for value in (*weights, *visibilities)):
        raise ValueError("shadow weights and visibilities must be numeric")
    checked_weights = tuple(_unit(value, "shadow weight") for value in weights)
    checked_visibilities = tuple(_unit(value, "shadow visibility") for value in visibilities)
    total = math.fsum(checked_weights)
    if abs(total - 1.0) > 1e-12:
        raise ValueError("shadow weights must sum to one")
    return math.fsum(weight * visibility for weight, visibility
                     in zip(checked_weights, checked_visibilities)) / total


def material_displacement_meters(
    sample_height: float,
    scale_meters: float,
    reference_height: float,
    max_displacement_meters: float,
    invert: bool = False,
    enabled: bool = True,
    geometry_state: str = "BASE",
) -> float:
    """Return bounded signed displacement in meters for an unbaked surface."""
    if type(invert) is not bool or type(enabled) is not bool:
        raise ValueError("displacement invert and enabled settings must be booleans")
    if any(isinstance(value, bool) for value in
           (sample_height, scale_meters, reference_height, max_displacement_meters)):
        raise ValueError("displacement values must be numeric, not booleans")
    if geometry_state not in ("BASE", "DISPLACEMENT_BAKED"):
        raise ValueError("displacement geometry state must be BASE or DISPLACEMENT_BAKED")
    if geometry_state == "DISPLACEMENT_BAKED" and enabled:
        raise ValueError("baked displacement must not be applied again")
    sample = _unit(sample_height, "displacement height")
    scale = _finite(scale_meters, "displacement scale")
    reference = _unit(reference_height, "displacement reference height")
    maximum = _finite(max_displacement_meters, "maximum displacement")
    if not 0.0 <= scale <= 1000.0:
        raise ValueError("displacement scale must be in [0,1000] meters")
    if not 0.0 <= maximum <= scale:
        raise ValueError("maximum displacement must be in [0,scaleMeters]")
    if not enabled or geometry_state == "DISPLACEMENT_BAKED":
        return 0.0
    if invert:
        sample = 1.0 - sample
    displacement = (sample - reference) * scale
    return min(maximum, max(-maximum, displacement))


def displace_position(
    position: Sequence[float],
    geometric_normal: Sequence[float],
    displacement_meters: float,
) -> tuple[float, float, float]:
    """Offset a position along its normalized geometric normal."""
    if len(position) != 3 or len(geometric_normal) != 3:
        raise ValueError("position and geometric normal must have three components")
    if any(isinstance(value, bool) for value in (*position, *geometric_normal, displacement_meters)):
        raise ValueError("position, normal, and displacement values must be numeric")
    point = tuple(_finite(value, "position component") for value in position)
    normal = tuple(_finite(value, "geometric normal component") for value in geometric_normal)
    magnitude = _finite(displacement_meters, "displacement")
    normal_length = math.sqrt(sum(value * value for value in normal))
    if normal_length <= 1e-12:
        raise ValueError("geometric normal must be non-zero")
    result = tuple(
        point[axis] + normal[axis] / normal_length * magnitude for axis in range(3)
    )
    return tuple(_finite(value, "displaced position") for value in result)


def displace_interpolated_normal(
    position: Sequence[float],
    corner_normals: Sequence[Sequence[float]],
    barycentric: Sequence[float],
    displacement_meters: float,
) -> tuple[float, float, float]:
    """Offset a position along a normalized interpolation of three corner normals."""
    if len(corner_normals) != 3 or len(barycentric) != 3:
        raise ValueError("three corner normals and barycentric weights are required")
    if any(isinstance(value, bool) for value in barycentric):
        raise ValueError("barycentric weights must be numeric")
    weights = tuple(_finite(value, "barycentric weight") for value in barycentric)
    if any(value < 0.0 or value > 1.0 for value in weights) or abs(sum(weights) - 1.0) > 1e-12:
        raise ValueError("barycentric weights must be in [0,1] and sum to one")
    normals = []
    for normal in corner_normals:
        if len(normal) != 3 or any(isinstance(value, bool) for value in normal):
            raise ValueError("corner normals must contain three numeric components")
        vector = tuple(_finite(value, "corner normal component") for value in normal)
        scale = max(abs(value) for value in vector)
        if scale == 0.0:
            raise ValueError("corner normals must be non-zero")
        scaled = tuple(value / scale for value in vector)
        length = math.hypot(*scaled)
        if scale <= 1e-12 / length:
            raise ValueError("corner normals must be non-zero")
        normals.append(tuple(value / length for value in scaled))
    direction = tuple(sum(weights[i] * normals[i][axis] for i in range(3)) for axis in range(3))
    return displace_position(position, direction, displacement_meters)


def displaced_geometry_bounds(
    minimum: Sequence[float],
    maximum: Sequence[float],
    max_displacement_meters: float,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Return conservative axis-aligned bounds expanded by displacement."""
    if len(minimum) != 3 or len(maximum) != 3:
        raise ValueError("geometry bounds must contain three components")
    if any(isinstance(value, bool) for value in (*minimum, *maximum, max_displacement_meters)):
        raise ValueError("geometry bounds and displacement must be numeric")
    lower = tuple(_finite(value, "minimum bound") for value in minimum)
    upper = tuple(_finite(value, "maximum bound") for value in maximum)
    padding = _finite(max_displacement_meters, "maximum displacement")
    if padding < 0.0 or any(lo > hi for lo, hi in zip(lower, upper)):
        raise ValueError("bounds must be ordered and displacement must be non-negative")
    expanded_lower = tuple(_finite(value - padding, "expanded minimum bound") for value in lower)
    expanded_upper = tuple(_finite(value + padding, "expanded maximum bound") for value in upper)
    return expanded_lower, expanded_upper


def displaced_triangle_count(source_triangles: int, subdivision_level: int) -> int:
    """Return the bounded uniform-subdivision triangle count."""
    if type(source_triangles) is not int or source_triangles < 0:
        raise ValueError("source triangle count must be a non-negative integer")
    if type(subdivision_level) is not int or not 0 <= subdivision_level <= 8:
        raise ValueError("subdivision level must be an integer in [0,8]")
    result = source_triangles * 4 ** subdivision_level
    if result > 1_000_000:
        raise ValueError("displaced geometry exceeds the 1,000,000 triangle budget")
    return result


def material_distance_lod_weights(
    distance_meters: float,
    bands: Sequence[Sequence[float]],
) -> tuple[float, ...]:
    """Return one or two adjacent distance-band weights with smooth transitions."""
    if isinstance(distance_meters, bool):
        raise ValueError("material LOD distance must be numeric")
    distance = _finite(distance_meters, "material LOD distance")
    if not 0.0 <= distance <= 1e9:
        raise ValueError("material LOD distance must be in [0,1e9] meters")
    if not isinstance(bands, Sequence) or isinstance(bands, (str, bytes)):
        raise ValueError("material distance LOD bands must be a sequence")
    if not 2 <= len(bands) <= 8:
        raise ValueError("material distance LOD must contain 2..8 bands")
    checked = []
    for band in bands:
        if (not isinstance(band, Sequence) or isinstance(band, (str, bytes))
                or len(band) != 3 or any(isinstance(value, bool) for value in band)):
            raise ValueError("each material LOD band must contain three numeric values")
        start, end, transition = (
            _finite(value, "material LOD band distance") for value in band
        )
        if not 0.0 <= start < end <= 1e9:
            raise ValueError("material LOD bands must have ordered bounds in [0,1e9]")
        if not 0.0 <= transition <= end - start:
            raise ValueError("material LOD transition must fit within its band")
        checked.append((start, end, transition))
    if checked[0][0] != 0.0 or checked[-1][2] != 0.0:
        raise ValueError("material LOD bands must start at zero and end without a transition")
    if any(left[1] != right[0] for left, right in zip(checked, checked[1:])):
        raise ValueError("material LOD bands must be contiguous")

    weights = [0.0] * len(checked)
    for index, (_start, end, transition) in enumerate(checked[:-1]):
        if distance < end:
            if transition > 0.0 and distance >= end - transition:
                amount = (distance - (end - transition)) / transition
                blend = amount * amount * (3.0 - 2.0 * amount)
                weights[index] = 1.0 - blend
                weights[index + 1] = blend
            else:
                weights[index] = 1.0
            return tuple(weights)
    weights[-1] = 1.0
    return tuple(weights)
