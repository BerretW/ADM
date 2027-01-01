## 19. Expressions and face-driven animation

A model MAY declare top-level `expressions` as an array `{ "name":str,"bindings":[{"node":u32,"target":str,"weight":f32}...],"priority"?:u32,"group"?:"face"|"blink"|"mouth"|"look"|"custom" }`. Names MUST be unique, nonempty. Each binding target MUST be an existing morph target on the specified node; `weight` ∈ [0,1]. An expression input E in [0,1] proposes target contribution `E×binding.weight`.

Expressions operate in a **face expression layer** after clip morph sampling and before IK. Expressions are processed by ascending priority (default 0), then name ascending. At each expression, for every target it binds, set weight to `clamp01(current*(1-E) + E*binding.weight)`; this is an OVERRIDE, not sum, guaranteeing deterministic conflict behavior. The `group` field is descriptive for cataloging only; no implied suppression of blink or mouth occurs. If artists want exclusive combinations they MUST specify actual layer/blend masks or priorities; VRM's expression vocabulary may be used, but no VRM runtime conflict rules are silently assumed. Useful preset names: `neutral`, `happy`, `sad`, `angry`, `relaxed`, `surprised`, plus lip/eye expressions; custom names allowed.

`face.arkit52.v1` input is a stream of coefficients; a recorded face clip uses `target.kind="morph"` with the same 52 semantic channel names. An ARKit-specific clip need NOT contain all 52 channels; omitted channel values remain zero unless supplied by other layers. Morph weights and expression results have no dependency on Apple hardware.


