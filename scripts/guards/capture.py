"""Run with python3 scripts/guards/capture.py. Compare stdout between revisions."""

import errno
import json
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "packages/action-log/src/cli.ts"
FIXTURE = Path(__file__).with_name("fixture.js")
# Relative paths are resolved against the private working directory.
PATHS = {
    "HOME": ".", "TMPDIR": ".", "PATH": "bin",
    "CODECAINE_ACTION_LOG": "fixture.sqlite",
    "DISPATCHER_CONFIG": "config.json",
    "DISPATCHER_DOCS_STATE_FILE": "docs.json",
    "DISPATCHER_PROMPT_STATE_FILE": "prompts.json",
    "DISPATCHER_WORK_FOLDER": ".", "DISPATCHER_T3_PROJECT": ".",
    "DISPATCHER_CANVAS_T3_PROJECT": ".", "DISPATCHER_PROMPT_T3_PROJECT": ".",
    "DISPATCHER_PROMPT_WORKSPACE": ".", "DISPATCHER_LOG_PATH": "dispatcher.log",
    "DISPATCHER_T3_BIN": "bin/t3",
}
URLS = {"DISPATCHER_CANVAS_STUDIO_URL", "DISPATCHER_DOCS_URL"}
UNSET = {"AI_AGENT", "T3CODE_THREAD_ID", "DISPATCHER_SURFACES", "DISPATCHER_DOCS_PROJECT",
         "DISPATCHER_T3_PROVIDER", "DISPATCHER_T3_MODEL"}
NOT_ENV = {"GET", "POST", "PUT", "SIGINT", "SIGTERM", "SQLITE_BUSY", "DEFAULT_SKIP_SELECTOR", "QUERY_LIMIT",
           "X"}  # The composer's icon name.


def check_source(repo=ROOT):
    unknown = set()
    for source in [repo / "src", *(repo / "packages").glob("*/src")]:
        for path in source.rglob("*"):
            if path.suffix not in {".ts", ".tsx", ".js", ".jsx"}:
                continue
            if "__tests__" in path.parts or ".test." in path.name:
                continue
            code = path.read_text()
            # Dot reads and quoted names cover env[key], ENV_KEYS and helper calls.
            direct = set(re.findall(r"\benv\s*\??\.\s*([A-Z][A-Z0-9_]*)\b", code))
            direct.update(re.findall(r"""\benv\s*(?:\?\.)?\[\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\]""", code))
            quoted = set(re.findall(r"""["'`]([A-Z][A-Z0-9_]*)["'`]""", code))
            names = direct | (quoted - NOT_ENV)
            unknown.update(names - PATHS.keys() - URLS - UNSET)
    if unknown:
        raise ValueError(f"Unclassified environment names: {', '.join(sorted(unknown))}")


def capture():
    check_source()
    bun = shutil.which("bun")
    if not bun:
        raise RuntimeError("Bun must be installed")
    with tempfile.TemporaryDirectory(prefix="annotations-") as temp, socket.socket() as reserved:
        root = Path(temp).resolve()
        (root / "bin").mkdir()
        t3 = root / "bin/t3"
        t3.write_text("#!/bin/sh\nexit 1\n")
        t3.chmod(0o700)
        # Bind without listening. Nobody can claim this port during the capture.
        reserved.bind(("127.0.0.1", 0))
        address = reserved.getsockname()
        with socket.socket() as probe:
            if probe.connect_ex(address) != errno.ECONNREFUSED:
                raise RuntimeError("Fixture loopback port must refuse connections")
        env = {key: f"http://127.0.0.1:{address[1]}" for key in URLS}
        for key, value in PATHS.items():
            path = (root / value).resolve()
            if not path.is_relative_to(root):
                raise ValueError(f"{key} escapes the temporary directory")
            # Keep the displayed default database name stable in help and errors.
            env[key] = value if key == "CODECAINE_ACTION_LOG" else str(path)

        def run(script, *args):
            return subprocess.run([bun, "--no-env-file", "--no-install", script, *args],
                                  cwd=root, env=env, capture_output=True, timeout=15)

        run(FIXTURE).check_returncode()
        cases = [
            (["query"], 0), (["query", "--json"], 0),
            (["query", "--thread", "bound"], 0), (["query", "--target", "board"], 0),
            (["query", "--run", "early"], 0), (["query", "--since", "2026-01-02"], 0),
            (["query", "--until", "2026-01-02"], 0), (["query", "--limit", "1"], 0),
            (["query", "--thread", "bound", "--target", "page"], 0),
            (["query", "--path", "absent.sqlite"], 1), (["query", "--limit", "0"], 2),
            (["--help"], 0),
        ]
        for args, status in cases:
            result = run(CLI, *args)
            if result.returncode != status:
                raise RuntimeError(f"{args}: exit {result.returncode}, {result.stderr.decode()}")
            print(json.dumps({"args": args, "exit": status, "stdout": result.stdout.decode(),
                              "stderr": result.stderr.decode()}))


if __name__ == "__main__":
    capture()
