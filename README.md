# ADM — Apparatus Drawable Model & Animation

Open, implementation-independent **ADM 1.0 – Development / Experimental** asset format for model
assets (`.adm`) and independent animation libraries (`.adm_anim`). Backward compatibility is not
required during experimental development. Passing the bundled tests is not certification.

## Start here

- [Normative specification](adm-standard/ADM-1.0-SPEC.md) — generated human-readable publication.
- [Editable specification chapters](adm-standard/spec/) — canonical sources, with materials split by subsection.
- [Standard kit, schemas, registries, profiles and conformance fixtures](adm-standard/README.md).
- [Reference Python SDK](adm_core/) — independent of Blender and usable by any application.
- [Architecture](ARCHITECTURE.md), [Contributing](CONTRIBUTING.md), [AI contributor rules](AGENTS.md).

## Products

| Project | Responsibility |
| --- | --- |
| [ADM-Blender](https://github.com/BerretW/ADM-Blender) | Blender add-on and import/export integration tests |
| [ADM-Studio](https://github.com/BerretW/ADM-Studio) | Independent TypeScript reader, visual editor and renderer |
| [ADM-WorldTile](https://github.com/BerretW/ADM-WorldTile) | Terrain generation and ADM terrain exporter |
| [ADM-GoDot](https://github.com/BerretW/ADM-GoDot) | Godot importer |

Each product owns its source and releases; pins an immutable contract/SDK commit; and adopts contract
changes through its own issue and PR. Do not copy product source back into this repository.
The [pre-split archive](https://github.com/BerretW/ADM/tree/archive/pre-product-split-2027-01-01)
preserves the complete migration snapshot and historical demonstration assets. Git history is not rewritten.

## SDK and validation

```sh
python -m pip install .
python -m adm_core.validate model.adm
python -m pip install numpy -r adm-standard/requirements-test.txt
python -m unittest discover -s tests/core -v
python adm-standard/tools/run_tests.py
python adm-standard/tools/build_spec.py --check
python adm-standard/tools/build_material_registry.py --check
```

When editing contract text, run `python adm-standard/tools/build_spec.py`. When updating the material
registry, regenerate its Python binding and shader registry; TypeScript consumers explicitly generate
against their pinned standard using `--typescript-output <path>`. See the standard kit for tests.

## Licenses

Code: [MIT](LICENSE). Normative standard-kit documentation and reference fixtures:
[CC0-1.0](adm-standard/LICENSE). User-authored/external assets retain their own licenses.
