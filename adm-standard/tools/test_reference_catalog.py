#!/usr/bin/env python3
"""Check that the reference-test catalog names real fixtures, expectations and tests."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / "adm-standard" / "fixtures" / "reference-catalog.json"
EXPECTED_CATEGORIES = {
    "static-model",
    "material-test",
    "humanoid",
    "animation",
    "modular-vehicle",
    "modular-weapon",
    "interactive-surface",
    "terrain",
}


def main():
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    categories = catalog["categories"]
    pins = json.loads((ROOT / "docs/governance/product-revisions.json").read_text(encoding="utf-8"))

    def check_path(relative_path):
        if relative_path.startswith("https://"):
            match = re.fullmatch(r"https://github.com/BerretW/(ADM-Blender|ADM-Studio|ADM-WorldTile)/blob/([0-9a-f]{40})/([^?#]+)", relative_path)
            if not match or pins.get(match[1]) != match[2] or ".." in match[3].split("/"):
                raise ValueError(f"Invalid or unpinned external evidence: {relative_path}")
            return  # Consumer CI verifies actual tests; ADM validates the pinned evidence identity.
        path = (ROOT / relative_path).resolve()
        if ROOT not in path.parents or not path.is_file():
            raise ValueError(f"Missing or out-of-repository reference: {relative_path}")

    ids = [category["id"] for category in categories]
    if set(ids) != EXPECTED_CATEGORIES or len(ids) != len(set(ids)):
        raise ValueError("reference catalog must define each required category exactly once")
    verified_count = catalog["independentImplementationsVerified"]
    if verified_count not in (0, 1) or catalog["interoperabilityClaim"]:
        raise ValueError("catalog must not claim unverified independent interoperability")
    if verified_count == 1:
        for evidence_rel in (
            catalog["independentEvidence"],
            "adm-standard/tools/verify_conformance_report.py",
        ):
            check_path(evidence_rel)
    for category in categories:
        if category["status"] not in {"partial", "planned", "implemented"}:
            raise ValueError(f'{category["id"]}: invalid implementation status')
        for field in ("verifiedChecks", "notTested", "requiredFixtureData", "requiredExpectationFields"):
            if not isinstance(category[field], list) or not category[field]:
                raise ValueError(f'{category["id"]}: missing {field} status')
        for field in ("fixtures", "expectations", "referenceTests"):
            if not isinstance(category[field], list):
                raise ValueError(f'{category["id"]}: invalid {field} list')
            for relative_path in category[field]:
                check_path(relative_path)
        for field in (
            "verifiedChecks",
            "notTested",
            "fixtures",
            "expectations",
            "referenceTests",
            "requiredFixtureData",
            "requiredExpectationFields",
        ):
            entries = category[field]
            if len(entries) != len(set(entries)):
                seen = set()
                duplicates = []
                for entry in entries:
                    if entry in seen and entry not in duplicates:
                        duplicates.append(entry)
                    seen.add(entry)
                raise ValueError(f'{category["id"]}: duplicate {field} entries: {duplicates}')
    print(
        f"PASS reference-test catalog ({len(categories)} categories; "
        f"{verified_count} independent implementation verified; no interoperability claim)"
    )


if __name__ == "__main__":
    main()
