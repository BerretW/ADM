# Studio reference: material-system detail maps

This reference defines the ADM Studio WebGL interpretation of
`adm.feature.detail_maps@1.0.0` for renderer development and tests. The
material-system registry does not define the composition equations. This
document is not a normative ADM requirement.

Each detail texture uses its own declared UV set and sampler. Apply the
material-system UV transform before multiplying its coordinates componentwise by
the detail feature's `scale`. Sample albedo in sRGB and
convert it to linear RGB; sample normal and roughness in linear space. Let `f`
be the clamped feature strength:

- Albedo: multiply the composed surface RGB by `mix(1, detailRGB, f)`. Leave
  surface alpha unchanged.
- Roughness: multiply the composed physical roughness by
  `mix(1, detailRed, f)`, with a lower bound of `0.0525` for the renderer's
  physical lighting model.
- Normal: decode the texture to tangent-space `[-1, 1]`, blend it with the
  flat tangent normal by `f`, normalize it, and combine it with the composed
  normal using reoriented normal mapping. Construct the tangent frame from
  derivatives of the selected detail UV and the unperturbed geometric normal.
  For BC5 textures, reconstruct the positive Z component from X and Y.

A missing texture, hidden textures, or zero strength contributes nothing for
that map. A degenerate detail UV frame leaves the composed normal unchanged.
The WebGL preview uses this reference. Isolated WebGPU node tests exercise the
same equations, but those nodes aren't integrated into Studio's views.
Repeated feature instances and resource limits remain subject to the Studio
capability report.
