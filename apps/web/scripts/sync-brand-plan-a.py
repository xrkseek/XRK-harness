"""Compatibility entry → brand/generate.py (Plan A art kit).

Canonical generator lives at repo-root brand/generate.py.
This wrapper keeps older docs/commands working:

  python apps/web/scripts/sync-brand-plan-a.py
  python apps/web/scripts/sync-brand-plan-a.py --pack D:\\path\\to\\pack
"""
from __future__ import annotations

import runpy
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
GEN = REPO / "brand" / "generate.py"

if not GEN.is_file():
    raise SystemExit(f"missing {GEN}")

# Preserve argv so brand/generate.py sees --pack / flags.
sys.argv[0] = str(GEN)
runpy.run_path(str(GEN), run_name="__main__")
