import json
import os
import tempfile
import unittest

import numpy as np
from PIL import Image

from awt.material import MacroColorSettings, MacroNormalSettings, PhysicalMaterial, TerrainMaterial
from awt.roads import Road
from awt.terrain_presets import PRESET_VERSION, list_presets, load_preset, save_preset
from awt.terrain_setup import apply_profile


class TerrainSetupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.heights = np.linspace(-20.0, 900.0, 10000, dtype=np.float32).reshape(100, 100)

    def test_profiles_fit_known_biome_bands_and_keep_surface_assets(self):
        material = TerrainMaterial()
        texture = os.path.join(self.tmp.name, "grass.png")
        Image.new("RGB", (4, 4), (70, 120, 45)).save(texture)
        material.surface("grass").albedo = texture

        levels = apply_profile(material, self.heights, "alpine")

        mountains = next(biome for biome in material.biomes if biome.name == "mountains")
        self.assertAlmostEqual(mountains.height.min, levels["snow_start_m"])
        self.assertEqual(material.surface("grass").albedo, texture)
        material.validate()

    def test_arid_profile_uses_sand_and_places_snow_above_the_heightmap(self):
        material = TerrainMaterial()

        levels = apply_profile(material, self.heights, "arid")

        self.assertEqual(material.biomes[0].surfaces[0].surface, "sand")
        self.assertGreater(levels["snow_start_m"], float(self.heights.max()))
        material.validate_rules()

    def test_preset_copies_textures_and_excludes_map_specific_paint(self):
        material = TerrainMaterial()
        texture = os.path.join(self.tmp.name, "albedo.png")
        Image.new("RGB", (8, 8), (45, 80, 120)).save(texture)
        material.surface("grass").albedo = texture
        material.ensure_paint(8, 8)
        material.paint[0, 0] = 1
        material.ensure_surface_paint(8, 8)
        material.surface_paint[0, 0] = 1
        material.physical_materials.append(PhysicalMaterial("Ground", 0.6, 0.1))
        material.surface("grass").physical_material_id = material.physical_materials[0].id
        material.ensure_physical_paint(8, 8)
        material.physical_paint[0, 0] = 0
        material.roads = [Road("soil", 4, 2, [[0, 0, 1], [7, 7, 2]])]
        material.biomes[0].noise = 0.65
        material.triplanar.enabled = True
        material.triplanar.scale = 1.5
        material.surface("grass").triplanar_scale = 0.75

        folder = save_preset(os.path.join(self.tmp.name, "presets"), "Alpine World", material)
        presets = list_presets(os.path.dirname(folder))
        loaded = load_preset(os.path.dirname(folder), presets[0][1])

        copied = loaded.surface("grass").albedo
        self.assertTrue(copied.startswith(os.path.join(folder, "textures")))
        self.assertTrue(os.path.isfile(copied))
        self.assertIsNone(loaded.paint)
        self.assertIsNone(loaded.surface_paint)
        self.assertIsNone(loaded.physical_paint)
        self.assertEqual(loaded.roads, [])
        self.assertEqual(loaded.physical_materials, material.physical_materials)
        self.assertEqual(loaded.surface("grass").physical_material_id,
                         material.surface("grass").physical_material_id)
        self.assertEqual(loaded.surface_names(), material.surface_names())
        self.assertEqual(loaded.surface("grass").id, material.surface("grass").id)
        self.assertEqual(loaded.biomes[0].surface_names(), material.biomes[0].surface_names())
        self.assertEqual(loaded.biomes[0].noise, 0.65)
        self.assertTrue(loaded.triplanar.enabled)
        self.assertEqual(loaded.triplanar.scale, 1.5)
        self.assertEqual(loaded.surface("grass").triplanar_scale, 0.75)
        with open(os.path.join(folder, "preset.json"), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["version"], PRESET_VERSION)

    def test_advanced_shader_settings_round_trip_in_preset_version_nine(self):
        material = TerrainMaterial()
        texture = os.path.join(self.tmp.name, "height.png")
        Image.fromarray(np.full((4, 4), 128, np.uint8)).save(texture)
        surface = material.surface("grass")
        surface.height_map.path = texture
        surface.height_scale = 0.35
        surface.ao_strength = 0.6
        material.height_blend_enabled = True
        material.parallax_mode = "PARALLAX"
        material.triplanar.enabled = True
        material.triplanar.scale = 1.25
        material.triplanar.blend_power = 3
        material.triplanar.offset = [0.2, -0.3]
        surface.triplanar_scale = 0.8
        folder = save_preset(os.path.join(self.tmp.name, "presets"), "Layered", material)
        with open(os.path.join(folder, "preset.json"), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["version"], PRESET_VERSION)
        loaded = load_preset(os.path.dirname(folder), "layered")
        self.assertTrue(loaded.height_blend_enabled)
        self.assertEqual(loaded.parallax_mode, "PARALLAX")
        self.assertEqual(loaded.surface("grass").height_scale, 0.35)
        self.assertEqual(loaded.surface("grass").ao_strength, 0.6)
        self.assertTrue(loaded.triplanar.enabled)
        self.assertEqual(loaded.triplanar.scale, 1.25)
        self.assertEqual(loaded.triplanar.blend_power, 3)
        self.assertEqual(loaded.triplanar.offset, [0.2, -0.3])
        self.assertEqual(loaded.surface("grass").triplanar_scale, 0.8)
        self.assertTrue(loaded.surface("grass").height_map.path.startswith(os.path.join(folder, "textures")))

    def test_per_map_gpu_encodings_round_trip_in_preset_version_nine(self):
        material = TerrainMaterial()
        material.surface("grass").gpu_encodings = {"albedo": "BC7", "height": "RGBA8"}
        folder = save_preset(os.path.join(self.tmp.name, "presets"), "GPU", material)
        with open(os.path.join(folder, "preset.json"), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["version"], PRESET_VERSION)
        loaded = load_preset(os.path.dirname(folder), "gpu")
        self.assertEqual(loaded.surface("grass").gpu_encodings, {"albedo": "BC7", "height": "RGBA8"})

    def test_macro_maps_are_packaged_and_macro_normal_bc5_bytes_are_preserved(self):
        from adm_blender.core import gputex

        macro_color_path = os.path.join(self.tmp.name, "macro-color.png")
        Image.new("RGB", (8, 8), (90, 130, 170)).save(macro_color_path)
        normal_pixels = np.full((8, 8, 4), (128, 128, 255, 255), dtype=np.uint8)
        normal_bytes, _kind = gputex.encode(
            normal_pixels, gputex.MIME_DDS, "BC5", srgb=False, mipmaps=True)
        macro_normal_path = os.path.join(self.tmp.name, "macro-normal.dds")
        with open(macro_normal_path, "wb") as handle:
            handle.write(normal_bytes)
        material = TerrainMaterial(
            macro_color=MacroColorSettings(path=macro_color_path),
            macro_normal=MacroNormalSettings(
                path=macro_normal_path, projection="SHARED_WORLD_XZ", origin=[20.0, -5.0]))

        folder = save_preset(os.path.join(self.tmp.name, "presets"), "Macro Terrain", material)
        loaded = load_preset(os.path.dirname(folder), "macro-terrain")

        self.assertEqual(loaded.macro_color.projection, "LOCAL_UV")
        self.assertTrue(loaded.macro_color.path.startswith(os.path.join(folder, "textures")))
        self.assertEqual(loaded.macro_normal.projection, "SHARED_WORLD_XZ")
        self.assertEqual(loaded.macro_normal.origin, [20.0, -5.0])
        self.assertTrue(loaded.macro_normal.path.startswith(os.path.join(folder, "textures")))
        with open(loaded.macro_normal.path, "rb") as handle:
            self.assertEqual(handle.read(), normal_bytes)
        with open(os.path.join(folder, "preset.json"), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["version"], PRESET_VERSION)

    def test_detail_maps_are_packaged_and_settings_round_trip_in_preset(self):
        material = TerrainMaterial()
        surface = material.surface("grass")
        for name, color in (("detail-albedo", (90, 130, 170)),
                            ("detail-normal", (128, 128, 255)),
                            ("detail-roughness", (80, 80, 80))):
            path = os.path.join(self.tmp.name, name + ".png")
            Image.new("RGB", (8, 8), color).save(path)
            setattr(surface.detail_maps, name.removeprefix("detail-").replace("-", ""), path)
        surface.detail_maps.scale = [8.0, 4.0]
        surface.detail_maps.offset = [0.25, -0.5]
        surface.detail_maps.albedo_strength = 0.6
        surface.detail_maps.albedo_blend_mode = "LERP"
        surface.detail_maps.normal_strength = 0.4
        surface.detail_maps.roughness_strength = 0.3
        surface.detail_maps.roughness_blend_mode = "LERP"
        surface.detail_maps.fade_start_distance = 25.0
        surface.detail_maps.fade_end_distance = 100.0
        surface.normal_strength = 0.65
        surface.blend_softness = 0.4
        material.terrain_shader_version = "2.2.0"
        material.terrain_porosity_enabled = True
        surface.porosity = 0.35

        folder = save_preset(os.path.join(self.tmp.name, "presets"), "Detail Terrain", material)
        loaded = load_preset(os.path.dirname(folder), "detail-terrain")
        details = loaded.surface("grass").detail_maps

        self.assertEqual(details.scale, [8.0, 4.0])
        self.assertEqual(details.offset, [0.25, -0.5])
        self.assertEqual(details.albedo_strength, 0.6)
        self.assertEqual(details.albedo_blend_mode, "LERP")
        self.assertEqual(details.normal_strength, 0.4)
        self.assertEqual(details.roughness_strength, 0.3)
        self.assertEqual(details.roughness_blend_mode, "LERP")
        self.assertEqual(details.fade_start_distance, 25.0)
        self.assertEqual(details.fade_end_distance, 100.0)
        self.assertEqual(loaded.surface("grass").normal_strength, 0.65)
        self.assertEqual(loaded.surface("grass").blend_softness, 0.4)
        self.assertTrue(loaded.terrain_porosity_enabled)
        self.assertEqual(loaded.surface("grass").porosity, 0.35)
        self.assertEqual(loaded.terrain_shader_version, "2.2.0")
        for path in (details.albedo, details.normal, details.roughness):
            self.assertTrue(path.startswith(os.path.join(folder, "textures")))
            self.assertTrue(os.path.isfile(path))

    def test_surface_normal_strength_validates_bounds_and_legacy_default(self):
        material = TerrainMaterial()
        material.validate()
        surface = material.surface("grass")
        for value in (-0.01, 1.01, float("nan"), True):
            with self.subTest(value=value):
                surface.normal_strength = value
                with self.assertRaisesRegex(ValueError, "normal strength"):
                    material.validate()
        surface.normal_strength = 1.0
        material.validate()

    def test_surface_blend_softness_validates_bounds_and_legacy_default(self):
        material = TerrainMaterial()
        material.validate()
        surface = material.surface("grass")
        self.assertEqual(surface.blend_softness, 0.0)
        for value in (-0.01, 1.01, float("nan"), True):
            with self.subTest(value=value):
                surface.blend_softness = value
                with self.assertRaisesRegex(ValueError, "blend softness"):
                    material.validate()
        surface.blend_softness = 0.0
        material.validate()

    def test_surface_porosity_validates_bounds_and_legacy_default(self):
        material = TerrainMaterial()
        material.validate()
        surface = material.surface("grass")
        self.assertEqual(surface.porosity, 0.0)
        self.assertFalse(material.terrain_porosity_enabled)
        for value in (-0.01, 1.01, float("nan"), True):
            with self.subTest(value=value):
                surface.porosity = value
                with self.assertRaisesRegex(ValueError, "porosity"):
                    material.validate()
        surface.porosity = 0.35
        material.terrain_porosity_enabled = True
        material.validate()
        material.terrain_porosity_enabled = "yes"
        with self.assertRaisesRegex(ValueError, "porosity enabled"):
            material.validate()

    def test_preset_rejects_texture_paths_outside_its_directory(self):
        root = os.path.join(self.tmp.name, "presets")
        folder = save_preset(root, "safe", TerrainMaterial())
        path = os.path.join(folder, "preset.json")
        with open(path, encoding="utf-8") as handle:
            document = json.load(handle)
        document["material"]["surfaces"][0]["albedo"] = "..\\outside.png"
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(document, handle)

        with self.assertRaisesRegex(ValueError, "outside its folder"):
            load_preset(root, "safe")

    def test_duplicate_preset_needs_explicit_replacement(self):
        root = os.path.join(self.tmp.name, "presets")
        save_preset(root, "Terrain", TerrainMaterial())
        with self.assertRaises(FileExistsError):
            save_preset(root, "Terrain", TerrainMaterial())

