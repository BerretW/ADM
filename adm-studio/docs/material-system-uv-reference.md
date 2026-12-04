# WebGPU UV transform reference

This non-normative reference describes the isolated Studio WebGPU prototype.
The material registry specifies scale, rotation, and offset but does not define
how one transform composes with multiple texture-coordinate sets.

For each texture using local UV coordinates, the prototype applies the same
transform to that texture's own UV set:

```
u' = offset.x + cos(rotation) * scale.x * u - sin(rotation) * scale.y * v
v' = offset.y + sin(rotation) * scale.x * u + cos(rotation) * scale.y * v
```

Rotation is counterclockwise in radians about the UV origin. The offset is
applied after scale and rotation. Detail-map scale follows the transform.
Shared-world macro coordinates and palette lookup coordinates aren't local UVs
and aren't transformed. Direction textures use transformed sampling coordinates
but express their direction in the geometry's tangent frame.

When a material contains multiple UV transform instances, this reference
applies them in feature-array order. Each instance has its own animation state.
The WebGPU prototype accepts up to 64 features in total. UV transforms must
follow triplanar projection in the feature array.

For normal maps, the prototype derives an orthonormal tangent frame from the
transformed coordinates. It doesn't use authored tangent attributes for this
transformed normal-map frame. Rotation and offset animation use material-local
uniforms; applying an animation doesn't modify a shared texture matrix.
The prototype rejects transformed normal textures with a flipped image, and
rejects transformed feature textures when texture display is disabled.

For example, UV `(0.1, 0.2)`, scale `(2, 1)`, rotation `pi / 2`, and offset
`(0.25, 0)` produce `(0.05, 0.2)`. With scale `(1, 3)`, rotation `-pi / 2`,
and offset `(0.2, 0.3)`, the same input produces `(0.8, 0.2)`. Blender Cycles
tests both vectors in the add-on's Mapping node. Applying those two transforms
in the listed order produces `(0.8, 0.25)`.

This doesn't change the ADM registry or claim complete WebGPU or WebGL
conformance. The WebGL preview applies one UV transform to core textures,
detail maps, local macro textures, surface-effect and organic thickness
textures, and water wave, flow, and foam textures. It also transforms
material-system layer and weight-map coordinates on UV0 through UV7. It
doesn't apply the transform to shared-world coordinates or palette lookup
coordinates.

For material-system layers, base color, normal, roughness, metallic, height,
occlusion, and emissive textures select UV0 through UV7 independently. The height
texture supplies the parallax coordinate and tangent frame. The preview
transfers its offset to the other texture coordinates using their local screen
derivatives. This is a local approximation, not a reconstruction across UV
seams. A degenerate height UV frame disables the parallax offset. Layered
previews also remain approximate because they use texture atlases, don't
implement blend softness, and don't preflight all vertex attribute limits.
