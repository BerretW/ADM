# ADM Material Distance LOD v1

This contract declares preferred material-feature sets at recommended camera
distances. Material Distance LOD is independent of geometric LOD. It does not
change mesh topology, texture data, or collision geometry.

## Extension data

Add `ADM_material_distance_lod_v1` to a material's `extensions` object:

```json
{
  "extensions": {
    "ADM_material_distance_lod_v1": {
      "version": "1.0.0",
      "bands": [
        {
          "startMeters": 0.0,
          "endMeters": 30.0,
          "transitionMeters": 5.0,
          "preferredFeatures": [
            "POM",
            "SELF_SHADOW",
            "DETAIL_MAPS",
            "MACRO_COLOR"
          ]
        },
        {
          "startMeters": 30.0,
          "endMeters": 120.0,
          "transitionMeters": 20.0,
          "preferredFeatures": ["DETAIL_MAPS", "MACRO_COLOR"]
        },
        {
          "startMeters": 120.0,
          "endMeters": 1000.0,
          "transitionMeters": 0.0,
          "preferredFeatures": ["MACRO_COLOR"]
        }
      ]
    }
  }
}
```

`version` MUST be `"1.0.0"`. `bands` MUST contain 2 to 8 entries, ordered by
increasing distance. Each band MUST contain `startMeters`, `endMeters`,
`transitionMeters`, and `preferredFeatures`. Distances MUST be finite and
satisfy `0 <= startMeters < endMeters <= 1e9`. The first band MUST start at
zero, and each band's end MUST equal the next band's start. A transition MUST
be finite, non-negative, and no wider than its band. The last band's transition
MUST be zero.

`preferredFeatures` is an ordered list, with the highest priority first. Each
entry MUST be a unique registered feature ID:
`HEIGHT_BLEND`, `NORMAL_MAPS`, `PARALLAX`, `POM`, `SELF_SHADOW`,
`DETAIL_MAPS`, `MACRO_COLOR`, `MACRO_NORMAL`, `ANTI_TILING`, or `TRIPLANAR`.
Extension-backed preferences MUST refer to data present on the material.
`PARALLAX` requires a material-height mode of `PARALLAX` or
`PARALLAX_OCCLUSION`; `POM` requires `PARALLAX_OCCLUSION`.

The extension is advisory. Add it to `extensionsUsed`, but do not add it to
`extensionsRequired`. A reader may ignore these preferences or apply its own
quality policy. Feature sets that differ across adjacent bands MUST have a
positive transition width. A transition width of zero is valid when adjacent
bands have the same feature set.

## Evaluation

Measure `d` in meters from the shaded position to the active view camera.
Select the band containing `d`; distances beyond the final end use the last
band. A zero-width transition switches at the shared boundary.

For a positive transition width `w` on a band ending at `e`, blend that band
into the next over `[e - w, e]`:

```text
t = clamp((d - (e - w)) / w, 0, 1)
alpha = t * t * (3 - 2 * t)
bandWeight[current] = 1 - alpha
bandWeight[next] = alpha
```

If a renderer honors the preferences, it MUST blend the final linear-light
shading results from both feature sets using these weights. For layered
materials, blend corresponding layer weights with the same band weights and
renormalize them; surface IDs MUST remain in the same order in every band.
Normalize blended normals. The distance extension MUST NOT alter collision
geometry, collider materials, physical surface IDs, or physical
classification. A reader that ignores the advisory extension keeps the
ordinary material result.

The extension defines recommendations, not universal distance thresholds or a
mandatory quality policy. An engine may choose a lower-cost feature set when
its runtime budget requires it.

## Validation and conformance

Validators MUST reject invalid versions, malformed or non-contiguous bands,
non-finite or out-of-range distances, invalid transitions, duplicate or
unknown feature IDs, unavailable extension-backed features, and declarations
that list this advisory extension in `extensionsRequired`.

| Test ID | Requirement |
|---|---|
| `MDL-001` | Validate ordered, contiguous distance bands and bounded transitions |
| `MDL-002` | Match independent band-selection and smooth-transition vectors |
| `MDL-003` | Reject duplicate, unknown, or unavailable feature preferences |
| `MDL-004` | Keep the extension advisory and independent of geometric LOD |
| `MDL-005` | Preserve physical assignments while rendered feature preferences change |

Use the vectors in
`../fixtures/expectations/material_distance_lod_v1.json` for band weights.
Renderer crossfades and physical-independence tests remain separate
requirements.
