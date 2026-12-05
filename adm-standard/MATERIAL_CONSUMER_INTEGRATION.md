# ADM Material System — External Consumer Integration Report

Target consumers: **Echo3D**, **Raven Engine**, and custom real-time Vulkan/Direct3D/Metal/WebGPU renderers.
Normative source: [registry.json](./materials/registry.json) (`ADM_material_system_v1`).

> **Platform verification notice:** Local validation covers Blender 5.2.3 Cycles and ADM Studio WebGL2 on desktop GPUs. **PS5, Echo3D, and Raven Engine runtime execution are not verified in this repository** and remain `UNVERIFIED_TARGET_PLATFORM`.

---

## 1. Required Material Evaluation Stages

Evaluate every `ADM_material_system_v1` payload strictly from its resolved `family`, `features`, and `vertexBindings` (never from preset names):

1. **Attribute & Coordinate Stage** — Sample `TEXCOORD_0`..`TEXCOORD_7`, `COLOR_0`, `COLOR_1`, tangent frame, and optional `uv_transform`, `triplanar_projection`, `anti_tiling`, `stochastic_sampling`, and `material_distance_lod` fade factor.
2. **Displacement & Parallax Stage** — Apply optional `material_displacement` (vertex/tessellation, clamped to `max_displacement_m`) and `parallax_mapping` / `parallax_self_shadow` UV offsets.
3. **Family Base & Layer Composition Stage**:
   - `adm.family.standard_pbr`: Base metallic-roughness factors and core texture slots.
   - `adm.family.layered_surface`: Evaluate **only active layers** (1, 2, or 4). Resolve weights across all six `vertex_masks` modes, normalization (`NORMALIZE_SUM` / `CLAMP`), zero-sum fallback (`FIRST_STABLE_LAYER` / `UNWEIGHTED`), and optional `height_blending`. Combine linear base color, metallic, roughness, emissive, indirect AO, and weighted tangent-space normals.
   - `adm.family.transmission`: Evaluate `mode` (`THIN` vs `SOLID`), `ior`, `transmission`, `surface_tint`, `thickness_m`, and Beer-Lambert `absorption_color`.
   - `adm.family.organic`: Evaluate `subsurface_color`, `scattering_strength`, `thickness_scale_m`, optional `subsurface_scattering.thickness_texture`, and `thin_transmission` backlighting.
   - `adm.family.fiber`: Evaluate `fiber_tint`, `fiber_roughness`, `anisotropy_strength`, `fiber_direction` (`direction` / `direction_texture`), direct-light GGX lobe, and IBL directional sheen.
   - `adm.family.water`: Evaluate multi-scale animated normals (`water_waves`), flow advection (`water_flow`), Fresnel reflection (`IOR = 1.333`), depth absorption (`water_depth_absorption`), and shoreline/mask foam (`water_foam`).
   - `adm.family.interactive_surface`: Resolve `surface_id` runtime texture (or static fallback), apply `enabled`, `brightness`, `emission_strength`, and `shading_mode` (`LIT` / `UNLIT`).
4. **Shared Surface-Effect & Lobe Stage** — Apply `detail_maps`, `macro_color`, `macro_normal`, `dirt`, `edge_wear`, `weathering`, `surface_overlay`, `tint_palette`, `clearcoat`, `sheen`, `anisotropy`, `metallic_flakes`, `emission`, and `alpha_modes` (`OPAQUE`, inclusive `MASK`, `BLEND` with `depthWrite = false`).
5. **Physical Surface Independence** — `physicalSurfaceId` and `adm.feature.physical_surface_classification` are strictly non-visual metadata and must never alter shading or be mutated by visual edits.

---

## 2. Texture Slot & Color-Space Requirements

| Slot / Parameter | Color Space | Notes |
|---|---|---|
| `base_color_texture`, `emissive_texture`, `detail_maps.albedo_texture`, `macro_color.texture`, `surface_overlay.color_texture`, `tint_palette.palette_texture`, interactive runtime texture | **sRGB** | Decode to linear before arithmetic blending. |
| `normal_texture`, `clearcoat.normal_texture`, `detail_maps.normal_texture`, `macro_normal.texture`, `water_waves.normal_texture` | **Linear (Non-Color)** | Tangent-space XYZ or BC5 RG with Z reconstruction (`sqrt(max(0, 1 - x^2 - y^2))`). |
| `metallic_texture`, `roughness_texture`, `occlusion_texture`, `height_texture`, `weight_texture`, `mask_texture`, `thickness_texture`, `direction_texture`, `flow_texture` | **Linear (Non-Color)** | Scalar maps sample R unless packed ORM is used; `occlusion_texture` modulates indirect diffuse only. |

---

## 3. Family-Specific Runtime Resources

| Family | Runtime Resources | Deterministic Fallback When Unavailable |
|---|---|---|
| `adm.family.water` | `time`, `scene_depth`, `scene_reflection`, `scene_refraction` | Use authored `clarity_m` with deterministic depth fallback for absorption, sky/env Fresnel reflection, authored-mask foam without depth-based shoreline foam, and `time = 0` for static pose. Without an authored foam mask, omit foam when depth is unavailable. |
| `adm.family.interactive_surface` | Dynamic GPU texture keyed by `surface_id` | Bind authored static `baseColorTexture` (or `baseColorFactor`) and report `RUNTIME_RESOURCE_UNAVAILABLE`. |
| `adm.family.transmission` | Optional screen-space refraction buffer (for `SOLID` refraction) | Fall back to alpha-blended Fresnel + Beer-Lambert tint attenuation. |

---

## 4. Variant Generation Rules

- Compute the canonical pipeline cache key using `feature_signature(payload, quality_tier)` (SHA-256 over family ID/version, active layer count, compile-time feature IDs/versions/compile-time parameters, and renderer `qualityTier`).
- **Exclude** runtime numeric values, `instanceId`, `layerId`, and preset names from the shader variant key so animations and per-instance overrides never trigger pipeline recompilation.
- Compile Layered Surface variants strictly for active layer counts `{1, 2, 4}` (8 variants per layer count when toggling height blending, parallax, and control map).

---

## 5. Resource Budgets & Eight-Layer Evaluation

Measured via `python tools/measure_material_resource_budget.py` (output: `dist/material-resource-budget.json`):

| Layer Count | Normative Status | Unpacked Slots | Packed Texture-Array Slices | 512x512 RGBA8 + Mips | Descriptor Bindings |
|---:|---|---:|---:|---:|---:|
| **1** | Supported | 7 | 5 | 9.33 MiB | 10 |
| **2** | Supported | 14 | 10 | 18.67 MiB | 17 |
| **4** | Supported | 28 | 20 | 37.33 MiB | 31 |
| **8** | **Rejected** | 56 | 40 | 74.67 MiB | 59 |

- **Supported Layer Limit: 4.** Eight independent layers are explicitly rejected without mandatory texture-array packing and verified target-platform budgets.
- For Echo3D and Raven Engine Vulkan backends, pack layer textures into 2D Texture Arrays (albedo, normal, ORM, height) with shared samplers to keep per-material descriptor bindings under 8.

---

## 6. Animation & Per-Instance Override Interfaces

- Address parameters via stable `materialSystemParameter` ADM_ANIM targets: `(materialId, scope, ownerId, ownerVersion, parameterId, layerId | instanceId)`.
- Precedence order (lowest to highest):
  1. Registry default
  2. Authored material payload value
  3. Active `ADM_ANIM` channel sample (`LINEAR` or `STEP`; `BOOL`/`ENUM` require `STEP`)
  4. Explicit per-instance runtime override
- Runtime animation and per-instance overrides **must be copy-on-write** and must never mutate the shared authored ADM material document.

---

## 7. Explicit Fallback Rules & Diagnostics

- For material-system vertex bindings, a missing `COLOR_0` or `COLOR_1` value contributes zero. `ADM_vertex_control_v1` uses its own `COLOR_0` default of `(0, 1, 1, 0)`.
- Zero-sum layer weights resolve via `FIRST_STABLE_LAYER` (`[1, 0, ...]`) or `UNWEIGHTED` (`[1/N, ...]`).
- Missing optional feature textures skip only that slot and emit a diagnostic; missing **required** features (`required: true`) or blocking required runtime resources must fail validation/loading explicitly rather than silently substituting an unrelated effect.

---

## 8. Capability Reporting & Known Limitations

Consumers should classify every resolved material using the 6-state capability model (`FULLY_IMPLEMENTED`, `REFERENCE_ONLY`, `PREVIEW_APPROXIMATION`, `RUNTIME_RESOURCE_UNAVAILABLE`, `UNSUPPORTED_CAPABILITY`, `UNVERIFIED_TARGET_PLATFORM`):

- The generated `materials/compatibility_matrix.json` reports ADM Studio WebGL and WebGPU separately. WebGPU reports `PREVIEW_APPROXIMATION` for `standard_pbr` and the feature modules implemented by its preview path; other families and modules report `UNSUPPORTED_CAPABILITY`. The preview renders the core PBR portion of `adm.pbr.metallic_roughness@1.0.0` and a subset of `@2.1.0`: the `COLOR_1.R` surface blend, albedo, normal, roughness, and metallic maps. It also supports `ADM_vertex_control_v1` `COLOR_0` controls, tint palettes, and animated extension parameters. Runtime edge-wear and dirt intensities must remain zero because the preview does not implement their vertex-mask and curvature effects; the Studio viewport rejects WebGPU when either effect is active. Other `@2.1.0` channel effects, other profile versions, and unsupported material families remain unsupported. An unsupported arena material keeps WebGL active. Do not infer WebGPU support from the WebGL column.
- **Known unsupported / approximate items:**
  - Blender Cycles cannot isolate indirect-only AO in Layered Surface (base-color multiply approximation).
  - Geometric shell-based fur is not part of `adm.family.fiber` (surface anisotropy only).
  - `adm.feature.parallax_self_shadow` is reference-tested only in Blender/Studio.
  - PS5, Echo3D, and Raven Engine hardware/runtime verification remains open (`UNVERIFIED_TARGET_PLATFORM`).
