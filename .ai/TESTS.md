# Mission verification record

Record exact commands, environment, outcomes, skips, and evidence paths. A
skipped test does not verify a requirement.

## Intake baseline
- Repository: Windows, branch `main`, commit
  `4828a6f22b8ef62da1baa38a21d177caf265e793`.
- Python: 3.14.7, as reported by the running build matrix.
- Add-on manifest version: 1.24.48.
- `.\build.bat -CheckOnly`: **PASS**, 43 steps, 2,361 passed cases, 0
  failures, 10 skips. Packaging was skipped and the add-on version remained
  1.24.48. Report: `dist/check-report-1.24.48.txt`.
- From `appartus_world_tile`, with the app directory in `PYTHONPATH`,
  `python -m pytest tests -q`: **PASS**, 266 passed, 5 existing PyVista
  future warnings, 244.05 s. The process exited successfully; Python emitted
  an ignored PyVista deallocator traceback during interpreter shutdown.
- ADM Studio baseline: **PASS** for `npm run lint`, `npm test` (35 tests),
  `npm run test:renderer` (5 tests), `npm run test:interop` (15 tests), and
  `npm run build`. Vite reported existing configuration and large-chunk
  warnings.
- After making the ADM Studio validation-panel counts derive from its shader
  registry: `npm run lint`, `npm test` (35 passed), and `npm run build` all
  **PASS**. The build retains the existing Vite configuration and large-chunk
  warnings.
- Feature-matrix version inventory: **PASS**, a direct comparison confirmed
  all 48 `(shader ID, version)` pairs across 22 IDs match the generated JSON
  registry.
- ADM Studio mirror parity: **PASS**, all 48 TypeScript `(shader ID, version)`
  entries exactly match the generated JSON registry.
- After adding a test for Studio profile/version and machine-readable parameter
  parity (excluding descriptions) and contract references: `npm test`
  **PASS**, 35 tests; `npm run lint` **PASS**; `npm run build` **PASS**. The
  test compares every parameter field except descriptions, plus profile
  contracts, with the generated registry. Vite emitted its existing
  config-loader and large-chunk warnings.
- No material-system implementation changes have been made; these remain
  baseline runs, with the separate ADM Studio profile-count copy correction
  verified above.

## Required mission tests
- Full per-family and per-feature lit-render-difference tests: not
  implemented. Blender Cycles socket-sensitivity checks cover selected
  family parameters but do not establish lit-render conformance.
- Blender/Studio/World Tile cross-implementation comparisons: not implemented.
- Material Laboratory: not implemented.
- Vulkan resource and performance measurements: not implemented.

## M1 canonical material registry
- `python adm-standard/tools/build_material_registry.py`: **PASS**; generated
  Python and TypeScript registries from the canonical JSON source.
- `python adm-standard/tools/build_material_registry.py --check`:
  **PASS**; both generated consumers match the source.
- `python adm-standard/tools/build_shader_registry.py` and
  `python adm-standard/tools/build_shader_registry.py --check`: **PASS**;
  the 48-profile compatibility registry matches the canonical source.
- `python adm-standard/tools/test_material_registry.py`: **PASS**; validates
  seven families, 33 modules, 21 presets, 48 transition profiles, schemas,
  parameter defaults, dependencies, fallbacks, and payload combinations.
  Payloads with 1, 2, and 4 layers pass; 3- and 8-layer payloads are rejected.
- `python adm-standard/tools/test_shader_registry.py`: **PASS**; 48 profile
  identities, parameters, capabilities, and revision records pass.
- ADM Studio: `npm run lint`, `npm test` (35 passed),
  `npm run test:renderer` (5 passed), `npm run test:interop` (15 passed), and
  `npm run build`: **PASS**. Vite emitted its existing config-loader and
  large-chunk warnings.
- `.\build.bat -CheckOnly`: **PASS** under local Blender 5.2.3, 45 steps,
  2,361 passed cases, 0 failures, and 10 skips. The first run exposed an
  invalid Blender-node reference in `test_material_slots.py`; the test now
  saves the node name before removal. Report:
  `dist/check-report-1.24.48.txt`.
- Supported-target texture, sampler, GPU-memory, and variant budgets remain
  unmeasured. No renderer conformance or 8-layer support is claimed.

## M2 material-system runtime increment
- `python -m unittest adm_blender.tests.test_material_system -v`: **PASS**,
  10 tests. Covers registry-backed payload validation, typed/ranged parameters,
  layer and feature versions, dependencies, texture and physical-material
  references, bounded feature/binding arrays, required-feature errors,
  optional fallbacks, stable parameter addresses, and feature signatures.
- `python -m unittest adm_blender.tests.test_material_system adm_blender.tests.test_draft4 -q`:
  **PASS**, 59 tests, 1 existing skip.
- `python .\adm-standard\tools\test_material_registry.py`: **PASS**;
  registry and extension schema checks remain consistent.
- `python .\adm-standard\tools\build_material_registry.py --check`:
  **PASS**; generated Python and TypeScript registries are current.
- `python -m py_compile` on the changed Python runtime, importer, exporter,
  and tests: **PASS**. `git diff --check`: **PASS**.
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_material_height_blender.py' 600`:
  **PASS**, Blender 5.2.3 LTS. The test verifies optional and required
  material-system payload import/export, `.blend` save/reload, explicit
  PBR-preview diagnostics, and rejection of extension texture references that
  the exporter cannot remap. Existing dependency-cycle and `Material.use_nodes`
  deprecation warnings remain.

## M2 ADM Studio validation and manifest bounds
- ADM Studio independently validates `ADM_material_system_v1` payloads against
  the generated material registry. Validation covers exact family/feature
  identities, typed and ranged parameters, layer and physical-material
  references, feature dependencies and conflicts, texture bounds, vertex
  binding semantics/references, and collection limits. Required family or
  feature behavior also requires `ADM_material_system_v1` in
  `extensionsRequired`.
- `adm-studio/src/adm/container.ts` rejects binary and raw-JSON manifests above
  the shared 16 MiB limit before decoding and refuses to write oversized
  manifests. It also rejects unsafe 64-bit offsets and lengths before
  calculating container boundaries.
- ADM Studio checks: `npm run lint`, `npm test` (**42 passed**),
  `npm run test:renderer` (**5 passed**), `npm run test:interop`
  (**15 passed**), and `npm run build`: **PASS**. The production build reports
  existing Vite configuration and large-chunk warnings; tests report the
  existing BC7 portable-fallback diagnostic.
- `git diff --check`: **PASS**.
- The last `.\build.bat -CheckOnly` completed successfully before this Studio
  increment. Its output was redirected because it exceeded the tool display
  limit; the current Studio changes are covered by the focused matrix above.

## M2 layered PBR reference math
- Added `blend_layer_surface` to the Blender-independent material math module
  and `blendLayerSurface` to ADM Studio. Both normalize layer weights using
  the stable first-layer zero-sum fallback, then blend linear base color,
  metallic, roughness, and emissive values arithmetically. Normal composition
  remains a separate weighted-vector operation.
- Both runtimes consume
  `adm-standard/fixtures/expectations/material_layer_blending_v1.json`; its
  cases cover one, two, and four layers, the zero-sum fallback, scalar values,
  and color/emissive channels. Invalid weight, length, dimensionality, and
  non-finite inputs have focused rejection tests.
- `python -m unittest adm_blender.tests.test_material_math -v`: **PASS**,
  28 tests.
- ADM Studio `npm run lint`, `npm test` (**44 passed**), `npm run
  test:renderer` (**5 passed**), `npm run test:interop` (**15 passed**), and
  `npm run build`: **PASS**. Existing Vite build warnings and BC7 fallback
  diagnostic remain.
- `.\build.bat -CheckOnly`: **PASS**, all 45 steps passed, 0 failures, 7
  skips. The 1.24.48 version remained unchanged and packaging was skipped.
  Reports: `dist/check-report-1.24.48.txt` and
  `dist/qa-report-1.24.48.json`.

## M2 runtime resource diagnostics
- `resolve_features` now accepts an `available_resources` map with strict
  Boolean availability values. It reports registry fallbacks for missing
  family and active-feature resources, removes optional features whose
  required resource declares `REJECT_REQUIRED_INSTANCE`, and rejects required
  features blocked by that resource. Unknown resource IDs and invalid
  availability values are rejected.
- `python -m unittest adm_blender.tests.test_material_system -v`: **PASS**,
  12 tests, including runtime fallbacks, optional omission, required-resource
  rejection, and capability-input validation.
- `python -m unittest adm_blender.tests.test_material_math adm_blender.tests.test_material_system adm_blender.tests.test_draft4 -q`:
  **PASS**, 91 tests, 1 existing skip.
- `.\build.bat -CheckOnly`: **PASS**, all 45 steps passed, 0 failures, 7
  skips. The 1.24.48 version remained unchanged and packaging was skipped.
  Reports: `dist/check-report-1.24.48.txt` and
  `dist/qa-report-1.24.48.json`.

## Local Vulkan capability inspection
- Measured on 2026-11-30 at 21:16 +01:00 with `vulkaninfo`,
  `nvidia-smi --query-gpu=name,driver_version,memory.total,memory.free,compute_cap --format=csv,noheader`,
  and Blender 5.2.3 Cycles device enumeration.
- Vulkan instance API: 1.4.363. NVIDIA GeForce RTX 4070: device API 1.4.341,
  driver 610.88, 2D image limit 32,768, per-stage sampler and sampled-image
  descriptor limits 1,048,576 each, and maximum anisotropy 16. Vulkan reported
  memory heaps of 11.73/15.54 GiB with budgets of 10.98/14.79 GiB.
- AMD Radeon(TM) Graphics: device API 1.4.315, driver 25.10.42, 2D image
  limit 16,384, per-stage sampler and sampled-image descriptor limits
  4,294,967,295 each, and maximum anisotropy 16. Vulkan reported heaps of
  5.26/10.53 GiB with budgets of 5.00/10.00 GiB.
- At the same observation, `nvidia-smi` reported 12,282 MiB total and
  9,852 MiB free on the RTX 4070. Blender enumerated CUDA and OptiX on the
  NVIDIA device, HIP on the AMD device, and a CPU device.
- **Capability inspection only; not a resource-budget benchmark.** No material
  workload measured texture/sampler consumption, GPU-memory deltas, pipeline
  variant counts, or render cost. These workstation measurements do not
  establish PS5/Echo3D limits. M1 numeric budgets, supported-target matrix,
  renderer conformance, and 8-layer support remain open.

## M3–M5 material reference and resolver increment
- Standard PBR reference evaluation now validates the core factors and defines
  OPAQUE, MASK, and BLEND coverage. Existing layered PBR reference math covers
  weighted factors for 1, 2, and 4 layers; eight-layer support remains
  rejected and unmeasured.
- Transmission, Organic, Fiber, Water, and Interactive Surface now have
  focused Python reference calculations. Material resolver tests verify
  declared missing-resource fallbacks for each family and preserve stable
  physical-surface metadata during preset resolution. These are reference
  results, not renderer conformance.
- Built-in presets resolve from registry data; custom preset definitions
  resolve to family/feature payloads without serializing preset names.
  Parameter resolution applies stable-address authored values, animation
  output, and per-instance overrides in that order. Numeric animation supports
  linear or step sampling; Boolean and enum definitions require explicit
  `STEP`. Vertex bindings resolve one RGBA sample, use zero for absent
  attributes, normalize layer weights, and select the first stable layer when
  the sum is zero.
- The material extension schema now permits only 1, 2, or 4 Layered Surface
  layers; semantic validation reports other counts as unsupported or
  unproven.
- `python -m unittest adm_blender.tests.test_material_math adm_blender.tests.test_material_system -q`:
  **PASS**, 48 tests.
- `python adm-standard/tools/test_material_registry.py`: **PASS**, 7 families,
  33 modules, 21 presets, 48 transition profiles, and material payload schema
  checks.
- `git diff --check`: **PASS**.
- `.\build.bat`: **PASS**, all configured Python, ADM standard, conformance,
  registry, and Blender integration steps. It created
  `dist/adm_tools-1.24.51.zip` and reports at
  `dist/build-report-1.24.51.txt`, `dist/qa-report-1.24.51.json`, and
  `dist/qa-report-1.24.51.md`. Seven expected skips remain for absent or
  unapproved external fixtures.
- Blender/Studio family renderers, serialized material animation integration,
  authoring UI, Cycles/WebGL sensitivity renders, terrain regressions,
  collision/export regressions, supported-target budgets, and 8-layer
  performance remain open.

## M3 Blender Layered Surface preview increment
- `adm_blender/blender/materials.py` routes imported or authored material-system
  payloads on CORE materials through `build_material_system_preview`. Layered
  Surface previews currently compose factor-only base color, alpha, metallic,
  roughness, and emission values. `COLOR_1` bindings drive normalized layer
  weights; zero total weight selects the first stable layer. Unsupported
  family effects, layer textures, and runtime resource fallbacks are reported
  on the material. Existing non-CORE shader previews take precedence and report
  that material-system effects are not composed with that profile.
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 240`:
  **PASS**, Blender 5.2.3. Cycles socket bakes verify 1, 2, and 4 layers,
  red/blue one-hot weights, normalized 2- and 4-layer blends, zero-weight
  fallback, and independently weighted alpha. The full shader-preview test
  reports `RESULT: PASS`.
- `python -m unittest adm_blender.tests.test_material_math adm_blender.tests.test_material_system -q`:
  **PASS**, 48 tests. `python -m py_compile` on the changed Blender modules
  and preview test, and `git diff --check`: **PASS**.
- This verifies Blender's factor-only Layered Surface graph, not final
  lighting equivalence. Texture sampling, non-vertex blend modes, specialized
  material families, Studio rendering, serialized family animation, terrain
  and collision regressions, target budgets, and 8-layer support remain open.
- After preserving existing previews for non-CORE materials,
  `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_material_height_blender.py' 600`:
  **PASS**, Blender 5.2.3. Terrain Control Map, Macro Color/Normal, height,
  import/export, and `.blend` save/reload regressions pass.
- `.\build.bat`: **PASS**, 46 configured steps, 7 expected external-fixture
  skips. It created `dist/adm_tools-1.24.52.zip` and
  `dist/build-report-1.24.52.txt`; the manifest and exporter generator report
  version 1.24.52.
- M3 texture integration increment:
  - `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' .\adm_blender\tests\test_shader_preview.py 240`:
    **PASS**, Blender 5.2.3. Cycles socket bakes verify sRGB base-color and
    emissive textures render green, a linear metallic texture samples `0.35`,
    and a linear roughness texture samples `0.25`; factor, alpha, and
    1/2/4-layer weight cases also pass.
  - `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' .\adm_blender\tests\test_material_height_blender.py 240`:
    **PASS**, Blender 5.2.3. A material-system texture reference imports to a
    stable parameter-path record, preserves its sRGB role, UV index, and
    sampler, remaps on export, and survives `.blend` save/reload and re-export.
    Existing terrain Control Map, Macro Color/Normal, height, and importer
    regressions pass.
  - `python -m adm_blender.tests.test_material_system`: **PASS**, 17 tests.
  - Python compile checks pass. These tests establish texture sampling and
    round-trip behavior, not lit-BSDF equivalence. Normal/AO/height layer maps,
    full specialized-family rendering, Studio rendering, family animation
    interchange, target budgets, and 8-layer support remain open.

## M3 Layer-weight source modes
- `python -m unittest adm_blender.tests.test_material_math adm_blender.tests.test_material_system -q`:
    **PASS**, 50 tests. Reference checks cover RGBA and implicit-RGB texture
    weights, vertex/texture multiplication, masked override, modulation,
    normalization policy, and both zero-sum policies.
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 300`:
    **PASS**, Blender 5.2.3. Cycles socket bakes verify all six modes on a
    four-layer material. Inputs `(0.75, 0.25, 0, 0)`, strength `0.5`, and a
    green-channel weight map produce: TEXTURE_RGBA and VERTEX_MULTIPLY
    `(0.375, 0.625, 0, 0)`; VERTEX_OVERRIDE with mask `(0.5, 1, 1, 1)`
    `(9/19, 10/19, 0, 0)`; VERTEX_MODULATE `(0.375, 0.625, 0, 0)`;
    VERTEX_ONLY `(0.75, 0.25, 0, 0)`. An implicit-RGB map `(0.25, 0.25, 0.5)`
    produces `(0.25, 0.25, 0.5, 0)`.
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_material_height_blender.py' 600`:
    **PASS**, Blender 5.2.3. The linear `weight_texture` parameter imports with
    its UV set and sampler, remaps on export, and survives `.blend` save/reload
    and re-export.
- `python adm-standard\tools\build_material_registry.py --check` and
    `python adm-standard\tools\test_material_registry.py`: **PASS**. The generated
    Python and Studio registries match; schema/semantic validation passes for
    seven families, 33 modules, 21 presets, and 48 transition profiles.
- `npm run lint` and `npm test` in `adm-studio`: **PASS**, TypeScript typecheck
    and 44 tests. This validates the generated registry and payload validation;
    it does not establish Studio rendering.
- `npm run test:renderer` in `adm-studio`: **PASS**, five WebGL renderer tests.
    The viewport extension-status test reports required material-system
    rendering as unsupported rather than implying complete support. A later
    increment adds partial Layered Surface rendering and a sixth pixel test.
- `.\build.bat -CheckOnly`: **PASS**, 45 steps, 0 failures, and 7 expected
    external-fixture skips. The build left version 1.24.52 unchanged and did not
    create a release package.
- These results implement the declared weight formulas in Blender and the
    Python reference evaluator. They do not cover full lit-material equivalence,
    Studio rendering, other Standard PBR features, specialized-family render
    conformance, animation interchange, or 8-layer/resource budgets.

## M3 Blender Standard PBR alpha preview
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 300`:
  **PASS**, Blender 5.2.3, Cycles CPU. Socket bakes verify OPAQUE returns
  alpha `1.0` from fallback alpha `0.3`; MASK returns `1.0` at alpha/cutoff
  `0.5` and `0.0` at alpha `0.49`; BLEND preserves alpha `0.35` and selects
  Blender's `BLENDED` surface method.
- MASK implements the contract's inclusive cutoff with a float comparison
  tolerance. The test verifies socket evaluation and Blender surface-method
  selection, not final compositing in a rendered scene. Other Standard PBR
  features and Studio rendering remain open.

## M4 Blender specialized-family preview increment
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 300`:
  **PASS**, Blender 5.2.3, Cycles CPU. Tests compare family defaults with
  controlled overrides and check Base Color, Transmission Weight, IOR,
  Subsurface Weight/Scale, Roughness, and Anisotropic inputs for
  Transmission, Organic, Fiber, and Water. Interactive Surface checks the
  static fallback color, UNLIT emission strength (3.0 then 0.75), and the
  unavailable runtime-content diagnostic. Each approximation reports its
  unsupported behavior.
- The test exposed Blender 5.2's Principled BSDF socket name `Anisotropic`;
  the preview now uses that supported input for Fiber anisotropy.
- The Cycles checks bake graph sockets or inspect directly authored socket
  values. They verify parameter routing and sensitivity, not final lit output,
  scattering, directional lobes, volumetric transmission, or water depth and
  wave behavior. Full M4 renderer conformance remains open.

## M3 ADM Studio Layered Surface pixel output
- `npm run lint` and `npm test` in `adm-studio`: **PASS**, TypeScript typecheck
  and 44 tests.
- `npm run test:renderer` in `adm-studio`: **PASS**, six WebGL renderer tests.
  The new test renders the actual injected viewport shader and reads back
  `diffuseColor.r`, roughness, metallic, and emissive values from a
  four-layer material. It covers mixed `COLOR_0`/`COLOR_1` bindings, all six
  vertex/texture weight modes, sRGB base-color sampling, TEXCOORD_1 selection,
  the RGB-implicit fourth channel, two-layer height blending, both normalization
  policies, both zero-sum policies, and missing-texture fallback.
- Pixel outputs match expected factor/weight results within three 8-bit channel
  values. Examples: vertex-only `(64, 89, 64, 89)`, texture-RGBA
  `(45, 70, 45, 70)`, RGB-implicit `(102, 123, 102, 123)`, per-layer override
  `(49, 75, 49, 75)`, and unweighted zero-sum `(115, 127, 115, 127)`.
- Applying an sRGB texel `(128, 255, 255, 255)` to the first layer changes
  `(64, 89, 64, 89)` to `(59, 89, 64, 89)`, isolating base-color texture
  sampling while leaving roughness, metallic, and emissive channels unchanged.
- With base weights `(0.25, 0.75)`, height samples `0.8` and `0.2`, transition
  `0.2`, and full height-blend strength, readback changes from
  `(64, 89, 64, 89)` to `(32, 58, 32, 58)`. The atlas path applies the
  height-aware weights to base color, roughness, metallic, and emission.
- A two-texel red/blue map and UV1 fixed at `0.75` produce a red-channel
  difference greater than 40 8-bit values between UV0 and UV1 sampling.
- The test replaces the opaque-fragment output with factor channels. It
  verifies WebGL factor and weight evaluation, not lighting, normal response,
  scene compositing, full extension conformance, or Studio family parity.
- `git diff --check`: **PASS**. The full `.\build.bat -CheckOnly` matrix has
  not been rerun after this increment; no version bump or release package was
  created.

## M3 ADM Studio Standard PBR texture slots
- `npm run lint` in `adm-studio`: **PASS**.
- `npm run test:renderer` in `adm-studio`: **PASS**, nine WebGL renderer
  tests. The new test exercises the shared Standard PBR material factory used
  by the viewport and arena runtime, attaches the actual viewport shader, and
  reads pixels from a Three.js render target.
- The test checks measured base-color sRGB texel/factor output `(44, 7, 1)`,
  metallic-roughness G/B output `(32, 143)`, normal-map response with scale
  `0.5` (encoded red `159 ± 5`), and emissive sRGB texel/factor output
  `(28, 10, 1)`. It also confirms the AO map attenuates ambient diffuse,
  sampler/filter and U/V wrapping, UV1 selection, `flipY = false`, and each
  slot's color space and strength.
- This test covers core Standard PBR map wiring and actual shader sampling;
  its factor readback replaces the final opaque output and does not establish
  lit-BSDF equivalence for all slots, scene compositing, or full
  `ADM_material_system_v1` support. Layered occlusion and height effects remain
  open in Blender.
- A new WebGL render test verifies OPAQUE ignores base-color alpha, MASK
  discards alpha below its cutoff, and BLEND composites using
  `baseColorFactor.a`. It verifies BLEND disables depth writes and checks
  actual back-face culling for `doubleSided`. This exposed and fixed the
  shared factory's omission of base-color opacity.
- After the alpha and Scales additions, `npm run test:renderer`: **PASS**, nine tests;
  `npm run lint`, `npm test` (48 tests), and `npm run build`: **PASS**. The
  build retains the existing Vite config-loader and chunk-size warnings.
- `git diff --check`: **PASS**. The full `.\build.bat -CheckOnly` matrix has
  not been rerun after this increment; no version bump or release package was
  created.

## M3 Blender Layered Surface normal maps
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 300`:
  **PASS**, Blender 5.2.3, Cycles CPU. A linear tangent-space texel
  `(0.75, 0.5, 1.0)` bakes to normal `(0.4472137, 0, 0.8944272)`;
  `normal_strength = 0.5` changes it to `(0.2425357, 0, 0.9701425)`.
- A two-layer case with weights `(0.25, 0.75)`, one neutral layer and one
  mapped layer, bakes the normalized weighted normal
  `(0.3422536, 0, 0.9396076)`. The preview no longer reports supported
  `normal_texture` inputs as omitted.
- These socket bakes verify tangent-map sampling, strength, and weighted
  composition, not lit-BSDF equivalence. Layered occlusion and height texture
  effects remain explicitly diagnosed as unsupported.
- `python -m py_compile` on the changed Blender module and test, and
  `git diff --check`: **PASS**. The full `.\build.bat -CheckOnly` matrix has
  not been rerun after this increment.

## M5 stable-address ADM_ANIM material-system slice
- Added the `materialSystemParameter` target kind for exact family, layer, and
  feature identities. The normative target fields and discrete value encoding
  are documented in `ADM_material_system_v1.md`; the ADM core animation spec
  now permits extension-defined targets only when their contracts are explicit.
- `python -m unittest adm_blender.tests.test_draft4 adm_blender.tests.test_material_system -q`:
  **PASS**, 73 tests with one existing skip. Coverage validates family/layer/
  feature channels, compatible feature families, missing materials/layers,
  exact-version mismatches, output dimensions, and enum STEP-only/index
  constraints.
- `python .\adm-standard\tools\build_material_registry.py --check` and
  `python .\adm-standard\tools\test_material_registry.py`: **PASS**. Registry
  schema tests now allow discrete animation only with explicit STEP metadata.
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_material_system_animation_blender.py' 300`:
  **PASS**, Blender 5.2.3. ADM_ANIM export/import/re-export preserves family,
  stable layer, feature-instance, numeric and enum targets, values, and STEP
  interpolation. Required missing/mismatched bindings reject; optional ones
  report diagnostics. The test also verifies that mixed interpolation modes
  are rejected instead of flattened, and that `.blend` save/reload preserves
  the animation action and stable targets for re-export.
- After adding registry-driven material-system controls, preview overlays, and
  frame-change refresh:
  `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_material_system_animation_blender.py' 300`:
  **PASS**. The test verifies typed family/layer/feature overlays, unchanged
  authored payloads, animated values at frames 1 and 25, enum controls, and
  STEP-compatible key insertion.
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 300`:
  **PASS**, Blender 5.2.3, Cycles CPU. A Transmission Weight socket bake
  follows animated values of `0.25` and `0.75` at frames 1 and 25 while the
  authored payload remains `0.0`.
- Existing PBR and shader animation behavior remains covered by
  `test_workflow.py`, which passed in Blender 5.2.3, including PBR and shader
  channel export/import/re-export.
- `git diff --check` and `py_compile` on changed Python files: **PASS**.
  The new Blender test is included in `tools/build.ps1`.
- The full `.\build.bat -CheckOnly` matrix was rerun after the Studio renderer
  and material-system animation increments; see the final matrix record below.
- Blender's panel edits keyable animation values for registry-declared
  animatable parameters; it does not edit non-animatable authored parameters.
  ADM Studio animation playback remains open.

## M3 Studio layered occlusion and M5 animation playback increment
- ADM Studio `npm run lint`: **PASS**. `npm test`: **PASS**, 48 tests.
- ADM Studio `npm run test:renderer`: **PASS**, seven WebGL renderer tests.
  `npm run build`: **PASS**; Vite reports the existing native-config and
  large-chunk warnings.
  The material-system pixel test now samples a per-layer occlusion texture
  through the packed height/AO atlas. With layer weights `0.25/0.75`, an AO
  texel of `64/255` on the first layer produces an isolated AO readback of
  `207/255`, versus `1.0` without the map. The same test verifies height-map
  blending changes the actual shader output from `(64, 89, 64, 89)` to
  `(32, 58, 32, 58)`.
- Studio animation target tests cover stable layer and feature IDs, numeric
  LINEAR values, enum STEP index decoding, invalid enum/interpolation values,
  exact version checks, and animation of registry-defaulted parameters.
  Applying an animated layer roughness override updates the actual viewport
  shader uniform to `0.25` while leaving the authored payload at `0.8`.
- A new binary AMA0 regression serializes and reloads a one-second
  `materialSystemParameter` clip, decodes its accessors, samples a LINEAR layer
  roughness channel at `0.5` seconds, resolves the stable layer ID, and updates
  the shader uniform to `0.5`; the authored value remains `0.8`.
- Validator coverage checks that Glass and Water no longer report preview
  gaps for their tested effects while Fur/Fabric report the unsupported
  area-light/IBL fiber response.
- `git diff --check`: **PASS**. The full check-only build matrix now passes
  after this increment; details follow below.
  Studio layered occlusion/height behavior is verified for these focused
  inputs only; complete material-system rendering conformance remains open.
- From `appartus_world_tile`, `python -m pytest tests/test_export.py
  tests/test_material_set_import.py -q`: **PASS**, 96 tests in 69.20 seconds.
  Terrain material export and physical assignment tests pass. Python emitted
  an existing ignored PyVista deallocator traceback during interpreter
  shutdown after pytest exited successfully.
- Studio copy-on-write animation tests also verify that changing a layer's
  visual roughness preserves its stable `physicalSurfaceId`. Blender
  save/reload and collision-face re-export for the material-system animation
  path remain unverified; the dedicated World Tile collision test requires a
  painted ADM input via `AWT_COLLISION_ADM`.

## M3 Blender Layered Surface height and occlusion increment
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 300`:
  **PASS**, Blender 5.2.3, Cycles CPU. Height texture samples `0.1` and `0.9`
  change equal base weights to `(0.01798624, 0.98201376)`; the height feature is
  not reported as omitted. Weighted AO `0.85` changes blended red/blue base
  color to `(0.2125, 0, 0.6375)`, and its indirect-only limitation is reported.
- This is Cycles socket-bake evidence, not final lit-BSDF conformance. AO
  multiplies base color as an explicit approximation. Remaining Standard PBR
  behavior, complete material-system conformance, supported-target budgets,
  and 8-layer performance remain open.
- `python -m unittest adm_blender.tests.test_material_math adm_blender.tests.test_material_system -q`:
  **PASS**, 50 tests. Python compilation for the preview module and test, and
  `git diff --check`: **PASS**.

## M3 terrain and physical-collider independence
- From `appartus_world_tile`, `python -m pytest tests/test_export.py::ExportTest::test_visual_control_and_preview_projection_effects_do_not_change_physical_colliders -q`:
  **PASS**, one test. Control-map, anti-tiling, stochastic, and triplanar
  variants preserve the baseline collision vertices, indices, physical IDs,
  and assignments; control-map pixels remain unchanged when stochastic
  sampling is enabled.
- Generated a temporary 33 × 33 World Tile with a painted physical-material
  region and an independent collision mesh, then ran
  `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_world_tile_collision_blender.py' 300`:
  **PASS**, Blender 5.2.3. All eleven checks passed: physical face assignments
  in the source ADM; collider and coefficients on import; assigned/unassigned
  FACE attributes; separate visual mesh import; a Cycles render change from
  red to green emissive preview material (maximum RGB channel delta `1.0`)
  while collision-face IDs remain unchanged; valid export after `.blend`
  save/reload; stable IDs and physical-material reference on re-export; and
  separation of assigned and unassigned collision faces. The generated
  fixture was removed afterward.
- Blender reported existing dependency-cycle warnings during render and
  save/reload. This verifies Blender's visual/collision data separation with
  an emissive render probe. ADM Studio now has a focused WebGL regression; see
  the Studio evidence below.

## M4 ADM Studio specialized-preview diagnostics
- `adm-studio/src/adm/__tests__/conformance.test.ts` verifies that Glass no
  longer reports a preview gap, Water no longer reports a gap for its tested
  Fresnel and UV effects, and Fur/Fabric warn for residual area-light/IBL
  fiber response.
- `npm run test:renderer` now renders Glass and Water Fresnel color and alpha
  at normal and grazing angles using the injected WebGL viewport shader. This
  verifies the specified Schlick coverage and tint formulas for the tested
  inputs; it does not establish full specialized-family conformance.

## M4 ADM Studio Scales specular response
- `npm run test:renderer` renders `adm.animal.scales@1.0.0` under a controlled
  directional light through the actual injected viewport shader. The test
  varies `specular_strength` from `0` to `1`, verifying the dielectric F0
  endpoints `0.04` and `0.08` produce a red-channel increase greater than one
  8-bit value.
- The shader also applies the profile's `scale_metallic` value and existing
  detail/normal texture branches. This test verifies only dielectric
  specular-strength sensitivity, not full Scales profile conformance.

## M4 ADM Studio Glass and Water Fresnel
- `npm run test:renderer` renders Glass and Water with the actual injected
  viewport shader at normal and grazing angles. The pixel test compares
  linear tint and straight-alpha coverage against each profile's IOR,
  transparency, and Schlick Fresnel formula.
- The test uses Glass tint/reflection `(0.72, 0.42, 0.18)` and
  `(0.95, 0.88, 0.76)`, transparency `0.82`, IOR `1.6`; Water tint
  `(0.04, 0.22, 0.38)`, transparency `0.74`, IOR `1.333`. Base alpha is
  `0.75`; measured output must remain within `0.025` alpha and `0.04` linear
  color per channel of the contract formula.
- A second WebGL test animates Water base-color and normal-map UVs across a
  clamped sampler boundary. It verifies repeat wrapping, both texture offsets,
  visible normal-map change, and restoration of the authored sampler when
  velocity returns to zero. Glass and Water now report no preview gap for
  their tested contracts.

## M4 ADM Studio Fur and Fabric fiber response
- `npm run test:renderer` renders both profiles through the injected WebGL
  shader under controlled directional, point, and spot lighting. The
  regression checks that anisotropy adds a measurable lobe, the Fur roughness
  and Fabric strength zero-weight endpoints suppress it, and tint and linear
  red-channel detail change the rendered output.
- The test compares lobe response across two light directions relative to the
  ADM tangent. It verifies the current punctual-light path, not area-light or
  image-based fiber lighting; the validator keeps that residual gap visible.
- Fur/Fabric full family conformance remains open.

## M3 ADM Studio rendered visual and physical independence
- `adm-studio/src/adm/__tests__/renderer.test.ts` renders the shared Standard
  PBR material factory before and after changing only `emissiveFactor`. The
  WebGL pixel changes while the primitive's
  `ADM_physical_surfaces_v1.faceMaterials` stays `['stone', 'wet-rock']`.
- `npm run test:renderer`: **PASS**, 14 WebGL tests. `npm test`: **PASS**, 48
  tests. `npm run lint` and `npm run build`: **PASS**; Vite reports its
  existing native-config and large-chunk warnings.

## M3 ADM Studio Standard PBR clearcoat
- The rendered clearcoat regression animates the material-system feature
  factor from zero to one in the shared Standard PBR factory. It verifies
  changed direct-light output without mutating the authored payload, and
  checks roughness plus a linear clearcoat-normal texture on UV1.
- The test establishes direct-light sensitivity for this clearcoat path only;
  it does not establish full Standard PBR or material-system conformance.

## M3 Blender Standard PBR clearcoat
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 240`:
  **PASS**, Blender 5.2.3. The Cycles socket-bake test verifies clearcoat
  weight `0.7` and roughness `0.2`; graph assertions confirm the optional
  linear image feeds a tangent-space Normal Map through the selected UV1 map
  into Principled `Coat Normal`.
- The same test follows an animatable feature-factor curve from `0.0` at frame
  1 to `1.0` at frame 25 through the Principled coat input. The authored feature
  factor remains `0.0`.
- `git diff --check` and Python compilation of the changed module and test:
  **PASS**. The full check-only matrix also passes with the updated regression.

## M3 Standard PBR emission and sheen
- Blender 5.2.3:
  `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 240`:
  **PASS**. The Cycles socket-bake regression verifies that an sRGB texel of
  `0.5` is decoded to linear before multiplication by factor
  `(0.5, 0.25, 0.75)`, producing approximately
  `(0.10702, 0.05351, 0.16053)` with emission strength `1.0`. A missing
  referenced texture produces an explicit preview diagnostic.
- ADM Studio `npm run lint`: **PASS**. `npm run test:renderer`: **PASS**,
  16 tests. The WebGL emission regression animates the material-system factor
  through the shared Standard PBR factory, verifies the sRGB texture and UV1,
  observes changed pixels, and confirms that the authored payload stays
  unchanged. The sheen regression compares zero and full strength under
  directional lighting, verifies a rendered color difference from its linear
  tint, and confirms that the factory builds a physical material.
- Blender's stable-address feature animation changes the emission input from
  black at frame 1 to green at frame 25 while the authored factor stays zero.
  Its Cycles socket bake returns approximately `(0, 0.21404, 0)`.
- The Blender sheen regression verifies Principled `Sheen Weight` `0.65` and
  `Sheen Tint` `(0.8, 0.3, 0.15)`. A separate 32 × 32 Cycles render compares
  sheen strength zero and `0.65` on a grazing-angle sphere; the tested pixel
  changes from black to approximately `(0.843, 0.545, 0.400)` in display RGB.
- A second Cycles render compares clearcoat factor zero and `0.65` at the
  sphere's central highlight; the tested display pixel changes from black to
  white. This verifies factor sensitivity, not clearcoat roughness or normal
  mapping.
- Python compilation and `git diff --check`: **PASS** after the focused tests.
- The Cycles and WebGL tests verify selected emission and sheen behavior, not
  full Standard PBR lighting or material-system conformance.

## M3 Blender Standard PBR vertex bindings
- `adm_blender/tests/test_shader_preview.py` on Blender 5.2.3:
  **PASS**. A Standard PBR clearcoat payload now accepts a
  `COLOR_1.R -> EFFECT_MASK(clearcoat/factor)` binding. The Cycles socket
  regression sets `COLOR_1.R` to `0.25` and verifies that the Principled clearcoat
  weight becomes `0.175` for a factor of `0.7`. The test also preserves
  clearcoat factor animation and authored-payload isolation.
- Unsupported vertex semantics are reported explicitly; Standard PBR preview
  no longer aborts solely because a registered vertex binding is present.
- This is selected binding evidence, not complete Standard PBR vertex-binding
  conformance or cross-consumer parity.

## M3-M4 additional module approximations
- Blender 5.2.3 Cycles shader-preview test: **PASS**. A Standard PBR
  `anisotropy` feature maps strength `0.75` and roughness `0.55` to Principled
  inputs; a metallic-flake feature is explicitly diagnosed as approximate noise
  variation. Transmission, Organic, Fiber, and Water payload modules map
  thin transmission, subsurface, anisotropy, depth tint, foam, wave, and flow
  fields to the available preview paths and report unsupported resources.
- ADM Studio lint and 48 unit tests: **PASS**. Studio WebGL renderer suite:
  **PASS**, 17 tests. The shared PBR factory now maps anisotropy strength and
  roughness, thin-transmission tint/strength, metallic-flake variation,
  subsurface diffuse-wrap roughness, water depth tint, foam strength, and
  interactive/runtime diagnostics.
- These additions improve parameter sensitivity and diagnostics. They do not
  claim normative volumetric absorption, thickness-aware subsurface transport,
  calibrated flake lobes, scene-depth foam, geometric waves, or area-light/IBL
  fiber conformance.

## M3-M5 local resource-budget report
- `python tools/measure_material_resource_budget.py`: **PASS**. It writes
  `dist/material-resource-budget.json` with deterministic 512 × 512 RGBA
  reference estimates:
  - 1 layer: 7 texture slots, 7 samplers, 7 MiB
  - 2 layers: 14 texture slots, 14 samplers, 14 MiB
  - 4 layers: 28 texture slots, 28 samplers, 28 MiB
  - 8 layers: 56 slots/samplers, 56 MiB reference estimate, but rejected by the
    ADM schema and not presented as supported or measured target performance.
- These values are workload estimates, not GPU ceilings. They do not establish
  workstation, PS5, or Echo3D budgets and keep 8-layer support gated.

## 1.24.53 full release matrix
- `.\build.bat -CheckOnly`: **PASS** before the 1.24.53 release build.
- `.\build.bat`: **PASS**. All configured Python, ADM standard, Blender,
  Studio, registry, and package steps passed; external-fixture skips remained
  expected and unchanged.
- Version changed from `1.24.52` to `1.24.53`.
- Artifacts:
  `dist/adm_tools-1.24.53.zip`,
  `dist/build-report-1.24.53.txt`,
  `dist/qa-report-1.24.53.json`,
  `dist/qa-report-1.24.53.md`.
- This package records the 1.24.53 implementation increment only; it does not
  certify M3 or M4 complete or supported-target 8-layer budget conformance.

## 1.24.54 M3-M4 module increment
- Check-only build matrix: **PASS**.
- Full `.\build.bat` matrix: **PASS**.
- Version changed from `1.24.53` to `1.24.54`.
- Artifacts:
  `dist/adm_tools-1.24.54.zip`,
  `dist/build-report-1.24.54.txt`,
  `dist/qa-report-1.24.54.json`,
  `dist/qa-report-1.24.54.md`.
- Added module approximations and their Blender/Studio renderer regressions are
  covered above. Full normative conformance remains diagnosed rather than
  inferred from these passing increment tests.

## Full check-only build matrix
- `.\build.bat -CheckOnly`: **PASS**, all 46 configured steps and 2,514 test
  cases passed, with 0 failures and 10 skips. Seven skips are external-asset
  catalog conditions; the remaining three are symlink tests blocked by Windows
  permissions.
- `dist/check-report-1.24.52.txt`, `dist/qa-report-1.24.52.json`, and
  `dist/qa-report-1.24.52.md` record the run. The add-on version remained
  `1.24.52`; check-only mode skipped packaging.
- The full matrix preceded the additional Blender clearcoat Cycles render;
  the updated `test_shader_preview.py` was rerun separately and passed.
- ADM Studio after the emission and sheen changes: `npm run lint`,
  `npm test` (**48 passed**), `npm run test:renderer` (**16 passed**),
  `npm run test:interop` (**15 passed**), and `npm run build`: **PASS**.
  Vite reports its existing native-config and large-chunk warnings.

## 2026-12-02 — Standard PBR WETNESS binding
- `python -m py_compile adm_blender\blender\shader_preview.py adm_blender\tests\test_shader_preview.py`:
  **PASS**.
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\adm_blender\tests\test_shader_preview.py' 600`:
  **PASS**. The Blender 5.2.3 Cycles socket suite passes after the
  `WETNESS` binding is mapped to preview albedo darkening and roughness
  reduction, with its approximation recorded explicitly.
- `.\build.bat -CheckOnly` for baseline version 1.24.54: **PASS**, all 46
  configured steps and 2,514 test cases, 0 failures, 10 skips.

## 1.24.58 M6–M10 completion release build (2026-12-02)
- M6 Blender authoring operators verified in headless Blender 5.2.3 (`adm.material_system_apply_preset`, `adm.material_system_init_family`, `adm.material_system_add_feature`, `adm.material_system_remove_feature`, `adm.material_system_clear`).
- M7 ADM Studio inspector & viewport water-time updates: `npm run lint` (**PASS**), `npm test` (**50 passed, 0 failed**), `npm run test:interop` (**15 passed, 0 failed**), `npm run build` (**PASS**).
- M8 World Tile (`appartus_world_tile`): `python -m pytest tests -q` with absolute `PYTHONPATH`: **267 passed, 0 failed** (including `test_material_system_layered_export_validates_and_preserves_colliders`).
- M9 & M10 Material Lab fixtures & compatibility matrix: `python .\adm-standard\tools\build_material_lab_and_matrix.py --check` (**PASS**); cross-validated by Python (`test_material_system.py`: **20 passed**, `test_container.py`: **30 passed**) and ADM Studio (`materialSystem.test.ts`).
- Full `.\build.bat`: **PASS** (exit 0); bumped add-on from `1.24.57` to `1.24.58` and packaged `dist/adm_tools-1.24.58.zip` with `dist/build-report-1.24.58.txt`, `dist/qa-report-1.24.58.json`, and `dist/qa-report-1.24.58.md`.

## 1.24.57 M3–M5 completion release build (2026-12-02)
- `python -m unittest adm_blender.tests.test_material_system -q`: **PASS** (19 tests, including 6-state capability reporting).
- `python .\tools\run_blender_test.py 'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe' '.\tools\run_material_conformance_lab.py' 600`: **PASS** (9/9 lit-render Cycles assertions, 14 PNGs in `dist/render-evidence/`, report `dist/render-conformance-report.json`).
- `python .\tools\measure_material_resource_budget.py`: **PASS** (RTX 4070 / Vulkan 1.4.363, 1/2/4-layer workloads measured, 8-layer formally rejected; `dist/material-resource-budget.json`).
- ADM Studio: `npm run lint` (**PASS**), `npm test` (**49 passed, 0 failed**), `npm run test:renderer` (**18 passed, 0 failed**), `npm run test:interop` (**15 passed, 0 failed**), `npm run build` (**PASS**).
- World Tile (`appartus_world_tile`): `python -m pytest tests -q` with absolute `PYTHONPATH`: **266 passed, 0 failed** (5 existing PyVista future warnings).
- `.\build.bat -CheckOnly`: **PASS** (exit 0).
- Normal `.\build.bat`: **PASS** (exit 0); bumped add-on from `1.24.56` to `1.24.57` and packaged `dist/adm_tools-1.24.57.zip` with `dist/build-report-1.24.57.txt`, `dist/qa-report-1.24.57.json`, and `dist/qa-report-1.24.57.md`.

## 1.24.56 release build
- Post-change `.\build.bat -CheckOnly`: **PASS**.
- Normal `.\build.bat`: **PASS**; build policy bumped the add-on from 1.24.55
  to 1.24.56 and packaged `dist/adm_tools-1.24.56.zip`.
- Reports:
  `dist/build-report-1.24.56.txt`,
  `dist/qa-report-1.24.56.json`,
  `dist/qa-report-1.24.56.md`.
