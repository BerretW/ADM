# ADM Material Displacement v1

This contract defines bounded geometric displacement from a material texture.
It is distinct from material height, height-based layer blending, parallax,
parallax occlusion mapping, and terrain elevation. Displacement changes render
geometry; it does not change collision geometry unless a separate authoring
step creates and exports a collider.

## Extension data

Add `ADM_material_displacement_v1` to a material's `extensions` object:

```json
{
  "extensions": {
    "ADM_material_displacement_v1": {
      "version": "1.0.0",
      "enabled": true,
      "displacementTexture": {"index": 2, "texCoord": 0},
      "channel": "R",
      "invert": false,
      "scaleMeters": 0.2,
      "referenceHeight": 0.5,
      "maxDisplacementMeters": 0.1,
      "direction": "GEOMETRIC_NORMAL",
      "geometryState": "BASE",
      "subdivisionLevel": 2,
      "lodPolicy": "RECOMPUTE_EACH_LOD"
    }
  }
}
```

The extension object MUST contain only the fields shown. `version` MUST be
`"1.0.0"`. `enabled` and `invert` MUST be booleans. `displacementTexture`
MUST contain a valid texture index and MAY contain `texCoord`, which defaults
to 0; only UV sets 0 and 1 are defined. `channel` MUST be `R`, `G`, `B`, or
`A`. The selected texture channel is interpreted as linear data.

`scaleMeters` MUST be finite and in `[0,1000]`. `referenceHeight` MUST be in
`[0,1]`. `maxDisplacementMeters` MUST be finite, non-negative, and no greater
than `scaleMeters`. `direction` MUST be `GEOMETRIC_NORMAL`: positive values
move along the base triangle's outward geometric normal, and negative values
move inward. `geometryState` MUST be `BASE` or `DISPLACEMENT_BAKED`. A baked
mesh MUST set `enabled` to false so a reader cannot apply the displacement a
second time.

`subdivisionLevel` MUST be an integer in `[0,8]`. Before displacement, split
each triangle uniformly into four triangles per level, interpolating position
and selected UV coordinates linearly. The resulting primitive MUST contain no
more than 1,000,000 triangles; readers MUST reject a primitive that exceeds
this budget rather than silently lowering the level. `lodPolicy` MUST be
`RECOMPUTE_EACH_LOD`.
`geometryState` applies to every primitive that uses the material. Duplicate
the material when some primitives are baked and others are not.

The extension MUST be listed in `extensionsUsed`. If `enabled` is true, it
MUST also be listed in `extensionsRequired`, because ignoring it changes
geometry. A reader that cannot implement enabled displacement MUST reject the
asset. A disabled or baked extension can be ignored without changing the
already-authored geometry.

## Evaluation

Read the selected channel as `h` in `[0,1]`. If `invert` is true, replace it
with `1 - h`. Compute the signed offset in meters:

```text
d = clamp((h - referenceHeight) * scaleMeters,
          -maxDisplacementMeters, maxDisplacementMeters)
```

For `enabled: false` or `geometryState: "DISPLACEMENT_BAKED"`, set `d` to zero.
Otherwise, offset each subdivided vertex along its base triangle's outward
geometric normal by `d`. A zero scale or zero maximum produces no geometric
change. Material-height and parallax parameters do not enter this equation.

## Geometry, bounds, and continuity

Readers MUST conservatively expand each primitive's axis-aligned bounds by
`maxDisplacementMeters` in every axis. After displacement, readers MUST
recompute geometric normals from the displaced triangles and regenerate
tangents from the displaced geometry and selected UV set when tangents are
required.

Readers MUST evaluate each LOD from its own base geometry using the same
texture, channel, inversion, scale, reference height, maximum, direction, and
subdivision level. They MUST NOT copy a deformed fine LOD onto a coarser LOD.
Adjacent tile boundaries MUST use matching boundary positions, UV coordinates,
texture samples, and subdivision points. If a reader cannot preserve those
conditions, it MUST reject enabled displacement rather than publish a seam or
silently switch to parallax.

Displacement MUST NOT modify collision meshes or physical-material
assignments. To make a matching collider, author and export it as a separate
geometry operation. A baked render mesh does not imply a baked or displaced
collider.

## Validation and conformance

Validators MUST reject invalid references, channels, ranges, direction,
geometry state, subdivision levels, LOD policy, declaration lists, and enabled
extensions that are not required. Readers MUST also enforce the generated
triangle budget and continuity requirements at runtime or export time.

| Test ID | Requirement |
|---|---|
| `AMD-001` | Match signed meter offsets, inversion, reference height, and zero displacement |
| `AMD-002` | Clamp positive and negative offsets to the maximum |
| `AMD-003` | Prevent displacement from being applied to baked geometry |
| `AMD-004` | Enforce conservative bounds and the generated triangle budget |
| `AMD-005` | Recompute LOD geometry and preserve matching shared tile boundaries |
| `AMD-006` | Rebuild normals and tangents from displaced geometry |
| `AMD-007` | Leave collision geometry and physical assignments unchanged |

Use the vectors in
`../fixtures/expectations/material_displacement_v1.json` for scalar reference
evaluation. Renderer and geometry conformance remain separate requirements.
