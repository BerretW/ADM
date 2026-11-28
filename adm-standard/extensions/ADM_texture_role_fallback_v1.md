# ADM Texture Role Fallback v1

This extension supplies a portable image for a specific use of a GPU texture
without changing the texture's primary bytes or its general-purpose
`fallbackSource`. Version 1 defines the core PBR normal role for BC5 textures.

## Declare a role fallback

Add `ADM_texture_role_fallback_v1` to the GPU texture's `extensions` object.
The following example keeps the BC5 image as the primary source and provides a
reconstructed RGB normal image for core PBR readers:

```json
{
  "source": 0,
  "fallbackSource": 1,
  "sampler": 0,
  "extensions": {
    "ADM_texture_role_fallback_v1": {
      "version": "1.0.0",
      "fallbacks": [
        {
          "role": "CORE_PBR_NORMAL",
          "source": 2
        }
      ]
    }
  }
}
```

The extension MUST be listed in both `extensionsUsed` and
`extensionsRequired`. It is valid only on a texture whose primary source is
BC5 UNORM. `fallbacks` MUST contain exactly one entry with `role` set to
`CORE_PBR_NORMAL`; `source` MUST be an image index. The fallback image MUST be
a lossless PNG with at least three channels and the same dimensions as the
BC5 source. Its RGB channels encode a normalized tangent-space normal in
linear UNORM; alpha, when present, is not data.

The extension's role fallback is separate from the texture's `fallbackSource`.
The generic BC5 fallback continues to represent `(R, G, 0, 1)` as specified in
§8.7. Do not reinterpret or replace that historical fallback. A texture MAY
also be referenced by layered shader parameters: those parameters continue to
refer to the BC5 primary source, while a material's `normalTexture` selects
the role-specific RGB image for core PBR fallback.

The `normalTexture` reference remains authoritative for the core PBR sampler,
UV set, and normal strength. A reader uses the role fallback only for the
`CORE_PBR_NORMAL` role; it MUST NOT use it for other references to the texture.
Embedded and external PNG images are supported under the ordinary ADM image
rules.

## Reconstruct the RGB normal

Decode the BC5 level-zero R and G channels as linear UNORM samples. For each
texel, remap them to tangent-space X and Y, reconstruct Z, normalize the
vector, and encode the result as RGB UNORM:

```text
x = 2 * R - 1
y = 2 * G - 1
z = sqrt(max(0, 1 - x*x - y*y))
n = normalize((x, y, z))
RGB = 0.5 * n + 0.5
```

The writer MUST preserve the compatible BC5 primary bytes exactly. It MUST NOT
silently recompress or replace the primary with the RGB fallback. The extension
does not change mip generation, the generic fallback, or layered shader
sampling.

## Validation and conformance

Validators MUST reject an invalid version, unsupported role, duplicate or
missing role, wrong extension scope, non-BC5 or sRGB primary, undeclared or
non-required extension, invalid image reference, non-PNG fallback, fewer than
three fallback channels, or mismatched dimensions. A declared role fallback
MUST be used by at least one material's `normalTexture`.

| Test ID | Requirement |
|---|---|
| `TRF-001` | Match reconstructed, normalized RGB values for independent BC5 XY vectors |
| `TRF-002` | Reject invalid role, format, dimensions, image type, and extension declarations |
| `TRF-003` | Preserve sampler, UV set, normal strength, and exact primary BC5 bytes |
| `TRF-004` | Keep layered shader references on the BC5 primary and core PBR on the RGB fallback |
| `TRF-005` | Preserve the role fallback for embedded and external image storage |

Use the vectors in `../fixtures/expectations/texture_role_fallback_v1.json`
for reconstruction. Structural validation and Blender round-trip tests are
separate requirements.
