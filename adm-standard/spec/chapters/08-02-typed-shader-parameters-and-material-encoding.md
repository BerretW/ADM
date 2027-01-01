### 8.2 Typed shader parameters and material encoding

A shader definition's `parameters` array contains unique entries:

```json
{"name":"dirt_amount", "type":"F32", "default":0.0,
 "minimum":0.0, "maximum":1.0, "animatable":true,
 "description":"Linear dirt coverage fraction"}
```

Parameter name syntax `[a-z][a-z0-9_]*` (1..64 characters). Permitted types: `F32` (finite JSON number), `VEC2` (2 finite JSON numbers), `VEC3` (3), `VEC4` (4), `BOOL` (JSON true/false), `TEXTURE` (`textureRef` as defined in §8), and `ENUM` (a case-sensitive string in the definition's non-empty, unique `values` array). Only `F32`, `VEC2`, `VEC3`, `VEC4` can be animatable; `ENUM`, `BOOL` and `TEXTURE` cannot. `minimum` and `maximum` are optional **only** for numeric types, either a scalar for F32 or same-length vector for VECn. Bounds MUST be finite and componentwise `minimum <= maximum`; all parameter defaults and material values MUST lie within the declared bounds. If bounds are omitted the value is any finite value of the matching numeric type. `description` is mandatory non-whitespace UTF-8 text (at most 2048 Unicode code points). `animatable` defaults to false. `default` is required for all parameters; for `TEXTURE` it is either `null` (no texture) or valid textureRef. `shaderParameters` is a JSON object from parameter name to value. A material `extensions` object, when present, is an ordinary JSON object keyed only by registered extension IDs that are listed in the file-level `extensionsUsed`; unknown extension data is validated and ignored only according to §4. A material without any layer or custom extension MAY omit `extensions`. A material MAY omit any parameter, in which case the declared default is used. Unknown names, wrong types, nonfinite components and out-of-range values MUST be rejected. Duplicate parameter names in a definition are invalid. A reader MUST validate the parameter object even if it will render fallback.

Core PBR fallback fields (`baseColorFactor`, `metallicFactor`, etc. in §8) are **independent** of custom shader parameters. They MUST NOT be silently overridden by similarly named custom keys, nor are they inherently animated when a custom shader parameter changes. For intentional fallback animation, an animation channel MAY explicitly target a PBR fallback field using `target.kind="pbrParameter"` (§15 and §18.1). This makes cross-viewer behavior predictable.

