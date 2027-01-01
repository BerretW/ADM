# ADM architecture and ownership

ADM defines reusable model assets and standalone animation libraries, not gameplay logic.
Normative contract sources are `adm-standard/spec/chapters/`, `extensions/`, `profiles/`,
`schemas/`, `materials/`, `shaders/` and reference fixtures. The assembled `ADM-1.0-SPEC.md`
is generated for reading and stable references. Proposals are non-normative until accepted.
The Python `adm_core/` implementation is reusable and does not import Blender, Studio or World Tile.
`adm-standard/tools/container.py` remains an independent binary reader, not a wrapper around adm_core.

| Area | Authority | Consumers |
|---|---|---|
| Binary and math | chapters 02–05, 13, schemas, fixtures | adm_core, independent readers |
| Geometry and model | chapters 06–07, 09–12, 22–24, 29 | Blender, Studio, World Tile, engines |
| Animation and IK | chapters 13–21, skeleton profiles | Blender, Studio, engines |
| Materials and textures | chapter 08 parts, extensions, material/shader registry | all renderers and exporters |
| Conformance | chapters 25, 30, fixtures and reference tools | every implementation |
| Governance | chapters 01, 28, 31, docs/governance | maintainers |

## Product separation

- `BerretW/ADM`: standard, reference Python SDK, canonical fixtures and interoperability harness.
- `BerretW/ADM-Blender`: Blender-specific import/export, UI, integration tests; package bundles a pinned SDK.
- `BerretW/ADM-Studio`: independent TypeScript reader, viewer/editor and renderer, own tests.
- `BerretW/ADM-WorldTile`: terrain generation/authoring, uses the pinned Python SDK, not Blender.
- `BerretW/ADM-GoDot`: existing independent Godot integration; `ADM-RAGE-Converter` remains separate.

Product sources are transferred into their own repositories. The archive branch preserves the migration snapshot and old asset directories. Pinned external evidence is recorded in docs/governance/product-revisions.json.
The dependency direction is contract → reference SDK / independent implementations → applications.
The standard must not require a consumer repository to define normative fields. Cross-reader tests may
exercise products explicitly; tests are evidence, not a source of policy.
