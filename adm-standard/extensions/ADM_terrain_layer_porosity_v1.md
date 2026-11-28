# `ADM_terrain_layer_porosity_v1`

Version 1.0.0 records a descriptive porosity value for each local layer in a
registered four-layer terrain shader. It does not define a rendering effect,
moisture response, or physical collision behavior.

## Extension data

Add `ADM_terrain_layer_porosity_v1` to a material's `extensions` object:

```json
{
  "extensions": {
    "ADM_terrain_layer_porosity_v1": {
      "version": "1.0.0",
      "surfaceIds": ["soil", "grass", "stone", "snow"],
      "porosities": [0.35, 0.6, 0.1, 0.2]
    }
  }
}
```

List the extension in `extensionsUsed`. Do not list it in
`extensionsRequired`: a reader can render the material without this descriptive
metadata. The extension MUST appear on a material that uses a registered
four-layer terrain shader profile and contains `ADM_terrain_surface_v1`.

`surfaceIds` MUST contain one to four unique, non-empty stable IDs and MUST
exactly match the ordered `ADM_terrain_surface_v1.surfaceIds` list.
`porosities` MUST contain one finite value in `[0, 1]` for each corresponding
surface ID. Each value is the dimensionless fraction of the material's bulk
volume represented by voids. The value does not imply that pores are connected
or fluid-accessible.

The object MUST contain only `version`, `surfaceIds`, and `porosities`.
Unknown fields and versions are invalid.

## Behavior

This extension supplies metadata only. It MUST NOT change shader output,
Control Map sampling, authored layer weights, friction, restitution, collider
materials, collision geometry, or physical-surface classification. A reader
that supports the extension preserves the ordered IDs and values when it
imports and exports the material.

The extension does not define how moisture affects a material. An engine or
preview application may provide an external moisture value, but any material
response requires a separate versioned contract that defines the input and
effect. This extension does not simulate rain, weather, or a water cycle.

## Validation and conformance

| Test ID | Requirement |
|---|---|
| `TLP-001` | Require the extension declaration, version, terrain profile, and matching ordered stable IDs |
| `TLP-002` | Reject empty, duplicate, reordered, or mismatched surface IDs |
| `TLP-003` | Reject value arrays whose length differs from the surface ID array |
| `TLP-004` | Reject non-finite values and values outside `[0, 1]` |
| `TLP-005` | Do not require this metadata-only extension for rendering |
| `TLP-006` | Preserve metadata without changing shader output or physical assignments |
