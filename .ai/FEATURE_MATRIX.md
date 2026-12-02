# Feature preservation matrix

This is the M0 inventory for the material redesign. The matrix must be complete
and verified against implementation code and tests before any existing profile
is removed or replaced. “Observed” means the current code contains a
corresponding contract or renderer path; it does not claim complete,
cross-renderer, or visually verified support.

## Existing shader profiles

The registry contains 48 versioned profiles across 22 shader IDs. The target
family is a proposed destination, not evidence that the new implementation
already exists.

| Existing shader ID | Observed role or features | Target family or preset | Audit status |
|---|---|---|---|
| `adm.pbr.metallic_roughness` | Core metallic-roughness material; later versions add vertex-controlled effects and edge wear | Standard PBR | Audit required for all versions and channel behavior |
| `adm.pbr.layered` | Two-layer base/overlay profile; later versions include four weighted layers and height/POM features | Layered Surface | Audit ordering, 1/2/4-layer coverage, and renderer parity |
| `adm.surface.two_layer` | Two textured PBR layers with a mask; later profile adds layered-height behavior | Layered Surface preset | Confirm redundant versus uniquely useful behavior |
| `adm.terrain.four_layer` | Four texture/material layers blended with `COLOR_1`; height, terrain, and reusable-material extensions | Layered Surface / Terrain preset | Preserve terrain/export capabilities; audit each extension |
| `adm.surface.cutout` | Alpha-masked surface | Standard PBR + Alpha mode | Verify independent value beyond the core alpha contract |
| `adm.surface.emissive` | Emission-oriented profile and vertex modulation contracts | Standard PBR + Emission | Audit nonzero fallback requirements and animation |
| `adm.surface.decal` | Alpha-blended decal profile | Standard PBR + Surface Overlay preset | Audit channel coverage and projected runtime requirements |
| `adm.surface.glass` | Thin-surface Fresnel and transparency parameters | Transmission / Glass preset | Thickness, absorption, and meaningful refraction are not established |
| `adm.surface.foliage` | Two-sided foliage with backface tint/transmission | Organic / Foliage preset | Preserve masking; separate wind deformation from lighting |
| `adm.vehicle.paint` | Clearcoat and grazing-angle tint | Standard PBR / Vehicle Paint preset | Metallic flakes and multilayer paint are not established |
| `adm.character.skin` | Diffuse-wrap subsurface approximation and detail normal | Organic / Skin preset | Thickness-aware scattering is not established |
| `adm.animal.fur` | Fiber detail, tint, roughness, anisotropy | Fiber / Fur preset | Do not imply geometric fur from surface response |
| `adm.animal.feather` | Detail normal and grazing-angle sheen | Fiber / Feather preset | Audit directional fiber inputs and independent behavior |
| `adm.animal.scales` | Scale pattern, normal, specular, and metallic parameters | Standard PBR / Scales preset | Audit overlap with reusable Standard PBR features |
| `adm.surface.fabric` | Directional fiber approximation and anisotropy | Fiber / Fabric preset | Verify actual anisotropic rendering versus approximation |
| `adm.building.concrete` | Detail maps and dirt mask/amount | Standard PBR / Concrete preset | Generalize dirt and detail features |
| `adm.building.brick` | Brick/mortar mask and separate roughness/color | Standard PBR / Brick preset | Generalize material mixing beyond this profile |
| `adm.building.roof` | Weathering mask and weather tint/amount | Standard PBR / Roof preset | Generalize weathering and overlays |
| `adm.nature.bark` | Detail normal and moss mask/amount | Standard PBR / Bark preset | Generalize dirt/weathering behavior |
| `adm.nature.rock` | Detail maps, moss mask, and triplanar scale | Standard PBR / Rock preset | Triplanar must not remain profile-restricted |
| `adm.nature.water` | Water tint, thin-surface Fresnel/transparency, and animated UV velocity | Water | Wave, depth, foam, flow, and refraction capabilities are not established |
| `adm.surface.interactive` | Runtime display parameters, enable/unlit controls, and interactive surface contract | Interactive Surface | Preserve stable identifiers and static fallback behavior |

## Version inventory

These version sets account for all 48 registry entries. The Core 20 are the
20 IDs other than `adm.surface.interactive` and `adm.surface.two_layer`.
Their `@1.0.0` profiles reserve `COLOR_1` without rendering effects; their
`@2.0.0` profiles add profile-specific `COLOR_1` effects. The core PBR profile
also has `@2.1.0`. Preserve version-specific behavior as explicit material
semantics, not as preset-name inference.

| Shader ID | Registered versions |
|---|---|
| `adm.pbr.metallic_roughness` | `1.0.0`, `2.0.0`, `2.1.0` |
| `adm.pbr.layered` | `1.0.0`, `2.0.0`, `2.1.0` |
| `adm.surface.cutout` | `1.0.0`, `2.0.0` |
| `adm.surface.emissive` | `1.0.0`, `2.0.0` |
| `adm.surface.decal` | `1.0.0`, `2.0.0` |
| `adm.surface.glass` | `1.0.0`, `2.0.0` |
| `adm.surface.foliage` | `1.0.0`, `2.0.0` |
| `adm.terrain.four_layer` | `1.0.0`, `1.1.0`, `2.0.0`, `2.1.0`, `2.2.0` |
| `adm.vehicle.paint` | `1.0.0`, `2.0.0` |
| `adm.character.skin` | `1.0.0`, `2.0.0` |
| `adm.animal.fur` | `1.0.0`, `2.0.0` |
| `adm.animal.feather` | `1.0.0`, `2.0.0` |
| `adm.animal.scales` | `1.0.0`, `2.0.0` |
| `adm.building.concrete` | `1.0.0`, `2.0.0` |
| `adm.building.brick` | `1.0.0`, `2.0.0` |
| `adm.building.roof` | `1.0.0`, `2.0.0` |
| `adm.nature.bark` | `1.0.0`, `2.0.0` |
| `adm.nature.rock` | `1.0.0`, `2.0.0` |
| `adm.nature.water` | `1.0.0`, `2.0.0` |
| `adm.surface.fabric` | `1.0.0`, `2.0.0` |
| `adm.surface.interactive` | `1.0.0` |
| `adm.surface.two_layer` | `1.0.0`, `1.1.0` |

## Reference assets and render-test coverage

The following checked-in assets and tests were inspected as examples of
serialized contracts and current render verification:

| Asset or test | Observed coverage | Limitation |
|---|---|---|
| `ADM/core20_shaders.adm` | Brick, vehicle clearcoat, and animated thin-water material data | Showcase asset; not a controlled family-differentiation test |
| `ADM/shader_layered.adm` | Base/overlay PBR layers and layer factor | Does not establish common configurable layer counts |
| `ADM/terrain_four_layer_v2.adm` | Four layers, `COLOR_0` vertex controls, and `COLOR_1` weights | Terrain-specific contract; not a general feature-binding model |
| `ADM/interactive_terminal.adm` | Interactive display IDs, mesh bindings, and PBR fallback | Does not verify dynamic texture rendering across consumers |
| `adm-standard/fixtures/profiles/shader_masks_v2.adm` and semantic-invalid fixtures | Core 20 v2 vertex-mask profile data plus missing-required-extension and out-of-range negative cases | Conformance fixtures do not establish profile-specific render sensitivity |
| `adm_blender/tests/build_material_test_scene.py` | Generates the 20 v2 shader profiles on matching spheres with shared textures and five `COLOR_1` mask levels | Useful visual comparison scene; not a controlled numerical per-feature test |
| `adm_blender/tests/test_shader_profiles.py` | Exercises each registered profile through Blender UI controls and shader ID/version plus typed-parameter import/export round trips | Data preservation and graph presence do not prove every feature renders correctly |
| `adm_blender/tests/test_shader_preview.py` | Builds every available profile preview with all parameters overridden; checks active preview graphs and unchanged PBR export fallback; bakes selected Brick, Terrain, vertex-control, and terrain-feature outputs | Most profiles do not have controlled per-parameter render-sensitivity assertions |
| `adm_blender/tests/test_shader_math.py` and `test_material_math.py` | Unit-tests core vertex controls, alpha, emission, Glass/Foliage/Terrain/Brick math, and terrain layer, macro, parallax, displacement, and LOD reference functions | Reference equations do not establish renderer parity |
| `adm_blender/tests/test_draft4.py`, `test_workflow.py`, and `test_interactive_blender.py` | Exercise shader-parameter animation tracks, generic animation round trips, and interactive brightness animation | Do not provide sensitivity renders for every animatable profile parameter |
| `adm-studio/src/adm/__tests__/humanoidGenerator.test.ts` | Checks the Studio mirror's 48 profile/version identities and machine-readable parameter fields against the generated registry; checks layered-height profiles | Descriptions are not exact mirrors, and registry parity does not prove all-profile renderer behavior |
| `adm_blender/tests/test_shader_harness.py` | Cycles pixel-difference test for edge wear | Covers one feature and one Blender path |
| `adm_blender/tests/test_shader_preview.py` | Profile graph construction, material math, and selected Cycles-rendered feature outputs | Not a complete sensitivity matrix for all profiles/features |
| `adm_blender/tests/test_interactive_blender.py` | Interactive surface authoring, IDs/UV bindings, import/export, and brightness animation | Does not render live application-supplied runtime content |
| `adm-studio/src/adm/__tests__/renderer.test.ts` | Browser WebGL tests for layered sampling, normal transformations, and related shader behavior | Selected layered cases; not a full profile-family comparison |
| `appartus_world_tile/tests` | VTK terrain material, control-map, height/POM, continuity, and preview regressions | Terrain reader only; specialized material families are outside its current renderer |
| `appartus_world_tile/tests/test_export.py::test_automatic_physical_classification_uses_dominant_weights_and_manual_override` | Tests collision-face dominant-surface assignment and explicit physical-paint override | Focused physical behavior test; does not prove all export/renderer paths preserve collision data |

## Cross-cutting capabilities to preserve and verify

| Capability | Existing evidence | Required redesign destination | Verification gap |
|---|---|---|---|
| Base color, metallic-roughness, normals, AO, emission | Core ADM material fields and shader code | Standard PBR and compatible layered materials | Audit channel defaults, ordering, and renderer behavior |
| Alpha mask and blend | Core material alpha mode and cutout/decal profiles | Standard PBR Alpha module | Test neutral and boundary values in all readers |
| Two/four-layer blending | Layered, two-layer, and terrain profiles | One Layered Surface architecture | Add one-layer path and evaluate eight-layer budgets |
| Legacy two-layer PBR records | `adm.pbr.layered@1.0.0` requires `ADM_material_layers_v1` with complete base/overlay records and an optional mask | Fold the data behavior into the reusable Layered Surface schema | Preserve both records, mask sampling, `layer_factor`, fallback PBR values, and required/optional semantics |
| Vertex layer weights | Versioned `COLOR_1` profile contracts; v2 masks are clamped, strength-scaled, and evaluated in RGBA order | Explicit material attribute bindings | Preserve per-profile defaults and distinguish layer weights from permission masks |
| Vertex effects | Required `ADM_vertex_control_v1`; `COLOR_0` controls tint, normal strength, reflectivity, and wetness through typed material parameters; Blender preview and math tests exercise these paths | Explicit feature-to-attribute bindings | Define missing, conflicting, and multiply-bound channels while preserving existing defaults |
| Standard PBR `WETNESS` binding | Blender material-system preview darkens albedo and blends roughness toward a wet floor for `COLOR_0`/`COLOR_1` bindings; Cycles socket regression passes | Explicit preview approximation | Normative wet-surface transport, missing-resource behavior, and cross-consumer lit equivalence remain open |
| Profile-specific `COLOR_1` | `ADM_vertex_control_v1` reserves no-effect `COLOR_1` for Core 20 `@1.0.0`; later profiles define masks/effects | Explicit attribute/channel bindings | Preserve each profile's missing-attribute, default, and effect semantics |
| Texture Control Maps | `ADM_terrain_control_map_v1` readers and validation | Reusable Layered Surface weight source | Verify all material families and fallbacks |
| Terrain layer porosity | Optional `ADM_terrain_layer_porosity_v1` metadata with ordered surface IDs; validation and import/export round trips exist | Preserve metadata semantics without representing it as a render or collision effect | Keep it optional and verify metadata-only behavior |
| Core PBR BC5 normal fallback | `ADM_texture_role_fallback_v1` keeps BC5 primary bytes and provides a role-specific reconstructed RGB PNG for core PBR normals | Preserve primary and portable fallback references, samplers, UVs, and normal scale | Independent-reader rendering and interoperability remain unverified |
| Height blending and parallax/POM | Layered-height profiles and reference math | Shared feature modules with declared dependencies | Test ordering, missing heights, and neutral behavior |
| Parallax self-shadowing | Versioned extension and reference math | Reusable optional module | Verify renderer application and zero-strength neutrality |
| Detail albedo/normal/roughness | Terrain detail extension and profile-specific texture slots | Reusable feature modules | Generalize outside terrain; measure render differences |
| Macro Color and Macro Normal | Versioned terrain extensions and reference math | Reusable coordinate/material modules | Verify use outside terrain and compatible layer counts |
| Triplanar, anti-tiling, stochastic sampling | Terrain extensions and World Tile preview paths | Reusable projection/sampling modules | Verify Blender, Studio, and non-terrain use |
| Displacement and distance LOD | Versioned material extensions and validators | Reusable optional modules | Verify renderer implementation, bounds, and fallbacks |
| Dirt, edge wear, weathering | Core channel effects and specialized profile masks | Reusable surface-effect modules | Verify per-instance intensity, permission, and neutral values |
| Clearcoat, anisotropy, sheen | Vehicle/fiber profile parameters and renderer branches | Reusable compatible modules | Test across families; avoid profile-only restriction |
| Physical materials and collision | Separate physical extensions and World Tile colliders | Remain independent of visual material schema | Regression-test IDs, assignments, friction, restitution, and geometry |
| Shader parameter animation | Typed parameters; only numeric scalar/vector parameters are animatable, with tracks addressed by material ID and exact shader ID/version | Stable family/module parameter addresses | Define discrete-value animation, precedence, per-instance overrides, and runtime inputs |
| Interactive surfaces | `ADM_interactive_surfaces_v1` plus shader profile | Interactive Surface | Verify runtime inputs, static fallback, and disable behavior |

Versioned layered-height profiles are `adm.terrain.four_layer@1.1.0`,
`@2.1.0`, and `@2.2.0`, `adm.surface.two_layer@1.1.0`, and
`adm.pbr.layered@2.1.0`. Their contracts add per-layer AO, height-based
blending, and parallax/POM; terrain `@2.2.0` also defines blend softness.
Preserve profile-specific layer counts, UV constraints, parameter defaults,
and required-capability behavior.

The four-layer terrain implementation also has contracts for Control Maps,
Macro Color/Normal, detail maps, normal strength, porosity, anti-tiling,
stochastic sampling, triplanar projection, parallax self-shadow, displacement,
and distance LOD. World Tile authoring/export and its VTK preview contain
independent terrain-specific implementations. These features require shared
implementations and regression evidence; a terrain-only renderer does not
satisfy cross-family reuse.

## Source audit notes

- The authoritative shader parameter definitions are in
  `adm_blender/core/constants.py` (`SHADER_*` identities and profile constants
  near lines 89-116; profile schemas begin at line 255). The JSON registry is
  generated from those definitions. ADM Studio keeps a TypeScript mirror in
  `adm-studio/src/adm/shaders.ts`. All 48 profile/version identities and
  machine-readable parameter fields (name, type, default, bounds, animation,
  and enum values) match the JSON registry. Sixty-one parameter descriptions
  differ. Two core contract references were corrected to match the generated
  registry; Studio's local `kind` metadata has no corresponding registry
  field. A test checks profile/version, contract, and machine-field parity
  while excluding descriptions.
- `SHADER_PROFILE_COLOR1_VERSIONS`, layered-height profile counts, and terrain
  extension eligibility are explicit in `adm_blender/core/constants.py` near
  lines 116 and 706-745. Blender validation applies shader parameter typing,
  numeric-only animation, alpha-mode requirements, profile-specific UV rules,
  and required-extension checks in `adm_blender/core/validate.py` near lines
  788-1086 and 2259-2424.
- Reference functions are split between
  `adm_blender/core/shader_math.py` (core profile equations) and
  `adm_blender/core/material_math.py` (terrain sampling, layer weights,
  height, parallax, displacement, and distance LOD). These are reference
  calculations, not proof that each renderer applies them. Unit coverage is
  in `adm_blender/tests/test_shader_math.py` and
  `adm_blender/tests/test_material_math.py`; Blender preview tests compare
  selected baked outputs with these functions, not every function/renderer
  combination.
- Blender's profile graph builders are in
  `adm_blender/blender/shader_preview.py`; family-specific builders include
  `_glass`, `_water`, `_vehicle_paint`, `_skin`, `_fur`, `_fabric`, `_feather`,
  `_scales`, and `_foliage`. `_thin_fresnel` is shared by Glass and Water.
  Cycles preview implementation and import/export preservation are separate
  evidence and must not be conflated. `test_shader_profiles.py` checks the
  registry profiles' UI and typed-data round trips; `test_shader_preview.py`
  builds every available preview with overridden parameters but renders
  selected families/features rather than all of them.
- Blender's `test_shader_math.py` and `test_material_math.py` exercise
  reference equations; `test_shader_preview.py` checks selected baked outputs
  against those equations. Animation fixtures and Blender workflow tests
  exercise generic shader-parameter tracks and interactive brightness, but do
  not establish visual sensitivity for every animatable parameter.
- Studio builds viewport shaders in
  `adm-studio/src/adm/viewportShader.ts`. Its registry explicitly flags
  Skin, Fur, and Fabric previews as approximate in
  `adm-studio/src/adm/shaders.ts`; passing validation does not establish
  equivalent rendering.
- Studio's `uShaderKind` fragment logic repeats tangent-space normal
  reconstruction for several specialized branches, while other families share
  the core PBR path. Use shared feature modules rather than copying these
  profile branches into the redesigned renderer.
- World Tile implements terrain-specific authoring/export and separate VTK
  single-/multi-layer preview paths in `appartus_world_tile/awt/`. Its
  `preview_shader.py` explicitly reports effects it cannot render. Preserve
  terrain capabilities and physical collision data independently of visual
  material changes.
- World Tile stores visual surface paint and physical paint separately in
  `appartus_world_tile/awt/material.py`. Its ADM exporter resolves dominant
  surface weights and face-centroid physical paint in
  `appartus_world_tile/awt/adm_export.py`, then emits physical face assignments
  on the independent collision mesh. The focused export test listed above
  exercises automatic classification and manual override.
- `ADM_terrain_layer_porosity_v1` is deliberately descriptive metadata, not a
  shader or collision effect. Its contract makes it optional for rendering;
  Blender validates and round-trips the values, and the preview test verifies
  that enabling them does not change the rendered output.
- The detailed terrain-extension and GPU texture status—including per-consumer
  support, rendered evidence, and unresolved mip/seam cases—is maintained in
  `adm-standard/MATERIAL_FEATURE_COMPATIBILITY.md`. It covers advanced terrain
  behavior beyond the summary rows in this redesign inventory; those results
  do not certify independent-reader interoperability.

## M3–M5 reference coverage

The material-system work includes reference calculations and payload
resolution. Blender now has a limited factor-only Layered Surface preview, but
the renderer work remains incomplete:

| Area | Implemented reference behavior | Remaining evidence |
|---|---|---|
| Standard PBR and Layered Surface | Core metallic-roughness factors, alpha coverage, weighted layer factors for 1/2/4 layers, stable zero-weight fallback, and physical-surface metadata preservation. Blender previews Standard PBR alpha, clearcoat, emission, and sheen, with controlled Cycles renders for clearcoat highlight and grazing-angle sheen response; Studio covers core PBR slots, alpha/culling, animated clearcoat/emission, and rendered sheen. Blender Cycles socket-bake tests cover Layered Surface colors, `COLOR_1` weights, zero-sum fallback, and weighted alpha | Additional Standard PBR modules, full lit equivalence, complete layered texture/normal parity in Studio, broader terrain integration, and 8-layer workload budgets |
| Transmission, Organic, Fiber, Water, Interactive Surface | Python reference equations for Fresnel/absorption, diffuse-wrap transport, tangent-oriented fiber response, water depth attenuation, and runtime/static interactive color selection; Studio has rendered Glass/Water Fresnel, Fur/Fabric punctual-light fibers, and Scales F0 sensitivity | Full feature coverage, area-light/IBL fiber response, runtime resource integration, and cross-consumer parity |
| Presets, bindings, and animation | Built-in and custom preset resolution, stable parameter-addressed values, authored/animation/instance precedence, typed interpolation, explicit vertex-channel sampling, Blender controls and save/reload, and Studio binary-clip playback through shader updates | Broader rendered conformance across family/module combinations; do not infer full renderer support from selected animation paths |

`adm_blender/core/material_math.py` and `adm_blender/core/material_system.py`
provide these reference APIs. Passing their unit tests does not establish
renderer conformance. Blender previews Layered Surface texture slots and all
six declared vertex/texture weight modes; it diagnoses the AO approximation
and unsupported Standard PBR modules and bindings. The material payload schema
rejects layer counts other than 1, 2, and 4; 8 layers remain unproven.

## Confirmed renderer gaps

The following are source-audit findings, not claims that a rendered test has
already measured the missing effects:

| Consumer path | Observed code | Preservation and verification requirement |
|---|---|---|
| Blender `ADM_material_system_v1` Layered Surface | `shader_preview.py` composes factors and samples base-color, metallic, roughness, emissive, normal, and height textures with all six weight modes. Cycles socket bakes cover 1, 2, and 4 layers; AO multiplies base color as a diagnosed approximation | Verify final lit behavior; measure eight-layer and target resource budgets |
| Blender `ADM_material_system_v1` Standard PBR | `_standard_material_system_preview` applies `alpha_modes`, `clearcoat`, `emission`, `sheen`, anisotropy, and approximate metallic flakes; controlled Cycles renders verify selected clearcoat/grazing-sheen/anisotropy responses. Registered bindings are wired where Principled sockets support them and remaining unsupported semantics are diagnosed | Complete cross-consumer binding combinations and remaining normative modules; keep unsupported lobe and texture paths visible |
| ADM Studio Standard PBR | `pbrMaterial.ts` maps core PBR fields and five texture slots, core alpha/culling, and material-system clearcoat, emission, and sheen features. It does not compose other material-system modules; Studio reports the extension as unsupported overall | Implement additional modules with rendered regressions; preserve the extension-wide unsupported status until full conformance |
| ADM Studio Glass and Water previews | Glass/Water implement tested thin-surface Fresnel tint and coverage; Water also animates base/normal UVs with repeat wrapping and authored-wrap restoration. Glass refraction and broader family behavior are not established | Add broader family and missing-resource tests; do not imply refraction |
| ADM Studio Fur, Fabric, and Scales previews | Fur/Fabric implement tangent-aligned direct-light GGX lobes with profile weights, tint, and linear detail. Scales implements tested dielectric `specular_strength` endpoints. Fur/Fabric area-light and IBL response remains incomplete | Verify remaining lighting paths, profile parameters, missing resources, and full-family behavior |
| ADM Studio family-level diagnostics | `adm-studio/src/adm/validator.ts` keeps `SHADER_PREVIEW_INCOMPLETE` warnings for the unsupported Fur/Fabric area-light and IBL fiber response; tested Glass/Water effects and Scales specular response no longer warn | Remove the remaining warnings only after the unsupported paths pass controlled rendered sensitivity tests |
| Blender specialized profiles | `shader_preview.py` has shared `_thin_fresnel` logic for Glass/Water and family builders for paint, skin, fiber, scales, and foliage; Cycles does not provide equivalent support for every normative feature | Record engine limitations and add controlled Cycles sensitivity renders; node construction alone is insufficient |
| Blender Interactive Surface | The add-on authors, validates, imports/exports, and animates interactive surface metadata, but `shader_preview.py` has no dedicated `INTERACTIVE` builder or runtime texture input path | Preserve the portable static fallback and metadata workflow; record that live application-supplied content is not a Blender preview feature |

## Audit gate

Before any destructive shader change, add source/test citations for each
feature, identify profile-specific behavior that has no replacement yet, and
record the replacement's exact verification. Unknown behavior stays marked
“audit required”; it is not safe to delete.
