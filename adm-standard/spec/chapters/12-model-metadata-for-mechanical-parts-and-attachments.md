## 12. Model metadata for mechanical parts and attachments

Existing ADM `attachments` attach named coordinate frames to nodes (§23). Optional top-level `componentRoles` is an array of `{ "role": string,"node":u32,"profile":string }`, with unique role names within a profile; the data expresses **mechanical visual semantics**, not physics. Names SHOULD be qualified, e.g. `wheel.axle0.left`, `wheel.axle0.right`, `door.front.left`, `steering.wheel`, `seat.driver`, `muzzle`, `prop.socket.right_hand`. No role may imply engine-specific control code. A generic viewer MUST expose node transforms even if it doesn't interpret roles.

Normative role and pivot conventions for `vehicle.car.v1` and `weapon.firearm.v1` are defined in §29 and their incorporated profile annexes. `modelProfiles` is optional top-level array of `{ "id": string, "schemaVersion":u32, "metadata":object }` with unique `id` values; the two published profile annexes require schemaVersion=1. Other profile IDs require a separately published versioned contract. Unregistered `componentRoles` are descriptive annotations only. Profiles are not a requirement for generic ADM-CORE-1 assets.


