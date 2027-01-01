## 2. Primitive types and math

| Type | Wire representation | Notes |
|---|---|---|
| `u8` | 1 octet | 0–255 |
| `u16` | 2 octets, little endian | unsigned |
| `u32` | 4 octets, little endian | unsigned |
| `u64` | 8 octets, little endian | unsigned |
| `i16` | 2 octets, little endian | two's complement |
| `f32` | IEEE-754 binary32, little endian | NaN and ±Infinity forbidden |
| JSON integer | base-10 integer lexical form | no fractional/exponent notation for integer-valued fields; range 0..2^32-1 unless otherwise specified |
| JSON number | finite JSON number | converted to binary64 for semantics; no NaN/Infinity |
| string | JSON UTF-8 string | valid Unicode scalar values only; unpaired surrogate forbidden |
| `vec2` | JSON `[x,y]` | finite numbers |
| `vec3` | JSON `[x,y,z]` | finite numbers |
| `vec4` | JSON `[x,y,z,w]` | finite numbers |
| `quat` | JSON `[x,y,z,w]` | normalized, right-handed rotation |
| `mat4` | 16-element JSON array | column-major: `m[col*4+row]` |

**Coordinates:** right-handed; +X right, +Y up, +Z toward viewer / backward; forward direction is **−Z**. Units: **meters**, **seconds**, **radians** (where angles occur). `POSITION`, `NORMAL`, tangent xyz and translations use this coordinate system. Front faces are **counter-clockwise as viewed from the front**. A triangle `[a,b,c]` is front-facing when its normal follows `(b-a) × (c-a)`. Texture coordinates: `(0,0)` is the **top-left** of an image, U grows rightward, V downward. Importers/exporters MUST transform their native coordinates, winding and UVs; they MUST NOT silently relabel their native convention as ADM.

**Matrices and hierarchy:** column vectors, post-multiplication. Local-to-world transform of child `C` is `W(C) = W(parent) × L(C)`; root parent world is identity. If node specifies TRS, `L = T × R × S`. A node MAY specify **either** `matrix` **or** any of `translation`, `rotation`, `scale`, never both. Defaults: translation `[0,0,0]`, rotation `[0,0,0,1]`, scale `[1,1,1]`. Every quaternion MUST have length between `1−1e-4` and `1+1e-4`; readers MUST normalize before use. Rotations use the Hamilton quaternion convention and act on column vectors. Normals transform with the inverse transpose of the upper-left 3×3; if non-invertible, usage requiring normals is invalid. Animation targets MUST use TRS nodes; a matrix node MUST NOT be targeted by animation. For skinning, node world matrices and inverse bind matrices MUST be invertible. Negative scale is permitted on unskinned nodes, with front-face orientation adjusted by determinant sign; skinned joints MUST have positive scales to avoid nonunique decomposition in 1.0.

