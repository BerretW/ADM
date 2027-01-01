## 29. Native runtime profiles for vehicles, weapons, modular models and physical metadata

This section defines **asset descriptors**, not runtime game behavior. Every ordinary ADM-CORE-1 reader MUST parse or safely reject unsupported optional profile features; it need not implement vehicle dynamics, weapon firing, damage, inventory, networking or simulation.

### 29.1 Model components and semantic sockets

`modelComponents` optional list: `{ "id":string, "role":string, "node":u32, "socket"?:string }` with unique IDs matching `[a-z][a-z0-9_.]*`; `role` is a published profile role or qualified custom role. `node` resolves an existing node. If `socket` appears, it MUST match an attachment in §24. Two component records MUST NOT have the same `id`. This permits identifying detachable parts without prescribing how they detach. An assembly system SHOULD use attachments with explicit stable local transforms; per-entity attachment decisions are outside ADM. External model asset dependencies are not mandatory for core: engines MAY assemble separate `.adm` files via these semantic sockets. No external file URI is implied by a component record.

### 29.2 Vehicle model profile — normative; independent certification pending

`vehicle.car.v1` is **defined by incorporated normative annex `profiles/vehicle.car.v1.md`**, with its role list, +X wheel roll axes, +Y steering, hinge metadata, multiple consecutive axle records, socket alignment, role-preserving LODs and semantic animation. The annex defines `ADM-VEHICLE-CAR-1` and `VEH-001..006`. It describes visual and collision asset data only: vehicle dynamics, drivetrains, steering controller and damage logic are not part of ADM. **Profile design is now complete; independent certification fixtures remain pending.**

### 29.3 Weapon modularity — normative; independent certification pending

`weapon.firearm.v1` is **defined by incorporated normative annex `profiles/weapon.firearm.v1.md`**, with required receiver/muzzle roles, optional moving visual mechanisms, normalized attachment frames, exact versioned mount interfaces, visual animation and `weapon.attachment.v1` for modular accessories. The annex defines `ADM-WEAPON-FIREARM-1` and `WPN-001..006`. Ballistics, damage, firing mechanisms, inventory, aiming controllers and other gameplay systems are not represented. **Profile design is now complete; independent certification fixtures remain pending.**

### 29.4 Physical metadata and bone hitboxes

`physicalMaterials` optional: `{ "id": string, "friction": number, "restitution": number }` with unique IDs and coefficients in [0,1]. With required `ADM_physical_surfaces_v1`, a record MAY also have a registered `profile` (`adm.phys.wood.v1`, `adm.phys.metal.v1`, `adm.phys.stone.v1`, `adm.phys.ground.v1`, or `adm.phys.glass.v1`). These identities do not imply engine-specific reactions. With required `ADM_physical_surface_types_v1`, a record MAY also contain descriptive `type`, `subtype`, `tags`, and `description` fields as defined in the [physical surface type extension](../../extensions/ADM_physical_surface_types_v1.md) and its [machine-readable registry](../../../adm_core/physical_surface_registry.json). Unknown valid type IDs are preserved and fall back to `adm.physical.unknown.v1`; they do not change friction or restitution. Each collider from §22 MAY declare `physicalMaterial` (string ref); a mesh primitive MAY provide stable per-triangle IDs through `ADM_physical_surfaces_v1`. Physical classification MUST remain independent of visual materials and MUST NOT add gameplay behavior. These represent suggested static coefficients; runtime contact solver semantics are outside ADM. `hitboxes` optional: `{ "id": string, "collider":u32, "boneNode"?:u32, "role"?:string }` with unique IDs and valid references; the hitbox attaches to its collider's transform, `boneNode` when present MUST be the collider's node or ancestor. The `role` is semantic only (e.g. `head`, `torso`), not damage calculation. These fields never trigger gameplay or physical simulation.

### 29.5 Production readiness gates

For a high-speed racing-game model pipeline: chunk streaming, independently readable LODs, standalone portable PBR materials, mechanical sockets, physical collision descriptors and robust invalid-file handling MUST be tested. For a detailed extraction-shooter model pipeline: attachment round-trips, morph/skin fidelity, shared animation library retargeting, weapon modularity fixtures, low-latency material fallback and asset caching MUST be tested. Profile certification requires `VEH-001..006` or `WPN-001..006` test success; ordinary `ADM-CORE-1` asset support does not require either mechanical profile.

