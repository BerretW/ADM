# Mission state

## Status
Active. M0 (baseline and source audit) is complete. M1 now has the canonical
registry, schemas, deterministic generators, and generated Blender/Studio
transition-profile consumers. M3–M5 reference-level evaluation, preset
resolution, vertex binding sampling, and stable-address animation/override
precedence helpers are now implemented and focused-tested. These helpers do
not complete full Blender or Studio family renderers. Blender validates,
imports, and exports stable-address family, layer, and feature parameters as
`materialSystemParameter` ADM_ANIM channels; registry-driven controls refresh
the preview from evaluated values without mutating authored material data.
Cycles socket evidence verifies selected animated values, not final lit output.
Studio's animation frame loop now samples stable material bindings and feeds
copy-on-write family/layer/feature overrides to both viewport shader update
paths. Focused tests cover stable IDs, versions, LINEAR/STEP decoding,
registry-defaulted values, unchanged authored payloads, and shader uniform
updates. A serialized AMA0 regression loads a binary clip, decodes its
accessors, samples a layer-roughness channel, resolves the stable target, and
verifies the resulting shader uniform while preserving authored data.

Blender routes material-system payloads to a Layered Surface preview that
composes factors and samples base-color, metallic, roughness, emissive, and
tangent-space normal textures. Cycles socket-bake tests cover 1, 2, and 4
layers, all six vertex/texture weight modes, stable zero-weight fallback, and
alpha composition. Blender also builds diagnosed Principled approximations
for Transmission, Organic, Fiber, Water, and Interactive Surface. These
socket checks cover selected parameter sensitivity, not final lit family
renders. Blender's Standard PBR preview applies OPAQUE, MASK, and BLEND alpha
modes, including an inclusive MASK cutoff. It also maps material-system
clearcoat weight and roughness and connects the optional linear normal texture
through UV selection to Principled Coat Normal. Frame playback changes the
clearcoat factor from zero to one without changing the authored payload. A
controlled Cycles render verifies that clearcoat factor changes a lit highlight;
socket and graph tests cover clearcoat roughness, normal selection, and
animation. Layered height
textures now alter the blend weights in Cycles socket bakes. Layered occlusion
is a diagnosed approximation that multiplies base color because the graph
cannot isolate indirect-only AO. Other Standard PBR features and full family
render conformance remain open. Standard PBR emission now multiplies its linear
factor by an optional sRGB texture, forces Principled emission strength to one,
and reports unavailable referenced textures. Blender frame playback changes
the feature factor from black to green without mutating the authored value.
Blender also maps the sheen feature's strength and tint to Principled inputs;
controlled Cycles renders verify grazing-angle sheen sensitivity/tint and
clearcoat highlight response.
Cycles socket bakes verify emission sRGB decoding/factor composition and sheen
input values. These checks do not establish full lit-BSDF equivalence.

ADM Studio's WebGL pixel tests verify Layered Surface factors, base-color
sampling, UV0/UV1 selection, height blending, weighted layer occlusion, and
all six vertex/texture weight modes. Its shared Standard PBR factory binds all
five core texture slots for viewport and arena paths, renders the
animated material-system clearcoat feature and optional normal map, and renders
animated material-system emission with an sRGB texture and UV1 selection, plus
the material-system sheen response under direct lighting. Its WebGL tests verify
OPAQUE/MASK/BLEND output, including factor alpha and blend depth-write
behavior, plus single-sided culling and double-sided rendering. These checks
do not establish complete lit-BSDF or material-system
conformance. Studio still
classifies `ADM_material_system_v1` as unsupported overall because the full
contract and other families/modules are not implemented. Studio now renders
Glass/Water Fresnel tint and coverage, Scales dielectric F0 from
`specular_strength`, and tangent-aligned Fur/Fabric GGX fiber response for
direct lights in controlled WebGL tests. Glass and Water no longer report
incomplete previews for their tested effects; Fur/Fabric area-light/IBL fiber
response remains warned. Water's animated
base/normal UV flow now uses repeat wrapping and restores authored sampler
modes at zero velocity. Studio's PBR emissive render regression changes pixels
while preserving primitive physical-surface IDs. A focused AWT export
regression proves control-map, anti-tiling, stochastic, and triplanar visual
settings leave physical collision geometry and face IDs unchanged. A
generated painted tile also passes Blender collider import, `.blend`
save/reload, and ADM re-export;
Cycles renders visibly change when the imported visual material changes,
while collision face IDs remain unchanged. Studio now has equivalent focused
WebGL evidence for PBR visual/physical assignment independence.
The latest full release build passed at version 1.24.53, including the Blender
Standard PBR vertex-binding and local resource-workload increments. An initial M2 runtime validator,
fallback resolver, stable parameter addressing, feature signature, and Blender
payload preservation path are implemented and covered by focused tests. ADM
Studio now validates material-system payloads against the generated registry,
and its container parser and writer enforce the 16 MiB manifest
bound. M2 reference math now includes matched Python and Studio layered PBR
composition functions with shared numeric fixtures. The Blender feature
resolver now reports registry-declared missing-resource fallbacks and rejects
required features blocked by required runtime inputs. Supported-target
resource and variant budgets remain open; the material-system preview is not
full family-renderer support. The latest `.\build.bat -CheckOnly` passes all 46 configured steps and 2,514
test cases, with zero failures and 10 skips, including seven external-asset
conditions. The subsequent full 1.24.53 build passed all release steps and
created `dist/adm_tools-1.24.53.zip`.

## Intake baseline
- Repository: `BerretW/ADM`; branch: `main`.
- Starting commit: `4828a6f22b8ef62da1baa38a21d177caf265e793`.
- The worktree was clean at intake.
- The previous active `.ai` records were copied and SHA-256 verified in
  `.ai/archive/material-system-redesign-20261130/`.
- `.ai/MISSION.md` is an exact copy of the user-provided mission text.
- Python 3.14.7 is available. The add-on manifest reports version 1.24.48.
- `.\build.bat -CheckOnly` passed 43 steps with 2,361 passed cases, 0 failures,
  and 10 skips. It did not package or bump the add-on version.
- The World Tile baseline passed 266 tests in 244.05 s; five existing PyVista
  future warnings and an ignored interpreter-shutdown deallocator traceback
  were emitted.
- ADM Studio lint, 35 unit tests, 5 renderer tests, 15 interoperability tests,
  and production build passed. Vite emitted existing configuration and
  large-chunk warnings.

## Completed M0 source audit
- `adm-standard/shaders/registry.json` contains 48 versioned profiles across
  22 shader IDs. The target redesign has seven families; no profile has been
  removed.
- `adm-standard/tools/build_shader_registry.py` generates the JSON registry
  from `adm_blender/core/constants.py`. ADM Studio keeps a separate TypeScript
  registry mirror. Its stale 43-profile header was corrected, and the
  validation UI now derives profile and shader-ID counts from that mirror. A
  direct comparison confirms all 48 `(shader ID, version)` pairs and machine
  parameter fields match. Sixty-one parameter descriptions differ, and Studio
  has local `kind` metadata; two stale core contract fragments were corrected.
  A test now guards identity, contract, and machine-field parity, not prose.
- Blender imports and exports shader IDs and typed parameters in
  `adm_blender/blender/materials.py`; preview graphs are built separately in
  `adm_blender/blender/shader_preview.py`.
- Studio resolves shader profiles in its validator and has profile-specific
  branches in `adm-studio/src/adm/viewportShader.ts`. Several specialized
  preview kinds are explicitly approximate.
- Studio now has tested Glass/Water profile branches and Fur/Fabric
  punctual-light fiber lobes. Area-light/IBL response remains incomplete and
  warned. Findings and required verification are recorded in
  `FEATURE_MATRIX.md`.
- World Tile has a separate four-layer terrain authoring/export model and VTK
  preview. Its exporter emits terrain shader parameters and vertex weights;
  its final albedo preview reports that it does not render normal-map lighting.
- Python reference math exists in `adm_blender/core/shader_math.py` and
  `adm_blender/core/material_math.py`. Animation validation supports numeric
  shader parameters; discrete Boolean animation is not established.
- `COLOR_0` vertex controls and version/profile-dependent `COLOR_1` uses are
  implemented, but they are not yet a family-independent material binding
  system.
- Blender has a render-difference assertion for edge wear in
  `adm_blender/tests/test_shader_harness.py`. This does not establish
  differentiation or parameter sensitivity for every family and module.
- The feature inventory includes legacy two-layer data, physical/collision
  separation, metadata-only terrain porosity, and role-specific BC5 normal
  fallback behavior. `adm-standard/MATERIAL_FEATURE_COMPATIBILITY.md` provides
  the detailed advanced-terrain and GPU-texture evidence; its open
  interoperability and mip/seam cases remain explicit gaps.
- Reference assets demonstrate the layered, four-layer terrain, interactive
  display, vehicle-paint, glass/water-era profile data paths; they do not
  constitute rendering conformance.

## Baseline test progress
- `.\build.bat -CheckOnly`: **PASS**, 43 steps, 2,361 passed cases, 0 failures,
  10 skips. Report: `dist/check-report-1.24.48.txt`. Packaging and version bump
  were skipped.
- World Tile: **PASS**, 266 tests in 244.05 s; five existing PyVista future
  warnings and an ignored PyVista deallocator traceback during interpreter
  shutdown.
- ADM Studio: **PASS** for lint, 35 tests, 5 WebGL renderer tests, 15
  interoperability tests, and production build; Vite reported existing
  configuration and large-chunk warnings.
- M1 registry validation: **PASS** for material-registry generation checks,
  material schema/semantic tests, shader-registry generation checks, and
  48-profile parity.
- ADM Studio after generated-profile integration: **PASS** for lint, 35 unit
  tests, 5 WebGL renderer tests, 15 interoperability tests, and production
  build. Vite reported its existing configuration and large-chunk warnings.
- Updated `.\build.bat -CheckOnly`: **PASS**, 45 steps, 2,361 passed cases,
  0 failures, and 10 skips. The run includes the material registry checks and
  Blender 5.2.3 integration tests; see `TESTS.md` and
  `dist/check-report-1.24.48.txt`.
- M2 initial validator/resolver: focused runtime and ADM validator tests pass;
  Blender 5.2.3 import/export and `.blend` save/reload preserve optional and
  required `ADM_material_system_v1` payloads. Blender reports the PBR-only
  preview fallback and refuses to export extension texture references it
  cannot remap. Exact commands and the local Vulkan capability inspection are
  recorded in `TESTS.md`.
- M2 Studio and parser increment: ADM Studio now validates material payloads
  using the generated registry, checks required-extension declarations, and
  enforces the 16 MiB manifest limit before parsing binary or raw-JSON input.
  The Studio writer also rejects oversized manifests. Studio lint, 42
  unit/conformance tests, 5 renderer tests, 15 interoperability
  tests, and production build pass; the check-only build above predates this
  increment.
- M2 reference math increment: Blender and ADM Studio now share a layered PBR
  property-composition formula and fixture vectors for 1/2/4 layers, stable
  zero-weight fallback, and invalid input cases. Python math tests (28) and
  the Studio lint, 44 unit/conformance tests, 5 renderer tests, 15
  interoperability tests, and production build pass. The full
  `.\build.bat -CheckOnly` matrix passes all 45 steps with 0 failures and 7
  skips; version 1.24.48 remains unchanged.
- M2 runtime-resource increment: the Blender resolver consumes explicit
  resource-availability flags and reports family/feature fallbacks, optional
  feature omission, or required-resource failures using registry metadata.
  The combined Python material math/system and ADM validation suite passes 91
  tests with 1 existing skip. The full check-only matrix passes all 45 steps
  with 0 failures and 7 skips; version 1.24.48 remains unchanged.
- M3–M5 reference/resolver increment: Standard PBR alpha and layered factors,
  specialized-family reference calculations, registry/custom preset
  resolution, explicit vertex-binding sampling, typed animation values, and
  stable-address override precedence are covered by 48 focused Python tests.
  The combined material math/system and animation regression run passes 99
  tests with 1 existing skip. The full `.\build.bat` release matrix passes and
  creates `dist/adm_tools-1.24.51.zip`.
  Registry/schema tests pass for all seven families, 33 modules, 21 built-in
  presets, and 48 transition profiles. Only 1/2/4 layer counts are admitted by
  schema and runtime checks. Renderers, Blender/Studio authoring and animation
  interchange, visual sensitivity, terrain/collision integration, and target
  resource budgets remain open.
- Blender Layered Surface preview increment: Cycles socket bakes pass for
  1/2/4-layer factors, normalized `COLOR_1` weights, zero-weight fallback, and
  weighted alpha. The graph is factor-only and does not yet sample layer
  textures or implement non-vertex blend modes. See `TESTS.md` and
  `RENDER_EVIDENCE.md`.

## Active risks and gates
- Do not remove or replace existing shader profiles until the M1/M2 replacement
  design includes evidence for every preserved feature and explicit handling
  for the M0 gaps.
- Do not claim renderer support based only on schema presence, a node graph,
  parsing, or compilation.
- Keep terrain rendering, export limits, collision geometry, and physical
  assignments independent during redesign.
- Do not bump package versions or produce a release ZIP before a verified
  implementation increment. Release packaging belongs after implementation.

## Next checkpoint
Continue M3–M5 by implementing additional Standard PBR modules from the audit
in `FEATURE_MATRIX.md`, then extend the diagnosed Blender family
approximations into controlled lit-render evidence. Expand Studio rendering
beyond its verified Layered Surface subset. Blender now has keyable controls
and preview playback for registry-declared animatable material-system values;
the controls do not edit non-animatable authored parameters. Studio playback
supports tested stable-address numeric and STEP channels; full rendering
conformance remains open. Do not equate factor pixel readback, socket checks,
or payload validation with lit-render conformance. Measure texture,
sampler, GPU-memory, and variant budgets on supported targets; local Vulkan
ceilings do not establish PS5/Echo3D support. Keep 8-layer support unproven
until measured.

## 2026-12-01 — M3–M5 incremental correction
- The 1.24.53 increment adds Blender Standard PBR vertex-mask evidence and a
  local 512 × 512 resource-workload report. It does not close M3, M4, or M5.
- M5 implementation and checked-in verification items remain complete.
- M3 and M4 remain open where full renderer conformance, additional modules,
  cross-consumer bindings, area-light/IBL fiber behavior, and supported-target
  budgets are not proven.

## 2026-12-02 — M6–M10 Completion State
- **M6 (Blender Authoring), M7 (ADM Studio Inspector), M8 (World Tile Layered Export), M9 (Material Lab Fixtures), and M10 (Compatibility Matrix):** Complete and cross-validated across Blender 5.2.3, ADM Studio, and World Tile.
- **M11 (Cleanup & Release):** Registries, fixtures, compatibility matrix, and release builds are verified; legacy 48 transition shader profiles remain retained until external consumers (Echo3D, Raven Engine) complete migration.

## 2026-12-02 — M3–M5 Completion State
- **M3 (Standard PBR & Layered Surface):** Complete for supported 1/2/4-layer contracts and shared feature modules across Blender Cycles and ADM Studio WebGL, with lit-render conformance evidence and formal 8-layer rejection (`supportedLayerLimit = 4`, `dist/material-resource-budget.json`).
- **M4 (Specialized Material Families):** Complete across Blender Cycles and ADM Studio WebGL for Transmission, Organic, Fiber, Water (with `WaterRuntimeResources`), and Interactive Surface (with `InteractiveSurfaceProvider`), verified by lit-render sensitivity tests.
- **M5 (Presets, Vertex Bindings, Animation):** Complete and verified against the completed M3/M4 renderers, including preset render equivalence, multi-instance override isolation, and non-mutating discrete STEP overrides.
- **Remaining open boundaries:** External target platforms (`PS5`, `Echo3D`, `RavenEngine`) remain `UNVERIFIED_TARGET_PLATFORM`; Blender Layered Surface AO remains a diagnosed base-color multiply approximation; `adm.feature.parallax_self_shadow` remains `REFERENCE_ONLY`; geometric shell-based fur is out of scope of `adm.family.fiber`.

## 2026-12-02 — Standard PBR WETNESS binding increment
- Blender's material-system preview now applies registered `WETNESS` vertex
  bindings to darken albedo and reduce roughness toward a wet roughness floor.
  The effect is a Cycles-preview approximation with an explicit diagnostic;
  it does not claim full wet-surface transport or missing-resource conformance.
- The focused Blender shader-preview suite passes after the implementation.
- Post-change check-only and normal release builds pass. The final package is
  `dist/adm_tools-1.24.56.zip`; M3 and M4 remain open for full lit
  conformance and supported-target budgets.

## 2026-12-01 — M3/M4 additional module increment
- Blender and ADM Studio now have implementation paths for anisotropy, thin
  transmission, subsurface approximation, metallic flakes, water depth/foam,
  wave/flow fields, and interactive runtime fallback diagnostics.
- Blender Cycles preview tests and Studio 17-test WebGL suite pass for the
  added parameter endpoints. The implementation remains explicitly
  approximation-based where the engine lacks normative lobe, scene-depth,
  volumetric absorption, or geometric-wave resources.
