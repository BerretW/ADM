# `ADM_terrain_layer_normal_strength_v1`

Version 1.0.0 defines per-layer tangent-normal strength for registered
four-layer terrain materials. It adds no shader parameters and does not change
the behavior of any frozen shader profile when the extension is absent.

## Extension data

Add `ADM_terrain_layer_normal_strength_v1` to a material's `extensions` object:

```json
{
  "extensions": {
    "ADM_terrain_layer_normal_strength_v1": {
      "version": "1.0.0",
      "surfaceIds": ["soil", "grass", "stone", "snow"],
      "normalStrengths": [1.0, 0.65, 0.8, 0.5]
    }
  }
}
```

The material MUST list this extension in both `extensionsUsed` and
`extensionsRequired`. The material MUST use a registered four-layer terrain
shader profile and contain exactly four unique stable IDs in
`ADM_terrain_surface_v1.surfaceIds`. `surfaceIds` MUST exactly match that
ordered list. `normalStrengths` MUST contain exactly four finite values in
`[0, 1]`, one for each corresponding surface ID. Unknown fields and versions
are invalid.

## Evaluation

The strength applies only to the base tangent-space normal map for its layer.
Decode and normalize that map as the shader profile specifies, then transform
its tangent normal `n = (x, y, z)` using the layer strength `s`:

```text
q = (s*x, s*y, z)
n' = normalize(q)
```

If `q` has zero length, use `(0, 0, 1)`. A missing normal map also contributes
`(0, 0, 1)` regardless of strength. Strength `1` preserves the decoded normal;
strength `0` removes its tangent-space X and Y components.

Apply this transform before detail-normal composition, Macro Normal overlays,
and the shader profile's weighted layer-normal blend. The extension MUST NOT
change Control Map weights, albedo, roughness, collision geometry, collider
materials, stable surface IDs, or physical-surface classification. The
strength is a visual material parameter, not a physical-surface property.
For triplanar projection and anti-tiling, apply the transform independently to
each decoded, normalized projection or tap normal before transforming its
tangent frame and blending the projections or taps. For ordinary UV sampling,
apply it to the decoded tangent normal before any normal composition.

## Validation and conformance

Validators MUST reject this extension outside registered four-layer terrain
profiles; reject missing, duplicate, reordered, or mismatched surface IDs;
reject a strength array with any size other than four; and reject non-finite or
out-of-range strengths. A reader that does not implement the complete contract
MUST reject the extension when it is required.

| Test ID | Requirement |
|---|---|
| `TLNS-001` | Require the extension declarations, version, registered profile, and four ordered stable IDs |
| `TLNS-002` | Reject malformed strength arrays, non-finite values, and values outside `[0,1]` |
| `TLNS-003` | Match independent vectors for XY scaling, normalization, zero strength, and missing maps |
| `TLNS-004` | Apply each strength before weighted blending and preserve normalized output |
| `TLNS-005` | Verify layer weights and physical assignments remain unchanged |
