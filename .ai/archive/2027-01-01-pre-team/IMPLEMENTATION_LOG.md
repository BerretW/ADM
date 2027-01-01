# Implementation log

## 2026-12-02 — M6–M10 Completion (Blender Authoring, Studio Inspector, World Tile Layered Export, Material Lab Fixtures & Compatibility Matrix)
- **M6 (Blender Authoring):** Added registry-driven `material_system_preset`, `material_system_family`, and `material_system_add_feature` selectors in `adm_blender/blender/props.py`; 5 authoring operators (`adm.material_system_apply_preset`, `adm.material_system_init_family`, `adm.material_system_add_feature`, `adm.material_system_remove_feature`, `adm.material_system_clear`) in `adm_blender/blender/operators.py`; and `draw_material_system_authoring` UI panel with 6-state capability readout in `adm_blender/blender/ui.py`.
- **M7 (ADM Studio Inspector & Live Viewport):** Added `ADM_material_system_v1` inspection card (family, layers, features, bindings, 6-state capability badge) in `adm-studio/src/components/MaterialsAndRigInspector.tsx` and live `evalTime` water runtime resource updates in `adm-studio/src/components/AdmViewport3D.tsx`.
- **M8 (World Tile Shared Layered Integration):** Added `ExportSettings.export_material_system` in `appartus_world_tile/awt/adm_export.py` to emit validated `ADM_material_system_v1` `adm.family.layered_surface` payloads with `COLOR_1` bindings while preserving identical colliders and `ADM_physical_surfaces_v1`; verified by `test_material_system_layered_export_validates_and_preserves_colliders`.
- **M9 & M10 (Material Lab & Compatibility Matrix):** Created `adm-standard/tools/build_material_lab_and_matrix.py` generating 7 deterministic reference `.adm` fixtures (`adm-standard/fixtures/materials/lab_*.adm`) and `adm-standard/materials/compatibility_matrix.json`, cross-validated by both Python (`test_material_system.py`) and ADM Studio (`materialSystem.test.ts`).

## 2026-12-02 — M3–M5 Completion (Shared Modules, Specialized Families, Conformance Lab, Budgets, Consumer Report)
- Unified Blender material-system preview (`adm_blender/blender/shader_preview.py`)
  with `_apply_material_system_shared_features` across all 7 families, adding
  `detail_maps`, `macro_color`, `macro_normal`, `uv_transform`, `triplanar_projection`,
  `anti_tiling`, `stochastic_sampling`, `dirt`, `edge_wear`, `weathering`,
  `surface_overlay`, `tint_palette`, `material_displacement`, `material_distance_lod`,
  and `fiber_direction` rotation/texture support.
- Upgraded Blender M4 specialized families: `SOLID` volumetric absorption
  (`ShaderNodeVolumeAbsorption`), Organic `ShaderNodeBsdfTranslucent` foliage
  backlighting + `thickness_texture`, Fiber direction rotation, Water multi-scale
  animated procedural wave normals + depth volume absorption + foam + bounded
  displacement, and Interactive Surface `LIT`/`UNLIT` + `enabled` state.
- Upgraded ADM Studio (`adm-studio/src/adm/pbrMaterial.ts`) with custom GLSL
  hooks for Organic subsurface wrap + foliage backlighting, Fiber IBL sheen +
  direction rotation, dedicated Water shader + `WaterRuntimeResources` interface,
  `InteractiveSurfaceProvider` for isolated multi-display dynamic runtime textures,
  Standard PBR `detail_maps`/`dirt`/`weathering`/`uv_transform`/`alpha_modes`/vertex
  bindings, and M5 multi-instance override isolation.
- Added 6-state capability reporting (`FULLY_IMPLEMENTED`, `REFERENCE_ONLY`,
  `PREVIEW_APPROXIMATION`, `RUNTIME_RESOURCE_UNAVAILABLE`, `UNSUPPORTED_CAPABILITY`,
  `UNVERIFIED_TARGET_PLATFORM`) in both `adm_blender/core/material_system.py` and
  `adm-studio/src/adm/materialSystem.ts`.
- Added Blender Cycles lit-render conformance lab (`tools/run_material_conformance_lab.py`)
  emitting 14 labeled PNGs in `dist/render-evidence/` and `dist/render-conformance-report.json`
  (9/9 lit-render assertions PASS).
- Extended `tools/measure_material_resource_budget.py` with hardware/API probing
  (RTX 4070 / Vulkan 1.4.363), timed reference evaluations, and formal 8-layer
  rejection (`supportedLayerLimit = 4`).
- Authored external consumer integration guide at `adm-standard/MATERIAL_CONSUMER_INTEGRATION.md`.

## 2026-12-02 — Standard PBR wetness binding
- Added Blender Cycles preview handling for the registered `WETNESS`
  `COLOR_0`/`COLOR_1` vertex binding. The binding now darkens preview albedo
  and blends roughness toward a wet roughness floor. The implementation is
  explicitly diagnosed as a preview approximation rather than normative
  surface wetting transport.
- Added a Cycles socket regression to `test_shader_preview.py`; focused
  Blender execution passes, including the `COLOR_1.R = 1` roughness endpoint.
- The post-change check-only matrix and normal 1.24.56 release build pass.

## 2026-12-01 — M3-M4 additional module implementation
- Added Blender material-system preview support for anisotropy, metallic flakes,
  thin transmission, subsurface approximation, water depth/foam/wave/flow
  fields, and interactive runtime fallback diagnostics.
- Added ADM Studio shared-PBR support for anisotropy, thin transmission,
  subsurface roughness approximation, metallic-flake variation, water depth and
  foam values, and runtime-surface identifiers.
- Blender shader-preview and ADM Studio renderer suites pass for the new
  approximation sockets and PBR factory endpoints. Normative volumetric,
  thickness-aware, scene-depth, geometric-wave, and area-light/IBL behavior
  remain explicitly outside the verified conformance claim.

## 2026-12-01 — M3 Standard PBR vertex bindings and resource report
- Blender Standard PBR previews now accept registered vertex bindings and apply
  clearcoat, emission, tint, normal-strength, and effect-mask inputs to
  available Principled BSDF sockets. Unsupported semantics remain explicit
  diagnostics instead of rejecting the preview.
- A Blender 5.2.3 Cycles socket regression verifies
  `EFFECT_MASK(clearcoat/factor)` with `COLOR_1.R = 0.25`; a clearcoat factor
  of `0.7` produces coat weight `0.175`.
- Added a deterministic local resource-budget reporter for 1/2/4/8-layer
  workloads. It reports 512 × 512 RGBA reference slots and memory estimates,
  while retaining 8-layer as rejected and unsupported by target measurements.

## 2026-11-30 — Mission intake
- Recorded starting commit `4828a6f22b8ef62da1baa38a21d177caf265e793` on
  `main`; the intake worktree was clean.
- Copied the previous six active `.ai` records to
  `.ai/archive/material-system-redesign-20261130/` and verified each copy with
  SHA-256.
- Copied the user's mission text to `.ai/MISSION.md` and verified the source
  and destination hashes match.
- `.\build.bat -CheckOnly` passed 43 steps with 2,361 passed cases, 0 failures,
  and 10 skips. It skipped packaging; the add-on version remains 1.24.48.
- World Tile baseline: `python -m pytest tests -q` passed 266 tests in 244.05
  s, with five existing PyVista future warnings and an ignored deallocator
  traceback during interpreter shutdown.
- ADM Studio baseline passed lint, 35 unit tests, 5 renderer tests, 15
  interoperability tests, and production build. Vite reported existing
  configuration and large-chunk warnings.
- Audited the first pass of shader registries, Blender material import/export
  and previews, Studio shader resolution, World Tile material rendering,
  reference math, and the Blender edge-wear render harness.
- World Tile baseline completed successfully: 266 tests passed in 244.05 s;
  five existing PyVista future warnings and an ignored interpreter-shutdown
  deallocator traceback were emitted.
- Verified that `build_shader_registry.py` derives the checked-in JSON from
  `adm_blender/core/constants.py`; Studio maintains a TypeScript mirror whose
  header/UI still reports 43 profiles instead of the current 48.
- No implementation files were changed. Do not treat this intake as completion
  of M0 or the full mission.

## 2026-11-30 — Baseline and version inventory
- Updated the active test and state records with the completed baseline
  outcomes; no package version bump or release archive was created.
- Added the exact 48-profile version inventory from
  `adm-standard/shaders/registry.json` to `FEATURE_MATRIX.md`.
- Recorded the Core 20 `COLOR_1` version distinction and the layered-height
  profile versions as preservation requirements; M0 source audit remains open.
- Corrected ADM Studio's stale 43-profile registry header and made the
  validation-panel profile and ID counts derive from its mirror; the existing
  registry test asserts the mirror contains 48 profiles.
- Verified the matrix's 48 exact profile/version pairs against the generated
  JSON registry; ADM Studio lint, 35 unit tests, and production build passed
  after the text correction.
- Compared ADM Studio's exported TypeScript registry with the generated JSON;
  all 48 `(shader ID, version)` pairs match exactly.
- Compared every non-description parameter field. Names, types, defaults,
  bounds, animation flags, and enum values match; 61 parameter descriptions
  differ. Studio's `kind` is local metadata. Corrected two core contract
  fragments and extended the parity test to check profile/version, contracts,
  and machine fields. Reworded the TypeScript header so it no longer claims a
  1:1 port.
- Verified the parity changes with ADM Studio `npm test` (35 passed),
  `npm run lint`, `npm run build`, and `git diff --check`; all passed. Vite
  emitted its existing config-loader and large-chunk warnings.
- Inspected Studio's shader-kind map, fragment branches, parameter upload, and
  validator diagnostics. Recorded missing Glass/Water/Fur viewport effects
  and ignored Fabric/Scales parameters as M0 findings; no renderer behavior
  was changed.
- Closed the M0 inventory gate: the profile, extension, renderer, math,
  animation, vertex-color, fixture, and reference-asset evidence is recorded in
  `FEATURE_MATRIX.md`, with open behavior marked as an evidence gap. No profile
  is approved for removal. M1 architecture decisions remain pending.

## 2026-11-30 — Canonical material registry foundation
- Added the initial canonical material registry and schemas for registry
  definitions and the `ADM_material_system_v1` payload. The registry defines
  seven families, 33 feature modules, 21 built-in presets, and retains all 48
  legacy shader profiles. Layered Surface supports 1/2/4 layers; 8 layers
  remain unproven.
- Added deterministic Python and TypeScript generators. Blender and Studio
  shader-profile consumers now read generated transition data, and the legacy
  shader JSON is generated from the canonical source. CI and the root build
  check generated-file freshness.
- Added schema, semantic, preset, dependency, fallback, and stable layer-ID
  validation. Payload tests pass for 1/2/4 layers and reject 3/8-layer
  configurations.
- ADM Studio passed lint, 35 unit tests, 5 renderer tests, 15 interoperability
  tests, and production build. Registry and shader registry checks passed.
- The first `.\build.bat -CheckOnly` run exposed an invalid Blender-node
  reference in `test_material_slots.py`. The test now saves the node name
  before removing it. The complete check matrix then passed 45 steps with
  2,361 passed cases, 0 failures, and 10 skips under Blender 5.2.3; see
  `TESTS.md`.
- Numeric target budgets and runtime family/module rendering remain open. No
  package version bump or release archive was created.

## 2026-11-30 — M3–M5 reference and resolver work
- Added Standard PBR factor/alpha coverage evaluation and expanded focused
  reference behavior for Transmission, Organic, Fiber, Water, and Interactive
  Surface. These calculations are not renderer implementations.
- Added material preset resolution for all built-in registry presets and
  user-defined preset objects. Resolved payloads omit preset identity and
  apply stable-address authored values, animation values, and instance
  overrides in the documented precedence order.
- Added typed animation sampling and explicit vertex-binding evaluation,
  including zero defaults for missing attributes, normalized layer weights,
  and first-stable-layer zero-sum fallback.
- Tightened the material JSON schema to accept only supported 1/2/4-layer
  configurations. Eight layers remain unproven and unmeasured.
- Focused Python tests passed (48); registry/schema validation passed (7
  families, 33 modules, 21 presets, 48 transition profiles); `git diff --check`
  passed.
- The full `.\build.bat` release matrix passed and produced
  `dist/adm_tools-1.24.51.zip`. Full renderer, authoring, animation
  interchange, and target-budget requirements remain open; see `TESTS.md`.

## Blender Layered Surface preview increment
- `materials.refresh_shader_preview` now routes `ADM_material_system_v1`
  payloads to the material-system preview builder. The builder composes
  factor-only Layered Surface base color, alpha, metallic, roughness, and
  emission from normalized vertex weights and reports unsupported effects.
- Fixed zero-sum normalization so the first stable layer receives exactly
  weight one. Single-layer constants are routed through graph nodes so they
  replace links cloned from the portable PBR fallback.
- Blender 5.2.3 Cycles socket-bake tests pass for 1, 2, and 4 layers,
  including one-hot weights, normalized blending, zero-weight fallback, and
  weighted alpha. Texture sampling, non-vertex weights, specialized-family
  rendering, animation interchange, Studio rendering, and final lighting
  parity remain open. The new preview is limited to CORE materials; existing
  non-CORE previews take precedence, preserving the terrain Control Map,
  Macro Color/Normal, and material-height test paths.
- `.\build.bat` passed all 46 configured steps with 7 expected external-fixture
  skips and produced `dist/adm_tools-1.24.52.zip`.

## Blender Layered Surface texture integration
- Imported material-system texture parameters now have Blender records keyed
  by stable parameter path. Each record keeps its image, registry color-space
  role, original sampler JSON, and UV index without changing the source
  payload. Imported images are copied before applying their color-space role.
- The Layered Surface preview samples base-color, metallic, roughness, and
  emissive textures, applies their factors, and reports unavailable images,
  sampler limitations, and unsupported normal/occlusion/height maps.
- Export remaps each parameter's texture index from its recorded image and
  sampler, preserves the UV index, and reports missing images explicitly.
  Import preview warnings now reflect the active preview diagnostic instead of
  claiming every material-system payload falls back to portable PBR.
- Blender 5.2.3 Cycles socket bakes pass for base-color and roughness texture
  sensitivity; later checks also verify metallic and emissive textures. The
  material import/export test passes texture mapping, sampler/color-role/UV
  preservation, and `.blend` save/reload re-export.
  Material-system unit tests pass (17). See `TESTS.md` and
  `RENDER_EVIDENCE.md`.

## Blender specialized-family preview increment
- Added diagnosed Principled BSDF approximations for Transmission, Organic,
  Fiber, and Water, and an UNLIT emission path for Interactive Surface. Fixed
  Fiber preview mapping to Blender 5.2's `Anisotropic` input.
- Blender 5.2.3 Cycles socket-sensitivity checks pass for selected family
  parameters. Interactive Surface checks static color and brightness-scaled
  emission and reports when runtime display content is unavailable.
- The test does not establish final lit-render conformance. Full family
  effects, Studio rendering, material-system animation interchange, authoring
  UI, and other open M3–M5 requirements remain incomplete; see `TESTS.md` and
  `RENDER_EVIDENCE.md`.

## Blender Standard PBR alpha-mode preview
- The material-system Standard PBR preview now applies the registered
  `adm.feature.alpha_modes` feature. OPAQUE forces alpha to one, MASK applies
  the inclusive cutoff, and BLEND preserves the fallback alpha while selecting
  Blender's blended surface method. Other features continue to be diagnosed
  as omitted.
- Blender 5.2.3 Cycles socket bakes pass for OPAQUE, MASK at and below its
  cutoff, and BLEND. MASK uses a `1e-6` comparison tolerance for float socket
  rounding. The test does not establish final scene compositing; see `TESTS.md`
  and `RENDER_EVIDENCE.md`.

## 2026-12-01 — Layer-weight source modes
- Defined the `vertex_masks` weight texture, strength, override mask,
  normalization, and zero-sum behavior in the canonical registry and
  `ADM_material_system_v1` contract. The specification now defines channel
  ordering and all six texture/vertex source formulas.
- Added a Python reference evaluator for 1/2/4-layer weights and applied the
  same formulas in Blender's Layered Surface graph. Cycles socket bakes verify
  every mode, `CLAMP` and `NORMALIZE_SUM`, and first-layer and unweighted
  zero-sum behavior.
- Verified that linear `weight_texture` records import, remap on export, and
  survive `.blend` save/reload. At this point, ADM Studio still flagged the
  material-system extension as unsupported by its viewport; later increments
  added partial Layered Surface rendering while retaining the overall warning.
- Focused Python tests pass (50); Blender shader-preview and material import /
  export round-trip tests pass; ADM Studio typecheck, 44 unit tests, and five
  WebGL renderer tests pass. `.\build.bat -CheckOnly` passes 45 steps with
  zero failures and seven expected external-fixture skips. No version bump or
  release package was made because M3–M5 remain open.

## ADM Studio Layered Surface viewport increment
- Added a material-system Layered Surface path to the existing four-layer
  viewport shader. It reads stable layer IDs and `COLOR_0`/`COLOR_1` weight
  bindings, handles 1/2/4 active layers, applies both normalization policies,
  both zero-sum policies, and all six weight modes. It also wires per-layer UV
  scales, normal strength, and supported atlas texture inputs into the shader;
  pixel tests confirm sRGB base-color sampling and TEXCOORD_1 selection, while
  other map channels, UV scale, normal response, and parallax remain unverified.
- Added diagnostics for unavailable weight textures, unsupported UV sets,
  unrendered binding semantics, unrendered material features, and per-layer
  blend softness. Studio still marks `ADM_material_system_v1` unsupported
  overall; the renderer implements only this Layered Surface subset.
- Added WebGL pixel-readback coverage for four active layers, mixed
  `COLOR_0`/`COLOR_1` weight sources, factor composition, one sRGB per-layer
  base-color texture, TEXCOORD_1 selection, height-blended weights, all six
  weight modes, missing-texture fallback, normalization policies, and zero-sum
  behavior.
- `adm-studio`: `npm run lint` and `npm test` pass; `npm run test:renderer`
  passes six tests, including the new material-system pixel test. The complete
  `.\build.bat -CheckOnly` matrix has not been rerun after this increment.
- These outputs verify factor and weight evaluation, not lit-BSDF equivalence.
  Full Standard PBR and family conformance, unsupported modules, animation
  interchange, authoring controls, terrain/collision regressions, resource
  budgets, and 8-layer support remain open.

## 2026-12-01 — Stable-address material-system animation slice
- Defined `materialSystemParameter` ADM_ANIM targets with exact family/version
  identity, stable `layerId` or feature `instanceId`, and explicit feature
  identity/version. Documented sampler dimensions, missing-target behavior,
  extension declarations, and STEP encoding for animatable Boolean/enum
  values.
- Added family transmission and Layered Surface roughness as numeric
  animatable registry parameters; declared Transmission mode as an enum with
  explicit STEP interpolation. Updated the registry schema so discrete
  animation requires STEP metadata.
- Extended the Python ADM_ANIM validator and material-binding checks to reject
  unknown parameters, missing material/layer/feature targets, and exact
  version mismatches. Added hidden Blender keyable values and integrated
  material-system channels into existing animation import/export paths.
- Blender import/export preserves PBR and shader channels unchanged; new
  channels validate against their exact target registry and are encoded in
  the required material-system extension.
- Validation rejects feature/family mismatches, and the Blender exporter
  rejects mixed constant/interpolated segments that one ADM_ANIM sampler
  cannot represent. It ignores the unused interpolation value on each curve's
  final key.
- Focused validation, material-system, registry, Blender round-trip and
  `.blend` save/reload, plus existing PBR/shader animation workflow tests pass.
  No package or version change was made.
- Remaining: dynamic Blender authoring controls, `.blend` save/reload coverage,
  material preview/playback, ADM Studio playback, complete material renderer
  conformance, terrain/physical-surface regressions, and target resource
  budgets.

## 2026-12-01 — Standard PBR emission and sheen
- Blender's Standard PBR preview now composes the emission factor with an
  optional sRGB texture, forces Principled emission strength to one, maps sheen
  strength and tint, and surfaces preview diagnostics that were previously
  cleared. Tests cover sRGB decoding, missing emission textures, sheen socket
  values and controlled Cycles output for grazing-angle sheen and clearcoat
  highlight sensitivity, and stable-address emission playback without
  authored-payload mutation.
- ADM Studio's shared Standard PBR factory now supports material-system
  emission factors/textures and sheen through `MeshPhysicalMaterial`. WebGL
  regressions verify animated emission output and direct-lit grazing sheen.
- Focused Blender 5.2.3 shader-preview tests pass, including the Cycles sheen
  and clearcoat renders. ADM Studio lint, 48 unit
  tests, 16 renderer tests, 15 interoperability tests, and production build
  pass. The full check-only matrix passes 46 steps and 2,514 cases, with zero
  failures and 10 expected skips. Version 1.24.52 is unchanged; no release
  package was produced. The Blender preview test was rerun after adding the
  Cycles clearcoat render and passed; the full matrix report predates that
  additional assertion.
- Remaining: additional Standard PBR modules and vertex bindings, complete
  layered and specialized-family rendering conformance, supported-target
  resource budgets, and 8-layer measurements.
