# ADM 1.0 — Apparatus Drawable Model & Animation Standard

**Status:** ADM 1.0 – Development / Experimental. This text is normative for this development revision; it is not a stable public release.<br>
**Development policy adopted:** 2026-11-17
**Formats:** `.adm` (drawable model), `.adm_anim` (standalone animation library)
**Current file-format version:** 1.0 (`major=1, minor=0`) for both container magics
**Compatibility:** older ADM / ADS / `.ads_anim` and superseded development layouts are not automatically migrated
**Intended license:** specification CC0-1.0; reference implementations preferably MIT or Apache-2.0
**Conformance:** this specification defines exact requirements for ADM 1.0; it does not certify an implementation. Independent conformance testing and certification are separate activities described in §25 and §30.

> **Normative rule:** ADM describes reusable *model assets*, NOT game entities. It standardizes appearance, standardized shader bindings and shader-parameter animation, rest transforms, articulation, visual animation, morph shapes, attachment markers, LOD, geometric collision descriptors, and metadata. It does not define NPC AI, inventory, network replication, vehicle drivetrain, damage logic, scripts, character controllers, game physics, or audio playback. An application supplies these systems.
>
> **Development release:** ADM remains an open, implementation-independent standard. Breaking changes are allowed before a separate decision declares a stable public release. The Git history records earlier development text; historical development assets do not receive automatic migration or compatibility support.

