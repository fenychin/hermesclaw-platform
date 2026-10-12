import os
import sys
from pathlib import Path

import pytest

BRIDGE_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SANDBOX = BRIDGE_ROOT.parents[2] / "hermes-agent-sandbox"
SANDBOX_ROOT = Path(os.environ.get("HERMES_AGENT_ROOT", str(DEFAULT_SANDBOX)))

if not SANDBOX_ROOT.is_dir():
    raise RuntimeError(
        f"hermes-agent-sandbox not found at {SANDBOX_ROOT}; set HERMES_AGENT_ROOT"
    )

for _path in (str(SANDBOX_ROOT), str(BRIDGE_ROOT)):
    if _path not in sys.path:
        sys.path.insert(0, _path)


@pytest.fixture
def memory_dir(tmp_path, monkeypatch):
    from tools import memory_tool

    target = tmp_path / "memories"
    monkeypatch.setattr(memory_tool, "get_memory_dir", lambda: target)
    return target


@pytest.fixture
def build_store(memory_dir):
    from tools.memory_tool import load_on_disk_store

    def _build():
        return load_on_disk_store()

    return _build
