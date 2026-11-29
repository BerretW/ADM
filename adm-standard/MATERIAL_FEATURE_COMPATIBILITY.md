# Material feature compatibility matrix

Use this matrix to check whether a material feature has a normative contract,
reference implementation, authoring path, and renderer support in this
repository. It covers the advanced terrain material mission; it does not certify
independent interoperability. Reference math and validation do not prove that a
renderer samples or displays an effect correctly.

ADM Studio validates additional extensions independently of its renderer.
Its viewport rejects models requiring effects it cannot render conformantly,
including unknown extensions, Material Layers, Material Height, texture role fallbacks, Control
Maps, Macro Color, and Macro Normal, and reports
unsupported optional effects. Automated WebGL checks cover selected Macro Color
and Macro Normal sampling and material-shader cases. Studio samples both macro
textures separately at source resolution and preserves supported primary mip
levels and their nearest or linear sampler filters. Studio samples layered
normal, roughness, and metallic maps with their own UV sets and applies
separate S/T wrap modes to each layered texture role.
WebGL tests cover opposite UV sets, selected wrap modes, mirrored parallax
frames, and combined layer and top-level ambient occlusion applied to indirect
diffuse lighting without attenuating direct lighting, indirect specular, or
emission. Studio's experimental shader also samples supported primary Control Map
mip levels without packing them into a layer atlas; a WebGL test checks a stored
partial mip chain. The normal viewport rejects the required Control Map extension
until its complete contract is verified.
An unsupported BC7 Macro Color primary uses the available portable fallback.
Full renderer conformance remains open:
packed atlases do not preserve
all independent filtering, resolution, mip, and edge behavior, and normal-frame
and parallax combinations need further cross-reader verification.
Studio warns when a layered material uses atlased textures. It also warns that
the legacy `ADM_material_layers_v1` preview omits individual layer textures;
the viewport rejects that extension when it is required.
Studio warns when an active layered parallax map uses a UV set with an exactly
degenerate triangle; the preview disables parallax on that triangle. This check
does not cover every invalid or numerically unstable tangent frame.
Studio checks external-image paths, formats, and declared SHA-256 values before
embedding uploaded sidecars. It rejects a preview if any sidecar is missing; it
does not select an available fallback when the primary sidecar is missing.
When assembling world tiles, Studio retains role-specific texture fallbacks and
remaps the texture references in displacement, terrain detail-map, material
layer, and vertex tint-palette metadata. Preserving those references does not
mean the viewport renders these effects.

The status labels describe repository evidence:

- **Specified** means a versioned contract defines the feature.
- **Reference only** means reference math or validation exists, but the
  consumer does not render the effect.
- **Partial** means the consumer preserves or implements some behavior but
  lacks required conformance evidence or complete support.
- **Unsupported** means the consumer explicitly rejects required data or does
  not implement the effect.
- **Implemented (M3)** means the physical-surface workflow has mission test
  coverage; it does not imply third-party certification.

| Feature | ADM contract | Reference math and validation | World Tile | Blender | Collision classification |
|---|---|---|---|---|---|
| Terrain Control Maps | `ADM_terrain_control_map_v1@1.0.0` specified for registered four-layer profiles | Six weight modes, coordinate transforms, profile/channel/reference validation, and golden vectors; VTK and Cycles compare every pixel from the same 32-by-32 plane/UV grid against a shared linear vector at 0.02 tolerance; a direct raw-array harness measures max/mean differences of 0.003323/0.003067 | Partial: bounded source-rule export and external RGBA mask import, stable-ID channel assignment, AWTP v14 persistence, and Detailed preview. ADM export shares one world-space image and mapping per stable four-surface palette across tiles; tests verify shared content, transforms, resource bounds, and stale-export invalidation. VTK mip averages pass at three minification scales; seams pass through scale 2,048. Full-footprint renders of exported maps, cross-palette boundaries, separately tiled inputs, and parallax-at-border remain open | Partial: import/export and save/reload, authoring controls, Cycles tests for all six modes, UV0/UV1, offsets, translated world positions, and per-pixel minification; adjacent shared-image tiles match the 0.5/0.5 vector at high minification within 0.02. Separately tiled mip gutters, explicit mip selection, and per-layer POM ordering remain open | External masks affect visual weights only; export continues to assign collision materials from authored physical data and manual paint |
| Terrain Macro Color | `ADM_terrain_macro_color_v1@1.0.0` specified for registered four-layer profiles | sRGB color/coordinate reference math, profile/image/color-space/sampler validation, and independent vectors; renderer conformance remains incomplete | Partial: AWTP v15 path/settings, image authoring, sRGB validation, required export with four stable local IDs and portable fallback, and local/shared VTK preview for all blend modes; a shared-world map renders across adjacent tile actors at magnified/minified views with measured edge thresholds, and Macro Color stays fixed when per-layer Parallax/POM visibly changes the base albedo; exact mip selection, separate-image gutters, and cross-reader parity remain open | Partial: required import/export, authoring controls, sRGB channel-packed preview image, Cycles tests for all blend modes and local/shared projections, plus save/reload; sampler, tile-edge mip/gutter and cross-reader conformance remain open | Changes rendered albedo only; stable authored weights and physical collider assignments remain independent |
| Terrain Macro Normal | `ADM_terrain_macro_normal_v1@1.0.0` specified for registered four-layer profiles | BC5 reconstruction, RNM, tangent-frame and coordinate reference math; profile/image/format/sampler validation and independent vectors; ADM Studio validates the extension | Partial: AWTP v16 authoring, BC5 UNORM export plus reconstructed RGB fallback, compatible source-byte preservation, preset v7 packaging, and local/shared RNM preview; parallax independence and unchanged collider assignments are tested. Shared-world Macro Normal renders continuously across adjacent tiles at magnified and minified views; filtered mip/gutter and cross-reader fallback equivalence remain open | Partial: `SHARED_WORLD` and `LOCAL_UV` required import/export preserve exact BC5 primary bytes and reconstructed RGB fallback; Cycles verifies mirrored UV, zero scale components, and degenerate UV fallback on aligned and rotated surfaces; mip/filter, tile continuity, and cross-reader parity remain open | Independent of physical classification |
| Terrain Detail Maps | `ADM_terrain_detail_maps_v1@1.0.0` specifies per-layer albedo, normal, roughness, blend modes, and distance fade | Independent smooth-fade, sRGB albedo, scalar roughness, BC5/RNM, and neutral vectors; validator checks profile, stable IDs, references, UVs, sampler, formats, channels, bounds, and fades; ADM Studio validates the extension | Partial: project/preset authoring, required ordered export, and VTK rendering for albedo, roughness, RNM normals, and camera fade; export tests preserve Control Map pixels, `COLOR_1` weights, collision geometry, and physical face IDs. Exact mip/filter response and full-footprint tiled gutters remain open | Partial: required import/export, UI authoring, UV transforms, blend modes, and fade survive ADM and `.blend` round trips; Cycles verifies sRGB albedo, both albedo/roughness blend modes, RNM normals, zero normal strength, negative UV scale, and camera fade. Explicit mip selection, full-footprint gutters, and filtered cross-reader parity remain open | Detail-map sampling and camera-distance fade do not alter stable physical assignments |
| Terrain anti-tiling | `ADM_terrain_anti_tiling_v1@1.0.0` specifies deterministic cell hashes, four-tap blending, per-tap derivatives, tangent-normal transforms, POM order, and physical independence | Reference math, structural validation, and independent vectors; ADM Studio validates the extension | Partial: bounded AWTP authoring/persistence, ADM export, and four-tap VTK preview for layer color/scalar/normal maps; Parallax/POM traverses height independently per tap; source-space coordinates keep adjacent tile hash phases continuous at magnified/minified views | Partial: authoring, import/export, and validation are supported; Cycles SVM viewport preview remains limited because Blender's shader node graph has no exact unsigned 32-bit XOR/shift path for the normative hash | Independent of visual effects |
| Terrain stochastic sampling | `ADM_terrain_stochastic_sampling_v1@1.0.0` specifies deterministic translation-only offsets, smooth four-tap blending, derivatives, and normalized tangent normals | Reference math, boundary continuity, parameter/profile/stable-ID validation, and independent vectors; ADM Studio validates the extension; rendered VTK UVs and weights for all four taps match reference vectors for positive/negative cells and high-bit seeds within 0.03 screenshot tolerance | Partial: bounded AWTP authoring/persistence, ADM export, and VTK four-tap sampling for layer color, scalar, height, normal, emission, and Detail Maps; Parallax/POM, shared-source tile seams, compensated floating-origin shifts, and derivative-driven minification are tested. Complete mip/LOD footprint conformance remains open | Partial: authoring, import/export, and validation are supported; Cycles SVM viewport preview remains limited because Blender's shader graph has no exact unsigned 32-bit hash path | Does not change Control Map image data, physical classification, collider geometry, or physical assignments |
| General layered-terrain triplanar projection | `ADM_terrain_triplanar_v1@1.0.0` specifies axis weights, signed frames/coordinates, map sampling, normal transforms, and physical independence | Reference math, per-axis mip derivatives, structural validation, and independent vectors; ADM Studio validates the extension | Partial: project/preset controls, ADM extension export, and Detailed VTK rendering for layer color, scalar, height, normal, and per-axis POM; rendered fixtures verify changed projection/scale output, a shared-source seam across two actors at magnified/minified scales, rejection of anti-tiling, and unchanged exported collider geometry/face assignments. Terrain LOD/floating-origin, mip, and Control Map conformance remain open | Partial: authoring, ADM extension import/export, validation, and object-space triplanar preview sample layer color, scalar/AO, height, and normal maps. Cycles tests signed X/Y/Z projections and normal frames, scale/offset, scalar/height sampling, and blend-power response. Blender POM, per-projection mip, and Control Map ordering conformance remain open | Independent of visual effects |
| Terrain per-layer Normal Strength | `ADM_terrain_layer_normal_strength_v1@1.0.0` defines tangent-XY scaling before layer blending for registered four-layer profiles | Independent strength/blend vectors and structural profile/ID/range validation; Blender Cycles matches base-normal strength and zero-strength vectors | Partial: authoring, project/preset persistence, required export, range checks, and VTK rendering of base-normal strength/neutral output; export tests preserve Control Map pixels, `COLOR_1` weights, collider geometry, and physical face IDs. Cross-reader projection/composition parity remains open | Partial: authoring, required import/export, save/reload, and Cycles rendering are covered; cross-reader projection/composition parity remains open | Visual-only; does not alter physical assignments |
| Per-layer Blend Softness | `ADM_terrain_layer_blend_softness_v1@1.0.0` required for `adm.terrain.four_layer@2.2.0`; applies after height blending | Stable per-layer power/log-sum-exp evaluator, independent vectors, profile/ordered-ID/range validation, and tiny/large-weight tests | Partial: project and preset persistence, required export, and VTK final-weight rendering; export regressions preserve Control Map input and physical assignments. Matched Cycles pixel parity remains open | Partial: authoring, required import/export, `.blend` save/reload, and Cycles rendering; matched VTK pixel parity remains open | Visual-only; Control Map inputs and authored physical assignments remain unchanged |
| Per-layer Porosity | `ADM_terrain_layer_porosity_v1@1.0.0` is optional descriptive metadata, not required for rendering | Structural profile/ID/order/range validation and unchanged-value conformance vectors; no effect math is defined | Partial: per-surface authoring, AWTP v20/preset v11 persistence, optional export, and stable-ID mapping; no render effect | Partial: authoring, optional import/export, and `.blend` persistence; no render or moisture-response effect | Descriptive only; must not change collision geometry, collider materials, friction, restitution, or classification |
| Parallax self-shadowing | `ADM_parallax_self_shadow_v1@1.0.0` specifies bounded POM-hit light rays and direct-light-only visibility | Reference math, parameter validation, and independent golden vectors; ADM Studio validates the extension; cross-reader direct-term parity remains unverified | Partial: UI authoring and export; the detailed VTK preview evaluates per-layer direct-light self-shadow with POM when anti-tiling, stochastic sampling, and triplanar projection are disabled. The surface and fast previews do not render it; enabling it changes multilayer direct-light composition even at zero strength | Partial: authoring, import/export, and validation are supported; Cycles direct-light preview remains limited because Blender's shader node graph has no direct-light-direction node path | Must not affect physical assignments |
| True material displacement | `ADM_material_displacement_v1@1.0.0` specifies bounded meter-scaled geometry deformation, subdivision, baked-state handling, LOD recomputation, and shared tile boundaries | Signed displacement, inversion, baked/disabled behavior, conservative bounds, subdivision budgets, and structural validation have independent tests; ADM Studio validates the extension | Partial: UI authoring and ADM export use shared tile-coordinate UVs; the detailed preview subdivides and displaces geometry and rejects mismatched selected-tile boundaries or coincident base vertices separated within a tile. Export preflights primitive budgets and, when scale and maximum are nonzero, rejects internal open and non-manifold edges. It compares subdivided internal-edge displacement using stored primary mip levels and the fallback image, and conservatively bounds unknown runtime samples over the normalized range. It rejects incompatible adjacent tile and LOD geometry and UVs. Base-triangle normals must also match unless all primary and fallback levels are provably at the reference height. Exact runtime-generated mip selection remains unverified. Block-compressed samples include a conservative decoding uncertainty; PNG16 preflight preserves RGB, RGBA and grayscale-alpha precision, including interlaced images. Cross-reader parity remains open. Fast and surface previews do not render displacement | Partial: authoring, import/export, validation, and preview are supported; cross-reader silhouette, normal/tangent reconstruction, and tile/LOD seam parity remain open | Must not change colliders or physical assignments |
| Material distance LOD | `ADM_material_distance_lod_v1@1.0.0` specifies advisory ordered distance bands, feature preferences, and smooth transitions independently of geometry LOD | Band selection, smoothstep transitions, feature IDs/dependencies, contiguous bounds, and advisory declarations have independent tests; ADM Studio validates the extension | Partial: UI authoring, project settings, and ADM export are supported; preview quality-policy transition rendering remains open | Partial: authoring, import/export, and structural validation are supported; Cycles crossfade preview remains open | Must not change collision geometry or physical assignments |
| Core-PBR BC5 fallback | `ADM_texture_role_fallback_v1@1.0.0` adds a role-specific reconstructed RGB PNG without changing the generic two-channel `fallbackSource` | BC5 reconstruction vectors, role/format/image/dimension validation, and byte-preservation tests | Not applicable | Partial: import/export and save/reload preserve BC5 primary bytes, normal sampler, strength, and portable RGB fallback; independent-reader rendering remains unverified | Not applicable |
| GPU texture resource architecture | §8.6–§8.8: compatible source bytes/mips are preserved by default; scalar packing and renderer-local array constraints are defined; arrays are not serialized | Codec and validation cover selected R8/R16/BC formats, mip chains, and source preservation | Packs same-size scalar maps without resampling or loss of 16-bit height values; reports decoded-memory and texture-unit exhaustion | Preserves compatible GPU source bytes and R16/multichannel 16-bit precision across tested import/export and save/reload paths; platform coverage is incomplete | Resource packing and renderer limits must not change authored physical assignments |
| Physical surfaces and independent terrain colliders | Versioned physical surface and type extensions | Reference query, validation, and assignment tests | Implemented (M3), including automatic/manual assignments and independent collision geometry | Implemented (M3) import/export and save/reload coverage | Based on stable authored weights and explicit overrides, never final color, lighting, camera, parallax, or POM |
| Existing layered height and parallax effects | Versioned shader and height contracts | Partial reference math and validation | Partial; renderer paths differ | Height metadata is preserved; POM is unsupported in preview | Independent of physical assignments |

## Control Map limitations

The Control Map extension removes dependence on vertex density for material
weights, but it does not increase the four-layer primitive limit. It does not
make five or more simultaneous surfaces exactly representable. Stable global
surface IDs still map to exactly four local layer slots for texture-driven
modes.

The Control Map contract specifies derivative-based mip selection and shared
border behavior. The reference math evaluates weights and coordinates at a
sample. VTK and Cycles use the same checker image, plane dimensions, UV scale,
and 32-by-32 sample grid. Each pixel matches the linear 0.5/0.5 vector within
0.02 under minification. A direct-array harness compares the raw two-channel
outputs; the measured maximum difference is 0.003323 and the mean difference
is 0.003067. World Tile export now writes one world-space image per stable
four-surface palette and reuses its sidecar URI and transform across tile
documents using that palette. Export tests verify identical shared images,
global transforms, bounded dimensions, and invalidation of prior export
records. A Blender Cycles test renders adjacent shared-image world-planar tiles
under high minification; all seam samples match the 0.5/0.5 vector within
0.02. Full-footprint rendering of exported maps, cross-palette boundaries, and
separately tiled mip gutters remain unverified.
Explicit Blender mip selection, separately tiled image gutters, and per-layer
parallax ordering remain open. World Tile's opt-in exporter samples the original
heightmap and current surface rules into bounded per-palette RGBA maps. Its
detailed preview samples those maps before per-layer parallax and height
blending. World Tile also imports bounded external RGBA masks, stores their
path and four stable channel IDs in AWTP v14, and uses the resampled weights in
export and its Detailed preview. The image covers the heightmap grid; R, G, B,
and A map to distinct stable surface IDs. VTK render tests measure external-
mask and source-rule seam pixels at magnified and high-minification scales.
The Detailed viewer displays selected final shader weights after Control Map
sampling and height blending. Seam behavior with per-layer parallax/mip
selection, separately tiled mip gutters, and parallax behavior at tile borders
remain open.
Blender imports and preserves required Control Maps, exposes authoring
properties, and previews supported modes. Its render and sampler conformance
remains incomplete; unsupported axis-specific wrap settings fall back to
vertex weights with an import warning. The current Blender preview does not
implement POM or expose explicit mip-level selection.

The matrix distinguishes terrain-wide contracts from profile-specific
features. For example, `adm.nature.rock.v1` already defines object-space
triplanar mapping and Blender previews that profile. Terrain-wide triplanar
has separate authoring, export, validation, and preview limitations, as shown
in the table. The existence of a contract or validator does not imply that
every application can author, import, export, or render it.

Physical collider assignments remain independent of view-dependent shader
output. Any future Control Map-based authoring classification must consume raw,
camera-independent weights and bake stable collision assignments.

For the broader consumer and GPU texture limits, see the
[implementation support matrix](IMPLEMENTATION_SUPPORT_MATRIX.md). For
measured mission test results and open work, see the repository's `.ai`
mission records.
