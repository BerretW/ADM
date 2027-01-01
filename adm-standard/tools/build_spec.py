#!/usr/bin/env python3
"""Assemble the normative publication from independently editable chapters."""
from __future__ import annotations

import argparse
import re
from pathlib import Path

STANDARD = Path(__file__).resolve().parents[1]
CHAPTERS = STANDARD / 'spec' / 'chapters'
PUBLICATION = STANDARD / 'ADM-1.0-SPEC.md'
MARKER = '<!-- GENERATED from spec/chapters; edit the chapter sources, then run tools/build_spec.py. -->\n\n'


def assemble(chapters: Path = CHAPTERS) -> str:
    files = sorted(chapters.glob('*.md'))
    if not files or not files[0].name.startswith('00-'):
        raise ValueError('Missing specification preamble')
    pieces = []
    for path in files:
        contents = path.read_text(encoding='utf-8')
        # Links to annexes/registries are relative to the source file on GitHub.
        # Rebase them to the published document's directory.
        contents = re.sub(r'\]\(\.\./\.\./((?:\.\./|extensions/|shaders/)[^)]*)\)', r'](\1)', contents)
        pieces.append(contents)
    body = ''.join(pieces)
    numbers = [int(n) for n in re.findall(r'^## (\d+)\. ', body, re.M)]
    if numbers != list(range(1, 32)):
        raise ValueError(f'Chapter numbering is incomplete or out of order: {numbers}')
    return MARKER + body


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Fail if publication differs from chapter sources')
    args = parser.parse_args()
    generated = assemble()
    if args.check:
        if PUBLICATION.read_text(encoding='utf-8') != generated:
            raise SystemExit('Stale publication: run python adm-standard/tools/build_spec.py')
        print('PASS specification publication matches chapter sources')
    else:
        PUBLICATION.write_text(generated, encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
