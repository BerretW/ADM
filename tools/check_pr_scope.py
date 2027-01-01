#!/usr/bin/env python3
"""Validate declared task scope against changed files (including rename source paths)."""
from __future__ import annotations
import os
import re
import subprocess
import sys

# Prefixes ending in / are directories. Other entries match exact files.
SCOPES = {
    'standard': ('adm-standard/',),
    'core': ('adm_core/', 'tests/core/', 'tests/__init__.py', 'pyproject.toml'),
    'blender': ('adm_blender/', 'build.bat', 'tools/build.ps1', 'tools/stage_blender_extension.py', 'blend/'),
    'studio': ('adm-studio/',),
    'worldtile': ('appartus_world_tile/', 'tools/build_world_tile.py'),
    'integration': ('tools/', 'adm-standard/tools/', 'adm-standard/fixtures/'),
    'governance': ('AGENTS.md', 'CLAUDE.md', 'README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'LICENSE', '.github/', '.ai/', '.agents/', '.claude/', 'docs/', '.gitignore', '.gitattributes', 'skills-lock.json'),
    'samples': ('ADM/', 'BVH/', 'blend/', 'files/'),
}


def allowed(path: str, scopes: set[str]) -> bool:
    return any(path.startswith(prefix) if prefix.endswith('/') else path == prefix
               for scope in scopes for prefix in SCOPES[scope])


def check(body: str, paths: list[str]) -> list[str]:
    if not re.search(r'^Issue:\s*#\d+\s*$', body, re.M | re.I):
        return ['Missing Issue: #123 line']
    match = re.search(r'^Scope:\s*([^\r\n]+)$', body, re.M | re.I)
    if not match:
        return ['Missing Scope: core line']
    scopes = {part.strip() for part in match[1].split(',')}
    if scopes - SCOPES.keys():
        return ['Unknown scope: ' + ', '.join(sorted(scopes - SCOPES.keys()))]
    return ['Out of scope: ' + path for path in paths if not allowed(path, scopes)]


if __name__ == '__main__':
    base, head = sys.argv[1:3]
    if not all(re.fullmatch(r'[0-9a-f]{40}', ref) for ref in (base, head)):
        raise SystemExit('Expected full base and head commit SHAs')
    raw = subprocess.check_output(['git', 'diff', '--name-only', '--no-renames', '-z', base + '...' + head])
    paths = [path for path in raw.decode('utf-8').split('\0') if path]
    errors = check(os.environ.get('PR_BODY', ''), paths)
    if errors:
        print('\n'.join(errors))
        raise SystemExit(1)
    print(f'PASS {len(paths)} changed paths fit declared scopes')
