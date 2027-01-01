### 8.6 GPU texture container registry, version 1 (`ADM-TEX-KTX2-1`, `ADM-TEX-DDS-1`)

KTX2 and DDS images exist so engines that upload block-compressed data directly can skip decoding. They never replace the portable path: every texture whose source is KTX2/DDS carries a PNG/JPEG `fallbackSource` (§8), and a writer's default output SHOULD be PNG/JPEG only. The fallback and the GPU image MUST encode the same picture; lossy block compression differences are allowed.

**Common rules (both containers):** exactly one 2D image (no depth, no array layers, one face); width and height ≥ 1; `levelCount` ≥ 1 where level *i* has size `max(1, w >> i) × max(1, h >> i)` and level 0 equals the fallback size; at most `floor(log2(max(w,h))) + 1` levels; no supercompression; the byte range ends exactly at the end of the last stored level. Registered formats:

| Format | KTX2 `vkFormat` (UNORM / sRGB) | DXGI (UNORM / sRGB) | Block |
|---|---|---|---|
| RGBA8 | 37 / 43 | 28 / 29 | 1×1, 4 bytes |
| BC1 (RGB, or RGBA with 1-bit alpha) | 131 or 133 / 132 or 134 | 71 / 72 | 4×4, 8 bytes |
| BC3 (RGBA) | 137 / 138 | 77 / 78 | 4×4, 16 bytes |

**Colour space:** the sRGB variant MUST be used for `baseColorTexture` and `emissiveTexture`; the UNORM variant MUST be used for `metallicRoughnessTexture`, `normalTexture` and `occlusionTexture` (data textures). A writer that shares one image between colour and data roles MUST emit separate images. Violation is `IMAGE_COLORSPACE`.

**KTX2 profile:** KTX 2.0 identifier; `typeSize` = 1; `pixelDepth` = 0; `layerCount` = 0; `faceCount` = 1; `supercompressionScheme` = 0; a Basic Data Format Descriptor whose colour model (RGBSDA = 1, BC1A = 128, BC3 = 130) and transfer function (sRGB = 2, linear = 1) agree with `vkFormat`; level data aligned to `lcm(blockBytes, 4)`, stored smallest mip first as required by KTX 2.0. Key/value data is optional and ignored by ADM.

**DDS profile:** magic `DDS `, 124-byte header with `ddspf.dwFourCC = "DX10"` followed by the 20-byte `DDS_HEADER_DXT10` (`resourceDimension` = 3 (TEXTURE2D), `miscFlag` = 0, `arraySize` = 1); mip levels stored contiguously, level 0 first. Legacy (non-DX10) headers are outside the subset; tools MAY still read them as authoring *input*.

**Outside the version 1 capabilities:** Basis Universal / UASTC / ETC1S, ZSTD or zlib supercompression, BC4–BC7, ASTC, ETC2, HDR formats, cubemaps, arrays and 3D textures. A reader implementing only version 1 MUST reject an unsupported GPU primary (`IMAGE_DECODE`) and use the fallback.

**Reader behaviour:** a reader advertising the capability MAY use the GPU image, its stored mips, or the fallback; a reader without it MUST use the fallback and SHOULD report a non-fatal diagnostic. Validation codes: `IMAGE_DECODE` (container violates the subset), `IMAGE_FALLBACK_REQUIRED`, `IMAGE_FALLBACK_SIZE`, `IMAGE_COLORSPACE`.

