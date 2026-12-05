# ADM Studio distance LOD preview

This reference describes the ADM Studio WebGL and WebGPU previews for
`adm.feature.material_distance_lod`. It currently supports Standard PBR
materials that also declare `adm.feature.detail_maps`. It fades the strength
of those detail maps; it does not crossfade arbitrary feature sets or change
geometric LOD. The separate `ADM_material_distance_lod_v1` extension uses
preferred-feature bands and is not implemented by this preview.

The feature uses `near_distance_m`, `far_distance_m`, and
`transition_width_m`. The preview measures Euclidean distance in meters from
the shaded point to the active camera. Detail quality remains `1` through the
near range. When the transition width is positive, the preview fades detail
quality from `1` to `0` over the final transition width before the far
boundary, using smoothstep:

```text
start = max(near_distance_m, far_distance_m - transition_width_m)
t = clamp((distance - start) / (far_distance_m - start), 0, 1)
quality = 1 - t * t * (3 - 2 * t)
```

When `transition_width_m` is zero, detail quality stays at `1` until
`far_distance_m`, then changes to `0`. The feature requires
`far_distance_m > near_distance_m`. A transition wider than the distance
range is limited to that range.

The renderer multiplies detail albedo, normal, and roughness strength by the
resulting quality. It leaves base material values and geometry unchanged.
Optional instances are omitted with the registered neutral fallback when the
material is not Standard PBR or has no detail-map feature.
Both renderer previews are reported as `PREVIEW_APPROXIMATION` because they
fade detail maps only; they do not select and blend complete preferred-feature
sets. The WebGPU preview applies the same quality factor to detail albedo,
normal, and roughness maps on Standard PBR materials.

The independent vectors are in
[`material_system_distance_lod_v1.json`](../../adm-standard/fixtures/expectations/material_system_distance_lod_v1.json).
`materialMath.test.ts` checks the CPU reference, and `renderer.test.ts` checks
the rendered detail fade for Standard PBR and Layered Surface.
