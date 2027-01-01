#!/usr/bin/env python3
"""Export a deterministic ADM 1.0 conformance fixture bundle manifest or ZIP archive.

Uses only the Python 3.11+ standard library.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys
from typing import Any
import zipfile

SCHEMA_VERSION = "1.0.0"
ADM_VERSION = "1.0"
FIXTURE_SUFFIXES = (".adm", ".adm_anim")
FIXTURE_GROUPS: tuple[tuple[str, str], ...] = (
    ("valid", "valid"),
    ("profiles", "valid"),
    ("invalid", "invalid"),
    ("semantic_invalid", "semantic_invalid"),
)
DETERMINISTIC_ZIP_DATETIME = (2026, 1, 1, 0, 0, 0)


def default_fixtures_dir() -> Path:
    return Path(__file__).resolve().parent.parent / "fixtures"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _posix_rel(path: Path, base: Path) -> str:
    return path.relative_to(base).as_posix()


def _fixture_kind(path: Path) -> str:
    return "animation" if path.suffix == ".adm_anim" else "model"


def discover_bundle(fixtures_dir: Path | None = None) -> dict[str, Any]:
    """Scan adm-standard/fixtures/ and build a deterministic bundle manifest."""
    base = (fixtures_dir or default_fixtures_dir()).resolve()
    if not base.is_dir():
        raise FileNotFoundError(f"Fixtures directory does not exist: {base}")

    fixtures: list[dict[str, Any]] = []
    companion_manifests: list[dict[str, Any]] = []

    for group, expected in FIXTURE_GROUPS:
        group_dir = base / group
        if not group_dir.is_dir():
            raise FileNotFoundError(f"Required fixture directory missing: {group_dir}")
        for entry in sorted(group_dir.iterdir(), key=lambda p: p.name):
            if not entry.is_file():
                continue
            rel = _posix_rel(entry, base)
            if entry.suffix in FIXTURE_SUFFIXES:
                fixtures.append(
                    {
                        "path": rel,
                        "group": group,
                        "kind": _fixture_kind(entry),
                        "expected": expected,
                        "sizeBytes": entry.stat().st_size,
                        "sha256": sha256_file(entry),
                    }
                )
            elif entry.suffix == ".json" and group in ("valid", "profiles"):
                companion_manifests.append(
                    {
                        "path": rel,
                        "group": group,
                        "sizeBytes": entry.stat().st_size,
                        "sha256": sha256_file(entry),
                    }
                )

    expectations_dir = base / "expectations"
    if not expectations_dir.is_dir():
        raise FileNotFoundError(f"Required expectations directory missing: {expectations_dir}")

    expectations: list[dict[str, Any]] = []
    for entry in sorted(expectations_dir.iterdir(), key=lambda p: p.name):
        if not entry.is_file() or entry.suffix != ".json":
            continue
        expectations.append(
            {
                "path": _posix_rel(entry, base),
                "sizeBytes": entry.stat().st_size,
                "sha256": sha256_file(entry),
            }
        )

    fixtures.sort(key=lambda item: item["path"])
    companion_manifests.sort(key=lambda item: item["path"])
    expectations.sort(key=lambda item: item["path"])

    valid_count = sum(1 for f in fixtures if f["expected"] == "valid")
    invalid_count = sum(1 for f in fixtures if f["expected"] == "invalid")
    semantic_invalid_count = sum(1 for f in fixtures if f["expected"] == "semantic_invalid")

    return {
        "schemaVersion": SCHEMA_VERSION,
        "admVersion": ADM_VERSION,
        "fixtures": fixtures,
        "expectations": expectations,
        "companionManifests": companion_manifests,
        "summary": {
            "totalFixtures": len(fixtures),
            "validFixtures": valid_count,
            "invalidFixtures": invalid_count,
            "semanticInvalidFixtures": semantic_invalid_count,
            "totalExpectations": len(expectations),
            "totalCompanionManifests": len(companion_manifests),
        },
    }


def format_manifest(manifest: dict[str, Any]) -> str:
    return json.dumps(manifest, indent=2) + "\n"


def _write_deterministic_zip_bytes(archive: zipfile.ZipFile, arcname: str, data: bytes) -> None:
    info = zipfile.ZipInfo(filename=arcname, date_time=DETERMINISTIC_ZIP_DATETIME)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o100644 << 16
    archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)


def write_bundle_zip(zip_path: Path, manifest: dict[str, Any], fixtures_dir: Path) -> None:
    base = fixtures_dir.resolve()
    zip_path.parent.mkdir(parents=True, exist_ok=True)

    file_entries: list[str] = sorted(
        {
            *(item["path"] for item in manifest["fixtures"]),
            *(item["path"] for item in manifest["expectations"]),
            *(item["path"] for item in manifest["companionManifests"]),
        }
    )

    with zipfile.ZipFile(zip_path, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        _write_deterministic_zip_bytes(
            archive,
            "conformance-bundle.json",
            format_manifest(manifest).encode("utf-8"),
        )
        # The report schema belongs to the tool, not the fixture directory.
        schema_path = Path(__file__).resolve().with_name("conformance-report.schema.json")
        _write_deterministic_zip_bytes(
            archive, "conformance-report.schema.json", schema_path.read_bytes()
        )
        for rel in file_entries:
            src = base / rel
            _write_deterministic_zip_bytes(archive, f"fixtures/{rel}", src.read_bytes())


def check_bundle(manifest: dict[str, Any], fixtures_dir: Path, compare_out: Path | None) -> list[str]:
    errors: list[str] = []
    base = fixtures_dir.resolve()

    summary = manifest["summary"]
    if summary["validFixtures"] == 0:
        errors.append("No valid fixtures discovered.")
    if summary["invalidFixtures"] == 0:
        errors.append("No invalid fixtures discovered.")
    if summary["semanticInvalidFixtures"] == 0:
        errors.append("No semantic_invalid fixtures discovered.")
    if summary["totalExpectations"] == 0:
        errors.append("No expectation files discovered.")

    for collection_name in ("expectations", "companionManifests"):
        for item in manifest[collection_name]:
            path = base / item["path"]
            try:
                json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                errors.append(f"Invalid JSON in {item['path']}: {exc}")

    if compare_out is not None:
        if not compare_out.is_file():
            errors.append(f"Expected manifest file does not exist: {compare_out}")
        else:
            expected_text = format_manifest(manifest)
            actual_text = compare_out.read_text(encoding="utf-8")
            if actual_text != expected_text:
                errors.append(f"Manifest file is out of date: {compare_out}")

    return errors


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Export a deterministic ADM 1.0 conformance fixture bundle manifest or ZIP."
    )
    parser.add_argument(
        "--fixtures-dir",
        type=Path,
        default=default_fixtures_dir(),
        help="Path to adm-standard/fixtures directory.",
    )
    parser.add_argument(
        "--out",
        type=Path,
        help="Write the deterministic JSON manifest to this path (or compare against it with --check).",
    )
    parser.add_argument(
        "--zip",
        dest="zip_path",
        type=Path,
        help="Write a deterministic ZIP bundle containing the manifest and all fixtures.",
    )
    parser.add_argument(
        "--stdout",
        action="store_true",
        help="Print the deterministic JSON manifest to stdout.",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate discovered fixtures/expectations and (if --out is set) verify the file is up to date.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        manifest = discover_bundle(args.fixtures_dir)
    except Exception as exc:
        print(f"FAIL export_conformance_bundle: {exc}", file=sys.stderr)
        return 1

    if args.check:
        errors = check_bundle(manifest, args.fixtures_dir, args.out)
        if errors:
            print(f"FAIL conformance bundle check ({len(errors)} error(s)):", file=sys.stderr)
            for err in errors:
                print(f"  - {err}", file=sys.stderr)
            return 1
        s = manifest["summary"]
        print(
            f"PASS conformance bundle check: {s['totalFixtures']} fixtures "
            f"({s['validFixtures']} valid, {s['invalidFixtures']} invalid, "
            f"{s['semanticInvalidFixtures']} semantic_invalid), "
            f"{s['totalExpectations']} expectations"
        )
        return 0

    # Default to stdout if no output mode was specified.
    emit_stdout = args.stdout or (args.out is None and args.zip_path is None)

    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(format_manifest(manifest), encoding="utf-8", newline="\n")

    if args.zip_path is not None:
        write_bundle_zip(args.zip_path, manifest, args.fixtures_dir)

    if emit_stdout:
        sys.stdout.write(format_manifest(manifest))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
