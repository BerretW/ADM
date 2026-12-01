# Mission tasks

Track each item only after implementation and its required verification are
recorded in `TESTS.md` and, for visual behavior, `RENDER_EVIDENCE.md`.

## M0 — Baseline and audit
- [x] Record the starting commit and confirm the intake worktree is clean.
- [x] Archive the previous active mission records and verify their hashes.
- [x] Preserve the complete user mission in `MISSION.md`.
- [x] Finish `build.bat -CheckOnly` and the World Tile baseline test run.
- [x] Record ADM Studio lint, unit, renderer, interoperability, and build
      baseline results.
- [x] Verify the 48-profile registry and Studio mirror profile/version and
      machine-readable parameter inventory; correct stale ADM Studio
      profile-count copy.
- [x] Record the discovered ADM Studio Glass, Water, Fur, Fabric, and Scales
      preview gaps.
- [x] Audit registries, validators, reference mathematics, animation,
      vertex-color semantics, renderers, fixtures, and reference assets.
- [x] Complete the feature-preservation matrix before any profile removal;
      unresolved rendering and interoperability evidence is explicitly marked.

## M1 — Architecture
- [x] Record the canonical registry strategy, material data envelope, stable
      IDs/parameter addressing, override precedence, required/optional behavior,
      evaluation stages, and feature-signature rules in `DECISIONS.md`.
- [x] Define every family/module parameter, dependency, compatibility rule,
      runtime resource, fallback, and built-in preset in the canonical registry.
- [x] Create and validate the machine-readable material schema and registry;
      require 1/2/4 layers and measure before claiming 8-layer support.
- [ ] Define numeric texture, sampler, GPU-memory, and variant budgets from
      supported-target measurements. The 1.24.53 local 512 x 512 workload report
      is an estimate only and does not establish supported-target budgets.

## M2 — Core implementation
- [x] Add registry-backed payload validation, typed parameter checks, feature
      fallback resolution, stable parameter addresses, and canonical feature
      signatures; preserve the payload through Blender import/export.
- [x] Resolve registered runtime resource availability and report family and
      feature fallbacks or reject required features with blocking inputs.
- [x] Implement shared Python/Studio layered PBR reference math with
      cross-runtime vectors.
- [x] Add independent ADM Studio payload validation against the generated
      registry, including required-extension diagnostics.
- [x] Add focused tests for invalid and unsupported feature combinations.
- [x] Enforce 16 MiB container manifest bounds at the parse boundary; reject
      unknown parameter IDs and excessive layer, feature, and binding
      collections.

## M3 — Standard and layered materials
- [x] Add reference evaluation for core Standard PBR factors and alpha
      coverage, plus Layered Surface scalar/color/emissive composition for
      1, 2, and 4 layers.
- [ ] Implement and verify the corresponding renderer behavior in Blender and
      ADM Studio.
- [ ] Blender previews Layered Surface factors and imports, samples, and
      exports base-color, metallic, roughness, and emissive layer textures.
      Blender also previews all six declared vertex/texture weight modes and
      weighted tangent-space normal maps with per-layer strength, plus Standard
      PBR alpha modes and material-system clearcoat weight, roughness, and
      optional UV-selected normal texture with animated activation, material-
      system emission factor/texture, and sheen strength/tint with controlled
      grazing-angle Cycles output. Cycles also verifies lit clearcoat factor
      sensitivity.
      Studio's shared material factory binds and WebGL-tests the five Standard
      PBR texture slots and OPAQUE/MASK/BLEND alpha composition; BLEND uses
      `baseColorFactor.a` and
      disables depth writes.
      Studio also renders single-sided culling and `doubleSided` back faces,
      plus the material-system clearcoat feature, animated activation, and its
      optional normal map, plus animated material-system emission with an
      optional sRGB texture and material-system sheen through the Standard PBR
      factory.
      Studio also renders a Layered Surface subset, including factors,
      base-color texture, TEXCOORD_1, height blending, layer occlusion, and
      weight modes. Blender has focused Cycles evidence for layered height
      maps and diagnosed AO approximation.
      Blender and Studio also preview Standard PBR emission; Blender diagnoses
      a missing referenced texture and animates its factor without mutating
      authored data. Studio renders the sheen response; Blender verifies its
      Principled inputs. Complete Standard PBR behavior and full
      material-system conformance remain open; Studio reports the extension as
      unsupported overall (see `TESTS.md` and `RENDER_EVIDENCE.md`).
- [ ] Evaluate 8-layer resource and performance budgets.
- [x] Preserve stable per-layer physical-surface metadata in material
      resolution without folding it into visual factors.
- [x] Verify AWT visual control, anti-tiling, stochastic, and triplanar
      settings leave physical collider geometry and IDs unchanged; verify
      painted face IDs survive Blender collision import, save/reload, and ADM
      re-export.
- [x] Verify rendered visual material changes preserve physical-surface
      assignments in the supported consumers. Blender has a Cycles
      emissive-material render regression; ADM Studio now renders a changed
      Standard PBR emissive material while verifying primitive physical IDs
      remain unchanged.

## M4 — Specialized families
- [x] Add focused Python reference calculations and missing-resource fallback
      checks for Transmission, Organic, Fiber, Water, and Interactive Surface.
- [ ] Implement full family renderers and controlled parameter-sensitivity
      render tests in supported consumers. Blender now builds diagnosed
      Principled approximations for these families; Cycles socket-sensitivity
      checks do not establish full lit-render conformance. Studio now renders
      Glass and Water Fresnel tint/coverage and Scales dielectric
      `specular_strength` in controlled WebGL tests. Water also renders
      animated base/normal UVs with repeat wrapping. Studio now renders
      tangent-aligned Fur/Fabric GGX fiber lobes for direct lights, including
      directional, point, and spot lights, with profile weights, tint, and
      linear detail. Area-light/IBL fiber response remains incomplete and
      warned; complete family conformance remains open.

## M5 — Presets, vertex bindings, and animation
- [x] Resolve registered and custom data-driven presets to self-contained
      family/feature payloads.
- [x] Evaluate explicit vertex bindings, missing-channel zero defaults,
      normalized layer weights, and stable zero-sum fallback.
- [x] Apply typed parameter values through stable addresses with authored,
      animation, and per-instance override precedence; validate discrete
      animation as step-only.
- [x] Serialize stable-address family, layer, and feature parameters as
      `materialSystemParameter` ADM_ANIM channels and validate material binding,
      exact versions, and discrete STEP values.
- [x] Import and export numeric and STEP-only material-system channels through
      Blender's ADM_ANIM paths without changing PBR or shader channel kinds.
- [x] Verify imported material-system animation values and actions survive
      `.blend` save/reload and remain exportable.
- [x] Add registry-driven Blender controls and keyframe insertion for
      animatable family, layer, and feature parameters. Frame-change playback
      refreshes the preview from evaluated overrides without mutating authored
      material data.
- [x] Verify ADM Studio playback for stable-address family, layer, and feature
      parameters. The frame loop uses the shared animation sampler for numeric
      LINEAR/STEP and registry-declared discrete STEP channels, then sends
      copy-on-write overrides to both viewport shader paths. A loaded binary
      ADM_ANIM regression follows a layer roughness channel through accessor
      decode, sampling, target resolution, and shader-uniform update. Studio
      still reports the extension as unsupported overall because rendering
      conformance remains incomplete.

## M6 — Blender
- [ ] Implement configuration-driven authoring, graph modules, import/export,
      animation, painting, save/reload, and unsupported-feature diagnostics.
- [ ] Verify rendered behavior with Cycles and record limitations.

## M7 — ADM Studio
- [ ] Implement independent parsing/validation, editing, feature rendering,
      diagnostics, texture and mask previews, and material animation preview.
- [ ] Verify actual rendered effects separately from validation.

## M8 — World Tile
- [ ] Integrate the shared layered architecture without regressing terrain
      quality, export limits, continuity, LOD, or collision behavior.
- [ ] Verify physical surface and collider independence.

## M9 — Material Laboratory
- [ ] Build deterministic reference assets and interactive Blender and Studio
      laboratories.
- [ ] Add numerical shader-family and feature-differentiation tests.

## M10 — Conformance and optimization
- [ ] Add cross-implementation fixtures and a machine-readable compatibility
      matrix.
- [ ] Document Vulkan consumer guidance, resource budgets, and variant caching.

## M11 — Cleanup and release
- [ ] Remove superseded architecture only after matrix coverage and tests pass.
- [ ] Regenerate registries, fixtures, references, and documentation.
- [ ] Run supported CI configurations and build/install verification.

## Definition of done
The mission remains open until every requirement in `MISSION.md` is implemented
or explicitly diagnosed, required visual behavior has rendered evidence, all
supported CI configurations pass, and the final compatibility matrix is
accurate.

## 2026-12-01 — Increment 1.24.53 status
- Added Blender Standard PBR registered vertex-binding wiring and a Cycles socket
  regression for clearcoat factor masking.
- Added a deterministic local 512 x 512 RGBA resource-workload report.
- This increment does not complete M3 or M4. M3 full renderer conformance,
  remaining modules, and cross-consumer binding conformance remain unchecked.
  M4 full-family lit conformance and area-light/IBL fiber coverage remain
  unchecked. M5 remains checked complete by its implementation and test record.
