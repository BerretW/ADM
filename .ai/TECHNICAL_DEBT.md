# Technical debt

This file tracks issues confirmed during the current mission. Verify each
starting observation before treating it as current debt. Every entry must state
severity, cause, workaround, proposed fix, and source/test evidence.

## Open issues

### Terrain per-layer Normal Strength consumer support
- **Severity:** Medium for assets that require matching cross-reader output.
- **Cause:** `ADM_terrain_layer_normal_strength_v1@1.0.0` has a normative
  contract, independent strength and weighted-blend vectors, and structural
  validation. Blender now authors/imports/exports the extension and Cycles
  renders its strength effect. World Tile authors and persists the setting,
  exports it as required data, and renders base-normal strength. Focused export
  tests confirm unchanged Control Map pixels, visual weights, collider
  geometry, and physical face assignments. Cross-reader output is still
  unverified for triplanar projection, anti-tiling, and Detail/Macro normal
  composition.
- **Workaround:** Use the tested base-normal paths in either consumer. Do not
  assume matching output for the unverified projection and composition paths.
- **Next step:** Compare both readers against the reference evaluator for
  triplanar, anti-tiling, Detail/Macro composition, and filtering. Resolve any
  ordering differences without changing the physical-classification path.
- **Evidence:** `adm-standard/extensions/ADM_terrain_layer_normal_strength_v1.md`,
  `adm-standard/tools/test_terrain_layer_normal_strength.py`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/tests/test_draft4.py`, `adm_blender/tests/test_shader_preview.py`,
  `appartus_world_tile/awt/gui/preview_shader.py`,
  `appartus_world_tile/awt/adm_export.py`,
  `appartus_world_tile/tests/test_export.py`,
  `appartus_world_tile/tests/test_terrain_setup.py`, and
  `appartus_world_tile/tests/test_terrain_wizard.py`.

### Terrain Blend Softness consumer parity
- **Severity:** Medium for assets that require identical rendered transition
  weights in both consumers.
- **Cause:** `ADM_terrain_layer_blend_softness_v1@1.0.0` has a normative
  contract, stable reference math, independent vectors, profile validation,
  World Tile authoring/persistence/export/VTK preview, and Blender
  authoring/import/export/save-reload/Cycles preview. Each consumer has a
  render regression, but the VTK and Cycles pixel arrays have not been compared
  directly against a matched fixture.
- **Workaround:** Use the required extension only with the registered
  `adm.terrain.four_layer@2.2.0` profile and supported consumers. Do not assume
  exact cross-reader pixel parity yet.
- **Next step:** Render identical final-weight cases in VTK and Cycles, compare
  output to shared reference values, and retain the physical-assignment
  regression.
- **Evidence:** `adm-standard/extensions/ADM_terrain_layer_blend_softness_v1.md`,
  `adm-standard/tools/test_terrain_layer_blend_softness.py`,
  `adm_blender/core/material_math.py`, `adm_blender/blender/shader_preview.py`,
  `appartus_world_tile/awt/gui/preview_shader.py`,
  `appartus_world_tile/tests/test_terrain_wizard.py`,
  `appartus_world_tile/tests/test_export.py`, and
  `adm_blender/tests/test_shader_preview.py`.

### Terrain Detail Maps consumer support
- **Severity:** Medium for assets that depend on exact filtered mip behavior
  or separately tiled full-footprint gutter continuity.
- **Cause:** `ADM_terrain_detail_maps_v1@1.0.0` now defines ordered layer
  references, role encodings, blend equations, tangent-space BC5/RNM behavior,
  mip generation/filtering, smooth distance fade, and physical independence.
  Renderer-independent math, independent vectors, validation, World Tile
  authoring/persistence/export/rendering, and Blender authoring/import/export
  and Cycles rendering are implemented. Render tests cover both color/scalar
  blend modes, RNM normal composition and zero strength, negative normal-map UV
  scale, camera-distance fade, save/reload, and unchanged visual weights and
  physical assignments.
- **Workaround:** Use the supported required extension for tested sampling and
  authoring paths. Do not rely on exact mip-level parity or separately tiled
  full-footprint gutter continuity until those behaviors have conformance
  evidence.
- **Next step:** Measure minified output and gutter seams across both
  consumers; add explicit mip or shared-page representation only if the
  measured contract requires it. Preserve the current physical/visual
  separation.
- **Evidence:** `adm-standard/extensions/ADM_terrain_detail_maps_v1.md`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/tests/test_draft4.py`,
  `adm_blender/tests/test_shader_preview.py`,
  `appartus_world_tile/tests/test_export.py`,
  `appartus_world_tile/tests/test_terrain_wizard.py`,
  `adm-standard/tools/test_terrain_detail_maps.py`, and
  `adm-standard/fixtures/expectations/terrain_detail_maps_v1.json`.

### Terrain anti-tiling consumer support
- **Severity:** High for assets that require the anti-tiling appearance.
- **Cause:** `ADM_terrain_anti_tiling_v1@1.0.0` now defines deterministic
  cell hashing, four-tap blending, per-tap derivatives, normal-frame
  transforms, parallax order, and physical independence. World Tile now has
  bounded, persisted preview controls and four-tap sampling for layer color,
  scalar, and normal maps. The preview applies per-tap derivatives and normal
  transforms. It now runs an independent Parallax/POM traversal for each tap
  before sampling height, albedo, scalar, and normal maps. Render tests cover
  repeatability, seed-dependent output, both parallax modes, and shared
  source-coordinate continuity across adjacent tile actors. The VTK viewer
  uses source-space positions rather than per-tile UVs for the hash phase.
  ADM export does not emit the extension, and Blender does not render it; the
  Blender validator rejects required instances.
- **Workaround:** Treat the World Tile feature as preview-only. Do not require
  this extension in distributable assets.
- **Next step:** Add export and Blender consumers, then verify camera/LOD
  coverage, floating-origin compensation, per-tap mip selection, and unchanged
  collider assignments. Blender 5.2.3's node-based shader graph exposes no
  XOR or bit-shift operation in `ShaderNodeMath`; approximating the required
  unsigned 32-bit hash with floating-point nodes would fail the reference
  vectors. Keep required instances unsupported until an exact renderer path is
  available.
- **Evidence:** `adm-standard/extensions/ADM_terrain_anti_tiling_v1.md`,
  `appartus_world_tile/awt/gui/preview_shader.py`,
  `appartus_world_tile/tests/test_terrain_wizard.py`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/tests/test_draft4.py`, and
  `adm-standard/tools/test_terrain_anti_tiling.py`.

### Terrain triplanar consumer support
- **Severity:** High for assets that require terrain-wide triplanar sampling.
- **Cause:** `ADM_terrain_triplanar_v1@1.0.0` now specifies projection axes,
  signed right-handed frames, map sampling, normal transforms, Control Map
  ordering, POM order, and physical independence. World Tile now persists
  preview settings and renders object-space triplanar color, scalar, normal,
  height, and per-axis POM samples in the Detailed viewer. A rendered regression
  verifies the UV-to-triplanar change, per-surface scale response, and rejection
  of the unsupported anti-tiling combination. The preview is not ADM extension
  import/export support. Blender has a separate opt-in object-space layer-albedo
  preview with Cycles coverage for layer color, scalar/AO, height, and normal
  maps, including per-layer scale, offset, blend power, and a tilted normal
  frame on signed X/Y/Z projections. It does not implement per-projection POM,
  explicit mip conformance, or Control Map ordering.
  Blender still rejects required
  instances because the extension is intentionally not registered as supported.
- **Workaround:** Treat World Tile triplanar as preview-only. Do not require
  `ADM_terrain_triplanar_v1` in distributable assets. The separate
  `adm.nature.rock.v1` preview does not implement this terrain-wide contract.
- **Next step:** Verify each projection axis, rotated/steep normal frames,
  tangent normals, floating-origin compensation, mip selection, tile
  LOD continuity, per-layer POM ordering, and unchanged Control Map weights.
  Then implement ADM export and full Blender rendering or retain explicit
  unsupported behavior. Blender's current albedo-only preview is not evidence
  of extension conformance.
- **Evidence:** `adm-standard/extensions/ADM_terrain_triplanar_v1.md`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/tests/test_draft4.py`,
  `appartus_world_tile/awt/gui/preview_shader.py`,
  `appartus_world_tile/tests/test_pipeline.py`,
  `appartus_world_tile/tests/test_terrain_setup.py`,
  `appartus_world_tile/tests/test_terrain_wizard.py`,
  `appartus_world_tile/tests/test_export.py`, and
  `adm-standard/tools/test_terrain_triplanar.py`.

### Terrain Control Map consumer support
- **Severity:** High for assets that require texture-driven terrain weights.
- **Cause:** `ADM_terrain_control_map_v1@1.0.0` has a normative contract,
  reference weight/coordinate math, and structural validation for registered
  four-layer profiles and four stable IDs in every mode. World Tile exports
  source-rule maps and bounded external RGBA masks, stores external paths in
  AWTP v14, and previews maps before per-layer parallax. VTK tests cover
  minified filtering and source-rule/external-mask seams at camera scales 18
  through 2,048, requiring active rendered pixels and comparing highly
  minified discontinuities with neighboring local gradients. AWT export now
  creates a shared world-space image per stable four-surface
  palette, so tiles using that palette reference identical image bytes and
  coordinate transforms instead of independent per-tile images. Export
  preflights aggregate dimensions and increments its index format to invalidate
  old per-tile outputs. This removes independent mip-source differences for
  those tiles, but full-footprint rendered conformance, cross-palette seams,
  and separately tiled third-party images remain unverified. Blender imports
  and exports required maps, exposes
  authoring controls, and previews supported modes. Cycles tests cover all six
  weight modes, UV selection, coordinate offsets, translated world positions,
  floating-origin compensation, filtered minification, and an adjacent
  shared-world seam. Blender does not expose exact mip selection, and its
  preview does not implement POM, so per-layer parallax ordering is not
  render-verified. Its Image Texture node applies one wrap mode to both axes.
- **Workaround:** When an imported sampler uses different wrap modes by axis,
  Blender warns and previews normalized vertex weights instead. Treat current
  renderer support as partial.
- **Next step:** Render the exported shared-world maps through the complete
  filter footprint, including adjacent tiles with differing local palettes;
  verify separately tiled images as a distinct input case. The Detailed viewer
  also shows selected final shader weights after Control Map sampling and
  height blending. World Tile VTK and Blender Cycles consume the same 256-by-256
  checker texture on a matched 32-by-32 plane/UV sample grid. Every pixel
  matches the shared 0.5/0.5 vector within 0.02; a direct-array harness reports
  maximum VTK/Cycles difference 0.003323 and mean difference 0.003067, within
  the same 0.02 tolerance.
  AWT export now avoids per-tile mip sources for tiles that use the same local
  palette by referencing one global map and world transform. The ADM extension
  still permits separately tiled images and has no explicit per-level image
  references or maximum-LOD constraint, so those assets need measured
  full-footprint renderer coverage. Do not treat identical source images,
  finite base-level gutters, or a single high-minification test as proof for
  every reader and palette boundary.
  The Blender preview has no POM implementation, so per-layer parallax ordering
  cannot yet be rendered there; do not claim parity until a supported path
  exists.
  Keep collider classification based on authored physical weights and stable
  links. A focused regression confirms that changing an external Control Map
  to assign every visual sample to one surface leaves independently painted
  collision assignments and decoded collider positions/indices unchanged.
- **Evidence:** `adm-standard/extensions/ADM_terrain_control_map_v1.md`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/blender/import_adm.py`, and the focused tests recorded in
  `.ai/TESTS.md`.

### Four-layer palette conflicts
- **Severity:** High for exact representation; approximate mode has measured
  weight loss and does not provide exact five-plus-surface representation.
- **Cause:** A four-layer primitive cannot represent arbitrary five-plus
  simultaneous weights. Palette intersections now reconcile coincident
  positions across primitives, LODs, and tile edges, but can drop substantial
  non-dominant weight to maintain an identical decoded value at each shared
  position.
- **Workaround:** New projects default to strict rejection. Users can opt into
  approximate reduction, which preserves each corner's dominant surface and
  reconciles shared-vertex weights across matching tile/LOD positions. It
  reports mean and maximum total-variation error, plus up to 20 affected
  triangles with dropped per-corner weights and stable surface IDs. Users can
  repair source weights with the existing Map-tab Surface paint tool.
- **Next step:** Compare palette reduction with boundary refinement, Control
  Maps, wider profiles and texture arrays. The Control Map boundary is
  architectural guidance, not a resolution of five-plus-surface
  representation. Spatial-region candidates have been compared on the
  rebuilt reference and noisy 12-tile stress fixture. An albedo-only VTK
  vertex-RGB proxy render measures pixel error for both strategies on both
  assets. Both strategies now also render through the layered VTK shader with
  project textures, height blending and POM on both fixtures. Their pairwise
  image differences are recorded in `.ai/TESTS.md`; they are not ground-truth
  quality errors. Three samples per asset give median export times of 1.187 s
  (reference) and 1.203 s (stress). Measure larger assets before claiming
  scalability or reconsidering face-mask reduction.
- **Evidence:** `appartus_world_tile/awt/adm_export.py` and
  `appartus_world_tile/tests/test_export.py`,
  `adm-standard/extensions/ADM_terrain_surface_v1.md`, and Blender material
  round-trip tests. Rebuilding the reference AWTP
  reproduces 54 conflicts; strict mode writes no tile files; approximate mode
  measures 1.243% mean / 3.922% maximum error and passes duplicate-position
  comparisons across tiles and LODs. The stress fixture records 2,870
  conflicts, 34 palettes, 100% dominant-ID preservation, and exact shared
  positions; export-index v9 fingerprints shared-edge palette inputs and
  selected exports include only adjacent tiles whose seam digest changed. See
  `.ai/TESTS.md`.

### Terrain Macro Color consumer support
- **Severity:** High for assets that require the macro effect.
- **Cause:** `ADM_terrain_macro_color_v1@1.0.0` has a normative contract,
  reference color/coordinate math, profile/image/color-space/sampler
  validation, and independent vectors. World Tile and Blender now author,
import/export, and render the feature; Blender also verifies output against
the reference math and preserves editable settings through save/reload.
World Tile now measures a shared-world map across adjacent tile actors at
magnified and minified views. Exact mip selection, separate-image gutter
handling, parallax ordering, and cross-reader conformance remain unverified.
- **Workaround:** Use Macro Color only with registered four-layer profiles and
  the tested projection and blend modes. Current consumer support is not
  cross-reader certification.
- **Next step:** Verify exact mip/gutter continuity for separately tiled
  images and cross-reader output. World Tile now has rendered evidence for
  adjacent tile continuity and independence from per-layer Parallax/POM;
  Blender's terrain preview still does not implement POM.
- **Evidence:** `adm-standard/extensions/ADM_terrain_macro_color_v1.md`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/blender/import_adm.py`, the focused tests, and the compatibility
  matrix.

### Terrain Macro Normal consumer support
- **Severity:** High for assets that require the macro normal effect.
- **Cause:** `ADM_terrain_macro_normal_v1@1.0.0` has a normative BC5/RNM/frame
  contract, reference math, profile/image/format/sampler validation, and
  independent vectors. World Tile authoring/export/presets and local/shared
  previews are implemented, including BC5 source preservation, reconstructed
  RGB fallback, parallax independence, and unchanged collider assignments.
  Blender authoring/export/save-reload and local/shared RNM previews work for
  rotated surfaces and a fixture with a layer normal on a different UV set.
  Cycles verifies mirrored handedness, zero map-scale components, and
  degenerate UV fallback on aligned and rotated (-Y) surfaces. Blender's native
  tangent fallback diverges from the contract for a degenerate UV frame near
  world +X: it selects -Z where the deterministic contract requires +Z.
  Required `SHARED_WORLD_XZ` import/export now passes round-trip checks for exact
  BC5 primary bytes and reconstructed RGB fallback pixels. World Tile now
  renders a shared Macro Normal map across adjacent tile actors at magnified
  and minified views within the measured seam threshold. Filtered mip/border
  continuity and cross-reader parity remain open.
- **Workaround:** Use `SHARED_WORLD_XZ` for required Macro Normal in Blender.
  Required `LOCAL_UV` data is rejected before scene mutation; its preview is
  available but does not conform for the identified degenerate frame.
- **Next step:** Implement a deterministic local-frame fallback near world
  +X, or retain the import guard if Blender's shader nodes cannot express it.
  Then extend frame, mip/filter, seam, and cross-reader verification.
- **Evidence:** `adm-standard/extensions/ADM_terrain_macro_normal_v1.md`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/blender/import_adm.py`, the focused tests, and the compatibility
  matrix.

### BC5 role-fallback interoperability
- **Severity:** Medium; the normative representation and Blender path are
  implemented, but third-party reader behavior is not verified.
- **Cause:** No independent reader has yet demonstrated role-specific fallback
  selection while preserving the original BC5 and generic fallback paths.
- **Workaround:** Read `ADM_texture_role_fallback_v1@1.0.0`; reject it when the
  extension is listed in `extensionsRequired` but unsupported.
- **Next step:** Verify reconstructed RGB selection, sampler/UV/strength
  behavior, and layered shader use in an independent reader.
- **Evidence:** `adm-standard/extensions/ADM_texture_role_fallback_v1.md`,
  the role-fallback vectors, validator tests, and Blender BC5 round-trip test.

### Preview and renderer limitations
- **Severity:** Medium; CPU composition and missing Blender POM rendering are
  not equivalent to shader execution.
- **Cause:** Existing renderer paths differ in sampling and effect support.
- **Workaround:** Clearly label approximations and rely only on tested actual
  shader previews for effects they implement.
- **Next step:** Extend existing renderers where feasible; verify pixels and
  report remaining backend limits.
- **Evidence:** Previous mission closeout and World Tile tests (archived).

### Opaque extension references
- **Severity:** High when editing/re-exporting data with unknown references.
- **Cause:** Unknown schemas do not identify which values reference ADM objects.
- **Workaround:** Preserve opaque JSON only where supported and reject unsafe
  transformations; never guess references from numeric values.
- **Next step:** Add explicit reference declarations only if justified by
  current formats and tested consumers.
- **Evidence:** Previous mission `.ai/TECHNICAL_DEBT.md` (archived).

### Multiplatform codecs and Blender cycle diagnostics
- **Severity:** Medium to high depending on release target.
- **Cause:** Historical verification was Windows-focused. Blender 5.2.3
  reports dependency cycles when preview drivers target shader-node output
  `default_value` properties and feed back through the node-tree output.
  `_Graph._driver()` and `source()` in
  `adm_blender/blender/shader_preview.py` construct these live preview links.
- **Workaround:** Keep the live drivers and report the warnings; disabling them
  would break preview updates. Do not suppress the diagnostics.
- **Next step:** Find a cycle-free live-update path and verify it against the
  material preview suite before replacing the current driver mechanism. Test
  supported platforms and codecs where available.
- **Evidence:** `adm_blender/blender/shader_preview.py`,
  `adm_blender/tests/test_shader_preview.py`,
  `adm_blender/tests/test_material_height_blender.py`, and `.ai/TESTS.md`.

### Independent terrain collision authoring
- **Severity:** High for terrain collision workflows.
- **Cause:** Independent RTIN collision geometry, a measured vertical-error
  bound, a hard per-tile triangle cap, shared-edge refinement, manifest
  diagnostics, and ADM MESH-collider export now exist. The physical-material
  library, independent manual paint map, stable per-face assignment, automatic
  classification from dominant authored surface weights, selective fingerprints,
  Blender save/reload round trip, collision inspection, and deterministic
  physical-boundary refinement are also implemented. Refinement uses the
  configured RTIN split-edge limit, per-tile triangle cap, and maximum RTIN
  depth. No unresolved defect is currently confirmed in this workflow; broader
  large-world performance and consumer validation remain unverified.
- **Workaround:** Manual paint overrides automatic surface links. A dominant
  surface without a physical link remains unassigned; view-dependent shader
  output is never used for classification.
- **Next step:** Continue broadening tests for independent export, persistence,
  invalid references, selective invalidation, collision inspection, and Blender
  round trips; the broader material and texture mission remains open.
- **Evidence:** `appartus_world_tile/awt/pipeline.py`,
  `appartus_world_tile/awt/adm_export.py`,
  `appartus_world_tile/awt/material.py`, and focused tests in
  `appartus_world_tile/tests/test_pipeline.py`, `test_export.py`, and
  `adm_blender/tests/test_world_tile_collision_blender.py`. See `.ai/TESTS.md`.

### Porosity moisture response
- **Severity:** Low; only affects future consumers that need environmental
  moisture behavior.
- **Cause:** `ADM_terrain_layer_porosity_v1@1.0.0` intentionally records a
  descriptive void fraction only. It does not specify pore connectivity,
  fluid accessibility, wetness inputs, or any visual/physical response.
- **Workaround:** Preserve and display the metadata as authored; do not infer
  wetness, shader output, friction, or gameplay behavior from it.
- **Next step:** If a concrete moisture-response use case is adopted, define a
  separate versioned contract with explicit inputs, equations, bounds, and
  renderer/physics independence before implementing the effect.
- **Evidence:** `adm-standard/extensions/ADM_terrain_layer_porosity_v1.md`,
  `adm-standard/MATERIAL_FEATURE_COMPATIBILITY.md`, and Porosity tests
  recorded in `.ai/TESTS.md`.

### Parallax self-shadow renderer integration
- **Severity:** High for assets that require height-field self-shadowing.
- **Cause:** The versioned direct-light contract, bounded POM/light-ray
  reference evaluator, structural validation, and golden vectors exist.
  Neither World Tile nor Blender renders the effect. The reference contract
  reuses `ADM_material_height_v1` step limits for view-ray intersection and
  keeps separate limits for the light ray. It currently attaches to the single
  material-height POM source; per-layer
  sampling/composition and preview light-direction controls remain unverified.
- **Workaround:** Do not export or require this extension in distributable
  assets. Use POM without self-shadowing until a reader implements the required
  direct-light behavior.
- **Next step:** Implement per-layer visibility before direct-light blending,
  add a user-adjustable preview light direction in World Tile, then implement
  or explicitly reject unsupported Blender render paths. Verify that only the
  target direct term changes and that collider assignments remain identical.
- **Evidence:** `adm-standard/extensions/ADM_parallax_self_shadow_v1.md`,
  `adm_blender/core/material_math.py`,
  `adm_blender/core/validate.py`, and focused reference/validator tests in
  `.ai/TESTS.md`.

### True material displacement geometry support
- **Severity:** High for assets that require actual displaced silhouettes.
- **Cause:** `ADM_material_displacement_v1@1.0.0` defines signed meter-space
  offsets, a maximum bound, deterministic uniform subdivision, baked-state
  handling, per-LOD recomputation, and tile-boundary requirements. Reference
  math, bounds/subdivision budgets, structural validation, and independent
  vectors pass. Neither World Tile nor Blender generates displaced geometry;
  Blender rejects the required extension.
- **Workaround:** Export ordinary geometry without requiring the extension, or
  bake displacement into the render mesh and mark it `DISPLACEMENT_BAKED` with
  `enabled: false`. Create collision geometry as a separate explicit step.
- **Next step:** Implement a bounded offline geometry preview and Blender
  displacement/bake export. Verify changed silhouettes from multiple views,
  displaced normals/tangents, tile/LOD seams, budget failures, and unchanged
  collision meshes and physical assignments.
- **Evidence:** `adm-standard/extensions/ADM_material_displacement_v1.md`,
  `adm-standard/tools/test_material_displacement.py`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`, and
  `.ai/TESTS.md`.

### Material Distance LOD consumer support
- **Severity:** Medium for assets that rely on reduced material sampling at
  distance or smooth visual changes between feature sets.
- **Cause:** `ADM_material_distance_lod_v1@1.0.0` defines an advisory ordered
  band schema, feature preferences, bounded transition widths, and smooth
  crossfade math. Structural validation, feature dependency checks, and
  independent vectors pass. World Tile has no distance-band preview or quality
  policy; Blender has no authoring or Cycles crossfade path.
- **Workaround:** Ignore the optional advisory extension and render the ordinary
  material. Do not treat geometric LOD as equivalent.
- **Next step:** Add World Tile and Blender authoring/persistence, render two
  adjacent quality variants across a matched distance sweep, verify color,
  normal, and layer-weight continuity, and prove physical assignments remain
  unchanged. Allow engine quality policy to prefer a lower-cost feature set.
- **Evidence:** `adm-standard/extensions/ADM_material_distance_lod_v1.md`,
  `adm-standard/tools/test_material_distance_lod.py`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`, and
  `.ai/TESTS.md`.

### GPU texture cross-platform interoperability
- **Severity:** Medium for assets that require a GPU primary or exact mip
  behavior outside the verified Blender/Windows path.
- **Cause:** ADM §8.6–§8.8 defines selected KTX2/DDS subsets, source and mip
  preservation, scalar packing constraints, and renderer-local array use.
  Focused tests cover codec behavior, byte-preserving export, R16 precision,
  and World Tile resource limits, but no independent GPU upload or non-Windows
  implementation has verified the full path.
- **Workaround:** Use the required portable fallback when a reader does not
  advertise the matching GPU texture capability. Do not rely on an
  unverified platform-specific upload path.
- **Next step:** Run official KTX validation and upload fixtures on supported
  target GPUs and at least one non-Windows reader; compare decoded mip/channel
  values and fallback selection without changing physical assignments.
- **Evidence:** `adm-standard/ADM-1.0-SPEC.md` §8.6–§8.8,
  `adm-standard/SPEC_GAPS.md`, `adm_blender/tests/test_gputex.py`,
  `adm_blender/tests/test_texture_formats.py`, and focused World Tile tests.

### Terrain stochastic sampling consumer support
- **Severity:** High for assets that require stochastic terrain appearance.
- **Cause:** The contract, deterministic reference math, independent vectors,
  parameter/profile/stable-ID validation, unsupported-required-reader
  rejection, and a preview-only World Tile authoring/rendering path are
  implemented. The VTK preview shares its four taps across base and Detail
  Maps and evaluates height traversal per tap. Rendered VTK tests cover exact
  tap vectors, compensated floating-origin shifts, and derivative-driven
  minification. Blender's available shader-node path has no exact unsigned
  32-bit XOR/shift implementation for the normative cell hash.
- **Workaround:** Keep World Tile stochastic sampling preview-only; do not
  export it as a required ADM extension. Keep Blender's required-extension
  rejection; do not substitute a floating-point hash.
- **Next step:** Verify complete mip-footprint and terrain/camera LOD behavior.
  Add ADM export only when required consumers can implement the exact extension,
  and provide an exact Blender hash path before enabling Blender authoring or
  required import.
- **Evidence:** `adm-standard/extensions/ADM_terrain_stochastic_sampling_v1.md`,
  its fixtures and runner, `adm_blender/core/material_math.py`,
  `adm_blender/core/validate.py`, `adm_blender/tests/test_draft4.py`,
  `appartus_world_tile/awt/gui/preview_shader.py`, and focused tests in
  `appartus_world_tile/tests/test_terrain_wizard.py` and `test_export.py`.
