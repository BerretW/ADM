## 7. Meshes and primitive vertex attributes

`meshes`: array of `{ "name"?: string, "primitives": [primitive, ...], "targetNames"?: [string...], "weights"?: [number...] }` with at least one primitive. A primitive:

```
{ "attributes": { "POSITION": accessorIndex, "NORMAL"?: accessorIndex,
                  "TANGENT"?: accessorIndex, "TEXCOORD_0"?: accessorIndex,
                  "TEXCOORD_1"?: accessorIndex, "COLOR_0"?: accessorIndex,
                  "JOINTS_0"?: accessorIndex, "WEIGHTS_0"?: accessorIndex },
  "indices": accessorIndex, "material"?: u32, "targets"?: [targetObject...] }
```

`POSITION` and `indices` are required. There is exactly one topology in ADM 1.0: **triangles**. Non-indexed triangles, lines, points, triangle strips/fans, quads and n-gons MUST be triangulated by the exporter. Index accessor MUST be SCALAR U16 or U32, non-normalized, `count>=3` and divisible by 3. Indices MUST each be `< vertexCount`. A primitive MUST have `POSITION` as F32 VEC3 and `count>=3`. All present vertex attributes MUST have the same count as POSITION. Allowed types:

| Semantic | Accessor type | Meaning |
|---|---|---|
| POSITION | F32 VEC3 | local-space meters |
| NORMAL | F32 VEC3 | unit normal, local space |
| TANGENT | F32 VEC4 | normalized xyz tangent, w = +1 or −1 |
| TEXCOORD_0, TEXCOORD_1 | F32 VEC2 | UV coordinates, top-left convention |
| COLOR_0 | U8 normalized VEC4 **or** F32 VEC4 | linear RGBA vertex color; with required `ADM_vertex_control_v1`, vertex controls |
| COLOR_1 | U8 normalized VEC4 **or** F32 VEC4 | valid only with required `ADM_vertex_control_v1`; meaning is selected by the exact shader profile version |
| JOINTS_0 | U8/U16 non-normalized VEC4 | indices into associated skin's `joints` array |
| WEIGHTS_0 | F32 VEC4 **or** U8/U16 normalized VEC4 | 4 skin influences |

Unknown attribute semantics are invalid in CORE 1.0. JOINTS_0 and WEIGHTS_0 MUST occur together. Their weights MUST be nonnegative and finite, with sum within `1±1e-3`; readers MUST renormalize. Every nonzero-weight joint index MUST be `< skin.joints.length` for each node using that mesh. A mesh containing JOINTS/WEIGHTS MUST be used only by nodes providing `skin`; an unskinned mesh MUST NOT be used by nodes providing `skin`. Each triangle's three position indices MAY repeat, yielding a zero-area triangle; exporters SHOULD avoid this and a validator SHOULD warn. NORMAL and TANGENT vectors MUST have length `1±1e-3`; readers MUST renormalize. If NORMAL is absent, reader MUST generate **per-face flat normals** from winding; if TANGENT is absent and material needs a normal map, reader MUST generate per-triangle tangents or report normal-map shading unsupported (no silent arbitrary tangent frame). For consistency, a writer SHOULD always export normals/tangents when normal mapping is used. Degenerate UVs MAY prevent tangent derivation.

Optional `material` references `materials`; absent means fallback opaque neutral gray linear RGBA `[0.5,0.5,0.5,1]`, metallic 0, roughness 1, doubleSided false.

With `ADM_vertex_control_v1`, `COLOR_1` uses the contract for the material's exact shader ID and
version. All Core 20 `@1.0.0` profiles keep the reserved, no-shading-effect behavior; the registered
`@2.0.0` contracts and the missing-attribute default are defined in
`extensions/ADM_vertex_control_v1.md` and `shaders/ADM_shader_vertex_masks_v2.md`. This profile
registry addition does not change ADM 1.0 container or mesh encoding.

