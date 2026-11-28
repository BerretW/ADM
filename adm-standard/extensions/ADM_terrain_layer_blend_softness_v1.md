# `ADM_terrain_layer_blend_softness_v1`

Version 1.0.0 defines independent softness controls for the four final layer
weights in the `adm.terrain.four_layer@2.2.0` profile. It does not change any
earlier profile or the height-blending algorithm.

## Extension data

Add `ADM_terrain_layer_blend_softness_v1` to a material's `extensions` object:

```json
{
  "extensions": {
    "ADM_terrain_layer_blend_softness_v1": {
      "version": "1.0.0",
      "surfaceIds": ["soil", "grass", "stone", "snow"],
      "softnesses": [0.0, 0.25, 0.5, 1.0]
    }
  }
}
```

The material MUST list this extension in both `extensionsUsed` and
`extensionsRequired`. The material MUST use one of the registered profiles
listed above and contain exactly four unique stable IDs in
`ADM_terrain_surface_v1.surfaceIds`. `surfaceIds` MUST exactly match that
ordered list. `softnesses` MUST contain exactly four finite values in `[0, 1]`,
one for each corresponding surface ID. Unknown fields and versions are
invalid.

## Evaluation

Evaluate the profile's existing Control Map and height-blend algorithms
unchanged. Normalize their final output weights `w_i`, then calculate:

```text
alpha_i = 1 / (1 + softness_i)
score_i = alpha_i * ln(w_i)    when w_i > 0
score_i = -infinity            when w_i = 0
q_i = exp(score_i - max(score))
final_i = q_i / sum(q)
```

The all-zero input fallback remains the profile's existing first-layer
fallback. If no extension is present, preserve the profile's original weights.
Softness `0` leaves a layer's contribution linear; softness `1` uses its
square root before normalization. Zero weights remain exactly zero, and a
one-hot input remains one-hot. Implementations MUST evaluate positive weights
with a max-subtracted log-sum-exp or an equivalent stable method.

Normalize input weights with a stable method, such as scaling by the maximum
weight before summation. This avoids overflow when finite inputs have a large
magnitude. Reject negative or non-finite weights.

Apply the final weights to the profile's material channels only after existing
height blending. This extension MUST NOT change Control Map sampling or
authored inputs, the height-blending algorithm, collision geometry, collider
materials, stable surface IDs, or physical-surface classification. It is a
visual transition control only.

## Validation and conformance

Validators MUST reject this extension outside the registered
`adm.terrain.four_layer@2.2.0` profile; reject missing, duplicate, reordered,
or mismatched surface IDs;
reject a softness array with any size other than four; and reject non-finite or
out-of-range values. A reader that does not implement the complete contract
MUST reject the extension when it is required.

| Test ID | Requirement |
|---|---|
| `TLBS-001` | Require the extension declarations, version, registered profile, and four ordered stable IDs |
| `TLBS-002` | Reject malformed softness arrays, non-finite values, and values outside `[0,1]` |
| `TLBS-003` | Match independent vectors for zero, partial, and full softness |
| `TLBS-004` | Preserve zero weights, one-hot weights, normalized totals, and permutation invariance |
| `TLBS-005` | Apply softness after height blending without changing the height-blend algorithm |
| `TLBS-006` | Verify Control Map inputs and physical assignments remain unchanged |
| `TLBS-007` | Keep finite outputs for very small and very large finite weights |
