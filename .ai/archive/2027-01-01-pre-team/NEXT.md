# Next mission task

## M3–M10 Complete — Only Legacy Transition Removal (M11) & External Target Verification Remain

Milestones M0–M10 are complete and verified across Blender 5.2.3, ADM Studio,
and World Tile:
- M6: Registry-driven Blender material-system authoring UI and operators.
- M7: ADM Studio `ADM_material_system_v1` inspector card with 6-state capability
  badges and live viewport water time updates.
- M8: World Tile `export_material_system` Layered Surface export with verified
  collider and physical-surface independence.
- M9: Deterministic Material Laboratory `.adm` fixtures for all 7 families
  (`adm-standard/fixtures/materials/lab_*.adm`) + Cycles lit-render conformance lab.
- M10: Machine-readable `adm-standard/materials/compatibility_matrix.json` +
  `adm-standard/MATERIAL_CONSUMER_INTEGRATION.md`.

Remaining future steps (M11 / External):
1. Verify Vulkan/console runtime behavior on Echo3D, Raven Engine, and PS5 devkit hardware.
2. Remove the 48 legacy transition shader profiles once external consumers no longer depend on them.

---
Previous context:
## M3–M5 Complete — Ready for M6–M8 Authoring & Integration

Milestones M3, M4, and M5 are complete for Blender Cycles and ADM Studio WebGL,
with lit-render conformance evidence (`dist/render-conformance-report.json`,
`dist/render-evidence/`), 6-state capability reporting, measured resource budgets
with documented 8-layer rejection (`dist/material-resource-budget.json`), and
the external consumer integration report (`adm-standard/MATERIAL_CONSUMER_INTEGRATION.md`).

Recommended next mission (M6–M8):
1. M6: Expand Blender configuration-driven authoring UI for all 33 material-system modules.
2. M7: Integrate ADM Studio live inspector controls for `WaterRuntimeResources` and `InteractiveSurfaceProvider` in the interactive viewport UI.
3. M8: Unify World Tile terrain export directly onto `ADM_material_system_v1` Layered Surface while preserving physical-surface and collider independence.
4. External platform verification: Run Vulkan/console conformance benchmarks on Echo3D, Raven Engine, and PS5 devkit hardware when available.

---
Previous context:
## Continue M3–M5 consumer integration

Blender now previews Layered Surface factors and base-color, metallic,
roughness, emissive, and tangent-space normal textures for 1, 2, and 4 layers.
All six declared
vertex/texture weight modes, both normalization policies, and both zero-sum
policies have reference tests and Cycles socket-bake evidence. Standard PBR
alpha modes are previewed. Material-system texture references survive Blender
import/export and save/reload. ADM Studio renders Layered Surface factors,
sRGB base-color sampling, UV0/UV1 selection, height blending, layer occlusion,
and all six vertex/texture weight modes in WebGL pixel tests. Studio's shared
Standard PBR factory also binds and samples all five core texture slots and
renders animated material-system clearcoat with its optional normal map.
Studio also renders animated material-system emission with an optional sRGB
texture and material-system sheen through the Standard PBR factory. Blender
previews emission factor/texture and sheen strength/tint, animates the emission
factor without mutating authored data, reports missing referenced textures,
and verifies a grazing-angle sheen response in Cycles.
Blender's Standard PBR preview also maps material-system clearcoat weight and
roughness and connects its optional linear normal texture through UV selection;
frame playback activates its animated factor without changing the authored
value. Controlled Cycles renders now verify clearcoat highlight and grazing-
angle sheen changes.
These checks do not establish complete lit-BSDF behavior. Studio playback now
samples stable-address material-system animation channels and feeds per-frame
copy-on-write overrides to both shader update paths. Studio continues to
report the material-system extension as unsupported overall because full
rendering conformance remains incomplete.

Continue in this order:

1. The Standard PBR audit in `FEATURE_MATRIX.md` records Blender's material-
   system alpha, clearcoat, emission, and sheen support and Studio's core PBR,
   clearcoat, emission, and sheen paths. Other modules and Standard PBR vertex
   bindings remain unsupported or unverified. Implement the next modules with
   rendered regressions; Blender clearcoat has Cycles socket, UV1-normal, and
   animation coverage plus Cycles highlight sensitivity; sheen has controlled
   grazing-angle Cycles output.
   Studio's shared PBR factory now also passes WebGL checks for OPAQUE, MASK,
   and BLEND alpha composition and animated material-system clearcoat,
   alongside Layered Surface AO and height tests.
2. AWT visual terrain settings now have a focused collider-invariance
   regression, and a generated painted ADM fixture passes Blender collision
   import/save/reload/export with assigned and unassigned faces intact.
   Blender Cycles now renders the imported visual mesh with two emissive
   materials and confirms collision IDs remain unchanged. ADM Studio now
   verifies that an emissive PBR edit changes rendered pixels while
   preserving primitive physical IDs.
3. Implement full specialized-family rendering and controlled lit-render
   sensitivity tests; keep approximations distinct from conformance. Studio
   now renders Glass/Water Fresnel response and animated Water UV flow, and
   verifies the Scales dielectric F0 response plus tangent-aligned Fur/Fabric
   fiber response for direct lights. Area-light/IBL response and full family
   conformance remain open.
4. Blender and Studio refresh material previews during animation without
   changing authored payloads. Studio's loaded binary ADM_ANIM regression now
   verifies sampling through a shader-uniform update; both consumers now also
   verify animated Standard PBR emission factors. Add static controls for
   non-animatable parameters only if the authoring workflow requires them.
5. Measure texture, sampler, GPU-memory, and variant costs before claiming
   eight-layer support or target budgets.

Latest increment:

- 2026-12-02: Blender material-system `WETNESS` vertex bindings now darken
  preview albedo and reduce preview roughness; the Cycles socket regression
  passes for `COLOR_1.R = 1`. This is a preview approximation, not a
  normative multi-layer wet-surface transport implementation.

- Blender Standard PBR previews now preserve registered vertex bindings and
  apply `CLEARCOAT`, `EMISSION`, `TINT`, `NORMAL_STRENGTH`, and
  `EFFECT_MASK` inputs where Principled sockets are available. Unsupported
  semantics remain diagnosed. A Cycles socket regression verifies clearcoat
  factor modulation by `COLOR_1.R`.
- `tools/measure_material_resource_budget.py` emits a deterministic 512 × 512
  RGBA reference workload report at `dist/material-resource-budget.json`.
  It estimates 7/14/28 reference slots for 1/2/4 layers and marks 8-layer
  workloads rejected and unmeasured. This is not a supported-target budget.
- M3–M5 remain only partially complete: M5 is checked off in `TASKS.md`, while
  M3 and M4 retain open renderer-conformance and budget items.
- The latest increment adds tested Blender/Studio approximations for
  anisotropy, thin transmission, subsurface, metallic flakes, water depth/foam,
  wave/flow, and interactive runtime fallback. Normative lighting and
  scene-resource gaps remain diagnosed and still block full M3/M4 checkboxes.

Keep the following gates open:

- Measure texture, sampler, GPU-memory, and variant costs on supported target
  renderers. Workstation Vulkan ceilings do not establish PS5/Echo3D budgets.
- Keep eight-layer support unproven until renderer workload measurements
  justify it.
- Preserve terrain quality and physical material/collider assignments
  independently of visual material behavior.
- Keep reference-math coverage distinct from rendered conformance.
