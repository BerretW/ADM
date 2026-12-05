# Studio triplanar coordinate reference

This non-normative reference defines coordinate generation for developers
implementing `adm.feature.triplanar_projection`. It does not declare renderer
support. The material-system registry does not specify projection frames,
normal blending, or behavior for a zero normal.

Use the position `P` and geometric normal `N` in the feature's selected object
or world space. Apply the registered projection frequency `scale` to `P`.
Normalize `N`; if it is zero, use `(0, 1, 0)`. Let `sign(x)` be `-1` for
negative values and `1` otherwise. Each frame `(T, B, A)` is right-handed:

| Axis | T | B | A |
|---|---|---|---|
| X | `(0, 0, -sign(N.x))` | `(0, 1, 0)` | `(sign(N.x), 0, 0)` |
| Y | `(1, 0, 0)` | `(0, 0, -sign(N.y))` | `(0, sign(N.y), 0)` |
| Z | `(sign(N.z), 0, 0)` | `(0, 1, 0)` | `(0, 0, sign(N.z))` |

For each axis, use `(dot(P, T), dot(P, B)) * scale` as the projected UV.
Normalize the three values `abs(N.axis) ** blend_power` to obtain blend
weights. A sampled tangent-space normal `(x, y, z)` maps into the selected
space as `normalize(x*T + y*B + z*A)` before weighted blending and
renormalization. A flat tangent-space normal must leave the geometric normal
unchanged. To achieve this, rotate each sampled axis-space normal from its
axis normal `A` to the geometric normal `N` before blending. With
`v = cross(A, N)`, `c = dot(A, N)`, and mapped sample `M`, use
`M + cross(v, M) + cross(v, cross(v, M)) / (1 + c)`. Axis signs ensure
`c >= 0`, so the denominator is nonzero. Position derivatives must use the
same frame and scale.

## WebGL preview

The WebGL preview applies triplanar projection to the base-color texture of
Standard PBR materials. It supports object-space and world-space projection,
the feature's `scale` and `blend_power`, and the base-color texture's sampler
and UV transform. Other material maps remain UV-mapped. The preview does not
triplanar-sample normal maps, Layered Surface materials, or other material
families. The material-system capability report marks this implementation as
`PREVIEW_APPROXIMATION`; it does not indicate complete triplanar support.

## WebGPU builder

The isolated WebGPU Standard PBR builder uses these coordinates for base
color, metallic, roughness, occlusion, emission, and normal textures. It
supports linear RGB and BC5 normal maps, applies the normal scale, and uses a
flat normal when a decoded sample has squared length at most `1e-12`. A
weighted normal with squared length at most `1e-12` falls back to the
geometric normal. A UV transform placed after the projection transforms each
projected UV independently. For a sequence of UV transforms after projection,
obtain the normal-map tangent by applying the inverse scale and rotation of
each transform in reverse order to `(1, 0)`. Normalize the result between
stages, then use its components to combine `T` and `B`. Use `cross(A, T)` for
the corresponding bitangent. Offset and rotation support animation and reset.

The WebGPU builder rejects flipped normal textures, a UV transform placed
before the projection, and combinations with other coordinate or surface
features. It is not connected to the viewport or arena, and this subset does
not establish complete triplanar support.

The Studio reference does not change `ADM_terrain_triplanar_v1` or establish
compatibility with it. Parallax and layered materials are not implemented by
either preview.
