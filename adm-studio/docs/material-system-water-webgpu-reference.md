# WebGPU water reference

Use this reference when validating ADM Water materials in the native WebGPU
viewport or arena. It describes depth-based color absorption, shoreline foam,
planar scene reflections, and screen-space refraction. It doesn't describe the
WebGL water renderer or complete water support.

## Depth-based color absorption

When `adm.feature.water_depth_absorption` is present, the material samples
opaque viewport depth and estimates the distance between the water surface and
the visible opaque scene. The water material draws after opaque geometry and
doesn't write to the depth buffer, so it can sample the scene behind it. The
renderer scales the linear depth difference by the camera near-to-far range to
estimate meters.

The material applies the authored `absorption_color` with the `clarity_m`
distance:

```text
attenuation = absorption_color ^ (scene_depth_gap_m / clarity_m)
```

With scene refraction enabled, the material blends the refracted scene color
with the shallow-water tint using this attenuation. If the viewport has no
opaque scene depth behind the water, the material keeps its shallow-water tint.

## Shoreline foam

`adm.feature.water_foam` combines the authored mask with a depth-derived
shoreline term. The shoreline term fades from one to zero across
`shoreline_width_m`, then the material applies the feature's `strength`.
Without scene depth, the renderer omits shoreline foam but still uses an
authored mask.

## Planar scene reflections

The viewport and arena attach a Three.js `ReflectorNode` to each supported,
undisplaced Water mesh. The node renders the scene from a mirrored camera and
clips geometry against the water plane. Water meshes that share one material
must be planar and coplanar. The renderer rejects nonplanar meshes and allows
at most four reflection targets per scene.

The reflection target uses half the viewport resolution. The shader offsets
the reflection lookup by the view-space surface normal, scaled to three
viewport pixels. This bounded screen-space distortion makes the reflection
respond to wave normals; it doesn't trace reflected rays from the displaced
surface. The shader selects a mipmap level from `surface_roughness`, which
approximates rough reflection and doesn't implement a microfacet reflection
model. The planar reflection doesn't include other reflectors or geometric
water displacement.

## Geometric wave displacement

A positive `displacement_m` value moves each water vertex along its local
geometric normal. The animated phase uses UV0, `large_scale`, the first wave
speed component, flow speed, and elapsed time. The mesh needs enough
subdivision to represent the wave. The runtime expands its bounds by the
authored amplitude, and Three.js uses the displaced vertex position in depth
and shadow passes.

Displacement changes the rendered mesh only. It doesn't update collision
geometry or physical-surface metadata, and the renderer doesn't recompute
shading normals from the displaced surface. The viewport and arena disable
planar scene reflection for displaced water because the planar reflection
doesn't match the moving surface.

## Screen-space scene refraction

The viewport and arena sample the rendered scene color at screen coordinates
offset by the view-space water normal. The offset is 1% of the viewport
resolution. The renderer falls back to the original screen coordinates when
the offset would sample a closer visible depth. This is a screen-space
distortion, not Snell-law refraction. It can't sample off-screen geometry, and
it can miss transparent objects rendered after the water surface.

When `adm.feature.water_depth_absorption` and scene depth are available, the
renderer blends the refracted scene color with `water_tint` using the authored
absorption response. If scene depth is unavailable, the renderer uses the
shallow-water tint. Without the depth-absorption feature, it blends the scene
color with the shallow-water tint at a fixed 80% scene-color weight.

## Rendering limits

This WebGPU path uses screen-space depth, screen-space refraction, and planar
scene reflections for undisplaced water, plus bounded vertex displacement.
Depth absorption and shoreline foam use the visible opaque depth buffer; they
don't reconstruct underwater geometry outside the camera view.

## Verify the native renderer

Run the WebGPU test suite to verify depth-based color and foam pixels on an
available WebGPU adapter. The suite also verifies screen-space refraction,
vertex displacement, and that the planar reflection changes when the reflected
scene color or wave-normal direction changes:

```shell
npm --prefix adm-studio run test:webgpu
```
