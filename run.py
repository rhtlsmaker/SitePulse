#!/usr/bin/env python3
"""SitePulse launcher for people who prefer Python over .bat.

This adds no functionality of its own: it locates a runnable SitePulse and
hands control to it. Standard library only, and it never spawns PowerShell, so
it stays quiet on locked-down corporate endpoints.

Usage:
    python run.py                # start the dashboard and open the browser
    python run.py ui --port 4200 # pass any site-pulse CLI arguments
    python run.py list --json    # one-shot CLI commands work too
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_ARGS = ["ui", "--open"]


def fail(message: str) -> int:
    print(f"[SitePulse] {message}", file=sys.stderr)
    return 1


def launch(executable: Path, argv: list[str]) -> int:
    if not argv:
        argv = DEFAULT_ARGS
    command = [str(executable), *argv]
    print(f"[SitePulse] {executable.name} 실행: {' '.join(argv)}")
    try:
        return subprocess.call(command, cwd=str(BASE_DIR))
    except KeyboardInterrupt:
        return 0
    except OSError as error:
        return fail(f"실행에 실패했습니다: {error}")


def launch_node_bundle(argv: list[str]) -> int:
    node = shutil.which("node")
    if not node:
        return fail(
            "Node.js 를 찾을 수 없습니다. SitePulse.exe 가 있는 포터블 폴더에서 실행하거나 "
            "Node.js 22.5 이상을 설치하세요."
        )

    cli = BASE_DIR / "dist" / "cli.js"
    if not cli.is_file():
        return fail(
            "dist/cli.js 가 없습니다. 먼저 `npm install` 후 `npm run build:all` 을 실행하세요."
        )

    if not argv:
        argv = DEFAULT_ARGS
    command = [node, str(cli), *argv]
    print(f"[SitePulse] node 실행: {' '.join(argv)}")
    try:
        return subprocess.call(command, cwd=str(BASE_DIR))
    except KeyboardInterrupt:
        return 0
    except OSError as error:
        return fail(f"실행에 실패했습니다: {error}")


def main(argv: list[str]) -> int:
    bundle = BASE_DIR / "SitePulse.exe"
    if bundle.is_file():
        return launch(bundle, argv)

    for candidate in ("app/sitepulse.mjs", "runtime/node.exe"):
        if (BASE_DIR / candidate).is_file():
            runtime = BASE_DIR / "runtime" / "node.exe"
            app = BASE_DIR / "app" / "sitepulse.mjs"
            if runtime.is_file() and app.is_file():
                if not argv:
                    argv = [
                        "ui",
                        "--open",
                        "--static-dir",
                        str(BASE_DIR / "web"),
                        "--db",
                        str(BASE_DIR / "site-pulse.db"),
                        "--monitors-file",
                        str(BASE_DIR / "monitors.json"),
                    ]
                print(f"[SitePulse] 번들 런타임 실행: {' '.join(argv[0:2])}")
                try:
                    return subprocess.call([str(runtime), str(app), *argv], cwd=str(BASE_DIR))
                except KeyboardInterrupt:
                    return 0
                except OSError as error:
                    return fail(f"실행에 실패했습니다: {error}")
            break

    return launch_node_bundle(argv)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
