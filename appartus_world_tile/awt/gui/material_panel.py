"""Material tab: the surface library (texture sets) and the biomes that blend them."""

from __future__ import annotations

import io
import math
import os

import numpy as np
from PySide6.QtCore import QSettings, Qt, Signal
from PySide6.QtGui import QColor, QIcon, QImage, QPixmap
from PySide6.QtWidgets import (QCheckBox, QColorDialog, QComboBox, QDialog, QDialogButtonBox, QDoubleSpinBox, QFileDialog,
                               QFormLayout, QGridLayout, QGroupBox, QHBoxLayout, QInputDialog, QLabel,
                               QListWidget, QMessageBox, QPushButton, QSlider, QSpinBox, QTableWidget,
                               QTableWidgetItem, QToolButton,
                               QVBoxLayout, QWidget)

from ..bake import _linear_to_srgb, _srgb_to_linear
from ..material import (CHANNELS, IMAGE_FILTER, MATERIAL_DISTANCE_LOD_FEATURES, MAX_BIOMES, MAX_SURFACES,
                        MAX_TEXTURE_BYTES, MAX_TEXTURE_PIXELS, SURFACES_PER_BIOME, Band, Biome,
                        BiomeSurface, MapSlot, MaterialDistanceLodBand, MaterialDistanceLodSettings, Surface,
                        TerrainMaterial, _eight_bit, normal_preview_array, prepare_texture)
from ..material_set_import import apply_material_sets
from .material_set_import import MaterialSetImportDialog

THUMB = 40


def _mesh_with_tangents(mesh, pv):
    from vtkmodules.vtkFiltersCore import vtkPolyDataTangents

    mesh = mesh.triangulate()
    tangents = vtkPolyDataTangents()
    tangents.SetInputData(mesh)
    tangents.Update()
    return pv.wrap(tangents.GetOutput())


def _thumbnail(path: str) -> QPixmap | None:
    from PIL import Image

    try:
        prepared = prepare_texture(path)
        with Image.open(io.BytesIO(prepared.data)) as image:
            image.draft("RGB", (THUMB * 2, THUMB * 2))
            rgb = image.convert("RGB")
            rgb.thumbnail((THUMB, THUMB))
            data = rgb.tobytes()
            qimage = QImage(data, rgb.width, rgb.height, 3 * rgb.width, QImage.Format.Format_RGB888).copy()
            return QPixmap.fromImage(qimage)
    except (OSError, ValueError):
        return None


def _texture_info(path: str) -> str:
    from PIL import Image

    if os.stat(path).st_size > MAX_TEXTURE_BYTES:
        raise ValueError(f"Texture exceeds the {MAX_TEXTURE_BYTES // (1024 * 1024)} MiB limit")
    with open(path, "rb") as stream:
        raw = stream.read(MAX_TEXTURE_BYTES + 1)
    if len(raw) > MAX_TEXTURE_BYTES:
        raise ValueError(f"Texture exceeds the {MAX_TEXTURE_BYTES // (1024 * 1024)} MiB limit")
    from ..adm_export import _core
    _core()
    from adm_blender.core import gputex

    mime = gputex.mime_of(raw)
    if mime:
        info = gputex.parse(raw, mime, strict=False)
        if info["width"] * info["height"] > MAX_TEXTURE_PIXELS:
            raise ValueError("Texture dimensions exceed the preview limit")
        kind = info["kind"]
        depth = "16-bit" if kind == "R16" else ("8-bit" if kind in ("R8", "RGBA8") else "block-compressed")
        color = "sRGB" if info["srgb"] else "linear"
        size = sum(level[1] for level in info["levels"])
        return (f"{info['width']} x {info['height']} | {kind} {depth} | {color} | "
                f"{len(info['levels'])} mip(s) | {size:,} bytes GPU payload | external")
    with Image.open(io.BytesIO(raw)) as image:
        width, height = image.size
        if not width or not height or width * height > MAX_TEXTURE_PIXELS:
            raise ValueError("Texture dimensions exceed the preview limit")
        if image.format == "PNG":
            depth = raw[24]
        elif image.format == "TIFF":
            bits = image.tag_v2.get(258, (8,))
            depth = max(bits) if isinstance(bits, tuple) else bits
        else:
            depth = 8 if image.mode in ("L", "LA", "RGB", "RGBA") else None
        depth_text = f"{depth}-bit/channel" if depth else "bit depth unspecified"
        color = "sRGB" if image.info.get("srgb") is not None else "color space unspecified"
        channel_bytes = 4 if depth and depth > 16 else (2 if depth and depth > 8 else 1)
        estimate = width * height * 4 * channel_bytes
        return (f"{width} x {height} | {image.format} {depth_text} | {color} | "
                f"1 source level | RGBA{channel_bytes * 8} base estimate {estimate:,} bytes; "
                "actual GPU size depends on export | external")


class MaterialPreview(QWidget):
    """Interactive 3D preview of a single surface."""

    def __init__(self, parent=None):
        super().__init__(parent)
        import pyvista as pv
        from pyvistaqt import QtInteractor

        self._pv = pv
        self._surface = None
        self._material = None
        self._parallax_settings = None
        self._actor = None
        self.mode = QComboBox()
        self.mode.addItems(("Sphere", "Plane", "Terrain relief"))
        self.map_mode = QComboBox()
        self.map_mode.addItem("Material", "material")
        for label in ("Albedo", "Normal", "AO", "Roughness", "Metallic", "Height", "Emission"):
            self.map_mode.addItem(label, label.lower())
        self.reset = QPushButton("Reset view")
        self.scale_info = QLabel()
        self.scale_info.setWordWrap(True)
        self.status = QLabel("Select a surface to preview its material and maps.")
        self.status.setWordWrap(True)
        self.plotter = QtInteractor(self)
        self.plotter.set_background("#15181c", top="#3b4652")
        self.plotter.enable_trackball_style()
        bar = QHBoxLayout()
        bar.addWidget(QLabel("Surface preview"))
        bar.addWidget(self.mode)
        bar.addWidget(self.map_mode)
        bar.addWidget(self.reset)
        bar.addStretch(1)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addLayout(bar)
        layout.addWidget(self.scale_info)
        layout.addWidget(self.plotter.interactor, 1)
        layout.addWidget(self.status)
        self.mode.currentIndexChanged.connect(self._shape_changed)
        self.map_mode.currentIndexChanged.connect(self._map_changed)
        self.reset.clicked.connect(self.plotter.reset_camera)

    def _mesh(self):
        pv = self._pv
        if self.mode.currentIndex() == 0:
            return pv.Sphere(theta_resolution=96, phi_resolution=64).texture_map_to_sphere(inplace=False)
        if self.mode.currentIndex() == 1:
            return pv.Plane(i_size=15, j_size=15, i_resolution=32, j_resolution=32)
        u, v = np.meshgrid(np.linspace(-1, 1, 100), np.linspace(-1, 1, 100))
        x, y = u * 7.5, v * 7.5
        z = 7.5 * (0.32 * np.exp(-((u + 0.3) ** 2 + (v - 0.25) ** 2) * 5)
                   + 0.24 * np.exp(-((u - 0.4) ** 2 + (v + 0.3) ** 2) * 9)
                   + 0.04 * np.sin(u * 12) * np.cos(v * 10))
        mesh = pv.StructuredGrid(x, y, z).extract_surface().triangulate().flip_faces()
        mesh.active_texture_coordinates = (mesh.points[:, :2] + 7.5) / 15
        return mesh

    def _shape_changed(self) -> None:
        self._redraw(reset=True)

    def _map_changed(self) -> None:
        self._redraw()

    def set_surface(self, surface: Surface) -> None:
        self._surface = surface
        self._redraw(reset=self._actor is None)

    def set_material(self, material: TerrainMaterial) -> None:
        settings = (material.parallax_mode, material.parallax_min_steps, material.parallax_max_steps,
                    material.parallax_self_shadow.enabled, material.displacement.enabled,
                    material.distance_lod.enabled)
        changed = settings != self._parallax_settings
        self._material = material
        self._parallax_settings = settings
        if changed:
            self._redraw()

    @staticmethod
    def _image_array(path):
        from PIL import Image

        prepared = prepare_texture(path)
        with Image.open(io.BytesIO(prepared.data)) as image:
            return np.array(_eight_bit(image).convert("RGBA"))

    @staticmethod
    def _tint_albedo(rgb, color):
        linear = _srgb_to_linear(np.asarray(rgb, dtype=np.float32) / 255.0)
        tint = _srgb_to_linear(np.asarray(color, dtype=np.float32) / 255.0)
        return np.clip(_linear_to_srgb(linear * tint) * 255.0 + 0.5, 0, 255).astype(np.uint8)

    @classmethod
    def _scalar_preview(cls, slot: MapSlot, size: tuple[int, int] | None, factor: float = 1.0,
                        bias: float = 0.0):
        from PIL import Image

        if not slot.path:
            return None
        image = cls._image_array(slot.path)
        if size is None:
            size = (image.shape[1], image.shape[0])
        channel = image[..., slot.channel].astype(np.float32) / 255.0
        if slot.invert:
            channel = 1.0 - channel
        channel = np.clip(channel * factor + bias, 0.0, 1.0)
        scalar = Image.fromarray(np.rint(channel * 255).astype(np.uint8))
        if scalar.size != size:
            scalar = scalar.resize(size, Image.Resampling.BILINEAR)
        values = np.asarray(scalar)
        return np.repeat(values[..., None], 3, axis=2)

    def _pbr_maps(self, surface):
        from PIL import Image

        candidates = [surface.albedo, surface.normal, surface.ao_map.path,
                      surface.roughness_map.path, surface.metallic_map.path, surface.emission]
        dimensions = []
        for path in candidates:
            if path:
                try:
                    prepared = prepare_texture(path)
                except (OSError, ValueError):
                    continue
                dimensions.append((prepared.width, prepared.height))
        width, height = max(dimensions, key=lambda size: size[0] * size[1]) if dimensions else (4, 4)
        scale = min(1.0, 1024.0 / max(width, height))
        size = (max(1, round(width * scale)), max(1, round(height * scale)))
        ao = self._scalar_preview(surface.ao_map, size, surface.ao_strength, 1.0 - surface.ao_strength)
        roughness = self._scalar_preview(surface.roughness_map, size)
        metallic = self._scalar_preview(surface.metallic_map, size)
        if any(value is not None for value in (ao, roughness, metallic)):
            ao = np.full((size[1], size[0], 3), 255, np.uint8) if ao is None else ao
            roughness = (np.full((size[1], size[0], 3), 255, np.uint8)
                         if roughness is None else roughness)
            metallic = (np.full((size[1], size[0], 3), 255, np.uint8)
                        if metallic is None else metallic)
            packed = np.stack((ao[..., 0], roughness[..., 0], metallic[..., 0], np.full(
                (size[1], size[0]), 255, np.uint8)), axis=-1)
            orm = self._pv.numpy_to_texture(packed)
            orm.repeat = True
        else:
            orm = None
        normal = self._pv.numpy_to_texture(normal_preview_array(surface.normal)) if surface.normal else None
        emission = self._pv.numpy_to_texture(self._image_array(surface.emission)) if surface.emission else None
        if normal is not None:
            normal.repeat = True
        if emission is not None:
            emission.repeat = True
            emission.SetUseSRGBColorSpace(True)
        return orm, normal, emission

    def _map_texture(self, surface, name):
        slot = {
            "ao": surface.ao_map,
            "roughness": surface.roughness_map,
            "metallic": surface.metallic_map,
        }.get(name)
        if name == "albedo":
            path = surface.albedo
            image = self._image_array(path) if path else None
            if image is not None:
                image = self._tint_albedo(image[..., :3], surface.color)
        elif name == "normal":
            path, image = surface.normal, normal_preview_array(surface.normal) if surface.normal else None
        elif name == "height":
            slot = surface.height_map
            path = slot.path
            image = self._scalar_preview(slot, None, surface.height_scale, surface.height_bias) \
                if path else None
        elif name == "emission":
            path, image = surface.emission, self._image_array(surface.emission) if surface.emission else None
        else:
            path = slot.path if slot else ""
            factor = surface.ao_strength if name == "ao" else (
                surface.roughness if name == "roughness" else surface.metallic)
            bias = 1.0 - factor if name == "ao" else 0.0
            image = self._scalar_preview(slot, (1024, 1024), factor, bias) if path else None
        if image is None:
            return None
        texture = self._pv.numpy_to_texture(image)
        texture.repeat = True
        texture.SetUseSRGBColorSpace(True)
        return texture

    def _redraw(self, reset: bool = False) -> None:
        if self._surface is None:
            return
        surface = self._surface
        texture = None
        orm_texture = normal_texture = emission_texture = None
        error = ""
        repeat = surface.repeat_m
        self.scale_info.setText(f"Sphere: 1 m diameter | Plane and relief: 15 × 15 m | Repeat: {repeat:g} m")
        if not math.isfinite(repeat) or repeat <= 0:
            error = f"Surface '{surface.name}': texture repeat must be positive and finite."
        map_mode = self.map_mode.currentData()
        if map_mode == "material":
            if surface.albedo:
                try:
                    from PIL import Image

                    prepared = prepare_texture(surface.albedo)
                    with Image.open(io.BytesIO(prepared.data)) as image:
                        rgb = image.convert("RGB")
                        rgb.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
                        texture = self._pv.numpy_to_texture(self._tint_albedo(rgb, surface.color))
                        texture.repeat = True
                        texture.SetUseSRGBColorSpace(True)
                except (OSError, ValueError) as exc:
                    error = f"Could not load albedo: {exc}"
            try:
                orm_texture, normal_texture, emission_texture = self._pbr_maps(surface)
            except (OSError, ValueError) as exc:
                error = error or f"Could not load material map: {exc}"
        else:
            try:
                texture = self._map_texture(surface, map_mode)
            except (OSError, ValueError) as exc:
                error = f"Could not load {map_mode} map: {exc}"
            if texture is None:
                error = error or f"No {map_mode} map is assigned to this surface."
        if self._actor is not None:
            self.plotter.remove_actor(self._actor, reset_camera=False, render=False)
        mesh = self._mesh()
        if math.isfinite(repeat) and repeat > 0:
            scale = (math.pi / repeat, math.pi / (2 * repeat)) if self.mode.currentIndex() == 0 else (
                15 / repeat, 15 / repeat)
            mesh.active_texture_coordinates *= scale
        if normal_texture is not None:
            mesh = _mesh_with_tangents(mesh, self._pv)
        self._actor = self.plotter.add_mesh(
            mesh, texture=texture, color="white" if texture else tuple(c / 255 for c in surface.color),
            pbr=map_mode == "material", metallic=surface.metallic, roughness=surface.roughness,
            reset_camera=False, render=False)
        if texture is not None:
            self._actor.prop.SetTexture("albedoTex", texture)
        if map_mode == "material":
            if orm_texture is not None:
                self._actor.prop.SetORMTexture(orm_texture)
            if normal_texture is not None:
                self._actor.prop.SetNormalTexture(normal_texture)
            if emission_texture is not None:
                self._actor.prop.SetEmissiveTexture(emission_texture)
                self._actor.prop.SetEmissiveFactor(1.0, 1.0, 1.0)
        parallax = False
        if map_mode == "material" and self._material is not None and not error:
            try:
                from .preview_shader import install_parallax

                parallax = install_parallax(self._actor, self._pv, surface, self._material)
            except (OSError, ValueError) as exc:
                error = f"Could not configure parallax preview: {exc}"
        message = error or ("Drag to rotate, middle-drag to pan, wheel to zoom. "
                            "Material mode applies supported maps; Height is a diagnostic view. "
                            + ("Parallax is configured. " if parallax else "Parallax is inactive. ")
                            + "Layer blending is not rendered in this view.")
        if map_mode == "material" and self._material is not None:
            from .preview_shader import unsupported_material_preview_effects

            unsupported = unsupported_material_preview_effects(self._material)
            if unsupported:
                message += " Preview does not render: " + ", ".join(unsupported) + "."
        self.status.setText(message)
        if reset:
            self.plotter.camera_position = "iso"
            self.plotter.reset_camera()
        self.plotter.render()

    def shutdown(self) -> None:
        self.plotter.close()


class TexturePicker(QWidget):
    """Thumbnail, file name, browse and clear."""

    changed = Signal()
    encoding_changed = Signal()

    def __init__(self, title: str, parent=None, allow_bc5: bool = False, allow_scalar: bool = False,
                 allow_color: bool = True):
        super().__init__(parent)
        self._title = title
        self._path = ""
        self.thumb = QLabel()
        self.thumb.setFixedSize(THUMB, THUMB)
        self.thumb.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.thumb.setStyleSheet("background: #22262b; border: 1px solid #3a4048; color: #6c747e")
        self.name = QLabel()
        self.name.setStyleSheet("color: #c8ced6")
        self.info = QLabel()
        self.info.setWordWrap(True)
        self.info.setTextFormat(Qt.TextFormat.PlainText)
        self.info.setStyleSheet("color: #9aa3ad")
        self.encoding = QComboBox()
        self.encoding.addItem("GPU: use export setting", "")
        self.encoding.addItem("GPU: automatic by role", "AUTO")
        if allow_color:
            self.encoding.addItem("GPU: BC7 (lossy)", "BC7")
            self.encoding.addItem("GPU: RGBA8 (uncompressed)", "RGBA8")
        if allow_bc5:
            self.encoding.addItem("GPU: BC5 normal (lossy)", "BC5")
        if allow_scalar:
            self.encoding.addItem("GPU: R8 selected channel", "R8")
            self.encoding.addItem("GPU: R16 selected channel", "R16")
            self.encoding.addItem("GPU: BC4 selected channel (lossy)", "BC4")
        self.encoding.setToolTip("Encoding for this map. Compatible GPU files remain unchanged unless "
                                "GPU source conversion is enabled in the export settings.")
        self.browse = QPushButton("Choose…")
        self.clear = QToolButton()
        self.clear.setText("✕")
        self.clear.setToolTip("Remove the texture")
        row = QHBoxLayout(self)
        row.setContentsMargins(0, 0, 0, 0)
        row.addWidget(self.thumb)
        details = QVBoxLayout()
        details.addWidget(self.name)
        details.addWidget(self.info)
        details.addWidget(self.encoding)
        row.addLayout(details, 1)
        row.addWidget(self.browse)
        row.addWidget(self.clear)
        self.browse.clicked.connect(self._choose)
        self.clear.clicked.connect(lambda: self._set(""))
        self.encoding.currentIndexChanged.connect(self.encoding_changed)
        self._refresh()

    def path(self) -> str:
        return self._path

    def set_encoding(self, value: str) -> None:
        blocked = self.encoding.blockSignals(True)
        try:
            index = self.encoding.findData(value)
            if index < 0:
                self.encoding.addItem(f"Unsupported GPU encoding: {value}", value)
                index = self.encoding.count() - 1
            self.encoding.setCurrentIndex(index)
        finally:
            self.encoding.blockSignals(blocked)

    def set_path(self, path: str) -> None:
        self._path = path or ""
        self._refresh()

    def _set(self, path: str) -> None:
        if path != self._path:
            self.set_path(path)
            self.changed.emit()

    def _choose(self) -> None:
        settings = QSettings()
        start = os.path.dirname(self._path) if self._path else settings.value("last_texture_dir", "")
        path, _ = QFileDialog.getOpenFileName(self, self._title, start, IMAGE_FILTER)
        if path:
            settings.setValue("last_texture_dir", os.path.dirname(path))
            self._set(os.path.normpath(path))

    def _refresh(self) -> None:
        self.clear.setEnabled(bool(self._path))
        if not self._path:
            self.thumb.setPixmap(QPixmap())
            self.thumb.setText("none")
            self.name.setText("No texture")
            self.name.setToolTip("")
            self.info.clear()
            return
        exists = os.path.isfile(self._path)
        pixmap = _thumbnail(self._path) if exists else None
        self.thumb.setText("" if pixmap else "?")
        self.thumb.setPixmap(pixmap or QPixmap())
        self.name.setText(os.path.basename(self._path) + ("" if exists else "  (missing)"))
        self.name.setStyleSheet("color: #c8ced6" if exists else "color: #e07a6a")
        self.name.setToolTip(self._path)
        if not exists:
            self.info.setText("Texture file is missing")
            return
        try:
            self.info.setText(_texture_info(self._path))
        except (OSError, ValueError) as exc:
            self.info.setText(f"Texture information unavailable: {exc}")


class MapRow(QWidget):
    """Metallic or roughness: factor, optional texture, its channel and inversion."""

    changed = Signal(str)

    def __init__(self, title: str, parent=None):
        super().__init__(parent)
        self.factor = QDoubleSpinBox()
        self.factor.setRange(0.0, 1.0)
        self.factor.setDecimals(2)
        self.factor.setSingleStep(0.05)
        self.factor.setKeyboardTracking(False)
        self.factor.setToolTip(f"{title} factor; multiplies the texture value when a texture is set")
        self.picker = TexturePicker(f"{title} texture", allow_scalar=True)
        self.channel = QComboBox()
        for letter in CHANNELS:
            self.channel.addItem(letter)
        self.channel.setToolTip(f"Channel of the texture that holds {title.lower()}")
        self.invert = QCheckBox("Invert")
        self.invert.setToolTip("Use 1 − value, for example a gloss or smoothness map as roughness")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(3)
        row = QHBoxLayout()
        row.addWidget(self.factor)
        row.addWidget(QLabel("channel"))
        row.addWidget(self.channel)
        row.addWidget(self.invert)
        row.addStretch(1)
        layout.addLayout(row)
        layout.addWidget(self.picker)
        self.factor.valueChanged.connect(lambda _value: self.changed.emit("factor"))
        self.channel.currentIndexChanged.connect(lambda _value: self.changed.emit("channel"))
        self.invert.toggled.connect(lambda _value: self.changed.emit("invert"))
        self.picker.changed.connect(self._picker_changed)
        self._update_enabled()

    def _picker_changed(self) -> None:
        self._update_enabled()
        self.changed.emit("path")

    def _update_enabled(self) -> None:
        has = bool(self.picker.path())
        self.channel.setEnabled(has)
        self.invert.setEnabled(has)

    def set_values(self, factor: float, slot: MapSlot) -> None:
        self.factor.setValue(factor)
        self.picker.set_path(slot.path)
        self.channel.setCurrentIndex(slot.channel)
        self.invert.setChecked(slot.invert)
        self._update_enabled()

    def values(self) -> tuple[float, MapSlot]:
        return self.factor.value(), MapSlot(self.picker.path(), self.channel.currentIndex(),
                                             self.invert.isChecked())


def swatch(rgb) -> QIcon:
    pixmap = QPixmap(14, 14)
    pixmap.fill(QColor(*rgb))
    return QIcon(pixmap)


class ColorButton(QPushButton):
    changed = Signal()

    def __init__(self, title: str, tooltip: str, parent=None):
        super().__init__(parent)
        self._title = title
        self._rgb = [255, 255, 255]
        self.setFixedWidth(72)
        self.setToolTip(tooltip)
        self.clicked.connect(self._choose)
        self.set_rgb(self._rgb)

    def rgb(self) -> list[int]:
        return list(self._rgb)

    def set_rgb(self, rgb) -> None:
        self._rgb = [int(c) for c in rgb]
        r, g, b = self._rgb
        text = "#15181c" if (0.3 * r + 0.59 * g + 0.11 * b) > 140 else "#eef1f6"
        self.setText(f"#{r:02x}{g:02x}{b:02x}")
        self.setStyleSheet(f"background: rgb({r},{g},{b}); color: {text}")

    def _choose(self) -> None:
        color = QColorDialog.getColor(QColor(*self._rgb), self, self._title)
        if color.isValid():
            self.set_rgb([color.red(), color.green(), color.blue()])
            self.changed.emit()


class SurfaceEditor(QGroupBox):
    """Textures, tint, repeat and PBR values of the selected surface."""

    changed = Signal(str)
    terrain_requested = Signal()
    large_preview_requested = Signal()
    height_blend_preview_requested = Signal()

    def __init__(self, parent=None):
        super().__init__("Surface", parent)
        self.tint = ColorButton("Surface tint", "Tint multiplied with the albedo texture (the whole colour when "
                                                "there is no texture); also the surface colour in previews")
        self.albedo = TexturePicker("Albedo texture")
        self.repeat = QDoubleSpinBox()
        self.repeat.setRange(0.01, 100000)
        self.repeat.setDecimals(2)
        self.repeat.setSuffix(" m")
        self.repeat.setKeyboardTracking(False)
        self.repeat.setToolTip("Ground size of one texture repeat; rounded so each tile holds a whole number")
        self.repeat_info = QLabel()
        self.repeat_info.setStyleSheet("color: #9aa3ad")
        self.physical_material = QComboBox()
        self.physical_material.setToolTip(
            "Physical material used when this is the stable dominant visual surface")
        self.metallic = MapRow("Metallic")
        self.roughness = MapRow("Roughness")
        self.ao = MapRow("Ambient occlusion")
        self.height = MapRow("Height")
        self.height.factor.setRange(0.0, 1000.0)
        self.height.factor.setDecimals(4)
        self.height.factor.setToolTip("Height range used when blending or parallax is enabled")
        self.height_bias = QDoubleSpinBox()
        self.height_bias.setRange(-1.0, 1.0)
        self.height_bias.setDecimals(4)
        self.height_bias.setSingleStep(0.01)
        self.height_bias.setToolTip("Offset applied to the selected height channel")
        self.parallax_scale = QDoubleSpinBox()
        self.parallax_scale.setRange(0.0, 1.0)
        self.parallax_scale.setDecimals(4)
        self.parallax_scale.setSingleStep(0.005)
        self.parallax_scale.setSuffix(" m")
        self.parallax_scale.setToolTip("Maximum apparent depth for this surface")
        self.triplanar_scale = QDoubleSpinBox()
        self.triplanar_scale.setRange(0.000001, 1_000_000)
        self.triplanar_scale.setDecimals(4)
        self.triplanar_scale.setSingleStep(0.1)
        self.triplanar_scale.setToolTip("Relative projection scale used when triplanar preview is enabled")
        self.detail_albedo = TexturePicker("Detail albedo texture")
        self.detail_normal = TexturePicker("Detail normal texture", allow_bc5=True, allow_color=False)
        self.detail_roughness = TexturePicker(
            "Detail roughness texture", allow_scalar=True, allow_color=False)
        self.detail_scale = [QDoubleSpinBox(), QDoubleSpinBox()]
        self.detail_offset = [QDoubleSpinBox(), QDoubleSpinBox()]
        for control in self.detail_scale:
            control.setRange(-1_000_000, 1_000_000)
            control.setDecimals(4)
        for control in self.detail_offset:
            control.setRange(-1_000_000_000, 1_000_000_000)
            control.setDecimals(4)
        self.detail_albedo_strength = QDoubleSpinBox()
        self.detail_normal_strength = QDoubleSpinBox()
        self.detail_roughness_strength = QDoubleSpinBox()
        for control in (self.detail_albedo_strength, self.detail_normal_strength,
                        self.detail_roughness_strength):
            control.setRange(0.0, 1.0)
            control.setDecimals(3)
            control.setSingleStep(0.05)
        self.detail_albedo_mode = QComboBox()
        self.detail_roughness_mode = QComboBox()
        for control in (self.detail_albedo_mode, self.detail_roughness_mode):
            control.addItem("Multiply", "MULTIPLY")
            control.addItem("Lerp", "LERP")
        self.detail_fade_enabled = QCheckBox("Fade by camera distance")
        self.detail_fade_start = QDoubleSpinBox()
        self.detail_fade_end = QDoubleSpinBox()
        for control in (self.detail_fade_start, self.detail_fade_end):
            control.setRange(0.0, 1_000_000_000)
            control.setDecimals(2)
        self.detail_fade_start.setValue(30.0)
        self.detail_fade_end.setValue(120.0)
        self.emission = TexturePicker("Emission texture")
        self.normal = TexturePicker("Normal map", allow_bc5=True)
        self.normal_strength = QDoubleSpinBox()
        self.normal_strength.setRange(0.0, 1.0)
        self.normal_strength.setDecimals(3)
        self.normal_strength.setSingleStep(0.05)
        self.normal_strength.setToolTip("Scales tangent-space X and Y before terrain layers are blended")
        self.blend_softness = QDoubleSpinBox()
        self.blend_softness.setRange(0.0, 1.0)
        self.blend_softness.setDecimals(3)
        self.blend_softness.setSingleStep(0.05)
        self.blend_softness.setToolTip(
            "0 preserves linear weights; 1 applies a square root before normalization")
        self.porosity = QDoubleSpinBox()
        self.porosity.setRange(0.0, 1.0)
        self.porosity.setDecimals(3)
        self.porosity.setSingleStep(0.05)
        self.porosity.setToolTip(
            "Descriptive dimensionless void fraction; does not change rendering or collision assignments")
        form = QFormLayout()
        form.addRow("Albedo", self.albedo)
        row = QHBoxLayout()
        row.addWidget(self.tint)
        row.addStretch(1)
        form.addRow("Tint", row)
        row = QHBoxLayout()
        row.addWidget(self.repeat)
        row.addWidget(self.repeat_info, 1)
        form.addRow("Repeat", row)
        form.addRow("Physical material", self.physical_material)
        form.addRow("Metallic", self.metallic)
        form.addRow("Roughness", self.roughness)
        form.addRow("Ambient occlusion", self.ao)
        form.addRow("Height", self.height)
        form.addRow("Height offset", self.height_bias)
        form.addRow("Parallax depth", self.parallax_scale)
        form.addRow("Triplanar scale", self.triplanar_scale)
        detail_form = QFormLayout()
        detail_form.addRow("Albedo", self.detail_albedo)
        detail_form.addRow("Albedo strength / mode",
                           self._detail_row(self.detail_albedo_strength, self.detail_albedo_mode))
        detail_form.addRow("Normal", self.detail_normal)
        detail_form.addRow("Normal strength", self.detail_normal_strength)
        detail_form.addRow("Roughness", self.detail_roughness)
        detail_form.addRow("Roughness strength / mode",
                           self._detail_row(self.detail_roughness_strength, self.detail_roughness_mode))
        detail_form.addRow("UV scale", self._detail_row(*self.detail_scale))
        detail_form.addRow("UV offset", self._detail_row(*self.detail_offset))
        detail_form.addRow(self.detail_fade_enabled)
        detail_form.addRow("Fade start / end (m)",
                           self._detail_row(self.detail_fade_start, self.detail_fade_end))
        self.detail_group = QGroupBox("Per-surface detail maps")
        self.detail_group.setLayout(detail_form)
        form.addRow(self.detail_group)
        form.addRow("Emission", self.emission)
        form.addRow("Normal", self.normal)
        form.addRow("Normal strength", self.normal_strength)
        form.addRow("Blend softness", self.blend_softness)
        form.addRow("Porosity metadata", self.porosity)
        self.show_terrain = QPushButton("Show blended terrain")
        self.show_terrain.setToolTip("Open the 3D terrain preview with the current biome blending")
        self.show_preview = QPushButton("Show large preview")
        self.show_blend_preview = QPushButton("Compare surface blending")
        self.show_blend_preview.setToolTip("Compare ordinary layer weights with height-based blending")
        layout = QVBoxLayout(self)
        layout.addLayout(form)
        row = QHBoxLayout()
        row.addWidget(self.show_preview)
        row.addWidget(self.show_blend_preview)
        row.addWidget(self.show_terrain)
        layout.addLayout(row)
        for name in ("tint", "albedo", "emission", "normal"):
            getattr(self, name).changed.connect(lambda name=name: self.changed.emit(name))
        for name in ("detail_albedo", "detail_normal", "detail_roughness"):
            getattr(self, name).changed.connect(lambda name=name: self.changed.emit(name))
            getattr(self, name).encoding_changed.connect(lambda name=name: self.changed.emit(f"gpu.{name}"))
        for name in ("metallic", "roughness", "ao", "height"):
            getattr(self, name).changed.connect(
                lambda field, name=name: self.changed.emit(f"{name}.{field}"))
        for name in ("albedo", "normal", "emission"):
            getattr(self, name).encoding_changed.connect(lambda name=name: self.changed.emit(f"gpu.{name}"))
        for name in ("metallic", "roughness", "ao", "height"):
            getattr(self, name).picker.encoding_changed.connect(lambda name=name: self.changed.emit(f"gpu.{name}"))
        for name in ("repeat", "height_bias", "parallax_scale", "triplanar_scale",
                     "normal_strength", "blend_softness", "porosity"):
            getattr(self, name).valueChanged.connect(lambda _value, name=name: self.changed.emit(name))
        for control in (*self.detail_scale, *self.detail_offset, self.detail_albedo_strength,
                        self.detail_normal_strength, self.detail_roughness_strength,
                        self.detail_fade_start, self.detail_fade_end):
            control.valueChanged.connect(lambda _value: self.changed.emit("detail_settings"))
        for control in (self.detail_albedo_mode, self.detail_roughness_mode):
            control.currentIndexChanged.connect(lambda: self.changed.emit("detail_settings"))
        self.detail_fade_enabled.toggled.connect(lambda: self.changed.emit("detail_settings"))
        self.show_terrain.clicked.connect(self.terrain_requested)
        self.show_preview.clicked.connect(self.large_preview_requested)
        self.show_blend_preview.clicked.connect(self.height_blend_preview_requested)
        self.physical_material.currentIndexChanged.connect(
            lambda: self.changed.emit("physical_material_id"))

    @staticmethod
    def _detail_row(*widgets):
        row = QHBoxLayout()
        for widget in widgets:
            row.addWidget(widget)
        row.addStretch(1)
        return row

    def set_physical_materials(self, physical_materials) -> None:
        selected = self.physical_material.currentData()
        self.physical_material.blockSignals(True)
        self.physical_material.clear()
        self.physical_material.addItem("No automatic assignment", "")
        for item in physical_materials:
            self.physical_material.addItem(item.name, item.id)
        index = self.physical_material.findData(selected)
        self.physical_material.setCurrentIndex(max(0, index))
        self.physical_material.blockSignals(False)

    def set_surface(self, surface: Surface) -> None:
        self.setTitle(f"Surface: {surface.name}")
        self.tint.set_rgb(surface.color)
        self.albedo.set_path(surface.albedo)
        self.repeat.setValue(surface.repeat_m)
        self.metallic.set_values(surface.metallic, surface.metallic_map)
        self.roughness.set_values(surface.roughness, surface.roughness_map)
        self.ao.set_values(surface.ao_strength, surface.ao_map)
        self.height.set_values(surface.height_scale, surface.height_map)
        self.height_bias.setValue(surface.height_bias)
        self.parallax_scale.setValue(surface.parallax_scale)
        self.triplanar_scale.setValue(surface.triplanar_scale)
        detail = surface.detail_maps
        self.detail_albedo.set_path(detail.albedo)
        self.detail_normal.set_path(detail.normal)
        self.detail_roughness.set_path(detail.roughness)
        self.detail_albedo_strength.setValue(detail.albedo_strength)
        self.detail_normal_strength.setValue(detail.normal_strength)
        self.detail_roughness_strength.setValue(detail.roughness_strength)
        self.detail_albedo_mode.setCurrentIndex(self.detail_albedo_mode.findData(detail.albedo_blend_mode))
        self.detail_roughness_mode.setCurrentIndex(
            self.detail_roughness_mode.findData(detail.roughness_blend_mode))
        for index in range(2):
            self.detail_scale[index].setValue(detail.scale[index])
            self.detail_offset[index].setValue(detail.offset[index])
        self.detail_fade_enabled.setChecked(detail.fade_start_distance is not None)
        if detail.fade_start_distance is not None:
            self.detail_fade_start.setValue(detail.fade_start_distance)
            self.detail_fade_end.setValue(detail.fade_end_distance)
        self.emission.set_path(surface.emission)
        self.normal.set_path(surface.normal)
        self.normal_strength.setValue(surface.normal_strength)
        self.blend_softness.setValue(surface.blend_softness)
        self.porosity.setValue(surface.porosity)
        index = self.physical_material.findData(surface.physical_material_id)
        if index < 0 and surface.physical_material_id:
            self.physical_material.addItem(
                f"Missing material ({surface.physical_material_id})", surface.physical_material_id)
            index = self.physical_material.count() - 1
        self.physical_material.setCurrentIndex(max(0, index))
        for name in ("albedo", "normal", "emission"):
            getattr(self, name).set_encoding(surface.gpu_encodings.get(name, ""))
        for name in ("metallic", "roughness", "ao", "height"):
            getattr(self, name).picker.set_encoding(surface.gpu_encodings.get(name, ""))
        for name in ("detail_albedo", "detail_normal", "detail_roughness"):
            getattr(self, name).set_encoding(surface.gpu_encodings.get(name, ""))

    def apply(self, surface: Surface, field: str) -> None:
        if field.startswith("gpu."):
            name = field.split(".", 1)[1]
            control = getattr(self, name)
            picker = control.picker if isinstance(control, MapRow) else control
            value = picker.encoding.currentData()
            if value:
                surface.gpu_encodings[name] = value
            else:
                surface.gpu_encodings.pop(name, None)
        elif field.startswith("detail_") and field in ("detail_albedo", "detail_normal", "detail_roughness"):
            setattr(surface.detail_maps, field.removeprefix("detail_"),
                    getattr(self, field).path())
        elif field == "detail_settings":
            detail = surface.detail_maps
            detail.scale = [control.value() for control in self.detail_scale]
            detail.offset = [control.value() for control in self.detail_offset]
            detail.albedo_strength = self.detail_albedo_strength.value()
            detail.albedo_blend_mode = self.detail_albedo_mode.currentData()
            detail.normal_strength = self.detail_normal_strength.value()
            detail.roughness_strength = self.detail_roughness_strength.value()
            detail.roughness_blend_mode = self.detail_roughness_mode.currentData()
            detail.fade_start_distance = (
                self.detail_fade_start.value() if self.detail_fade_enabled.isChecked() else None
            )
            detail.fade_end_distance = (
                self.detail_fade_end.value() if self.detail_fade_enabled.isChecked() else None
            )
        elif "." in field:
            name, part = field.split(".", 1)
            row = getattr(self, name)
            factor_name = {"metallic": "metallic", "roughness": "roughness",
                           "ao": "ao_strength", "height": "height_scale"}[name]
            if part == "factor":
                setattr(surface, factor_name, row.factor.value())
            else:
                slot = getattr(surface, f"{name}_map")
                values = {"path": row.picker.path, "channel": row.channel.currentIndex,
                          "invert": row.invert.isChecked}
                setattr(slot, part, values[part]())
        else:
            controls = {"physical_material_id": ("physical_material_id", self.physical_material.currentData),
                        "tint": ("color", self.tint.rgb), "albedo": ("albedo", self.albedo.path),
                        "repeat": ("repeat_m", self.repeat.value),
                        "height_bias": ("height_bias", self.height_bias.value),
                        "parallax_scale": ("parallax_scale", self.parallax_scale.value),
                        "triplanar_scale": ("triplanar_scale", self.triplanar_scale.value),
                        "normal_strength": ("normal_strength", self.normal_strength.value),
                        "blend_softness": ("blend_softness", self.blend_softness.value),
                        "porosity": ("porosity", self.porosity.value),
                        "emission": ("emission", self.emission.path), "normal": ("normal", self.normal.path)}
            name, value = controls[field]
            setattr(surface, name, value())


class BandEdit(QWidget):
    """Optional lower and upper limit with a fade width; an unchecked side is open."""

    changed = Signal()

    def __init__(self, unit: str, low: float, high: float, what: str, parent=None):
        super().__init__(parent)
        self.use_min = QCheckBox("from")
        self.use_max = QCheckBox("to")
        self.min = self._spin(unit, low, high)
        self.max = self._spin(unit, low, high)
        self.fade = self._spin(unit, 0.0, high - low)
        self.use_min.setToolTip(f"Only above this {what}")
        self.use_max.setToolTip(f"Only below this {what}")
        self.fade.setToolTip("Width of the soft edge, centred on each limit")
        row = QHBoxLayout(self)
        row.setContentsMargins(0, 0, 0, 0)
        for widget in (self.use_min, self.min, self.use_max, self.max, QLabel("fade"), self.fade):
            row.addWidget(widget)
        row.addStretch(1)
        for box in (self.use_min, self.use_max):
            box.toggled.connect(self._toggled)
        for spin in (self.min, self.max, self.fade):
            spin.valueChanged.connect(self.changed)
        self._toggled()

    @staticmethod
    def _spin(unit: str, low: float, high: float) -> QDoubleSpinBox:
        spin = QDoubleSpinBox()
        spin.setRange(low, high)
        spin.setDecimals(1)
        spin.setSuffix(unit)
        spin.setKeyboardTracking(False)
        spin.setMinimumWidth(84)
        return spin

    def _toggled(self) -> None:
        self.min.setEnabled(self.use_min.isChecked())
        self.max.setEnabled(self.use_max.isChecked())
        self.fade.setEnabled(self.use_min.isChecked() or self.use_max.isChecked())
        self.changed.emit()

    def set_band(self, band: Band) -> None:
        for box, spin, value in ((self.use_min, self.min, band.min), (self.use_max, self.max, band.max)):
            box.blockSignals(True)
            box.setChecked(value is not None)
            box.blockSignals(False)
            spin.blockSignals(True)
            if value is not None:
                spin.setValue(value)
            spin.blockSignals(False)
        self.fade.blockSignals(True)
        self.fade.setValue(band.fade)
        self.fade.blockSignals(False)
        self.min.setEnabled(self.use_min.isChecked())
        self.max.setEnabled(self.use_max.isChecked())
        self.fade.setEnabled(not band.is_open())

    def band(self) -> Band:
        return Band(self.min.value() if self.use_min.isChecked() else None,
                    self.max.value() if self.use_max.isChecked() else None, self.fade.value())


def _height_band() -> BandEdit:
    return BandEdit(" m", -20000.0, 20000.0, "height")


def _slope_band() -> BandEdit:
    return BandEdit("°", 0.0, 90.0, "slope")


NONE = "— none —"


class BiomeSurfaceRow(QGroupBox):
    changed = Signal()

    def __init__(self, index: int, parent=None):
        super().__init__(f"Surface {index + 1}" + (" (base, fills the rest)" if index == 0 else ""), parent)
        self.surface = QComboBox()
        self.surface.setToolTip("Surface from the library" + ("" if index == 0 else
                                "; covers the surfaces above it where its bands allow"))
        self.strength = QDoubleSpinBox()
        self.strength.setRange(0.0, 1.0)
        self.strength.setDecimals(2)
        self.strength.setSingleStep(0.05)
        self.strength.setKeyboardTracking(False)
        self.strength.setToolTip("Share this surface takes where its bands allow it")
        self.height = _height_band()
        self.slope = _slope_band()
        form = QFormLayout(self)
        row = QHBoxLayout()
        row.addWidget(self.surface, 1)
        row.addWidget(QLabel("strength"))
        row.addWidget(self.strength)
        form.addRow(row)
        form.addRow("Height", self.height)
        form.addRow("Slope", self.slope)
        self.surface.currentIndexChanged.connect(self._surface_changed)
        for widget in (self.height, self.slope):
            widget.changed.connect(self.changed)
        self.strength.valueChanged.connect(self.changed)

    def _surface_changed(self) -> None:
        used = self.surface.currentText() != NONE
        for widget in (self.strength, self.height, self.slope):
            widget.setEnabled(used)
        self.changed.emit()

    def set_entry(self, entry: BiomeSurface | None, names: list[str], allow_none: bool) -> None:
        self.surface.blockSignals(True)
        self.surface.clear()
        if allow_none:
            self.surface.addItem(NONE)
        self.surface.addItems(names)
        self.surface.setCurrentText(entry.surface if entry else NONE)
        self.surface.blockSignals(False)
        entry = entry or BiomeSurface("")
        self.strength.blockSignals(True)
        self.strength.setValue(entry.strength)
        self.strength.blockSignals(False)
        self.height.set_band(entry.height)
        self.slope.set_band(entry.slope)
        for widget in (self.strength, self.height, self.slope):
            widget.setEnabled(self.surface.currentText() != NONE)

    def entry(self) -> BiomeSurface | None:
        name = self.surface.currentText()
        if not name or name == NONE:
            return None
        return BiomeSurface(name, self.height.band(), self.slope.band(), self.strength.value())


class BiomeEditor(QGroupBox):
    changed = Signal()

    def __init__(self, parent=None):
        super().__init__("Biome", parent)
        self.color = ColorButton("Biome colour", "Colour of the biome on the map")
        self.auto = QCheckBox("Place automatically")
        self.auto.setToolTip("Use the height and slope rule below; otherwise the biome appears only where painted")
        self.height = _height_band()
        self.slope = _slope_band()
        self.noise = QSlider(Qt.Orientation.Horizontal)
        self._noise_edited = False
        self.noise.setRange(0, 100)
        self.noise.setToolTip("Blend this biome's surfaces with smooth 20 m variation. "
                              "At least two surfaces are required; noise can add surfaces outside their bands.")
        self.noise_value = QLabel("0%")
        self.noise_hint = QLabel()
        self.noise_hint.setWordWrap(True)
        self.noise_hint.setStyleSheet("color: #9aa3ad")
        self.rows = [BiomeSurfaceRow(i) for i in range(SURFACES_PER_BIOME)]
        layout = QVBoxLayout(self)
        form = QFormLayout()
        row = QHBoxLayout()
        row.addWidget(self.color)
        row.addWidget(self.auto)
        row.addStretch(1)
        form.addRow("Map colour", row)
        form.addRow("Height", self.height)
        form.addRow("Slope", self.slope)
        noise_row = QHBoxLayout()
        noise_row.addWidget(self.noise, 1)
        noise_row.addWidget(self.noise_value)
        form.addRow("Surface noise", noise_row)
        form.addRow(self.noise_hint)
        layout.addLayout(form)
        for row_widget in self.rows:
            layout.addWidget(row_widget)
            row_widget.changed.connect(self.changed)
        self.color.changed.connect(self.changed)
        self.auto.toggled.connect(self._auto_toggled)
        self.height.changed.connect(self.changed)
        self.slope.changed.connect(self.changed)
        self.noise.valueChanged.connect(self._noise_changed)

    def _noise_changed(self, value: int) -> None:
        self.noise_value.setText(f"{value}%")
        self._noise_edited = True
        self.changed.emit()

    def _noise_hint(self, biome: Biome) -> None:
        self.noise_hint.setText("Add another surface to use noise." if len(biome.surfaces) < 2 else
                                "Noise mixes biome surfaces, including outside their height and slope bands.")

    def _auto_toggled(self) -> None:
        self.height.setEnabled(self.auto.isChecked())
        self.slope.setEnabled(self.auto.isChecked())
        self.changed.emit()

    def set_biome(self, biome: Biome, names: list[str], first: bool) -> None:
        self.setTitle(f"Biome: {biome.name}" + ("  (fallback: covers everything the others leave)" if first else ""))
        self.color.set_rgb(biome.color)
        self.auto.blockSignals(True)
        self.auto.setChecked(biome.auto)
        self.auto.blockSignals(False)
        self.height.set_band(biome.height)
        self.slope.set_band(biome.slope)
        self.noise.blockSignals(True)
        self.noise.setValue(round(biome.noise * 100))
        self.noise.blockSignals(False)
        self._noise_edited = False
        self.noise_value.setText(f"{self.noise.value()}%")
        self._noise_hint(biome)
        self.height.setEnabled(biome.auto)
        self.slope.setEnabled(biome.auto)
        for i, row in enumerate(self.rows):
            row.set_entry(biome.surfaces[i] if i < len(biome.surfaces) else None, names, i > 0)

    def apply(self, biome: Biome) -> None:
        biome.color = self.color.rgb()
        biome.auto = self.auto.isChecked()
        biome.height = self.height.band()
        biome.slope = self.slope.band()
        if self._noise_edited:
            biome.noise = self.noise.value() / 100.0
            self._noise_edited = False
        entries = [entry for entry in (row.entry() for row in self.rows) if entry is not None]
        if entries:
            biome.surfaces = entries
        self._noise_hint(biome)


class DistanceLodDialog(QDialog):
    """Edit advisory distance bands without changing the material until accepted."""

    def __init__(self, settings: MaterialDistanceLodSettings, parent=None):
        super().__init__(parent)
        self.setWindowTitle("Material distance LOD")
        self.resize(800, 360)
        self.result_settings = None
        layout = QVBoxLayout(self)
        self.enabled = QCheckBox("Export material distance LOD preferences")
        self.enabled.setChecked(settings.enabled)
        layout.addWidget(self.enabled)
        note = QLabel("Bands must be contiguous. Features are ordered, comma-separated IDs; "
                      "an empty list requests no optional features. "
                      "The AWT preview does not apply distance LOD.")
        note.setWordWrap(True)
        layout.addWidget(note)
        supported = QLabel("Feature IDs: " + ", ".join(MATERIAL_DISTANCE_LOD_FEATURES))
        supported.setWordWrap(True)
        layout.addWidget(supported)
        self.bands = QTableWidget(0, 4)
        self.bands.setHorizontalHeaderLabels(("Start (m)", "End (m)", "Transition (m)", "Preferred features"))
        self.bands.horizontalHeader().setStretchLastSection(True)
        layout.addWidget(self.bands)
        for band in settings.bands:
            self._append_band(band)
        row = QHBoxLayout()
        add = QPushButton("Add band")
        remove = QPushButton("Remove last band")
        row.addWidget(add)
        row.addWidget(remove)
        row.addStretch(1)
        layout.addLayout(row)
        self.error = QLabel()
        self.error.setWordWrap(True)
        layout.addWidget(self.error)
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        layout.addWidget(buttons)
        add.clicked.connect(self._add_band)
        remove.clicked.connect(self._remove_band)
        self.enabled.toggled.connect(self._enabled_changed)
        if settings.enabled and not settings.bands:
            self._enabled_changed(True)

    def _append_band(self, band: MaterialDistanceLodBand) -> None:
        row = self.bands.rowCount()
        self.bands.insertRow(row)
        values = (repr(band.start_meters), repr(band.end_meters), repr(band.transition_meters),
                  ", ".join(band.preferred_features))
        for col, value in enumerate(values):
            self.bands.setItem(row, col, QTableWidgetItem(value))

    def _enabled_changed(self, enabled: bool) -> None:
        if enabled and self.bands.rowCount() == 0:
            self._append_band(MaterialDistanceLodBand(0.0, 100.0, 0.0, []))
            self._append_band(MaterialDistanceLodBand(100.0, 1000.0, 0.0, []))

    def _add_band(self) -> None:
        count = self.bands.rowCount()
        if count >= 8:
            self.error.setText("Distance LOD supports at most eight bands.")
            return
        if not count:
            self._enabled_changed(True)
            return
        try:
            end = float(self.bands.item(count - 1, 1).text())
        except ValueError:
            self.error.setText("Enter a valid last-band end before adding a band.")
            return
        if not math.isfinite(end) or not 0 <= end < 1e9:
            self.error.setText("The last-band end must be finite and below 1,000,000,000 m.")
            return
        features = [item.strip() for item in self.bands.item(count - 1, 3).text().split(",")]
        self._append_band(MaterialDistanceLodBand(
            end, min(1e9, max(end * 2, end + 100)), 0.0, features if features != [""] else []))
        self.error.clear()

    def _remove_band(self) -> None:
        count = self.bands.rowCount()
        if count <= 2:
            self.error.setText("Distance LOD requires at least two bands.")
            return
        self.bands.removeRow(count - 1)
        self.bands.item(count - 2, 2).setText("0.0")
        self.error.clear()

    def accept(self) -> None:
        try:
            bands = []
            for row in range(self.bands.rowCount()):
                features_text = self.bands.item(row, 3).text().strip()
                features = [item.strip() for item in features_text.split(",")] if features_text else []
                bands.append(MaterialDistanceLodBand(
                    float(self.bands.item(row, 0).text()), float(self.bands.item(row, 1).text()),
                    float(self.bands.item(row, 2).text()), features))
            candidate = MaterialDistanceLodSettings(self.enabled.isChecked(), bands)
            candidate.validate()
        except ValueError as exc:
            self.error.setText(str(exc))
            return
        self.result_settings = candidate
        super().accept()


class MaterialPanel(QWidget):
    """Edits a :class:`TerrainMaterial` in place; ``changed`` fires after every edit."""

    changed = Signal()
    surface_selected = Signal(object)
    surface_preview_requested = Signal()
    height_blend_preview_requested = Signal()
    fit_requested = Signal()
    terrain_preview_requested = Signal()
    terrain_setup_requested = Signal()
    save_preset_requested = Signal()
    load_preset_requested = Signal()

    def __init__(self, parent=None):
        super().__init__(parent)
        self._loading = False
        self._tile_size = 0.0
        self._material = TerrainMaterial()
        self._unknown_shader_version = None
        self._unknown_parallax_mode = None
        intro = QLabel("Surfaces are texture sets. Biomes pick up to four surfaces and blend them by height "
                       "and slope; the build writes the blend as vertex weights (COLOR_1) and the export "
                       "splits tiles into four-surface materials. Neighbouring biomes should share a surface "
                       "so the textures cross over smoothly.")
        intro.setWordWrap(True)
        intro.setStyleSheet("color: #9aa3ad")
        self.warnings = QLabel()
        self.warnings.setWordWrap(True)
        self.warnings.setStyleSheet("color: #e0b86a")
        self.warnings.hide()

        # Surface library
        self.surface_list = QListWidget()
        self.surface_list.setMaximumHeight(150)
        self.surface_editor = SurfaceEditor()
        surfaces = QGroupBox("Surface library")
        grid = QGridLayout(surfaces)
        grid.addWidget(self.surface_list, 0, 0, 4, 1)
        self.add_surface = QPushButton("Add")
        self.rename_surface = QPushButton("Rename…")
        self.remove_surface = QPushButton("Remove")
        self.import_surface_sets = QPushButton("Import sets…")
        for i, button in enumerate((self.add_surface, self.rename_surface, self.remove_surface,
                                    self.import_surface_sets)):
            grid.addWidget(button, i, 1)
        grid.addWidget(self.surface_editor, 4, 0, 1, 2)

        # Biomes
        self.biome_list = QListWidget()
        self.biome_list.setMaximumHeight(150)
        self.biome_list.setToolTip("Priority order: a later biome covers the earlier ones where its rule applies")
        self.biome_editor = BiomeEditor()
        biomes = QGroupBox("Biomes (later in the list wins)")
        grid = QGridLayout(biomes)
        grid.addWidget(self.biome_list, 0, 0, 5, 1)
        self.add_biome = QPushButton("Add")
        self.rename_biome = QPushButton("Rename…")
        self.remove_biome = QPushButton("Remove")
        self.biome_up = QPushButton("Up")
        self.biome_down = QPushButton("Down")
        for i, button in enumerate((self.add_biome, self.rename_biome, self.remove_biome, self.biome_up,
                                    self.biome_down)):
            grid.addWidget(button, i, 1)
        grid.addWidget(self.biome_editor, 5, 0, 1, 2)

        # Terrain blending and shader effects
        blending = QGroupBox("Blending")
        form = QFormLayout(blending)
        self.slope_radius = QDoubleSpinBox()
        self.slope_radius.setRange(0.0, 1000.0)
        self.slope_radius.setSuffix(" m")
        self.slope_radius.setKeyboardTracking(False)
        self.slope_radius.setToolTip("Slope is measured over this distance; larger values ignore small bumps")
        self.paint_softness = QDoubleSpinBox()
        self.paint_softness.setRange(0.0, 10000.0)
        self.paint_softness.setSuffix(" m")
        self.paint_softness.setKeyboardTracking(False)
        self.paint_softness.setToolTip("Painted biome borders fade over about this distance")
        self.double_sided = QCheckBox("Double-sided")
        self.double_sided.setToolTip("Render back faces too (off for normal terrain)")
        self.terrain_setup = QPushButton("Terrain setup wizard…")
        self.terrain_setup.setToolTip("Choose a terrain type, tune biome thresholds and assign surface textures")
        self.save_preset = QPushButton("Save preset…")
        self.load_preset = QPushButton("Load preset…")
        self.fit = QPushButton("Fit biome heights to the heightmap")
        self.fit.setToolTip("Place water, shore and snow levels of the default biomes from the height distribution")
        form.addRow("Slope radius", self.slope_radius)
        form.addRow("Paint softness", self.paint_softness)
        form.addRow(self.double_sided)
        form.addRow(self.terrain_setup)
        preset_row = QHBoxLayout()
        preset_row.addWidget(self.save_preset)
        preset_row.addWidget(self.load_preset)
        form.addRow(preset_row)
        form.addRow(self.fit)

        metadata = QGroupBox("Surface metadata")
        metadata_form = QVBoxLayout(metadata)
        self.terrain_porosity_enabled = QCheckBox("Export per-surface porosity descriptors")
        self.terrain_porosity_enabled.setToolTip(
            "Exports dimensionless porosity values as descriptive metadata; it does not change rendering or physics")
        metadata_form.addWidget(self.terrain_porosity_enabled)

        effects = QGroupBox("Terrain shader settings")
        effects_form = QFormLayout(effects)
        self.terrain_shader_version = QComboBox()
        self.terrain_shader_version.addItem("Legacy layered profile (2.0.0)", "2.0.0")
        self.terrain_shader_version.addItem("AO, height and parallax profile (2.1.0)", "2.1.0")
        self.terrain_shader_version.addItem("Soft transitions profile (2.2.0)", "2.2.0")
        self.terrain_shader_version.setToolTip(
            "Choose 2.1.0 for advanced layer data or 2.2.0 to add per-layer Blend Softness")
        self.auto_upgrade_shader = QCheckBox("Automatically upgrade the legacy profile for advanced settings")
        self.auto_upgrade_shader.setToolTip(
            "Opt in for this material while the editor is open. Upgrades to 2.1.0 for advanced settings or 2.2.0 "
            "when per-layer Blend Softness is used.")
        self.shader_upgrade_status = QLabel()
        self.shader_upgrade_status.setWordWrap(True)
        self.height_blend = QCheckBox("Blend surfaces by height")
        self.height_blend.setToolTip("Use height maps to choose the visible surface at layer transitions")
        self.height_blend_transition = QDoubleSpinBox()
        self.height_blend_transition.setRange(0.001, 1.0)
        self.height_blend_transition.setDecimals(4)
        self.height_blend_transition.setSingleStep(0.01)
        self.height_blend_transition.setToolTip("Width of the height blend transition")
        self.height_blend_strength = QDoubleSpinBox()
        self.height_blend_strength.setRange(0.0, 1.0)
        self.height_blend_strength.setDecimals(2)
        self.height_blend_strength.setSingleStep(0.05)
        self.parallax_mode = QComboBox()
        self.parallax_mode.addItem("Off", "NONE")
        self.parallax_mode.addItem("Parallax", "PARALLAX")
        self.parallax_mode.addItem("Parallax occlusion", "PARALLAX_OCCLUSION")
        self.parallax_min_steps = QSpinBox()
        self.parallax_min_steps.setRange(1, 256)
        self.parallax_max_steps = QSpinBox()
        self.parallax_max_steps.setRange(1, 256)
        self.parallax_min_steps.setToolTip("Minimum parallax-occlusion ray-march steps")
        self.parallax_max_steps.setToolTip("Maximum parallax-occlusion ray-march steps")
        effects_form.addRow("Terrain shader profile", self.terrain_shader_version)
        effects_form.addRow(self.auto_upgrade_shader)
        effects_form.addRow(self.shader_upgrade_status)
        effects_form.addRow(self.height_blend)
        effects_form.addRow("Transition width", self.height_blend_transition)
        effects_form.addRow("Blend strength", self.height_blend_strength)
        effects_form.addRow("Parallax mode", self.parallax_mode)
        effects_form.addRow("POM minimum steps", self.parallax_min_steps)
        effects_form.addRow("POM maximum steps", self.parallax_max_steps)

        self_shadow = QGroupBox("Parallax self-shadow")
        self_shadow_form = QFormLayout(self_shadow)
        self.self_shadow_enabled = QCheckBox("Export self-shadow settings")
        self.self_shadow_strength = QDoubleSpinBox()
        self.self_shadow_strength.setRange(0.0, 1.0)
        self.self_shadow_strength.setDecimals(3)
        self.self_shadow_bias = QDoubleSpinBox()
        self.self_shadow_bias.setRange(0.0, 0.1)
        self.self_shadow_bias.setDecimals(5)
        self.self_shadow_minimum_light_z = QDoubleSpinBox()
        self.self_shadow_minimum_light_z.setDecimals(6)
        self.self_shadow_minimum_light_z.setRange(0.000001, 1.0)
        self.self_shadow_min_steps = QSpinBox()
        self.self_shadow_min_steps.setRange(1, 256)
        self.self_shadow_max_steps = QSpinBox()
        self.self_shadow_max_steps.setRange(1, 256)
        self_shadow_note = QLabel(
            "Requires parallax occlusion. Detailed preview renders self-shadow without anti-tiling, "
            "stochastic sampling, or triplanar projection.")
        self_shadow_note.setWordWrap(True)
        self_shadow_form.addRow(self.self_shadow_enabled)
        self_shadow_form.addRow("Strength", self.self_shadow_strength)
        self_shadow_form.addRow("Bias", self.self_shadow_bias)
        self_shadow_form.addRow("Minimum light Z", self.self_shadow_minimum_light_z)
        self_shadow_form.addRow("Minimum steps", self.self_shadow_min_steps)
        self_shadow_form.addRow("Maximum steps", self.self_shadow_max_steps)
        self_shadow_form.addRow(self_shadow_note)

        displacement = QGroupBox("Material displacement")
        displacement_form = QFormLayout(displacement)
        self.displacement_enabled = QCheckBox("Enable geometric displacement")
        self.displacement_texture = TexturePicker("Choose displacement texture", allow_scalar=True,
                                                  allow_color=False)
        self.displacement_texture.encoding.hide()
        self.displacement_channel = QComboBox()
        self.displacement_channel.addItems(["R", "G", "B", "A"])
        self.displacement_invert = QCheckBox("Invert selected channel")
        self.displacement_scale = QDoubleSpinBox()
        self.displacement_scale.setDecimals(5)
        self.displacement_scale.setRange(0.0, 1000.0)
        self.displacement_reference = QDoubleSpinBox()
        self.displacement_reference.setDecimals(5)
        self.displacement_reference.setRange(0.0, 1.0)
        self.displacement_maximum = QDoubleSpinBox()
        self.displacement_maximum.setDecimals(5)
        self.displacement_maximum.setRange(0.0, 1000.0)
        self.displacement_subdivision = QSpinBox()
        self.displacement_subdivision.setRange(0, 8)
        self.displacement_geometry_state = QComboBox()
        self.displacement_geometry_state.addItem("Base geometry", "BASE")
        self.displacement_geometry_state.addItem("Already baked", "DISPLACEMENT_BAKED")
        self.displacement_note = QLabel(
            "Detailed preview checks selected tile boundaries and has a triangle budget. "
            "Displacement follows each base triangle's normal and may open gaps within uneven terrain. "
            "Collision geometry is not changed. Disable displacement for already baked geometry.")
        self.displacement_note.setWordWrap(True)
        displacement_form.addRow(self.displacement_enabled)
        displacement_form.addRow("Texture", self.displacement_texture)
        displacement_form.addRow("Channel", self.displacement_channel)
        displacement_form.addRow(self.displacement_invert)
        displacement_form.addRow("Scale (m)", self.displacement_scale)
        displacement_form.addRow("Reference height", self.displacement_reference)
        displacement_form.addRow("Maximum displacement (m)", self.displacement_maximum)
        displacement_form.addRow("Subdivision level", self.displacement_subdivision)
        displacement_form.addRow("Geometry state", self.displacement_geometry_state)
        displacement_form.addRow(self.displacement_note)

        distance_lod = QGroupBox("Material distance LOD")
        distance_layout = QVBoxLayout(distance_lod)
        self.distance_lod_status = QLabel()
        self.distance_lod_status.setWordWrap(True)
        self.distance_lod_edit = QPushButton("Configure distance bands...")
        distance_layout.addWidget(self.distance_lod_status)
        distance_layout.addWidget(self.distance_lod_edit)

        layout = QVBoxLayout(self)
        layout.addWidget(intro)
        layout.addWidget(self.warnings)
        layout.addWidget(biomes)
        layout.addWidget(surfaces)
        layout.addWidget(metadata)
        layout.addWidget(blending)
        layout.addWidget(effects)
        layout.addWidget(self_shadow)
        layout.addWidget(displacement)
        layout.addWidget(distance_lod)
        layout.addStretch(1)

        self.surface_list.currentRowChanged.connect(self._show_surface)
        self.biome_list.currentRowChanged.connect(self._show_biome)
        self.surface_editor.changed.connect(self._surface_edited)
        self.surface_editor.terrain_requested.connect(self.terrain_preview_requested)
        self.surface_editor.large_preview_requested.connect(self.surface_preview_requested)
        self.surface_editor.height_blend_preview_requested.connect(self.height_blend_preview_requested)
        self.biome_editor.changed.connect(self._biome_edited)
        self.add_surface.clicked.connect(self._add_surface)
        self.import_surface_sets.clicked.connect(self._import_surface_sets)
        self.rename_surface.clicked.connect(self._rename_surface)
        self.remove_surface.clicked.connect(self._remove_surface)
        self.add_biome.clicked.connect(self._add_biome)
        self.rename_biome.clicked.connect(self._rename_biome)
        self.remove_biome.clicked.connect(self._remove_biome)
        self.biome_up.clicked.connect(lambda: self._move_biome(-1))
        self.biome_down.clicked.connect(lambda: self._move_biome(1))
        for spin in (self.slope_radius, self.paint_softness):
            spin.valueChanged.connect(self._global_edited)
        self.double_sided.toggled.connect(self._global_edited)
        self.terrain_shader_version.currentIndexChanged.connect(self._global_edited)
        self.auto_upgrade_shader.toggled.connect(self._auto_upgrade_toggled)
        self.height_blend.toggled.connect(self._global_edited)
        self.terrain_porosity_enabled.toggled.connect(self._global_edited)
        for spin in (self.height_blend_transition, self.height_blend_strength,
                     self.parallax_min_steps, self.parallax_max_steps):
            spin.valueChanged.connect(self._global_edited)
        self.parallax_mode.currentIndexChanged.connect(self._global_edited)
        self.self_shadow_enabled.toggled.connect(self._self_shadow_edited)
        for spin in (self.self_shadow_strength, self.self_shadow_bias, self.self_shadow_minimum_light_z,
                     self.self_shadow_min_steps, self.self_shadow_max_steps):
            spin.valueChanged.connect(self._self_shadow_edited)
        self.displacement_enabled.toggled.connect(self._displacement_edited)
        self.displacement_texture.changed.connect(self._displacement_edited)
        self.displacement_channel.currentIndexChanged.connect(self._displacement_edited)
        self.displacement_invert.toggled.connect(self._displacement_edited)
        for spin in (self.displacement_scale, self.displacement_reference, self.displacement_maximum,
                     self.displacement_subdivision):
            spin.valueChanged.connect(self._displacement_edited)
        self.displacement_geometry_state.currentIndexChanged.connect(self._displacement_edited)
        self.distance_lod_edit.clicked.connect(self._edit_distance_lod)
        self.fit.clicked.connect(self.fit_requested)
        self.terrain_setup.clicked.connect(self.terrain_setup_requested)
        self.save_preset.clicked.connect(self.save_preset_requested)
        self.load_preset.clicked.connect(self.load_preset_requested)
        self.set_material(self._material)

    # ------------------------------------------------------------ public
    def set_material(self, material: TerrainMaterial) -> None:
        self._material = material
        self.surface_editor.set_physical_materials(material.physical_materials)
        self._loading = True
        self.auto_upgrade_shader.setChecked(False)
        self.shader_upgrade_status.setText("")
        self.slope_radius.setValue(material.slope_radius_m)
        self.paint_softness.setValue(material.paint_softness_m)
        self.double_sided.setChecked(material.double_sided)
        self.terrain_porosity_enabled.setChecked(material.terrain_porosity_enabled)
        if self._unknown_shader_version is not None:
            self.terrain_shader_version.removeItem(
                self.terrain_shader_version.findData(self._unknown_shader_version))
            self._unknown_shader_version = None
        version_index = self.terrain_shader_version.findData(material.terrain_shader_version)
        if version_index < 0:
            self._unknown_shader_version = material.terrain_shader_version
            self.terrain_shader_version.addItem(
                f"Unsupported profile ({material.terrain_shader_version})", material.terrain_shader_version)
            version_index = self.terrain_shader_version.count() - 1
        self.terrain_shader_version.setCurrentIndex(version_index)
        self.height_blend.setChecked(material.height_blend_enabled)
        self.height_blend_transition.setValue(material.height_blend_transition)
        self.height_blend_strength.setValue(material.height_blend_strength)
        if self._unknown_parallax_mode is not None:
            self.parallax_mode.removeItem(self.parallax_mode.findData(self._unknown_parallax_mode))
            self._unknown_parallax_mode = None
        mode_index = self.parallax_mode.findData(material.parallax_mode)
        if mode_index < 0:
            self._unknown_parallax_mode = material.parallax_mode
            self.parallax_mode.addItem(f"Unsupported mode ({material.parallax_mode})", material.parallax_mode)
            mode_index = self.parallax_mode.count() - 1
        self.parallax_mode.setCurrentIndex(mode_index)
        self.parallax_min_steps.setValue(material.parallax_min_steps)
        self.parallax_max_steps.setValue(material.parallax_max_steps)
        shadow = material.parallax_self_shadow
        self.self_shadow_enabled.setChecked(shadow.enabled)
        self.self_shadow_strength.setValue(shadow.strength)
        self.self_shadow_bias.setValue(shadow.bias)
        self.self_shadow_minimum_light_z.setValue(shadow.minimum_light_z)
        self.self_shadow_min_steps.setValue(shadow.min_steps)
        self.self_shadow_max_steps.setValue(shadow.max_steps)
        displacement = material.displacement
        self.displacement_enabled.setChecked(displacement.enabled)
        self.displacement_texture.set_path(displacement.path)
        self.displacement_channel.setCurrentIndex(displacement.channel)
        self.displacement_invert.setChecked(displacement.invert)
        self.displacement_scale.setValue(displacement.scale_meters)
        self.displacement_reference.setValue(displacement.reference_height)
        self.displacement_maximum.setValue(displacement.max_displacement_meters)
        self.displacement_subdivision.setValue(displacement.subdivision_level)
        self.displacement_geometry_state.setCurrentIndex(
            self.displacement_geometry_state.findData(displacement.geometry_state))
        self._update_distance_lod_status()
        self._loading = False
        self._refresh_lists(0, 0)

    def material(self) -> TerrainMaterial:
        return self._material

    def set_tile_size(self, metres: float) -> None:
        self._tile_size = metres
        self._update_repeat_info()

    def set_warnings(self, lines: list[str]) -> None:
        self.warnings.setText("\n".join(lines))
        self.warnings.setVisible(bool(lines))

    def refresh(self) -> None:
        """Reload after the material was changed elsewhere (fit, paint)."""
        self.surface_editor.set_physical_materials(self._material.physical_materials)
        self._update_distance_lod_status()
        self._refresh_lists(self.surface_list.currentRow(), self.biome_list.currentRow())

    def _update_distance_lod_status(self) -> None:
        settings = self._material.distance_lod
        state = f"Enabled ({len(settings.bands)} bands)" if settings.enabled else "Disabled"
        self.distance_lod_status.setText(f"{state}. The AWT preview does not apply distance LOD.")

    def _edit_distance_lod(self) -> None:
        dialog = DistanceLodDialog(self._material.distance_lod, self)
        if dialog.exec() == QDialog.DialogCode.Accepted:
            assert dialog.result_settings is not None
            self._material.distance_lod = dialog.result_settings
            self._update_distance_lod_status()
            self.changed.emit()

    # ------------------------------------------------------------ lists
    def _refresh_lists(self, surface_row: int, biome_row: int) -> None:
        self._loading = True
        self.surface_list.clear()
        for surface in self._material.surfaces:
            self.surface_list.addItem(surface.name)
            self.surface_list.item(self.surface_list.count() - 1).setIcon(swatch(surface.color))
        self.biome_list.clear()
        for i, biome in enumerate(self._material.biomes):
            label = f"{biome.name}   ({', '.join(biome.surface_names())}){'' if biome.auto else '  · paint only'}"
            self.biome_list.addItem(label)
            self.biome_list.item(i).setIcon(swatch(biome.color))
        self._loading = False
        self.surface_list.setCurrentRow(max(0, min(surface_row, self.surface_list.count() - 1)))
        self.biome_list.setCurrentRow(max(0, min(biome_row, self.biome_list.count() - 1)))
        self._show_surface(self.surface_list.currentRow())
        self._show_biome(self.biome_list.currentRow())

    def _show_surface(self, row: int) -> None:
        if self._loading or not 0 <= row < len(self._material.surfaces):
            return
        self._loading = True
        self.surface_editor.set_surface(self._material.surfaces[row])
        self._loading = False
        self._update_repeat_info()
        self.surface_selected.emit(self._material.surfaces[row])

    def _show_biome(self, row: int) -> None:
        if self._loading or not 0 <= row < len(self._material.biomes):
            return
        self._loading = True
        self.biome_editor.set_biome(self._material.biomes[row], self._material.surface_names(), row == 0)
        self._loading = False
        self.biome_up.setEnabled(row > 0)
        self.biome_down.setEnabled(row < len(self._material.biomes) - 1)

    def _update_repeat_info(self) -> None:
        row = self.surface_list.currentRow()
        if self._tile_size <= 0 or not 0 <= row < len(self._material.surfaces):
            self.surface_editor.repeat_info.setText("")
            return
        scale = self._material.uv_scale(self._tile_size, [self._material.surfaces[row]])[0]
        self.surface_editor.repeat_info.setText(
            f"{scale:g}× per {self._tile_size:g} m tile = {self._tile_size / scale:.2f} m")

    # ------------------------------------------------------------ edits
    def _emit(self) -> None:
        if not self._loading:
            self._auto_upgrade_if_needed()
            self.changed.emit()

    def _surface_edited(self, field: str) -> None:
        row = self.surface_list.currentRow()
        if self._loading or not 0 <= row < len(self._material.surfaces):
            return
        surface = self._material.surfaces[row]
        self.surface_editor.apply(surface, field)
        self.surface_selected.emit(surface)
        self.surface_list.item(row).setIcon(swatch(surface.color))
        self._update_repeat_info()
        self._emit()

    def _biome_edited(self) -> None:
        row = self.biome_list.currentRow()
        if self._loading or not 0 <= row < len(self._material.biomes):
            return
        biome = self._material.biomes[row]
        self.biome_editor.apply(biome)
        item = self.biome_list.item(row)
        item.setIcon(swatch(biome.color))
        item.setText(f"{biome.name}   ({', '.join(biome.surface_names())}){'' if biome.auto else '  · paint only'}")
        self._emit()

    def _global_edited(self) -> None:
        if self._loading:
            return
        controls = {
            self.slope_radius: ("slope_radius_m", self.slope_radius.value),
            self.paint_softness: ("paint_softness_m", self.paint_softness.value),
            self.double_sided: ("double_sided", self.double_sided.isChecked),
            self.terrain_porosity_enabled: ("terrain_porosity_enabled",
                                             self.terrain_porosity_enabled.isChecked),
            self.terrain_shader_version: ("terrain_shader_version", self.terrain_shader_version.currentData),
            self.height_blend: ("height_blend_enabled", self.height_blend.isChecked),
            self.height_blend_transition: ("height_blend_transition", self.height_blend_transition.value),
            self.height_blend_strength: ("height_blend_strength", self.height_blend_strength.value),
            self.parallax_mode: ("parallax_mode", self.parallax_mode.currentData),
            self.parallax_min_steps: ("parallax_min_steps", self.parallax_min_steps.value),
            self.parallax_max_steps: ("parallax_max_steps", self.parallax_max_steps.value),
        }
        name, value = controls[self.sender()]
        setattr(self._material, name, value())
        if name == "terrain_shader_version" and value() == "2.0.0" and self.auto_upgrade_shader.isChecked():
            self.auto_upgrade_shader.setChecked(False)
            self.shader_upgrade_status.setText("Automatic upgrade disabled because you selected the legacy profile.")
        self._emit()

    def _self_shadow_edited(self) -> None:
        if self._loading:
            return
        controls = {
            self.self_shadow_enabled: ("enabled", self.self_shadow_enabled.isChecked),
            self.self_shadow_strength: ("strength", self.self_shadow_strength.value),
            self.self_shadow_bias: ("bias", self.self_shadow_bias.value),
            self.self_shadow_minimum_light_z: ("minimum_light_z", self.self_shadow_minimum_light_z.value),
            self.self_shadow_min_steps: ("min_steps", self.self_shadow_min_steps.value),
            self.self_shadow_max_steps: ("max_steps", self.self_shadow_max_steps.value),
        }
        name, value = controls[self.sender()]
        setattr(self._material.parallax_self_shadow, name, value())
        self._emit()

    def _displacement_edited(self) -> None:
        if self._loading:
            return
        controls = {
            self.displacement_enabled: ("enabled", self.displacement_enabled.isChecked),
            self.displacement_texture: ("path", self.displacement_texture.path),
            self.displacement_channel: ("channel", self.displacement_channel.currentIndex),
            self.displacement_invert: ("invert", self.displacement_invert.isChecked),
            self.displacement_scale: ("scale_meters", self.displacement_scale.value),
            self.displacement_reference: ("reference_height", self.displacement_reference.value),
            self.displacement_maximum: ("max_displacement_meters", self.displacement_maximum.value),
            self.displacement_subdivision: ("subdivision_level", self.displacement_subdivision.value),
            self.displacement_geometry_state: ("geometry_state", self.displacement_geometry_state.currentData),
        }
        name, value = controls[self.sender()]
        setattr(self._material.displacement, name, value())
        self._emit()

    def _auto_upgrade_toggled(self, enabled: bool) -> None:
        if self._loading:
            return
        if enabled:
            self.shader_upgrade_status.setText("Automatic upgrade is enabled for this material in this session.")
            if self._auto_upgrade_if_needed():
                self._emit()
        else:
            self.shader_upgrade_status.setText("")

    def _auto_upgrade_if_needed(self) -> bool:
        material = self._material
        if not self.auto_upgrade_shader.isChecked():
            return False
        if material.terrain_shader_version not in ("2.0.0", "2.1.0", "2.2.0"):
            self.shader_upgrade_status.setText("Automatic upgrade unavailable for an unsupported profile.")
            return False
        if (material.unknown_terrain_shader_settings
                or material.parallax_mode not in ("NONE", "PARALLAX", "PARALLAX_OCCLUSION")):
            self.shader_upgrade_status.setText("Automatic upgrade unavailable for unsupported shader settings.")
            return False
        if not material.has_advanced_shader_features():
            return False
        target_version = (
            "2.2.0" if any(surface.blend_softness > 0.0 for surface in material.surfaces)
            else "2.1.0"
        )
        if (material.terrain_shader_version == target_version
                or material.terrain_shader_version == "2.2.0"
                or (material.terrain_shader_version == "2.1.0" and target_version == "2.1.0")):
            return False
        previous_version = material.terrain_shader_version
        material.terrain_shader_version = target_version
        self._loading = True
        self.terrain_shader_version.setCurrentIndex(self.terrain_shader_version.findData(target_version))
        self._loading = False
        self.shader_upgrade_status.setText(
            f"Upgraded the terrain shader profile from {previous_version} to {target_version}.")
        return True

    def _ask_name(self, title: str, current: str, taken: list[str]) -> str | None:
        name, ok = QInputDialog.getText(self, title, "Name:", text=current)
        name = name.strip()
        if not ok or not name or name == current:
            return None
        if name in taken:
            QMessageBox.warning(self, title, f"'{name}' is already used.")
            return None
        return name

    @staticmethod
    def _unique(base: str, taken: list[str]) -> str:
        index = 1
        while f"{base}_{index}" in taken:
            index += 1
        return f"{base}_{index}"

    def _add_surface(self) -> None:
        if len(self._material.surfaces) >= MAX_SURFACES:
            QMessageBox.information(self, "Add surface", f"The library holds at most {MAX_SURFACES} surfaces.")
            return
        self._material.surfaces.append(Surface(self._unique("surface", self._material.surface_names())))
        self._refresh_lists(len(self._material.surfaces) - 1, self.biome_list.currentRow())
        self._emit()

    def _import_surface_sets(self) -> None:
        settings = QSettings()
        directory = QFileDialog.getExistingDirectory(
            self, "Import material sets from directory", settings.value("last_texture_dir", ""))
        if not directory:
            return
        settings.setValue("last_texture_dir", directory)
        dialog = MaterialSetImportDialog(directory, self._material, self)
        if dialog.exec() != QDialog.DialogCode.Accepted:
            return
        if dialog.scan is None:
            QMessageBox.warning(self, "Import material sets", "The directory scan is no longer available.")
            return
        try:
            result = apply_material_sets(
                self._material, dialog.scan, dialog.selected_names, dialog.conflict_choices,
                dialog.update_existing)
        except (OSError, ValueError) as error:
            QMessageBox.warning(self, "Import material sets", str(error))
            return
        if not result["added"] and not result["updated"]:
            return
        self._refresh_lists(self.surface_list.currentRow(), self.biome_list.currentRow())
        self._emit()
        QMessageBox.information(
            self, "Import material sets",
            f"Added {result['added']} surfaces; updated {result['updated']}; "
            f"preserved {result['skipped']} existing surfaces.")

    def _rename_surface(self) -> None:
        row = self.surface_list.currentRow()
        if not 0 <= row < len(self._material.surfaces):
            return
        old = self._material.surfaces[row].name
        new = self._ask_name("Rename surface", old, self._material.surface_names())
        if new:
            self._material.rename_surface(old, new)
            self._refresh_lists(row, self.biome_list.currentRow())
            self._emit()

    def _remove_surface(self) -> None:
        row = self.surface_list.currentRow()
        if not 0 <= row < len(self._material.surfaces):
            return
        name = self._material.surfaces[row].name
        users = [b.name for b in self._material.biomes if name in b.surface_names()]
        if any(road.surface == name for road in self._material.roads):
            QMessageBox.warning(self, "Remove surface", f"'{name}' is used by a road. Change the road surface first.")
            return
        paint = self._material.surface_paint
        painted = paint is not None and bool((paint == row).any())
        impacts = []
        if users:
            impacts.append(f"remove it from {', '.join(users)}")
        if painted:
            impacts.append("clear its surface paint")
        if impacts and QMessageBox.question(self, "Remove surface",
                                           f"Removing '{name}' will {' and '.join(impacts)}. Continue?") \
                != QMessageBox.StandardButton.Yes:
            return
        try:
            self._material.remove_surface(name)
        except ValueError as error:
            QMessageBox.warning(self, "Remove surface", str(error))
            return
        self._refresh_lists(row, self.biome_list.currentRow())
        self._emit()

    def _add_biome(self) -> None:
        if len(self._material.biomes) >= MAX_BIOMES:
            QMessageBox.information(self, "Add biome", f"At most {MAX_BIOMES} biomes are supported.")
            return
        name = self._unique("biome", [b.name for b in self._material.biomes])
        self._material.biomes.append(Biome(name, [200, 80, 160], [BiomeSurface(self._material.surfaces[0].name)],
                                           auto=False))
        self._refresh_lists(self.surface_list.currentRow(), len(self._material.biomes) - 1)
        self._emit()

    def _rename_biome(self) -> None:
        row = self.biome_list.currentRow()
        if not 0 <= row < len(self._material.biomes):
            return
        biome = self._material.biomes[row]
        new = self._ask_name("Rename biome", biome.name, [b.name for b in self._material.biomes])
        if new:
            biome.name = new
            self._refresh_lists(self.surface_list.currentRow(), row)
            self._emit()

    def _remove_biome(self) -> None:
        row = self.biome_list.currentRow()
        if not 0 <= row < len(self._material.biomes):
            return
        try:
            self._material.remove_biome(row)
        except ValueError as error:
            QMessageBox.warning(self, "Remove biome", str(error))
            return
        self._refresh_lists(self.surface_list.currentRow(), row)
        self._emit()

    def _move_biome(self, step: int) -> None:
        row = self.biome_list.currentRow()
        target = row + step
        if not (0 <= row < len(self._material.biomes) and 0 <= target < len(self._material.biomes)):
            return
        self._material.move_biome(row, target)
        self._refresh_lists(self.surface_list.currentRow(), target)
        self._emit()
