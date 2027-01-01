### 8.5 Example material with named shader and fallback

```json
{
  "name":"muddy_panel", "animationId":"body_paint",
  "shader":{"id":"adm.pbr.layered","version":"1.0.0"},
  "shaderParameters":{"layer_factor":0.2},
  "baseColorFactor":[0.4,0.05,0.03,1.0],
  "metallicFactor":0.5, "roughnessFactor":0.45,
  "extensions":{"ADM_material_layers_v1":{
    "base":{"baseColorFactor":[0.4,0.05,0.03,1],"metallicFactor":0.5,"roughnessFactor":0.45,"emissiveFactor":[0,0,0]},
    "overlay":{"baseColorFactor":[0.14,0.1,0.06,1],"metallicFactor":0,"roughnessFactor":0.95,"emissiveFactor":[0,0,0]}
  }}
}
```

The example is a **material fragment**, not a complete `.adm` manifest. A containing file MUST list the extension under `extensionsUsed`; it MUST list it under `extensionsRequired` only if exact layered rendering is essential. The top-level PBR values remain the intended fallback.

