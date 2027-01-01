## 5. Chunk-addressed buffer views, accessors and dependencies

The Draft 0.3 single BIN region no longer exists. `bufferViews` is an array of `{ "chunkId":u32, "byteOffset":u32, "byteLength":u32 }` (all required), with `chunkId` identifying a directory entry. Views index the **decompressed** chunk payload. `byteOffset + byteLength <= rawLength` must be checked with widened arithmetic. A view MUST reference a known `GEOM`, `ANIM`, `DATA`, or `IMAG` directory chunk; image-only views MUST reference `IMAG`, geometry accessor views SHOULD reference `GEOM`, and animation time/key views MUST reference `ANIM`. Two buffer views MAY refer to one chunk; they MAY overlap if they intentionally share identical data. No implicit allocation across chunks is allowed. If a referenced chunk codec is unavailable, the view is unavailable and the consuming feature MUST report the unsupported capability rather than guess.

`accessors` is an array of:

```
{ "bufferView":u32, "byteOffset"?:u32, "componentType":"F32"|"U32"|"U16"|"U8",
  "type":"SCALAR"|"VEC2"|"VEC3"|"VEC4"|"MAT4", "count":u32,
  "normalized"?:bool }
```

Accessor byteOffset defaults to 0, component sizes are F32/U32=4, U16=2, U8=1; element component counts 1/2/3/4/16. Packed, noninterleaved storage only. Normalized unsigned components divide by max representable value. The accessor spans exactly `count*componentCount*componentSize` bytes within its view; start offset must meet component-size alignment. Readers MUST reject overflows, unaligned accessors, wrong types and non-finite F32 values. Matrices are column-major. An image view is consumed as encoded bytes directly, not through an accessor.

`chunkDependencies` is an optional array of `{ "chunkId":u32, "requires":[u32,...] }`. Each chunkId may appear at most once, with all requires unique, nonzero, present, and not equal to chunkId; cycles are invalid. Missing entry means no dependencies. Dependency edges indicate prerequisite data for correct interpretation and imply prefetch-before-use, not automatic entity loading. To satisfy a request for chunk C, a loader computes its transitive dependency closure, then may fetch/decode chunks in any topological order. Reference metadata in the manifest remains authoritative; `chunkDependencies` MUST NOT hide references. **A required geometry chunk may depend on other required chunks but MUST NOT require unsupported optional feature chunks to decode.** Optional higher-detail chunks MUST NOT be necessary to interpret mandatory lower-detail fallbacks.

`streamHints`, optional, is an array of `{ "chunkId":u32, "priority":u32 }` with unique chunk IDs and priorities 0..255, where 0 is highest priority. It is advisory only and MUST NOT affect rendered meaning. A producer SHOULD use it for LOD0/LOD1 and fallback material resources, but an application controls scheduling. Chunk IDs are stable **within the asset version**, not globally stable across repacking; durable cross-asset binding uses semantic IDs (e.g. attachment names, library IDs and material animation IDs), never file offsets or chunk IDs.

**Lazy loading contract:** Reading the header, directory and manifest MUST NOT require reading any chunk payload. Resolving a requested accessor, texture or animation sampler may fetch only the associated chunk and the transitive chunk dependency closure. Reader MUST detect integrity errors on used chunks and return `ADM_ERR_HASH_MISMATCH` rather than silently substitute data. It MUST report `ADM_ERR_RESOURCE_LIMIT` for configured limits. A browser/viewer MAY preload extra chunks for convenience; an ADM implementation claiming `ADM-STREAM-1` MUST expose partial-loading APIs and pass §25 streaming tests.

