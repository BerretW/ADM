## 30. ADM 1.0 required conformance cases

`CONT-001`: header 64 bytes, exact field offsets, magic and region bounds. `CONT-002`: sorted unique chunk IDs, aligned nonoverlapping payloads and zero padding. `CONT-003`: SHA-256 mismatch detected when chunk is consumed. `CONT-004`: RAW and optional ZSTD decoding; unsupported codec must raise exact capability error. `CONT-005`: dependency closure deterministic and acyclic. `CONT-006`: parser can inspect manifest and list clips/materials **with zero payload reads**. `CONT-007`: fetch one mesh/texture/clip without loading all other chunks. `CONT-008`: malicious length/offset/overflow, truncated and zip-bomb-like content rejected without unsafe allocation. `CONT-009`: requested LOD can load independently of higher LOD when manifest dependencies permit it.

`MAT-001`: fully registered layered material produces normative material parameters at sample UV. `MAT-002`: unsupported advanced shader uses core PBR fallback textures without requiring advanced code or data. `MAT-003`: any non-core shader lacking one of the explicit fallback properties required in §8 MUST be rejected with `ADM_ERR_MISSING_PBR_FALLBACK`. `MAT-004`: PBR animation continues on fallback when advanced shader parameters are unsupported; unsupported **optional** specialized tracks are skipped with diagnostics. `MAT-005`: KTX2 or DDS primary with PNG/JPEG alternate resolves correctly in a core reader (fallback chosen) and in a reader advertising `ADM-TEX-KTX2-1`/`ADM-TEX-DDS-1` (primary decoded per §8.6 with matching dimensions and colour space). `TEX-001`: GPU image outside the §8.6 subset (supercompressed, array, cubemap, unregistered format, wrong level size, trailing bytes, legacy DDS header) is `IMAGE_DECODE`. `TEX-002`: missing fallback or fallback with different size is rejected. `TEX-003`: sRGB/UNORM variant mismatching the texture role is `IMAGE_COLORSPACE`.

`INTERACTIVE-001`: shared materials and meshes yield unique per-node/primitive surface identities,
including multiple triangles and multiple bindings per surface. `INTERACTIVE-002`: UV orientation,
clamping and barycentric hit coordinates match the extension's reference values. `INTERACTIVE-003`:
runtime sRGB/linear conversion, straight alpha, brightness, lit/unlit emission and disabled fallback
follow the shader contract. `INTERACTIVE-004`: invalid IDs, references, UVs, versions, parameters and
fallbacks are rejected; unknown required extensions are rejected. `INTERACTIVE-005`: import/export
preserves identities, UV sets, PBR fallbacks, animation IDs and numeric parameters. The supplied
fixtures and tests do not substitute for independent runtime renderer certification.

`ANIM-001`: clip metadata retrievable without loading ANIM chunks. `ANIM-002`: semantic humanoid rotations on distinct proportions conform to §16. `ANIM-003`: morph + skin evaluation order and ARKit52 channel mapping. `ANIM-004`: reachability, pole and twist cases for two-bone IK. `ANIM-005`: shader material ID binding and fallback animation results with exact times. `MOD-001`: attachment IDs and node transforms preserved through re-export. `PHYS-001`: collider/hitbox metadata round-trips without engine-specific behavior assumptions.

**Profile conformance:** `VEH-001..006` and `WPN-001..006` are defined in the normative annexes, with structural fixtures and a baseline validator. These are not a complete numerical animation or Blender round-trip certification suite. Skeleton profile tests `HUM-001..006` are defined for `humanoid.vrm1`; the bundled checks are reference-implementation tests, not independent certification.

**Development and certification:** ADM 1.0 is experimental; the reference kit includes a container validator and only partial coverage of the cases above. It does NOT include complete numerical animation solvers, renderer golden images or an independent full semantic validator; KTX2/DDS subset checks (§8.6) exist in the Blender add-on's validator. Passing the bundled scripts alone is not evidence of full ADM 1.0 conformance or certification.


