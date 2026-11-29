import os
import math
import gc
import tempfile
import threading
import unittest
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

try:
    from PySide6.QtCore import QPoint, QPointF, Qt
    from PySide6.QtTest import QTest
    from PySide6.QtWidgets import QApplication, QDialog, QMessageBox
    from awt.gui.main_window import MainWindow
    from awt.gui.physical_material_dialog import PhysicalMaterialDialog
    from awt.gui.height_blend_preview import compose_preview
    from awt.gui.height_blend_preview import HeightBlendPreview
    from awt.gui.height_blend_preview import _compose_pbr_maps, _read_rgba
    from awt.gui.material_panel import MaterialPanel, MaterialPreview
    from awt.gui.terrain_wizard import TerrainSetupWizard
except ImportError:
    QApplication = None
    TerrainSetupWizard = None
    MainWindow = None
    PhysicalMaterialDialog = None
    QDialog = None
    MaterialPanel = None
    compose_preview = None
    HeightBlendPreview = None
    _compose_pbr_maps = None

import numpy as np

from awt.material import (Band, MacroColorSettings, MacroNormalSettings, MapSlot, PhysicalMaterial, Surface,
                          TerrainMaterial, normal_preview_array)
from awt.heightmap import Heightmap
from awt.project import PROJECT_VERSION, load_project


@unittest.skipIf(QApplication is None, "PySide6 is required for the terrain wizard test")
class TerrainWizardTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    @classmethod
    def tearDownClass(cls):
        # Release cyclic Qt/VTK preview objects on the thread that created them.
        gc.collect()

    def test_viewer_shutdown_ignores_late_worker_results(self):
        from awt.gui.viewer3d import Viewer3D, _Loader

        viewer = Viewer3D()
        loader = _Loader({}, [], 0, False, parent=viewer)
        viewer._loader = loader
        loader.loaded.connect(viewer._on_loaded)
        loader.failed.connect(viewer._on_load_failed)
        loader.finished.connect(viewer._on_finished)
        with patch("awt.gui.viewer3d.load_tiles", return_value={"faces": [], "points": []}), \
                patch.object(viewer, "_redraw") as redraw, patch.object(viewer, "_reload") as reload_tiles:
            loader.start()
            viewer.shutdown()
            self.app.processEvents()
            viewer._pending = True
            viewer._on_loaded({"faces": [], "points": []})
            viewer._on_finished()
            viewer._on_baked(viewer._bake_generation, tuple(viewer._tiles), object())
            redraw.assert_not_called()
            reload_tiles.assert_not_called()
        self.assertIsNone(viewer._loader)
        self.assertEqual(viewer._data, {})
        self.assertIsNone(viewer._baked)
        viewer.shutdown()

    def test_viewer_releases_completed_loaders_between_reloads(self):
        import time
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D, _Loader

        viewer = Viewer3D()
        viewer.lod.addItem("0")
        viewer._manifest = {"tiles": [{"ix": 0, "iy": 0, "lods": [{"triangles": 1}]}]}
        viewer._tiles = [(0, 0)]
        try:
            with patch("awt.gui.viewer3d.load_tiles", return_value={}), \
                    patch.object(viewer, "_redraw"):
                for _ in range(3):
                    viewer._reload()
                    deadline = time.monotonic() + 5
                    while viewer._loader is not None and viewer._loader.isRunning():
                        self.assertLess(time.monotonic(), deadline, "Tile loader did not finish")
                        QTest.qWait(10)
                    self.app.processEvents()
                    QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
                    self.assertEqual(viewer.findChildren(_Loader), [])
        finally:
            viewer.shutdown()

    def test_viewer_ignores_a_replaced_loaders_queued_result(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D, _Loader

        viewer = Viewer3D()
        viewer.lod.addItem("0")
        viewer._manifest = {"tiles": [{"ix": 0, "iy": 0, "lods": [{"triangles": 1}]}]}
        viewer._tiles = [(0, 0)]
        displayed = []
        results = [{"faces": [], "points": [], "marker": "old"},
                   {"faces": [], "points": [], "marker": "new"}]
        try:
            with patch("awt.gui.viewer3d.load_tiles", side_effect=results), \
                    patch.object(viewer, "_redraw", side_effect=lambda: displayed.append(viewer._data["marker"])), \
                    patch.object(viewer, "_reset_camera"):
                viewer._reload()
                self.assertTrue(viewer._loader.wait(5000))
                viewer._reload()
                self.assertTrue(viewer._loader.wait(5000))
                self.app.processEvents()
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
            self.assertEqual(displayed, ["new"])
            self.assertEqual(viewer.findChildren(_Loader), [])
        finally:
            viewer.shutdown()

    def test_viewer_ignores_a_replaced_loaders_queued_failure(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D

        viewer = Viewer3D()
        viewer.lod.addItem("0")
        viewer._manifest = {"tiles": [{"ix": 0, "iy": 0, "lods": [{"triangles": 1}]}]}
        viewer._tiles = [(0, 0)]
        try:
            with patch("awt.gui.viewer3d.load_tiles", side_effect=[ValueError("old failure"), {}]), \
                    patch.object(viewer, "_redraw"), patch.object(viewer, "_reset_camera"):
                viewer._reload()
                self.assertTrue(viewer._loader.wait(5000))
                viewer._reload()
                self.assertTrue(viewer._loader.wait(5000))
                self.app.processEvents()
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
            self.assertNotIn("old failure", viewer.status.text())
        finally:
            viewer.shutdown()

    def test_viewer_ignores_load_failure_from_old_manifest(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D

        viewer = Viewer3D()
        viewer.lod.addItem("0")
        viewer._manifest = {"tiles": [{"ix": 0, "iy": 0, "lods": [{"triangles": 1}]}]}
        viewer._tiles = [(0, 0)]
        try:
            with patch("awt.gui.viewer3d.load_tiles", side_effect=ValueError("old failure")):
                viewer._reload()
                self.assertTrue(viewer._loader.wait(5000))
                viewer.set_manifest(None)
                self.app.processEvents()
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
            self.assertNotIn("old failure", viewer.status.text())
        finally:
            viewer.shutdown()

    def test_viewer_releases_completed_material_bakers(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D, _Baker

        viewer = Viewer3D()
        viewer._manifest = {}
        viewer._material = object()
        viewer._tiles = [(0, 0)]
        try:
            with patch("awt.bake.bake", return_value=(np.zeros((1, 1, 3)), (0, 0, 1, 1))):
                for _ in range(3):
                    viewer._baked_key = None
                    self.assertFalse(viewer._material_ready())
                    self.assertTrue(viewer._baker.wait(5000))
                    self.app.processEvents()
                    QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
                    self.assertIsNone(viewer._baker)
                    self.assertEqual(viewer.findChildren(_Baker), [])
                    self.assertIsNotNone(viewer._baked)
        finally:
            viewer.shutdown()

    def test_viewer_discards_cached_bake_when_manifest_changes(self):
        from awt.gui.viewer3d import Viewer3D

        viewer = Viewer3D()
        manifest = {"lods": [{"index": 0, "max_error_m": 1}]}
        viewer._tiles = [(0, 0)]
        viewer._baked = (np.zeros((1, 1, 3)), (0, 0, 1, 1))
        viewer._baked_key = (tuple(viewer._tiles), viewer._bake_generation)
        generation = viewer._bake_generation
        try:
            viewer.set_manifest(manifest)
            self.assertGreater(viewer._bake_generation, generation)
            self.assertIsNone(viewer._baked)
            self.assertIsNone(viewer._baked_key)
        finally:
            viewer.shutdown()

    def test_viewer_ignores_old_manifest_bake_results_and_failures(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D

        for result in ((np.zeros((1, 1, 3)), (0, 0, 1, 1)), ValueError("old failure")):
            with self.subTest(result=result):
                viewer = Viewer3D()
                viewer._manifest = {"lods": [{"index": 0, "max_error_m": 1}]}
                viewer._material = object()
                viewer._tiles = [(0, 0)]
                try:
                    with patch("awt.bake.bake", side_effect=[result]):
                        self.assertFalse(viewer._material_ready())
                        self.assertTrue(viewer._baker.wait(5000))
                        viewer.set_manifest({"lods": [{"index": 0, "max_error_m": 1}]})
                        viewer._tiles = [(0, 0)]
                        self.app.processEvents()
                        QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
                    self.assertIsNone(viewer._baked)
                    self.assertIsNone(viewer._baked_key)
                    self.assertNotIn("old failure", viewer.status.text())
                finally:
                    viewer.shutdown()

    def test_viewer_ignores_a_replaced_bakers_queued_failure(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D

        viewer = Viewer3D()
        viewer._manifest = {}
        viewer._material = object()
        viewer._tiles = [(0, 0)]
        result = (np.zeros((1, 1, 3)), (0, 0, 1, 1))
        try:
            with patch("awt.bake.bake", side_effect=[ValueError("old failure"), result]):
                self.assertFalse(viewer._material_ready())
                self.assertTrue(viewer._baker.wait(5000))
                self.assertFalse(viewer._material_ready())
                self.assertTrue(viewer._baker.wait(5000))
                self.app.processEvents()
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
            self.assertNotIn("old failure", viewer.status.text())
            self.assertIs(viewer._baked, result)
        finally:
            viewer.shutdown()

    def test_viewer_ignores_a_replaced_bakers_queued_result(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import MATERIAL_MODE, Viewer3D

        viewer = Viewer3D()
        viewer._manifest = {}
        viewer._material = object()
        viewer._tiles = [(0, 0)]
        viewer.color.blockSignals(True)
        viewer.color.setCurrentIndex(MATERIAL_MODE)
        viewer.color.blockSignals(False)
        old = (np.zeros((1, 1, 3)), (0, 0, 1, 1))
        new = (np.ones((1, 1, 3)), (0, 0, 1, 1))
        displayed = []
        try:
            with patch("awt.bake.bake", side_effect=[old, new]), \
                    patch.object(viewer, "_redraw", side_effect=lambda: displayed.append(viewer._baked)), \
                    patch.object(viewer, "_unsupported_material_message", return_value=""):
                self.assertFalse(viewer._material_ready())
                self.assertTrue(viewer._baker.wait(5000))
                self.assertFalse(viewer._material_ready())
                self.assertTrue(viewer._baker.wait(5000))
                self.app.processEvents()
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
            self.assertEqual(len(displayed), 1)
            self.assertIs(displayed[0], new)
        finally:
            viewer.shutdown()

    def test_viewer_shutdown_releases_replaced_workers_with_queued_signals(self):
        from PySide6.QtCore import QCoreApplication, QEvent
        from awt.gui.viewer3d import Viewer3D, _Baker, _Loader

        viewer = Viewer3D()
        viewer.lod.addItem("0")
        viewer._manifest = {"tiles": [{"ix": 0, "iy": 0, "lods": [{"triangles": 1}]}]}
        viewer._material = object()
        viewer._tiles = [(0, 0)]
        result = (np.zeros((1, 1, 3)), (0, 0, 1, 1))
        try:
            with patch("awt.gui.viewer3d.load_tiles", return_value={}), \
                    patch("awt.bake.bake", return_value=result):
                for _ in range(2):
                    viewer._reload()
                    self.assertTrue(viewer._loader.wait(5000))
                    self.assertFalse(viewer._material_ready())
                    self.assertTrue(viewer._baker.wait(5000))
                viewer.shutdown()
                self.app.processEvents()
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
            self.assertEqual(viewer.findChildren(_Loader), [])
            self.assertEqual(viewer.findChildren(_Baker), [])
            self.assertEqual(viewer._data, {})
            self.assertIsNone(viewer._baked)
        finally:
            viewer.shutdown()

    def test_close_waits_for_change_checker_without_blocking_qt(self):
        import subprocess
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parents[2]
        script = r"""
import threading
import time
from PySide6.QtCore import QTimer
from PySide6.QtWidgets import QApplication
from awt.gui.main_window import MainWindow, _ChangeCheck

started, release = threading.Event(), threading.Event()
original_run = _ChangeCheck.run
def gated_run(self):
    started.set()
    release.wait()
    original_run(self)
_ChangeCheck.run = gated_run

app = QApplication([])
window = MainWindow()
window.show()
window._open_project_file(r"appartus_world_tile\reference_project\advanced_reference.awtp", confirmed=True)
timer = QTimer()
timer.setInterval(10)
deadline = time.monotonic() + 30
def check():
    if window.hm is not None and window.manifest is not None and started.is_set():
        timer.stop()
        window._dirty = False
        QTimer.singleShot(100, release.set)
        window.close()
        if not window.isVisible():
            app.exit(3)
    elif time.monotonic() > deadline:
        release.set()
        app.exit(2)
timer.timeout.connect(check)
timer.start()
raise SystemExit(app.exec())
"""
        result = subprocess.run([sys.executable, "-c", script], cwd=root,
                                capture_output=True, text=True, timeout=45)
        self.assertEqual(result.returncode, 0, f"{result.stdout}\n{result.stderr}")

    def test_repeated_window_close_during_preview_workers(self):
        import subprocess
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parents[2]
        script = r"""
import gc
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from PySide6.QtCore import QCoreApplication, QEvent
from PySide6.QtWidgets import QApplication
import awt.bake
import awt.gui.viewer3d as viewer3d
from awt.adm_export import export_tiles
from awt.gui.main_window import MainWindow
sys.path.insert(0, os.path.join(os.getcwd(), "appartus_world_tile"))
from tests.test_export import ExportTest

app = QApplication([])
fixture = ExportTest("test_independent_collision_exports_as_a_mesh_collider")
fixture.setUp()
real_load = viewer3d.load_tiles
real_bake = awt.bake.bake
for iteration in range(3):
    release = threading.Event()
    load_started, bake_started = threading.Event(), threading.Event()
    load_finished, bake_finished = threading.Event(), threading.Event()
    export_started, export_release = threading.Event(), threading.Event()
    def load(*args):
        load_started.set()
        release.wait(5)
        result = real_load(*args)
        load_finished.set()
        return result
    def bake(*args):
        bake_started.set()
        release.wait(5)
        result = real_bake(*args)
        bake_finished.set()
        return result
    viewer3d.load_tiles = real_load
    awt.bake.bake = real_bake
    window = MainWindow()
    window.show()
    viewer = window.viewer
    viewer.lod.addItem("0")
    viewer._manifest = fixture.manifest
    viewer._tiles = [(tile["ix"], tile["iy"]) for tile in fixture.manifest["tiles"][:2]]
    viewer._material = fixture.material
    viewer._reload()
    deadline = time.monotonic() + 10
    while (not viewer._data or viewer._loader is not None) and time.monotonic() < deadline:
        app.processEvents()
        time.sleep(0.01)
    assert viewer._data and viewer._actor is not None and viewer._loader is None
    viewer3d.load_tiles = load
    awt.bake.bake = bake
    viewer._reload()
    viewer._material_ready()
    assert load_started.wait(5) and bake_started.wait(5)
    def progress(_fraction, message):
        if message == "Hashing material":
            export_started.set()
            if not export_release.wait(10):
                raise RuntimeError("Export was not released")
    settings = replace(fixture.settings, out_dir=os.path.join(fixture.tmp.name, f"stress-{iteration}"),
                       threads=4)
    with ThreadPoolExecutor(max_workers=1) as pool:
        export = pool.submit(export_tiles, fixture.manifest, fixture.material, settings,
                             mode="all", progress=progress)
        assert export_started.wait(10)
        def resume_work():
            release.set()
            export_release.set()
        timer = threading.Timer(0.1, resume_work)
        timer.start()
        assert window.close()
        timer.join()
        assert load_finished.is_set() and bake_finished.is_set()
        app.processEvents()
        QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
        viewer = None
        window = None
        collector = threading.Thread(target=gc.collect)
        collector.start()
        collector.join()
        assert len(export.result(timeout=30)["written"]) >= 2
fixture.doCleanups()
"""
        result = subprocess.run([sys.executable, "-c", script], cwd=root,
                                capture_output=True, text=True, timeout=90)
        self.assertEqual(result.returncode, 0, f"{result.stdout}\n{result.stderr}")

    def test_external_control_map_channels_persist_through_project_widgets(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        ids = [surface.id for surface in window._material().surfaces[:4]]
        with tempfile.TemporaryDirectory() as directory:
            mask_path = os.path.join(directory, "external.png")
            for combo, surface_id in zip(window.external_control_map_channels, ids):
                combo.setCurrentIndex(combo.findData(surface_id))
            window.external_control_map_path.setText(mask_path)
            path = os.path.join(directory, "world.awtp")
            self.assertTrue(window._write_project(path))
            project = load_project(path)
            self.assertEqual(project.material.external_control_map_path, mask_path)
            self.assertEqual(project.material.external_control_map_surface_ids, ids)
            window._apply_widgets(project)
            self.assertEqual([combo.currentData() for combo in window.external_control_map_channels], ids)

    def test_anti_tiling_preview_settings_persist_through_project_widgets(self):
        from awt.material import TerrainAntiTilingSettings
        from awt.terrain_presets import load_preset, save_preset

        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.anti_tiling_enabled.setChecked(True)
        window.anti_tiling_seed.setValue(0xF1234567)
        window.anti_tiling_cell_size.setValue(0.375)
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "anti-tiling.awtp")
            self.assertTrue(window._write_project(path))
            project = load_project(path)
            self.assertEqual(
                project.material.anti_tiling,
                TerrainAntiTilingSettings(enabled=True, seed=0xF1234567, cell_size=0.375),
            )
            preset = save_preset(os.path.join(directory, "presets"), "Anti Tiling", project.material)
            self.assertEqual(
                load_preset(os.path.dirname(preset), os.path.basename(preset)).anti_tiling,
                project.material.anti_tiling,
            )
            window._apply_widgets(project)
            self.assertTrue(window.anti_tiling_enabled.isChecked())
            self.assertEqual(window.anti_tiling_seed.value(), 0xF1234567)
            self.assertAlmostEqual(window.anti_tiling_cell_size.value(), 0.375)
        for invalid in (
            {"enabled": 1},
            {"seed": -1},
            {"seed": 0x100000000},
            {"cell_size": 0.0},
            {"cell_size": float("inf")},
        ):
            with self.subTest(settings=invalid), self.assertRaises(ValueError):
                TerrainAntiTilingSettings.from_dict(invalid)

    def test_stochastic_preview_settings_persist_through_project_widgets(self):
        from awt.material import TerrainStochasticSettings
        from awt.terrain_presets import load_preset, save_preset

        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.stochastic_enabled.setChecked(True)
        window.stochastic_seed.setValue(0xF1234567)
        window.stochastic_cell_size.setValue(0.375)
        window.stochastic_offset_strength.setValue(0.8)
        window.stochastic_blend_sharpness.setValue(3.0)
        window.stochastic_variation_strength.setValue(0.6)
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "stochastic.awtp")
            self.assertTrue(window._write_project(path))
            project = load_project(path)
            expected = TerrainStochasticSettings(
                enabled=True, seed=0xF1234567, cell_size=0.375,
                offset_strength=0.8, blend_sharpness=3.0, variation_strength=0.6)
            self.assertEqual(project.material.stochastic, expected)
            preset = save_preset(os.path.join(directory, "presets"), "Stochastic", project.material)
            self.assertEqual(
                load_preset(os.path.dirname(preset), os.path.basename(preset)).stochastic,
                expected,
            )
            window._apply_widgets(project)
            self.assertTrue(window.stochastic_enabled.isChecked())
            self.assertEqual(window.stochastic_seed.value(), 0xF1234567)
            self.assertAlmostEqual(window.stochastic_cell_size.value(), 0.375)
            self.assertAlmostEqual(window.stochastic_offset_strength.value(), 0.8)
            self.assertAlmostEqual(window.stochastic_blend_sharpness.value(), 3.0)
            self.assertAlmostEqual(window.stochastic_variation_strength.value(), 0.6)
        for invalid in (
            {"enabled": 1},
            {"seed": True},
            {"seed": 0x100000000},
            {"cell_size": 0.0},
            {"offset_strength": 1.01},
            {"blend_sharpness": 0.99},
            {"variation_strength": float("inf")},
        ):
            with self.subTest(settings=invalid), self.assertRaises(ValueError):
                TerrainStochasticSettings.from_dict(invalid)

    def test_triplanar_preview_settings_persist_through_project_widgets(self):
        from awt.terrain_presets import load_preset, save_preset

        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.triplanar_enabled.setChecked(True)
        window.triplanar_scale.setValue(2.25)
        window.triplanar_blend_power.setValue(5)
        window.triplanar_offset[0].setValue(0.125)
        window.triplanar_offset[1].setValue(-0.25)
        window.material_panel.surface_editor.triplanar_scale.setValue(1.75)
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "triplanar.awtp")
            self.assertTrue(window._write_project(path))
            project = load_project(path)
            settings = project.material.triplanar
            self.assertTrue(settings.enabled)
            self.assertEqual(settings.scale, 2.25)
            self.assertEqual(settings.blend_power, 5)
            self.assertEqual(settings.offset, [0.125, -0.25])
            self.assertEqual(project.material.surfaces[window.material_panel.surface_list.currentRow()]
                             .triplanar_scale, 1.75)
            preset = save_preset(os.path.join(directory, "presets"), "Triplanar", project.material)
            restored = load_preset(os.path.dirname(preset), os.path.basename(preset))
            self.assertEqual(restored.triplanar, settings)
            self.assertEqual(restored.surfaces[window.material_panel.surface_list.currentRow()]
                             .triplanar_scale, 1.75)
            window._apply_widgets(project)
            self.assertTrue(window.triplanar_enabled.isChecked())
            self.assertEqual(window.triplanar_scale.value(), 2.25)
            self.assertEqual(window.triplanar_blend_power.value(), 5)
            self.assertEqual([box.value() for box in window.triplanar_offset], [0.125, -0.25])
            self.assertEqual(window.material_panel.surface_editor.triplanar_scale.value(), 1.75)

    def test_external_control_map_is_used_by_detailed_preview(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.util.numpy_support import vtk_to_numpy
        from awt.gui.viewer3d import DETAILED_MATERIAL_MODE, Viewer3D, load_tiles
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            mask_path = os.path.join(directory, "external.png")
            np.save(height_path, np.zeros((33, 33), dtype=np.float32))
            mask = np.zeros((33, 33, 4), dtype=np.uint8)
            mask[..., 2] = 255
            Image.fromarray(mask).save(mask_path)
            material = TerrainMaterial()
            material.external_control_map_path = mask_path
            material.external_control_map_surface_ids = [
                surface.id for surface in material.surfaces[:4]]
            params = BuildParams(input_path=height_path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            viewer = Viewer3D()
            self.addCleanup(viewer.shutdown)
            viewer.resize(400, 400)
            viewer.show()
            self.app.processEvents()
            viewer.set_manifest(manifest)
            viewer._tiles = [(0, 0)]
            viewer.color.blockSignals(True)
            viewer.color.setCurrentIndex(DETAILED_MATERIAL_MODE)
            viewer.color.blockSignals(False)
            viewer._data = load_tiles(manifest, viewer._tiles, 0, detailed=True)
            viewer.set_control_map_resolution(16)
            viewer.set_material(material)

            self.assertIn("Detailed material uses 16px external-mask Control Maps", viewer.status.text())
            texture = viewer._actor.prop.GetTexture("admControlMap")
            self.assertIsNotNone(texture)
            pixels = vtk_to_numpy(texture.GetInput().GetPointData().GetScalars()).reshape(16, 16, 4)
            self.assertTrue(np.all(pixels[..., 2] == 255))
            self.assertTrue(np.all(pixels[..., (0, 1, 3)] == 0))

    def test_final_weight_preview_mode_exposes_local_layer_selector(self):
        from awt.gui.viewer3d import FINAL_WEIGHT_MODE, Viewer3D

        viewer = Viewer3D()
        self.addCleanup(viewer.shutdown)
        self.assertEqual(viewer.color.itemText(FINAL_WEIGHT_MODE), "Shader final layer weight")
        viewer.color.setCurrentIndex(FINAL_WEIGHT_MODE)
        self.assertFalse(viewer.weight_channel.isHidden())
        self.assertIn("local palette layer", viewer.weight_channel.toolTip())

    def test_external_control_map_render_is_continuous_across_adjacent_tiles(self):
        import pyvista as pv
        from PIL import Image
        from types import SimpleNamespace
        from awt.gui.viewer3d import Viewer3D, load_tiles
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            mask_path = os.path.join(directory, "external.png")
            np.save(height_path, np.zeros((33, 65), dtype=np.float32))
            mask = np.zeros((33, 65, 4), dtype=np.uint8)
            mask[..., 0] = np.broadcast_to(np.linspace(0, 255, 65, dtype=np.uint8), (33, 65))
            mask[..., 1] = 255 - mask[..., 0]
            Image.fromarray(mask).save(mask_path)

            material = TerrainMaterial(height_blend_enabled=True)
            material.surfaces[0].color = [255, 0, 0]
            material.surfaces[1].color = [0, 0, 255]
            material.surfaces[2].color = [0, 0, 0]
            material.surfaces[3].color = [0, 0, 0]
            material.external_control_map_path = mask_path
            material.external_control_map_surface_ids = [
                surface.id for surface in material.surfaces[:4]]
            params = BuildParams(input_path=height_path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            tiles = sorted(manifest["tiles"], key=lambda tile: tile["ix"])
            self.assertEqual(len(tiles), 2)

            tile_coords = [(tile["ix"], tile["iy"]) for tile in tiles]
            data = load_tiles(manifest, tile_coords, 0, detailed=True)
            plotter = pv.Plotter(off_screen=True, window_size=(480, 240))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            preview = SimpleNamespace(
                _manifest=manifest, _material=material, _control_map_resolution=32,
                _data=data, plotter=plotter, wire=SimpleNamespace(isChecked=lambda: False),
                weight_channel=SimpleNamespace(currentIndex=lambda: 0),
            )
            Viewer3D._draw_detailed(preview, pv)
            plotter.show(auto_close=False)

            points = data["points"]
            x_min, x_max = float(points[:, 0].min()), float(points[:, 0].max())
            y_min, y_max = float(points[:, 1].min()), float(points[:, 1].max())
            seam_x = max(float(tile["points"][:, 0].max())
                         for tile in data["material_tiles"] if tile["ix"] == tiles[0]["ix"])
            center_x = (x_min + x_max) / 2
            center_y = (y_min + y_max) / 2
            self.assertAlmostEqual(seam_x, center_x, places=4)
            seam_column = 240
            camera = plotter.camera
            camera.parallel_projection = True
            camera.parallel_scale = 18
            plotter.camera_position = [
                (center_x, center_y, 100), (center_x, center_y, 0), (0, 1, 0)]

            for scale in (18, 32, 256, 512, 1024, 2048):
                camera.parallel_scale = scale
                plotter.render()
                pixels = plotter.screenshot(return_img=True).astype(np.int16)
                self.assertEqual(pixels.shape[1], 480)
                left = pixels[30:-30, seam_column - 1, :3]
                right = pixels[30:-30, seam_column + 1, :3]
                active = (np.max(left, axis=1) > 4) & (np.max(right, axis=1) > 4)
                self.assertGreater(
                    int(np.count_nonzero(active)), 0,
                    f"Control Map seam is outside the rendered terrain at scale {scale}")
                differences = np.max(np.abs(left - right), axis=1)[active]
                if scale >= 256:
                    local = pixels[30:-30, seam_column - 4:seam_column + 5, :3]
                    local_differences = np.max(np.abs(np.diff(local, axis=1)), axis=2)
                    seam_jump = local_differences[:, 3]
                    surrounding = np.concatenate(
                        (local_differences[:, :3], local_differences[:, 4:]), axis=1)
                    active_local = np.max(local, axis=(1, 2)) > 4
                    self.assertGreater(
                        int(np.count_nonzero(active_local)), 0,
                        f"Control Map seam is outside the rendered terrain at scale {scale}")
                    self.assertLessEqual(
                        float(np.percentile(seam_jump[active_local], 95)),
                        float(np.percentile(surrounding[active_local], 95)) + 2,
                        f"Minified Control Map seam adds a discontinuity at scale {scale}: "
                        f"seam={seam_jump[active_local]}, nearby={surrounding[active_local]}")
                else:
                    self.assertLess(float(np.median(differences)), 8,
                                    f"Rendered Control Map seam differs at scale {scale}: {differences}")
                    self.assertLess(float(np.percentile(differences, 95)), 20,
                                    f"Rendered seam outliers at scale {scale}: {differences}")

            final_plotter = pv.Plotter(off_screen=True, window_size=(480, 240))
            self.addCleanup(final_plotter.close)
            final_plotter.set_background("black")
            final_preview = SimpleNamespace(
                _manifest=manifest, _material=material, _control_map_resolution=32,
                _data=data, plotter=final_plotter, wire=SimpleNamespace(isChecked=lambda: False),
                weight_channel=SimpleNamespace(currentIndex=lambda: 0),
            )
            Viewer3D._draw_detailed(final_preview, pv, final_weight_diagnostic=True)
            final_plotter.camera.parallel_projection = True
            final_plotter.camera_position = [
                (center_x, center_y, 100), (center_x, center_y, 0), (0, 1, 0)]
            final_plotter.camera.parallel_scale = 18
            final_plotter.show(auto_close=False)
            final_weights = final_plotter.screenshot(return_img=True).astype(np.int16)
            left = final_weights[120, 100, :3]
            right = final_weights[120, 380, :3]
            self.assertTrue(np.max(left) - np.min(left) < 3, f"Expected grayscale weight, got {left}")
            self.assertTrue(np.max(right) - np.min(right) < 3, f"Expected grayscale weight, got {right}")
            self.assertGreater(right[0], left[0] + 50,
                               f"Final shader weight must follow the external Control Map: "
                               f"{left} -> {right}; image max={final_weights.max()}, "
                               f"center={final_weights[120, 240, :3]}")

    def test_source_rule_control_map_render_is_continuous_across_adjacent_tiles(self):
        import pyvista as pv
        from types import SimpleNamespace
        from awt.gui.viewer3d import Viewer3D, load_tiles
        from awt.material import Biome, BiomeSurface
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            np.save(height_path, np.zeros((33, 65), dtype=np.float32))
            material = TerrainMaterial(height_blend_enabled=False, paint_softness_m=8.0)
            material.biomes = [
                Biome("plain", surfaces=[BiomeSurface("grass"), BiomeSurface("soil")])]
            material.surfaces[0].color = [255, 0, 0]
            material.surfaces[1].color = [0, 0, 255]
            material.ensure_surface_paint(65, 33)
            soil = material.surface_names().index("soil")
            material.surface_paint[:, :] = 0
            material.surface_paint[:, 32:] = soil
            params = BuildParams(input_path=height_path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            tiles = sorted(manifest["tiles"], key=lambda tile: tile["ix"])
            self.assertEqual(len(tiles), 2)

            tile_coords = [(tile["ix"], tile["iy"]) for tile in tiles]
            data = load_tiles(manifest, tile_coords, 0, detailed=True)
            plotter = pv.Plotter(off_screen=True, window_size=(480, 240))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            preview = SimpleNamespace(
                _manifest=manifest, _material=material, _control_map_resolution=32,
                _data=data, plotter=plotter, wire=SimpleNamespace(isChecked=lambda: False),
            )
            Viewer3D._draw_detailed(preview, pv)
            plotter.show(auto_close=False)

            points = data["points"]
            x_min, x_max = float(points[:, 0].min()), float(points[:, 0].max())
            y_min, y_max = float(points[:, 1].min()), float(points[:, 1].max())
            seam_x = max(float(tile["points"][:, 0].max())
                         for tile in data["material_tiles"] if tile["ix"] == tiles[0]["ix"])
            center_x = (x_min + x_max) / 2
            center_y = (y_min + y_max) / 2
            self.assertAlmostEqual(seam_x, center_x, places=4)
            camera = plotter.camera
            camera.parallel_projection = True
            camera.parallel_scale = 18
            plotter.camera_position = [
                (center_x, center_y, 100), (center_x, center_y, 0), (0, 1, 0)]

            for scale in (18, 32, 256, 512, 1024, 2048):
                camera.parallel_scale = scale
                plotter.render()
                pixels = plotter.screenshot(return_img=True).astype(np.int16)
                seam_column = pixels.shape[1] // 2
                left = pixels[30:-30, seam_column - 1, :3]
                right = pixels[30:-30, seam_column + 1, :3]
                active = (np.max(left, axis=1) > 4) & (np.max(right, axis=1) > 4)
                self.assertGreater(
                    int(np.count_nonzero(active)), 0,
                    f"Source-rule seam is outside the rendered terrain at scale {scale}")
                differences = np.max(np.abs(left - right), axis=1)[active]
                if scale >= 256:
                    local = pixels[30:-30, seam_column - 4:seam_column + 5, :3]
                    local_differences = np.max(np.abs(np.diff(local, axis=1)), axis=2)
                    seam_jump = local_differences[:, 3]
                    surrounding = np.concatenate(
                        (local_differences[:, :3], local_differences[:, 4:]), axis=1)
                    active_local = np.max(local, axis=(1, 2)) > 4
                    self.assertGreater(
                        int(np.count_nonzero(active_local)), 0,
                        f"Source-rule seam is outside the rendered terrain at scale {scale}")
                    self.assertLessEqual(
                        float(np.percentile(seam_jump[active_local], 95)),
                        float(np.percentile(surrounding[active_local], 95)) + 2,
                        f"Minified source-rule seam adds a discontinuity at scale {scale}: "
                        f"seam={seam_jump[active_local]}, nearby={surrounding[active_local]}")
                else:
                    self.assertLess(float(np.median(differences)), 8,
                                    f"Source-rule seam differs at scale {scale}: {differences}")
                    self.assertLess(float(np.percentile(differences, 95)), 20,
                                    f"Source-rule seam outliers at scale {scale}: {differences}")

    def test_biome_noise_slider_updates_and_saves_project(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.material_panel.biome_list.setCurrentRow(0)
        editor = window.material_panel.biome_editor
        window._dirty = False
        window._field = object()
        editor.noise.setValue(65)
        self.assertEqual(window._material().biomes[0].noise, 0.65)
        self.assertEqual(editor.noise_value.text(), "65%")
        self.assertTrue(window._dirty)
        self.assertIsNone(window._field)
        window.material_panel.biome_list.setCurrentRow(1)
        self.assertEqual(editor.noise.value(), 0)
        window.material_panel.biome_list.setCurrentRow(0)
        self.assertEqual(editor.noise.value(), 65)
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "world.awtp")
            self.assertTrue(window._write_project(path))
            loaded = load_project(path)
            self.assertEqual(loaded.to_dict()["format_version"], PROJECT_VERSION)
            self.assertEqual(loaded.material.biomes[0].noise, 0.65)
            window._open_project_file(path)
            window.material_panel.biome_list.setCurrentRow(0)
            self.assertEqual(window.material_panel.biome_editor.noise.value(), 65)

    def test_gpu_export_controls_persist_and_keep_unknown_setting_visible(self):
        from awt.project import Project
        from awt.pipeline import BuildParams

        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.gpu_container.setCurrentIndex(window.gpu_container.findData("KTX2"))
        window.gpu_encoding.setCurrentIndex(window.gpu_encoding.findData("BC7"))
        window.palette_conflict_policy.setCurrentIndex(
            window.palette_conflict_policy.findData("APPROXIMATE"))
        window.convert_gpu_sources.setChecked(True)
        window.collision_error.setValue(0.75)
        window.collision_boundary_edge.setValue(2.5)
        window.collision_triangles.setValue(4096)
        from PIL import Image
        self.assertEqual(window._export_settings().gpu_container, "KTX2")
        self.assertEqual(window._export_settings().gpu_encoding, "BC7")
        self.assertEqual(window._export_settings().palette_conflict_policy, "APPROXIMATE")
        self.assertTrue(window._dirty)
        with tempfile.TemporaryDirectory() as directory:
            macro_path = os.path.join(directory, "macro.png")
            macro_normal_path = os.path.join(directory, "macro-normal.png")
            Image.new("RGB", (4, 4), (90, 130, 170)).save(macro_path)
            Image.new("RGB", (4, 4), (180, 128, 255)).save(macro_normal_path)
            window.macro_color_path.setText(macro_path)
            window.macro_color_projection.setCurrentIndex(
                window.macro_color_projection.findData("SHARED_WORLD_XZ"))
            window.macro_color_blend_mode.setCurrentIndex(window.macro_color_blend_mode.findData("LERP"))
            window.macro_color_layer_influence[2].setValue(0.5)
            window.macro_color_scale[0].setValue(0.025)
            window.macro_color_origin[1].setValue(-120.0)
            window.macro_normal_path.setText(macro_normal_path)
            window.macro_normal_projection.setCurrentIndex(
                window.macro_normal_projection.findData("SHARED_WORLD_XZ"))
            window.macro_normal_strength.setValue(0.65)
            window.macro_normal_layer_influence[0].setValue(0.25)
            window.macro_normal_scale[1].setValue(0.05)
            window.macro_normal_offset[0].setValue(3.0)
            window.macro_normal_origin[1].setValue(-64.0)
            path = os.path.join(directory, "world.awtp")
            self.assertTrue(window._write_project(path))
            project = load_project(path)
            self.assertEqual(project.to_dict()["format_version"], PROJECT_VERSION)
            self.assertEqual(project.params.collision_max_error_m, 0.75)
            self.assertEqual(project.params.collision_boundary_max_edge_m, 2.5)
            self.assertEqual(project.params.collision_max_triangles_per_tile, 4096)
            self.assertEqual(project.material.macro_color.path, macro_path)
            self.assertEqual(project.material.macro_color.projection, "SHARED_WORLD_XZ")
            self.assertEqual(project.material.macro_color.blend_mode, "LERP")
            self.assertEqual(project.material.macro_color.layer_influence[2], 0.5)
            self.assertEqual(project.material.macro_color.origin[1], -120.0)
            self.assertEqual(project.material.macro_normal.path, macro_normal_path)
            self.assertEqual(project.material.macro_normal.projection, "SHARED_WORLD_XZ")
            self.assertEqual(project.material.macro_normal.strength, 0.65)
            self.assertEqual(project.material.macro_normal.layer_influence[0], 0.25)
            self.assertEqual(project.material.macro_normal.scale[1], 0.05)
            self.assertEqual(project.material.macro_normal.offset[0], 3.0)
            self.assertEqual(project.material.macro_normal.origin[1], -64.0)
            window._apply_widgets(project)
            self.assertEqual(window.collision_boundary_edge.value(), 2.5)
            self.assertEqual(window.gpu_container.currentData(), "KTX2")
            self.assertEqual(window.gpu_encoding.currentData(), "BC7")
            self.assertEqual(window.macro_color_projection.currentData(), "SHARED_WORLD_XZ")
            self.assertEqual(window.macro_color_blend_mode.currentData(), "LERP")
            self.assertEqual(window.macro_normal_projection.currentData(), "SHARED_WORLD_XZ")
            self.assertAlmostEqual(window.macro_normal_strength.value(), 0.65)
            self.assertEqual(window.palette_conflict_policy.currentData(), "APPROXIMATE")
            self.assertTrue(window.convert_gpu_sources.isChecked())
        project = Project(BuildParams(input_path="", out_dir=""))
        project.export.out_dir = "export"
        project.export.gpu_encoding = "FUTURE"
        window._apply_widgets(project)
        self.assertEqual(window._export_settings().gpu_encoding, "FUTURE")
        self.assertIn("Unsupported", window.gpu_encoding.currentText())
        with self.assertRaisesRegex(ValueError, "Unsupported GPU"):
            window._export_settings().validate_values()
        project.export.gpu_encoding = "AUTO"
        project.export.palette_conflict_policy = "FUTURE"
        window._apply_widgets(project)
        self.assertEqual(window._export_settings().palette_conflict_policy, "FUTURE")
        self.assertIn("Unsupported", window.palette_conflict_policy.currentText())
        with self.assertRaisesRegex(ValueError, "Unsupported palette conflict policy"):
            window._export_settings().validate_values()

    def test_per_map_gpu_encoding_edits_and_preserves_unknown_values(self):
        panel = MaterialPanel()
        self.addCleanup(panel.close)
        panel.surface_list.setCurrentRow(panel.material().surface_names().index("grass"))
        surface = panel.material().surface("grass")
        original_rules = panel.material().rules_digest()
        picker = panel.surface_editor.height.picker
        picker.encoding.setCurrentIndex(picker.encoding.findData("BC7"))
        self.assertEqual(surface.gpu_encodings, {"height": "BC7"})
        self.assertEqual(panel.material().rules_digest(), original_rules)
        panel.surface_editor.albedo.encoding.setCurrentIndex(panel.surface_editor.albedo.encoding.findData("RGBA8"))
        self.assertEqual(surface.gpu_encodings["albedo"], "RGBA8")
        picker.encoding.setCurrentIndex(picker.encoding.findData(""))
        self.assertNotIn("height", surface.gpu_encodings)
        surface.gpu_encodings["height"] = "FUTURE"
        panel.surface_editor.set_surface(surface)
        self.assertEqual(picker.encoding.currentData(), "FUTURE")
        self.assertIn("Unsupported", picker.encoding.currentText())
        with self.assertRaisesRegex(ValueError, "unsupported per-map GPU encoding"):
            panel.material().validate()

    def test_advanced_material_controls_update_surface_and_shader_settings(self):
        panel = MaterialPanel()
        self.addCleanup(panel.close)
        surface = panel.material().surface("grass")

        panel.surface_editor.ao.factor.setValue(0.65)
        panel.surface_editor.height.factor.setValue(0.4)
        panel.surface_editor.height_bias.setValue(-0.1)
        panel.surface_editor.parallax_scale.setValue(0.025)
        panel.height_blend.setChecked(True)
        panel.height_blend_transition.setValue(0.15)
        panel.parallax_mode.setCurrentIndex(panel.parallax_mode.findData("PARALLAX_OCCLUSION"))
        panel.parallax_min_steps.setValue(12)
        panel.parallax_max_steps.setValue(48)

        self.assertAlmostEqual(surface.ao_strength, 0.65)
        self.assertAlmostEqual(surface.height_scale, 0.4)
        self.assertAlmostEqual(surface.height_bias, -0.1)
        self.assertAlmostEqual(surface.parallax_scale, 0.025)
        self.assertTrue(panel.material().height_blend_enabled)
        self.assertAlmostEqual(panel.material().height_blend_transition, 0.15)
        self.assertEqual(panel.material().parallax_mode, "PARALLAX_OCCLUSION")
        self.assertEqual(panel.material().parallax_min_steps, 12)
        self.assertEqual(panel.material().parallax_max_steps, 48)
        panel.terrain_shader_version.setCurrentIndex(
            panel.terrain_shader_version.findData("2.1.0"))
        self.assertEqual(panel.material().terrain_shader_version, "2.1.0")
        panel.material().validate()

    def test_surface_preview_reports_unrendered_material_effects(self):
        preview = MaterialPreview()
        self.addCleanup(preview.shutdown)
        self.addCleanup(preview.close)
        material = TerrainMaterial()
        preview.set_surface(material.surfaces[0])
        preview.set_material(material)
        self.assertNotIn("Preview does not render", preview.status.text())

        material.parallax_self_shadow.enabled = True
        material.displacement.enabled = True
        material.distance_lod.enabled = True
        preview.set_material(material)
        self.assertIn("parallax self-shadow", preview.status.text())
        self.assertIn("material displacement", preview.status.text())
        self.assertIn("material distance LOD", preview.status.text())

        material.parallax_self_shadow.enabled = False
        material.displacement.enabled = False
        material.distance_lod.enabled = False
        preview.set_material(material)
        self.assertNotIn("Preview does not render", preview.status.text())

    def test_displacement_subdivides_and_preserves_base_mesh(self):
        from awt.displacement import displace_mesh
        from awt.material import MaterialDisplacementSettings

        points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float32)
        faces = np.array([[0, 1, 2]], dtype=np.int64)
        uv = points[:, :2].copy()
        weights = np.array([[1, 0], [0, 1], [1, 0]], dtype=np.float32)
        before = points.copy()
        settings = MaterialDisplacementSettings(
            enabled=True, scale_meters=2, reference_height=0.5,
            max_displacement_meters=0.25, subdivision_level=2)
        positions, triangles, mapped_uv, mapped_weights, _base, _displacement_uv = displace_mesh(
            points, faces, uv, weights, settings, np.ones((2, 2), np.float32), 100)
        self.assertEqual(len(triangles), 16)
        np.testing.assert_array_equal(points, before)
        np.testing.assert_allclose(positions[:, 2], 0.25)
        np.testing.assert_allclose(mapped_uv, positions[:, :2])
        np.testing.assert_allclose(mapped_weights[:, 1], positions[:, 0])
        for triangle in positions[triangles]:
            self.assertGreater(np.cross(triangle[1] - triangle[0], triangle[2] - triangle[0])[2], 0)
        with self.assertRaisesRegex(ValueError, "above the"):
            displace_mesh(points, faces, uv, weights, settings, np.ones((1, 1)), 15)

    def test_displacement_samples_linear_repeat_and_negative_offsets(self):
        from awt.displacement import _sample_level_zero, _sample_repeat_linear, displace_mesh
        from awt.material import MaterialDisplacementSettings

        image = np.array([[0.0, 1.0], [0.5, 0.75]])
        uv = np.array([[0.25, 0.25], [0.5, 0.25], [1.25, -0.75]])
        np.testing.assert_allclose(_sample_repeat_linear(image, uv), [0, 0.5, 0])
        samples = np.array([[0, 0.25], [0.5, 0.25], [1, 0.25], [-0.25, 0.75]])
        np.testing.assert_allclose(_sample_level_zero(image, samples, "REPEAT", "REPEAT", "LINEAR"),
                                   [0.5, 0.5, 0.5, 0.75])
        np.testing.assert_allclose(_sample_level_zero(image, samples, "CLAMP_TO_EDGE", "REPEAT", "LINEAR"),
                                   [0, 0.5, 1, 0.5])
        np.testing.assert_allclose(_sample_level_zero(image, samples, "MIRRORED_REPEAT", "REPEAT", "LINEAR"),
                                   [0, 0.5, 1, 0.5])
        np.testing.assert_allclose(_sample_level_zero(image, samples, "MIRRORED_REPEAT", "REPEAT", "NEAREST"),
                                   [0, 1, 1, 0.5])
        v_samples = np.array([[0.25, 1.25], [0.25, -0.25]])
        np.testing.assert_allclose(_sample_level_zero(image, v_samples, "REPEAT", "REPEAT", "NEAREST"),
                                   [0, 0.5])
        np.testing.assert_allclose(_sample_level_zero(image, v_samples, "REPEAT", "MIRRORED_REPEAT", "NEAREST"),
                                   [0.5, 0])
        np.testing.assert_allclose(_sample_level_zero(image, v_samples, "REPEAT", "CLAMP_TO_EDGE", "NEAREST"),
                                   [0.5, 0])
        self.assertTrue(np.isfinite(_sample_level_zero(
            image, np.array([[1e300, -1e300]]), "REPEAT", "MIRRORED_REPEAT", "LINEAR")).all())
        with self.assertRaisesRegex(ValueError, "addressing mode"):
            _sample_level_zero(image, uv, "INVALID", "REPEAT", "LINEAR")
        points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float32)
        settings = MaterialDisplacementSettings(
            enabled=True, scale_meters=2, reference_height=1, max_displacement_meters=0.4)
        result = displace_mesh(points, np.array([[0, 1, 2]]), uv, np.ones((3, 1)),
                               settings, image, 1)
        np.testing.assert_allclose(result[0][:, 2], -0.4)
        settings.invert = True
        result = displace_mesh(points, np.array([[0, 1, 2]]), uv, np.ones((3, 1)),
                               settings, image, 1)
        np.testing.assert_allclose(result[0][:, 2], [0, 0, -0.4])
        uv[0, 0] = np.nan
        with self.assertRaisesRegex(ValueError, "texture coordinates must be finite"):
            displace_mesh(points, np.array([[0, 1, 2]]), uv, np.ones((3, 1)), settings, image, 1)
        uv[0, 0] = 0.25
        points[0, 2] = np.nan
        with self.assertRaisesRegex(ValueError, "base positions must be finite"):
            displace_mesh(points, np.array([[0, 1, 2]]), uv, np.ones((3, 1)), settings, image, 1)
        huge = np.array([[1e300, 0, 0], [0, 1e300, 0], [0, 0, 1e300]])
        with self.assertRaisesRegex(ValueError, "non-finite base triangle"):
            displace_mesh(huge, np.array([[0, 1, 2]]), np.zeros((3, 2)),
                          np.ones((3, 1)), settings, image, 1)
        points[0, 2] = 0
        bad_uv = uv.copy()
        bad_uv[0, 0] = np.nan
        with self.assertRaisesRegex(ValueError, "texture coordinates must be finite"):
            displace_mesh(points, np.array([[0, 1, 2]]), bad_uv, np.ones((3, 1)), settings,
                          image, 1, displacement_uv=uv)
        bad_weights = np.ones((3, 1))
        bad_weights[0] = np.nan
        with self.assertRaisesRegex(ValueError, "vertex weights must contain finite"):
            displace_mesh(points, np.array([[0, 1, 2]]), uv, bad_weights, settings, image, 1)
        with self.assertRaisesRegex(ValueError, "valid triangle indices"):
            displace_mesh(points, np.array([[0, 1, -1]]), uv, np.ones((3, 1)), settings, image, 1)
        with self.assertRaisesRegex(ValueError, "output contains non-finite"):
            displace_mesh(points, np.array([[0, 1, 2]]), np.full((3, 2), 1e100),
                          np.ones((3, 1)), settings, image, 1, displacement_uv=uv)
        with self.assertRaisesRegex(ValueError, "texture must contain finite"):
            displace_mesh(points, np.array([[0, 1, 2]]), uv, np.ones((3, 1)),
                          settings, np.array([[-0.1]]), 1)

    def test_experimental_interpolated_displacement_preserves_shared_edge(self):
        from awt.displacement import displace_interpolated_mesh, displace_mesh
        from awt.material import MaterialDisplacementSettings

        points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]], dtype=np.float64)
        faces = np.array([[0, 1, 2], [1, 3, 2]], dtype=np.int64)
        normals = np.array([[0, 0, 2], [0, 0, 2], [0, 3, 0], [0, 0, 2]], dtype=np.float64)
        original_normals = normals.copy()
        uv = points[:, :2].copy()
        settings = MaterialDisplacementSettings(enabled=True, scale_meters=0.2, reference_height=0,
                                                max_displacement_meters=0.2, subdivision_level=1)
        args = (points, faces, uv, np.ones((4, 1)))
        result = displace_interpolated_mesh(*args, normals, settings, np.ones((1, 1)), 8)
        expected = (0.5, 0.5 + 0.2 / np.sqrt(2.0), 0.2 / np.sqrt(2.0))
        midpoint = np.all(result[4] == (0.5, 0.5, 0), axis=1)
        self.assertEqual(np.count_nonzero(midpoint), 2)
        np.testing.assert_allclose(result[0][midpoint], np.broadcast_to(expected, (2, 3)), atol=1e-7)
        np.testing.assert_array_equal(normals, original_normals)
        old = displace_mesh(*args, settings, np.ones((1, 1)), 8)
        self.assertGreater(np.linalg.norm(old[0][midpoint][0] - old[0][midpoint][1]), 0.01)

        large_points = np.array([[1e8, 0, 0], [1e8 + 1, 0, 0], [1e8, 1, 0]])
        large = displace_interpolated_mesh(
            large_points, faces[:1], uv[:3], np.ones((3, 1)), np.tile([1, 0, 0], (3, 1)),
            settings, np.ones((1, 1)), 4)
        self.assertEqual(large[0].dtype, np.dtype("float64"))
        np.testing.assert_allclose(large[0][:, 0] - large[4][:, 0], 0.2, atol=1e-8, rtol=0)

        normals[2] = -normals[1]
        with self.assertRaisesRegex(ValueError, "Interpolated displacement normal"):
            displace_interpolated_mesh(*args, normals, settings, np.ones((1, 1)), 8)
        normals[2] = 0
        with self.assertRaisesRegex(ValueError, "corner normals"):
            displace_interpolated_mesh(*args, normals, settings, np.ones((1, 1)), 8)

    def test_experimental_displacement_matches_tile_and_lod_edges(self):
        from awt.displacement import displace_interpolated_mesh
        from awt.material import MaterialDisplacementSettings

        left = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0.2], [1, 1, 0.4], [0.5, 0.5, 0.5]])
        right = np.array([[1, 0, 0], [2, 0, 0.1], [1, 1, 0.4], [2, 1, -0.2], [1.5, 0.5, 0.1]])
        left_normals = np.array([[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 1, 1], [0, 0, 1]])
        right_normals = np.array([[0, 0, 1], [0, 0, 1], [0, 1, 1], [0, 0, 1], [0, 0, 1]])
        low_faces = np.array([[0, 1, 3], [0, 3, 2]])
        high_faces = np.array([[0, 1, 4], [1, 3, 4], [3, 2, 4], [2, 0, 4]])
        settings = MaterialDisplacementSettings(enabled=True, scale_meters=0.2, reference_height=0,
                                                max_displacement_meters=0.2, subdivision_level=1)

        def edge(points, faces, normals):
            output = displace_interpolated_mesh(points, faces, points[:, :2], np.ones((5, 1)),
                                               normals, settings, np.ones((1, 1)), 64)
            return np.unique(output[0][output[4][:, 0] == 1], axis=0)

        for left_faces in (low_faces, high_faces):
            for right_faces in (low_faces, high_faces):
                np.testing.assert_allclose(edge(left, left_faces, left_normals),
                                           edge(right, right_faces, right_normals), atol=1e-7)
        sharp = right_normals.copy()
        sharp[2] = (1, 0, 0)
        self.assertFalse(np.allclose(edge(left, low_faces, left_normals), edge(right, low_faces, sharp)))
        settings.subdivision_level = 2
        finer = edge(right, low_faces, right_normals)
        settings.subdivision_level = 1
        self.assertNotEqual(len(edge(left, low_faces, left_normals)), len(finer))

    def test_displacement_rejects_mismatched_tile_boundaries(self):
        from awt.displacement import verify_tile_boundaries

        left = np.array([[0, 0, 0, 0, 0, 0, 0, 0],
                         [1, 0, 0, 1, 0, 1, 0, 0]], dtype=np.float32)
        right = np.array([[1, 0, 0, 1, 0, 1, 0, 0],
                          [2, 0, 0, 2, 0, 2, 0, 0]], dtype=np.float32)
        verify_tile_boundaries({(0, 0): [left], (1, 0): [right]})
        right[0, 3] = 0
        with self.assertRaisesRegex(ValueError, "mismatched"):
            verify_tile_boundaries({(0, 0): [left], (1, 0): [right]})

    def test_displacement_checks_internal_seams_across_palette_parts(self):
        from awt.displacement import displace_mesh, verify_internal_continuity
        from awt.material import MaterialDisplacementSettings

        points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]], dtype=np.float32)
        uv = points[:, :2]
        faces = np.array([[0, 1, 2], [1, 3, 2]], dtype=np.int64)
        settings = MaterialDisplacementSettings(
            enabled=True, scale_meters=1, reference_height=0.5,
            max_displacement_meters=0.5, subdivision_level=2)

        def part(face, height):
            displaced, _, _, _, base, coords = displace_mesh(
                points, face[None, :], uv, np.ones((4, 1)), settings,
                np.full((2, 2), height), 16)
            return np.column_stack((base, coords, displaced))

        with self.assertRaisesRegex(ValueError, "separates adjacent base triangles"):
            verify_internal_continuity([part(faces[0], 1), part(faces[1], 1)])
        verify_internal_continuity([part(faces[0], 0.5), part(faces[1], 0.5)])
        points[3, 2] = 0
        verify_internal_continuity([part(faces[0], 1), part(faces[1], 1)])

    def test_detailed_preview_displaces_render_mesh_without_changing_built_tiles(self):
        import pyvista as pv
        from PIL import Image
        from types import SimpleNamespace
        from awt.gui.viewer3d import Viewer3D, load_tiles
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            texture_path = os.path.join(directory, "displacement.png")
            np.save(height_path, np.zeros((33, 33), dtype=np.float32))
            Image.fromarray(np.full((2, 2), 255, dtype=np.uint8)).save(texture_path)
            material = TerrainMaterial()
            settings = material.displacement
            settings.enabled = True
            settings.path = texture_path
            settings.scale_meters = 0.4
            settings.reference_height = 0.5
            settings.max_displacement_meters = 0.2
            settings.subdivision_level = 1
            params = BuildParams(input_path=height_path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            data = load_tiles(manifest, [(0, 0)], 0, detailed=True)
            base_points = data["material_tiles"][0]["points"].copy()
            plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            preview = SimpleNamespace(
                _manifest=manifest, _material=material, _control_map_resolution=0,
                _data=data, plotter=plotter, wire=SimpleNamespace(isChecked=lambda: False),
                weight_channel=SimpleNamespace(currentIndex=lambda: 0))
            actors, _conflicts = Viewer3D._draw_detailed(preview, pv)
            self.assertTrue(actors)
            for actor in actors:
                mesh = pv.wrap(actor.mapper.GetInput())
                np.testing.assert_allclose(mesh.points[:, 2], 0.2, atol=1e-6)
                self.assertEqual(mesh.n_cells % 4, 0)
                self.assertIn("Normals", mesh.point_data)
                self.assertIn("Tangents", mesh.point_data)
            np.testing.assert_array_equal(data["material_tiles"][0]["points"], base_points)
            plotter.camera_position = "xy"
            plotter.reset_camera()
            plotter.show(auto_close=False)
            self.assertGreater(np.count_nonzero(plotter.screenshot()), 100)
            for actor in actors:
                plotter.remove_actor(actor, render=False)
            settings.invert = True
            actors, _conflicts = Viewer3D._draw_detailed(preview, pv)
            for actor in actors:
                np.testing.assert_allclose(pv.wrap(actor.mapper.GetInput()).points[:, 2], -0.2, atol=1e-6)
                plotter.remove_actor(actor, render=False)
            settings.invert = False
            data["material_tiles"][0]["points"][0, 2] += 1
            with self.assertRaisesRegex(ValueError, "separates adjacent base triangles"):
                Viewer3D._draw_detailed(preview, pv)
            self.assertEqual(len(plotter.actors), 0)

    def test_detailed_displacement_checks_shared_tile_boundaries(self):
        import pyvista as pv
        from PIL import Image
        from types import SimpleNamespace
        from awt.gui.viewer3d import Viewer3D, load_tiles
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            texture_path = os.path.join(directory, "displacement.png")
            np.save(height_path, np.zeros((33, 65), dtype=np.float32))
            Image.fromarray(np.full((2, 2), 255, dtype=np.uint8)).save(texture_path)
            material = TerrainMaterial()
            material.displacement.enabled = True
            material.displacement.path = texture_path
            params = BuildParams(input_path=height_path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            data = load_tiles(manifest, [(0, 0), (1, 0)], 0, detailed=True)
            plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
            self.addCleanup(plotter.close)
            preview = SimpleNamespace(
                _manifest=manifest, _material=material, _control_map_resolution=0,
                _data=data, plotter=plotter, wire=SimpleNamespace(isChecked=lambda: False),
                weight_channel=SimpleNamespace(currentIndex=lambda: 0))
            actors, _conflicts = Viewer3D._draw_detailed(preview, pv)
            self.assertGreaterEqual(len(actors), 2)
            for actor in actors:
                plotter.remove_actor(actor, render=False)
            right = next(tile for tile in data["material_tiles"] if tile["ix"] == 1)
            right["uv"][:, 0] += 0.1
            with self.assertRaisesRegex(ValueError, "mismatched"):
                Viewer3D._draw_detailed(preview, pv)
            self.assertEqual(len(plotter.actors), 0)

    def test_self_shadow_controls_update_and_restore_project_settings(self):
        from awt.material import ParallaxSelfShadowSettings

        panel = MaterialPanel()
        self.addCleanup(panel.close)
        material = TerrainMaterial()
        material.parallax_self_shadow.strength = 0.123456
        emitted = []
        panel.changed.connect(lambda: emitted.append(True))
        panel.set_material(material)
        self.assertEqual(material.parallax_self_shadow.strength, 0.123456)
        self.assertEqual(emitted, [])
        panel.self_shadow_enabled.setChecked(True)
        panel.self_shadow_strength.setValue(0.625)
        panel.self_shadow_bias.setValue(0.003)
        panel.self_shadow_minimum_light_z.setValue(0.2)
        panel.self_shadow_min_steps.setValue(12)
        panel.self_shadow_max_steps.setValue(40)
        self.assertEqual(len(emitted), 6)
        restored = ParallaxSelfShadowSettings.from_dict(material.parallax_self_shadow.to_dict())
        self.assertEqual(restored, material.parallax_self_shadow)
        self.assertEqual((restored.enabled, restored.strength, restored.bias, restored.minimum_light_z,
                          restored.min_steps, restored.max_steps), (True, 0.625, 0.003, 0.2, 12, 40))

        panel.set_material(TerrainMaterial())
        self.assertFalse(panel.self_shadow_enabled.isChecked())
        panel.set_material(material)
        self.assertTrue(panel.self_shadow_enabled.isChecked())
        self.assertAlmostEqual(panel.self_shadow_strength.value(), 0.625)
        self.assertEqual(panel.self_shadow_max_steps.value(), 40)
        panel.self_shadow_min_steps.setValue(41)
        with self.assertRaisesRegex(ValueError, "steps must satisfy"):
            material.parallax_self_shadow.validate()

    def test_displacement_controls_author_and_restore_settings(self):
        from awt.material import MaterialDisplacementSettings

        panel = MaterialPanel()
        self.addCleanup(panel.close)
        self.assertIn("gaps within uneven terrain", panel.displacement_note.text())
        material = TerrainMaterial()
        material.displacement.reference_height = 0.123456
        emitted = []
        panel.changed.connect(lambda: emitted.append(True))
        panel.set_material(material)
        self.assertEqual(material.displacement.reference_height, 0.123456)
        self.assertEqual(emitted, [])
        panel.displacement_texture._set("missing.png")
        panel.displacement_channel.setCurrentIndex(2)
        panel.displacement_invert.setChecked(True)
        panel.displacement_scale.setValue(0.5)
        panel.displacement_reference.setValue(0.4)
        panel.displacement_maximum.setValue(0.2)
        panel.displacement_subdivision.setValue(2)
        panel.displacement_enabled.setChecked(True)
        self.assertEqual(len(emitted), 8)
        saved = material.displacement.to_dict(None)
        self.assertEqual(MaterialDisplacementSettings.from_dict(saved, None), material.displacement)
        panel.set_material(TerrainMaterial())
        panel.set_material(material)
        self.assertTrue(panel.displacement_enabled.isChecked())
        self.assertEqual(panel.displacement_texture.path(), "missing.png")
        self.assertEqual(panel.displacement_channel.currentIndex(), 2)
        self.assertTrue(panel.displacement_invert.isChecked())
        self.assertEqual(panel.displacement_subdivision.value(), 2)
        panel.displacement_geometry_state.setCurrentIndex(1)
        with self.assertRaisesRegex(ValueError, "disabled"):
            material.displacement.validate_settings()

    def test_distance_lod_dialog_validates_without_mutating_original(self):
        from awt.gui.material_panel import DistanceLodDialog
        from awt.material import MaterialDistanceLodBand, MaterialDistanceLodSettings

        original = MaterialDistanceLodSettings(True, [
            MaterialDistanceLodBand(0.0, 100.123456789, 0.0, ["NORMAL_MAPS"]),
            MaterialDistanceLodBand(100.123456789, 1000.0, 0.0, ["NORMAL_MAPS"]),
        ])
        dialog = DistanceLodDialog(original)
        self.addCleanup(dialog.close)
        dialog.accept()
        self.assertEqual(dialog.result_settings, original)
        self.assertIsNot(dialog.result_settings, original)
        self.assertIsNot(dialog.result_settings.bands[0], original.bands[0])

        dialog = DistanceLodDialog(original)
        self.addCleanup(dialog.close)
        dialog.bands.item(1, 0).setText("101")
        dialog.accept()
        self.assertIn("contiguous", dialog.error.text())
        self.assertIsNone(dialog.result_settings)
        self.assertEqual(original.bands[1].start_meters, 100.123456789)
        dialog.bands.item(1, 0).setText("100.123456789")
        dialog.bands.item(1, 3).setText("POM, UNKNOWN")
        dialog.accept()
        self.assertIn("registered IDs", dialog.error.text())
        dialog.bands.item(1, 3).setText("POM")
        dialog.accept()
        self.assertIn("must be positive", dialog.error.text())
        dialog.bands.item(0, 2).setText("5")
        dialog._add_band()
        dialog.accept()
        self.assertTrue(dialog.result_settings.enabled)
        self.assertEqual(dialog.result_settings.bands[0].transition_meters, 5)
        self.assertEqual(dialog.result_settings.bands[2].preferred_features, ["POM"])
        self.assertEqual(len(original.bands), 2)

    def test_distance_lod_panel_authors_and_restores_settings(self):
        from awt.gui.material_panel import DistanceLodDialog

        panel = MaterialPanel()
        self.addCleanup(panel.close)
        material = TerrainMaterial()
        panel.set_material(material)
        emitted = []
        panel.changed.connect(lambda: emitted.append(True))

        dialog = DistanceLodDialog(material.distance_lod, panel)

        def edit():
            dialog.enabled.setChecked(True)
            dialog.accept()
            return dialog.result()

        with patch("awt.gui.material_panel.DistanceLodDialog", return_value=dialog), \
                patch.object(dialog, "exec", side_effect=edit):
            panel.distance_lod_edit.click()
        self.assertEqual(len(emitted), 1)
        self.assertTrue(material.distance_lod.enabled)
        self.assertEqual(len(material.distance_lod.bands), 2)
        restored = TerrainMaterial.from_dict(material.to_dict(None), None)
        panel.set_material(TerrainMaterial())
        panel.set_material(restored)
        self.assertIn("Enabled (2 bands)", panel.distance_lod_status.text())
        self.assertIn("does not apply", panel.distance_lod_status.text())
        with patch.object(DistanceLodDialog, "exec", return_value=QDialog.DialogCode.Rejected):
            panel.distance_lod_edit.click()
        self.assertEqual(len(emitted), 1)
        self.assertEqual(restored.distance_lod, material.distance_lod)

    def test_viewer_reports_unrendered_material_effects(self):
        from awt.gui.viewer3d import Viewer3D

        class ViewerState:
            _material = TerrainMaterial()

        state = ViewerState()
        self.assertEqual(Viewer3D._unsupported_material_message(state), "")
        state._material.displacement.enabled = True
        self.assertIn("material displacement", Viewer3D._unsupported_material_message(state))
        state._material.distance_lod.enabled = True
        self.assertIn("material distance LOD", Viewer3D._unsupported_material_message(state))
        state._material.parallax_self_shadow.enabled = True
        self.assertIn("parallax self-shadow", Viewer3D._unsupported_material_message(state))
        state._material.parallax_mode = "PARALLAX_OCCLUSION"
        detailed = Viewer3D._unsupported_material_message(state, detailed=True)
        self.assertNotIn("parallax self-shadow", detailed)
        self.assertIn("even at zero strength", detailed)
        self.assertNotIn("material displacement", detailed)
        self.assertIn("material distance LOD", detailed)
        state._detailed_missing_shadow_heights = True
        self.assertIn("layers without height maps", Viewer3D._unsupported_material_message(state, detailed=True))
        state._material.triplanar.enabled = True
        self.assertIn("parallax self-shadow", Viewer3D._unsupported_material_message(state, detailed=True))

    def test_unsupported_shader_selections_survive_unrelated_edits(self):
        panel = MaterialPanel()
        self.addCleanup(panel.close)
        material = TerrainMaterial()
        material.terrain_shader_version = "2.9.0"
        material.parallax_mode = "FUTURE_MODE"
        material.height_blend_strength = 0.123456
        material.parallax_max_steps = 300
        panel.set_material(material)
        self.assertIn("Unsupported", panel.terrain_shader_version.currentText())
        self.assertIn("Unsupported", panel.parallax_mode.currentText())
        panel.double_sided.setChecked(not material.double_sided)
        self.assertEqual(material.terrain_shader_version, "2.9.0")
        self.assertEqual(material.parallax_mode, "FUTURE_MODE")
        self.assertEqual(material.height_blend_strength, 0.123456)
        self.assertEqual(material.parallax_max_steps, 300)
        panel.set_material(TerrainMaterial())
        self.assertEqual(panel.terrain_shader_version.findData("2.9.0"), -1)
        self.assertEqual(panel.parallax_mode.findData("FUTURE_MODE"), -1)

    def test_shader_auto_upgrade_requires_opt_in_and_respects_legacy_and_unknown_data(self):
        panel = MaterialPanel()
        self.addCleanup(panel.close)
        material = panel.material()
        panel.height_blend.setChecked(True)
        self.assertEqual(material.terrain_shader_version, "2.0.0")
        panel.auto_upgrade_shader.setChecked(True)
        self.assertEqual(material.terrain_shader_version, "2.1.0")
        self.assertEqual(panel.terrain_shader_version.currentData(), "2.1.0")
        self.assertIn("Upgraded", panel.shader_upgrade_status.text())

        panel.terrain_shader_version.setCurrentIndex(panel.terrain_shader_version.findData("2.0.0"))
        self.assertFalse(panel.auto_upgrade_shader.isChecked())
        self.assertEqual(material.terrain_shader_version, "2.0.0")
        self.assertIn("disabled", panel.shader_upgrade_status.text())

        material = TerrainMaterial()
        panel.set_material(material)
        self.assertFalse(panel.auto_upgrade_shader.isChecked())
        panel.auto_upgrade_shader.setChecked(True)
        rules = material.rules_digest()
        panel.surface_editor.height.factor.setValue(0.5)
        self.assertEqual(material.terrain_shader_version, "2.1.0")
        self.assertEqual(material.rules_digest(), rules)
        self.assertEqual(TerrainMaterial.from_dict(material.to_dict(None), None).terrain_shader_version, "2.1.0")

        material = TerrainMaterial()
        panel.set_material(material)
        panel.auto_upgrade_shader.setChecked(True)
        panel.surface_editor.normal_strength.setValue(0.65)
        self.assertEqual(material.surface("grass").normal_strength, 0.65)
        self.assertEqual(material.terrain_shader_version, "2.1.0")
        panel.surface_editor.blend_softness.setValue(0.5)
        self.assertEqual(material.surface("grass").blend_softness, 0.5)
        self.assertEqual(material.terrain_shader_version, "2.2.0")
        restored = TerrainMaterial.from_dict(material.to_dict(None), None)
        self.assertEqual(restored.surface("grass").blend_softness, 0.5)
        self.assertEqual(restored.terrain_shader_version, "2.2.0")

        future = TerrainMaterial()
        future.unknown_terrain_shader_settings = {"future": True}
        panel.set_material(future)
        panel.auto_upgrade_shader.setChecked(True)
        panel.height_blend.setChecked(True)
        self.assertEqual(future.terrain_shader_version, "2.0.0")
        self.assertEqual(future.unknown_terrain_shader_settings, {"future": True})
        self.assertIn("unavailable", panel.shader_upgrade_status.text())

        future.unknown_terrain_shader_settings = {}
        future.terrain_shader_version = "2.9.0"
        panel.set_material(future)
        panel.auto_upgrade_shader.setChecked(True)
        self.assertEqual(future.terrain_shader_version, "2.9.0")
        self.assertIn("unsupported profile", panel.shader_upgrade_status.text())

    def test_shader_auto_upgrade_after_material_set_import(self):
        from PIL import Image
        from PySide6.QtWidgets import QDialog
        from awt.material_set_import import scan_material_sets

        panel = MaterialPanel()
        self.addCleanup(panel.close)
        panel.auto_upgrade_shader.setChecked(True)
        with tempfile.TemporaryDirectory() as directory:
            Image.new("RGB", (4, 4), (120, 80, 40)).save(os.path.join(directory, "sample_albedo.png"))
            Image.new("L", (4, 4), 128).save(os.path.join(directory, "sample_height.png"))
            scan = scan_material_sets(directory)
            with patch("awt.gui.material_panel.QFileDialog.getExistingDirectory", return_value=directory), \
                    patch("awt.gui.material_panel.QSettings"), \
                    patch("awt.gui.material_panel.QMessageBox.information"), \
                    patch("awt.gui.material_panel.MaterialSetImportDialog") as dialog_class:
                dialog = dialog_class.return_value
                dialog.exec.return_value = QDialog.DialogCode.Accepted
                dialog.scan = scan
                dialog.selected_names = {"sample"}
                dialog.conflict_choices = {}
                dialog.update_existing = False
                panel._import_surface_sets()
            self.assertTrue(panel.material().surface("sample").height_map.path)
            self.assertEqual(panel.material().terrain_shader_version, "2.1.0")
            self.assertIn("Upgraded", panel.shader_upgrade_status.text())

    def test_sixteen_bit_multichannel_tiff_height_preview_preserves_selected_channel(self):
        import tifffile
        from awt.gui.preview_shader import _height_samples

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "height.tiff")
            values = np.zeros((2, 3, 4), dtype=np.uint16)
            values[..., 1] = [[1000, 1001, 1002], [30000, 30001, 30002]]
            values[..., 3] = 65535
            tifffile.imwrite(path, values, photometric="rgb", planarconfig="contig")
            actual = _height_samples(MapSlot(path, channel=1))
            np.testing.assert_allclose(actual, values[..., 1].astype(np.float32) / 65535.0, atol=1e-7)
            self.assertGreater(float(actual[0, 1] - actual[0, 0]), 0.0)

    def test_interlaced_rgb16_height_preview_preserves_transparency(self):
        import struct
        import zlib
        from awt.adm_export import _core
        from awt.gui.preview_shader import _height_samples

        _core()
        from adm_blender.core.png import _chunk
        values = (np.arange(9 * 11 * 3, dtype=np.uint16) * 211).reshape(9, 11, 3)
        transparent = tuple(int(value) for value in values[3, 5])
        layouts = [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
                   (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]
        rows = []
        for x, y, dx, dy in layouts:
            pixels = values[y::dy, x::dx]
            if pixels.shape[0] and pixels.shape[1]:
                rows.extend(b"\x00" + row.astype(">u2").tobytes() for row in pixels)
        png = (b"\x89PNG\r\n\x1a\n"
               + _chunk(b"IHDR", struct.pack(">IIBBBBB", 11, 9, 16, 2, 0, 0, 1))
               + _chunk(b"tRNS", struct.pack(">HHH", *transparent))
               + _chunk(b"IDAT", zlib.compress(b"".join(rows))) + _chunk(b"IEND", b""))
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "height.png")
            with open(path, "wb") as stream:
                stream.write(png)
            np.testing.assert_allclose(_height_samples(MapSlot(path, channel=1)),
                                       values[..., 1].astype(np.float32) / 65535, atol=1e-7)
            expected_alpha = np.ones((9, 11), dtype=np.float32)
            expected_alpha[3, 5] = 0
            np.testing.assert_array_equal(_height_samples(MapSlot(path, channel=3)), expected_alpha)

    def test_r16_gpu_height_preview_checks_pixel_limit_before_decoding(self):
        from awt.adm_export import _core
        from awt.gui.preview_shader import _height_samples

        _core()
        from adm_blender.core import gputex
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "height.dds")
            data, _ = gputex.encode_scalar(np.zeros((3, 3), dtype=np.uint16), gputex.MIME_DDS, "R16")
            with open(path, "wb") as stream:
                stream.write(data)
            with patch("awt.gui.preview_shader.MAX_TEXTURE_PIXELS", 4), \
                    patch.object(gputex, "decode_scalar_level", side_effect=AssertionError("decoded too early")):
                with self.assertRaisesRegex(ValueError, "dimensions exceed"):
                    _height_samples(MapSlot(path))

    def test_surface_edits_preserve_unmodified_shader_precision(self):
        panel = MaterialPanel()
        self.addCleanup(panel.close)
        material = TerrainMaterial()
        surface = material.surface("grass")
        surface.ao_strength = 0.123456
        surface.height_scale = 0.345678
        surface.height_bias = 0.123456
        surface.parallax_scale = 0.012345
        panel.set_material(material)
        panel.surface_editor.repeat.setValue(5.0)
        self.assertEqual(surface.ao_strength, 0.123456)
        self.assertEqual(surface.height_scale, 0.345678)
        self.assertEqual(surface.height_bias, 0.123456)
        self.assertEqual(surface.parallax_scale, 0.012345)
        panel.surface_editor.ao.channel.setCurrentIndex(1)
        self.assertEqual(surface.ao_map.channel, 1)
        self.assertEqual(surface.ao_strength, 0.123456)
        self.assertEqual(surface.height_scale, 0.345678)

    def test_texture_picker_reports_gpu_and_source_metadata(self):
        from PIL import Image
        from awt.adm_export import _core
        from awt.gui.material_panel import TexturePicker
        _core()
        from adm_blender.core import gputex

        with tempfile.TemporaryDirectory() as directory:
            picker = TexturePicker("Height")
            self.addCleanup(picker.close)
            values = np.array([[0, 1], [32768, 65535]], dtype=np.uint16)
            blob, _ = gputex.encode_scalar(values, gputex.MIME_DDS, "R16", mipmaps=True)
            gpu = os.path.join(directory, "height.dds")
            with open(gpu, "wb") as stream:
                stream.write(blob)
            picker.set_path(gpu)
            info = picker.info.text()
            for expected in ("2 x 2", "R16 16-bit", "linear", "2 mip(s)", "10 bytes GPU payload", "external"):
                self.assertIn(expected, info)
            source = os.path.join(directory, "height.tiff")
            Image.fromarray(values).save(source)
            picker.set_path(source)
            for expected in ("2 x 2", "TIFF 16-bit/channel", "1 source level", "32 bytes", "external"):
                self.assertIn(expected, picker.info.text())
            with open(gpu, "wb") as stream:
                stream.write(b"DDS ")
            picker.set_path(gpu)
            self.assertIn("Texture information unavailable:", picker.info.text())
            picker.set_path("")
            self.assertEqual(picker.info.text(), "")

    def test_surface_preview_parallax_and_pom_render_view_dependent_offsets(self):
        import pyvista as pv
        from PIL import Image
        from awt.adm_export import _core
        _core()
        from adm_blender.core.material_math import parallax_offset, parallax_occlusion

        with tempfile.TemporaryDirectory() as directory:
            albedo = os.path.join(directory, "gradient.png")
            height = os.path.join(directory, "height.png")
            gradient = np.broadcast_to(np.arange(256, dtype=np.uint8)[None, :, None], (32, 256, 3)).copy()
            Image.fromarray(gradient).save(albedo)
            Image.new("L", (32, 32), 51).save(height)
            surface = Surface("test", albedo=albedo, height_map=MapSlot(height),
                              repeat_m=15.0, parallax_scale=0.2)
            material = TerrainMaterial(parallax_mode="NONE")
            preview = MaterialPreview()
            self.addCleanup(preview.shutdown)
            preview.mode.setCurrentIndex(1)
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.enable_parallel_projection()

            def sample(mode, camera, lit=False):
                material.parallax_mode = mode
                preview.set_material(material)
                preview.set_surface(surface)
                plotter.clear()
                if lit:
                    plotter.add_light(pv.Light(position=(10, 0, 20), focal_point=(0, 0, 0)))
                plotter.add_actor(preview._actor, reset_camera=False)
                plotter.camera_position = [camera, (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_scale = 10
                plotter.show(auto_close=False)
                return int(plotter.screenshot(return_img=True)[100, 100, 0])

            none = sample("NONE", (12, 0, 20))
            single = sample("PARALLAX", (12, 0, 20))
            pom = sample("PARALLAX_OCCLUSION", (12, 0, 20))
            single_offset = parallax_offset((0.5, 0.5), (12, 0, 20), 0.2, scale=0.2)
            pom_offset, _ = parallax_occlusion((0.5, 0.5), (12, 0, 20), lambda _: 0.2, scale=0.2)
            self.assertAlmostEqual(single - none, single_offset[0] * 255, delta=3)
            self.assertAlmostEqual(pom - none, pom_offset[0] * 255, delta=3)
            frontal = sample("PARALLAX_OCCLUSION", (0, 0, 20))
            frontal_none = sample("NONE", (0, 0, 20))
            self.assertAlmostEqual(frontal, frontal_none, delta=2)
            back_none = sample("NONE", (12, 0, -20))
            back_pom = sample("PARALLAX_OCCLUSION", (12, 0, -20))
            self.assertGreater(back_none, 10)
            self.assertAlmostEqual(back_none, back_pom, delta=2)
            surface.height_map.invert = True
            inverted = sample("PARALLAX_OCCLUSION", (12, 0, 20))
            self.assertGreater(inverted, pom + 5)

            normal = os.path.join(directory, "normal.png")
            orm = os.path.join(directory, "orm.png")
            emission = os.path.join(directory, "emission.png")
            Image.new("RGB", (32, 32), (128, 128, 255)).save(normal)
            Image.new("RGB", (32, 32), (255, 180, 90)).save(orm)
            Image.new("RGB", (32, 32), (20, 10, 5)).save(emission)
            surface.normal = normal
            surface.ao_map = MapSlot(orm, channel=0)
            surface.roughness_map = MapSlot(orm, channel=1)
            surface.metallic_map = MapSlot(orm, channel=2)
            surface.emission = emission
            surface.height_map.invert = False
            lit_none = sample("NONE", (12, 0, 20), lit=True)
            lit_pom = sample("PARALLAX_OCCLUSION", (12, 0, 20), lit=True)
            self.assertGreater(lit_none, 5)
            self.assertGreater(abs(lit_none - lit_pom), 3)

    def test_parallax_height_sampling_preserves_r16_and_missing_channels(self):
        from PIL import Image
        from awt.gui.preview_shader import _height_samples
        from awt.adm_export import _core
        _core()
        from adm_blender.core import gputex
        from adm_blender.core.png import encode_png

        values = np.array([[1, 255], [1000, 65535]], dtype=np.uint16)
        with tempfile.TemporaryDirectory() as directory:
            for mime, extension in ((gputex.MIME_DDS, "dds"), (gputex.MIME_KTX2, "ktx2")):
                path = os.path.join(directory, "height." + extension)
                data, _ = gputex.encode_scalar(values, mime, "R16", mipmaps=False)
                with open(path, "wb") as stream:
                    stream.write(data)
                np.testing.assert_allclose(_height_samples(MapSlot(path)), values / 65535.0, atol=1e-7)
                np.testing.assert_array_equal(_height_samples(MapSlot(path, channel=1)), 0.0)
                np.testing.assert_array_equal(_height_samples(MapSlot(path, channel=3)), 1.0)
            rgba = np.zeros((2, 2, 4), dtype=">u2")
            rgba[..., 0] = values
            rgba[..., 3] = 65535
            path = os.path.join(directory, "fallback.png")
            with open(path, "wb") as stream:
                stream.write(encode_png(2, 2, rgba.tobytes(), 4, bit_depth=16))
            np.testing.assert_allclose(_height_samples(MapSlot(path)), values / 65535.0, atol=1e-7)
            np.testing.assert_allclose(_height_samples(MapSlot(path, invert=True)),
                                       1.0 - values / 65535.0, atol=1e-7)
            path = os.path.join(directory, "height.tiff")
            Image.fromarray(values).save(path)
            np.testing.assert_allclose(_height_samples(MapSlot(path)), values / 65535.0, atol=1e-7)

    def test_multi_surface_height_blend_retains_r16_precision(self):
        from awt.adm_export import _core
        _core()
        from adm_blender.core import gputex

        with tempfile.TemporaryDirectory() as directory:
            surfaces = []
            for value in (32768, 32769):
                path = os.path.join(directory, f"height{value}.dds")
                data, _ = gputex.encode_scalar(np.full((2, 2), value, dtype=np.uint16),
                                               gputex.MIME_DDS, "R16", mipmaps=False)
                with open(path, "wb") as stream:
                    stream.write(data)
                surfaces.append(Surface(str(value), repeat_m=15, height_map=MapSlot(path)))
            _, weights = compose_preview(surfaces, [1, 1], size=2, height_blend=True,
                                         transition=1.0 / 65535.0)
            self.assertAlmostEqual(float(weights[1, 0, 0]), 1.0 / (1.0 + math.exp(-1)), delta=0.001)

    def test_parallax_renders_all_surface_preview_shapes_with_lighting(self):
        import pyvista as pv
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            albedo = os.path.join(directory, "gradient.png")
            height = os.path.join(directory, "height.png")
            normal = os.path.join(directory, "normal.png")
            gradient = np.broadcast_to(np.arange(256, dtype=np.uint8)[None, :, None], (32, 256, 3)).copy()
            Image.fromarray(gradient).save(albedo)
            Image.new("L", (32, 32), 51).save(height)
            Image.new("RGB", (32, 32), (128, 128, 255)).save(normal)
            surface = Surface("test", albedo=albedo, normal=normal, height_map=MapSlot(height),
                              repeat_m=3.0, parallax_scale=0.15)
            material = TerrainMaterial()
            preview = MaterialPreview()
            self.addCleanup(preview.shutdown)
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.enable_parallel_projection()
            for shape in range(3):
                preview.mode.setCurrentIndex(shape)
                images = []
                for mode in ("NONE", "PARALLAX_OCCLUSION"):
                    material.parallax_mode = mode
                    preview.set_material(material)
                    preview.set_surface(surface)
                    plotter.clear()
                    plotter.add_light(pv.Light(position=(10, 0, 20), focal_point=(0, 0, 0)))
                    plotter.add_actor(preview._actor, reset_camera=False)
                    camera = (3, -5, 4) if shape == 0 else (12, 0, 20)
                    plotter.camera_position = [camera, (0, 0, 0), (0, 1, 0)]
                    plotter.camera.parallel_scale = 1.0 if shape == 0 else 10.0
                    plotter.show(auto_close=False)
                    images.append(plotter.screenshot(return_img=True))
                self.assertGreater(np.count_nonzero(images[1]), 1000, f"shape {shape} failed to render")
                self.assertGreater(np.count_nonzero(np.abs(images[1].astype(int) - images[0]) > 5),
                                   100, f"shape {shape} has no visible POM")

    def test_detailed_terrain_preview_renders_pom_and_keeps_fast_modes(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.viewer3d import DETAILED_MATERIAL_MODE, MATERIAL_MODE, Viewer3D, load_tiles
        from awt.material import Biome, BiomeSurface
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            heightmap = os.path.join(directory, "terrain.npy")
            np.save(heightmap, np.zeros((33, 33), dtype=np.float32))
            albedo = os.path.join(directory, "albedo.png")
            height = os.path.join(directory, "height.png")
            pixels = np.broadcast_to(np.arange(256, dtype=np.uint8)[None, :, None], (32, 256, 3)).copy()
            Image.fromarray(pixels).save(albedo)
            Image.new("L", (32, 32), 51).save(height)
            material = TerrainMaterial()
            material.biomes = [Biome("test", surfaces=[BiomeSurface("grass")])]
            surface = material.surface("grass")
            surface.color = [255, 255, 255]
            surface.albedo = albedo
            surface.height_map.path = height
            surface.repeat_m = 32
            surface.parallax_scale = 0.2
            params = BuildParams(input_path=heightmap, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            viewer = Viewer3D()
            self.addCleanup(viewer.shutdown)
            viewer.resize(400, 400)
            viewer.show()
            self.app.processEvents()
            viewer.set_manifest(manifest)
            viewer._tiles = [(0, 0)]
            viewer.color.blockSignals(True)
            viewer.color.setCurrentIndex(DETAILED_MATERIAL_MODE)
            viewer.color.blockSignals(False)
            viewer._data = load_tiles(manifest, viewer._tiles, 0, detailed=True)
            viewer.set_material(material)
            self.assertIn("Detailed material configured", viewer.status.text())
            self.assertIsNotNone(viewer._actor)
            plotter = pv.Plotter(off_screen=True, window_size=(300, 300))
            self.addCleanup(plotter.close)
            plotter.set_background("black")

            def render():
                plotter.clear()
                plotter.add_light(pv.Light(position=(28, 16, 25), focal_point=(16, 16, 0)))
                for actor in [viewer._actor] + viewer._extra_actors:
                    plotter.add_actor(actor, reset_camera=False)
                plotter.camera_position = [(28, 16, 25), (16, 16, 0), (0, 1, 0)]
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True).astype(int)

            unshifted = render()
            material.parallax_mode = "PARALLAX_OCCLUSION"
            viewer.set_material(material)
            pom = render()
            self.assertIn("Detailed material configured", viewer.status.text())
            self.assertGreater(np.count_nonzero(np.abs(pom - unshifted) > 5), 100)
            Image.new("L", (32, 32), 204).save(height)
            viewer.set_material(material)
            changed = render()
            self.assertGreater(np.count_nonzero(np.abs(changed - pom) > 5), 100)
            with patch("awt.gui.viewer3d.DETAIL_TEXTURE_BUDGET", 1024):
                viewer._redraw()
            self.assertIn("decoded texture budget", viewer.status.text())
            self.assertIsNone(viewer._actor)
            material.surfaces = [surface for surface in material.surfaces if surface.name != "grass"]
            viewer.set_material(material)
            self.assertIn("no longer in the library", viewer.status.text())
            self.assertIsNone(viewer._actor)
            viewer.color.setCurrentIndex(0)
            self.assertIsNotNone(viewer._actor)
            self.assertFalse(viewer._extra_actors)
            self.assertEqual(MATERIAL_MODE, viewer.color.findText("Material"))

    def test_detailed_terrain_preview_renders_triplanar_maps_and_rejects_anti_tiling(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.viewer3d import DETAILED_MATERIAL_MODE, Viewer3D, load_tiles
        from awt.material import Biome, BiomeSurface
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            y, x = np.indices((33, 33), dtype=np.float32)
            heightmap = os.path.join(directory, "terrain.npy")
            np.save(heightmap, (x * 0.75 + y * 0.55 + np.sin(x / 4.0) * 2.0).astype(np.float32))
            grid_y, grid_x = np.indices((64, 64), dtype=np.uint16)
            albedo = np.stack(((grid_x * 4) % 256, (grid_y * 4) % 256,
                               ((grid_x + grid_y) * 2) % 256), axis=-1).astype(np.uint8)
            normal = np.stack((128 + (np.sin(grid_x / 5.0) * 55).astype(np.int16),
                               128 + (np.cos(grid_y / 6.0) * 45).astype(np.int16),
                               np.full_like(grid_x, 245)), axis=-1).clip(0, 255).astype(np.uint8)
            height = ((grid_x * 3 + grid_y * 2) % 256).astype(np.uint8)
            albedo_path = os.path.join(directory, "albedo.png")
            normal_path = os.path.join(directory, "normal.png")
            height_path = os.path.join(directory, "height.png")
            Image.fromarray(albedo).save(albedo_path)
            Image.fromarray(normal).save(normal_path)
            Image.fromarray(height).save(height_path)

            material = TerrainMaterial()
            material.biomes = [Biome("test", surfaces=[
                BiomeSurface("grass"), BiomeSurface("rock"),
            ], noise=0.8)]
            material.height_blend_enabled = True
            material.parallax_mode = "PARALLAX_OCCLUSION"
            material.triplanar.scale = 1.5
            material.triplanar.blend_power = 3
            material.triplanar.offset = [0.17, -0.23]
            for name in ("grass", "rock"):
                surface = material.surface(name)
                surface.albedo = albedo_path
                surface.normal = normal_path
                surface.height_map.path = height_path
                surface.repeat_m = 8.0
                surface.parallax_scale = 0.12

            params = BuildParams(
                input_path=heightmap, out_dir=os.path.join(directory, "build"),
                tile_cells=32, max_errors_m=[0.1], spacing_m=1.0,
            )
            build(params, material)
            manifest = load_manifest(params.out_dir)
            viewer = Viewer3D()
            self.addCleanup(viewer.shutdown)
            viewer.resize(400, 400)
            viewer.show()
            self.app.processEvents()
            viewer.set_manifest(manifest)
            viewer._tiles = [(0, 0)]
            viewer.color.blockSignals(True)
            viewer.color.setCurrentIndex(DETAILED_MATERIAL_MODE)
            viewer.color.blockSignals(False)
            viewer._data = load_tiles(manifest, viewer._tiles, 0, detailed=True)

            plotter = pv.Plotter(off_screen=True, window_size=(300, 300))
            self.addCleanup(plotter.close)
            plotter.set_background("black")

            def render():
                plotter.clear()
                plotter.add_light(pv.Light(position=(36, -8, 70), focal_point=(16, 16, 15)))
                for actor in [viewer._actor] + viewer._extra_actors:
                    plotter.add_actor(actor, reset_camera=False)
                plotter.camera_position = [(36, -8, 70), (16, 16, 15), (0, 1, 0)]
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True).astype(int)

            viewer.set_material(material)
            self.assertIn("Detailed material configured", viewer.status.text())
            uv_projection = render()
            material.triplanar.enabled = True
            viewer.set_material(material)
            self.assertIn("Detailed material configured", viewer.status.text())
            triplanar_projection = render()
            self.assertGreater(
                np.count_nonzero(np.abs(triplanar_projection - uv_projection) > 5), 100)

            material.surface("grass").triplanar_scale = 2.0
            viewer.set_material(material)
            scaled_projection = render()
            self.assertGreater(np.count_nonzero(np.abs(scaled_projection - triplanar_projection) > 5), 100)

            material.anti_tiling.enabled = True
            viewer.set_material(material)
            self.assertIn("cannot be combined", viewer.status.text())
            self.assertIsNone(viewer._actor)

    def test_collision_inspection_colors_faces_reports_hover_and_rejects_escaping_paths(self):
        import time
        from awt.gui.viewer3d import Viewer3D, load_collision_tiles
        from awt.material import PhysicalMaterial
        from awt.pipeline import BuildParams, build, load_manifest
        from tests.test_pipeline import _terrain

        with tempfile.TemporaryDirectory() as directory:
            heightmap = os.path.join(directory, "terrain.npy")
            np.save(heightmap, _terrain(49, 65))
            material = TerrainMaterial()
            automatic = PhysicalMaterial("Automatic grass", 0.65, 0.02)
            manual = PhysicalMaterial("Manual override", 0.8, 0.0)
            material.physical_materials.extend((automatic, manual))
            material.surface("grass").physical_material_id = automatic.id
            material.ensure_physical_paint(65, 49)
            material.physical_paint[:, :16] = 1
            params = BuildParams(input_path=heightmap, out_dir=os.path.join(directory, "build"),
                                 tile_cells=64, max_errors_m=[0.2], spacing_m=2.0,
                                 collision_max_error_m=0.8, collision_max_triangles_per_tile=4096)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            data = load_collision_tiles(manifest, [(0, 0)], material)
            physical_names = {item["physical_name"] for item in data["collision_info"]}
            self.assertTrue({"Automatic grass", "Manual override", "Unassigned"} <= physical_names)
            self.assertEqual(len(data["collision_info"]), data["collision_triangles"])
            self.assertGreaterEqual(len(np.unique(data["physical_colors"], axis=0)), 3)

            viewer = Viewer3D()
            self.addCleanup(viewer.shutdown)
            viewer.set_manifest(manifest)
            viewer.set_material(material)
            viewer._tiles = [(0, 0)]
            viewer.collision.setChecked(True)
            deadline = time.monotonic() + 10
            while viewer._loader is not None and viewer._loader.isRunning() and time.monotonic() < deadline:
                self.app.processEvents()
                QTest.qWait(20)
            self.app.processEvents()
            self.assertIn("physical_colors", viewer._data)
            self.assertIn("Collision:", viewer.status.text())
            self.assertIsNotNone(viewer._actor)
            self.assertFalse(viewer.color.isEnabled())
            self.assertTrue(viewer.collision.isEnabled())

            class Picker:
                def Pick(self, *_args):
                    return True

                def GetActor(self):
                    return viewer._actor

                def GetCellId(self):
                    return 0

            class Interactor:
                def GetEventPosition(self):
                    return 0, 0

            viewer._picker = Picker()
            viewer._on_mouse_move(Interactor(), "MouseMoveEvent")
            self.assertIn("x000_y000 face 1", viewer.status.text())
            self.assertIn(data["collision_info"][0]["surface"], viewer.status.text())
            self.assertIn(data["collision_info"][0]["physical_name"], viewer.status.text())

            bad_manifest = dict(manifest)
            bad_manifest["tiles"] = [dict(tile) for tile in manifest["tiles"]]
            bad_manifest["tiles"][0] = dict(bad_manifest["tiles"][0])
            bad_manifest["tiles"][0]["collision"] = dict(bad_manifest["tiles"][0]["collision"])
            bad_manifest["tiles"][0]["collision"]["file"] = "..\\outside.ply"
            with self.assertRaisesRegex(ValueError, "inside the build directory"):
                load_collision_tiles(bad_manifest, [(0, 0)], material)
            with patch("awt.gui.viewer3d.COLLISION_PREVIEW_FILE_BUDGET", 1):
                with self.assertRaisesRegex(ValueError, "preview limit"):
                    load_collision_tiles(manifest, [(0, 0)], material)
            with patch("awt.gui.viewer3d.COLLISION_PREVIEW_TRIANGLE_BUDGET", 0):
                with self.assertRaisesRegex(ValueError, "triangle budget"):
                    load_collision_tiles(manifest, [(0, 0)], material)

    def test_detailed_terrain_preview_loads_two_layers_and_renders_height_blend(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.viewer3d import DETAILED_MATERIAL_MODE, Viewer3D
        from awt.material import Biome, BiomeSurface
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "terrain.npy")
            np.save(path, np.zeros((33, 33), dtype=np.float32))
            material = TerrainMaterial()
            material.biomes = [Biome("test", surfaces=[BiomeSurface("grass"), BiomeSurface("rock")], noise=0.8)]
            for name, color, value in (("grass", [240, 40, 30], 30), ("rock", [20, 50, 240], 220)):
                surface = material.surface(name)
                surface.color = color
                surface.repeat_m = 32
                surface.height_map.path = os.path.join(directory, name + ".png")
                Image.new("L", (8, 8), value).save(surface.height_map.path)
            params = BuildParams(input_path=path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0,
                                 texture_error=0.05)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            viewer = Viewer3D()
            self.addCleanup(viewer.shutdown)
            viewer.show()
            self.app.processEvents()
            viewer.set_manifest(manifest)
            viewer.set_material(material)
            viewer.show_tiles([(0, 0)], 0)
            viewer.color.setCurrentIndex(DETAILED_MATERIAL_MODE)
            for _ in range(500):
                QTest.qWait(10)
                if "Detailed material configured" in viewer.status.text():
                    break
            self.assertIn("Detailed material configured", viewer.status.text())
            self.assertTrue(any(np.count_nonzero(row) >= 2
                                for row in viewer._data["material_tiles"][0]["weights"]))

            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")

            def render():
                plotter.clear()
                plotter.add_light(pv.Light(position=(16, 16, 35), focal_point=(16, 16, 0)))
                for actor in [viewer._actor] + viewer._extra_actors:
                    plotter.add_actor(actor, reset_camera=False)
                plotter.camera_position = [(16, 16, 35), (16, 16, 0), (0, 1, 0)]
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True).astype(int)

            classic = render()
            material.height_blend_enabled = True
            viewer.set_material(material)
            blended = render()
            self.assertGreater(np.count_nonzero(np.abs(blended - classic) > 5), 100)
            with patch("awt.gui.viewer3d.DETAIL_PALETTE_BUDGET", 0):
                viewer._redraw()
            self.assertIn("palette budget", viewer.status.text())
            self.assertIsNone(viewer._actor)

    def test_detailed_terrain_preview_discards_stale_multi_tile_load(self):
        from awt.gui import preview_shader, viewer3d
        from awt.pipeline import load_manifest

        reference = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "reference_project"))
        project = load_project(os.path.join(reference, "advanced_reference.awtp"))
        manifest = load_manifest(project.params.out_dir)
        viewer = viewer3d.Viewer3D()
        self.addCleanup(viewer.shutdown)
        viewer.show()
        self.app.processEvents()
        viewer.set_manifest(manifest)
        viewer.set_material(project.material)
        started = threading.Event()
        release = threading.Event()
        self.addCleanup(release.set)
        original_load = viewer3d.load_tiles

        def delayed_load(*args):
            if not started.is_set():
                started.set()
                if not release.wait(10):
                    raise TimeoutError("Timed out waiting to release the first tile load")
            return original_load(*args)

        original_install = preview_shader.install_layered_preview

        def limited_install(*args, **kwargs):
            kwargs["texture_units"] = min(kwargs["texture_units"], 16)
            return original_install(*args, **kwargs)

        with patch.object(viewer3d, "load_tiles", side_effect=delayed_load), \
                patch.object(preview_shader, "install_layered_preview", side_effect=limited_install), \
                patch.object(preview_shader, "_height_samples", wraps=preview_shader._height_samples) as samples:
            viewer.show_tiles([(0, 0)], 0)
            self.assertTrue(started.wait(5))
            viewer.show_tiles([(0, 1), (1, 0)], 2)
            viewer.color.setCurrentIndex(viewer3d.DETAILED_MATERIAL_MODE)
            release.set()
            for _ in range(1000):
                QTest.qWait(10)
                if "Detailed material configured" in viewer.status.text():
                    break
            self.assertIn("Detailed material configured", viewer.status.text())
            self.assertEqual(len(viewer._data["material_tiles"]), 2)
            self.assertEqual(len(viewer._data["faces"]),
                             viewer3d.triangle_count(manifest, [(0, 1), (1, 0)], 2))
            self.assertEqual(viewer.lod.currentIndex(), 2)
            self.assertIsNotNone(viewer._actor)
            textures = [actor.prop.GetTexture(f"admLayerHeight{i}")
                        for actor in [viewer._actor] + viewer._extra_actors for i in range(4)]
            textures = [texture for texture in textures if texture is not None]
            self.assertGreater(len(textures), len({texture.GetAddressAsString("") for texture in textures}))
            self.assertEqual(samples.call_count, 3 * len({texture.GetAddressAsString("") for texture in textures}))
            import pyvista as pv
            plotter = pv.Plotter(off_screen=True, window_size=(300, 300))
            self.addCleanup(plotter.close)
            for actor in [viewer._actor] + viewer._extra_actors:
                plotter.add_actor(actor, reset_camera=False)
            plotter.reset_camera()
            plotter.show(auto_close=False)
            image = plotter.screenshot(return_img=True)
            self.assertGreater(np.std(image), 10)

    def test_color1_preview_shows_exported_local_palette_channels(self):
        import pyvista as pv
        from vtkmodules.util.numpy_support import vtk_to_numpy
        from awt.gui.viewer3d import COLOR1_MODE, Viewer3D

        viewer = Viewer3D()
        self.addCleanup(viewer.shutdown)
        viewer.show()
        self.app.processEvents()
        weights = np.array([[128, 0, 0, 0, 127], [0, 255, 0, 0, 0],
                            [0, 0, 255, 0, 0], [0, 0, 0, 255, 0]], dtype=np.uint8)
        points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]], dtype=np.float32)
        faces = np.array([[0, 1, 2], [1, 3, 2]], dtype=np.int64)
        viewer._data = {"material_tiles": [{"points": points, "faces": faces, "weights": weights}]}
        viewer.color.setCurrentIndex(COLOR1_MODE)
        self.assertIn("local palette channel", viewer.status.text())
        self.assertTrue(viewer.weight_channel.isVisible())

        def arrays():
            return [vtk_to_numpy(actor.mapper.GetInput().GetPointData().GetArray("channel")).tolist()
                    for actor in [viewer._actor] + viewer._extra_actors]

        plotter = pv.Plotter(off_screen=True, window_size=(150, 150))
        self.addCleanup(plotter.close)

        def render():
            plotter.clear()
            for actor in [viewer._actor] + viewer._extra_actors:
                plotter.add_actor(actor, reset_camera=False)
            plotter.camera_position = [(0.5, 0.5, 3), (0.5, 0.5, 0), (0, 1, 0)]
            plotter.show(auto_close=False)
            return plotter.screenshot(return_img=True).astype(int)

        self.assertCountEqual(arrays(), [[128, 0, 0], [255, 0, 0]])
        red = render()
        viewer.weight_channel.setCurrentIndex(3)
        self.assertCountEqual(arrays(), [[127, 0, 0], [0, 0, 0]])
        alpha = render()
        self.assertGreater(np.count_nonzero(np.abs(red - alpha) > 5), 100)

    def test_scalar_maps_pack_without_resampling_or_losing_height_precision(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.util.numpy_support import vtk_to_numpy
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.png")
            ao_path = os.path.join(directory, "ao.png")
            roughness_path = os.path.join(directory, "roughness.png")
            heights = np.array([[1, 257], [32769, 65534]], dtype=np.uint16)
            Image.fromarray(heights).save(height_path)
            Image.new("RGB", (2, 2), (25, 100, 200)).save(ao_path)
            Image.new("L", (3, 2), 90).save(roughness_path)
            surface = Surface("mixed", height_map=MapSlot(height_path),
                              ao_map=MapSlot(ao_path, channel=1, invert=True),
                              roughness_map=MapSlot(roughness_path))
            plotter = pv.Plotter(off_screen=True)
            self.addCleanup(plotter.close)
            actor = plotter.add_mesh(pv.Plane())
            install_layered_preview(actor, pv, [surface], [1], TerrainMaterial(),
                                    height_blend=True, transition=0.2, strength=1, texture_units=6)
            packed = actor.prop.GetTexture("admLayerHeight0")
            self.assertIsNotNone(packed)
            self.assertIsNotNone(actor.prop.GetTexture("admLayerRoughness0"))
            pixels = vtk_to_numpy(packed.GetInput().GetPointData().GetScalars()).reshape(2, 2, 4)
            np.testing.assert_allclose(np.sort(pixels[..., 0].ravel()), np.sort(heights.ravel() / 65535),
                                       rtol=0, atol=1e-7)
            np.testing.assert_allclose(pixels[..., 1], 155 / 255, rtol=0, atol=1e-7)
            with patch("awt.gui.preview_shader._height_samples") as samples:
                with self.assertRaisesRegex(ValueError, "decoded texture budget"):
                    install_layered_preview(actor, pv, [surface], [1], TerrainMaterial(),
                                            height_blend=True, transition=0.2, strength=1, texture_units=6,
                                            texture_cache={}, texture_budget_bytes=63)
                samples.assert_not_called()

    def test_decoded_texture_budget_counts_allocations_without_a_shared_cache(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.png")
            roughness_path = os.path.join(directory, "roughness.png")
            Image.fromarray(np.array([[100, 200], [300, 400]], dtype=np.uint16)).save(height_path)
            Image.new("L", (3, 2), 90).save(roughness_path)
            surface = Surface("budget", height_map=MapSlot(height_path),
                              roughness_map=MapSlot(roughness_path))
            plotter = pv.Plotter(off_screen=True)
            self.addCleanup(plotter.close)
            actor = plotter.add_mesh(pv.Plane())

            with self.assertRaisesRegex(ValueError, "decoded texture budget"):
                install_layered_preview(actor, pv, [surface], [1], TerrainMaterial(),
                                        height_blend=False, transition=0.2, strength=1, texture_units=8,
                                        texture_budget_bytes=40)

    def test_control_map_preview_binds_linear_texture_weights(self):
        import pyvista as pv
        from vtkmodules.util.numpy_support import vtk_to_numpy
        from awt.gui.preview_shader import install_layered_preview

        control = np.array([[[255, 0, 0, 0], [0, 255, 0, 0]],
                            [[0, 0, 255, 0], [0, 0, 0, 255]]], dtype=np.uint8)
        texture_cache = {}
        plotter = pv.Plotter(off_screen=True)
        self.addCleanup(plotter.close)
        actor = plotter.add_mesh(pv.Plane())
        install_layered_preview(
            actor, pv, [Surface("map")], [1], TerrainMaterial(),
            height_blend=True, transition=0.2, strength=1, texture_units=8,
            control_map_pixels=control, diagnostic=("control", 2), texture_cache=texture_cache,
        )
        texture = actor.prop.GetTexture("admControlMap")
        self.assertIsNotNone(texture)
        self.assertFalse(texture.GetUseSRGBColorSpace())
        self.assertTrue(texture.interpolate)
        self.assertTrue(texture.mipmap)
        self.assertFalse(texture.repeat)
        self.assertEqual(sum(size for _, size in texture_cache.values()), 20)
        pixels = vtk_to_numpy(texture.GetInput().GetPointData().GetScalars()).reshape(2, 2, 4)
        np.testing.assert_array_equal(pixels, control[::-1])

    def test_macro_color_preview_renders_neutral_and_lerp_effects(self):
        import pyvista as pv
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            white_path = os.path.join(directory, "macro-white.png")
            green_path = os.path.join(directory, "macro-green.png")
            transparent_path = os.path.join(directory, "macro-transparent.png")
            from PIL import Image
            Image.new("RGB", (4, 4), (255, 255, 255)).save(white_path)
            Image.new("RGB", (4, 4), (0, 255, 0)).save(green_path)
            Image.new("RGBA", (4, 4), (0, 255, 0, 0)).save(transparent_path)

            def render(macro_color=None):
                plotter = pv.Plotter(off_screen=True, window_size=(96, 96))
                plotter.set_background("black")
                plotter.add_light(pv.Light(position=(0, 0, 5), focal_point=(0, 0, 0)))
                mesh = pv.Plane(i_size=2, j_size=2, i_resolution=2, j_resolution=2)
                actor = plotter.add_mesh(mesh, pbr=True, render=False)
                mapper = vtkPolyDataMapper()
                mapper.SetInputData(mesh)
                mapper.ScalarVisibilityOff()
                actor.SetMapper(mapper)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), 255, dtype=np.uint8)))
                material = TerrainMaterial()
                if macro_color is not None:
                    material.macro_color = macro_color
                install_layered_preview(
                    actor, pv, [Surface("base")], [1], material, height_blend=False,
                    transition=0.2, strength=1, texture_units=8)
                plotter.view_xy()
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = 1.5
                plotter.show(auto_close=False)
                result = plotter.screenshot(return_img=True).astype(int)
                plotter.close()
                return result

            baseline = render()
            neutral = render(MacroColorSettings(path=white_path))
            tint_neutral = render(MacroColorSettings(path=transparent_path, blend_mode="TINT"))
            lerp_neutral = render(MacroColorSettings(path=transparent_path, blend_mode="LERP"))
            multiply = render(MacroColorSettings(path=green_path, blend_mode="MULTIPLY"))
            enabled = render(MacroColorSettings(path=green_path, blend_mode="LERP"))
            shared = render(MacroColorSettings(
                path=green_path, projection="SHARED_WORLD_XZ", blend_mode="LERP",
                scale=[0.1, 0.1], origin=[0.2, 0.0]))
            np.testing.assert_allclose(neutral, baseline, atol=2)
            np.testing.assert_allclose(tint_neutral, baseline, atol=2)
            np.testing.assert_allclose(lerp_neutral, baseline, atol=2)
            self.assertGreater(np.count_nonzero(np.abs(multiply - baseline) > 10), 100)
            self.assertGreater(np.count_nonzero(np.abs(enabled - baseline) > 10), 100)
            self.assertGreater(enabled[48, 48, 1], enabled[48, 48, 0])
            self.assertGreater(shared[48, 48, 1], shared[48, 48, 0])

    def test_detail_maps_render_and_distance_fade_is_neutral_at_endpoints(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from vtkmodules.vtkFiltersCore import vtkPolyDataTangents
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            white_path = os.path.join(directory, "detail-white.png")
            green_path = os.path.join(directory, "detail-green.png")
            normal_path = os.path.join(directory, "detail-normal.png")
            base_normal_path = os.path.join(directory, "base-normal.png")
            roughness_path = os.path.join(directory, "detail-roughness.png")
            Image.new("RGB", (4, 4), (255, 255, 255)).save(white_path)
            Image.new("RGB", (4, 4), (0, 255, 0)).save(green_path)
            Image.new("RGB", (4, 4), (180, 128, 255)).save(normal_path)
            Image.new("RGB", (4, 4), (230, 128, 204)).save(base_normal_path)
            Image.new("L", (4, 4), 64).save(roughness_path)

            def render(albedo_path=None, distance=1.0, fade=False, secondary=False,
                       base_normal=False, normal_strength=1.0, triplanar=False):
                plotter = pv.Plotter(off_screen=True, window_size=(96, 96))
                plotter.set_background("black")
                plotter.add_light(pv.Light(position=(0, 0, 5), focal_point=(0, 0, 0)))
                mesh = pv.Plane(i_size=2, j_size=2, i_resolution=2, j_resolution=2)
                if triplanar:
                    mesh.rotate_x(35.0, inplace=True)
                    mesh.rotate_y(25.0, inplace=True)
                    mesh.point_data["testAssetPosition"] = np.asarray(mesh.points).copy()
                mesh = mesh.triangulate()
                tangents = vtkPolyDataTangents()
                tangents.SetInputData(mesh)
                tangents.Update()
                mesh = pv.wrap(tangents.GetOutput())
                actor = plotter.add_mesh(mesh, pbr=True, render=False)
                mapper = vtkPolyDataMapper()
                mapper.SetInputData(mesh)
                mapper.ScalarVisibilityOff()
                actor.SetMapper(mapper)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), 255, dtype=np.uint8)))
                actor.prop.SetNormalTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), (128, 128, 255), dtype=np.uint8)))
                material = TerrainMaterial(height_blend_enabled=False)
                surface = Surface("detail")
                if base_normal:
                    surface.normal = base_normal_path
                    surface.normal_strength = normal_strength
                material.triplanar.enabled = triplanar
                detail = surface.detail_maps
                detail.albedo = albedo_path or white_path
                detail.albedo_blend_mode = "LERP"
                if secondary:
                    detail.normal = normal_path
                    detail.roughness = roughness_path
                    detail.normal_strength = 0.5
                    detail.roughness_strength = 0.4
                if fade:
                    detail.fade_start_distance = 1.0
                    detail.fade_end_distance = 3.0
                install_layered_preview(
                    actor, pv, [surface], [1], material, height_blend=False,
                    transition=0.2, strength=1, texture_units=8,
                    asset_position_attribute="testAssetPosition" if triplanar else None,
                    triplanar_tile_size_m=2.0 if triplanar else None)
                plotter.camera_position = [(0, 0, distance), (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = 1.5
                plotter.show(auto_close=False)
                result = plotter.screenshot(return_img=True).astype(int)
                plotter.close()
                return result

            baseline = render(distance=1.0)
            midpoint_baseline = render(distance=2.0)
            far_baseline = render(distance=3.0)
            neutral = render(white_path, distance=1.0, fade=True)
            full = render(green_path, distance=1.0, fade=True)
            midpoint = render(green_path, distance=2.0, fade=True)
            faded = render(green_path, distance=3.0, fade=True, secondary=True)
            full_secondary = render(green_path, distance=1.0, fade=True, secondary=True)
            normal_full = render(base_normal=True)
            normal_half = render(base_normal=True, normal_strength=0.5)
            normal_flat = render(base_normal=True, normal_strength=0.0)
            triplanar_full = render(base_normal=True, triplanar=True)
            triplanar_half = render(base_normal=True, normal_strength=0.5, triplanar=True)
            np.testing.assert_allclose(neutral, baseline, atol=2)
            np.testing.assert_allclose(faded, far_baseline, atol=2)
            np.testing.assert_allclose(normal_flat, baseline, atol=2)
            full_error = int(np.abs(full - baseline).sum())
            midpoint_error = int(np.abs(midpoint - midpoint_baseline).sum())
            self.assertGreater(full_error, 1000)
            self.assertGreater(midpoint_error, 100)
            self.assertLess(midpoint_error, full_error)
            self.assertGreater(full[48, 48, 1], full[48, 48, 0])
            self.assertGreater(int(np.abs(full_secondary - baseline).sum()), 1000)
            self.assertGreater(int(np.abs(normal_full - normal_half).sum()), 1000)
            self.assertGreater(int(np.abs(triplanar_full - triplanar_half).sum()), 1000)

    def test_layer_blend_softness_renders_final_weights_after_height_blending(self):
        import pyvista as pv
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview
        from awt.material import Surface, TerrainMaterial
        from adm_blender.core.material_math import terrain_layer_blend_softness

        def render(softness, weights=(0.25, 0.75)):
            plotter = pv.Plotter(off_screen=True, window_size=(96, 96))
            plotter.set_background("black")
            mesh = pv.Plane(i_size=2, j_size=2, i_resolution=2, j_resolution=2).triangulate()
            actor = plotter.add_mesh(mesh, pbr=True, render=False)
            mapper = vtkPolyDataMapper()
            mapper.SetInputData(mesh)
            mapper.ScalarVisibilityOff()
            actor.SetMapper(mapper)
            white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
            white.SetUseSRGBColorSpace(True)
            orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
            orm.SetUseSRGBColorSpace(False)
            actor.prop.SetTexture("albedoTex", white)
            actor.prop.SetORMTexture(orm)
            actor.prop.SetNormalTexture(pv.numpy_to_texture(
                np.full((2, 2, 3), (128, 128, 255), dtype=np.uint8)))
            actor.prop.SetEmissiveTexture(white)
            actor.prop.SetEmissiveFactor(1, 1, 1)
            material = TerrainMaterial(height_blend_enabled=False)
            surfaces = [Surface("soil", color=[255, 0, 0]),
                        Surface("grass", color=[0, 0, 255])]
            for surface, value in zip(surfaces, softness):
                surface.blend_softness = value
            install_layered_preview(
                actor, pv, surfaces, weights, material,
                height_blend=False, transition=0.2, strength=1.0,
                texture_units=8, blend_softness=[surface.blend_softness for surface in surfaces],
                diagnostic=("final", 1))
            plotter.add_light(pv.Light(position=(0, 0, 5), focal_point=(0, 0, 0)))
            plotter.camera_position = [(0, 0, 5), (0, 0, 0), (0, 1, 0)]
            plotter.camera.parallel_projection = True
            plotter.camera.parallel_scale = 1.5
            plotter.show(auto_close=False)
            result = plotter.screenshot(return_img=True).astype(int)
            plotter.close()
            return result

        linear = render((0.0, 0.0))
        softened = render((0.0, 1.0))
        self.assertGreater(int(np.abs(softened - linear).sum()), 1000)
        self.assertGreater(softened[48, 48, 0], linear[48, 48, 0])
        expected = terrain_layer_blend_softness((0.25, 0.75), (0.0, 1.0))
        reference = render((0.0, 0.0), weights=(1.0 - expected[1], expected[1]))
        np.testing.assert_allclose(softened, reference, atol=2)

    def test_anti_tiling_preview_renders_distinct_deterministic_samples(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "asymmetric-noise.png")
            pixels = np.random.default_rng(20261128).integers(
                0, 256, size=(32, 32, 3), dtype=np.uint8)
            Image.fromarray(pixels).save(path)
            normal_path = os.path.join(directory, "normal-noise.png")
            normals = np.empty((32, 32, 3), dtype=np.uint8)
            normals[..., 0] = np.tile(np.linspace(80, 176, 32, dtype=np.uint8), (32, 1))
            normals[..., 1] = np.tile(np.linspace(176, 80, 32, dtype=np.uint8)[:, None], (1, 32))
            normals[..., 2] = 240
            Image.fromarray(normals).save(normal_path)
            height_path = os.path.join(directory, "height-noise.png")
            Image.fromarray(np.random.default_rng(7).integers(
                0, 256, size=(32, 32), dtype=np.uint8)).save(height_path)
            roughness_path = os.path.join(directory, "roughness-noise.png")
            Image.fromarray(np.random.default_rng(8).integers(
                0, 256, size=(32, 32), dtype=np.uint8)).save(roughness_path)

            def render(seed, parallax_mode="NONE"):
                plotter = pv.Plotter(off_screen=True, window_size=(96, 96))
                plotter.set_background("black")
                plotter.add_light(pv.Light(position=(0, 0, 5), focal_point=(0, 0, 0)))
                mesh = pv.Plane(i_size=2, j_size=2, i_resolution=32, j_resolution=32)
                actor = plotter.add_mesh(mesh, pbr=True, render=False)
                mapper = vtkPolyDataMapper()
                mapper.SetInputData(mesh)
                mapper.ScalarVisibilityOff()
                actor.SetMapper(mapper)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), 255, dtype=np.uint8)))
                surface = Surface(
                    "test", albedo=path, normal=normal_path, repeat_m=3.0,
                    height_map=MapSlot(height_path), roughness_map=MapSlot(roughness_path),
                    parallax_scale=0.35)
                install_layered_preview(
                    actor, pv, [surface], [1], TerrainMaterial(
                        parallax_mode=parallax_mode, parallax_min_steps=8,
                        parallax_max_steps=16), height_blend=True,
                    transition=0.2, strength=1, texture_units=16,
                    anti_tiling_seed=seed, anti_tiling_cell_size=1.0)
                plotter.camera_position = [(1.5, 0.8, 3.0), (0, 0, 0), (0, 0, 1)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = 1.5
                plotter.show(auto_close=False)
                result = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return result

            first = render(37)
            same_seed = render(37)
            other_seed = render(38)
            baseline = render(None)
            parallax = render(37, "PARALLAX")
            pom = render(37, "PARALLAX_OCCLUSION")
            np.testing.assert_allclose(first, same_seed, atol=1)
            self.assertGreater(np.count_nonzero(np.abs(first - baseline) > 8), 100)
            self.assertGreater(np.count_nonzero(np.abs(first - other_seed) > 8), 100)
            self.assertGreater(np.count_nonzero(np.abs(first - parallax) > 8), 100)
            self.assertGreater(np.count_nonzero(np.abs(first - pom) > 8), 100)

            plotter = pv.Plotter(off_screen=True)
            self.addCleanup(plotter.close)
            actor = plotter.add_mesh(pv.Plane())
            with self.assertRaisesRegex(ValueError, "unsigned 32-bit"):
                install_layered_preview(
                    actor, pv, [Surface("test")], [1], TerrainMaterial(), height_blend=False,
                    transition=0.2, strength=1, texture_units=8, anti_tiling_seed=-1)
            with self.assertRaisesRegex(ValueError, "cell size"):
                install_layered_preview(
                    actor, pv, [Surface("test")], [1], TerrainMaterial(), height_blend=False,
                    transition=0.2, strength=1, texture_units=8,
                    anti_tiling_seed=1, anti_tiling_cell_size=0.0)
            with self.assertRaisesRegex(ValueError, "signed 32-bit"):
                install_layered_preview(
                    actor, pv, [Surface("test")], [1], TerrainMaterial(), height_blend=False,
                    transition=0.2, strength=1, texture_units=8, uv_scales=[1e6],
                    anti_tiling_seed=1, anti_tiling_cell_size=1e-6)

    def test_stochastic_preview_renders_deterministic_four_tap_sampling(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview
        from awt.material import TerrainDetailMaps

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "stochastic-noise.png")
            pixels = np.random.default_rng(42).integers(
                0, 256, size=(32, 32, 3), dtype=np.uint8)
            Image.fromarray(pixels).save(path)
            normal_path = os.path.join(directory, "stochastic-normal.png")
            normals = np.empty((32, 32, 3), dtype=np.uint8)
            normals[..., 0] = np.tile(np.linspace(80, 176, 32, dtype=np.uint8), (32, 1))
            normals[..., 1] = np.tile(np.linspace(176, 80, 32, dtype=np.uint8)[:, None], (1, 32))
            normals[..., 2] = 240
            Image.fromarray(normals).save(normal_path)
            height_path = os.path.join(directory, "stochastic-height.png")
            Image.fromarray(np.random.default_rng(43).integers(
                0, 256, size=(32, 32), dtype=np.uint8)).save(height_path)

            def render(seed=None, variation=1.0, parallax_mode="NONE"):
                plotter = pv.Plotter(off_screen=True, window_size=(96, 96))
                plotter.set_background("black")
                plotter.add_light(pv.Light(position=(0, 0, 5), focal_point=(0, 0, 0)))
                mesh = pv.Plane(i_size=2, j_size=2, i_resolution=32, j_resolution=32)
                actor = plotter.add_mesh(mesh, pbr=True, render=False)
                mapper = vtkPolyDataMapper()
                mapper.SetInputData(mesh)
                mapper.ScalarVisibilityOff()
                actor.SetMapper(mapper)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), 255, dtype=np.uint8)))
                actor.prop.SetEmissiveTexture(white)
                actor.prop.SetEmissiveFactor(1.0, 1.0, 1.0)
                surface = Surface(
                    "test", albedo=path, normal=normal_path, repeat_m=3.0,
                    height_map=MapSlot(height_path), ao_map=MapSlot(height_path),
                    roughness_map=MapSlot(height_path), metallic_map=MapSlot(height_path),
                    emission=path, parallax_scale=0.35,
                    detail_maps=TerrainDetailMaps(
                        albedo=path, normal=normal_path, roughness=height_path,
                        scale=[4.0, 4.0]))
                install_layered_preview(
                    actor, pv, [surface], [1], TerrainMaterial(
                        parallax_mode=parallax_mode, parallax_min_steps=8,
                        parallax_max_steps=16), height_blend=True,
                    transition=0.2, strength=1, texture_units=16,
                    stochastic_seed=seed, stochastic_cell_size=0.8,
                    stochastic_offset_strength=0.7,
                    stochastic_blend_sharpness=2.5,
                    stochastic_variation_strength=variation)
                plotter.camera_position = [(1.5, 0.8, 3.0), (0, 0, 0), (0, 0, 1)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = 1.5
                plotter.show(auto_close=False)
                result = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return result

            baseline = render()
            first = render(73)
            same_seed = render(73)
            other_seed = render(74)
            no_variation = render(73, variation=0.0)
            parallax = render(73, parallax_mode="PARALLAX")
            pom = render(73, parallax_mode="PARALLAX_OCCLUSION")
            np.testing.assert_allclose(first, same_seed, atol=1)
            np.testing.assert_allclose(no_variation, baseline, atol=2)
            self.assertGreater(np.count_nonzero(np.abs(first - baseline) > 8), 100)
            self.assertGreater(np.count_nonzero(np.abs(first - other_seed) > 8), 100)
            self.assertGreater(np.count_nonzero(np.abs(first - parallax) > 8), 0)
            self.assertGreater(np.count_nonzero(np.abs(first - pom) > 8), 0)

            plotter = pv.Plotter(off_screen=True)
            self.addCleanup(plotter.close)
            actor = plotter.add_mesh(pv.Plane())
            for kwargs, message in (
                ({"stochastic_seed": -1}, "unsigned 32-bit"),
                ({"stochastic_seed": 1, "stochastic_cell_size": 0.0}, "cell size"),
                ({"stochastic_seed": 1, "stochastic_offset_strength": True}, "offset strength"),
                ({"stochastic_seed": 1, "stochastic_blend_sharpness": 8.1}, "blend sharpness"),
                ({"stochastic_seed": 1, "stochastic_variation_strength": 1.1}, "variation strength"),
            ):
                with self.subTest(settings=kwargs), self.assertRaisesRegex(ValueError, message):
                    install_layered_preview(
                        actor, pv, [Surface("test")], [1], TerrainMaterial(), height_blend=False,
                        transition=0.2, strength=1, texture_units=8, **kwargs)

    def test_stochastic_preview_rejects_incompatible_projection_combinations(self):
        import pyvista as pv
        from awt.gui.preview_shader import install_layered_preview

        plotter = pv.Plotter(off_screen=True)
        self.addCleanup(plotter.close)
        actor = plotter.add_mesh(pv.Plane())
        with self.assertRaisesRegex(ValueError, "cannot be combined"):
            install_layered_preview(
                actor, pv, [Surface("test")], [1], TerrainMaterial(), height_blend=False,
                transition=0.2, strength=1, texture_units=8,
                stochastic_seed=1, anti_tiling_seed=1)
        material = TerrainMaterial()
        material.triplanar.enabled = True
        with self.assertRaisesRegex(ValueError, "cannot be combined"):
            install_layered_preview(
                actor, pv, [Surface("test")], [1], material, height_blend=False,
                transition=0.2, strength=1, texture_units=8, stochastic_seed=1,
                asset_position_attribute="position", triplanar_tile_size_m=1.0)

    def test_stochastic_vtk_tap_matches_reference_hash_vector(self):
        import pyvista as pv
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview
        from adm_blender.core.material_math import terrain_stochastic_taps

        def encode_srgb(value):
            return 12.92 * value if value <= 0.0031308 else 1.055 * value ** (1 / 2.4) - 0.055

        cell_size, offset_strength, sharpness = 0.25, 0.7, 2.5
        vectors = (
            ((0.5, 0.5), 73),
            ((-0.3, -0.3), 0xFFFFFFFF),
            ((2.125, -1.875), 0x80000000),
        )
        for uv, seed in vectors:
            taps = terrain_stochastic_taps(
                uv, seed, cell_size, offset_strength, sharpness)
            for tap_index, tap in enumerate(taps):
                with self.subTest(uv=uv, seed=seed, tap=tap_index):
                    plotter = pv.Plotter(off_screen=True, window_size=(64, 64))
                    self.addCleanup(plotter.close)
                    plotter.set_background("black")
                    mesh = pv.Plane(i_size=2, j_size=2, i_resolution=4, j_resolution=4)
                    mesh.active_texture_coordinates = np.tile(
                        np.asarray(uv, dtype=np.float32), (mesh.n_points, 1))
                    actor = plotter.add_mesh(mesh, pbr=True, render=False)
                    mapper = vtkPolyDataMapper()
                    mapper.SetInputData(mesh)
                    mapper.ScalarVisibilityOff()
                    actor.SetMapper(mapper)
                    white_color = pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8))
                    white_color.SetUseSRGBColorSpace(True)
                    white_orm = pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8))
                    actor.prop.SetTexture("albedoTex", white_color)
                    actor.prop.SetORMTexture(white_orm)
                    actor.prop.SetEmissiveTexture(white_color)
                    actor.prop.SetEmissiveFactor(1.0, 1.0, 1.0)
                    install_layered_preview(
                        actor, pv, [Surface("test")], [1], TerrainMaterial(), height_blend=False,
                        transition=0.2, strength=1, texture_units=16, uv_scales=[1],
                        stochastic_seed=seed, stochastic_cell_size=cell_size,
                        stochastic_offset_strength=offset_strength,
                        stochastic_blend_sharpness=sharpness,
                        diagnostic=(f"stochastic_{'abcd'[tap_index]}", 0))
                    plotter.camera_position = [(0, 0, 4), (0, 0, 0), (0, 1, 0)]
                    plotter.camera.parallel_projection = True
                    plotter.camera.parallel_scale = 1.5
                    plotter.show(auto_close=False)
                    pixel = plotter.screenshot(return_img=True)[32, 32, :3].astype(
                        np.float64) / 255.0
                    expected = np.array([
                        0.25 + 0.5 * (tap.uv[0] % 1.0),
                        0.25 + 0.5 * (tap.uv[1] % 1.0),
                        0.25 + 0.5 * tap.weight,
                    ])
                    expected = np.array([encode_srgb(value) for value in expected])
                    np.testing.assert_allclose(pixel, expected, atol=0.03)

    def test_stochastic_preview_uses_shared_source_coordinates_at_tile_seams(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            texture_path = os.path.join(directory, "stochastic-seam.png")
            wave = np.rint(
                128 + 50 * np.sin(2 * math.pi * (np.arange(32) + 0.5) / 32)
            ).astype(np.uint8)
            pixels = np.broadcast_to(wave[None, :, None], (32, 32, 3))
            Image.fromarray(pixels).save(texture_path)

            def render(shared_coordinates, floating_origin=0.0):
                plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
                plotter.set_background("black")
                plotter.add_light(pv.Light(
                    position=(floating_origin, 0, 4),
                    focal_point=(floating_origin, 0, 0)))
                surface = Surface("seam", albedo=texture_path, repeat_m=0.25)
                for center_x in (-0.5, 0.5):
                    mesh = pv.Plane(
                        center=(0, 0, 0), i_size=1, j_size=1,
                        i_resolution=32, j_resolution=32)
                    mesh.active_texture_coordinates = np.column_stack((
                        mesh.points[:, 0] + 0.5,
                        mesh.points[:, 1] + 0.5,
                    ))
                    if shared_coordinates:
                        mesh.point_data["source_position"] = np.column_stack((
                            mesh.points[:, 0] + center_x, np.zeros(len(mesh.points)),
                            mesh.points[:, 1]))
                    actor = plotter.add_mesh(mesh, pbr=True, render=False)
                    actor.SetPosition(center_x + floating_origin, 0, 0)
                    mapper = vtkPolyDataMapper()
                    mapper.SetInputData(mesh)
                    mapper.ScalarVisibilityOff()
                    actor.SetMapper(mapper)
                    white = pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8))
                    white.SetUseSRGBColorSpace(True)
                    actor.prop.SetTexture("albedoTex", white)
                    actor.prop.SetORMTexture(pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8)))
                    install_layered_preview(
                        actor, pv, [surface], [1], TerrainMaterial(), height_blend=False,
                        transition=0.2, strength=1, texture_units=8, uv_scales=[4],
                        stochastic_seed=37, stochastic_cell_size=0.7,
                        stochastic_offset_strength=0.7, stochastic_blend_sharpness=2.5,
                        stochastic_tile_size_m=1.0 if shared_coordinates else None,
                        asset_position_attribute=("source_position"
                                                  if shared_coordinates else None))
                plotter.camera_position = [
                    (floating_origin, 0, 4), (floating_origin, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = 1.1
                plotter.show(auto_close=False)
                image = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return image

            local = render(False)
            shared = render(True)
            shifted_shared = render(True, floating_origin=4096.0)
            local_edge = np.abs(local[:, 63] - local[:, 64])
            shared_edge = np.abs(shared[:, 63] - shared[:, 64])
            active = (local[:, 63].max(axis=1) > 16) & (local[:, 64].max(axis=1) > 16)
            self.assertGreater(np.count_nonzero(active), 8)
            self.assertLess(float(np.median(shared_edge[active])), 8.0)
            self.assertGreater(float(np.median(local_edge[active])), 2.0)
            np.testing.assert_allclose(shared, shifted_shared, atol=2)

    def test_stochastic_preview_uses_per_tap_mips_for_minified_textures(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            checker_path = os.path.join(directory, "checker.png")
            average_path = os.path.join(directory, "average.png")
            y, x = np.indices((64, 64))
            checker = (((x + y) % 2) * 255).astype(np.uint8)
            Image.fromarray(np.repeat(checker[..., None], 3, axis=2)).save(checker_path)
            Image.new("RGB", (64, 64), (188, 188, 188)).save(average_path)

            def render(texture_path, seed=None, parallel_scale=1.0):
                plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
                plotter.set_background("black")
                mesh = pv.Plane(i_size=2, j_size=2, i_resolution=8, j_resolution=8)
                actor = plotter.add_mesh(mesh, pbr=True, render=False)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), 255, dtype=np.uint8)))
                actor.prop.SetEmissiveTexture(white)
                actor.prop.SetEmissiveFactor(1, 1, 1)
                install_layered_preview(
                    actor, pv, [Surface("test", emission=texture_path, repeat_m=15.0)],
                    [1], TerrainMaterial(), height_blend=False,
                    transition=0.2, strength=1, texture_units=8, uv_scales=[1],
                    stochastic_seed=seed, stochastic_cell_size=0.25,
                    stochastic_offset_strength=0.7,
                    stochastic_blend_sharpness=2.5)
                plotter.camera_position = [(0, 0, 4), (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = parallel_scale
                plotter.show(auto_close=False)
                image = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return image

            average = render(average_path)
            for parallel_scale in (1.0, 2.0, 4.0, 8.0):
                with self.subTest(parallel_scale=parallel_scale):
                    stochastic = render(checker_path, seed=37, parallel_scale=parallel_scale)
                    radius = max(2, int(32 / parallel_scale))
                    region = np.s_[64 - radius:64 + radius, 64 - radius:64 + radius, :3]
                    difference = np.abs(stochastic[region] - average[region])
                    self.assertLess(float(np.mean(difference)), 5.0)
                    self.assertLess(float(np.percentile(difference, 95)), 12.0)
            magnified = render(checker_path, seed=37, parallel_scale=0.25)
            self.assertGreater(float(np.std(magnified[24:104, 24:104, 0])), 20.0)

    def test_anti_tiling_uses_shared_source_coordinates_at_tile_seams(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            texture_path = os.path.join(directory, "seam-noise.png")
            Image.fromarray(np.random.default_rng(42).integers(
                0, 256, size=(32, 32, 3), dtype=np.uint8)).save(texture_path)

            def render(shared_coordinates, parallel_scale):
                plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
                plotter.set_background("black")
                plotter.add_light(pv.Light(position=(0, 0, 4), focal_point=(0, 0, 0)))
                surface = Surface("seam", albedo=texture_path, repeat_m=0.25)
                for center_x in (-0.5, 0.5):
                    mesh = pv.Plane(
                        center=(center_x, 0, 0), i_size=1, j_size=1,
                        i_resolution=32, j_resolution=32)
                    mesh.active_texture_coordinates = np.column_stack((
                        mesh.points[:, 0] - center_x + 0.5,
                        mesh.points[:, 1] + 0.5,
                    ))
                    if shared_coordinates:
                        mesh.point_data["source_position"] = np.column_stack((
                            mesh.points[:, 0], np.zeros(len(mesh.points)), mesh.points[:, 1]))
                    actor = plotter.add_mesh(mesh, pbr=True, render=False)
                    mapper = vtkPolyDataMapper()
                    mapper.SetInputData(mesh)
                    mapper.ScalarVisibilityOff()
                    actor.SetMapper(mapper)
                    white = pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8))
                    white.SetUseSRGBColorSpace(True)
                    actor.prop.SetTexture("albedoTex", white)
                    actor.prop.SetORMTexture(pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8)))
                    install_layered_preview(
                        actor, pv, [surface], [1], TerrainMaterial(), height_blend=False,
                        transition=0.2, strength=1, texture_units=8, uv_scales=[4],
                        anti_tiling_seed=37, anti_tiling_cell_size=0.7,
                        anti_tiling_tile_size_m=1.0 if shared_coordinates else None,
                        asset_position_attribute=("source_position"
                                                  if shared_coordinates else None))
                plotter.camera_position = [(0, 0, 4), (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = parallel_scale
                plotter.show(auto_close=False)
                image = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return image

            for parallel_scale in (1.1, 4.0):
                with self.subTest(parallel_scale=parallel_scale):
                    local = render(False, parallel_scale)
                    shared = render(True, parallel_scale)
                    local_edge = np.abs(
                        local[:, 63].astype(np.int16) - local[:, 64].astype(np.int16))
                    shared_edge = np.abs(
                        shared[:, 63].astype(np.int16) - shared[:, 64].astype(np.int16))
                    active = (local[:, 63].max(axis=1) > 16) & (local[:, 64].max(axis=1) > 16)
                    self.assertGreater(np.count_nonzero(active), 8)
                    self.assertLess(float(np.median(shared_edge[active])), 8.0)
                    if parallel_scale == 1.1:
                        self.assertGreater(float(np.median(local_edge[active])), 2.0)

    def test_triplanar_uses_shared_source_coordinates_at_tile_seams(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview
        from awt.material import TerrainTriplanarSettings

        with tempfile.TemporaryDirectory() as directory:
            texture_path = os.path.join(directory, "triplanar-seam.png")
            wave = np.rint(
                128 + 80 * np.sin(2 * math.pi * 4 * (np.arange(32) + 0.5) / 32)
            ).astype(np.uint8)
            pixels = np.broadcast_to(wave[None, :, None], (32, 32, 3))
            Image.fromarray(pixels).save(texture_path)

            def render(parallel_scale):
                plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
                plotter.set_background("black")
                plotter.add_light(pv.Light(position=(0, 0, 4), focal_point=(0, 0, 0)))
                material = TerrainMaterial(
                    triplanar=TerrainTriplanarSettings(enabled=True, scale=1.0))
                surface = Surface("seam", albedo=texture_path, repeat_m=0.25)
                for center_x in (-0.5, 0.5):
                    mesh = pv.Plane(
                        center=(0, 0, 0), i_size=1, j_size=1,
                        i_resolution=32, j_resolution=32)
                    mesh.active_texture_coordinates = np.column_stack((
                        mesh.points[:, 0] + 0.5,
                        mesh.points[:, 1] + 0.5,
                    ))
                    mesh.point_data["source_position"] = (
                        mesh.points + np.array([center_x, 0.0, 0.0]))
                    actor = plotter.add_mesh(mesh, pbr=True, render=False)
                    actor.SetPosition(center_x, 0, 0)
                    mapper = vtkPolyDataMapper()
                    mapper.SetInputData(mesh)
                    mapper.ScalarVisibilityOff()
                    actor.SetMapper(mapper)
                    white = pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8))
                    white.SetUseSRGBColorSpace(True)
                    actor.prop.SetTexture("albedoTex", white)
                    actor.prop.SetORMTexture(pv.numpy_to_texture(
                        np.full((2, 2, 3), 255, dtype=np.uint8)))
                    install_layered_preview(
                        actor, pv, [surface], [1], material, height_blend=False,
                        transition=0.2, strength=1, texture_units=8, uv_scales=[0.1],
                        asset_position_attribute="source_position",
                        triplanar_tile_size_m=1.0)
                plotter.camera_position = [(0, 0, 4), (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = parallel_scale
                plotter.show(auto_close=False)
                image = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return image

            for parallel_scale in (1.1, 4.0):
                with self.subTest(parallel_scale=parallel_scale):
                    image = render(parallel_scale)
                    edge = np.abs(image[:, 63].astype(np.int16) - image[:, 64].astype(np.int16))
                    active = (image[:, 63].max(axis=1) > 16) & (image[:, 64].max(axis=1) > 16)
                    self.assertGreater(np.count_nonzero(active), 8)
                    self.assertLess(float(np.median(edge[active])), 8.0)

    def test_macro_color_is_sampled_independently_of_per_layer_parallax(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            albedo_path = os.path.join(directory, "albedo.png")
            height_path = os.path.join(directory, "height.png")
            macro_path = os.path.join(directory, "macro.png")
            albedo = np.broadcast_to(
                np.arange(256, dtype=np.uint8)[None, :, None], (32, 256, 3))
            Image.fromarray(albedo).save(albedo_path)
            Image.new("L", (32, 32), 51).save(height_path)
            Image.fromarray(np.broadcast_to(
                np.linspace(32, 224, 64, dtype=np.uint8)[None, :, None], (64, 64, 3))
            ).save(macro_path)
            surface = Surface("base", albedo=albedo_path, repeat_m=2,
                              height_map=MapSlot(height_path), parallax_scale=0.2)

            def render(parallax_mode, macro_enabled):
                plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
                plotter.set_background("black")
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor = plotter.add_mesh(pv.Plane(i_size=2, j_size=2), pbr=True,
                                         metallic=1, roughness=1, render=False)
                mapper = vtkPolyDataMapper()
                mapper.SetInputData(actor.mapper.GetInput())
                mapper.ScalarVisibilityOff()
                actor.SetMapper(mapper)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), 255, dtype=np.uint8)))
                material = TerrainMaterial(parallax_mode=parallax_mode, height_blend_enabled=False)
                if macro_enabled:
                    material.macro_color = MacroColorSettings(
                        path=macro_path, projection="SHARED_WORLD_XZ", blend_mode="LERP",
                        scale=[1.0, 1.0])
                install_layered_preview(
                    actor, pv, [surface], [1], material, height_blend=False,
                    transition=0.2, strength=1, texture_units=8)
                plotter.camera_position = [(12, 0, 20), (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = 1.5
                plotter.show(auto_close=False)
                result = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return result

            base = render("NONE", False)
            parallax_base = render("PARALLAX", False)
            pom_base = render("PARALLAX_OCCLUSION", False)
            macro = render("NONE", True)
            parallax_macro = render("PARALLAX", True)
            pom_macro = render("PARALLAX_OCCLUSION", True)
            self.assertGreater(np.count_nonzero(np.abs(parallax_base - base) > 5), 100)
            self.assertGreater(np.count_nonzero(np.abs(pom_base - base) > 5), 100)
            np.testing.assert_allclose(parallax_macro, macro, atol=2)
            np.testing.assert_allclose(pom_macro, macro, atol=2)

    def test_macro_normal_preview_is_independent_of_per_layer_parallax(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.material_panel import _mesh_with_tangents
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            normal_path = os.path.join(directory, "macro-normal.png")
            height_path = os.path.join(directory, "height.png")
            normals = np.full((32, 64, 3), 128, dtype=np.uint8)
            normals[..., 0] = np.broadcast_to(np.linspace(64, 224, 64, dtype=np.uint8), (32, 64))
            normals[..., 2] = 255
            Image.fromarray(normals).save(normal_path)
            Image.new("L", (32, 32), 51).save(height_path)
            surface = Surface("base", repeat_m=2, height_map=MapSlot(height_path), parallax_scale=0.2)

            def render(parallax_mode, macro_enabled):
                plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
                plotter.set_background("black")
                plotter.add_light(pv.Light(position=(3, 5, 2), focal_point=(0, 0, 0)))
                mesh = _mesh_with_tangents(
                    pv.Plane(i_size=2, j_size=2, direction=(0, 1, 0)), pv)
                mesh.point_data["assetPosition"] = np.asarray(mesh.points).copy()
                actor = plotter.add_mesh(mesh, pbr=True, metallic=0, roughness=1, render=False)
                mapper = vtkPolyDataMapper()
                mapper.SetInputData(mesh)
                mapper.ScalarVisibilityOff()
                actor.SetMapper(mapper)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), 255, dtype=np.uint8)))
                actor.prop.SetNormalTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), (128, 128, 255), dtype=np.uint8)))
                material = TerrainMaterial(parallax_mode=parallax_mode, height_blend_enabled=False)
                if macro_enabled:
                    material.macro_normal = MacroNormalSettings(
                        path=normal_path, projection="SHARED_WORLD_XZ", scale=[1.0, 1.0])
                install_layered_preview(
                    actor, pv, [surface], [1], material, height_blend=False,
                    transition=0.2, strength=1, texture_units=8,
                    asset_position_attribute="assetPosition" if macro_enabled else None)
                plotter.camera_position = [(3, 5, 2), (0, 0, 0), (0, 0, 1)]
                plotter.camera.parallel_projection = True
                plotter.camera.parallel_scale = 1.5
                plotter.show(auto_close=False)
                result = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.close()
                return result

            baseline = render("NONE", False)
            macro = render("NONE", True)
            parallax_macro = render("PARALLAX", True)
            pom_macro = render("PARALLAX_OCCLUSION", True)
            self.assertGreater(np.count_nonzero(np.abs(macro - baseline) > 5), 100,
                               f"max_diff={np.abs(macro - baseline).max()}, "
                               f"baseline={baseline[64, 64].tolist()}, macro={macro[64, 64].tolist()}")
            np.testing.assert_allclose(parallax_macro, macro, atol=2)
            np.testing.assert_allclose(pom_macro, macro, atol=2)

    def test_macro_normal_render_is_continuous_across_adjacent_tiles(self):
        import pyvista as pv
        from PIL import Image
        from types import SimpleNamespace
        from awt.gui.viewer3d import Viewer3D, load_tiles
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            normal_path = os.path.join(directory, "macro-normal.png")
            np.save(height_path, np.zeros((33, 65), dtype=np.float32))
            wave = np.rint(
                128 + 80 * np.sin(2 * math.pi * 8 * (np.arange(128) + 0.5) / 128)
            ).astype(np.uint8)
            normals = np.empty((128, 128, 3), dtype=np.uint8)
            normals[..., 0] = wave[None, :]
            normals[..., 1] = 128
            normals[..., 2] = 255
            Image.fromarray(normals).save(normal_path)

            material = TerrainMaterial(height_blend_enabled=False)
            for surface in material.surfaces[:4]:
                surface.color = [255, 255, 255]
            material.macro_normal = MacroNormalSettings(
                path=normal_path, projection="SHARED_WORLD_XZ", scale=[1 / 4, 1.0])
            params = BuildParams(
                input_path=height_path, out_dir=os.path.join(directory, "build"),
                tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            tiles = sorted(manifest["tiles"], key=lambda tile: tile["ix"])
            self.assertEqual(len(tiles), 2)

            data = load_tiles(manifest, [(tile["ix"], tile["iy"]) for tile in tiles],
                              0, detailed=True)
            plotter = pv.Plotter(off_screen=True, window_size=(480, 240))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            preview = SimpleNamespace(
                _manifest=manifest, _material=material, _control_map_resolution=32,
                _data=data, plotter=plotter, wire=SimpleNamespace(isChecked=lambda: False),
            )
            Viewer3D._draw_detailed(preview, pv)
            plotter.show(auto_close=False)

            points = data["points"]
            x_min, x_max = float(points[:, 0].min()), float(points[:, 0].max())
            y_min, y_max = float(points[:, 1].min()), float(points[:, 1].max())
            seam_x = max(float(tile["points"][:, 0].max())
                         for tile in data["material_tiles"] if tile["ix"] == tiles[0]["ix"])
            center_x = (x_min + x_max) / 2
            center_y = (y_min + y_max) / 2
            self.assertAlmostEqual(seam_x, center_x, places=4)
            camera = plotter.camera
            camera.parallel_projection = True
            plotter.camera_position = [
                (center_x, center_y, 100), (center_x, center_y, 0), (0, 1, 0)]

            for scale in (0.5, 32):
                camera.parallel_scale = scale
                plotter.render()
                pixels = plotter.screenshot(return_img=True).astype(np.int16)
                self.assertEqual(pixels.shape[1], 480)
                left = pixels[30:-30, 239, :3]
                right = pixels[30:-30, 241, :3]
                differences = np.max(np.abs(left - right), axis=1)
                self.assertLess(float(np.median(differences)), 8,
                                f"Rendered Macro Normal seam differs at scale {scale}: "
                                f"{differences}; left={left[len(left) // 2]}, "
                                f"right={right[len(right) // 2]}")
                self.assertLess(float(np.percentile(differences, 95)), 20,
                                f"Rendered Macro Normal seam outliers at scale {scale}: {differences}")

    def test_macro_color_render_is_continuous_across_adjacent_tiles(self):
        import pyvista as pv
        from PIL import Image
        from types import SimpleNamespace
        from awt.gui.viewer3d import Viewer3D, load_tiles
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            macro_path = os.path.join(directory, "macro.png")
            np.save(height_path, np.zeros((33, 65), dtype=np.float32))
            wave = np.rint(
                128 + 80 * np.sin(2 * math.pi * 8 * (np.arange(128) + 0.5) / 128)
            ).astype(np.uint8)
            gradient = np.broadcast_to(
                wave[None, :, None], (128, 128, 3))
            Image.fromarray(gradient).save(macro_path)

            material = TerrainMaterial(height_blend_enabled=False)
            for surface in material.surfaces[:4]:
                surface.color = [255, 255, 255]
            material.macro_color = MacroColorSettings(
                path=macro_path, projection="SHARED_WORLD_XZ", blend_mode="LERP",
                scale=[1 / 4, 1.0])
            params = BuildParams(input_path=height_path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            tiles = sorted(manifest["tiles"], key=lambda tile: tile["ix"])
            self.assertEqual(len(tiles), 2)

            data = load_tiles(manifest, [(tile["ix"], tile["iy"]) for tile in tiles],
                              0, detailed=True)
            plotter = pv.Plotter(off_screen=True, window_size=(480, 240))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            preview = SimpleNamespace(
                _manifest=manifest, _material=material, _control_map_resolution=32,
                _data=data, plotter=plotter, wire=SimpleNamespace(isChecked=lambda: False),
            )
            Viewer3D._draw_detailed(preview, pv)
            plotter.show(auto_close=False)

            points = data["points"]
            x_min, x_max = float(points[:, 0].min()), float(points[:, 0].max())
            y_min, y_max = float(points[:, 1].min()), float(points[:, 1].max())
            seam_x = max(float(tile["points"][:, 0].max())
                         for tile in data["material_tiles"] if tile["ix"] == tiles[0]["ix"])
            center_x = (x_min + x_max) / 2
            center_y = (y_min + y_max) / 2
            self.assertAlmostEqual(seam_x, center_x, places=4)
            camera = plotter.camera
            camera.parallel_projection = True
            camera.parallel_scale = 18
            plotter.camera_position = [
                (center_x, center_y, 100), (center_x, center_y, 0), (0, 1, 0)]

            for scale in (0.5, 32):
                camera.parallel_scale = scale
                plotter.render()
                pixels = plotter.screenshot(return_img=True).astype(np.int16)
                self.assertEqual(pixels.shape[1], 480)
                left = pixels[30:-30, 239, :3]
                right = pixels[30:-30, 241, :3]
                differences = np.max(np.abs(left - right), axis=1)
                self.assertLess(float(np.median(differences)), 8,
                                f"Rendered Macro Color seam differs at scale {scale}: {differences}; "
                                f"left={left[len(left) // 2]}, right={right[len(right) // 2]}")
                self.assertLess(float(np.percentile(differences, 95)), 20,
                                f"Rendered Macro Color seam outliers at scale {scale}: {differences}")

    def test_control_map_minification_uses_mip_levels(self):
        import json
        from pathlib import Path
        import pyvista as pv
        from awt.gui.preview_shader import install_layered_preview

        vector_path = (Path(__file__).resolve().parents[2] / "adm-standard" / "fixtures"
                       / "expectations" / "terrain_control_map_filtering_v1.json")
        filtering = json.loads(vector_path.read_text(encoding="utf-8"))
        y, x = np.indices((filtering["height"], filtering["width"]))
        red = (((x + y) % 2) * 255).astype(np.uint8)
        control = np.zeros((filtering["height"], filtering["width"], 4), dtype=np.uint8)
        control[..., 0] = red
        control[..., 1] = 255 - red

        plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
        self.addCleanup(plotter.close)
        plotter.set_background("black")
        white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
        white.SetUseSRGBColorSpace(True)
        orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
        normal = pv.numpy_to_texture(np.full((2, 2, 3), (128, 128, 255), dtype=np.uint8))
        actor = plotter.add_mesh(pv.Plane(i_size=2, j_size=2), texture=white, pbr=True,
                                 metallic=1, roughness=1, render=False)
        actor.prop.SetTexture("albedoTex", white)
        actor.prop.SetORMTexture(orm)
        actor.prop.SetNormalTexture(normal)
        actor.prop.SetEmissiveTexture(white)
        actor.prop.SetEmissiveFactor(1, 1, 1)
        install_layered_preview(
            actor, pv, [Surface("map")], [1], TerrainMaterial(),
            height_blend=False, transition=0.2, strength=1, texture_units=8,
            control_map_pixels=control, diagnostic=("control", 0),
        )
        plotter.camera_position = [(0, 0, 3), (0, 0, 0), (0, 1, 0)]
        plotter.camera.parallel_projection = True
        plotter.camera.parallel_scale = 4
        plotter.show(auto_close=False)

        parity_output = os.environ.get("ADM_CONTROL_MAP_VTK_ARRAY")
        for parallel_scale in (4.0, 8.0, 16.0):
            plotter.camera.parallel_scale = parallel_scale
            plotter.render()
            minified = plotter.screenshot(return_img=True).astype(np.float32)
            render_resolution = round(128 / parallel_scale)
            start = (128 - render_resolution) // 2
            end = start + render_resolution
            minified_pixels = minified[start:end, start:end, :2]
            minified_std = float(np.std(minified_pixels[..., 0]))
            self.assertLess(
                minified_std, 5,
                f"minified output varied by {minified_std} at scale {parallel_scale}")
            display_weights = minified_pixels / 255.0
            minified_linear = np.where(
                display_weights <= 0.04045,
                display_weights / 12.92,
                ((display_weights + 0.055) / 1.055) ** 2.4,
            )
            if parity_output and parallel_scale == 4.0:
                np.save(parity_output, minified_linear.astype(np.float32), allow_pickle=False)
            np.testing.assert_allclose(
                minified_linear,
                np.broadcast_to(
                    filtering["expectedLinearAverage"][:2], minified_linear.shape),
                atol=filtering["tolerance"],
                err_msg=("Every minified VTK pixel must match the shared linear "
                         f"Control Map vector at scale {parallel_scale}"))

        plotter.camera.parallel_scale = 0.25
        plotter.render()
        magnified = plotter.screenshot(return_img=True).astype(np.float32)
        magnified_std = float(np.std(magnified[16:-16, 16:-16, 0]))
        self.assertGreater(magnified_std, 20, f"magnified output varied by {magnified_std}")

    def test_control_map_weights_are_sampled_before_view_dependent_parallax(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.material_panel import _mesh_with_tangents
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.png")
            height = np.broadcast_to(np.arange(128, dtype=np.uint8)[None, :], (128, 128)).copy()
            Image.fromarray(height).save(height_path)
            surfaces = [
                Surface("red", height_map=MapSlot(height_path), parallax_scale=0.3),
                Surface("green", height_map=MapSlot(height_path), parallax_scale=0.3),
            ]
            material = TerrainMaterial(
                surfaces=surfaces, height_blend_enabled=True, height_blend_transition=0.2,
                height_blend_strength=1.0, parallax_mode="PARALLAX_OCCLUSION",
            )
            gradient = np.broadcast_to(np.linspace(0, 255, 64, dtype=np.uint8)[None, :], (64, 64)).copy()
            control = np.zeros((64, 64, 4), dtype=np.uint8)
            control[..., 0] = gradient
            control[..., 1] = 255 - gradient

            def render(diagnostic, camera_x):
                plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
                self.addCleanup(plotter.close)
                plotter.set_background("black")
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                normal = pv.numpy_to_texture(np.full((2, 2, 3), (128, 128, 255), dtype=np.uint8))
                actor = plotter.add_mesh(
                    _mesh_with_tangents(pv.Plane(i_size=2, j_size=2), pv),
                    texture=white, pbr=True, metallic=1, roughness=1, render=False,
                )
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(orm)
                actor.prop.SetNormalTexture(normal)
                actor.prop.SetEmissiveTexture(white)
                actor.prop.SetEmissiveFactor(1, 1, 1)
                install_layered_preview(
                    actor, pv, surfaces, [1, 1], material, height_blend=True,
                    transition=0.2, strength=1, texture_units=16,
                    control_map_pixels=control, diagnostic=(diagnostic, 0),
                )
                plotter.camera_position = [(camera_x, 0, 6), (0, 0, 0), (0, 1, 0)]
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True)[64, 64, :3].astype(int)

            base_a = render("base", 10)
            base_b = render("base", -10)
            offset_a = render("offset", 10)
            offset_b = render("offset", -10)
            self.assertLessEqual(int(np.max(np.abs(base_a - base_b))), 3)
            self.assertGreater(int(np.sum(np.abs(offset_a[:2] - offset_b[:2]))), 5)

    def test_packed_scalar_maps_match_independent_maps_in_pom_render(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.material_panel import _mesh_with_tangents
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            paths = {name: os.path.join(directory, name + ".png")
                     for name in ("height", "albedo", "ao", "roughness", "ao_small", "roughness_small")}
            height = np.broadcast_to(np.linspace(2000, 62000, 64, dtype=np.uint16), (32, 64)).copy()
            Image.fromarray(height).save(paths["height"])
            albedo = np.broadcast_to(np.linspace(0, 255, 64, dtype=np.uint8)[None, :, None],
                                     (32, 64, 3)).copy()
            Image.fromarray(albedo).save(paths["albedo"])
            for name, size, value in (("ao", (64, 32), 110), ("roughness", (64, 32), 160),
                                      ("ao_small", (2, 2), 110), ("roughness_small", (3, 3), 160)):
                Image.new("L", size, value).save(paths[name])
            surface = Surface("test", albedo=paths["albedo"], height_map=MapSlot(paths["height"]),
                              ao_map=MapSlot(paths["ao"]), roughness_map=MapSlot(paths["roughness"]),
                              parallax_scale=0.15)
            material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)

            def render():
                plotter.clear()
                plotter.add_light(pv.Light(position=(10, 0, 20), focal_point=(0, 0, 0)))
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                actor = plotter.add_mesh(_mesh_with_tangents(pv.Plane(i_size=15, j_size=15), pv),
                                         texture=white, pbr=True, metallic=1, roughness=1, render=False)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8)))
                actor.prop.SetNormalTexture(pv.numpy_to_texture(
                    np.full((2, 2, 3), (128, 128, 255), dtype=np.uint8)))
                actor.prop.SetEmissiveTexture(white)
                install_layered_preview(actor, pv, [surface], [1], material, height_blend=True,
                                        transition=0.2, strength=1, texture_units=16)
                plotter.camera_position = [(12, 0, 20), (0, 0, 0), (0, 1, 0)]
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True).astype(int)

            packed = render()
            surface.ao_map.path = paths["ao_small"]
            surface.roughness_map.path = paths["roughness_small"]
            independent = render()
            self.assertGreater(np.count_nonzero(packed), 1000)
            self.assertLessEqual(np.max(np.abs(packed - independent)), 2)
            surface.parallax_scale = 0
            no_pom = render()
            self.assertGreater(np.count_nonzero(np.abs(independent - no_pom) > 5), 100)
            for name, value in (("low", 26214), ("high", 26247)):
                paths[name] = os.path.join(directory, name + ".png")
                Image.fromarray(np.full((32, 64), value, dtype=np.uint16)).save(paths[name])
            surface.ao_map.path = paths["ao"]
            surface.roughness_map.path = paths["roughness"]
            surface.height_scale = 100
            surface.height_bias = -40
            surface.parallax_scale = 0.8
            surface.height_map.path = paths["low"]
            low = render()
            surface.height_map.path = paths["high"]
            high = render()
            self.assertGreater(np.count_nonzero(np.abs(high - low) > 2), 100)

    def test_layer_texture_cache_distinguishes_channel_and_inversion(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.util.numpy_support import vtk_to_numpy
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "packed.png")
            Image.new("RGB", (4, 4), (40, 180, 0)).save(path)
            surfaces = [Surface("red", height_map=MapSlot(path, channel=0)),
                        Surface("inverted_green", height_map=MapSlot(path, channel=1, invert=True)),
                        Surface("red_again", height_map=MapSlot(path, channel=0))]
            material = TerrainMaterial(surfaces=surfaces)
            plotter = pv.Plotter(off_screen=True)
            self.addCleanup(plotter.close)
            actor = plotter.add_mesh(pv.Plane())
            install_layered_preview(actor, pv, surfaces, [1, 1, 1], material, height_blend=True,
                                    transition=0.2, strength=1, texture_units=32, texture_cache={})
            textures = [actor.prop.GetTexture(f"admLayerHeight{i}") for i in range(3)]
            self.assertEqual(textures[0].GetAddressAsString(""), textures[2].GetAddressAsString(""))
            self.assertNotEqual(textures[0].GetAddressAsString(""), textures[1].GetAddressAsString(""))
            values = [vtk_to_numpy(texture.GetInput().GetPointData().GetScalars()).mean() for texture in textures]
            self.assertAlmostEqual(values[0], 40 / 255, places=2)
            self.assertAlmostEqual(values[1], 75 / 255, places=2)

    def test_multi_surface_parallax_uses_independent_layer_offsets(self):
        import pyvista as pv
        from PIL import Image
        from awt.adm_export import _core
        from awt.bake import _linear_to_srgb, _srgb_to_linear
        _core()
        from adm_blender.core.material_math import height_blend_weights, parallax_offset, parallax_occlusion

        with tempfile.TemporaryDirectory() as directory:
            albedo = os.path.join(directory, "gradient.png")
            gradient = np.broadcast_to(np.arange(256, dtype=np.uint8)[None, :, None], (32, 256, 3)).copy()
            Image.fromarray(gradient).save(albedo)
            surfaces = []
            for index, (height, scale) in enumerate(((51, 0.2), (204, 0.1))):
                path = os.path.join(directory, f"height{index}.png")
                Image.new("L", (32, 32), height).save(path)
                surfaces.append(Surface(f"layer{index}", albedo=albedo, repeat_m=15.0,
                                        height_map=MapSlot(path), parallax_scale=scale))
            material = TerrainMaterial(surfaces=surfaces)
            preview = HeightBlendPreview(material)
            self.addCleanup(preview.close)
            preview.surface[1].setCurrentIndex(1)
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.enable_parallel_projection()

            def sample(mode, blend=False, lit=False):
                material.parallax_mode = mode
                preview.height_blend.setChecked(blend)
                preview._render()
                self.assertEqual(preview.error.text(), "")
                plotter.clear()
                if lit:
                    plotter.add_light(pv.Light(position=(10, 0, 20), focal_point=(0, 0, 0)))
                plotter.add_actor(preview._actor, reset_camera=False)
                plotter.camera_position = [(12, 0, 20), (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_scale = 10
                plotter.show(auto_close=False)
                return int(plotter.screenshot(return_img=True)[100, 100, 0])

            baseline = sample("NONE")
            single = sample("PARALLAX")
            pom = sample("PARALLAX_OCCLUSION")
            view = (12, 0, 20)
            heights, scales = (0.2, 0.8), (0.2, 0.1)
            single_offsets = [parallax_offset((0.5, 0.5), view, h, scale=s)[0]
                              for h, s in zip(heights, scales)]
            pom_offsets = [parallax_occlusion((0.5, 0.5), view, lambda _, h=h: h, scale=s)[0][0]
                           for h, s in zip(heights, scales)]

            def expected(offsets, weights):
                samples = np.array([baseline / 255.0 + offset for offset in offsets])
                return float(_linear_to_srgb(np.dot(weights, _srgb_to_linear(samples))) * 255.0)

            self.assertAlmostEqual(single, expected(single_offsets, (0.5, 0.5)), delta=4)
            self.assertAlmostEqual(pom, expected(pom_offsets, (0.5, 0.5)), delta=4)
            blended = sample("PARALLAX_OCCLUSION", True)
            weights = height_blend_weights((0.5, 0.5), heights, transition=0.2)
            self.assertAlmostEqual(blended, expected(pom_offsets, weights), delta=4)
            for surface in surfaces:
                surface.albedo = ""
                surface.color = [0, 0, 0]
                surface.emission = albedo
            emission_none = sample("NONE", lit=True)
            emission_pom = sample("PARALLAX_OCCLUSION", lit=True)
            self.assertGreater(emission_none, 30)
            self.assertGreater(emission_none - emission_pom, 5)
            normal = os.path.join(directory, "normal.png")
            normal_pixels = np.zeros((32, 256, 3), dtype=np.uint8)
            normal_pixels[..., 0] = np.arange(256, dtype=np.uint8)
            normal_pixels[..., 1] = 128
            normal_pixels[..., 2] = 230
            Image.fromarray(normal_pixels).save(normal)
            for surface in surfaces:
                surface.color = [180, 180, 180]
                surface.emission = ""
                surface.normal = normal
            normal_none = sample("NONE", lit=True)
            normal_pom = sample("PARALLAX_OCCLUSION", lit=True)
            self.assertGreater(normal_none, 30)
            self.assertGreater(abs(normal_none - normal_pom), 2)

    def test_shader_weight_and_parallax_diagnostics_render_actual_values(self):
        import pyvista as pv
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            surfaces = []
            for index, height in enumerate((51, 204)):
                path = os.path.join(directory, f"height{index}.png")
                if index == 0:
                    gradient = np.broadcast_to(np.arange(256, dtype=np.uint8)[None, :], (8, 256)).copy()
                    Image.fromarray(gradient).save(path)
                else:
                    Image.new("L", (8, 8), height).save(path)
                surfaces.append(Surface(str(index), repeat_m=15, height_map=MapSlot(path), parallax_scale=0.2))
            material = TerrainMaterial(surfaces=surfaces, height_blend_enabled=True,
                                       parallax_mode="PARALLAX_OCCLUSION")
            preview = HeightBlendPreview(material)
            self.addCleanup(preview.close)
            preview.surface[1].setCurrentIndex(1)
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")

            def sample(view):
                preview.view.setCurrentIndex(preview.view.findData(view))
                self.assertEqual(preview.error.text(), "")
                self.assertIn("Shader diagnostic", preview.status.text())
                plotter.clear()
                plotter.add_light(pv.Light(position=(10, 0, 20), focal_point=(0, 0, 0)))
                plotter.add_actor(preview._actor, reset_camera=False)
                plotter.camera_position = [(12, 0, 20), (0, 0, 0), (0, 1, 0)]
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True)[100, 100].astype(int)

            base = sample(10)
            final = sample(20)
            self.assertGreater(base[0], final[0] + 30)
            offset = sample(30)
            material.parallax_mode = "NONE"
            preview._render()
            neutral = sample(30)
            self.assertGreater(abs(int(offset[0]) - int(neutral[0])), 5)
            self.assertLess(abs(int(neutral[0]) - int(neutral[1])), 3)
            unshifted_final = sample(20)
            self.assertGreater(abs(int(final[0]) - int(unshifted_final[0])), 2)
            with patch("awt.gui.preview_shader.install_layered_preview", side_effect=ValueError("texture limit")):
                preview._render()
            self.assertIn("texture limit", preview.error.text())
            self.assertIn("could not be configured", preview.status.text())
            self.assertFalse(preview._actor.GetVisibility())

    def test_four_layer_pom_renders_and_reports_texture_exhaustion(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            surfaces = []
            for i in range(4):
                paths = {}
                width, height = 64 + i * 8, 24 + i * 4
                gradient = np.broadcast_to(np.linspace(0, 255, width, dtype=np.uint8)[None, :, None],
                                           (height, width, 3)).copy()
                for name, pixels in (
                    ("albedo", gradient),
                    ("emission", gradient // 3),
                    ("normal", np.full((height, width, 3), (128, 128, 255), dtype=np.uint8)),
                    ("scalar", np.full((height, width, 3), (40 + 25 * i, 160, 80), dtype=np.uint8)),
                ):
                    paths[name] = os.path.join(directory, f"{i}-{name}.png")
                    Image.fromarray(pixels).save(paths[name])
                surfaces.append(Surface(
                    str(i), albedo=paths["albedo"], normal=paths["normal"], emission=paths["emission"],
                    height_map=MapSlot(paths["scalar"], channel=0, invert=bool(i % 2)),
                    ao_map=MapSlot(paths["scalar"], channel=1, invert=bool(i % 2)),
                    roughness_map=MapSlot(paths["scalar"], channel=1),
                    metallic_map=MapSlot(paths["scalar"], channel=2),
                    repeat_m=15.0 + i, parallax_scale=0.15, height_scale=0.8, height_bias=0.1))
            material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.show(auto_close=False)
            units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()

            def actor_for(scale, budget):
                plotter.clear()
                plotter.add_light(pv.Light(position=(10, 0, 20), focal_point=(0, 0, 0)))
                mesh = pv.Plane(i_size=15, j_size=15)
                from awt.gui.material_panel import _mesh_with_tangents
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                normal = pv.numpy_to_texture(np.full((2, 2, 3), (128, 128, 255), dtype=np.uint8))
                actor = plotter.add_mesh(_mesh_with_tangents(mesh, pv), texture=white, pbr=True,
                                         metallic=1.0, roughness=1.0, render=False)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(orm)
                actor.prop.SetNormalTexture(normal)
                actor.prop.SetEmissiveTexture(white)
                actor.prop.SetEmissiveFactor(1, 1, 1)
                for surface in surfaces:
                    surface.parallax_scale = scale
                install_layered_preview(actor, pv, surfaces, [1, 2, 3, 4], material,
                                        height_blend=True, transition=0.2, strength=1.0,
                                        texture_units=budget)
                plotter.camera_position = [(12, 0, 20), (0, 0, 0), (0, 1, 0)]
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True)

            with self.assertRaisesRegex(ValueError, "texture units"):
                actor_for(0.15, 19)
            if units < 20:
                with self.assertRaisesRegex(ValueError, "texture units"):
                    actor_for(0.15, units)
                for surface in surfaces:
                    surface.ao_map.path = ""
                    surface.roughness_map.path = ""
                    surface.metallic_map.path = ""
                    surface.normal = ""
                    surface.emission = ""
            baseline = actor_for(0.0, units)
            pom = actor_for(0.15, units)
            self.assertGreater(np.count_nonzero(baseline), 1000)
            self.assertGreater(np.count_nonzero(np.abs(pom.astype(int) - baseline.astype(int)) > 5), 100)

    def test_self_shadow_modulates_direct_lighting_in_detailed_shader(self):
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkCommonCore import vtkCommand
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "height.png")
            heights = np.zeros((128, 128), dtype=np.uint8)
            heights[:, 64:] = 255
            Image.fromarray(heights).save(path)
            surface = Surface("test", color=[210, 210, 210], repeat_m=15.0,
                              height_map=MapSlot(path), parallax_scale=0.35)
            material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            material.parallax_self_shadow.enabled = True
            material.parallax_self_shadow.min_steps = 32
            material.parallax_self_shadow.max_steps = 64
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.remove_all_lights()
            plotter.add_light(pv.Light(position=(10, 0, 5), focal_point=(0, 0, 0)))
            plotter.enable_parallel_projection()
            plotter.camera_position = [(0, 0, 30), (0, 0, 0), (0, 1, 0)]
            plotter.camera.parallel_scale = 8
            plotter.show(auto_close=False)
            units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()

            def render(strength):
                material.parallax_self_shadow.strength = strength
                mesh = pv.Plane(i_size=15, j_size=15, i_resolution=16, j_resolution=16)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                actor = plotter.add_mesh(mesh, texture=white, pbr=True, metallic=1, roughness=1,
                                         render=False)
                mapper = vtkPolyDataMapper()
                mapper.SetInputData(mesh)
                mapper.ScalarVisibilityOff()
                actor.SetMapper(mapper)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(orm)
                check = install_layered_preview(actor, pv, [surface], [1], material, height_blend=False,
                                                transition=0.2, strength=1.0, texture_units=units)
                plotter.render()
                self.assertEqual(check, {"checked": True, "applied": True})
                mapper.InvokeEvent(vtkCommand.StartEvent)
                self.assertFalse(check["checked"])
                plotter.render()
                self.assertEqual(check, {"checked": True, "applied": True})
                mapper.InvokeEvent(vtkCommand.UpdateShaderEvent)
                self.assertEqual(check, {"checked": True, "applied": False})
                plotter.render()
                self.assertEqual(check, {"checked": True, "applied": True})
                image = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.remove_all_lights()
                plotter.add_light(pv.Light(position=(0, 0, 2), focal_point=(0, 0, 0),
                                           positional=True))
                check["checked"] = False
                plotter.render()
                self.assertEqual(check, {"checked": True, "applied": True})
                plotter.remove_actor(actor, render=False)
                plotter.remove_all_lights()
                plotter.add_light(pv.Light(position=(10, 0, 5), focal_point=(0, 0, 0)))
                return image

            unshadowed = render(0.0)
            shadowed = render(1.0)
            self.assertGreater(np.count_nonzero(unshadowed), 1000)
            self.assertGreater(np.count_nonzero(unshadowed - shadowed > 3), 100)
            self.assertLessEqual(np.max(shadowed - unshadowed), 2)

    def test_self_shadow_diagnostic_detects_missing_replacement(self):
        import pyvista as pv
        from vtkmodules.vtkCommonCore import vtkCommand
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import _observe_self_shadow_shader

        plotter = pv.Plotter(off_screen=True)
        self.addCleanup(plotter.close)
        mesh = pv.Plane()
        actor = plotter.add_mesh(mesh, pbr=True, render=False)
        mapper = vtkPolyDataMapper()
        mapper.SetInputData(mesh)
        actor.SetMapper(mapper)
        check = _observe_self_shadow_shader(mapper)
        plotter.show(auto_close=False)
        self.assertEqual(check, {"checked": True, "applied": False})
        mapper.InvokeEvent(vtkCommand.UpdateShaderEvent)
        self.assertEqual(check, {"checked": True, "applied": False})

    def test_detailed_preview_reports_unverified_self_shadow(self):
        from awt.gui.viewer3d import Viewer3D

        viewer = Viewer3D()
        self.addCleanup(viewer.close)
        self.addCleanup(viewer.shutdown)
        material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
        material.parallax_self_shadow.enabled = True
        viewer._material = material
        viewer._detailed_shadow_checks = [{"checked": True, "applied": True}]
        self.assertNotIn("could not be verified", viewer._unsupported_material_message(detailed=True))
        viewer._detailed_shadow_checks[0]["applied"] = False
        self.assertIn("could not be verified", viewer._unsupported_material_message(detailed=True))
        viewer._detailed_shadow_checks[0]["checked"] = False
        self.assertIn("could not be verified", viewer._unsupported_material_message(detailed=True))

    def test_detailed_preview_reports_self_shadow_observation(self):
        from PIL import Image
        from awt.gui.viewer3d import DETAILED_MATERIAL_MODE, Viewer3D, load_tiles
        from awt.pipeline import BuildParams, build, load_manifest

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.npy")
            texture_path = os.path.join(directory, "surface.png")
            np.save(height_path, np.zeros((33, 33), dtype=np.float32))
            Image.fromarray(np.full((8, 8), 128, dtype=np.uint8)).save(texture_path)
            material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            material.parallax_self_shadow.enabled = True
            for surface in material.surfaces:
                surface.height_map.path = texture_path
            params = BuildParams(input_path=height_path, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1], spacing_m=1.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            viewer = Viewer3D()
            self.addCleanup(viewer.shutdown)
            viewer.resize(400, 400)
            viewer.show()
            self.app.processEvents()
            viewer.set_manifest(manifest)
            viewer._tiles = [(0, 0)]
            viewer.color.blockSignals(True)
            viewer.color.setCurrentIndex(DETAILED_MATERIAL_MODE)
            viewer.color.blockSignals(False)
            viewer._data = load_tiles(manifest, viewer._tiles, 0, detailed=True)
            viewer.set_material(material)
            viewer.plotter.reset_camera()
            viewer.plotter.render_window.Render()
            self.assertTrue(viewer._detailed_shadow_checks)
            self.app.processEvents()
            verified = all(check["checked"] and check["applied"]
                           for check in viewer._detailed_shadow_checks)
            self.assertEqual("could not be verified" not in viewer.status.text(), verified)

    def test_self_shadow_leaves_other_lights_and_emission_unchanged(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            height_path = os.path.join(directory, "height.png")
            emission_path = os.path.join(directory, "emission.png")
            heights = np.zeros((128, 128), dtype=np.uint8)
            heights[:, 64:] = 255
            Image.fromarray(heights).save(height_path)
            Image.new("RGB", (4, 4), (0, 0, 96)).save(emission_path)
            surface = Surface("test", color=[210, 210, 210], repeat_m=15.0,
                              height_map=MapSlot(height_path), parallax_scale=0.35,
                              emission=emission_path)
            material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            material.parallax_self_shadow.enabled = True
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.remove_all_lights()
            plotter.add_light(pv.Light(position=(10, 0, 5), focal_point=(0, 0, 0), color="red"))
            plotter.add_light(pv.Light(position=(0, 0, 10), focal_point=(0, 0, 0), color="green"))
            plotter.enable_parallel_projection()
            plotter.camera_position = [(0, 0, 30), (0, 0, 0), (0, 1, 0)]
            plotter.camera.parallel_scale = 8
            plotter.show(auto_close=False)
            units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()

            def render(strength):
                material.parallax_self_shadow.strength = strength
                mesh = pv.Plane(i_size=15, j_size=15, i_resolution=16, j_resolution=16)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                actor = plotter.add_mesh(mesh, texture=white, pbr=True, metallic=1, roughness=1,
                                         render=False)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(orm)
                actor.prop.SetEmissiveTexture(white)
                actor.prop.SetEmissiveFactor(1, 1, 1)
                install_layered_preview(actor, pv, [surface], [1], material, height_blend=False,
                                        transition=0.2, strength=1.0, texture_units=units)
                plotter.render()
                image = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.remove_actor(actor, render=False)
                return image

            unshadowed = render(0.0)
            shadowed = render(1.0)
            delta = unshadowed - shadowed
            self.assertGreater(np.count_nonzero(delta[..., 0] > 3), 100)
            self.assertGreater(np.count_nonzero(unshadowed[..., 1]), 1000)
            self.assertGreater(np.count_nonzero(unshadowed[..., 2]), 1000)
            self.assertLessEqual(np.abs(delta[..., 1:]).max(), 1)

    def test_self_shadow_is_applied_before_layer_direct_terms_are_mixed(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "height.png")
            heights = np.zeros((128, 128), dtype=np.uint8)
            heights[:, 64:] = 255
            Image.fromarray(heights).save(path)
            surfaces = [
                Surface("red", color=[255, 0, 0], metallic=1, repeat_m=15.0,
                        height_map=MapSlot(path), parallax_scale=0.35),
                Surface("green", color=[0, 255, 0], metallic=1, repeat_m=15.0),
            ]
            material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            material.parallax_self_shadow.enabled = True
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.remove_all_lights()
            plotter.add_light(pv.Light(position=(10, 0, 5), focal_point=(0, 0, 0)))
            plotter.enable_parallel_projection()
            plotter.camera_position = [(0, 0, 30), (0, 0, 0), (0, 1, 0)]
            plotter.camera.parallel_scale = 8
            plotter.show(auto_close=False)
            units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()

            def render(strength):
                material.parallax_self_shadow.strength = strength
                mesh = pv.Plane(i_size=15, j_size=15, i_resolution=16, j_resolution=16)
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                actor = plotter.add_mesh(mesh, texture=white, pbr=True, metallic=1, roughness=1,
                                         render=False)
                actor.prop.SetTexture("albedoTex", white)
                actor.prop.SetORMTexture(orm)
                install_layered_preview(actor, pv, surfaces, [1, 1], material, height_blend=False,
                                        transition=0.2, strength=1.0, texture_units=units)
                plotter.render()
                image = plotter.screenshot(return_img=True).astype(np.int16)
                plotter.remove_actor(actor, render=False)
                return image

            unshadowed = render(0.0)
            shadowed = render(1.0)
            delta = unshadowed - shadowed
            self.assertGreater(np.count_nonzero(delta[..., 0] > 3), 100)
            self.assertGreater(np.count_nonzero(unshadowed[..., 1]), 1000)
            self.assertLessEqual(np.abs(delta[..., 1]).max(), 1)

    def test_pom_render_matches_across_permuted_mixed_lod_tile_edge(self):
        import pyvista as pv
        from PIL import Image
        from awt.gui.preview_shader import install_layered_preview

        with tempfile.TemporaryDirectory() as directory:
            surfaces = []
            for i, color in enumerate(((220, 100, 30), (40, 140, 230))):
                albedo = os.path.join(directory, f"albedo{i}.png")
                height = os.path.join(directory, f"height{i}.png")
                gradient = np.linspace(0.2, 1.0, 128)[None, :, None]
                pixels = np.broadcast_to(np.asarray(color)[None, None, :] * gradient,
                                         (32, 128, 3)).astype(np.uint8)
                Image.fromarray(pixels).save(albedo)
                Image.new("L", (32, 32), 60 + i * 120).save(height)
                surfaces.append(Surface(str(i), albedo=albedo, repeat_m=15.0 if i == 0 else 10.0,
                                        height_map=MapSlot(height), parallax_scale=0.3))
            material = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.enable_parallel_projection()
            plotter.show(auto_close=False)
            units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()

            def actor(center, width, resolution, reverse):
                mesh = pv.Plane(center=(center, 0, 0), i_size=width, j_size=15,
                                i_resolution=resolution, j_resolution=resolution)
                mesh.active_texture_coordinates = np.column_stack(
                    (mesh.points[:, 0] / 15 + 0.5, mesh.points[:, 1] / 15 + 0.5))
                white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                white.SetUseSRGBColorSpace(True)
                orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                obj = plotter.add_mesh(mesh, texture=white, pbr=True, metallic=1, roughness=1,
                                       render=False)
                obj.prop.SetTexture("albedoTex", white)
                obj.prop.SetORMTexture(orm)
                layers = surfaces[::-1] if reverse else surfaces
                weights = [0.3, 0.7] if reverse else [0.7, 0.3]
                install_layered_preview(obj, pv, layers, weights, material,
                                        height_blend=True, transition=0.2, strength=1.0,
                                        texture_units=units)

            def render(split):
                plotter.clear()
                plotter.add_light(pv.Light(position=(10, 0, 20), focal_point=(0, 0, 0)))
                if split:
                    actor(-3.75, 7.5, 24, False)
                    actor(2.25, 4.5, 8, True)
                else:
                    actor(-1.5, 12, 24, False)
                plotter.camera_position = [(12, 0, 20), (0, 0, 0), (0, 1, 0)]
                plotter.camera.parallel_scale = 10
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True).astype(int)

            reference = render(False)
            tiled = render(True)
            band = np.s_[60:140, 97:103, :]
            self.assertGreater(np.count_nonzero(reference[band]), 500)
            self.assertLessEqual(np.max(np.abs(reference[band] - tiled[band])), 3)
            for surface in surfaces:
                surface.parallax_scale = 0.0
            no_pom = render(False)
            delta = np.abs(reference[band] - no_pom[band])
            self.assertGreater(np.count_nonzero(delta > 3), 100, f"maximum POM difference: {delta.max()}")

    def test_layered_preview_interpolates_vertex_weights(self):
        import pyvista as pv
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.gui.preview_shader import install_layered_preview

        surfaces = [Surface("red", color=[255, 0, 0]), Surface("blue", color=[0, 0, 255])]
        settings = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
        plotter = pv.Plotter(off_screen=True, window_size=(128, 128))
        self.addCleanup(plotter.close)
        plotter.set_background("black")
        plotter.show(auto_close=False)
        units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()

        def render(reverse, constant=None):
            plotter.clear()
            plotter.add_light(pv.Light(position=(0, 0, 10), focal_point=(0, 0, 0)))
            mesh = pv.Plane(i_size=15, j_size=15, i_resolution=8, j_resolution=8)
            weight = np.clip(mesh.points[:, 0] / 15 + 0.5, 0, 1)
            if reverse:
                weight = 1 - weight
            mesh.point_data["layer_weights"] = np.column_stack(
                (weight, 1 - weight, np.zeros_like(weight), np.zeros_like(weight))).astype(np.float32)
            if constant is not None:
                mesh.point_data["layer_weights"][:] = constant
            white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
            white.SetUseSRGBColorSpace(True)
            orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
            actor = plotter.add_mesh(mesh, texture=white, pbr=True, metallic=1, roughness=1, render=False)
            mapper = vtkPolyDataMapper()
            mapper.SetInputData(mesh)
            mapper.ScalarVisibilityOff()
            actor.SetMapper(mapper)
            actor.prop.SetTexture("albedoTex", white)
            actor.prop.SetORMTexture(orm)
            install_layered_preview(actor, pv, surfaces[::-1] if reverse else surfaces, [1, 1], settings,
                                    height_blend=False, transition=0.2, strength=1, texture_units=units,
                                    vertex_weights="layer_weights")
            plotter.view_xy()
            plotter.camera.parallel_projection = True
            plotter.camera.parallel_scale = 8
            plotter.show(auto_close=False)
            return plotter.screenshot(return_img=True).astype(int)

        image = render(False)
        permuted = render(True)
        red_delta = image[64, 96, 0] - image[64, 32, 0]
        blue_delta = image[64, 96, 2] - image[64, 32, 2]
        self.assertGreater(abs(red_delta), 30)
        self.assertGreater(abs(blue_delta), 30)
        self.assertLess(red_delta * blue_delta, 0)
        np.testing.assert_allclose(image, permuted, atol=2)
        np.testing.assert_allclose(render(False, [0, 0, 0, 0]), render(False, [1, 0, 0, 0]), atol=2)

    def test_exported_irregular_tiles_render_with_mixed_lods_and_permuted_layers(self):
        self._check_exported_irregular_tiles_render(curved=False, disjoint=False)

    def test_exported_curved_irregular_tiles_render_with_mixed_lods(self):
        self._check_exported_irregular_tiles_render(curved=True, disjoint=False)

    def test_exported_disjoint_biomes_render_with_mixed_lods(self):
        self._check_exported_irregular_tiles_render(curved=True, disjoint=True)

    def _check_exported_irregular_tiles_render(self, curved, disjoint):
        from dataclasses import replace
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.adm_export import ExportSettings, export_tiles
        from awt.gui.preview_shader import install_layered_preview
        from awt.material import Biome, BiomeSurface
        from awt.pipeline import BuildParams, build, load_manifest
        from tests.test_export import _accessor, _read_adm

        with tempfile.TemporaryDirectory() as directory:
            heightmap = os.path.join(directory, "terrain.npy")
            y, x = np.mgrid[:49, :65]
            heights = 0.015 * x + 0.01 * y
            if curved:
                heights += 0.08 * np.sin(x / 9.0) * np.sin(y / 11.0)
            np.save(heightmap, heights.astype(np.float32))
            material = TerrainMaterial()
            high_surfaces = ("soil", "sand") if disjoint else ("rock", "grass")
            material.biomes = [
                Biome("noise", surfaces=[BiomeSurface("grass"), BiomeSurface("rock")], noise=0.8),
                Biome("high", surfaces=[BiomeSurface(name) for name in high_surfaces],
                      height=Band(0.88, None, 0.2), noise=0.4),
            ]
            material.terrain_shader_version = "2.1.0"
            material.height_blend_enabled = True
            material.parallax_mode = "PARALLAX_OCCLUSION"
            names_used = ("grass", "rock", "soil", "sand") if disjoint else ("grass", "rock")
            for index, name in enumerate(names_used):
                surface = material.surface(name)
                surface.color = [255, 255, 255]
                surface.repeat_m = (13.0, 17.0, 11.0, 19.0)[index]
                surface.parallax_scale = 0.12
                x = np.arange(64, dtype=np.float64)
                y = np.arange(32, dtype=np.float64)
                pattern = np.sin(x[None, :] * 2 * np.pi / 64) * np.sin(y[:, None] * 2 * np.pi / 32)
                stripe = (0.55 + 0.4 * pattern)[:, :, None]
                color = np.asarray(((210, 80, 35), (45, 130, 210),
                                    (110, 190, 60), (200, 180, 90))[index])[None, None, :]
                albedo = (stripe * color).astype(np.uint8)
                height = 127 + 100 * pattern
                surface.albedo = os.path.join(directory, name + "_albedo.png")
                surface.height_map.path = os.path.join(directory, name + "_height.png")
                Image.fromarray(albedo).save(surface.albedo)
                Image.fromarray(height.astype(np.uint8)).save(surface.height_map.path)
            params = BuildParams(input_path=heightmap, out_dir=os.path.join(directory, "build"),
                                 tile_cells=32, max_errors_m=[0.1, 1.0], spacing_m=2.0)
            build(params, material)
            manifest = load_manifest(params.out_dir)
            settings = ExportSettings(out_dir=os.path.join(directory, "adm"))
            export_tiles(manifest, material, settings, "all")
            tiles = sorted((tile for tile in manifest["tiles"]
                            if tile["size_m"][1] < manifest["tile_size_m"]), key=lambda x: x["ix"])
            self.assertEqual(len(tiles), 2)
            self.assertTrue(all(tile["size_m"][1] < manifest["tile_size_m"] for tile in tiles))
            geometry = []
            for index, tile in enumerate(tiles):
                doc, chunks = _read_adm(os.path.join(settings.out_dir, tile["id"] + ".adm"))
                lod = 0 if index == 0 else len(tile["lods"]) - 1
                for primitive in doc["meshes"][lod]["primitives"]:
                    attributes = {name: _accessor(doc, chunks, accessor)
                                  for name, accessor in primitive["attributes"].items()}
                    shader = doc["materials"][primitive["material"]]
                    names = shader["name"].split(" ", 3)[-1].split("+")
                    self.assertTrue(set(names).issubset(names_used))

                    def fallback(ref):
                        texture = doc["textures"][ref["index"]]
                        image = doc["images"][texture["fallbackSource"]]
                        return os.path.join(settings.out_dir, *image["uri"].split("/"))

                    shader_params = shader["shaderParameters"]
                    self.assertEqual(shader_params["parallax_mode"], "PARALLAX_OCCLUSION")
                    layers = []
                    for i, name in enumerate(names):
                        prefix = f"layer{i}_"
                        surface = material.surface(name)
                        layers.append(replace(
                            surface, repeat_m=15.0 / shader_params["uv_scale"][i],
                            albedo=fallback(shader_params[prefix + "texture"]),
                            height_map=replace(surface.height_map,
                                               path=fallback(shader_params[prefix + "height_texture"])),
                            parallax_scale=shader_params[prefix + "parallax_scale"]))
                    geometry.append((attributes, _accessor(doc, chunks, primitive["indices"]).reshape(-1, 3),
                                     doc["nodes"][0]["translation"], layers, shader_params, names))
            self.assertGreater(len(geometry), 1)
            self.assertGreater(np.ptp(np.concatenate([g[0]["POSITION"][:, 1] for g in geometry])), 0.5)
            all_weights = np.concatenate([g[0]["COLOR_1"][:, 0] for g in geometry])
            self.assertGreater(np.ptp(all_weights), 0.05)
            edge_weights = np.concatenate([
                attrs["COLOR_1"][np.isclose(attrs["POSITION"][:, 0] + translation[0],
                                            manifest["tile_size_m"]), 0]
                for attrs, _, translation, _, _, _ in geometry])
            edge_heights = np.concatenate([
                attrs["POSITION"][np.isclose(attrs["POSITION"][:, 0] + translation[0],
                                              manifest["tile_size_m"]), 1] + translation[1]
                for attrs, _, translation, _, _, _ in geometry])
            self.assertGreater(len(edge_weights), 2)
            self.assertGreater(np.ptp(edge_weights), 0.02)
            self.assertLess(edge_heights.min(), 0.88)
            self.assertGreater(edge_heights.max(), 0.88)
            if disjoint:
                self.assertEqual(set().union(*(set(g[5]) for g in geometry)), set(names_used))
                self.assertTrue(any(
                    len(names) == 4 and np.any(
                        np.isclose(attrs["POSITION"][:, 0] + translation[0], manifest["tile_size_m"])
                        & np.all(attrs["COLOR_1"][:, :4] > 0, axis=1))
                    for attrs, _, translation, _, _, names in geometry))

            plotter = pv.Plotter(off_screen=True, window_size=(320, 240))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.show(auto_close=False)
            units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()

            def render(reverse_right=False, pom=True):
                plotter.clear()
                plotter.add_light(pv.Light(position=(64, 120, -48), focal_point=(64, 0, -48)))
                for attributes, faces, translation, exported_layers, shader_params, _ in geometry:
                    vertices = attributes["POSITION"] + np.asarray(translation)
                    mesh = pv.PolyData(vertices, np.column_stack((np.full(len(faces), 3), faces)).ravel())
                    mesh.active_texture_coordinates = attributes["TEXCOORD_0"]
                    mesh.point_data["Normals"] = attributes["NORMAL"]
                    weights = attributes["COLOR_1"].astype(np.float32).copy()
                    layers = [replace(surface, parallax_scale=surface.parallax_scale if pom else 0.0)
                              for surface in exported_layers]
                    if reverse_right and translation[0] > manifest["tile_size_m"]:
                        layers.reverse()
                        weights[:, :len(layers)] = weights[:, :len(layers)][:, ::-1]
                    mesh.point_data["layer_weights"] = weights
                    white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                    white.SetUseSRGBColorSpace(True)
                    orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                    actor = plotter.add_mesh(mesh, texture=white, pbr=True, metallic=1, roughness=1, render=False)
                    mapper = vtkPolyDataMapper()
                    mapper.SetInputData(mesh)
                    mapper.ScalarVisibilityOff()
                    actor.SetMapper(mapper)
                    actor.prop.SetTexture("albedoTex", white)
                    actor.prop.SetORMTexture(orm)
                    install_layered_preview(actor, pv, layers, [1] * len(layers), material,
                                            height_blend=shader_params["height_blend_enabled"],
                                            transition=shader_params["height_blend_transition"],
                                            strength=shader_params["height_blend_strength"], texture_units=units,
                                            vertex_weights="layer_weights")
                plotter.camera_position = [(64, 100, -130), (64, 0, -48), (0, 1, 0)]
                plotter.camera.view_angle = 45
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True).astype(int)

            image = render()
            permuted = render(reverse_right=True)
            unshifted = render(pom=False)
            valid = np.any(image[:, 158] != 0, axis=1) & np.any(image[:, 161] != 0, axis=1)
            jumps = np.abs(image[valid, 159] - image[valid, 160])
            self.assertGreater(len(jumps), 30)
            self.assertTrue(np.all(np.any(image[valid, 159] != 0, axis=1)))
            self.assertTrue(np.all(np.any(image[valid, 160] != 0, axis=1)))
            self.assertLessEqual(jumps.max(), 18)
            self.assertGreater(np.count_nonzero(image), 10000)
            np.testing.assert_allclose(image, permuted, atol=3)
            self.assertGreater(np.count_nonzero(np.abs(image[valid, 155:165] - unshifted[valid, 155:165]) > 5), 20)

    def test_over_four_surface_approximation_preserves_rendered_shared_edge(self):
        from dataclasses import replace
        import pyvista as pv
        from PIL import Image
        from vtkmodules.vtkRenderingCore import vtkPolyDataMapper
        from awt.adm_export import color1, group_masks, seam_consistent_weights, triangle_masks
        from awt.gui.preview_shader import install_layered_preview

        weights = np.array([[51, 51, 51, 51, 51], [51, 51, 51, 51, 51],
                            [255, 0, 0, 0, 0], [0, 60, 60, 60, 75]], dtype=np.uint8)
        faces = np.array([[2, 0, 1], [0, 3, 1]])
        masks, conflicts = triangle_masks(weights, faces)
        self.assertEqual(conflicts, 2)
        sets, assign = group_masks(masks)
        face_palettes = np.fromiter((sets[assign[int(mask)]] for mask in masks), dtype=np.uint64)
        effective_weights, reduction_errors = seam_consistent_weights(weights, faces, face_palettes)
        slots = [[i for i in range(5) if int(palette) & (1 << i)] for palette in face_palettes]
        self.assertTrue(np.all(reduction_errors[[0, 1]] > 0))
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "height.png")
            albedo = os.path.join(directory, "albedo.png")
            x = np.arange(64)
            gradient = np.broadcast_to((127 + 100 * np.sin(x * 2 * np.pi / 64))[None, :], (32, 64))
            Image.fromarray(gradient.astype(np.uint8)).save(path)
            albedo_values = 90 + gradient * 0.7
            Image.fromarray(np.repeat(albedo_values[:, :, None].astype(np.uint8), 3, axis=2)).save(albedo)
            colors = [[255, 0, 0], [80, 80, 80], [80, 80, 80], [80, 80, 80], [0, 0, 255]]
            surfaces = [Surface(str(i), color=color, albedo=albedo, height_map=MapSlot(path), parallax_scale=0.2)
                        for i, color in enumerate(colors)]
            settings = TerrainMaterial(parallax_mode="PARALLAX_OCCLUSION")
            plotter = pv.Plotter(off_screen=True, window_size=(160, 160))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.show(auto_close=False)
            units = plotter.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()
            points = np.array([[0, -5, 0], [0, 5, 0], [-8, 0, 0], [8, 0, 0]], dtype=np.float32)

            def render(pom, reverse=False):
                plotter.clear()
                plotter.add_light(pv.Light(position=(0, 0, 10), focal_point=(0, 0, 0)))
                for face, chosen in zip(faces, slots):
                    if reverse:
                        chosen = chosen[::-1]
                    mesh = pv.PolyData(points[face], np.array([3, 0, 1, 2]))
                    mesh.active_texture_coordinates = points[face, :2] / 15 + 0.5
                    mesh.point_data["layer_weights"] = color1(effective_weights[face], chosen).astype(np.float32) / 255
                    white = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                    white.SetUseSRGBColorSpace(True)
                    orm = pv.numpy_to_texture(np.full((2, 2, 3), 255, dtype=np.uint8))
                    actor = plotter.add_mesh(mesh, texture=white, pbr=True, metallic=1, roughness=1, render=False)
                    mapper = vtkPolyDataMapper()
                    mapper.SetInputData(mesh)
                    mapper.ScalarVisibilityOff()
                    actor.SetMapper(mapper)
                    actor.prop.SetTexture("albedoTex", white)
                    actor.prop.SetORMTexture(orm)
                    layers = [replace(surfaces[i], parallax_scale=0.2 if pom else 0.0) for i in chosen]
                    install_layered_preview(actor, pv, layers, [1, 1, 1, 1], settings,
                                            height_blend=True, transition=0.2, strength=1, texture_units=units,
                                            vertex_weights="layer_weights")
                plotter.camera_position = [(3, 0, 16), (0, 0, 0), (0, 1, 0)]
                plotter.camera.view_angle = 40
                plotter.show(auto_close=False)
                return plotter.screenshot(return_img=True).astype(int)

            image = render(True)
            permuted = render(True, reverse=True)
            unshifted = render(False)
            jump = np.abs(image[60:100, 79] - image[60:100, 80])
            self.assertLessEqual(np.median(np.max(jump, axis=1)), 10)
            np.testing.assert_allclose(image, permuted, atol=3)
            self.assertGreater(np.count_nonzero(np.abs(image - unshifted) > 5), 100)

    def test_export_reports_approximate_palette_reduction(self):
        import argparse
        import contextlib
        import io
        from awt.cli import _export
        from awt.project import Project

        result = {"written": ["tile"], "skipped": 0, "bytes": 0, "seconds": 0.1, "out_dir": "output",
                  "conflicts": 2, "reduced_vertices": 4, "mean_reduction_error": 0.2,
                  "max_reduction_error": 0.4, "warnings": [],
                  "conflicts_by_lod": {0: 1, 1: 1},
                  "conflicts_by_tile_lod": {"tile": {0: 1, 1: 1}},
                  "mean_exported_weights_by_lod": {0: {"awt.surface.snow": 0.6}},
                  "mean_exported_weights_by_tile_lod": {
                      "tile": {0: {"awt.surface.snow": 0.6}},
                  },
                  "conflict_details": [{
                      "tile_id": "tile", "lod": 0, "triangle_index": 5,
                      "dropped_surfaces": [{
                          "name": "snow", "id": "awt.surface.snow", "corner_weights": [0, 40, 0],
                      }],
                  }],
                  "conflict_details_truncated": 1}
        window = MainWindow()
        self.addCleanup(window.close)
        with patch.object(window, "_check_changes"):
            window._export_done(result)
        self.assertIn("approximate palettes", window.report.toPlainText())
        self.assertIn("Palette conflicts by LOD across exported tiles: LOD 0: 1, LOD 1: 1.",
                      window.report.toPlainText())
        self.assertIn("Palette conflicts by tile and LOD: tile LOD 0: 1; tile LOD 1: 1",
                      window.report.toPlainText())
        self.assertIn("Mean exported COLOR_1 vertex weights by LOD (input data, not shader-composed):",
                      window.report.toPlainText())
        self.assertIn("awt.surface.snow 60.0%", window.report.toPlainText())
        self.assertIn("Mean exported vertex weights by tile and LOD: tile LOD 0: awt.surface.snow 60.0%",
                      window.report.toPlainText())

        args = argparse.Namespace(project="project.awtp", out="", no_validate=False,
                                  build=False, all=True, tiles=None)
        output = io.StringIO()
        with patch("awt.project.load_project", return_value=Project.new()), \
                patch("awt.pipeline.load_manifest", return_value={}), \
                patch("awt.adm_export.export_tiles", return_value=result), \
                contextlib.redirect_stdout(output):
            self.assertEqual(_export(args), 0)
        self.assertIn("approximate palette policy reduced weights", output.getvalue())
        self.assertIn("mean total-variation error", output.getvalue())
        self.assertIn("triangle 5: dropped snow (awt.surface.snow)", output.getvalue())

    def test_generated_reference_adm_renders_pom(self):
        import shutil
        import subprocess
        import sys
        from pathlib import Path
        import pyvista as pv
        from PIL import Image

        root = Path(__file__).resolve().parents[2]
        blender = os.environ.get("BLENDER_EXECUTABLE") or shutil.which("blender")
        if not blender and os.name == "nt":
            candidate = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / (
                r"Blender Foundation\Blender 5.2\blender.exe")
            blender = str(candidate) if candidate.is_file() else None
        if not blender:
            self.skipTest("Blender is required to generate the reference ADM fixture")
        probe = pv.Plotter(off_screen=True)
        try:
            probe.show(auto_close=False)
            units = probe.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()
        finally:
            probe.close()
        if units < 17:
            self.skipTest(f"Reference fixture requires 17 texture units; renderer reports {units}")

        def run(command, timeout):
            try:
                result = subprocess.run(command, cwd=root, capture_output=True, text=True, timeout=timeout)
            except subprocess.TimeoutExpired as exc:
                self.fail(f"Reference process timed out after {timeout}s: {exc.cmd}")
            self.assertEqual(result.returncode, 0,
                             f"Reference process failed ({result.returncode}):\n{result.stdout}\n{result.stderr}")

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            run([blender, "-b", "--factory-startup", "--python-exit-code", "1",
                 "--python", str(root / "adm_blender" / "tests" / "build_advanced_material_test_scene.py"),
                 "--", str(path / "reference.blend")], 180)
            renderer = root / "appartus_world_tile" / "tools" / "render_advanced_reference.py"
            for name, options in (("pom.png", []), ("no-pom.png", ["--disable-pom"])):
                run([sys.executable, str(renderer), str(path / "reference.adm"), str(path / name), *options], 120)
            with Image.open(path / "pom.png") as image:
                pom = np.asarray(image).astype(int)
            with Image.open(path / "no-pom.png") as image:
                no_pom = np.asarray(image).astype(int)
            self.assertGreater(np.count_nonzero(pom), 10000)
            self.assertGreater(np.count_nonzero(np.abs(pom - no_pom) > 5), 500)
            from awt.adm_export import _core
            _core()
            from adm_blender.core.constants import ADM_MAGIC
            from adm_blender.core.container import read_container, write_container
            doc, chunks = read_container((path / "reference.adm").read_bytes(), ADM_MAGIC)
            doc["materials"][0]["shaderParameters"]["uv_scale"] = [2.0, 1.0, 1.0, 1.0]
            (path / "unsupported.adm").write_bytes(write_container(ADM_MAGIC, doc, chunks))
            rejected = subprocess.run([sys.executable, str(renderer), str(path / "unsupported.adm"),
                                       str(path / "unsupported.png")], cwd=root,
                                      capture_output=True, text=True, timeout=120)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn("unit UV scales", rejected.stderr)
            self.assertFalse((path / "unsupported.png").exists())

    def test_bundled_reference_adm_renders_pom_without_blender(self):
        import subprocess
        import sys
        from pathlib import Path
        import pyvista as pv
        from PIL import Image
        import io
        from adm_blender.core import constants as K, gputex
        from adm_blender.core.buffers import read_view
        from adm_blender.core.container import read_container

        root = Path(__file__).resolve().parents[2]
        fixture = root / "appartus_world_tile" / "reference_project" / "advanced_material_reference.adm"
        doc, chunks = read_container(fixture.read_bytes(), K.ADM_MAGIC)
        bc5_count = 0
        for texture in doc["textures"]:
            source = doc["images"][texture["source"]]
            if source["mimeType"] not in (gputex.MIME_DDS, gputex.MIME_KTX2):
                continue
            blob = read_view(doc, chunks, source["bufferView"])
            if gputex.parse(blob, source["mimeType"], strict=True)["kind"] != "BC5":
                continue
            fallback = doc["images"][texture["fallbackSource"]]
            with Image.open(io.BytesIO(read_view(doc, chunks, fallback["bufferView"]))) as image:
                pixels = np.asarray(image.convert("RGBA"))
            expected = gputex.decode(blob, source["mimeType"], strict=True)[0]
            np.testing.assert_allclose(pixels[..., :2], expected[..., :2], atol=1)
            self.assertTrue(np.all(pixels[..., 2] == 0))
            self.assertTrue(np.all(pixels[..., 3] == 255))
            bc5_count += 1
        self.assertGreater(bc5_count, 0)
        probe = pv.Plotter(off_screen=True)
        try:
            probe.show(auto_close=False)
            units = probe.render_window.GetTextureUnitManager().GetNumberOfTextureUnits()
        finally:
            probe.close()
        if units < 17:
            self.skipTest(f"Reference fixture requires 17 texture units; renderer reports {units}")
        renderer = root / "appartus_world_tile" / "tools" / "render_advanced_reference.py"
        with tempfile.TemporaryDirectory() as directory:
            images = []
            for name, options in (("pom.png", []), ("no-pom.png", ["--disable-pom"])):
                output = Path(directory) / name
                result = subprocess.run([sys.executable, str(renderer), str(fixture), str(output), *options],
                                        cwd=root, capture_output=True, text=True, timeout=120)
                self.assertEqual(result.returncode, 0, f"{result.stdout}\n{result.stderr}")
                with Image.open(output) as image:
                    images.append(np.asarray(image).astype(int))
            self.assertGreater(np.count_nonzero(images[0]), 10000)
            self.assertGreater(np.count_nonzero(np.abs(images[0] - images[1]) > 5), 500)

    def test_reference_bc5_normal_decode_rejects_oversized_fallback(self):
        import io
        from PIL import Image
        from appartus_world_tile.tools import render_advanced_reference as renderer

        data = io.BytesIO()
        Image.new("RGBA", (2, 2), (128, 128, 0, 255)).save(data, format="PNG")
        with patch.object(renderer, "MAX_TEXTURE_PIXELS", 3):
            with self.assertRaisesRegex(ValueError, "pixel limit"):
                renderer._bc5_normal_fallback(data.getvalue())

    def test_multi_surface_preview_uses_height_weights_and_preserves_zero_layers(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            low_path = os.path.join(directory, "low.png")
            high_path = os.path.join(directory, "high.png")
            Image.new("L", (8, 8), 20).save(low_path)
            Image.new("L", (8, 8), 230).save(high_path)
            low = Surface("soil", color=[120, 80, 40], repeat_m=15,
                          height_map=MapSlot(low_path))
            high = Surface("rock", color=[180, 180, 180], repeat_m=15,
                           height_map=MapSlot(high_path))

            classic_rgb, classic_weights = compose_preview([low, high], [50, 50], size=16)
            blended_rgb, blended_weights = compose_preview(
                [low, high], [50, 50], size=16, height_blend=True, transition=0.2, strength=1.0)
            self.assertGreater(float(blended_weights[1].mean()), float(classic_weights[1].mean()))
            self.assertGreater(float(blended_rgb[..., 0].mean()), float(classic_rgb[..., 0].mean()))
            np.testing.assert_allclose(blended_weights.sum(axis=0), 1.0)
            _, one_hot = compose_preview([low, high], [100, 0], size=16,
                                         height_blend=True, transition=0.01)
            self.assertTrue((one_hot[1] == 0).all())

    def test_sixteen_bit_height_preview_normalizes_values(self):
        from awt.adm_export import _core
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "height.png")
            values = np.array([[0, 32768, 65535]], dtype=np.uint16)
            Image.fromarray(values).save(path)
            for pixels in (_read_rgba(path), MaterialPreview._image_array(path)):
                np.testing.assert_array_equal(pixels[0, :, 0], [0, 128, 255])
            _core()
            from adm_blender.core import gputex
            for mime, extension in ((gputex.MIME_DDS, ".dds"), (gputex.MIME_KTX2, ".ktx2")):
                data, _ = gputex.encode_scalar(values, mime, "R16", mipmaps=False)
                path = os.path.join(directory, "height" + extension)
                with open(path, "wb") as handle:
                    handle.write(data)
                for pixels in (_read_rgba(path), MaterialPreview._image_array(path)):
                    np.testing.assert_allclose(pixels[0, :, 0], [0, 128, 255], atol=1)
                    self.assertTrue(np.all(pixels[..., 1:3] == 0))

    def test_bc5_normal_preview_reconstructs_positive_z(self):
        from awt.adm_export import _core, prepare_adm_texture
        from PIL import Image
        import io

        _core()
        from adm_blender.core import gputex

        pixels = np.full((4, 4, 4), [180, 95, 235, 255], dtype=np.uint8)
        with tempfile.TemporaryDirectory() as directory:
            for mime, extension in ((gputex.MIME_DDS, ".dds"), (gputex.MIME_KTX2, ".ktx2")):
                with self.subTest(mime=mime):
                    blob, _ = gputex.encode(pixels, mime, "BC5", mipmaps=False)
                    path = os.path.join(directory, "normal" + extension)
                    with open(path, "wb") as handle:
                        handle.write(blob)
                    with Image.open(io.BytesIO(prepare_adm_texture(path, "normal").fallback.data)) as image:
                        self.assertTrue(np.all(np.asarray(image)[..., 2] == 0))
                    preview = normal_preview_array(path)
                    xy = preview[..., :2].astype(float) / 127.5 - 1
                    z = preview[..., 2].astype(float) / 127.5 - 1
                    decoded = gputex.decode(blob, strict=True)[0]
                    np.testing.assert_allclose(preview[..., :2], decoded[..., :2], atol=1)
                    np.testing.assert_allclose(np.sum(xy * xy, axis=-1) + z * z, 1, atol=0.02)
                    self.assertTrue(np.all(z > 0.5))
                    surface = Surface("normal", normal=path, repeat_m=15)
                    _, blended, _ = _compose_pbr_maps([surface], np.ones((1, 4, 4)))
                    self.assertTrue(np.all(blended[..., 2] > 192))

    def test_multi_surface_preview_uses_weighted_ao_channel_inversion_and_strength(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "ao.png")
            Image.new("RGBA", (4, 4), (0, 64, 255, 255)).save(path)
            occluded = Surface("occluded", color=[200, 200, 200], repeat_m=15,
                               ao_map=MapSlot(path, channel=1, invert=True), ao_strength=0.5)
            clear = Surface("clear", color=[200, 200, 200], repeat_m=15)
            rgb, weights = compose_preview([occluded, clear], [1, 1], size=4)
            from awt.bake import _linear_to_srgb, _srgb_to_linear

            expected = round(float(_linear_to_srgb(
                _srgb_to_linear(np.array(200 / 255)) * (1 - 0.5 * 0.5 * 64 / 255))) * 255)
            np.testing.assert_array_equal(rgb, np.full((4, 4, 3), expected, dtype=np.uint8))
            np.testing.assert_allclose(weights[:, 0, 0], (0.5, 0.5))
            rgb, _ = compose_preview([occluded, clear], [0, 1], size=4)
            self.assertTrue(np.all(rgb == 200))

    def test_multi_surface_preview_composes_material_maps(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            paths = {}
            for name, color in (("normal", (255, 128, 128)), ("emission", (255, 0, 0)),
                                ("packed", (0, 128, 64))):
                path = os.path.join(directory, name + ".png")
                Image.new("RGB", (4, 4), color).save(path)
                paths[name] = path
            mapped = Surface("mapped", repeat_m=15, normal=paths["normal"], emission=paths["emission"],
                             roughness=0.8, roughness_map=MapSlot(paths["packed"], channel=1, invert=True),
                             metallic=0.4, metallic_map=MapSlot(paths["packed"], channel=2))
            plain = Surface("plain", repeat_m=15, roughness=0.4, metallic=0.2)
            _, weights = compose_preview([mapped, plain], [1, 1], size=4)
            orm, normal, emission = _compose_pbr_maps([mapped, plain], weights)
            expected_roughness = round((0.5 * 0.8 * (1 - 128 / 255) + 0.5 * 0.4) * 255)
            expected_metallic = round((0.5 * 0.4 * 64 / 255 + 0.5 * 0.2) * 255)
            np.testing.assert_array_equal(orm[0, 0], (255, expected_roughness, expected_metallic))
            self.assertGreater(normal[0, 0, 0], 200)
            self.assertGreater(normal[0, 0, 2], 200)
            self.assertGreater(emission[0, 0, 0], 180)
            self.assertEqual(int(emission[0, 0, 1]), 0)
            _, one_hot = compose_preview([mapped, plain], [0, 1], size=4)
            orm, normal, emission = _compose_pbr_maps([mapped, plain], one_hot)
            np.testing.assert_array_equal(orm[0, 0], (255, 102, 51))
            np.testing.assert_array_equal(normal[0, 0], (128, 128, 255))
            np.testing.assert_array_equal(emission[0, 0], (0, 0, 0))

    def test_multi_surface_preview_dialog_renders_and_switches_weight_view(self):
        preview = HeightBlendPreview(TerrainMaterial())
        self.addCleanup(preview.close)
        self.app.processEvents()
        self.assertIsNotNone(preview._actor)
        self.assertIn("Mean final weights", preview.weight_label.text())
        preview.height_blend.setChecked(True)
        preview.view.setCurrentIndex(1)
        preview.lighting.setCurrentIndex(1)
        self.assertIsNotNone(preview._actor)
        self.assertFalse(preview.error.text())

    def test_multi_surface_preview_renders_composed_emission_and_normal(self):
        import pyvista as pv
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            normal = os.path.join(directory, "normal.png")
            emission = os.path.join(directory, "emission.png")
            Image.new("RGB", (4, 4), (128, 128, 255)).save(normal)
            Image.new("RGB", (4, 4), (255, 0, 0)).save(emission)
            material = TerrainMaterial()
            material.surfaces[0].normal = normal
            material.surfaces[0].emission = emission
            material.surfaces[0].color = [0, 0, 0]
            material.surfaces[1].color = [0, 0, 0]
            preview = HeightBlendPreview(material)
            self.addCleanup(preview.close)
            preview.surface[1].setCurrentIndex(1)
            self.assertFalse(preview.error.text())
            self.assertIsNotNone(preview._actor.prop.GetTexture("materialTex"))
            self.assertIsNotNone(preview._actor.prop.GetTexture("normalTex"))
            self.assertIsNotNone(preview._actor.prop.GetTexture("emissiveTex"))
            self.assertIsNotNone(preview._actor.mapper.dataset.GetPointData().GetTangents())
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            plotter.remove_all_lights()
            plotter.add_light(pv.Light(position=(0, 0, 10), focal_point=(0, 0, 0),
                                      light_type="scene light"))
            plotter.add_actor(preview._actor, reset_camera=False)
            plotter.view_xy()
            plotter.reset_camera()
            plotter.show(auto_close=False)
            color = plotter.screenshot(return_img=True)[80:120, 80:120, :3].mean(axis=(0, 1))
            self.assertGreater(color[0], 50, color)
            self.assertGreater(color[0], color[1] * 2, color)
            material.surfaces[0].emission = ""
            for surface in material.surfaces[:2]:
                surface.color = [100, 100, 100]
            brightness = []
            for name, normal_color in (("flat", (128, 128, 255)), ("side", (255, 128, 128))):
                path = os.path.join(directory, name + ".png")
                Image.new("RGB", (4, 4), normal_color).save(path)
                material.surfaces[0].normal = path
                preview.weight[0].setValue(100)
                preview.weight[1].setValue(0)
                preview._render()
                plotter.clear()
                plotter.add_light(pv.Light(position=(0, 0, 10), focal_point=(0, 0, 0),
                                          light_type="scene light"))
                plotter.add_actor(preview._actor, reset_camera=False)
                plotter.render()
                brightness.append(plotter.screenshot(return_img=True)[80:120, 80:120, :3].mean())
            self.assertGreater(brightness[0] - brightness[1], 10.0, brightness)

    def test_duplicate_biome_surface_can_be_fixed_in_the_wizard(self):
        material = TerrainMaterial()
        lowland = material.biomes[0]
        lowland.surfaces[1].surface = lowland.surfaces[0].surface
        lowland.surfaces[1].height = Band(12.0, None, 4.0)
        wizard = TerrainSetupWizard(material, np.linspace(0, 100, 400).reshape(20, 20))
        wizard.bands_page.refresh()
        row = wizard.bands_page.rows[0]
        row.layers[1].setCurrentIndex(row.layers[1].findData("soil"))

        self.assertTrue(wizard.bands_page.validatePage())
        fixed = wizard.material().biomes[0]
        self.assertEqual(fixed.surface_names(), ["grass", "soil", "gravel"])
        self.assertEqual(fixed.surfaces[1].height, Band(12.0, None, 4.0))
        wizard.reject()

    def test_wizard_physical_assignments_survive_profile_changes(self):
        material = TerrainMaterial()
        physical = PhysicalMaterial("Packed ground", 0.65, 0.05)
        material.physical_materials.append(physical)
        wizard = TerrainSetupWizard(material, np.linspace(0, 100, 400).reshape(20, 20))
        grass = wizard.working.surface("grass")
        assignment = wizard.physical_page.assignments[grass.id]
        assignment.setCurrentIndex(assignment.findData(physical.id))

        wizard.select_profile("temperate")
        wizard.select_profile("current")

        self.assertEqual(wizard.working.surface("grass").physical_material_id, physical.id)
        self.assertEqual([item.id for item in wizard.working.physical_materials], [physical.id])
        wizard.reject()
        self.assertEqual(material.surface("grass").physical_material_id, "")

    def test_wizard_collision_settings_flow_to_main_window_only_when_accepted(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.hm = Heightmap(np.full((33, 33), 10.0, np.float32), "terrain.npy", 0.0)

        class FakeWizard:
            DialogCode = QDialog.DialogCode

            def __init__(self, result, material, settings):
                self.result = result
                self._material = material
                self._settings = settings

            def exec(self):
                return self.result

            def material(self):
                return self._material

            def collision_settings(self):
                return self._settings

        result_material = TerrainMaterial()
        accepted = FakeWizard(QDialog.DialogCode.Accepted, result_material, (0.75, 2.0, 32768))
        with patch("awt.gui.main_window.TerrainSetupWizard", return_value=accepted):
            window._terrain_setup()

        self.assertEqual(window.collision_error.value(), 0.75)
        self.assertEqual(window.collision_boundary_edge.value(), 2.0)
        self.assertEqual(window.collision_triangles.value(), 32768)
        self.assertIs(window._material(), result_material)
        self.assertIs(window._material(), result_material)

        rejected = FakeWizard(QDialog.DialogCode.Rejected, TerrainMaterial(), (3.0, 3.0, 20000))
        with patch("awt.gui.main_window.TerrainSetupWizard", return_value=rejected):
            window._terrain_setup()

        self.assertEqual(window.collision_error.value(), 0.75)
        self.assertEqual(window.collision_boundary_edge.value(), 2.0)
        self.assertEqual(window.collision_triangles.value(), 32768)

    def test_collision_setting_changes_show_rebuild_guidance(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.manifest = {
            "params": {
                "collision_max_error_m": 0.0,
                "collision_boundary_max_edge_m": 4.0,
                "collision_max_triangles_per_tile": 262144,
            }
        }
        with patch("awt.gui.main_window.rules_outdated", return_value=False):
            window.collision_error.setValue(1.0)

        self.assertIn("Collision settings changed", window.rebuild_note.text())
        self.assertIn("Rebuild before exporting", window.rebuild_note.text())

    def test_map_edits_surface_paint_and_road_point_height(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.hm = Heightmap(np.full((33, 33), 10.0, np.float32), "terrain.npy", 0.0)
        window.map.set_image(np.zeros((33, 33), np.uint8), 33, 33)
        anchor = window.map._frame().center() + QPointF(20, 10)
        before = window.map._sample_at(anchor)
        window.map._zoom_at(anchor, 4)
        self.assertTrue(np.allclose(window.map._sample_at(anchor), before))
        window._set_busy(False)
        window.paint_kind.setCurrentIndex(1)
        window.paint.setChecked(True)
        window.paint_biome.setCurrentIndex(window.paint_biome.findText("soil"))
        window._paint_stroke([(16, 16)], False)
        self.assertTrue(window._material().has_surface_paint())
        window._paint_stroke([(16, 16)], True)
        self.assertFalse(window._material().has_surface_paint())

        window._road_add()
        window._road_clicked(4, 8)
        window._road_clicked(28, 24)
        window.road_height.setValue(20)
        road = window._material().roads[0]
        self.assertEqual(len(road.points), 2)
        self.assertEqual(road.points[0][2], 10)
        self.assertEqual(road.points[1][2], 20)
        window._road_clicked(4, 8)
        window.road_height.setValue(5)
        self.assertEqual(road.points[0][2], 5)

    def test_map_can_paint_physical_assignments_without_visual_paint(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.hm = Heightmap(np.full((33, 33), 10.0, np.float32), "terrain.npy", 0.0)
        window.map.set_image(np.zeros((33, 33), np.uint8), 33, 33)
        material = window._material()
        material.physical_materials.append(PhysicalMaterial("Ground", 0.6, 0.0))
        window._material_changed()
        window._set_busy(False)
        window.paint_kind.setCurrentIndex(2)
        window.paint.setChecked(True)
        window.paint_biome.setCurrentIndex(0)
        window._paint_stroke([(16, 16)], False)
        self.assertTrue(material.has_physical_paint())
        self.assertIsNone(material.paint)
        self.assertIsNone(material.surface_paint)
        window._paint_stroke([(16, 16)], True)
        self.assertFalse(material.has_physical_paint())

    def test_physical_material_dialog_requires_coefficients_and_keeps_stable_id(self):
        material = TerrainMaterial()
        dialog = PhysicalMaterialDialog(material)
        dialog.name.setText("Ground")
        dialog.profile.setCurrentIndex(dialog.profile.findData("adm.phys.ground.v1"))
        dialog.friction.setText("0.65")
        dialog.restitution.setText("0.05")
        dialog._save()
        self.assertTrue(dialog.changed)
        original_id = material.physical_materials[0].id
        dialog.name.setText("Packed ground")
        dialog._save()
        self.assertEqual(material.physical_materials[0].name, "Packed ground")
        self.assertEqual(material.physical_materials[0].id, original_id)

    def test_surface_library_can_link_a_physical_material(self):
        from awt.material import PhysicalMaterial
        from awt.gui.material_panel import MaterialPanel

        panel = MaterialPanel()
        self.addCleanup(panel.close)
        material = TerrainMaterial()
        physical = PhysicalMaterial("Packed ground", 0.65, 0.05)
        material.physical_materials.append(physical)
        panel.set_material(material)
        editor = panel.surface_editor
        editor.physical_material.setCurrentIndex(editor.physical_material.findData(physical.id))
        self.assertEqual(material.surface("grass").physical_material_id, physical.id)

    def test_surface_porosity_ui_edits_optional_descriptive_metadata(self):
        panel = MaterialPanel()
        self.addCleanup(panel.close)
        material = TerrainMaterial()
        panel.set_material(material)

        panel.surface_editor.porosity.setValue(0.35)
        panel.terrain_porosity_enabled.setChecked(True)

        self.assertEqual(material.surface("grass").porosity, 0.35)
        self.assertTrue(material.terrain_porosity_enabled)
        self.assertIn("does not change rendering or physics",
                      panel.terrain_porosity_enabled.toolTip())

    def test_removing_painted_surface_requires_confirmation(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        material = window._material()
        material.ensure_surface_paint(16, 16)
        index = material.surface_names().index("soil")
        material.surface_paint[0, 0] = index
        window.material_panel.surface_list.setCurrentRow(index)
        with patch.object(QMessageBox, "question", return_value=QMessageBox.StandardButton.No) as question:
            window.material_panel._remove_surface()
        question.assert_called_once()
        self.assertIn("soil", material.surface_names())
        self.assertEqual(material.surface_paint[0, 0], index)

    def test_histogram_drag_updates_rules_material_editor_and_saved_project(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.histogram.resize(400, 112)
        window.histogram.set_heights(np.linspace(0, 100, 101))
        biome = window._material().biomes[1]
        biome.auto = True
        biome.height = Band(40.0, 80.0, 10.0)
        biome.slope = Band()
        for other in window._material().biomes[2:]:
            other.auto = False
        window.material_panel.refresh()
        window.material_panel.biome_list.setCurrentRow(1)
        window.height_biome.setCurrentIndex(1)
        window._dirty = False
        window._field = object()
        self.assertIs(window.histogram._flat_biome(45), biome)
        self.assertFalse(window.histogram.grab().isNull())

        def drag(handle, height):
            point = window.histogram._handles()[handle].toPoint()
            x = round(6 + height / 100 * (window.histogram.width() - 12))
            QTest.mousePress(window.histogram, Qt.MouseButton.LeftButton, pos=point)
            QTest.mouseMove(window.histogram, QPoint((x + point.x()) // 2, point.y()))
            QTest.mouseMove(window.histogram, QPoint(x, point.y()))
            QTest.mouseRelease(window.histogram, Qt.MouseButton.LeftButton, pos=QPoint(x, point.y()))

        drag("min", 50)
        self.assertAlmostEqual(biome.height.min, 50, delta=0.3)
        self.assertAlmostEqual(window.material_panel.biome_editor.height.min.value(), 50, delta=0.3)
        self.assertTrue(window._dirty)
        self.assertIsNone(window._field)
        self.assertIsNot(window.histogram._flat_biome(45), biome)
        drag("fade_min", 35)
        self.assertAlmostEqual(biome.height.fade, 30, delta=0.6)
        self.assertAlmostEqual(window.height_band_fade.value(), biome.height.fade)
        drag("max", 70)
        self.assertAlmostEqual(biome.height.max, 70, delta=0.3)

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "world.awtp")
            self.assertTrue(window._write_project(path))
            self.assertEqual(load_project(path).material.biomes[1].height, biome.height)
            self.assertFalse(window._dirty)
            window._open_project_file(path)
            self.assertEqual(window._material().biomes[1].height, biome.height)
            self.assertFalse(window._dirty)
            window.height_biome.setCurrentIndex(1)
            window.material_panel.biome_list.setCurrentRow(1)
            window.material_panel.biome_editor.height.min.setValue(52.0)
            self.assertEqual(window.height_band_min.value(), 52.0)

    def test_histogram_preserves_open_and_off_map_limits_and_paint_only_rules(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.histogram.set_heights(np.linspace(0, 100, 101))
        biome = window._material().biomes[1]
        biome.auto = True
        biome.height = Band(None, 500.0, 20.0)
        window.height_biome.setCurrentIndex(1)
        self.assertEqual(biome.height, Band(None, 500.0, 20.0))
        self.assertFalse(window.height_use_min.isChecked())
        self.assertEqual(window.histogram._handles(), {})
        window.height_use_min.setChecked(True)
        self.assertEqual(biome.height, Band(0.0, 500.0, 20.0))
        window.height_use_min.setChecked(False)
        self.assertEqual(biome.height, Band(None, 500.0, 20.0))

        window.height_auto.setChecked(False)
        self.assertFalse(biome.auto)
        self.assertFalse(window.height_use_max.isEnabled())
        self.assertEqual(window.histogram._handles(), {})
        window.height_biome.setCurrentIndex(0)
        self.assertFalse(window.height_auto.isEnabled())
        self.assertFalse(window.height_use_min.isEnabled())
        self.assertIn("Fallback", window.height_hint.text())
        window.height_biome.setCurrentIndex(1)
        self.assertFalse(window.height_auto.isChecked())
        self.assertEqual(biome.height, Band(None, 500.0, 20.0))
        window.height_auto.setChecked(True)
        self.assertTrue(biome.auto)
        self.assertEqual(biome.height, Band(None, 500.0, 20.0))
        biome.height.max = 25000.0
        window.material_panel.changed.emit()
        self.assertEqual(window.height_band_max.value(), 25000.0)
        window.height_band_fade.setValue(25.0)
        self.assertEqual(biome.height.max, 25000.0)

    def test_histogram_selection_tracks_renamed_and_reordered_biome(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.height_biome.setCurrentIndex(1)
        biome = window._material().biomes[1]
        biome.name = "renamed"
        window.material_panel.changed.emit()
        self.assertIs(window.height_biome.currentData(), biome)
        biomes = window._material().biomes
        biomes[1], biomes[2] = biomes[2], biomes[1]
        window.material_panel.changed.emit()
        self.assertIs(window.height_biome.currentData(), biome)
        self.assertEqual(window.histogram._selected, 2)

    def test_histogram_fade_handle_remains_usable_at_range_edge(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.histogram.resize(400, 180)
        window.histogram.set_heights(np.linspace(0, 60, 100))
        biome = window._material().biomes[3]
        biome.auto = True
        biome.height = Band(None, 1.2, 8)
        window.height_biome.setCurrentIndex(3)
        point = window.histogram._handles()["fade_max"].toPoint()
        self.assertGreater(point.x(), window.histogram._handles()["max"].x())
        destination = QPoint(round(6 + 8 / 60 * (window.histogram.width() - 12)), point.y())
        QTest.mousePress(window.histogram, Qt.MouseButton.LeftButton, pos=point)
        QTest.mouseMove(window.histogram, destination)
        QTest.mouseRelease(window.histogram, Qt.MouseButton.LeftButton, pos=destination)
        self.assertAlmostEqual(biome.height.fade, 13.6, delta=0.4)
        self.assertIsNone(biome.height.min)

    def test_dragging_a_biome_boundary_selects_and_edits_it(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.histogram.resize(400, 180)
        window.histogram.set_heights(np.linspace(0, 100, 100))
        biome = window._material().biomes[2]
        biome.auto = True
        biome.height = Band(40, None, 4)
        start = QPoint(round(6 + 0.4 * (window.histogram.width() - 12)), 95)
        end = QPoint(round(6 + 0.55 * (window.histogram.width() - 12)), 95)
        QTest.mousePress(window.histogram, Qt.MouseButton.LeftButton, pos=start)
        QTest.mouseMove(window.histogram, end)
        QTest.mouseRelease(window.histogram, Qt.MouseButton.LeftButton, pos=end)
        self.assertIs(window.height_biome.currentData(), biome)
        self.assertAlmostEqual(biome.height.min, 55, delta=0.3)

    def test_large_surface_preview_tracks_selection_edits_and_mesh_modes(self):
        from PIL import Image

        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        window.side_tabs.setCurrentIndex(1)
        self.assertIs(window.tabs.currentWidget(), window.surface_preview)
        panel = window.material_panel
        panel.surface_list.setCurrentRow(1)
        surface = window._material().surfaces[1]
        self.assertIs(window.surface_preview._surface, surface)
        panel.surface_editor.roughness.factor.setValue(0.35)
        self.assertAlmostEqual(window.surface_preview._actor.prop.roughness, 0.35)
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "albedo.png")
            Image.new("RGB", (16, 16), (90, 140, 50)).save(path)
            panel.surface_editor.albedo._set(path)
            for index in range(3):
                window.surface_preview.mode.setCurrentIndex(index)
                actor = window.surface_preview._actor
                mesh = actor.mapper.dataset
                self.assertGreater(mesh.n_points, 100)
                self.assertIsNotNone(mesh.active_texture_coordinates)
                self.assertIsNotNone(actor.texture)
                if index:
                    self.assertGreater(mesh.active_texture_coordinates.max(), 1)
        window.tabs.setCurrentIndex(0)
        panel.surface_editor.show_preview.click()
        self.assertIs(window.tabs.currentWidget(), window.surface_preview)

    def test_surface_preview_renders_albedo_on_all_shapes(self):
        import pyvista as pv
        from PIL import Image

        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        surface = window._material().surfaces[0]
        surface.color = [255, 255, 255]
        surface.metallic = 0
        surface.roughness = 0.8
        with tempfile.TemporaryDirectory() as directory:
            png = os.path.join(directory, "red.png")
            dds = os.path.join(directory, "red.dds")
            Image.new("RGB", (16, 16), (240, 30, 30)).save(png)
            Image.new("RGBA", (16, 16), (240, 30, 30, 255)).save(dds)
            plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
            self.addCleanup(plotter.close)
            plotter.set_background("black")
            for path in (png, dds):
                surface.albedo = path
                window.surface_preview.set_surface(surface)
                for mode in range(3):
                    with self.subTest(path=path, mode=mode):
                        window.surface_preview.mode.setCurrentIndex(mode)
                        plotter.clear()
                        plotter.add_actor(window.surface_preview._actor, reset_camera=False)
                        plotter.view_xy()
                        plotter.reset_camera()
                        plotter.show(auto_close=False)
                        center = plotter.screenshot(return_img=True)[80:120, 80:120, :3].mean(axis=(0, 1))
                        self.assertGreater(center[0], center[1] * 2, center)
            white = os.path.join(directory, "white.png")
            Image.new("RGB", (16, 16), (255, 255, 255)).save(white)
            surface.albedo = white
            surface.color = [40, 240, 40]
            window.surface_preview.set_surface(surface)
            plotter.clear()
            plotter.add_actor(window.surface_preview._actor, reset_camera=False)
            plotter.view_xy()
            plotter.reset_camera()
            plotter.show(auto_close=False)
            center = plotter.screenshot(return_img=True)[80:120, 80:120, :3].mean(axis=(0, 1))
            self.assertGreater(center[1], center[0] * 2, center)

            surface.albedo = ""
            surface.color = [40, 40, 240]
            window.surface_preview.set_surface(surface)
            plotter.clear()
            plotter.add_actor(window.surface_preview._actor, reset_camera=False)
            plotter.view_xy()
            plotter.reset_camera()
            plotter.show(auto_close=False)
            center = plotter.screenshot(return_img=True)[80:120, 80:120, :3].mean(axis=(0, 1))
            self.assertGreater(center[2], center[1] * 2, center)

    def test_surface_preview_applies_material_maps_and_shows_map_views(self):
        from PIL import Image

        window = MainWindow()
        self.addCleanup(window.close)
        surface = window._material().surfaces[0]
        with tempfile.TemporaryDirectory() as directory:
            paths = {}
            for name, color in (("albedo", (120, 160, 80)), ("normal", (128, 128, 255)),
                                ("ao", (128, 128, 128)), ("roughness", (180, 180, 180)),
                                ("metallic", (90, 90, 90)), ("height", (220, 220, 220)),
                                ("emission", (20, 40, 60))):
                path = os.path.join(directory, name + ".png")
                Image.new("RGB", (16, 16), color).save(path)
                paths[name] = path
            surface.albedo = paths["albedo"]
            surface.normal = paths["normal"]
            surface.ao_map = MapSlot(paths["ao"], channel=1, invert=True)
            surface.roughness_map = MapSlot(paths["roughness"], channel=0)
            surface.metallic_map = MapSlot(paths["metallic"], channel=0)
            surface.height_map = MapSlot(paths["height"], channel=0)
            surface.emission = paths["emission"]
            preview = window.surface_preview
            preview.set_surface(surface)
            self.assertGreaterEqual(preview._actor.prop.GetNumberOfTextures(), 4)
            for mode in ("albedo", "normal", "ao", "roughness", "metallic", "height", "emission"):
                with self.subTest(mode=mode):
                    preview.map_mode.setCurrentIndex(preview.map_mode.findData(mode))
                    self.assertIsNotNone(preview._actor.texture)
                    self.assertNotIn("No ", preview.status.text())

    def test_surface_preview_uses_neutral_orm_channels_for_missing_maps(self):
        from PIL import Image

        window = MainWindow()
        self.addCleanup(window.close)
        surface = window._material().surfaces[0]
        surface.roughness = 0.4
        surface.metallic = 0.3
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "ao.png")
            Image.new("RGB", (4, 4), (128, 128, 128)).save(path)
            surface.ao_map = MapSlot(path)
            preview = window.surface_preview
            preview.set_surface(surface)
            orm, _, _ = preview._pbr_maps(surface)
            pixels = orm.to_array()
            self.assertTrue(np.all(pixels[..., 0] == 128))
            self.assertTrue(np.all(pixels[..., 1:3] == 255))
            self.assertAlmostEqual(preview._actor.prop.GetRoughness(), 0.4)
            self.assertAlmostEqual(preview._actor.prop.GetMetallic(), 0.3)

    def test_surface_preview_uses_linear_tint_and_ao_strength(self):
        from PIL import Image

        window = MainWindow()
        self.addCleanup(window.close)
        surface = window._material().surfaces[0]
        surface.color = [128, 128, 128]
        surface.ao_strength = 0.0
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "map.png")
            Image.new("RGB", (4, 4), (128, 128, 128)).save(path)
            surface.albedo = path
            surface.ao_map = MapSlot(path)
            preview = window.surface_preview
            preview.set_surface(surface)
            self.assertTrue(np.all(preview._actor.texture.to_array()[..., :3] == 61))
            self.assertTrue(np.all(preview._map_texture(surface, "albedo").to_array()[..., :3] == 61))
            self.assertTrue(np.all(preview._map_texture(surface, "ao").to_array()[..., :3] == 255))

    def test_surface_preview_normal_map_changes_render_and_has_tangents(self):
        import pyvista as pv
        from PIL import Image

        window = MainWindow()
        self.addCleanup(window.close)
        surface = window._material().surfaces[0]
        surface.color = [100, 100, 100]
        surface.metallic = 0.0
        surface.roughness = 0.8
        preview = window.surface_preview
        plotter = pv.Plotter(off_screen=True, window_size=(200, 200))
        self.addCleanup(plotter.close)
        plotter.set_background("black")
        with tempfile.TemporaryDirectory() as directory:
            results = []
            for name, normal in (("flat", (128, 128, 255)), ("side", (255, 128, 128))):
                path = os.path.join(directory, name + ".png")
                Image.new("RGB", (4, 4), normal).save(path)
                surface.normal = path
                preview.set_surface(surface)
                for mode in range(3):
                    preview.mode.setCurrentIndex(mode)
                    mesh = preview._actor.mapper.dataset
                    self.assertIsNotNone(mesh.GetPointData().GetTangents())
                preview.mode.setCurrentIndex(1)
                plotter.clear()
                plotter.add_light(pv.Light(position=(0, 0, 10), focal_point=(0, 0, 0),
                                          light_type="scene light"))
                plotter.add_actor(preview._actor, reset_camera=False)
                plotter.view_xy()
                plotter.reset_camera()
                plotter.show(auto_close=False)
                plotter.render()
                results.append(plotter.screenshot(return_img=True)[80:120, 80:120, :3].mean())
            self.assertGreater(results[0] - results[1], 10.0, results)

    def test_surface_preview_repeat_uses_physical_dimensions(self):
        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        preview = window.surface_preview
        editor = window.material_panel.surface_editor
        for repeat in (1.0, 3.0):
            editor.repeat.setValue(repeat)
            for mode in range(3):
                with self.subTest(repeat=repeat, mode=mode):
                    preview.mode.setCurrentIndex(mode)
                    mesh = preview._actor.mapper.dataset
                    widths = np.ptp(mesh.active_texture_coordinates, axis=0)
                    expected = ((math.pi / repeat, math.pi / (2 * repeat)) if mode == 0 else
                                (15 / repeat, 15 / repeat))
                    np.testing.assert_allclose(widths, expected, rtol=1e-5)
                    bounds = mesh.bounds
                    self.assertAlmostEqual(bounds[1] - bounds[0], 1 if mode == 0 else 15, places=2)
                    self.assertAlmostEqual(bounds[3] - bounds[2], 1 if mode == 0 else 15, places=2)
                    self.assertIn("1 m diameter", preview.scale_info.text())
                    self.assertIn("15 × 15 m", preview.scale_info.text())
                    self.assertIn(f"Repeat: {repeat:g} m", preview.scale_info.text())

    def test_surface_preview_repeat_changes_rendered_pattern(self):
        import pyvista as pv
        from PIL import Image

        window = MainWindow()
        self.addCleanup(window.close)
        self.addCleanup(lambda: setattr(window, "_dirty", False))
        surface = window._material().surfaces[0]
        surface.color = [255, 255, 255]
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "stripes.png")
            pixels = np.zeros((32, 32, 3), dtype=np.uint8)
            pixels[:, :16] = 255
            Image.fromarray(pixels).save(path)
            surface.albedo = path
            preview = window.surface_preview
            preview.mode.setCurrentIndex(1)
            plotter = pv.Plotter(off_screen=True, window_size=(300, 300))
            self.addCleanup(plotter.close)
            counts = []
            for repeat in (5.0, 1.0):
                surface.repeat_m = repeat
                preview.set_surface(surface)
                plotter.clear()
                plotter.add_actor(preview._actor, reset_camera=False)
                plotter.view_xy()
                plotter.reset_camera()
                plotter.show(auto_close=False)
                row = plotter.screenshot(return_img=True)[150, 70:230, :3].mean(axis=1)
                counts.append(np.count_nonzero(np.diff(row > 80)))
            self.assertGreater(counts[1], counts[0] * 2, counts)
