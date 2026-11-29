#!/usr/bin/env python3
"""Verify bounded parallax self-shadow vectors."""

import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from adm_blender.core.material_math import (  # noqa: E402
    parallax_self_shadow,
    proposed_layered_shadow_visibility,
)

VECTORS = json.loads(
    (ROOT / "adm-standard" / "fixtures" / "expectations" /
     "parallax_self_shadow_v1.json").read_text(encoding="utf-8")
)
PROPOSAL_VECTORS = json.loads(
    (ROOT / "adm-standard" / "proposals" / "fixtures" /
     "layered_self_shadow_vectors.json").read_text(encoding="utf-8")
)


def height_sampler(field):
    if field is None:
        return None
    if field["kind"] == "constant":
        return lambda _uv: field["value"]
    if field["kind"] == "ridge":
        return lambda uv: field["height"] if uv[0] >= field["startU"] else field["base"]
    raise ValueError(f"unknown height-field vector kind: {field['kind']}")


class ParallaxSelfShadowTests(unittest.TestCase):
    def test_proposed_blended_visibility_vectors(self):
        for vector in PROPOSAL_VECTORS["vectors"]:
            with self.subTest(vector=vector["name"]):
                actual = proposed_layered_shadow_visibility(
                    vector["weights"], vector["visibilities"])
                self.assertAlmostEqual(actual, vector["expectedVisibility"],
                                       delta=PROPOSAL_VECTORS["visibilityTolerance"])

    def test_proposed_visibility_rejects_invalid_weights(self):
        for weights, visibilities in (
            ([], []), ([0.5], [1, 1]), ([0.2, 0.3], [1, 1]),
            ([float("nan"), 1], [1, 1]), ([1], [float("inf")]),
            ([True], [1]),
        ):
            with self.subTest(weights=weights, visibilities=visibilities):
                with self.assertRaises(ValueError):
                    proposed_layered_shadow_visibility(weights, visibilities)

    def test_reference_vectors(self):
        self.assertEqual(VECTORS["extension"], "ADM_parallax_self_shadow_v1")
        self.assertEqual(VECTORS["version"], "1.0.0")
        for vector in VECTORS["vectors"]:
            with self.subTest(vector=vector["name"]):
                result = parallax_self_shadow(
                    vector["uv"],
                    vector["viewTangent"],
                    vector["lightTangent"],
                    height_sampler(vector["heightField"]),
                    scale=vector["scale"],
                    strength=vector["strength"],
                    bias=vector["bias"],
                    min_steps=vector["minSteps"],
                    max_steps=vector["maxSteps"],
                    pom_min_steps=vector["pomMinSteps"],
                    pom_max_steps=vector["pomMaxSteps"],
                    minimum_light_z=vector["minimumLightZ"],
                    enabled=vector["enabled"],
                )
                self.assertEqual(
                    result,
                    (
                        vector["expectedVisibility"],
                        vector["expectedViewSteps"],
                        vector["expectedLightSteps"],
                    ),
                )
                self.assertLessEqual(result[1], vector["pomMaxSteps"])
                self.assertLessEqual(result[2], vector["maxSteps"])


if __name__ == "__main__":
    unittest.main()
