## 18. Animation layering and blending

The file DOES NOT prescribe game state machines or when to play animations. However a compliant **ADM animation evaluator** that combines clips MUST implement a deterministic evaluation API:

`Evaluate(model, [(clip, localTime, weight, layer, mode, mask)...], externalMorphCoefficients, ikTargets) → pose, morphWeights, shaderParameterValues, pbrParameterValues, events, rootDeltas`.

Weights are finite in [0,1]; layers are nonnegative integers; mode=`OVERRIDE` or `ADDITIVE`; masks list explicit bone roles/names, mechanical component roles and/or morph channels, default all. Layers are evaluated in ascending layer, with items in the same layer sorted lexicographically by full clip identifier; duplicates within one layer are rejected. **OVERRIDE** on a channel: for all clips on layer with channel weights wi, let total S=Σwi. If S=0 preserve previous value; otherwise calculate normalized weighted blend B from contributions `wi/S` (scalar/vector weighted mean, quaternion via sign-corrected normalized weighted sum using lexicographically first contributing quaternion as sign reference), then apply `lerp(previous,B,min(1,S))` for scalars/vectors and shortest-arc SLERP for rotation. **ADDITIVE** on a channel (after overrides in that layer): translation adds `wi × deltaPosition`; rotation applies `slerp(identity, deltaQuaternion, wi)` in lexicographic order; scale additive is forbidden for semantic skeletons; morph weight adds `wi×deltaWeight` and clamps after layer. Each animated channel missing from a clip contributes no weight and leaves its previous value unchanged.

External ARKit face values, if supplied, are inserted as an explicit synthetic `OVERRIDE` layer with configured layer index; no implicit precedence. Default external layer is 1000. Per-channel expressions (next section) use deterministic masks and override. Hosts not exposing the blending API MAY support individual-clip playback only, but MUST NOT claim the `ADM-ANIM-BLEND-1` profile. Internal arithmetic SHOULD use f64; outputs are compared within §25 tolerance, not bitwise identical.


### 18.1 Deterministic shader-parameter animation and evaluation

The `.adm_anim` file stores animated **numeric values**, not shader code. Shader tracks use the same strictly increasing seconds, STEPs, LINEAR interpolation and cubic Hermite samples defined in §15. `shaderParameter` and `pbrParameter` are independent target namespaces. Full target identity is `(kind, materialId, shaderId?, shaderVersion?, parameter)`; a parameter cannot appear more than once per clip under the same full identity. `materialId` targets a reusable model role, never the source `.adm` material array index. A library MAY contain bone, morph, expression, shader and fallback PBR channels in the same clip; standard track catalog metadata remains mandatory.

For every evaluation call, initialize shader parameters from the material values with their schema defaults, and initialize PBR parameters from §8. Layer order, channel masks and clip weights follow §18 **without exception**. A shader/material channel contributes only if its full identity matches; masks addressing shader fields use the exact identity string `shaderParameter:<materialId>:<parameter>` or `pbrParameter:<materialId>:<parameter>`. Invalid mask tokens are rejected. A shader track absent from an active clip leaves the current value untouched. For OVERRIDE, compute componentwise weighted mean among matching clips, then `mix(previous, mean, min(1,totalWeight))`. For ADDITIVE, add `weight × sampledDelta` componentwise; for shader/PBR tracks the keyframe samples in an ADDITIVE clip represent **deltas** around zero, not absolute values. In a single layer, OVERRIDE contributions are applied first; ADDITIVE contributions then accumulate in lexicographic full clip ID order. After **each layer**, clamp to declared parameter minimum/maximum where present, otherwise retain finite numbers. Core PBR parameters follow their §8 bounds. Sampling results MUST be finite; overflow is invalid. Shader parameter evaluation happens **after pose/expression sample blending and before material shading**; it does not change skeleton/IK calculations.

#### 18.2 `ADM_vertex_control_v1` animation

The extension-level scalar parameters `tintOffset`, `normalMultiplier`, `reflectionMultiplier` and
`wetnessOffset` defined in `extensions/ADM_vertex_control_v1.md` MAY be targeted using
`target.kind="shaderParameter"` and their exact case-sensitive names. Such a target MUST still include
the material's exact `shaderId` and `shaderVersion`; this identity binds the channel to a material
without making these names members of that shader's `shaderParameters` schema. The sampler output
MUST be `SCALAR`; values are finite and clamped to the extension bounds after each layer.

An animation library containing one of these channels MUST list `ADM_vertex_control_v1` in both
`extensionsUsed` and `extensionsRequired`. The target model MUST likewise require the extension, and
the targeted material MUST contain its `ADM_vertex_control_v1` extension object and a unique
`animationId`. A missing declaration or material extension makes a non-optional target incompatible.
These channels animate the material parameter only; they MUST NOT rewrite `COLOR_0` or `COLOR_1`.

An unrecognized optional shader MUST use PBR fallback. `shaderParameter` channels on that shader may still be validated and sampled for diagnostics, but they MUST NOT be interpreted as, or automatically mapped onto, PBR fields. Independent `pbrParameter` channels remain active, so authors can explicitly animate a visible portable fallback. A required unknown `shader` is **not** inferred from its name: use an explicitly registered required extension/capability to prohibit fallback where fidelity is indispensable. A renderer MUST report both `shaderSupported` and `shaderFallbackActive` per material.

A decoder that only parses libraries MUST retain shader channel data and MUST report unsupported evaluation separately. An evaluator advertising `ADM-SHADER-CORE-1` MUST support `pbrParameter` tracks; one advertising `ADM-SHADER-LAYERED-1` MUST additionally support `adm.pbr.layered@1.0.0` and its `layer_factor` track.

**Example animation clip fragment:**

```json
{
  "id":"mud_build_up", "title":"Mud gradually accumulates", 
  "description":"Increases the mud layer factor on the body paint over two seconds.",
  "language":"en", "duration":2.0, "loop":"ONCE", "rootMotion":"IGNORE",
  "samplers":[{"input":0,"output":1,"interpolation":"LINEAR"}],
  "channels":[{
    "target":{"kind":"shaderParameter","materialId":"body_paint",
      "shaderId":"adm.pbr.layered","shaderVersion":"1.0.0",
      "parameter":"layer_factor"},
    "path":"value", "sampler":0
  }],"events":[]
}
```

Its input accessor contains F32 `[0.0,2.0]`; output F32 `[0.0,1.0]`. At playback t=1.0 and layer weight 1, sampled `layer_factor=0.5`. If a viewer lacks `ADM-SHADER-LAYERED-1`, it draws the unchanged portable PBR fallback (or animates it if separate `pbrParameter` channels exist). The fragment requires valid `.adm_anim` chunk-addressed bufferViews/accessors and a matching `.adm` model; it is not a standalone valid file.

