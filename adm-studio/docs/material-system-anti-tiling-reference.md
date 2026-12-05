# Material-system anti-tiling reference

This non-normative reference defines deterministic anti-tiling math for
`adm.feature.anti_tiling`. The material registry names the feature and its
parameters but does not define its hash, sample transforms, or blending
equations. The WebGL implementation is limited to Standard PBR base color.
The WebGPU implementation also samples the core roughness, metallic, ambient
occlusion, emission, and tangent-space normal maps. Neither implementation
covers every compatible family or texture path; WebGPU also supports detail
maps, macro color and normal maps, and surface-effect maps. This reference
does not declare complete renderer support.

## Inputs and scope

Use the resolved two-dimensional UV coordinate for one texture map, the
unsigned 32-bit `seed`, the positive `cell_size`, and the `strength` in
`[0, 1]`. Resolve the map's UV set and transform before applying this
reference. This version does not define composition with triplanar projection,
stochastic sampling, parallax, or another coordinate-generation feature.

## Generate the four taps

Divide the UV coordinate by `cell_size`, then find the containing integer
cell and its local fractional position. Apply cubic smoothstep independently
to both fractional components. The four neighboring cells are the containing
cell and its positive X, positive Y, and positive XY neighbors. Their weights
are the products of the corresponding smoothstep values and their
complements.

For signed cell coordinates `x` and `y`, convert each to its unsigned
32-bit representation. All operations wrap at 32 bits:

```text
hash(x, y, seed):
    h = (x * 0x9E3779B1) XOR (y * 0x85EBCA77) XOR seed
    h = h XOR (h >> 16)
    h = h * 0x7FEB352D
    h = h XOR (h >> 15)
    h = h * 0x846CA68B
    return h XOR (h >> 16)
```

Select one of the four counter-clockwise quarter-turn matrices using the
lowest two bits of the hash. If bit 2 is set, multiply that matrix on the
right by `diag(-1, 1)`. To derive the cell offset, hash
`(x XOR 0xA511E9B3, y XOR 0x63D83595, seed XOR 0x9E3779B9)`. Divide the low
and high 16-bit halves by `65536`. Transform the cell-local UV with the
orthogonal matrix and add this offset to produce the tap UV.

The implementation rejects non-finite UVs, invalid parameters, and cells
outside the signed 32-bit range. Each tap uses the map's existing wrap and
filter settings. Transform the UV derivatives by the same matrix and divide
them by `cell_size` before sampling.

## Blend texture samples

Decode color samples to linear space before blending. Blend the four tap
samples by their weights, then linearly interpolate from the ordinary
untransformed sample to the anti-tiling result by `strength`. This
interpolation applies to scalar and color channels.

For a tangent-space normal `(nx, ny, nz)`, transform each tap's XY components
by the transpose of that tap's orthogonal matrix. Blend the transformed
normals by tap weights, normalize the result, then interpolate from the
untransformed normal by `strength` and normalize again. The CPU reference
rejects degenerate or non-finite normals. The WebGPU preview uses a flat-normal
fallback for a degenerate sampled vector.

The CPU reference and independent expected vectors are in
[`materialMath.test.ts`](../src/adm/__tests__/materialMath.test.ts) and
[`material_system_anti_tiling_v1.json`](../../adm-standard/fixtures/expectations/material_system_anti_tiling_v1.json).
The reference does not change `registry.json` or establish compatibility with
`ADM_terrain_anti_tiling_v1`.

## Studio previews

The WebGL preview uses the deterministic hash and four-tap weighting for
Standard PBR base-color textures only. The WebGPU preview also applies the
sampling to Standard PBR roughness, metallic, ambient occlusion, emission, and
and tangent-space normal maps. It also samples detail albedo, roughness, and
normal maps, plus macro color and normal maps and surface-effect maps. Both
previews preserve each map's sampler, filtering, and resolved UV transform,
and supply per-tap gradients for mip selection. Clearcoat normal maps,
Layered Surface, other material families, and
combinations with triplanar projection or stochastic sampling
remain unsupported. The capability report uses
`PREVIEW_APPROXIMATION`, not `FULLY_IMPLEMENTED`. UVs that resolve outside the
signed 32-bit cell range render a magenta marker in color and scalar sampling.
The WebGPU normal path clamps cells to the supported range; the CPU reference
rejects out-of-range coordinates.
