# Studio direction texture reference

This non-normative reference defines how the WebGL material shader and the
isolated WebGPU prototype read direction textures for Standard PBR
anisotropy. The ADM registry specifies linear direction textures but does not
define their encoding or composition.

The texture's red and green channels encode a tangent-plane vector:

1. Decode `(x, y) = (2 * red - 1, 2 * green - 1)` in linear space.
2. Normalize the vector. If its squared length is at most `1e-12`, use
   `(1, 0)`.
3. Multiply the direction by the anisotropy strength. Blue and alpha do not
   change the strength.

Sample each texture with its authored UV set and sampler. If a fiber-direction
feature exists, its texture or its constant direction takes precedence over
the anisotropy direction texture. Otherwise, use the anisotropy direction
texture, or the mesh tangent when no direction texture is supplied.
The prototype rejects unavailable direction textures and direction textures
with texture display disabled.

The WebGL material shader uses a decoded fallback image when available, then a
decoded primary image. While neither image is ready, it uses an isotropic
result. It rechecks image availability during material updates, so a
successfully decoded image can replace the temporary result.

The following exact linear samples describe the decoding:

| Red | Green | Direction |
|---|---|---|
| 1 | 0.5 | (1, 0) |
| 0.5 | 1 | (0, 1) |
| 0 | 0.5 | (-1, 0) |
| 0.5 | 0.5 | (1, 0) |

This reference does not change the ADM registry. Direction textures remain
unverified in the complete Studio preview, including resource and GPU limit
handling. The preview rejects required direction textures and reports the
registered fallback for optional ones. The Standard PBR WebGL material shader
uses an isotropic result if its selected texture is unavailable or disabled.
