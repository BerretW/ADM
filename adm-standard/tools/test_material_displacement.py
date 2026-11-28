#!/usr/bin/env python3
"""Verify bounded material displacement reference vectors."""

import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    displaced_geometry_bounds,
    displaced_triangle_count,
    material_displacement_meters,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" /
     "material_displacement_v1.json").read_text(encoding="utf-8")
)


class MaterialDisplacementTests(unittest.TestCase):
    def test_reference_vectors(self):
        self.assertEqual(VECTORS["extension"], "ADM_material_displacement_v1")
        self.assertEqual(VECTORS["version"], "1.0.0")
        for vector in VECTORS["vectors"]:
            with self.subTest(vector=vector["name"]):
                result = material_displacement_meters(
                    vector["sampleHeight"],
                    vector["scaleMeters"],
                    vector["referenceHeight"],
                    vector["maxDisplacementMeters"],
                    invert=vector["invert"],
                    enabled=vector["enabled"],
                    geometry_state=vector["geometryState"],
                )
                self.assertEqual(result, vector["expectedMeters"])
                self.assertLessEqual(abs(result), vector["maxDisplacementMeters"])

    def test_geometry_bounds_and_subdivision_vectors(self):
        bounds = VECTORS["geometryVectors"]["bounds"]
        actual_minimum, actual_maximum = displaced_geometry_bounds(
            bounds["minimum"], bounds["maximum"],
            bounds["maxDisplacementMeters"],
        )
        self.assertEqual(actual_minimum, tuple(bounds["expectedMinimum"]))
        self.assertEqual(actual_maximum, tuple(bounds["expectedMaximum"]))

        subdivision = VECTORS["geometryVectors"]["subdivision"]
        self.assertEqual(
            displaced_triangle_count(
                subdivision["sourceTriangles"], subdivision["level"]),
            subdivision["expectedTriangles"],
        )


if __name__ == "__main__":
    unittest.main()
