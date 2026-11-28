# ADM Terrain Detail Maps v1

This contract defines per-layer detail albedo, normal, and roughness maps for
terrain materials. It applies the maps to each material layer before Control
Map or height-based layer blending. It does not change layer weights, stable
surface IDs, collider assignments, or physical-surface classification.

## Extension data

Add `ADM_terrain_detail_maps_v1` to a material's `extensions` object:

```json
{
  "extensions": {
    "ADM_terrain_detail_maps_v1": {
      "version": "1.0.0",
      "surfaceIds": ["surface-a", "surface-b"],
      "layerMaps": [
        {
          "surfaceId": "surface-a",
          "albedo": {
            "texture": {"index": 4, "texCoord": 0},
            "scale": [8.0, 8.0],
            "offset": [0.0, 0.0],
            "strength": 0.5,
            "blendMode": "MULTIPLY"
          },
          "normal": {
            "texture": {"index": 5, "texCoord": 0},
            "scale": [8.0, 8.0],
            "strength": 0.4,
            "blendMode": "RNM"
          },
          "roughness": {
            "texture": {"index": 6, "texCoord": 0},
            "scale": [8.0, 8.0],
            "strength": 0.35,
            "blendMode": "MULTIPLY"
          },
          "fade": {"startDistance": 30.0, "endDistance": 120.0}
        },
        {"surfaceId": "surface-b"}
      ]
    }
  }
}
```

`version` MUST be `"1.0.0"`. `surfaceIds` MUST contain the material's ordered,
unique `ADM_terrain_surface_v1.surfaceIds`. `layerMaps` MUST contain exactly
one entry for each ID in the same order. Each entry MUST contain its matching
`surfaceId` and MAY contain `albedo`, `normal`, `roughness`, and `fade`.
At least one map MUST be present across all entries.
Materials using this extension MUST list it in both `extensionsUsed` and
`extensionsRequired`.

Each map object MUST contain a glTF texture reference in `texture`. The
reference MAY contain `texCoord`, which defaults to 0; only UV sets 0 and 1 are
defined. `scale` defaults to `[1, 1]`, `offset` to `[0, 0]`, and `strength` to
1. Both scale components MUST be finite and have absolute values no greater
than 1e6; they MUST NOT both be zero. Offset components MUST be finite and have
absolute values no greater than 1e9. Strength MUST be finite and in `[0, 1]`.
The sampled coordinates are `uv * scale + offset`.

`blendMode` defaults to `MULTIPLY` for albedo and roughness. Those maps accept
`MULTIPLY` or `LERP`. Normal maps use `RNM` (reoriented normal mapping); other
normal blend modes are invalid. A map's color-space and channel requirements
are:

| Map | Source values | GPU encoding | Portable fallback |
|---|---|---|---|
| Albedo | Three-channel sRGB color; alpha is ignored | RGBA8 sRGB or BC7 sRGB | RGB or RGBA sRGB PNG |
| Normal | Linear tangent-space XY encoded as `[0, 1]` | BC5 UNORM | RGB linear PNG, with XY in R and G |
| Roughness | Linear scalar in the red channel | R8, R16, or BC4 UNORM | Grayscale or RGB linear PNG |

Textures MUST use linear minification and magnification filtering. Readers
MUST ensure a full mip chain is available, generating missing levels as needed.
They MUST select the level from coordinate derivatives and linearly interpolate
between adjacent levels. Generate albedo mips by averaging in linear space,
normal mips by averaging and renormalizing vectors, and roughness mips by
averaging the linear scalar. Normal-map samples MUST be reconstructed from XY
by clamping over-disk vectors to the unit circle and calculating non-negative Z.

## Evaluation

For each layer, sample its base material maps and apply its detail maps before
the renderer combines layers using Control Map or height-based weights. The
detail fade MUST NOT alter those weights. Each detail map uses only its own
selected UV set and `uv * scale + offset`; its coordinates and derivatives
MUST NOT inherit a base-map parallax offset or another map's projection.

When `fade` is absent, its factor is 1. When present, both distances are
required, finite, and satisfy `0 <= startDistance < endDistance <= 1e9`. Let
`d` be the distance from the shaded position in world space to the active
view camera. The fade factor is:

```text
t = clamp((d - startDistance) / (endDistance - startDistance), 0, 1)
fade = 1 - t*t*(3 - 2*t)
amount = strength * fade
```

Albedo detail samples are converted from sRGB to linear before blending. For
base albedo `B` and detail albedo `D`, component-wise `MULTIPLY` is
`B * (1 - amount + amount * D)`. `LERP` is
`B * (1 - amount) + D * amount`. A missing map or zero amount returns `B`.

For base roughness `b` and detail red-channel sample `r`, `MULTIPLY` is
`b * (1 - amount + amount * r)`. `LERP` is
`b * (1 - amount) + r * amount`. A missing map or zero amount returns `b`.

Normal samples use the existing `ADM_terrain_macro_normal_v1` BC5 reconstruction
rules. The detail normal's tangent-space XY components are scaled by `amount`
before reconstructing Z. Readers then combine the base normal `n` and detail
normal `r` with RNM:

```text
t = (n.x, n.y, n.z + 1)
u = (-r.x, -r.y, r.z)
result = normalize(t * dot(t, u) - u * t.z)
```

A missing map or zero amount returns the base normal. The base and detail
normal samples MUST use the same tangent frame. Detail maps are view-dependent
only through distance fade; they MUST NOT affect collision geometry, collider
materials, physical surface IDs, or physical-surface classification.

## Validation and conformance

Validators MUST reject an unsupported version, unknown fields, invalid
references, invalid UV sets, malformed or misordered layer IDs, out-of-range
values, incompatible texture formats, invalid fade ranges, and unsupported
blend modes. Renderers MUST preserve the layer weights and physical assignments
when the extension is enabled.

| Test ID | Requirement |
|---|---|
| `TDM-001` | Require extension declaration, exact version, four unique matching surface IDs, and one ordered entry per surface |
| `TDM-002` | Validate map references, UV sets, scale, offset, strength, and supported blend modes |
| `TDM-003` | Validate map role channels, color spaces, GPU formats, portable fallbacks, and linear samplers |
| `TDM-004` | Match fade endpoints and midpoint to the smoothstep reference |
| `TDM-005` | Match linear albedo and roughness blend modes, strengths, and neutral behavior |
| `TDM-006` | Match BC5 reconstruction and RNM vectors, including neutral and zero-strength cases |
| `TDM-007` | Verify detail fades do not modify Control Map weights or physical assignments |
