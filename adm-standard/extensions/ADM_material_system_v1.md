# `ADM_material_system_v1`

Version 1.0.0 defines a material data envelope for producers and readers that
need to exchange resolved shader-family, layer, feature, and vertex-binding
requirements. It does not define executable shader code or renderer-local
quality settings.

## Declare the extension

When a material contains this extension, list `ADM_material_system_v1` in the
file-level `extensionsUsed` array. List it in `extensionsRequired` when a
family or required feature cannot be replaced by the material's portable PBR
fields. A reader that does not support a required extension MUST reject the
asset. A reader MAY ignore an unknown optional extension under the core
extension rules.

The extension payload MUST contain `version`, `family`, `features`, and
`vertexBindings`. `version` MUST be `"1.0.0"`. Validate the payload against
[`ADM_material_system_v1.schema.json`](../schemas/ADM_material_system_v1.schema.json)
and resolve its family, features, and parameter definitions from the
[material registry](../materials/registry.json).

## Select a family and configure its layers

`family.id` and `family.version` MUST identify an exact family definition in
the registry. `family.parameters` contains typed family values. A producer MAY
omit a parameter with a registry default; readers use that default. Unknown
parameter IDs, wrong types, non-finite numeric values, and out-of-range values
are invalid.

Only a family that defines layer counts may include `family.layers`. Each
layer MUST have a unique stable `id` and a `parameters` object. The
`Layered Surface` family supports one, two, or four active layers. Eight-layer
support remains unproven; a producer MUST NOT claim it as supported. A
`physicalSurfaceId`, when present, MUST reference an entry in the file's
`physicalMaterials` array. It is authoring metadata only. It MUST NOT change
collider geometry, per-face physical assignments, friction, restitution, or
collision behavior.

Each layer's parameters use the `layerParameters` definitions for the selected
family. Layer order determines blend-channel order, but parameter addresses
use stable layer IDs rather than array indexes.

## Add feature instances

Each `features` item identifies a registered module by exact `id` and
`version`, and MUST provide a unique, immutable `instanceId` and a Boolean
`required` value. `parameters` contains overrides for that module's
parameters; omitted values use registry defaults. A material MAY include
multiple instances of the same module when their `instanceId` values differ.
The payload MUST contain no more than 64 feature instances.

The selected family MUST support every listed module. Required dependencies
MUST be present, module conflicts MUST be absent, and the dependency graph
MUST be acyclic. A reader MUST reject an unknown or incompatible required
module. A reader MAY omit an unsupported optional module only when the
registry defines its fallback, and MUST report that fallback.

Runtime resources are typed inputs, not authored parameter overrides. When a
resource is unavailable, a reader MUST apply the registry fallback and report
the resource ID and fallback. If a required resource uses
`REJECT_REQUIRED_INSTANCE`, a reader MUST reject an active required feature
that depends on it. A reader MAY omit an optional feature in that case only
when the module defines an applicable fallback; it MUST report the omission.

## Bind vertex channels

Each `vertexBindings` item maps a `COLOR_0` or `COLOR_1` channel to a
registered semantic. A `LAYER_WEIGHT` binding MUST reference a stable `layerId`
in the selected family. An `EFFECT_MASK` binding MUST identify a feature
instance and parameter. The `vertex_masks` feature declares the layer-weight
source mode, texture input, strength, normalization, and zero-sum behavior.
Readers MUST apply the selected mode and MUST NOT infer a vertex/texture
combination.

The `weight_texture` parameter references a linear RGBA data texture. Its
`texCoord` selects the UV set, and the referenced texture's sampler controls
filtering and wrapping. Texture channels map to layers in stable layer order.
`TEXTURE_RGBA` uses R, G, B, and A for the first four layers.
`TEXTURE_RGB_IMPLICIT` uses R, G, and B for the first three layers and assigns
`max(0, 1 - R - G - B)` to the fourth. A material with fewer than four layers
uses only the first N channels before normalizing.

Normalize the vertex and texture source weights before combining them. Apply
`strength` in `[0, 1]` as follows:

- `VERTEX_ONLY` uses vertex weights and does not sample the texture.
- `TEXTURE_RGBA` and `TEXTURE_RGB_IMPLICIT` linearly interpolate from vertex
  weights to texture weights.
- `VERTEX_MULTIPLY` normalizes the per-layer vertex/texture products, then
  interpolates from vertex weights to those products.
- `VERTEX_OVERRIDE` interpolates each vertex weight toward its texture weight
  using `strength * override_mask[layer]`.
- `VERTEX_MODULATE` multiplies each vertex weight by
  `1 - strength + strength * N * texture_weight`, where N is the active layer
  count.

Normalize the combined weights before composition. `NORMALIZE_SUM` divides
non-negative weights by their sum. `CLAMP` first clamps each weight to `[0, 1]`
and then normalizes the sum. When a weight set sums to zero,
`FIRST_STABLE_LAYER` assigns full weight to the first layer and `UNWEIGHTED`
assigns equal weights. If a selected texture mode has no usable weight
texture, use vertex weights and report the fallback.

The version 1.0.0 schema restricts bindings to `COLOR_0` and `COLOR_1`.
The payload MUST contain no more than eight bindings, one for each available
attribute/channel pair. Readers MUST reject duplicate attribute/channel
bindings and references to missing layers or feature instances. Preserve the
source vertex data when a binding is optional and unsupported; report when the
bound effect is omitted.

## Resolve parameters and evaluate materials

Resolve each material parameter in this order:

1. Apply family or module defaults.
2. Resolve preset defaults in the authoring application.
3. Apply authored material values.
4. Apply animation output.
5. Apply explicit per-instance runtime overrides.

The preset name is authoring metadata and MUST NOT determine rendering
behavior. Exported material data MUST contain the resolved family, layer,
feature, parameter, and vertex-binding data needed by a reader.

Evaluate material data in the following order:

1. Resolve the family, feature versions, dependencies, and required
   capabilities.
2. Resolve defaults, authored values, animation, overrides, and runtime
   inputs.
3. Resolve vertex bindings and the base coordinate contexts used by layer
   weights, including Control Maps.
4. Compute camera-independent base layer weights using the declared source
   mode, normalization, and zero-sum behavior.
5. Resolve other coordinate and projection contexts, including per-layer
   transforms and any anti-tiling or stochastic taps. Keep Control Maps and
   macro maps in their independently defined contexts.
6. Evaluate parallax or parallax occlusion mapping (POM) for each active
   layer and sampling context. Apply each resulting offset only to that
   context's maps. Evaluate POM per tap or projection when the feature contract
   requires it. Do not feed view-dependent results back into base weights.
7. Sample the resulting height data and compute final height-blended weights.
   Normalize the weights and retain the base weights when height blending is
   disabled or all height sources are absent.
8. Sample and compose layer properties with the final weights. Detail and
   macro maps use their own coordinate contexts unless a feature contract
   explicitly defines a shared transform.
9. Reconstruct and compose normals in the final tangent frame.
10. Apply surface overlays, dirt, wear, and weathering.
11. Evaluate family lighting, emission, and transparency with the declared
    runtime inputs and fallbacks.

Physical material assignment remains independent of visual evaluation. A
producer MAY use camera-independent authored weights to classify surfaces,
but it MUST store stable physical assignments separately. Lighting, camera
position, parallax, POM, and final color MUST NOT change physical assignments.

For scalar and color properties, compute the arithmetic weighted sum of the
resolved per-layer values using the final normalized weights. Evaluate color
and emissive values in linear space. Blend tangent-space normals separately as
a weighted vector sum, then normalize the result; use the neutral tangent
normal `[0, 0, 1]` for a missing layer normal. The shared
[`material_layer_blending_v1.json`](../fixtures/expectations/material_layer_blending_v1.json)
fixture defines reference vectors for scalar, color, and emissive composition.

## Resolve presets, vertex values, and animation

The canonical registry stores built-in presets as data. An authoring consumer
resolves a preset to its family, layer, feature, parameter, and binding values
before export. A custom preset uses the same family and feature structure and
does not need a renderer branch. The Python reference resolver accepts either a
registered preset ID or a preset definition and returns the resolved payload
without serializing a preset name.

Resolve parameter values in this order: registry defaults, preset defaults,
authored values, animation output, then per-instance overrides. Animation and
override maps use the stable parameter addresses described in the material
registry decisions; they do not use preset names or layer indexes. Numeric
scalar and vector values can use linear interpolation. Boolean and enum
parameters are animatable only when their registry definition explicitly sets
`interpolation` to `STEP`. Runtime scene resources remain separate inputs and
must not be merged into authored parameter values.

### Animate a material-system parameter

An ADM_ANIM channel may use `target.kind: "materialSystemParameter"` and
`path: "value"` to animate one registered family, layer, or feature parameter.
The target identifies the material through its `animationId`, and identifies
the parameter owner by exact registry identity and stable IDs:

```json
{
  "kind": "materialSystemParameter",
  "materialId": "body",
  "scope": "layer",
  "familyId": "adm.family.layered_surface",
  "familyVersion": "1.0.0",
  "layerId": "stone",
  "parameterId": "roughness_factor"
}
```

The target shape depends on `scope`:

- `family` requires `familyId`, `familyVersion`, and `parameterId`.
- `layer` adds `layerId`, which identifies the layer by its stable `id`, not
  its current array index.
- `feature` adds `featureId`, `featureVersion`, and `instanceId`. The instance
  ID identifies the feature instance; it does not replace the registered
  feature ID and version.

Every target requires `kind`, `materialId`, `scope`, and the exact family
identity fields. Targets MUST contain only the fields for their selected
scope. The family and feature versions MUST match the material and registry.
Readers MUST reject unknown or missing materials, families, layers, features,
parameters, and version mismatches; they MUST NOT migrate a target implicitly.
An optional channel may be omitted only under the core ADM_ANIM optional-target
rule, and the reader must report that omission.

The parameter definition MUST set `animatable` to `true`. `F32`, `VEC2`,
`VEC3`, and `VEC4` values use the corresponding F32 `SCALAR`, `VEC2`, `VEC3`,
or `VEC4` sampler output. These numeric parameters support `LINEAR` or `STEP`
sampling. `BOOL` and `ENUM` values are supported only when the registry
definition explicitly sets `interpolation` to `STEP`; they use an F32 `SCALAR`
sampler whose Boolean keys are `0` or `1`, and whose enum keys are zero-based
indexes into the definition's ordered `values` array. Readers MUST reject
non-integral or out-of-range discrete keys and MUST reject `LINEAR` or
`CUBICSPLINE` interpolation for these discrete values. Texture and other
non-numeric parameter types are not animatable.

The animation library MUST list `ADM_material_system_v1` in both
`extensionsUsed` and `extensionsRequired` when it contains one of these
channels. This makes the target's parameter namespace and registry binding
explicit; a reader without support rejects the library instead of treating
the channel as an ordinary shader parameter.

For vertex bindings, a missing `COLOR_0` or `COLOR_1` value contributes zero.
Apply the selected weight mode, normalization, and zero-sum behavior. The
default zero-sum behavior assigns full weight to the first stable layer;
`UNWEIGHTED` assigns equal weights. A source attribute/channel pair can have
only one binding in version 1.0.0. Readers reject duplicate bindings instead
of guessing how multiple consumers combine. Effect-mask values remain separate
from final effect intensity.

The reference calculations use these contracts:

- Standard PBR passes the core metallic-roughness factors through unchanged.
  `OPAQUE` coverage is one, `MASK` coverage is one when alpha is greater than
  or equal to the cutoff, and `BLEND` coverage equals alpha.
- Transmission uses Schlick Fresnel with `F0 = ((IOR - 1) / (IOR + 1))^2`.
  The absorption color is the retained linear light after one meter of travel.
  Thin transmission uses the authored thickness as its optical distance;
  solid transmission divides thickness by the absolute view cosine, bounded
  below by `0.001`.
- Organic transport uses a diffuse-wrap approximation. Fiber response uses a
  tangent-oriented anisotropic reference lobe. These calculations do not
  establish subsurface-scattering or anisotropic renderer conformance.
- Water depth uses exponential attenuation with the authored clarity distance.
  Without scene depth, use the authored shallow-water tint. Interactive
  surfaces select the runtime texture only when enabled and available;
  otherwise they use the static PBR color.

These Python calculations are reference behavior, not proof that Blender,
ADM Studio, or another consumer renders the effects. Renderer support,
resource budgets, and cross-consumer visual conformance remain separate
verification requirements.

The Blender ADM_ANIM validator and import/export paths support this target
shape. This slice does not add ADM Studio playback or dynamic material-system
parameter controls in Blender's authoring UI.

## Example

The following fragment configures two PBR layers and maps two vertex channels
to their stable IDs:

```json
{
  "extensionsUsed": ["ADM_material_system_v1"],
  "extensionsRequired": ["ADM_material_system_v1"],
  "materials": [{
    "name": "stone_over_soil",
    "baseColorFactor": [0.35, 0.32, 0.28, 1.0],
    "metallicFactor": 0.0,
    "roughnessFactor": 0.9,
    "extensions": {
      "ADM_material_system_v1": {
        "version": "1.0.0",
        "family": {
          "id": "adm.family.layered_surface",
          "version": "1.0.0",
          "parameters": {},
          "layers": [
            {"id": "soil", "parameters": {}},
            {"id": "stone", "parameters": {}}
          ]
        },
        "features": [{
          "id": "adm.feature.vertex_masks",
          "version": "1.0.0",
          "instanceId": "layer_weights",
          "required": true,
          "parameters": {"weight_mode": "VERTEX_ONLY"}
        }],
        "vertexBindings": [
          {
            "attribute": "COLOR_1",
            "channel": "R",
            "semantic": "LAYER_WEIGHT",
            "layerId": "soil"
          },
          {
            "attribute": "COLOR_1",
            "channel": "G",
            "semantic": "LAYER_WEIGHT",
            "layerId": "stone"
          }
        ]
      }
    }
  }]
}
```

This example shows the extension payload shape; the containing file still
requires all core manifest fields. The top-level PBR values provide the
portable fallback when the extension is optional.
