"""Apparatus World Tile: heightmap -> crack-free tiled terrain meshes."""

__version__ = "0.7.17"

# Source checkout / standalone ZIP layout; a normal installation can use the SDK wheel.
from pathlib import Path as _Path
import sys as _sys

_workspace = _Path(__file__).resolve().parents[2]
if (_workspace / 'adm_core' / '__init__.py').is_file() and str(_workspace) not in _sys.path:
    _sys.path.insert(0, str(_workspace))
