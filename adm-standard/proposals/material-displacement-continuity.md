# Continuous material displacement proposal

This proposal is not an ADM extension and must not be emitted in an ADM file.
It defines a candidate for a separately versioned displacement contract.
`ADM_material_displacement_v1@1.0.0` retains its per-triangle geometric-normal
behavior. Existing readers must not interpret that version as this proposal.

## Direction and position

For each base triangle, normalize its three authored object-space `NORMAL`
vectors. For each uniformly subdivided point, linearly interpolate the base
positions, selected texture coordinates, and normalized corner normals using
the same barycentric weights. Normalize the interpolated normal and displace
the interpolated base position in that direction by the signed displacement
defined in `ADM_material_displacement_v1@1.0.0`.

Evaluate displacement in mesh-local coordinates before node transforms,
morphing, and skinning. The displacement distance is measured in mesh-local
meters; subsequent node scale also scales the resulting offset. Recompute
normals and required tangents from the displaced geometry before those
transforms, then transform them according to their normal and tangent rules.
For animated or differently transformed neighboring primitives, continuity
must hold after the applicable transforms. If that cannot be established for
the intended runtime states, reject the combination rather than assume the
rest-pose check covers it.

All base positions, normals, texture coordinates, and sampled heights must be
finite. Reject a zero-length corner normal, a zero-length interpolated normal,
or a degenerate base triangle. Normal vectors of length at most `1e-12` count
as zero for this calculation. A reader must not substitute a geometric normal
when the interpolated direction is invalid.

## Deterministic displacement sampling

Sample level zero of the selected primary image or its portable fallback.
Apply the referenced texture's S and T addressing and its `minFilter` to the
selected linear channel. Do not select or generate mip levels for geometry
displacement. Inversion, reference height, scale, clamping, baked state,
subdivision budget, bounds, and collision independence follow v1. The
reader must use a consistent image representation at each shared boundary;
it must not silently mix a primary image on one side and a fallback on the
other. Texture decoding uncertainty remains part of continuity verification.

For an image of width `w` and height `h`, let `x = u*w - 0.5` and
`y = v*h - 0.5`. `NEAREST` selects texel indices `floor(x + 0.5)` and
`floor(y + 0.5)`, so a tie selects the greater index. `LINEAR` interpolates
the four texels around `floor(x), floor(y)` using the fractional parts of
`x` and `y`. Address each integer index independently:

- `REPEAT`: use the index modulo the dimension.
- `CLAMP_TO_EDGE`: clamp the index to `[0, dimension - 1]`.
- `MIRRORED_REPEAT`: take the index modulo twice the dimension; reflect indices
  in the second half as `2*dimension - 1 - index`.

## Continuity and sharp edges

A writer must check every shared edge within and across primitives, tiles, and
simultaneously visible LOD combinations. Corresponding displaced edge
segments must have matching topology and positions after subdivision,
including intermediate vertices. The check must account for positions,
interpolated normals, UVs, sampler behavior, image representation, and
displacement parameters. A T-junction or unequal tessellation cannot be
accepted solely because its endpoints coincide.
Compare positions in meters after conversion to a common local coordinate
frame using at least binary64 arithmetic. The absolute difference of each
coordinate must not exceed `1e-6` meters, including the estimated sampling
and arithmetic uncertainty; otherwise reject the edge.

Duplicated vertices with different authored normals can represent a sharp
edge, but they do not automatically form a watertight displaced edge. If
their resulting edge positions do not match, reject the export and identify
the edge. Authors can use matching displacement directions or zero
displacement at that edge, or explicitly model a bevel or other connecting
geometry. Do not silently average normals or close the edge.

Evaluate each LOD from its own base geometry. Adjacent LODs must satisfy the
same shared-edge test, but this proposal does not define morphing between LODs
or require their interior geometry to match.

## Migration and remaining work

Switching from v1 to this direction can change a surface even when v1 is
valid. A migration tool must compare the old and new resulting positions at
every subdivided vertex across every image representation and mip behavior
permitted by v1. If it cannot prove the results equivalent, it must report
the incompatible or unverified primitive rather than silently convert it.
Shared-edge checks alone are insufficient to establish equivalence throughout
a primitive.

The [geometry vectors](fixtures/continuous_displacement_vectors.json) record
expected positions for normalized edge and interior interpolation, inverted
clamping, and an offset at large local coordinates. Their absolute coordinate
tolerance is `1e-8` meters. Sampling vectors cover addressing and filtering
with an absolute tolerance of `1e-12`. The position vectors exercise the
experimental scalar reference helper and World Tile geometry calculation; the
sampling vectors exercise World Tile. They do not prove reader interoperability
or numerical error bounds for transformed boundaries.

This proposal still needs an exact serialized schema, independent reader
implementation, LOD and tile integration tests, quantified arithmetic and
transform uncertainty, and versioned registry review before adoption.
