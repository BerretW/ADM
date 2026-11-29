#!/usr/bin/env python3
"""Verify bounded material displacement reference vectors."""

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    displaced_geometry_bounds,
    displaced_triangle_count,
    displace_interpolated_normal,
    material_displacement_meters,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" /
     "material_displacement_v1.json").read_text(encoding="utf-8")
)
CONTINUITY_VECTORS = json.loads(
    (ROOT / "adm-standard" / "proposals" / "fixtures" /
     "continuous_displacement_vectors.json").read_text(encoding="utf-8")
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

    def test_interpolated_normals_match_across_a_reversed_shared_edge(self):
        point = (1.0, 0.0, 0.5)
        north = (0.0, 0.0, 2.0)
        sloped = (0.0, 3.0, 0.0)
        first = displace_interpolated_normal(point, (north, sloped, north),
                                              (0.5, 0.5, 0.0), 0.2)
        second = displace_interpolated_normal(point, (sloped, north, sloped),
                                               (0.5, 0.5, 0.0), 0.2)
        expected = (1.0, 0.2 / math.sqrt(2.0), 0.5 + 0.2 / math.sqrt(2.0))
        for actual, other, target in zip(first, second, expected):
            self.assertAlmostEqual(actual, target, places=12)
            self.assertAlmostEqual(other, target, places=12)
        sharp = displace_interpolated_normal(point, (sloped, sloped, sloped),
                                              (0.5, 0.5, 0.0), 0.2)
        self.assertNotEqual(first, sharp)

    def test_interpolated_normals_reject_invalid_or_cancelling_directions(self):
        point = (0.0, 0.0, 0.0)
        with self.assertRaisesRegex(ValueError, "must be non-zero"):
            displace_interpolated_normal(point, ((0, 0, 0), (0, 0, 1), (0, 0, 1)),
                                         (1, 0, 0), 0.1)
        with self.assertRaisesRegex(ValueError, "must be non-zero"):
            displace_interpolated_normal(point, ((0, 0, 1), (0, 0, -1), (1, 0, 0)),
                                         (0.5, 0.5, 0), 0.1)
        with self.assertRaisesRegex(ValueError, "must be non-zero"):
            displace_interpolated_normal(point, ((1e-12, 0, 0),) * 3, (1, 0, 0), 0.1)
        self.assertAlmostEqual(
            displace_interpolated_normal(point, ((8e-13, 8e-13, 0),) * 3,
                                         (1, 0, 0), 0.1)[0],
            0.1 / math.sqrt(2))
        with self.assertRaisesRegex(ValueError, "barycentric weights"):
            displace_interpolated_normal(point, ((0, 0, 1),) * 3, (0.4, 0.5, 0), 0.1)
        with self.assertRaisesRegex(ValueError, "finite"):
            displace_interpolated_normal(point, ((float("nan"), 0, 1),) * 3, (1, 0, 0), 0.1)

    def test_proposed_continuity_geometry_vectors(self):
        for vector in CONTINUITY_VECTORS["vectors"]:
            with self.subTest(vector=vector["name"]):
                position = tuple(sum(vector["barycentric"][i] * vector["positions"][i][axis]
                                     for i in range(3)) for axis in range(3))
                distance = material_displacement_meters(
                    vector["height"], vector["scaleMeters"], vector["referenceHeight"],
                    vector["maxDisplacementMeters"], invert=vector["invert"],
                    enabled=True, geometry_state="BASE")
                actual = displace_interpolated_normal(
                    position, vector["normals"], vector["barycentric"], distance)
                for component, expected in zip(actual, vector["expectedPosition"]):
                    self.assertAlmostEqual(component, expected,
                                           delta=CONTINUITY_VECTORS["positionToleranceMeters"])


if __name__ == "__main__":
    unittest.main()
