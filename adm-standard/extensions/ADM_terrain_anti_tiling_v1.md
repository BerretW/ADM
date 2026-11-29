# `ADM_terrain_anti_tiling_v1`

Version 1.0.0 defines deterministic, four-sample anti-tiling for registered
four-layer terrain materials. It applies to each layer's texture lookups, not
to Control Maps or Macro maps. This contract does not by itself certify
renderer support. A reader that does not implement a required instance MUST
reject the asset rather than silently render untransformed textures.

## Declaration

Add the extension to each affected material:

```json
{
  "extensions": {
    "ADM_terrain_anti_tiling_v1": {
      "version": "1.0.0",
      "seed": 37,
      "cellSize": 1.0
    }
  }
}
```

List `ADM_terrain_anti_tiling_v1` in both `extensionsUsed` and
`extensionsRequired`. The object MUST contain exactly `version`, `seed`, and
`cellSize`. `version` MUST be `"1.0.0"`. `seed` MUST be an unsigned 32-bit
integer. `cellSize` MUST be finite and in `(0, 1e6]` units of the resolved
layer UV coordinate.

The material MUST use a registered four-layer terrain profile and contain
exactly four stable IDs in `ADM_terrain_surface_v1.surfaceIds`. The extension
does not add layers or alter physical-surface assignments.

## Coordinates and cell selection

Resolve each layer's input UV using its terrain profile, including the
profile's existing layer scale. Evaluate the anti-tiling transform after that
scale and before parallax or parallax occlusion mapping (POM). Use the same
coordinate phase on shared tile edges. A renderer that uses a floating origin
MUST compensate for the origin before computing cell coordinates.

For UV `p = (u, v)` and `s = cellSize`, compute:

```text
q = p / s
i = floor(q.x)
j = floor(q.y)
f = q - (i, j)
t.x = f.x * f.x * (3 - 2 * f.x)
t.y = f.y * f.y * (3 - 2 * f.y)
```

Evaluate the four cells `(i,j)`, `(i+1,j)`, `(i,j+1)`, and `(i+1,j+1)` with
weights:

```text
(1-t.x)(1-t.y), t.x(1-t.y), (1-t.x)t.y, t.x*t.y
```

The four weights MUST sum to one. The integer cell coordinates MUST fit signed
32-bit integers; otherwise the reader MUST report the unsupported coordinate
range rather than wrap or clamp the cells.

## Deterministic cell transforms

All integer operations below use unsigned 32-bit wraparound. Convert signed
cell coordinates to their two's-complement 32-bit representation.

```text
hash(x, y, seed):
    h = (x * 0x9E3779B1) XOR (y * 0x85EBCA77) XOR seed
    h = h XOR (h >> 16)
    h = h * 0x7FEB352D
    h = h XOR (h >> 15)
    h = h * 0x846CA68B
    return h XOR (h >> 16)
```

For cell `(x,y)`, let `h = hash(x,y,seed)`. Select the counter-clockwise
quarter-turn matrix at index `h & 3` from the following ordered list:

```text
[[ 1, 0], [ 0, 1]]    [[ 0,-1], [ 1, 0]]
[[-1, 0], [ 0,-1]]    [[ 0, 1], [-1, 0]]
```

If bit 2 of `h` is one, multiply the selected matrix on the right by
`diag(-1,1)`. This defines the cell's orthogonal transform `M`.

Generate the cell translation from:

```text
r = hash(x XOR 0xA511E9B3, y XOR 0x63D83595, seed XOR 0x9E3779B9)
offset = ((r & 0xFFFF) / 65536, ((r >> 16) & 0xFFFF) / 65536)
local = q - (x,y)
sampleUV = M * local + offset
```

The sample uses the source texture's existing wrap and filtering behavior.
Readers MUST preserve derivatives per sample:

```text
d(sampleUV)/dx = M * d(q)/dx
d(sampleUV)/dy = M * d(q)/dy
```

These derivatives MUST drive mip selection for that sample. Do not derive a
single mip level from the blended output coordinate.

## Texture and normal evaluation

Sample each of the four taps independently and blend the filtered results by
the cell weights. Apply this procedure independently to each layer's color,
roughness, height, and normal maps. Color samples MUST be decoded to linear
space before blending.

For a tangent-space normal sample `n = (nx, ny, nz)`, transform it back into
the layer's tangent frame using `normalize((M^T * (nx,ny), nz))`. Blend the
four transformed normals by the cell weights and normalize the result.
Degenerate or non-finite samples MUST produce a validation or rendering error;
they MUST NOT silently become a flat normal.

When parallax or POM is enabled, evaluate the height traversal independently
for each tap using that tap's transformed UV and derivatives. Apply the
resulting per-tap offset to the other maps in the same transformed frame, then
blend the four tap results. A reader MUST respect the profile's existing POM
step bounds for each tap.

This extension affects rendered visual maps only. It MUST NOT change
Control Map weights, physical classification, collider geometry, stable
physical assignments, or any view-independent physical result.

## Conformance

- `TAT-001`: validate declaration, required-extension registration, profile,
  four stable IDs, seed, cell size, and signed cell-coordinate bounds.
- `TAT-002`: verify hash values, D4 transforms, offsets, and four-tap weights
  for positive and negative cells.
- `TAT-003`: verify continuity at cell boundaries with a periodic texture.
- `TAT-004`: verify per-tap derivatives select the corresponding mip inputs.
- `TAT-005`: verify tangent-normal transforms for rotations and reflections.
- `TAT-006`: verify deterministic output across tile edges and floating-origin
  compensation, including color, roughness, height, normal, and POM paths.
- `TAT-007`: verify physical assignments and collider output remain unchanged.

World Tile exports this required extension and provides a partial VTK preview.
Blender can author, import, and export it, but its Cycles SVM preview cannot
reproduce the normative hash. Do not treat either preview as evidence of full
consumer conformance; see the [material feature compatibility matrix](../MATERIAL_FEATURE_COMPATIBILITY.md).
