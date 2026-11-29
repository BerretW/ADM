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

## Test Blender validator interoperability

Run `npm run test:interop` to check generated humanoids, an OBJ vehicle
conversion, its animation, and the four reference-world tiles against the
Blender add-on's core validator. Python must be available as `python`, or set
`ADM_PYTHON` to the Python executable. This check does not test visual
appearance, import support, or every Studio asset.
