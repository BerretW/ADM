"""Independent file-level validator for ``.adm`` and ``.adm_anim`` (ADM 1.0 Draft 0.4).

Usage::

    python -m adm_blender.core.validate file.adm [file2.adm_anim ...]

Exit code 0 when every file is valid (warnings allowed), 1 otherwise.
"""

import json
import math
import re
import struct
import sys
from pathlib import Path

from . import constants as K
from . import gputex
from .buffers import read_accessor_flat, read_accessor_np, read_view
from .container import (AdmFormatError, DEFAULT_LIMITS, MAX_CHUNK, ResourceLimitError, read_container)
from .mathutil import (IDENTITY, det3, mat_col3, mat_mul, mat_translation, node_local_matrix,
                       reference_correction_from_nodes, vcross, vlen, vsub)
from .material_system import (
    MaterialSystemError, material_system_requires_extension,
    material_system_animation_accessor, material_system_animation_parameter_definition,
    material_texture_parameter_values, validate_material_payload,
    resolve_material_system_animation_target,
)
from .rigid import rig_id_from_document
from . import skeleton as SK
from . import skeleton_profiles as SP

try:  # optional acceleration
    import numpy as _np
except Exception:  # pragma: no cover
    _np = None

U32_MAX = 2 ** 32 - 1
EXT_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
SEGMENT_RE = re.compile(r"^[a-z][a-z0-9_]*$")
LIBRARY_ID_RE = re.compile(r"^[a-z][a-z0-9_]*(@[a-z][a-z0-9_]*)*$")
EVENT_NAME_RE = re.compile(r"^[a-z][a-z0-9_.]*$")
PROFILE_ID_RE = re.compile(r"^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*\.v[0-9]+$")
CUSTOM_PHYSICAL_ID_RE = re.compile(
    r"^org(?:\.[a-z][a-z0-9-]*){2,}\.[a-z][a-z0-9_-]*\.v[1-9][0-9]*$")
RIG_ID_RE = re.compile(r"^[0-9a-f]{64}$")
SEMVER_RE = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?"
    r"(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$")
NAMESPACE_RE = re.compile(r"^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$")
SHADER_ID_RE = re.compile(r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$")
PARAM_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
ANIMATION_ID_RE = re.compile(r"^[a-z][a-z0-9_]*$")
BCP47_RE = re.compile(
    r"^(?:(?:[A-Za-z]{2,3}(?:-[A-Za-z]{3}){0,3}|[A-Za-z]{4,8})"
    r"(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?"
    r"(?:-(?:[A-Za-z0-9]{5,8}|[0-9][A-Za-z0-9]{3}))*"
    r"(?:-[0-9A-WY-Za-wy-z](?:-[A-Za-z0-9]{2,8})+)*"
    r"(?:-[Xx](?:-[A-Za-z0-9]{1,8})+)?"
    r"|[Xx](?:-[A-Za-z0-9]{1,8})+)$")


def _utf8_size(value):
    try:
        return len(value.encode("utf-8"))
    except UnicodeEncodeError:
        return None


# ------------------------------------------------------------------------------------------------
class Issue:
    __slots__ = ("severity", "code", "path", "message")

    def __init__(self, severity, code, path, message):
        self.severity, self.code, self.path, self.message = severity, code, path, message

    def __str__(self):
        return f"{self.severity.upper():7s} {self.code:28s} {self.path}: {self.message}"


class Report:
    def __init__(self, kind):
        self.kind = kind
        self.issues = []
        self.doc = None
        self.bin = None
        self.resource_limit = False

    def error(self, code, path, message):
        self.issues.append(Issue("error", code, path, message))

    def warning(self, code, path, message):
        self.issues.append(Issue("warning", code, path, message))

    @property
    def errors(self):
        return [i for i in self.issues if i.severity == "error"]

    @property
    def warnings(self):
        return [i for i in self.issues if i.severity == "warning"]

    @property
    def ok(self):
        return not self.errors

    def format(self, limit=None):
        items = self.issues if limit is None else self.issues[:limit]
        lines = [str(i) for i in items]
        if limit is not None and len(self.issues) > limit:
            lines.append(f"... {len(self.issues) - limit} more")
        return "\n".join(lines)


# ------------------------------------------------------------------------------------------------
def _is_int(v, lo=0, hi=U32_MAX):
    return type(v) is int and lo <= v <= hi


def _is_num(v):
    if type(v) is int:
        return -sys.float_info.max <= v <= sys.float_info.max
    return type(v) is float and math.isfinite(v)


def _is_vec(v, n):
    return isinstance(v, list) and len(v) == n and all(_is_num(x) for x in v)


def _image_component_count(mime, blob, gpu_kind=None):
    if mime in K.GPU_IMAGE_MIMES:
        return {"RGBA8": 4, "BC1": 3, "BC3": 4, "BC4": 1, "BC5": 2, "BC7": 4}.get(gpu_kind)
    if mime == "image/jpeg":
        return 3
    if mime != "image/png" or len(blob) < 33 or blob[:8] != b"\x89PNG\r\n\x1a\n":
        return None

    color_type = blob[25]
    components = {0: 1, 2: 3, 3: 3, 4: 2, 6: 4}.get(color_type)
    if components not in (1, 2, 3):
        return components
    offset = 8
    while offset + 12 <= len(blob):
        length = struct.unpack_from(">I", blob, offset)[0]
        chunk_type = blob[offset + 4:offset + 8]
        if length > len(blob) - offset - 12:
            return components
        if chunk_type == b"tRNS":
            return components + 1
        offset += length + 12
        if chunk_type == b"IEND":
            break
    return components


def _is_str(v):
    return isinstance(v, str)


def _nonblank(v):
    return isinstance(v, str) and v.strip() != ""


def _f32(v):
    return struct.unpack("<f", struct.pack("<f", v))[0]


def is_exact_semver(v):
    return isinstance(v, str) and SEMVER_RE.match(v) is not None and "+" not in v


def param_value_error(param, value, ntex=None):
    """Return an error message when ``value`` does not fit the typed shader parameter (§8.2)."""
    typ = param.get("type")
    if typ in K.SHADER_NUMERIC_DIMS:
        n = K.SHADER_NUMERIC_DIMS[typ]
        vals = [value] if n == 1 else value
        if n == 1 and not _is_num(value):
            return f"{typ} parameter needs a finite number"
        if n > 1 and not _is_vec(value, n):
            return f"{typ} parameter needs {n} finite numbers"
        lo, hi = param.get("minimum"), param.get("maximum")
        lo = [lo] if n == 1 and lo is not None else lo
        hi = [hi] if n == 1 and hi is not None else hi
        for i, x in enumerate(vals):
            if lo is not None and _is_vec(lo, n) and x < lo[i]:
                return f"component {i} = {x} below minimum {lo[i]}"
            if hi is not None and _is_vec(hi, n) and x > hi[i]:
                return f"component {i} = {x} above maximum {hi[i]}"
        return None
    if typ == "BOOL":
        return None if isinstance(value, bool) else "BOOL parameter needs true/false"
    if typ == "ENUM":
        values = param.get("values")
        if not isinstance(values, list) or not all(isinstance(item, str) for item in values):
            return "ENUM parameter needs a list of string values"
        return None if isinstance(value, str) and value in values else "ENUM value is not one of its declared values"
    if typ == "TEXTURE":
        if value is None:
            return None
        if not isinstance(value, dict) or set(value) - {"index", "texCoord"} or not _is_int(value.get("index")):
            return "TEXTURE parameter needs null or a textureRef {index, texCoord?}"
        if ntex is not None and value["index"] >= ntex:
            return f"texture index {value['index']} out of range"
        if value.get("texCoord", 0) not in (0, 1) or type(value.get("texCoord", 0)) is not int:
            return "texCoord must be 0 or 1"
        return None
    return f"unknown parameter type {typ!r}"


def shader_registry(doc):
    """(id, version) -> {name: param} for official shaders plus the document's embedded definitions."""
    table = {k: {p["name"]: p for p in v} for k, v in K.OFFICIAL_SHADERS.items()}
    defs = doc.get("shaderDefinitions") if isinstance(doc, dict) else None
    if isinstance(defs, list):
        for d in defs:
            if isinstance(d, dict) and isinstance(d.get("parameters"), list):
                key = (d.get("id"), d.get("version"))
                if key not in table:
                    table[key] = {p.get("name"): p for p in d["parameters"] if isinstance(p, dict)}
    return table


def material_shader(m):
    sh = m.get("shader") if isinstance(m, dict) else None
    if isinstance(sh, dict):
        return sh.get("id"), sh.get("version")
    return K.SHADER_CORE


class _Base:
    def __init__(self, report):
        self.r = report
        self.doc = None
        self.bin = b""
        self.good_acc = set()
        self.acc_cache = {}

    # generic helpers ---------------------------------------------------------------------------
    def keys(self, obj, path, required=(), optional=()):
        if not isinstance(obj, dict):
            self.r.error("TYPE_OBJECT", path, "must be a JSON object")
            return False
        ok = True
        for k in required:
            if k not in obj:
                self.r.error("MISSING_FIELD", path, f"required field '{k}' missing")
                ok = False
        allowed = set(required) | set(optional) | {"extras", "extensions"}
        for k in obj:
            if k not in allowed:
                code = "IMAGE_EXTERNAL_URI" if k == "uri" else "UNKNOWN_FIELD"
                self.r.error(code, path, f"field '{k}' is not permitted here")
                ok = False
        if "extras" in obj and not isinstance(obj["extras"], dict):
            self.r.error("EXTRAS_TYPE", path + ".extras", "extras must be a JSON object")
        if "extensions" in obj:
            self.check_extensions_obj(obj["extensions"], path + ".extensions")
        return ok

    def check_extensions_obj(self, ext, path):
        if not isinstance(ext, dict):
            self.r.error("EXTENSIONS_TYPE", path, "extensions must be a JSON object")
            return
        used = self.doc.get("extensionsUsed", []) if isinstance(self.doc, dict) else []
        for name in ext:
            if not isinstance(used, list) or name not in used:
                self.r.error("EXTENSION_NOT_DECLARED", path, f"extension '{name}' not listed in extensionsUsed")
            if name == K.TERRAIN_SURFACE_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_SURFACE_SCOPE", path,
                             f"'{K.TERRAIN_SURFACE_EXT}' is valid only on materials")
            if name == K.TERRAIN_LAYER_POROSITY_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_LAYER_POROSITY_SCOPE", path,
                             f"'{K.TERRAIN_LAYER_POROSITY_EXT}' is valid only on materials")
            if name == K.PARALLAX_SELF_SHADOW_EXT and not path.startswith("materials["):
                self.r.error("PARALLAX_SELF_SHADOW_SCOPE", path,
                             f"'{K.PARALLAX_SELF_SHADOW_EXT}' is valid only on materials")
            if name == K.MATERIAL_DISPLACEMENT_EXT and not path.startswith("materials["):
                self.r.error("MATERIAL_DISPLACEMENT_SCOPE", path,
                             f"'{K.MATERIAL_DISPLACEMENT_EXT}' is valid only on materials")
            if name == K.MATERIAL_DISTANCE_LOD_EXT and not path.startswith("materials["):
                self.r.error("MATERIAL_DISTANCE_LOD_SCOPE", path,
                             f"'{K.MATERIAL_DISTANCE_LOD_EXT}' is valid only on materials")
            if name == K.MATERIAL_SYSTEM_EXT and not path.startswith("materials["):
                self.r.error("MATERIAL_SYSTEM_SCOPE", path,
                             f"'{K.MATERIAL_SYSTEM_EXT}' is valid only on materials")
            if name == K.TEXTURE_ROLE_FALLBACK_EXT and not path.startswith("textures["):
                self.r.error("TEXTURE_ROLE_FALLBACK_SCOPE", path,
                             f"'{K.TEXTURE_ROLE_FALLBACK_EXT}' is valid only on textures")
            if name == K.TERRAIN_ANTI_TILING_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_ANTI_TILING_SCOPE", path,
                             f"'{K.TERRAIN_ANTI_TILING_EXT}' is valid only on materials")
            if name == K.TERRAIN_STOCHASTIC_SAMPLING_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_STOCHASTIC_SAMPLING_SCOPE", path,
                             f"'{K.TERRAIN_STOCHASTIC_SAMPLING_EXT}' is valid only on materials")
            if name == K.TERRAIN_TRIPLANAR_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_TRIPLANAR_SCOPE", path,
                             f"'{K.TERRAIN_TRIPLANAR_EXT}' is valid only on materials")
            if name == K.TERRAIN_DETAIL_MAPS_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_DETAIL_MAPS_SCOPE", path,
                             f"'{K.TERRAIN_DETAIL_MAPS_EXT}' is valid only on materials")
            if name == K.TERRAIN_LAYER_NORMAL_STRENGTH_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_LAYER_NORMAL_STRENGTH_SCOPE", path,
                             f"'{K.TERRAIN_LAYER_NORMAL_STRENGTH_EXT}' is valid only on materials")
            if name == K.TERRAIN_LAYER_BLEND_SOFTNESS_EXT and not path.startswith("materials["):
                self.r.error("TERRAIN_LAYER_BLEND_SOFTNESS_SCOPE", path,
                             f"'{K.TERRAIN_LAYER_BLEND_SOFTNESS_EXT}' is valid only on materials")

    def array(self, name, required=False):
        if name not in self.doc:
            if required:
                return []
            return []
        v = self.doc[name]
        if not isinstance(v, list):
            self.r.error("TYPE_ARRAY", name, "must be a JSON array")
            return []
        return v

    def index(self, v, length, path, what):
        if not _is_int(v):
            self.r.error("TYPE_INDEX", path, f"must be a u32 index into {what}")
            return False
        if v >= length:
            self.r.error("INDEX_RANGE", path, f"index {v} out of range for {what} (length {length})")
            return False
        return True

    def check_extensions_top(self):
        used = self.doc.get("extensionsUsed", [])
        req = self.doc.get("extensionsRequired", [])
        for name, arr in (("extensionsUsed", used), ("extensionsRequired", req)):
            if not isinstance(arr, list):
                self.r.error("TYPE_ARRAY", name, "must be an array")
                continue
            if len(set(x for x in arr if isinstance(x, str))) != len(arr):
                self.r.error("EXTENSION_DUPLICATE", name, "entries must be unique strings")
            for x in arr:
                if not isinstance(x, str) or not EXT_NAME_RE.match(x):
                    self.r.error("EXTENSION_NAME", name, f"invalid extension name {x!r}")
        if isinstance(used, list) and isinstance(req, list):
            for x in req:
                if x not in used:
                    self.r.error("EXTENSION_REQUIRED_NOT_USED", "extensionsRequired",
                                 f"'{x}' must also be listed in extensionsUsed")
                elif x not in K.SUPPORTED_EXTENSIONS:
                    self.r.error("EXTENSION_UNSUPPORTED", "extensionsRequired",
                                 f"required extension '{x}' is not supported by this implementation")
        if "extensions" in self.doc:
            self.check_extensions_obj(self.doc["extensions"], "extensions")
        if "extras" in self.doc and not isinstance(self.doc["extras"], dict):
            self.r.error("EXTRAS_TYPE", "extras", "extras must be a JSON object")

    def check_asset(self):
        asset = self.doc.get("asset")
        if not isinstance(asset, dict):
            self.r.error("TYPE_OBJECT", "asset", "asset must be an object")
            return
        for k in asset:
            if k == "version" or k == "minVersion":
                self.r.error("ASSET_VERSION", "asset", "version must only come from the binary header")
            elif k not in ("generator", "copyright", "extras", "extensions"):
                self.r.error("UNKNOWN_FIELD", "asset", f"field '{k}' is not permitted")
        for k in ("generator", "copyright"):
            if k in asset and not _is_str(asset[k]):
                self.r.error("TYPE_STRING", f"asset.{k}", "must be a string")
        if "extras" in asset and not isinstance(asset["extras"], dict):
            self.r.error("EXTRAS_TYPE", "asset.extras", "extras must be a JSON object")

    # buffers -------------------------------------------------------------------------------------
    def check_buffers(self):
        views = self.array("bufferViews")
        self.good_views = set()
        for i, v in enumerate(views):
            p = f"bufferViews[{i}]"
            if not self.keys(v, p, ("chunkId", "byteOffset", "byteLength")):
                continue
            if not _is_int(v["chunkId"], 1) or not _is_int(v["byteOffset"]) or not _is_int(v["byteLength"]):
                self.r.error("TYPE_U32", p, "chunkId must be nonzero u32; offsets/lengths must be u32")
                continue
            entry = self.bin.entries.get(v["chunkId"])
            if entry is None:
                self.r.error("VIEW_CHUNK", p, "view references a missing chunk")
                continue
            if entry.chunk_type not in ("GEOM", "ANIM", "DATA", "IMAG"):
                self.r.error("VIEW_CHUNK_TYPE", p, "view must reference GEOM, ANIM, DATA or IMAG")
                continue
            if v["byteOffset"] + v["byteLength"] > entry.raw_length:
                self.r.error("VIEW_RANGE", p, "view exceeds uncompressed chunk length")
                continue
            self.good_views.add(i)
        accs = self.array("accessors")
        for i, a in enumerate(accs):
            p = f"accessors[{i}]"
            if not self.keys(a, p, ("bufferView", "componentType", "type", "count"), ("byteOffset", "normalized")):
                continue
            if not self.index(a["bufferView"], len(views), p + ".bufferView", "bufferViews"):
                continue
            ct, ty = a["componentType"], a["type"]
            if ct not in K.COMPONENT_SIZES:
                self.r.error("ACCESSOR_COMPONENT", p, f"invalid componentType {ct!r}")
                continue
            if ty not in K.TYPE_COUNTS:
                self.r.error("ACCESSOR_TYPE", p, f"invalid type {ty!r}")
                continue
            if not _is_int(a["count"]):
                self.r.error("TYPE_U32", p + ".count", "must be a u32 integer")
                continue
            off = a.get("byteOffset", 0)
            if not _is_int(off):
                self.r.error("TYPE_U32", p + ".byteOffset", "must be a u32 integer")
                continue
            norm = a.get("normalized", False)
            if not isinstance(norm, bool):
                self.r.error("TYPE_BOOL", p + ".normalized", "must be a boolean")
                continue
            if norm and ct not in ("U8", "U16"):
                self.r.error("ACCESSOR_NORMALIZED", p, "normalized is only allowed for U8 and U16")
            if a["bufferView"] not in self.good_views:
                continue
            view = views[a["bufferView"]]
            if self.r.kind == "adm_anim" and self.bin.entries[view["chunkId"]].chunk_type != "ANIM":
                self.r.error("ANIMATION_CHUNK_TYPE", p, "animation accessors must reference ANIM chunks")
                continue
            csize = K.COMPONENT_SIZES[ct]
            nbytes = a["count"] * K.TYPE_COUNTS[ty] * csize
            if off + nbytes > view["byteLength"]:
                self.r.error("ACCESSOR_RANGE", p, "accessor data does not fit in its bufferView")
                continue
            if (view["byteOffset"] + off) % csize:
                self.r.error("ACCESSOR_ALIGNMENT", p, f"absolute start not aligned to {csize} bytes")
                continue
            if ct == "F32" and a["count"]:
                try:
                    if _np is not None:
                        arr = read_accessor_np(self.doc, self.bin, i)
                        finite = bool(_np.all(_np.isfinite(arr)))
                    else:
                        flat, _ = read_accessor_flat(self.doc, self.bin, i)
                        finite = all(math.isfinite(x) for x in flat)
                except AdmFormatError as exc:
                    if exc.code != "ADM_ERR_NONFINITE":
                        raise
                    self.r.error(exc.code, p, exc.message)
                    continue
                if not finite:
                    self.r.error("ACCESSOR_NONFINITE", p, "float data contains NaN or Infinity")
                    continue
            self.good_acc.add(i)

    def acc(self, index):
        """Decoded accessor as numpy array (count, ncomp) when numpy is present, else list of tuples."""
        if index in self.acc_cache:
            return self.acc_cache[index]
        acc = self.doc["accessors"][index]
        if _np is not None:
            data = read_accessor_np(self.doc, self.bin, index, _np.float64)
        else:
            flat, ncomp = read_accessor_flat(self.doc, self.bin, index)
            if acc.get("normalized", False):
                s = 1.0 / K.COMPONENT_MAX[acc["componentType"]]
                flat = [x * s for x in flat]
            data = [tuple(flat[i:i + ncomp]) for i in range(0, len(flat), ncomp)]
        self.acc_cache[index] = data
        return data

    def use_acc(self, index, path, comp_types, types, normalized=None, min_count=1):
        """Validate accessor usage; return True when data can be read."""
        accs = self.doc.get("accessors", [])
        if not self.index(index, len(accs) if isinstance(accs, list) else 0, path, "accessors"):
            return False
        if index not in self.good_acc:
            self.r.error("ACCESSOR_INVALID", path, f"references invalid accessor {index}")
            return False
        a = accs[index]
        if a["componentType"] not in comp_types or a["type"] not in types:
            self.r.error("ACCESSOR_USAGE", path,
                         f"accessor {index} is {a['componentType']} {a['type']}, expected "
                         f"{'/'.join(comp_types)} {'/'.join(types)}")
            return False
        if normalized is not None:
            want = normalized(a["componentType"]) if callable(normalized) else normalized
            if bool(a.get("normalized", False)) != want:
                self.r.error("ACCESSOR_NORMALIZED", path,
                             f"accessor {index} must {'be' if want else 'not be'} normalized")
                return False
        if a["count"] < min_count:
            self.r.error("ACCESSOR_COUNT", path, f"accessor {index} count must be >= {min_count}")
            return False
        return True


# ------------------------------------------------------------------------------------------------
class AdmValidator(_Base):
    def run(self):
        d = self.doc
        for k in K.ADM_REQUIRED_TOP:
            if k not in d:
                self.r.error("MISSING_FIELD", "$", f"required top-level member '{k}' missing")
        allowed = set(K.ADM_REQUIRED_TOP) | set(K.ADM_OPTIONAL_TOP)
        for k in d:
            if k not in allowed:
                code = "ANIM_IN_MODEL" if k == "animations" else "UNKNOWN_FIELD"
                self.r.error(code, "$", f"top-level member '{k}' is not permitted")
        self.check_asset()
        self.check_extensions_top()
        self.check_buffers()
        self.nodes = self.array("nodes")
        self.meshes = self.array("meshes")
        self.skins = self.array("skins")
        self.materials = self.array("materials")
        self.check_textures()
        self.check_shader_definitions()
        self.check_materials()
        self.check_texture_role_fallback_usage()
        self.check_meshes()
        self.check_nodes_and_scenes()
        self.check_skins()
        self.check_joint_display()
        self.check_node_mesh_usage()
        self.check_skeleton_profiles()
        self.check_facial_profiles()
        self.check_expressions()
        self.check_ik()
        self.check_component_roles()
        self.check_model_profiles()
        self.check_colliders()
        self.check_lods()
        self.check_attachments()
        self.check_humanoid_sockets()
        self.check_physical_metadata()
        self.check_physical_surfaces()
        self.check_interactive_surfaces()
        self.check_model_components()

    # textures ------------------------------------------------------------------------------------
    def check_textures(self):
        images = self.array("images")
        views = self.array("bufferViews")
        gpu_info, portable_dims, image_components = {}, {}, {}
        for i, im in enumerate(images):
            p = f"images[{i}]"
            if not self.keys(im, p, ("mimeType",), ("bufferView", "uri", "name", "sha256")):
                continue
            embedded = "bufferView" in im
            external = "uri" in im
            if embedded == external:
                self.r.error("IMAGE_SOURCE", p, "exactly one of bufferView or uri is required")
                continue
            if external:
                required = self.doc.get("extensionsRequired", [])
                if K.EXTERNAL_IMAGES_EXT not in required:
                    self.r.error("IMAGE_EXTERNAL_EXT", p,
                                 f"external image requires '{K.EXTERNAL_IMAGES_EXT}' in extensionsRequired")
                from .external_images import normalize_image_uri, valid_sha256
                try:
                    normalize_image_uri(im["uri"])
                except ValueError as exc:
                    self.r.error("IMAGE_EXTERNAL_URI", p + ".uri", str(exc))
                if "sha256" in im and not valid_sha256(im["sha256"]):
                    self.r.error("IMAGE_EXTERNAL_SHA256", p + ".sha256",
                                 "must be a lowercase 64-character SHA-256 hex digest")
                if not _is_str(im["mimeType"]) or im["mimeType"] not in K.IMAGE_MIMES:
                    self.r.error("IMAGE_MIME", p, f"mimeType {im['mimeType']!r} not allowed")
                elif im["mimeType"] == "image/jpeg":
                    image_components[i] = 3
                continue
            if "sha256" in im:
                self.r.error("IMAGE_SHA256", p + ".sha256", "sha256 is only valid for external images")
            if "name" in im and not _is_str(im["name"]):
                self.r.error("TYPE_STRING", p + ".name", "must be a string")
            if im["mimeType"] not in K.IMAGE_MIMES:
                self.r.error("IMAGE_MIME", p, f"mimeType {im['mimeType']!r} not allowed")
                continue
            if not self.index(im["bufferView"], len(views), p + ".bufferView", "bufferViews"):
                continue
            if im["bufferView"] not in self.good_views:
                continue
            v = views[im["bufferView"]]
            if self.bin.entries[v["chunkId"]].chunk_type != "IMAG":
                self.r.error("IMAGE_CHUNK_TYPE", p, "image views must reference IMAG chunks")
                continue
            if im["mimeType"] in K.GPU_IMAGE_MIMES:
                blob = read_view(self.doc, self.bin, im["bufferView"])
                try:
                    gpu_info[i] = gputex.parse(blob, im["mimeType"], strict=True)
                    image_components[i] = _image_component_count(
                        im["mimeType"], blob, gpu_info[i]["kind"]
                    )
                except gputex.GpuTextureError as exc:
                    self.r.error("IMAGE_DECODE", p, f"not a valid ADM-subset {im['mimeType']} image: {exc}")
                continue
            blob = read_view(self.doc, self.bin, im["bufferView"])
            if im["mimeType"] == "image/png":
                if not blob.startswith(b"\x89PNG\r\n\x1a\n") or b"IEND" not in blob[-12:]:
                    self.r.error("IMAGE_DECODE", p, "bufferView does not contain exactly one PNG image")
                elif b"acTL" in blob[:4096]:
                    self.r.error("IMAGE_ANIMATED", p, "animated PNG (APNG) is not allowed")
                else:
                    portable_dims[i] = gputex.portable_dims(blob, "image/png")
                    image_components[i] = _image_component_count(im["mimeType"], blob)
            elif im["mimeType"] == "image/jpeg":
                if not (blob.startswith(b"\xff\xd8\xff") and blob.rstrip(b"\x00").endswith(b"\xff\xd9")):
                    self.r.error("IMAGE_DECODE", p, "bufferView does not contain exactly one JPEG image")
                else:
                    portable_dims[i] = gputex.portable_dims(blob, "image/jpeg")
                    image_components[i] = _image_component_count(im["mimeType"], blob)
        samplers = self.array("samplers")
        for i, s in enumerate(samplers):
            p = f"samplers[{i}]"
            if not self.keys(s, p, (), ("magFilter", "minFilter", "wrapS", "wrapT", "name")):
                continue
            for k in ("magFilter", "minFilter"):
                if k in s and s[k] not in K.FILTERS:
                    self.r.error("SAMPLER_FILTER", f"{p}.{k}", f"invalid value {s[k]!r}")
            for k in ("wrapS", "wrapT"):
                if k in s and s[k] not in K.WRAPS:
                    self.r.error("SAMPLER_WRAP", f"{p}.{k}", f"invalid value {s[k]!r}")
        textures = self.array("textures")
        for i, t in enumerate(textures):
            p = f"textures[{i}]"
            if not self.keys(t, p, ("source",), ("sampler", "fallbackSource")):
                continue
            source_ok = self.index(t["source"], len(images), p + ".source", "images")
            source = images[t["source"]] if source_ok else {}
            mime = source.get("mimeType") if isinstance(source, dict) else None
            if mime in K.GPU_IMAGE_MIMES:
                if "fallbackSource" not in t:
                    self.r.error("IMAGE_FALLBACK_REQUIRED", p, f"{mime} requires a PNG/JPEG fallbackSource")
                elif self.index(t["fallbackSource"], len(images), p + ".fallbackSource", "images"):
                    fallback = images[t["fallbackSource"]]
                    if not isinstance(fallback, dict) or fallback.get("mimeType") not in K.PORTABLE_IMAGE_MIMES:
                        self.r.error("IMAGE_FALLBACK_TYPE", p, "fallbackSource must reference PNG/JPEG")
                    else:
                        info = gpu_info.get(t["source"])
                        dims = portable_dims.get(t["fallbackSource"])
                        if info and dims and tuple(dims) != (info["width"], info["height"]):
                            self.r.error("IMAGE_FALLBACK_SIZE", p,
                                         f"fallback is {dims[0]}x{dims[1]}, primary is "
                                         f"{info['width']}x{info['height']}")
            elif "fallbackSource" in t:
                self.r.error("IMAGE_FALLBACK_FORBIDDEN", p, "only KTX2/DDS sources may declare fallbackSource")
            if "sampler" in t:
                self.index(t["sampler"], len(samplers), p + ".sampler", "samplers")
            extensions = t.get("extensions")
            role_fallback = extensions.get(K.TEXTURE_ROLE_FALLBACK_EXT) if isinstance(extensions, dict) else None
            if role_fallback is not None:
                self.check_texture_role_fallback(
                    role_fallback, p + ".extensions." + K.TEXTURE_ROLE_FALLBACK_EXT,
                    t["source"], images, gpu_info, portable_dims, image_components)
        self._check_gpu_colorspace(textures, gpu_info)
        self.image_dimensions = dict(portable_dims)
        self.image_dimensions.update({i: (info["width"], info["height"]) for i, info in gpu_info.items()})
        self.image_components = image_components
        self.gpu_info = gpu_info
        self.r.image_components = image_components

    def check_texture_role_fallback(self, data, path, source_index, images,
                                    gpu_info, portable_dims, image_components):
        if not self.keys(data, path, ("version", "fallbacks")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TEXTURE_ROLE_FALLBACK_VERSION", path + ".version", "must be '1.0.0'")
        if K.TEXTURE_ROLE_FALLBACK_EXT not in self.doc.get("extensionsUsed", []):
            self.r.error("EXTENSION_NOT_DECLARED", path,
                         f"'{K.TEXTURE_ROLE_FALLBACK_EXT}' must be listed in extensionsUsed")
        if K.TEXTURE_ROLE_FALLBACK_EXT not in self.doc.get("extensionsRequired", []):
            self.r.error("TEXTURE_ROLE_FALLBACK_REQUIRED", path,
                         f"'{K.TEXTURE_ROLE_FALLBACK_EXT}' must be listed in extensionsRequired")
        primary = gpu_info.get(source_index) if _is_int(source_index) else None
        external_primary = (
            _is_int(source_index) and source_index < len(images)
            and isinstance(images[source_index], dict)
            and images[source_index].get("mimeType") in K.GPU_IMAGE_MIMES
            and "uri" in images[source_index]
        )
        if ((primary is None and not external_primary)
                or (primary is not None and (primary["kind"] != "BC5" or primary["srgb"]))):
            self.r.error("TEXTURE_ROLE_FALLBACK_PRIMARY", path,
                         "CORE_PBR_NORMAL requires a BC5 UNORM GPU source")
        fallbacks = data["fallbacks"]
        if not isinstance(fallbacks, list) or not fallbacks:
            self.r.error("TEXTURE_ROLE_FALLBACK_ENTRIES", path + ".fallbacks",
                         "must be a non-empty array")
            return
        seen_roles = set()
        for i, entry in enumerate(fallbacks):
            entry_path = f"{path}.fallbacks[{i}]"
            if not self.keys(entry, entry_path, ("role", "source")):
                continue
            role = entry["role"]
            if role != "CORE_PBR_NORMAL":
                self.r.error("TEXTURE_ROLE_FALLBACK_ROLE", entry_path + ".role",
                             "must be 'CORE_PBR_NORMAL'")
            if role in seen_roles:
                self.r.error("TEXTURE_ROLE_FALLBACK_DUPLICATE", entry_path + ".role",
                             f"duplicate fallback role {role!r}")
            seen_roles.add(role)
            image_index = entry["source"]
            if not self.index(image_index, len(images), entry_path + ".source", "images"):
                continue
            image = images[image_index]
            if not isinstance(image, dict) or image.get("mimeType") != "image/png":
                self.r.error("TEXTURE_ROLE_FALLBACK_IMAGE_TYPE", entry_path + ".source",
                             "CORE_PBR_NORMAL requires a lossless PNG fallback image")
                continue
            components = image_components.get(image_index)
            if components is not None and components < 3:
                self.r.error("TEXTURE_ROLE_FALLBACK_CHANNELS", entry_path + ".source",
                             "CORE_PBR_NORMAL fallback must contain at least three channels")
            dimensions = portable_dims.get(image_index)
            if primary and dimensions and tuple(dimensions) != (primary["width"], primary["height"]):
                self.r.error("TEXTURE_ROLE_FALLBACK_SIZE", entry_path + ".source",
                             f"fallback is {dimensions[0]}x{dimensions[1]}, primary is "
                             f"{primary['width']}x{primary['height']}")
        if "CORE_PBR_NORMAL" not in seen_roles:
            self.r.error("TEXTURE_ROLE_FALLBACK_ROLE", path + ".fallbacks",
                         "must include the CORE_PBR_NORMAL role")

    def check_texture_role_fallback_usage(self):
        used_as_normal = {
            ref.get("index")
            for material in self.array("materials")
            if isinstance(material, dict)
            for ref in (material.get("normalTexture"),)
            if isinstance(ref, dict) and _is_int(ref.get("index"))
        }
        for i, texture in enumerate(self.array("textures")):
            extensions = texture.get("extensions") if isinstance(texture, dict) else None
            if (isinstance(extensions, dict)
                    and K.TEXTURE_ROLE_FALLBACK_EXT in extensions
                    and i not in used_as_normal):
                self.r.error(
                    "TEXTURE_ROLE_FALLBACK_UNUSED", f"textures[{i}].extensions.{K.TEXTURE_ROLE_FALLBACK_EXT}",
                    "CORE_PBR_NORMAL fallback is valid only when the texture is used by normalTexture",
                )

    def _check_gpu_colorspace(self, textures, gpu_info):
        """GPU texture sRGB/UNORM variant must match how the material decodes the texture (§8.6)."""
        if not gpu_info:
            return
        roles = (("baseColorTexture", True), ("emissiveTexture", True), ("metallicRoughnessTexture", False),
                 ("normalTexture", False), ("occlusionTexture", False))
        for mi, mat in enumerate(self.array("materials")):
            if not isinstance(mat, dict):
                continue
            for key, srgb in roles:
                ref = mat.get(key)
                ti = ref.get("index") if isinstance(ref, dict) else None
                if not isinstance(ti, int) or not 0 <= ti < len(textures) or not isinstance(textures[ti], dict):
                    continue
                info = gpu_info.get(textures[ti].get("source"))
                if info and info["srgb"] != srgb:
                    want = "sRGB" if srgb else "UNORM (linear)"
                    self.r.error("IMAGE_COLORSPACE", f"materials[{mi}].{key}",
                                 f"texture {ti} must use the {want} variant of its GPU format")
            extensions = mat.get("extensions", {})
            control_map = extensions.get(K.TERRAIN_CONTROL_MAP_EXT) if isinstance(extensions, dict) else None
            ref = control_map.get("texture") if isinstance(control_map, dict) else None
            ti = ref.get("index") if isinstance(ref, dict) else None
            if isinstance(ti, int) and not isinstance(ti, bool) and 0 <= ti < len(textures):
                texture = textures[ti]
                info = gpu_info.get(texture.get("source")) if isinstance(texture, dict) else None
                if info and info["srgb"]:
                    self.r.error("IMAGE_COLORSPACE",
                                 f"materials[{mi}].extensions.{K.TERRAIN_CONTROL_MAP_EXT}.texture",
                                 f"texture {ti} must use the UNORM (linear) variant of its GPU format")
            macro_color = extensions.get(K.TERRAIN_MACRO_COLOR_EXT) if isinstance(extensions, dict) else None
            ref = macro_color.get("texture") if isinstance(macro_color, dict) else None
            ti = ref.get("index") if isinstance(ref, dict) else None
            if isinstance(ti, int) and not isinstance(ti, bool) and 0 <= ti < len(textures):
                texture = textures[ti]
                info = gpu_info.get(texture.get("source")) if isinstance(texture, dict) else None
                if info and not info["srgb"]:
                    self.r.error("IMAGE_COLORSPACE",
                                 f"materials[{mi}].extensions.{K.TERRAIN_MACRO_COLOR_EXT}.texture",
                                 f"texture {ti} must use the sRGB variant of its GPU format")
            macro_normal = extensions.get(K.TERRAIN_MACRO_NORMAL_EXT) if isinstance(extensions, dict) else None
            ref = macro_normal.get("texture") if isinstance(macro_normal, dict) else None
            ti = ref.get("index") if isinstance(ref, dict) else None
            if isinstance(ti, int) and not isinstance(ti, bool) and 0 <= ti < len(textures):
                texture = textures[ti]
                info = gpu_info.get(texture.get("source")) if isinstance(texture, dict) else None
                if info and info["kind"] != "BC5":
                    self.r.error("TERRAIN_MACRO_NORMAL_FORMAT",
                                 f"materials[{mi}].extensions.{K.TERRAIN_MACRO_NORMAL_EXT}.texture",
                                 f"GPU source for texture {ti} must use BC5 UNORM")
                elif info and info["srgb"]:
                    self.r.error("IMAGE_COLORSPACE",
                                 f"materials[{mi}].extensions.{K.TERRAIN_MACRO_NORMAL_EXT}.texture",
                                 f"texture {ti} must use the UNORM (linear) variant of BC5")
            shader = mat.get("shader")
            if isinstance(shader, dict):
                shader_key = (shader.get("id"), shader.get("version"))
                definitions = K.OFFICIAL_SHADERS.get(shader_key, ())
                values = mat.get("shaderParameters")
                if isinstance(values, dict):
                    for parameter in definitions:
                        name = parameter["name"]
                        reference = values.get(name, parameter["default"])
                        if parameter["type"] != "TEXTURE" or not isinstance(reference, dict):
                            continue
                        ti = reference.get("index")
                        if not isinstance(ti, int) or not 0 <= ti < len(textures):
                            continue
                        texture = textures[ti]
                        info = gpu_info.get(texture.get("source")) if isinstance(texture, dict) else None
                        if info and info["srgb"] != (name in K.SHADER_COLOR_TEXTURES):
                            want = "sRGB" if name in K.SHADER_COLOR_TEXTURES else "UNORM (linear)"
                            self.r.error("IMAGE_COLORSPACE", f"materials[{mi}].shaderParameters.{name}",
                                         f"texture {ti} must use the {want} variant of its GPU format")

    # shaders -------------------------------------------------------------------------------------
    def check_shader_param_def(self, prm, p, ntex):
        if not self.keys(prm, p, ("name", "type", "default", "description"),
                         ("minimum", "maximum", "animatable", "values")):
            return False
        ok = True
        if not isinstance(prm["name"], str) or not PARAM_NAME_RE.match(prm["name"]):
            self.r.error("SHADER_PARAM_NAME", p + ".name", f"invalid parameter name {prm['name']!r}")
            ok = False
        typ = prm["type"]
        if typ not in K.SHADER_PARAM_TYPES:
            self.r.error("SHADER_PARAM_TYPE", p + ".type", f"invalid parameter type {typ!r}")
            return False
        if not _nonblank(prm["description"]) or len(prm["description"]) > 2048:
            self.r.error("TEXT_BLANK", p + ".description", "description must be non-whitespace text <= 2048")
        numeric = typ in K.SHADER_NUMERIC_DIMS
        if typ == "ENUM":
            values = prm.get("values")
            if (not isinstance(values, list) or not values
                    or any(not isinstance(value, str) or not value for value in values)
                    or len(values) != len(set(values))):
                self.r.error("SHADER_PARAM_ENUM_VALUES", p + ".values",
                             "ENUM parameters need a non-empty list of unique strings")
                ok = False
        elif "values" in prm:
            self.r.error("SHADER_PARAM_ENUM_VALUES", p + ".values", "values are allowed only for ENUM parameters")
            ok = False
        if "animatable" in prm:
            if not isinstance(prm["animatable"], bool):
                self.r.error("TYPE_BOOL", p + ".animatable", "must be a boolean")
            elif prm["animatable"] and not numeric:
                self.r.error("SHADER_PARAM_ANIMATABLE", p + ".animatable", f"{typ} parameters cannot be animatable")
        for b in ("minimum", "maximum"):
            if b not in prm:
                continue
            if not numeric:
                self.r.error("SHADER_PARAM_BOUNDS", f"{p}.{b}", f"bounds are not allowed for {typ}")
                ok = False
                continue
            n = K.SHADER_NUMERIC_DIMS[typ]
            if not ((n == 1 and _is_num(prm[b])) or (n > 1 and _is_vec(prm[b], n))):
                self.r.error("SHADER_PARAM_BOUNDS", f"{p}.{b}", f"must be {'a finite number' if n == 1 else f'{n} finite numbers'}")
                ok = False
        if ok and numeric and "minimum" in prm and "maximum" in prm:
            lo = prm["minimum"] if isinstance(prm["minimum"], list) else [prm["minimum"]]
            hi = prm["maximum"] if isinstance(prm["maximum"], list) else [prm["maximum"]]
            if any(a > b for a, b in zip(lo, hi)):
                self.r.error("SHADER_PARAM_BOUNDS", p, "minimum must be <= maximum componentwise")
                ok = False
        if ok:
            err = param_value_error(prm, prm["default"], ntex)
            if err:
                self.r.error("SHADER_PARAM_DEFAULT", p + ".default", err)
        return ok

    def check_shader_definitions(self):
        ntex = len(self.array("textures"))
        defs = self.array("shaderDefinitions")
        seen = set()
        for i, d in enumerate(defs):
            p = f"shaderDefinitions[{i}]"
            if not self.keys(d, p, ("id", "version", "parameters"), ("description", "author")):
                continue
            sid, ver = d["id"], d["version"]
            if not isinstance(sid, str) or not SHADER_ID_RE.match(sid) or not 3 <= len(sid.encode()) <= 160:
                self.r.error("SHADER_ID", p + ".id", f"invalid shader id {sid!r}")
            elif sid.startswith("adm."):
                self.r.error("SHADER_OFFICIAL_REDEFINED", p + ".id", "official adm.* shaders must not be embedded")
            if not is_exact_semver(ver):
                self.r.error("SHADER_VERSION", p + ".version", f"invalid exact SemVer {ver!r}")
            key = (sid, ver) if isinstance(sid, str) and isinstance(ver, str) else None
            if key in seen:
                self.r.error("SHADER_DEFINITION_DUPLICATE", p, f"duplicate definition {sid}@{ver}")
            seen.add(key)
            for k in ("description", "author"):
                if k in d and not _is_str(d[k]):
                    self.r.error("TYPE_STRING", f"{p}.{k}", "must be a string")
            if not isinstance(d["parameters"], list):
                self.r.error("TYPE_ARRAY", p + ".parameters", "must be an array")
                continue
            names = set()
            for j, prm in enumerate(d["parameters"]):
                pp = f"{p}.parameters[{j}]"
                if self.check_shader_param_def(prm, pp, ntex):
                    if prm["name"] in names:
                        self.r.error("SHADER_PARAM_DUPLICATE", pp + ".name", f"duplicate parameter {prm['name']!r}")
                    names.add(prm["name"])
        self.shaders = shader_registry(self.doc)

    def check_layer_record(self, rec, p):
        if not self.keys(rec, p, ("baseColorFactor", "metallicFactor", "roughnessFactor", "emissiveFactor"),
                         ("normalFactor",)):
            return
        if not (_is_vec(rec["baseColorFactor"], 4) and all(0 <= x <= 1 for x in rec["baseColorFactor"])):
            self.r.error("MATERIAL_RANGE", p + ".baseColorFactor", "must be 4 numbers in [0,1]")
        for k in ("metallicFactor", "roughnessFactor"):
            if not (_is_num(rec[k]) and 0 <= rec[k] <= 1):
                self.r.error("MATERIAL_RANGE", f"{p}.{k}", "must be a number in [0,1]")
        if not (_is_vec(rec["emissiveFactor"], 3) and all(x >= 0 for x in rec["emissiveFactor"])):
            self.r.error("MATERIAL_RANGE", p + ".emissiveFactor", "must be 3 finite numbers >= 0")
        if "normalFactor" in rec and not (_is_vec(rec["normalFactor"], 3) and vlen(rec["normalFactor"]) > 0):
            self.r.error("MATERIAL_LAYER_NORMAL", p + ".normalFactor", "must be a nonzero vec3")

    def check_material_shader(self, m, p, ntex):
        if "animationId" in m:
            aid = m["animationId"]
            if not isinstance(aid, str) or not ANIMATION_ID_RE.match(aid):
                self.r.error("MATERIAL_ANIMATION_ID", p + ".animationId", f"invalid animationId {aid!r}")
            elif aid in self.animation_ids:
                self.r.error("MATERIAL_ANIMATION_ID_DUPLICATE", p + ".animationId", f"duplicate animationId {aid!r}")
            else:
                self.animation_ids[aid] = m
        key = K.SHADER_CORE
        if "shader" in m:
            sh = m["shader"]
            if not self.keys(sh, p + ".shader", ("id", "version")):
                return
            sid, ver = sh["id"], sh["version"]
            if not isinstance(sid, str) or not SHADER_ID_RE.match(sid) or not 3 <= len(sid.encode()) <= 160:
                self.r.error("SHADER_ID", p + ".shader.id", f"invalid shader id {sid!r}")
                return
            if not is_exact_semver(ver):
                self.r.error("SHADER_VERSION", p + ".shader.version", f"invalid exact SemVer {ver!r}")
                return
            key = (sid, ver)
        if key != K.SHADER_CORE:
            missing = [field for field in K.PBR_FALLBACK_FIELDS if field not in m]
            if missing:
                self.r.error("ADM_ERR_MISSING_PBR_FALLBACK", p,
                             f"non-core shaders require explicit portable PBR fields: {', '.join(missing)}")
        if key[0] == K.SHADER_CUTOUT[0] and m.get("alphaMode", "OPAQUE") != "MASK":
            self.r.error("SHADER_CUTOUT_ALPHA_MODE", p + ".alphaMode",
                         f"{key[0]}@{key[1]} requires alphaMode MASK")
        if key[0] == K.SHADER_EMISSIVE[0]:
            emission = m.get("emissiveFactor", [0.0, 0.0, 0.0])
            if not isinstance(emission, list) or not any(isinstance(x, (int, float)) and x > 0 for x in emission):
                self.r.error("SHADER_EMISSIVE_EMPTY", p + ".emissiveFactor",
                             f"{key[0]}@{key[1]} requires a nonzero emissiveFactor")
        if key[0] == K.SHADER_DECAL[0] and m.get("alphaMode", "OPAQUE") != "BLEND":
            self.r.error("SHADER_DECAL_ALPHA_MODE", p + ".alphaMode",
                         f"{key[0]}@{key[1]} requires alphaMode BLEND")
        if key[0] in (K.SHADER_GLASS[0], K.SHADER_WATER[0]) and m.get("alphaMode", "OPAQUE") != "BLEND":
            self.r.error("SHADER_TRANSPARENT_ALPHA_MODE", p + ".alphaMode",
                         f"{key[0]}@{key[1]} requires alphaMode BLEND")
        if key[0] == K.SHADER_FOLIAGE[0] and (
                m.get("alphaMode", "OPAQUE") != "MASK" or m.get("doubleSided", False) is not True):
            self.r.error("SHADER_FOLIAGE_SURFACE_MODE", p,
                         f"{key[0]}@{key[1]} requires alphaMode MASK and doubleSided true")
        params = self.shaders.get(key)
        if params is None:
            if key[0].startswith("adm."):
                self.r.warning("SHADER_UNKNOWN_OFFICIAL", p + ".shader",
                               f"official shader {key[0]}@{key[1]} unknown to this validator; PBR fallback applies")
            else:
                self.r.error("SHADER_DEFINITION_MISSING", p + ".shader",
                             f"custom shader {key[0]}@{key[1]} has no embedded shaderDefinitions entry")
        sp = m.get("shaderParameters")
        if sp is not None:
            if not isinstance(sp, dict):
                self.r.error("TYPE_OBJECT", p + ".shaderParameters", "must be a JSON object")
            elif key == K.SHADER_CORE and sp:
                self.r.error("SHADER_CORE_PARAMETERS", p + ".shaderParameters",
                             "the core PBR shader must not have shader parameters")
            elif params is not None:
                for name, val in sp.items():
                    prm = params.get(name)
                    if prm is None:
                        self.r.error("SHADER_PARAM_UNKNOWN", f"{p}.shaderParameters.{name}",
                                     f"unknown parameter for {key[0]}@{key[1]}")
                        continue
                    err = param_value_error(prm, val, ntex)
                    if err:
                        self.r.error("SHADER_PARAM_VALUE", f"{p}.shaderParameters.{name}", err)
                    elif prm.get("type") == "TEXTURE" and isinstance(val, dict):
                        self.material_uv_needs.setdefault(self._mi, set()).add("TEXCOORD_%d" % val.get("texCoord", 0))
        if (params and isinstance(sp, (dict, type(None))) and "parallax_min_steps" in params
                and "parallax_max_steps" in params):
            minimum_default = params["parallax_min_steps"].get("default", 8)
            maximum_default = params["parallax_max_steps"].get("default", 32)
            minimum = sp.get("parallax_min_steps", minimum_default) if sp else minimum_default
            maximum = sp.get("parallax_max_steps", maximum_default) if sp else maximum_default
            if (not _is_num(minimum) or not _is_num(maximum) or int(minimum) != minimum or int(maximum) != maximum
                    or not 1 <= minimum <= maximum <= 256):
                self.r.error("SHADER_POM_STEPS", p + ".shaderParameters",
                             "parallax steps must be integers satisfying 1 <= min <= max <= 256")
        layer_count = K.SHADER_LAYERED_HEIGHT_COUNTS.get(key)
        if layer_count and isinstance(sp, (dict, type(None))):
            for index in range(layer_count):
                prefix = f"layer{index}_"
                base_ref = sp.get(prefix + "texture") if sp else None
                base_uv = base_ref.get("texCoord", 0) if isinstance(base_ref, dict) else 0
                for name, prm in params.items():
                    if not name.startswith(prefix) or prm.get("type") != "TEXTURE":
                        continue
                    ref = sp.get(name, prm.get("default")) if sp else prm.get("default")
                    if isinstance(ref, dict) and ref.get("texCoord", 0) != base_uv:
                        self.r.error("SHADER_LAYER_TEXCOORD", f"{p}.shaderParameters.{name}",
                                     f"must use the layer albedo UV set TEXCOORD_{base_uv}")
            mode = sp.get("parallax_mode", params["parallax_mode"]["default"]) if sp else \
                params["parallax_mode"]["default"]
            if mode != "NONE":
                for index in range(layer_count):
                    height = sp.get(f"layer{index}_height_texture") if sp else None
                    scale = sp.get(f"layer{index}_parallax_scale",
                                   params[f"layer{index}_parallax_scale"]["default"]) if sp else \
                        params[f"layer{index}_parallax_scale"]["default"]
                    if height is not None and _is_num(scale) and scale > 0.0:
                        self.material_uv_needs.setdefault(self._mi, set()).add("@normalmap")
        if params and any(pr.get("animatable") for pr in params.values()) and "animationId" not in m:
            self.r.error("MATERIAL_ANIMATION_ID_REQUIRED", p,
                         "materials using a shader with animatable parameters must provide animationId")
        ext = m.get("extensions") if isinstance(m.get("extensions"), dict) else {}
        layers = ext.get(K.LAYERS_EXT)
        if key == K.SHADER_LAYERED:
            if layers is None:
                self.r.error("MATERIAL_LAYERS_MISSING", p, f"{key[0]} requires extensions.{K.LAYERS_EXT}")
        elif layers is not None:
            self.r.warning("MATERIAL_LAYERS_UNUSED", p, f"{K.LAYERS_EXT} present but shader is not {K.SHADER_LAYERED[0]}")
        if layers is not None:
            lp = f"{p}.extensions.{K.LAYERS_EXT}"
            if self.keys(layers, lp, ("base", "overlay"), ("maskTexture",)):
                self.check_layer_record(layers["base"], lp + ".base")
                self.check_layer_record(layers["overlay"], lp + ".overlay")
                if "maskTexture" in layers:
                    ref = layers["maskTexture"]
                    if self.keys(ref, lp + ".maskTexture", ("index",), ("texCoord",)):
                        self.index(ref["index"], ntex, lp + ".maskTexture.index", "textures")
                        tc = ref.get("texCoord", 0)
                        if tc not in (0, 1) or type(tc) is not int:
                            self.r.error("MATERIAL_TEXCOORD", lp + ".maskTexture.texCoord", "must be 0 or 1")
                        else:
                            self.material_uv_needs.setdefault(self._mi, set()).add("TEXCOORD_%d" % tc)
        vertex = ext.get(K.VERTEX_CONTROL_EXT)
        if vertex is not None:
            vp = f"{p}.extensions.{K.VERTEX_CONTROL_EXT}"
            if K.VERTEX_CONTROL_EXT not in self.doc.get("extensionsRequired", []):
                self.r.error("VERTEX_CONTROL_REQUIRED", vp,
                             f"'{K.VERTEX_CONTROL_EXT}' must be listed in extensionsRequired")
            if self.keys(vertex, vp, (), ("tintPalette", "tintMode", "parameters")):
                mode = vertex.get("tintMode", "MULTIPLY")
                if mode not in ("MULTIPLY", "REPLACE"):
                    self.r.error("VERTEX_CONTROL_TINT_MODE", vp + ".tintMode",
                                 "must be MULTIPLY or REPLACE")
                params = vertex.get("parameters", {})
                bounds = {"tintOffset": (-1024.0, 1024.0), "normalMultiplier": (0.0, 4.0),
                          "reflectionMultiplier": (0.0, 4.0), "wetnessOffset": (-1.0, 1.0)}
                if not isinstance(params, dict):
                    self.r.error("TYPE_OBJECT", vp + ".parameters", "must be a JSON object")
                else:
                    for name, value in params.items():
                        if name not in bounds:
                            self.r.error("VERTEX_CONTROL_PARAMETER", vp + ".parameters." + str(name),
                                         "unknown vertex-control parameter")
                            continue
                        lo, hi = bounds[name]
                        if not _is_num(value) or not lo <= value <= hi:
                            self.r.error("VERTEX_CONTROL_PARAMETER", vp + ".parameters." + name,
                                         f"must be finite in [{lo},{hi}]")
                if "tintPalette" in vertex:
                    ref = vertex["tintPalette"]
                    if self.keys(ref, vp + ".tintPalette", ("index",), ("texCoord",)):
                        if self.index(ref["index"], ntex, vp + ".tintPalette.index", "textures"):
                            texture = self.doc["textures"][ref["index"]]
                            sampler_index = texture.get("sampler")
                            if sampler_index is None:
                                self.r.error("VERTEX_CONTROL_PALETTE_FILTER", vp + ".tintPalette",
                                             "tint palette texture requires an explicit NEAREST sampler")
                            elif _is_int(sampler_index) and sampler_index < len(self.array("samplers")):
                                sampler = self.doc["samplers"][sampler_index]
                                if sampler.get("magFilter", "LINEAR") != "NEAREST" or \
                                        sampler.get("minFilter", "LINEAR") != "NEAREST":
                                    self.r.error("VERTEX_CONTROL_PALETTE_FILTER", vp + ".tintPalette",
                                                 "tint palettes require NEAREST minification and magnification")
                            source = texture.get("fallbackSource", texture.get("source"))
                            dims = self.image_dimensions.get(source)
                            if dims and not 1 <= dims[1] <= K.TINT_PALETTE_MAX_HEIGHT:
                                self.r.error("VERTEX_CONTROL_PALETTE_SIZE", vp + ".tintPalette",
                                             f"tint palette image height must be 1-{K.TINT_PALETTE_MAX_HEIGHT}, "
                                             f"got {dims[1]}")

    # materials -----------------------------------------------------------------------------------
    def check_materials(self):
        ntex = len(self.array("textures"))
        self.material_uv_needs = {}
        self.animation_ids = {}
        for i, m in enumerate(self.materials):
            p = f"materials[{i}]"
            if not self.keys(m, p, (), ("name", "baseColorFactor", "baseColorTexture", "metallicFactor",
                                         "roughnessFactor", "metallicRoughnessTexture", "normalTexture",
                                         "occlusionTexture", "emissiveTexture", "emissiveFactor", "alphaMode",
                                         "alphaCutoff", "doubleSided", "shader", "shaderParameters",
                                         "animationId", "extensions")):
                continue
            needs = set()
            if "baseColorFactor" in m and not (_is_vec(m["baseColorFactor"], 4)
                                               and all(0 <= x <= 1 for x in m["baseColorFactor"])):
                self.r.error("MATERIAL_RANGE", p + ".baseColorFactor", "must be 4 numbers in [0,1]")
            for k in ("metallicFactor", "roughnessFactor", "alphaCutoff"):
                if k in m and not (_is_num(m[k]) and 0 <= m[k] <= 1):
                    self.r.error("MATERIAL_RANGE", f"{p}.{k}", "must be a number in [0,1]")
            if "emissiveFactor" in m and not (_is_vec(m["emissiveFactor"], 3)
                                              and all(x >= 0 for x in m["emissiveFactor"])):
                self.r.error("MATERIAL_RANGE", p + ".emissiveFactor", "must be 3 finite numbers >= 0")
            if "alphaMode" in m and m["alphaMode"] not in K.ALPHA_MODES:
                self.r.error("MATERIAL_ALPHA_MODE", p + ".alphaMode", f"invalid value {m['alphaMode']!r}")
            if "doubleSided" in m and not isinstance(m["doubleSided"], bool):
                self.r.error("TYPE_BOOL", p + ".doubleSided", "must be a boolean")
            for k in ("baseColorTexture", "metallicRoughnessTexture", "emissiveTexture", "normalTexture",
                      "occlusionTexture"):
                if k not in m:
                    continue
                ref = m[k]
                extra = ("scale",) if k == "normalTexture" else ("strength",) if k == "occlusionTexture" else ()
                if not self.keys(ref, f"{p}.{k}", ("index",), ("texCoord",) + extra):
                    continue
                self.index(ref["index"], ntex, f"{p}.{k}.index", "textures")
                tc = ref.get("texCoord", 0)
                if tc not in (0, 1) or type(tc) is not int:
                    self.r.error("MATERIAL_TEXCOORD", f"{p}.{k}.texCoord", "must be 0 or 1")
                else:
                    needs.add("TEXCOORD_%d" % tc)
                if "scale" in ref and not (_is_num(ref["scale"]) and ref["scale"] >= 0):
                    self.r.error("MATERIAL_RANGE", f"{p}.{k}.scale", "must be a finite number >= 0")
                if "strength" in ref and not (_is_num(ref["strength"]) and 0 <= ref["strength"] <= 1):
                    self.r.error("MATERIAL_RANGE", f"{p}.{k}.strength", "must be in [0,1]")
                if k == "normalTexture":
                    needs.add("@normalmap")
            self.material_uv_needs[i] = needs
            self._mi = i
            extensions = m.get("extensions")
            if isinstance(extensions, dict) and K.MATERIAL_SYSTEM_EXT in extensions:
                extension_path = f"{p}.extensions.{K.MATERIAL_SYSTEM_EXT}"
                try:
                    validate_material_payload(
                        extensions[K.MATERIAL_SYSTEM_EXT], texture_count=ntex
                    )
                except MaterialSystemError as error:
                    detail = "" if error.path == "$" else "." + error.path
                    self.r.error(error.code, extension_path + detail, error.message)
                else:
                    material_system = extensions[K.MATERIAL_SYSTEM_EXT]
                    if material_system_requires_extension(material_system):
                        required = self.doc.get("extensionsRequired", [])
                        if not isinstance(required, list) or K.MATERIAL_SYSTEM_EXT not in required:
                            self.r.error(
                                "MATERIAL_SYSTEM_REQUIRED_DECLARATION",
                                extension_path,
                                "required material-system behavior must be listed in extensionsRequired",
                            )
                    physical_ids = {
                        item["id"]
                        for item in self.array("physicalMaterials")
                        if isinstance(item, dict) and isinstance(item.get("id"), str)
                    }
                    for layer_index, layer in enumerate(
                        material_system["family"].get("layers", [])
                    ):
                        physical_id = layer.get("physicalSurfaceId")
                        if physical_id is not None and physical_id not in physical_ids:
                            self.r.error(
                                "MATERIAL_SYSTEM_PHYSICAL_SURFACE_REFERENCE",
                                f"{extension_path}.family.layers[{layer_index}].physicalSurfaceId",
                                "must reference an existing physicalMaterials id",
                            )
                    for _texture_path, texture_ref in material_texture_parameter_values(
                        material_system
                    ):
                        needs.add("TEXCOORD_%d" % texture_ref.get("texCoord", 0))
            self.check_material_shader(m, p, ntex)
            self.check_material_height(m, p, ntex)
            self.check_parallax_self_shadow(m, p)
            self.check_material_displacement(m, p, ntex)
            self.check_material_distance_lod(m, p)
            self.check_terrain_surface(m, p)
            self.check_terrain_control_map(m, p, ntex)
            self.check_terrain_macro_color(m, p, ntex)
            self.check_terrain_macro_normal(m, p, ntex)
            self.check_terrain_anti_tiling(m, p)
            self.check_terrain_stochastic_sampling(m, p)
            self.check_terrain_triplanar(m, p)
            self.check_terrain_detail_maps(m, p, ntex)
            self.check_terrain_layer_normal_strength(m, p)
            self.check_terrain_layer_blend_softness(m, p)
            self.check_terrain_layer_porosity(m, p)

    def check_terrain_surface(self, material, path):
        extensions = material.get("extensions", {})
        data = extensions.get(K.TERRAIN_SURFACE_EXT) if isinstance(extensions, dict) else None
        if data is None:
            return
        p = f"{path}.extensions.{K.TERRAIN_SURFACE_EXT}"
        if not self.keys(data, p, ("version", "surfaceIds")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_SURFACE_VERSION", p + ".version", "must be '1.0.0'")
        ids = data["surfaceIds"]
        if not isinstance(ids, list) or not 1 <= len(ids) <= 4:
            self.r.error("TERRAIN_SURFACE_IDS", p + ".surfaceIds", "must contain one to four IDs")
            return
        seen = set()
        for index, ident in enumerate(ids):
            entry = f"{p}.surfaceIds[{index}]"
            if not isinstance(ident, str) or not ident.strip():
                self.r.error("TERRAIN_SURFACE_ID", entry, "must be a non-empty string")
                continue
            try:
                encoded_length = len(ident.encode("utf-8"))
            except UnicodeEncodeError:
                self.r.error("TERRAIN_SURFACE_ID", entry, "must be valid UTF-8")
                continue
            if encoded_length > 128:
                self.r.error("TERRAIN_SURFACE_ID", entry, "must not exceed 128 UTF-8 bytes")
            if ident in seen:
                self.r.error("TERRAIN_SURFACE_DUPLICATE", entry, f"duplicate surface ID {ident!r}")
            seen.add(ident)
        required = self.doc.get("extensionsRequired", [])
        if isinstance(required, list) and K.TERRAIN_SURFACE_EXT in required:
            self.r.error("TERRAIN_SURFACE_REQUIRED", p,
                         "must not be listed in extensionsRequired because it does not change rendering")

    def check_terrain_control_map(self, material, path, texture_count):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.TERRAIN_CONTROL_MAP_EXT not in extensions:
            return
        key = K.TERRAIN_CONTROL_MAP_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        optional = ("texture", "mapping", "origin", "scale", "offset", "strength",
                    "channelOrder", "overrideMask")
        if not self.keys(data, p, ("version", "mode"), optional):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_CONTROL_MAP_VERSION", p + ".version", "must be '1.0.0'")
        mode = data["mode"]
        if mode not in K.TERRAIN_CONTROL_MAP_MODES:
            self.r.error("TERRAIN_CONTROL_MAP_MODE", p + ".mode",
                         "must be one of the registered Control Map modes")
            return
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_CONTROL_MAP_USED", p, f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_CONTROL_MAP_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_CONTROL_MAP_PROFILES:
            self.r.error("TERRAIN_CONTROL_MAP_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        surface_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        if not isinstance(surface_ids, list) or len(surface_ids) != 4:
            self.r.error("TERRAIN_CONTROL_MAP_SURFACES", p,
                         f"requires four stable IDs in {K.TERRAIN_SURFACE_EXT}.surfaceIds")
        mapping = data.get("mapping", "UV")
        if mapping not in ("UV", "WORLD_PLANAR_XZ"):
            self.r.error("TERRAIN_CONTROL_MAP_MAPPING", p + ".mapping",
                         "must be UV or WORLD_PLANAR_XZ")
        if mapping == "UV" and "origin" in data:
            self.r.error("TERRAIN_CONTROL_MAP_ORIGIN", p + ".origin",
                         "is only valid with WORLD_PLANAR_XZ")
        elif mapping == "WORLD_PLANAR_XZ" and "origin" in data and (
                not _is_vec(data["origin"], 2) or any(abs(value) > 1e9 for value in data["origin"])):
            self.r.error("TERRAIN_CONTROL_MAP_ORIGIN", p + ".origin",
                         "must be a finite two-component vector bounded by 1e9 meters")
        texture = data.get("texture")
        if "texture" not in data and mode == "VERTEX_ONLY":
            pass
        elif not self.keys(texture, p + ".texture", ("index",), ("texCoord",)):
            self.r.error("TERRAIN_CONTROL_MAP_TEXTURE", p + ".texture",
                         "is required for this mode and must reference a texture")
        elif self.index(texture["index"], texture_count, p + ".texture.index", "textures"):
            if mapping == "UV":
                tex_coord = texture.get("texCoord", 0)
                if type(tex_coord) is not int or tex_coord not in (0, 1):
                    self.r.error("MATERIAL_TEXCOORD", p + ".texture.texCoord", "must be 0 or 1")
                elif mode != "VERTEX_ONLY":
                    self.material_uv_needs.setdefault(self._mi, set()).add(f"TEXCOORD_{tex_coord}")
            elif "texCoord" in texture:
                self.r.error("TERRAIN_CONTROL_MAP_TEXCOORD", p + ".texture.texCoord",
                             "must be omitted with WORLD_PLANAR_XZ")
            texture_record = self.array("textures")[texture["index"]]
            if isinstance(texture_record, dict) and "sampler" in texture_record:
                sampler_index = texture_record["sampler"]
                samplers = self.array("samplers")
                if _is_int(sampler_index) and sampler_index < len(samplers):
                    sampler = samplers[sampler_index]
                    if isinstance(sampler, dict) and (
                            sampler.get("magFilter", "LINEAR") != "LINEAR" or
                            sampler.get("minFilter", "LINEAR") != "LINEAR"):
                        self.r.error("TERRAIN_CONTROL_MAP_FILTER", p + ".texture",
                                     "Control Maps require LINEAR minification and magnification")
            if isinstance(texture_record, dict) and mode != "VERTEX_ONLY":
                required_components = 3 if mode == "TEXTURE_RGB_IMPLICIT" else 4
                images = self.array("images")
                checked_images = set()
                for image_field in ("source", "fallbackSource"):
                    image_index = texture_record.get(image_field)
                    if not _is_int(image_index) or image_index in checked_images:
                        continue
                    checked_images.add(image_index)
                    if image_index >= len(images):
                        continue
                    image = images[image_index]
                    if not isinstance(image, dict) or image.get("mimeType") not in K.IMAGE_MIMES:
                        continue
                    component_count = self.image_components.get(image_index)
                    if component_count is None:
                        continue
                    if component_count < required_components:
                        self.r.error(
                            "TERRAIN_CONTROL_MAP_CHANNELS", p + ".texture",
                            f"mode {mode} requires at least {required_components} decoded image channels; "
                            f"image {image_index} provides {component_count!r}"
                        )
        for field, default, limit in (("scale", (1.0, 1.0), 1e6),
                                      ("offset", (0.0, 0.0), 1e9)):
            if field in data and (
                    not _is_vec(data[field], 2) or any(abs(value) > limit for value in data[field])):
                self.r.error("TERRAIN_CONTROL_MAP_RANGE", p + "." + field,
                             f"must be a finite two-component vector bounded by {limit:g}")
        scale = data.get("scale", [1.0, 1.0])
        if _is_vec(scale, 2) and scale[0] == 0.0 and scale[1] == 0.0:
            self.r.error("TERRAIN_CONTROL_MAP_SCALE", p + ".scale", "must not be [0,0]")
        if "strength" in data and not (_is_num(data["strength"]) and 0.0 <= data["strength"] <= 1.0):
            self.r.error("TERRAIN_CONTROL_MAP_STRENGTH", p + ".strength", "must be in [0,1]")
        order = data.get("channelOrder", [0, 1, 2, 3])
        if not isinstance(order, list) or len(order) != 4 or \
                any(type(value) is not int for value in order) or sorted(order) != [0, 1, 2, 3]:
            self.r.error("TERRAIN_CONTROL_MAP_CHANNEL_ORDER", p + ".channelOrder",
                         "must be a permutation of [0,1,2,3]")
        if "overrideMask" in data:
            if mode != "VERTEX_OVERRIDE":
                self.r.error("TERRAIN_CONTROL_MAP_OVERRIDE_MASK", p + ".overrideMask",
                             "is valid only for VERTEX_OVERRIDE")
            if not _is_vec(data["overrideMask"], 4) or any(
                    value < 0.0 or value > 1.0 for value in data["overrideMask"]):
                self.r.error("TERRAIN_CONTROL_MAP_OVERRIDE_MASK", p + ".overrideMask",
                             "must contain four values in [0,1]")

    def check_terrain_anti_tiling(self, material, path):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.TERRAIN_ANTI_TILING_EXT not in extensions:
            return
        key = K.TERRAIN_ANTI_TILING_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        if not self.keys(data, p, ("version", "seed", "cellSize")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_ANTI_TILING_VERSION", p + ".version", "must be '1.0.0'")
        if not _is_int(data["seed"], 0, 0xFFFFFFFF):
            self.r.error("TERRAIN_ANTI_TILING_SEED", p + ".seed",
                         "must be an unsigned 32-bit integer")
        if not _is_num(data["cellSize"]) or not 0.0 < data["cellSize"] <= 1e6:
            self.r.error("TERRAIN_ANTI_TILING_CELL_SIZE", p + ".cellSize",
                         "must be finite and in (0,1e6]")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_ANTI_TILING_USED", p, f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_ANTI_TILING_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_CONTROL_MAP_PROFILES:
            self.r.error("TERRAIN_ANTI_TILING_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        surface_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        if not isinstance(surface_ids, list) or len(surface_ids) != 4:
            self.r.error("TERRAIN_ANTI_TILING_SURFACES", p,
                         f"requires four stable IDs in {K.TERRAIN_SURFACE_EXT}.surfaceIds")
        if K.TERRAIN_STOCHASTIC_SAMPLING_EXT in extensions:
            self.r.error(
                "TERRAIN_ANTI_TILING_CONFLICT", p,
                f"'{key}' and '{K.TERRAIN_STOCHASTIC_SAMPLING_EXT}' are mutually exclusive",
            )

    def check_terrain_stochastic_sampling(self, material, path):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.TERRAIN_STOCHASTIC_SAMPLING_EXT not in extensions:
            return
        key = K.TERRAIN_STOCHASTIC_SAMPLING_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        required = ("version", "mode", "seed", "cellSize", "offsetStrength",
                    "blendSharpness", "variationStrength")
        if not self.keys(data, p, required):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_VERSION", p + ".version",
                         "must be '1.0.0'")
        if data["mode"] != "STOCHASTIC_BLEND":
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_MODE", p + ".mode",
                         "must be 'STOCHASTIC_BLEND'")
        if not _is_int(data["seed"], 0, 0xFFFFFFFF):
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_SEED", p + ".seed",
                         "must be an unsigned 32-bit integer")
        if not _is_num(data["cellSize"]) or not 0.0 < data["cellSize"] <= 1e6:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_CELL_SIZE", p + ".cellSize",
                         "must be finite and in (0,1e6]")
        if not _is_num(data["offsetStrength"]) or not 0.0 <= data["offsetStrength"] <= 1.0:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_OFFSET", p + ".offsetStrength",
                         "must be in [0,1]")
        if not _is_num(data["blendSharpness"]) or not 1.0 <= data["blendSharpness"] <= 8.0:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_SHARPNESS", p + ".blendSharpness",
                         "must be in [1,8]")
        if not _is_num(data["variationStrength"]) or not 0.0 <= data["variationStrength"] <= 1.0:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_VARIATION", p + ".variationStrength",
                         "must be in [0,1]")
        used = self.doc.get("extensionsUsed", [])
        required_extensions = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_USED", p,
                         f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required_extensions, list) or key not in required_extensions:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_CONTROL_MAP_PROFILES:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        surface_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        if not isinstance(surface_ids, list) or len(surface_ids) != 4:
            self.r.error("TERRAIN_STOCHASTIC_SAMPLING_SURFACES", p,
                         f"requires four stable IDs in {K.TERRAIN_SURFACE_EXT}.surfaceIds")

    def check_terrain_triplanar(self, material, path):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.TERRAIN_TRIPLANAR_EXT not in extensions:
            return
        key = K.TERRAIN_TRIPLANAR_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        if not self.keys(data, p, ("version",), ("scale", "blendPower", "layerScale", "offset")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_TRIPLANAR_VERSION", p + ".version", "must be '1.0.0'")
        scale = data.get("scale", 1.0)
        if not _is_num(scale) or not 0.0 < scale <= 1e6:
            self.r.error("TERRAIN_TRIPLANAR_SCALE", p + ".scale", "must be finite and in (0,1e6]")
        power = data.get("blendPower", 4)
        if not _is_int(power, 1, 16):
            self.r.error("TERRAIN_TRIPLANAR_BLEND_POWER", p + ".blendPower", "must be an integer in [1,16]")
        layer_scale = data.get("layerScale", [1.0, 1.0, 1.0, 1.0])
        if (not _is_vec(layer_scale, 4)
                or any(not 0.0 < value <= 1e6 for value in layer_scale)):
            self.r.error("TERRAIN_TRIPLANAR_LAYER_SCALE", p + ".layerScale",
                         "must contain four finite values in (0,1e6]")
        offset = data.get("offset", [0.0, 0.0])
        if not _is_vec(offset, 2) or any(abs(value) > 1e9 for value in offset):
            self.r.error("TERRAIN_TRIPLANAR_OFFSET", p + ".offset",
                         "must be a finite two-component vector bounded by 1e9")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_TRIPLANAR_USED", p, f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_TRIPLANAR_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_CONTROL_MAP_PROFILES:
            self.r.error("TERRAIN_TRIPLANAR_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        surface_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        if not isinstance(surface_ids, list) or len(surface_ids) != 4:
            self.r.error("TERRAIN_TRIPLANAR_SURFACES", p,
                         f"requires four stable IDs in {K.TERRAIN_SURFACE_EXT}.surfaceIds")

    def check_terrain_detail_maps(self, material, path, texture_count):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.TERRAIN_DETAIL_MAPS_EXT not in extensions:
            return
        key = K.TERRAIN_DETAIL_MAPS_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        if not self.keys(data, p, ("version", "surfaceIds", "layerMaps")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_DETAIL_MAPS_VERSION", p + ".version", "must be '1.0.0'")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_DETAIL_MAPS_USED", p, f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_DETAIL_MAPS_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_CONTROL_MAP_PROFILES:
            self.r.error("TERRAIN_DETAIL_MAPS_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")

        surface_ids = data["surfaceIds"]
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        expected_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        valid_ids = (
            isinstance(surface_ids, list) and len(surface_ids) == 4 and
            all(_is_str(value) and value.strip() for value in surface_ids) and
            len(set(surface_ids)) == 4
        )
        if not valid_ids or surface_ids != expected_ids:
            self.r.error("TERRAIN_DETAIL_MAPS_SURFACES", p + ".surfaceIds",
                         f"must match the four ordered stable IDs in "
                         f"{K.TERRAIN_SURFACE_EXT}.surfaceIds")

        layer_maps = data["layerMaps"]
        if not isinstance(layer_maps, list) or len(layer_maps) != 4:
            self.r.error("TERRAIN_DETAIL_MAPS_LAYERS", p + ".layerMaps",
                         "must contain exactly four entries in surfaceIds order")
            return

        has_map = False
        for layer_index, layer in enumerate(layer_maps):
            layer_path = f"{p}.layerMaps[{layer_index}]"
            if not self.keys(layer, layer_path, ("surfaceId",),
                             ("albedo", "normal", "roughness", "fade")):
                continue
            if (not isinstance(surface_ids, list) or layer_index >= len(surface_ids) or
                    layer["surfaceId"] != surface_ids[layer_index]):
                self.r.error("TERRAIN_DETAIL_MAPS_LAYER_ID", layer_path + ".surfaceId",
                             "must match surfaceIds at the same index")
            for role in ("albedo", "normal", "roughness"):
                if role not in layer:
                    continue
                has_map = True
                map_path = layer_path + "." + role
                map_data = layer[role]
                if not self.keys(map_data, map_path, ("texture",),
                                 ("scale", "offset", "strength", "blendMode")):
                    continue
                texture = map_data["texture"]
                if not self.keys(texture, map_path + ".texture", ("index",), ("texCoord",)):
                    texture = None
                elif not self.index(texture["index"], texture_count,
                                    map_path + ".texture.index", "textures"):
                    texture = None
                if texture is not None:
                    tex_coord = texture.get("texCoord", 0)
                    if type(tex_coord) is not int or tex_coord not in (0, 1):
                        self.r.error("TERRAIN_DETAIL_MAPS_TEXCOORD",
                                     map_path + ".texture.texCoord", "must be 0 or 1")
                    else:
                        self.material_uv_needs.setdefault(self._mi, set()).add(
                            f"TEXCOORD_{tex_coord}"
                        )
                    texture_record = self.array("textures")[texture["index"]]
                    if isinstance(texture_record, dict):
                        sampler_index = texture_record.get("sampler")
                        samplers = self.array("samplers")
                        if _is_int(sampler_index) and sampler_index < len(samplers):
                            sampler = samplers[sampler_index]
                            if isinstance(sampler, dict) and (
                                    sampler.get("magFilter", "LINEAR") != "LINEAR" or
                                    sampler.get("minFilter", "LINEAR") != "LINEAR"):
                                self.r.error("TERRAIN_DETAIL_MAPS_FILTER", map_path + ".texture",
                                             "detail maps require LINEAR minification and magnification")
                        source_index = texture_record.get("source")
                        source = self.array("images")
                        image_indices = [("source", source_index)]
                        fallback_index = texture_record.get("fallbackSource")
                        if fallback_index is not None:
                            image_indices.append(("fallbackSource", fallback_index))
                        min_channels = {"albedo": 3, "normal": 2, "roughness": 1}[role]
                        for image_field, image_index in image_indices:
                            if not _is_int(image_index) or image_index >= len(source):
                                continue
                            image = source[image_index]
                            if not isinstance(image, dict):
                                continue
                            mime = image.get("mimeType")
                            if image_field == "fallbackSource" and mime != "image/png":
                                self.r.error("TERRAIN_DETAIL_MAPS_IMAGE_FORMAT", map_path + ".texture",
                                             "portable fallbacks must use PNG")
                            elif image_field == "source" and mime not in ("image/png",) + K.GPU_IMAGE_MIMES:
                                self.r.error("TERRAIN_DETAIL_MAPS_IMAGE_FORMAT", map_path + ".texture",
                                             "source must be PNG, KTX2, or DDS")
                            if role in ("normal", "roughness") and mime == "image/jpeg":
                                self.r.error("TERRAIN_DETAIL_MAPS_IMAGE_FORMAT", map_path + ".texture",
                                             f"{role} images must be lossless")
                            component_count = self.image_components.get(image_index)
                            required_channels = (
                                3 if role == "normal" and (
                                    image_field == "fallbackSource" or mime == "image/png"
                                ) else min_channels
                            )
                            if component_count is not None and component_count < required_channels:
                                self.r.error(
                                    "TERRAIN_DETAIL_MAPS_CHANNELS", map_path + ".texture",
                                    f"{image_field} requires at least {required_channels} decoded "
                                    f"channels; image {image_index} provides {component_count!r}"
                                )
                        gpu_source = self.gpu_info.get(source_index)
                        if gpu_source:
                            allowed_kinds = {
                                "albedo": ("RGBA8", "BC7"),
                                "normal": ("BC5",),
                                "roughness": ("R8", "R16", "BC4"),
                            }[role]
                            if gpu_source["kind"] not in allowed_kinds:
                                self.r.error(
                                    "TERRAIN_DETAIL_MAPS_FORMAT", map_path + ".texture",
                                    f"{role} GPU source must use one of {', '.join(allowed_kinds)}"
                                )
                            expected_srgb = role == "albedo"
                            if gpu_source["srgb"] != expected_srgb:
                                color_space = "sRGB" if expected_srgb else "UNORM (linear)"
                                self.r.error(
                                    "TERRAIN_DETAIL_MAPS_COLORSPACE", map_path + ".texture",
                                    f"{role} GPU source must use the {color_space} variant"
                                )

                for field, default, limit in (
                        ("scale", [1.0, 1.0], 1e6), ("offset", [0.0, 0.0], 1e9)):
                    if field in map_data and (
                            not _is_vec(map_data[field], 2) or
                            any(abs(value) > limit for value in map_data[field])):
                        self.r.error("TERRAIN_DETAIL_MAPS_RANGE", map_path + "." + field,
                                     f"must be a finite two-component vector bounded by {limit:g}")
                scale = map_data.get("scale", [1.0, 1.0])
                if _is_vec(scale, 2) and scale[0] == 0.0 and scale[1] == 0.0:
                    self.r.error("TERRAIN_DETAIL_MAPS_SCALE", map_path + ".scale",
                                 "must not be [0,0]")
                if "strength" in map_data and not (
                        _is_num(map_data["strength"]) and 0.0 <= map_data["strength"] <= 1.0):
                    self.r.error("TERRAIN_DETAIL_MAPS_STRENGTH", map_path + ".strength",
                                 "must be in [0,1]")
                blend_mode = map_data.get("blendMode", "RNM" if role == "normal" else "MULTIPLY")
                allowed_modes = ("RNM",) if role == "normal" else ("MULTIPLY", "LERP")
                if blend_mode not in allowed_modes:
                    self.r.error("TERRAIN_DETAIL_MAPS_BLEND_MODE", map_path + ".blendMode",
                                 f"must be one of {', '.join(allowed_modes)}")

            if "fade" in layer:
                fade_path = layer_path + ".fade"
                fade = layer["fade"]
                if not self.keys(fade, fade_path, ("startDistance", "endDistance")):
                    continue
                start = fade["startDistance"]
                end = fade["endDistance"]
                if (not _is_num(start) or not _is_num(end) or
                        start < 0.0 or end <= start or end > 1e9):
                    self.r.error("TERRAIN_DETAIL_MAPS_FADE", fade_path,
                                 "distances must satisfy 0 <= startDistance < endDistance <= 1e9")

        if not has_map:
            self.r.error("TERRAIN_DETAIL_MAPS_EMPTY", p + ".layerMaps",
                         "at least one detail map is required")

    def check_terrain_layer_normal_strength(self, material, path):
        extensions = material.get("extensions", {})
        if (not isinstance(extensions, dict) or
                K.TERRAIN_LAYER_NORMAL_STRENGTH_EXT not in extensions):
            return
        key = K.TERRAIN_LAYER_NORMAL_STRENGTH_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        if not self.keys(data, p, ("version", "surfaceIds", "normalStrengths")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_LAYER_NORMAL_STRENGTH_VERSION", p + ".version",
                         "must be '1.0.0'")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_LAYER_NORMAL_STRENGTH_USED", p,
                         f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_LAYER_NORMAL_STRENGTH_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_CONTROL_MAP_PROFILES:
            self.r.error("TERRAIN_LAYER_NORMAL_STRENGTH_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        surface_ids = data["surfaceIds"]
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        expected_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        valid_ids = (
            isinstance(surface_ids, list) and len(surface_ids) == 4 and
            all(_is_str(value) and value.strip() for value in surface_ids) and
            len(set(surface_ids)) == 4
        )
        if not valid_ids or surface_ids != expected_ids:
            self.r.error(
                "TERRAIN_LAYER_NORMAL_STRENGTH_SURFACES", p + ".surfaceIds",
                f"must match the four ordered stable IDs in "
                f"{K.TERRAIN_SURFACE_EXT}.surfaceIds"
            )
        strengths = data["normalStrengths"]
        if not isinstance(strengths, list) or len(strengths) != 4:
            self.r.error("TERRAIN_LAYER_NORMAL_STRENGTH_COUNT", p + ".normalStrengths",
                         "must contain exactly four values in surfaceIds order")
            return
        for index, strength in enumerate(strengths):
            if not _is_num(strength) or not 0.0 <= strength <= 1.0:
                self.r.error(
                    "TERRAIN_LAYER_NORMAL_STRENGTH_RANGE",
                    f"{p}.normalStrengths[{index}]",
                    "must be finite and in [0,1]"
                )

    def check_terrain_layer_blend_softness(self, material, path):
        extensions = material.get("extensions", {})
        if (not isinstance(extensions, dict) or
                K.TERRAIN_LAYER_BLEND_SOFTNESS_EXT not in extensions):
            return
        key = K.TERRAIN_LAYER_BLEND_SOFTNESS_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        if not self.keys(data, p, ("version", "surfaceIds", "softnesses")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_LAYER_BLEND_SOFTNESS_VERSION", p + ".version",
                         "must be '1.0.0'")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_LAYER_BLEND_SOFTNESS_USED", p,
                         f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_LAYER_BLEND_SOFTNESS_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(material) not in K.TERRAIN_BLEND_SOFTNESS_PROFILES:
            self.r.error(
                "TERRAIN_LAYER_BLEND_SOFTNESS_PROFILE", p,
                "requires the registered adm.terrain.four_layer@2.2.0 shader profile")
        surface_ids = data["surfaceIds"]
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        expected_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        valid_ids = (
            isinstance(surface_ids, list) and len(surface_ids) == 4 and
            all(_is_str(value) and value.strip() for value in surface_ids) and
            len(set(surface_ids)) == 4
        )
        if not valid_ids or surface_ids != expected_ids:
            self.r.error(
                "TERRAIN_LAYER_BLEND_SOFTNESS_SURFACES", p + ".surfaceIds",
                f"must match the four ordered stable IDs in "
                f"{K.TERRAIN_SURFACE_EXT}.surfaceIds"
            )
        softnesses = data["softnesses"]
        if not isinstance(softnesses, list) or len(softnesses) != 4:
            self.r.error("TERRAIN_LAYER_BLEND_SOFTNESS_COUNT", p + ".softnesses",
                         "must contain exactly four values in surfaceIds order")
            return
        for index, softness in enumerate(softnesses):
            if not _is_num(softness) or not 0.0 <= softness <= 1.0:
                self.r.error(
                    "TERRAIN_LAYER_BLEND_SOFTNESS_RANGE",
                    f"{p}.softnesses[{index}]",
                    "must be finite and in [0,1]"
                )

    def check_terrain_layer_porosity(self, material, path):
        extensions = material.get("extensions", {})
        if (not isinstance(extensions, dict) or
                K.TERRAIN_LAYER_POROSITY_EXT not in extensions):
            return
        key = K.TERRAIN_LAYER_POROSITY_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        if not self.keys(data, p, ("version", "surfaceIds", "porosities")):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_LAYER_POROSITY_VERSION", p + ".version",
                         "must be '1.0.0'")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_LAYER_POROSITY_USED", p,
                         f"'{key}' must be listed in extensionsUsed")
        if isinstance(required, list) and key in required:
            self.r.error("TERRAIN_LAYER_POROSITY_REQUIRED", p,
                         f"'{key}' must not be listed in extensionsRequired because it is descriptive only")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_CONTROL_MAP_PROFILES:
            self.r.error("TERRAIN_LAYER_POROSITY_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        surface_ids = data["surfaceIds"]
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        expected_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        valid_ids = (
            isinstance(surface_ids, list) and 1 <= len(surface_ids) <= 4 and
            all(_is_str(value) and value.strip() for value in surface_ids) and
            len(set(surface_ids)) == len(surface_ids)
        )
        if not valid_ids or surface_ids != expected_ids:
            self.r.error(
                "TERRAIN_LAYER_POROSITY_SURFACES", p + ".surfaceIds",
                f"must match the ordered stable IDs in {K.TERRAIN_SURFACE_EXT}.surfaceIds"
            )
        porosities = data["porosities"]
        if (not isinstance(porosities, list) or not isinstance(surface_ids, list)
                or len(porosities) != len(surface_ids)):
            self.r.error("TERRAIN_LAYER_POROSITY_COUNT", p + ".porosities",
                         "must contain one value per surface ID in the same order")
            return
        for index, porosity in enumerate(porosities):
            if not _is_num(porosity) or not 0.0 <= porosity <= 1.0:
                self.r.error(
                    "TERRAIN_LAYER_POROSITY_RANGE", f"{p}.porosities[{index}]",
                    "must be a finite dimensionless fraction in [0,1]"
                )

    def check_terrain_macro_color(self, material, path, texture_count):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.TERRAIN_MACRO_COLOR_EXT not in extensions:
            return
        key = K.TERRAIN_MACRO_COLOR_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        optional = ("origin", "scale", "offset", "strength", "layerInfluence")
        if not self.keys(data, p, ("version", "texture", "projection", "blendMode"), optional):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_MACRO_COLOR_VERSION", p + ".version", "must be '1.0.0'")
        if data["blendMode"] not in K.TERRAIN_MACRO_COLOR_MODES:
            self.r.error("TERRAIN_MACRO_COLOR_MODE", p + ".blendMode",
                         "must be MULTIPLY, TINT, or LERP")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_MACRO_COLOR_USED", p, f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_MACRO_COLOR_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_MACRO_COLOR_PROFILES:
            self.r.error("TERRAIN_MACRO_COLOR_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        surface_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        if not isinstance(surface_ids, list) or len(surface_ids) != 4:
            self.r.error("TERRAIN_MACRO_COLOR_SURFACES", p,
                         f"requires four stable IDs in {K.TERRAIN_SURFACE_EXT}.surfaceIds")

        texture = data["texture"]
        if not self.keys(texture, p + ".texture", ("index",), ("texCoord",)):
            texture = None
        elif not self.index(texture["index"], texture_count, p + ".texture.index", "textures"):
            texture = None
        projection = data["projection"]
        if projection not in ("LOCAL_UV", "SHARED_WORLD_XZ"):
            self.r.error("TERRAIN_MACRO_COLOR_PROJECTION", p + ".projection",
                         "must be LOCAL_UV or SHARED_WORLD_XZ")
        elif texture is not None and projection == "LOCAL_UV":
            tex_coord = texture.get("texCoord", 0)
            if type(tex_coord) is not int or tex_coord not in (0, 1):
                self.r.error("MATERIAL_TEXCOORD", p + ".texture.texCoord", "must be 0 or 1")
            else:
                self.material_uv_needs.setdefault(self._mi, set()).add(f"TEXCOORD_{tex_coord}")
            if "origin" in data:
                self.r.error("TERRAIN_MACRO_COLOR_ORIGIN", p + ".origin",
                             "is valid only with SHARED_WORLD_XZ")
        elif texture is not None:
            if "texCoord" in texture:
                self.r.error("TERRAIN_MACRO_COLOR_TEXCOORD", p + ".texture.texCoord",
                             "must be omitted with SHARED_WORLD_XZ")
            if "origin" in data and (
                    not _is_vec(data["origin"], 2) or any(abs(value) > 1e9 for value in data["origin"])):
                self.r.error("TERRAIN_MACRO_COLOR_ORIGIN", p + ".origin",
                             "must be a finite two-component vector bounded by 1e9 meters")

        if texture is not None:
            texture_record = self.array("textures")[texture["index"]]
            if isinstance(texture_record, dict):
                if "sampler" in texture_record:
                    sampler_index = texture_record["sampler"]
                    samplers = self.array("samplers")
                    if _is_int(sampler_index) and sampler_index < len(samplers):
                        sampler = samplers[sampler_index]
                        if isinstance(sampler, dict) and (
                                sampler.get("magFilter", "LINEAR") != "LINEAR" or
                                sampler.get("minFilter", "LINEAR") != "LINEAR"):
                            self.r.error("TERRAIN_MACRO_COLOR_FILTER", p + ".texture",
                                         "Macro Color requires LINEAR minification and magnification")
                images = self.array("images")
                checked_images = set()
                for image_field in ("source", "fallbackSource"):
                    image_index = texture_record.get(image_field)
                    if not _is_int(image_index) or image_index in checked_images or image_index >= len(images):
                        continue
                    checked_images.add(image_index)
                    image = images[image_index]
                    if not isinstance(image, dict) or image.get("mimeType") not in K.IMAGE_MIMES:
                        continue
                    component_count = self.image_components.get(image_index)
                    if component_count is not None and component_count < 3:
                        self.r.error(
                            "TERRAIN_MACRO_COLOR_CHANNELS", p + ".texture",
                            f"requires at least three decoded image channels; image {image_index} "
                            f"provides {component_count!r}"
                        )

        for field, limit in (("scale", 1e6), ("offset", 1e9)):
            if field in data and (
                    not _is_vec(data[field], 2) or any(abs(value) > limit for value in data[field])):
                self.r.error("TERRAIN_MACRO_COLOR_RANGE", p + "." + field,
                             f"must be a finite two-component vector bounded by {limit:g}")
        scale = data.get("scale", [1.0, 1.0])
        if _is_vec(scale, 2) and scale[0] == 0.0 and scale[1] == 0.0:
            self.r.error("TERRAIN_MACRO_COLOR_SCALE", p + ".scale", "must not be [0,0]")
        if "strength" in data and not (_is_num(data["strength"]) and 0.0 <= data["strength"] <= 1.0):
            self.r.error("TERRAIN_MACRO_COLOR_STRENGTH", p + ".strength", "must be in [0,1]")
        influence = data.get("layerInfluence", [1.0, 1.0, 1.0, 1.0])
        if not _is_vec(influence, 4) or any(value < 0.0 or value > 1.0 for value in influence):
            self.r.error("TERRAIN_MACRO_COLOR_INFLUENCE", p + ".layerInfluence",
                         "must contain four values in [0,1]")

    def check_terrain_macro_normal(self, material, path, texture_count):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.TERRAIN_MACRO_NORMAL_EXT not in extensions:
            return
        key = K.TERRAIN_MACRO_NORMAL_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        optional = ("origin", "scale", "offset", "strength", "layerInfluence")
        if not self.keys(data, p, ("version", "texture", "projection"), optional):
            return
        if data["version"] != "1.0.0":
            self.r.error("TERRAIN_MACRO_NORMAL_VERSION", p + ".version", "must be '1.0.0'")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("TERRAIN_MACRO_NORMAL_USED", p, f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("TERRAIN_MACRO_NORMAL_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired")
        if material_shader(self.materials[self._mi]) not in K.TERRAIN_MACRO_NORMAL_PROFILES:
            self.r.error("TERRAIN_MACRO_NORMAL_PROFILE", p,
                         "requires a registered four-layer terrain shader profile")
        terrain = extensions.get(K.TERRAIN_SURFACE_EXT)
        surface_ids = terrain.get("surfaceIds") if isinstance(terrain, dict) else None
        if not isinstance(surface_ids, list) or len(surface_ids) != 4:
            self.r.error("TERRAIN_MACRO_NORMAL_SURFACES", p,
                         f"requires four stable IDs in {K.TERRAIN_SURFACE_EXT}.surfaceIds")

        texture = data["texture"]
        if not self.keys(texture, p + ".texture", ("index",), ("texCoord",)):
            texture = None
        elif not self.index(texture["index"], texture_count, p + ".texture.index", "textures"):
            texture = None
        projection = data["projection"]
        if projection not in ("LOCAL_UV", "SHARED_WORLD_XZ"):
            self.r.error("TERRAIN_MACRO_NORMAL_PROJECTION", p + ".projection",
                         "must be LOCAL_UV or SHARED_WORLD_XZ")
        elif texture is not None and projection == "LOCAL_UV":
            tex_coord = texture.get("texCoord", 0)
            if type(tex_coord) is not int or tex_coord not in (0, 1):
                self.r.error("MATERIAL_TEXCOORD", p + ".texture.texCoord", "must be 0 or 1")
            else:
                self.material_uv_needs.setdefault(self._mi, set()).add(f"TEXCOORD_{tex_coord}")
            if "origin" in data:
                self.r.error("TERRAIN_MACRO_NORMAL_ORIGIN", p + ".origin",
                             "is valid only with SHARED_WORLD_XZ")
        elif texture is not None:
            if "texCoord" in texture:
                self.r.error("TERRAIN_MACRO_NORMAL_TEXCOORD", p + ".texture.texCoord",
                             "must be omitted with SHARED_WORLD_XZ")
            if "origin" in data and (
                    not _is_vec(data["origin"], 2) or any(abs(value) > 1e9 for value in data["origin"])):
                self.r.error("TERRAIN_MACRO_NORMAL_ORIGIN", p + ".origin",
                             "must be a finite two-component vector bounded by 1e9 meters")

        if texture is not None:
            texture_record = self.array("textures")[texture["index"]]
            if isinstance(texture_record, dict):
                sampler_index = texture_record.get("sampler")
                samplers = self.array("samplers")
                if _is_int(sampler_index) and sampler_index < len(samplers):
                    sampler = samplers[sampler_index]
                    if isinstance(sampler, dict) and (
                            sampler.get("magFilter", "LINEAR") != "LINEAR" or
                            sampler.get("minFilter", "LINEAR") != "LINEAR"):
                        self.r.error("TERRAIN_MACRO_NORMAL_FILTER", p + ".texture",
                                     "Macro Normal requires LINEAR minification and magnification")
                images = self.array("images")
                checked_images = set()
                for image_field in ("source", "fallbackSource"):
                    image_index = texture_record.get(image_field)
                    if not _is_int(image_index) or image_index in checked_images or image_index >= len(images):
                        continue
                    checked_images.add(image_index)
                    image = images[image_index]
                    if not isinstance(image, dict) or image.get("mimeType") not in K.IMAGE_MIMES:
                        continue
                    if image.get("mimeType") == "image/jpeg":
                        self.r.error("TERRAIN_MACRO_NORMAL_IMAGE_FORMAT", p + ".texture",
                                     "Macro Normal images and fallbacks must use lossless PNG")
                    component_count = self.image_components.get(image_index)
                    minimum = 3 if image_field == "fallbackSource" else 2
                    if component_count is not None and component_count < minimum:
                        self.r.error(
                            "TERRAIN_MACRO_NORMAL_CHANNELS", p + ".texture",
                            f"{image_field} requires at least {minimum} decoded image channels; "
                            f"image {image_index} provides {component_count!r}"
                        )

        for field, limit in (("scale", 1e6), ("offset", 1e9)):
            if field in data and (
                    not _is_vec(data[field], 2) or any(abs(value) > limit for value in data[field])):
                self.r.error("TERRAIN_MACRO_NORMAL_RANGE", p + "." + field,
                             f"must be a finite two-component vector bounded by {limit:g}")
        scale = data.get("scale", [1.0, 1.0])
        if _is_vec(scale, 2) and scale[0] == 0.0 and scale[1] == 0.0:
            self.r.error("TERRAIN_MACRO_NORMAL_SCALE", p + ".scale", "must not be [0,0]")
        if "strength" in data and not (_is_num(data["strength"]) and 0.0 <= data["strength"] <= 1.0):
            self.r.error("TERRAIN_MACRO_NORMAL_STRENGTH", p + ".strength", "must be in [0,1]")
        influence = data.get("layerInfluence", [1.0, 1.0, 1.0, 1.0])
        if not _is_vec(influence, 4) or any(value < 0.0 or value > 1.0 for value in influence):
            self.r.error("TERRAIN_MACRO_NORMAL_INFLUENCE", p + ".layerInfluence",
                         "must contain four values in [0,1]")

    def check_material_height(self, material, path, texture_count):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.MATERIAL_HEIGHT_EXT not in extensions:
            return
        key = K.MATERIAL_HEIGHT_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        optional = tuple(data) if isinstance(data, dict) else ()
        if not self.keys(data, p, ("version", "heightTexture"), optional):
            return
        if data["version"] != "1.0.0":
            self.r.error("EXTENSION_VERSION", p + ".version", "must be '1.0.0'")
        ref = data["heightTexture"]
        if not self.keys(ref, p + ".heightTexture", ("index",), ("texCoord",)):
            return
        self.index(ref["index"], texture_count, p + ".heightTexture.index", "textures")
        tex_coord = ref.get("texCoord", 0)
        if type(tex_coord) is not int or tex_coord not in (0, 1):
            self.r.error("MATERIAL_TEXCOORD", p + ".heightTexture.texCoord", "must be 0 or 1")
        else:
            self.material_uv_needs.setdefault(self._mi, set()).add(f"TEXCOORD_{tex_coord}")
        if data.get("channel", "R") not in K.SHADER_MASK_CHANNELS:
            self.r.error("MATERIAL_HEIGHT_CHANNEL", p + ".channel", "must be R, G, B or A")
        if "invert" in data and not isinstance(data["invert"], bool):
            self.r.error("TYPE_BOOL", p + ".invert", "must be a boolean")
        for field, low, high in (("scale", 0.0, 1000.0), ("bias", -1.0, 1.0),
                                 ("referenceHeight", 0.0, 1.0), ("parallaxScale", 0.0, 1.0)):
            if field in data and not (_is_num(data[field]) and low <= data[field] <= high):
                self.r.error("MATERIAL_RANGE", p + "." + field,
                             f"must be a finite number in [{low},{high}]")
        mode = data.get("parallaxMode", "NONE")
        if mode not in ("NONE", "PARALLAX", "PARALLAX_OCCLUSION"):
            self.r.error("MATERIAL_HEIGHT_PARALLAX", p + ".parallaxMode",
                         "must be NONE, PARALLAX or PARALLAX_OCCLUSION")
        minimum = data.get("pomMinSteps", 8)
        maximum = data.get("pomMaxSteps", 32)
        if not (_is_int(minimum) and _is_int(maximum) and 1 <= minimum <= maximum <= 256):
            self.r.error("MATERIAL_HEIGHT_POM_STEPS", p,
                         "pomMinSteps and pomMaxSteps must satisfy 1 <= min <= max <= 256")
        if mode != "NONE":
            self.material_uv_needs.setdefault(self._mi, set()).add("@normalmap")

    def check_parallax_self_shadow(self, material, path):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.PARALLAX_SELF_SHADOW_EXT not in extensions:
            return
        key = K.PARALLAX_SELF_SHADOW_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        fields = ("version", "strength", "bias", "minimumLightZ", "minSteps", "maxSteps")
        if not self.keys(data, p, fields):
            return
        if data["version"] != "1.0.0":
            self.r.error("PARALLAX_SELF_SHADOW_VERSION", p + ".version",
                         "must be '1.0.0'")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("PARALLAX_SELF_SHADOW_USED", p,
                         f"'{key}' must be listed in extensionsUsed")
        if not isinstance(required, list) or key not in required:
            self.r.error("PARALLAX_SELF_SHADOW_REQUIRED", p,
                         f"'{key}' must be listed in extensionsRequired because it changes direct lighting")
        height = extensions.get(K.MATERIAL_HEIGHT_EXT)
        if not isinstance(height, dict) or height.get("parallaxMode") != "PARALLAX_OCCLUSION":
            self.r.error(
                "PARALLAX_SELF_SHADOW_HEIGHT", p,
                f"requires {K.MATERIAL_HEIGHT_EXT} with parallaxMode PARALLAX_OCCLUSION")
        if not _is_num(data["strength"]) or not 0.0 <= data["strength"] <= 1.0:
            self.r.error("PARALLAX_SELF_SHADOW_STRENGTH", p + ".strength",
                         "must be in [0,1]")
        if not _is_num(data["bias"]) or not 0.0 <= data["bias"] <= 0.1:
            self.r.error("PARALLAX_SELF_SHADOW_BIAS", p + ".bias",
                         "must be in [0,0.1]")
        if not _is_num(data["minimumLightZ"]) or not 0.0 < data["minimumLightZ"] <= 1.0:
            self.r.error("PARALLAX_SELF_SHADOW_MIN_LIGHT_Z", p + ".minimumLightZ",
                         "must be in (0,1]")
        minimum, maximum = data["minSteps"], data["maxSteps"]
        if not (_is_int(minimum) and _is_int(maximum)
                and 1 <= minimum <= maximum <= 256):
            self.r.error("PARALLAX_SELF_SHADOW_STEPS", p,
                         "minSteps and maxSteps must satisfy 1 <= min <= max <= 256")

    def check_material_displacement(self, material, path, texture_count):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.MATERIAL_DISPLACEMENT_EXT not in extensions:
            return
        key = K.MATERIAL_DISPLACEMENT_EXT
        p = f"{path}.extensions.{key}"
        fields = (
            "version", "enabled", "displacementTexture", "channel", "invert",
            "scaleMeters", "referenceHeight", "maxDisplacementMeters",
            "direction", "geometryState", "subdivisionLevel", "lodPolicy",
        )
        data = extensions[key]
        if not self.keys(data, p, fields):
            return
        if data["version"] != "1.0.0":
            self.r.error("MATERIAL_DISPLACEMENT_VERSION", p + ".version",
                         "must be '1.0.0'")
        if type(data["enabled"]) is not bool:
            self.r.error("MATERIAL_DISPLACEMENT_ENABLED", p + ".enabled",
                         "must be a boolean")
        if type(data["invert"]) is not bool:
            self.r.error("MATERIAL_DISPLACEMENT_INVERT", p + ".invert",
                         "must be a boolean")
        ref = data["displacementTexture"]
        if self.keys(ref, p + ".displacementTexture", ("index",), ("texCoord",)):
            self.index(ref["index"], texture_count, p + ".displacementTexture.index", "textures")
            tex_coord = ref.get("texCoord", 0)
            if type(tex_coord) is not int or tex_coord not in (0, 1):
                self.r.error("MATERIAL_DISPLACEMENT_TEXCOORD",
                             p + ".displacementTexture.texCoord", "must be 0 or 1")
            else:
                self.material_uv_needs.setdefault(self._mi, set()).add(
                    f"TEXCOORD_{tex_coord}")
        if data["channel"] not in K.SHADER_MASK_CHANNELS:
            self.r.error("MATERIAL_DISPLACEMENT_CHANNEL", p + ".channel",
                         "must be R, G, B or A")
        scale = data["scaleMeters"]
        if not _is_num(scale) or not 0.0 <= scale <= 1000.0:
            self.r.error("MATERIAL_DISPLACEMENT_SCALE", p + ".scaleMeters",
                         "must be a finite number in [0,1000] meters")
        reference = data["referenceHeight"]
        if not _is_num(reference) or not 0.0 <= reference <= 1.0:
            self.r.error("MATERIAL_DISPLACEMENT_REFERENCE", p + ".referenceHeight",
                         "must be in [0,1]")
        maximum = data["maxDisplacementMeters"]
        if not _is_num(maximum) or not 0.0 <= maximum <= 1000.0:
            self.r.error("MATERIAL_DISPLACEMENT_MAXIMUM", p + ".maxDisplacementMeters",
                         "must be a finite number in [0,1000] meters")
        elif _is_num(scale) and maximum > scale:
            self.r.error("MATERIAL_DISPLACEMENT_MAXIMUM", p + ".maxDisplacementMeters",
                         "must not exceed scaleMeters")
        if data["direction"] != "GEOMETRIC_NORMAL":
            self.r.error("MATERIAL_DISPLACEMENT_DIRECTION", p + ".direction",
                         "must be GEOMETRIC_NORMAL")
        geometry_state = data["geometryState"]
        if geometry_state not in ("BASE", "DISPLACEMENT_BAKED"):
            self.r.error("MATERIAL_DISPLACEMENT_GEOMETRY_STATE", p + ".geometryState",
                         "must be BASE or DISPLACEMENT_BAKED")
        elif geometry_state == "DISPLACEMENT_BAKED" and data["enabled"] is True:
            self.r.error("MATERIAL_DISPLACEMENT_DOUBLE_APPLICATION", p + ".enabled",
                         "must be false when displacement is already baked into geometry")
        level = data["subdivisionLevel"]
        if not _is_int(level) or not 0 <= level <= 8:
            self.r.error("MATERIAL_DISPLACEMENT_SUBDIVISION", p + ".subdivisionLevel",
                         "must be an integer in [0,8]")
        if data["lodPolicy"] != "RECOMPUTE_EACH_LOD":
            self.r.error("MATERIAL_DISPLACEMENT_LOD_POLICY", p + ".lodPolicy",
                         "must be RECOMPUTE_EACH_LOD")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("MATERIAL_DISPLACEMENT_USED", p,
                         f"'{key}' must be listed in extensionsUsed")
        if data["enabled"] is True:
            if not isinstance(required, list) or key not in required:
                self.r.error("MATERIAL_DISPLACEMENT_REQUIRED", p,
                             f"'{key}' must be listed in extensionsRequired when enabled")
        elif isinstance(required, list) and key in required:
            self.r.error("MATERIAL_DISPLACEMENT_REQUIRED", p,
                         f"disabled '{key}' must not be listed in extensionsRequired")

    def check_material_distance_lod(self, material, path):
        extensions = material.get("extensions", {})
        if not isinstance(extensions, dict) or K.MATERIAL_DISTANCE_LOD_EXT not in extensions:
            return
        key = K.MATERIAL_DISTANCE_LOD_EXT
        p = f"{path}.extensions.{key}"
        data = extensions[key]
        if not self.keys(data, p, ("version", "bands")):
            return
        if data["version"] != "1.0.0":
            self.r.error("MATERIAL_DISTANCE_LOD_VERSION", p + ".version",
                         "must be '1.0.0'")
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        if not isinstance(used, list) or key not in used:
            self.r.error("MATERIAL_DISTANCE_LOD_USED", p,
                         f"'{key}' must be listed in extensionsUsed")
        if isinstance(required, list) and key in required:
            self.r.error("MATERIAL_DISTANCE_LOD_REQUIRED", p,
                         f"'{key}' is advisory and must not be listed in extensionsRequired")
        bands = data["bands"]
        if not isinstance(bands, list) or not 2 <= len(bands) <= 8:
            self.r.error("MATERIAL_DISTANCE_LOD_BANDS", p + ".bands",
                         "must contain 2..8 ordered bands")
            return
        previous_end = None
        validated = []
        feature_extensions = {
            "PARALLAX": K.MATERIAL_HEIGHT_EXT,
            "POM": K.MATERIAL_HEIGHT_EXT,
            "SELF_SHADOW": K.PARALLAX_SELF_SHADOW_EXT,
            "DETAIL_MAPS": K.TERRAIN_DETAIL_MAPS_EXT,
            "MACRO_COLOR": K.TERRAIN_MACRO_COLOR_EXT,
            "MACRO_NORMAL": K.TERRAIN_MACRO_NORMAL_EXT,
            "ANTI_TILING": K.TERRAIN_ANTI_TILING_EXT,
            "TRIPLANAR": K.TERRAIN_TRIPLANAR_EXT,
        }
        for index, band in enumerate(bands):
            bp = f"{p}.bands[{index}]"
            if not self.keys(
                band, bp,
                ("startMeters", "endMeters", "transitionMeters", "preferredFeatures"),
            ):
                validated.append(None)
                continue
            start, end, transition = (
                band["startMeters"], band["endMeters"], band["transitionMeters"])
            valid_range = (
                _is_num(start) and _is_num(end) and _is_num(transition)
                and 0.0 <= start < end <= 1e9
                and 0.0 <= transition <= end - start
            )
            if not valid_range:
                self.r.error("MATERIAL_DISTANCE_LOD_RANGE", bp,
                             "distances must be finite and ordered in [0,1e9], with a transition within the band")
            if index == 0 and _is_num(start) and start != 0.0:
                self.r.error("MATERIAL_DISTANCE_LOD_RANGE", bp + ".startMeters",
                             "the first band must start at zero meters")
            if previous_end is not None and _is_num(start) and start != previous_end:
                self.r.error("MATERIAL_DISTANCE_LOD_CONTIGUOUS", bp + ".startMeters",
                             "bands must be contiguous")
            if _is_num(end):
                previous_end = end
            features = band["preferredFeatures"]
            if not isinstance(features, list):
                self.r.error("MATERIAL_DISTANCE_LOD_FEATURES", bp + ".preferredFeatures",
                             "must be an ordered array of feature IDs")
                features = []
            if (any(not isinstance(feature, str)
                    or feature not in K.MATERIAL_DISTANCE_LOD_FEATURES
                    for feature in features)
                    or len(features) != len(set(features))):
                self.r.error("MATERIAL_DISTANCE_LOD_FEATURES", bp + ".preferredFeatures",
                             "must contain unique registered feature IDs")
            for feature, extension in feature_extensions.items():
                if feature in features and extension not in extensions:
                    self.r.error(
                        "MATERIAL_DISTANCE_LOD_FEATURE_UNAVAILABLE",
                        bp + ".preferredFeatures",
                        f"{feature} requires material extension '{extension}'",
                    )
            height = extensions.get(K.MATERIAL_HEIGHT_EXT)
            if "PARALLAX" in features and (
                not isinstance(height, dict)
                or height.get("parallaxMode") not in ("PARALLAX", "PARALLAX_OCCLUSION")
            ):
                self.r.error("MATERIAL_DISTANCE_LOD_FEATURE_UNAVAILABLE",
                             bp + ".preferredFeatures",
                             "PARALLAX requires material height parallax")
            if "POM" in features and (
                not isinstance(height, dict)
                or height.get("parallaxMode") != "PARALLAX_OCCLUSION"
            ):
                self.r.error("MATERIAL_DISTANCE_LOD_FEATURE_UNAVAILABLE",
                             bp + ".preferredFeatures",
                             "POM requires PARALLAX_OCCLUSION")
            if index == len(bands) - 1 and _is_num(transition) and transition != 0.0:
                self.r.error("MATERIAL_DISTANCE_LOD_TRANSITION", bp + ".transitionMeters",
                             "the last band must have a zero transition")
            validated.append((end, transition, features))
        for index, (left, right) in enumerate(zip(validated, validated[1:])):
            if left is not None and right is not None:
                if left[2] != right[2] and left[1] == 0.0:
                    self.r.error(
                        "MATERIAL_DISTANCE_LOD_TRANSITION",
                        f"{p}.bands[{index}].transitionMeters",
                        "must be positive when adjacent preferred feature sets differ",
                    )

    # meshes --------------------------------------------------------------------------------------
    def check_meshes(self):
        self.mesh_targets = {}
        self.mesh_skinned = {}
        self.mesh_max_joint = {}
        self.mesh_vcount = {}
        attr_rules = {
            "POSITION": (("F32",), ("VEC3",), False),
            "NORMAL": (("F32",), ("VEC3",), False),
            "TANGENT": (("F32",), ("VEC4",), False),
            "TEXCOORD_0": (("F32",), ("VEC2",), False),
            "TEXCOORD_1": (("F32",), ("VEC2",), False),
            "COLOR_0": (("U8", "F32"), ("VEC4",), lambda ct: ct == "U8"),
            "COLOR_1": (("U8", "F32"), ("VEC4",), lambda ct: ct == "U8"),
            "JOINTS_0": (("U8", "U16"), ("VEC4",), False),
            "WEIGHTS_0": (("F32", "U8", "U16"), ("VEC4",), lambda ct: ct != "F32"),
        }
        vertex_control = K.VERTEX_CONTROL_EXT in self.doc.get("extensionsRequired", [])
        if K.VERTEX_CONTROL_EXT in self.doc.get("extensionsUsed", []) and not vertex_control:
            self.r.error("VERTEX_CONTROL_REQUIRED", "extensionsRequired",
                         f"'{K.VERTEX_CONTROL_EXT}' must be required because it changes COLOR_0 semantics")
        nmat = len(self.materials)
        for mi, mesh in enumerate(self.meshes):
            p = f"meshes[{mi}]"
            if not self.keys(mesh, p, ("primitives",), ("name", "targetNames", "weights")):
                continue
            prims = mesh["primitives"]
            if not isinstance(prims, list) or not prims:
                self.r.error("MESH_PRIMITIVES", p, "primitives must be a non-empty array")
                continue
            ntargets = None
            skinned = None
            max_joint = -1
            color1_presence = set()
            for pi, prim in enumerate(prims):
                pp = f"{p}.primitives[{pi}]"
                if not self.keys(prim, pp, ("attributes", "indices"), ("material", "targets", "mode")):
                    continue
                if "mode" in prim:
                    self.r.error("MESH_TOPOLOGY", pp, "only triangle lists exist in ADM 1.0 ('mode' forbidden)")
                attrs = prim["attributes"]
                if not isinstance(attrs, dict):
                    self.r.error("TYPE_OBJECT", pp + ".attributes", "must be an object")
                    continue
                color1_presence.add("COLOR_1" in attrs)
                if "POSITION" not in attrs:
                    self.r.error("MESH_NO_POSITION", pp, "POSITION attribute is required")
                    continue
                for sem in attrs:
                    if sem == "COLOR_1" and not vertex_control:
                        self.r.error("MESH_ATTRIBUTE_UNKNOWN", pp, "COLOR_1 requires ADM_vertex_control_v1")
                    elif sem not in attr_rules:
                        self.r.error("MESH_ATTRIBUTE_UNKNOWN", pp, f"unknown attribute semantic '{sem}'")
                ok_attrs = {}
                for sem, (cts, tys, norm) in attr_rules.items():
                    if sem in attrs and self.use_acc(attrs[sem], f"{pp}.attributes.{sem}", cts, tys, norm):
                        ok_attrs[sem] = attrs[sem]
                if "POSITION" not in ok_attrs:
                    continue
                vcount = self.doc["accessors"][ok_attrs["POSITION"]]["count"]
                if vcount < 3:
                    self.r.error("MESH_VERTEX_COUNT", pp, "POSITION count must be >= 3")
                self.mesh_vcount.setdefault(mi, []).append(vcount)
                for sem, ai in ok_attrs.items():
                    if self.doc["accessors"][ai]["count"] != vcount:
                        self.r.error("MESH_ATTRIBUTE_COUNT", f"{pp}.attributes.{sem}",
                                     "attribute count differs from POSITION count")
                        ok_attrs[sem] = None
                    elif vertex_control and sem in ("COLOR_0", "COLOR_1"):
                        values = self.acc(ai)
                        if _np is not None:
                            invalid = bool(_np.any((values < 0.0) | (values > 1.0)))
                        else:
                            invalid = any(x < 0.0 or x > 1.0 for row in values for x in row)
                        if invalid:
                            self.r.error("VERTEX_CONTROL_RANGE", f"{pp}.attributes.{sem}",
                                         "control channels must be in [0,1]")
                has_j, has_w = "JOINTS_0" in attrs, "WEIGHTS_0" in attrs
                if has_j != has_w:
                    self.r.error("MESH_SKIN_PAIR", pp, "JOINTS_0 and WEIGHTS_0 must occur together")
                prim_skinned = has_j and has_w
                if skinned is None:
                    skinned = prim_skinned
                elif skinned != prim_skinned:
                    self.r.error("MESH_SKIN_MIXED", pp, "all primitives of a mesh must agree on skinning")
                # indices
                if self.use_acc(prim["indices"], pp + ".indices", ("U16", "U32"), ("SCALAR",), False, 3):
                    ic = self.doc["accessors"][prim["indices"]]["count"]
                    if ic % 3:
                        self.r.error("MESH_INDEX_COUNT", pp + ".indices", "index count must be divisible by 3")
                    else:
                        idx = self.acc(prim["indices"])
                        if _np is not None:
                            mx = int(idx.max()) if len(idx) else 0
                            tri = idx.reshape(-1, 3)
                            degenerate = int(_np.count_nonzero((tri[:, 0] == tri[:, 1]) | (tri[:, 1] == tri[:, 2])
                                                               | (tri[:, 0] == tri[:, 2])))
                        else:
                            flat = [v[0] for v in idx]
                            mx = max(flat) if flat else 0
                            degenerate = sum(1 for t in range(0, len(flat), 3)
                                             if len({flat[t], flat[t + 1], flat[t + 2]}) < 3)
                        if mx >= vcount:
                            self.r.error("MESH_INDEX_RANGE", pp + ".indices", f"index {mx} >= vertex count {vcount}")
                        if degenerate:
                            self.r.warning("MESH_DEGENERATE", pp, f"{degenerate} triangle(s) repeat a vertex index")
                # unit vectors
                for sem in ("NORMAL", "TANGENT"):
                    if ok_attrs.get(sem) is None:
                        continue
                    data = self.acc(ok_attrs[sem])
                    if _np is not None:
                        lens = _np.linalg.norm(data[:, :3], axis=1)
                        bad = int(_np.count_nonzero(_np.abs(lens - 1.0) > 1e-3))
                        badw = int(_np.count_nonzero(_np.abs(_np.abs(data[:, 3]) - 1.0) > 1e-6)) if sem == "TANGENT" else 0
                    else:
                        bad = sum(1 for v in data if abs(vlen(v[:3]) - 1.0) > 1e-3)
                        badw = sum(1 for v in data if abs(abs(v[3]) - 1.0) > 1e-6) if sem == "TANGENT" else 0
                    if bad:
                        self.r.error("MESH_UNIT_VECTOR", f"{pp}.attributes.{sem}", f"{bad} vector(s) not unit length")
                    if badw:
                        self.r.error("MESH_TANGENT_W", f"{pp}.attributes.TANGENT", "tangent w must be +1 or -1")
                if prim_skinned and ok_attrs.get("WEIGHTS_0") is not None and ok_attrs.get("JOINTS_0") is not None:
                    w = self.acc(ok_attrs["WEIGHTS_0"])
                    j = self.acc(ok_attrs["JOINTS_0"])
                    if _np is not None:
                        sums = w.sum(axis=1)
                        if bool(_np.any(w < 0)):
                            self.r.error("MESH_WEIGHT_NEGATIVE", pp, "negative skin weight")
                        nbad = int(_np.count_nonzero(_np.abs(sums - 1.0) > 1e-3))
                        if nbad:
                            self.r.error("MESH_WEIGHT_SUM", pp, f"{nbad} vertex weight sum(s) outside 1±1e-3")
                        used = j[w > 0]
                        max_joint = max(max_joint, int(used.max()) if used.size else -1)
                    else:
                        for wi, (wv, jv) in enumerate(zip(w, j)):
                            if any(x < 0 for x in wv):
                                self.r.error("MESH_WEIGHT_NEGATIVE", pp, f"vertex {wi} has a negative weight")
                                break
                            if abs(sum(wv) - 1.0) > 1e-3:
                                self.r.error("MESH_WEIGHT_SUM", pp, f"vertex {wi} weight sum outside 1±1e-3")
                                break
                            for x, jj in zip(wv, jv):
                                if x > 0:
                                    max_joint = max(max_joint, int(jj))
                if "material" in prim:
                    if self.index(prim["material"], nmat, pp + ".material", "materials"):
                        for need in self.material_uv_needs.get(prim["material"], ()):
                            if need == "@normalmap":
                                if "NORMAL" not in attrs or "TANGENT" not in attrs:
                                    self.r.warning("MATERIAL_NORMALMAP_TANGENTS", pp,
                                                   "normalTexture used without NORMAL+TANGENT; readers must "
                                                   "generate tangents or report unsupported shading")
                            elif need not in attrs:
                                self.r.error("MATERIAL_TEXCOORD_MISSING", pp,
                                             f"material {prim['material']} requires {need}")
                # morph targets
                tg = prim.get("targets")
                n = 0 if tg is None else (len(tg) if isinstance(tg, list) else -1)
                if n < 0:
                    self.r.error("TYPE_ARRAY", pp + ".targets", "must be an array")
                    continue
                if ntargets is None:
                    ntargets = n
                elif ntargets != n:
                    self.r.error("MORPH_COUNT", pp, "all primitives must have the same number of targets")
                for ti, t in enumerate(tg or []):
                    tp = f"{pp}.targets[{ti}]"
                    if not self.keys(t, tp, (), ("POSITION", "NORMAL", "TANGENT")):
                        continue
                    for sem in ("POSITION", "NORMAL", "TANGENT"):
                        if sem in t and self.use_acc(t[sem], f"{tp}.{sem}", ("F32",), ("VEC3",), False):
                            if self.doc["accessors"][t[sem]]["count"] != vcount:
                                self.r.error("MORPH_VERTEX_COUNT", f"{tp}.{sem}", "count differs from POSITION count")
                    if "NORMAL" in t and "NORMAL" not in attrs:
                        self.r.warning("MORPH_NORMAL_WITHOUT_BASE", tp, "NORMAL delta without base NORMAL is ignored")
            if vertex_control and len(color1_presence) > 1:
                self.r.error("VERTEX_CONTROL_COLOR1_MIXED", p,
                             "COLOR_1 must be present on every primitive of a mesh or on none")
            ntargets = ntargets or 0
            self.mesh_targets[mi] = ntargets
            self.mesh_skinned[mi] = bool(skinned)
            self.mesh_max_joint[mi] = max_joint
            names = mesh.get("targetNames")
            weights = mesh.get("weights")
            if ntargets == 0:
                if names is not None or weights is not None:
                    self.r.error("MORPH_COUNT", p, "mesh without targets must not have targetNames/weights")
            else:
                if names is not None:
                    if not isinstance(names, list) or len(names) != ntargets:
                        self.r.error("MORPH_NAMES", p + ".targetNames", f"must have exactly {ntargets} entries")
                    else:
                        if not all(_nonblank(x) for x in names):
                            self.r.error("MORPH_NAMES", p + ".targetNames", "names must be nonempty strings")
                        if len(set(names)) != len(names):
                            self.r.error("MORPH_NAMES_DUPLICATE", p + ".targetNames", "names must be unique")
                if weights is not None and not (isinstance(weights, list) and len(weights) == ntargets
                                                 and all(_is_num(w) and 0 <= w <= 1 for w in weights)):
                    self.r.error("MORPH_WEIGHTS", p + ".weights", f"must be {ntargets} numbers in [0,1]")

    def target_names(self, mesh_index):
        mesh = self.meshes[mesh_index] if 0 <= mesh_index < len(self.meshes) else None
        if not isinstance(mesh, dict):
            return []
        names = mesh.get("targetNames")
        return names if isinstance(names, list) else []

    # nodes / scenes ------------------------------------------------------------------------------
    def check_nodes_and_scenes(self):
        n = len(self.nodes)
        self.parent = [None] * n
        self.local = [list(IDENTITY)] * n
        self.world = [None] * n
        self.node_ok = [False] * n
        for i, node in enumerate(self.nodes):
            p = f"nodes[{i}]"
            if not self.keys(node, p, (), ("name", "children", "translation", "rotation", "scale", "matrix",
                                           "mesh", "skin", "weights")):
                continue
            ok = True
            if "name" in node and not _is_str(node["name"]):
                self.r.error("TYPE_STRING", p + ".name", "must be a string")
            if "matrix" in node:
                if any(k in node for k in ("translation", "rotation", "scale")):
                    self.r.error("NODE_MATRIX_TRS", p, "matrix and TRS are mutually exclusive")
                    ok = False
                if not _is_vec(node["matrix"], 16):
                    self.r.error("NODE_MATRIX", p + ".matrix", "must be 16 finite numbers")
                    ok = False
            if "translation" in node and not _is_vec(node["translation"], 3):
                self.r.error("NODE_TRANSLATION", p, "translation must be vec3")
                ok = False
            if "scale" in node and not _is_vec(node["scale"], 3):
                self.r.error("NODE_SCALE", p, "scale must be vec3")
                ok = False
            if "rotation" in node:
                q = node["rotation"]
                if not _is_vec(q, 4):
                    self.r.error("NODE_ROTATION", p, "rotation must be a quaternion [x,y,z,w]")
                    ok = False
                elif abs(math.sqrt(sum(x * x for x in q)) - 1.0) > 1e-4:
                    self.r.error("NODE_QUAT_NORM", p, "rotation quaternion length outside 1±1e-4")
            if "mesh" in node:
                self.index(node["mesh"], len(self.meshes), p + ".mesh", "meshes")
            if "skin" in node:
                self.index(node["skin"], len(self.skins), p + ".skin", "skins")
                if "mesh" not in node:
                    self.r.error("NODE_SKIN_WITHOUT_MESH", p, "skin requires mesh")
            if "weights" in node:
                nt = self.mesh_targets.get(node.get("mesh"), 0) if _is_int(node.get("mesh", -1)) else 0
                w = node["weights"]
                if nt == 0:
                    self.r.error("NODE_WEIGHTS", p, "weights require a mesh with morph targets")
                elif not (isinstance(w, list) and len(w) == nt and all(_is_num(x) and 0 <= x <= 1 for x in w)):
                    self.r.error("NODE_WEIGHTS", p + ".weights", f"must be {nt} numbers in [0,1]")
            ch = node.get("children", [])
            if not isinstance(ch, list):
                self.r.error("TYPE_ARRAY", p + ".children", "must be an array")
                ch = []
            if len(set(c for c in ch if _is_int(c))) != len(ch):
                self.r.error("NODE_CHILD_DUPLICATE", p + ".children", "duplicate child indices")
            for c in ch:
                if self.index(c, n, p + ".children", "nodes"):
                    if c == i:
                        self.r.error("NODE_CYCLE", p, "node is its own child")
                    elif self.parent[c] is not None and self.parent[c] != i:
                        self.r.error("NODE_MULTI_PARENT", f"nodes[{c}]", "node has more than one parent")
                    else:
                        self.parent[c] = i
            if ok:
                self.local[i] = node_local_matrix(node)
            self.node_ok[i] = ok
        scenes = self.array("scenes")
        if not scenes:
            self.r.error("SCENES_EMPTY", "scenes", "scenes must be a non-empty array")
        if "scene" in self.doc:
            self.index(self.doc["scene"], len(scenes), "scene", "scenes")
        self.node_scene = [None] * n
        for si, sc in enumerate(scenes):
            p = f"scenes[{si}]"
            if not self.keys(sc, p, ("nodes",), ("name",)):
                continue
            roots = sc["nodes"]
            if not isinstance(roots, list):
                self.r.error("TYPE_ARRAY", p + ".nodes", "must be an array")
                continue
            for r in roots:
                if not self.index(r, n, p + ".nodes", "nodes"):
                    continue
                if self.parent[r] is not None:
                    self.r.error("SCENE_ROOT_HAS_PARENT", p, f"root node {r} also occurs as a child")
                    continue
                stack = [(r, IDENTITY)]
                while stack:
                    ni, pw = stack.pop()
                    if self.node_scene[ni] is not None:
                        self.r.error("SCENE_OVERLAP" if self.node_scene[ni] != si else "NODE_CYCLE",
                                     f"nodes[{ni}]", "node reachable more than once")
                        continue
                    self.node_scene[ni] = si
                    self.world[ni] = mat_mul(pw, self.local[ni])
                    node = self.nodes[ni]
                    for c in (node.get("children", []) if isinstance(node, dict) else []):
                        if _is_int(c) and c < n and self.parent[c] == ni:
                            stack.append((c, self.world[ni]))
        for i in range(n):
            if self.node_scene[i] is None:
                self.r.error("NODE_UNREACHABLE", f"nodes[{i}]", "node is not reachable from any scene (or in a cycle)")
                self.world[i] = list(IDENTITY)

    def is_ancestor(self, a, b):
        """True when node a is a strict ancestor of node b."""
        seen = 0
        p = self.parent[b] if 0 <= b < len(self.parent) else None
        while p is not None and seen <= len(self.parent):
            if p == a:
                return True
            p = self.parent[p]
            seen += 1
        return False

    # skins -----------------------------------------------------------------------------------------
    def check_skins(self):
        n = len(self.nodes)
        self.joint_nodes = set()
        self.skin_ok = {}
        nprof = len(self.array("skeletonProfiles"))
        for si, skin in enumerate(self.skins):
            p = f"skins[{si}]"
            if not self.keys(skin, p, ("joints", "inverseBindMatrices"), ("name", "skeletonProfile")):
                continue
            joints = skin["joints"]
            if not isinstance(joints, list) or not joints:
                self.r.error("SKIN_JOINTS", p + ".joints", "must be a non-empty array")
                continue
            if not all(self.index(j, n, p + ".joints", "nodes") for j in joints):
                continue
            if len(set(joints)) != len(joints):
                self.r.error("SKIN_JOINTS_DUPLICATE", p + ".joints", "joint node indices must be unique")
            for j in joints:
                self.joint_nodes.add(j)
                node = self.nodes[j]
                if not isinstance(node, dict):
                    continue
                if "matrix" in node:
                    self.r.error("SKIN_JOINT_MATRIX", f"nodes[{j}]", "skin joints must use TRS")
                s = node.get("scale", [1, 1, 1])
                if _is_vec(s, 3) and any(x <= 0 for x in s):
                    self.r.error("SKIN_JOINT_SCALE", f"nodes[{j}]", "skin joints must have positive scale")
                if abs(det3(self.world[j])) < 1e-12:
                    self.r.error("SKIN_JOINT_SINGULAR", f"nodes[{j}]", "joint world matrix is not invertible")
            scenes = {self.node_scene[j] for j in joints}
            if len(scenes) > 1:
                self.r.error("SKIN_SCENES", p, "all joints must be in the same scene")
            if self.use_acc(skin["inverseBindMatrices"], p + ".inverseBindMatrices", ("F32",), ("MAT4",), False):
                cnt = self.doc["accessors"][skin["inverseBindMatrices"]]["count"]
                if cnt != len(joints):
                    self.r.error("SKIN_IBM_COUNT", p, "inverseBindMatrices count must equal joints length")
                else:
                    ibm = self.acc(skin["inverseBindMatrices"])
                    for k in range(cnt):
                        if abs(det3(list(ibm[k]))) < 1e-12:
                            self.r.error("SKIN_IBM_SINGULAR", p, f"inverse bind matrix {k} is not invertible")
                            break
                    self.skin_ok[si] = True
            if "skeletonProfile" in skin:
                self.index(skin["skeletonProfile"], nprof, p + ".skeletonProfile", "skeletonProfiles")

    def check_joint_display(self):
        required = K.JOINT_DISPLAY_EXT in self.doc.get("extensionsRequired", [])
        found = 0
        for i, node in enumerate(self.nodes):
            if not isinstance(node, dict):
                continue
            extensions = node.get("extensions", {})
            has_data = isinstance(extensions, dict) and K.JOINT_DISPLAY_EXT in extensions
            data = extensions.get(K.JOINT_DISPLAY_EXT) if has_data else None
            path = f"nodes[{i}].extensions.{K.JOINT_DISPLAY_EXT}"
            if not has_data:
                if required and i in self.joint_nodes:
                    self.r.error("JOINT_DISPLAY_REQUIRED", path,
                                 "required joint-display data is missing from this skin joint")
                continue
            found += 1
            if not self.keys(data, path, ("version", "displayFrame", "tail")):
                continue
            if data["version"] != K.JOINT_DISPLAY_VERSION:
                self.r.error("JOINT_DISPLAY_VERSION", path + ".version",
                             f"must be {K.JOINT_DISPLAY_VERSION!r}")
            frame = data["displayFrame"]
            if not _is_vec(frame, 16):
                self.r.error("JOINT_DISPLAY_FRAME", path + ".displayFrame",
                             "must be a finite column-major affine mat4")
            else:
                if any(abs(frame[c * 4 + 3] - (1.0 if c == 3 else 0.0)) > 1e-5
                       for c in range(4)):
                    self.r.error("JOINT_DISPLAY_FRAME", path + ".displayFrame",
                                 "bottom row must be [0,0,0,1]")
                if abs(det3(frame)) < 1e-12:
                    self.r.error("JOINT_DISPLAY_FRAME", path + ".displayFrame",
                                 "linear transform must be invertible")
            tail = data["tail"]
            if not _is_vec(tail, 3):
                self.r.error("JOINT_DISPLAY_TAIL", path + ".tail",
                             "must be a finite vec3")
            elif sum(value * value for value in tail) < 1e-16:
                self.r.error("JOINT_DISPLAY_TAIL", path + ".tail",
                             "must not be the zero vector")
        if required and not found:
            self.r.error("JOINT_DISPLAY_EMPTY", "extensionsRequired",
                         "required joint-display extension has no node data")

    def check_node_mesh_usage(self):
        for i, node in enumerate(self.nodes):
            if not isinstance(node, dict) or not _is_int(node.get("mesh", -1)) or node.get("mesh", -1) >= len(self.meshes):
                continue
            mi = node["mesh"]
            skinned = self.mesh_skinned.get(mi, False)
            if skinned and "skin" not in node:
                self.r.error("MESH_SKIN_USAGE", f"nodes[{i}]", "skinned mesh used by a node without skin")
            if not skinned and "skin" in node:
                self.r.error("MESH_SKIN_USAGE", f"nodes[{i}]", "unskinned mesh used by a node with skin")
            if skinned and _is_int(node.get("skin", -1)) and node["skin"] < len(self.skins):
                skin = self.skins[node["skin"]]
                if isinstance(skin, dict) and isinstance(skin.get("joints"), list):
                    if self.mesh_max_joint.get(mi, -1) >= len(skin["joints"]):
                        self.r.error("MESH_JOINT_RANGE", f"nodes[{i}]",
                                     "mesh uses a joint index >= skin.joints length")
                    js = {self.node_scene[j] for j in skin["joints"] if _is_int(j) and j < len(self.nodes)}
                    if js and self.node_scene[i] not in js:
                        self.r.error("SKIN_SCENES", f"nodes[{i}]", "skin joints must be in the mesh node's scene")
            if abs(det3(self.world[i])) < 1e-12 and "NORMAL" in str(self.meshes[mi]):
                self.r.warning("NODE_SINGULAR", f"nodes[{i}]", "node matrix is not invertible; normals undefined")

    # skeleton profiles ---------------------------------------------------------------------------
    def check_skeleton_profiles(self):
        profiles = self.array("skeletonProfiles")
        self.profile_roles = []
        for pi, prof in enumerate(profiles):
            p = f"skeletonProfiles[{pi}]"
            self.profile_roles.append({})
            if not self.keys(prof, p, ("id", "skin", "roles"),
                             ("referencePose", "targetHeight", "referenceCorrection", "rigId")):
                continue
            pid = prof["id"]
            if not isinstance(pid, str) or not (pid in K.BUILTIN_SKELETON_PROFILES or SP.is_custom_id(pid)):
                self.r.error("PROFILE_ID", p + ".id", f"invalid or unversioned profile id {pid!r}")
            if not self.index(prof["skin"], len(self.skins), p + ".skin", "skins"):
                continue
            skin = self.skins[prof["skin"]]
            joints = set(skin.get("joints", [])) if isinstance(skin, dict) and isinstance(skin.get("joints"), list) else set()
            roles = prof["roles"]
            if not isinstance(roles, dict):
                self.r.error("TYPE_OBJECT", p + ".roles", "must be an object")
                continue
            seen_nodes = {}
            for role, node in roles.items():
                if not self.index(node, len(self.nodes), f"{p}.roles.{role}", "nodes"):
                    continue
                if node not in joints:
                    self.r.error("PROFILE_ROLE_NOT_JOINT", f"{p}.roles.{role}", f"node {node} is not in skin joints")
                if node in seen_nodes:
                    self.r.error("PROFILE_ROLE_DUPLICATE_NODE", f"{p}.roles.{role}",
                                 f"node {node} already mapped to '{seen_nodes[node]}'")
                seen_nodes[node] = role
            self.profile_roles[pi] = dict(roles)
            pstatus = SP.status(pid) if isinstance(pid, str) else None
            if pstatus == SP.PROVISIONAL:
                self.r.error("PROFILE_NOT_IN_ADM_1_0", p + ".id",
                             f"'{pid}' is a non-normative proposal, not an ADM 1.0 skeleton profile")
            elif pstatus is None and SP.is_custom_id(pid):
                self.r.warning("PROFILE_UNREGISTERED", p + ".id",
                               f"profile '{pid}' is not in the registry; its role rules cannot be checked")
            if pstatus == SP.EXACT_ONLY and roles:
                self.r.error("PROFILE_EXACT_ONLY_ROLES", p + ".roles",
                             f"'{pid}' is exact-only and MUST NOT define semantic roles")
            elif pstatus is None and SP.is_custom_id(pid) and roles:
                self.r.error("PROFILE_CUSTOM_ROLES", p + ".roles",
                             "unregistered custom profiles are exact-only and MUST NOT define semantic roles")
            if pstatus == SP.NORMATIVE:
                defs = SP.roles(pid)
                ref_name = SP.get(pid)["referencePose"]["name"]
                for role in roles:
                    if role not in defs:
                        self.r.error("PROFILE_ROLE_UNKNOWN", f"{p}.roles", f"'{role}' is not a role of {pid}")
                missing = [r for r in SP.required_roles(pid) if r not in roles]
                if missing:
                    self.r.error("PROFILE_ROLE_MISSING", p, f"missing required {pid} roles: " + ", ".join(missing))
                for role in roles:
                    if role in defs and defs[role].get("needsParent") and defs[role]["parent"] not in roles:
                        self.r.error("PROFILE_ROLE_NEEDS_PARENT", f"{p}.roles.{role}",
                                     f"'{role}' requires parent role '{defs[role]['parent']}' to be mapped")
                if pid == SP.HUMANOID and prof.get("referencePose") != "T":
                    self.r.error("PROFILE_REFERENCE_POSE", p, "humanoid.vrm1 requires referencePose \"T\"")
                elif "referencePose" in prof and prof["referencePose"] not in ("T", ref_name):
                    self.r.error("PROFILE_REFERENCE_POSE", p, f"referencePose must be \"{ref_name}\"")
                self._check_reference_alignment(p, pid, roles)
                node_role = {v: k for k, v in roles.items() if _is_int(v) and v < len(self.nodes)}
                for role, node in roles.items():
                    if role not in defs or not _is_int(node) or node >= len(self.nodes):
                        continue
                    expected = defs[role]["parent"]
                    while expected is not None and expected not in roles:
                        expected = defs[expected]["parent"]
                    actual = None
                    a = self.parent[node]
                    guard = 0
                    while a is not None and guard <= len(self.nodes):
                        if a in node_role:
                            actual = node_role[a]
                            break
                        a = self.parent[a]
                        guard += 1
                    if actual != expected:
                        self.r.error("PROFILE_HIERARCHY", f"{p}.roles.{role}",
                                     f"nearest mapped ancestor is {actual!r}, profile hierarchy requires {expected!r}")
            elif "referencePose" in prof and prof["referencePose"] != "T":
                self.r.error("PROFILE_REFERENCE_POSE", p, "referencePose must be \"T\"")
            if "targetHeight" in prof and not (_is_num(prof["targetHeight"]) and prof["targetHeight"] > 0):
                self.r.error("PROFILE_TARGET_HEIGHT", p + ".targetHeight", "must be a finite number > 0")
            if "referenceCorrection" in prof:
                rc = prof["referenceCorrection"]
                if not isinstance(rc, dict):
                    self.r.error("TYPE_OBJECT", p + ".referenceCorrection", "must be an object")
                else:
                    for role, q in rc.items():
                        if role not in roles:
                            self.r.error("PROFILE_CORRECTION_ROLE", p + ".referenceCorrection", f"unknown role {role!r}")
                        if not _is_vec(q, 4) or abs(math.sqrt(sum(x * x for x in q)) - 1) > 1e-4:
                            self.r.error("PROFILE_CORRECTION_QUAT", f"{p}.referenceCorrection.{role}",
                                         "must be a unit quaternion")
            if pid == SP.HUMANOID and isinstance(roles, dict):
                rc = prof.get("referenceCorrection")
                if not isinstance(rc, dict):
                    self.r.error("PROFILE_CORRECTION_REQUIRED", p + ".referenceCorrection",
                                 "humanoid.vrm1 requires normalized corrections for semantic binding")
                else:
                    for role, node in roles.items():
                        if role not in rc:
                            self.r.error("PROFILE_CORRECTION_REQUIRED", f"{p}.referenceCorrection.{role}",
                                         "missing normalized correction for mapped humanoid role")
                            continue
                        q = rc[role]
                        if not _is_vec(q, 4) or not _is_int(node) or node >= len(self.nodes):
                            continue
                        expected = reference_correction_from_nodes(self.nodes, self.parent, node)
                        if expected is None:
                            continue
                        err = min(max(abs(a - b) for a, b in zip(q, expected)),
                                  max(abs(a + b) for a, b in zip(q, expected)))
                        if err > 1e-4:
                            self.r.error("PROFILE_CORRECTION_MISMATCH", f"{p}.referenceCorrection.{role}",
                                         f"differs from inverse rest rotation (max component error {err:.6g})")
            if "rigId" in prof:
                rid = prof["rigId"]
                if not isinstance(rid, str) or not RIG_ID_RE.match(rid):
                    self.r.error("RIG_ID_FORMAT", p + ".rigId", "must be 64 lowercase hex digits")
                elif self.skin_ok.get(prof["skin"]) and all(_is_int(v) for v in roles.values()):
                    try:
                        calc = rig_id_from_document(self.doc, self.bin, prof["skin"], roles)
                    except Exception as exc:  # malformed TRS etc.
                        self.r.error("RIG_ID_COMPUTE", p, f"cannot compute rig fingerprint: {exc}")
                    else:
                        if calc != rid:
                            self.r.error("RIG_ID_MISMATCH", p + ".rigId", f"declared {rid} but computed {calc}")

    def _check_reference_alignment(self, p, pid, roles):
        """Check the rest pose against the registered profile reference directions."""
        joints = {}
        for role, node in roles.items():
            if _is_int(node) and node < len(self.nodes) and self.world[node] is not None:
                joints[node] = {"parent": None, "head": mat_translation(self.world[node])}
        role_bone = {r: n for r, n in roles.items() if n in joints}
        if SK.facing_mirrored(pid, joints, role_bone):
            message = ("left/right role joints are mirrored: ADM reference pose faces -Z with +X on the "
                       "character's right")
            if pid == SP.HUMANOID:
                self.r.error("PROFILE_REFERENCE_FACING", p, message)
            else:
                self.r.warning("PROFILE_REFERENCE_FACING", p, message)
            return
        tol = SP.get(pid)["referencePose"]["toleranceDeg"]
        for chk, ang in SK.pose_deviations(pid, joints, role_bone):
            if ang > tol:
                message = (f"{chk['from']}->{chk['to']} deviates {ang:.1f} deg from reference direction "
                           f"{chk['direction']} (tolerance {tol:g} deg)")
                if pid == SP.HUMANOID:
                    self.r.error("PROFILE_REFERENCE_ALIGNMENT", f"{p}.roles.{chk['from']}", message)
                else:
                    self.r.warning("PROFILE_REFERENCE_ALIGNMENT", f"{p}.roles.{chk['from']}", message)

    # face ----------------------------------------------------------------------------------------
    def morph_node_targets(self, node_index):
        node = self.nodes[node_index] if 0 <= node_index < len(self.nodes) else None
        if not isinstance(node, dict) or not _is_int(node.get("mesh", -1)) or node.get("mesh", -1) >= len(self.meshes):
            return None
        return self.target_names(node["mesh"])

    def check_facial_profiles(self):
        for fi, fp in enumerate(self.array("facialProfiles")):
            p = f"facialProfiles[{fi}]"
            if not self.keys(fp, p, ("id", "bindings"), ("coverage",)):
                continue
            if fp["id"] != K.FACE_PROFILE_ID:
                if isinstance(fp["id"], str) and PROFILE_ID_RE.match(fp["id"]):
                    self.r.warning("FACE_PROFILE_UNKNOWN", p + ".id", f"unknown facial profile {fp['id']!r}")
                else:
                    self.r.error("FACE_PROFILE_ID", p + ".id", f"invalid facial profile id {fp['id']!r}")
                continue
            cov = fp.get("coverage")
            if cov not in ("partial", "complete"):
                self.r.error("FACE_COVERAGE", p + ".coverage", "coverage must be \"partial\" or \"complete\"")
            bindings = fp["bindings"]
            if not isinstance(bindings, list):
                self.r.error("TYPE_ARRAY", p + ".bindings", "must be an array")
                continue
            seen = set()
            channels = set()
            for bi, b in enumerate(bindings):
                bp = f"{p}.bindings[{bi}]"
                if not self.keys(b, bp, ("channel", "node", "target"), ("scale",)):
                    continue
                if b["channel"] not in K.ARKIT52_SET:
                    self.r.error("FACE_CHANNEL", bp + ".channel", f"{b['channel']!r} is not an ARKit52 channel")
                else:
                    channels.add(b["channel"])
                if "scale" in b and not (_is_num(b["scale"]) and 0 <= b["scale"] <= 1):
                    self.r.error("FACE_SCALE", bp + ".scale", "must be in [0,1]")
                if self.index(b["node"], len(self.nodes), bp + ".node", "nodes"):
                    names = self.morph_node_targets(b["node"])
                    if not names:
                        self.r.error("FACE_NODE_NOT_MORPH", bp + ".node", "node has no morph-capable mesh")
                    elif b["target"] not in names:
                        self.r.error("FACE_TARGET_MISSING", bp + ".target", f"mesh has no target {b['target']!r}")
                key = (b["channel"], b["node"], b["target"])
                if key in seen:
                    self.r.error("FACE_BINDING_DUPLICATE", bp, "duplicate (channel,node,target)")
                seen.add(key)
            if cov == "complete" and len(channels) != 52:
                missing = [c for c in K.ARKIT52 if c not in channels]
                self.r.error("FACE_COVERAGE_INCOMPLETE", p, f"coverage complete but {len(missing)} channels unbound "
                                                            f"(e.g. {', '.join(missing[:5])})")

    def check_expressions(self):
        names = set()
        for ei, ex in enumerate(self.array("expressions")):
            p = f"expressions[{ei}]"
            if not self.keys(ex, p, ("name", "bindings"), ("priority", "group")):
                continue
            if not _nonblank(ex["name"]):
                self.r.error("EXPRESSION_NAME", p + ".name", "must be a nonempty string")
            elif ex["name"] in names:
                self.r.error("EXPRESSION_DUPLICATE", p + ".name", f"duplicate expression {ex['name']!r}")
            names.add(ex["name"])
            if "priority" in ex and not _is_int(ex["priority"]):
                self.r.error("TYPE_U32", p + ".priority", "must be a u32")
            if "group" in ex and ex["group"] not in K.EXPRESSION_GROUPS:
                self.r.error("EXPRESSION_GROUP", p + ".group", f"invalid group {ex['group']!r}")
            if not isinstance(ex["bindings"], list):
                self.r.error("TYPE_ARRAY", p + ".bindings", "must be an array")
                continue
            for bi, b in enumerate(ex["bindings"]):
                bp = f"{p}.bindings[{bi}]"
                if not self.keys(b, bp, ("node", "target", "weight")):
                    continue
                if not (_is_num(b["weight"]) and 0 <= b["weight"] <= 1):
                    self.r.error("EXPRESSION_WEIGHT", bp + ".weight", "must be in [0,1]")
                if self.index(b["node"], len(self.nodes), bp + ".node", "nodes"):
                    tn = self.morph_node_targets(b["node"])
                    if not tn or b["target"] not in tn:
                        self.r.error("EXPRESSION_TARGET", bp, f"node {b['node']} has no morph target {b['target']!r}")

    # IK --------------------------------------------------------------------------------------------
    def check_ik(self):
        ids = set()
        used = {}
        for ci, ch in enumerate(self.array("ikChains")):
            p = f"ikChains[{ci}]"
            if not self.keys(ch, p, ("id", "solver", "root", "mid", "end", "pole"),
                             ("effectorOffset", "weight", "stretch", "targetSpace")):
                continue
            if not _nonblank(ch["id"]):
                self.r.error("IK_ID", p + ".id", "must be a nonempty string")
            elif ch["id"] in ids:
                self.r.error("IK_ID_DUPLICATE", p + ".id", f"duplicate chain id {ch['id']!r}")
            ids.add(ch["id"])
            if ch["solver"] != "TWO_BONE":
                self.r.error("IK_SOLVER", p + ".solver", "ADM-IK-1 only defines TWO_BONE")
            if ch.get("effectorOffset", [0, 0, 0]) != [0, 0, 0] and not (
                    _is_vec(ch.get("effectorOffset"), 3) and all(x == 0 for x in ch["effectorOffset"])):
                self.r.error("IK_EFFECTOR_OFFSET", p + ".effectorOffset", "must be [0,0,0] for TWO_BONE")
            if ch.get("stretch", False) is not False:
                self.r.error("IK_STRETCH", p + ".stretch", "must be false in 1.0")
            if ch.get("targetSpace", "MODEL") != "MODEL":
                self.r.error("IK_TARGET_SPACE", p + ".targetSpace", "must be MODEL in 1.0")
            if "weight" in ch and not (_is_num(ch["weight"]) and 0 <= ch["weight"] <= 1):
                self.r.error("IK_WEIGHT", p + ".weight", "must be in [0,1]")
            bones = []
            for k in ("root", "mid", "end"):
                if self.index(ch[k], len(self.nodes), f"{p}.{k}", "nodes"):
                    if ch[k] not in self.joint_nodes:
                        self.r.error("IK_NOT_JOINT", f"{p}.{k}", f"node {ch[k]} is not a skin joint")
                    bones.append(ch[k])
            if len(bones) != 3:
                continue
            r, m, e = bones
            if len({r, m, e}) != 3:
                self.r.error("IK_DUPLICATE_BONE", p, "root, mid and end must be distinct")
                continue
            if self.parent[m] != r or self.parent[e] != m:
                self.r.error("IK_NOT_DIRECT_CHAIN", p, "chain must be direct parent-child links root->mid->end")
                continue
            for b in bones:
                s = self.nodes[b].get("scale", [1, 1, 1]) if isinstance(self.nodes[b], dict) else [1, 1, 1]
                if _is_vec(s, 3) and (min(s) <= 0 or max(s) - min(s) > 1e-6):
                    self.r.error("IK_SCALE", f"nodes[{b}]", "IK chain bones must have uniform positive scale")
            A, B, C = (mat_translation(self.world[x]) for x in bones)
            if vlen(vsub(B, A)) <= 1e-6 or vlen(vsub(C, B)) <= 1e-6:
                self.r.error("IK_SEGMENT_LENGTH", p, "segment rest length must be > 1e-6 m")
            pole = ch["pole"]
            if not _is_vec(pole, 3) or abs(vlen(pole) - 1.0) > 1e-3:
                self.r.error("IK_POLE", p + ".pole", "pole must be a unit vec3 in model space")
            else:
                re_ = vsub(C, A)
                if vlen(re_) > 1e-9 and vlen(vcross(pole, tuple(x / vlen(re_) for x in re_))) < 1e-6:
                    self.r.error("IK_POLE_COLLINEAR", p + ".pole", "pole is collinear with root-to-end vector")
            for b in bones:
                if b in used:
                    self.r.error("IK_OVERLAP", p, f"bone node {b} already used by chain {used[b]!r}")
                used[b] = ch["id"]

    def check_component_roles(self):
        seen = set()
        for ri, cr in enumerate(self.array("componentRoles")):
            p = f"componentRoles[{ri}]"
            if not self.keys(cr, p, ("role", "node", "profile")):
                continue
            if not _nonblank(cr["role"]) or not _nonblank(cr["profile"]):
                self.r.error("COMPONENT_ROLE", p, "role and profile must be nonempty strings")
            if (isinstance(cr["profile"], str)
                    and cr["profile"] not in ("vehicle.car.v1", "weapon.firearm.v1")
                    and not SP.is_custom_id(cr["profile"])):
                self.r.error("COMPONENT_PROFILE_ID", p + ".profile",
                             "unregistered component profiles must use org.<reverse-domain>.<profile>.vN")
            self.index(cr["node"], len(self.nodes), p + ".node", "nodes")
            if not isinstance(cr["role"], str) or not isinstance(cr["profile"], str):
                continue
            key = (cr["profile"], cr["role"])
            if key in seen:
                self.r.error("COMPONENT_ROLE_DUPLICATE", p, f"role {cr['role']!r} repeated in profile {cr['profile']!r}")
            seen.add(key)
            if (isinstance(cr["profile"], str)
                    and cr["profile"] not in ("vehicle.car.v1", "weapon.firearm.v1")
                    and not SP.is_custom_id(cr["profile"])):
                self.r.warning("COMPONENT_PROFILE_UNREGISTERED", p,
                               f"profile {cr['profile']!r} is not a published registry profile; non-normative")

    def check_model_profiles(self):
        profiles = self.array("modelProfiles")
        known = {"vehicle.car.v1", "weapon.firearm.v1", "weapon.attachment.v1"}
        records = {}
        for i, profile in enumerate(profiles):
            p = f"modelProfiles[{i}]"
            if not self.keys(profile, p, ("id", "schemaVersion", "metadata")):
                continue
            ident = profile["id"]
            if not isinstance(ident, str) or not _nonblank(ident):
                self.r.error("MODEL_PROFILE_ID", p + ".id", "must be a nonempty string")
                continue
            if ident in records:
                self.r.error("MODEL_PROFILE_DUPLICATE", p, f"profile {ident!r} is repeated")
                continue
            records[ident] = profile
            if (not _is_int(profile["schemaVersion"], lo=1)
                    or (ident in known and profile["schemaVersion"] != 1)):
                self.r.error("MODEL_PROFILE_VERSION", p + ".schemaVersion",
                             "registered ADM 1.0 model profiles require schemaVersion 1; custom versions must be positive")
            if not isinstance(profile["metadata"], dict):
                self.r.error("MODEL_PROFILE_METADATA", p + ".metadata", "must be an object")
            if ident not in known:
                if not SP.is_custom_id(ident):
                    self.r.error("MODEL_PROFILE_ID", p + ".id",
                                 "unregistered model profiles must use org.<reverse-domain>.<profile>.vN")
                self.r.warning("MODEL_PROFILE_UNREGISTERED", p + ".id",
                               f"profile {ident!r} has no ADM 1.0 validation contract")

        component_roles = {}
        for i, role in enumerate(self.array("componentRoles")):
            if not isinstance(role, dict) or not isinstance(role.get("profile"), str):
                continue
            component_roles.setdefault(role["profile"], []).append(role)
            if role["profile"] in known and role["profile"] not in records:
                self.r.error("MODEL_PROFILE_REQUIRED", f"componentRoles[{i}].profile",
                             f"component roles for {role['profile']!r} require a matching modelProfiles entry")

        for ident, profile in records.items():
            if ident not in known or not isinstance(profile.get("metadata"), dict):
                continue
            p = f"modelProfiles[{ident}]"
            metadata = profile["metadata"]
            roles = {}
            for entry in component_roles.get(ident, []):
                role = entry.get("role")
                node = entry.get("node")
                if isinstance(role, str) and _is_int(node) and 0 <= node < len(self.nodes):
                    roles[role] = node
            if len({node for node in roles.values()}) != len(roles):
                self.r.error("MODEL_PROFILE_ROLE_NODE", p, "each profile role must bind a unique node")
            for role, node_index in roles.items():
                node = self.nodes[node_index]
                if "matrix" in node:
                    self.r.error("MODEL_PROFILE_NODE_MATRIX", f"nodes[{node_index}]",
                                 "mechanical profile pivots must use TRS")
                rotation = node.get("rotation", [0, 0, 0, 1])
                scale = node.get("scale", [1, 1, 1])
                if (_is_vec(rotation, 4) and any(abs(a - b) > 1e-7
                                                 for a, b in zip(rotation, (0, 0, 0, 1)))):
                    self.r.error("MODEL_PROFILE_NODE_ROTATION", f"nodes[{node_index}]",
                                 f"role {role!r} pivot must have identity rest rotation")
                if not (_is_vec(scale, 3) and all(abs(x - 1.0) <= 1e-7 for x in scale)):
                    self.r.error("MODEL_PROFILE_NODE_SCALE", f"nodes[{node_index}]",
                                 f"role {role!r} pivot must have unit positive scale")
                world = self.world[node_index]
                if world is not None and any(
                        abs(mat_col3(world, column)[axis] - (1.0 if column == axis else 0.0)) > 1e-5
                        for column in range(3) for axis in range(3)):
                    self.r.error("MODEL_PROFILE_NODE_AXES", f"nodes[{node_index}]",
                                 f"role {role!r} world axes must align with the profile frame")
                if node_index in getattr(self, "joint_nodes", set()):
                    self.r.error("MODEL_PROFILE_SKIN_JOINT", f"nodes[{node_index}]",
                                 "component role nodes must not be skin joints")

            if ident == "vehicle.car.v1":
                allowed = {"axles", "hinges", "visualOnly", "extensions"}
                if set(metadata) - allowed:
                    self.r.error("MODEL_PROFILE_METADATA_FIELD", p,
                                 f"unknown metadata fields: {sorted(set(metadata) - allowed)}")
                axles = metadata.get("axles")
                if not isinstance(axles, list) or len(axles) < 2:
                    self.r.error("VEHICLE_AXLES", p + ".metadata.axles", "requires at least two axles")
                    continue
                chassis = roles.get("chassis")
                if chassis is None:
                    self.r.error("VEHICLE_CHASSIS", p, "requires component role 'chassis'")
                else:
                    kinematic = ("wheel.", "steering.", "suspension.", "door.")
                    for role, node_index in roles.items():
                        if (role != "chassis" and
                                (role.startswith(kinematic) or role in ("hood", "trunk"))
                                and not self._is_ancestor(chassis, node_index)):
                            self.r.error("VEHICLE_CHASSIS_ANCESTOR", f"componentRoles.{role}",
                                         "chassis must be an ancestor of every kinematic component")
                expected_hinges = {
                    role for role in roles
                    if role.startswith("door.") or role in ("hood", "trunk")
                }
                hinges = metadata.get("hinges", [])
                if not isinstance(hinges, list):
                    self.r.error("VEHICLE_HINGES", p + ".metadata.hinges", "must be an array")
                    hinges = []
                hinge_roles = set()
                for hi, hinge in enumerate(hinges):
                    hp = f"{p}.metadata.hinges[{hi}]"
                    if not self.keys(hinge, hp, ("role", "openAngleRad")):
                        continue
                    role = hinge["role"]
                    angle = hinge["openAngleRad"]
                    if not isinstance(role, str) or role not in expected_hinges or role in hinge_roles:
                        self.r.error("VEHICLE_HINGE_ROLE", hp + ".role",
                                     "must uniquely name a present door, hood or trunk role")
                    if isinstance(role, str):
                        hinge_roles.add(role)
                    if not _is_num(angle) or angle == 0 or abs(angle) > math.pi:
                        self.r.error("VEHICLE_HINGE_ANGLE", hp + ".openAngleRad",
                                     "must be finite, nonzero and within [-pi, pi]")
                if hinge_roles != expected_hinges:
                    self.r.error("VEHICLE_HINGES", p + ".metadata.hinges",
                                 "must declare every present hinge role and no absent roles")
                if "visualOnly" in metadata and not isinstance(metadata["visualOnly"], bool):
                    self.r.error("VEHICLE_VISUAL_ONLY", p + ".metadata.visualOnly", "must be a boolean")
                previous_z = None
                used_wheels = set()
                for ai, axle in enumerate(axles):
                    ap = f"{p}.metadata.axles[{ai}]"
                    if not self.keys(axle, ap, ("index", "wheels"), ("steeringAngleRad", "driven")):
                        continue
                    if not _is_int(axle["index"]) or axle["index"] != ai:
                        self.r.error("VEHICLE_AXLE_INDEX", ap + ".index",
                                     "axle indexes must be consecutive from zero")
                    wheels = axle["wheels"]
                    if not isinstance(wheels, dict) or set(wheels) != {"left", "right"}:
                        self.r.error("VEHICLE_WHEELS", ap + ".wheels",
                                     "must define exactly left and right wheels")
                        continue
                    wheel_positions = {}
                    for side in ("left", "right"):
                        wp = f"{ap}.wheels.{side}"
                        wheel = wheels[side]
                        if not self.keys(wheel, wp, ("role", "radius", "width")):
                            continue
                        expected = f"wheel.axle{ai}.{side}"
                        role = wheel["role"]
                        node_index = roles.get(expected)
                        if role != expected or node_index is None or role in used_wheels:
                            self.r.error("VEHICLE_WHEEL_ROLE", wp + ".role",
                                         f"must uniquely resolve to component role {expected!r}")
                        used_wheels.add(expected)
                        for dimension in ("radius", "width"):
                            if not _is_num(wheel[dimension]) or wheel[dimension] <= 0:
                                self.r.error("VEHICLE_WHEEL_DIMENSION", wp + "." + dimension,
                                             "must be finite and greater than zero")
                        if node_index is not None and self.world[node_index] is not None:
                            wheel_positions[side] = self._relative_position(chassis, node_index) \
                                if chassis is not None else mat_translation(self.world[node_index])
                            if chassis is not None:
                                ancestor = self.parent[node_index]
                                found = False
                                while ancestor is not None:
                                    if ancestor == chassis:
                                        found = True
                                        break
                                    ancestor = self.parent[ancestor]
                                if not found:
                                    self.r.error("VEHICLE_CHASSIS_ANCESTOR", wp,
                                                 "wheel pivot must descend from the chassis")
                    if set(wheel_positions) == {"left", "right"}:
                        left, right = wheel_positions["left"], wheel_positions["right"]
                        if left[0] >= right[0]:
                            self.r.error("VEHICLE_WHEEL_SIDE_ORDER", ap,
                                         "left wheel center must have smaller X than right")
                        axle_z = (left[2] + right[2]) / 2
                        if previous_z is not None and axle_z <= previous_z:
                            self.r.error("VEHICLE_AXLE_ORDER", ap,
                                         "axle centers must have strictly increasing Z")
                        previous_z = axle_z
                    steering_angle = axle.get("steeringAngleRad", 0)
                    if not _is_num(steering_angle) or not 0 <= steering_angle <= math.pi / 2:
                        self.r.error("VEHICLE_STEERING_LIMIT", ap + ".steeringAngleRad",
                                     "must be finite and in [0, pi/2]")
                    if "driven" in axle and not isinstance(axle["driven"], bool):
                        self.r.error("VEHICLE_DRIVEN", ap + ".driven", "must be a boolean")
                    if _is_num(steering_angle) and steering_angle > 0:
                        for side in ("left", "right"):
                            steering = roles.get(f"steering.axle{ai}.{side}")
                            wheel = roles.get(f"wheel.axle{ai}.{side}")
                            if (steering is None or wheel is None
                                    or not self._is_ancestor(steering, wheel)):
                                self.r.error("VEHICLE_STEERING_ROLE", ap,
                                             "nonzero steering requires matching steering pivots above each wheel")
                if len(used_wheels) != 2 * len(axles):
                    self.r.error("VEHICLE_WHEEL_ROLE", p,
                                 "every axle requires exactly one left and one right wheel role")
            elif ident == "weapon.firearm.v1":
                allowed = {"feedType", "mounts", "articulations", "extensions"}
                if set(metadata) - allowed:
                    self.r.error("MODEL_PROFILE_METADATA_FIELD", p,
                                 f"unknown metadata fields: {sorted(set(metadata) - allowed)}")
                receiver, muzzle = roles.get("weapon.receiver"), roles.get("weapon.muzzle")
                if receiver is None or muzzle is None:
                    self.r.error("WEAPON_REQUIRED_ROLES", p,
                                 "requires weapon.receiver and weapon.muzzle component roles")
                elif not self._is_ancestor(receiver, muzzle):
                    self.r.error("WEAPON_RECEIVER_ANCESTOR", p,
                                 "weapon.receiver must be an ancestor of weapon.muzzle")
                feed = metadata.get("feedType")
                if feed not in ("DETACHABLE_MAGAZINE", "INTERNAL", "OTHER", "NONE"):
                    self.r.error("WEAPON_FEED_TYPE", p + ".metadata.feedType",
                                 "must be DETACHABLE_MAGAZINE, INTERNAL, OTHER or NONE")
                attachment_names = {item["name"] for item in self.array("attachments")
                                    if isinstance(item, dict) and isinstance(item.get("name"), str)}
                if feed == "DETACHABLE_MAGAZINE" and (
                        "weapon.magazine" not in roles or "mount.magazine" not in attachment_names):
                    self.r.error("WEAPON_MAGAZINE_REQUIRED", p,
                                 "DETACHABLE_MAGAZINE requires weapon.magazine and mount.magazine")
                sockets = {
                    "mount.optic.primary": "optic.v1", "mount.muzzle": "muzzle.v1",
                    "mount.underbarrel": "underbarrel.v1", "mount.side.left": "side.v1",
                    "mount.side.right": "side.v1", "mount.stock": "stock.v1",
                    "mount.magazine": "magazine.v1", "mount.handguard": "handguard.v1",
                    "mount.grip": "grip.v1",
                }
                mounts = metadata.get("mounts", [])
                if not isinstance(mounts, list):
                    self.r.error("WEAPON_MOUNTS", p + ".metadata.mounts", "must be an array")
                    mounts = []
                mount_map = {}
                for mi, mount in enumerate(mounts):
                    mp = f"{p}.metadata.mounts[{mi}]"
                    if not self.keys(mount, mp, ("socket", "class", "interface")):
                        continue
                    socket = mount["socket"]
                    if not isinstance(socket, str):
                        self.r.error("WEAPON_MOUNT_SOCKET", mp + ".socket", "must be a string")
                        continue
                    if socket in mount_map:
                        self.r.error("WEAPON_MOUNT_DUPLICATE", mp, f"duplicate socket {socket!r}")
                    mount_map[socket] = mount
                    if socket not in sockets or mount["class"] != sockets.get(socket):
                        self.r.error("WEAPON_MOUNT_CLASS", mp,
                                     "socket and class must match a registered firearm mount")
                    if not isinstance(mount["interface"], str) or not re.fullmatch(
                            r"[a-z][a-z0-9_.]*\.v[1-9][0-9]*", mount["interface"]):
                        self.r.error("WEAPON_MOUNT_INTERFACE", mp + ".interface",
                                     "must be a versioned lowercase ASCII identifier")
                present_mounts = attachment_names & set(sockets)
                if set(mount_map) != present_mounts:
                    self.r.error("WEAPON_MOUNT_METADATA", p + ".metadata.mounts",
                                 "must describe exactly the registered firearm mount attachments")
                articulations = metadata.get("articulations", [])
                if not isinstance(articulations, list):
                    self.r.error("WEAPON_ARTICULATIONS", p + ".metadata.articulations", "must be an array")
                    articulations = []
                articulation_roles = set()
                for ai, articulation in enumerate(articulations):
                    ap = f"{p}.metadata.articulations[{ai}]"
                    if not isinstance(articulation, dict):
                        self.r.error("TYPE_OBJECT", ap, "must be an object")
                        continue
                    allowed_fields = {
                        "TRANSLATION": {"role", "allowed", "translationAxis", "translationMin", "translationMax"},
                        "ROTATION": {"role", "allowed", "rotationAxis", "rotationMinRad", "rotationMaxRad"},
                        "BOTH": {"role", "allowed", "translationAxis", "translationMin", "translationMax",
                                 "rotationAxis", "rotationMinRad", "rotationMaxRad"},
                    }
                    role = articulation.get("role")
                    if not isinstance(role, str) or role not in roles or role in articulation_roles:
                        self.r.error("WEAPON_ARTICULATION_ROLE", ap + ".role",
                                     "must uniquely reference a present component role")
                    if isinstance(role, str):
                        articulation_roles.add(role)
                    motion = articulation.get("allowed")
                    if motion not in allowed_fields:
                        self.r.error("WEAPON_ARTICULATION_ALLOWED", ap + ".allowed",
                                     "must be TRANSLATION, ROTATION or BOTH")
                        continue
                    if set(articulation) - allowed_fields[motion] - {"extensions", "extras"}:
                        self.r.error("WEAPON_ARTICULATION_FIELD", ap,
                                     "contains fields not permitted by its allowed motion")
                    if motion in ("TRANSLATION", "BOTH"):
                        if articulation.get("translationAxis") not in ("X", "Y", "Z"):
                            self.r.error("WEAPON_ARTICULATION_AXIS", ap + ".translationAxis",
                                         "must be X, Y or Z")
                        low, high = articulation.get("translationMin"), articulation.get("translationMax")
                        if not (_is_num(low) and _is_num(high) and low <= 0 <= high):
                            self.r.error("WEAPON_ARTICULATION_RANGE", ap,
                                         "translation range must be finite and contain zero")
                    if motion in ("ROTATION", "BOTH"):
                        if articulation.get("rotationAxis") not in ("X", "Y", "Z"):
                            self.r.error("WEAPON_ARTICULATION_AXIS", ap + ".rotationAxis",
                                         "must be X, Y or Z")
                        low, high = articulation.get("rotationMinRad"), articulation.get("rotationMaxRad")
                        if not (_is_num(low) and _is_num(high) and low <= 0 <= high):
                            self.r.error("WEAPON_ARTICULATION_RANGE", ap,
                                         "rotation range must be finite and contain zero")
            elif ident == "weapon.attachment.v1":
                if set(metadata) != {"class", "interface"}:
                    self.r.error("WEAPON_ATTACHMENT_METADATA", p + ".metadata",
                                 "requires exactly class and interface")
                if not _nonblank(metadata.get("class")) or not (
                        isinstance(metadata.get("interface"), str)
                        and re.fullmatch(r"[a-z][a-z0-9_.]*\.v[1-9][0-9]*", metadata["interface"])):
                    self.r.error("WEAPON_ATTACHMENT_METADATA", p + ".metadata",
                                 "class must be nonempty and interface must be a versioned identifier")
                if "mount.root" not in {
                        item["name"] for item in self.array("attachments")
                        if isinstance(item, dict) and isinstance(item.get("name"), str)
                }:
                    self.r.error("WEAPON_ATTACHMENT_SOCKET", p,
                                 "requires an attachment named mount.root")

    def _is_ancestor(self, ancestor, node):
        while node is not None:
            if node == ancestor:
                return True
            node = self.parent[node]
        return False

    def _relative_position(self, ancestor, node):
        chain = []
        current = node
        while current is not None and current != ancestor:
            chain.append(current)
            current = self.parent[current]
        if current != ancestor:
            return mat_translation(self.world[node])
        matrix = list(IDENTITY)
        for index in reversed(chain):
            matrix = mat_mul(matrix, self.local[index])
        return mat_translation(matrix)

    def check_colliders(self):
        for ci, c in enumerate(self.array("colliders")):
            p = f"colliders[{ci}]"
            if not isinstance(c, dict):
                self.r.error("TYPE_OBJECT", p, "must be an object")
                continue
            shape = c.get("shape")
            fields = {"BOX": ("size",), "SPHERE": ("radius",), "CAPSULE": ("radius", "height"), "MESH": ("mesh",)}
            if shape not in fields:
                self.r.error("COLLIDER_SHAPE", p + ".shape", f"invalid shape {shape!r}")
                continue
            if not self.keys(c, p, ("node", "shape") + fields[shape], ("name", "trigger", "physicalMaterial")):
                continue
            self.index(c["node"], len(self.nodes), p + ".node", "nodes")
            if "trigger" in c and not isinstance(c["trigger"], bool):
                self.r.error("TYPE_BOOL", p + ".trigger", "must be a boolean")
            if shape == "BOX" and not (_is_vec(c["size"], 3) and all(x > 0 for x in c["size"])):
                self.r.error("COLLIDER_SIZE", p + ".size", "BOX size components must be > 0")
            if shape in ("SPHERE", "CAPSULE") and not (_is_num(c["radius"]) and c["radius"] > 0):
                self.r.error("COLLIDER_RADIUS", p + ".radius", "radius must be > 0")
            if shape == "CAPSULE" and _is_num(c["radius"]) and not (
                    _is_num(c["height"]) and c["height"] >= 2 * c["radius"]):
                self.r.error("COLLIDER_HEIGHT", p + ".height", "capsule height must be >= 2*radius")
            if shape == "MESH":
                self.index(c["mesh"], len(self.meshes), p + ".mesh", "meshes")

    def check_model_components(self):
        attachments = {a["name"] for a in self.array("attachments")
                       if isinstance(a, dict) and isinstance(a.get("name"), str)}
        seen = set()
        for i, item in enumerate(self.array("modelComponents")):
            p = f"modelComponents[{i}]"
            if not self.keys(item, p, ("id", "role", "node"), ("socket",)):
                continue
            ident = item["id"]
            if not isinstance(ident, str) or not EVENT_NAME_RE.fullmatch(ident):
                self.r.error("COMPONENT_ID", p + ".id", "must match [a-z][a-z0-9_.]*")
            elif ident in seen:
                self.r.error("COMPONENT_ID_DUPLICATE", p, f"duplicate id {ident!r}")
            else:
                seen.add(ident)
            if not _nonblank(item["role"]):
                self.r.error("COMPONENT_ROLE", p + ".role", "must be a nonempty semantic role")
            self.index(item["node"], len(self.nodes), p + ".node", "nodes")
            if "socket" in item and (not isinstance(item["socket"], str) or item["socket"] not in attachments):
                self.r.error("COMPONENT_SOCKET", p + ".socket", "must name an existing attachment")

    def check_physical_metadata(self):
        materials = set()
        for i, item in enumerate(self.array("physicalMaterials")):
            p = f"physicalMaterials[{i}]"
            if not self.keys(item, p, ("id", "friction", "restitution"),
                             ("profile", "type", "subtype", "tags", "description")):
                continue
            ident = item["id"]
            if not _nonblank(ident):
                self.r.error("PHYSICAL_MATERIAL_ID", p + ".id", "must be a nonempty string")
            elif ident in materials:
                self.r.error("PHYSICAL_MATERIAL_DUPLICATE", p, f"duplicate id {ident!r}")
            else:
                materials.add(ident)
            for key in ("friction", "restitution"):
                if not _is_num(item[key]) or not 0 <= item[key] <= 1:
                    self.r.error("PHYSICAL_MATERIAL_RANGE", p + "." + key, "must be finite in [0,1]")
            if "profile" in item and item["profile"] not in K.PHYSICAL_SURFACE_PROFILES:
                self.r.error("PHYSICAL_MATERIAL_PROFILE", p + ".profile",
                             f"unknown registered profile {item['profile']!r}")
            elif "profile" in item and K.PHYSICAL_SURFACES_EXT not in self.doc.get("extensionsRequired", []):
                self.r.error("PHYSICAL_SURFACE_REQUIRED", p + ".profile",
                             f"'{K.PHYSICAL_SURFACES_EXT}' must be listed in extensionsRequired")
            semantic_fields = {"type", "subtype", "tags", "description"} & item.keys()
            if semantic_fields:
                used = self.doc.get("extensionsUsed", [])
                required = self.doc.get("extensionsRequired", [])
                if K.PHYSICAL_SURFACE_TYPES_EXT not in used:
                    self.r.error("PHYSICAL_SURFACE_TYPES_USED", p,
                                 f"'{K.PHYSICAL_SURFACE_TYPES_EXT}' must be listed in extensionsUsed")
                if K.PHYSICAL_SURFACE_TYPES_EXT not in required:
                    self.r.error("PHYSICAL_SURFACE_TYPES_REQUIRED", p,
                                 f"'{K.PHYSICAL_SURFACE_TYPES_EXT}' must be listed in extensionsRequired")
                physical_type = item.get("type")
                type_path = p + ".type"
                if not isinstance(physical_type, str) or not physical_type:
                    self.r.error("PHYSICAL_SURFACE_TYPE_ID", type_path, "must be a nonempty string")
                elif not PROFILE_ID_RE.match(physical_type) or _utf8_size(physical_type) is None \
                        or _utf8_size(physical_type) > 160:
                    self.r.error("PHYSICAL_SURFACE_TYPE_ID", type_path,
                                 "must be a versioned identifier no longer than 160 UTF-8 bytes")
                elif physical_type not in K.PHYSICAL_SURFACE_TYPES:
                    if not CUSTOM_PHYSICAL_ID_RE.match(physical_type):
                        self.r.error("PHYSICAL_SURFACE_TYPE_ID", type_path,
                                     "unregistered IDs must use org.<reverse-domain>.<name>.vN")
                    else:
                        self.r.warning("PHYSICAL_SURFACE_TYPE_UNKNOWN", type_path,
                                       f"unknown type {physical_type!r}; readers use "
                                       f"{K.PHYSICAL_SURFACE_REGISTRY['unknownType']!r} as fallback")
                if "subtype" in item:
                    subtype = item["subtype"]
                    subtype_path = p + ".subtype"
                    if not isinstance(subtype, str) or not PROFILE_ID_RE.match(subtype) \
                            or _utf8_size(subtype) is None or _utf8_size(subtype) > 160:
                        self.r.error("PHYSICAL_SURFACE_SUBTYPE_ID", subtype_path,
                                     "must be a versioned identifier no longer than 160 UTF-8 bytes")
                    elif isinstance(physical_type, str) and physical_type in K.PHYSICAL_SURFACE_TYPES:
                        if subtype not in K.PHYSICAL_SURFACE_TYPES[physical_type]["subtypes"]:
                            if not CUSTOM_PHYSICAL_ID_RE.match(subtype):
                                self.r.error("PHYSICAL_SURFACE_SUBTYPE_ID", subtype_path,
                                             "unregistered IDs must use org.<reverse-domain>.<name>.vN")
                            else:
                                self.r.warning("PHYSICAL_SURFACE_SUBTYPE_UNKNOWN", subtype_path,
                                               "subtype is not registered for this type; readers treat it as unspecified")
                    elif not CUSTOM_PHYSICAL_ID_RE.match(subtype):
                        self.r.error("PHYSICAL_SURFACE_SUBTYPE_ID", subtype_path,
                                     "unregistered IDs must use org.<reverse-domain>.<name>.vN")
                if "tags" in item:
                    tags = item["tags"]
                    tags_path = p + ".tags"
                    if not isinstance(tags, list) or len(tags) > 32:
                        self.r.error("PHYSICAL_SURFACE_TAGS", tags_path,
                                     "must be an array with no more than 32 entries")
                    else:
                        seen_tags = set()
                        for tag_index, tag in enumerate(tags):
                            tag_path = f"{tags_path}[{tag_index}]"
                            if not isinstance(tag, str) or not PROFILE_ID_RE.match(tag) \
                                    or _utf8_size(tag) is None or _utf8_size(tag) > 160:
                                self.r.error("PHYSICAL_SURFACE_TAG_ID", tag_path,
                                             "must be a versioned identifier no longer than 160 UTF-8 bytes")
                            elif tag in seen_tags:
                                self.r.error("PHYSICAL_SURFACE_TAG_DUPLICATE", tag_path,
                                             "duplicate semantic tag")
                            else:
                                seen_tags.add(tag)
                                if tag not in K.PHYSICAL_SURFACE_TAGS and not CUSTOM_PHYSICAL_ID_RE.match(tag):
                                    self.r.error("PHYSICAL_SURFACE_TAG_ID", tag_path,
                                                 "unregistered IDs must use org.<reverse-domain>.<name>.vN")
                if "description" in item:
                    description = item["description"]
                    if not isinstance(description, str) or _utf8_size(description) is None \
                            or _utf8_size(description) > 512:
                        self.r.error("PHYSICAL_SURFACE_DESCRIPTION", p + ".description",
                                     "must be a string no longer than 512 UTF-8 bytes")
        colliders = self.array("colliders")
        for i, collider in enumerate(colliders):
            if isinstance(collider, dict) and "physicalMaterial" in collider:
                ref = collider["physicalMaterial"]
                if not isinstance(ref, str) or ref not in materials:
                    self.r.error("PHYSICAL_MATERIAL_REFERENCE", f"colliders[{i}].physicalMaterial",
                                 "must reference a physicalMaterials id")
        seen = set()
        for i, item in enumerate(self.array("hitboxes")):
            p = f"hitboxes[{i}]"
            if not self.keys(item, p, ("id", "collider"), ("boneNode", "role")):
                continue
            ident = item["id"]
            if not _nonblank(ident):
                self.r.error("HITBOX_ID", p + ".id", "must be a nonempty string")
            elif ident in seen:
                self.r.error("HITBOX_ID_DUPLICATE", p, f"duplicate id {ident!r}")
            else:
                seen.add(ident)
            valid_collider = self.index(item["collider"], len(colliders), p + ".collider", "colliders")
            if "role" in item and not _nonblank(item["role"]):
                self.r.error("HITBOX_ROLE", p + ".role", "must be a nonempty string")
            if "boneNode" in item and self.index(item["boneNode"], len(self.nodes), p + ".boneNode", "nodes"):
                collider = colliders[item["collider"]] if valid_collider else None
                node = collider.get("node") if isinstance(collider, dict) else None
                if _is_int(node) and node < len(self.nodes):
                    if item["boneNode"] != node and not self.is_ancestor(item["boneNode"], node):
                        self.r.error("HITBOX_ANCESTRY", p + ".boneNode",
                                     "must be the collider's node or an ancestor")

    def check_physical_surfaces(self):
        used = self.doc.get("extensionsUsed", [])
        if K.PHYSICAL_SURFACES_EXT not in used:
            return
        physical_ids = {item.get("id") for item in self.array("physicalMaterials")
                        if isinstance(item, dict) and isinstance(item.get("id"), str)}
        for mi, mesh in enumerate(self.meshes):
            if not isinstance(mesh, dict):
                continue
            for pi, prim in enumerate(mesh.get("primitives", []) if isinstance(mesh.get("primitives"), list) else []):
                if not isinstance(prim, dict):
                    continue
                ext = (prim.get("extensions") or {}).get(K.PHYSICAL_SURFACES_EXT)
                if ext is None:
                    continue
                path = f"meshes[{mi}].primitives[{pi}].extensions.{K.PHYSICAL_SURFACES_EXT}"
                if not isinstance(ext, dict) or set(ext) != {"faceMaterials"}:
                    self.r.error("PHYSICAL_FACE_SCHEMA", path, "must contain only a faceMaterials array")
                    continue
                if K.PHYSICAL_SURFACES_EXT not in self.doc.get("extensionsRequired", []):
                    self.r.error("PHYSICAL_SURFACE_REQUIRED", path,
                                 f"'{K.PHYSICAL_SURFACES_EXT}' must be listed in extensionsRequired")
                face_ids = ext["faceMaterials"]
                indices = prim.get("indices")
                if not isinstance(face_ids, list) or not _is_int(indices) or indices >= len(self.doc.get("accessors", [])):
                    self.r.error("PHYSICAL_FACE_SCHEMA", path + ".faceMaterials",
                                 "must be an array and the primitive must have a valid indices accessor")
                    continue
                index_count = self.doc["accessors"][indices].get("count")
                if not _is_int(index_count) or len(face_ids) != index_count // 3 or index_count % 3:
                    self.r.error("PHYSICAL_FACE_COUNT", path + ".faceMaterials",
                                 "must contain exactly one physical material id per triangle")
                    continue
                for fi, ident in enumerate(face_ids):
                    if not isinstance(ident, str) or ident not in physical_ids:
                        self.r.error("PHYSICAL_FACE_REFERENCE", f"{path}.faceMaterials[{fi}]",
                                     "must reference an existing physicalMaterials id")

    def check_interactive_surfaces(self):
        used = self.doc.get("extensionsUsed", [])
        ext = self.doc.get("extensions")
        ext = ext.get(K.INTERACTIVE_SURFACES_EXT) if isinstance(ext, dict) else None
        path = f"extensions.{K.INTERACTIVE_SURFACES_EXT}"
        bound = {}
        ids = set()
        if ext is None:
            if isinstance(used, list) and K.INTERACTIVE_SURFACES_EXT in used:
                self.r.error("INTERACTIVE_EXTENSION_MISSING", path, "declared extension data is missing")
        elif self.keys(ext, path, ("version", "surfaces")):
            if ext["version"] != K.INTERACTIVE_SURFACES_VERSION:
                self.r.error("INTERACTIVE_EXTENSION_VERSION", path + ".version",
                             f"must be exactly {K.INTERACTIVE_SURFACES_VERSION!r}")
            surfaces = ext["surfaces"]
            if not isinstance(surfaces, list) or not surfaces:
                self.r.error("INTERACTIVE_SURFACES", path + ".surfaces", "must be a non-empty array")
                surfaces = []
            for si, surface in enumerate(surfaces):
                sp = f"{path}.surfaces[{si}]"
                if not self.keys(surface, sp, ("surfaceId", "bindings"), ("aspectRatio",)):
                    continue
                ident = surface["surfaceId"]
                if not isinstance(ident, str) or not PARAM_NAME_RE.fullmatch(ident):
                    self.r.error("INTERACTIVE_SURFACE_ID", sp + ".surfaceId",
                                 "must match [a-z][a-z0-9_]* and contain at most 64 ASCII characters")
                elif ident in ids:
                    self.r.error("INTERACTIVE_SURFACE_ID_DUPLICATE", sp + ".surfaceId",
                                 f"duplicate surfaceId {ident!r}")
                else:
                    ids.add(ident)
                if "aspectRatio" in surface and not (
                        _is_num(surface["aspectRatio"]) and 0 < surface["aspectRatio"] <= 1000
                        and _f32(surface["aspectRatio"]) > 0):
                    self.r.error("INTERACTIVE_ASPECT_RATIO", sp + ".aspectRatio",
                                 "must be in (0,1000] and remain positive when rounded to binary32")
                bindings = surface["bindings"]
                if not isinstance(bindings, list) or not bindings:
                    self.r.error("INTERACTIVE_BINDINGS", sp + ".bindings", "must be a non-empty array")
                    continue
                for bi, binding in enumerate(bindings):
                    bp = f"{sp}.bindings[{bi}]"
                    if not self.keys(binding, bp, ("node", "primitive", "texCoord")):
                        continue
                    texcoord = binding["texCoord"]
                    if type(texcoord) is not int or texcoord not in (0, 1):
                        self.r.error("INTERACTIVE_TEXCOORD", bp + ".texCoord", "must be 0 or 1")
                    ni, pi = binding["node"], binding["primitive"]
                    if not self.index(ni, len(self.nodes), bp + ".node", "nodes"):
                        continue
                    node = self.nodes[ni]
                    if not isinstance(node, dict) or not self.index(
                            node.get("mesh"), len(self.meshes), bp + ".node", "meshes on the referenced node"):
                        continue
                    mesh = self.meshes[node["mesh"]]
                    prims = mesh.get("primitives") if isinstance(mesh, dict) else None
                    if not isinstance(prims, list) or not self.index(pi, len(prims), bp + ".primitive",
                                                                     "mesh primitives"):
                        continue
                    prim = prims[pi]
                    if not isinstance(prim, dict):
                        self.r.error("INTERACTIVE_PRIMITIVE", bp + ".primitive", "must refer to a primitive object")
                        continue
                    pair = (ni, pi)
                    if pair in bound:
                        self.r.error("INTERACTIVE_BINDING_DUPLICATE", bp,
                                     f"node {ni}, primitive {pi} is already bound to {bound[pair]!r}")
                    else:
                        bound[pair] = ident
                    mi = prim.get("material")
                    if not _is_int(mi) or mi >= len(self.materials) or (
                            material_shader(self.materials[mi]) != K.SHADER_INTERACTIVE):
                        self.r.error("INTERACTIVE_MATERIAL", bp,
                                     "primitive must use adm.surface.interactive@1.0.0")
                    if type(texcoord) is int and texcoord in (0, 1):
                        attr = f"TEXCOORD_{texcoord}"
                        attrs = prim.get("attributes")
                        if not isinstance(attrs, dict) or attr not in attrs:
                            self.r.error("INTERACTIVE_UV_MISSING", bp + ".texCoord",
                                         f"primitive must provide {attr}")
                        else:
                            self.use_acc(attrs[attr], bp + ".texCoord", ("F32",), ("VEC2",), False)

        for ni, node in enumerate(self.nodes):
            if not isinstance(node, dict):
                continue
            mi = node.get("mesh")
            if not _is_int(mi) or mi >= len(self.meshes) or not isinstance(self.meshes[mi], dict):
                continue
            prims = self.meshes[mi].get("primitives")
            if not isinstance(prims, list):
                continue
            for pi, prim in enumerate(prims):
                if not isinstance(prim, dict):
                    continue
                mat = prim.get("material")
                if _is_int(mat) and mat < len(self.materials) and (
                        material_shader(self.materials[mat]) == K.SHADER_INTERACTIVE) and (ni, pi) not in bound:
                    self.r.error("INTERACTIVE_BINDING_MISSING", f"nodes[{ni}].mesh",
                                 f"interactive primitive {pi} has no surface binding")

    def check_lods(self):
        owner = {}
        for gi, g in enumerate(self.array("lodGroups")):
            p = f"lodGroups[{gi}]"
            if not self.keys(g, p, ("levels",), ("name",)):
                continue
            levels = g["levels"]
            if not isinstance(levels, list) or len(levels) < 2:
                self.r.error("LOD_LEVELS", p + ".levels", "at least two levels are required")
                continue
            nodes = []
            prev = None
            for li, lv in enumerate(levels):
                lp = f"{p}.levels[{li}]"
                if not self.keys(lv, lp, ("node", "minDistance")):
                    continue
                if self.index(lv["node"], len(self.nodes), lp + ".node", "nodes"):
                    nodes.append(lv["node"])
                d = lv["minDistance"]
                if not (_is_num(d) and d >= 0):
                    self.r.error("LOD_DISTANCE", lp + ".minDistance", "must be finite >= 0")
                    continue
                if li == 0 and d != 0:
                    self.r.error("LOD_FIRST_DISTANCE", lp + ".minDistance", "level 0 minDistance must be 0")
                if prev is not None and not d > prev:
                    self.r.error("LOD_ORDER", lp + ".minDistance", "minDistance must be strictly increasing")
                prev = d
            if len(set(nodes)) != len(nodes):
                self.r.error("LOD_DUPLICATE_NODE", p, "level nodes must be distinct")
            for a in nodes:
                for b in nodes:
                    if a != b and self.is_ancestor(a, b):
                        self.r.error("LOD_NESTED", p, f"level node {a} is an ancestor of level node {b}")
            for a in nodes:
                stack = [a]
                while stack:
                    x = stack.pop()
                    if x in owner and owner[x] != gi:
                        self.r.error("LOD_OVERLAP", p, f"node {x} also belongs to lodGroups[{owner[x]}]")
                        break
                    owner[x] = gi
                    node = self.nodes[x]
                    stack.extend(c for c in (node.get("children", []) if isinstance(node, dict) else [])
                                 if _is_int(c) and c < len(self.nodes) and self.parent[c] == x)

    def check_attachments(self):
        names = set()
        for ai, a in enumerate(self.array("attachments")):
            p = f"attachments[{ai}]"
            if not self.keys(a, p, ("name", "node")):
                continue
            if not _nonblank(a["name"]):
                self.r.error("ATTACHMENT_NAME", p + ".name", "must be a nonempty string")
            elif a["name"] in names:
                self.r.error("ATTACHMENT_DUPLICATE", p + ".name", f"duplicate attachment {a['name']!r}")
            names.add(a["name"])
            self.index(a["node"], len(self.nodes), p + ".node", "nodes")

    def check_humanoid_sockets(self):
        used = self.doc.get("extensionsUsed", [])
        required = self.doc.get("extensionsRequired", [])
        ext_root = self.doc.get("extensions", {})
        ext = ext_root.get(K.HUMANOID_SOCKETS_EXT) if isinstance(ext_root, dict) else None
        attachments = [a for a in self.array("attachments") if isinstance(a, dict)]
        standard = {name: (role, tuple(fallback)) for name, role, fallback in SP.HUMANOID_SOCKET_TEMPLATES}
        bound = {a.get("name"): a for a in attachments if a.get("name") in standard}
        path = f"extensions.{K.HUMANOID_SOCKETS_EXT}"

        if bound and ext is None:
            self.r.error("HUMANOID_SOCKET_EXTENSION", "attachments",
                         f"standard humanoid sockets require {K.HUMANOID_SOCKETS_EXT}")
            return
        if ext is None:
            if ((isinstance(used, list) and K.HUMANOID_SOCKETS_EXT in used)
                    or (isinstance(required, list) and K.HUMANOID_SOCKETS_EXT in required)):
                self.r.error("HUMANOID_SOCKET_EMPTY", path,
                             "declared capability requires its version marker and at least one registered socket")
            return
        if not isinstance(used, list) or K.HUMANOID_SOCKETS_EXT not in used:
            self.r.error("HUMANOID_SOCKET_EXTENSION", path,
                         f"{K.HUMANOID_SOCKETS_EXT} must be listed in extensionsUsed")
        if not isinstance(required, list) or K.HUMANOID_SOCKETS_EXT not in required:
            self.r.error("HUMANOID_SOCKET_REQUIRED", path,
                         f"{K.HUMANOID_SOCKETS_EXT} must be listed in extensionsRequired")
        if not isinstance(ext, dict) or set(ext) != {"version"}:
            self.r.error("HUMANOID_SOCKET_SCHEMA", path, "must contain only the required version field")
        elif ext.get("version") != K.HUMANOID_SOCKETS_VERSION:
            self.r.error("HUMANOID_SOCKET_VERSION", path + ".version",
                         f"must be {K.HUMANOID_SOCKETS_VERSION!r}")
        if not bound:
            self.r.error("HUMANOID_SOCKET_EMPTY", path,
                         "requires at least one attachment using a registered humanoid socket name")

        humanoid_roles = {}
        for i, prof in enumerate(self.array("skeletonProfiles")):
            if isinstance(prof, dict) and prof.get("id") == SP.HUMANOID:
                roles = prof.get("roles")
                if isinstance(roles, dict):
                    humanoid_roles = roles
                    break
        if not humanoid_roles:
            self.r.error("HUMANOID_SOCKET_PROFILE", path,
                         f"standard sockets require a {SP.HUMANOID!r} skeleton profile")
            return

        for name, attachment in bound.items():
            role, fallback = standard[name]
            accepted = (role,) + fallback
            expected_role = next((candidate for candidate in accepted if candidate in humanoid_roles), None)
            node = attachment.get("node")
            apath = f"attachments.{name}"
            if not _is_int(node) or node >= len(self.nodes):
                continue
            ancestors = {node}
            ancestor = self.parent[node]
            while ancestor is not None:
                ancestors.add(ancestor)
                ancestor = self.parent[ancestor]
            if expected_role is None or humanoid_roles[expected_role] not in ancestors:
                self.r.error("HUMANOID_SOCKET_PARENT", apath,
                             f"must be attached to the first mapped role in {accepted!r} ({expected_role!r}) "
                             "or one of its descendants")
            frame = self.world[node] if node < len(self.world) else None
            if frame is not None:
                expected_axes = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))
                if any(vlen(vsub(mat_col3(frame, axis), expected_axes[axis])) > 1e-4 for axis in range(3)):
                    self.r.error("HUMANOID_SOCKET_FRAME", apath,
                                 "socket model-space frame must have unit scale and +X right, +Y up, -Z forward")


# ------------------------------------------------------------------------------------------------
def _canonical_json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


class AnimValidator(_Base):
    def run(self):
        d = self.doc
        for k in K.ANIM_REQUIRED_TOP:
            if k not in d:
                self.r.error("MISSING_FIELD", "$", f"required top-level member '{k}' missing")
        allowed = set(K.ANIM_REQUIRED_TOP) | set(K.ANIM_OPTIONAL_TOP)
        for k in d:
            if k not in allowed:
                self.r.error("UNKNOWN_FIELD", "$", f"top-level member '{k}' is not permitted")
        self.check_asset()
        self.check_extensions_top()
        self.check_buffers()
        self.check_library()
        self.check_clips()
        self.check_animation_timing()

    def check_text(self, obj, key, path, maxlen):
        v = obj.get(key)
        if not _nonblank(v):
            self.r.error("TEXT_BLANK", f"{path}.{key}", "must contain non-whitespace text")
        elif len(v) > maxlen:
            self.r.error("TEXT_LENGTH", f"{path}.{key}", f"longer than {maxlen} code points")

    def check_tags(self, tags, path):
        if not isinstance(tags, list) or not all(isinstance(t, str) and SEGMENT_RE.match(t) for t in tags):
            self.r.error("TAGS", path, "tags must be lowercase segments [a-z][a-z0-9_]*")
            return
        if len(set(tags)) != len(tags):
            self.r.error("TAGS_DUPLICATE", path, "tags must be unique")
        if tags != sorted(tags):
            self.r.warning("TAGS_UNSORTED", path, "tags should be sorted lexically")

    def check_library(self):
        lib = self.doc.get("library")
        self.lib = lib if isinstance(lib, dict) else {}
        if not self.keys(lib, "library", ("id", "title", "description", "language", "targetProfile", "binding"),
                         ("rigId", "tags", "author", "license", "revision", "namespace", "motionScale",
                          "sourceHeight", "rootMotionSource")):
            return
        if not isinstance(lib["id"], str) or not LIBRARY_ID_RE.match(lib["id"]):
            self.r.error("LIBRARY_ID", "library.id", f"invalid library id {lib['id']!r}")
        elif "@" not in lib["id"]:
            self.r.warning("LIBRARY_ID_SEGMENTS", "library.id", "library ids should have at least two segments")
        self.check_text(lib, "title", "library", 256)
        self.check_text(lib, "description", "library", 2048)
        if not isinstance(lib["language"], str) or not BCP47_RE.match(lib["language"]):
            self.r.error("LANGUAGE", "library.language", f"invalid BCP-47 tag {lib['language']!r}")
        tp = lib["targetProfile"]
        mechanical_profiles = ("vehicle.car.v1", "weapon.firearm.v1")
        if not isinstance(tp, str) or not (tp in K.BUILTIN_SKELETON_PROFILES
                                           or tp in mechanical_profiles or tp == K.MODEL_ANY_PROFILE
                                           or SP.is_custom_id(tp)):
            self.r.error("PROFILE_ID", "library.targetProfile", f"invalid profile id {tp!r}")
        if tp == K.MODEL_ANY_PROFILE and lib["binding"] != "SEMANTIC":
            self.r.error("LIBRARY_MODEL_ANY_BINDING", "library.binding", "model.any.v1 requires SEMANTIC binding")
        if (lib["binding"] == "SEMANTIC" and isinstance(tp, str)
                and tp != K.MODEL_ANY_PROFILE and tp not in mechanical_profiles):
            st = SP.status(tp)
            if st == SP.EXACT_ONLY:
                self.r.error("LIBRARY_PROFILE_EXACT_ONLY", "library.targetProfile", f"{tp} supports only EXACT binding")
            elif st == SP.PROVISIONAL:
                self.r.error("PROFILE_NOT_IN_ADM_1_0", "library.targetProfile",
                             f"'{tp}' is a non-normative proposal, not an ADM 1.0 skeleton profile")
            elif st is None:
                self.r.error("LIBRARY_PROFILE_EXACT_ONLY", "library.targetProfile",
                             f"'{tp}' is not registered and therefore supports EXACT binding only")
        if lib["binding"] not in K.BINDINGS:
            self.r.error("LIBRARY_BINDING", "library.binding", f"invalid binding {lib['binding']!r}")
        elif lib["binding"] == "EXACT":
            if not isinstance(lib.get("rigId"), str) or not RIG_ID_RE.match(lib["rigId"]):
                self.r.error("RIG_ID_FORMAT", "library.rigId", "EXACT binding requires a 64-hex rigId")
        elif "rigId" in lib:
            self.r.error("LIBRARY_RIG_ID", "library.rigId", "SEMANTIC binding must not include rigId")
        if "tags" in lib:
            self.check_tags(lib["tags"], "library.tags")
        for k in ("author", "license"):
            if k in lib and not _is_str(lib[k]):
                self.r.error("TYPE_STRING", f"library.{k}", "must be a string")
        if "revision" in lib and not (isinstance(lib["revision"], str) and SEMVER_RE.match(lib["revision"])):
            self.r.error("LIBRARY_REVISION", "library.revision", "must be a SemVer 2.0.0 string")
        if "namespace" in lib and not (isinstance(lib["namespace"], str) and NAMESPACE_RE.match(lib["namespace"])):
            self.r.error("LIBRARY_NAMESPACE", "library.namespace", "must be a reverse-DNS name")
        if "motionScale" in lib:
            if lib["motionScale"] != "SOURCE_HEIGHT":
                self.r.error("LIBRARY_MOTION_SCALE", "library.motionScale", "only SOURCE_HEIGHT is defined")
            if not (_is_num(lib.get("sourceHeight")) and lib["sourceHeight"] > 0):
                self.r.error("LIBRARY_SOURCE_HEIGHT", "library.sourceHeight", "must be a finite number > 0")
        elif "sourceHeight" in lib:
            self.r.error("LIBRARY_SOURCE_HEIGHT", "library.sourceHeight", "requires motionScale SOURCE_HEIGHT")
        if "rootMotionSource" in lib:
            if lib["rootMotionSource"] != "hips":
                self.r.error("LIBRARY_ROOT_SOURCE", "library.rootMotionSource", "only \"hips\" is defined")
            if lib.get("targetProfile") != SP.HUMANOID or lib.get("binding") != "SEMANTIC":
                self.r.error("LIBRARY_ROOT_SOURCE", "library.rootMotionSource",
                             "v1 root-motion source hips requires SEMANTIC humanoid.vrm1")

    def semantic_roles(self):
        tp = self.lib.get("targetProfile")
        if tp == K.MODEL_ANY_PROFILE:
            return set()
        if SP.status(tp) == SP.NORMATIVE:
            return SP.semantic_role_names(tp)
        return None  # unknown registry contents

    def check_clips(self):
        clips = self.doc.get("clips")
        if not isinstance(clips, list):
            self.r.error("TYPE_ARRAY", "clips", "must be an array")
            return
        binding = self.lib.get("binding")
        roles = self.semantic_roles()
        ids = set()
        for ci, clip in enumerate(clips):
            p = f"clips[{ci}]"
            if not self.keys(clip, p, ("id", "title", "description", "language", "duration", "loop", "rootMotion",
                                       "channels", "samplers"), ("tags", "events")):
                continue
            if not isinstance(clip["id"], str) or not SEGMENT_RE.match(clip["id"]):
                self.r.error("CLIP_ID", p + ".id", f"invalid clip id {clip['id']!r}")
            elif clip["id"] in ids:
                self.r.error("CLIP_ID_DUPLICATE", p + ".id", f"duplicate clip id {clip['id']!r}")
            ids.add(clip["id"])
            self.check_text(clip, "title", p, 256)
            self.check_text(clip, "description", p, 2048)
            if not isinstance(clip["language"], str) or not BCP47_RE.match(clip["language"]):
                self.r.error("LANGUAGE", p + ".language", f"invalid BCP-47 tag {clip['language']!r}")
            if "tags" in clip:
                self.check_tags(clip["tags"], p + ".tags")
            dur = clip["duration"]
            if not (_is_num(dur) and dur >= 0):
                self.r.error("CLIP_DURATION", p + ".duration", "must be finite >= 0")
                dur = None
            if clip["loop"] not in K.LOOP_MODES:
                self.r.error("CLIP_LOOP", p + ".loop", f"invalid loop {clip['loop']!r}")
            if clip["rootMotion"] not in K.ROOT_MOTION_MODES:
                self.r.error("CLIP_ROOT_MOTION", p + ".rootMotion", f"invalid rootMotion {clip['rootMotion']!r}")
            sampler_kind = self.check_samplers(clip["samplers"], p, dur)
            self.check_channels(clip, p, binding, roles, sampler_kind)
            self.check_events(clip.get("events", []), p, dur)

    def check_animation_timing(self):
        clips = self.doc.get("clips")
        if not isinstance(clips, list):
            return
        extensions = self.doc.get("extensions")
        timing = extensions.get(K.ANIMATION_TIMING_EXT) if isinstance(extensions, dict) else None
        required_extensions = self.doc.get("extensionsRequired", [])
        required = isinstance(required_extensions, list) and K.ANIMATION_TIMING_EXT in required_extensions
        if timing is None:
            if required:
                self.r.error("ANIMATION_TIMING_REQUIRED", "extensions",
                             f"required extension '{K.ANIMATION_TIMING_EXT}' data is missing")
            for ci, clip in enumerate(clips):
                clip_extensions = clip.get("extensions") if isinstance(clip, dict) else None
                if isinstance(clip_extensions, dict) and K.ANIMATION_TIMING_EXT in clip_extensions:
                    self.r.error("ANIMATION_TIMING_LIBRARY_DATA", f"clips[{ci}].extensions",
                                 "clip frame range requires top-level source frame-rate metadata")
            return
        path = f"extensions.{K.ANIMATION_TIMING_EXT}"
        if not self.keys(timing, path, ("version", "fps", "fpsBase")):
            return
        if set(timing) != {"version", "fps", "fpsBase"}:
            self.r.error("ANIMATION_TIMING_FIELDS", path,
                         "must contain exactly version, fps and fpsBase")
        if timing["version"] != K.ANIMATION_TIMING_VERSION:
            self.r.error("ANIMATION_TIMING_VERSION", path + ".version",
                         f"must be {K.ANIMATION_TIMING_VERSION!r}")
        fps_valid = _is_int(timing["fps"]) and timing["fps"] > 0
        fps_base_valid = _is_num(timing["fpsBase"]) and timing["fpsBase"] > 0
        if not fps_valid:
            self.r.error("ANIMATION_TIMING_FPS", path + ".fps", "must be a positive integer")
        if not fps_base_valid:
            self.r.error("ANIMATION_TIMING_FPS_BASE", path + ".fpsBase", "must be finite and greater than zero")
        if not fps_valid or not fps_base_valid:
            return
        project_rate = timing["fps"] / timing["fpsBase"]
        if not math.isfinite(project_rate) or project_rate <= 0.0:
            self.r.error("ANIMATION_TIMING_RATE", path,
                         "effective project frame rate must be finite and greater than zero")
        required_clip_fields = ("frameStart", "frameEnd", "fps", "fpsBase")
        for ci, clip in enumerate(clips):
            if not isinstance(clip, dict):
                continue
            clip_path = f"clips[{ci}].extensions.{K.ANIMATION_TIMING_EXT}"
            clip_extensions = clip.get("extensions")
            clip_timing = clip_extensions.get(K.ANIMATION_TIMING_EXT) \
                if isinstance(clip_extensions, dict) else None
            if clip_timing is None:
                self.r.error("ANIMATION_TIMING_CLIP_DATA", clip_path,
                             "source frame range is required when the library declares source frame rate")
                continue
            if not self.keys(clip_timing, clip_path, required_clip_fields):
                continue
            if set(clip_timing) != set(required_clip_fields):
                self.r.error("ANIMATION_TIMING_FIELDS", clip_path,
                             "must contain exactly frameStart, frameEnd, fps and fpsBase")
            frame_start, frame_end = clip_timing["frameStart"], clip_timing["frameEnd"]
            if not _is_num(frame_start):
                self.r.error("ANIMATION_TIMING_FRAME_START", clip_path + ".frameStart",
                             "must be a finite number")
            if not _is_num(frame_end):
                self.r.error("ANIMATION_TIMING_FRAME_END", clip_path + ".frameEnd",
                             "must be a finite number")
            if not (_is_num(frame_start) and _is_num(frame_end)):
                continue
            clip_fps_valid = _is_int(clip_timing["fps"]) and clip_timing["fps"] > 0
            clip_fps_base_valid = _is_num(clip_timing["fpsBase"]) and clip_timing["fpsBase"] > 0
            if not clip_fps_valid:
                self.r.error("ANIMATION_TIMING_FPS", clip_path + ".fps",
                             "must be a positive integer")
            if not clip_fps_base_valid:
                self.r.error("ANIMATION_TIMING_FPS_BASE", clip_path + ".fpsBase",
                             "must be finite and greater than zero")
            if clip_fps_valid and clip_fps_base_valid:
                clip_rate = clip_timing["fps"] / clip_timing["fpsBase"]
                if not math.isfinite(clip_rate) or clip_rate <= 0.0:
                    self.r.error("ANIMATION_TIMING_RATE", clip_path,
                                 "effective clip frame rate must be finite and greater than zero")
            if frame_end < frame_start:
                self.r.error("ANIMATION_TIMING_FRAME_RANGE", clip_path,
                             "frameEnd must be greater than or equal to frameStart")
                continue
            duration = clip.get("duration")
            if _is_num(duration) and clip_fps_valid and clip_fps_base_valid:
                expected_duration = ((frame_end - frame_start) * clip_timing["fpsBase"]
                                     / clip_timing["fps"])
                if not math.isfinite(expected_duration):
                    self.r.error("ANIMATION_TIMING_DURATION", clip_path,
                                 "frame range and clip frame rate produce a non-finite duration")
                    continue
                tolerance = max(1e-6, abs(expected_duration) * 2e-6)
                if abs(expected_duration - duration) > tolerance:
                    self.r.error("ANIMATION_TIMING_DURATION", clip_path,
                                 "frame range and clip frame rate do not match clip duration")

    def check_samplers(self, samplers, p, dur):
        kinds = {}
        if not isinstance(samplers, list):
            self.r.error("TYPE_ARRAY", p + ".samplers", "must be an array")
            return kinds
        for si, s in enumerate(samplers):
            sp = f"{p}.samplers[{si}]"
            if not self.keys(s, sp, ("input", "output", "interpolation")):
                continue
            interp = s["interpolation"]
            if interp not in K.INTERPOLATIONS:
                self.r.error("SAMPLER_INTERPOLATION", sp, f"invalid interpolation {interp!r}")
                continue
            if not self.use_acc(s["input"], sp + ".input", ("F32",), ("SCALAR",), False, 1):
                continue
            times = [float(t[0]) for t in self.acc(s["input"])]
            if any(t < 0 for t in times):
                self.r.error("SAMPLER_TIME_NEGATIVE", sp + ".input", "times must be >= 0")
            if any(b <= a for a, b in zip(times, times[1:])):
                self.r.error("SAMPLER_TIME_ORDER", sp + ".input", "times must be strictly increasing")
            if dur is not None and times and times[-1] > _f32(dur):
                self.r.error("SAMPLER_TIME_RANGE", sp + ".input", f"last key {times[-1]} > duration {dur}")
            if not self.use_acc(s["output"], sp + ".output", ("F32",), ("SCALAR", "VEC2", "VEC3", "VEC4"), False, 1):
                continue
            out = self.doc["accessors"][s["output"]]
            want = len(times) * (3 if interp == "CUBICSPLINE" else 1)
            if out["count"] != want:
                self.r.error("SAMPLER_OUTPUT_COUNT", sp + ".output", f"count {out['count']} != expected {want}")
                continue
            kinds[si] = (out["type"], interp, s["output"])
        return kinds

    def check_quaternion_sampler(self, info, sp):
        _typ, interp, acc_index = info
        vals = self.acc(acc_index)
        rng = range(1, len(vals), 3) if interp == "CUBICSPLINE" else range(len(vals))
        for k in rng:
            if abs(vlen(vals[k][:3]) ** 2 + vals[k][3] ** 2 - 1.0) > 2e-3:
                self.r.error("SAMPLER_QUAT_NORM", sp, f"rotation key {k} is not a unit quaternion")
                return

    def check_value_bounds(self, info, lo, hi, cp):
        _typ, interp, acc_index = info
        vals = self.acc(acc_index)
        rng = range(1, len(vals), 3) if interp == "CUBICSPLINE" else range(len(vals))
        for k in rng:
            for x in vals[k]:
                if (lo is not None and x < lo - 1e-6) or (hi is not None and x > hi + 1e-6):
                    self.r.warning("CHANNEL_VALUE_RANGE", cp, f"key {k} value {x} outside [{lo}, {hi}]; "
                                                              "clamped by the evaluator")
                    return

    def check_material_system_values(self, definition, info, cp):
        _typ, interpolation, acc_index = info
        values = self.acc(acc_index)
        kind = definition["type"]
        if kind == "BOOL":
            invalid = next((value[0] for value in values if value[0] not in (0.0, 1.0)), None)
            if invalid is not None:
                self.r.error("CHANNEL_DISCRETE_VALUE", cp,
                             f"Boolean STEP samples must be 0 or 1, found {invalid}")
            return
        if kind == "ENUM":
            count = len(definition["values"])
            invalid = next(
                (value[0] for value in values
                 if not float(value[0]).is_integer() or value[0] < 0 or value[0] >= count),
                None,
            )
            if invalid is not None:
                self.r.error("CHANNEL_DISCRETE_VALUE", cp,
                             f"enum STEP samples must be integer indexes in [0,{count - 1}], found {invalid}")
            return
        minimum, maximum = definition.get("minimum"), definition.get("maximum")
        key_indices = range(1, len(values), 3) if interpolation == "CUBICSPLINE" else range(len(values))
        for key in key_indices:
            for component, value in enumerate(values[key]):
                lo = minimum if isinstance(minimum, (int, float)) else (
                    minimum[component] if minimum is not None else None)
                hi = maximum if isinstance(maximum, (int, float)) else (
                    maximum[component] if maximum is not None else None)
                if (lo is not None and value < lo - 1e-6) or (hi is not None and value > hi + 1e-6):
                    self.r.warning(
                        "CHANNEL_VALUE_RANGE", cp,
                        f"key {key} component {component} value {value} outside [{lo}, {hi}]; "
                        "clamped by the evaluator")
                    return

    def check_channels(self, clip, p, binding, roles, sampler_kind):
        chans = clip["channels"]
        if not isinstance(chans, list):
            self.r.error("TYPE_ARRAY", p + ".channels", "must be an array")
            return
        seen = set()
        root_tracks = 0
        bone_tracks = 0
        nsamp = len(clip["samplers"]) if isinstance(clip["samplers"], list) else 0
        for ci, ch in enumerate(chans):
            cp = f"{p}.channels[{ci}]"
            if not self.keys(ch, cp, ("target", "path", "sampler"), ("optional",)):
                continue
            if "optional" in ch and not isinstance(ch["optional"], bool):
                self.r.error("TYPE_BOOL", cp + ".optional", "must be a boolean")
            t = ch["target"]
            if not isinstance(t, dict):
                self.r.error("TYPE_OBJECT", cp + ".target", "must be an object")
                continue
            kind = t.get("kind")
            path = ch["path"]
            model_any = self.lib.get("targetProfile") == K.MODEL_ANY_PROFILE
            want = None
            bounds = None
            if kind == "bone":
                if self.lib.get("targetProfile") in ("vehicle.car.v1", "weapon.firearm.v1"):
                    self.r.error("CHANNEL_MECHANICAL_BONE", cp + ".target",
                                 "mechanical profiles use component targets, not bone targets")
                if model_any:
                    self.r.error("CHANNEL_MODEL_ANY_BONE", cp + ".target", "model.any.v1 libraries forbid bone targets")
                key_field = "role" if binding == "SEMANTIC" else "nodeName"
                if not self.keys(t, cp + ".target", ("kind", key_field)):
                    continue
                ident = t[key_field]
                if not _nonblank(ident):
                    self.r.error("CHANNEL_TARGET", cp + ".target", f"{key_field} must be a nonempty string")
                if path not in ("translation", "rotation", "scale"):
                    self.r.error("CHANNEL_PATH", cp + ".path", f"path {path!r} invalid for bone targets")
                bone_tracks += 1
                if binding == "SEMANTIC":
                    if roles is not None and ident not in roles and ident != "root":
                        self.r.error("CHANNEL_ROLE", cp + ".target.role", f"role {ident!r} not in {self.lib.get('targetProfile')}")
                    if ident == "root" and roles is not None:
                        self.r.error("CHANNEL_ROLE", cp + ".target.role",
                                     f"profile {self.lib.get('targetProfile')} does not define role 'root'")
                    if path == "scale":
                        self.r.error("CHANNEL_SEMANTIC_SCALE", cp, "scale tracks are forbidden for SEMANTIC binding")
                    if path == "translation" and ident != "hips":
                        self.r.error("CHANNEL_SEMANTIC_TRANSLATION", cp,
                                     "SEMANTIC translation is only allowed for the registered hips role")
                    if path == "translation" and ident == "hips" and self.lib.get("rootMotionSource") == "hips":
                        root_tracks += 1
                else:
                    if path == "translation":
                        root_tracks += 1
            elif kind == "component":
                if not self.keys(t, cp + ".target", ("kind", "role")):
                    continue
                if binding != "SEMANTIC" or self.lib.get("targetProfile") not in (
                        "vehicle.car.v1", "weapon.firearm.v1"):
                    self.r.error("CHANNEL_COMPONENT_PROFILE", cp + ".target",
                                 "component targets require SEMANTIC vehicle.car.v1 or weapon.firearm.v1")
                if not _nonblank(t["role"]):
                    self.r.error("CHANNEL_TARGET", cp + ".target.role", "role must be a nonempty string")
                if path not in ("translation", "rotation"):
                    self.r.error("CHANNEL_PATH", cp + ".path",
                                 "component targets support only translation or rotation")
                ident = t["role"]
            elif kind in ("morph", "expression"):
                if not self.keys(t, cp + ".target", ("kind", "name")):
                    continue
                if not _nonblank(t["name"]):
                    self.r.error("CHANNEL_TARGET", cp + ".target.name", "must be a nonempty string")
                if path != "weight":
                    self.r.error("CHANNEL_PATH", cp + ".path", f"{kind} targets only support path 'weight'")
                ident = t["name"]
            elif kind == "pbrParameter":
                if not self.keys(t, cp + ".target", ("kind", "materialId", "parameter")):
                    continue
                if not isinstance(t["materialId"], str) or not ANIMATION_ID_RE.match(t["materialId"]):
                    self.r.error("CHANNEL_MATERIAL_ID", cp + ".target.materialId", "invalid materialId")
                spec = K.PBR_PARAMETERS.get(t["parameter"])
                if spec is None:
                    self.r.error("CHANNEL_PBR_PARAMETER", cp + ".target.parameter",
                                 f"{t['parameter']!r} is not an animatable PBR parameter")
                else:
                    want, bounds = spec[0], spec[1:]
                if path != "value":
                    self.r.error("CHANNEL_PATH", cp + ".path", "pbrParameter targets only support path 'value'")
                ident = f"{t['materialId']}:{t['parameter']}"
            elif kind == "shaderParameter":
                if not self.keys(t, cp + ".target", ("kind", "materialId", "shaderId", "shaderVersion", "parameter")):
                    continue
                if not isinstance(t["materialId"], str) or not ANIMATION_ID_RE.match(t["materialId"]):
                    self.r.error("CHANNEL_MATERIAL_ID", cp + ".target.materialId", "invalid materialId")
                sid, ver = t["shaderId"], t["shaderVersion"]
                if not isinstance(sid, str) or not SHADER_ID_RE.match(sid):
                    self.r.error("SHADER_ID", cp + ".target.shaderId", f"invalid shader id {sid!r}")
                if not is_exact_semver(ver):
                    self.r.error("SHADER_VERSION", cp + ".target.shaderVersion", f"invalid exact SemVer {ver!r}")
                if (not isinstance(t["parameter"], str)
                        or (not PARAM_NAME_RE.match(t["parameter"])
                            and t["parameter"] not in K.VERTEX_CONTROL_PARAMS)):
                    self.r.error("SHADER_PARAM_NAME", cp + ".target.parameter", "invalid parameter name")
                official = K.OFFICIAL_SHADERS.get((sid, ver)) if isinstance(sid, str) and isinstance(ver, str) else None
                vertex_control_parameter = t["parameter"] in K.VERTEX_CONTROL_PARAMS
                vertex_control_declared = K.VERTEX_CONTROL_EXT in self.doc.get("extensionsRequired", [])
                if vertex_control_parameter and not vertex_control_declared:
                    self.r.error("CHANNEL_VERTEX_CONTROL_EXTENSION", cp + ".target.parameter",
                                 f"{t['parameter']!r} requires {K.VERTEX_CONTROL_EXT} in extensionsRequired")
                if vertex_control_parameter and vertex_control_declared:
                    prm = K.VERTEX_CONTROL_PARAMS[t["parameter"]]
                    want = K.SHADER_TYPE_TO_ACCESSOR[prm["type"]]
                    bounds = (prm.get("minimum"), prm.get("maximum"))
                elif official is not None:
                    prm = {q["name"]: q for q in official}.get(t["parameter"])
                    if prm is None or not prm.get("animatable"):
                        self.r.error("CHANNEL_SHADER_PARAMETER", cp + ".target.parameter",
                                     f"{t['parameter']!r} is not an animatable parameter of {sid}@{ver}")
                    else:
                        want = K.SHADER_TYPE_TO_ACCESSOR[prm["type"]]
                        if prm["type"] == "F32":
                            bounds = (prm.get("minimum"), prm.get("maximum"))
                if path != "value":
                    self.r.error("CHANNEL_PATH", cp + ".path", "shaderParameter targets only support path 'value'")
                ident = f"{t['materialId']}:{sid}@{ver}:{t['parameter']}"
            elif kind == "materialSystemParameter":
                scope = t.get("scope")
                required = {
                    "family": ("kind", "materialId", "scope", "familyId", "familyVersion", "parameterId"),
                    "layer": ("kind", "materialId", "scope", "familyId", "familyVersion",
                              "parameterId", "layerId"),
                    "feature": ("kind", "materialId", "scope", "familyId", "familyVersion", "parameterId",
                                "featureId", "featureVersion", "instanceId"),
                }.get(scope)
                if required is None:
                    self.r.error("CHANNEL_MATERIAL_SYSTEM_SCOPE", cp + ".target.scope",
                                 "must be family, layer, or feature")
                    continue
                if not self.keys(t, cp + ".target", required):
                    continue
                if not isinstance(t["materialId"], str) or not ANIMATION_ID_RE.match(t["materialId"]):
                    self.r.error("CHANNEL_MATERIAL_ID", cp + ".target.materialId", "invalid materialId")
                if path != "value":
                    self.r.error("CHANNEL_PATH", cp + ".path",
                                 "materialSystemParameter targets only support path 'value'")
                definition = None
                discrete = False
                try:
                    definition = material_system_animation_parameter_definition(t)
                    want, discrete = material_system_animation_accessor(definition)
                except MaterialSystemError as exc:
                    self.r.error(exc.code, cp + "." + exc.path, exc.message)
                if definition is not None:
                    if K.MATERIAL_SYSTEM_EXT not in self.doc.get("extensionsUsed", []):
                        self.r.error("CHANNEL_MATERIAL_SYSTEM_EXTENSION", cp + ".target",
                                     f"{K.MATERIAL_SYSTEM_EXT} must be listed in extensionsUsed")
                    if K.MATERIAL_SYSTEM_EXT not in self.doc.get("extensionsRequired", []):
                        self.r.error("CHANNEL_MATERIAL_SYSTEM_EXTENSION", cp + ".target",
                                     f"{K.MATERIAL_SYSTEM_EXT} must be listed in extensionsRequired")
                    ident = json.dumps(t, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
                else:
                    ident = repr(t)
            else:
                self.r.error("CHANNEL_KIND", cp + ".target.kind", f"invalid target kind {kind!r}")
                continue
            key = (kind, ident if isinstance(ident, str) else repr(ident), path)
            if key in seen:
                self.r.error("CHANNEL_DUPLICATE", cp, f"target {key} repeated in clip")
            seen.add(key)
            if self.index(ch["sampler"], nsamp, cp + ".sampler", "clip samplers"):
                info = sampler_kind.get(ch["sampler"])
                out_type = info[0] if info else None
                if kind == "materialSystemParameter" and info is not None and definition is not None:
                    expected = want
                    if expected is not None and out_type is not None and out_type != expected:
                        self.r.error("CHANNEL_SAMPLER_TYPE", cp,
                                     f"material-system parameter needs {expected} output, sampler has {out_type}")
                    if info[1] not in ("STEP", "LINEAR"):
                        self.r.error("CHANNEL_MATERIAL_SYSTEM_INTERPOLATION", cp,
                                     "material-system parameters support only STEP or LINEAR interpolation")
                    if discrete and info[1] != "STEP":
                        self.r.error("CHANNEL_MATERIAL_SYSTEM_INTERPOLATION", cp,
                                     "Boolean and enum parameters require STEP interpolation")
                    if expected is not None and out_type == expected:
                        self.check_material_system_values(definition, info, cp)
                if want is None:
                    want = {"translation": "VEC3", "scale": "VEC3", "rotation": "VEC4", "weight": "SCALAR"}.get(path)
                if out_type is not None and want is not None and out_type != want:
                    self.r.error("CHANNEL_SAMPLER_TYPE", cp, f"path {path} needs {want} output, sampler has {out_type}")
                elif info is not None and kind in ("bone", "component") and path == "rotation":
                    self.check_quaternion_sampler(info, cp)
                elif info is not None and bounds is not None and out_type == want:
                    self.check_value_bounds(info, bounds[0], bounds[1], cp)
        if clip.get("rootMotion") == "EXTRACT":
            if self.lib.get("targetProfile") == K.MODEL_ANY_PROFILE:
                self.r.error("CLIP_MODEL_ANY_EXTRACT", p + ".rootMotion", "model.any.v1 forbids rootMotion EXTRACT")
            elif binding != "SEMANTIC" or self.lib.get("targetProfile") != SP.HUMANOID:
                self.r.error("CLIP_ROOT_UNSUPPORTED", p + ".rootMotion",
                             "v1 EXTRACT is supported only for SEMANTIC humanoid.vrm1")
            elif self.lib.get("rootMotionSource") != "hips" or root_tracks != 1:
                self.r.error("CLIP_ROOT_TRACK", p,
                             "EXTRACT requires exactly one hips translation track and library.rootMotionSource='hips'")

    def check_events(self, events, p, dur):
        if not isinstance(events, list):
            self.r.error("TYPE_ARRAY", p + ".events", "must be an array")
            return
        prev = None
        for ei, ev in enumerate(events):
            ep = f"{p}.events[{ei}]"
            if not self.keys(ev, ep, ("time", "name"), ("payload",)):
                continue
            if not _is_num(ev["time"]) or ev["time"] < 0 or (dur is not None and ev["time"] > dur):
                self.r.error("EVENT_TIME", ep + ".time", "must be finite within [0,duration]")
                continue
            if not isinstance(ev["name"], str) or not EVENT_NAME_RE.match(ev["name"]):
                self.r.error("EVENT_NAME", ep + ".name", f"invalid event name {ev['name']!r}")
                continue
            payload = b""
            if "payload" in ev:
                if not isinstance(ev["payload"], dict):
                    self.r.error("EVENT_PAYLOAD", ep + ".payload", "payload must be a JSON object")
                    continue
                payload = _canonical_json(ev["payload"])
                if len(payload) > 4096:
                    self.r.error("EVENT_PAYLOAD_SIZE", ep + ".payload", "payload exceeds 4096 bytes")
            key = (ev["time"], ev["name"], payload)
            if prev is not None and key < prev:
                self.r.error("EVENT_ORDER", ep, "events must be sorted by time, name, payload")
            prev = key


# ------------------------------------------------------------------------------------------------
def material_binding_issues(model_doc, anim_doc):
    """Check shader, PBR, and material-system channel targets against a model.

    Returns a list of ``(severity, code, path, message)``; non-optional unresolved targets are errors.
    """
    out = []
    mats = {}
    for m in model_doc.get("materials", []) or []:
        if isinstance(m, dict) and isinstance(m.get("animationId"), str):
            mats[m["animationId"]] = m
    registry = shader_registry(model_doc)
    for ci, clip in enumerate(anim_doc.get("clips", []) or []):
        for chi, ch in enumerate(clip.get("channels", []) or []):
            t = ch.get("target", {})
            kind = t.get("kind")
            if kind not in ("pbrParameter", "shaderParameter", "materialSystemParameter"):
                continue
            p = f"clips[{ci}].channels[{chi}]"
            sev = "warning" if ch.get("optional") else "error"
            m = mats.get(t.get("materialId"))
            if m is None:
                out.append((sev, "BIND_MATERIAL_MISSING", p, f"no material with animationId {t.get('materialId')!r}"))
                continue
            if kind == "pbrParameter":
                if t.get("parameter") == "normalScale" and "normalTexture" not in m:
                    out.append((sev, "BIND_NORMAL_SCALE", p, "normalScale requires the material to have normalTexture"))
                continue
            if kind == "materialSystemParameter":
                payload = ((m.get("extensions") or {}).get(K.MATERIAL_SYSTEM_EXT)
                           if isinstance(m.get("extensions"), dict) else None)
                if payload is None:
                    out.append((sev, "BIND_MATERIAL_SYSTEM_MISSING", p,
                                f"material has no {K.MATERIAL_SYSTEM_EXT} payload"))
                    continue
                try:
                    resolve_material_system_animation_target(payload, t)
                except (MaterialSystemError, TypeError, KeyError) as exc:
                    message = exc.message if isinstance(exc, MaterialSystemError) else str(exc)
                    out.append((sev, "BIND_MATERIAL_SYSTEM_TARGET", p, message))
                continue
            key = (t.get("shaderId"), t.get("shaderVersion"))
            if material_shader(m) != key:
                out.append((sev, "BIND_SHADER_MISMATCH", p,
                            f"material uses {'@'.join(material_shader(m))}, channel needs {key[0]}@{key[1]}"))
                continue
            if t.get("parameter") in K.VERTEX_CONTROL_PARAMS:
                vertex = (m.get("extensions") or {}).get(K.VERTEX_CONTROL_EXT)
                if (K.VERTEX_CONTROL_EXT not in model_doc.get("extensionsRequired", [])
                        or not isinstance(vertex, dict)):
                    out.append((sev, "BIND_VERTEX_CONTROL_EXTENSION", p,
                                f"the model and material must declare {K.VERTEX_CONTROL_EXT}"))
                continue
            prm = registry.get(key, {}).get(t.get("parameter"))
            if prm is None or not prm.get("animatable") or prm.get("type") not in K.SHADER_NUMERIC_DIMS:
                out.append((sev, "BIND_SHADER_PARAMETER", p,
                            f"{t.get('parameter')!r} is not an animatable numeric parameter of {key[0]}@{key[1]}"))
    return out


# ------------------------------------------------------------------------------------------------
def _validate(data, magic, cls, kind, limits):
    report = Report(kind)
    try:
        doc, bin_bytes = read_container(data, magic, limits)
    except ResourceLimitError as exc:
        report.resource_limit = True
        report.error(exc.code, "$", exc.message)
        return report
    except AdmFormatError as exc:
        report.error(exc.code, "$", exc.message)
        return report
    v = cls(report)
    v.doc, v.bin = doc, bin_bytes
    report.doc, report.bin = doc, bin_bytes
    try:
        v.run()
    except ResourceLimitError as exc:
        report.resource_limit = True
        report.error(exc.code, "$", exc.message)
    except AdmFormatError as exc:
        report.error(exc.code, "$", exc.message)
    except Exception as exc:  # defensive: malformed structures must never crash a reader
        report.error("VALIDATOR_INTERNAL", "$", f"validation aborted on malformed data: {exc!r}")
    return report


def validate_adm(data, limits=DEFAULT_LIMITS):
    return _validate(data, K.ADM_MAGIC, AdmValidator, "adm", limits)


def validate_adm_resolved(data, asset_path, limits=DEFAULT_LIMITS):
    """Validate embedded structure, then resolve external images against the ADM file directory."""
    report = validate_adm(data, limits)
    if not report.ok:
        return report
    doc = report.doc
    from .external_images import resolve_image_uri, sha256_hex

    image_dims, gpu_info = {}, {}
    image_components = dict(getattr(report, "image_components", {}))
    external_image_indices = set()
    root = Path(asset_path).absolute().parent.resolve(strict=True)
    for i, image in enumerate(doc.get("images", []) or []):
        if not isinstance(image, dict):
            continue
        image_path = f"images[{i}]"
        if "uri" in image:
            external_image_indices.add(i)
            try:
                resolved = resolve_image_uri(root, image["uri"], must_exist=True)
                size = resolved.stat().st_size
                if not resolved.is_file():
                    report.error("IMAGE_EXTERNAL_FILE_TYPE", image_path + ".uri",
                                 "external image target must be a regular file")
                    continue
                if size <= 0 or size > MAX_CHUNK:
                    report.error("IMAGE_EXTERNAL_SIZE", image_path + ".uri",
                                 f"external image size must be in [1,{MAX_CHUNK}] bytes")
                    continue
                blob = resolved.read_bytes()
            except FileNotFoundError:
                report.error("IMAGE_EXTERNAL_MISSING", image_path + ".uri",
                             f"external image '{image['uri']}' was not found under the asset root")
                continue
            except (OSError, ValueError) as exc:
                report.error("IMAGE_EXTERNAL_PATH", image_path + ".uri", str(exc))
                continue
        elif "bufferView" in image and _is_int(image["bufferView"]):
            try:
                blob = read_view(doc, report.bin, image["bufferView"])
            except (AdmFormatError, KeyError, IndexError, TypeError):
                continue
        else:
            continue
        expected = image.get("sha256")
        if "uri" in image and expected is not None and sha256_hex(blob) != expected:
            report.error("IMAGE_EXTERNAL_SHA256", image_path + ".sha256",
                         f"SHA-256 mismatch for '{image['uri']}'")
            continue
        mime = image.get("mimeType")
        try:
            if mime in K.GPU_IMAGE_MIMES:
                info = gputex.parse(blob, mime, strict=True)
                gpu_info[i] = info
                image_dims[i] = (info["width"], info["height"])
                image_components[i] = _image_component_count(mime, blob, info["kind"])
            elif mime in K.PORTABLE_IMAGE_MIMES:
                dims = gputex.portable_dims(blob, mime)
                if dims is None:
                    raise ValueError("could not read image dimensions")
                image_dims[i] = dims
                image_components[i] = _image_component_count(mime, blob)
            else:
                report.error("IMAGE_MIME", image_path + ".mimeType", f"unsupported mimeType {mime!r}")
        except (gputex.GpuTextureError, ValueError, TypeError) as exc:
            report.error("IMAGE_DECODE", image_path + ".uri",
                         f"external image does not match {mime}: {exc}")

    for i, texture in enumerate(doc.get("textures", []) or []):
        if not isinstance(texture, dict):
            continue
        primary = image_dims.get(texture.get("source"))
        fallback_source = texture.get("fallbackSource")
        fallback = image_dims.get(fallback_source)
        if "fallbackSource" in texture and primary and fallback and primary != fallback:
            report.error("IMAGE_FALLBACK_SIZE", f"textures[{i}].fallbackSource",
                         f"fallback is {fallback[0]}x{fallback[1]}, primary is {primary[0]}x{primary[1]}")
        role_extension = (texture.get("extensions") or {}).get(K.TEXTURE_ROLE_FALLBACK_EXT) \
            if isinstance(texture.get("extensions"), dict) else None
        role_entries = role_extension.get("fallbacks", []) if isinstance(role_extension, dict) else []
        for fallback_index, entry in enumerate(role_entries):
            if not isinstance(entry, dict) or entry.get("role") != "CORE_PBR_NORMAL":
                continue
            role_image_index = entry.get("source")
            role_path = (f"textures[{i}].extensions.{K.TEXTURE_ROLE_FALLBACK_EXT}."
                         f"fallbacks[{fallback_index}].source")
            primary_info = gpu_info.get(texture.get("source"))
            if primary_info is None or primary_info["kind"] != "BC5" or primary_info["srgb"]:
                report.error("TEXTURE_ROLE_FALLBACK_PRIMARY", role_path,
                             "CORE_PBR_NORMAL requires a BC5 UNORM GPU source")
            if not _is_int(role_image_index) or role_image_index >= len(doc.get("images", []) or []):
                continue
            role_image = doc["images"][role_image_index]
            if not isinstance(role_image, dict) or role_image.get("mimeType") != "image/png":
                report.error("TEXTURE_ROLE_FALLBACK_IMAGE_TYPE", role_path,
                             "CORE_PBR_NORMAL requires a lossless PNG fallback image")
                continue
            components = image_components.get(role_image_index)
            if components is not None and components < 3:
                report.error("TEXTURE_ROLE_FALLBACK_CHANNELS", role_path,
                             "CORE_PBR_NORMAL fallback must contain at least three channels")
            role_dims = image_dims.get(role_image_index)
            primary_dims = image_dims.get(texture.get("source"))
            if role_dims and primary_dims and role_dims != primary_dims:
                report.error("TEXTURE_ROLE_FALLBACK_SIZE", role_path,
                             f"fallback is {role_dims[0]}x{role_dims[1]}, primary is "
                             f"{primary_dims[0]}x{primary_dims[1]}")
    textures = doc.get("textures", []) or []
    for mi, material in enumerate(doc.get("materials", []) or []):
        vertex = (material.get("extensions") or {}).get(K.VERTEX_CONTROL_EXT) \
            if isinstance(material, dict) else None
        ref = vertex.get("tintPalette") if isinstance(vertex, dict) else None
        if not isinstance(ref, dict):
            continue
        texture_index = ref.get("index")
        if not _is_int(texture_index) or texture_index >= len(textures):
            continue
        texture = textures[texture_index]
        image_index = texture.get("fallbackSource", texture.get("source")) if isinstance(texture, dict) else None
        dims = image_dims.get(image_index)
        if dims and not 1 <= dims[1] <= K.TINT_PALETTE_MAX_HEIGHT:
            report.error("VERTEX_CONTROL_PALETTE_SIZE", f"materials[{mi}].extensions.{K.VERTEX_CONTROL_EXT}.tintPalette",
                         f"tint palette image height must be 1-{K.TINT_PALETTE_MAX_HEIGHT}, got {dims[1]}")
    for mi, material in enumerate(doc.get("materials", []) or []):
        extensions = material.get("extensions") if isinstance(material, dict) else None
        control = extensions.get(K.TERRAIN_CONTROL_MAP_EXT) if isinstance(extensions, dict) else None
        if not isinstance(control, dict) or control.get("mode") == "VERTEX_ONLY":
            continue
        texture_ref = control.get("texture")
        texture_index = texture_ref.get("index") if isinstance(texture_ref, dict) else None
        if not _is_int(texture_index) or texture_index >= len(textures):
            continue
        texture = textures[texture_index]
        if not isinstance(texture, dict):
            continue
        required_components = 3 if control.get("mode") == "TEXTURE_RGB_IMPLICIT" else 4
        for image_field in ("source", "fallbackSource"):
            image_index = texture.get(image_field)
            if not _is_int(image_index) or image_index not in external_image_indices:
                continue
            component_count = image_components.get(image_index)
            if component_count is not None and component_count < required_components:
                report.error(
                    "TERRAIN_CONTROL_MAP_CHANNELS",
                    f"materials[{mi}].extensions.{K.TERRAIN_CONTROL_MAP_EXT}.texture",
                    f"mode {control['mode']} requires at least {required_components} decoded image channels; "
                    f"image {image_index} provides {component_count}"
                )
        source_index = texture.get("source")
        info = gpu_info.get(source_index) if _is_int(source_index) else None
        if info and info["srgb"]:
            report.error(
                "IMAGE_COLORSPACE",
                f"materials[{mi}].extensions.{K.TERRAIN_CONTROL_MAP_EXT}.texture",
                f"texture {texture_index} must use the UNORM (linear) variant of its GPU format"
            )
    for mi, material in enumerate(doc.get("materials", []) or []):
        extensions = material.get("extensions") if isinstance(material, dict) else None
        macro = extensions.get(K.TERRAIN_MACRO_COLOR_EXT) if isinstance(extensions, dict) else None
        texture_ref = macro.get("texture") if isinstance(macro, dict) else None
        texture_index = texture_ref.get("index") if isinstance(texture_ref, dict) else None
        if not _is_int(texture_index) or texture_index >= len(textures):
            continue
        texture = textures[texture_index]
        if not isinstance(texture, dict):
            continue
        for image_field in ("source", "fallbackSource"):
            image_index = texture.get(image_field)
            if not _is_int(image_index) or image_index not in external_image_indices:
                continue
            component_count = image_components.get(image_index)
            if component_count is not None and component_count < 3:
                report.error(
                    "TERRAIN_MACRO_COLOR_CHANNELS",
                    f"materials[{mi}].extensions.{K.TERRAIN_MACRO_COLOR_EXT}.texture",
                    f"requires at least three decoded image channels; image {image_index} "
                    f"provides {component_count}"
                )
        source_index = texture.get("source")
        info = gpu_info.get(source_index) if _is_int(source_index) else None
        if info and not info["srgb"]:
            report.error(
                "IMAGE_COLORSPACE",
                f"materials[{mi}].extensions.{K.TERRAIN_MACRO_COLOR_EXT}.texture",
                f"texture {texture_index} must use the sRGB variant of its GPU format"
            )
    for mi, material in enumerate(doc.get("materials", []) or []):
        extensions = material.get("extensions") if isinstance(material, dict) else None
        macro = extensions.get(K.TERRAIN_MACRO_NORMAL_EXT) if isinstance(extensions, dict) else None
        texture_ref = macro.get("texture") if isinstance(macro, dict) else None
        texture_index = texture_ref.get("index") if isinstance(texture_ref, dict) else None
        if not _is_int(texture_index) or texture_index >= len(textures):
            continue
        texture = textures[texture_index]
        if not isinstance(texture, dict):
            continue
        for image_field in ("source", "fallbackSource"):
            image_index = texture.get(image_field)
            if not _is_int(image_index) or image_index not in external_image_indices:
                continue
            component_count = image_components.get(image_index)
            minimum = 3 if image_field == "fallbackSource" else 2
            if component_count is not None and component_count < minimum:
                report.error(
                    "TERRAIN_MACRO_NORMAL_CHANNELS",
                    f"materials[{mi}].extensions.{K.TERRAIN_MACRO_NORMAL_EXT}.texture",
                    f"{image_field} requires at least {minimum} decoded image channels; "
                    f"image {image_index} provides {component_count}"
                )
        source_index = texture.get("source")
        info = gpu_info.get(source_index) if _is_int(source_index) else None
        if info and info["kind"] != "BC5":
            report.error(
                "TERRAIN_MACRO_NORMAL_FORMAT",
                f"materials[{mi}].extensions.{K.TERRAIN_MACRO_NORMAL_EXT}.texture",
                f"GPU source for texture {texture_index} must use BC5 UNORM"
            )
        elif info and info["srgb"]:
            report.error(
                "IMAGE_COLORSPACE",
                f"materials[{mi}].extensions.{K.TERRAIN_MACRO_NORMAL_EXT}.texture",
                f"texture {texture_index} must use the UNORM (linear) variant of BC5"
            )
    report.image_components = image_components
    return report


def validate_anim(data, limits=DEFAULT_LIMITS):
    return _validate(data, K.ANIM_MAGIC, AnimValidator, "adm_anim", limits)


def validate_bytes(data, limits=DEFAULT_LIMITS):
    if bytes(data[:4]) == K.ANIM_MAGIC:
        return validate_anim(data, limits)
    return validate_adm(data, limits)


def validate_file(path, limits=DEFAULT_LIMITS, *, resolved=False):
    with open(path, "rb") as fh:
        data = fh.read()
    if str(path).lower().endswith(".adm_anim"):
        return validate_anim(data, limits)
    return validate_adm_resolved(data, path, limits) if resolved else validate_adm(data, limits)


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if not argv:
        print(__doc__)
        return 2
    status = 0
    for path in argv:
        rep = validate_file(path)
        print(f"{path}: {'VALID' if rep.ok else 'INVALID'} ({len(rep.errors)} errors, {len(rep.warnings)} warnings)")
        if rep.issues:
            print(rep.format())
        if not rep.ok:
            status = 1
    return status


if __name__ == "__main__":
    sys.exit(main())
