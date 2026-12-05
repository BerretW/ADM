# Material-system stochastic sampling reference

This non-normative reference defines deterministic stochastic-sampling math
for `adm.feature.stochastic_sampling`. The material registry defines the
feature parameters but not its hash, tap coordinates, weighting equation, or
sampling order. The WebGL implementation is limited to Standard PBR base
color. The WebGPU implementation also samples the core roughness, metallic,
ambient occlusion, emission, and tangent-space normal maps. It also samples
detail maps and macro color and normal maps. Neither implementation covers
every compatible family or texture path; WebGPU also supports surface-effect
maps. This reference does not declare complete renderer support.

## Inputs and scope

Use the resolved two-dimensional UV coordinate for one texture map, the
unsigned 32-bit `seed`, `cell_size` in `[1e-6, 1e6]`, `offset_strength` in
`[0, 1]`, `blend_sharpness` in `[1, 8]`, and `variation_strength` in `[0, 1]`.
Resolve the map's UV set and transform before applying this reference. This
version does not define composition with triplanar projection, anti-tiling,
parallax, or another coordinate-generation feature.

## Generate the four taps

Divide the resolved UV coordinate by `cell_size`. Find the containing integer
cell and its local fractional position. Apply cubic smoothstep to each
fractional component, then shape each result with `blend_sharpness`:

```text
smooth(x) = x*x*(3 - 2*x)
shape(x) = smooth(x)^blend_sharpness /
           (smooth(x)^blend_sharpness + (1-smooth(x))^blend_sharpness)
```

The four neighboring cells are the containing cell and its positive X,
positive Y, and positive XY neighbors. Their weights are the products of the
corresponding shaped values and their complements.

Hash signed cell coordinates as unsigned 32-bit integers using wraparound:

```text
hash(x, y, seed):
    h = (x * 0x9E3779B1) XOR (y * 0x85EBCA77) XOR seed
    h = h XOR (h >> 16)
    h = h * 0x7FEB352D
    h = h XOR (h >> 15)
    h = h * 0x846CA68B
    return h XOR (h >> 16)
```

For each cell, hash `(x XOR 0xA511E9B3, y XOR 0x63D83595, seed XOR
0x9E3779B9)`. Divide the low and high 16-bit halves by `65536`, then multiply
both components by `offset_strength`. The tap UV is the cell-local UV plus
that offset. The tap derivatives are the resolved UV derivatives divided by
`cell_size`.

The implementation rejects non-finite UVs, invalid parameters, and cells
outside the signed 32-bit range. Each tap uses the map's existing wrap and
filter settings.

## Blend texture samples

Blend the four filtered color or scalar tap samples by their weights. Then
interpolate from the ordinary untransformed sample to the stochastic result
by `variation_strength`. When `variation_strength` is zero, the result equals
the ordinary sample. When it is one, the ordinary sample is not needed.

For tangent-space normals, decode and normalize the ordinary sample and each
tap before blending. Normalize the weighted tap result, interpolate from the
ordinary normal by `variation_strength`, and normalize again. The CPU
reference rejects degenerate normals; the WebGPU preview uses a flat-normal
fallback for a degenerate sampled vector.

The CPU reference and independent color and normal expected vectors are in
[`materialMath.test.ts`](../src/adm/__tests__/materialMath.test.ts) and
[`material_system_stochastic_sampling_v1.json`](../../adm-standard/fixtures/expectations/material_system_stochastic_sampling_v1.json).
This reference does not change `registry.json` or establish compatibility
with `ADM_terrain_stochastic_sampling_v1`.

## Studio previews

The WebGL preview uses per-tap gradients for mip selection and samples
Standard PBR base-color textures only. The WebGPU preview uses the native TSL
texture-gradient path for Standard PBR base-color, roughness, metallic,
ambient occlusion, emission, and tangent-space normal maps. It also samples
detail albedo, roughness, and normal maps, plus macro color and normal maps.
It also samples surface-effect maps. Both previews preserve each map's sampler,
color-space decoding, and resolved UV transform. Clearcoat normal maps,
Layered Surface, other material families, and combinations with triplanar or
anti-tiling remain unsupported.
The capability report uses `PREVIEW_APPROXIMATION`, not
`FULLY_IMPLEMENTED`. Color and scalar texture nodes render a magenta error
marker for cells outside the signed 32-bit range; the CPU reference rejects
those coordinates. Normal sampling clamps cells to the supported range.
