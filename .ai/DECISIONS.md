# Mission decisions

Record evidence, consequences, compatibility, and tests for each accepted
decision. Items below are pending investigation unless explicitly marked
confirmed.

## Confirmed constraints
- Work on the actual current checkout; never reset to the external audit
  baseline or discard newer changes.
- Preserve the previous mission history at `.ai/archive/1f5c763/`.
- Do not create a standalone ADM Editor. Extend the existing Blender and World
  Tile authoring applications.
- Keep frozen shader/profile identities and meanings unchanged. New behavior
  must be opt-in and versioned.
- Do not claim renderer support from metadata, reference math, or a skipped
  test. Verify rendered output where the request requires actual rendering.
- Treat the pasted attachment as a read-only source; `.ai/MISSION.md` is its
  working copy.

## Pending audit and design decisions
- Compare full layered-shader output, compatibility and repeated export cost
  for palette strategies before changing the confirmed four-slot architecture.
  The current measurements justify retaining face-mask reduction as the
  existing profile's export strategy; they do not prove universal superiority
  over boundary refinement, wider profiles or texture arrays.
- Audit existing physical material/collider schemas before adding fields or
  registries; avoid duplicate friction/restitution semantics.
- Derive parameter ranges, equations, sampling order, fallbacks and capabilities
  from explicit contracts and reference tests, not renderer assumptions.
- Verify VTK/Blender shader-hook behavior and budgets against actual supported
  runtimes before claiming combinations are supported.

## Evidence log

### BC5 role-specific core-PBR fallback (confirmed)
- Preserve the historical BC5 source and two-channel generic `fallbackSource`.
  Add `ADM_texture_role_fallback_v1@1.0.0` on the texture, mapping
  `CORE_PBR_NORMAL` to a separate same-size lossless RGB PNG.
- The `normalTexture` reference remains authoritative for sampler, UV set, and
  normal strength. Layered shader references continue to sample BC5 primary
  bytes, so one source texture can safely serve both uses.
- The extension is required whenever emitted; readers that do not support the
  role mapping must reject rather than misread the two-channel fallback.
- Validation and reference vectors cover extension structure and BC5 normal
  reconstruction. Blender DDS/KTX2 embedded and external paths preserve exact
  primary bytes, normal sampler/UV/strength, and portable RGB output through
  import/re-export and `.blend` save/reload. Independent-reader rendering
  remains open.

### Four-slot terrain palette architecture (confirmed; M2 renderer comparison remains open)
- Keep the existing four-layer shader profile unchanged. New AWTP projects use
  strict export; legacy AWTP projects without a policy load as approximate to
  preserve their previous export behavior.
- Approximate reduction retains each triangle corner's dominant surface, then
  reconciles the effective weights for shared vertices within each tile LOD.
  Report total-variation weight error; do not describe the result as exact or
  claim general cross-tile/LOD continuity without evidence. The rebuilt
  reference's decoded output does meet a 1% total-variation threshold at
  matching world positions across all tiles and LODs.
- Store identity on each source surface, not in its local material or shader
  slot. Missing legacy IDs derive deterministically from the original name;
  serialized IDs survive renames. `ADM_terrain_surface_v1` carries the
  ordered local-slot-to-global-ID mapping as optional, non-rendering metadata.
- Show a bounded deterministic sample of affected triangles, dropped surface
  IDs and raw per-corner weights. Keep the complete conflict count and
  aggregate total-variation measurements, and direct manual repair to the
  existing Surface paint tool. Do not overload the optional metadata extension
  with weights or physical properties.
- Evidence: `appartus_world_tile/awt/adm_export.py`,
  `appartus_world_tile/awt/project.py`, `appartus_world_tile/awt/material.py`,
  `adm-standard/extensions/ADM_terrain_surface_v1.md`, and the World Tile and
  Blender identity round-trip tests.
- Rebuilding `reference_project/advanced_reference.awtp` produces 54 conflicts
  in `x000_y001` (18 per LOD). Strict mode rejects before tile writes.
  Approximate mode affects 100 vertex instances at 1.243% mean and 3.922%
  maximum total-variation error; decoded shared positions agree across
  primitives. The checked-in prebuilt PLYs showed zero conflicts because they
  are stale relative to the AWTP rebuild, not because the historical conflict
  report was stale.
- Architecture: retain four local slots and stable global surface IDs. Use
  face-mask palette selection with deterministic packing for the current
  profile; use Control Maps to reduce dependence on vertex density within
  those four slots, not to represent five or more active surfaces. Keep
  physical-boundary refinement separate from visual blending. Do not adopt
  wider profiles or texture arrays without a new versioned contract and
  verified reader support.
- Evidence: on the rebuilt reference, face-mask selection uses 9 material
  palettes, with 1.243% mean and 3.922% maximum error on affected vertices
  and 100% dominant-surface retention. Spatial regions use 17/16/16 palettes
  and measure 2.215% mean / 9.804% maximum error. On the noisy 12-tile stress
  asset, face-mask uses 34 palettes, retains all dominant samples, and
  measures 7.158% / 65.098% mean/max error. Spatial regions use 32/30/27
  palettes, retain fewer dominant samples, and measure 7.929-8.273% /
  83.137-90.588% mean/max error. Three export samples have median duration
  1.187 s and 1.203 s for reference and stress respectively. Albedo-only VTK
  proxy renders also favor face-mask output on both fixtures.
- Limitation: this is a decision to retain the current architecture, not a
  claim that it is optimal for every terrain. Full layered-shader renders with
  height blending and parallax, plus larger-scale export-cost comparisons,
  remain verification tasks.

### Physical surface type metadata (implemented; M3 complete)
- Preserve `ADM_physical_surfaces_v1` unchanged for its registered reaction
  profiles, collider defaults, and per-triangle stable references. Add
  `ADM_physical_surface_types_v1` as an additive contract for descriptive type,
  subtype, tag, and author description fields on existing `physicalMaterials`.
- Keep friction and restitution as the only serialized physical coefficients.
  Physical type classification is independent of visual materials and does not
  cause gameplay or simulation behavior.
- Use a machine-readable registry for built-in `adm.physical.*.v1` types,
  subtypes and tags. Accept custom `org.<reverse-domain>.<name>.vN` IDs;
  preserve unknown IDs and resolve unknown types to the registered unknown
  fallback rather than rewriting the serialized ID.
- Require the additive extension in both `extensionsUsed` and
  `extensionsRequired` whenever semantic fields are present.
- Evidence: `adm_blender/core/physical_surface_registry.json`,
  `adm-standard/extensions/ADM_physical_surface_types_v1.md`,
  `adm_blender/core/validate.py`, Blender properties/import/export, focused
  validator tests, and Blender save/reload round-trip tests.
- `query_physical_material` resolves a collider's default record or a
  triangle-specific override in primitive index order; visual slots never
  participate. The validator suite covers override precedence and invalid
  triangle indices.
- World Tile's physical-material library and independent paint map are now
  implemented. Paint is sampled at collision-triangle centroids and exported
  as stable per-face IDs, independently of visual terrain painting. The
  physical map does not affect the visual rules digest.

### Automatic terrain physical classification (implemented; M3 complete)
- Store an optional physical-material ID on each stable terrain surface. The
  collision PLY carries the same quantized authored surface weights used by the
  terrain build; export sums the three vertex weights per collision triangle and
  selects the largest total, with `argmax`'s stable lowest-index tie break.
- The selected surface's physical-material link supplies the automatic
  assignment. A missing link leaves the triangle unassigned. Manual paint
  overrides automatic classification; paint value `255` means use the automatic
  mapping. No final color, camera, lighting, LOD shader output, parallax, or
  other view-dependent effect participates.
- Record each tile's dominant collision surfaces in manifest v4 so physical
  fingerprints include only mappings and material records that can affect that
  tile. Keep visual fingerprints independent of physical links and continue to
  invalidate only relevant tiles. AWTP v12 and preset v6 preserve the links.
- Evidence: focused World Tile tests verify dominant-weight assignment, manual
  override, unlinked-surface behavior, persistence, presets, and selective
  invalidation. A generated tile with automatic, manual, and unassigned faces
  passes Blender import/save/reload/re-export.
- The 3D viewer switches between render and collision meshes rather than
  overlaying them. Collision faces use deterministic ID-derived colors and
  report material identity on hover. Cap inspection at 250,000 triangles and
  256 MiB per mesh; resolve collision files under the build directory.

### Independent World Tile collision meshes (implemented; M3 complete)
- Generate collision geometry independently from visual LODs and surface
  weights using the heightmap's RTIN error hierarchy. A collision error of
  `0` disables the optional path; positive values impose a measured vertical
  error bound.
- Preflight the extracted collision geometry against a hard per-tile triangle
  cap and fail explicitly when the bound and cap cannot both be met; do not
  silently relax either constraint. Collect boundary vertices from each tile,
  union them on the shared global grid, and propagate the required splits
  before generating the final per-tile meshes.
- Store collision PLYs separately from render LODs and export them as ADM
  `MESH` colliders. Automatic classification uses stable authored collision
  surface weights and explicit surface-to-physical-material links, not
  view-dependent rendered output. Manual paint overrides those assignments;
  triangles without a linked surface remain unassigned.
- Persist settings, physical paint, surface links, and the physical-boundary
  split-edge target in AWTP v12, preserving formats 2–11. Manifest v5 adds the
  physical-boundary edge target while retaining the v4 dominant-surface
  metadata and loading compatibility for prior manifests.
  Include collision and tile-local physical digests in export fingerprints so
  Export Changed responds only to relevant changes.
- Evidence: `appartus_world_tile/awt/pipeline.py`,
  `appartus_world_tile/awt/adm_export.py`, `appartus_world_tile/awt/project.py`,
  World Tile GUI/CLI, and the focused pipeline/export/project tests recorded
  in `.ai/TESTS.md`. Blender import, save/reload and re-export are covered by
  `adm_blender/tests/test_world_tile_collision_blender.py`.
- Physical-boundary refinement classifies automatic faces from the summed
  authored triangle weights and manual paint at triangle centroids; it refines
  mixed assignments until the configured RTIN split-edge size is met. The
  existing per-tile triangle cap and RTIN depth provide hard resource limits;
  deterministic tests cover automatic/manual boundaries and shared tile seams.

### Control Map boundary and contract (M2 decision confirmed; M4 started)
- Keep four local layer slots mapped in stable order to global surface IDs.
  Texture-driven Control Maps remove dependence on mesh vertex density, but
  they do not increase the representable layer count or exactly encode five or
  more simultaneously active surfaces.
- Define Control Map weights before per-layer projection, parallax, and height
  blending. The extension requires stable four-ID mappings in every mode,
  accepts only registered four-layer terrain shader profiles, and requires
  linear sampled data, bounded coordinate transforms, normalized weights,
  deterministic fallbacks, and shared border/mip behavior.
- Control Map v1 accepts only registered `adm.terrain.four_layer` 1.0.0,
  2.0.0, 1.1.0, and 2.1.0 profiles and `adm.pbr.layered@2.1.0`.
  Every mode, including `VERTEX_ONLY`, requires all four stable IDs.
- Keep collision classification separate. Any future Control Map-based
  authoring classifier must consume raw camera-independent weights and bake
  stable collision assignments; it must not read final color or view-dependent
  shader output.
- Evidence: `adm-standard/extensions/ADM_terrain_control_map_v1.md`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`, and
  `adm-standard/fixtures/expectations/terrain_control_maps_v1.json`.
- Consequences: unsupported readers must reject required extension data.
  Blender preserves and previews this extension for supported settings, while
  unsupported axis-specific wrap modes fall back to vertex weights with a
  warning. World Tile exports opt-in maps from the
  original height samples, road-graded height field, and current surface rules.
  The build manifest fingerprints source samples; changing them requires a
  rebuild before map export, while changing map resolution does not rebuild
  geometry. Exported maps use local four-slot ordering with unused IDs padded
  deterministically and zero-weight channels; each tile is bounded to
  16,777,216 aggregate palette texels.
- Keep collider classification unchanged by visual Control Maps. Collision
  assignments continue to use stable surface links and manual physical paint;
  they do not consume generated texture weights, rendered colors, camera data,
  or view-dependent shader effects.
- Consequences: World Tile now has source-rule export and external RGBA mask
  import with four stable-ID channel assignments, AWTP v14 path persistence,
  export, and an opt-in Detailed preview that samples maps before per-layer
  parallax and height blending. External image bytes remain external to the
  project file. VTK tests cover source-rule and external-mask seam pixels at
  magnified and high-minification scales, and generated maps use clamp-to-edge
  sampling. The high-minification source-rule test compares the seam jump with
  the adjacent local gradient to avoid mistaking a real painted transition for
  a seam. ADM export now creates a world-space Control Map per stable
  four-surface palette and shares its sidecar image and world mapping across
  tile documents using that palette. The output-size preflight and export-index
  version change prevent oversized partial output and stale per-tile maps.
  Full-footprint rendered conformance, cross-palette seams, and separately
  tiled third-party maps remain open.
  The height-blend preview renders and tests per-layer shader base/final weights
  and parallax offsets. The Detailed viewer also renders a selected final
  shader-weight channel after Control Map sampling and height blending. Manual
  map painting and parallax behavior at tile borders remain open.
  Blender imports/exports required Control Maps, exposes authoring settings and
  stable layer IDs, and has Cycles pixel tests for all six modes with UV
  sampling, UV0/UV1 selection, coordinate offsets, and a world-planar
  XZ/origin sample. Cycles also verifies translated world positions, a
  compensating floating-origin shift, filtered minification, and an adjacent
  shared-world mesh seam. World Tile VTK and Blender Cycles now sample the same
  256-by-256 linear red/green checker on a 32-by-32 plane/UV grid. Both compare
  every pixel against the linear 0.5/0.5 vector at 0.02 tolerance; Blender's
  mean is 0.499749/0.500251. The standalone
  `adm-standard/tools/test_control_map_reader_parity.py` harness also compares
  the raw two-channel arrays directly; the measured maximum difference is
  0.003323 and the mean is 0.003067, within the shared 0.02 tolerance.
  Blender Cycles additionally renders adjacent world-planar tiles from one
  highly minified shared 256-by-256 Control Map; each edge sample matches the
  balanced 0.5/0.5 vector within 0.02. This covers one shared-image filter
  footprint, not every mip level, cross-palette boundary, or separately tiled
  input.
  Explicit Blender mip selection and per-layer POM ordering remain open because
  Blender's current preview does not expose mip levels or implement POM.
  The wider M2 comparison of palette reduction, boundary refinement, Control
  Maps, wider profiles, and arrays remains open.

### Terrain-wide triplanar (contract adopted; consumers partial)
- Use object-space source positions and the v1 signed, right-handed X/Y/Z
  projection frames, weighted by normalized geometric-normal components.
  Preserve Control Map sampling before projection, per-axis map derivatives,
  per-axis parallax/POM traversal, and tangent-normal transformation.
- Keep the initial World Tile implementation preview-only. Its AWTP/preset
  settings do not imply ADM extension support; do not mark the extension
  required or export it until Blender and ADM import/export have conforming
  consumers.
- Do not combine triplanar with preview anti-tiling until the composition is
  specified and rendered. Never use triplanar results, final color, or
  view-dependent outputs for physical classification or collider generation.
- Evidence: `adm-standard/extensions/ADM_terrain_triplanar_v1.md`,
  `appartus_world_tile/awt/gui/preview_shader.py`, project/preset tests, and
  the Detailed VTK render regression in `appartus_world_tile/tests/`.
- Consequences: project and preset settings round-trip, and the Detailed
  preview renders projection and per-surface scale changes with per-axis POM.
  A two-actor shared-source seam test passes at magnified and minified scales.
  Blender has an opt-in, preview-only object-space layer-map path with Cycles
  coverage for color, scalar/AO, height and normal sampling, per-layer scale,
  offset, blend power, signed X/Y/Z projection/normal frames, and a tilted
  normal. That property is not exported and does not implement per-projection
  POM. Terrain-tile LOD/floating-origin continuity, filtered mip behavior, and
  unchanged Control Map weights remain open. An export snapshot confirms
  unchanged collider geometry and assignments when World Tile preview settings
  change. ADM extension export and full Blender rendering remain open; the
  preview does not qualify as extension support.

### Terrain Macro Color contract (M4 contract adopted; World Tile partial)
- Apply the map after per-layer linear albedo sampling and final Control Map/
  height weights, before weighted layer combination. Support local UV and
  shared world-XZ projection; parallax must not shift macro coordinates.
- Decode RGB from sRGB to linear. `MULTIPLY` ignores alpha; `TINT` uses alpha
  as multiply coverage; `LERP` interpolates base albedo toward macro color using
  alpha coverage. `strength * layerInfluence[i]` gates each layer.
- A missing map, zero strength, or zero layer influence leaves albedo unchanged.
  White is neutral for `MULTIPLY` and `TINT`; zero alpha is neutral for `TINT`
  and `LERP`.
- Only registered four-layer terrain profiles and four stable surface IDs are
  valid. Macro Color changes rendered albedo only and never participates in
  collision classification or collider generation.
- Evidence: `adm-standard/extensions/ADM_terrain_macro_color_v1.md`,
  `adm_blender/core/material_math.py`, the validator, and independent vectors
  in `adm-standard/fixtures/expectations/terrain_macro_color_v1.json`.
- Consequences: World Tile stores the map path and settings in AWTP v15,
  fingerprints the source, authors local/shared projection and blend controls,
  and exports the required extension with four stable IDs. When a palette has
  fewer than four active layers, the exporter pads its local IDs
  deterministically while keeping unused weight channels zero. The Detailed
  VTK preview renders both projections and all blend modes; regression tests
  confirm neutral behavior and unchanged exported weights and collider
  assignments. Blender imports and exports required Macro Color data, preserves
  texture/sampler references and stable IDs, exposes authoring settings, and
  renders local-UV/shared-world-XZ projection with all three blend modes.
  Cycles pixels match the independent linear reference math, and import/export
  plus `.blend` save/reload tests preserve settings and texture references.
  The preview uses a dedicated sRGB, channel-packed image so RGB remains
  independent of alpha coverage. Tile-edge mip/gutter continuity,
  parallax-ordering, and cross-reader output remain unverified.

### M2 palette policy with future Control Maps (architectural decision confirmed)
- Preserve four local visual slots and their stable global surface-ID mapping
  for existing profiles. Keep strict/approximate face-mask reduction as the
  export strategy when more than four surfaces compete for a primitive; report
  measured loss rather than claiming exact representation.
- Use Control Maps to remove dependence on vertex density and improve
  within-palette interpolation only. Their four channels map to the same four
  stable IDs; Control Maps do not solve five-plus simultaneous surface weights.
- Keep boundary refinement for independent physical collider assignments and
  geometry. It cannot replace visual material blending or increase the
  representable visual palette.
- Treat texture arrays as resource packing, not a semantic expansion of
  surface slots. Do not select wider profiles until compatibility and runtime
  costs are measured against the actual multi-tile fixtures.
- Maintain physical classification from stable authored, camera-independent
  weights and explicit physical references. Macro color/normal, lighting,
  parallax, and other view-dependent shader outputs never participate.
- At coincident mesh positions, intersect the permitted local palettes across
  incident faces, LODs, and tile edges before encoding `COLOR_1`. Preserve the
  dominant stable surface and report any additional total-variation loss.
  Fingerprint each tile's shared-edge palette support so Export Changed updates
  only tiles whose seam inputs changed; selected exports include affected
  neighbors.
- Evidence: on the rebuilt reference, face-mask export uses 9 palettes and
  measures 1.173% mean / 3.922% maximum affected-vertex total-variation error;
  spatial regions at 4/8/16 m use 17/16/16 palettes and measure 2.215% mean /
  9.804% maximum. On the 12-tile noisy-biome stress asset, face-mask export
  uses 34 palettes and preserves all 10,901 emitted dominant-surface samples;
  affected-vertex error is 7.158% mean / 65.098% maximum. Spatial regions at
  4/8/16 m use 32/30/27 palettes, preserve 9,532/9,581, 9,538/9,581, and
  9,550/9,581 source-vertex dominant samples, and measure 8.273%/8.129%/7.929%
  mean and 83.137%/90.588%/90.588% maximum affected-vertex error. All 8,961
  face-mask coincident-position comparisons across primitives, LODs, and tiles
  agree exactly after shared-palette intersection.
- Evidence: albedo-only VTK vertex-RGB renders compare face-mask output and
  the 8 m region candidate with the source weights. On the stress asset, mean
  absolute RGB error is 0.825/1.543 levels (95th-percentile per-pixel maximum
  error 9/14; changed pixels 14.91%/17.28%). On the reference asset it is
  0.004/0.006 levels (changed pixels 0.62%/0.63%). These proxy renders omit
  layered textures, height blending, normals, and parallax. A full layered
  VTK comparison now renders both strategies with project textures, height
  blending, and POM. Pairwise mean absolute RGB difference / changed-pixel
  fraction is 0.019 / 3.44% on the reference and 0.292 / 15.53% on the stress
  asset; stress p95 per-pixel maximum difference is 3 levels. These are
  strategy-to-strategy differences, not errors against an ideal full-weight
  reference render. Three export runs per asset have median times of 1.187 s
  for the 1,767,152-byte reference and 1.203 s for the 969,408-byte stress
  export. These small-asset timing samples do not establish scalability.
  Control Map v1,
  boundary-refinement behavior, and physical-classification regressions
  establish their distinct roles.
- Consequence: shared-position seams are now reconciled without widening
  frozen four-slot profiles. The spatial-region candidate is not adopted:
  it reduces palette count on the stress asset but worsens dominant-ID
  retention, weight error, and proxy pixel error; it also uses more palettes
  and has greater weight error on the reference. The required layered-shader
  comparison is complete, but its pairwise pixel differences do not determine
  which strategy is closer to an ideal render. Larger-scale export-cost
  behavior remains unmeasured. Do not expand the four-slot profile based on
  these two assets.

### Terrain Macro Normal contract (M4 contract adopted; consumers pending)
- Sample local UV or shared world-XZ, always in linear data. GPU sources are
  BC5 UNORM; portable normal images are lossless PNG.
- Reconstruct tangent-space Z from clamped BC5 XY, apply bounded strength and
  four stable per-layer influences, transform each layer normal into the
  common projection frame, compose with RNM, then combine with final terrain
  weights after Control Map and height blending.
- Define deterministic derivative frame fallback, handedness, RNM singularity,
  zero-result, and unavailable-map behavior. Macro Normal affects rendered
  normals only.
- Physical classification and collision generation remain independent of
  Macro Normal, final color, lighting, camera, parallax, and other view effects.
- Evidence: `adm-standard/extensions/ADM_terrain_macro_normal_v1.md`,
  `adm_blender/core/material_math.py`, validator tests, and independent
  vectors in `adm-standard/fixtures/expectations/terrain_macro_normal_v1.json`.
- Consequences: World Tile authoring/export/preset and preview integration are
  implemented; Blender authoring/export/save-reload and RNM preview are
  implemented, including rotated surfaces and a different-UV layer-normal
  fixture. Cycles verifies mirrored handedness, zero scale components, and
  degenerate UV fallback on aligned and rotated surfaces. A separate
  near-world-X degenerate case differs from the normative fallback, so required
  `LOCAL_UV` import remains rejected before scene mutation; required
  `SHARED_WORLD_XZ` import is enabled. Shared-world BC5 round-trip tests preserve
  the exact GPU primary and verify reconstructed RGB fallback pixels.
  World Tile now passes a shared-world adjacent-tile render at magnified and
  minified views. Filtered border/mip behavior, Blender tile continuity, and
  cross-reader parity remain open. Physical classification remains independent
  of all Macro Normal effects.

### World Tile anti-tiling preview (partial consumer support)
- Keep the anti-tiling preview opt-in and separate from physical classification.
  Persist seed and cell size in AWTP, but label these controls preview-only
  because ADM export and Blender consumption are not implemented.
- Apply deterministic four-tap sampling to layer color, scalar, and normal
  maps; transform each tap's screen derivatives for mip selection and each
  tangent normal through the inverse cell transform. When per-layer height is
  active, traverse Parallax/POM independently for each tap before sampling the
  remaining maps.
- Evidence: `appartus_world_tile/awt/gui/preview_shader.py`,
  `appartus_world_tile/awt/material.py`, and rendered seed/determinism plus
  parallax-mode tests in `appartus_world_tile/tests/test_terrain_wizard.py`.
- Consequences: the VTK detailed preview can demonstrate anti-tiling without
  implying that saved ADM assets carry or render it. Camera/LOD/tile seams,
  exporter support, and Blender rendering remain open.

### Terrain Detail Maps contract adopted (consumer integration partial)
- Apply each layer's detail albedo, normal, and roughness before Control Map
  or height-based layer blending. Detail strength and camera-distance fade
  affect sampled material channels only; they never modify layer weights.
- Use sRGB-to-linear albedo blending, linear roughness blending, and BC5
  tangent-space normal reconstruction followed by RNM in the layer's base
  tangent frame. Missing maps and zero strength are neutral.
- Specify linear filtering and a full derivative-selected mip chain. Generate
  albedo mips in linear space, average and renormalize normal vectors, and
  average roughness as a linear scalar.
- Required data is now supported by the ADM validator, World Tile exporter,
  and Blender importer/exporter. Keep physical collider assignments based on
  camera-independent authored data and stable surface links.
- Evidence: `adm-standard/extensions/ADM_terrain_detail_maps_v1.md`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  independent vectors and focused tests.
- World Tile persists Detail Maps in projects and presets, exports ordered
  required references, and renders albedo, roughness, RNM normals, and camera
  fade before weighted layer combination. Blender authors and round-trips the
  same map roles and transforms, renders both albedo/roughness blend modes,
  RNM normals, negative UV scale, and camera-distance fade, and preserves
  settings through `.blend` save/reload.
- A World Tile export regression confirms Detail Maps do not change Control
  Map pixels, `COLOR_1` weights, collision geometry, or physical face IDs.
- Consequences: required extension support is implemented for the tested
  paths. Exact mip/filter response, full-footprint separately tiled gutters,
  and cross-reader filtered parity remain open; do not claim those behaviors
  from the current linear-filter previews.

### Per-layer Normal Strength contract adopted (AWT and Blender integration verified; parity pending)
- Keep frozen shader profiles unchanged. The additive
  `ADM_terrain_layer_normal_strength_v1` extension binds four strengths to the
  ordered stable surface IDs of a registered four-layer terrain profile.
- Scale each decoded base tangent normal's X and Y by its layer strength, keep
  Z unchanged, and normalize before Detail Normal/Macro Normal composition and
  weighted layer blending. A missing map is neutral; a zero-length result
  falls back to +Z.
- Normal Strength is visual-only. It cannot change Control Map weights,
  collision data, stable IDs, or physical classification.
- Structural validation and independent reference vectors are implemented.
- Blender now lists the extension as supported and authors, imports, exports,
  saves, reloads, and Cycles-renders the tested base-normal strength paths.
  World Tile authors and persists the value, exports the required extension,
  and renders base-normal strength including the neutral zero-strength case.
  AWT export tests preserve Control Map pixels, visual weights, collider
  geometry, and physical face assignments when the extension is enabled.
- Cross-reader output remains unverified for triplanar projection,
  anti-tiling, and Detail/Macro normal composition. Do not claim parity until
  both readers are compared against the reference evaluator for these paths.
- Evidence: `adm-standard/extensions/ADM_terrain_layer_normal_strength_v1.md`,
  its expectation vectors and reference test, `adm_blender/core/material_math.py`,
  `adm_blender/core/validate.py`, `adm_blender/tests/test_draft4.py`, and
  `adm_blender/tests/test_shader_preview.py`,
  `appartus_world_tile/awt/gui/preview_shader.py`,
  `appartus_world_tile/awt/adm_export.py`, and focused World Tile render/export
  and preset tests.

### Per-layer Blend Softness contract adopted (renderer pixel parity pending)
- Keep existing four-layer shader profiles frozen. The additive
  `ADM_terrain_layer_blend_softness_v1@1.0.0` extension is required with
  `adm.terrain.four_layer@2.2.0` and binds four softness values to the ordered
  stable surface IDs.
- Normalize final weights after existing height blending, then apply
  `alpha_i = 1 / (1 + softness_i)` in log space and renormalize. Use stable
  input normalization and max-subtracted log-sum-exp; zero weights and the
  all-zero first-layer fallback remain unchanged.
- Blend Softness is visual-only. It does not change Control Map sampling,
  authored masks, collision geometry, collider materials, or physical
  classification.
- World Tile authors and persists the setting in AWTP v19 and terrain
  presets, exports the required extension, and applies softness after height
  blending. Blender authors, imports, exports, preserves `.blend` settings,
  validates the extension, and Cycles-renders the final-weight effect.
- Focused export tests preserve Control Map input data and physical
  assignments. Direct rendered-pixel parity between VTK and Cycles remains
  unverified; do not claim cross-reader parity until both outputs are compared
  against the same vectors.
- Evidence: `adm-standard/extensions/ADM_terrain_layer_blend_softness_v1.md`,
  `adm-standard/fixtures/expectations/terrain_layer_blend_softness_v1.json`,
  `adm-standard/tools/test_terrain_layer_blend_softness.py`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`,
  `adm_blender/blender/shader_preview.py`,
  `appartus_world_tile/awt/gui/preview_shader.py`,
  `appartus_world_tile/awt/adm_export.py`, and focused renderer, export, and
  persistence tests.

### Per-layer Porosity contract adopted (metadata-only; moisture response open)
- Define `ADM_terrain_layer_porosity_v1@1.0.0` as optional descriptive
  dimensionless void-fraction metadata in `[0,1]`, mapped to ordered stable
  surface IDs on a registered four-layer terrain profile.
- List it in `extensionsUsed`, never `extensionsRequired`. It has no shader
  equation or physical meaning and must not affect Control Map weights,
  rendering, friction, restitution, collider geometry, or classification.
  Therefore no rendering/effect reference evaluator is appropriate; the
  validator and descriptor vectors are the reference behavior.
- Moisture response is outside this contract. Do not infer pore connectivity,
  fluid accessibility, wetness, or gameplay behavior from the stored value;
  any future response needs a separate versioned contract.
- World Tile defaults Porosity to disabled/zero, persists it in AWTP v20 and
  preset v11, and exports optional values in each local palette's stable-ID
  order. Blender authors, imports, exports, and saves/reloads values; Cycles
  output remains identical when the metadata is enabled.
- Evidence: `adm-standard/extensions/ADM_terrain_layer_porosity_v1.md`,
  its expectation vectors and reference test, `adm_blender/core/validate.py`,
  `adm_blender/tests/test_draft4.py`,
  `adm_blender/tests/test_shader_preview.py`,
  `appartus_world_tile/awt/material.py`,
  `appartus_world_tile/awt/adm_export.py`, and focused GUI, persistence,
  Control Map, and collider regressions.

### Parallax Self-shadowing contract adopted (renderer support pending)
- Define `ADM_parallax_self_shadow_v1@1.0.0` as required, direct-light-only
  visibility from an existing POM intersection. Reuse
  `ADM_material_height_v1` sampling and its sampler/UV rules; do not duplicate
  height texture or parallax fields.
- Bound the view-ray march using `pomMinSteps`/`pomMaxSteps` from
  `ADM_material_height_v1`, and the independent light-ray march using this
  extension's `minSteps`/`maxSteps`; both limits are capped at 256. Clamp grazing-light travel with
  `minimumLightZ`, cap UV displacement to the existing parallax scale, and
  apply normalized-depth bias before treating a sample as an occluder. Missing
  height, disabled use, zero strength/scale, and below-horizon light are
  neutral.
- Apply visibility to each layer's direct contribution before final layer
  composition. Do not darken emission, albedo, ambient occlusion, indirect
  lighting, or unrelated lights. Collision data remains independent.
- Do not advertise reader support until rendered direct-light, multi-layer,
  missing-height, and physical-independence tests pass. Blender currently
  rejects the required extension; World Tile has no implementation yet.
- Evidence: `adm-standard/extensions/ADM_parallax_self_shadow_v1.md`,
  `adm-standard/fixtures/expectations/parallax_self_shadow_v1.json`,
  `adm-standard/tools/test_parallax_self_shadow.py`,
  `adm_blender/core/material_math.py`, `adm_blender/core/validate.py`, and
  focused material-math and validation tests.

### True material displacement contract adopted (geometry support pending)
- Define `ADM_material_displacement_v1@1.0.0` as signed, linear-channel
  displacement in meters along each base triangle's outward geometric normal.
  Apply inversion before the reference-height subtraction, then clamp the
  signed result to the declared maximum.
- Subdivide triangles uniformly before sampling, with a fixed maximum level
  and per-primitive triangle budget. Recompute each LOD from its own base
  geometry, require matching boundary samples and subdivision points across
  adjacent tiles, and reject when a reader cannot meet those requirements.
- A `DISPLACEMENT_BAKED` material state requires `enabled: false`; duplicate
  materials when baked and unbaked primitives differ. This prevents a reader
  from applying the same displacement twice.
- Expand bounds conservatively by the maximum displacement. Rebuild normals
  and required tangents from displaced render geometry. Never alter collision
  geometry or physical assignments; a matching collider is a separate
  authoring operation.
- Keep the required extension unsupported in Blender and World Tile until
  geometry rendering/baking, silhouette, tile/LOD, and collider-independence
  tests pass.
- Evidence: `adm-standard/extensions/ADM_material_displacement_v1.md`,
  `adm-standard/fixtures/expectations/material_displacement_v1.json`,
  `adm-standard/tools/test_material_displacement.py`,
  `adm_blender/core/material_math.py`, and the focused validator/math tests.

### Material Distance LOD contract adopted (renderer support pending)
- Treat the ordered distance bands as advisory material-feature preferences,
  not hard engine commands or geometry LOD settings. Start at zero, keep bands
  contiguous, allow at most eight bounded bands, and use the final band beyond
  its declared end.
- Crossfade adjacent feature sets only over an explicit positive transition
  width when they differ. Blend final linear-light output, normalized normals,
  and corresponding layer weights; keep stable surface-ID order and physical
  assignments unchanged.
- Keep the extension in `extensionsUsed` but out of `extensionsRequired`.
  Readers may ignore it or make their own quality-policy choices without
  changing the asset's underlying material definition.
- Evidence: `adm-standard/extensions/ADM_material_distance_lod_v1.md`,
  `adm-standard/fixtures/expectations/material_distance_lod_v1.json`,
  `adm-standard/tools/test_material_distance_lod.py`,
  `adm_blender/core/material_math.py`, and focused validation tests.

### GPU texture resource architecture adopted
- Keep ADM GPU sources as individual 2D images; do not add texture arrays,
  cubemaps, or 3D images to the wire format. A renderer may use arrays only as
  an internal optimization, with compatibility checked across dimensions,
  encoding, color interpretation, mip chain, channel role, and sampling.
- Preserve compatible, unchanged GPU source bytes and mip chains by default.
  Do not silently quantize R16 or multichannel 16-bit data, discard mips, or
  reuse a preserved source after image pixels change. Requested conversion and
  precision loss must be explicit.
- Internal scalar packing must preserve decoded values, use matching
  dimensions, and never resample or mutate ADM sources. Keep incompatible
  resources separate.
- Runtime budgets are implementation-specific. A reference preview must
  disclose memory or texture-unit exhaustion with an actionable diagnostic;
  it must not omit visual inputs or alter material capacity or physical
  classification to fit.
- Evidence: `adm-standard/ADM-1.0-SPEC.md` §8.6–§8.8,
  `adm_blender/tests/test_texture_formats.py`,
  `adm_blender/tests/test_gputex.py`, and World Tile scalar-packing/budget
  tests in `appartus_world_tile/tests/test_terrain_wizard.py`.

### Terrain stochastic sampling contract adopted (World Tile preview partial)
- Define stochastic sampling as an additive, material-scoped optional visual
  contract rather than changing frozen shader profile identities. Use four
  deterministic translation-only taps, smooth weighted blending, per-tap
  derivatives, normalized tangent-space normals, and a bounded untransformed
  sample crossfade.
- Apply the transform after existing per-layer UV scale and before parallax,
  height blending, and other per-layer texture effects. Every map for a layer
  shares the taps and weights. Keep Control Map inputs and all physical
  classification and collider outputs independent of the visual sampling.
- Use the shared exact unsigned GLSL cell-hash helper in the World Tile
  preview; do not approximate the unsigned 32-bit hash with Blender float
  nodes. World Tile's preview is not an ADM consumer and does not imply export
  support. Blender rejects required instances until an exact render path exists.
- Evidence: `adm-standard/extensions/ADM_terrain_stochastic_sampling_v1.md`,
  its independent vectors, `adm_blender/core/material_math.py`, and
  `adm_blender/core/validate.py`. World Tile authoring/rendering lives in
  `appartus_world_tile/awt/material.py` and
  `appartus_world_tile/awt/gui/preview_shader.py`; focused VTK/export tests
  verify seed behavior, signed-cell GPU tap output against independent
  reference vectors, seams, floating-origin compensation, derivative-driven
  minification, Control Map image stability, and collider independence.
  Complete LOD/mip-footprint conformance, ADM export, and Blender rendering
  remain open.
