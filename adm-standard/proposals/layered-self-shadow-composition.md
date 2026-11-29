# Layered self-shadow composition proposal

This non-normative proposal addresses the conflict between layered material
profiles, which blend material properties before lighting, and
`ADM_parallax_self_shadow_v1@1.0.0`, which combines per-layer lighting.
It is not a registered ADM extension and must not be written to ADM files.
The existing extension retains its current meaning.

## Direct-light composition

For each direct light, evaluate the unshadowed direct contribution `D` from
the layered profile's final blended material properties. Obtain each layer's
normalized post-height-blend weight `w[i]` and its POM self-shadow visibility
`v[i]` for that light. For a layer without a POM hit or height source, use
visibility `1`. The proposed composition is:

```text
visibility = sum(w[i] * v[i])
directLight = visibility * D
```

Apply this calculation independently to each light. Do not modify emission,
indirect light, ambient occlusion, geometry, or collision data. When all
visibilities are `1`, the result is the original unshadowed profile, including
when self-shadow strength is zero. This differs intentionally from the v1
per-layer-lighting formula.

## Sampling combinations

For anti-tiling or stochastic sampling, evaluate the view and light rays in
each sampled tap's tangent frame using that tap's height source and transform.
Combine the resulting tap visibilities with the same normalized nonnegative
tap weights used by the material sampling operation. For triplanar sampling,
perform the equivalent calculation independently per projection and combine
the visibilities with the profile's normalized projection weights. Apply any
tap or projection combination within its layer before combining layers.
Missing or invalid required texture data must be reported, not silently
represented as a successful shadow calculation.

## Adoption and migration

Adoption requires a distinct registered extension identity, a complete schema,
exact version dispatch, explicit interaction rules for all supported sampling
combinations, independent rendered vectors, and implementations in the
participating readers and authoring tools. A required unknown identity must
be rejected.

An automatic migration from v1 is safe only when the old per-layer direct
composition and the proposed blended-material composition are proven equal
for every relevant material state and direct light. Equal visibility or zero
strength alone does not establish that equivalence. If a tool cannot prove it,
it must report the conversion as unverified rather than silently changing the
material.

The [visibility vectors](fixtures/layered_self_shadow_vectors.json) exercise
the proposed scalar composition for separate lights, zero strength, and an
inactive layer. They do not establish renderer or sampling conformance.
