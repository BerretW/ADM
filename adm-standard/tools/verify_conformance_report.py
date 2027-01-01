#!/usr/bin/env python3
"""Verify an independent ADM 1.0 conformance report against schema rules and actual fixtures.

Uses only the Python 3.11+ standard library.
"""

from __future__ import annotations

import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import sys
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from export_conformance_bundle import (  # noqa: E402
    ADM_VERSION,
    SCHEMA_VERSION,
    default_fixtures_dir,
    discover_bundle,
)

ISO8601_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$"
)
CAPABILITY_RE = re.compile(r"^ADM-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]+$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

EXPECTED_VALUES = {"valid", "invalid", "semantic_invalid"}
ACTUAL_VALUES = {"valid", "invalid", "semantic_invalid", "error"}

TOP_LEVEL_REQUIRED = {
    "schemaVersion",
    "implementation",
    "admVersion",
    "generatedAt",
    "capabilities",
    "fixtures",
    "expectations",
    "summary",
}
IMPLEMENTATION_REQUIRED = {"name", "version", "language", "runtime"}
IMPLEMENTATION_OPTIONAL = {"commit"}
FIXTURE_REQUIRED = {"path", "sha256", "expected", "actual", "passed"}
FIXTURE_OPTIONAL = {"errorCode", "notes"}
EXPECTATION_REQUIRED = {"path", "sha256", "passed", "casesPassed", "casesFailed"}
EXPECTATION_OPTIONAL = {"notes"}
SUMMARY_REQUIRED = {
    "totalFixtures",
    "passedFixtures",
    "failedFixtures",
    "totalExpectations",
    "passedExpectations",
    "failedExpectations",
    "allPassed",
}


def _is_nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and len(value) > 0


def _is_nonneg_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _check_keys(
    obj: dict[str, Any],
    required: set[str],
    optional: set[str],
    context: str,
    errors: list[str],
) -> None:
    keys = set(obj.keys())
    missing = sorted(required - keys)
    extra = sorted(keys - (required | optional))
    if missing:
        errors.append(f"{context}: missing required field(s): {', '.join(missing)}")
    if extra:
        errors.append(f"{context}: unexpected field(s): {', '.join(extra)}")


def verify_report(
    report: Any,
    fixtures_dir: Path | None = None,
    *,
    require_all_expectations: bool = False,
) -> tuple[list[str], dict[str, Any]]:
    """Validate a parsed conformance report dict against schema rules and actual fixture hashes.

    Returns (errors, metadata_summary).
    """
    errors: list[str] = []
    if not isinstance(report, dict):
        return ["Report root must be a JSON object."], {}

    _check_keys(report, TOP_LEVEL_REQUIRED, set(), "report", errors)

    if report.get("schemaVersion") != SCHEMA_VERSION:
        errors.append(
            f"report.schemaVersion: expected {SCHEMA_VERSION!r}, got {report.get('schemaVersion')!r}"
        )

    if report.get("admVersion") != ADM_VERSION:
        errors.append(
            f"report.admVersion: expected {ADM_VERSION!r}, got {report.get('admVersion')!r}"
        )

    generated_at = report.get("generatedAt")
    if not isinstance(generated_at, str) or not ISO8601_RE.match(generated_at):
        errors.append(
            f"report.generatedAt: must be an ISO-8601 timestamp with timezone, got {generated_at!r}"
        )
    else:
        try:
            datetime.fromisoformat(generated_at.replace("Z", "+00:00"))
        except ValueError as exc:
            errors.append(f"report.generatedAt: invalid ISO-8601 date-time ({exc})")

    impl = report.get("implementation")
    if not isinstance(impl, dict):
        errors.append("report.implementation: must be an object")
        impl = {}
    else:
        _check_keys(impl, IMPLEMENTATION_REQUIRED, IMPLEMENTATION_OPTIONAL, "implementation", errors)
        for field in ("name", "version", "language", "runtime"):
            if field in impl and not _is_nonempty_str(impl[field]):
                errors.append(f"implementation.{field}: must be a non-empty string")
        if "commit" in impl and not _is_nonempty_str(impl["commit"]):
            errors.append("implementation.commit: must be a non-empty string when present")

    capabilities = report.get("capabilities")
    if not isinstance(capabilities, list) or len(capabilities) == 0:
        errors.append("report.capabilities: must be a non-empty array of ADM capability IDs")
    else:
        seen_caps: set[str] = set()
        for idx, cap in enumerate(capabilities):
            if not isinstance(cap, str) or not CAPABILITY_RE.match(cap):
                errors.append(f"capabilities[{idx}]: invalid ADM capability ID {cap!r}")
            elif cap in seen_caps:
                errors.append(f"capabilities[{idx}]: duplicate capability ID {cap!r}")
            else:
                seen_caps.add(cap)

    bundle = discover_bundle(fixtures_dir)
    expected_fixtures = {item["path"]: item for item in bundle["fixtures"]}
    expected_expectations = {item["path"]: item for item in bundle["expectations"]}

    fixtures = report.get("fixtures")
    passed_fixtures = 0
    failed_fixtures = 0
    seen_fixture_paths: set[str] = set()

    if not isinstance(fixtures, list):
        errors.append("report.fixtures: must be an array")
    else:
        for idx, item in enumerate(fixtures):
            ctx = f"fixtures[{idx}]"
            if not isinstance(item, dict):
                errors.append(f"{ctx}: must be an object")
                continue
            _check_keys(item, FIXTURE_REQUIRED, FIXTURE_OPTIONAL, ctx, errors)

            path = item.get("path")
            sha256 = item.get("sha256")
            expected = item.get("expected")
            actual = item.get("actual")
            passed = item.get("passed")

            if not _is_nonempty_str(path):
                errors.append(f"{ctx}.path: must be a non-empty string")
                path = None
            elif "\\" in path or path.startswith("/") or ".." in path.split("/"):
                errors.append(f"{ctx}.path: must be a normalized POSIX relative path ({path!r})")
            elif path in seen_fixture_paths:
                errors.append(f"{ctx}.path: duplicate fixture entry {path!r}")
            else:
                seen_fixture_paths.add(path)

            if not isinstance(sha256, str) or not SHA256_RE.match(sha256):
                errors.append(f"{ctx}.sha256: must be 64 lowercase hex characters")

            if expected not in EXPECTED_VALUES:
                errors.append(f"{ctx}.expected: must be one of {sorted(EXPECTED_VALUES)}, got {expected!r}")

            if actual not in ACTUAL_VALUES:
                errors.append(f"{ctx}.actual: must be one of {sorted(ACTUAL_VALUES)}, got {actual!r}")

            if not isinstance(passed, bool):
                errors.append(f"{ctx}.passed: must be a boolean")
            else:
                if passed:
                    passed_fixtures += 1
                else:
                    failed_fixtures += 1
                    errors.append(f"{ctx} ({path}): fixture failed (expected={expected!r}, actual={actual!r})")
                if expected in EXPECTED_VALUES and actual in ACTUAL_VALUES:
                    if passed != (actual == expected):
                        errors.append(
                            f"{ctx} ({path}): passed={passed} conflicts with expected={expected!r}, actual={actual!r}"
                        )

            if "errorCode" in item and not _is_nonempty_str(item["errorCode"]):
                errors.append(f"{ctx}.errorCode: must be a non-empty string when present")
            if "notes" in item and not isinstance(item["notes"], str):
                errors.append(f"{ctx}.notes: must be a string when present")

            if path is not None:
                truth = expected_fixtures.get(path)
                if truth is None:
                    errors.append(f"{ctx}: unknown fixture path not in adm-standard/fixtures/: {path!r}")
                else:
                    if isinstance(sha256, str) and SHA256_RE.match(sha256) and sha256 != truth["sha256"]:
                        errors.append(
                            f"{ctx} ({path}): SHA-256 mismatch (report={sha256}, actual={truth['sha256']})"
                        )
                    if expected in EXPECTED_VALUES and expected != truth["expected"]:
                        errors.append(
                            f"{ctx} ({path}): expected validity mismatch (report={expected!r}, actual={truth['expected']!r})"
                        )

        missing_fixtures = sorted(set(expected_fixtures.keys()) - seen_fixture_paths)
        if missing_fixtures:
            errors.append(
                f"Skipped {len(missing_fixtures)} required fixture(s): {', '.join(missing_fixtures)}"
            )

    expectations = report.get("expectations")
    passed_expectations = 0
    failed_expectations = 0
    seen_expectation_paths: set[str] = set()

    if not isinstance(expectations, list):
        errors.append("report.expectations: must be an array")
    else:
        for idx, item in enumerate(expectations):
            ctx = f"expectations[{idx}]"
            if not isinstance(item, dict):
                errors.append(f"{ctx}: must be an object")
                continue
            _check_keys(item, EXPECTATION_REQUIRED, EXPECTATION_OPTIONAL, ctx, errors)

            path = item.get("path")
            sha256 = item.get("sha256")
            passed = item.get("passed")
            cases_passed = item.get("casesPassed")
            cases_failed = item.get("casesFailed")

            if not _is_nonempty_str(path):
                errors.append(f"{ctx}.path: must be a non-empty string")
                path = None
            elif "\\" in path or path.startswith("/") or ".." in path.split("/"):
                errors.append(f"{ctx}.path: must be a normalized POSIX relative path ({path!r})")
            elif path in seen_expectation_paths:
                errors.append(f"{ctx}.path: duplicate expectation entry {path!r}")
            else:
                seen_expectation_paths.add(path)

            if not isinstance(sha256, str) or not SHA256_RE.match(sha256):
                errors.append(f"{ctx}.sha256: must be 64 lowercase hex characters")

            if not _is_nonneg_int(cases_passed):
                errors.append(f"{ctx}.casesPassed: must be a non-negative integer")
            if not _is_nonneg_int(cases_failed):
                errors.append(f"{ctx}.casesFailed: must be a non-negative integer")

            if not isinstance(passed, bool):
                errors.append(f"{ctx}.passed: must be a boolean")
            else:
                if passed:
                    passed_expectations += 1
                else:
                    failed_expectations += 1
                    errors.append(f"{ctx} ({path}): expectation failed (casesFailed={cases_failed!r})")
                if passed and _is_nonneg_int(cases_passed) and cases_passed == 0:
                    errors.append(f"{ctx} ({path}): passed=true requires at least one executed case")
                if _is_nonneg_int(cases_failed) and passed and cases_failed > 0:
                    errors.append(f"{ctx} ({path}): passed=true conflicts with casesFailed={cases_failed}")

            if "notes" in item and not isinstance(item["notes"], str):
                errors.append(f"{ctx}.notes: must be a string when present")

            if path is not None:
                truth = expected_expectations.get(path)
                if truth is None:
                    errors.append(f"{ctx}: unknown expectation path not in adm-standard/fixtures/expectations/: {path!r}")
                elif isinstance(sha256, str) and SHA256_RE.match(sha256) and sha256 != truth["sha256"]:
                    errors.append(
                        f"{ctx} ({path}): SHA-256 mismatch (report={sha256}, actual={truth['sha256']})"
                    )

        if require_all_expectations:
            missing_expectations = sorted(set(expected_expectations.keys()) - seen_expectation_paths)
            if missing_expectations:
                errors.append(
                    f"Skipped {len(missing_expectations)} expectation file(s): {', '.join(missing_expectations)}"
                )

    summary = report.get("summary")
    if not isinstance(summary, dict):
        errors.append("report.summary: must be an object")
    else:
        _check_keys(summary, SUMMARY_REQUIRED, set(), "summary", errors)
        for field in (
            "totalFixtures",
            "passedFixtures",
            "failedFixtures",
            "totalExpectations",
            "passedExpectations",
            "failedExpectations",
        ):
            if field in summary and not _is_nonneg_int(summary[field]):
                errors.append(f"summary.{field}: must be a non-negative integer")
        if "allPassed" in summary and not isinstance(summary["allPassed"], bool):
            errors.append("summary.allPassed: must be a boolean")

        if isinstance(fixtures, list) and isinstance(expectations, list):
            expected_summary = {
                "totalFixtures": len(fixtures),
                "passedFixtures": passed_fixtures,
                "failedFixtures": failed_fixtures,
                "totalExpectations": len(expectations),
                "passedExpectations": passed_expectations,
                "failedExpectations": failed_expectations,
                "allPassed": failed_fixtures == 0 and failed_expectations == 0,
            }
            for key, expected_val in expected_summary.items():
                if key in summary and summary[key] != expected_val:
                    errors.append(
                        f"summary.{key}: expected {expected_val!r}, got {summary[key]!r}"
                    )
            if summary.get("allPassed") is not True:
                errors.append("summary.allPassed must be true for a passing conformance report")

    meta = {
        "implementation": impl,
        "capabilitiesCount": len(capabilities) if isinstance(capabilities, list) else 0,
        "fixturesCount": len(fixtures) if isinstance(fixtures, list) else 0,
        "expectationsCount": len(expectations) if isinstance(expectations, list) else 0,
        "availableExpectationsCount": len(expected_expectations),
        "missingExpectationPaths": sorted(set(expected_expectations) - seen_expectation_paths),
    }
    return errors, meta


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Validate an independent ADM 1.0 conformance report against schema rules and actual fixtures."
    )
    parser.add_argument(
        "report",
        type=Path,
        help="Path to the conformance report JSON file.",
    )
    parser.add_argument(
        "--fixtures-dir",
        type=Path,
        default=default_fixtures_dir(),
        help="Path to adm-standard/fixtures directory.",
    )
    parser.add_argument(
        "--require-all-expectations",
        action="store_true",
        help="Also fail if any expectation file in adm-standard/fixtures/expectations/ is omitted.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        raw_text = args.report.read_text(encoding="utf-8")
    except OSError as exc:
        print(f"FAIL conformance report: cannot read {args.report}: {exc}", file=sys.stderr)
        return 1

    try:
        report = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        print(f"FAIL conformance report: invalid JSON in {args.report}: {exc}", file=sys.stderr)
        return 1

    try:
        errors, meta = verify_report(
            report,
            args.fixtures_dir,
            require_all_expectations=args.require_all_expectations,
        )
    except Exception as exc:
        print(f"FAIL conformance report: {exc}", file=sys.stderr)
        return 1

    if errors:
        print(f"FAIL conformance report ({len(errors)} error(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    impl = meta["implementation"]
    print(
        f"PASS conformance report: {impl['name']} {impl['version']} "
        f"({impl['language']}/{impl['runtime']}) - "
        f"{meta['fixturesCount']} fixtures, "
        f"{meta['expectationsCount']}/{meta['availableExpectationsCount']} expectation files, "
        f"{meta['capabilitiesCount']} declared capabilities"
    )
    if meta["missingExpectationPaths"]:
        print("PARTIAL numerical coverage (not full conformance):")
        for path in meta["missingExpectationPaths"]:
            print(f"  not reported: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
