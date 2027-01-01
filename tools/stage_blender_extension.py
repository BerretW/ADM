#!/usr/bin/env python3
"""Prepare installable Blender sources with a snapshot of the canonical SDK."""
import argparse
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]


def stage(destination: Path) -> None:
    if destination.exists():
        raise FileExistsError(destination)
    shutil.copytree(ROOT / 'adm_blender', destination,
                    ignore=shutil.ignore_patterns('core', 'tests', '__pycache__', '*.pyc', '*.zip', '.git'))
    shutil.copytree(ROOT / 'adm_core', destination / 'core',
                    ignore=shutil.ignore_patterns('__pycache__', '*.pyc', 'AGENTS.md'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    stage(parser.parse_args().destination)
