"""Sollumz-style UI: 3D View sidebar tab "ADM", Properties editor panels, Add menu."""

import json
from contextlib import ExitStack

import bpy

from ..core import constants as K
from ..core import skeleton_profiles as SP
from .export_adm import find_model_root
from .operators import _active_clip, _active_library, active_armature

from .props import ADM_TYPES

TYPE_ICON = {t[0]: t[3] for t in ADM_TYPES}


def _list_buttons(layout, owner, coll, index_prop, move=False):
    col = layout.column(align=True)
    op = col.operator("adm.list_add", icon="ADD", text="")
    op.owner, op.coll, op.index_prop = owner, coll, index_prop
    op = col.operator("adm.list_remove", icon="REMOVE", text="")
    op.owner, op.coll, op.index_prop = owner, coll, index_prop
    if move:
        col.separator()
        for d, icon in (("UP", "TRIA_UP"), ("DOWN", "TRIA_DOWN")):
            op = col.operator("adm.list_move", icon=icon, text="")
            op.owner, op.coll, op.index_prop, op.direction = owner, coll, index_prop, d
    return col


# ==================================================================================================
# UI lists
# ==================================================================================================
class ADM_UL_lod_levels(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.label(text=f"LOD{index}")
        row.prop(item, "object", text="")
        row.prop(item, "min_distance", text="")


class ADM_UL_tint_palette(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        layout.label(text=f"Entry {index}")
        swatch = layout.row()
        swatch.enabled = False
        swatch.prop(item, "color", text="")


class ADM_UL_face_bindings(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.prop(item, "channel", text="")
        row.prop(item, "object", text="")
        if item.object and item.object.data.shape_keys:
            row.prop_search(item, "target", item.object.data.shape_keys, "key_blocks", text="")
        else:
            row.prop(item, "target", text="")
        row.prop(item, "scale", text="")

    def filter_items(self, context, data, propname):
        items = getattr(data, propname)
        flt = []
        if self.filter_name:
            f = self.filter_name.lower()
            flt = [self.bitflag_filter_item if f in it.channel.lower() or f in it.target.lower() else 0
                   for it in items]
        order = bpy.types.UI_UL_list.sort_items_by_name(items, "channel") if self.use_filter_sort_alpha else []
        return flt, order


class ADM_UL_expressions(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.prop(item, "name", text="", emboss=False, icon="SHAPEKEY_DATA")
        row.label(text=f"{item.group} · {len(item.bindings)}")


class ADM_UL_expression_bindings(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.prop(item, "object", text="")
        if item.object and item.object.data.shape_keys:
            row.prop_search(item, "target", item.object.data.shape_keys, "key_blocks", text="")
        else:
            row.prop(item, "target", text="")
        row.prop(item, "weight", text="")


class ADM_UL_ik_chains(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.prop(item, "chain_id", text="", emboss=False, icon="CON_KINEMATIC")
        row.label(text=f"{item.root} › {item.mid} › {item.end}")


class ADM_UL_bone_roles(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.label(text=item.name, icon="BONE_DATA" if item.use_deform else "GROUP_BONE")
        arm = active_armature(context)
        if arm is not None and arm.data == data:
            _role_widget(row, context, arm, item)
        else:
            row.prop(item.adm, "role", text="")

    def filter_items(self, context, data, propname):
        items = getattr(data, propname)
        mapped_only = data.adm.roles_mapped_only
        f = self.filter_name.lower()
        flt = []
        for b in items:
            ok = (not mapped_only or bool(b.adm.role)) and (not f or f in b.name.lower() or f in b.adm.role.lower())
            flt.append(self.bitflag_filter_item if ok else 0)
        return flt, []


class ADM_UL_libraries(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.prop(item, "lib_id", text="", emboss=False, icon="ACTION")
        row.label(text=f"{'model.any' if item.target == 'MODEL_ANY' else item.binding.lower()} · {len(item.clips)}")


class ADM_UL_shader_defs(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.label(text=item.name or "?", icon="SCRIPT")
        row.label(text=f"{len(item.params)} params")


class ADM_UL_shader_params(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.prop(item, "name", text="", emboss=False, icon="ANIM" if item.animatable else "DOT")
        row.label(text=item.type)


class ADM_UL_clips(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        ok = bool(item.title.strip() and item.description.strip() and item.action)
        row.prop(item, "clip_id", text="", emboss=False, icon="PLAY" if ok else "ERROR")
        row.label(text=item.action.name if item.action else "—")


class ADM_UL_events(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        row = layout.row(align=True)
        row.prop(item, "time", text="")
        row.prop(item, "name", text="")


class ADM_UL_report(bpy.types.UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_propname, index):
        ic = {"ERROR": "CANCEL", "WARNING": "ERROR"}.get(item.severity, "INFO")
        row = layout.row(align=True)
        where = " · ".join(x for x in (item.role, item.bone) if x)
        row.label(text=f"{item.code}{' [' + where + ']' if where else ''}: {item.message}", icon=ic)
        if item.fix:
            row.label(text="", icon="TOOL_SETTINGS")


# ==================================================================================================
# drawing helpers shared by sidebar and properties editor
# ==================================================================================================
def draw_object_props(layout, context, obj):
    p = obj.adm
    layout.use_property_split = True
    layout.use_property_decorate = False
    row = layout.row()
    row.prop(p, "adm_type", text="Type")
    root = find_model_root(obj)
    if root is not None and root != obj:
        row = layout.row()
        row.enabled = False
        row.prop(root, "name", text="Model", icon="OUTLINER_OB_EMPTY")
    layout.prop(p, "export_exclude")
    t = p.adm_type
    if t == "MODEL":
        layout.prop(p, "copyright")
        layout.prop(p, "default_scene")
        layout.prop(p, "model_profiles_json", text="Model Profiles")
        draw_model_metadata(layout, p)
    elif t == "COLLIDER":
        box = layout.box()
        box.prop(p, "collider_shape")
        if p.collider_shape == "BOX":
            box.prop(p, "collider_size")
        elif p.collider_shape == "SPHERE":
            box.prop(p, "collider_radius")
        elif p.collider_shape == "CAPSULE":
            box.prop(p, "collider_radius")
            box.prop(p, "collider_height")
        else:
            box.label(text="Uses this object's mesh triangles", icon="INFO")
        box.prop(p, "collider_trigger")
        if root is not None:
            box.prop_search(p, "physical_material", root.adm, "physical_materials")
            if p.collider_shape == "MESH":
                box.label(text="Select faces in Edit Mode, then return to Object Mode", icon="INFO")
                box.operator("adm.physical_material_assign_faces", icon="FACESEL")
        else:
            box.prop(p, "physical_material")
    elif t == "LOD_GROUP":
        layout.use_property_split = False
        row = layout.row()
        row.template_list("ADM_UL_lod_levels", "", p, "lod_levels", p, "active_lod_level", rows=3)
        col = row.column(align=True)
        col.operator("adm.lod_level_add", icon="ADD", text="")
        col.operator("adm.lod_level_remove", icon="REMOVE", text="")
        row = layout.row(align=True)
        row.prop(p, "lod_preview_distance", text="Preview")
        row.operator("adm.lod_preview", text="", icon="HIDE_OFF").show_all = False
        op = row.operator("adm.lod_preview", text="", icon="RESTRICT_VIEW_OFF")
        op.show_all = True
        layout.operator("adm.generate_lods", text="Regenerate LODs", icon="MOD_DECIM")
    if t in {"NONE", "ATTACHMENT", "LOD_GROUP"}:
        col = layout.column()
        col.prop(p, "attachment_name", text="Attachment" if t != "ATTACHMENT" else "Name")
    if t in {"NONE", "ATTACHMENT"}:
        col = layout.column()
        col.prop(p, "component_role")
        if p.component_role.strip():
            col.prop(p, "component_profile")
    if obj.type == "MESH" and t != "COLLIDER" and any(
            slot.material is not None and slot.material.adm.shader == "INTERACTIVE"
            for slot in obj.material_slots):
        box = layout.box()
        box.label(text="Interactive Surface", icon="MATERIAL")
        box.prop(p, "interactive_surface_id")
        box.prop(p, "interactive_tex_coord")
        box.prop(p, "interactive_aspect_ratio")
        box.label(text="Select display faces in Edit Mode, then return to Object Mode", icon="INFO")
        row = box.row(align=True)
        row.operator("adm.interactive_surface_assign_faces", text="Assign Selected", icon="FACESEL")
        row.operator("adm.interactive_surface_assign_faces", text="Clear").clear = True
        box.operator("adm.interactive_surface_assign_faces", text="Read Selected Faces").load = True
        if obj.data.users > 1:
            box.label(text="Linked mesh objects share face IDs", icon="ERROR")


def draw_model_metadata(layout, props):
    for collection, index, title, fields in (
            ("physical_materials", "active_physical_material", "Physical Materials",
             ("profile", "surface_type", "surface_subtype", "surface_tags_json",
              "surface_description", "friction", "restitution")),
            ("model_components", "active_model_component", "Model Components", ("role", "object", "bone", "socket")),
            ("hitboxes", "active_hitbox", "Hitboxes", ("collider", "object", "bone", "role"))):
        box = layout.box()
        box.label(text=title)
        row = box.row()
        row.template_list("UI_UL_list", collection, props, collection, props, index, rows=2)
        _list_buttons(row, "root", collection, index)
        items = getattr(props, collection)
        active = getattr(props, index)
        if 0 <= active < len(items):
            item = items[active]
            box.prop(item, "name")
            for field in fields:
                if field == "bone":
                    if item.object is not None and item.object.type == "ARMATURE":
                        box.prop_search(item, field, item.object.data, "bones")
                    elif item.bone:
                        box.prop(item, field)
                else:
                    box.prop(item, field)
    layout.label(text="Known vehicle and firearm profile metadata is validated; assign component roles on nodes.",
                 icon="INFO")


def _role_widget(layout, context, arm, bone, text=None):
    """Role editor: search list for the active profile (unique roles enforced by the operator)."""
    wm = context.window_manager.adm
    row = layout.row(align=True)
    if arm.data.adm.profile == "humanoid.vrm1" and len(wm.role_names):
        row.prop_search(bone.adm, "role", wm, "role_names", text=text if text is not None else "", icon="NONE")
    else:
        row.prop(bone.adm, "role", text=text if text is not None else "")
    if SP.status(arm.data.adm.profile_id.strip()) in (SP.NORMATIVE, SP.PROVISIONAL):
        op = row.operator("adm.set_bone_role", text="", icon="VIEWZOOM")
        op.bone = bone.name
    return row


def draw_bone_props(layout, context, arm, bone):
    p = bone.adm
    layout.use_property_split = True
    layout.use_property_decorate = False
    _role_widget(layout, context, arm, bone, text="Role")
    col = layout.column(heading="Reference")
    col.prop(p, "use_reference_correction", text="Correction")
    if p.use_reference_correction:
        col.prop(p, "reference_correction", text="")
    layout.prop(p, "attachment_name", text="Attachment")
    layout.prop(p, "component_role")
    if p.component_role.strip():
        layout.prop(p, "component_profile")


def _profile_status_box(layout, pid):
    st = SP.status(pid)
    if st == SP.PROVISIONAL:
        box = layout.box()
        box.label(text="PROVISIONAL profile - not registered in ADM 1.0", icon="ERROR")
        box.label(text="Same-profile tooling only; no certified interoperability")
    elif st is None and pid:
        layout.label(text="Unregistered profile: EXACT (rigId) binding only", icon="INFO")
    elif st == SP.EXACT_ONLY:
        layout.label(text="generic.v1: exact-rig binding, roles optional", icon="INFO")


def draw_skeleton(layout, context, arm):
    """Profile selection, detection, validation summary (section 1, 2, 11)."""
    sk = arm.data.adm
    wm = context.window_manager.adm
    layout.use_property_split = True
    layout.use_property_decorate = False
    layout.prop(sk, "profile")
    if sk.profile == "CUSTOM":
        layout.prop(sk, "custom_profile")
    _profile_status_box(layout, sk.profile_id.strip())
    layout.prop(sk, "export_profile")
    col = layout.column()
    col.enabled = sk.export_profile
    row = col.row(heading="Target Height")
    row.prop(sk, "use_target_height", text="")
    sub = row.row()
    sub.enabled = sk.use_target_height
    sub.prop(sk, "target_height", text="")
    col.prop(sk, "write_rig_id")
    layout.use_property_split = False
    row = layout.row(align=True)
    row.operator("adm.detect_profile", icon="VIEWZOOM")
    row.operator("adm.auto_map_roles", icon="AUTOMERGE_ON", text="Auto-Map")
    row.operator("adm.clear_roles", icon="X", text="")
    row = layout.row(align=True)
    row.scale_y = 1.4
    row.operator("adm.validate_rig", icon="CHECKMARK")
    if wm.rig_report_title and wm.rig_report_title.startswith(arm.name + " "):
        nerr = sum(1 for r in wm.rig_report if r.severity == "ERROR")
        layout.label(text=wm.rig_report_title[len(arm.name) + 1:], icon="CANCEL" if nerr else "CHECKMARK")
    row = layout.row(align=True)
    row.operator("adm.compute_rig_id", icon="KEY_HLT")
    if sk.rig_id:
        layout.label(text=sk.rig_id[:32] + "…", icon="LINKED")


def draw_role_mapping(layout, context, arm):
    """Role mapping editor + missing required roles (sections 3, 4)."""
    sk = arm.data.adm
    pid = sk.profile_id.strip()
    roles = {b.adm.role for b in arm.data.bones if b.adm.role}
    required = SP.required_roles(pid)
    if required:
        missing = [r for r in required if r not in roles]
        if missing:
            box = layout.box()
            box.label(text=f"Missing {len(missing)} of {len(required)} required role(s):", icon="ERROR")
            flow = box.grid_flow(columns=2, align=True)
            for r in missing:
                flow.label(text=r)
            box.operator("adm.auto_map_roles", icon="AUTOMERGE_ON", text="Auto-Map Missing")
        else:
            layout.label(text=f"{len(roles)} roles mapped · all {len(required)} required present",
                         icon="CHECKMARK")
        dup = sorted(r for r in roles if sum(1 for b in arm.data.bones if b.adm.role == r) > 1)
        if dup:
            layout.label(text="Duplicate roles: " + ", ".join(dup), icon="CANCEL")
    row = layout.row()
    row.prop(sk, "roles_mapped_only", toggle=True, icon="FILTER")
    layout.template_list("ADM_UL_bone_roles", "", arm.data, "bones", sk, "active_bone_index", rows=6)


def _report_subset(layout, wm, prefixes, empty_text):
    items = [r for r in wm.rig_report if r.code.startswith(prefixes)]
    if not wm.rig_report_title:
        layout.label(text="Run 'Validate ADM Rig'", icon="INFO")
        return
    if not items:
        layout.label(text=empty_text, icon="CHECKMARK")
        return
    for it in items[:8]:
        box = layout.box()
        row = box.row(align=True)
        row.label(text=it.code + (f" [{it.role or it.bone}]" if it.role or it.bone else ""),
                  icon={"ERROR": "CANCEL", "WARNING": "ERROR"}.get(it.severity, "INFO"))
        if it.fix:
            op = row.operator("adm.rig_fix", text="Fix", icon="TOOL_SETTINGS")
            op.fix, op.role, op.bone = it.fix, it.role, it.bone
        _wrap(box.column(align=True), it.message)


def draw_reference(layout, context, arm):
    """Reference pose + normalized corrections (section 5)."""
    pid = arm.data.adm.profile_id.strip()
    prof = SP.get(pid)
    if prof and prof.get("referencePose"):
        rp = prof["referencePose"]
        layout.label(text=f"Reference pose '{rp['name']}': +Y up, -Z forward, +X = right", icon="ARMATURE_DATA")
    _report_subset(layout, context.window_manager.adm, ("REFERENCE", "CORRECTION"),
                   "Reference pose and corrections OK")
    row = layout.row(align=True)
    row.operator("adm.normalize_corrections", icon="ORIENTATION_GLOBAL")
    row.operator("adm.clear_corrections", icon="X", text="")


def draw_ik(layout, context, arm):
    """IK chain editor (section 6)."""
    sk = arm.data.adm
    row = layout.row(align=True)
    row.operator("adm.ik_from_profile", icon="CON_KINEMATIC")
    row.operator("adm.ik_from_constraints", icon="CONSTRAINT_BONE")
    row = layout.row()
    row.template_list("ADM_UL_ik_chains", "", sk, "ik_chains", sk, "active_ik_chain", rows=3)
    col = row.column(align=True)
    col.operator("adm.ik_chain_add", icon="ADD", text="")
    op = col.operator("adm.list_remove", icon="REMOVE", text="")
    op.owner, op.coll, op.index_prop = "armature", "ik_chains", "active_ik_chain"
    if 0 <= sk.active_ik_chain < len(sk.ik_chains):
        ch = sk.ik_chains[sk.active_ik_chain]
        col = layout.column()
        col.use_property_split = True
        col.prop(ch, "chain_id")
        for f in ("root", "mid", "end"):
            col.prop_search(ch, f, arm.data, "bones")
        col.prop(ch, "pole")
        col.prop(ch, "weight")
        col.prop(ch, "target")
    row = layout.row(align=True)
    row.operator("adm.ik_add_target", icon="EMPTY_AXIS", text="Targets")
    row.operator("adm.ik_preview", icon="PLAY")
    row.operator("adm.ik_reset", icon="LOOP_BACK", text="Reset")
    _report_subset(layout, context.window_manager.adm, ("IK_", "BLENDER_"), "IK chains valid")


def draw_sockets(layout, context, arm):
    """Profile attachment sockets (section 7)."""
    pid = arm.data.adm.profile_id.strip()
    templates = SP.socket_templates(pid)
    present = {o.adm.attachment_name or o.name: o for o in bpy.data.objects
               if o.adm.adm_type == "ATTACHMENT" and o.parent == arm}
    present.update({b.adm.attachment_name: b for b in arm.data.bones if b.adm.attachment_name})
    col = layout.column(align=True)
    for t in templates:
        ok = t["name"] in present
        label = f"{t['name']}  →  {t['role']}"
        if pid == SP.HUMANOID and t["name"] not in SP.HUMANOID_SOCKET_NAMES:
            label += " (legacy)"
        col.label(text=label, icon="CHECKMARK" if ok else "DOT")
    for name in sorted(set(present) - {t["name"] for t in templates}):
        col.label(text=f"{name} (custom)", icon="EMPTY_ARROWS")
    if pid == SP.HUMANOID:
        layout.label(text="Generated markers start at bone origins; move them to the authored mount points.",
                     icon="INFO")
        layout.label(text="Standard frame: +X right, +Y up, -Z forward.")
    row = layout.row(align=True)
    row.operator("adm.create_profile_sockets", icon="EMPTY_ARROWS")
    row.operator("adm.create_attachment", icon="ADD", text="Custom")
    if pid == SP.HUMANOID:
        layout.operator("adm.align_socket_frames", icon="ORIENTATION_GLOBAL")


def draw_skinning(layout, context, arm):
    """Skinning check (section 8)."""
    _report_subset(layout, context.window_manager.adm, ("SKIN_",), "Skinning OK (≤ 4 normalized influences)")
    layout.operator("adm.skin_fix", icon="MOD_VERTEX_WEIGHT")


def draw_anim_compat(layout, context, arm):
    """Animation library import + compatibility test (sections 9, 10)."""
    wm = context.window_manager.adm
    row = layout.row(align=True)
    row.operator("import_anim.adm_anim", text="Import Library", icon="IMPORT")
    row.operator("adm.anim_compat_test", text="Test Compatibility", icon="LINKED")
    if wm.compat_title:
        level = wm.compat_title.split(": ")[-1].split(" ")[0]
        layout.label(text=wm.compat_title, icon={"INCOMPATIBLE": "CANCEL", "PROVISIONAL_SEMANTIC": "ERROR"}.get(
            level, "CHECKMARK"))
        if len(wm.compat_report):
            layout.template_list("ADM_UL_report", "adm_compat", wm, "compat_report", wm, "active_compat", rows=3)
            if 0 <= wm.active_compat < len(wm.compat_report):
                _wrap(layout.box().column(align=True), wm.compat_report[wm.active_compat].message)


def draw_rig_report(layout, context, arm):
    """Full validation list with per-issue bone/role and fixes (section 11)."""
    wm = context.window_manager.adm
    layout.operator("adm.validate_rig", icon="CHECKMARK")
    if not len(wm.rig_report):
        return
    layout.template_list("ADM_UL_report", "adm_rig", wm, "rig_report", wm, "active_rig_issue", rows=5)
    if 0 <= wm.active_rig_issue < len(wm.rig_report):
        it = wm.rig_report[wm.active_rig_issue]
        box = layout.box()
        col = box.column(align=True)
        if it.role:
            col.label(text=f"Role: {it.role}", icon="GROUP_BONE")
        if it.bone:
            row = col.row(align=True)
            row.label(text=f"Bone/Object: {it.bone}", icon="BONE_DATA")
            row.operator("adm.select_issue", text="", icon="RESTRICT_SELECT_OFF").bone = it.bone
        _wrap(col, it.message)
        if it.fix:
            op = box.operator("adm.rig_fix", text=f"Apply Fix: {it.fix}", icon="TOOL_SETTINGS")
            op.fix, op.role, op.bone = it.fix, it.role, it.bone


# ==================================================================================================
# sidebar panels
# ==================================================================================================
class _Side:
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "ADM"


class ADM_PT_tools(_Side, bpy.types.Panel):
    bl_label = "ADM Tools"
    bl_order = 0

    def draw_header(self, context):
        self.layout.label(icon="MOD_BUILD")

    def draw(self, context):
        lay = self.layout
        wm = context.window_manager.adm
        box = lay.box()
        box.label(text="Create", icon="ADD")
        col = box.column(align=True)
        col.operator("adm.create_model_root", icon="OUTLINER_OB_EMPTY")
        col.operator("adm.create_scene", icon="SCENE_DATA")
        col.operator("adm.create_terrain_heightmap", icon="MESH_GRID")
        row = col.row(align=True)
        row.operator("adm.create_collider", icon="MESH_ICOSPHERE")
        row.prop(wm, "collider_shape", text="")
        col.operator("adm.create_lod_group", icon="MOD_DECIM")
        col.operator("adm.generate_lods", icon="MOD_DECIM")
        col.operator("adm.create_attachment", icon="EMPTY_ARROWS")
        box = lay.box()
        box.label(text="Shader Test", icon="NODE_MATERIAL")
        box.operator("adm.create_edge_wear_harness", icon="NODE_MATERIAL")
        obj = context.object
        if obj is not None and obj.type == "MESH" and obj.active_material is not None:
            mat = obj.active_material
            if mat.adm.shader == "CORE" and mat.adm.shader_version == K.SHADER_PROFILE_EDGE_WEAR:
                from .shader_preview import PREVIEW_WEAR_AMOUNT
                if PREVIEW_WEAR_AMOUNT in obj:
                    box.prop(obj, f'["{PREVIEW_WEAR_AMOUNT}"]', text="Engine Wear Preview", slider=True)
                else:
                    box.operator("adm.enable_wear_preview")
                box.label(text="Preview only; not exported", icon="INFO")
        box = lay.box()
        box.label(text="Convert", icon="FILE_REFRESH")
        col = box.column(align=True)
        col.operator_menu_enum("adm.set_type", "adm_type", text="Set ADM Type", icon="OBJECT_DATA")
        col.operator("adm.convert_to_collider", icon="MOD_PHYSICS")
        col.operator("adm.convert_materials", icon="MATERIAL")
        box = lay.box()
        box.label(text="Files", icon="FILE")
        box.operator("export_scene.adm", text="Export", icon="EXPORT")
        row = box.row(align=True)
        row.operator("import_anim.adm_anim", text="Import Anim", icon="IMPORT")
        row.operator("export_anim.adm_anim", text="Export Anim", icon="EXPORT")


class ADM_PT_terrain_tools(_Side, bpy.types.Panel):
    bl_label = "Terrain Tools"
    bl_order = 1

    @classmethod
    def poll(cls, context):
        obj = context.active_object
        return obj is not None and obj.type == "MESH" \
            and ("adm_terrain_source_image" in obj or "adm_terrain_tile_id" in obj)

    def draw(self, context):
        obj = context.active_object
        layout = self.layout
        if "adm_terrain_tile_id" in obj:
            layout.label(text=f"Tile: {obj['adm_terrain_tile_id']}")
            layout.operator("adm.terrain_sync_borders", icon="SNAP_ON")
            layout.operator("adm.generate_lods", icon="MOD_DECIM")
            layout.operator("export_scene.adm", text="Export Tile", icon="EXPORT")
            layout.label(text="Use Export > All Model Roots for a tile set")
            return
        layout.label(text=f"Working grid: {obj.get('adm_terrain_samples_x', 0)} x "
                          f"{obj.get('adm_terrain_samples_y', 0)} samples")
        layout.label(text=f"Area: {obj.get('adm_terrain_width_m', 0):g} x "
                          f"{obj.get('adm_terrain_depth_m', 0):g} m")
        layout.operator("adm.terrain_preview_fixed_grid",
                        text="Regenerate Preview" if "adm_terrain_preview_settings" in obj
                        else "Preview Tiling", icon="MESH_GRID")
        if "adm_terrain_preview_settings" in obj:
            settings = obj["adm_terrain_preview_settings"]
            try:
                mode = json.loads(settings).get("mode", "FIXED").replace("_", " ").title()
            except (TypeError, ValueError):
                mode = "Terrain"
            layout.label(text=f"{mode} boundary preview is active", icon="HIDE_OFF")
            row = layout.row(align=True)
            row.operator("adm.terrain_apply_tiling", icon="CHECKMARK")
            row.operator("adm.terrain_cancel_preview", icon="CANCEL")
        layout.operator("adm.terrain_guide", text="Terrain Preparation Guide", icon="HELP")


class ADM_PT_object(_Side, bpy.types.Panel):
    bl_label = "Object"
    bl_order = 1

    @classmethod
    def poll(cls, context):
        return context.active_object is not None

    def draw_header(self, context):
        self.layout.label(icon=TYPE_ICON.get(context.active_object.adm.adm_type, "OBJECT_DATA"))

    def draw(self, context):
        obj = context.active_object
        if obj.type == "ARMATURE" and obj.mode == "POSE" and context.active_bone is not None:
            self.layout.label(text=f"Bone: {context.active_bone.name}", icon="BONE_DATA")
            draw_bone_props(self.layout, context, obj, obj.data.bones[context.active_bone.name])
            self.layout.separator()
        draw_object_props(self.layout, context, obj)


def draw_vertex_colors(layout, context, show_palette_picker=True):
    from .vertex_colors import DEFAULTS, VertexColorError, validate_layers
    from ..core import constants as K
    obj = context.object
    wm = context.window_manager.adm
    mat = obj.active_material
    if mat is not None:
        layout.prop(mat.adm, "shader", text="Shader")
        if mat.adm.shader not in ("CUSTOM", "INTERACTIVE"):
            layout.prop(mat.adm, "shader_version", text="Profile Version")
        key = mat.adm.shader_key()
        layout.label(text=f"Active profile: {key[0]}@{key[1]}", icon="NODE_MATERIAL")
    if wm.vertex_color_layer == "COLOR_0":
        layout.label(text="R: Tint  G: Normal  B: Reflectivity  A: Wetness")
    elif mat is not None and K.has_color1_profile(mat.adm.shader, mat.adm.shader_version) \
            and mat.adm.shader in K.COLOR1_CONTRACTS:
        for channel, effect in zip(K.SHADER_MASK_CHANNELS, K.COLOR1_CONTRACTS[mat.adm.shader]):
            layout.label(text=f"{channel}: {effect['label']}")
    else:
        layout.label(text="COLOR_1 is reserved for this shader version", icon="INFO")
    try:
        validate_layers(obj.data)
    except VertexColorError as exc:
        layout.label(text=str(exc), icon="ERROR")
        return
    for name in DEFAULTS:
        attr = obj.data.color_attributes.get(name)
        layout.label(text=f"{name}: {attr.domain} / {attr.data_type}" if attr else f"{name}: missing",
                     icon="CHECKMARK" if attr else "ERROR")
    layout.operator("adm.vertex_colors", text="Initialize Layers", icon="ADD").action = "INITIALIZE"
    if mat is not None and K.has_color1_profile(mat.adm.shader, mat.adm.shader_version) \
            and mat.adm.shader in K.COLOR1_CONTRACTS:
        layout.operator("adm.initialize_shader_masks", icon="ADD")
    layout.prop(wm, "vertex_color_scope")
    layout.operator("adm.vertex_colors", text="Reset Defaults", icon="LOOP_BACK").action = "RESET"
    row = layout.row(align=True)
    row.prop(wm, "vertex_color_layer", text="")
    row.operator("adm.vertex_colors", text="Make Active", icon="COLOR").action = "ACTIVE"
    layout.prop(wm, "vertex_color_channel")
    layout.prop(wm, "vertex_color_intensity")
    row = layout.row(align=True)
    for i, channel in enumerate("RGBA"):
        sub = row.row()
        sub.enabled = wm.vertex_color_channel in {"RGBA", channel}
        sub.prop(wm, "vertex_color_values", index=i, text=channel)
    row = layout.row(align=True)
    row.operator("adm.vertex_colors", text="Fill", icon="ADD").action = "FILL"
    row.operator("adm.vertex_colors", text="Clear", icon="REMOVE").action = "CLEAR"
    row.operator("adm.vertex_colors", text="Invert", icon="ARROW_LEFTRIGHT").action = "INVERT"
    layout.operator("adm.vertex_colors", text="Apply Channels", icon="BRUSH_DATA").action = "APPLY"
    layout.prop(wm, "vertex_color_preview")
    if obj.data.users > 1:
        layout.label(text="Shared mesh: edits affect all its users", icon="ERROR")
    if mat is None:
        layout.label(text="Assign a material to enable vertex-control preview", icon="INFO")
        return
    if show_palette_picker:
        layout.prop(mat.adm, "vertex_controls_enabled")
        layout.template_ID(mat.adm, "vertex_tint_palette", new="image.new", open="image.open")
    palette = mat.adm.vertex_tint_palette
    if palette is None:
        layout.label(text="Choose a Tint Palette image (1-5 px high) for swatches", icon="INFO")
        return
    if not 1 <= palette.size[1] <= 5 or palette.size[0] < 1 or palette.channels != 4:
        layout.label(text="Tint Palette must be an RGBA image 1-5 px high", icon="ERROR")
        return
    if palette.size[1] > 1:
        layout.label(text="Only the top row is used as the palette", icon="INFO")
    layout.operator("adm.tint_palette_refresh", icon="FILE_REFRESH")
    if len(mat.adm.tint_palette_entries) != palette.size[0]:
        layout.label(text="Refresh Palette to load its current swatches", icon="INFO")
        return
    layout.template_list("ADM_UL_tint_palette", "", mat.adm, "tint_palette_entries",
                         mat.adm, "active_tint_entry", rows=3)
    layout.label(text="R stores a normalized index, not the swatch RGB")
    layout.label(text="Palette edits apply only to faces using the active material")
    layout.operator("adm.vertex_colors", text="Apply Palette to R", icon="COLOR").action = "TINT"


class ADM_PT_vertex_colors(_Side, bpy.types.Panel):
    bl_label = "Vertex Colors"
    bl_parent_id = "ADM_PT_object"
    bl_options = {"DEFAULT_CLOSED"}

    @classmethod
    def poll(cls, context):
        obj = context.object
        return obj is not None and obj.type == "MESH" and obj.adm.adm_type != "COLLIDER"

    def draw(self, context):
        draw_vertex_colors(self.layout, context)


class ADM_PT_skeleton(_Side, bpy.types.Panel):
    bl_label = "ADM Skeleton & Animation"
    bl_order = 2
    bl_options = {"DEFAULT_CLOSED"}

    @classmethod
    def poll(cls, context):
        return active_armature(context) is not None

    def draw_header(self, context):
        self.layout.label(icon="ARMATURE_DATA")

    def draw(self, context):
        draw_skeleton(self.layout, context, active_armature(context))


class _SkelSub(_Side):
    bl_parent_id = "ADM_PT_skeleton"
    bl_options = {"DEFAULT_CLOSED"}
    drawer = None

    def draw(self, context):
        type(self).drawer(self.layout, context, active_armature(context))


class ADM_PT_skel_roles(_SkelSub, bpy.types.Panel):
    bl_label = "Role Mapping"
    drawer = staticmethod(draw_role_mapping)


class ADM_PT_skel_reference(_SkelSub, bpy.types.Panel):
    bl_label = "Reference Pose"
    drawer = staticmethod(draw_reference)


class ADM_PT_ik(_SkelSub, bpy.types.Panel):
    bl_label = "IK Chains"
    drawer = staticmethod(draw_ik)


class ADM_PT_skel_sockets(_SkelSub, bpy.types.Panel):
    bl_label = "Sockets"
    drawer = staticmethod(draw_sockets)


class ADM_PT_skel_skin(_SkelSub, bpy.types.Panel):
    bl_label = "Skinning"
    drawer = staticmethod(draw_skinning)


class ADM_PT_skel_anim(_SkelSub, bpy.types.Panel):
    bl_label = "Animation Libraries & Compatibility"
    drawer = staticmethod(draw_anim_compat)


class ADM_PT_skel_report(_SkelSub, bpy.types.Panel):
    bl_label = "Rig Validation Report"
    drawer = staticmethod(draw_rig_report)


class ADM_PT_face(_Side, bpy.types.Panel):
    bl_label = "Face & Expressions"
    bl_order = 3
    bl_options = {"DEFAULT_CLOSED"}

    @classmethod
    def poll(cls, context):
        return context.active_object is not None and find_model_root(context.active_object) is not None

    def draw_header(self, context):
        self.layout.label(icon="SHAPEKEY_DATA")

    def draw(self, context):
        lay = self.layout
        root = find_model_root(context.active_object)
        p = root.adm
        lay.prop(p, "face_enabled")
        row = lay.row(align=True)
        row.operator("adm.add_arkit_shape_keys", icon="SHAPEKEY_DATA")
        row.operator("adm.auto_bind_face", icon="LINKED", text="Auto-Bind")
        bound = len({b.channel for b in p.face_bindings})
        lay.label(text=f"ARKit channels bound: {bound}/52", icon="CHECKMARK" if bound == 52 else "INFO")
        row = lay.row()
        row.template_list("ADM_UL_face_bindings", "", p, "face_bindings", p, "active_face_binding", rows=4)
        _list_buttons(row, "root", "face_bindings", "active_face_binding")


class ADM_PT_expressions(_Side, bpy.types.Panel):
    bl_label = "Expressions"
    bl_parent_id = "ADM_PT_face"

    def draw(self, context):
        lay = self.layout
        p = find_model_root(context.active_object).adm
        row = lay.row()
        row.template_list("ADM_UL_expressions", "", p, "expressions", p, "active_expression", rows=3)
        _list_buttons(row, "root", "expressions", "active_expression")
        if 0 <= p.active_expression < len(p.expressions):
            ex = p.expressions[p.active_expression]
            col = lay.column()
            col.use_property_split = True
            col.prop(ex, "name")
            col.prop(ex, "group")
            col.prop(ex, "priority")
            row = lay.row()
            row.template_list("ADM_UL_expression_bindings", "", ex, "bindings", ex, "active_binding", rows=3)
            _list_buttons(row, "expression", "bindings", "active_binding")
            lay.operator("adm.expression_key", icon="KEYFRAME").name = ex.name


class ADM_PT_animation(_Side, bpy.types.Panel):
    bl_label = "Animation Libraries"
    bl_order = 5
    bl_options = {"DEFAULT_CLOSED"}

    def draw_header(self, context):
        self.layout.label(icon="ACTION")

    def draw(self, context):
        lay = self.layout
        s = context.scene.adm_anim
        row = lay.row()
        row.template_list("ADM_UL_libraries", "", s, "libraries", s, "active_library", rows=2)
        _list_buttons(row, "scene", "libraries", "active_library")
        lay.operator("import_anim.bvh_adm", text="Import BVH Animation", icon="IMPORT")
        lay.operator("import_anim.mixamo_fbx", text="Import Mixamo Animation", icon="IMPORT")
        lib = _active_library(context)
        if lib is None:
            lay.label(text="Add a library to author .adm_anim clips", icon="INFO")
            return
        col = lay.column()
        col.use_property_split = True
        col.use_property_decorate = False
        col.prop(lib, "lib_id")
        col.prop(lib, "target")
        if lib.target == "MODEL_ANY":
            col.prop(lib, "armature", text="Rig (Optional)")
            r = col.row()
            r.enabled = False
            r.label(text=f"Target profile: {K.MODEL_ANY_PROFILE} (semantic)")
        elif lib.target == "COMPONENTS":
            col.prop(lib, "model_root")
            col.prop(lib, "component_profile")
            r = col.row()
            r.enabled = False
            r.label(text=f"Target profile: {lib.component_profile} (semantic)")
        else:
            col.prop(lib, "armature")
            col.prop(lib, "binding")
        if lib.armature is not None and lib.target == "RIG":
            r = col.row()
            r.enabled = False
            r.label(text=f"Target profile: {lib.armature.data.adm.profile_id}")
        col.prop(lib, "title")
        col.prop(lib, "description")
        col.prop(lib, "language")
        col.prop(lib, "tags")
        sub = lay.column()
        sub.use_property_split = True
        hdr, body = sub.panel("adm_lib_meta", default_closed=True)
        hdr.label(text="Distribution & Motion")
        if body is not None:
            for k in ("author", "license", "revision", "namespace"):
                body.prop(lib, k)
            if lib.binding == "SEMANTIC" and lib.target == "RIG":
                body.prop(lib, "use_motion_scale")
                rr = body.row()
                rr.enabled = lib.use_motion_scale
                rr.prop(lib, "source_height")
                body.prop(lib, "root_motion_from_hips")
        lay.separator()
        row = lay.row()
        row.template_list("ADM_UL_clips", "", lib, "clips", lib, "active_clip", rows=4)
        col = _list_buttons(row, "library", "clips", "active_clip", move=True)
        col.separator()
        col.operator("adm.clips_from_actions", icon="IMPORT", text="")
        clip = _active_clip(context)
        if clip is None:
            return
        col = lay.column()
        col.use_property_split = True
        col.use_property_decorate = False
        col.prop(clip, "clip_id")
        col.prop(clip, "action")
        col.prop(clip, "use_action_range")
        r = col.row(align=True)
        r.enabled = not clip.use_action_range
        r.prop(clip, "frame_start")
        r.prop(clip, "frame_end")
        col.prop(clip, "fps")
        col.prop(clip, "title")
        col.prop(clip, "description")
        if not clip.description.strip():
            col.label(text="Description is required (never auto-generated)", icon="ERROR")
        col.prop(clip, "language")
        col.prop(clip, "tags")
        col.prop(clip, "loop")
        col.prop(clip, "root_motion")
        if clip.root_motion == "EXTRACT" and lib.binding == "EXACT" and lib.armature is not None:
            col.prop_search(clip, "root_bone", lib.armature.data, "bones")
        row = lay.row(align=True)
        row.scale_y = 1.3
        row.operator("adm.play_clip", icon="PLAY")
        row = lay.row(align=True)
        row.operator("adm.validate_library", icon="CHECKMARK")
        row.operator("export_anim.adm_anim", icon="EXPORT", text="Export")
        hdr, body = lay.panel("adm_clip_events", default_closed=True)
        hdr.label(text=f"Events ({len(clip.events)})")
        if body is not None:
            row = body.row()
            row.template_list("ADM_UL_events", "", clip, "events", clip, "active_event", rows=3)
            _list_buttons(row, "clip", "events", "active_event")
            body.operator("adm.events_from_markers", icon="MARKER_HLT")
            if 0 <= clip.active_event < len(clip.events):
                body.prop(clip.events[clip.active_event], "payload")


class ADM_PT_validation(_Side, bpy.types.Panel):
    bl_label = "Validation"
    bl_order = 6

    def draw_header(self, context):
        self.layout.label(icon="CHECKMARK")

    def draw(self, context):
        lay = self.layout
        wm = context.window_manager.adm
        row = lay.row(align=True)
        row.operator("adm.validate_model", icon="CHECKMARK")
        row.operator("adm.validate_file", icon="FILE_TICK", text="File…")
        if wm.report_title:
            nerr = sum(1 for r in wm.report if r.severity == "ERROR")
            nwarn = sum(1 for r in wm.report if r.severity == "WARNING")
            row = lay.row()
            row.label(text=wm.report_title, icon="CANCEL" if nerr else "CHECKMARK")
            row.label(text=f"{nerr} errors · {nwarn} warnings")
            row.operator("adm.clear_report", icon="X", text="")
            if len(wm.report):
                lay.template_list("ADM_UL_report", "", wm, "report", wm, "active_report", rows=4)
                if 0 <= wm.active_report < len(wm.report):
                    it = wm.report[wm.active_report]
                    box = lay.box()
                    col = box.column(align=True)
                    if it.path:
                        col.label(text=it.path, icon="RNA")
                    _wrap(col, it.message)


def _wrap(layout, text, width=48):
    line = ""
    for word in text.split():
        if len(line) + len(word) + 1 > width:
            layout.label(text=line)
            line = word
        else:
            line = (line + " " + word).strip()
    if line:
        layout.label(text=line)


# ==================================================================================================
# properties editor panels
# ==================================================================================================
class ADM_PT_object_properties(bpy.types.Panel):
    bl_label = "ADM"
    bl_space_type = "PROPERTIES"
    bl_region_type = "WINDOW"
    bl_context = "object"

    @classmethod
    def poll(cls, context):
        return context.object is not None

    def draw(self, context):
        draw_object_props(self.layout, context, context.object)


class ADM_PT_bone_properties(bpy.types.Panel):
    bl_label = "ADM"
    bl_space_type = "PROPERTIES"
    bl_region_type = "WINDOW"
    bl_context = "bone"

    @classmethod
    def poll(cls, context):
        return context.object is not None and context.object.type == "ARMATURE" and context.bone is not None

    def draw(self, context):
        draw_bone_props(self.layout, context, context.object, context.bone)


class ADM_PT_armature_properties(bpy.types.Panel):
    bl_label = "ADM Skeleton"
    bl_space_type = "PROPERTIES"
    bl_region_type = "WINDOW"
    bl_context = "data"

    @classmethod
    def poll(cls, context):
        return context.object is not None and context.object.type == "ARMATURE"

    def draw(self, context):
        draw_skeleton(self.layout, context, context.object)
        for key, label, fn in (("adm_arm_roles", "Role Mapping", draw_role_mapping),
                               ("adm_arm_ref", "Reference Pose", draw_reference),
                               ("adm_arm_ik", "IK Chains", draw_ik),
                               ("adm_arm_sockets", "Sockets", draw_sockets),
                               ("adm_arm_skin", "Skinning", draw_skinning),
                               ("adm_arm_report", "Rig Validation Report", draw_rig_report)):
            hdr, body = self.layout.panel(key, default_closed=True)
            hdr.label(text=label)
            if body is not None:
                fn(body, context, context.object)


class ADM_PT_material_properties(bpy.types.Panel):
    bl_label = "ADM"
    bl_space_type = "PROPERTIES"
    bl_region_type = "WINDOW"
    bl_context = "material"

    @classmethod
    def poll(cls, context):
        return context.material is not None

    def draw(self, context):
        draw_material(self.layout, context, context.material)


def _vec_prop(layout, owner, attr, n, text=""):
    if n == 1:
        layout.prop(owner, attr, index=0, text=text)
        return
    row = layout.row(align=True)
    for i in range(n):
        row.prop(owner, attr, index=i, text=text if i == 0 else "")


def _uv_layer_names(context):
    ob = context.object
    return [layer.name for layer in ob.data.uv_layers] if ob is not None and ob.type == "MESH" else []


def draw_texture_slots(lay, context, mat):
    """Sollumz-style texture parameter list for the portable PBR record."""
    from . import materials as M
    p = mat.adm
    box = lay.box()
    title = "Texture Parameters" if p.shader == "CORE" else "Texture Parameters (portable PBR fallback)"
    box.label(text=title, icon="TEXTURE")
    if M.principled_of(mat) is None:
        box.label(text="No Principled BSDF: use Convert Materials To ADM", icon="ERROR")
        return
    uv_names = _uv_layer_names(context)
    for sid, label, key, _nc, icon in M.TEXTURE_SLOTS:
        state, node = M.slot_state(mat, sid)
        col = box.column(align=True)
        head = col.row(align=True)
        head.label(text=label, icon=icon)
        head.operator("adm.material_texture_open", text="", icon="FILE_FOLDER").slot = sid
        if state == "CUSTOM":
            head.label(text="custom node setup", icon="NODETREE")
            for src in M.custom_source_candidates(mat, sid)[:3]:
                op = col.operator("adm.material_texture_adopt", icon="IMPORT",
                                  text=f"Use {src.label + ': ' if src.label else ''}{src.image.name}")
                op.slot, op.node = sid, src.name
            col.template_ID(p, "pick_" + sid.lower(), new="image.new", open="image.open")
            col.label(text="Picking a texture replaces the custom setup (nodes are kept)", icon="INFO")
            continue
        if node is None:
            col.template_ID(p, "pick_" + sid.lower(), new="image.new", open="image.open")
            continue
        head.operator("adm.material_texture_clear", text="", icon="X").slot = sid
        if node.image is not None:
            col.label(text=f"Current: {node.image.name}", icon="IMAGE_DATA")
        col.template_ID(p, "pick_" + sid.lower(), new="image.new", open="image.open")
        if node.image is None:
            col.label(text="Empty slot: pick an image or remove it", icon="ERROR")
        row = col.row(align=True)
        uvi = M.slot_uv_index(node, uv_names)
        for i in (0, 1):
            op = row.operator("adm.material_texture_uv", text=f"UV{i}", depress=uvi == i)
            op.slot, op.index = sid, i
        row.prop(node, "interpolation", text="")
        row.prop(node, "extension", text="")
        sub = col.column(align=True)
        sub.use_property_split = True
        sub.use_property_decorate = False
        bsdf = M.principled_of(mat)
        if sid == "BASE_COLOR":
            linked = M.slot_alpha_linked(mat)
            r = sub.row(align=True)
            r.operator("adm.material_texture_alpha", text="Alpha From Texture", icon="IMAGE_RGB_ALPHA",
                       depress=linked).use = not linked
        elif sid == "METALLIC_ROUGHNESS":
            for target in ("roughness", "metallic"):
                r = sub.row(align=True)
                r.enabled = M.pbr_channel_settings(mat, target.title()) is not None
                r.prop(p, f"pbr_{target}_channel", text=target.title())
                r.prop(p, f"pbr_{target}_invert", text="Invert")
        elif sid == "NORMAL":
            nm = M.normal_map_node(mat)
            if nm is not None:
                sub.prop(nm.inputs["Strength"], "default_value", text="Scale")
        elif sid == "OCCLUSION":
            sub.prop(p, "occlusion_strength", text="Strength")
        elif sid == "EMISSIVE":
            sub.prop(bsdf.inputs["Emission Strength"], "default_value", text="Strength")
    if uv_names and len(uv_names) < 2:
        box.label(text="UV1 needs a second UV map on the mesh", icon="INFO")
    if any(M.is_preview_node(node) for node in mat.node_tree.nodes):
        box.operator("adm.material_refresh_preview", icon="FILE_REFRESH")
        box.label(text="Refresh after manual node or sampler changes", icon="INFO")


# Short how-to shown under the shader selector (what the masks do and which UV they use).
PROFILE_HINTS = {
    "BRICK": ("Base Color texture = bricks. mortar_mask: white = mortar joint, black = brick",
              "(red channel, sampled at UV × uv_scale like Base Color). Mortar uses mortar_color",
              "and mortar_roughness. dirt_mask (plain UV): white darkens to 35 %."),
    "CONCRETE": ("detail_texture/detail_normal tile at UV × detail_scale and multiply the base.",
                 "dirt_mask red × dirt_amount darkens towards 35 %."),
    "ROOF": ("detail_mask red × weather_amount blends Base Color towards weather_tint.",),
    "BARK": ("uv_scale tiles every bark texture. moss_mask red × moss_amount darkens to 45 %.",),
    "ROCK": ("detail_texture/detail_normal: object-space triplanar (no UVs needed),",
             "frequency = triplanar_scale × detail_scale. moss_mask (UV) darkens to 40 %."),
    "TERRAIN_4": ("blend_mask RGBA = weights of layers 0-3 (normalized).",
                  "Set layer0_texture below; the PBR Base Color is only a fallback.",
                  "Metallic/roughness maps multiply their layer factors; use metallic 1 for full map."),
    "TWO_LAYER": ("blend_mask red: black = layer 0, white = layer 1; absent = layer 0.",
                  "Each layer has independent color, normal, metallic and roughness maps."),
    "GLASS": ("Color = mix(glass_tint, reflection_tint, Fresnel); alpha from transparency.",),
    "WATER": ("Color = mix(water_tint, white, Fresnel); uv_velocity scrolls core textures.",),
}


def _draw_param_row(box, v, prm, typ, label=None, *, custom=False):
    r = box.row(align=True)
    r.prop(v, "use", text="")
    sub = r.row(align=True)
    sub.active = v.use
    sub.label(text=v.name if label is None else label)
    if typ == "F32":
        sub.prop(v, "value_f", text="")
    elif typ in ("VEC2", "VEC3", "VEC4"):
        _vec_prop(sub, v, "value_vec", K.SHADER_NUMERIC_DIMS[typ])
    elif typ == "BOOL":
        sub.prop(v, "value_bool", text="")
    elif typ == "ENUM":
        sub.prop(v, "value_enum_custom" if custom else "value_enum", text="")
        if custom and v.use and v.value_enum_custom not in prm.get("values", []):
            box.label(text="Value must match an entry in the shader definition", icon="ERROR")
    if prm.get("animatable"):
        r.operator("adm.material_key_param", icon="KEYFRAME", text="").name = v.name


def _shader_param_groups(shader, version, names):
    """Partition known official layers and COLOR_1 effects without changing custom schemas."""
    remaining = list(names)
    groups = []

    def add_group(identifier, label, prefix):
        order = ("strength", "texture", "base_color", "color", "normal",
                 "metallic_texture", "metallic", "metallic_channel", "metallic_invert",
                 "roughness_texture", "roughness", "roughness_channel", "roughness_invert",
                 "emissive", "value")
        selected = [prefix + suffix for suffix in order if prefix + suffix in remaining]
        selected.extend(name for name in remaining if name.startswith(prefix) and name not in selected)
        if selected:
            groups.append((identifier, label, prefix, selected))
            remaining[:] = [name for name in remaining if name not in selected]

    if shader in ("TERRAIN_4", "TWO_LAYER") or (
            shader == "LAYERED" and (version == K.SHADER_PROFILE_V2
                                     or (K.OFFICIAL_SHADER_IDS.get(shader), version)
                                     in K.SHADER_LAYERED_HEIGHT_COUNTS)):
        for i in range(2 if shader == "TWO_LAYER" else 4):
            add_group(f"layer_{i}", f"Layer {i}", f"layer{i}_")
    if K.has_color1_profile(shader, version):
        for channel, effect in zip(K.SHADER_MASK_CHANNELS, K.COLOR1_CONTRACTS.get(shader, ())):
            add_group(f"color1_{channel.lower()}", f"COLOR_1 {channel} - {effect['label']}",
                      f"color1_{channel.lower()}_")
    return groups, remaining


def _draw_shader_texture(box, p, v, prm, label=None, show_channel_options=False):
    c = box.column(align=True)
    r = c.row(align=True)
    r.prop(v, "use", text="")
    r.label(text=v.name if label is None else label)
    r.prop(v, "tex_coord", text="UV")
    r.operator("adm.material_shader_texture_open", text="", icon="FILE_FOLDER").name = v.name
    c.template_ID(v, "image", new="image.new", open="image.open")
    if show_channel_options:
        prefix = v.name[:-len("_texture")]
        channel = p.params.get(prefix + "_channel")
        invert = p.params.get(prefix + "_invert")
        if channel is not None and invert is not None:
            options = c.row(align=True)
            options.prop(channel, "texture_channel", text="Channel")
            options.prop(invert, "texture_invert", text="Invert")
    if label is None and prm.get("description"):
        c.label(text=prm["description"])
    if v.name == "mortar_mask":
        c.operator("adm.material_generate_mortar_mask", icon="MOD_BUILD")


def _draw_shader_params(layout, p, params):
    available = {v.name: v for v in p.params if v.name in params}
    groups, remaining = _shader_param_groups(p.shader, p.shader_version, available)
    paired_options = set()
    if p.shader != "CUSTOM":
        for name in available:
            if name.endswith(("_metallic_texture", "_roughness_texture",
                              "_ao_texture", "_height_texture")):
                prefix = name[:-len("_texture")]
                options = (prefix + "_channel", prefix + "_invert")
                if all(option in available and option in params for option in options):
                    paired_options.update(options)

    labels = {
        "strength": "Strength", "texture": "Albedo", "base_color": "Color factor",
        "color": "Color factor", "normal": "Normal", "metallic_texture": "Metallic",
        "metallic": "Metallic factor", "roughness_texture": "Roughness",
        "roughness": "Roughness factor", "ao_texture": "Ambient occlusion",
        "ao_strength": "AO strength", "height_texture": "Height",
        "height_scale": "Height scale", "height_bias": "Height bias",
        "parallax_scale": "Parallax scale", "emissive": "Emissive", "value": "Value",
    }

    def draw_names(layout, names, prefix=""):
        for name in names:
            if name in paired_options:
                continue
            v, prm = available[name], params[name]
            label = labels.get(name[len(prefix):], name) if prefix else None
            if prm.get("type") == "TEXTURE":
                _draw_shader_texture(layout, p, v, prm, label,
                                     name[:-len("_texture")] + "_channel" in paired_options)
                if prefix and name.endswith(("_metallic_texture", "_roughness_texture")):
                    factor_name = name[:-len("_texture")]
                    factor = available.get(factor_name)
                    default = params.get(factor_name, {}).get("default")
                    if factor is not None and v.use and v.image is not None \
                            and (factor.value_f if factor.use else default) == 0:
                        warning = layout.row(align=True)
                        warning.label(text="Map has zero effect", icon="ERROR")
                        warning.operator("adm.material_set_map_factor", text="Set Factor to 1").name = factor_name
            else:
                _draw_param_row(layout, v, prm, prm.get("type"), label, custom=p.shader == "CUSTOM")

    if p.shader in ("TERRAIN_4", "TWO_LAYER") and any(name in available for name in ("blend_mask", "uv_scale")):
        header, body = layout.panel("adm_shader_blend_tiling", default_closed=False)
        header.label(text="Blend & Tiling")
        if body is not None:
            if "blend_mask" in available:
                body.label(text=("RGBA: R/G/B/A = Layers 0/1/2/3" if p.shader == "TERRAIN_4"
                                 else "Red: black = Layer 0; white = Layer 1"))
                if p.shader == "TERRAIN_4" and p.shader_version == K.SHADER_PROFILE_V2:
                    body.label(text="Mask multiplies COLOR_1; zero weights select Layer 0", icon="INFO")
                else:
                    body.label(text="No mask: Layer 0", icon="INFO")
                _draw_shader_texture(body, p, available["blend_mask"], params["blend_mask"], "Blend mask")
            if "uv_scale" in available:
                scale = available["uv_scale"]
                row = body.row(align=True)
                row.prop(scale, "use", text="")
                row.label(text="UV tiling")
                for i in range(4 if p.shader == "TERRAIN_4" else 2):
                    row = body.row(align=True)
                    row.active = scale.use
                    row.prop(scale, "value_vec", index=i, text=f"Layer {i}")
        remaining = [name for name in remaining if name not in ("blend_mask", "uv_scale")]

    if groups:
        layout.label(text="Shader layers and effects", icon="TEXTURE")
        layout.label(text="Checkboxes enable overrides", icon="INFO")
        for index, (identifier, title, prefix, names) in enumerate(groups):
            header, body = layout.panel(f"adm_shader_{identifier}", default_closed=index != 0)
            header.label(text=title)
            if body is not None:
                if prefix + "metallic_texture" in names:
                    body.label(text="Maps multiply factors; metallic defaults to 0", icon="INFO")
                draw_names(body, names, prefix)

    tex = [name for name in remaining if params[name].get("type") == "TEXTURE"]
    val = [name for name in remaining if params[name].get("type") != "TEXTURE"
           and name not in paired_options]
    if tex:
        tb = layout.box()
        tb.label(text="Shader Texture Parameters", icon="TEXTURE")
        draw_names(tb, tex)
    if val:
        vb = layout.box()
        vb.label(text="Shader Value Parameters", icon="PROPERTIES")
        vb.label(text="Editing a value enables its Override checkbox", icon="INFO")
        draw_names(vb, val)


def draw_material_system_authoring(layout, mat):
    from .materials import MATERIAL_SYSTEM_DATA
    from ..core.material_system import evaluate_material_system_capabilities

    header, body = layout.panel("adm_material_system_authoring", default_closed=True)
    header.label(text="Material System (ADM_material_system_v1)", icon="MATERIAL")
    if body is None:
        return

    row = body.row(align=True)
    row.prop(mat.adm, "material_system_preset", text="Preset")
    row.operator("adm.material_system_apply_preset", text="Apply", icon="PRESET")

    row = body.row(align=True)
    row.prop(mat.adm, "material_system_family", text="Family")
    row.operator("adm.material_system_init_family", text="Init", icon="ADD")

    if MATERIAL_SYSTEM_DATA not in mat:
        body.label(text="No ADM_material_system_v1 payload attached.", icon="INFO")
        return

    try:
        payload = json.loads(mat[MATERIAL_SYSTEM_DATA])
        fam = payload.get("family", {})
        box = body.box()
        top = box.row(align=True)
        top.label(text=f"Family: {fam.get('id', '?')}@{fam.get('version', '?')}", icon="SHADING_RENDERED")
        top.operator("adm.material_system_clear", text="", icon="X")

        cap = evaluate_material_system_capabilities(payload)
        box.label(text=f"Capability: {cap['overallStatus']}", icon="CHECKMARK" if cap["overallStatus"] == "FULLY_IMPLEMENTED" else "INFO")

        if "layers" in fam:
            box.label(text=f"Active Layers: {len(fam['layers'])} ({', '.join(l['id'] for l in fam['layers'])})")

        add_row = box.row(align=True)
        add_row.prop(mat.adm, "material_system_add_feature", text="Feature")
        add_row.operator("adm.material_system_add_feature", text="Add", icon="ADD")

        for feat in payload.get("features", ()):
            frow = box.row(align=True)
            frow.label(text=f"{feat['instanceId']} · {feat['id'].replace('adm.feature.', '')}")
            op = frow.operator("adm.material_system_remove_feature", text="", icon="TRASH")
            op.instance_id = feat["instanceId"]

        diag = mat.get("_adm_material_system_preview_diagnostic", "")
        if diag:
            dbox = body.box()
            dbox.label(text=f"Preview note: {diag[:120]}", icon="INFO")
    except Exception as exc:
        err = body.row()
        err.alert = True
        err.label(text=f"Invalid material-system data: {exc}", icon="ERROR")


def draw_material_system_animation(layout, mat):
    from .materials import MATERIAL_SYSTEM_DATA

    if MATERIAL_SYSTEM_DATA not in mat:
        return
    header, body = layout.panel("adm_material_system_animation", default_closed=True)
    header.label(text="Material-System Animation", icon="ANIM")
    if body is None:
        return
    body.label(text="These values drive the preview; key them to export animation.")
    if not mat.adm.animation_id.strip():
        body.label(text="Set an Animation ID before creating stable parameter targets", icon="ERROR")
        body.operator("adm.material_auto_animation_id", icon="FILE_REFRESH")
        return
    from . import material_anim
    try:
        targets = material_anim.material_system_animation_targets(mat)
        for target, definition, _authored in targets:
            entry, definition = material_anim.ensure_material_system_animation_value(mat, target)
            scope = target["scope"]
            if scope == "family":
                owner = "family"
            elif scope == "layer":
                owner = "layer:" + target["layerId"]
            else:
                owner = "feature:" + target["instanceId"]
            row = body.row(align=True)
            row.label(text=f"{owner} · {target['parameterId']}")
            kind = definition["type"]
            if kind == "F32":
                row.prop(entry, "value_f", text="")
            elif kind in ("VEC2", "VEC3", "VEC4"):
                for index in range(K.SHADER_NUMERIC_DIMS[kind]):
                    row.prop(entry, "value_vec", index=index, text="" if index else "")
            elif kind == "BOOL":
                row.prop(entry, "value_bool", text="")
            elif kind == "ENUM":
                row.prop(entry, "value_enum", text="")
            key = row.operator("adm.material_key_system_param", text="", icon="KEYFRAME")
            key.target_json = json.dumps(target, sort_keys=True, separators=(",", ":"))
        if not targets:
            body.label(text="No registry-declared animatable parameters for this material.")
    except (TypeError, ValueError, KeyError, json.JSONDecodeError) as exc:
        warning = body.row()
        warning.alert = True
        warning.label(text=f"Material-system controls unavailable: {exc}", icon="ERROR")


def draw_material(lay, context, mat):
    from .materials import scene_shader_registry
    p = mat.adm
    missing_images = mat.get("adm_incomplete_textures", ())
    if missing_images:
        warning = lay.box()
        warning.alert = True
        warning.label(text="Material is incomplete: external textures are unavailable", icon="ERROR")
        for uri in missing_images:
            warning.label(text=str(uri), icon="IMAGE_DATA")
    col = lay.column()
    col.use_property_split = True
    col.use_property_decorate = False
    alpha_mode_row = col.row()
    alpha_mode_row.enabled = p.shader not in ("CUTOUT", "DECAL", "GLASS", "FOLIAGE", "WATER")
    alpha_mode_row.prop(p, "alpha_mode")
    if p.alpha_mode in {"MASK", "AUTO"}:
        col.prop(p, "alpha_cutoff")
    lay.operator("adm.convert_materials", icon="MATERIAL")

    box = lay.box()
    box.label(text="Shader", icon="NODE_MATERIAL")
    col = box.column()
    col.use_property_split = True
    col.use_property_decorate = False
    if p.shader == "CUTOUT":
        col.prop(p, "shader")
        col.label(text="Alpha Mode: Mask (required by this profile)", icon="INFO")
    elif p.shader == "DECAL":
        col.prop(p, "shader")
        col.label(text="Alpha Mode: Blend (required by this profile)", icon="INFO")
    elif p.shader in ("GLASS", "WATER"):
        col.prop(p, "shader")
        col.label(text="Alpha Mode: Blend (required by this profile)", icon="INFO")
    elif p.shader == "FOLIAGE":
        col.prop(p, "shader")
        col.label(text="Mask alpha and two-sided rendering are required", icon="INFO")
    else:
        col.prop(p, "shader")
    if p.shader not in ("CUSTOM", "INTERACTIVE"):
        col.prop(p, "shader_version")
    if p.shader_key() in K.SHADER_LAYERED_HEIGHT_COUNTS:
        col.label(text="AO is previewed as diffuse-color darkening; parallax/POM UV offsets are not previewed",
                  icon="INFO")
    if p.shader == "LAYERED" and p.shader_version == "1.0.0":
        col.label(text="Viewport: layered preview (ADM Preview nodes, not exported)", icon="INFO")
    elif p.shader == "EMISSIVE":
        col.label(text="Uses the portable PBR Emissive Factor and Texture", icon="INFO")
    elif p.shader == "DECAL":
        col.label(text="Mesh overlay; uses ADM straight-alpha compositing", icon="INFO")
    elif p.shader == "INTERACTIVE":
        col.label(text="Static PBR fallback preview; runtime image is supplied by the engine", icon="INFO")
        col.label(text="Assign surface ID and UV to selected faces in Object properties", icon="INFO")
    elif p.shader == "CUSTOM":
        col.label(text="SHADER_FALLBACK: portable PBR preview", icon="INFO")
    elif p.shader not in ("CORE", "LAYERED", "CUTOUT", "EMISSIVE", "DECAL"):
        from .materials import has_profile_preview
        from .shader_preview import APPROXIMATE
        if not has_profile_preview(p.shader):
            col.label(text="SHADER_FALLBACK: profile data retained; preview uses portable PBR", icon="INFO")
        else:
            col.label(text="Viewport: ADM profile preview (ADM Preview nodes, not exported)", icon="INFO")
            if p.shader in APPROXIMATE:
                col.label(text="Light-dependent lobe is approximated with Principled BSDF", icon="ERROR")
            col.label(text="Export: portable PBR fallback + shader parameters", icon="EXPORT")
        for line in PROFILE_HINTS.get(p.shader, ()):
            col.label(text=line)
        if p.shader == "TERRAIN_4":
            col.operator("adm.terrain_guide", icon="INFO")
            col.operator("adm.material_terrain_from_pbr", icon="IMPORT")
        col.operator("adm.material_refresh_preview", icon="FILE_REFRESH")
    if p.shader == "CUSTOM":
        col.prop_search(p, "custom_shader", context.scene.adm_anim, "shaders", icon="SCRIPT")
    row = col.row(align=True)
    row.prop(p, "animation_id")
    row.operator("adm.material_auto_animation_id", icon="FILE_REFRESH", text="")
    if p.shader != "CORE" and not p.animation_id.strip():
        col.label(text="Shader materials need an Animation ID", icon="ERROR")

    registry = scene_shader_registry(context.scene)
    if p.shader == "LAYERED" and p.shader_version == "1.0.0":
        r = col.row(align=True)
        r.prop(p, "layer_factor")
        r.operator("adm.material_key_param", icon="KEYFRAME", text="").name = "layer_factor"
        col.prop(p, "layer_mask")
        if p.layer_mask is not None:
            col.prop(p, "layer_mask_uv")
        col.prop(p, "layers_required")
        for label, rec in (("Base Layer", p.layer_base), ("Overlay Layer", p.layer_overlay)):
            hdr, body = lay.panel(f"adm_mat_{label.split()[0].lower()}", default_closed=label != "Base Layer")
            hdr.label(text=label)
            if body is not None:
                b = body.column()
                b.use_property_split = True
                for k in ("base_color", "metallic", "roughness", "emissive", "use_normal_factor"):
                    b.prop(rec, k)
                if rec.use_normal_factor:
                    b.prop(rec, "normal_factor")
        lay.operator("adm.material_layers_from_pbr", icon="IMPORT")
    elif p.shader == "CUSTOM" or K.has_color1_profile(p.shader, p.shader_version) \
            or p.shader not in ("CORE", "LAYERED", "CUTOUT", "EMISSIVE", "DECAL"):
        params = registry.get(p.shader_key())
        if params is None:
            if p.shader == "CUSTOM":
                col.label(text="Pick a shader definition (ADM > Shaders)", icon="ERROR")
        else:
            in_sync = sorted(v.name for v in p.params) == sorted(params)
            if p.shader == "CUSTOM" or not in_sync:
                r = box.row()
                r.alert = not in_sync
                r.operator("adm.material_sync_params", icon="FILE_REFRESH",
                           text="Sync Parameters" if in_sync else "Sync Parameters (out of date)")
            _draw_shader_params(lay, p, params)

    if p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES or p.control_map_enabled:
        control_map = lay.box()
        control_map.label(text="Terrain Control Map", icon="TEXTURE")
        control_map.prop(p, "control_map_enabled")
        if p.control_map_enabled:
            control_map.template_ID(p, "control_map_image", new="image.new", open="image.open")
            control_map.prop(p, "control_map_mode")
            control_map.prop(p, "control_map_mapping")
            control_map.prop(p, "control_map_strength")
            control_map.prop(p, "control_map_channel_order")
            for index in range(4):
                control_map.prop(p, f"control_map_surface_{index}")
            control_map.prop(p, "control_map_scale")
            control_map.prop(p, "control_map_offset")
            if p.control_map_mapping == "UV":
                control_map.prop(p, "control_map_tex_coord")
            else:
                control_map.prop(p, "control_map_origin")
            if p.control_map_mode == "VERTEX_OVERRIDE":
                control_map.prop(p, "control_map_override_mask")
            if p.control_map_mode != "VERTEX_ONLY" and p.control_map_image is None:
                control_map.label(text="Choose an image to render and export this mode", icon="ERROR")
            if p.shader_key() not in K.TERRAIN_CONTROL_MAP_PROFILES:
                control_map.label(text="The active shader profile cannot use Control Maps", icon="ERROR")
            control_map.label(text="Linear weights affect visual blending only, not collider assignments",
                              icon="INFO")

    if p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES or p.terrain_triplanar_preview_enabled:
        triplanar = lay.box()
        triplanar.label(text="Terrain Triplanar", icon="MOD_UVPROJECT")
        triplanar.prop(p, "terrain_triplanar_preview_enabled")
        if p.terrain_triplanar_preview_enabled:
            triplanar.prop(p, "terrain_triplanar_preview_scale")
            triplanar.prop(p, "terrain_triplanar_preview_blend_power")
            triplanar.prop(p, "terrain_triplanar_preview_layer_scale")
            triplanar.prop(p, "terrain_triplanar_preview_offset")
            if p.shader_key() not in K.TERRAIN_CONTROL_MAP_PROFILES:
                triplanar.label(text="The active shader profile cannot use Terrain Triplanar", icon="ERROR")
            triplanar.label(text="Exports required ADM_terrain_triplanar_v1; per-axis POM is not previewed",
                            icon="INFO")
            triplanar.label(text="Does not change Control Map weights or collider assignments",
                            icon="INFO")

    if p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES or p.terrain_anti_tiling_enabled:
        anti_tiling = lay.box()
        anti_tiling.label(text="Terrain Anti-Tiling", icon="MOD_ARRAY")
        anti_tiling.prop(p, "terrain_anti_tiling_enabled")
        if p.terrain_anti_tiling_enabled:
            anti_tiling.prop(p, "terrain_anti_tiling_seed")
            anti_tiling.prop(p, "terrain_anti_tiling_cell_size")
            if p.shader_key() not in K.TERRAIN_CONTROL_MAP_PROFILES:
                anti_tiling.label(text="The active shader profile cannot use Terrain Anti-Tiling", icon="ERROR")
            if p.terrain_stochastic_sampling_enabled:
                anti_tiling.label(text="Mutually exclusive with Terrain Stochastic Sampling", icon="ERROR")
            anti_tiling.label(text="Preview limitation: Cycles SVM lacks uint32 XOR/shift hash; previews base UVs",
                              icon="INFO")
            anti_tiling.label(text="Exports required ADM_terrain_anti_tiling_v1; does not change colliders",
                              icon="INFO")

    if p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES or p.terrain_stochastic_sampling_enabled:
        stochastic = lay.box()
        stochastic.label(text="Terrain Stochastic Sampling", icon="TEXTURE_DATA")
        stochastic.prop(p, "terrain_stochastic_sampling_enabled")
        if p.terrain_stochastic_sampling_enabled:
            stochastic.prop(p, "terrain_stochastic_sampling_seed")
            stochastic.prop(p, "terrain_stochastic_sampling_cell_size")
            stochastic.prop(p, "terrain_stochastic_sampling_offset_strength")
            stochastic.prop(p, "terrain_stochastic_sampling_blend_sharpness")
            stochastic.prop(p, "terrain_stochastic_sampling_variation_strength")
            if p.shader_key() not in K.TERRAIN_CONTROL_MAP_PROFILES:
                stochastic.label(text="The active shader profile cannot use Stochastic Sampling", icon="ERROR")
            if p.terrain_anti_tiling_enabled:
                stochastic.label(text="Mutually exclusive with Terrain Anti-Tiling", icon="ERROR")
            stochastic.label(text="Preview limitation: Cycles SVM lacks uint32 XOR/shift hash; previews base UVs",
                             icon="INFO")
            stochastic.label(text="Exports required ADM_terrain_stochastic_sampling_v1; does not change colliders",
                             icon="INFO")

    if p.shader_key() in K.TERRAIN_MACRO_COLOR_PROFILES or p.macro_color_enabled:
        macro_color = lay.box()
        macro_color.label(text="Terrain Macro Color", icon="IMAGE_DATA")
        macro_color.prop(p, "macro_color_enabled")
        if p.macro_color_enabled:
            macro_color.template_ID(p, "macro_color_image", new="image.new", open="image.open")
            macro_color.prop(p, "macro_color_projection")
            macro_color.prop(p, "macro_color_blend_mode")
            macro_color.prop(p, "macro_color_strength")
            macro_color.prop(p, "macro_color_layer_influence")
            macro_color.prop(p, "macro_color_scale")
            macro_color.prop(p, "macro_color_offset")
            if p.macro_color_projection == "LOCAL_UV":
                macro_color.prop(p, "macro_color_tex_coord")
            else:
                macro_color.prop(p, "macro_color_origin")
            if p.macro_color_image is None:
                macro_color.label(text="Choose an sRGB image to render and export Macro Color", icon="ERROR")
            if "_adm_macro_color_preview_fallback" in mat:
                macro_color.label(text=mat["_adm_macro_color_preview_fallback"], icon="ERROR")
            if p.shader_key() not in K.TERRAIN_MACRO_COLOR_PROFILES:
                macro_color.label(text="The active shader profile cannot preview Macro Color", icon="ERROR")
            macro_color.label(text="Changes albedo only; weights and collider assignments stay unchanged",
                              icon="INFO")

    if p.shader_key() in K.TERRAIN_MACRO_NORMAL_PROFILES or p.macro_normal_enabled:
        macro_normal = lay.box()
        macro_normal.label(text="Terrain Macro Normal", icon="NORMALS_FACE")
        macro_normal.prop(p, "macro_normal_enabled")
        if p.macro_normal_enabled:
            macro_normal.template_ID(p, "macro_normal_image", new="image.new", open="image.open")
            macro_normal.prop(p, "macro_normal_projection")
            macro_normal.prop(p, "macro_normal_strength")
            macro_normal.prop(p, "macro_normal_layer_influence")
            macro_normal.prop(p, "macro_normal_scale")
            macro_normal.prop(p, "macro_normal_offset")
            if p.macro_normal_projection == "LOCAL_UV":
                macro_normal.prop(p, "macro_normal_tex_coord")
            else:
                macro_normal.prop(p, "macro_normal_origin")
            if p.macro_normal_image is None:
                macro_normal.label(text="Choose a linear PNG or BC5 UNORM image", icon="ERROR")
            if "_adm_macro_normal_preview_fallback" in mat:
                macro_normal.label(text=mat["_adm_macro_normal_preview_fallback"], icon="ERROR")
            if p.shader_key() not in K.TERRAIN_MACRO_NORMAL_PROFILES:
                macro_normal.label(text="The active shader profile cannot preview Macro Normal", icon="ERROR")
            macro_normal.label(text="Changes normals only; terrain weights and collider assignments stay unchanged",
                               icon="INFO")

    if (p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES or p.terrain_detail_preview_enabled
            or len(p.terrain_detail_layers)):
        details = lay.box()
        details.label(text="Terrain Detail Maps", icon="TEXTURE")
        details.prop(p, "terrain_detail_preview_enabled")
        if "_adm_terrain_detail_preview_fallback" in mat:
            details.label(text=mat["_adm_terrain_detail_preview_fallback"], icon="ERROR")
        supported = p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES
        if not supported:
            details.label(text="The active shader profile cannot preview Terrain Detail Maps", icon="ERROR")
        if p.terrain_detail_preview_enabled:
            editor = details.column()
            editor.enabled = supported
            for index, detail in enumerate(p.terrain_detail_layers):
                layer = editor.box()
                layer.label(text=f"Layer {index + 1}: {detail.surface_id or 'unassigned'}")
                for role in ("albedo", "normal", "roughness"):
                    layer.template_ID(detail, f"{role}_image", new="image.new", open="image.open")
                    row = layer.row(align=True)
                    row.prop(detail, f"{role}_scale")
                    row.prop(detail, f"{role}_offset")
                    row.prop(detail, f"{role}_tex_coord")
                    row = layer.row(align=True)
                    row.prop(detail, f"{role}_strength")
                    if role != "normal":
                        row.prop(detail, f"{role}_blend_mode")
                layer.prop(detail, "fade_enabled")
                if detail.fade_enabled:
                    row = layer.row(align=True)
                    row.prop(detail, "fade_start_distance")
                    row.prop(detail, "fade_end_distance")
                if not any(getattr(detail, f"{role}_image") is not None
                           for role in ("albedo", "normal", "roughness")):
                    layer.label(text="Assign at least one map to this or another layer", icon="INFO")
            details.label(text="Changes visual maps only; Control Map weights and collider assignments stay unchanged",
                          icon="INFO")

    if (p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES
            or p.terrain_layer_normal_strength_enabled):
        normal_strength = lay.box()
        normal_strength.label(text="Terrain Layer Normal Strength", icon="NORMALS_FACE")
        normal_strength.prop(p, "terrain_layer_normal_strength_enabled")
        if p.terrain_layer_normal_strength_enabled:
            supported = p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES
            editor = normal_strength.column()
            editor.enabled = supported
            for index in range(4):
                editor.prop(
                    p, "terrain_layer_normal_strengths", index=index,
                    text=f"Layer {index + 1}",
                )
            if not supported:
                normal_strength.label(
                    text="The active shader profile cannot preview per-layer Normal Strength",
                    icon="ERROR",
                )
            normal_strength.label(
                text="Changes base normals only; weights and collider assignments stay unchanged",
                icon="INFO",
            )

    if (p.shader_key() in K.TERRAIN_BLEND_SOFTNESS_PROFILES
            or p.terrain_layer_blend_softness_enabled):
        blend_softness = lay.box()
        blend_softness.label(text="Terrain Layer Blend Softness", icon="MOD_SMOOTH")
        blend_softness.prop(p, "terrain_layer_blend_softness_enabled")
        supported = p.shader_key() in K.TERRAIN_BLEND_SOFTNESS_PROFILES
        if p.terrain_layer_blend_softness_enabled:
            editor = blend_softness.column()
            editor.enabled = supported
            for index in range(4):
                editor.prop(
                    p, "terrain_layer_blend_softnesses", index=index,
                    text=f"Layer {index + 1}",
                )
            if not supported:
                blend_softness.label(
                    text="Select terrain profile 2.2.0 to author Blend Softness",
                    icon="ERROR",
                )
            blend_softness.label(
                text="0 preserves linear weights; 1 applies a square root before normalization",
                icon="INFO",
            )
            blend_softness.label(
                text="Applied after height blending; visual only, physical assignments stay unchanged",
                icon="INFO",
            )

    if (p.shader_key() in K.TERRAIN_CONTROL_MAP_PROFILES
            or p.terrain_layer_porosity_enabled):
        porosity = lay.box()
        porosity.label(text="Terrain Layer Porosity", icon="INFO")
        porosity.prop(p, "terrain_layer_porosity_enabled")
        if p.terrain_layer_porosity_enabled:
            for index in range(4):
                porosity.prop(
                    p, "terrain_layer_porosities", index=index,
                    text=f"Layer {index + 1}",
                )
            porosity.label(
                text="Descriptive fraction only; no rendering, moisture response, or physics effect",
                icon="INFO",
            )

    from .materials import MATERIAL_HEIGHT_DATA
    if MATERIAL_HEIGHT_DATA in mat or p.parallax_self_shadow_enabled:
        pss = lay.box()
        pss.label(text="Parallax Self-Shadow", icon="LIGHT_SUN")
        pss.prop(p, "parallax_self_shadow_enabled")
        if p.parallax_self_shadow_enabled:
            pss.prop(p, "parallax_self_shadow_strength")
            pss.prop(p, "parallax_self_shadow_bias")
            pss.prop(p, "parallax_self_shadow_min_light_z")
            pss.prop(p, "parallax_self_shadow_min_steps")
            pss.prop(p, "parallax_self_shadow_max_steps")
            has_pom = False
            if MATERIAL_HEIGHT_DATA in mat:
                try:
                    import json as _json
                    height_meta = _json.loads(mat[MATERIAL_HEIGHT_DATA])
                    has_pom = isinstance(height_meta, dict) and height_meta.get("parallaxMode") == "PARALLAX_OCCLUSION"
                except (TypeError, ValueError):
                    has_pom = False
            if not has_pom:
                pss.label(text="Requires ADM_material_height_v1 with parallaxMode PARALLAX_OCCLUSION", icon="ERROR")
            if p.parallax_self_shadow_min_steps > p.parallax_self_shadow_max_steps:
                pss.label(text="Min Steps must be <= Max Steps", icon="ERROR")
            pss.label(
                text="Preview limitation: Cycles cannot evaluate direct-light POM self-shadowing",
                icon="INFO",
            )
            pss.label(
                text="Exports required ADM_parallax_self_shadow_v1; does not change colliders",
                icon="INFO",
            )

    disp = lay.box()
    disp.label(text="Material Displacement", icon="MOD_DISPLACE")
    disp.prop(p, "displacement_authored")
    if p.displacement_authored:
        disp.prop(p, "displacement_geometry_state")
        disp.prop(p, "displacement_enabled")
        disp.template_ID(p, "displacement_image", new="image.new", open="image.open")
        disp.prop(p, "displacement_tex_coord")
        disp.prop(p, "displacement_channel")
        disp.prop(p, "displacement_invert")
        disp.prop(p, "displacement_scale_meters")
        disp.prop(p, "displacement_reference_height")
        disp.prop(p, "displacement_max_meters")
        disp.prop(p, "displacement_direction")
        disp.prop(p, "displacement_subdivision_level")
        disp.prop(p, "displacement_lod_policy")
        if p.displacement_image is None:
            disp.label(text="Choose a linear displacement texture to export", icon="ERROR")
        if p.displacement_geometry_state == "DISPLACEMENT_BAKED" and p.displacement_enabled:
            disp.label(text="Enabled must be False when Geometry State is DISPLACEMENT_BAKED", icon="ERROR")
        if p.displacement_max_meters > p.displacement_scale_meters:
            disp.label(text="Max Displacement must not exceed Scale (m)", icon="ERROR")
        if p.displacement_enabled and p.displacement_geometry_state == "BASE":
            disp.label(
                text="Cycles preview wires ShaderNodeDisplacement; exports required ADM_material_displacement_v1",
                icon="INFO",
            )
        else:
            disp.label(
                text="Preview deformation skipped (baked or disabled); exported as optional extension",
                icon="INFO",
            )

    dlod = lay.box()
    dlod.label(text="Material Distance LOD (Advisory)", icon="DRIVER_DISTANCE")
    dlod.prop(p, "distance_lod_enabled")
    if p.distance_lod_enabled:
        row = dlod.row(align=True)
        row.operator("adm.material_distance_lod_band_add", icon="ADD")
        row.operator("adm.material_distance_lod_band_remove", icon="REMOVE")
        for index, band in enumerate(p.distance_lod_bands):
            box = dlod.box()
            box.label(text=f"Band {index + 1}")
            row = box.row(align=True)
            row.prop(band, "start_meters")
            row.prop(band, "end_meters")
            box.prop(band, "transition_meters")
            box.prop(band, "preferred_features")
        dlod.label(
            text="Advisory only (never listed in extensionsRequired); does not change colliders",
            icon="INFO",
        )

    controls = lay.box()
    controls.label(text="ADM Vertex Control", icon="COLOR")
    controls.label(text="Serialized when Export > Vertex Controls is enabled", icon="INFO")
    controls.prop(p, "vertex_controls_enabled")
    controls.template_ID(p, "vertex_tint_palette", new="image.new", open="image.open")
    controls.prop(p, "vertex_tint_mode")
    for field in ("tint_offset", "normal_multiplier", "reflection_multiplier", "wetness_offset"):
        row = controls.row(align=True)
        row.prop(p, field)
        key = row.operator("adm.material_key_param", text="", icon="KEYFRAME_HLT")
        key.name = {
            "tint_offset": "tintOffset",
            "normal_multiplier": "normalMultiplier",
            "reflection_multiplier": "reflectionMultiplier",
            "wetness_offset": "wetnessOffset",
        }[field]
    obj = context.object
    if obj is not None and obj.type == "MESH" and obj.adm.adm_type != "COLLIDER" \
            and obj.active_material == mat:
        draw_vertex_colors(controls, context, show_palette_picker=False)

    draw_material_system_authoring(lay, mat)
    draw_material_system_animation(lay, mat)
    draw_texture_slots(lay, context, mat)

    clip = _active_clip(context)
    box = lay.box()
    box.label(text="Material Animation", icon="ACTION")
    if clip is None or clip.action is None:
        box.label(text="Select a clip in ADM > Animation Libraries", icon="INFO")
        return
    from .material_anim import material_slots
    ms, ns = material_slots(clip.action, mat)
    linked = ms is not None or ns is not None
    box.label(text=f"Clip '{clip.clip_id}': {'linked' if linked else 'not linked'}",
              icon="LINKED" if linked else "UNLINKED")
    row = box.row(align=True)
    row.operator("adm.material_link_clip", icon="LINKED", text="Link / Bind" if not linked else "Rebind")
    if linked:
        row.operator("adm.material_link_clip", icon="UNLINKED", text="Unlink").unlink = True
        box.label(text="Key BSDF factors → pbrParameter, ADM params → shaderParameter")


class ADM_PT_shaders(_Side, bpy.types.Panel):
    bl_label = "Shaders"
    bl_order = 4
    bl_options = {"DEFAULT_CLOSED"}

    def draw_header(self, context):
        self.layout.label(icon="NODE_MATERIAL")

    def draw(self, context):
        lay = self.layout
        ob = context.object
        mat = ob.active_material if ob is not None else None
        if mat is not None:
            hdr, body = lay.panel("adm_side_material", default_closed=False)
            hdr.label(text=f"Material: {mat.name}", icon="MATERIAL")
            if body is not None:
                draw_material(body, context, mat)
        hdr, body = lay.panel("adm_side_shader_defs", default_closed=True)
        s = context.scene.adm_anim
        hdr.label(text=f"Custom Shader Definitions ({len(s.shaders)})", icon="SCRIPT")
        if body is None:
            return
        row = body.row()
        row.template_list("ADM_UL_shader_defs", "", s, "shaders", s, "active_shader", rows=2)
        _list_buttons(row, "scene", "shaders", "active_shader")
        if not 0 <= s.active_shader < len(s.shaders):
            return
        sd = s.shaders[s.active_shader]
        col = body.column()
        col.use_property_split = True
        col.use_property_decorate = False
        for k in ("shader_id", "version", "description", "author"):
            col.prop(sd, k)
        if sd.shader_id.startswith("adm."):
            col.label(text="'adm.*' ids are reserved for official shaders", icon="ERROR")
        row = body.row()
        row.template_list("ADM_UL_shader_params", "", sd, "params", sd, "active_param", rows=3)
        _list_buttons(row, "shader", "params", "active_param", move=True)
        if 0 <= sd.active_param < len(sd.params):
            prm = sd.params[sd.active_param]
            col = body.column()
            col.use_property_split = True
            col.use_property_decorate = False
            col.prop(prm, "name")
            col.prop(prm, "type")
            col.prop(prm, "description")
            if prm.type in K.SHADER_NUMERIC_DIMS:
                n = K.SHADER_NUMERIC_DIMS[prm.type]
                _vec_prop(col, prm, "default_vec", n, "Default")
                col.prop(prm, "animatable")
                for use, attr in (("use_minimum", "minimum"), ("use_maximum", "maximum")):
                    r = col.row(align=True)
                    r.prop(prm, use)
                    sub = r.row(align=True)
                    sub.enabled = getattr(prm, use)
                    _vec_prop(sub, prm, attr, n)
            elif prm.type == "BOOL":
                col.prop(prm, "default_bool")
            elif prm.type == "ENUM":
                col.prop(prm, "enum_values")
                col.prop(prm, "default_enum")
                from .materials import param_def_dict
                from ..core.validate import param_value_error
                definition = param_def_dict(prm, lambda _image, _uv: None)
                values = definition["values"]
                if (not values or any(not isinstance(value, str) or not value for value in values)
                        or len(values) != len(set(values)) or param_value_error(definition, definition["default"], None)):
                    col.label(text="Use unique nonempty JSON string values and a matching default", icon="ERROR")
            else:
                col.template_ID(prm, "default_image", open="image.open")
                col.prop(prm, "default_tex_coord")


# ==================================================================================================
# Add menu
# ==================================================================================================
class ADM_MT_add(bpy.types.Menu):
    bl_idname = "ADM_MT_add"
    bl_label = "ADM"

    def draw(self, context):
        lay = self.layout
        lay.operator("adm.create_model_root", icon="OUTLINER_OB_EMPTY")
        lay.operator("adm.create_scene", icon="SCENE_DATA")
        lay.separator()
        for shape, label, icon in (("BOX", "Box Collider", "MESH_CUBE"), ("SPHERE", "Sphere Collider", "MESH_UVSPHERE"),
                                   ("CAPSULE", "Capsule Collider", "MESH_CAPSULE")):
            op = lay.operator("adm.create_collider", text=label, icon=icon)
            op.shape, op.fit = shape, False
        lay.separator()
        lay.operator("adm.create_lod_group", icon="MOD_DECIM")
        lay.operator("adm.generate_lods", icon="MOD_DECIM")
        lay.operator("adm.create_attachment", icon="EMPTY_ARROWS")


def menu_add(self, context):
    self.layout.menu(ADM_MT_add.bl_idname, icon="MOD_BUILD")


SIDEBAR_PANELS = (ADM_PT_tools, ADM_PT_terrain_tools, ADM_PT_object, ADM_PT_vertex_colors,
                  ADM_PT_skeleton, ADM_PT_skel_roles, ADM_PT_skel_reference, ADM_PT_ik,
                  ADM_PT_skel_sockets, ADM_PT_skel_skin, ADM_PT_skel_anim, ADM_PT_skel_report,
                  ADM_PT_face, ADM_PT_expressions, ADM_PT_shaders, ADM_PT_animation, ADM_PT_validation)

CLASSES = (
    ADM_UL_lod_levels, ADM_UL_tint_palette, ADM_UL_face_bindings, ADM_UL_expressions,
    ADM_UL_expression_bindings, ADM_UL_ik_chains,
    ADM_UL_bone_roles, ADM_UL_libraries, ADM_UL_clips, ADM_UL_events, ADM_UL_report,
    ADM_UL_shader_defs, ADM_UL_shader_params,
    *SIDEBAR_PANELS,
    ADM_PT_object_properties, ADM_PT_bone_properties, ADM_PT_armature_properties, ADM_PT_material_properties,
    ADM_MT_add,
)


def set_sidebar_category(name):
    from .humanoid_wizard import SIDEBAR_PANELS as CHARACTER_PANELS

    panels = (*SIDEBAR_PANELS, *CHARACTER_PANELS)
    children = [c for c in panels if getattr(c, "bl_parent_id", None)]
    parents = [c for c in panels if not getattr(c, "bl_parent_id", None)]
    for cls in children + parents:
        try:
            bpy.utils.unregister_class(cls)
        except RuntimeError:
            pass
    for cls in parents + children:
        category = name or "ADM"
        if cls in CHARACTER_PANELS and category == "ADM":
            category = "ADM Character"
        cls.bl_category = category
        bpy.utils.register_class(cls)


def register():
    with ExitStack() as rollback:
        for c in CLASSES:
            bpy.utils.register_class(c)
            rollback.callback(bpy.utils.unregister_class, c)
        bpy.types.VIEW3D_MT_add.append(menu_add)
        rollback.callback(bpy.types.VIEW3D_MT_add.remove, menu_add)
        rollback.pop_all()


def unregister():
    bpy.types.VIEW3D_MT_add.remove(menu_add)
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
