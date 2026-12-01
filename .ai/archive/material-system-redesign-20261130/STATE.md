# Mission state

## Current status
Mission intake and the first P0 palette remediation are complete. The user-
provided request is preserved verbatim in `MISSION.md`; the broader mission
remains in progress.

## Baseline
- Intake HEAD: `1f5c7638bd014bbe7d24e347d5600fdcdedffe46`
  (`Document controlled mission closeout`), branch `main`.
- Worktree was clean before this mission started.
- During intake, the user/environment committed the archived prior records and
  new mission setup as `b39da3da5d766c081f8dc84873fe25a7b0685e35`; do not amend
  that commit. The active branch now points to this commit.
- The user-provided external audit baseline is
  `cd3c9b9d1bfe1e0a0d7f8a1718a899f0371b0969`.
- `git diff --stat cd3c9b9..HEAD` showed only mission-closeout documentation
  changes; implementation files at intake match the cited audit baseline.
- Previous `.ai` mission records were copied to `.ai/archive/1f5c763/` before
  starting this mission. The archival copies must remain unchanged.
- Previous local report records Blender Tools 1.24.45 and World Tile 0.7.17.
  Treat these as historical evidence, not proof of this mission's completion.

## Current milestone
M1 and M3 are complete. M2 and M4–M14 remain in progress. Global terrain
surface identity is separate from local material slots through persistent World Tile surface IDs
and optional `ADM_terrain_surface_v1` mappings. Strict and approximate palette
policies include bounded conflict details and repair suggestions. The M2
architecture is confirmed: retain the existing four-slot profile and
face-mask reduction, use Control Maps to reduce dependence on vertex density
within those slots, and keep physical boundaries separate. M2 remains open
pending full layered-shader comparisons and broader verification. The exporter now
reconciles coincident tile/LOD vertex palettes and fingerprints shared seam
inputs. Its Control Map boundary is now recorded: texture weights remove
dependence on vertex density, but retain four local layer slots and do not
claim exact five-plus-surface representation.
M3 now has an additive,
machine-readable physical type/subtype/tag registry and Blender authoring,
validation, fallback lookup, and import/export/save-reload support. Existing
collider defaults, per-triangle references, friction and restitution retain
their meanings. Validator, query, and Blender round-trip tests pass. World Tile
now generates an optional independent terrain collision mesh with a measured
height-error bound, hard per-tile triangle cap, shared-edge refinement, and ADM
MESH-collider export. Its physical-material library supports stable
surface-to-physical links and automatic classification from dominant authored
collision weights; manual physical paint overrides those links. AWTP v12,
preset v6, manifest v5, selective export invalidation, and Blender save/reload
coverage are verified. Physical-boundary refinement now classifies face
assignments from authored weights and centroid paint, applies a deterministic
RTIN split-edge target, and respects the per-tile triangle cap and RTIN depth;
v11 projects load with the default edge target. The 3D viewer can display
collision geometry separately, colour physical assignments, report counts and
measured error, and show surface/material identity under the cursor. The
current released plugin package is 1.24.46; its build evidence is recorded
below.
M4 has begun with the BC5 core-PBR fallback decision implemented as
`ADM_texture_role_fallback_v1@1.0.0`. The validator, independent reconstruction
vectors, Blender DDS/KTX2 export/import round trips, external-image validation,
and `.blend` save/reload pass while preserving the original BC5 payload.
Independent-reader rendering is still unverified; GPU resource preservation,
resource packing, array tradeoffs, and explicit preview-budget behavior are
specified and covered by focused Blender/World Tile tests. Texture arrays are
renderer-local only and are not an ADM wire feature. Independent GPU uploads,
official KTX validation, and non-Windows reader behavior remain unverified.
Follow the dependency order in `TASKS.md`; do not mark pre-existing or
historical work complete without re-verifying it against this mission's exact
requirements.

## Known starting limitations
The previous closeout and technical-debt report identifies the following items
for fresh verification:

- Four-layer palettes cannot precisely represent five simultaneous surface
  weights. Rebuilding the reference AWTP reproduces 54 conflicts (18 in each
  LOD of one tile); strict export rejects before writing, while approximation
  preserves shared-vertex weights within each tile LOD with measured mean
  total-variation error 1.243% and maximum 3.922%. This does not yet prove
  general continuity across independently sampled tile or LOD boundaries.
  The rebuilt reference export passes a separate cross-tile/LOD comparison at
  a 1% total-variation threshold. Export diagnostics show up to 20 affected
  triangles and their dropped corner weights. Alternate strategies and
  broader render fixtures remain open.
- Core-PBR BC5 is now defined by `ADM_texture_role_fallback_v1@1.0.0`:
  generic two-channel `fallbackSource` semantics remain unchanged, while an
  additional lossless RGB PNG serves core normal use. Blender export preserves
  BC5 primary bytes and import reconstructs normals; independent-reader pixel
  parity remains unverified.
- World Tile's multi-surface final view uses CPU composition when parallax is
  disabled; its weight diagnostics are unshifted estimates.
- Blender does not natively render POM; supported unknown extensions cannot
  generally have opaque references remapped.
- GPU codec/render-hook verification is Windows-specific; Blender dependency
  cycle warnings remain unexplained.

These are starting observations, not accepted final blockers. Reproduce and
update them as implementation evidence becomes available.

## Current renderer work
Terrain anti-tiling now has bounded AWTP project settings and a World Tile
detailed-preview path for per-layer color, scalar, and normal maps. The VTK
shader uses deterministic four-tap cell transforms, transformed per-tap
derivatives, and inverse tangent-normal transforms. Pixel tests verify repeat
determinism and seed-dependent changes. POM is explicitly rejected when
anti-tiling is enabled because per-tap height traversal is not implemented;
the feature is preview-only and is not serialized to ADM. Blender support,
export, camera/LOD/tile seam coverage, and full POM remain open.

The next material-control contract, `ADM_terrain_layer_normal_strength_v1`,
now defines per-layer tangent-XY scaling without changing frozen shader
profiles. Independent vectors and structural validation cover strength,
stable-ID order, and layer blending. Blender authoring, import/export,
save/reload, and Cycles rendering are implemented and tested. World Tile now
authors and persists the setting, exports the required extension, and renders
the strength effect in its layered preview. Focused tests confirm required
extension data, preset persistence, bounded values, and unchanged Control Map
pixels, visual weights, collider geometry, and physical face assignments.
Cross-reader output for triplanar, anti-tiling, and Detail/Macro composition
remains open. Blend Softness is implemented, but its direct VTK/Cycles pixel
comparison remains open. Per-layer Porosity now has an optional normative
descriptor contract, structural validation, ordered-value vectors, World Tile
AWTP v20/preset v11 authoring/export, and Blender import/export/save-reload.
Focused render/export regressions confirm it changes neither shader output,
Control Map inputs, collision geometry, nor physical assignments. No moisture
response is defined. Parallax Self-shadowing now has a normative extension,
bounded POM/light-ray reference math, parameter validation, and independent
vectors; neither renderer implements the lighting effect yet, so Blender keeps
required data unsupported. Continue with per-layer direct-light integration,
preview light controls, and the remaining material technologies.

Terrain stochastic sampling now has an additive normative contract, independent
hash/tap/derivative/blend/normal vectors, reference math, and Blender structural
validation. Blender explicitly rejects the extension when required because
its shader nodes do not provide the exact unsigned 32-bit hash operations; no
approximate renderer path is claimed. World Tile now has bounded AWTP
authoring, Wizard controls, project/preset persistence, and a preview-only VTK
path. It samples layer color, scalar, height, normal, emission, and Detail Maps
with shared hash offsets/weights; its height traversal runs per tap in
Parallax/POM. Render tests cover stable and changed seeds, neutral variation,
both parallax modes, and shared-source tile seams. Export tests confirm that
Control Map images, collider geometry, and physical assignments do not change.
Rendered GPU-vs-reference tap vectors now cover all four taps, positive and
negative cells, and high-bit seeds. Floating-origin compensation and
derivative-driven minification tests pass; complete mip/LOD conformance, ADM
export, and Blender rendering remain open. The preview remains unexported.

## Work log
- 2026-11-27: Read the full user-provided mission and previous `.ai` records.
  Verified clean `main` at `1f5c763`; the only diff from the stated
  `cd3c9b9` reference was mission-closeout documentation.
- 2026-11-27: Archived previous mission records under `.ai/archive/1f5c763/`
  and copied the read-only user-provided mission snapshot verbatim to
  `.ai/MISSION.md`.
- 2026-11-27: Recreated the mission checklist and initial state, decisions,
  test and debt records. Baseline tests and dependency availability still need
  verification.
- 2026-11-27: Root `build.bat -CheckOnly` passed on intake commit
  `1f5c7638bd014bbe7d24e347d5600fdcdedffe46`: Blender 5.2.3 LTS, 35 steps
  passed, 2,150 reported cases passed, 10 externally blocked cases skipped,
  zero failures. Blender was available at the build script's documented
  fallback path. The Python/standard/Blender matrix does not run the World Tile
  suite; that baseline remains pending.
- 2026-11-27: Python 3.14.7 is available. The project declares Python >=3.11.
  `tifffile` is absent from the current environment; all other checked World
  Tile runtime dependencies (NumPy, Pillow, Numba, texture2ddecoder, PySide6,
  PyVista, PyVistaQt) are importable. Do not install unless a selected test
  fails because the declared dependency is missing.
- 2026-11-27: World Tile suite first reported 4 errors and 1 failure: the
  declared `tifffile` dependency was missing, and a subprocess test could not
  import `awt` because the repository root was its working directory. Installed
  the already-declared package after the missing-import failure and reran with
  the app directory added to `PYTHONPATH`, which also resolves the subprocess
  import. `python -m unittest discover -s tests` then passed all 131 tests in
  108.461 seconds. One existing PyVista future warning remains.
- 2026-11-27: Rebuilt `reference_project/advanced_reference.awtp` into a
  temporary directory rather than relying on its checked-in prebuilt tiles.
  The rebuild reproduced 54 palette-conflict triangles, all in `x000_y001`
  (18 per LOD); strict export rejected them before creating tile files.
  Approximate export affected 100 vertex instances, with 1.243% mean and
  3.922% maximum total-variation error. A regression test compares decoded
  per-surface weights at duplicate emitted positions across primitives.
- 2026-11-27: World Tile `python -m unittest discover -s tests` passed all 134
  tests in 115.035 seconds, including the rebuilt-reference integration test.
  One existing PyVista future warning remains.
- 2026-11-27: `.\build.bat -CheckOnly` passed all 35 steps and 2,150 cases,
  with zero failures and 10 reported skips. Blender 5.2.3 LTS; report:
  `dist/check-report-1.24.45.txt`; QA JSON:
  `dist/qa-report-1.24.45.json`. Skips include unavailable external assets,
  unavailable symlink permissions, and an animation binding without a
  compatible target. No version bump or package was made.
- 2026-11-27: `git diff --check` passed.
- 2026-11-27: Extended the rebuilt-reference regression to compare decoded
  surface weights at matching world positions across all tiles and LODs. The
  exact ADM output passes the 1% total-variation bound; targeted test passed in
  5.087 seconds.
- 2026-11-27: Added persistent deterministic surface IDs to AWTP format 8 and
  terrain presets version 5. Added optional `ADM_terrain_surface_v1` to map
  local material slots to those IDs, with ADM validation and Blender
  import/export preservation tests.
- 2026-11-27: Added bounded affected-triangle diagnostics with dropped
  per-corner weights and stable surface IDs. Strict errors, the GUI report and
  CLI output include repair suggestions that direct users to reduce overlap
  or edit weights with the existing Map-tab Surface paint tool.
- 2026-11-27: World Tile `python -m unittest discover -s tests` passed all 135
  tests in 115.481 seconds after adding CLI details. One existing PyVista
  future warning remains. Rendered regressions cover two/four/five surfaces,
  height blending and POM, local-slot permutation, mixed LOD, curved irregular
  tiles and disjoint biomes.
- 2026-11-27: `.\build.bat -CheckOnly` passed all 35 steps, 2,151 cases, zero
  failures and 10 skips on Blender 5.2.3 LTS. The report and QA JSON remain
  `dist/check-report-1.24.45.txt` and `dist/qa-report-1.24.45.json`. No version
  bump or package was made.
- 2026-11-27: The terrain surface identity extension passed the Blender
  material-height import/export/save/reload integration test and all 33 ADM
  draft-4 validator tests (one skipped).
- 2026-11-27: `git diff --check` passed after the M2 identity and diagnostics
  changes.
- 2026-11-27: After adding the 128-byte UTF-8 surface-ID bound, the focused
  project migration, ID stability/validation and ADM export tests passed
  (3 tests); Python compile and `git diff --check` also passed.
- 2026-11-27: After bounding the aggregate detail sample across parallel tile
  exports, the rebuilt-reference diagnostics and decoded-weight regression
  passed again (1 test); output remains sorted by tile, LOD and triangle index.
- 2026-11-27: Compared the current face-mask palette strategy with spatial
  region palettes on a fresh reference rebuild. The current strategy uses 9
  tile-file palettes at 1.243% mean / 3.922% max affected-vertex error.
  Region bins of 4, 8 and 16 m use 27, 26 and 22 palettes at about 2.21% mean /
  9.80% max error. All retained dominant surfaces on this fixture; region
  candidates were not rendered, and other alternatives remain unmeasured.

- 2026-11-27: Added `ADM_physical_surface_types_v1` and
  `adm_blender/core/physical_surface_registry.json` for built-in types,
  subtypes, semantic tags, and the unknown-type fallback. Custom
  `org.<reverse-domain>.<name>.vN` IDs remain preservable; existing physical
  profiles, friction/restitution fields, collider defaults, and per-face
  references keep their prior meanings. Physical classification is independent
  of visual materials and adds no gameplay behavior.
- 2026-11-27: Blender physical type metadata now has authoring fields and
  import/export/save-reload preservation. Validator tests cover built-in and
  custom IDs, subtype/tag constraints, extension requirements, description
  bounds, and fallback lookup.
- 2026-11-27: Added `query_physical_material` as a reference resolver for
  collider defaults and per-triangle overrides. The focused validator suite
  passes 37 tests with 1 existing skip, including default precedence and
  invalid triangle-index cases.
- 2026-11-27: `python -m unittest adm_blender.tests.test_draft4` passed 36
  tests with 1 existing skip. Blender 5.2.3 `test_material_height_blender.py`
  passed, including round trips for known and unknown custom physical types.
  Blender 5.2.3 `test_workflow.py` passed stable collider and per-triangle
  physical-reference import/export checks. `git diff --check` passed.
- 2026-11-27: `.\build.bat -CheckOnly` passed all 35 steps and 2,154 cases,
  with 0 failures and 10 skips on Blender 5.2.3 LTS. The QA report confirms
  that `test_workflow.py` and `test_material_height_blender.py` passed.
  Reports: `dist/check-report-1.24.45.txt`,
  `dist/qa-report-1.24.45.json`, and `dist/qa-report-1.24.45.md`. No version
  bump or package was made.
- 2026-11-27: After adding reference surface queries, `.\build.bat -CheckOnly`
  passed all 35 steps and 2,165 cases (2,155 passed, 10 skipped, 0 failed) on
  Blender 5.2.3 LTS. The report remains at the same `dist/` paths. Check-only
  left version 1.24.45 unchanged and skipped packaging.
- 2026-11-27: Added optional independent collision meshes to World Tile.
  Collision geometry uses its own height-error RTIN, preflights a hard
  per-tile triangle limit, unions and propagates boundary vertices, and records
  measured error and boundary diagnostics. ADM export writes a separate MESH
  collider and includes its digest in Export Changed fingerprints. AWTP
  format 9 preserves collision settings; manifest format 3 adds collision
  records while the loader continues to accept format 2. Manual physical paint
  and per-triangle assignment are still outstanding.
- 2026-11-27: World Tile pipeline tests passed 22/22, covering error bounds,
  triangle caps, render-mesh independence, horizontal/vertical shared-edge
  vertex sets, invalid limits, and legacy manifest loading. ADM export tests
  passed 42/42, including validated collider serialization, collision-path
  traversal rejection and incomplete-manifest rejection. GUI/project workflow
  tests passed 59/59 with the app path in `PYTHONPATH`; one existing PyVista
  future warning remains. `awt build --help` exposes both collision options.
- 2026-11-27: An initial GUI test invocation without `PYTHONPATH` had one
  subprocess import failure because it runs from the repository root. Rerunning
  with `C:\Users\adolf\GitHub\ADM\appartus_world_tile` in `PYTHONPATH` passed
  all 59 tests. This is a test invocation environment requirement, not a
  collision failure.
- 2026-11-27: Added the independent World Tile physical-material library and
  paint map, persisted in AWTP v10. Export samples collision-triangle
  centroids and emits stable per-face physical IDs only for painted triangles,
  reports assigned
  and unassigned counts, and fingerprints only affected tiles. Physical paint
  does not alter visual surface rules or borrow visual weights. README,
  persistence/preset tests, export tests, and a Blender
  import/save/reload/re-export integration test cover the workflow. Automatic
  classification, physical-boundary refinement, and collision inspection
  remain open.

- 2026-11-27: Added optional physical-material links on stable terrain surfaces.
  Collision PLYs now retain the authored surface-weight channels, and ADM export
  classifies each collision triangle by its deterministic dominant weight; manual
  paint overrides the automatic mapping and unlinked surfaces remain unassigned.
  The manifest records dominant surfaces per collision tile for selective
  physical fingerprinting. AWTP is v11, presets are v6, the collision manifest is
  v4, and the Export Changed index is v9.
- 2026-11-27: World Tile focused regression suites passed 139 tests with five
  existing PyVista future warnings. A generated tile containing automatic,
  manual-override, and unassigned collision faces passed Blender 5.2.3 import,
  save/reload, and ADM re-export. An initial project-fingerprint test failed
  because its referenced height image did not exist; the fixture now creates the
  image in its temporary directory, and the focused suites pass.
- 2026-11-27: Tightened legacy collision-manifest handling. Versions before 4
  remain manual-only because they lack dominant-surface metadata; v4 manifests
  with missing or empty metadata now fail explicitly instead of silently
  skipping automatic-classification fingerprints. The final focused suites
  passed 140 tests with five existing PyVista future warnings. A regenerated
  automatic/manual/unassigned collider passed Blender 5.2.3 save/reload and
  re-export again.
- 2026-11-27: `.\build.bat -CheckOnly` passed the ADM matrix: 35 steps, 2,155
  passed cases, 10 skipped, and 0 failed on Python 3.14.7 and Blender 5.2.3 LTS.
  Skips concern unavailable or unapproved external assets and a binding without
  a compatible target. Reports are recorded in `dist/`; the check-only run did
  not bump versions or package.
- 2026-11-27: Added a separate collision inspection mode to the World Tile 3D
  viewer. It renders physical assignments and wireframe, reports collision
  triangle counts and measured error, and shows the dominant surface plus
  physical-material name/ID on hover. The loader bounds inspection to 250,000
  triangles and 256 MiB per mesh, and rejects collision paths that escape the
  build directory. Focused World Tile tests passed 141 cases with five existing
  PyVista future warnings; the test covers assigned, unassigned, hover, and
  path-traversal behavior.
- 2026-11-27: Added deterministic physical-boundary RTIN refinement. Mixed
  vertex and face-centroid assignments split while the RTIN edge exceeds the
  configured 4 m default; a hard per-tile triangle cap and maximum RTIN depth
  prevent unbounded subdivision. The setting is exposed in the GUI and CLI,
  persisted in AWTP v12, and older v11 projects retain the 4 m default.
  Regression tests cover automatic links, manual paint, triangle limits,
  measured split-edge size, deterministic output, and shared tile seams.
- 2026-11-27: `C:\Python314\python.exe -m pytest appartus_world_tile\tests -q`
  passed all 152 World Tile tests with five existing PyVista future warnings.
  A generated collider with automatic, manual, and unassigned faces passed
  Blender 5.2.3 import, `.blend` save/reload, and ADM re-export; Blender emitted
  the existing dependency-cycle warnings. CLI help exposes the new edge-limit
  option. The root check-only matrix was not rerun for this World Tile change.

## Blockers
Blender's current terrain preview has no POM implementation and does not expose
explicit mip-level selection, so Blender-side verification of per-layer
parallax ordering and explicit mip choice is blocked. This does not block
independent Control Map, contract, validation, or other material-technology
work. Do not treat unavailable platforms or unrun tests as passes.

## Continuation from the external audit
- Working baseline: `531188310beb9d307e09cb43cd1380653debd583`, the user-
  identified external audit commit. Preserve all implementation already
  present at this revision.
- Added the normative `ADM_terrain_control_map_v1@1.0.0` contract, reference
  weight and coordinate math, golden vectors, and validator coverage.
- Added the material feature compatibility matrix. World Tile Control Map
  external-mask authoring, source-rule and external-mask seam evidence are
  implemented. The height-blend preview renders per-layer shader base/final
  weights and parallax offsets; the Detailed viewer also displays Control Map
  final weights after height blending. Blender preserves, authors and previews
  Control Maps, but mip/border continuity and complete mode conformance remain
  open.
- Control Maps intentionally do not feed physical classification. A focused
  export regression changes every external visual mask sample to one surface
  and confirms independently painted two-ID collision assignments and geometry
  remain unchanged. Collision assignments remain based on authored,
  camera-independent weights and stable physical links.
- No release build or package was created. Continue M2's broader strategy
  comparisons and M4 onward; do not treat the initial Control Map contract as
  mission completion.

The Control Map validator now rejects materials outside the registered
four-layer profile set and requires four stable surface IDs for every mode,
including `VERTEX_ONLY`. Focused Python validation/math tests (79 passed, one
Windows symlink-permission skip) and Blender 5.2.3's pre-mutation required-data
rejection test pass.

Macro Color now has a versioned shared/local projection and sRGB blending
contract, reference math, independent vectors, profile/image/sampler
validation. World Tile and Blender author/import/export and preview paths are
implemented with rendered tests; exact mip/gutter behavior, additional seam
cases, and cross-reader parity remain open. Control Map renderer conformance
also remains open. Macro Normal's current partial integration is recorded
below. M2's broader palette comparison and all later milestones remain open.
No release build or package was created.

The M2 architecture is now explicit: keep four stable slots; use face-mask
reduction with disclosed error when over capacity; use future Control Maps to
remove vertex-density dependence only within those slots; keep physical
boundary refinement separate from visual blending; and treat texture arrays as
resource packing rather than increased surface capacity. This decision does
not close M2's comparative benchmark, which still needs shared-edge,
tile/LOD, irregular-edge, noise, biome-transition, and export-cost evidence.

Macro Normal v1 has a normative BC5 UNORM/local-or-shared projection contract,
deterministic tangent frames, RNM, profile/ID/image/sampler validation, and
independent vectors. World Tile now persists authoring in AWTP v16, validates
two-channel PNGs, exports BC5 UNORM with a reconstructed RGB fallback,
preserves compatible BC5 source bytes, packages maps in preset v7, and previews
local/shared projection with RNM. Focused regressions confirm neutral behavior,
parallax independence, and unchanged collider assignments. Blender now
authors/exports the required extension, preserves settings through `.blend`
save/reload, and previews local/shared sampling with RNM for aligned tangent
frames; Cycles pixel tests match the independent vector and confirm unchanged
terrain weights. The preview also transforms a UV1 layer normal through the
shared Macro Normal frame and matches a rotated-surface frame vector. New Cycles
tests verify mirrored UV handedness, zero scale components, and degenerate UV
fallback on aligned and rotated surfaces. The near-world-X degenerate fallback
still differs from the normative frame, so required `LOCAL_UV` import remains
rejected before scene mutation; required shared-world import is enabled.
Shared-world BC5 import/export preserves exact primary bytes and reconstructed
RGB fallback pixels. Filtered mip/gutter behavior, adjacent-tile continuity,
and cross-reader parity remain open in Blender. World Tile now renders a
shared-world Macro Normal map across adjacent tile actors at magnified and
minified views; the shared edge meets the same median and 95th-percentile
thresholds used by Macro Color. Filtered mip/gutter behavior, portable fallback
equivalence, and cross-reader parity remain open. Macro Normal does not
participate in physical classification.

World Tile now integrates Control Maps with an opt-in export resolution, AWTP
v13 persistence, CLI, export-change fingerprints, and its Detailed material
preview. Export samples the original heightmap and current compiled rules
(including road grades), writes bounded RGBA textures for four stable local
slots, and rejects a source heightmap whose samples no longer match the build
manifest. Resolution changes invalidate export files without rebuilding mesh
geometry. The preview samples map weights before per-layer parallax and height
blending. A regression test confirms physical collider assignments remain
independent. World Tile tests pass (156); the two independent Control Map
reference-vector groups pass. Five existing PyVista future warnings remain.
External-mask import, manual map painting, channel/final-weight diagnostics,
filtered mip/border conformance, rendered seam evidence, additional Blender
mode/coordinate render vectors, and M2's wider comparative benchmark remain
open. No release build or package was created.

Blender now imports required Control Maps without mutating behavior into
metadata-only support: it retains the image, sampler and extension fields,
exposes mode/coordinate/channel/strength controls, exports the remapped image
reference as required data, and builds a linear-image node preview before layer
height blending. Blender 5.2.3 Cycles pixel tests verify all six weight modes
with UV sampling, UV0/UV1 selection, coordinate offsets, and a world-planar
XZ/origin sample. Import/export, authoring edits, `.blend` save/reload, and ADM
re-export preserve the image, settings, and four stable surface IDs. A missing
image falls back to vertex weights with a warning; differing S/T wrap modes
also fall back with an explicit warning because Blender's image node cannot
represent those modes independently. Transformed model coordinates,
mip/filter conformance, seams, and floating-origin behavior still need direct
tests.

Verification after this integration: Blender pixel tests passed all six
Control Map modes plus UV0/UV1, offset, and a world-planar XZ/origin sample;
import/edit/export and `.blend` save/reload passed. `.\build.bat -CheckOnly`
passed all 38 steps with 7 documented external-asset/target skips, left
version 1.24.45 unchanged, and skipped packaging. The World Tile suite passed
156 tests earlier in this work segment. No release package was built; the
mission remains open.

Added a source-raster seam invariant for adjacent Control Map tiles. Their
shared edge is byte-identical after remapping channel weights across different
local palette orders. The World Tile pipeline suite passes 27 tests with this
regression included. This verifies exact unfiltered source samples only;
external masks, renderer filtering/mips, and rendered border seams remain open.

Blender Cycles now also verifies world-planar Control Map sampling against
translated object world positions and confirms invariance when the object
position and projection origin shift together by 100 units. The full
`test_shader_preview.py` run passed, including all six weight modes and the new
coordinate cases. Blender sampler filtering, mip behavior, tile seams, and
pre-parallax-order conformance remain open.

World Tile's layered preview now enables interpolated mipmapped textures for
all bound material maps. Its decoded-texture budget accounts for the complete
mip chain; the focused preview regression confirms linear mip-enabled Control
Map data and exact cache accounting. Rendered minification and tile-seam
conformance still need evidence.

The complete World Tile suite passed 157 tests after the initial preview
change, including the exact source-edge palette-order test and the mip-chain
budget assertion. Five pre-existing PyVista future warnings remain.

Added an offscreen VTK render regression with a high-frequency Control Map.
At magnification its pattern remains visible; at minification the preview
selects coarser mip levels and produces a stable averaged result. The full
World Tile suite now passes 159 tests with five existing PyVista future
warnings. Cross-reader filtering parity and rendered tile-border seams remain
unverified.

Generated per-tile Control Map textures now carry linear `CLAMP_TO_EDGE`
samplers on both axes, and the VTK preview uses clamped addressing so it does
not wrap one tile's edge to the opposite edge. Export, preview binding, and
mip-selection tests pass; rendered shared-border continuity across separate
tile mip chains is still unverified. The complete World Tile suite passed
again: 158 tests, five existing PyVista future warnings.

A VTK regression now renders Control Map weights with view-dependent
per-layer parallax. The base-weight output stays stable across opposing camera
views while the parallax-offset diagnostic changes, verifying that the map is
sampled before the view-dependent offset. Blender ordering parity remains
unverified. The World Tile suite passes 159 tests.

World Tile now has an external Control Map path from UI to export and Detailed
preview. It accepts bounded RGBA PNG/TIFF/TGA masks, maps all four channels to
stable surface IDs, persists the source path and mapping in AWTP v14, resamples
and normalizes weights over source-grid tile bounds, and includes decoded mask
content plus IDs in the Control Map fingerprint. Regression tests verify
preview pixels, project round-trip, changed-mask invalidation, and unchanged
physical collider assignments. The external source remains a separate file;
combined/final-weight diagnostics and rendered shared-tile seams are still
open.

Export diagnostics now preserve palette-conflict counts by LOD and tile/LOD
for strict rejection and approximate export; the GUI shows aggregate LOD counts
and a bounded tile/LOD listing. The rebuilt reference still reports 18
conflicts per LOD across its three LODs. Three focused World Tile tests, Python
compile checks, and `git diff --check` pass. This does not complete
combined/final-weight diagnostics or prove rendered tile-border seams; the
mission remains open and physical collider assignments remain independent of
Control Map and other view-dependent shader output.

The export result and GUI now also report the exact emitted `COLOR_1`
vertex-input weight means by stable surface ID, aggregated across exported
tiles and separately by tile/LOD. The rebuilt reference test verifies all three
LODs and confirms the means sum to 1 within 1%. These are exported vertex
attributes only; they are not final shader weights after Control Map sampling,
height blending, or view-dependent parallax. Those rendered diagnostics and
tile-border seams remain open.

An offscreen VTK regression now renders adjacent terrain tiles through the
Detailed-preview shader with an external RGBA gradient. The measured median
cross-seam RGB difference remains below 8/255 and its 95th percentile below
20/255 at both magnified and minified views. This evidence is limited to the
external-mask path and the tested VTK scales; source-rule seam behavior,
cross-reader filtering, and parallax-at-border remain open.

Source-rule seams now also have a VTK rendered regression. It builds adjacent
tiles with a softened painted transition and verifies median RGB discontinuity
below 8/255 and 95th percentile below 20/255 at magnified views. At high
minification, it compares the seam jump with the neighboring local gradient so
the intended painted transition is not misclassified as a seam.
The complete World Tile test suite passes 167 tests with five pre-existing
PyVista future warnings. Blender parity, seam behavior under per-layer
parallax/mip selection remain open. Per-layer shader base/final/offset
diagnostics and the combined Control Map/final-weight view are implemented and
verified. No release build or package was produced.

World Tile now authors Macro Color image paths, projection, blend mode,
strength, per-layer influence, scale, offset, and shared-world origin in the
export UI. AWTP v15 persists the settings and relative path; source content
participates in export fingerprinting. Export emits required
`ADM_terrain_macro_color_v1` data, pads palettes to four stable IDs with
zero-weight unused slots, validates sRGB GPU sources, and preserves compatible
GPU bytes plus PNG fallback bytes. The Detailed VTK preview samples local UV
or asset-space XZ coordinates before per-layer parallax and applies the
Multiply, Tint, and Lerp equations to albedo only. Focused tests confirm neutral
and enabled renders, unchanged `COLOR_1` weights and collider assignments, and
project round-trip. The full World Tile suite passes 171 tests with five
existing PyVista future warnings.

Blender now imports required Macro Color data without pre-mutation rejection,
preserves its texture/sampler and stable surface IDs, exposes projection,
blend, strength, influence and coordinate controls, and builds an sRGB
channel-packed preview texture. The terrain node preview samples local UV or
shared world XZ before weighted albedo composition and implements Multiply,
Tint and Lerp without changing `COLOR_1`. Cycles pixel tests match the
independent linear reference equations; Blender import/export and `.blend`
save/reload tests preserve editable settings and texture references. Focused
Blender tests pass. Control Map filtering/seam and Macro Color tile-edge
mip/gutter, parallax-ordering and cross-reader conformance remain open, as do
Macro Normal and later material technologies. Blender Cycles also renders a
high-frequency Control Map to normalized averaged weights under minification
and verifies continuity across adjacent meshes using shared world-XZ
coordinates. It does not expose a mip-level diagnostic, so exact mip selection
remains open. A new conformance harness now saves and directly compares the raw
32-by-32 two-channel float arrays from VTK and Cycles using the shared checker:
maximum absolute difference is 0.003323 and mean difference is 0.003067, below
the 0.02 tolerance. Blender's current preview does not implement POM, so
per-layer parallax ordering cannot yet be rendered there.

The M2 palette stress fixture now covers 12 tiles (six irregular edges), two
LODs, noisy biome transitions, and 2,870 over-capacity triangles. Global
shared-palette intersections preserve all 10,901 emitted dominant-surface
samples and reduce measured decoded-weight total variation to 7.16% mean and
65.10% maximum on affected vertices; matching positions across tile/LOD
boundaries agree exactly in 8,961 comparisons. Export Changed records a seam
digest and updates adjacent tiles only when their shared palette boundary
changes; the internal export index is now v9.

The face-mask strategy and 4/8/16 m spatial-region candidates have now been
compared on both the rebuilt reference project and the noisy stress asset.
Face-mask export uses 9 palettes on the reference and 34 on the stress asset.
On the stress fixture it preserves every emitted dominant ID; the region
candidate reduces palette count to 27–32 but drops some dominant IDs and has
higher mean/max weight error. The reference candidate uses 16–17 palettes
versus 9 and also has higher weight error. An albedo-only VTK vertex-RGB proxy
render measures pixel differences on both assets. A later comparison now also
renders both strategies through the actual layered VTK shader with project
textures, height blending and POM. Pairwise mean absolute RGB difference /
changed-pixel fraction is 0.019 / 3.44% on the rebuilt reference and 0.292 /
15.53% on the 12-tile stress asset; the stress 95th-percentile per-pixel
maximum is 3 levels. These are strategy-to-strategy differences, not errors
against a ground-truth render. Three export-cost samples per asset are
recorded; larger-scale cost behavior remains open.

The focused comparison passes 2 tests, and the complete World Tile export test
module passes 61 tests. A PyVista `DataObject` deallocator exception appears
after the successful test summary during interpreter shutdown. Physical
collider classification remains independent of Control Maps and view-dependent
shader effects; no release build or package was produced.

Control Map minification now uses the same 256-by-256 linear red/green checker
and 32-by-32 plane/UV sampling grid in World Tile VTK and Blender Cycles. Every
pixel is checked against the linear 0.5/0.5 vector at 0.02 tolerance. Blender's
mean is 0.499749/0.500251; the World Tile test decodes its sRGB framebuffer.
A direct-array harness now measures max/mean VTK-to-Cycles differences of
0.003323/0.003067, within tolerance. Separately tiled mip gutters remain open.
Blender's current preview also lacks POM and does not expose explicit mip-level
selection; per-layer parallax ordering and explicit mip-selection evidence are
blocked until a supported preview path is available.

The World Tile shared-world Macro Color seam regression initially measured an
81/255 median edge jump. Each tile is a separate preview actor, so the preview
now passes each tile's source-space vertex positions as an explicit vertex
attribute instead of relying on the shader's model-coordinate input. The test
renders a seamless periodic Macro Color texture across adjacent tile meshes at
magnified and minified views; the median shared-edge RGB difference remains
below 8/255 and the 95th percentile below 20/255 at both scales. Focused
Macro Color and Control Map render regressions pass (5 tests). Macro Color's
exact mip selection, separately tiled image gutters, and cross-reader parity
remain open. A separate rendered comparison confirms that Macro Color output
stays unchanged within 2/255 when per-layer Parallax or POM is enabled, while
both effects visibly alter the base albedo without Macro Color. Physical
collider assignments remain based on authored data and are unaffected.

Control Map seam tests now reject background-only comparisons by requiring
active terrain pixels at the sampled edge. External-mask and source-rule seams
pass at camera scales 18, 32, 256, 512, 1,024, and 2,048; minified seam jumps
are compared with adjacent local gradients so intentional transitions are not
mistaken for artifacts. A 4,096-scale probe had no rendered terrain coverage
and is not treated as evidence. Full filter-footprint mip-gutter conformance
remains open. The complete World Tile suite passes 183 tests after this test
change; see `.ai/TESTS.md` for warnings and shutdown diagnostics.

The user-requested Blender release build completed on 2026-11-28. The root
build matrix passed 39 steps and 2,216 cases with 10 documented skips and no
failures, then bumped ADM Tools from 1.24.45 to 1.24.46 and created
`dist/adm_tools-1.24.46.zip`. ZIP integrity, manifest presence, and exclusion
of tests/caches were checked. The package is a verified distribution of the
current implementation, not evidence that the whole mission is complete:
M2 comparisons and M4-M14 requirements remain open. See `.ai/TESTS.md` and the
versioned QA reports under `dist/`.

After packaging, the complete World Tile suite also passed: 183 tests in
125.46 seconds, with five existing PyVista future warnings and a deallocator
exception after the successful test summary (exit code 0). The test result and
shutdown diagnostic are recorded in `.ai/TESTS.md`.

The full-footprint Control Map gutter requirement remains open for a concrete
renderer limitation: AWT export now creates a world-space map per stable
four-surface palette and shares its image and coordinate mapping across tiles
using that palette. Export preflights the combined image size, and the index
version forces old per-tile exports to refresh. Export tests verify identical
sidecar content and mappings across tiles, including rejection before output
for oversized worlds. Full-footprint rendering of the exported maps, seams
between different palettes, and separately tiled third-party assets remain
unverified; no arbitrary gutter was shipped. These limits are recorded in
`.ai/TECHNICAL_DEBT.md`. On the
independent M5 track, anti-tiling has deterministic 32-bit cell hashing,
four-tap smooth blending, per-tap derivatives, tangent-normal transforms, and
a normative v1 contract with structural validation. Terrain triplanar has
normalized axis weights, signed coordinates, right-handed frames, per-axis
mip derivatives, linear color blending, tangent-normal transforms, and a
normative v1 contract with structural validation. Both math suites have four
independent-vector test groups.
The Blender validator deliberately leaves both extensions out of its supported
set and rejects required instances until renderers implement them. World Tile
now has preview-only triplanar controls and a Detailed VTK rendering path, but
does not yet import or export the normative extension. Blender now also has an
opt-in, preview-only object-space triplanar path for terrain layer color,
scalar/AO, height, and normal maps. Cycles regressions verify the Z projection,
signed X/Y/Z projections, per-layer scale and offset, scalar/height sampling,
signed normal frames, tilted normal blending, and blend-power response. POM,
per-projection mip/Control Map ordering, and ADM extension import/export remain
unsupported. This preview setting is
not exported to ADM and does not change Control Map weights or collider
assignments. The full ADM validator suite,
math suites, and material-math regressions are recorded in `.ai/TESTS.md`; all
new reference suites are registered in the build matrix and reference-test
catalog.

The World Tile anti-tiling preview now performs height traversal independently
for each transformed tap in both Parallax and POM modes before sampling the
remaining layer maps. Pixel tests cover seed determinism, seed-dependent
output, both view-dependent modes, and unchanged physical collider assignments.
The complete World Tile suite now passes 193 tests; five existing PyVista future
warnings and one shutdown deallocator exception remain. ADM export and Blender
anti-tiling rendering are still unsupported, and the settings remain explicitly
preview-only. Full-footprint Control Map mip gutters, larger-scale M2
export-cost behavior, triplanar consumers, and the later mission milestones
remain open; this work does not close the mission or justify a release build.

The detailed VTK viewer now derives anti-tiling cells from source-space XZ
positions scaled by each layer's repeats per tile, avoiding discontinuous hash
phases when local UVs restart at tile boundaries. A two-actor rendered seam
regression passes at magnified and minified camera scales with this shared
coordinate path, and the full World Tile suite passes with that regression
enabled. LOD-specific coverage remains open. Blender 5.2.3
`ShaderNodeMath` has no XOR or bit-shift operation, so an exact normative
32-bit hash cannot be assembled from the current node graph without an
unsupported floating-point approximation. Required anti-tiling instances
remain rejected there; pursue an exact renderer path rather than weaken the
contract.

The World Tile Terrain Setup Wizard now adds a physical-material page for
creating library entries and linking them to visual surfaces, plus a collision
build page for error, physical-boundary edge and per-tile triangle-cap
settings. The existing physical-material editor is reused, and physical links
survive profile changes. Accepted collision settings update the project;
cancelling leaves the project unchanged. The main window warns when current
collision settings differ from the loaded build, and the wizard explains that
collider geometry must be rebuilt before ADM export. The README now contains a
worked Ground-to-grass assignment and Build-then-Export workflow. Full GUI
module verification passes 82 tests; focused collision pipeline/export
regressions pass. This does not close remaining mission milestones.

The open M2 layered-shader comparison now renders face-mask and spatial-region
palettes with project textures, height blending, and POM on the rebuilt
reference and noisy 12-tile stress fixtures. Pairwise mean absolute RGB
difference / changed-pixel fraction is 0.019 / 3.44% on the reference and
0.292 / 15.53% on the stress fixture. These compare the two strategies to each
other, not either strategy to an ideal full-weight render. Both focused
benchmark tests pass; the M2 layered-render checklist item is complete.
Larger-scale export-cost behavior and the remaining M4-M14 work are still open;
no release build was run.

The World Tile triplanar preview now persists bounded global and per-surface
settings in AWTP v17 and terrain preset v8. The Detailed VTK shader samples
object-space layer color, scalar, height, normal, and per-axis POM projections;
an offscreen render test confirms a visible change from UV sampling and from a
per-surface scale change, and rejects the unsupported anti-tiling combination.
Project/preset round trips and malformed settings are covered. This is preview
support only, not ADM extension import/export or Blender support. Projection-
axis, rotated-frame, full mip and terrain-tile LOD/floating-origin, Control Map,
weight-preservation, and Blender/export checks remain open. A two-actor
source-position seam regression passes at magnified and minified scales, and
an export snapshot confirms preview settings leave collider geometry and
face-material assignments unchanged. No release build was run.

The Terrain Detail Maps v1 contract, independent math/vectors, and
structural/texture-role validation are implemented. World Tile authoring,
project/preset persistence, required ADM export, and VTK rendering are verified.
Blender now accepts required data and supports authoring, import/export,
Cycles rendering, UV transforms, blend modes, and distance fade; its settings
also survive `.blend` save/reload. Tests confirm detail rendering does not
change Control Map weights or physical collider assignments. Exact mip/filter
response, separately tiled full-footprint gutters, and filtered cross-reader
parity remain open. On 2026-11-28, the full World Tile suite passed 196 tests,
the Blender preview suite passed, and 44 ADM draft-4 tests passed with one
existing skip. The mission remains open; no release build was run.

World Tile now authors and persists per-layer Normal Strength, exports
`ADM_terrain_layer_normal_strength_v1` as required data, and renders base-normal
strength in its layered VTK preview. Focused tests verify bounded values,
preset round trips, profile auto-upgrade, full/half/zero-strength rendering,
and unchanged Control Map pixels, visual weights, collider geometry, and
physical face assignments. Cross-reader output for triplanar, anti-tiling,
Detail/Macro composition, and filtering remains open. This work does not close
the mission or justify a release build.

Per-layer Blend Softness now has a required ADM extension and registered
`adm.terrain.four_layer@2.2.0` profile. The renderer-independent evaluator,
stable input normalization, independent vectors, profile validation, World Tile
AWTP v19/preset persistence, required export, VTK preview, and Blender
authoring/import/export/save-reload/Cycles preview are implemented. The World
Tile export regression preserves Control Map inputs and physical collision
assignments. Direct pixel parity between World Tile and Blender remains open;
the mission continues.

- Current continuation: Added per-layer Blend Softness after height blending
  without changing Control Map or physical classification inputs. An AWT render
  compares the result to an independent-weight reference render, and export
  tests retain authored masks and collider assignments. No release package or
  commit was created. The full World Tile terrain setup/export/wizard suites
  passed 161 tests; ADM math/validation passed 66 tests with one existing skip;
  the independent Blend Softness suite passed 4 tests; Blender 5.2.3's full
  shader-preview runtime passed; and shader revision governance passed against
  the current base commit.

- Current continuation: Defined `ADM_terrain_layer_porosity_v1@1.0.0` as
  optional descriptive metadata, not a rendering or physics input. World Tile
  now authors and persists it in AWTP v20 and preset v11 and optionally exports
  values in stable surface-ID order. Blender authors, validates, imports,
  exports, and preserves it through `.blend` save/reload. Validator, vector,
  GUI, persistence, export, and runtime-render tests pass; the AWT regression
  confirms unchanged Control Map pixels and physical collider assignments.
  The full targeted World Tile suites passed 163 tests; Blender 5.2.3's
  shader-preview runtime passed; ADM draft-4 validation passed 47 tests with
  one existing skip. Five existing PyVista future warnings and the Python 3.14
  shutdown deallocator warning remain. Porosity moisture response is
  intentionally undefined and requires a separate contract. No release build
  or commit was created.

- Current continuation: Started Parallax Self-shadowing after completing
  Porosity. Added a versioned direct-light-only contract, a reusable bounded
  POM intersection/light-ray reference evaluator, structural validation, golden
  vectors, and CI coverage. Blender deliberately does not advertise support
  and rejects the required extension until a runtime lighting path passes.
  Renderer integration, per-layer direct-term composition, preview light
  controls, and rendered collision-independence evidence remain open.

- Current continuation: Separated the self-shadow light-ray step limits from
  the POM view-ray limits. The reference now uses the parent
  `ADM_material_height_v1` `pomMinSteps`/`pomMaxSteps` for the view intersection
  and self-shadow `minSteps`/`maxSteps` for the light traversal. Updated the
  independent vector runner and normative contract; a golden vector exercises
  different POM and light limits. Focused vectors, 70 material-math/validator
  tests (one existing skip), 25 standard conformance checks, Python compilation,
  and `git diff --check` pass. Renderer support remains open; no release build
  or commit was made.

- Current continuation: Adopted `ADM_material_displacement_v1@1.0.0` and
  implemented signed meter-space reference math, inversion, hard magnitude
  clamping, baked-geometry double-application prevention, conservative bounds,
  a uniform subdivision budget, schema validation, and independent vectors.
  The ADM validator intentionally rejects enabled required data because no
  renderer implements the geometry effect. Renderer authoring, baking,
  silhouette, LOD/tile seam, normal/tangent, and unchanged-collider tests remain
  open. No release build or commit was made.

- Current continuation: Adopted advisory `ADM_material_distance_lod_v1@1.0.0`
  with ordered contiguous meter bands, registered feature preferences,
  smoothstep transition weights, and an engine-owned quality policy independent
  of geometry LOD. Added reference evaluation, malformed-range and feature
  dependency validation, golden vectors, CI registration, compatibility-matrix
  and gap records. World Tile and Blender authoring/rendered crossfades remain
  open; the extension is not required and cannot change physical assignments.
  The combined ADM material-math and draft-4 suites pass 76 tests with one
  existing skip; independent vectors and the eight-category reference catalog
  pass. No release build or commit was made.

- Current continuation: World Tile ADM export now writes world-space Control
  Maps per stable four-surface palette and shares each image and transform
  among tile documents that use that palette. The global-dimension check runs
  before creating output, and export index version 10 forces old per-tile
  outputs to refresh. The complete export module passes 64 tests, including
  shared-image, dimension-limit, cache-invalidation, and collider-independence
  regressions. Full-footprint renders of exported maps, differing-palette
  boundaries, and separately tiled third-party maps remain open. No release
  build or commit was made.

- Current continuation: Blender Cycles now renders adjacent world-planar tiles
  using the same highly minified 256-by-256 Control Map. Every sampled seam
  value matches the balanced 0.5/0.5 expectation within 0.02, and the two
  tiles agree at their edge. This strengthens the shared-image evidence but
  does not prove all mip levels, cross-palette borders, or independently tiled
  images; those Control Map tasks remain open.

- Current continuation: World Tile stochastic sampling now has AWTP/Wizard
  controls and persistence, with a VTK preview across base and Detail Maps.
  Stochastic taps use the existing exact unsigned GLSL hash routine; rendered
  tests cover deterministic/changed seeds, neutral variation, Parallax/POM,
  shared-source tile seams, and unchanged exported Control Map and physical
  data. Rendered GPU taps now match independent vectors for all four taps,
  positive and negative cells, and high-bit seeds. Floating-origin compensation
  and per-tap mip filtering pass rendered regressions. The ADM extension is
  still not exported, and complete mip/LOD coverage and Blender rendering
  remain open. The combined terrain wizard and export suites now pass 159 tests;
  five existing PyVista future warnings remain, and the focused GPU-render test
  prints a Python 3.14 shutdown deallocator warning after passing. The full run
  also exposed a reference-renderer
  fixture-count mismatch; the renderer now accepts both the bundled eight-
  material fixture and generated ten-material fixture. No release build or
  commit was made. After the full runs, a focused rerun of all four stochastic
  preview cases passed with the final Detail Map per-tap POM offset path. The
  added floating-origin and derivative-driven mip regressions also pass.

- Current continuation: Expanded World Tile's shared Control Map mip render
  regression to compare every pixel against the same linear 0.5/0.5 reference
  at three minification scales while retaining visible magnified detail. The
  full terrain Wizard/export suites pass 159 tests. Exported-map full-footprint
  parity across local palettes and separately tiled gutters remain open.
