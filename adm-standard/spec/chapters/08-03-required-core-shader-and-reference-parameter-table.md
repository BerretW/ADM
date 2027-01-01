### 8.3 Required core shader and reference parameter table

The registry MUST contain `adm.pbr.metallic_roughness@1.0.0` and its PBR semantics are exactly the rules in §8. Its shader parameter table is **empty**: this shader is controlled entirely by the ordinary PBR fallback fields. Its material may omit `shader` and MUST omit nonempty `shaderParameters`. Conforming renderers SHOULD expose all PBR fields to their material editor. Animation of supported numeric fallback fields uses `pbrParameter` (§15), not `shaderParameter`.

The `ADM-SHADER-CORE-1` capability means: parse and validate shader references and custom schemas; correctly render core PBR; animate standard numeric PBR fields using the specified playback algorithm; render a PBR fallback when a non-core shader is unavailable; report the fallback. It does **not** mean the application implements every registered or vendor shader.

The official shader `adm.surface.cutout@1.0.0` is a masked-alpha semantic profile using the core PBR inputs and no additional shader parameters. A material selecting this profile MUST set `alphaMode` to `MASK`; omitted `alphaMode` therefore does not satisfy this profile. Its sampled alpha is `baseColorFactor.a × baseColorTexture.a`, with the texture term equal to 1 when no base-color texture is present. A fragment is discarded exactly when the resulting alpha is `< alphaCutoff`; equality passes. `alphaCutoff` defaults to 0.5 and uses the ordinary §8 range. `doubleSided` retains its §8 culling and back-face-normal semantics. The profile does not require MSAA or alpha-to-coverage and remains renderable with the standard PBR fallback. It has no shader parameters; all material values are ordinary PBR fields.

The official shader `adm.surface.emissive@1.0.0` uses the ordinary PBR emissive texture and factor and has no additional shader parameters. The emissive contribution is exactly `emissiveFactor × linear(emissiveTexture.rgb)`, where the texture term is `[1,1,1]` when absent; the existing §8 sRGB decoding rule applies. A material selecting this profile MUST have at least one positive `emissiveFactor` component. Emission does not illuminate other geometry, and bloom, global illumination and time-varying emission are outside the profile. Standard `pbrParameter` animation of `emissiveFactor` remains available.

The official shader `adm.surface.decal@1.0.0` is an alpha-blended mesh overlay using the ordinary PBR fields and no additional shader parameters. A material selecting this profile MUST set `alphaMode` to `BLEND`; composition is the straight-alpha linear-space equation in §8, with the decal as source and already rendered destination as destination. It does not define screen-space projection, depth bias, G-buffer access, or ordering between intersecting transparent surfaces. Such geometry and draw ordering are the scene author/engine's responsibility.

The official optional profile [`adm.surface.interactive@1.0.0`](../../shaders/adm.surface.interactive.v1.md)
and [`ADM_interactive_surfaces_v1`](../../extensions/ADM_interactive_surfaces_v1.md) are incorporated
normatively. They bind stable surface IDs to actual node/mesh primitives and UV sets while retaining
the mandatory portable PBR fallback. They do not encode UI, camera, engine resource or gameplay data.

The optional [`ADM_terrain_surface_v1`](../../extensions/ADM_terrain_surface_v1.md) extension maps
material-local terrain layer indices to stable source-surface IDs. It adds identity metadata only;
readers may ignore it without changing rendering or physical-material assignments.

The required [`ADM_terrain_control_map_v1`](../../extensions/ADM_terrain_control_map_v1.md) extension
defines linear four-channel terrain weight textures and their interaction with `COLOR_1`. It does
not modify historical `ADM_vertex_control_v1` semantics or alter physical collider assignments.

The required [`ADM_terrain_macro_color_v1`](../../extensions/ADM_terrain_macro_color_v1.md) extension
defines sRGB macro color sampling, shared-world and local-UV projections, per-layer influence, and
the `MULTIPLY`, `TINT`, and `LERP` blend equations. It does not alter physical collider assignments.

The required [`ADM_terrain_macro_normal_v1`](../../extensions/ADM_terrain_macro_normal_v1.md) extension
defines BC5 UNORM normal sampling, shared-world and local-UV projections, tangent-frame conversion,
per-layer influence, and reoriented normal mapping. It does not alter physical collider assignments.

