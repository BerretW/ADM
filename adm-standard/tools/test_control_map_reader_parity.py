"""Compare raw minified Control Map weight arrays from VTK and Blender Cycles."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "appartus_world_tile"
BLENDER_TEST = ROOT / "adm_blender" / "tests" / "test_shader_preview.py"
BLENDER_RUNNER = ROOT / "tools" / "run_blender_test.py"
VTK_TEST = APP / "tests" / "test_terrain_wizard.py"
FILTER_FIXTURE = (
    ROOT / "adm-standard" / "fixtures" / "expectations"
    / "terrain_control_map_filtering_v1.json"
)


def _blender_executable():
    configured = os.environ.get("BLENDER_EXE")
    if configured:
        executable = Path(configured)
        if not executable.is_file():
            raise SystemExit(f"BLENDER_EXE does not point to a file: {executable}")
        return str(executable)
    discovered = shutil.which("blender")
    if discovered:
        return discovered
    default = Path("C:/Program Files/Blender Foundation/Blender 5.2/blender.exe")
    if default.is_file():
        return str(default)
    raise SystemExit("Set BLENDER_EXE or add Blender 5.2+ to PATH.")


def _run(command, env):
    result = subprocess.run(command, cwd=ROOT, env=env, check=False)
    if result.returncode:
        raise SystemExit(f"Conformance subprocess failed ({result.returncode}): {command}")


def main():
    with FILTER_FIXTURE.open(encoding="utf-8") as stream:
        fixture = json.load(stream)
    tolerance = float(fixture["tolerance"])
    resolution = int(fixture["renderResolution"])

    with tempfile.TemporaryDirectory(prefix="adm-control-map-parity-") as temp:
        temp_path = Path(temp)
        vtk_path = temp_path / "vtk.npy"
        cycles_path = temp_path / "cycles.npy"

        vtk_env = os.environ.copy()
        vtk_env["PYTHONPATH"] = os.pathsep.join(
            [str(APP), vtk_env.get("PYTHONPATH", "")]
        ).rstrip(os.pathsep)
        vtk_env["ADM_CONTROL_MAP_VTK_ARRAY"] = str(vtk_path)
        _run(
            [
                sys.executable,
                "-m",
                "pytest",
                "-q",
                f"{VTK_TEST}::TerrainWizardTest::test_control_map_minification_uses_mip_levels",
            ],
            vtk_env,
        )

        cycles_env = os.environ.copy()
        cycles_env["ADM_CONTROL_MAP_CYCLES_ARRAY"] = str(cycles_path)
        _run(
            [
                sys.executable,
                str(BLENDER_RUNNER),
                _blender_executable(),
                str(BLENDER_TEST),
                "600",
            ],
            cycles_env,
        )

        if not vtk_path.is_file() or not cycles_path.is_file():
            raise SystemExit("A renderer did not produce its Control Map pixel array.")
        vtk = np.load(vtk_path, allow_pickle=False)
        cycles = np.load(cycles_path, allow_pickle=False)
        expected_shape = (resolution, resolution, 2)
        if vtk.shape != expected_shape or cycles.shape != expected_shape:
            raise SystemExit(
                f"Expected both arrays to have shape {expected_shape}; "
                f"got VTK {vtk.shape} and Cycles {cycles.shape}."
            )
        if not np.isfinite(vtk).all() or not np.isfinite(cycles).all():
            raise SystemExit("Renderer output contains non-finite Control Map weights.")
        delta = np.abs(vtk - cycles)
        maximum = float(delta.max())
        mean = float(delta.mean())
        if maximum > tolerance:
            raise SystemExit(
                f"Raw VTK/Cycles arrays exceed tolerance {tolerance}: "
                f"max={maximum:.6f}, mean={mean:.6f}."
            )
        print(
            f"PASS: raw VTK/Cycles Control Map arrays match at "
            f"{resolution}x{resolution}; max error={maximum:.6f}, "
            f"mean error={mean:.6f}, tolerance={tolerance:.6f}."
        )


if __name__ == "__main__":
    main()
