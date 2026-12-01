# Mission checklist

Source: [MISSION.md](MISSION.md). Check an item only after implementation and
its required verification are recorded in [TESTS.md](TESTS.md). A planned
design, metadata-only support, or skipped test does not count as completion.

## M1 - Baseline and persistent state
- [x] Record current baseline, preserve worktree changes, and verify dependencies.
- [x] Archive the previous `.ai` mission history without losing its records.
- [x] Establish the World Tile regression baseline and maintain mission state.

## M2 - Terrain palette consistency (P0)
- [x] Separate global surface identity from local palette/material slots.
- [x] Exercise face-mask reduction on shared-edge, tile/LOD, irregular-edge,
      noisy-biome transitions; record palette count, decoded-weight error,
      dominant identity preservation, and export cost.
- [x] Compare face-mask and spatial-region palettes on the rebuilt reference
      and 12-tile stress assets; record weight, dominant-ID, boundary, and
      albedo-proxy pixel-error measurements.
- [x] Repeat export-cost measurements three times on each of the reference and
      stress assets; record medians and output sizes.
- [x] Render both strategies through the layered terrain shader, including
      height blending and parallax, across additional independent assets.
- [x] Implement deterministic palette assignment/reduction and quantify error.
- [x] Add editor diagnostics, affected-triangle details, suggestions/manual
      repair, and strict versus explicitly approximate export.
- [x] Render and test two-to-four and five-plus surfaces, height blending, POM,
      slot permutations, mixed LOD, curved terrain, and disjoint biomes.
- [x] Adopt the Control Map boundary: preserve four local slots and stable
      global IDs; Control Maps remove vertex-density dependence but do not
      claim exact representation of five-plus active surfaces.
- [x] Confirm the architectural split for future Control Maps: retain
      four-slot face-mask reduction for over-capacity export, use Control Maps
      to remove vertex-density dependence within four slots, and keep physical
      boundary refinement separate from visual blending. Reference and
      12-tile layered-shader comparisons are recorded; larger-scale export-cost
      behavior remains open.

## M3 - Physical Surface System and colliders (P0)
- [x] Define a versioned machine-readable registry, stable/custom IDs, subtypes,
      tags, unknown-type fallback, and physical-versus-visual independence.
- [x] Extend existing physical-material contracts without duplicating physics
      properties or adding gameplay behavior.
- [x] Assign stable physical material references to whole colliders and
      triangles; preserve them through triangulation and round trips.
- [x] Implement and test reference surface queries.
- [x] Generate bounded independent collision geometry with shared-tile
      boundary refinement, physical-material assignments, and Blender
      round-trip support.
- [x] Classify collision faces automatically from stable dominant surface
      weights, support manual overrides, and inspect collision geometry,
      physical boundaries, error, counts, and under-cursor material identity.
- [x] Refine collision geometry around physical-material boundaries under
      explicit deterministic subdivision and resource limits.
- [x] Expose physical-material creation, surface links and collision build
      settings in the Terrain Setup Wizard; explain rebuild-before-export and
      verify the workflow with GUI, pipeline and ADM export regressions.

## M4 - Versioned material and texture contracts
- [x] Control Maps: define the extension schema, stable channel-to-surface
      mapping, modes, linear sampling, filtering, normalization, fallback,
      coordinate transforms, borders, and mip behavior.
- [x] Control Maps: verify exact unfiltered shared edges across local palette
      order and Blender world-planar sampling under object translation and a
      compensating floating-origin shift.
- [x] World Tile VTK: render a high-frequency Control Map at magnified and
      minified scales to verify mip-level selection.
- [x] World Tile VTK: verify sampled Control Map weights stay fixed before
      view-dependent per-layer parallax while parallax offsets change with view.
- [x] Compare the minified balanced red/green Control Map against the shared
      0.5/0.5 average in World Tile VTK and Blender Cycles using one checker
      fixture, UV scale, and 0.02 tolerance.
- [x] Control Maps: compare every minified sample from both readers against the
      shared 0.5/0.5 vector on a matched 32-by-32 plane/UV grid at 0.02 tolerance.
- [x] Control Maps: directly compare raw VTK and Cycles pixel arrays in one
      conformance harness.
- [x] Blender Cycles: render adjacent world-planar tiles from one shared,
      minified Control Map and compare their seam samples to the shared
      0.5/0.5 vector at the 0.02 tolerance.
- [x] World Tile export: create a world-space Control Map per stable
      four-surface palette and share its image and coordinate mapping across
      tile documents using that palette; enforce global image and aggregate
      resource bounds.
- [ ] Control Maps: validate separately tiled border and mip-gutter seams
      across the full filter footprint.
- [ ] Render and validate the exported shared-world Control Map at the full
      filter footprint, including tiles that use different local palettes.
      Keep separately tiled third-party images as a distinct open case. A
      single high-minification shared-image render does not establish all
      renderer mip levels or cross-palette continuity.
- [ ] Blender Control Maps: verify per-layer parallax ordering when a supported
      Blender preview path can render that effect; Blender's current preview
      does not implement POM.
- [x] Control Maps: validate four-layer profile compatibility, stable IDs,
      texture references, decoded channel counts, and required-capability
      behavior.
- [x] Macro Color: define shared/local projection, color space, Multiply/Tint/
      Lerp equations, neutral defaults, per-layer influence, validation, and
      independent golden vectors. Renderer and authoring conformance is tracked
      under M6 and M7.
- [x] Macro Normal: define coordinate space, strength, BC5 reconstruction,
      RNM composition, degeneracy handling, and missing-map behavior.
- [x] Add renderer-independent anti-tiling math for deterministic hashed cell
      transforms, four-tap smooth blending, per-tap derivatives, tangent-normal
      transforms, and bounded inputs, with independent golden vectors.
- [x] Define and validate a normative anti-tiling contract, including mip
      derivatives, seed/floating-origin rules, per-tap POM order, and physical
      independence.
- [ ] Implement and render anti-tiling in World Tile and Blender, including
      tile edges, floating-origin compensation, mip selection, and POM.
- [x] Stochastic sampling: define deterministic blend samples, bounded tap
      counts, derivative behavior, and parity across material maps.
- [x] World Tile stochastic preview: verify derivative-driven mip selection
      and floating-origin compensation.
- [x] Add renderer-independent triplanar reference math for normalized axis
      weights, signed projection coordinates/frames, per-axis derivatives,
      color blending, and tangent-normal transformation, with independent
      golden vectors.
- [x] Define and validate the terrain-wide triplanar contract for axis
      weights, projection frames, map sampling, normal transforms, and bounds.
- [ ] Implement and render triplanar in World Tile and Blender, including
      projection axes, rotated surfaces, mip selection, and POM.
- [x] Detail maps: define the normative albedo/normal/roughness contract,
      neutral values, blend equations, mip/filter rules, and distance fade.
- [x] Detail maps: add independent reference math/vectors and validate stable
      layer ordering, references, UVs, sampler settings, role formats, ranges,
      and fade bounds.
- [x] Per-layer Normal Strength: define tangent-XY scaling as an additive
      extension, preserving frozen shader-profile behavior when absent.
- [x] Per-layer Blend Softness: define independent transition math without
      changing Control Map or physical assignments; add the required extension
      contract, `@2.2.0` profile, validation, and independent vectors.
- [x] Per-layer Porosity: define optional descriptive metadata independently
      of rendering and physics.
- [x] Parallax Self-shadowing: specify a bounded light-ray reference algorithm,
      direct-light scope, bias, missing-height fallback, and vectors.
- [x] True Displacement: define physical units, direction, clamping, bounds,
      LOD/tile continuity, baked-geometry handling, and separation from collider
      generation in a versioned required extension.
- [x] Material Distance LOD: define ordered distance bands, transitions,
      feature availability preferences, advisory policy, and independence from
      geometric LOD.
- [x] BC5 core PBR: define a versioned role-specific fallback retaining source
      BC5 bytes, sampler, UV set, and normal strength.
- [x] GPU resources: specify R16/mip/source-byte preservation, packing rules,
      texture-array tradeoffs, budgets, and explicit exhaustion behavior.
- [ ] For every contract, add capability/version rules, invalid-input checks,
      cross-reader fixtures, and compatibility/fallback evidence.

## M5 - Shared reference mathematics and registries
- [x] Add renderer-independent Control Map weight and coordinate reference math
      with independent vectors for all six modes and coordinate transforms.
- [x] Add Macro Color reference math for sRGB decoding, three blend modes,
      four-layer influence, and local/shared coordinates with golden vectors.
- [x] Add Macro Normal and RNM reference math with golden vectors.
- [x] Add deterministic anti-tiling and triplanar reference math with
      independent golden vectors.
- [x] Add Detail Map reference evaluators and bounded numerical tests.
- [x] Add per-layer Normal Strength reference evaluation and independent
      vectors for strength scaling and weighted layer composition.
- [x] Add Blend Softness reference evaluation with stable normalization,
      max-subtracted log-sum-exp, and independent golden vectors.
- [x] Add deterministic stochastic-sampling contract and reference math with
      bounded sample counts, derivative behavior, and independent parity vectors.
- [x] Validate ordered Porosity metadata and bounded values with independent
      descriptor vectors; no rendering evaluator is defined by this contract.
- [x] Add the bounded self-shadow POM-intersection/light-ray evaluator and
      independent golden vectors; the POM view ray uses material-height step
      limits and the light ray uses the self-shadow extension limits.
- [x] Add bounded displacement offset, conservative-bounds, and subdivision
      reference math with independent vectors.
- [x] Add bounded distance-band selection and smooth crossfade reference math
      with independent vectors and malformed-range tests.
- [x] Validate per-layer Normal Strength version, four-layer profile, ordered
      surface IDs, extension declarations, value count, and strength bounds;
      register required-reader support only after runtime rendering passes.
- [ ] Update ADM specification, extension/capability/shader registries, profiles,
      revision governance, validators, and fixtures for each adopted contract.
- [ ] Keep historical shader profiles frozen; version all changed behavior.
- [ ] Add deterministic golden vectors and invariants for the new contracts.

## M6 - World Tile authoring and renderer
- [x] Add bounded four-channel Control Map rasterization directly from compiled
      source rules, independent of mesh vertices and geometry LOD.
- [x] Integrate current biome/height/slope/noise/paint rules and road grades,
      configurable export resolution, AWTP v13 persistence, and source-sample
      identity checks; changing map resolution does not rebuild geometry.
- [x] Export required Control Map data with four stable IDs per palette,
      bounded RGBA textures, selective invalidation, and unchanged physical
      collider assignments.
- [x] Sample source-rule Control Maps in the Detailed material preview before
      per-layer parallax and height blending.
- [x] Render a Control Map plus view-dependent parallax and verify weight
      samples remain unshifted while per-layer offsets change with view.
- [x] Enable linear mipmapped textures in the World Tile material preview and
      count full mip chains against its decoded-texture budget.
- [x] Export generated per-tile Control Maps with `CLAMP_TO_EDGE` samplers and
      use clamped addressing in the World Tile preview.
- [x] Expose a local-palette Control Map channel diagnostic in the 3D viewer.
- [x] Verify adjacent source-rule Control Map raster edges match exactly when
      their local channel order differs.
- [x] Add a bounded RGBA external-mask decoder with format, byte, pixel,
      dimension, and malformed-input checks.
- [x] Persist external mask paths and four stable surface IDs in AWTP v14;
      add GUI channel assignment, export/preview integration, and source
      fingerprinting without changing physical classification.
- [x] Report palette-conflict counts by tile and LOD in strict rejection and
      approximate export results.
- [x] Reconcile palette support at coincident tile-edge and LOD vertices;
      fingerprint seam inputs and invalidate only affected neighbor exports.
- [x] Aggregate the exported `COLOR_1` vertex-input means by stable surface ID,
      tile, and LOD; label them as input data, not shader-composed results.
- [x] Render adjacent external-mask Control Map tiles at magnified and
      high-minification scales and measure the shared-edge pixel difference.
- [x] Render adjacent source-rule Control Map tiles at magnified and
      high-minification scales; compare the seam jump with its local gradient.
- [x] Diagnose shader base/final per-layer weights and parallax offsets in the
      height-blend preview; verify rendered values and configuration failures.
- [x] Integrate Control Map samples into final shader-weight diagnostics after
      height blending in the Detailed preview; verify the rendered gradient.
- [ ] Verify separately tiled Control Map mip gutters across the full filter
      footprint.
- [ ] Verify per-layer parallax continuity at tile edges.
- [x] Macro Color: author/import color maps; persist source path and settings in
      AWTP v15, fingerprint content, and preserve PNG fallbacks and compatible
      GPU source bytes.
- [x] Macro Color: export the required extension with four stable local IDs,
      sRGB image handling, and portable fallback references.
- [x] Macro Color: render neutral/enabled local and shared-world previews for
      all blend modes; verify exported weights and collision assignments stay
      unchanged.
- [x] Macro Color: render one shared-world map across adjacent terrain tiles at
      magnified and minified views; measure shared-edge pixel continuity.
- [x] Macro Color: verify the rendered overlay stays fixed with per-layer
      Parallax and POM enabled while those effects visibly alter the base map.
- [ ] Macro Color: verify exact mip selection and border gutters for separately
      tiled images.
- [ ] Macro Color: compare rendered output across World Tile and Blender.
- [x] Macro Normal: author project settings in AWTP v16, validate two-channel
      PNG input, export BC5 UNORM plus reconstructed RGB fallback, and preserve
      compatible BC5 source bytes.
- [x] Macro Normal: package maps in preset v7 and preserve BC5 source bytes.
- [x] Macro Normal: render local/shared World Tile previews, RNM, neutral
      behavior, parallax independence, and unchanged collider assignments.
- [x] Macro Normal: render a shared-world map across adjacent tiles at
      magnified and minified views and measure the shared edge.
- [ ] Macro Normal: verify filtered mip/gutter behavior, portable fallback
      equivalence, and cross-reader output.
- [x] Expose bounded World Tile anti-tiling controls and use source-space
      coordinates to preserve hash phase across adjacent tile actors.
- [x] Render adjacent-tile anti-tiling seams at magnified and minified camera
      scales with local UVs restarting on each actor.
- [ ] Render anti-tiling LOD regressions and verify Blender consumer behavior
      or its explicit unsupported-reader handling.
- [x] Add deterministic anti-tiling to the World Tile detailed VTK preview for
      layer color, scalar, and normal maps, with bounded project settings,
      per-tap derivatives, transformed normals, and reproducible pixel tests.
- [x] Add independent per-tap Parallax/POM height traversal to the World Tile
      anti-tiling preview and verify rendered output for both parallax modes.
- [ ] Complete World Tile anti-tiling with export serialization,
      camera/LOD/tile-seam coverage, and Blender consumer support.
- [ ] Stochastic sampling: expose bounded tap/sample controls and render
      determinism, camera-, LOD-, and tile-seam regressions.
- [x] Triplanar: persist bounded global/per-surface projection settings in
      projects and presets; expose preview controls and reject anti-tiling
      combinations.
- [x] Triplanar: render a layered terrain fixture through the Detailed VTK
      shader, including per-axis POM, and verify projection and per-surface
      scale change pixels.
- [x] Verify source-position projection continuity across adjacent preview
      actors whose local mesh coordinates restart, at magnified and minified
      camera scales.
- [x] Verify toggling preview triplanar settings leaves exported physical
      collider geometry and face-material assignments unchanged.
- [ ] Triplanar: verify each projection axis, rotated/steep normal frames,
      tangent normals, mip behavior, terrain-tile LOD/floating-origin
      continuity, and unchanged Control Map weights.
- [ ] Triplanar: export the normative ADM extension and implement/validate
      Blender rendering, or retain explicit unsupported handling.
- [x] Detail Maps: author per-layer maps in World Tile, persist project/preset
      data, export required ADM references, and keep physical assignments fixed.
- [x] Detail Maps: render albedo, normal, roughness, blend modes, and
      camera-distance fade; verify Control Map weights and physical assignments
      remain unchanged.
- [ ] Detail Maps: verify exact mip/filter response and separately tiled
      full-footprint gutter behavior across World Tile and Blender.
- [x] Per-layer Normal Strength: author and render in World Tile, persist and
      export the required extension, and preserve Control Map weights and
      physical collider assignments.
- [ ] Per-layer Normal Strength: compare cross-reader output for triplanar,
      anti-tiling, and Detail/Macro composition, including filtering behavior.
- [x] Per-layer Blend Softness: author and persist values in AWTP v19 and
      terrain presets, render after height blending, and verify export leaves
      Control Map inputs and physical collision assignments unchanged.
- [x] Per-layer Porosity: author and persist descriptive values in AWTP v20
      and preset v11; optionally export stable-ID-mapped metadata without
      changing Control Maps or physical collision assignments.
- [ ] Parallax self-shadowing: preview bounded direct-light effects and test
      missing-height fallback.
- [ ] World Tile displacement: persist bounded enable/scale/reference/cap
      settings and texture identity without coupling them to collision data.
- [ ] World Tile displacement: generate bounded offline preview geometry and
      fail explicitly when subdivision or triangle budgets are exceeded.
- [ ] World Tile displacement: verify real silhouette changes from multiple
      camera angles and match the reference meter-space vectors.
- [ ] World Tile displacement: recompute each LOD and preserve shared tile
      boundary positions, UVs, samples, and subdivision points.
- [ ] World Tile displacement: export the required ADM extension and verify
      render geometry changes leave collider geometry and physical assignments
      unchanged.
- [ ] World Tile Distance LOD: author and persist advisory bands and feature
      priorities independently of geometric LOD.
- [ ] World Tile Distance LOD: render band transitions and measure color,
      normal, and layer-weight continuity.
- [ ] World Tile Distance LOD: exercise engine quality choices and verify
      unchanged collision geometry and physical assignments.
- [ ] Preview quality: expose quality policy without changing exported ADM data.
- [ ] Integrate composable shader components with existing preview
      infrastructure; preserve fast paths and report unsupported combinations.
- [ ] Add palette conflict UI and strict/approximate export behavior.
- [x] Add the physical-material library, automatic/manual classification, and
      independent collision authoring with physical assignment inspection.
- [x] Refine collision geometry around physical-material boundaries under
      explicit deterministic subdivision and resource limits.
- [ ] Version AWTP/presets, preserve supported old versions, unknown data,
      relative paths, and non-destructive failure behavior.
- [ ] Verify Export Changed, fingerprints, selective invalidation, atomic
      publication, source-byte preservation, and unchanged repeat exports.

## M7 - Blender and remaining consumers
- [x] Blender Control Maps: preserve references, author data, and validate
      imported/exported extension data.
- [x] Blender Control Maps: render all supported modes and verify UV selection,
      coordinate offsets, transformed world positions, and floating-origin
      stability.
- [x] Blender Control Maps: render filtered minification and shared world-XZ
      samples across adjacent tile meshes.
- [x] Blender Control Maps: use the common linear checker fixture, UV scale,
      32-by-32 plane sample grid, and per-pixel 0.02 tolerance also exercised
      by World Tile VTK.
- [ ] Blender Control Maps: verify explicit mip selection and per-layer POM
      ordering only after a supported Blender preview path can render them.
- [x] Blender Macro Color: preserve metadata, authoring settings and nodes.
- [x] Blender Macro Color: verify rendered output and import/export/save/reload.
- [x] Blender Macro Normal: author projection/settings, export the required
      extension, and preserve authoring data through `.blend` save/reload.
- [x] Blender Macro Normal: preview local/shared sampling and RNM for the
      aligned-tangent fixture, rotated surface, and differing UV1 layer normal;
      verify neutral strength and unchanged weights.
- [x] Blender Macro Normal: render-test mirrored UV handedness, zero scale
      components, and degenerate UV derivatives on aligned and rotated
      surfaces; retain the required-import guard for the known fallback
      mismatch near world X.
- [x] Blender Macro Normal: import/export required shared-world data and
      verify exact BC5 source-byte preservation plus reconstructed RGB fallback.
- [ ] Blender Macro Normal: make LOCAL_UV degenerate-frame fallback conform
      near world X, then enable required LOCAL_UV import.
- [ ] Blender Macro Normal: verify mip/filter, tile continuity, cross-reader,
      and full rendered round-trip conformance.
- [x] Blender anti-tiling: record the lack of exact unsigned 32-bit XOR/shift
      operations in Blender 5.2 shader nodes; retain required-extension
      rejection and verify the unsupported-reader validation path.
- [x] Blender stochastic sampling: validate contract fields and explicitly
      reject unsupported required instances; no approximate hash implementation.
- [x] World Tile stochastic sampling: add bounded AWTP settings, Wizard
      controls, project/preset persistence, and invalid-value tests.
- [x] World Tile VTK stochastic preview: implement deterministic four-tap
      sampling for layer color, scalar, height, normal, emission, and Detail
      Maps; verify repeatable seeds, changed seeds, neutral variation, Parallax,
      and POM rendering.
- [x] World Tile stochastic preview: use shared source coordinates across tile
      actors and verify seam continuity; confirm exported Control Map pixels,
      collider geometry, and physical face assignments stay unchanged.
- [x] World Tile stochastic sampling: compare rendered GPU hash/tap diagnostics
      with independent reference math for positive and negative cells and
      high-bit seed values.
- [ ] World Tile stochastic sampling: verify mip, LOD, and floating-origin
      behavior.
- [ ] World Tile stochastic sampling: implement ADM authoring/export only
      after exact consumer conformance and required-reader behavior are ready.
- [ ] Blender stochastic sampling: add authoring/import/export and exact Cycles
      rendering only after a bit-exact 32-bit hash path is available; verify
      per-tap derivatives, mip response, POM order, and physical independence.
- [ ] Blender triplanar: implement projection/normal nodes or report unsupported
      behavior. Partial preview-only layer-map projection now has render
      coverage for scale, offset, blend power, scalar/AO, height, and normal
      transforms on signed X/Y/Z projections; per-projection mip/POM,
      Control Map ordering, and required ADM extension support remain open.
- [x] Blender Detail Maps: author/import/export albedo, normal, roughness,
      UV transforms, blend modes, and distance fades; verify Cycles output and
      `.blend` save/reload. The World Tile export regression confirms Control
      Map weights and physical collider assignments remain unchanged.
- [ ] Blender Detail Maps: verify exact mip/filter response and separately
      tiled full-footprint gutter behavior across both consumers.
- [x] Blender Normal Strength: author/preserve and verify preview, required
      import/export, save/reload, and Cycles output.
- [x] Blender Blend Softness: author/preserve required data and verify Cycles
      preview plus import/export and `.blend` round trips.
- [x] Blender Porosity: author, import/export, and preserve descriptive
      metadata through `.blend` save/reload without changing shader output.
- [ ] Blender self-shadowing: render only supported direct-light behavior and
      test fallback.
- [x] Keep Blender's required displacement path explicitly unsupported until
      geometry preview/baking and silhouette tests pass.
- [ ] Blender displacement: author/import/export bounded settings and preserve
      geometry state through `.blend` and ADM round trips.
- [ ] Blender displacement: render true geometry displacement and verify
      silhouette, normals/tangents, and conservative bounds in Cycles.
- [ ] Blender displacement: bake render geometry, set `DISPLACEMENT_BAKED`,
      prevent reapplication, and preserve the separate collider.
- [ ] Blender Distance LOD: author/import/export advisory bands and verify
      `.blend` and ADM preservation.
- [ ] Blender Distance LOD: render Cycles transitions and verify color,
      normals, layer weights, and geometry-LOD independence.
- [ ] Blender Distance LOD: exercise quality-policy fallback and preserve
      collision geometry and physical assignments.
- [ ] Integrate physical assignments, validation, import/export, save/reload,
      and collider round-trip in Blender.
- [ ] Preserve unsupported/unknown data safely and disclose actual renderer
      support; do not describe approximations as conformant effects.
- [ ] Audit and update relevant SDK, CLI, validators, viewers, math, importers,
      exporters and reference renderers; update the support matrix.

## M8 - Reference content
- [ ] Generate original deterministic Control Maps with source parameters.
- [ ] Generate original deterministic Macro Color maps with source parameters.
- [ ] Generate original deterministic Macro Normal maps with source parameters.
- [ ] Generate original deterministic Detail Maps with source parameters.
- [ ] Generate original deterministic height and physical surface maps with
      source parameters.
- [ ] Create comparison scenes for Control Maps and Macro Color.
- [ ] Create comparison scenes for Macro Normal.
- [ ] Create comparison scenes for anti-tiling and stochastic sampling.
- [ ] Create comparison scenes for triplanar and Detail Maps.
- [ ] Create comparison scenes for self-shadowing and displacement.
- [ ] Create an original brick displacement fixture on a sphere and plane;
      render undeformed, normal-mapped, parallax, POM, self-shadow, and
      displaced variants from multiple camera/light angles.
- [ ] Create a portable multi-tile AWTP reference world with irregular edges,
      multiple LODs, more than four world surfaces, new maps/effects, and
      separate colliders with automatic and manual physical assignments.
- [ ] Create physical-surface query fixtures and a brick sphere/plane showcase.
- [ ] Produce actual renders from multiple camera/light angles, including
      silhouette evidence for true displacement.

## M9 - Verification, documentation, and distribution
- [ ] Test contracts, invalid inputs, numerical/resource bounds, path safety,
      preservation, atomic export and cleanup.
- [ ] Run World Tile, Blender-runtime, standard, consumer, rendered-pixel,
      seam/LOD/collision and relevant build/package tests. Record every skip.
- [ ] Measure performance with methodology and environment; do not infer
      scalability from a single small sample.
- [ ] Update README, specification, registries, profiles, tool guides,
      migration guide, changelog, gaps, fixtures and conformance docs.
- [ ] Verify distributable archives outside the workspace and Blender in
      isolated preferences/repositories; avoid replacing user installations.
- [ ] Re-read the complete mission, audit every requirement, document blockers
      and create final report and technical-debt report.
