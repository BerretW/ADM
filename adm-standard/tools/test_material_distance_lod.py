#!/usr/bin/env python3
"""Verify material distance-LOD band and transition vectors."""

import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import material_distance_lod_weights  # noqa: E402

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" /
     "material_distance_lod_v1.json").read_text(encoding="utf-8")
)


class MaterialDistanceLodTests(unittest.TestCase):
    def test_reference_vectors(self):
        self.assertEqual(VECTORS["extension"], "ADM_material_distance_lod_v1")
        self.assertEqual(VECTORS["version"], "1.0.0")
        bands = tuple(tuple(band) for band in VECTORS["bands"])
        for vector in VECTORS["vectors"]:
            with self.subTest(vector=vector["name"]):
                result = material_distance_lod_weights(vector["distanceMeters"], bands)
                self.assertEqual(result, tuple(vector["weights"]))
                self.assertAlmostEqual(sum(result), 1.0)
                self.assertTrue(all(weight >= 0.0 for weight in result))


if __name__ == "__main__":
    unittest.main()
