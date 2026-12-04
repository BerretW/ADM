# Studio surface-effect reference

This reference describes Studio's non-normative interpretation of the
material-system surface overlay, dirt, weathering, and authored edge-wear
features. The registry defines their inputs but does not prescribe these
equations.

Evaluate the following operations in order on the linear RGB base color `C`
and perceptual roughness `R`:

1. If an overlay color texture exists, set
   `C = mix(C, overlay.rgb, opacity * mask * overlay.a)`. Use `mask = 1`
   when no overlay mask texture exists. The color texture is sRGB; its alpha
   and the mask's red channel are linear.
2. Set `d = strength * mask` and `C = mix(C, dirtTint, d)`. Then set
   `R = mix(R, 0.92, d)`. Use `mask = 1` when no dirt mask exists.
3. Set `w = strength * mask` and `C = mix(C, weatherTint, w)`. Then set
   `R = mix(R, 0.92, w)`. Use `mask = 1` when no weathering mask exists.
4. For authored edge wear, set `e = strength * mask`,
   `C = mix(C, vec3(0.82), e)`, `R = mix(R, 0.25, e)`, and
   `metalness = mix(metalness, 0.9, e)`. If neither a mask texture nor a
   vertex binding exists, use `mask = 0`.

The mask textures are linear and contribute their red channels. Clamp each
weight to `[0, 1]`. Preserve the base surface alpha. Tint values are linear.
Each texture uses its own UV selection and sampler. These operations are
Studio's preview model, not an ADM-specified physical weathering model.

For an `EFFECT_MASK` vertex binding targeting dirt or weathering `strength`,
or overlay `opacity`, multiply that feature's mask by the clamped vertex
channel. An edge-wear `strength` binding multiplies the texture mask, or
provides the mask when no texture exists. If the selected color attribute is
missing, use zero for that channel. A feature without a vertex binding retains
its texture mask or its unmasked weight.

The WebGL preview and isolated WebGPU prototype implement these equations and
support UV sets 0 through 7 for these effects. Neither statement implies full
conformance for every material family, feature combination, or backend.
Edge wear uses the registered authored-mask fallback because the preview does
not provide a stable curvature input.
