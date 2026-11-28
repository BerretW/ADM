#!/usr/bin/env python3
"""Verify terrain detail-map reference math against independent golden vectors."""

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    terrain_detail_albedo,
    terrain_detail_fade,
    terrain_detail_normal,
    terrain_detail_roughness,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" / "terrain_detail_maps_v1.json")
    .read_text(encoding="utf-8")
)


def srgb_to_linear(value):
    if value <= 0.04045:
        return value / 12.92
    return ((value + 0.055) / 1.055) ** 2.4


def reference_fade(distance, start, end):
    t = min(1.0, max(0.0, (distance - start) / (end - start)))
    return 1.0 - t * t * (3.0 - 2.0 * t)


def reference_albedo(vector):
    amount = vector["strength"] * vector["fade"]
    base = vector["baseLinear"]
    detail = [srgb_to_linear(value) for value in vector["detailSrgb"]]
    if vector["blendMode"] == "MULTIPLY":
        return [old * (1.0 - amount + amount * new) for old, new in zip(base, detail)]
    return [(1.0 - amount) * old + amount * new for old, new in zip(base, detail)]


def reference_roughness(vector):
    amount = vector["strength"] * vector["fade"]
    base = vector["base"]
    detail = vector["detailSample"][0]
    if vector["blendMode"] == "MULTIPLY":
        return base * (1.0 - amount + amount * detail)
    return (1.0 - amount) * base + amount * detail


def normalize(vector):
    length = math.sqrt(sum(value * value for value in vector))
    return [value / length for value in vector]


def reference_normal(vector):
    amount = vector["strength"] * vector["fade"]
    x = 2.0 * vector["detailSample"][0] - 1.0
    y = 2.0 * vector["detailSample"][1] - 1.0
    radius = math.hypot(x, y)
    if radius > 1.0:
        x /= radius
        y /= radius
    x *= amount
    y *= amount
    z = math.sqrt(max(0.0, 1.0 - x * x - y * y))
    detail = [x, y, z]
    base = normalize(vector["baseTangent"])
    tangent = [base[0], base[1], base[2] + 1.0]
    reoriented = [-detail[0], -detail[1], detail[2]]
    dot = sum(a * b for a, b in zip(tangent, reoriented))
    result = [
        tangent[index] * dot - reoriented[index] * tangent[2]
        for index in range(3)
    ]
    return normalize(result)


def assert_vector(test_case, actual, expected, tolerance):
    test_case.assertEqual(len(actual), len(expected))
    for actual_value, expected_value in zip(actual, expected):
        test_case.assertAlmostEqual(actual_value, expected_value, delta=tolerance)


class TerrainDetailMapReferenceTests(unittest.TestCase):
    def test_smooth_fade_matches_independent_vectors(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["fadeVectors"]:
            with self.subTest(vector=vector):
                expected = reference_fade(
                    vector["distance"], vector["startDistance"], vector["endDistance"]
                )
                self.assertAlmostEqual(expected, vector["expected"], delta=tolerance)
                self.assertAlmostEqual(
                    terrain_detail_fade(
                        vector["distance"], vector["startDistance"], vector["endDistance"]
                    ),
                    vector["expected"],
                    delta=tolerance,
                )

    def test_albedo_blends_match_linear_color_vectors(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["albedoVectors"]:
            with self.subTest(mode=vector["blendMode"]):
                expected = reference_albedo(vector)
                assert_vector(self, expected, vector["expected"], tolerance)
                assert_vector(
                    self,
                    terrain_detail_albedo(
                        vector["baseLinear"], vector["detailSrgb"], vector["strength"],
                        vector["fade"], vector["blendMode"],
                    ),
                    vector["expected"],
                    tolerance,
                )

    def test_roughness_blends_match_linear_scalar_vectors(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["roughnessVectors"]:
            with self.subTest(mode=vector["blendMode"]):
                self.assertAlmostEqual(
                    reference_roughness(vector), vector["expected"], delta=tolerance
                )
                self.assertAlmostEqual(
                    terrain_detail_roughness(
                        vector["base"], vector["detailSample"], vector["strength"],
                        vector["fade"], vector["blendMode"],
                    ),
                    vector["expected"],
                    delta=tolerance,
                )

    def test_bc5_detail_normals_match_rnm_vectors(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["normalVectors"]:
            with self.subTest(base=vector["baseTangent"]):
                assert_vector(self, reference_normal(vector), vector["expected"], tolerance)
                assert_vector(
                    self,
                    terrain_detail_normal(
                        vector["baseTangent"], vector["detailSample"],
                        vector["strength"], vector["fade"],
                    ),
                    vector["expected"],
                    tolerance,
                )

    def test_missing_maps_and_zero_strength_are_neutral(self):
        vector = VECTORS["neutralVectors"][0]
        self.assertEqual(terrain_detail_albedo(vector["baseAlbedo"], None), tuple(vector["baseAlbedo"]))
        self.assertEqual(terrain_detail_roughness(vector["baseRoughness"], None), vector["baseRoughness"])
        assert_vector(
            self, terrain_detail_normal(vector["baseNormal"], None),
            vector["baseNormal"], VECTORS["tolerance"],
        )
        self.assertEqual(
            terrain_detail_albedo(vector["baseAlbedo"], (1.0, 0.0, 0.0), strength=0.0),
            tuple(vector["baseAlbedo"]),
        )
        self.assertEqual(
            terrain_detail_roughness(vector["baseRoughness"], (0.0,), strength=0.0),
            vector["baseRoughness"],
        )
        assert_vector(
            self,
            terrain_detail_normal(vector["baseNormal"], (1.0, 1.0), strength=0.0),
            vector["baseNormal"],
            VECTORS["tolerance"],
        )

    def test_invalid_fades_and_blend_modes_are_rejected(self):
        with self.assertRaises(ValueError):
            terrain_detail_fade(1.0, 2.0)
        with self.assertRaises(ValueError):
            terrain_detail_fade(1.0, 5.0, 5.0)
        with self.assertRaises(ValueError):
            terrain_detail_fade(1.0, 0.0, 1e9 + 1.0)
        with self.assertRaises(ValueError):
            terrain_detail_albedo((0.2, 0.3, 0.4), (0.5, 0.5, 0.5), blend_mode="SCREEN")
        with self.assertRaises(ValueError):
            terrain_detail_roughness(0.5, (0.5,), blend_mode="SCREEN")


if __name__ == "__main__":
    unittest.main()
