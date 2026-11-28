#!/usr/bin/env python3
"""Verify independent golden vectors for terrain anti-tiling reference math."""

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    terrain_anti_tiling_blend,
    terrain_anti_tiling_normal,
    terrain_anti_tiling_taps,
    terrain_anti_tiling_transform_derivatives,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" / "terrain_anti_tiling_v1.json")
    .read_text(encoding="utf-8")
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


def _transform(cell_x, cell_y, seed):
    value = _hash(cell_x, cell_y, seed)
    rotation, mirror = value & 3, (value >> 2) & 1
    rotations = (
        ((1.0, 0.0), (0.0, 1.0)),
        ((0.0, -1.0), (1.0, 0.0)),
        ((-1.0, 0.0), (0.0, -1.0)),
        ((0.0, 1.0), (-1.0, 0.0)),
    )
    matrix = rotations[rotation]
    return matrix if not mirror else (
        (-matrix[0][0], matrix[0][1]),
        (-matrix[1][0], matrix[1][1]),
    )


def reference_taps(uv, seed, cell_size):
    x, y = (value / cell_size for value in uv)
    base_x, base_y = math.floor(x), math.floor(y)
    fx, fy = x - base_x, y - base_y
    sx, sy = fx * fx * (3.0 - 2.0 * fx), fy * fy * (3.0 - 2.0 * fy)
    cells = (
        (base_x, base_y, (1.0 - sx) * (1.0 - sy)),
        (base_x + 1, base_y, sx * (1.0 - sy)),
        (base_x, base_y + 1, (1.0 - sx) * sy),
        (base_x + 1, base_y + 1, sx * sy),
    )
    result = []
    for cell_x, cell_y, weight in cells:
        matrix = _transform(cell_x, cell_y, seed)
        value = _hash(
            cell_x ^ 0xA511E9B3,
            cell_y ^ 0x63D83595,
            (seed ^ 0x9E3779B9) & 0xFFFFFFFF,
        )
        ox, oy = (value & 0xFFFF) / 65536.0, ((value >> 16) & 0xFFFF) / 65536.0
        lx, ly = x - cell_x, y - cell_y
        sample_uv = (
            matrix[0][0] * lx + matrix[0][1] * ly + ox,
            matrix[1][0] * lx + matrix[1][1] * ly + oy,
        )
        result.append((sample_uv, weight, matrix))
    return result


def _assert_nested_almost_equal(test, actual, expected):
    if isinstance(expected, (list, tuple)):
        test.assertEqual(len(actual), len(expected))
        for value, reference in zip(actual, expected):
            _assert_nested_almost_equal(test, value, reference)
    else:
        test.assertTrue(math.isfinite(actual))
        test.assertAlmostEqual(actual, expected, places=12)


class TerrainAntiTilingVectors(unittest.TestCase):
    def test_hash_transforms_and_sample_weights_match_independent_vectors(self):
        self.assertEqual(VECTORS["reference"], "terrain-anti-tiling-reference-v1")
        vector = VECTORS["taps"]
        expected = vector["expected"]
        actual = terrain_anti_tiling_taps(vector["uv"], vector["seed"], vector["cellSize"])
        reference = reference_taps(vector["uv"], vector["seed"], vector["cellSize"])
        for tap, independent, golden in zip(actual, reference, expected):
            with self.subTest(golden=golden):
                _assert_nested_almost_equal(self, tap.uv, independent[0])
                _assert_nested_almost_equal(self, tap.weight, independent[1])
                _assert_nested_almost_equal(self, tap.transform, independent[2])
                _assert_nested_almost_equal(self, tap.uv, golden["uv"])
                _assert_nested_almost_equal(self, tap.weight, golden["weight"])
                _assert_nested_almost_equal(self, tap.transform, golden["transform"])
        self.assertAlmostEqual(sum(tap.weight for tap in actual), 1.0)
        self.assertEqual(actual, terrain_anti_tiling_taps(vector["uv"], vector["seed"], vector["cellSize"]))
        self.assertNotEqual(actual, terrain_anti_tiling_taps(vector["uv"], vector["seed"] + 1))

    def test_blended_periodic_texture_is_continuous_across_cell_boundaries(self):
        def render(x, y):
            taps = terrain_anti_tiling_taps((x, y), seed=29)
            samples = [
                (math.sin(2.0 * math.pi * tap.uv[0]) * math.cos(2.0 * math.pi * tap.uv[1]),)
                for tap in taps
            ]
            return terrain_anti_tiling_blend(samples, [tap.weight for tap in taps])[0]

        epsilon = 1e-7
        for coordinate in (-1.0, 0.0, 1.0, 2.0):
            self.assertLess(abs(render(coordinate - epsilon, 0.37)
                                - render(coordinate + epsilon, 0.37)), 1e-5)
            self.assertLess(abs(render(0.37, coordinate - epsilon)
                                - render(0.37, coordinate + epsilon)), 1e-5)

    def test_per_tap_derivatives_normals_and_blending_match_golden_vectors(self):
        derivative = VECTORS["derivatives"]
        actual_derivatives = terrain_anti_tiling_transform_derivatives(
            derivative["duvdx"], derivative["duvdy"],
            derivative["transform"], derivative["cellSize"],
        )
        _assert_nested_almost_equal(self, actual_derivatives, derivative["expected"])

        normal = VECTORS["normal"]
        actual_normal = terrain_anti_tiling_normal(normal["sample"], normal["transform"])
        _assert_nested_almost_equal(self, actual_normal, normal["expected"])
        mirrored = VECTORS["mirrorNormal"]
        actual_mirrored = terrain_anti_tiling_normal(mirrored["sample"], mirrored["transform"])
        _assert_nested_almost_equal(self, actual_mirrored, mirrored["expected"])

        blend = VECTORS["blend"]
        actual_blend = terrain_anti_tiling_blend(blend["samples"], blend["weights"])
        _assert_nested_almost_equal(self, actual_blend, blend["expected"])

    def test_invalid_inputs_are_rejected(self):
        with self.assertRaises(ValueError):
            terrain_anti_tiling_taps((0.0, 0.0), -1)
        with self.assertRaises(ValueError):
            terrain_anti_tiling_taps((float("inf"), 0.0))
        with self.assertRaises(ValueError):
            terrain_anti_tiling_taps((0.0, 0.0), cell_size=0.0)
        with self.assertRaises(ValueError):
            terrain_anti_tiling_taps((0.0, 0.0), cell_size=1e6 + 1.0)
        with self.assertRaises(ValueError):
            terrain_anti_tiling_taps((2**31, 0.0))
        with self.assertRaises(ValueError):
            terrain_anti_tiling_transform_derivatives((1.0, 0.0), (0.0, 1.0), ((1.0, 0.0),))
        with self.assertRaises(ValueError):
            terrain_anti_tiling_transform_derivatives(
                (1.0, 0.0), (0.0, 1.0), ((1.0, 0.0), (0.0, 1.0)), 1e6 + 1.0)
        with self.assertRaises(ValueError):
            terrain_anti_tiling_normal((0.0, 0.0, 1.0), ((1.0, 1.0), (0.0, 1.0)))
        with self.assertRaises(ValueError):
            terrain_anti_tiling_blend(((1.0,),) * 4, (0.25, 0.25, 0.25, 0.3))


if __name__ == "__main__":
    unittest.main()
