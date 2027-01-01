# Interoperability development plan

ADM is experimental. Do not equate a green product build, successful file validation,
or a diagnostic preview with full renderer/animation conformance.

## Evidence contract

- The ADM repository owns the canonical fixtures and numerical expectations.
  The CI job `interoperability-bundle` exports a reproducible ZIP, manifest, report
  schema and source revision. Consume an immutable ADM commit or the corresponding
  artifact, not an independently maintained copy.
- Consumers emit reports against the exact fixture manifest, including the
  implementation revision. Validate reports with
  `adm-standard/tools/verify_conformance_report.py`. Report incomplete numerical
  coverage explicitly; use `--require-all-expectations` only when implementing
  the complete numerical corpus. A pass for a subset is not certification.
- Distinguish format validity, supported capabilities, actual runtime rendering,
  export round-trip behavior and visual parity. A required unavailable feature
  must be diagnosed, not silently counted as implemented. Capture actual test
  outputs; never manufacture passing results from ground-truth labels.
- Reuse the canonical fixtures for cross-consumer tests; if a vertical workflow
  needs a new fixture, add a small authored reproducible source and independent
  expectations in ADM before updating downstream pins. Renderer images should
  use controlled scene/camera/light and numerical tolerances, not exact equality
  across different rendering algorithms.

## Implementation order

| Milestone | Acceptance |
|---|---|
| I1: transport + validation | Common ZIP with schema and hashes; independent Studio and reference SDK read the same corpus; Studio-generated models, animations and assembled terrain pass Python SDK checks. Godot and Raven report their own actual coverage and pin the same standard revision. |
| I2: static runtime | Identical canonical geometry, node transforms, UV, textures, base PBR, alpha and socket metadata. Each engine produces semantic reports and a controlled render; unsupported required data is explicit. |
| I3: authoring round-trip | Blender exports a small canonical authoring scene, Studio loads it, both preserve the specified fields; Godot/Raven load the same result. Compare values, not file serialization order. |
| I4: animated character | Independent humanoid, animation library, pose sampling, root motion, skinning, socket transforms and two-bone IK against numerical vectors. |
| I5: terrain + material systems | WorldTile exports multi-tile terrain; consumers verify seams, layers, physical-surface IDs and controlled shader output. Prioritize base PBR and 1/2/4-layer surfaces before specialty families. |
| I6: runtime resources + scale | Water, interactive surfaces, bounded streaming, texture codecs and resource budgets; measure on actual target backends and keep platform-specific gaps explicit. |

## Baseline (2027-01-01)

A local Studio run against the post-split fixture bytes validated 32/32 files
(12 valid, 17 invalid, 3 semantic-invalid) and 3/22 expectation files (32 CPU
math cases); 15 existing Studio export/assembly tests passed the independent
Python SDK. This evidence does not establish Blender round-trip or Godot/Raven
runtime parity. No new ABI or format feature is needed for I1.
