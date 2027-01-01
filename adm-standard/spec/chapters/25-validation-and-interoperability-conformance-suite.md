## 25. Validation and interoperability conformance suite

This section defines the minimum acceptance cases for an implementation claiming the corresponding ADM capabilities. Publication of this specification is independent of publication of a conformance suite or certification. An implementation MUST NOT claim independently verified conformance unless it has passed a published, versioned corpus of **positive and negative** tests with an independent validator for every capability it advertises. Minimum required cases:

| Fixture | Purpose / expected outcome |
|---|---|
| `triangle.adm` | basic 64-byte header, chunk directory, triangle, material defaults, exact vertex coordinates |
| `skinned_humanoid.adm` | 15 required humanoid semantic roles, 4-weight skinning, correct bind and neutral pose |
| `rig_fingerprint.json` | canonical rig descriptor, SHA-256 result, role ordering and negative-zero normalization |
| `face_arkit52.adm` | complete mapping of 52 semantic face channels, expected vertex samples for `jawOpen=0,0.5,1` |
| `morph_and_skin.adm` | identical result applying morph **before** skinning |
| `walk_wounded.adm_anim` | library id `human@walking@wounded`, descriptions, clip timing and lookup |
| `walk_semantic.adm_anim` | retarget identity rotation to two humanoids with differing limb lengths |
| `two_bone_ik.adm` | reachable, unreachable, antipodal, weight=0, collinear-pole cases |
| `override_additive.adm_anim` | exact layering order, event crossings, quaternion shortest path |
| `shader_parameter_tracks.adm_anim` | animated `layer_factor` and portable PBR fallback, t=0/1/2 results and masking |
| `shader_layered.adm` | exact shader/version, binding IDs, deterministic two-layer linear blend, unsupported renderer fallback |
| `shader_custom_fallback.adm` | custom embedded schema, unknown shader fallback, unknown/mistyped parameter rejection |
| `bad_*.adm*` | truncation, overlapping chunks, decompression bombs, wrong SHA-256, dependency cycles, overflow, duplicate JSON key/name, NaN, nonexistent joint, external URI, missing description, invalid morph count, unknown version |

**Numerical comparison:** position and IK endpoint error ≤ 1e-4 meter or relative 1e-5 whichever larger; quaternion angular error ≤0.05 degrees; weights ≤1e-5 absolute. File parsing, references, lengths, magic, names and flags MUST match exactly. Readers MUST validate without opening Blender/Unity. All reference samples MUST specify times, inputs, expected world joint matrices, expected morph deformation and solver status. A vendor MUST pass all tests corresponding to its advertised profile; failing tests prevent a conformance claim.

**Deterministic metadata:** JSON member order does not matter; canonicalization is only required for exact-rig hash (§11.1), event payload ordering and test vectors. Runtimes MUST impose configurable input resource limits (prevent huge allocations, overflow, deeply nested JSON and decompression bombs) and report resource-limit errors distinctly from invalid encoding.

**Conformance status:** The bundled reference fixtures and scripts cover only a subset of these cases. No independent full conformance validator or cross-vendor interoperability result is included with this publication. Their absence does not leave the normative text open or provisional; it means no implementation is certified by this publication.


