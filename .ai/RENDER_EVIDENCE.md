# Render evidence

Record actual rendered outputs, controlled inputs, numerical measurements, and
known limitations. Node construction and successful compilation are not render
evidence.

## Existing evidence observed during intake
- `adm_blender/tests/test_shader_harness.py` renders edge wear at two runtime
  intensity values. It asserts the flat-face mean pixel difference stays below
  0.01 and the textured-edge mean difference exceeds 0.08. This is one
  feature-level regression, not full family differentiation evidence.
- `adm-studio/src/adm/shaders.ts` marks Skin, Fur, and Fabric as approximate
  preview kinds. Studio now renders tested Glass/Water Fresnel effects and
  punctual-light Fur/Fabric fiber lobes. Full family behavior, including
  area-light and image-based fiber response, remains unverified.
- World Tile's material preview status explicitly identifies its final
  albedo view as blended by vertex weights without normal-map lighting.
- Programmatic WebGL pixel evidence is recorded below. No screenshots or
  reference scene renders are claimed.

## Evidence required
- Identical deterministic model, textures, lighting, camera, and renderer
  settings for neutral and enabled-feature comparisons.
- One-parameter-at-a-time sensitivity measurements and numerical tolerances.
- Missing-texture and boundary-value behavior for every advertised feature.
- Blender Cycles, Studio rendering, and World Tile results where applicable.
- Clearly labeled screenshots and generated ADM assets from the Material
  Laboratory.

## Blender Layered Surface factor preview
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  one sample, 16 × 16 socket bakes. The test uses an emission bake of the
  requested graph socket; it measures factor and weight evaluation, not
  lit-BSDF equivalence.
- Two-layer inputs: red `(1, 0, 0, 0.25)`, blue `(0, 0, 1, 0.75)`. `COLOR_1`
  one-hot weights render `(1, 0, 0)` and `(0, 0, 1)`; zero weights render the
  first layer `(1, 0, 0)`; weights `(0.25, 0.75)` render RGB
  `(0.25, 0, 0.75)` and alpha `0.625`.
- One-layer factor `(0.2, 0.4, 0.6, 0.5)` renders RGB `(0.2, 0.4, 0.6)`.
- Four-layer red, green, blue, and yellow factors with weights
  `(0.1, 0.2, 0.3, 0.4)` render RGB `(0.5, 0.6, 0.3)`.
- One-layer texture socket bakes render an sRGB base-color texture as green
  `(0, 1, 0)`, a linear metallic texture as `0.35`, a linear roughness texture
  as `0.25`, and an sRGB emissive texture as green `(0, 1, 0)`.
- These Cycles socket bakes verify graph sampling and factor composition, not
  final lit-BSDF equivalence. Normal, occlusion, and height texture evidence
  is recorded in the Layered Surface normal and height/AO sections below.
  Other Standard PBR features remain open. The tests do not establish 8-layer
  performance or target resource budgets.

## Blender Layered Surface weight modes
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 × 16 socket bakes. A four-layer material uses vertex weights
  `(0.75, 0.25, 0, 0)`, a linear RGBA map, and controlled strength/mask values.
- `TEXTURE_RGBA` and `VERTEX_MULTIPLY` render weights
  `(0.375, 0.625, 0, 0)` for strength `0.5`. `VERTEX_OVERRIDE` with mask
  `(0.5, 1, 1, 1)` renders `(9/19, 10/19, 0, 0)`. `VERTEX_MODULATE` renders
  `(0.375, 0.625, 0, 0)` at four active layers. `VERTEX_ONLY` remains
  `(0.75, 0.25, 0, 0)`. `TEXTURE_RGB_IMPLICIT` with RGB
  `(0.25, 0.25, 0.5)` renders `(0.25, 0.25, 0.5, 0)`.
- With four active layers and matching base/texture weights `(0.75, 0.25, 0, 0)`,
  `VERTEX_MODULATE` renders `(0.9, 0.1, 0, 0)` under `NORMALIZE_SUM` and
  `(0.8, 0.2, 0, 0)` under `CLAMP`. Zero weights render equal layer weights
  under `UNWEIGHTED`.
- These bakes verify layer-weight graph evaluation, not final lit-BSDF
  equivalence. Blender and Python reference tests verify both normalization
  policies and both zero-sum policies. Studio rendering, other Standard PBR
  features, and target resource budgets remain open.

## Blender Cycles Lit-Render Conformance Laboratory (2026-12-02)
- Command: `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\tools\run_material_conformance_lab.py' 600`
- Renderer: Blender 5.2.3 LTS Cycles CPU, 64x64, 16 samples, Standard view transform, fixed Area Key + Backlight.
- Machine-readable report: `dist/render-conformance-report.json`; 14 labeled PNGs in `dist/render-evidence/`.
- Measured ROI mean/std RGB results (9/9 PASS):
  - Standard PBR neutral `[0.7893, 0.7893, 0.7934]` vs dirt `[0.4575, 0.4309, 0.4042]`; emission `[0.4757, 0.9985, 0.6681]`.
  - Transmission `THIN` `[0.7987, 0.7987, 0.7994]` vs `SOLID` volume absorption `[0.3857, 0.5931, 0.7676]`; frosted roughness std drops from `0.2438` to `0.0658`.
  - Organic foliage backlighting green rises from `0.7279` (`strength=0`) to `1.0` (`strength=0.85`).
  - Fiber Fabric `[0.805, 0.7634, 0.7196]` vs Fur `[0.5911, 0.4845, 0.4149]`.
  - Water still `[0.1803, 0.243, 0.2816]` vs shoreline foam `[0.8922, 0.9129, 0.9271]`.
  - Interactive Surface UNLIT enabled `[0.5839, 1.0, 1.0]` vs disabled `[0.0003, 0.0003, 0.0003]`.
  - M5 Preset equivalence: built-in `adm.preset.vehicle_paint` `[0.7446, 0.3542, 0.3568]` == custom preset `[0.7446, 0.3542, 0.3568]`.

## ADM Studio WebGL M4 Specialized Families & M5 Multi-Instance Isolation (2026-12-02)
- Test: `adm-studio/src/adm/__tests__/renderer.test.ts` (18/18 PASS).
- Verifies lit WebGL pixel output for Transmission (`THIN` vs `SOLID`, tinted, frosted), Organic (Skin SSS vs flat PBR, Foliage backlighting), Fiber (direction rotation, Fabric vs Fur), Water (shallow vs deep absorption, shoreline foam, flow/time updates), Interactive Surface (`InteractiveSurfaceProvider` with isolated `display_a`/`display_b`, unregister -> static fallback, disabled STEP override without mutating authored payload), and M5 multi-instance override isolation.

## Blender Standard PBR WETNESS binding
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 x 16 socket bakes. A material-system `WETNESS` binding to `COLOR_1.R =
  1` changes the Principled roughness input to `0.1` and reports an explicit
  preview approximation.
- The Cycles socket bake verifies the registered binding's roughness endpoint.
  It does not establish normative wet-surface albedo, transport, IOR coating,
  or lit-pixel equivalence.

## Blender specialized-family preview sockets
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 × 16 socket bakes. The test compares registry defaults with controlled
  overrides and checks the family values routed to Principled BSDF inputs.
- Transmission checks surface tint `(0.2, 0.4, 0.6)`, transmission `0.7`, and
  IOR `1.33`. Organic checks tint `(0.3, 0.5, 0.7)`, subsurface weight `0.6`,
  and scale `0.08`. Fiber checks tint `(0.7, 0.3, 0.2)`, roughness `0.65`,
  and anisotropy `0.8`. Water checks tint `(0.1, 0.35, 0.6)` and roughness
  `0.3`; its preview uses a constant transmission weight of `1.0`.
- Interactive Surface UNLIT mode preserves static color `(0.2, 0.3, 0.4)`.
  Brightness `2.0` and emission strength `1.5` produce strength `3.0`;
  brightness `0.5` produces `0.75`. Runtime display content is unavailable
  and diagnosed.
- These socket checks establish parameter routing and selected input
  sensitivity, not final lit-render equivalence. Principled approximations do
  not implement volumetric absorption, calibrated subsurface transport,
  directional fiber lobes, water depth/waves/foam/flow, or runtime display
  content. Studio behavior remains unmeasured.

## Blender Standard PBR alpha modes
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 × 16 socket bakes. With fallback alpha `0.3`, OPAQUE returns `1.0`.
  MASK at alpha `0.5` and cutoff `0.5` returns `1.0`; alpha `0.49` returns
  `0.0`. BLEND preserves alpha `0.35` and sets `surface_render_method` to
  `BLENDED`.
- MASK uses a `1e-6` comparison tolerance to preserve the inclusive threshold
  when shader graph sockets round float values. The test measures socket output
  and material render-method selection, not final scene compositing. Other
  Standard PBR features remain unverified.

## Blender Standard PBR clearcoat
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 × 16 socket bakes. The clearcoat feature maps factor `0.7` to `Coat
  Weight` and roughness `0.2` to `Coat Roughness`. Graph assertions confirm
  that the optional Non-Color image connects through a tangent-space Normal
  Map, uses UV1, and reaches `Coat Normal`.
- The bake measures factor and roughness inputs; graph assertions verify
  normal-texture wiring, not a rendered lighting response. Blender clearcoat
  lit-BSDF equivalence and other Standard PBR features remain unverified.
- A frame-playback check updates the clearcoat factor from `0.0` at frame 1
  to `1.0` at frame 25 while the authored payload stays at `0.0`. It bakes the
  Principled coat input, so it verifies animated graph evaluation rather than
  a lit-pixel response.

## Blender Standard PBR vertex bindings
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 × 16 socket bake. A clearcoat factor `0.7` combined with an
  `EFFECT_MASK` binding to `COLOR_1.R = 0.25` bakes a `Coat Weight` of
  `0.175`.
- The graph now preserves registered bindings and reports unsupported semantics
  instead of rejecting the complete Standard PBR preview. This is a selected
  binding regression, not complete cross-consumer vertex-binding conformance.

## M3-M4 additional module approximations
- Blender 5.2.3, Cycles CPU, 16 × 16 socket bake:
  anisotropy strength `0.75` and roughness `0.55` reach the Principled
  `Anisotropic` and `Roughness` inputs. Metallic flakes are diagnosed as
  deterministic approximate variation rather than a normative flake lobe.
- ADM Studio WebGL: the shared PBR factory returns anisotropy `0.75`,
  anisotropy roughness `0.55`, thin transmission `0.6`, tinted transmission
  output, and metalness variation for the seeded flake endpoint.
- Water depth tint, foam strength, flow/wave values, and interactive runtime
  identifiers have implementation/fallback paths, but no final normative
  lit-pixel conformance is claimed here.

## Blender Layered Surface normal maps
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 × 16 socket bakes. A linear tangent-space normal texel `(0.75, 0.5, 1.0)`
  yields `(0.4472137, 0, 0.8944272)`. Setting `normal_strength` to `0.5`
  yields `(0.2425357, 0, 0.9701425)`.
- A two-layer test combines a neutral geometric normal and a mapped normal
  with weights `(0.25, 0.75)`. The bake yields
  `(0.3422536, 0, 0.9396076)`, matching the normalized weighted vector.
- These socket bakes establish texture sampling, strength, and weighted normal
  composition, not final lit-BSDF equivalence. See the height/AO section below
  for Cycles evidence and the diagnosed AO approximation.

## ADM Studio Layered Surface factor and weight evaluation
- Test: `adm-studio/src/adm/__tests__/renderer.test.ts`, Playwright browser
  harness with Three.js `WebGLRenderer` and `readRenderTargetPixels`. The test
  renders the actual injected viewport shader on a four-layer material with
  stable layer IDs and mixed `COLOR_0`/`COLOR_1` bindings.
- The output encodes linear base-color red, roughness, metallic, and emissive
  red into four 8-bit channels. Results are checked within three channel
  values: vertex-only `(64, 89, 64, 89)`, texture RGBA
  `(45, 70, 45, 70)`, RGB implicit `(102, 123, 102, 123)`, vertex multiply
  `(45, 70, 45, 70)`, vertex override `(49, 75, 49, 75)`, and four-layer
  vertex modulation `(45, 70, 45, 70)`. The test also covers missing-texture
  fallback, CLAMP, NORMALIZE_SUM, FIRST_STABLE_LAYER, and UNWEIGHTED.
- A first-layer sRGB texel `(128, 255, 255, 255)` changes the readback from
  `(64, 89, 64, 89)` to `(59, 89, 64, 89)`. Roughness, metallic, and emissive
  channels remain unchanged, isolating the base-color texture contribution.
- With base weights `(0.25, 0.75)`, height samples `0.8` and `0.2`, transition
  `0.2`, and strength `1.0`, readback changes to `(32, 58, 32, 58)`. This
  verifies height-aware weights in the actual viewport shader.
- A two-texel sRGB red/blue map produces a UV0-versus-UV1 red-channel
  difference greater than 40 8-bit values when the UV1 attribute is fixed at
  `0.75`. This verifies the material-system texture's UV selector in the shader.
- The test replaces the final opaque-fragment output with the factor channels.
  It verifies the actual viewport shader's factor and weight calculations and
  base-color texture sampling, not lit-BSDF equivalence, roughness/metallic/
  emissive map effects, UV scale, UV sets beyond UV1, parallax,
  lighting, normal response, alpha compositing, or full material-system
  conformance.
  Studio continues to report the extension as unsupported overall.

## ADM Studio Standard PBR texture slots
- Test: `adm-studio/src/adm/__tests__/renderer.test.ts`, Playwright browser
  harness with Three.js `WebGLRenderer` and `readRenderTargetPixels`. It calls
  the shared Standard PBR material factory used by both the viewport and arena
  runtime, attaches the actual ADM viewport shader, and renders controlled
  one-pixel textures.
- The captured channels verify base-color sRGB map/factor output `(44, 7, 1)`,
  metallic-roughness G/B output `(32, 143)`, the normal-map vector and scale
  (`0.5`, encoded red `159 ± 5`), and emissive sRGB map/factor output
  `(28, 10, 1)`. A separate lit readback confirms a black AO map attenuates
  indirect diffuse. The test also checks UV1, sampler filters and wrapping,
  each slot's color space and strength, and top-left UV handling.
- This evidence covers the shared Standard PBR material factory and actual
  texture sampling. The factor-channel readback replaces the opaque-fragment
  output, so it does not prove complete lit-BSDF equivalence, alpha compositing,
  material-system family behavior, or extension conformance. The AO comparison
  verifies one controlled ambient-light response only.
- A separate WebGL test renders the factory's three alpha modes over a blue
  background with a red emissive surface. OPAQUE ignores factor alpha; MASK
  discards factor alpha `0.25` with cutoff `0.5`; BLEND produces a fractional
  red/blue composite from factor alpha `0.25` and disables depth writes. A
  reversed plane confirms the factory culls back faces unless `doubleSided`
  is enabled.

## ADM Studio Layered Surface occlusion and height maps
- Test: `adm-studio/src/adm/__tests__/renderer.test.ts`, Playwright browser
  harness with Three.js `WebGLRenderer` and `readRenderTargetPixels`. The
  Layered Surface test uses the actual viewport shader, its packed height/AO
  atlas, two vertex-bound layer weights, and controlled one-pixel textures.
- The first layer has weight `0.25`, the second `0.75`, and the first layer's
  linear AO red channel is `64/255`. The shader's isolated weighted AO output
  reads `207/255`; without the map, the neutral output is `1.0`.
- Height texels `0.8` and `0.2`, a transition of `0.2`, and full blend
  strength change the viewport shader readback from `(64, 89, 64, 89)` to
  `(32, 58, 32, 58)`.
- This verifies atlas sampling, weighted AO, and height-driven layer blending
  for controlled inputs. The factor readback is not a full lit-BSDF comparison;
  broader Layered Surface conformance and target resource budgets remain open.

## Blender Layered Surface height and occlusion maps
- Test: `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU,
  16 × 16 socket bakes. Two red/blue layers use equal vertex weights and
  grayscale height texels `0.1` and `0.9`; transition `0.2` and strength `1.0`
  produce weights `(0.01798624, 0.98201376)` and the corresponding base-color
  socket output. The supported height feature is not reported as omitted.
- The AO bake uses layer weights `(0.25, 0.75)`, red/blue albedo, and first-layer
  AO `0.4`. It returns `(0.2125, 0, 0.6375)`: weighted AO `0.85` multiplies the
  already blended base color `(0.25, 0, 0.75)`.
- Blender cannot isolate indirect-only AO in this preview graph. It therefore
  applies weighted AO to base color and emits a diagnostic; this is an
  approximation, not normative lit-BSDF equivalence. The socket bakes verify
  texture sampling and weight/factor effects only, not full scene lighting,
  8-layer performance, or target resource budgets.

## Blender material-system animation preview
- `adm_blender/tests/test_shader_preview.py`, Blender 5.2.3, Cycles CPU, 16 ×
  16 socket bake. An animated Transmission family parameter changes the
  Principled BSDF `Transmission Weight` socket from `0.25` at frame 1 to
  `0.75` at frame 25. The authored payload remains at `0.0`.
- The frame-change handler rebuilds the preview from evaluated stable-address
  family, layer, and feature values. `test_material_system_animation_blender.py`
  also checks frame-evaluated family values, enum controls, STEP key insertion,
  save/reload, and re-export.
- These checks establish preview-graph updates and socket values, not final
  lit-render equivalence. The Blender controls expose animatable values only;
  they do not edit non-animatable authored parameters.

## ADM Studio loaded material-system animation clip
- `adm-studio/src/adm/__tests__/materialSystem.test.ts` serializes and parses a
  binary AMA0 clip with a stable layer-roughness target. At `0.5` seconds, its
  LINEAR values `0.8` and `0.2` sample to `0.5`; accessor decode, stable-target
  validation, and shader-uniform update produce roughness `0.5` while the
  authored payload remains `0.8`.
- The frame loop uses the same tested sampling function and sends copy-on-write
  overrides to both viewport shader paths. This verifies selected numeric
  playback plumbing, not complete material-system rendering conformance.

## Blender rendered terrain and collision independence
- `adm_blender/tests/test_world_tile_collision_blender.py` imports a generated
  painted World Tile ADM into Blender 5.2.3, renders its visual mesh with an
  emissive red material and then an emissive green material, and verifies a
  maximum RGB pixel delta of `1.0` in 96 × 96 Cycles CPU renders.
- The test records the collision mesh's per-face physical IDs before the
  renders and verifies the IDs are unchanged afterward. The same scene then
  passes `.blend` save/reload and ADM re-export with assigned and unassigned
  faces separated and physical-material references preserved.
- This verifies render-level separation in Blender using emissive test
  materials, not the complete authored PBR preview path. ADM Studio coverage
  is recorded below. Blender emits existing dependency-cycle warnings.

## ADM Studio Scales specular response
- `adm-studio/src/adm/__tests__/renderer.test.ts` renders
  `adm.animal.scales@1.0.0` under a directional light using the injected
  viewport shader. `specular_strength` values `0` and `1` select dielectric
  F0 values `0.04` and `0.08`; the test verifies the higher F0 increases the
  lit red-channel readback by more than one 8-bit value.
- This verifies controlled lit sensitivity for `specular_strength` only.
  Other specialized-family effects and complete material-system conformance
  remain open.

## ADM Studio Standard PBR clearcoat
- `adm-studio/src/adm/__tests__/renderer.test.ts` renders the material-system
  clearcoat feature through the shared Standard PBR factory. A stable-address
  animation changes the factor from zero to one, changes direct-light output,
  and leaves the authored payload unchanged. The test also verifies clearcoat
  roughness, linear normal-map sampling, and UV1 selection. A zero factor keeps
  the clearcoat normal map unset.
- This verifies the tested clearcoat path, not complete Standard PBR or
  material-system conformance.

## ADM Studio Glass and Water Fresnel
- `adm-studio/src/adm/__tests__/renderer.test.ts` renders both profiles through
  the actual injected viewport shader at normal and grazing angles. The test
  compares readback color and alpha to the contract's Schlick Fresnel,
  tint-mix, and coverage equations.
- Glass inputs are tint `(0.72, 0.42, 0.18)`, reflection tint
  `(0.95, 0.88, 0.76)`, transparency `0.82`, and IOR `1.6`. Water inputs are
  tint `(0.04, 0.22, 0.38)`, transparency `0.74`, and IOR `1.333`. Both use
  base alpha `0.75`; assertions allow at most `0.025` alpha and `0.04` linear
  color error per channel.
- A second WebGL test animates Water base-color and normal-map UVs across an
  authored clamped sampler boundary. It verifies visible normal-map response,
  repeat wrapping, synchronized offsets, and restoration of authored sampler
  modes when velocity returns to zero. The implementation uses repeat
  sampling to match the contract's `fract` behavior.
- Glass's documented thin-surface behavior does not include refraction.
  Glass and Water report no preview gap for the tested effects. Fur and
  Fabric use tangent-aligned GGX lobes for direct lights, with weight,
  tint, and linear detail sensitivity verified below. Area-light/IBL fiber
  response remains warned; no full family conformance is claimed.

## ADM Studio Fur and Fabric direct-light fiber response
- `adm-studio/src/adm/__tests__/renderer.test.ts` renders both profiles through
  the actual injected viewport shader under controlled directional, point,
  and spot lighting. The test verifies an anisotropic lobe, zero-weight
  endpoints (Fur roughness `1.0` and Fabric strength `0.0`), red-channel
  detail modulation, tint changes, and different lobe response across
  tangent-relative light directions.
- Fiber detail uses a linear data texture. The Fur lobe weight is
  `anisotropy * (1 - fiber_roughness)`; the Fabric lobe weight is
  `fiber_strength * anisotropy`. The renderer keeps an incomplete-preview
  warning for area-light and image-based fiber response.
- The controlled WebGL test establishes these direct-light effects only; it
  does not establish full family or supported-target renderer conformance.

## ADM Studio rendered terrain and collision independence
- `adm-studio/src/adm/__tests__/renderer.test.ts` builds and renders actual
  Standard PBR materials before and after an emissive-factor change. The
  rendered RGB changes by more than four 8-bit values while the associated
  primitive's `ADM_physical_surfaces_v1.faceMaterials` remains
  `['stone', 'wet-rock']`.
- This focused WebGL regression verifies visual edit and physical assignment
  independence for the tested material change; it does not establish complete
  terrain rendering or material-system conformance.

## Blender Standard PBR emission
- `adm_blender/tests/test_shader_preview.py` uses Blender 5.2.3, Cycles CPU,
  and a 16 × 16 socket bake. An sRGB texture texel `(0.5, 0.5, 0.5)` decodes
  to approximately `0.21404` per linear channel. Multiplying by the linear
  feature factor `(0.5, 0.25, 0.75)` yields approximately
  `(0.10702, 0.05351, 0.16053)` at Principled `Emission Color`; the test also
  verifies `Emission Strength` is `1.0`.
- Clearing the referenced texture image produces an explicit
  `emission texture is unavailable` diagnostic. These socket checks establish
  factor, color-space, strength, and missing-resource behavior, not final
  lit-BSDF equivalence.
- A stable-address feature animation changes emission from `(0, 0, 0)` at
  frame 1 to approximately `(0, 0.21404, 0)` at frame 25; the authored factor
  remains `(0, 0, 0)`.
- A socket check maps sheen strength `0.65` and linear tint `(0.8, 0.3, 0.15)`
  to Principled `Sheen Weight` and `Sheen Tint`. A separate 32 × 32 Cycles CPU
  render compares strength `0` with `0.65` on a smooth sphere under an area
  light at a grazing view angle. The sampled pixel changes from black to
  approximately `(0.843, 0.545, 0.400)` in display RGB and reflects the
  authored red-biased tint.
- These tests verify selected direct-lit sheen and clearcoat responses only.
  They do not establish full Standard PBR behavior or material-system
  conformance.
- A separate 32 × 32 Cycles CPU render compares clearcoat factor `0` with
  `0.65` on the same smooth sphere under the same area light. The central
  highlight changes from black to white in display RGB. This verifies the
  factor's effect only; clearcoat roughness and optional normal-texture lit
  response remain unverified.

## ADM Studio Standard PBR emission
- `adm-studio/src/adm/__tests__/renderer.test.ts` renders the material-system
  emission feature through the shared Standard PBR factory with a green sRGB
  1 × 1 texture on UV1. A stable-address animation changes the factor from
  black to green and increases the rendered green channel by more than 50
  8-bit values; the authored factor remains unchanged.
- This verifies the tested emission texture and animation path in the actual
  WebGL renderer, not complete Standard PBR or material-system conformance.

## ADM Studio Standard PBR sheen
- `adm-studio/src/adm/__tests__/renderer.test.ts` renders the factory's
  `MeshPhysicalMaterial` under a directional light with the surface at a
  grazing view angle. The test compares sheen strengths zero and one, verifies
  that strength changes the red-channel output by more than one 8-bit value,
  and confirms that the linear red tint gives the rendered response a larger
  red than green channel.
- This controlled render verifies direct-light sensitivity for the tested
  sheen settings only; it does not establish complete Standard PBR or
  material-system conformance.
