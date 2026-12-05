# Planar water reflection reference

This reference describes the WebGL reflection pass for developers working on
the Studio water renderer. The viewport and arena use this pass.

## Geometry and camera

The pass accepts visible, undeformed, non-instanced, planar meshes sharing the
same world-space plane and material. It derives a plane from the first mesh's
positions, transforms that plane into world space, and checks the other meshes'
vertices against it with a tolerance of `1e-5` world units. It orients the
plane's unit normal `n` toward the camera. For a plane `dot(n, p) + d = 0`,
a point `p` and direction `v` are reflected as follows:

```text
p' = p - 2 * (dot(n, p) + d) * n
v' = v - 2 * dot(n, v) * n
```

The reflected camera uses the reflected position, view direction, and up
direction. Its projection retains the source camera's perspective or
orthographic projection and mirrors horizontal view offsets.

## Scene pass and sampling

The pass hides the supplied water materials, clips scene geometry on the far
side of the plane, and renders into a color target. It clears to transparent
and suppresses a flat color background, while retaining texture backgrounds
and `scene.environment`. The water shader uses target alpha as coverage: it
blends covered planar samples with the material's indirect-specular
environment response where no reflected geometry is present. It returns the
texture and a matrix that maps a world-space water point to projected texture
coordinates:

```text
texture_position = bias * reflected_projection * reflected_view * world_position
texture_uv = texture_position.xy / texture_position.w
```

The bias maps normalized device coordinates from `[-1, 1]` to `[0, 1]`.
Perspective division is required before sampling. The target must remain alive
until the consuming draw completes. The next pass render overwrites it.

Before enabling the reflection shader, the renderer counts active sampler
uniforms in the compiled water shader and reserves one additional unit. If the
reflection shader is already enabled, that sampler is included in the compiled
count. It counts vertex and fragment samplers together, so the check can
conservatively reject a shader that would fit the fragment limit. The shader
remains enabled between frames while reflection is available.

The pass reports reflection as unavailable for unsupported geometry, water
displacement, a camera on the plane, or visible custom shaders without
clipping support. The renderer also reports unavailable reflection for a
material shared by meshes on different planes, an insufficient sampler budget, or when
the four-reflection per-frame limit is reached. The viewport and arena show
these limitations. When reflection is unavailable, the existing water preview
remains visible; it is not the registered core-PBR fallback.

The WebGL vertex shader applies `water_waves.displacement_m` as a bounded
sinusoidal offset along each vertex normal. The viewport and arena expand
geometry bounds by that amplitude so frustum culling includes displaced
vertices. This does not add tessellation: displacement detail is limited by
the authored mesh's vertex density. Meshes with morph targets disable frustum
culling when water displacement is active.
The viewport and arena also use matching depth and distance materials that
share the wave uniforms. A WebGL integration test renders both directional-
and point-light shadow passes at two wave times and verifies that the water
mesh participates in both passes and receives the updated shared time.

The shader applies the sampled reflection with a Schlick Fresnel weight. It
offsets the projected sample by up to three render-target pixels using the
view-space wave normal and clamps the displaced sample to the render-target
edge. It approximates rough reflection with four neighboring samples whose
radius grows to four pixels as roughness approaches one. It normalizes the
filtered color by its accumulated coverage to avoid dark edges where the
transparent target has no reflected geometry. This fixed-kernel filter is a
preview approximation, not a microfacet-integrated environment response. The
planar pass also cannot reflect objects outside its clipped view, and it does
not establish complete water support or WebGPU coverage.

The WebGL water shader samples wave, flow, and foam textures from their
individual authored UV sets. Material-system textures that select the same
extended UV set share one shader attribute and varying. This reduces attribute
usage but does not replace a GPU-limit preflight. For BC5 wave normals, the
shader reconstructs positive Z from each sampled XY pair before combining the
two wave scales. These normals affect water shading, refraction, and the
screen-space distortion of the planar reflection.
