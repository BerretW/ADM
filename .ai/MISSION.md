# MISSION: ADM Material System Redesign

## 1. Primary objective
Completely redesign the ADM material and shader architecture into a modular, implementation-independent, production-oriented material system.

The current Core 20 shader profiles contain substantial functional overlap. Many profiles are effectively variations of a shared PBR shader with minor parameter changes.

Replace this architecture with a smaller set of genuinely distinct shader families, reusable material feature modules, and data-driven material presets.

The goal is not to increase the number of shaders. The goal is to increase their actual capabilities, flexibility, visual quality, maintainability, and runtime efficiency.

## 2. Breaking changes are explicitly authorized
ADM is currently an experimental standard without external production users.

Backward compatibility is NOT required.

You are explicitly authorized to:

- Remove obsolete shader profiles.
- Replace existing shader identifiers.
- Redesign material schemas.
- Change shader parameter definitions.
- Redesign vertex color contracts.
- Replace incompatible material extensions.
- Remove redundant implementation paths.
- Regenerate reference assets and fixtures.
- Update the specification directly.
- Replace historical material architecture where necessary.
Do not create unnecessary compatibility layers, legacy readers, migration tools, or duplicate implementations.

However, preserve existing useful functionality. Removing backward compatibility does not authorize removing working features.

All destructive changes must be documented in the persistent mission records.

## 3. Mandatory initial audit
Before implementing changes, inspect the actual source code of:

- `adm-standard`
- `adm_blender`
- `adm-studio`
- `appartus_world_tile`
- Shader registries and contracts
- Material validators
- Python reference mathematics
- Shader parameter animation
- Existing ADM reference assets
- Rendering and interoperability tests
Identify:

- Duplicate shader implementations.
- Identical mathematical operations.
- Parameters that are ignored by renderers.
- Features restricted to specific profiles without technical justification.
- Unnecessary shader-specific extensions.
- Inconsistent vertex color semantics.
- Missing renderer implementations.
- Incorrect or misleading material capabilities.
- Existing functionality that must survive the redesign.
Inspect implementation code, not just documentation.

Create a complete feature preservation matrix before removing any existing profile.

## 4. Target architecture
Separate the material system into three independent architectural levels:

1. Shader families
2. Reusable material feature modules
3. Authoring presets
A material preset must not be treated as a separate rendering technology.

Material behavior must be described through versioned, machine-readable ADM data.

### 4.1 Shader families
Use the following seven families as the initial architectural target.

#### A. Standard PBR
General-purpose physically based rendering for opaque and alpha-enabled surfaces.

Support:

- Metallic-roughness workflow.
- Base color.
- Normal mapping.
- Ambient occlusion.
- Emission.
- Alpha masking.
- Alpha blending.
- Clearcoat.
- Detail maps.
- Surface overlays.
- Dirt and edge wear.
- Vertex-controlled material effects.
This family should cover most ordinary static and dynamic game assets.

#### B. Layered Surface
General-purpose multilayer material composition.

This must replace the artificial architectural separation between ordinary layered materials, two-layer materials, and terrain materials.

Support:

- Configurable layer counts within documented implementation limits.
- Vertex-based blending.
- Texture-based Control Maps.
- Height-based blending.
- Per-layer material properties.
- Per-layer UV configuration.
- Per-layer normal strength.
- Per-layer blend softness.
- Stable material layer identifiers.
- Per-layer parallax.
- Physical surface metadata.
- Shared-world coordinates.
- Terrain-specific optimizations.
Support at least 1, 2, and 4 active layers through the same architecture.

Evaluate support for higher layer counts, including 8 layers, with explicit resource budgets and optimized runtime variants.

Do not blindly evaluate every layer in every shader invocation.

#### C. Transmission
Physically motivated transparent and transmissive surfaces.

Support:

- Fresnel response.
- Index of refraction.
- Transmission.
- Rough transmission.
- Thickness.
- Absorption and attenuation.
- Surface tint.
- Refraction.
- Surface contamination and dirt.
- Normal and detail normal maps.
Clearly distinguish thin-surface transmission from volumetric transmission.

#### D. Organic
Materials requiring subsurface or thin-surface light transport.

Support:

- Subsurface scattering.
- Subsurface color.
- Thickness maps.
- Configurable scattering strength.
- Thin-surface transmission.
- Backlighting.
- Detail normal maps.
- Configurable organic surface roughness.
Provide suitable presets for skin, foliage, feathers, and other organic surfaces.

#### E. Fiber
Directional and anisotropic surface rendering.

Support:

- Anisotropic reflection.
- Fiber direction.
- Fiber roughness.
- Fiber tint.
- Directional texture data.
- Sheen.
- Detail normal maps.
Evaluate additional versioned capabilities for shell fur and geometric fiber rendering.

Do not claim actual fur rendering when only surface anisotropy is implemented.

#### F. Water
A dedicated water rendering family.

Support:

- Animated surface normals.
- Multiple wave scales.
- Fresnel reflection.
- Refraction.
- Depth-dependent color.
- Light absorption.
- Configurable water clarity.
- Foam masks.
- Shoreline foam.
- Flow direction.
- Flow maps.
- Surface roughness.
- Optional bounded geometric wave displacement.
Separate asset-defined material properties from runtime scene inputs such as scene depth, reflection buffers, and time.

Clearly specify fallback behavior when runtime resources are unavailable.

Water must not remain a renamed glass shader with animated UV coordinates.

#### G. Interactive Surface
A dedicated material family for externally supplied dynamic surface content.

Support:

- Runtime texture inputs.
- Static fallback textures.
- Brightness and emission.
- Lit and unlit modes.
- Stable display identifiers.
- UV mapping.
- Display enable/disable state.
- Optional surface effects.
- Existing ADM interactive surface contracts.
The ADM format must describe the surface and its capabilities, not application-specific gameplay or UI behavior.

## 5. Reusable material feature modules
Move reusable rendering features into shared, composable modules.

At minimum, redesign and generalize the following features:

- Detail albedo maps.
- Detail normal maps.
- Detail roughness maps.
- Macro Color.
- Macro Normal.
- Triplanar projection.
- UV transformations.
- Anti-tiling.
- Stochastic texture sampling.
- Height-based material blending.
- Parallax mapping.
- Parallax Occlusion Mapping.
- Parallax self-shadowing.
- True material displacement.
- Material Distance LOD.
- Clearcoat.
- Anisotropy.
- Sheen.
- Emission.
- Alpha modes.
- Dirt accumulation.
- Procedural edge wear.
- Surface weathering.
- Surface overlays.
- Tint palettes.
- Vertex masks.
- Physical surface classification.
A feature must not be restricted to a particular shader family unless there is a documented technical reason.

For example:

- Triplanar projection must be usable on concrete, rock, buildings, and ordinary PBR materials.
- Dirt must be usable on vehicles, buildings, characters, and equipment.
- Detail maps must not be exclusive to terrain.
- Clearcoat must not be exclusive to vehicle paint.
- Parallax and displacement must not be exclusive to terrain.
- Weathering must not be exclusive to roofs.
Modules must have explicit dependencies, compatibility rules, evaluation order, resource requirements, and neutral default values.

Do not introduce arbitrary executable shader code into ADM assets.

## 6. Material evaluation pipeline
Define a deterministic, normative material evaluation pipeline.

At minimum, establish the correct ordering of:

1. Material and shader family resolution.
2. Required capability validation.
3. Runtime material parameter resolution.
4. Vertex attribute interpretation.
5. Layer weight evaluation.
6. Coordinate generation and projection.
7. Texture sampling.
8. Height blending.
9. Parallax and POM evaluation.
10. Detail and macro material composition.
11. Surface overlays, dirt, and wear.
12. Normal reconstruction and composition.
13. Final surface property evaluation.
14. Family-specific lighting response.
15. Emission and transparency composition.
This ordering is an architectural starting point, not an instruction to preserve incorrect mathematical ordering.

Inspect existing contracts and establish the technically correct order and dependencies, including operations requiring multiple sampling stages.

Define behavior for unsupported combinations.

Do not silently ignore required effects.

## 7. Data-driven material presets
Preserve the user-friendly material selection workflow, but replace redundant shader profiles with authoring presets where appropriate.

Provide at least the following presets:

- Standard.
- Cutout.
- Emissive.
- Decal.
- Glass.
- Water.
- Foliage.
- Vehicle Paint.
- Skin.
- Fur.
- Fabric.
- Feather.
- Scales.
- Concrete.
- Brick.
- Roof.
- Bark.
- Rock.
- Terrain.
- Two Layer.
- Interactive Display.
Presets must configure shader families, feature modules, texture slots, parameter defaults, and authoring controls.

Presets must be defined through machine-readable data rather than hardcoded renderer branches.

Users must be able to create custom presets without modifying renderer source code.

A preset may configure multiple features, but its name must not determine rendering behavior.

The exported ADM material must contain all resolved rendering requirements independently of the preset name.

## 8. Specialized material improvements
Do not merely reorganize existing functionality.

Implement meaningful improvements to the specialized materials.

### Vehicle Paint

- Multilayer paint response.
- Clearcoat.
- Configurable metallic flakes.
- Flake scale and intensity.
- Directional reflection.
- Dirt and edge wear compatibility.

### Glass

- Meaningful transmission and refraction.
- Thickness-dependent absorption.
- Roughness-dependent appearance.
- Surface contamination.
- Thin and solid glass modes.

### Water

- Visually distinct water behavior.
- Animated waves and normal maps.
- Depth response.
- Foam and flow.
- Refraction and reflection.
- Clearly defined runtime dependencies.

### Skin

- Thickness-aware subsurface response.
- Detail normal mapping.
- Adjustable scattering.
- Independent surface roughness.

### Foliage

- Thin-surface light transmission.
- Backlighting.
- Alpha masking.
- Optional vertex-driven wind deformation capability.
Keep geometry deformation separate from the material lighting model.

### Fabric and Fur

- Meaningful anisotropic response.
- Directional fibers.
- Sheen.
- Distinct fiber roughness behavior.
- Explicit distinction between surface-only and geometric fur.

### Decals

- Selective material channel modification.
- Color, roughness, metallic, and normal overlays.
- Configurable opacity.
- Mesh-based decal support.
- Evaluate projected decal capability separately.
Projected decals must declare their runtime requirements.

## 9. Vertex color redesign
Audit the existing COLOR_0 and COLOR_1 contracts.

Preserve their useful capabilities, but remove unnecessary dependence on historical shader names.

Design a versioned, explicit vertex attribute binding system.

The material must define which vertex attribute and channel controls each feature.

Possible applications include:

- Layer weights.
- Tint.
- Dirt permission.
- Wear permission.
- Wetness.
- Emission modulation.
- Wind deformation weights.
- Surface overlays.
Avoid assigning unrelated meanings to the same channel without an explicit material binding.

Specify:

- Channel defaults.
- Missing attribute behavior.
- Interpolation.
- Normalization.
- Multiple consumers of the same channel.
- Authoring and validation rules.
- Conflicting bindings.
Preserve per-instance dirt and edge-wear capabilities.

Do not confuse vertex permission masks with final runtime effect intensity.

Update Blender vertex painting tools to expose meaningful feature names derived from the active material configuration.

## 10. Animation and runtime parameters
Preserve and generalize ADM shader parameter animation.

Material modules and shader families must expose typed, animatable parameters.

Support:

- Scalar parameters.
- Vector parameters.
- Color parameters.
- Boolean or explicitly discrete parameters.
- UV animation.
- Emission animation.
- Material effect intensity animation.
Define stable parameter addressing that does not depend on a preset name.

Separate:

- Authored material values.
- Animation-driven values.
- Per-instance overrides.
- Global runtime inputs.
- Renderer-local quality settings.
Specify precedence and validation rules.

## 11. Physical surface independence
Preserve the existing Physical Surface System.

Visual material changes must not implicitly change:

- Collision geometry.
- Physical material assignments.
- Friction.
- Restitution.
- Physical surface IDs.
- Per-triangle collision classification.
A material may expose optional descriptive physical metadata, but gameplay behavior remains the responsibility of the consuming engine.

Maintain independent collision meshes and physical boundary refinement in World Tile.

## 12. Runtime architecture and PS5 considerations
ADM must remain renderer-independent.

However, Echo3D and Vulkan on PS5 are important target consumers.

Design the material architecture with practical real-time rendering constraints.

Support:

- Feature-based shader variant generation.
- Stable material feature signatures.
- Efficient pipeline caching.
- Bounded shader permutation counts.
- Texture and sampler budgeting.
- GPU-compatible texture formats.
- Material batching.
- GPU instancing.
- Per-instance material parameters.
- Material quality tiers.
- Distance-based feature reduction.
- Efficient layer selection.
Avoid a single enormous runtime shader that evaluates every possible feature.

Avoid uncontrolled shader permutation explosion.

Document a recommended Vulkan implementation strategy and provide machine-readable material feature requirements.

Do not make ADM dependent on Echo3D, Vulkan, or PS5.

If Echo3D integration is outside the current repository scope, provide an explicit consumer integration specification instead of modifying unrelated repositories.

## 13. Blender implementation
Update the Blender extension to use the redesigned material system.

Requirements:

- Data-driven material editor.
- Shader family selection.
- Feature module configuration.
- Preset selection and creation.
- Dynamic texture slot generation.
- Feature-specific parameters.
- Vertex attribute painting.
- Material feature validation.
- Import and export.
- Save/reload support.
- Animation support.
- Clear unsupported-feature diagnostics.
Generate Blender node graphs from material configuration.

Reuse shared graph-building functions for shared material modules.

Do not duplicate complete shader graphs for each preset.

Use Cycles and appropriate Blender preview capabilities for verification.

When Blender cannot reproduce a runtime effect exactly, report the limitation explicitly.

Do not claim visual conformance from successful node creation alone.

## 14. ADM Studio implementation
Update ADM Studio to support the redesigned architecture.

Requirements:

- Independent material parser.
- Independent validation.
- Shader family and feature resolution.
- Dynamic material editing.
- Preset management.
- Feature-based rendering.
- Material diagnostics.
- Texture preview.
- Vertex mask preview.
- Runtime parameter preview.
- Material animation preview.
Remove obsolete hardcoded shader profile branches.

Reuse shader modules and compile optimized feature combinations.

Keep Studio validation capability separate from actual rendering capability.

Unsupported required features must produce clear diagnostics.

## 15. World Tile implementation
Preserve and integrate all existing terrain functionality.

Pay particular attention to:

- Control Maps.
- Stable global surface IDs.
- Layer palettes.
- Height blending.
- Macro Color.
- Macro Normal.
- Detail Maps.
- Triplanar projection.
- Stochastic sampling.
- Anti-tiling.
- POM.
- Material displacement.
- Physical colliders.
- Terrain LOD.
- Tile continuity.
- Shared-world coordinates.
- Floating-origin compatibility.
- Existing export performance and resource limits.
World Tile must use the shared layered material architecture rather than maintain an incompatible terrain-only material system.

Do not regress existing terrain rendering quality or export capabilities.

## 16. Mandatory Shader Differentiation Tests
Introduce a dedicated material differentiation and parameter sensitivity test suite.

This is a mandatory acceptance requirement.

For every shader family and feature module:

1. Render an identical reference model using identical base textures.
2. Use controlled lighting and camera conditions.
3. Render a neutral baseline.
4. Enable the feature.
5. Change one parameter at a time.
6. Measure the resulting pixel differences.
7. Verify that the effect changes the expected material property.
8. Verify neutral values reproduce the baseline within a defined tolerance.
9. Test missing textures and boundary values.
10. Test supported feature combinations.
Detect:

- Dead parameters.
- Ignored textures.
- Ignored vertex channels.
- Duplicate rendering behavior.
- Incorrect feature evaluation order.
- Unexpected interactions.
- Non-neutral disabled features.
- Renderer inconsistencies.
A successful parse, export, node creation, or shader compilation is insufficient evidence of visual correctness.

Use numerical assertions wherever possible.

## 17. Material laboratory
Create a comprehensive interactive ADM Material Laboratory.

The laboratory must be available in Blender and ADM Studio.

Use deterministic reference models and textures.

Include:

- Material spheres.
- Flat planes.
- Curved surfaces.
- Sharp edges.
- Concave surfaces.
- Layered terrain.
- Transparent objects.
- Water surfaces.
- Character skin.
- Fabric and fiber surfaces.
- Vehicle paint.
- Animated emissive materials.
- Interactive display surfaces.
Provide controls for:

- Lighting direction and intensity.
- Camera angle.
- Material parameters.
- Feature enable/disable.
- Vertex color visualization.
- Individual texture channels.
- Runtime parameters.
- Animation time.
- Quality tiers.
- Debug rendering modes.
Allow direct side-by-side comparison between the baseline PBR material and the active feature configuration.

Generate clearly labelled screenshots, reference renders, and ADM assets.

The laboratory must expose actual rendering differences, not rely on different textures to make materials appear distinct.

## 18. Cross-implementation conformance
Create shared deterministic fixtures and expected results for every supported feature.

Verify applicable behavior across:

- Python reference mathematics.
- Blender.
- ADM Studio.
- World Tile.
Compare:

- Texture coordinate calculations.
- Layer weights.
- Material properties.
- Normal transformations.
- Texture sampling.
- Vertex mask evaluation.
- Feature parameters.
- Rendered outputs where practical.
Do not require pixel-identical outputs from different lighting implementations unless the contract explicitly guarantees identical results.

Instead, define meaningful numerical tolerances and isolated feature-level comparisons.

Maintain a machine-readable compatibility matrix distinguishing:

- Specified.
- Validated.
- Reference mathematics implemented.
- Authoring implemented.
- Rendering implemented.
- Rendering verified.
- Cross-implementation verified.
- Unsupported.

## 19. Specification and repository cleanup
Update all affected normative documentation.

Remove obsolete shader contracts and redundant architecture.

Regenerate:

- Material schema.
- Shader family registry.
- Feature module registry.
- Preset registry.
- Parameter definitions.
- Capability registry.
- Validation fixtures.
- Reference assets.
- Material documentation.
- Consumer integration documentation.
Ensure that generated registries are derived from authoritative definitions.

Do not maintain multiple independent sources of truth.

Remove obsolete code paths after their functionality has been replaced and verified.

## 20. Persistent autonomous mission management
Before implementation, archive the current `.ai` mission records and establish a new persistent mission.

Maintain:

- `.ai/MISSION.md`
- `.ai/STATE.md`
- `.ai/TASKS.md`
- `.ai/DECISIONS.md`
- `.ai/TESTS.md`
- `.ai/IMPLEMENTATION_LOG.md`
- `.ai/NEXT.md`
- `.ai/FEATURE_MATRIX.md`
- `.ai/RENDER_EVIDENCE.md`
Record:

- Current milestone.
- Completed implementation.
- Verified capabilities.
- Failed tests.
- Open issues.
- Architectural decisions.
- Removed functionality and its replacement.
- Rendering evidence.
- Exact next implementation task.
An interrupted execution must be able to resume without repeating completed work.

Do not mark tasks complete solely because code exists.

## 21. Implementation milestones

### M0 – Baseline

- Audit the current architecture.
- Record existing capabilities.
- Fix existing CI failures.
- Establish reproducible baseline tests.
- Archive previous mission records.

### M1 – Architecture

- Define shader families.
- Define composable feature modules.
- Define material schema and evaluation pipeline.
- Define compatibility and resource rules.

### M2 – Core implementation

- Implement parsing and validation.
- Implement registries.
- Implement reference mathematics.
- Implement feature resolution.
- Implement parameter addressing.

### M3 – Standard and layered materials

- Implement Standard PBR.
- Implement Layered Surface.
- Generalize reusable terrain and surface features.
- Preserve physical surface independence.

### M4 – Specialized families

- Implement Transmission.
- Implement Organic.
- Implement Fiber.
- Implement Water.
- Implement Interactive Surface.

### M5 – Presets and authoring

- Implement data-driven presets.
- Implement dynamic material controls.
- Implement vertex attribute bindings.
- Implement material animation and runtime overrides.

### M6 – Blender

- Replace obsolete material implementation.
- Verify authoring, import/export, rendering, animation, and save/reload.

### M7 – ADM Studio

- Implement independent material resolution.
- Implement feature-based rendering.
- Verify rendering and authoring.

### M8 – World Tile

- Integrate the shared architecture.
- Run all terrain regressions.
- Verify tile continuity, LOD, physical surfaces, and export budgets.

### M9 – Material Laboratory

- Implement interactive material inspection.
- Generate deterministic test assets.
- Implement feature differentiation tests.

### M10 – Conformance and optimization

- Cross-implementation tests.
- GPU resource budgeting.
- Shader variant strategy.
- Performance measurements.
- Consumer integration documentation.

### M11 – Final cleanup

- Remove obsolete shader architecture.
- Regenerate reference assets.
- Update normative documentation.
- Verify package builds and installation.
- Ensure all supported CI configurations pass.

## 22. Definition of done
The mission is complete only when:

- The old redundant shader architecture has been replaced.
- Material presets are data-driven.
- Shader families represent meaningful rendering differences.
- Reusable features can be combined across compatible families.
- Existing useful terrain and material capabilities are preserved.
- Blender, Studio, and World Tile use the redesigned architecture.
- Every advertised feature has meaningful verification evidence.
- Required unsupported capabilities are explicitly reported.
- No dead parameters remain in advertised supported features.
- Material Laboratory demonstrates actual visual differentiation.
- All supported CI configurations pass.
- Reference assets and documentation match the current implementation.
- A practical Echo3D/Vulkan consumer integration specification exists.

## 23. Autonomous execution instructions
Execute the complete mission, not just its planning phase.

Work through milestones in dependency order.

Make reasonable architectural decisions independently and document them.

Do not stop after creating documentation, schemas, stubs, interfaces, or preliminary implementations.

Do not ask for routine implementation approval.

Run targeted tests after each significant change and broader regression suites at milestone boundaries.

Use actual rendered evidence for visual features.

If a feature cannot be fully implemented with an existing rendering backend, document the technical limitation, implement correct validation and fallback behavior, and continue with other tasks.

Do not fake test results or claim unsupported capabilities.

Prefer correct, maintainable implementations over rapid feature-count growth.

The objective is a coherent, modular, visually meaningful, independently implementable ADM material standard.

Begin with M0 immediately, then continue autonomously through the entire mission.