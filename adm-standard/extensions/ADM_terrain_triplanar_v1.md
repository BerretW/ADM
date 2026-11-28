# `ADM_terrain_triplanar_v1`

Version 1.0.0 defines object-space triplanar sampling for registered four-layer
terrain materials. It replaces the profile's two-dimensional projection for
layer textures. It does not change Control Map sampling or physical
classification. This contract does not certify renderer support. A reader that
does not implement a required instance MUST reject the asset.

## Declaration

Add the extension to each affected material:

```json
{
  "extensions": {
    "ADM_terrain_triplanar_v1": {
      "version": "1.0.0",
      "scale": 1.0,
      "blendPower": 4,
      "layerScale": [1.0, 0.75, 1.0, 1.5],
      "offset": [0.0, 0.0]
    }
  }
}
```

List `ADM_terrain_triplanar_v1` in both `extensionsUsed` and
`extensionsRequired`. The material MUST use a registered four-layer terrain
profile and contain exactly four stable IDs in
`ADM_terrain_surface_v1.surfaceIds`.

The extension object MUST contain `version`. It MAY contain `scale`,
`blendPower`, `layerScale`, and `offset`; no other keys are defined in this
version. `version` MUST be `"1.0.0"`. `scale` defaults to `1` and MUST be finite
in `(0,1e6]`. `blendPower` defaults to `4` and MUST be an integer in `[1,16]`.
`layerScale` defaults to `[1,1,1,1]` and MUST contain four finite values in
`(0,1e6]`, ordered by `surfaceIds`. `offset` defaults to `[0,0]` and MUST be a
finite two-component vector with absolute values at most `1e9`.

## Projection and axis weights

Use the asset-space position after node transforms and before any
floating-origin subtraction. A renderer with a floating origin MUST compensate
for it so projected coordinates remain unchanged. Let `P` be that position,
`N` the geometric normal, `k` the layer index, `s` the extension `scale`,
`l[k]` its `layerScale`, and `o` its `offset`. Define `p = P * s * l[k]`.

For each axis, choose its sign from the corresponding component of `N`:
negative components use `-1`; zero and positive components use `+1`. The
projection frames are ordered X, Y, Z and each frame is
`(tangent, bitangent, axisNormal)`:

| Axis | Tangent | Bitangent | Axis normal | UV |
|---|---|---|---|---|
| X | `(0,0,-sign(N.x))` | `(0,1,0)` | `(sign(N.x),0,0)` | `(dot(p,tangent), dot(p,bitangent)) + o` |
| Y | `(1,0,0)` | `(0,0,-sign(N.y))` | `(0,sign(N.y),0)` | `(dot(p,tangent), dot(p,bitangent)) + o` |
| Z | `(sign(N.z),0,0)` | `(0,1,0)` | `(0,0,sign(N.z))` | `(dot(p,tangent), dot(p,bitangent)) + o` |

Each frame MUST be right-handed. The axis blend weights are:

```text
weights = normalize([abs(N.x)^blendPower,
                     abs(N.y)^blendPower,
                     abs(N.z)^blendPower])
```

Normalize `N` before evaluating the weights. If `N` is zero, use
`N = (0,1,0)` for both weights and projection-frame sign selection.

## Sampling and normals

For every layer, sample its base color, roughness, height, and normal maps in
all three projections. Use each map's existing sampler and select mip levels
from that projection's coordinate derivatives. For screen-space asset-position
derivatives `dPdx` and `dPdy`, calculate:

```text
dUV_axis/dx = s * l[k] * (dot(dPdx,t), dot(dPdx,b))
dUV_axis/dy = s * l[k] * (dot(dPdy,t), dot(dPdy,b))
```

Decode color samples from sRGB to linear before blending. Blend scalar and
color data with the three axis weights and clamp only where the material
profile already requires clamping.

For a tangent-space normal sample `n = (nx,ny,nz)` from axis frame
`(t,b,a)`, transform it to asset space as
`normalize(nx*t + ny*b + nz*a)`. Blend the three asset-space normals with the
axis weights and normalize the result. A degenerate or non-finite sampled
normal MUST produce an error; it MUST NOT silently become a flat normal.

When parallax or POM is enabled, evaluate the height traversal independently
in each axis projection using its UV and derivatives. Apply the per-projection
offset to that projection's other layer maps, then blend the results by axis
weights. Respect the profile's existing POM step bounds for each projection.

Control Map coordinates and weights MUST remain unchanged and MUST be evaluated
before per-layer projection, parallax, and height blending. Triplanar visual
weights MUST NOT feed physical-material assignments. Physical classification
and collider output MUST remain independent of view-dependent shader effects.

## Conformance

- `TTP-001`: validate declaration, required-extension registration, profile,
  four stable IDs, ranges, and vector dimensions.
- `TTP-002`: verify axis weights, signed coordinates, and right-handed frames,
  including zero-normal fallback.
- `TTP-003`: verify linear color/roughness/height blending and mip derivatives
  for all three projections.
- `TTP-004`: verify normal-frame transforms and weighted normal results.
- `TTP-005`: verify translated objects and floating-origin compensation.
- `TTP-006`: verify parallax/POM ordering, tile continuity, and unchanged
  Control Map weights.
- `TTP-007`: verify physical assignments and collider output remain unchanged.

World Tile provides a preview-only triplanar path with persisted project and
preset settings, but it does not read or write this ADM extension. Its
rendered-preview evidence does not establish this contract's full conformance.
Blender rejects required instances because it does not render this
terrain-wide extension. Do not mark the consumer requirements above as passed
until ADM import/export and renderer paths have implementation and
pixel-level tests.
