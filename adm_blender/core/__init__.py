"""Development-only adapter for Blender's relative imports.

The extension packager replaces this directory with the canonical adm_core
package. In a source checkout, resolve core modules directly from adm_core.
"""
from pathlib import Path

_source = Path(__file__).resolve().parents[2] / 'adm_core'
if not (_source / 'container.py').is_file():
    raise ImportError('Missing ADM core: build the installable extension from the ADM checkout')
__path__ = [str(_source)]
