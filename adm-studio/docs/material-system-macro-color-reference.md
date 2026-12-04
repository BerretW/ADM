# Studio reference: material-system macro color

This reference defines an ADM Studio interpretation of
`adm.feature.macro_color@1.0.0` for renderer development and tests. The
material-system registry names the blend modes but does not define their
equations. This document is not a normative ADM requirement.

Sample the sRGB texture with its declared sampler and convert RGB to linear
space. Use the texture reference's UV set for `LOCAL_UV`; for `SHARED_WORLD`,
use world-space X and Z in meters. Apply the material-system UV transform
only to `LOCAL_UV`. These coordinates are independent of parallax and layer
UVs. Let `B` be the composed linear surface RGB, `M` the sampled linear RGB,
`A` the sampled alpha, and `f` the clamped influence.

| Blend mode | Result |
|---|---|
| `MULTIPLY` | `B * mix(1, M, f)` |
| `TINT` | `B * mix(1, M, f * A)` |
| `LERP` | `mix(B, M, f * A)` |

These equations use the same alpha convention as the separately defined
terrain macro-color extension, but do not imply that the two extensions have
identical layer ordering or other contracts. A zero influence or missing
texture leaves the surface unchanged. For `TINT` and `LERP`, zero alpha also
leaves the surface unchanged. The operation does not change surface alpha.
