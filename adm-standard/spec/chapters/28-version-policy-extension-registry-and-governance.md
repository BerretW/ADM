## 28. Version policy, extension registry, and governance

ADM 1.0 is the current development edition, not a promise of stable compatibility. Normative
requirements apply to conforming implementations of the current revision. An incompatible change
is allowed when technically justified, recorded in the changelog, and accompanied by updates to
affected validators, fixtures, and tests. Historical development assets do not receive automatic
migration or compatibility support.

Use the following independent version identifiers:

| Version identifier | Source | When to change it |
|---|---|---|
| ADM edition | This specification, currently `ADM 1.0 – Development / Experimental` | Change when the project adopts a separately identified edition or stable release. |
| ADM file-format version | The binary header, currently `1.0` | Change when an incompatible change affects core bytes or semantics that the header must distinguish. Readers reject unsupported values and do not migrate earlier layouts. |
| Extension version | The extension's own contract and data | Change independently when that extension's interface or meaning changes; an extension does not change the core file version. |
| Shader contract version | The exact `(shader.id, shader.version)` pair | Use SemVer independently to identify compatibility-relevant contract changes; shader versions do not change the ADM file-format version. |
| Blender add-on version | `adm_blender/blender_manifest.toml` | Change for add-on releases only; it does not identify an ADM format or shader revision. |

The skeleton-profile registry's `registryVersion` identifies that registry document's schema, and
each profile has its own version. Neither value is the ADM edition or file-format version. The
shader registry has no separate registry version because its entries already carry exact contract
versions and its structure is checked against the reference implementation.

Do not increment any version for a cosmetic edit. Use a version change when it communicates a
real compatibility boundary. Do not retain obsolete parsers or compatibility layers solely for
historical development data. If a reader recognizes an unsupported file-format, extension or shader
version, it MUST reject that required feature with an explanatory diagnostic or use only the
normative fallback explicitly allowed for that feature; it MUST NOT silently reinterpret the data.
Unknown required extensions MUST be rejected; an unknown optional extension may be ignored only
when doing so preserves core meaning. `extensionsRequired` MUST be a subset of `extensionsUsed`,
and extension IDs and contracts MUST be versioned in their own specifications. Custom skeleton
profile IDs MUST be versioned and published with validation rules and example rigs before being
advertised as interoperable.

Suggested repository layout:

```text
spec/
  ADM-1.0-SPEC.md           # this normative master document
  schemas/                 # JSON Schema for both manifest kinds
  profiles/                # pinned normative ADM 1.0 profiles and annexes
  proposals/               # non-normative profile proposals outside ADM 1.0
  registry/                # namespace/extension ID registry and shader profiles
  extensions/              # separately versioned normative extension contracts
  fixtures/valid/          # byte-perfect samples and expected evaluator output
  fixtures/invalid/        # validation failures with codes
  reference/               # engine-independent reader and animation evaluator
  CHANGELOG.md
```

Recommended source citation references:

- glTF 2.0: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
- VRM 1.0 humanoid roles: https://github.com/vrm-c/vrm-specification/blob/master/specification/VRMC_vrm-1.0/humanoid.md
- VRM Animation 1.0: https://github.com/vrm-c/vrm-specification/blob/master/specification/VRMC_vrm_animation-1.0/README.md
- Apple ARKit named coefficients: https://developer.apple.com/documentation/arkit/arfaceanchor/blendshapelocation/

**Development status:** this text is normative for the current ADM 1.0 development revision and may change incompatibly under §28. The independent conformance corpus, validator, numerical evaluator and interoperability certification described in §25 are separate implementation and certification deliverables; none is implied by this specification.

`ADM_joint_display_v1` is a separately versioned optional extension under this policy. Its
node-local display data is required only by files that declare it in `extensionsRequired`; it does
not revise core fields. `ADM_material_height_v1` defines optional surface-height sampling and
parallax without changing geometry; its material contract and fallback are specified in
[`extensions/ADM_material_height_v1.md`](../../extensions/ADM_material_height_v1.md).



