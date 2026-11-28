# `ADM_parallax_self_shadow_v1`

Version 1.0.0 adds bounded height-field self-shadowing to direct illumination.
The extension applies to materials whose height source and parallax occlusion
mapping (POM) behavior are defined by `ADM_material_height_v1`. It does not
change ambient occlusion, emission, albedo, indirect lighting, geometry, or
collision data.

## Extension data

Add the extension to a material's `extensions` object and list it in both
`extensionsUsed` and `extensionsRequired`:

```json
{
  "extensions": {
    "ADM_material_height_v1": {
      "version": "1.0.0",
      "heightTexture": {"index": 1, "texCoord": 0},
      "parallaxMode": "PARALLAX_OCCLUSION",
      "parallaxScale": 0.05
    },
    "ADM_parallax_self_shadow_v1": {
      "version": "1.0.0",
      "strength": 0.75,
      "bias": 0.002,
      "minimumLightZ": 0.1,
      "minSteps": 8,
      "maxSteps": 32
    }
  }
}
```

The extension object MUST contain only the fields shown. `version` MUST be
`"1.0.0"`. `strength` MUST be in `[0,1]`; `bias` MUST be in `[0,0.1]`;
`minimumLightZ` MUST be in `(0,1]`; and `minSteps` and `maxSteps` MUST satisfy
`1 <= minSteps <= maxSteps <= 256`. The extension MUST be listed in
`extensionsRequired` because ignoring it changes direct-light output.

The material MUST also define `ADM_material_height_v1` with
`parallaxMode: "PARALLAX_OCCLUSION"`. The height source uses the existing
linear-channel, inversion, scale, bias, UV-set, and sampler rules from that
extension. Missing or undecodable height data produces full visibility and
the reader reports that self-shadowing is unavailable.

## Reference algorithm

The height field uses normalized depth: the top plane is depth `0`, and a
sampled height `h` has surface depth `1 - h`. POM intersects the view ray with
the height field using the algorithm in `ADM_material_height_v1`; interpolate
the first crossing linearly between the last two samples. Let the resulting
UV be `uvHit` and the ray depth be `hitDepth`.

For each direct-light source, transform the direction from the hit point toward
the source into the same tangent frame used by POM, then normalize it to
`L = (Lx, Ly, Lz)`. If `Lz <= 0`, return visibility `1`; the light contributes
no positive tangent-space irradiance.

Use `pomMinSteps` and `pomMaxSteps` from `ADM_material_height_v1` for the
view-ray intersection. Choose the separate bounded light-ray step count as:

```text
N = floor(minSteps + (maxSteps - minSteps) * (1 - min(Lz, 1)) + 0.5)
```

Clamp `Lz` to `minimumLightZ` only when calculating the UV ray direction. Form
the full-depth UV displacement from `(Lx, Ly) / max(Lz, minimumLightZ)`,
multiplied by `parallaxScale`, and clamp its length to `parallaxScale`. For
each `i` from `1` through `N`, calculate:

```text
rise = hitDepth * i / N
rayDepth = hitDepth - rise
sampleUV = uvHit + fullDepthUVDisplacement * rise
surfaceDepth = 1 - height(sampleUV)
```

The ray is occluded when `rayDepth > surfaceDepth + bias`. Return visibility
`1 - strength` for an occluded ray and `1` otherwise. A zero strength, zero
parallax scale, disabled extension, missing height source, or absent POM hit
returns visibility `1`.

The visibility scales only that light's direct contribution. Apply it to each
layer's direct term before combining layers with their final post-blend
weights:

```text
direct = sum(layerWeight[i] * visibility[i] * layerDirect[i])
```

Do not multiply the already-composited lighting by an averaged visibility.
Leave emission, albedo, ambient occlusion, indirect lighting, and other light
sources unchanged. A reader that cannot implement the required algorithm MUST
reject the asset.

## Validation and conformance

| Test ID | Requirement |
|---|---|
| `PSS-001` | Require the extension declarations, version, POM height source, and valid parameter ranges |
| `PSS-002` | Bound the view-ray loop to `pomMaxSteps` and the light-ray loop to `maxSteps` |
| `PSS-003` | Clamp grazing-light UV travel, apply bias, and reject non-finite samples |
| `PSS-004` | Return full visibility for disabled, zero-strength, zero-scale, missing-height, and below-horizon cases |
| `PSS-005` | Attenuate only the matching direct-light term before per-layer composition |
| `PSS-006` | Preserve geometry, collision assignments, ambient occlusion, emission, and unrelated lights |

Use the vectors in
`../fixtures/expectations/parallax_self_shadow_v1.json` to verify ray
intersection, visibility, and iteration bounds.
