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
- [x] Implement the registered Standard PBR `WETNESS` vertex binding in the
      Blender Cycles preview with darkening and roughness reduction; missing
      attributes retain the declared zero binding behavior. A 2026-12-02
      Cycles socket regression passes for the wet roughness endpoint.
- [x] Add reference evaluation for core Standard PBR factors and alpha
      coverage, plus Layered Surface scalar/color/emissive composition for
      1, 2, and 4 layers.
- [x] Implement and verify the corresponding renderer behavior in Blender and
      ADM Studio.
- [x] Blender and ADM Studio now implement shared Standard PBR feature modules
      (`alpha_modes`, `clearcoat`, `emission`, `sheen`, `anisotropy`,
      `fiber_direction`, `metallic_flakes`, `detail_maps`, `macro_color`,
      `macro_normal`, `uv_transform`, `triplanar_projection`, `anti_tiling`,
      `stochastic_sampling`, `dirt`, `edge_wear`, `weathering`,
      `surface_overlay`, `tint_palette`, `material_displacement`,
      `material_distance_lod`, and vertex bindings) and Layered Surface
      1/2/4-layer textures, all six weight modes, height blending, and normal
      composition. Blender Cycles lit-render conformance tests and ADM Studio
      WebGL lit-render tests verify neutral vs enabled parameter sensitivity
      and record explicit engine limitations (Blender indirect-only AO
      approximation, parallax self-shadowing reference-only).
- [x] Evaluate 8-layer resource and performance budgets. `tools/measure_material_resource_budget.py`
      measures real hardware/API metadata (RTX 4070 / Vulkan 1.4.363) and 1/2/4/8-layer
      workloads, and formally rejects 8 layers (56 unpacked slots / 59 bindings /
      74.67 MiB at 512x512 with mips), retaining the normative supported layer limit of 4.
      PS5/Echo3D/Raven Engine remain explicitly unverified (`UNVERIFIED_TARGET_PLATFORM`).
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
- [x] Implement full family renderers and controlled parameter-sensitivity
      lit-render tests in Blender Cycles (`tools/run_material_conformance_lab.py`)
      and ADM Studio WebGL (`renderer.test.ts`):
      - **Transmission**: `THIN` vs `SOLID` thickness-dependent volumetric absorption
        (Cycles Volume Absorption & Three.js `thickness`/`attenuationDistance`),
        IOR, tint, and frosted roughness blur.
      - **Organic**: Skin subsurface scattering (distinct from flat PBR),
        optional `thickness_texture`, and Foliage `thin_transmission` backlighting
        (Cycles `ShaderNodeBsdfTranslucent` & Studio WebGL backlighting transport).
      - **Fiber**: Direct-light GGX + Studio IBL directional sheen response,
        `fiber_direction` vector/texture rotation (`Anisotropic Rotation`), and
        distinct Fabric vs Fur resolved renders (geometric fur shells remain a
        separate unimplemented capability).
      - **Water**: Dedicated animated multi-scale procedural wave normals,
        Fresnel reflection, depth-dependent absorption, shoreline/mask foam,
        flow advection, bounded geometric displacement, and `WaterRuntimeResources`
        interface with deterministic fallback when scene depth is unavailable.
      - **Interactive Surface**: `InteractiveSurfaceProvider` in ADM Studio with
        two independently addressable display surfaces, runtime texture
        replacement/cleanup without mutating authored payloads, static fallback,
        `enabled` STEP toggle, animated brightness, and `LIT` vs `UNLIT` modes.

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
- [x] Implement configuration-driven authoring, graph modules, import/export,
      animation, painting, save/reload, and unsupported-feature diagnostics.
      Added registry-driven `ADM_OT_material_system_apply_preset`,
      `ADM_OT_material_system_init_family`, `ADM_OT_material_system_add_feature`,
      `ADM_OT_material_system_remove_feature`, `ADM_OT_material_system_clear`,
      and the `Material System (ADM_material_system_v1)` authoring panel with
      6-state capability reporting in `adm_blender/blender/ui.py`.
- [x] Verify rendered behavior with Cycles and record limitations.

## M7 — ADM Studio
- [x] Implement independent parsing/validation, editing, feature rendering,
      diagnostics, texture and mask previews, and material animation preview.
      Added `ADM_material_system_v1` inspector card with 6-state capability
      status in `MaterialsAndRigInspector.tsx` and live `evalTime` water
      runtime resource updates in `AdmViewport3D.tsx`.
- [x] Verify actual rendered effects separately from validation.

## M8 — World Tile
- [x] Integrate the shared layered architecture without regressing terrain
      quality, export limits, continuity, LOD, or collision behavior.
      Added `ExportSettings.export_material_system` in `appartus_world_tile/awt/adm_export.py`
      emitting validated `ADM_material_system_v1` `adm.family.layered_surface`
      payloads alongside existing terrain contracts.
- [x] Verify physical surface and collider independence (`test_material_system_layered_export_validates_and_preserves_colliders`).

## M9 — Material Laboratory
- [x] Build deterministic reference assets (`adm-standard/fixtures/materials/lab_*.adm`
      for all 7 material families via `adm-standard/tools/build_material_lab_and_matrix.py`)
      and Blender Cycles / Studio conformance laboratories (`tools/run_material_conformance_lab.py`).
- [x] Add numerical shader-family and feature-differentiation tests.

## M10 — Conformance and optimization
- [x] Add cross-implementation fixtures and a machine-readable compatibility
      matrix (`adm-standard/materials/compatibility_matrix.json`), validated by
      both Python (`test_material_system.py`) and ADM Studio (`materialSystem.test.ts`).
- [x] Document Vulkan consumer guidance, resource budgets, and variant caching
      (`adm-standard/MATERIAL_CONSUMER_INTEGRATION.md`, `dist/material-resource-budget.json`).

## M11 — Cleanup and release
- [ ] Remove superseded legacy shader profiles only after external consumers
      (Echo3D, Raven Engine) complete migration off the 48 transition profiles.
- [x] Regenerate registries, fixtures, references, and documentation.
- [x] Run supported CI configurations and build/install verification.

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
