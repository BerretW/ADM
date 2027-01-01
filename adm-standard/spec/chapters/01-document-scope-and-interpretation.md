## 1. Document scope and interpretation

The terms **MUST**, **MUST NOT**, **SHOULD**, **MAY** express requirements. Field names are case-sensitive. JSON arrays preserve order and are zero-indexed. Data not explicitly permitted by a structure is invalid, except namespaced `extensions` and non-normative `extras`. A reader MUST reject malformed data rather than silently repairing it. Implementations MAY provide a separately labelled import-repair mode.

**Interoperability objective:** independently written Blender exporter, C++/Rust loader, and viewer MUST agree on byte decoding, node topology and matrices, sampled animation channels, retarget results, morph weights, and IK target positions within the numerical tolerances in §25. Engines may choose different rasterizers, physics solvers, and character controllers; these are not file conformance criteria.

**Self-contained model by default:** `.adm` is self-contained for its geometry, skeleton, morph targets, materials and images. It may contain multiple mesh primitives and nodes. Models of a building, animal or car can be complete in one file. The generic model/asset layer does NOT require references to other `.adm` files. Animations are explicitly in separate `.adm_anim` libraries and may be shared by models. Loading libraries is an application responsibility.

**Mandatory reader capabilities:** `ADM-CONTAINER-1` validates/streams the chunk container and `ADM-CORE-1` validates model semantics; `ADM-ANIM-1` parses/evaluates animation libraries; `ADM-HUMANOID-1` supports standardized humanoid retarget; `ADM-IK-1` supports two-segment IK; `ADM-FACE-ARKIT52-1` supports the facial channel profile; `ADM-SHADER-CORE-1` supports standard PBR shader binding and portable PBR parameter animation; `ADM-SHADER-LAYERED-1` supports deterministic multilayer material evaluation; `ADM-TEX-KTX2-1` and `ADM-TEX-DDS-1` decode the GPU texture subsets of §8.6, while the separately versioned `ADM-TEX-KTX2-2` and `ADM-TEX-DDS-2` decode the additional formats of §8.7. Readers MUST advertise the profile(s) they implement, not claim support for data that they silently drop. Writers need not generate every optional model feature, but generated data MUST conform.

`ADM-SHADER-LAYERED-HEIGHT-1` is an optional renderer capability defined by
[`ADM_layered_height_profiles_v1.md`](../../shaders/ADM_layered_height_profiles_v1.md). It covers the
exact layered AO and height profiles in that contract; it is not implied by `ADM-SHADER-LAYERED-1`.

`ADM-TERRAIN-CONTROL-MAP-1` is an optional renderer capability defined by
[`ADM_terrain_control_map_v1`](../../extensions/ADM_terrain_control_map_v1.md). It evaluates
four-layer Control Map weights before per-layer projection and height blending.
Readers MUST advertise this capability only when they implement the registered
extension version and modes; unknown required Control Map data is rejected.

`ADM-TERRAIN-MACRO-COLOR-1` is an optional renderer capability defined by
[`ADM_terrain_macro_color_v1`](../../extensions/ADM_terrain_macro_color_v1.md). It
applies a shared-world or local-UV color map to registered four-layer terrain
albedo. It does not change weights or physical collider assignments.

`ADM-TERRAIN-MACRO-NORMAL-1` is an optional renderer capability defined by
[`ADM_terrain_macro_normal_v1`](../../extensions/ADM_terrain_macro_normal_v1.md). It
applies a shared-world or local-UV BC5 normal overlay to registered four-layer
terrain using tangent-frame conversion and reoriented normal mapping. It does
not change weights or physical collider assignments.

`ADM-TERRAIN-DETAIL-MAPS-1` is an optional renderer capability defined by
[`ADM_terrain_detail_maps_v1`](../../extensions/ADM_terrain_detail_maps_v1.md). It
applies per-layer albedo, tangent-normal, and roughness maps before terrain
layer blending, including the specified filtering and camera-distance fade.
Detail maps do not change layer weights or physical collider assignments.
Readers MUST advertise this capability only when they implement the complete
extension contract; unknown required Detail Maps data is rejected.

`ADM-TERRAIN-LAYER-NORMAL-STRENGTH-1` is an optional renderer capability
defined by
[`ADM_terrain_layer_normal_strength_v1`](../../extensions/ADM_terrain_layer_normal_strength_v1.md).
It scales each base layer normal's tangent-space X and Y components before
detail-normal composition and weighted layer blending. It does not change
Control Map weights or physical assignments. Readers MUST advertise this
capability only when they implement the complete extension contract; unknown
required data is rejected.

`ADM-TERRAIN-LAYER-BLEND-SOFTNESS-1` is an optional renderer capability defined
by [`ADM_terrain_layer_blend_softness_v1`](../../extensions/ADM_terrain_layer_blend_softness_v1.md).
It applies per-layer softness to final terrain weights after height blending
for `adm.terrain.four_layer@2.2.0`. It does not change Control Map sampling,
height-blend behavior, or physical assignments. Readers MUST advertise this
capability only when they implement the complete extension contract; unknown
required data is rejected.

`ADM-TERRAIN-LAYER-POROSITY-1` is the metadata extension defined by
[`ADM_terrain_layer_porosity_v1`](../../extensions/ADM_terrain_layer_porosity_v1.md).
It records dimensionless per-layer porosity values for registered terrain
materials without defining a render, moisture-response, or physical-collision
effect. The extension is optional and MUST NOT be listed in
`extensionsRequired`.

`ADM-PARALLAX-SELF-SHADOW-1` is defined by
[`ADM_parallax_self_shadow_v1`](../../extensions/ADM_parallax_self_shadow_v1.md).
It ray-marches from a POM intersection toward each direct light and attenuates
only that light's per-layer contribution. The extension is required whenever
used; readers advertise this capability only after implementing its bounded
algorithm and lighting scope.

`ADM-MATERIAL-DISPLACEMENT-1` is defined by
[`ADM_material_displacement_v1`](../../extensions/ADM_material_displacement_v1.md).
It applies bounded, meter-scaled geometric displacement with explicit baked
geometry state, subdivision, LOD, and tile-boundary requirements. Displacement
does not modify collision geometry. Readers advertise this capability only
after implementing the geometry and continuity requirements; unknown required
data is rejected.

`ADM-MATERIAL-DISTANCE-LOD-1` is defined by
[`ADM_material_distance_lod_v1`](../../extensions/ADM_material_distance_lod_v1.md).
It provides advisory, ordered material-feature preferences by camera distance,
independent of geometric LOD. Readers may apply their own quality policy; the
extension must not change collision geometry or physical classification.

**Optional interactive display capability:** `ADM-INTERACTIVE-SURFACES-1` implements the exact
`adm.surface.interactive@1.0.0` visual contract and the versioned surface binding extension
[`ADM_interactive_surfaces_v1`](../../extensions/ADM_interactive_surfaces_v1.md). A core reader need not
provide runtime content or interaction and may render the portable PBR fallback under the normal
extension rules. The application, not ADM, supplies runtime images and interaction logic.

**References adopted, not embedded wholesale:** glTF 2.0 mathematics / texture conventions, VRM 1.0 humanoid bone roles and T-pose semantics, Apple ARKit facial coefficient identifiers. Their foreign container formats do **not** replace ADM's on-disk layout.


