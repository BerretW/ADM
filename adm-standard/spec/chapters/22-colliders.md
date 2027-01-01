## 22. Colliders

`colliders`: array of descriptions with exactly one of the following shapes, each attached to a node:

```
{ "name"?: string, "node": u32, "shape": "BOX", "size": [x,y,z], "trigger"?: bool }
{ "name"?: string, "node": u32, "shape": "SPHERE", "radius": number, "trigger"?: bool }
{ "name"?: string, "node": u32, "shape": "CAPSULE", "radius": number, "height": number, "trigger"?: bool }
{ "name"?: string, "node": u32, "shape": "MESH", "mesh": u32, "trigger"?: bool }
```

All collider shapes are centered at their node local origin, oriented with node local axes and follow its world transform. BOX size is full side lengths with all components `>0`; SPHERE radius `>0`; CAPSULE is Y-aligned, total height including caps MUST be `>= 2*radius`. MESH references a mesh whose primitives are triangle lists and defines a triangle-soup collision surface in mesh-local coordinates; node transform locates the collider. `trigger` defaults false and denotes semantic overlap-only behavior, **not** an engine-defined event contract. Colliders MUST NOT imply mass, friction, restitution, rigid bodies, continuous collision detection, convex decomposition, or navigation semantics. Runtimes MUST expose shape descriptors faithfully; collision simulation behavior is implementation-specific and outside ADM-CORE.

