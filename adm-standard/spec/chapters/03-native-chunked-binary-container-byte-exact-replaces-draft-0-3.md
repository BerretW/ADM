## 3. Native chunked binary container (byte-exact, replaces Draft 0.3)

**BREAKING CHANGE:** The earlier 32-byte header and contiguous BIN region are REMOVED. An ADM 1.0 `.adm` or `.adm_anim` MUST use the header and chunk directory below. ADM 1.0 is intentionally not compatible with the earlier 32-byte-header format. Integer fields are unsigned little-endian. The manifest is plain UTF-8 JSON, independently readable. All offsets refer to byte positions from the start of the file. The file MUST NOT include unaddressed bytes except zero padding for 16-byte alignment between regions.

### 3.1 Fixed header (64 bytes)

| Offset | Size | Type | Meaning |
|---:|---:|---|---|
| 0 | 4 | ASCII | `ADM0` (model) OR `AMA0` (animation library) |
| 4 | 2 | u16 | major = 1 |
| 6 | 2 | u16 | minor = 0 |
| 8 | 4 | u32 | headerSize = 64 |
| 12 | 4 | u32 | flags = 0 |
| 16 | 8 | u64 | fileSize = exact physical length |
| 24 | 8 | u64 | manifestOffset = 64 |
| 32 | 8 | u64 | manifestLength = UTF-8 JSON byte length, at least 2 |
| 40 | 8 | u64 | directoryOffset = `align16(64+manifestLength)` |
| 48 | 4 | u32 | chunkCount (0..65535) |
| 52 | 4 | u32 | directoryEntrySize = 80 |
| 56 | 8 | u64 | reserved = 0 |

`align16(x) = (x+15) & ~15` evaluated with checked 64-bit arithmetic. The directory occupies exactly `80*chunkCount` bytes. It begins immediately after the aligned manifest; all intervening bytes MUST be zero. Data begins at or after `align16(directoryOffset + 80*chunkCount)`. Empty (metadata-only) animation libraries MAY contain no data chunks. A reader MUST reject unknown major/minor versions with `ADM_ERR_UNSUPPORTED_VERSION`, unsupported header layouts with `ADM_ERR_UNSUPPORTED_LAYOUT`, flags, reserved values, noncanonical region offsets, overlapped regions and lengths extending beyond fileSize. A recognized older development layout is rejected with a diagnostic; readers do not migrate it. Maximum interoperable manifest length is 16 MiB. Producers MUST write JSON object text without BOM, duplicate keys or non-finite numbers. JSON order is not normative. JSON metadata MUST be parseable without fetching any chunk payload.

### 3.2 Fixed directory entry (80 bytes each)

| Entry offset | Size | Type | Meaning |
|---:|---:|---|---|
| 0 | 8 | u64 | chunkId; nonzero, unique, strictly increasing |
| 8 | 4 | ASCII | chunkType (`GEOM`, `ANIM`, `IMAG`, `DATA` or future FourCC) |
| 12 | 4 | u32 | entryFlags: bit0 = required; other bits = 0 |
| 16 | 4 | u32 | codec: 0 = RAW; 1 = ZSTD frame |
| 20 | 4 | u32 | reserved = 0 |
| 24 | 8 | u64 | fileOffset of stored bytes; 16-byte aligned |
| 32 | 8 | u64 | storedLength, encoded bytes |
| 40 | 8 | u64 | rawLength, bytes after decoding |
| 48 | 32 | octets | SHA-256 of uncompressed payload, canonical byte order |

Chunk IDs MUST be in `[1, 4294967295]` (u32-compatible for exact JSON integer references). RAW requires `storedLength == rawLength`. ZSTD uses one independent, complete standard Zstandard frame per chunk, without dictionaries, skippable frames or trailing bytes; this codec is optional capability `ADM-CODEC-ZSTD-1`. An unsupported codec on a **required** chunk or on any chunk needed for selected output causes `ADM_ERR_UNSUPPORTED_CODEC`; unused optional chunks may be skipped. Readers MUST verify SHA-256 after decoding a requested chunk, before consuming it; an unrequested chunk MAY remain unverified until used. The hard interoperable `rawLength` cap is 256 MiB per chunk, requiring larger assets to be split. Zero-byte chunks are forbidden. Directory entries MUST be ordered by chunkId; payload byte ranges MUST NOT overlap and MUST be ordered by `fileOffset` ascending, although chunkId need not match physical order. Padding between payloads MUST be zero. `fileSize` MUST match actual file size. Bytes after the final payload (except zero alignment padding to fileSize) are forbidden. Unknown FourCC entries may be ignored only if optional and unreferenced; unknown required FourCC entries cause `ADM_ERR_UNSUPPORTED_CHUNK`.

A valid reader MUST enforce checked addition/multiplication before allocating, decompressing or seeking. Producer SHOULD place lower-LOD geometry and PBR fallback textures before high-detail chunks, but data ordering never changes semantics. SHAs provide integrity, **not authentication or publisher trust**.

