#!/usr/bin/env python3
"""Verify independent golden vectors for terrain stochastic-sampling math."""

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    terrain_stochastic_blend,
    terrain_stochastic_normal,
    terrain_stochastic_taps,
    terrain_stochastic_transform_derivatives,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations"
     / "terrain_stochastic_sampling_v1.json").read_text(encoding="utf-8")
)


def _hash(cell_x, cell_y, seed):
    mask = 0xFFFFFFFF
    value = ((cell_x & mask) * 0x9E3779B1) & mask
    value ^= ((cell_y & mask) * 0x85EBCA77) & mask
    value ^= seed
    value ^= value >> 16
    value = (value * 0x7FEB352D) & mask
    value ^= value >> 15
    value = (value * 0x846CA68B) & mask
    return value ^ (value >> 16)


def reference_taps(uv, seed, cell_size, offset_strength, blend_sharpness):
    x, y = (value / cell_size for value in uv)
    ix, iy = math.floor(x), math.floor(y)

    def shape(fraction):
        smooth = fraction * fraction * (3.0 - 2.0 * fraction)
        upper = smooth ** blend_sharpness
        lower = (1.0 - smooth) ** blend_sharpness
        return upper / (lower + upper)

    tx, ty = shape(x - ix), shape(y - iy)
    cells = (
        (ix, iy, (1.0 - tx) * (1.0 - ty)),
        (ix + 1, iy, tx * (1.0 - ty)),
        (ix, iy + 1, (1.0 - tx) * ty),
        (ix + 1, iy + 1, tx * ty),
    )
    result = []
    for cell_x, cell_y, weight in cells:
        hashed = _hash(
            cell_x ^ 0xA511E9B3,
            cell_y ^ 0x63D83595,
            (seed ^ 0x9E3779B9) & 0xFFFFFFFF,
        )
        offset = (
            offset_strength * (hashed & 0xFFFF) / 65536.0,
            offset_strength * ((hashed >> 16) & 0xFFFF) / 65536.0,
        )
        result.append(((x - cell_x + offset[0], y - cell_y + offset[1]),
                       weight, (cell_x, cell_y)))
    return result


def assert_nested_equal(test, actual, expected):
    if isinstance(expected, (list, tuple)):
        test.assertEqual(len(actual), len(expected))
        for value, reference in zip(actual, expected):
            assert_nested_equal(test, value, reference)
    else:
        test.assertTrue(math.isfinite(actual))
        test.assertAlmostEqual(actual, expected, places=12)


class TerrainStochasticSamplingVectors(unittest.TestCase):
    def test_hash_offsets_and_blend_weights_match_independent_vectors(self):
        self.assertEqual(VECTORS["reference"], "terrain-stochastic-sampling-reference-v1")
        vector = VECTORS["taps"]
        actual = terrain_stochastic_taps(
            vector["uv"], vector["seed"], vector["cellSize"],
            vector["offsetStrength"], vector["blendSharpness"],
        )
        expected = reference_taps(
            vector["uv"], vector["seed"], vector["cellSize"],
            vector["offsetStrength"], vector["blendSharpness"],
        )
        for tap, reference, golden in zip(actual, expected, vector["expected"]):
            assert_nested_equal(self, tap.uv, reference[0])
            assert_nested_equal(self, tap.weight, reference[1])
            assert_nested_equal(self, tap.cell, reference[2])
            assert_nested_equal(self, tap.uv, golden["uv"])
            assert_nested_equal(self, tap.weight, golden["weight"])
            assert_nested_equal(self, tap.cell, golden["cell"])
        self.assertAlmostEqual(sum(tap.weight for tap in actual), 1.0)
        self.assertEqual(
            actual,
            terrain_stochastic_taps(
                vector["uv"], vector["seed"], vector["cellSize"],
                vector["offsetStrength"], vector["blendSharpness"],
            ),
        )
        self.assertNotEqual(
            actual,
            terrain_stochastic_taps(
                vector["uv"], vector["seed"] + 1, vector["cellSize"],
                vector["offsetStrength"], vector["blendSharpness"],
            ),
        )

    def test_cell_boundary_weights_are_continuous(self):
        epsilon = 1e-7

        def weighted_value(x, y):
            taps = terrain_stochastic_taps((x, y), seed=29)
            samples = [(math.sin(2 * math.pi * tap.uv[0]),) for tap in taps]
            return terrain_stochastic_blend(
                samples, [tap.weight for tap in taps], samples[0], 1.0,
            )[0]

        for coordinate in (-1.0, 0.0, 1.0, 2.0):
            self.assertLess(
                abs(weighted_value(coordinate - epsilon, 0.37)
                    - weighted_value(coordinate + epsilon, 0.37)),
                1e-5,
            )
            self.assertLess(
                abs(weighted_value(0.37, coordinate - epsilon)
                    - weighted_value(0.37, coordinate + epsilon)),
                1e-5,
            )

    def test_derivatives_and_variation_strength_match_vectors(self):
        vector = VECTORS["derivatives"]
        expected = [
            [value / vector["cellSize"] for value in vector["duvdx"]],
            [value / vector["cellSize"] for value in vector["duvdy"]],
        ]
        assert_nested_equal(self, expected, vector["expected"])
        assert_nested_equal(self, terrain_stochastic_transform_derivatives(
            vector["duvdx"], vector["duvdy"], vector["cellSize"]), expected)

        blend = VECTORS["blend"]
        assert_nested_equal(self, terrain_stochastic_blend(
            blend["samples"], blend["weights"], blend["baseSample"],
            blend["variationStrength"]), blend["expected"])
        self.assertEqual(
            terrain_stochastic_blend(blend["samples"], blend["weights"],
                                     blend["baseSample"], 0.0),
            tuple(blend["baseSample"]),
        )
        normal = VECTORS["normal"]
        assert_nested_equal(self, terrain_stochastic_normal(
            normal["samples"], normal["weights"], normal["baseSample"],
            normal["variationStrength"]), normal["expected"])

    def test_invalid_inputs_are_rejected(self):
        for kwargs in (
            {"seed": -1},
            {"seed": 0x100000000},
            {"cell_size": 0.0},
            {"cell_size": 1e6 + 1},
            {"offset_strength": -0.1},
            {"offset_strength": 1.1},
            {"blend_sharpness": 0.9},
            {"blend_sharpness": 8.1},
            {"cell_size": True},
            {"offset_strength": True},
            {"blend_sharpness": True},
        ):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                terrain_stochastic_taps((0.2, 0.3), **kwargs)
        with self.assertRaises(ValueError):
            terrain_stochastic_taps((float("inf"), 0.0))
        with self.assertRaises(ValueError):
            terrain_stochastic_taps((2**31, 0.0))
        with self.assertRaises(ValueError):
            terrain_stochastic_transform_derivatives((1.0, 0.0), (0.0, 1.0), 0.0)
        with self.assertRaises(ValueError):
            terrain_stochastic_transform_derivatives((True, 0.0), (0.0, 1.0))
        with self.assertRaises(ValueError):
            terrain_stochastic_blend(((1.0,),) * 4, (0.25,) * 4, (0.0,), 1.1)
        with self.assertRaises(ValueError):
            terrain_stochastic_taps((True, 0.0))
        with self.assertRaises(ValueError):
            terrain_stochastic_blend(((True,),) * 4, (0.25,) * 4, (0.0,))
        with self.assertRaises(ValueError):
            terrain_stochastic_blend(((1.0,),) * 4, (True, 0.0, 0.0, 0.0), (0.0,))
        with self.assertRaises(ValueError):
            terrain_stochastic_normal(((0.0, 0.0, 1.0),) * 4, (True, 0.0, 0.0, 0.0), (0.0, 0.0, 1.0))


if __name__ == "__main__":
    unittest.main()
