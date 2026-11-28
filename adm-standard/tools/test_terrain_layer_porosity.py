#!/usr/bin/env python3
"""Verify descriptive porosity conformance vectors."""

import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" /
     "terrain_layer_porosity_v1.json").read_text(encoding="utf-8")
)


class TerrainLayerPorosityTests(unittest.TestCase):
    def test_vectors_preserve_surface_order_and_values(self):
        self.assertEqual(VECTORS["extension"], "ADM_terrain_layer_porosity_v1")
        self.assertEqual(VECTORS["version"], "1.0.0")
        for case in VECTORS["cases"]:
            with self.subTest(case=case["name"]):
                self.assertEqual(len(case["surfaceIds"]), len(case["porosities"]))
                self.assertEqual(case["porosities"], case["expected"])
                self.assertEqual(len(set(case["surfaceIds"])), len(case["surfaceIds"]))
                self.assertTrue(all(0.0 <= value <= 1.0 for value in case["porosities"]))

    def test_invalid_ranges_are_not_conformance_values(self):
        for value in (-0.01, 1.01, float("nan"), float("inf")):
            with self.subTest(value=value):
                self.assertFalse(0.0 <= value <= 1.0)


if __name__ == "__main__":
    unittest.main()
