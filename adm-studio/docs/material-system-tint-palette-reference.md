# Studio reference: material-system tint palette

This document defines an ADM Studio reference for
`adm.feature.tint_palette@1.0.0`. The registry does not specify palette
indexing or image layout. This reference is not a normative ADM requirement.

The feature uses the material-system `TINT` vertex binding. Interpolate the
bound normalized channel over the primitive and clamp it to `[0, 1]`. A
missing bound color attribute contributes zero. For a palette of
`N = palette_size` entries, calculate:

```
index = min(floor(channel * N), N - 1)
uv = ((index + 0.5) / N, 0.5)
tint = sample_srgb_palette_as_linear_rgb(uv)
result = surface_rgb * mix((1, 1, 1), tint, strength)
```

The image uses the texture's declared sampler and contains `N` equally spaced
entries across its horizontal center line. Sampling and multiplication use
linear RGB; the surface alpha is unchanged. Apply this operation to the
diffuse surface color after layer composition and before macro and surface
effects. Independent specular and fiber lobes are not tinted. For water, apply
the factor to the water body and refracted color before adding foam.

For example, with four entries, channels `0`, `0.25`, `0.75`, and `1` select
indices `0`, `1`, `3`, and `3`, respectively. A zero strength leaves the
surface unchanged. If the feature has no palette texture or does not have
exactly one `TINT` binding, omit the palette effect. An optional feature reports
`MATERIAL_TINT_PALETTE_OMITTED`; a required feature is reported as unavailable.
