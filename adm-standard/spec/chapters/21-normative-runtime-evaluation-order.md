## 21. Normative runtime evaluation order

1. Decode and validate the model's rest pose, skeleton profile, morph targets and external animation library metadata.
2. Resolve `EXACT` or `SEMANTIC` binding before playing a clip; on failure reject playback with a typed error, never bind by similarly spelled bone names.
3. Sample keyframes in each active clip at its mapped time; compute target normalized transforms and scalar channels.
4. Retarget semantic rotation deltas; evaluate layer overrides and additive passes by §18.
5. Evaluate expression bindings and external ARKit coefficient layer with explicit layer precedence; clamp final morph weights to [0,1]. Evaluate shader/PBR parameter tracks per §18.1; supply the resulting values to the material pipeline before rendering.
6. Build animated global FK joint transforms, then run enabled IK chains in lexical `id` order according to §20.
7. Apply morph target deltas to base mesh vertices, then apply skinning using the corrected joint transforms; compute final attachment transforms from corrected world joints.
8. Emit events and root-motion data; never automatically alter gameplay entity state.

An implementation that offers only asset decoding MAY omit the runtime evaluator, but MUST say so. The **reference evaluator** MUST implement all steps to obtain conformance with `ADM-ANIM-BLEND-1` and `ADM-IK-1`.


