# Mission decisions

Record rationale, alternatives, consequences, and verification for each
architectural decision.

## Accepted constraints
- Breaking changes are authorized. Do not add compatibility layers or
  migration tooling unless later evidence shows they are necessary.
- Preserve useful existing behavior. Do not remove a profile before the
  feature-preservation matrix and replacement tests cover its capabilities.
- The target begins with seven shader families: Standard PBR, Layered Surface,
  Transmission, Organic, Fiber, Water, and Interactive Surface.
- Presets describe authoring defaults; they do not define new rendering
  technologies.
- ADM remains renderer-independent. Runtime inputs and renderer-local quality
  settings must remain distinct from authored material data.
- Visual material changes must not change collision geometry, physical
  material assignment, friction, restitution, or physical surface IDs.
- Unsupported required features must produce explicit diagnostics rather than
  silent no-ops.
- Parsing, validation, node creation, or shader compilation alone does not
  prove visual conformance.

## Pending decisions
- Complete verification of the full family/module registry and built-in preset
  defaults, including renderer-specific support diagnostics.
- Measure numeric layer, texture, sampler, variant, and memory budgets on
  supported targets; 8-layer support remains undecided pending those results.
- Define the full supported-combination table and renderer-specific capability
  diagnostics for every family/module and runtime resource.
- Resolve the known parallax self-shadowing neutrality conflict before
  combining it across all families.

## Evidence log
- Intake showed 48 versioned shader profiles across 22 shader IDs in
  `adm-standard/shaders/registry.json`.
- `adm-standard/tools/build_shader_registry.py` generates that registry from
  `adm_blender/core/constants.py`. ADM Studio keeps a TypeScript mirror; its
  stale 43-profile copy was corrected, the validation-panel count is derived
  from the mirror, its test asserts 48 entries, and all 48 profile/version
  pairs match the generated registry.
- Baseline validation passed for the repository check matrix, World Tile,
  and ADM Studio; exact results are in `TESTS.md`.
- The initial source audit found that Studio has no profile-specific Glass
  or Water rendering branches and does not apply the registered Fur, Fabric,
  and Scales effects. These remain gaps to diagnose or implement, not accepted
  architectural decisions.
- The M0 inventory verified all 48 profile/version identities and every
  non-description Studio parameter field against the generated registry.
  Sixty-one parameter descriptions remain different; the two shortened core
  contract fragments were corrected. M1 now generates Blender and Studio
  profile data from the canonical material registry; family/module/preset
  runtime integration remains part of M2.
- The canonical registry defines seven families, 33 modules, 21 built-in
  presets, and all 48 transition profiles. Its schemas and semantic checks
  pass, including 1/2/4-layer payloads and rejection of unproven 3/8-layer
  payloads. Eight-layer support remains unproven.
- `build_material_registry.py` generates the Blender and Studio data, and
  `build_shader_registry.py` generates the compatibility shader registry.
  Stale-output checks run in CI and the repository build matrix. The existing
  Blender and Studio shader-profile consumers now read their generated profile
  data; no legacy profile has been removed.
- M0 found explicit non-visual data that must not be mistaken for shader
  output: terrain porosity is optional descriptive metadata, and the BC5
  role-fallback extension preserves a separate portable core-PBR normal image.
  Legacy `ADM_material_layers_v1` also carries the complete two-layer PBR
  contract and must be represented in the replacement.
- No implementation profiles have been removed or replaced.
- The feature-preservation matrix is complete as an M0 inventory; all
  unverified renderer behavior, mip/seam behavior, and independent-reader
  interoperability remain explicitly marked as open evidence gaps. No profile
  has been approved for removal.

## M1 architecture decisions

### M1-01 — Keep the normative material registry in `adm-standard`

**Decision:** Author one JSON registry at
`adm-standard/materials/registry.json`, validated by a schema in
`adm-standard/schemas/`. The registry owns family, feature-module, preset,
parameter, compatibility, runtime-resource, and evaluation-stage definitions.
Generate Python and TypeScript registries from this source and fail CI when
generated files are stale. The current shader registry becomes generated
transition output and is removed only after its consumers and assets no longer
depend on it.

**Rationale:** `adm_blender/core/constants.py` currently generates
`adm-standard/shaders/registry.json`, while Studio maintains a separate
TypeScript mirror. M0 found 61 description differences and a stale profile
count. A portable JSON source lets the standard, Blender, and Studio consume
the same normative definitions without making ADM depend on Python or
TypeScript.

**Alternatives considered:** Keep Python as the source (Studio would still need
a generated or independently maintained copy); maintain the current mirrors
(already drifted); use YAML (adds parser/tooling dependencies without improving
consumer interoperability).

**Consequences:** Add deterministic generators and stale-output checks.
Generated files are not edited manually. Preserve the old registry only as a
generated transition artifact; do not add runtime translation behavior.

**Verification:** Validate the source against JSON Schema, regenerate twice
and compare byte-for-byte, and test that Python and Studio consume the same
family/module/preset and parameter identities.

### M1-02 — Serialize resolved family and feature configuration

**Decision:** Carry the resolved material model in the versioned
`ADM_material_system_v1` material extension. Its payload contains:

- `version` identifies the extension payload version.
- `family` contains a stable family ID, version, and family parameters. A
  layered family also contains an ordered `layers` array; each layer has a
  stable ID and typed parameters.
- `features` is a list of versioned module instances with a unique,
  immutable `instanceId`, an explicit required/optional flag, and typed
  parameters.
- `vertexBindings` maps attributes and channels to typed semantic targets.
  Bindings identify layer weights by stable layer ID, not array position.

Do not serialize a preset name as rendering behavior. Presets populate the
authoring UI and resolve to explicit family, feature, parameter, and binding
data before export. Existing core PBR fields remain the portable fallback
where applicable. Declare the extension in `extensionsUsed`; declare it in
`extensionsRequired` when the selected family or any required feature cannot
be replaced by the portable fallback.

**Alternatives considered:** Add a new core `materialModel` property (requires
changing ADM 1.0 material field rules); continue overloading shader IDs and
`shaderParameters` (keeps profile names as rendering technology); serialize
only a preset (requires the consumer to know authoring data and obscures
resolved requirements); put every capability in one untyped feature bag
(weakens validation and versioning).

**Consequences:** Every exported material describes the features a consumer
must evaluate without looking up a preset. Repeated modules use stable instance
IDs rather than list positions. Existing shader profiles remain unchanged
until replacements and tests exist.

**Verification:** Schema and registry tests reject duplicate instance IDs,
invalid family/module versions, unknown or out-of-range parameter values,
invalid target bindings, and preset-only exports.

### M1-03 — Version stable identities and parameter addresses

**Decision:** Use reverse-DNS-style IDs with independent semantic versions:
`adm.family.<name>`, `adm.feature.<name>`, and `adm.preset.<name>`.
Animation and runtime overrides address a parameter by material ID, scope
(`family`, `layer`, or `feature`), family/module identity and version,
parameter ID, and stable `layerId` or feature `instanceId` when applicable.
Preset IDs and list offsets are never part of an address.

Parameter precedence is family/module defaults, preset defaults resolved at
authoring, authored values, animation output, then explicit per-instance
overrides. Layer parameters use the stable layer ID in their address. Global
runtime resources (such as time or scene depth) are typed inputs, not hidden
parameter overrides. Renderer quality settings remain local. Boolean and
enumerated parameters use discrete/step evaluation unless their definition
explicitly specifies another valid interpolation.

**Alternatives considered:** Address parameters by UI label, profile name,
array position, or preset (each changes when presentation or ordering changes);
merge global resources into authored values (conflates scene and material
state).

**Consequences:** Renaming a preset does not break animations. A semantic
family/module version change is explicit and requires an address migration or
an unsupported-target diagnostic.

**Verification:** Round-trip family, layer, and feature animation and override
targets through export, import, save/reload, and Studio assembly; test missing
and version-mismatched targets and discrete interpolation.

### M1-04 — Declare module compatibility and fallback behavior

**Decision:** Each family and feature definition declares supported family
versions, required modules, conflicts, resource inputs, and compile-time
variants. Validate module dependencies as an acyclic graph. Each feature
instance explicitly declares whether it is required. Reject unsupported
required features. An optional feature may be omitted only when the registry
defines a fallback and the consumer reports that fallback; otherwise report
the unsupported combination and do not claim conformance.

**Rationale:** M0 found that Studio validation can succeed while the viewport
does not implement Glass, Water, or Fur, and that multiple terrain extensions
have partial renderer support. Schema acceptance must not imply rendering
support.

**Alternatives considered:** Treat every unknown feature as harmless; silently
drop optional features; let each renderer infer dependencies from preset names.
Each hides capability loss or makes consumers disagree.

**Consequences:** A compatibility table and diagnostics are part of the
registry contract. Renderer support remains separately reported from parse
and validation support.

**Verification:** Test unknown required and optional features, declared and
missing fallbacks, incompatible family/module pairs, dependency cycles, and
missing runtime resources.

### M1-05 — Keep visual evaluation deterministic and physical data separate

**Decision:** Use one normative staged evaluation order:

1. Resolve family, modules, versions, and required capabilities.
2. Resolve defaults, authored values, animation, overrides, and runtime inputs.
3. Resolve explicit vertex bindings and the base coordinate/projection
   contexts used by layer-weight inputs, including Control Maps.
4. Compute camera-independent base layer weights using an explicit source
   mode. Preserve the six existing Control Map modes (`VERTEX_ONLY`,
   `TEXTURE_RGBA`, `TEXTURE_RGB_IMPLICIT`, `VERTEX_MULTIPLY`,
   `VERTEX_OVERRIDE`, and `VERTEX_MODULATE`); do not infer a combination.
   Apply the configured normalization and zero-sum behavior, whose defaults
   are sum normalization and first-stable-layer fallback. Keep permission
   masks separate from blend weights.
5. Resolve the remaining declared coordinate and projection contexts,
   including per-layer transforms and any anti-tiling or stochastic taps.
   Keep Control Maps and macro maps in their independently specified contexts.
6. For each active layer and sampling context, evaluate parallax or POM from
   that context's height data. Apply the resulting offset only to the same
   context's maps. Evaluate POM independently for each tap or projection when
   its contract requires it; never feed view-dependent results back into base
   layer weights.
7. Sample the resulting height data and compute final height-blended weights.
   Normalize the weights, preserve zero base weights, and use the original
   weights when height blending is disabled or all height sources are absent
   as defined by the feature contract.
8. Sample and compose each layer's surface properties with the final weights.
   Detail and macro maps use their own declared coordinate contexts and do
   not inherit another feature's offsets unless the contract explicitly says
   so.
9. Reconstruct and compose normals in the final tangent frame.
10. Apply surface overlays, dirt, wear, and wetness to the composed properties.
11. Evaluate family lighting, then emission and transparency using the
    family's declared runtime inputs and fallback rules.

### M3-01 — Define layered weight-source semantics

**Decision:** The `vertex_masks` feature uses an optional linear RGBA
`weight_texture`. Its `texCoord` selects the UV set; the referenced ADM
texture's sampler controls filtering and wrapping. Channels correspond to
layers in stable order. `TEXTURE_RGB_IMPLICIT` derives the fourth channel as
`max(0, 1 - R - G - B)` and materials with fewer layers use only the first N
channels.

Normalize source weights before combination and final weights before
composition. `TEXTURE_RGBA` and `TEXTURE_RGB_IMPLICIT` interpolate from vertex
weights toward texture weights by `strength`. `VERTEX_MULTIPLY` normalizes
per-layer products before that interpolation. `VERTEX_OVERRIDE` uses
`strength * override_mask[layer]` per layer. `VERTEX_MODULATE` multiplies each
vertex weight by `1 - strength + strength * N * texture_weight`, where N is the
active layer count. `CLAMP` clamps each weight to `[0, 1]` before sum
normalization; `NORMALIZE_SUM` normalizes non-negative values by their sum.
For a zero sum, `FIRST_STABLE_LAYER` selects the first layer and `UNWEIGHTED`
assigns equal weights. If a selected texture mode has no usable map, preserve
vertex weights and report the fallback.

**Alternatives considered:** Infer texture/vertex combination from the mode
name or silently substitute a renderer-specific default. Both approaches make
different readers produce different weights.

**Verification:** Python reference tests and Blender 5.2.3 Cycles socket bakes
cover all six modes, both normalization policies, both zero-sum policies, and
the texture parameter's import/export/save-reload path. ADM Studio has WebGL
pixel tests for Layered Surface factors and all six weight modes, but continues
to classify the extension as unsupported overall until the complete contract
is implemented.

Physical material assignment, collision geometry, friction, restitution, and
stable physical IDs are resolved independently; visual weights may inform
authoring-time classification only when the producer stores stable results
from camera-independent data.

**Rationale:** Existing layered-height contracts compute base weights at
original coordinates, evaluate per-layer parallax/POM, then derive final
height-blended weights from the offset height samples. Anti-tiling and
stochastic contracts apply their transforms before POM and perform POM per tap.
The order preserves those dependencies while keeping Control Map weights and
macro sampling independent from view-dependent texture transforms.

**Alternatives considered:** One monolithic shader with implicit ordering;
profile-specific ordering inferred from shader names; applying every offset to
every texture. These approaches obscure dependencies and reproduce existing
terrain-only branches.

**Consequences:** Each module declares its stage, inputs, outputs, and ordering
constraints. Combinations without a defined order are invalid until specified.
Direct-light parallax self-shadowing remains a separate lighting-stage feature
and needs a documented neutrality rule before it can be combined with every
family.

**Verification:** Add independent vectors and matched render tests for layer
weights, height blending, per-tap POM, triplanar projection, map-coordinate
independence, normal composition, and unchanged collision/physical outputs.

### M1-06 — Bound variants by active features, not material values

**Decision:** Generate variants from the family/version, sorted feature
identities and versions, feature multiplicity, compile-time options, active
layer count, and renderer-local quality tier. Preserve an explicit order only
when composition order changes generated code. Exclude feature instance IDs,
numeric runtime parameters, texture object IDs, and preset names. Hash a
versioned canonical serialization with SHA-256 for the stable feature
signature and pipeline-cache key.

Require 1-, 2-, and 4-layer support through the common Layered Surface
architecture. Evaluate 8 layers with measured shader cost, sampler use, and
GPU memory before declaring support; do not assume an 8-layer universal
variant. Quality tiers may select declared optional features but may not
silently remove required features.

**Alternatives considered:** Compile one shader per material value (unbounded
variants); one shader with every feature enabled (unbounded runtime work); use
an order-sensitive list hash (equivalent configurations create duplicate
pipelines).

**Consequences:** The registry declares compile-time versus runtime fields and
resource requirements. Numerical layer and sampler budgets remain open until
measured on supported targets.

**Verification:** Canonical signatures remain stable under feature-list
reordering, instance-ID changes, and runtime parameter changes; they change
when compile-time structure, feature multiplicity, or meaningful composition
order changes, and produce bounded variant counts in the material laboratory.
