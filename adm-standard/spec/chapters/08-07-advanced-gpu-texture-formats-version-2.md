### 8.7 Advanced GPU texture formats, version 2

`ADM-TEX-KTX2-2` and `ADM-TEX-DDS-2` are opt-in capabilities. Each adds the formats in this
section to the matching version 1 container subset; it does not change the meaning of either
version 1 capability. A version 2 reader MUST support all version 1 and version 2 formats listed
for its container. A writer MUST use the version 1 capability for RGBA8, BC1, or BC3 and MUST
advertise version 2 when it writes a version 2-only format. Every GPU source still requires a
same-size PNG fallback. The fallback MUST preserve the source precision; an R16_UNORM source uses
a 16-bit grayscale PNG and MUST NOT be reduced to 8 bits.

| Format | KTX2 `vkFormat` | DDS DXGI | Layout | Transfer |
|---|---:|---:|---|---|
| R8_UNORM | 9 | 61 | 1×1, 1 byte; R = value | Linear |
| R16_UNORM | 70 | 56 | 1×1, 2 bytes little-endian; R = value | Linear |
| BC4_UNORM | 139 | 80 | 4×4, 8 bytes; R = value | Linear |
| BC5_UNORM | 141 | 83 | 4×4, 16 bytes; R and G = values | Linear |
| BC7_UNORM | 145 | 98 | 4×4, 16 bytes; RGBA | Linear |
| BC7_SRGB | 146 | 99 | 4×4, 16 bytes; RGBA | sRGB |

For R8 and R16, sampling yields `(R, 0, 0, 1)`. BC4 yields `(R, 0, 0, 1)` and BC5 yields
`(R, G, 0, 1)`. An implementation that expands a scalar or two-channel image for a portable
fallback MUST use those values and MUST NOT fabricate alpha as data. For normal-role BC5, the
channels are tangent-space X and Y in linear UNORM. Reconstruct
`z = sqrt(max(0, 1 - x*x - y*y))` after remapping X and Y from `[0,1]` to `[-1,1]`, then
normalize `(x, y, z)` before transforming it by the tangent-space basis.

R8, R16, BC4, and BC5 are linear data formats and MUST NOT be used as sRGB sources. BC7_SRGB
MUST be used for base-color and emission color roles; BC7_UNORM MUST be used for data roles.
R16 mip generation MUST average normalized 16-bit linear samples and quantize back to 16 bits.
Scalar data mips MUST be filtered in linear space. Normal mips MUST average decoded vectors,
renormalize each result, and encode the normalized vector; filtering encoded channels directly
does not conform. Readers MUST validate dimensions, exact per-level byte counts, mip count,
alignment, color model, transfer function, and payload bounds before exposing a texture. A
version 1 reader MUST select the portable fallback for every version 2-only format.

For a BC5 texture referenced by a core `normalTexture`, writers that need both
the original BC5 GPU data and a portable reconstructed RGB normal MUST use
`ADM_texture_role_fallback_v1@1.0.0`. That extension supplies a separate,
role-specific PNG without changing the historical two-channel
`fallbackSource`. The `normalTexture` reference continues to define the sampler,
UV set, and normal strength. Layered shader parameters continue to sample the
BC5 primary source.

For KTX2, `typeSize` MUST be 2 for R16_UNORM and 1 for every other format in this section. The
KTX2 level index, DFD channel model, and transfer function MUST match the selected `vkFormat`;
R8/R16 use the RGBSDA data model, BC4 uses the BC4 model, BC5 uses BC5, and BC7 uses BC7. DDS
uses the corresponding DXGI identifier in the DX10 header. No version 2 format permits
supercompression, arrays, cubemaps, or 3D images.

