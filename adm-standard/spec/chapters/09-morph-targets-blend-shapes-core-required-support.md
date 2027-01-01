## 9. Morph targets / blend shapes (CORE, required support)

A **morph target** is additive per-vertex displacement, applied *before* skeletal skinning. Every `meshes[k]` MAY declare `targetNames: [string...]` and `weights: [number...]`; both arrays MUST have length **N**, where N is the number of morph targets shared by all primitives of that mesh. Every primitive MUST contain `targets: [target,...]` of exactly the same length N (an omitted target has no displacement and is encoded `{}`). Each target object MAY contain `POSITION`, `NORMAL`, `TANGENT` accessors: all must be F32 VEC3, count equal to primitive vertex count, with **deltas** (not absolute coordinates). Each delta semantic may be omitted and then equals zero. Target `TANGENT` xyz changes base tangent xyz, while tangent `w` is unchanged. `targetNames` are unique, case-sensitive, nonempty UTF-8 strings. Mesh defaults (`weights`) MUST be finite numbers in [0,1], defaulting to all zeros if omitted. A mesh with N=0 MUST NOT have `targetNames`, `weights` or primitive `targets`.

A node referencing a morphed mesh MAY have `weights` with N numbers, overriding mesh defaults. Unspecified node weights use mesh defaults. Where multiple nodes instantiate the same mesh, weights are **per node instance**, not shared runtime state. For each vertex, before skinning:

`p' = p_base + Σ(k=0..N-1) w[k] * deltaP[k]`  
`n' = normalize(n_base + Σ w[k] * deltaN[k])` (only if explicit normal exists)  
`t' = normalize(t_base.xyz + Σ w[k] * deltaT[k])`, `t.w` unchanged.

If the normal/tangent accumulator has length <1e-8, the corresponding authored base normal/tangent MUST be used; the authored base attribute must itself be valid. Morph weights MUST be clamped to [0,1] when driven at runtime, except that a future named extension could define extrapolation. Skinning is then applied to morphed positions and normals. Morph deltas are local model coordinates; targets MUST NOT change vertex count, index topology, materials, or joint indices. All mesh nodes using the same target name refer to their own geometries. `targetNames` are not global IDs.

**Facial profile** `face.arkit52.v1`: model `facialProfiles` array entries have `{ "id":"face.arkit52.v1", "bindings":[{"channel":str,"node":u32,"target":str,"scale"?:number},...] }`. Each binding references a morph-capable node and a target name on that node's mesh. `scale` defaults to 1 and MUST be in [0,1]. Duplicate `(channel,node,target)` forbidden. Input channel coefficients are in [0,1], and each target's accumulated value is `clamp01(Σ incoming[channel]*scale)` unless a higher-priority expression layer takes ownership as defined in §19. A channel MAY bind to multiple targets or nodes. A model claiming **complete ARKit52** support MUST bind each of the 52 channels at least once; incomplete models MAY use the profile but MUST declare `coverage:"partial"` (complete models: `coverage:"complete"`). A binding not found or targeting a nonexistent morph is invalid. ARKit stream sources are outside the format.

**Frozen 52 channel names, exact capitalization** (based on Apple `ARFaceAnchor.BlendShapeLocation`):

```text
browDownLeft browDownRight browInnerUp browOuterUpLeft browOuterUpRight
cheekPuff cheekSquintLeft cheekSquintRight eyeBlinkLeft eyeBlinkRight
eyeLookDownLeft eyeLookDownRight eyeLookInLeft eyeLookInRight
 eyeLookOutLeft eyeLookOutRight eyeLookUpLeft eyeLookUpRight
 eyeSquintLeft eyeSquintRight eyeWideLeft eyeWideRight
jawForward jawLeft jawOpen jawRight
mouthClose mouthDimpleLeft mouthDimpleRight mouthFrownLeft mouthFrownRight
mouthFunnel mouthLeft mouthLowerDownLeft mouthLowerDownRight
mouthPressLeft mouthPressRight mouthPucker mouthRight mouthRollLower
mouthRollUpper mouthShrugLower mouthShrugUpper mouthSmileLeft mouthSmileRight
mouthStretchLeft mouthStretchRight mouthUpperUpLeft mouthUpperUpRight
noseSneerLeft noseSneerRight tongueOut
```

Spaces/newlines in this printed list delimit individual identifiers and are NOT part of them. For a sample with `jawOpen=0.7` bound to target `jawOpen` with scale=1, the target receives 0.7. Left and right are **subject/anatomical** sides, not viewer sides. Unlike source Apple APIs, ADM does not require Apple software or specific capture hardware.

A generic custom shape uses a unique non-ARKit target name, optionally prefixed `custom.`. Any geometry morph (including muscles, animal muzzles, damage) uses the same mechanism. ARKit channels do not imply that all 52 targets must be geometrically separate; mapping can be 1-to-many.


