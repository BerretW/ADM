## 6. Scenes and node tree

`scenes`: non-empty array of `{ "name"?: string, "nodes": [u32...] }`; `scene`: required u32 index of default scene. `nodes` is an array of:

```
{ "name"?: string, "children"?: [u32...], "translation"?: vec3,
  "rotation"?: quat, "scale"?: vec3, "matrix"?: mat4,
  "mesh"?: u32, "skin"?: u32, "extras"?: object, "extensions"?: object }
```

A node is a transform and may refer to a mesh and skin. A node with morphable mesh MAY additionally contain `weights:[number...]` whose length equals the mesh target count; weights MUST be finite within [0,1]. If `skin` is set, `mesh` MUST also be set. All nodes MUST be reachable from exactly one scene root in the file; scene root sets MUST be disjoint in v1.0. Every node MUST have at most one parent. No cycles, duplicate child indices, or roots that also occur as children. A node MAY have children and a mesh simultaneously. A scene root MUST NOT have a parent. Node names are display labels, not identity: indices are authoritative. A writer SHOULD provide stable human-readable names.

The core node and skin schemas define joint transforms and skinning but do not define an editable
bone's display tail or roll. Files that require exact cross-tool bone display geometry use the
versioned `ADM_joint_display_v1` extension; its endpoints and frame MUST NOT alter core skinning or
animation semantics.

