<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/28083acc-a73b-40ae-95ce-9099a5f0e933

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Test renderer sampling

Run `npm run test:renderer` to check material shader sampling in headless
Chrome. To use another Chromium executable, set
`ADM_RENDERER_BROWSER` to its absolute path before running the command.

The test checks texture sampling and the material shader with UV0, UV1,
shared-world projection, a degenerate UV frame, and composition with a layer
normal map. It also checks Control Map weight vectors, fractional override
masks, and independent S/T wrapping using 8-bit texture samples. It does not
establish full renderer conformance. The viewport rejects models requiring
Control Maps until the complete extension is supported and verified.

## Test the WebGPU prototype

Run `npm run test:webgpu` to check native WebGPU node-material rendering,
the tint-palette, macro-color, detail-map, macro-normal and core BC5 normal
calculations,
their use on physically lit materials, sheen, anisotropy and fiber direction
with constant or texture-defined directions,
alpha-mode overrides, vertex color and alpha, double-sided core, detail, and macro normals,
dirt-strength, emission-factor, clearcoat-factor and UV-transform animations and their reset,
and rejection of a WebGL fallback.
The prototype rejects other material animation targets.
Clearcoat normal textures require UV set 0, non-BC5 encoding, and an
enabled source normal map; otherwise the prototype rejects the material.
See the [direction texture reference](docs/material-system-direction-reference.md)
for the prototype's non-normative decoding and precedence rules.
See the [UV transform reference](docs/material-system-uv-reference.md) for its
coordinate composition and tangent-frame behavior.
Core normal textures on UV set 1 must not use a flipped image.
The test uses headless Chrome with SwiftShader permitted and reports the
renderer adapter when the browser exposes it. Set
`ADM_RENDERER_BROWSER` to use another Chromium executable.

The render test skips when no WebGPU adapter is available. Set
`ADM_REQUIRE_WEBGPU=1` to make that condition fail instead. The Studio viewport
also offers **Vyzkoušet WebGPU** for materials that pass the same explicit
support checks. Unsupported materials, active material overrides, and the Edge
Wear & Dirt test harness are rejected with a visible error; the viewport stays
on WebGL. The preview uses direct lighting and omits PMREM, so it isn't visually
equivalent to WebGL. WebGPU is not connected to the arena, and this prototype
does not establish full material or visual conformance.

For the Studio-specific tint palette calculation and its fallback, see
[the tint palette reference](./docs/material-system-tint-palette-reference.md).

The WebGL preview supports parallax mapping only for Layered Surface materials.
Detail maps use [the Studio detail-map reference](./docs/material-system-detail-maps-reference.md).
UV transforms affect selected core texture slots; their animation runs in the
viewport and for the arena's primary clip, except on interactive surfaces. The
Studio applies scale, counterclockwise rotation about the UV origin, and offset
in that order. The
material inspector reports these limitations.

## Test Blender validator interoperability

Run `npm run test:interop` to check generated humanoids, an OBJ vehicle
conversion, its animation, and the four reference-world tiles against the
Blender add-on's core validator. Python must be available as `python`, or set
`ADM_PYTHON` to the Python executable. This check does not test visual
appearance, import support, or every Studio asset.
