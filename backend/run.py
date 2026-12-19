"""Run the ArcWatcher API + built frontend.

Usage:
    .venv\\Scripts\\python.exe backend\\run.py [--port 8000]
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import uvicorn  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default=os.environ.get("ARCWATCHER_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("ARCWATCHER_PORT", "8000")))
    parser.add_argument("--reload", action="store_true")
    args = parser.parse_args()
    if args.reload:
        uvicorn.run("arcwatcher.main:app", host=args.host, port=args.port, reload=True, app_dir=str(HERE))
    else:
        uvicorn.run("arcwatcher.main:app", host=args.host, port=args.port, app_dir=str(HERE), log_level="info")


if __name__ == "__main__":
    main()
