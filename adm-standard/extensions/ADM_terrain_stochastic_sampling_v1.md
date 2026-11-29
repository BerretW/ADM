# `ADM_terrain_stochastic_sampling_v1`

Version 1.0.0 defines deterministic, four-tap stochastic blending for
registered four-layer terrain materials. Omit the extension for `NONE`; use
`ADM_terrain_anti_tiling_v1` for `RANDOMIZED_TILING`. This extension does not
certify renderer support. A reader that does not implement a required instance
MUST reject the asset.

## Declaration

Add the extension to each affected material:

```json
{
  "extensions": {
    "ADM_terrain_stochastic_sampling_v1": {
      "version": "1.0.0",
      "mode": "STOCHASTIC_BLEND",
      "seed": 73,
      "cellSize": 1.0,
      "offsetStrength": 0.65,
      "blendSharpness": 2.0,
      "variationStrength": 1.0
    }
  }
}
```

List `ADM_terrain_stochastic_sampling_v1` in both `extensionsUsed` and
`extensionsRequired`. The object MUST contain exactly the fields shown.
`version` MUST be `"1.0.0"` and `mode` MUST be `"STOCHASTIC_BLEND"`. `seed`
MUST be an unsigned 32-bit integer. `cellSize` MUST be finite and in
`(0, 1e6]` units of resolved layer UV. `offsetStrength` and
`variationStrength` MUST be in `[0,1]`. `blendSharpness` MUST be in `[1,8]`.

The material MUST use a registered four-layer terrain profile and contain
exactly four stable IDs in `ADM_terrain_surface_v1.surfaceIds`. The extension
does not add layers or alter physical-surface assignments.

## Cell samples

Resolve each layer's UV using its terrain profile, including the profile's
existing layer scale. The stochastic transform follows that scale and precedes
parallax, height blending, and other per-layer texture effects. All maps for a
layer MUST use the same seed, cell size, cell offsets, and blend weights.

Use source-world coordinates or an equivalent stable transform when local UVs
restart at tile boundaries. A renderer with a floating origin MUST compensate
for it before selecting cells. For resolved UV `p=(u,v)`, cell size `s`, and
`q=p/s`, compute:

```text
i = floor(q.x)
j = floor(q.y)
f = q - (i,j)
smooth(x) = x*x*(3 - 2*x)
shape(x) = smooth(x)^blendSharpness /
           (smooth(x)^blendSharpness + (1-smooth(x))^blendSharpness)
tx = shape(f.x)
ty = shape(f.y)
```

The integer cells `(i,j)`, `(i+1,j)`, `(i,j+1)`, and `(i+1,j+1)` MUST fit
signed 32-bit integers. Their weights are:

```text
(1-tx)(1-ty), tx(1-ty), (1-tx)ty, tx*ty
```

The weights MUST sum to one. Compute the deterministic unsigned 32-bit hash
using wraparound arithmetic:

```text
hash(x,y,seed):
    h = (x * 0x9E3779B1) XOR (y * 0x85EBCA77) XOR seed
    h = h XOR (h >> 16)
    h = h * 0x7FEB352D
    h = h XOR (h >> 15)
    h = h * 0x846CA68B
    return h XOR (h >> 16)
```

Convert each signed cell coordinate to its two's-complement 32-bit
representation before hashing. For each cell, compute:

```text
r = hash(x XOR 0xA511E9B3, y XOR 0x63D83595, seed XOR 0x9E3779B9)
offset = offsetStrength * ((r & 0xFFFF)/65536,
                           ((r >> 16) & 0xFFFF)/65536)
sampleUV = q - (x,y) + offset
```

Each tap samples the corresponding source texture at `sampleUV`. The
translation is constant within each cell, so each tap uses:

```text
d(sampleUV)/dx = d(layerUV)/dx / cellSize
d(sampleUV)/dy = d(layerUV)/dy / cellSize
```

Select mip levels independently for all four taps from those derivatives.
Blend the four filtered results using their cell weights. `variationStrength`
crossfades from the untransformed sample to the stochastic result:

```text
result = (1-variationStrength) * baseSample
       + variationStrength * stochasticSample
```

When `variationStrength` is zero, the result MUST equal the untransformed
sample. When it is one, an implementation MAY omit the untransformed sample.
The maximum sample count is five per material map. Color samples MUST be
decoded to linear space before blending. Blend scalar maps linearly. Normalize
each sampled tangent-space normal, blend the four vectors, and normalize the
result; translation does not rotate or mirror the tangent frame.

When parallax or parallax occlusion mapping (POM) is enabled, evaluate the
height traversal independently for each tap using that tap's coordinates and
derivatives. Apply each resulting offset to the corresponding tap of the other
maps before blending. Respect the profile's existing POM step bounds.

This extension affects rendered visual maps only. It MUST NOT change Control
Map weights, physical classification, collider geometry, stable physical
assignments, or any view-independent physical result.

## Conformance

- `TSS-001`: validate declaration, required-extension registration, profile,
  four stable IDs, parameter types, and parameter bounds.
- `TSS-002`: verify deterministic hash-derived offsets, cell coordinates, and
  four-tap weights for positive and negative UVs.
- `TSS-003`: verify continuity at cell boundaries and deterministic results
  across tile edges and floating-origin compensation.
- `TSS-004`: verify per-tap derivatives and mip selection.
- `TSS-005`: verify linear-color, scalar, and normalized tangent-normal blends.
- `TSS-006`: verify per-tap POM order, bounded sample count, and unchanged
  physical assignments.

World Tile provides a preview-only VTK implementation, but it does not export
or import this required extension. Tests verify compensated floating-origin
shifts and derivative-driven minification; complete mip/LOD and full
filter-footprint conformance remain open. Blender does not implement the
stochastic hash path and rejects the required extension. Do not treat preview
support as required-asset consumer support.
