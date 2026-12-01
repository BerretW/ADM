# ADM 1.0 – Development / Experimental

**Status:** Open standard, development edition. ADM 1.0 defines normative rules for the current
revision, but is not yet a stable release.

This kit contains the normative specification for the **native, chunk-streamable** game-model
format `.adm` and independent animation-library format `.adm_anim`. ADM is implementation- and
engine-independent. Models are **asset descriptions**, not game entities. Historical pre-1.0
development files may be incompatible and are not automatically migrated.

The file header identifies the current binary format as `1.0`; extension contracts, shader
contracts and the Blender add-on have independent versions. See [§28](ADM-1.0-SPEC.md#28-version-policy-extension-registry-and-governance)
for when to change each version. The historic shader hash snapshot records its 2026-11-15
publication state; CI now checks current changes against Git and requires a linked development
record instead of freezing published entries.

## Contents

- `ADM-1.0-SPEC.md`: current normative specification, including the exact 64-byte header, 80-byte chunk directory entries, chunk-addressed bufferViews, safety rules, model data, animation libraries, morphs, two-bone IK, shaders, PBR fallback, and GPU source/resource rules.
- `fixtures/valid/`: binary reference examples and their readable JSON manifests, including the
  two-display `interactive_terminal.adm`.
- `fixtures/invalid/`: intentionally corrupted/invalid container and interactive-surface files.
- `fixtures/semantic_invalid/`: container-valid shader-mask assets that violate the required
  vertex-control extension, strength bounds or normalized channel range.
- `fixtures/expectations/shader_masks_v2.json`: independent `COLOR_1` vectors and channel maps for
  the 20 versioned shader profiles.
- `fixtures/expectations/interactive_terminal.expected.json`: explicit surface, hit-test and runtime
  color/alpha reference values.
- `tools/container.py`: standalone Python standard-library-only writer, container checker and minimal seek/range reader.
- `tools/build_fixtures.py`: regenerates fixtures from checked-in manifests and verified chunk payloads.
- `tools/build_interactive_fixture.py --check`: rebuilds the interactive fixture from explicit source
  geometry and image data and compares its bytes.
- `tools/test_interactive_surfaces.py`: independent fixture and numerical UV/color/alpha checks.
- `tools/test_independent_conformance.py`: bounded-input, strict-JSON and cross-reader checks for
  published fixtures; it does not certify full semantic conformance.
- `tools/test_shader_vertex_masks.py`: independent numerical vectors and v2 profile-channel checks;
  it does not import Blender's implementation.
- `materials/registry.json`: canonical material families, feature modules, presets, and compatibility
  shader-profile data.
- `tools/build_material_registry.py`: generates the Blender and Studio material registries.
- `tools/test_material_registry.py`: validates material registry schemas, references, and payloads.
- `tools/test_terrain_layer_porosity.py`: ordered per-layer descriptive metadata vectors.
- `tools/test_parallax_self_shadow.py`: bounded POM/light-ray visibility vectors.
- `tools/test_material_displacement.py`: signed meter offsets, conservative
  bounds, and bounded subdivision-count vectors.
- `tools/test_material_distance_lod.py`: distance-band selection and smooth
  transition vectors.
- `shaders/freeze-2026-11-15.json`: historical hash record of the shader publication on 2026-11-15.
- `shaders/revisions.json` and `tools/check_shader_registry_changes.py`: records intentional
  contract edits; CI detects changed but unrecorded profiles and contracts.
- `fixtures/reference-catalog.json`: machine-readable coverage, existing reference assets, and
  missing fixture data and expectations for eight test categories.
- `tools/run_tests.py`: reproducible tests for the supplied files.
- `TEST-RESULTS.md`: executed tests and known gaps.
- `MATERIAL_FEATURE_COMPATIBILITY.md`: contract, reference, authoring, renderer,
  and collision-classification status for advanced terrain material features.
- `CHANGELOG.md`: development and publication history.

## Run tests

```bash
python3 tools/run_tests.py
python3 tools/test_profiles.py
python3 tools/test_independent_conformance.py
python3 tools/test_shader_vertex_masks.py
python3 tools/test_material_registry.py
python3 tools/test_shader_registry.py
python3 tools/check_shader_registry_changes.py
python3 tools/test_reference_catalog.py
python3 tools/test_terrain_control_maps.py
python3 tools/test_terrain_macro_color.py
python3 tools/test_terrain_macro_normal.py
python3 tools/test_terrain_detail_maps.py
python3 tools/test_terrain_layer_normal_strength.py
python3 tools/test_terrain_layer_blend_softness.py
python3 tools/test_terrain_layer_porosity.py
python3 tools/test_parallax_self_shadow.py
python3 tools/container.py fixtures/valid/triangle.adm
```

`tools/run_tests.py` uses Python 3.9+ standard library. It is the container-kit test only; it does not test renderer equivalence, full animation evaluation, complete semantic/IK conformance, ARKit52 or full Blender round-trip. Additional reference toolkit tests are recorded in `TEST-RESULTS.md`.

## Update the material registry

From the repository root, update `materials/registry.json` as the canonical source for material
families, modules, presets, legacy shader profiles, and color-texture roles. The generators write
the Blender and Studio registries and the compatibility shader registry.

Before you begin, install Python 3.11 or later and the schema-test dependency:

```bash
python -m pip install -r adm-standard/requirements-test.txt
```

To regenerate and validate the registries, run:

```bash
python adm-standard/tools/build_material_registry.py
python adm-standard/tools/build_shader_registry.py
python adm-standard/tools/test_material_registry.py
python adm-standard/tools/test_shader_registry.py
```

To verify that generated files match the source without rewriting them, run:

```bash
python adm-standard/tools/build_material_registry.py --check
python adm-standard/tools/build_shader_registry.py --check
```

CI performs these checks and both registry test suites.

## What's next

See [the material system extension](extensions/ADM_material_system_v1.md) for the serialized
material payload contract.

## Versioning policy

The current edition is **ADM 1.0 – Development / Experimental**. Requirements are normative for
this revision, but may change incompatibly before a stable release. The project does not promise
support for historical development files or automatic migration.

The standard edition, file-format header, each extension, each shader contract, and the Blender
add-on use separate version identifiers. Raise a version only when it communicates an actual
compatibility boundary; do not retain obsolete implementations only to support an earlier
development asset. See [the version policy](ADM-1.0-SPEC.md#28-version-policy-extension-registry-and-governance).

## Major design decisions

- A file starts with an indexable, noncompressed JSON manifest and a directory of independently accessible chunks.
- Small viewers can implement basic PBR and skip optional shader technology.
- Every advanced material contains explicitly serialized portable PBR fallback fields.
- Compatible GPU image sources and mip chains are preserved by default. Texture arrays are not
  part of the ADM wire format; a renderer may use them internally without changing source data,
  sampler behavior, material capacity, or physical classification.
- The machine-readable shader registry preserves Core 20 `1.0.0` profiles, adds 20 compatible
  `2.0.0` `COLOR_1` profiles, the interactive surface and a two-layer surface profile. Blender previews
  the registered mask operations; skin, fur and fabric remain approximations. Interactive surfaces
  preview their authored static PBR fallback; custom shaders report PBR fallback. See `SPEC_GAPS.md`.
- `AMA0` animation libraries store searchable clip descriptions and may animate bones, morph targets, expressions and numeric shader/PBR fields.
- Humanoid bone roles follow VRM 1.0; ADM-REF-NORM-1 and the ADM-IK-1 two-bone solver are now specified, but independent conformance work remains.
- Vehicle/weapon roles are defined in the **normative annexes** `profiles/vehicle.car.v1.md` and `profiles/weapon.firearm.v1.md`. Independent profile certification is a separate activity. No gameplay behavior is encoded.
- The quadruped profile proposal is kept under `proposals/` and is **outside ADM 1.0**; it is not present in the normative skeleton registry.

## Conformance status

The repository's fixtures and validators cover a growing subset of §25/§30. An independent
implementation (`adm-studio` in TypeScript) reports outcomes for 32 fixtures via
`tools/verify_conformance_report.py` and checks 19 Control Map and Macro Color
weight, color, and coordinate vectors against its CPU math. Those report checks
do not verify GPU rendering or filtering. Full visual/renderer golden-image parity, the
complete numerical conformance corpus, renderer/IK interoperability evidence, and production stress
tests remain incomplete. See [`SPEC_GAPS.md`](SPEC_GAPS.md) and the
[reference-test catalog](fixtures/reference-catalog.json) for implemented checks, partial
coverage, untested behavior and required fixture data. The expected values are engine-independent;
the catalog adds no engine-specific ADM metadata.

The specification governs the data format; engine scheduling, gameplay behavior, renderer backend and network replication stay outside its scope.

## Vehicle and firearm profile annexes

- `profiles/vehicle.car.v1.md` — normative role, axle, wheel, steering and hinge contracts.
- `profiles/weapon.firearm.v1.md` — receiver, muzzle, modular accessory mounts and visual component animation.
- `fixtures/profiles/*.adm` — structural/metadata example assets, including a renderable mesh that
  samples all five `COLOR_1` mask levels; mechanical examples may contain no renderable mesh.
- `fixtures/profiles/*.adm_anim` — mechanical component animation examples with real F32 samples.
- `tools/test_profiles.py` — structural validation and numerical smoke checks (not a full reference renderer/evaluator).

Run `python3 tools/test_profiles.py` alongside the existing `python3 tools/run_tests.py`.

## Skeleton profile registry and sockets

- `profiles/skeleton-profiles.json`: current ADM 1.0 registry of the normative humanoid profile and exact-only generic profile.
- `profiles/humanoid.vrm1.md`: VRM 1.0 humanoid. Role data, ADM-REF-NORM-1 corrections and reference-pose rules are normative. Tests `HUM-001..006`.
- `extensions/ADM_humanoid_sockets_v1.md`: normative equipment socket names, role ancestry,
  model-space frames and `mount.root` composition for `ADM-HUMANOID-SOCKETS-1`.
- `extensions/ADM_joint_display_v1.md`: normative joint display frames and bone endpoints for
  exact cross-tool skeleton editing under `ADM-JOINT-DISPLAY-1`.
- `extensions/ADM_animation_timing_v1.md`: normative project and per-clip frame-rate and clip-range
  metadata for exact authoring-timeline round trips under `ADM-ANIMATION-TIMING-1`.
- `extensions/ADM_terrain_surface_v1.md`: stable terrain-surface IDs mapped to local material-layer
  slots without changing rendering behavior.
- `extensions/ADM_terrain_control_map_v1.md`: versioned four-layer Control Map sampling, channel
  identity, weight combination, coordinate mapping and seam requirements.
- `extensions/ADM_terrain_macro_color_v1.md`: versioned terrain macro color projection, sRGB
  decoding, blend equations, per-layer influence, and physical-classification boundary.
- `extensions/ADM_terrain_macro_normal_v1.md`: BC5 terrain normal overlays, local/shared
  projection, deterministic tangent frames, RNM blending, and collision independence.
- `extensions/ADM_terrain_anti_tiling_v1.md`: deterministic cell hashes, four-tap blending,
  per-sample derivatives, tangent-normal transforms, and physical independence. World Tile,
  Blender, and ADM Studio support authoring/export/import and validation; Blender Cycles preview
  remains limited by the absence of an exact unsigned 32-bit XOR/shift node path.
- `extensions/ADM_terrain_stochastic_sampling_v1.md`: deterministic translation-only cell samples,
  smooth four-tap blending, per-tap derivatives, normalized tangent normals, and physical
  independence. World Tile, Blender, and ADM Studio support authoring/export/import and
  validation; Blender Cycles preview remains limited by the absence of an exact unsigned 32-bit
  hash path.
- `extensions/ADM_terrain_triplanar_v1.md`: terrain-wide object-space projections, signed
  right-handed frames, normal transforms, and physical independence. World Tile, Blender, and ADM
  Studio support authoring/export/import, preview, and validation.
- `extensions/ADM_physical_surface_types_v1.md`: descriptive physical type, subtype and tag metadata
  added to existing physical materials without changing their physics coefficients.
- `extensions/ADM_physical_surfaces_v1.md`: collider defaults, stable per-triangle assignments and
  reference lookup precedence.
- `../adm_blender/core/physical_surface_registry.json`: versioned built-in physical types, subtypes,
  tags and unknown-type fallback used by the Blender validator and authoring tools.
- `fixtures/expectations/humanoid_sockets.expected.json`: exact registry-to-socket-name expectation used
  by the reference tests.
- `proposals/animal.quadruped.v1.md` and `proposals/skeleton-profile-proposals.json`: non-normative animal profile proposals, outside ADM 1.0.
- `SPEC_GAPS.md`: current decisions, excluded proposals and implementation/certification limitations.

These tests are executed by the reference Blender toolkit (`adm_blender/tests/test_skeleton_profiles.py`, `test_skeleton_blender.py`). They are not independent certification.

## Shader registry

- `shaders/registry.json` contains the Core 20, interactive and two-layer shader profiles and typed schemas.
- `shaders/adm.surface.two_layer.v1.md` defines the grayscale-mask two-layer PBR profile.
- `shaders/ADM_shader_vertex_masks_v2.md` defines the `COLOR_1` contracts for profile 2.0.0.
- `shaders/ADM_shader_vertex_masks_v2_1.md` defines PBR metallic-roughness 2.1.0 edge wear and dirt.
- `shaders/ADM_layered_height_profiles_v1.md` defines the advanced layered AO, height,
  height-blend, parallax, and POM contracts and their exact sampling algorithms.
- `shaders/*.v1.md` contains a contract annex for each non-core profile; §8 retains the existing core and layered semantics.
- `tools/build_shader_registry.py --check` detects drift between Blender's normative parameter tables and the generated registry.
- `tools/test_shader_registry.py` validates IDs, parameter defaults and annex presence. `adm_blender/tests/test_shader_math.py` checks independent scalar/vector reference values.
- Blender round-trip tests preserve the registered identities and schemas. The interactive shader uses
  static fallback preview rather than runtime rendering. This is not independent renderer conformance;
  see `SPEC_GAPS.md`.

## Terrain material techniques

These techniques operate at different stages and are not interchangeable:

- **Surface Noise** is a World Tile authoring operation that varies generated
  surface weights in world space. It is not a runtime ADM shader requirement.
- **`COLOR_1` blending** stores layer weights in vertex channels. A primitive's
  material identifies the surface assigned to each channel.
- **Control Maps** provide a linear texture source for four-layer weights before
  per-layer projection and height blending. The normative contract and its
  independent vectors are recorded in `extensions/ADM_terrain_control_map_v1.md`
  and `fixtures/expectations/terrain_control_maps_v1.json`.
- **Macro Color** overlays terrain albedo through shared world-space or local UV coordinates, with
  per-layer influence and explicit `MULTIPLY`, `TINT`, and `LERP` equations. Its independent
  vectors are recorded in `fixtures/expectations/terrain_macro_color_v1.json`; contract and
  reference math do not imply renderer support.
- **Macro Normal** composes BC5 tangent-space overlays with layer normals through deterministic
  local-UV or shared-world tangent frames and RNM. Its independent vectors are recorded in
  `fixtures/expectations/terrain_macro_normal_v1.json`; contract and reference math do not imply
  renderer support.
- **Stochastic sampling** translates texture coordinates to deterministic cell offsets and blends
  four taps before the existing per-layer effects. Its contract and independent vectors are
  recorded in `extensions/ADM_terrain_stochastic_sampling_v1.md` and
  `fixtures/expectations/terrain_stochastic_sampling_v1.json`; contract and reference math do not
  imply renderer support.
- **Height Based Blending** adjusts the base layer weights using the sampled
  height of each active layer. It does not move terrain vertices.
- **Parallax** offsets material texture coordinates according to the view direction
  and sampled height. **POM** traces multiple height samples to estimate an
  intersection and may cost more than a single parallax sample.
- **Geometric terrain heightmap** changes terrain vertex positions and silhouettes;
  it is separate from the material height textures used by blending and parallax.

For exact inputs, algorithms, bounds, and fallback rules, see the
[layered material contracts](shaders/ADM_layered_height_profiles_v1.md).
