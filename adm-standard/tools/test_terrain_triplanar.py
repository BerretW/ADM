#!/usr/bin/env python3
"""Verify independent golden vectors for terrain triplanar reference math."""

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    terrain_triplanar_color,
    terrain_triplanar_coordinates,
    terrain_triplanar_derivatives,
    terrain_triplanar_frames,
    terrain_triplanar_normal,
    terrain_triplanar_weights,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" / "terrain_triplanar_v1.json")
    .read_text(encoding="utf-8")
)


def normalize(vector):
    length = math.sqrt(sum(value * value for value in vector))
    if length <= 1e-12:
        raise ValueError("zero vector")
    return [value / length for value in vector]


def reference_weights(normal, power):
    length = math.sqrt(sum(value * value for value in normal))
    if length <= 1e-12:
        return [0.0, 1.0, 0.0]
    values = [abs(value / length) ** power for value in normal]
    total = sum(values)
    return [value / total for value in values]


def reference_frames(normal):
    if math.sqrt(sum(value * value for value in normal)) <= 1e-12:
        normal = [0.0, 1.0, 0.0]
    signs = [-1.0 if value < 0.0 else 1.0 for value in normal]
    sx, sy, sz = signs
    return [
        [[0.0, 0.0, -sx], [0.0, 1.0, 0.0], [sx, 0.0, 0.0]],
        [[1.0, 0.0, 0.0], [0.0, 0.0, -sy], [0.0, sy, 0.0]],
        [[sz, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, sz]],
    ]


def reference_coordinates(position, normal, scale, offset):
    return [
        [
            scale * sum(position[index] * frame[axis][index] for index in range(3))
            + offset[axis]
            for axis in range(2)
        ]
        for frame in reference_frames(normal)
    ]


def reference_color(samples, normal, power):
    weights = reference_weights(normal, power)
    return [
        sum(weights[axis] * samples[axis][channel] for axis in range(3))
        for channel in range(len(samples[0]))
    ]


def reference_derivatives(position_dx, position_dy, normal, scale):
    return [
        [
            [
                scale * sum(derivative[index] * frame[axis][index] for index in range(3))
                for axis in range(2)
            ]
            for derivative in (position_dx, position_dy)
        ]
        for frame in reference_frames(normal)
    ]


def reference_normal(samples, normal, power):
    frames = reference_frames(normal)
    weights = reference_weights(normal, power)
    world = [
        normalize([
            sum(samples[index][axis] * frames[index][axis][component] for axis in range(3))
            for component in range(3)
        ])
        for index in range(3)
    ]
    return normalize([
        sum(weights[index] * world[index][component] for index in range(3))
        for component in range(3)
    ])


class TerrainTriplanarVectors(unittest.TestCase):
    def assertVectorAlmostEqual(self, actual, expected):
        self.assertEqual(len(actual), len(expected))
        for value, reference in zip(actual, expected):
            self.assertTrue(math.isfinite(value))
            self.assertAlmostEqual(value, reference, places=12)

    def test_weights_match_independent_vectors_and_scale_invariance(self):
        self.assertEqual(VECTORS["reference"], "terrain-triplanar-reference-v1")
        for vector in VECTORS["weights"]:
            with self.subTest(vector=vector["name"]):
                expected = reference_weights(vector["normal"], vector["power"])
                self.assertVectorAlmostEqual(expected, vector["expected"])
                self.assertVectorAlmostEqual(
                    terrain_triplanar_weights(vector["normal"], vector["power"]),
                    expected,
                )
        self.assertEqual(
            terrain_triplanar_weights((1.0, 2.0, 2.0)),
            terrain_triplanar_weights((10.0, 20.0, 20.0)),
        )

    def test_projection_coordinates_match_independent_vectors(self):
        for vector in VECTORS["coordinates"]:
            with self.subTest(vector=vector["name"]):
                expected = reference_coordinates(
                    vector["position"], vector["normal"], vector["scale"], vector["offset"]
                )
                self.assertVectorAlmostEqual(
                    [value for uv in expected for value in uv],
                    [value for uv in vector["expected"] for value in uv],
                )
                actual = terrain_triplanar_coordinates(
                    vector["position"], vector["normal"], vector["scale"], vector["offset"]
                )
                self.assertVectorAlmostEqual(
                    [value for uv in actual for value in uv],
                    [value for uv in expected for value in uv],
                )
        vector = VECTORS["derivatives"]
        expected = reference_derivatives(
            vector["positionDx"], vector["positionDy"], vector["normal"], vector["scale"]
        )
        self.assertVectorAlmostEqual(
            [value for projection in expected for derivative in projection for value in derivative],
            [value for projection in vector["expected"] for derivative in projection for value in derivative],
        )
        actual = terrain_triplanar_derivatives(
            vector["positionDx"], vector["positionDy"], vector["normal"], vector["scale"]
        )
        self.assertVectorAlmostEqual(
            [value for projection in actual for derivative in projection for value in derivative],
            [value for projection in expected for derivative in projection for value in derivative],
        )

    def test_color_and_signed_normal_frames_match_independent_vectors(self):
        for vector in VECTORS["colors"]:
            with self.subTest(vector=vector["name"]):
                expected = reference_color(vector["samples"], vector["normal"], vector["power"])
                self.assertVectorAlmostEqual(expected, vector["expected"])
                self.assertVectorAlmostEqual(
                    terrain_triplanar_color(vector["samples"], vector["normal"], vector["power"]),
                    expected,
                )
        for vector in VECTORS["normals"]:
            with self.subTest(vector=vector["name"]):
                expected = reference_normal(vector["samples"], vector["normal"], vector["power"])
                self.assertVectorAlmostEqual(expected, vector["expected"])
                self.assertVectorAlmostEqual(
                    terrain_triplanar_normal(vector["samples"], vector["normal"], vector["power"]),
                    expected,
                )
        for frame in terrain_triplanar_frames((-1.0, 2.0, -3.0)):
            tangent, bitangent, normal = frame
            cross = (
                tangent[1] * bitangent[2] - tangent[2] * bitangent[1],
                tangent[2] * bitangent[0] - tangent[0] * bitangent[2],
                tangent[0] * bitangent[1] - tangent[1] * bitangent[0],
            )
            self.assertEqual(cross, normal)
        self.assertEqual(
            terrain_triplanar_normal(((0.0, 0.0, 1.0),) * 3, (0.0, 0.0, 0.0)),
            (0.0, 1.0, 0.0),
        )

    def test_invalid_triplanar_inputs_are_rejected(self):
        with self.assertRaises(ValueError):
            terrain_triplanar_weights((1.0, 0.0, 0.0), 0)
        with self.assertRaises(ValueError):
            terrain_triplanar_coordinates((0.0, 0.0, 0.0), (0.0, 1.0, 0.0), 0.0)
        with self.assertRaises(ValueError):
            terrain_triplanar_coordinates(
                (0.0, 0.0, 0.0), (0.0, 1.0, 0.0), 1e6 + 1.0)
        with self.assertRaises(ValueError):
            terrain_triplanar_color(((1.0,), (0.0,), (0.0, 1.0)), (0.0, 1.0, 0.0))
        with self.assertRaises(ValueError):
            terrain_triplanar_normal(((0.0, 0.0, 1.0),) * 2, (0.0, 1.0, 0.0))
        with self.assertRaises(ValueError):
            terrain_triplanar_derivatives((1.0, 0.0), (0.0, 1.0), (0.0, 1.0, 0.0))


if __name__ == "__main__":
    unittest.main()
