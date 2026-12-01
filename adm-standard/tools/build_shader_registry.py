#!/usr/bin/env python3
import json
import pathlib
import sys

root = pathlib.Path(__file__).resolve().parents[2]
source_path = root / "adm-standard" / "materials" / "registry.json"
source = json.loads(source_path.read_text(encoding="utf-8"))
shaders = []
for profile in source["legacyShaderProfiles"]:
    entry = {
        "id": profile["id"],
        "version": profile["version"],
        "parameters": profile["parameters"],
        "contract": profile["contract"],
    }
    if "capability" in profile:
        entry["capability"] = profile["capability"]
    shaders.append(entry)
data = {"shaders": shaders}
path = root / "adm-standard" / "shaders" / "registry.json"
rendered = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
if "--check" in sys.argv:
    if not path.is_file() or path.read_text(encoding="utf-8") != rendered:
        raise SystemExit(f"Shader registry is stale; run {pathlib.Path(__file__).name}")
    print(f"PASS registry matches {len(data['shaders'])} shader profiles")
else:
    path.write_text(rendered, encoding="utf-8")
    print(f"Wrote {len(data['shaders'])} shader profiles to {path}")
