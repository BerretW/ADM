"""ADM data model stored on Blender datablocks (objects, bones, armatures, materials, scene)."""

from contextlib import ExitStack
import json
from uuid import uuid4

import bpy
from bpy.props import (BoolProperty, CollectionProperty, EnumProperty, FloatProperty, FloatVectorProperty,
                       IntProperty, IntVectorProperty, PointerProperty, StringProperty)
from bpy.types import PropertyGroup

from ..core import constants as K


def _update_humanoid_scope(self, context):
    if context and context.scene:
        from .humanoid_wizard import _refresh_stale_results
        _refresh_stale_results(context.scene, self)


ADM_TYPES = [
    ("NONE", "None", "Regular object exported as a plain node", "OBJECT_DATA", 0),
    ("MODEL", "Model Root", "Root of one .adm model (like a Sollumz Drawable); not exported as a node", "OUTLINER_OB_EMPTY", 1),
    ("SCENE", "Scene", "Groups the nodes of one ADM scene (only needed for multi-scene models)", "SCENE_DATA", 2),
    ("COLLIDER", "Collider", "Geometric collision descriptor (BOX/SPHERE/CAPSULE/MESH)", "MESH_ICOSPHERE", 3),
    ("LOD_GROUP", "LOD Group", "Group of alternative subtrees selected by camera distance", "MOD_DECIM", 4),
    ("ATTACHMENT", "Attachment", "Named attachment frame", "EMPTY_ARROWS", 5),
]

SKELETON_PROFILES = [
    ("humanoid.vrm1", "Humanoid (VRM 1.0)", "Semantic humanoid roles from VRM 1.0 (retargetable)", "ARMATURE_DATA", 0),
    ("animal.generic_quadruped.v1", "Quadruped (provisional)",
     "PROVISIONAL generic quadruped mammal proposal - not a registered ADM profile", "OUTLINER_OB_ARMATURE", 3),
    ("animal.canine.v1", "Canine (provisional)", "PROVISIONAL dog/wolf proposal (digitigrade)", "BLANK1", 4),
    ("animal.feline.v1", "Feline (provisional)", "PROVISIONAL cat proposal (digitigrade)", "BLANK1", 5),
    ("animal.equine.v1", "Equine (provisional)", "PROVISIONAL horse proposal (unguligrade)", "BLANK1", 6),
    ("generic.v1", "Generic / Custom Rig", "Exact-rig only (rigId); roles optional", "BONE_DATA", 1),
    ("CUSTOM", "Custom ID…", "Registered versioned custom profile id (org.domain.profile.vN)", "TEXT", 2),
]

COLLIDER_SHAPES = [
    ("BOX", "Box", "", "MESH_CUBE", 0),
    ("SPHERE", "Sphere", "", "MESH_UVSPHERE", 1),
    ("CAPSULE", "Capsule", "Y-aligned (Blender Z) capsule", "MESH_CAPSULE", 2),
    ("MESH", "Mesh", "Triangle soup collision surface", "MESH_DATA", 3),
]


def _collider_update(self, context):
    obj = self.id_data
    if isinstance(obj, bpy.types.Object) and obj.adm.adm_type == "COLLIDER":
        from .colliders import refresh_collider_mesh
        if obj.adm.collider_shape == "CAPSULE" and obj.adm.collider_height < 2 * obj.adm.collider_radius:
            obj.adm["collider_height"] = 2 * obj.adm.collider_radius
        refresh_collider_mesh(obj)


def _mesh_poll(self, obj):
    return obj.type == "MESH"


def _armature_poll(self, obj):
    return obj.type == "ARMATURE"


def _model_root_poll(self, obj):
    return obj.type == "EMPTY" and obj.adm.adm_type == "MODEL"


# --- face / expressions ------------------------------------------------------------------------
class ADMFaceBinding(PropertyGroup):
    channel: EnumProperty(name="Channel", items=[(c, c, "") for c in K.ARKIT52])
    object: PointerProperty(name="Mesh", type=bpy.types.Object, poll=_mesh_poll)
    target: StringProperty(name="Shape Key", description="Morph target (shape key) name on the mesh")
    scale: FloatProperty(name="Scale", default=1.0, min=0.0, max=1.0)


class ADMExpressionBinding(PropertyGroup):
    object: PointerProperty(name="Mesh", type=bpy.types.Object, poll=_mesh_poll)
    target: StringProperty(name="Shape Key")
    weight: FloatProperty(name="Weight", default=1.0, min=0.0, max=1.0)


class ADMExpression(PropertyGroup):
    name: StringProperty(name="Name", default="happy")
    priority: IntProperty(name="Priority", default=0, min=0)
    group: EnumProperty(name="Group", items=[(g, g.capitalize(), "") for g in K.EXPRESSION_GROUPS], default="face")
    bindings: CollectionProperty(type=ADMExpressionBinding)
    active_binding: IntProperty()


class ADMLodLevel(PropertyGroup):
    object: PointerProperty(name="Level", type=bpy.types.Object)
    min_distance: FloatProperty(name="Min Distance", min=0.0, unit="LENGTH")


class ADMPhysicalMaterial(PropertyGroup):
    name: StringProperty(name="ID", default="surface")
    profile: EnumProperty(name="Surface Profile", default="UNSPECIFIED", items=[
        ("UNSPECIFIED", "Unspecified", "Preserve legacy physical material behavior"),
        *[(p, p.replace("adm.phys.", "").replace(".v1", "").title(), "")
          for p in K.PHYSICAL_SURFACE_PROFILES],
    ])
    surface_type: StringProperty(name="Physical Type", description="Versioned physical type ID")
    surface_subtype: StringProperty(name="Physical Subtype", description="Optional registered subtype ID")
    surface_tags_json: StringProperty(name="Physical Tags JSON", default="[]",
                                      description="JSON array of versioned semantic tag IDs")
    surface_description: StringProperty(name="Physical Description")
    friction: FloatProperty(name="Friction", default=0.5, min=0.0, max=1.0)
    restitution: FloatProperty(name="Restitution", default=0.0, min=0.0, max=1.0)


class ADMModelComponent(PropertyGroup):
    name: StringProperty(name="ID", default="part")
    role: StringProperty(name="Role", default="custom.part")
    object: PointerProperty(name="Node", type=bpy.types.Object)
    bone: StringProperty(name="Bone", description="Optional bone on the selected armature")
    socket: StringProperty(name="Socket", description="Optional attachment name")


class ADMHitbox(PropertyGroup):
    name: StringProperty(name="ID", default="hitbox")
    collider: PointerProperty(name="Collider", type=bpy.types.Object)
    object: PointerProperty(name="Bone Node", type=bpy.types.Object,
                            description="Optional collider node or ancestor")
    bone: StringProperty(name="Bone", description="Optional bone on the selected armature")
    role: StringProperty(name="Role")


# --- object --------------------------------------------------------------------------------------
class ADMObjectProps(PropertyGroup):
    adm_type: EnumProperty(name="ADM Type", items=ADM_TYPES, default="NONE")
    export_exclude: BoolProperty(name="Exclude From Export", default=False,
                                 description="Skip this object and its children when exporting")
    # model root
    copyright: StringProperty(name="Copyright")
    default_scene: IntProperty(name="Default Scene", min=0, default=0)
    face_enabled: BoolProperty(name="Export ARKit52 Facial Profile", default=False)
    face_bindings: CollectionProperty(type=ADMFaceBinding)
    active_face_binding: IntProperty()
    expressions: CollectionProperty(type=ADMExpression)
    active_expression: IntProperty()
    physical_materials: CollectionProperty(type=ADMPhysicalMaterial)
    active_physical_material: IntProperty()
    model_components: CollectionProperty(type=ADMModelComponent)
    active_model_component: IntProperty()
    hitboxes: CollectionProperty(type=ADMHitbox)
    active_hitbox: IntProperty()
    # generic node metadata
    attachment_name: StringProperty(name="Attachment Name",
                                    description="Non-empty: export this node as a named attachment frame")
    component_role: StringProperty(name="Component Role", description="e.g. wheel.axle0.left, door.front.left")
    component_profile: StringProperty(name="Component Profile", default="org.example.custom-vehicle.v1")
    model_profiles_json: StringProperty(
        name="Model Profiles JSON", default="[]",
        description="JSON array of normative model profile records, including required profile metadata")
    interactive_surface_id: StringProperty(
        name="Surface ID", description="Stable model-wide ID, e.g. main_display; assign to selected faces")
    interactive_tex_coord: EnumProperty(
        name="UV Set", items=[("0", "UV 0", "Render-active UV map"),
                              ("1", "UV 1", "Second exported UV map")], default="0")
    interactive_aspect_ratio: FloatProperty(
        name="Aspect Ratio", default=0.0, min=0.0, max=1000.0, soft_max=4.0,
        description="Recommended width/height; 0 means unspecified and never changes UV mapping")
    # collider
    collider_shape: EnumProperty(name="Shape", items=COLLIDER_SHAPES, default="BOX", update=_collider_update)
    collider_size: FloatVectorProperty(name="Size", size=3, default=(1.0, 1.0, 1.0), min=1e-4, subtype="XYZ",
                                       unit="LENGTH", update=_collider_update)
    collider_radius: FloatProperty(name="Radius", default=0.5, min=1e-4, unit="LENGTH", update=_collider_update)
    collider_height: FloatProperty(name="Height", default=2.0, min=1e-4, unit="LENGTH",
                                   description="Total capsule height including caps", update=_collider_update)
    collider_trigger: BoolProperty(name="Trigger", description="Semantic overlap-only collider")
    physical_material: StringProperty(name="Physical Material", description="ID from the model's physical materials")
    # LOD group
    lod_levels: CollectionProperty(type=ADMLodLevel)
    active_lod_level: IntProperty()
    lod_preview_distance: FloatProperty(name="Preview Distance", min=0.0, unit="LENGTH")
    lod_source: PointerProperty(name="LOD Source", type=bpy.types.Object,
                                description="LOD0 mesh this level was generated from; regenerating replaces it")


# --- bones / skeleton ----------------------------------------------------------------------------
class ADMBoneProps(PropertyGroup):
    role: StringProperty(name="Role", description="Semantic skeleton role (explicit mapping, never guessed on export)")
    attachment_name: StringProperty(name="Attachment Name")
    component_role: StringProperty(name="Component Role")
    component_profile: StringProperty(name="Component Profile", default="org.example.custom-vehicle.v1")
    use_reference_correction: BoolProperty(name="Reference Correction")
    reference_correction: FloatVectorProperty(name="Correction", size=4, subtype="QUATERNION",
                                              default=(1.0, 0.0, 0.0, 0.0),
                                              description="Per-role correction quaternion (Blender space)")


class ADMIKChain(PropertyGroup):
    chain_id: StringProperty(name="ID", default="leftLeg")
    root: StringProperty(name="Root Bone")
    mid: StringProperty(name="Mid Bone")
    end: StringProperty(name="End Bone")
    pole: FloatVectorProperty(name="Pole", size=3, default=(0.0, -1.0, 0.0), subtype="DIRECTION",
                              description="Pole direction in armature space (Blender axes)")
    weight: FloatProperty(name="Weight", default=1.0, min=0.0, max=1.0)
    target: PointerProperty(type=bpy.types.Object, name="Preview Target",
                            description="Editor-only object used as runtime IK target for the ADM-IK-1 preview "
                                        "(never exported: ADM IK targets are runtime inputs)")


class ADMSkeletonProps(PropertyGroup):
    export_profile: BoolProperty(name="Export Skeleton Profile", default=False)
    profile: EnumProperty(name="Profile", items=SKELETON_PROFILES, default="humanoid.vrm1")
    custom_profile: StringProperty(name="Profile ID", default="org.example.creature.v1")
    use_target_height: BoolProperty(name="Target Height", default=False)
    target_height: FloatProperty(name="Height", default=1.7, min=0.001, unit="LENGTH")
    write_rig_id: BoolProperty(name="Write Exact rigId", default=True,
                               description="Compute and store the §11.1 rig fingerprint")
    rig_id: StringProperty(name="rigId", description="Last computed rig fingerprint (read only)")
    imported_rig_id: StringProperty(name="Imported rigId",
                                    description="rigId of the file this rig was imported from")
    imported_rest: StringProperty(name="Imported Rest Fingerprint",
                                  description="Rest-pose fingerprint at import time; while unchanged, "
                                              "EXACT libraries made for the source file stay compatible")
    ik_chains: CollectionProperty(type=ADMIKChain)
    active_ik_chain: IntProperty()
    active_bone_index: IntProperty()
    roles_mapped_only: BoolProperty(name="Mapped Only", description="Show only bones with a role")

    @property
    def profile_id(self):
        return self.custom_profile if self.profile == "CUSTOM" else self.profile


# --- shaders (§8.1-8.4) ----------------------------------------------------------------------------
SHADER_KINDS = [
    ("CORE", "PBR Metallic-Roughness", "adm.pbr.metallic_roughness@1.0.0 (default, always supported)", "SHADING_SOLID", 0),
    ("LAYERED", "PBR Layered", "adm.pbr.layered@1.0.0: two PBR layers blended by animatable layer_factor",
     "RENDERLAYERS", 1),
    ("CUTOUT", "Surface Cutout", "adm.surface.cutout@1.0.0: masked alpha; requires Alpha Mode MASK",
     "MOD_MASK", 2),
    ("EMISSIVE", "Surface Emissive", "adm.surface.emissive@1.0.0: requires nonzero portable PBR emission",
     "LIGHT", 3),
    ("DECAL", "Surface Decal", "adm.surface.decal@1.0.0: requires straight-alpha BLEND",
     "MATERIAL", 4),
    ("GLASS", "Surface Glass", "adm.surface.glass@1.0.0: thin dielectric with Fresnel response",
     "NODE_MATERIAL", 5),
    ("FOLIAGE", "Surface Foliage", "adm.surface.foliage@1.0.0: masked two-sided foliage",
     "NODE_MATERIAL", 6),
    ("TERRAIN_4", "Terrain Four Layer", "adm.terrain.four_layer@1.0.0: four masked PBR layers",
     "NODE_MATERIAL", 7),
    ("VEHICLE_PAINT", "Vehicle Paint", "adm.vehicle.paint@1.0.0: base paint plus clearcoat",
     "NODE_MATERIAL", 8),
    ("SKIN", "Character Skin", "adm.character.skin@1.0.0: portable diffuse wrap approximation",
     "NODE_MATERIAL", 9),
    ("FUR", "Animal Fur", "adm.animal.fur@1.0.0: mesh-based directional fiber response",
     "NODE_MATERIAL", 10),
    ("FEATHER", "Animal Feather", "adm.animal.feather@1.0.0: feather-card sheen",
     "NODE_MATERIAL", 11),
    ("SCALES", "Animal Scales", "adm.animal.scales@1.0.0: textured scale surface",
     "NODE_MATERIAL", 12),
    ("CONCRETE", "Building Concrete", "adm.building.concrete@1.0.0: detail and dirt masks",
     "NODE_MATERIAL", 13),
    ("BRICK", "Building Brick", "adm.building.brick@1.0.0: brick and mortar masks",
     "NODE_MATERIAL", 14),
    ("ROOF", "Building Roof", "adm.building.roof@1.0.0: tiled roof with weathering mask",
     "NODE_MATERIAL", 15),
    ("BARK", "Nature Bark", "adm.nature.bark@1.0.0: tiled bark with moss mask",
     "NODE_MATERIAL", 16),
    ("ROCK", "Nature Rock", "adm.nature.rock@1.0.0: detail rock with optional triplanar mapping",
     "NODE_MATERIAL", 17),
    ("WATER", "Nature Water", "adm.nature.water@1.0.0: thin water surface with Fresnel",
     "NODE_MATERIAL", 18),
    ("FABRIC", "Surface Fabric", "adm.surface.fabric@1.0.0: directional fiber approximation",
     "NODE_MATERIAL", 19),
    ("CUSTOM", "Custom Shader", "Custom shader with an embedded typed parameter schema", "NODE_MATERIAL", 20),
    ("INTERACTIVE", "Interactive Surface", "adm.surface.interactive@1.0.0: runtime display with PBR fallback",
     "NODE_MATERIAL", 21),
    ("TWO_LAYER", "PBR Two Layer", "Two textured PBR layers blended by a grayscale mask",
     "RENDERLAYERS", 22),
]
PARAM_TYPES = [(t, t, "") for t in K.SHADER_PARAM_TYPES]


def _def_name_update(self, context):
    name = f"{self.shader_id}@{self.version}"
    if self.name != name:
        self.name = name


class ADMShaderParamDef(PropertyGroup):
    name: StringProperty(name="Name", default="amount", description="[a-z][a-z0-9_]*, max 64 characters")
    type: EnumProperty(name="Type", items=PARAM_TYPES, default="F32")
    description: StringProperty(name="Description", description="Required human readable meaning")
    animatable: BoolProperty(name="Animatable", description="Only F32/VEC2/VEC3/VEC4 can be animated")
    default_vec: FloatVectorProperty(name="Default", size=4)
    default_bool: BoolProperty(name="Default")
    enum_values: StringProperty(name="Values (JSON)", default='["VALUE"]',
                                description="JSON array of unique, nonempty string values")
    default_enum: StringProperty(name="Default", default="VALUE")
    default_image: PointerProperty(name="Default Texture", type=bpy.types.Image)
    default_tex_coord: IntProperty(name="UV", min=0, max=1)
    use_minimum: BoolProperty(name="Minimum")
    minimum: FloatVectorProperty(name="Minimum", size=4)
    use_maximum: BoolProperty(name="Maximum")
    maximum: FloatVectorProperty(name="Maximum", size=4, default=(1.0, 1.0, 1.0, 1.0))


class ADMShaderDef(PropertyGroup):
    name: StringProperty()
    shader_id: StringProperty(name="Shader ID", default="org.example.custom", update=_def_name_update,
                              description="Dot-qualified id; adm.* is reserved for the official registry")
    version: StringProperty(name="Version", default="1.0.0", update=_def_name_update,
                            description="Exact SemVer without build metadata")
    description: StringProperty(name="Description")
    author: StringProperty(name="Author")
    params: CollectionProperty(type=ADMShaderParamDef)
    active_param: IntProperty()


def _param_owner_refresh(self):
    mat = self.id_data
    if isinstance(mat, bpy.types.Material) and (
        mat.adm.shader not in ("CORE", "LAYERED", "CUSTOM")
        or K.has_color1_profile(mat.adm.shader, mat.adm.shader_version)
    ):
        from .materials import refresh_shader_preview
        refresh_shader_preview(mat)


def _param_value_update(self, context):
    # Editing a value means "use it": enabling Override rebuilds the preview with a live driver.
    from .materials import param_updates_quiet
    if not param_updates_quiet():
        if not self.use:
            self.use = True
        elif self.name == "height_blend_enabled" or self.name.endswith(
                ("_metallic_channel", "_roughness_channel", "_ao_channel", "_height_channel",
                 "_metallic_invert", "_roughness_invert", "_ao_invert", "_height_invert")):
            _param_owner_refresh(self)


def _texture_channel_get(self):
    return max(0, min(3, int(self.value_f + 0.5))) if self.use else 0


def _texture_channel_set(self, value):
    self.value_f = float(value)


def _texture_invert_get(self):
    return self.use and self.value_bool


def _texture_invert_set(self, value):
    self.value_bool = value


def _param_use_update(self, context):
    from .materials import param_updates_quiet
    if not param_updates_quiet():
        _param_owner_refresh(self)


def _param_image_update(self, context):
    from .materials import param_updates_quiet
    if param_updates_quiet():
        return
    official = isinstance(self.id_data, bpy.types.Material) and self.id_data.adm.shader != "CUSTOM"
    if self.image is not None and official and self.name not in K.SHADER_COLOR_TEXTURES:
        try:
            self.image.colorspace_settings.name = "Non-Color"
        except TypeError:
            pass
        if self.id_data.adm.shader == "TERRAIN_4" and self.name == "blend_mask":
            self.image.alpha_mode = "CHANNEL_PACKED"
    if self.image is not None and not self.use:
        self.use = True
    else:
        _param_owner_refresh(self)


_ENUM_ITEM_CACHE = {}
_ENUM_UNAVAILABLE = [("UNAVAILABLE", "Unavailable", "No enum schema is available", 0)]


def _enum_value_items(self, context):
    mat = getattr(self, "id_data", None)
    if not isinstance(mat, bpy.types.Material):
        return _ENUM_UNAVAILABLE
    if mat.adm.shader == "CUSTOM":
        return _ENUM_UNAVAILABLE
    key = mat.adm.shader_key()
    schema = K.OFFICIAL_SHADERS.get(key)
    if isinstance(schema, dict):
        parameter = schema.get(self.name)
    else:
        parameter = next((p for p in (schema or ()) if p["name"] == self.name), None)
    values = tuple(parameter.get("values", ())) if parameter else ()
    raw = self.get("value_enum", 0)
    if not values:
        if not isinstance(raw, int) or raw == 0:
            return _ENUM_UNAVAILABLE
        key = ((), raw)
        if key not in _ENUM_ITEM_CACHE:
            _ENUM_ITEM_CACHE[key] = [
                ("UNAVAILABLE", "Unavailable", "No enum schema is available", 0),
                (f"INVALID_{raw}", f"Invalid stored value ({raw})",
                 "Choose a valid value before exporting", raw),
            ]
        return _ENUM_ITEM_CACHE[key]
    invalid = raw if isinstance(raw, int) and not 0 <= raw < len(values) else None
    cache_key = (values, invalid)
    if cache_key not in _ENUM_ITEM_CACHE:
        items = [(value, value.replace("_", " ").title(), value, index)
                 for index, value in enumerate(values)]
        if invalid is not None:
            items.append((f"INVALID_{invalid}", f"Invalid stored value ({invalid})",
                          "Choose a valid value before exporting", invalid))
        _ENUM_ITEM_CACHE[cache_key] = items
    return _ENUM_ITEM_CACHE[cache_key]


class ADMShaderParamValue(PropertyGroup):
    """Per-material value of a typed shader parameter.  Animate ``value_f`` / ``value_vec``."""
    name: StringProperty(name="Name")
    use: BoolProperty(name="Override", update=_param_use_update,
                      description="Write this value (otherwise the schema default applies). "
                                  "Enabled automatically when you edit the value")
    value_f: FloatProperty(name="Value", update=_param_value_update)
    value_enum_custom: StringProperty(name="Value", update=_param_value_update)
    value_vec: FloatVectorProperty(name="Value", size=4, update=_param_value_update)
    value_bool: BoolProperty(name="Value", update=_param_value_update)
    value_enum: EnumProperty(name="Value", items=_enum_value_items, update=_param_value_update)
    texture_channel: EnumProperty(
        name="Channel", items=[("R", "R", "Red", 0), ("G", "G", "Green", 1),
                               ("B", "B", "Blue", 2), ("A", "A", "Alpha", 3)],
        get=_texture_channel_get, set=_texture_channel_set)
    texture_invert: BoolProperty(name="Invert", get=_texture_invert_get, set=_texture_invert_set)
    image: PointerProperty(name="Texture", type=bpy.types.Image, update=_param_image_update)
    tex_coord: IntProperty(name="UV", min=0, max=1, update=_param_use_update)


def _preview_update(self, context):
    mat = self.id_data
    if isinstance(mat, bpy.types.Material):
        from .materials import refresh_shader_preview
        refresh_shader_preview(mat)


def _material_system_texture_update(self, context):
    mat = self.id_data
    if isinstance(mat, bpy.types.Material) and not mat.get(
            "_adm_material_system_texture_importing"):
        from .materials import refresh_shader_preview
        refresh_shader_preview(mat)


def _material_system_animation_value_update(self, context):
    mat = self.id_data
    if isinstance(mat, bpy.types.Material):
        from .materials import refresh_shader_preview
        refresh_shader_preview(mat)


def _material_system_animation_enum_items(self, context):
    if not self.target_json:
        return []
    from .material_anim import material_system_animation_parameter_definition
    target = json.loads(self.target_json)
    definition = material_system_animation_parameter_definition(target)
    return [
        (value, value.replace("_", " ").title(), "", index)
        for index, value in enumerate(definition.get("values", []))
    ]


def _material_system_preset_items(self, context):
    return [
        (p["id"], p["id"].replace("adm.preset.", "").replace("_", " ").title(), p.get("description", ""))
        for p in K.MATERIAL_REGISTRY["presets"]
    ]


def _material_system_family_items(self, context):
    return [
        (f["id"], f["id"].replace("adm.family.", "").replace("_", " ").title(), f.get("description", ""))
        for f in K.MATERIAL_REGISTRY["families"]
    ]


def _material_system_feature_items(self, context):
    from .materials import MATERIAL_SYSTEM_DATA
    mat = self.id_data
    family_id = None
    if isinstance(mat, bpy.types.Material) and MATERIAL_SYSTEM_DATA in mat:
        try:
            family_id = json.loads(mat[MATERIAL_SYSTEM_DATA]).get("family", {}).get("id")
        except (TypeError, ValueError):
            family_id = None
    items = []
    for mod in K.MATERIAL_REGISTRY["modules"]:
        if family_id is None or family_id in mod.get("compatibleFamilies", ()):
            items.append((
                mod["id"],
                mod["id"].replace("adm.feature.", "").replace("_", " ").title(),
                mod.get("description", ""),
            ))
    return items or [("NONE", "None", "No compatible features")]


def _material_system_animation_enum_get(self):
    return int(round(self.value_f))


def _material_system_animation_enum_set(self, value):
    self.value_f = float(value)


def _material_system_animation_bool_get(self):
    return self.value_f >= 0.5


def _material_system_animation_bool_set(self, value):
    self.value_f = 1.0 if value else 0.0


def _control_map_image_update(self, context):
    source = self.control_map_image
    self.control_map_preview_image = None
    if source is not None:
        preview = source.copy()
        preview.name = f"{source.name} ADM Control Map"
        preview.colorspace_settings.name = "Non-Color"
        self.control_map_preview_image = preview
    _preview_update(self, context)


def _control_map_enabled_update(self, context):
    if self.control_map_enabled:
        for index in range(4):
            name = f"control_map_surface_{index}"
            if not getattr(self, name):
                setattr(self, name, f"surface.{uuid4().hex}")
    _preview_update(self, context)


def _macro_color_image_update(self, context):
    source = self.macro_color_image
    self.macro_color_preview_image = None
    if source is not None:
        preview = source.copy()
        preview.name = f"{source.name} ADM Macro Color"
        preview.colorspace_settings.name = "sRGB"
        preview.alpha_mode = "CHANNEL_PACKED"
        self.macro_color_preview_image = preview
    _preview_update(self, context)


def _macro_color_enabled_update(self, context):
    if self.macro_color_enabled:
        for index in range(4):
            name = f"macro_color_surface_{index}"
            if not getattr(self, name):
                setattr(self, name, f"surface.{uuid4().hex}")
    _preview_update(self, context)


def _macro_normal_image_update(self, context):
    source = self.macro_normal_image
    self.macro_normal_preview_image = None
    if source is not None:
        preview = source.copy()
        preview.name = f"{source.name} ADM Macro Normal"
        preview.colorspace_settings.name = "Non-Color"
        self.macro_normal_preview_image = preview
    _preview_update(self, context)


def _macro_normal_enabled_update(self, context):
    if self.macro_normal_enabled:
        for index in range(4):
            name = f"macro_normal_surface_{index}"
            if not getattr(self, name):
                setattr(self, name, f"surface.{uuid4().hex}")
    _preview_update(self, context)


def _official_shader_versions(shader):
    shader_id = K.OFFICIAL_SHADER_IDS.get(shader)
    if shader_id is None:
        return []
    return sorted({
        version for profile_id, version in K.OFFICIAL_SHADERS
        if profile_id == shader_id
    })


_SHADER_VERSION_ITEM_CACHE = {}


def _shader_version_items(self, context):
    versions = ("1.0.0", "1.1.0", "2.0.0", "2.1.0", K.SHADER_PROFILE_LAYERED_HEIGHT_V3)
    labels = {
        ("CORE", "1.0.0"): ("1.0.0 (legacy)", "Preserve the original PBR behavior"),
        ("CORE", "2.0.0"): ("2.0.0 (COLOR_1)", "Enable this profile's COLOR_1 mask contract"),
        ("CORE", K.SHADER_PROFILE_EDGE_WEAR): (
            "2.1.0 (edge wear)", "Use geometric edge wear and per-instance dirt on PBR"),
        ("TERRAIN_4", "1.0.0"): ("1.0.0 (legacy)", "Use texture-based four-layer blending"),
        ("TERRAIN_4", "2.0.0"): ("2.0.0 (COLOR_1)", "Use COLOR_1 four-layer weights"),
        ("TERRAIN_4", K.SHADER_PROFILE_LAYERED_HEIGHT_V1): (
            "1.1.0 (height layers)", "Add per-layer AO, height blending, and parallax metadata"),
        ("TERRAIN_4", K.SHADER_PROFILE_LAYERED_HEIGHT_V2): (
            "2.1.0 (height layers)", "Add per-layer AO, height blending, and parallax to COLOR_1 weights"),
        ("TERRAIN_4", K.SHADER_PROFILE_LAYERED_HEIGHT_V3): (
            "2.2.0 (soft transitions)", "Add per-layer Blend Softness after height blending"),
        ("TWO_LAYER", "1.0.0"): ("1.0.0 (legacy)", "Use the original two-layer profile"),
        ("TWO_LAYER", K.SHADER_PROFILE_LAYERED_HEIGHT_V1): (
            "1.1.0 (height layers)", "Add per-layer AO, height blending, and parallax metadata"),
        ("LAYERED", "1.0.0"): ("1.0.0 (legacy)", "Use the original layered PBR profile"),
        ("LAYERED", "2.0.0"): ("2.0.0 (COLOR_1)", "Enable this profile's COLOR_1 mask contract"),
        ("LAYERED", K.SHADER_PROFILE_LAYERED_HEIGHT_V2): (
            "2.1.0 (height layers)", "Add per-layer AO, height blending, and parallax metadata"),
    }
    shader = self.shader
    raw = self.get("shader_version", 0)
    invalid = raw if isinstance(raw, int) and not 0 <= raw < len(versions) else None
    cache_key = (shader, invalid)
    if cache_key not in _SHADER_VERSION_ITEM_CACHE:
        items = []
        for number, version in enumerate(versions):
            label, description = labels.get(
                (shader, version), (version, f"Use the {version} profile"))
            items.append((version, label, description, number))
        if invalid is not None:
            items.append((f"INVALID_{invalid}", f"Invalid stored version ({invalid})",
                          "Choose a supported profile version", invalid))
        _SHADER_VERSION_ITEM_CACHE[cache_key] = items
    return _SHADER_VERSION_ITEM_CACHE[cache_key]


_SHADER_UPDATE_OWNERS = set()


def _shader_update(self, context):
    owner = self.id_data.as_pointer()
    if owner in _SHADER_UPDATE_OWNERS:
        return
    _SHADER_UPDATE_OWNERS.add(owner)
    try:
        versions = _official_shader_versions(self.shader)
        if versions and self.shader_version not in versions:
            self.shader_version = "1.0.0" if "1.0.0" in versions else versions[0]
        required_alpha = {
            "CUTOUT": "MASK", "DECAL": "BLEND", "GLASS": "BLEND", "WATER": "BLEND",
            "FOLIAGE": "MASK",
        }.get(self.shader)
        if required_alpha is not None:
            self.alpha_mode = required_alpha
            from .materials import apply_alpha_mode_to_material
            apply_alpha_mode_to_material(self.id_data, required_alpha)
            if self.shader == "FOLIAGE":
                self.id_data.use_backface_culling = False
        if self.shader == "INTERACTIVE" and self.shader_version != "1.0.0":
            self.shader_version = "1.0.0"
        if self.shader != "CUSTOM":
            from .materials import sync_official_shader_params
            sync_official_shader_params(self.id_data)
        from .materials import refresh_shader_preview
        refresh_shader_preview(self.id_data)
    finally:
        _SHADER_UPDATE_OWNERS.remove(owner)


def _shader_version_update(self, context):
    owner = self.id_data.as_pointer()
    if owner in _SHADER_UPDATE_OWNERS:
        return
    _SHADER_UPDATE_OWNERS.add(owner)
    try:
        if self.shader == "INTERACTIVE" and self.shader_version != "1.0.0":
            self.shader_version = "1.0.0"
        versions = _official_shader_versions(self.shader)
        if versions and self.shader_version not in versions:
            self.shader_version = "1.0.0" if "1.0.0" in versions else versions[0]
        from .materials import sync_official_shader_params, refresh_shader_preview
        if self.shader != "CUSTOM":
            sync_official_shader_params(self.id_data)
        refresh_shader_preview(self.id_data)
    finally:
        _SHADER_UPDATE_OWNERS.remove(owner)


def _vertex_controls_update(self, context):
    if self.vertex_controls_enabled:
        from .vertex_colors import sync_control_meshes
        sync_control_meshes(self.id_data, explicit=(getattr(context, "object", None),))
    _preview_update(self, context)


def _vertex_palette_update(self, context):
    from .vertex_colors import VertexColorError, refresh_palette
    try:
        refresh_palette(self.id_data)
    except VertexColorError as exc:
        print(f"ADM Tint Palette: {exc}")
    _preview_update(self, context)


class ADMTintPaletteEntry(PropertyGroup):
    name: StringProperty()
    color: FloatVectorProperty(size=4, subtype="COLOR", min=0.0, soft_max=1.0)


class ADMLayerRecord(PropertyGroup):
    base_color: FloatVectorProperty(name="Base Color", size=4, subtype="COLOR", min=0.0, max=1.0,
                                    default=(1.0, 1.0, 1.0, 1.0), update=_preview_update)
    metallic: FloatProperty(name="Metallic", min=0.0, max=1.0, default=1.0, update=_preview_update)
    roughness: FloatProperty(name="Roughness", min=0.0, max=1.0, default=1.0, update=_preview_update)
    emissive: FloatVectorProperty(name="Emissive", size=3, subtype="COLOR", min=0.0, soft_max=1.0,
                                  update=_preview_update)
    use_normal_factor: BoolProperty(name="Normal Factor", update=_preview_update)
    normal_factor: FloatVectorProperty(name="Normal", size=3, default=(0.0, 0.0, 1.0), subtype="XYZ",
                                       update=_preview_update)


def _terrain_detail_image_update(image_attr, preview_attr, color_space):
    def update(self, context):
        source = getattr(self, image_attr)
        setattr(self, preview_attr, None)
        if source is not None:
            preview = source.copy()
            preview.name = f"{source.name} ADM Terrain Detail"
            preview.colorspace_settings.name = color_space
            setattr(self, preview_attr, preview)
        _preview_update(self, context)
    return update


class ADMTerrainDetailLayer(PropertyGroup):
    surface_id: StringProperty(name="Surface ID")
    albedo_image: PointerProperty(
        name="Albedo", type=bpy.types.Image,
        update=_terrain_detail_image_update("albedo_image", "albedo_preview_image", "sRGB"),
    )
    albedo_preview_image: PointerProperty(type=bpy.types.Image, options={"HIDDEN"})
    albedo_sampler_json: StringProperty(options={"HIDDEN"})
    albedo_tex_coord: IntProperty(name="UV Map", min=0, max=1, update=_preview_update)
    albedo_scale: FloatVectorProperty(name="UV Scale", size=2, default=(1.0, 1.0),
                                      min=-1e6, max=1e6, update=_preview_update)
    albedo_offset: FloatVectorProperty(name="UV Offset", size=2, default=(0.0, 0.0),
                                       min=-1e9, max=1e9, update=_preview_update)
    albedo_strength: FloatProperty(name="Strength", default=1.0, min=0.0, max=1.0,
                                   update=_preview_update)
    albedo_blend_mode: EnumProperty(name="Blend Mode", default="MULTIPLY", items=[
        ("MULTIPLY", "Multiply", ""), ("LERP", "Lerp", ""),
    ], update=_preview_update)
    normal_image: PointerProperty(
        name="Normal", type=bpy.types.Image,
        update=_terrain_detail_image_update("normal_image", "normal_preview_image", "Non-Color"),
    )
    normal_preview_image: PointerProperty(type=bpy.types.Image, options={"HIDDEN"})
    normal_sampler_json: StringProperty(options={"HIDDEN"})
    normal_tex_coord: IntProperty(name="UV Map", min=0, max=1, update=_preview_update)
    normal_scale: FloatVectorProperty(name="UV Scale", size=2, default=(1.0, 1.0),
                                      min=-1e6, max=1e6, update=_preview_update)
    normal_offset: FloatVectorProperty(name="UV Offset", size=2, default=(0.0, 0.0),
                                       min=-1e9, max=1e9, update=_preview_update)
    normal_strength: FloatProperty(name="Strength", default=1.0, min=0.0, max=1.0,
                                   update=_preview_update)
    roughness_image: PointerProperty(
        name="Roughness", type=bpy.types.Image,
        update=_terrain_detail_image_update("roughness_image", "roughness_preview_image", "Non-Color"),
    )
    roughness_preview_image: PointerProperty(type=bpy.types.Image, options={"HIDDEN"})
    roughness_sampler_json: StringProperty(options={"HIDDEN"})
    roughness_tex_coord: IntProperty(name="UV Map", min=0, max=1, update=_preview_update)
    roughness_scale: FloatVectorProperty(name="UV Scale", size=2, default=(1.0, 1.0),
                                         min=-1e6, max=1e6, update=_preview_update)
    roughness_offset: FloatVectorProperty(name="UV Offset", size=2, default=(0.0, 0.0),
                                          min=-1e9, max=1e9, update=_preview_update)
    roughness_strength: FloatProperty(name="Strength", default=1.0, min=0.0, max=1.0,
                                      update=_preview_update)
    roughness_blend_mode: EnumProperty(name="Blend Mode", default="MULTIPLY", items=[
        ("MULTIPLY", "Multiply", ""), ("LERP", "Lerp", ""),
    ], update=_preview_update)
    fade_enabled: BoolProperty(name="Fade by Camera Distance", update=_preview_update)
    fade_start_distance: FloatProperty(name="Fade Start", min=0.0, max=1e9, unit="LENGTH",
                                        update=_preview_update)
    fade_end_distance: FloatProperty(name="Fade End", default=1.0, min=1e-6, max=1e9, unit="LENGTH",
                                      update=_preview_update)


class ADMMaterialDistanceLodBand(bpy.types.PropertyGroup):
    start_meters: FloatProperty(name="Start (m)", default=0.0, min=0.0, max=1e9, unit="LENGTH")
    end_meters: FloatProperty(name="End (m)", default=100.0, min=1e-6, max=1e9, unit="LENGTH")
    transition_meters: FloatProperty(name="Transition (m)", default=0.0, min=0.0, max=1e9, unit="LENGTH")
    preferred_features: StringProperty(
        name="Preferred Features", default="",
        description="Comma-separated ordered feature IDs (highest priority first), e.g. POM, SELF_SHADOW, MACRO_COLOR",
    )


class ADMMaterialSystemTexture(PropertyGroup):
    parameter_path: StringProperty(options={"HIDDEN"})
    image: PointerProperty(
        name="Image", type=bpy.types.Image, update=_material_system_texture_update)
    sampler_json: StringProperty(options={"HIDDEN"})
    color_space: StringProperty(options={"HIDDEN"})
    tex_coord: IntProperty(name="UV Map", min=0, max=7,
                           update=_material_system_texture_update)


class ADMMaterialSystemAnimationValue(PropertyGroup):
    name: StringProperty(options={"HIDDEN"})
    target_json: StringProperty(options={"HIDDEN"})
    value_type: StringProperty(options={"HIDDEN"})
    value_f: FloatProperty(update=_material_system_animation_value_update)
    value_vec: FloatVectorProperty(size=4, update=_material_system_animation_value_update)
    value_bool: BoolProperty(
        name="Value", get=_material_system_animation_bool_get, set=_material_system_animation_bool_set)
    value_enum: EnumProperty(
        name="Value", items=_material_system_animation_enum_items,
        get=_material_system_animation_enum_get, set=_material_system_animation_enum_set)


# --- materials -------------------------------------------------------------------------------------
def _texture_pick_update(slot):
    attr = "pick_" + slot.lower()

    def update(self, context):
        img = getattr(self, attr)
        if img is None:
            return
        from .materials import set_slot_image
        try:
            set_slot_image(self.id_data, slot, img)
        finally:
            setattr(self, attr, None)
    return update


def _custom_shader_update(self, context):
    sdef = context.scene.adm_anim.shaders.get(self.custom_shader) if context and context.scene else None
    if sdef is not None:
        from .materials import sync_material_params
        sync_material_params(self.id_data, sdef)


def _pick(slot, label):
    return PointerProperty(name=label, type=bpy.types.Image, update=_texture_pick_update(slot),
                           description=f"Pick or open an image for the {label} texture slot")


def _pbr_channel_get(target, default):
    def get(self):
        from .materials import pbr_channel_settings
        info = pbr_channel_settings(self.id_data, target)
        return "RGBA".index(info["channel"] or "R") if info else default
    return get


def _pbr_channel_set(target):
    def set_value(self, value):
        from .materials import pbr_channel_settings, set_pbr_channel
        info = pbr_channel_settings(self.id_data, target)
        if info:
            set_pbr_channel(self.id_data, target, "RGBA"[value], info["invert"])
    return set_value


def _pbr_invert_get(target):
    def get(self):
        from .materials import pbr_channel_settings
        info = pbr_channel_settings(self.id_data, target)
        return bool(info and info["invert"])
    return get


def _pbr_invert_set(target):
    def set_value(self, value):
        from .materials import pbr_channel_settings, set_pbr_channel
        info = pbr_channel_settings(self.id_data, target)
        if info:
            set_pbr_channel(self.id_data, target, info["channel"] or "R", value)
    return set_value


_CHANNEL_ITEMS = [("R", "R", "Red", 0), ("G", "G", "Green", 1),
                  ("B", "B", "Blue", 2), ("A", "A", "Alpha", 3)]


def _ensure_terrain_surface_ids(mat):
    from .materials import MATERIAL_TERRAIN_SURFACE

    try:
        terrain = json.loads(mat.get(MATERIAL_TERRAIN_SURFACE, "{}"))
    except (TypeError, ValueError):
        terrain = {}
    surface_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
    if (not isinstance(surface_ids, list) or len(surface_ids) != 4
            or any(not isinstance(value, str) or not value for value in surface_ids)
            or len(set(surface_ids)) != 4):
        surface_ids = [f"surface.{uuid4().hex}" for _ in range(4)]
        mat[MATERIAL_TERRAIN_SURFACE] = json.dumps({
            "version": "1.0.0", "surfaceIds": surface_ids,
        }, ensure_ascii=False, allow_nan=False)
    return surface_ids


def _terrain_detail_enabled_update(self, context):
    if self.terrain_detail_preview_enabled and len(self.terrain_detail_layers) == 0:
        surface_ids = _ensure_terrain_surface_ids(self.id_data)
        for surface_id in surface_ids:
            self.terrain_detail_layers.add().surface_id = surface_id
    _preview_update(self, context)


def _terrain_layer_normal_strength_enabled_update(self, context):
    if self.terrain_layer_normal_strength_enabled:
        _ensure_terrain_surface_ids(self.id_data)
    _preview_update(self, context)


def _terrain_layer_blend_softness_enabled_update(self, context):
    if self.terrain_layer_blend_softness_enabled:
        _ensure_terrain_surface_ids(self.id_data)
    _preview_update(self, context)


def _terrain_triplanar_enabled_update(self, context):
    if self.terrain_triplanar_preview_enabled:
        _ensure_terrain_surface_ids(self.id_data)
    _preview_update(self, context)


def _terrain_anti_tiling_enabled_update(self, context):
    if self.terrain_anti_tiling_enabled:
        _ensure_terrain_surface_ids(self.id_data)


def _terrain_stochastic_sampling_enabled_update(self, context):
    if self.terrain_stochastic_sampling_enabled:
        _ensure_terrain_surface_ids(self.id_data)


def _terrain_layer_porosity_enabled_update(self, context):
    if self.terrain_layer_porosity_enabled:
        _ensure_terrain_surface_ids(self.id_data)


def _displacement_image_update(self, context):
    if self.displacement_image is not None:
        try:
            self.displacement_image.colorspace_settings.name = "Non-Color"
        except (AttributeError, TypeError, ValueError):
            pass
    _preview_update(self, context)


def _displacement_geometry_state_update(self, context):
    if self.displacement_geometry_state == "DISPLACEMENT_BAKED" and self.displacement_enabled:
        self.displacement_enabled = False
    _preview_update(self, context)


def _distance_lod_enabled_update(self, context):
    if self.distance_lod_enabled and len(self.distance_lod_bands) == 0:
        first = self.distance_lod_bands.add()
        first.start_meters = 0.0
        first.end_meters = 100.0
        first.transition_meters = 0.0
        first.preferred_features = ""
        second = self.distance_lod_bands.add()
        second.start_meters = 100.0
        second.end_meters = 1000.0
        second.transition_meters = 0.0
        second.preferred_features = ""


class ADMMaterialProps(PropertyGroup):
    pick_base_color: _pick("BASE_COLOR", "Base Color")
    pick_metallic_roughness: _pick("METALLIC_ROUGHNESS", "Metallic-Roughness")
    pick_normal: _pick("NORMAL", "Normal")
    pick_occlusion: _pick("OCCLUSION", "Occlusion")
    pick_emissive: _pick("EMISSIVE", "Emissive")
    pbr_roughness_channel: EnumProperty(name="Roughness Channel", items=_CHANNEL_ITEMS,
                                        get=_pbr_channel_get("Roughness", 1), set=_pbr_channel_set("Roughness"))
    pbr_metallic_channel: EnumProperty(name="Metallic Channel", items=_CHANNEL_ITEMS,
                                       get=_pbr_channel_get("Metallic", 2), set=_pbr_channel_set("Metallic"))
    pbr_roughness_invert: BoolProperty(name="Invert", get=_pbr_invert_get("Roughness"),
                                       set=_pbr_invert_set("Roughness"))
    pbr_metallic_invert: BoolProperty(name="Invert", get=_pbr_invert_get("Metallic"),
                                     set=_pbr_invert_set("Metallic"))
    alpha_mode: EnumProperty(name="Alpha Mode", default="AUTO", items=[
        ("AUTO", "Auto", "Derive from the node tree / render method"),
        ("OPAQUE", "Opaque", ""), ("MASK", "Mask", ""), ("BLEND", "Blend", "")])
    alpha_cutoff: FloatProperty(name="Alpha Cutoff", default=0.5, min=0.0, max=1.0)
    occlusion_strength: FloatProperty(name="Occlusion Strength", default=1.0, min=0.0, max=1.0)
    shader: EnumProperty(name="Shader", items=SHADER_KINDS, default="CORE", update=_shader_update,
                         description="ADM shader of this material; switching rebuilds the viewport preview")
    shader_version: EnumProperty(name="Profile Version", items=_shader_version_items,
                                 update=_shader_version_update)
    custom_shader: StringProperty(name="Custom Shader", description="id@version of a scene shader definition",
                                  update=_custom_shader_update)
    animation_id: StringProperty(name="Animation ID",
                                 description="Portable material binding key for shader/PBR animation tracks "
                                             "([a-z][a-z0-9_]*, unique per model)")
    layer_factor: FloatProperty(name="Layer Factor", min=0.0, max=1.0, default=0.0,
                                description="Animatable blend between base and overlay layer")
    layer_base: PointerProperty(type=ADMLayerRecord)
    layer_overlay: PointerProperty(type=ADMLayerRecord)
    layer_mask: PointerProperty(name="Mask Texture", type=bpy.types.Image, update=_preview_update,
                                description="Optional mask; the linear red channel scales layer_factor")
    layer_mask_uv: IntProperty(name="Mask UV", min=0, max=1, update=_preview_update)
    control_map_enabled: BoolProperty(
        name="Preview Control Map", default=False, update=_control_map_enabled_update,
        description="Use Control Map data in Blender's preview; imported extension data remains preserved on export",
    )
    terrain_triplanar_preview_enabled: BoolProperty(
        name="Terrain Triplanar", default=False, update=_terrain_triplanar_enabled_update,
        description="Use object-space triplanar sampling for terrain layer maps and export ADM_terrain_triplanar_v1",
    )
    terrain_triplanar_preview_scale: FloatProperty(
        name="Scale", default=1.0, min=1e-6, max=1e6, update=_preview_update,
    )
    terrain_triplanar_preview_blend_power: IntProperty(
        name="Blend Power", default=4, min=1, max=16, update=_preview_update,
    )
    terrain_triplanar_preview_layer_scale: FloatVectorProperty(
        name="Layer Scale", size=4, default=(1.0, 1.0, 1.0, 1.0),
        min=1e-6, max=1e6, update=_preview_update,
    )
    terrain_triplanar_preview_offset: FloatVectorProperty(
        name="Offset", size=2, default=(0.0, 0.0), min=-1e9, max=1e9,
        update=_preview_update,
    )
    terrain_anti_tiling_enabled: BoolProperty(
        name="Terrain Anti-Tiling", default=False, update=_terrain_anti_tiling_enabled_update,
        description="Author and export required ADM_terrain_anti_tiling_v1 data (Cycles SVM preview uses base UVs)",
    )
    terrain_anti_tiling_seed: StringProperty(
        name="Seed", default="37",
        description="Deterministic unsigned 32-bit integer seed (0..4294967295)",
    )
    terrain_anti_tiling_cell_size: FloatProperty(
        name="Cell Size", default=1.0, min=1e-6, max=1e6,
        description="Anti-tiling cell size in resolved layer UV units",
    )
    terrain_stochastic_sampling_enabled: BoolProperty(
        name="Terrain Stochastic Sampling", default=False,
        update=_terrain_stochastic_sampling_enabled_update,
        description="Author and export required ADM_terrain_stochastic_sampling_v1 data (Cycles SVM preview uses base UVs)",
    )
    terrain_stochastic_sampling_seed: StringProperty(
        name="Seed", default="73",
        description="Deterministic unsigned 32-bit integer seed (0..4294967295)",
    )
    terrain_stochastic_sampling_cell_size: FloatProperty(
        name="Cell Size", default=1.0, min=1e-6, max=1e6,
        description="Stochastic sampling cell size in resolved layer UV units",
    )
    terrain_stochastic_sampling_offset_strength: FloatProperty(
        name="Offset Strength", default=0.65, min=0.0, max=1.0,
        description="Scale applied to hash-derived cell UV offsets in [0,1]",
    )
    terrain_stochastic_sampling_blend_sharpness: FloatProperty(
        name="Blend Sharpness", default=2.0, min=1.0, max=8.0,
        description="Cell transition sharpness exponent in [1,8]",
    )
    terrain_stochastic_sampling_variation_strength: FloatProperty(
        name="Variation Strength", default=1.0, min=0.0, max=1.0,
        description="Crossfade between untransformed and stochastic samples in [0,1]",
    )
    terrain_detail_preview_enabled: BoolProperty(
        name="Preview Terrain Detail Maps", update=_terrain_detail_enabled_update,
        description="Preview per-layer detail maps; required extension data stays separate from collider data",
    )
    terrain_detail_layers: CollectionProperty(type=ADMTerrainDetailLayer)
    terrain_layer_normal_strength_enabled: BoolProperty(
        name="Per-layer Normal Strength", update=_terrain_layer_normal_strength_enabled_update,
        description="Scale each terrain layer's base normal without changing layer weights or physical assignments",
    )
    terrain_layer_normal_strengths: FloatVectorProperty(
        name="Normal Strengths", size=4, default=(1.0, 1.0, 1.0, 1.0),
        min=0.0, max=1.0, update=_preview_update,
    )
    terrain_layer_blend_softness_enabled: BoolProperty(
        name="Per-layer Blend Softness", update=_terrain_layer_blend_softness_enabled_update,
        description="Soften final terrain weights per layer after height blending",
    )
    terrain_layer_blend_softnesses: FloatVectorProperty(
        name="Blend Softness", size=4, default=(0.0, 0.0, 0.0, 0.0),
        min=0.0, max=1.0, update=_preview_update,
    )
    terrain_layer_porosity_enabled: BoolProperty(
        name="Per-layer Porosity", update=_terrain_layer_porosity_enabled_update,
        description="Store dimensionless porosity values as descriptive metadata only",
    )
    terrain_layer_porosities: FloatVectorProperty(
        name="Porosities", size=4, default=(0.0, 0.0, 0.0, 0.0),
        min=0.0, max=1.0,
    )
    parallax_self_shadow_enabled: BoolProperty(
        name="Parallax Self-Shadow", default=False,
        description="Author and export required ADM_parallax_self_shadow_v1 data "
                    "(direct-light POM self-shadowing is not previewed in Cycles)",
    )
    parallax_self_shadow_strength: FloatProperty(
        name="Strength", default=0.75, min=0.0, max=1.0,
        description="Direct-light shadow attenuation strength in [0,1]",
    )
    parallax_self_shadow_bias: FloatProperty(
        name="Bias", default=0.002, min=0.0, max=0.1, precision=4,
        description="Depth bias in [0,0.1] to avoid self-intersection",
    )
    parallax_self_shadow_min_light_z: FloatProperty(
        name="Minimum Light Z", default=0.1, min=1e-4, max=1.0, precision=3,
        description="Grazing-light tangent-space Z clamp in (0,1]",
    )
    parallax_self_shadow_min_steps: IntProperty(
        name="Min Steps", default=8, min=1, max=256,
        description="Minimum light-ray march steps in [1,256]",
    )
    parallax_self_shadow_max_steps: IntProperty(
        name="Max Steps", default=32, min=1, max=256,
        description="Maximum light-ray march steps in [1,256]",
    )
    displacement_authored: BoolProperty(
        name="Material Displacement", default=False, update=_preview_update,
        description="Author and export ADM_material_displacement_v1 on this material",
    )
    displacement_enabled: BoolProperty(
        name="Enabled (Dynamic Displacement)", default=True, update=_preview_update,
        description="Apply geometric displacement dynamically (must be False when geometryState is "
                    "DISPLACEMENT_BAKED; lists extension in extensionsRequired when True)",
    )
    displacement_image: PointerProperty(
        name="Displacement Texture", type=bpy.types.Image, update=_displacement_image_update,
        description="Linear displacement/height map",
    )
    displacement_tex_coord: IntProperty(
        name="UV Map", default=0, min=0, max=1, update=_preview_update,
    )
    displacement_channel: EnumProperty(
        name="Channel", default="R", items=_CHANNEL_ITEMS, update=_preview_update,
    )
    displacement_invert: BoolProperty(
        name="Invert", default=False, update=_preview_update,
    )
    displacement_scale_meters: FloatProperty(
        name="Scale (m)", default=0.1, min=0.0, max=1000.0, unit="LENGTH", update=_preview_update,
    )
    displacement_reference_height: FloatProperty(
        name="Reference Height", default=0.5, min=0.0, max=1.0, update=_preview_update,
    )
    displacement_max_meters: FloatProperty(
        name="Max Displacement (m)", default=0.1, min=0.0, max=1000.0, unit="LENGTH", update=_preview_update,
    )
    displacement_direction: EnumProperty(
        name="Direction", default="GEOMETRIC_NORMAL",
        items=[("GEOMETRIC_NORMAL", "Geometric Normal",
                "Displace along the base triangle's outward geometric normal")],
    )
    displacement_geometry_state: EnumProperty(
        name="Geometry State", default="BASE",
        items=[
            ("BASE", "Base (Dynamic)",
             "Geometry has not been displaced; apply displacement when enabled"),
            ("DISPLACEMENT_BAKED", "Displacement Baked",
             "Displacement is already baked into the mesh; enabled must be False"),
        ],
        update=_displacement_geometry_state_update,
    )
    displacement_subdivision_level: IntProperty(
        name="Subdivision Level", default=2, min=0, max=8,
    )
    displacement_lod_policy: EnumProperty(
        name="LOD Policy", default="RECOMPUTE_EACH_LOD",
        items=[("RECOMPUTE_EACH_LOD", "Recompute Each LOD",
                "Recompute displacement from each LOD's own base geometry")],
    )
    displacement_sampler_json: StringProperty(options={"HIDDEN"})
    distance_lod_enabled: BoolProperty(
        name="Material Distance LOD", default=False, update=_distance_lod_enabled_update,
        description="Author and export advisory ADM_material_distance_lod_v1 distance bands",
    )
    distance_lod_bands: CollectionProperty(type=ADMMaterialDistanceLodBand)
    control_map_surface_0: StringProperty(name="Layer 1 Surface ID")
    control_map_surface_1: StringProperty(name="Layer 2 Surface ID")
    control_map_surface_2: StringProperty(name="Layer 3 Surface ID")
    control_map_surface_3: StringProperty(name="Layer 4 Surface ID")
    control_map_mode: EnumProperty(name="Weight Mode", default="VERTEX_MULTIPLY", items=[
        (name, name.replace("_", " ").title(), "") for name in (
            "VERTEX_ONLY", "TEXTURE_RGBA", "TEXTURE_RGB_IMPLICIT", "VERTEX_MULTIPLY",
            "VERTEX_OVERRIDE", "VERTEX_MODULATE")
    ], update=_preview_update)
    control_map_mapping: EnumProperty(name="Mapping", default="UV", items=[
        ("UV", "UV", "Use the selected UV map"),
        ("WORLD_PLANAR_XZ", "World Planar XZ", "Project asset-space XZ coordinates"),
    ], update=_preview_update)
    control_map_strength: FloatProperty(name="Strength", default=1.0, min=0.0, max=1.0,
                                         update=_preview_update)
    control_map_tex_coord: IntProperty(name="UV Map", min=0, max=1, update=_preview_update)
    control_map_scale: FloatVectorProperty(name="Scale", size=2, default=(1.0, 1.0),
                                           update=_preview_update)
    control_map_offset: FloatVectorProperty(name="Offset", size=2, default=(0.0, 0.0),
                                            update=_preview_update)
    control_map_origin: FloatVectorProperty(name="Origin", size=2, default=(0.0, 0.0),
                                            update=_preview_update)
    control_map_channel_order: IntVectorProperty(name="Channel Order", size=4, default=(0, 1, 2, 3),
                                                 min=0, max=3, update=_preview_update)
    control_map_override_mask: FloatVectorProperty(name="Override Mask", size=4,
                                                   default=(1.0, 1.0, 1.0, 1.0), min=0.0, max=1.0,
                                                   update=_preview_update)
    control_map_image: PointerProperty(name="Control Map", type=bpy.types.Image,
                                       update=_control_map_image_update,
                                       description="Linear four-channel terrain weight texture")
    control_map_preview_image: PointerProperty(type=bpy.types.Image, options={"HIDDEN"})
    control_map_sampler_json: StringProperty(options={"HIDDEN"})
    macro_color_enabled: BoolProperty(
        name="Preview Macro Color", default=False, update=_macro_color_enabled_update,
        description="Show the albedo effect in Blender; imported extension data remains preserved on export",
    )
    macro_color_image: PointerProperty(name="Macro Color Image", type=bpy.types.Image,
                                       update=_macro_color_image_update)
    macro_color_preview_image: PointerProperty(type=bpy.types.Image, options={"HIDDEN"})
    macro_color_projection: EnumProperty(name="Projection", default="LOCAL_UV", items=[
        ("LOCAL_UV", "Local UV", "Sample the selected UV set"),
        ("SHARED_WORLD_XZ", "Shared World XZ", "Sample world-space XZ coordinates"),
    ], update=_preview_update)
    macro_color_blend_mode: EnumProperty(name="Blend Mode", default="MULTIPLY", items=[
        ("MULTIPLY", "Multiply", "Multiply albedo by the macro color"),
        ("TINT", "Tint", "Multiply albedo using macro alpha as coverage"),
        ("LERP", "Lerp", "Interpolate albedo toward macro color using alpha coverage"),
    ], update=_preview_update)
    macro_color_strength: FloatProperty(name="Strength", default=1.0, min=0.0, max=1.0,
                                        update=_preview_update)
    macro_color_layer_influence: FloatVectorProperty(
        name="Layer Influence", size=4, default=(1.0, 1.0, 1.0, 1.0), min=0.0, max=1.0,
        update=_preview_update)
    macro_color_scale: FloatVectorProperty(name="Scale", size=2, default=(1.0, 1.0),
                                           min=-1e6, max=1e6, update=_preview_update)
    macro_color_offset: FloatVectorProperty(name="Offset", size=2, default=(0.0, 0.0),
                                            min=-1e9, max=1e9, update=_preview_update)
    macro_color_origin: FloatVectorProperty(name="World XZ Origin", size=2, default=(0.0, 0.0),
                                            min=-1e9, max=1e9, update=_preview_update)
    macro_color_tex_coord: IntProperty(name="UV Map", min=0, max=1, update=_preview_update)
    macro_color_surface_0: StringProperty(name="Layer 1 Surface ID")
    macro_color_surface_1: StringProperty(name="Layer 2 Surface ID")
    macro_color_surface_2: StringProperty(name="Layer 3 Surface ID")
    macro_color_surface_3: StringProperty(name="Layer 4 Surface ID")
    macro_color_sampler_json: StringProperty(options={"HIDDEN"})
    macro_normal_enabled: BoolProperty(
        name="Preview Macro Normal", default=False, update=_macro_normal_enabled_update,
        description="Apply a tangent-space normal overlay without changing terrain weights or collider data",
    )
    macro_normal_image: PointerProperty(name="Macro Normal Image", type=bpy.types.Image,
                                        update=_macro_normal_image_update,
                                        description="Linear RG normal data; BC5 uses its reconstructed RGB fallback")
    macro_normal_preview_image: PointerProperty(type=bpy.types.Image, options={"HIDDEN"})
    macro_normal_projection: EnumProperty(name="Projection", default="LOCAL_UV", items=[
        ("LOCAL_UV", "Local UV", "Sample the selected UV set"),
        ("SHARED_WORLD_XZ", "Shared World XZ", "Sample asset-space XZ coordinates"),
    ], update=_preview_update)
    macro_normal_strength: FloatProperty(name="Strength", default=1.0, min=0.0, max=1.0,
                                         update=_preview_update)
    macro_normal_layer_influence: FloatVectorProperty(
        name="Layer Influence", size=4, default=(1.0, 1.0, 1.0, 1.0), min=0.0, max=1.0,
        update=_preview_update)
    macro_normal_scale: FloatVectorProperty(name="Scale", size=2, default=(1.0, 1.0),
                                            min=-1e6, max=1e6, update=_preview_update)
    macro_normal_offset: FloatVectorProperty(name="Offset", size=2, default=(0.0, 0.0),
                                             min=-1e9, max=1e9, update=_preview_update)
    macro_normal_origin: FloatVectorProperty(name="World XZ Origin", size=2, default=(0.0, 0.0),
                                             min=-1e9, max=1e9, update=_preview_update)
    macro_normal_tex_coord: IntProperty(name="UV Map", min=0, max=1, update=_preview_update)
    macro_normal_surface_0: StringProperty(name="Layer 1 Surface ID")
    macro_normal_surface_1: StringProperty(name="Layer 2 Surface ID")
    macro_normal_surface_2: StringProperty(name="Layer 3 Surface ID")
    macro_normal_surface_3: StringProperty(name="Layer 4 Surface ID")
    macro_normal_sampler_json: StringProperty(options={"HIDDEN"})
    layers_required: BoolProperty(name="Require Layered Rendering",
                                  description="List ADM_material_layers_v1 under extensionsRequired")
    vertex_tint_palette: PointerProperty(name="Tint Palette", type=bpy.types.Image, update=_vertex_palette_update)
    tint_palette_entries: CollectionProperty(type=ADMTintPaletteEntry, options={"SKIP_SAVE"})
    active_tint_entry: IntProperty(name="Palette Entry", min=0, options={"SKIP_SAVE"})
    vertex_tint_mode: EnumProperty(name="Tint Mode", default="MULTIPLY", items=[
        ("MULTIPLY", "Multiply", "Multiply base color and alpha by the palette entry"),
        ("REPLACE", "Replace", "Replace base RGB and preserve base alpha"),
    ], update=_preview_update)
    vertex_controls_enabled: BoolProperty(
        name="Enable Vertex Controls",
        default=False,
        update=_vertex_controls_update,
        description="Interpret COLOR_0 as ADM vertex controls and expose their parameters to animation",
    )
    tint_offset: FloatProperty(name="Tint Offset", default=0.0, min=-1024.0, max=1024.0)
    normal_multiplier: FloatProperty(name="Normal Multiplier", default=1.0, min=0.0, max=4.0)
    reflection_multiplier: FloatProperty(name="Reflection Multiplier", default=1.0, min=0.0, max=4.0)
    wetness_offset: FloatProperty(name="Wetness Offset", default=0.0, min=-1.0, max=1.0)
    params: CollectionProperty(type=ADMShaderParamValue)
    archived_params: CollectionProperty(type=ADMShaderParamValue, options={"HIDDEN"})
    material_system_textures: CollectionProperty(
        type=ADMMaterialSystemTexture, options={"HIDDEN"})
    material_system_animation_values: CollectionProperty(
        type=ADMMaterialSystemAnimationValue, options={"HIDDEN"})
    material_system_preset: EnumProperty(
        name="Preset",
        items=_material_system_preset_items,
        description="Built-in ADM material-system preset to resolve into this material",
    )
    material_system_family: EnumProperty(
        name="Family",
        items=_material_system_family_items,
        description="ADM material-system family to initialize on this material",
    )
    material_system_add_feature: EnumProperty(
        name="Feature Module",
        items=_material_system_feature_items,
        description="Compatible ADM material-system feature module to add",
    )
    params_shader_id: StringProperty(options={"HIDDEN"})
    active_param: IntProperty()

    def shader_key(self, scene=None):
        if self.shader == "CUSTOM":
            sid, _, ver = self.custom_shader.partition("@")
            return (sid, ver)
        shader_id = K.OFFICIAL_SHADER_IDS.get(self.shader, K.SHADER_CORE[0])
        version = "1.0.0" if self.shader == "INTERACTIVE" else self.shader_version
        return (shader_id, version)


# --- animation ---------------------------------------------------------------------------------------
class ADMAnimEvent(PropertyGroup):
    time: FloatProperty(name="Time", min=0.0, unit="TIME_ABSOLUTE", description="Seconds from clip start")
    name: StringProperty(name="Name", default="footstep")
    payload: StringProperty(name="Payload", description="Optional JSON object, e.g. {\"foot\":\"left\"}")


def _clip_action_update(self, context):
    if self.action and self.use_action_range:
        r = self.action.frame_range
        self.frame_start, self.frame_end = int(r[0]), int(r[1])


class ADMAnimClip(PropertyGroup):
    clip_id: StringProperty(name="Clip ID", default="clip", description="Lowercase segment [a-z][a-z0-9_]*")
    title: StringProperty(name="Title")
    description: StringProperty(name="Description", description="Required, human written (never auto-synthesized)")
    language: StringProperty(name="Language", default="en", description="BCP-47 language tag")
    tags: StringProperty(name="Tags", description="Comma separated lowercase tags")
    action: PointerProperty(name="Action", type=bpy.types.Action, update=_clip_action_update)
    use_action_range: BoolProperty(name="Use Action Range", default=True, update=_clip_action_update)
    frame_start: IntProperty(name="Start", default=1)
    frame_end: IntProperty(name="End", default=25)
    fps: FloatProperty(name="FPS", default=0.0, min=0.0, max=1000.0,
                       description="Playback rate for this clip; 0 uses the scene frame rate")
    loop: EnumProperty(name="Loop", items=[(m, m.capitalize(), "") for m in K.LOOP_MODES], default="REPEAT")
    root_motion: EnumProperty(name="Root Motion", default="IN_PLACE", items=[
        ("IN_PLACE", "In Place", ""), ("EXTRACT", "Extract", ""), ("IGNORE", "Ignore", "")])
    root_bone: StringProperty(name="Root Bone", description="EXACT binding: bone carrying root motion")
    events: CollectionProperty(type=ADMAnimEvent)
    active_event: IntProperty()


class ADMAnimLibrary(PropertyGroup):
    lib_id: StringProperty(name="Library ID", default="human@locomotion", description="segment('@'segment)*")
    title: StringProperty(name="Title")
    description: StringProperty(name="Description")
    language: StringProperty(name="Language", default="en")
    target: EnumProperty(name="Target", default="RIG", items=[
        ("RIG", "Rig Profile", "Library targets the skeleton profile of the chosen rig"),
        ("COMPONENTS", "Mechanical Components", "Vehicle/firearm component-role animation"),
        ("MODEL_ANY", "Any Model (model.any.v1)",
         "Material / morph / expression-only library without bone tracks")])
    armature: PointerProperty(name="Rig", type=bpy.types.Object, poll=_armature_poll)
    model_root: PointerProperty(name="Model Root", type=bpy.types.Object, poll=_model_root_poll)
    component_profile: EnumProperty(name="Component Profile", items=[
        ("vehicle.car.v1", "Vehicle Car", "Normative vehicle.car.v1 component animation"),
        ("weapon.firearm.v1", "Firearm", "Normative weapon.firearm.v1 component animation"),
    ])
    binding: EnumProperty(name="Binding", default="SEMANTIC", items=[
        ("SEMANTIC", "Semantic", "Retargetable rotation deltas by profile role"),
        ("EXACT", "Exact", "Absolute local TRS for one exact rig (rigId)")])
    tags: StringProperty(name="Tags")
    author: StringProperty(name="Author")
    license: StringProperty(name="License")
    revision: StringProperty(name="Revision", description="Optional SemVer 2.0.0")
    namespace: StringProperty(name="Namespace", description="Optional reverse-DNS, e.g. org.example")
    use_motion_scale: BoolProperty(name="Scale By Source Height")
    source_height: FloatProperty(name="Source Height", default=1.7, min=0.001, unit="LENGTH")
    root_motion_from_hips: BoolProperty(name="Root Motion From Hips")
    clips: CollectionProperty(type=ADMAnimClip)
    active_clip: IntProperty()


class ADMSceneProps(PropertyGroup):
    libraries: CollectionProperty(type=ADMAnimLibrary)
    active_library: IntProperty()
    shaders: CollectionProperty(type=ADMShaderDef)
    active_shader: IntProperty()


# --- validation report ----------------------------------------------------------------------------------
class ADMReportItem(PropertyGroup):
    severity: StringProperty()
    code: StringProperty()
    path: StringProperty()
    message: StringProperty()
    bone: StringProperty()
    role: StringProperty()
    fix: StringProperty()


class ADMRoleName(PropertyGroup):
    name: StringProperty()


def _vertex_color_preview_update(self, context):
    obj = context.object if context is not None else None
    mat = obj.active_material if obj is not None and obj.type == "MESH" else None
    if mat is not None:
        from .materials import refresh_shader_preview
        refresh_shader_preview(mat)


class ADMWindowProps(PropertyGroup):
    vertex_color_layer: EnumProperty(name="Layer", items=[
        ("COLOR_0", "COLOR_0", "Tint / normal strength / reflectivity / wetness"),
        ("COLOR_1", "COLOR_1", "Shader-specific masks for the selected @2.0.0 profile"),
    ], update=_vertex_color_preview_update)
    vertex_color_scope: EnumProperty(name="Faces", default="ALL", items=[
        ("ALL", "All Faces", "Modify the whole active mesh"),
        ("SELECTED", "Selected Faces", "Modify selected, visible faces, including live Edit Mode selection"),
        ("MATERIAL", "This Material Faces",
         "Modify every face using the active material, ignoring the face selection"),
    ])
    vertex_color_channel: EnumProperty(name="Channel", items=[
        ("RGBA", "All Channels", "Write all four channels"),
        *[(c, c, f"Write only {c}; preserve the other channels") for c in "RGBA"],
    ], update=_vertex_color_preview_update)
    vertex_color_values: FloatVectorProperty(
        name="Linear Values", size=4, min=0.0, max=1.0, default=(0.0, 1.0, 1.0, 0.0))
    vertex_color_intensity: FloatProperty(name="Paint Intensity", default=1.0, min=0.0, max=1.0)
    vertex_color_preview: BoolProperty(name="Preview Mask", default=False,
                                       update=_vertex_color_preview_update)
    report: CollectionProperty(type=ADMReportItem)
    active_report: IntProperty()
    report_title: StringProperty()
    rig_report: CollectionProperty(type=ADMReportItem)
    active_rig_issue: IntProperty()
    rig_report_title: StringProperty()
    compat_report: CollectionProperty(type=ADMReportItem)
    active_compat: IntProperty()
    compat_title: StringProperty()
    role_names: CollectionProperty(type=ADMRoleName)
    collider_shape: EnumProperty(name="Shape", items=COLLIDER_SHAPES, default="BOX")


class ADMHumanoidWizardState(PropertyGroup):
    model_root: PointerProperty(name="Model Root", type=bpy.types.Object, update=_update_humanoid_scope)
    armature: PointerProperty(name="Armature", type=bpy.types.Object, poll=_armature_poll,
                              update=_update_humanoid_scope)
    mode: EnumProperty(name="Input Mode", items=[
        ("AUTO", "Use Detected Mode", "Use the mode detected from the current model"),
        ("RIGGED", "Rigged", "Use and map an existing complete rig"),
        ("UNRIGGED", "Unrigged", "Create a template rig for manual placement"),
        ("PARTIAL", "Partially Rigged", "Complete and map an existing rig"),
    ], default="AUTO")
    detected_mode: StringProperty()
    step: IntProperty(default=0, min=0, max=12)
    test_pose: EnumProperty(name="Test Pose", items=[
        ("RAISE_ARMS", "Raise Arms", ""),
        ("BEND_ELBOWS", "Bend Elbows", ""),
        ("ROTATE_WRISTS", "Rotate Wrists", ""),
        ("FINGER_CURL", "Finger Curl", ""),
        ("BEND_KNEES", "Bend Knees", ""),
        ("HIP_ROTATION", "Hip Rotation", ""),
        ("SPINE_BEND", "Spine Bend", ""),
        ("HEAD_ROTATION", "Head Rotation", ""),
        ("SHOULDER_MOVEMENT", "Shoulder Movement", ""),
        ("FULL_BODY", "Full Body Pose", ""),
    ], default="RAISE_ARMS")
    analysis_report: StringProperty()
    status: StringProperty()
    step_results: StringProperty(default="{}")
    stale_steps: StringProperty(default="[]")


CLASSES = (
    ADMFaceBinding, ADMExpressionBinding, ADMExpression, ADMLodLevel,
    ADMPhysicalMaterial, ADMModelComponent, ADMHitbox, ADMObjectProps,
    ADMBoneProps, ADMIKChain, ADMSkeletonProps,
    ADMShaderParamDef, ADMShaderDef, ADMShaderParamValue, ADMTintPaletteEntry, ADMLayerRecord,
    ADMTerrainDetailLayer, ADMMaterialDistanceLodBand, ADMMaterialSystemTexture,
    ADMMaterialSystemAnimationValue,
    ADMMaterialProps,
    ADMAnimEvent, ADMAnimClip, ADMAnimLibrary, ADMSceneProps,
    ADMReportItem, ADMRoleName, ADMWindowProps, ADMHumanoidWizardState,
)


def register():
    with ExitStack() as rollback:
        for cls in CLASSES:
            bpy.utils.register_class(cls)
            rollback.callback(bpy.utils.unregister_class, cls)
        properties = (
            (bpy.types.Object, "adm", ADMObjectProps),
            (bpy.types.Bone, "adm", ADMBoneProps),
            (bpy.types.EditBone, "adm", ADMBoneProps),
            (bpy.types.Armature, "adm", ADMSkeletonProps),
            (bpy.types.Material, "adm", ADMMaterialProps),
            (bpy.types.Scene, "adm_anim", ADMSceneProps),
            (bpy.types.Scene, "adm_humanoid_wizard", ADMHumanoidWizardState),
            (bpy.types.WindowManager, "adm", ADMWindowProps),
        )
        for owner, name, cls in properties:
            setattr(owner, name, PointerProperty(type=cls))
            rollback.callback(delattr, owner, name)
        from . import humanoid_wizard
        humanoid_wizard.register_freshness_handler()
        rollback.callback(humanoid_wizard.unregister_freshness_handler)
        rollback.pop_all()


def unregister():
    from . import humanoid_wizard
    humanoid_wizard.unregister_freshness_handler()
    del bpy.types.WindowManager.adm
    del bpy.types.Scene.adm_humanoid_wizard
    del bpy.types.Scene.adm_anim
    del bpy.types.Material.adm
    del bpy.types.Armature.adm
    del bpy.types.EditBone.adm
    del bpy.types.Bone.adm
    del bpy.types.Object.adm
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
