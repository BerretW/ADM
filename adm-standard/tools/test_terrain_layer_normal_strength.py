#!/usr/bin/env python3
"""Verify per-layer normal-strength reference math against independent vectors."""

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    terrain_layer_normal_strength,
    terrain_layer_normals,
    terrain_triplanar_normal,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" /
     "terrain_layer_normal_strength_v1.json").read_text(encoding="utf-8")
)


def normalize(vector):
    length = math.sqrt(sum(value * value for value in vector))
    if length <= 1e-12:
        return [0.0, 0.0, 1.0]
    return [value / length for value in vector]


def reference_strength(normal, strength):
    if normal is None:
        return [0.0, 0.0, 1.0]
    source = normalize(normal)
    return normalize([strength * source[0], strength * source[1], source[2]])


def reference_blend(vector):
    weights = vector["weights"]
    total = sum(weights)
    if total == 0.0:
        weights = [1.0] + [0.0] * (len(weights) - 1)
    else:
        weights = [weight / total for weight in weights]
    adjusted = [
        reference_strength(normal, strength)
        for normal, strength in zip(vector["normals"], vector["strengths"])
    ]
    return normalize([
        sum(weight * normal[axis] for weight, normal in zip(weights, adjusted))
        for axis in range(3)
    ])


def reference_triplanar(vector):
    source = vector["geometricNormal"]
    length = math.sqrt(sum(value * value for value in source))
    x, y, z = (value / length for value in source)
    sx, sy, sz = (-1.0 if value < 0.0 else 1.0 for value in (x, y, z))
    frames = (
        ((0.0, 0.0, -sx), (0.0, 1.0, 0.0), (sx, 0.0, 0.0)),
        ((1.0, 0.0, 0.0), (0.0, 0.0, -sy), (0.0, sy, 0.0)),
        ((sz, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, sz)),
    )
    weights = [abs(value) ** vector["blendPower"] for value in (x, y, z)]
    total = sum(weights)
    weights = [value / total for value in weights]
    samples = []
    for tangent, frame in zip(vector["tangentSamples"], frames):
        tangent = reference_strength(tangent, vector["strength"])
        samples.append([
            sum(tangent[axis] * frame[axis][component] for axis in range(3))
            for component in range(3)
        ])
    return normalize([
        sum(weights[axis] * samples[axis][component] for axis in range(3))
        for component in range(3)
    ])


def assert_vector(test_case, actual, expected, tolerance):
    test_case.assertEqual(len(actual), len(expected))
    for actual_value, expected_value in zip(actual, expected):
        test_case.assertAlmostEqual(actual_value, expected_value, delta=tolerance)


class TerrainLayerNormalStrengthTests(unittest.TestCase):
    def test_strength_vectors_match_independent_reference(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["strengthVectors"]:
            with self.subTest(vector=vector):
                expected = reference_strength(vector["normal"], vector["strength"])
                assert_vector(self, expected, vector["expected"], tolerance)
                assert_vector(
                    self,
                    terrain_layer_normal_strength(vector["normal"], vector["strength"]),
                    vector["expected"],
                    tolerance,
                )

    def test_strength_is_applied_before_weighted_layer_blend(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["blendVectors"]:
            with self.subTest(vector=vector):
                assert_vector(self, reference_blend(vector), vector["expected"], tolerance)
                assert_vector(
                    self,
                    terrain_layer_normals(
                        vector["weights"], vector["normals"], vector["strengths"]
                    ),
                    vector["expected"],
                    tolerance,
                )

    def test_strength_is_applied_per_triplanar_projection_before_frame_blending(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["triplanarVectors"]:
            with self.subTest(vector=vector):
                assert_vector(
                    self,
                    reference_triplanar(vector),
                    vector["expected"],
                    tolerance,
                )
                assert_vector(
                    self,
                    terrain_triplanar_normal(
                        vector["tangentSamples"],
                        vector["geometricNormal"],
                        blend_power=vector["blendPower"],
                        normal_strength=vector["strength"],
                    ),
                    vector["expected"],
                    tolerance,
                )

    def test_invalid_normals_and_strengths_are_rejected(self):
        with self.assertRaises(ValueError):
            terrain_layer_normal_strength((0.0, 0.0, 0.0), 0.5)
        with self.assertRaises(ValueError):
            terrain_layer_normal_strength((0.0, 0.0, 1.0), float("nan"))
        with self.assertRaises(ValueError):
            terrain_layer_normal_strength((0.0, 0.0, 1.0), 1.01)
        with self.assertRaises(ValueError):
            terrain_layer_normals((0.5, 0.5), ((0.0, 0.0, 1.0),), (1.0,))


if __name__ == "__main__":
    unittest.main()
