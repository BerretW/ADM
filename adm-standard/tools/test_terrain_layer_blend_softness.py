#!/usr/bin/env python3
"""Verify blend-softness reference math against independent golden vectors."""

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import terrain_layer_blend_softness  # noqa: E402

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" /
     "terrain_layer_blend_softness_v1.json").read_text(encoding="utf-8")
)


def independent_softness(weights, softnesses):
    scale = max(weights)
    if scale == 0.0:
        weights = [1.0] + [0.0] * (len(weights) - 1)
    else:
        scaled = [weight / scale for weight in weights]
        total = sum(scaled)
        weights = [weight / total for weight in scaled]
    if all(value == 0.0 for value in softnesses):
        return weights
    active = [
        math.log(weight) / (1.0 + softness) if weight > 0.0 else -math.inf
        for weight, softness in zip(weights, softnesses)
    ]
    peak = max(active)
    values = [
        math.exp(score - peak) if math.isfinite(score) else 0.0
        for score in active
    ]
    denominator = sum(values)
    return [value / denominator for value in values]


class TerrainLayerBlendSoftnessTests(unittest.TestCase):
    def test_vectors_match_independent_reference(self):
        tolerance = VECTORS["tolerance"]
        for vector in VECTORS["vectors"]:
            with self.subTest(vector=vector["name"]):
                expected = independent_softness(vector["weights"], vector["softnesses"])
                self.assertEqual(len(expected), len(vector["expected"]))
                for actual, golden in zip(expected, vector["expected"]):
                    self.assertAlmostEqual(actual, golden, delta=tolerance)
                result = terrain_layer_blend_softness(
                    vector["weights"], vector["softnesses"])
                for actual, golden in zip(result, vector["expected"]):
                    self.assertAlmostEqual(actual, golden, delta=tolerance)

    def test_permutation_and_numeric_stability(self):
        weights = (0.1, 0.35, 0.55)
        softnesses = (0.0, 0.4, 1.0)
        expected = terrain_layer_blend_softness(weights, softnesses)
        for order in ((2, 0, 1), (1, 2, 0), (0, 1, 2)):
            result = terrain_layer_blend_softness(
                [weights[index] for index in order],
                [softnesses[index] for index in order],
            )
            reordered = [result[order.index(index)] for index in range(3)]
            for actual, golden in zip(reordered, expected):
                self.assertAlmostEqual(actual, golden, delta=1e-14)
        extreme = terrain_layer_blend_softness((1e-300, 1.0), (1.0, 0.0))
        self.assertTrue(all(math.isfinite(value) for value in extreme))
        self.assertAlmostEqual(sum(extreme), 1.0)
        self.assertGreater(extreme[0], 0.0)
        large_weights = (1e308, 1e308)
        large_softness = (0.0, 1.0)
        expected_large = independent_softness(large_weights, large_softness)
        actual_large = terrain_layer_blend_softness(
            large_weights, large_softness)
        for actual, expected_value in zip(actual_large, expected_large):
            self.assertAlmostEqual(actual, expected_value, delta=1e-14)

    def test_zero_weights_one_hot_and_all_zero_fallback(self):
        self.assertEqual(
            terrain_layer_blend_softness((0.0, 1.0, 0.0), (1.0, 0.5, 0.25)),
            [0.0, 1.0, 0.0],
        )
        self.assertEqual(
            terrain_layer_blend_softness((0.0, 0.0, 0.0), (1.0, 0.5, 0.25)),
            [1.0, 0.0, 0.0],
        )
        self.assertEqual(
            terrain_layer_blend_softness((0.0, 0.0, 0.0), (0.0, 0.0, 0.0)),
            [1.0, 0.0, 0.0],
        )

    def test_invalid_inputs_are_rejected(self):
        invalid = (
            ((), ()),
            ((0.5, 0.5), (0.5,)),
            ((0.5, 0.5), (-0.1, 0.5)),
            ((0.5, 0.5), (0.5, float("nan"))),
            ((-0.1, 1.1), (0.5, 0.5)),
        )
        for weights, softnesses in invalid:
            with self.subTest(weights=weights, softnesses=softnesses):
                with self.assertRaises(ValueError):
                    terrain_layer_blend_softness(weights, softnesses)


if __name__ == "__main__":
    unittest.main()
