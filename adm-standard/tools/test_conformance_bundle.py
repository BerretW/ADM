#!/usr/bin/env python3
"""Regression tests for the portable interoperability evidence exchange."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

from export_conformance_bundle import default_fixtures_dir, discover_bundle, write_bundle_zip
from verify_conformance_report import verify_report


class EvidenceExchangeTest(unittest.TestCase):
    def setUp(self):
        self.base = default_fixtures_dir()
        self.bundle = discover_bundle(self.base)

    def test_zip_contains_schema_and_exact_manifest_payloads(self):
        with tempfile.TemporaryDirectory() as temp:
            a = Path(temp) / "a.zip"
            b = Path(temp) / "b.zip"
            write_bundle_zip(a, self.bundle, self.base)
            write_bundle_zip(b, self.bundle, self.base)
            self.assertEqual(a.read_bytes(), b.read_bytes())
            with zipfile.ZipFile(a) as archive:
                self.assertEqual(json.loads(archive.read("conformance-bundle.json")), self.bundle)
                schema = Path(__file__).with_name("conformance-report.schema.json")
                self.assertEqual(archive.read(schema.name), schema.read_bytes())
                entries = [item for key in ("fixtures", "expectations", "companionManifests")
                           for item in self.bundle[key]]
                for item in entries:
                    data = archive.read("fixtures/" + item["path"])
                    self.assertEqual(len(data), item["sizeBytes"])
                    self.assertEqual(hashlib.sha256(data).hexdigest(), item["sha256"])
                expected_names = {"conformance-bundle.json", schema.name}
                expected_names.update("fixtures/" + item["path"] for item in entries)
                self.assertEqual(set(archive.namelist()), expected_names)

    def example_report(self):
        # Synthetic report for verification logic only; never implementation evidence.
        fixtures = [{**{k: item[k] for k in ("path", "sha256", "expected")},
                     "actual": item["expected"], "passed": True}
                    for item in self.bundle["fixtures"]]
        expectation = self.bundle["expectations"][0]
        return {
            "schemaVersion": "1.0.0", "admVersion": "1.0",
            "generatedAt": "2027-01-01T00:00:00Z",
            "implementation": {"name": "synthetic", "version": "0", "language": "Python", "runtime": "test"},
            "capabilities": ["ADM-CORE-1"], "fixtures": fixtures,
            "expectations": [{"path": expectation["path"], "sha256": expectation["sha256"],
                              "passed": True, "casesPassed": 1, "casesFailed": 0}],
            "summary": {"totalFixtures": len(fixtures), "passedFixtures": len(fixtures),
                        "failedFixtures": 0, "totalExpectations": 1, "passedExpectations": 1,
                        "failedExpectations": 0, "allPassed": True},
        }

    def test_partial_coverage_is_visible_and_strict_mode_rejects_it(self):
        report = self.example_report()
        errors, meta = verify_report(report)
        self.assertEqual(errors, [])
        self.assertEqual(meta["expectationsCount"], 1)
        self.assertEqual(meta["availableExpectationsCount"], len(self.bundle["expectations"]))
        self.assertEqual(len(meta["missingExpectationPaths"]), len(self.bundle["expectations"]) - 1)
        errors, _ = verify_report(report, require_all_expectations=True)
        self.assertTrue(any("Skipped" in error for error in errors))

    def test_zero_cases_and_tampered_fixture_are_rejected(self):
        report = self.example_report()
        report["expectations"][0]["casesPassed"] = 0
        errors, _ = verify_report(report)
        self.assertTrue(any("executed case" in error for error in errors))
        report = self.example_report()
        report["fixtures"][0]["sha256"] = "0" * 64
        errors, _ = verify_report(report)
        self.assertTrue(any("SHA-256 mismatch" in error for error in errors))


if __name__ == "__main__":
    unittest.main()
