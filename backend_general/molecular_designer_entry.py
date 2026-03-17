# MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-23 11-12-58
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
molecular_designer_entry.py
===========================

Single-entry executable wrapper for Molecular Designer.

Goals:
- One EXE users double-click (PyInstaller onedir, --noconsole).
- Starts the local HTTP server on a free loopback port.
- Opens Microsoft Edge in `--app=` mode.
- When the Edge window closes, stops the server (and its child processes).

This file also serves as a process multiplexer for packaged runs:
`moldes_api_server.py` spawns helper subprocesses (ACAS sidecar, catalog refresh).
In a frozen app, `sys.executable` is the EXE, not `python.exe`, so subprocesses are
started by launching this EXE with `--mode <name>`.
"""

from __future__ import annotations

import os
import random
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path


def _source_project_root() -> Path:
    here = Path(__file__).resolve().parent
    if here.name in {
        "backend_general",
        "backend_data",
        "frontend_general",
        "frontend_data",
        "frontend_visuals",
        "assets",
    }:
        return here.parent.resolve()
    return here.resolve()


_PROJECT_ROOT = _source_project_root()
for _p in (_PROJECT_ROOT, _PROJECT_ROOT / "backend_general", _PROJECT_ROOT / "backend_data"):
    _s = str(_p.resolve())
    if _s and _s not in sys.path:
        sys.path.insert(0, _s)


def _configure_repo_pycache_prefix() -> None:
    try:
        if getattr(sys, "frozen", False):
            return
    except Exception:
        return
    try:
        prefix = (_PROJECT_ROOT / "__pycache__").resolve()
        os.environ["PYTHONPYCACHEPREFIX"] = str(prefix)
        sys.pycache_prefix = str(prefix)
    except Exception:
        pass


_configure_repo_pycache_prefix()


def _base_dir() -> Path:
    try:
        return Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else _PROJECT_ROOT
    except Exception:
        return _PROJECT_ROOT


def _ensure_logs_dir(base: Path) -> Path:
    d = base / "logs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _log_line(log_path: Path, msg: str) -> None:
    try:
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        ts = ""
    try:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as f:
            f.write(f"{ts} {msg}\n")
    except Exception:
        pass


def _pick_free_port(host: str = "127.0.0.1") -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return int(s.getsockname()[1])


def _http_status(url: str, timeout_s: float = 1.5) -> int:
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:  # nosec - loopback only
            return int(getattr(resp, "status", 0) or 0)
    except Exception:
        return 0


def _wait_for_server(base_url: str, wait_s: float = 60.0) -> bool:
    deadline = time.time() + float(wait_s)
    while time.time() < deadline:
        if _http_status(base_url + "/health") == 200:
            return True
        if _http_status(base_url + "/") == 200:
            return True
        time.sleep(0.5)
    return False


def _edge_exe() -> str:
    env = (os.environ.get("MOLDES_EDGE_EXE") or "").strip()
    if env:
        return env
    cands = [
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "msedge.exe",
    ]
    for c in cands:
        if c.lower().endswith(".exe") and Path(c).exists():
            return c
        if c == "msedge.exe":
            return c
    return "msedge.exe"


def _run_edge_app(url: str, profile_dir: Path) -> int:
    profile_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        _edge_exe(),
        f"--user-data-dir={str(profile_dir)}",
        f"--app={url}",
        "--start-maximized",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-sync",
        "--disable-background-mode",
    ]
    try:
        return int(subprocess.call(cmd))
    except Exception:
        return 1


def _kill_process_tree(pid: int) -> None:
    if pid <= 0:
        return
    if os.name == "nt":
        try:
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
        except Exception:
            pass
    try:
        os.killpg(os.getpgid(pid), signal.SIGTERM)
    except Exception:
        try:
            os.kill(pid, signal.SIGTERM)
        except Exception:
            pass


def _rmtree_with_retries(path: Path, *, attempts: int = 60, initial_sleep_s: float = 0.2) -> bool:
    if not path.exists():
        return True
    sleep_s = float(initial_sleep_s)
    if os.name == "nt":
        for _ in range(max(1, int(attempts))):
            if not path.exists():
                return True
            try:
                subprocess.run(
                    ["cmd", "/c", "rmdir", "/s", "/q", str(path)],
                    check=False,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            except Exception:
                pass
            if not path.exists():
                return True
            time.sleep(sleep_s)
            sleep_s = min(1.0, sleep_s * 1.5)
        return not path.exists()
    shutil.rmtree(path, ignore_errors=True)
    return not path.exists()


def _parse_mode(argv: list[str]) -> tuple[str, list[str]]:
    mode = "launch"
    rest: list[str] = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--mode" and i + 1 < len(argv):
            mode = argv[i + 1]
            i += 2
            continue
        rest.append(a)
        i += 1
    return mode, rest


def _parse_host_port(argv: list[str], *, default_host: str = "127.0.0.1", default_port: int = 8765) -> tuple[str, int]:
    host = default_host
    port = int(default_port)
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--host", "--bind") and i + 1 < len(argv):
            host = str(argv[i + 1]).strip() or host
            i += 2
            continue
        if a.startswith("--host=") or a.startswith("--bind="):
            host = a.split("=", 1)[1].strip() or host
            i += 1
            continue
        if a in ("--port", "-p") and i + 1 < len(argv):
            try:
                port = int(str(argv[i + 1]).strip())
            except Exception:
                pass
            i += 2
            continue
        if a.startswith("--port="):
            try:
                port = int(a.split("=", 1)[1].strip())
            except Exception:
                pass
            i += 1
            continue
        i += 1
    if port < 0 or port > 65535:
        port = int(default_port)
    return host, port


def _run_server(argv: list[str]) -> int:
    host, port = _parse_host_port(argv, default_host="127.0.0.1", default_port=8765)
    import moldes_api_server as srv  # local import to keep startup fast

    srv.run(host=host, port=port)
    return 0


def _run_acas(argv: list[str]) -> int:
    import acas_server as acas

    try:
        default_host = str(os.environ.get("ACAS_HOST", acas.ACAS_HOST)).strip() or "127.0.0.1"
    except Exception:
        default_host = "127.0.0.1"
    try:
        default_port = int(os.environ.get("ACAS_PORT", str(getattr(acas, "ACAS_PORT", 8691))) or "8691")
    except Exception:
        default_port = 8691

    host, port = _parse_host_port(argv, default_host=default_host, default_port=default_port)
    acas.run(host=host, port=port)
    return 0


def _run_get_acas_data(argv: list[str]) -> int:
    import get_acas_data

    return int(get_acas_data.main(argv=argv) or 0)


def _spawn_server_proc(base: Path, host: str, port: int, logs_dir: Path) -> subprocess.Popen:
    stdout_path = logs_dir / "moldes_server_stdout.log"
    stderr_path = logs_dir / "moldes_server_stderr.log"
    stdout_f = stdout_path.open("a", encoding="utf-8", buffering=1)
    stderr_f = stderr_path.open("a", encoding="utf-8", buffering=1)

    if getattr(sys, "frozen", False):
        cmd = [sys.executable, "--mode", "server", "--host", host, "--port", str(port)]
    else:
        cmd = [sys.executable, "-u", str(Path(__file__).resolve()), "--mode", "server", "--host", host, "--port", str(port)]

    kwargs: dict = {}
    if os.name == "nt":
        try:
            kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW  # type: ignore[attr-defined]
        except Exception:
            pass
    else:
        kwargs["start_new_session"] = True

    env = os.environ.copy()
    env.setdefault("MOLDES_HOST", host)
    env.setdefault("MOLDES_PORT", str(port))

    proc = subprocess.Popen(
        cmd,
        cwd=str(base),
        env=env,
        stdout=stdout_f,
        stderr=stderr_f,
        **kwargs,
    )
    try:
        stdout_f.close()
        stderr_f.close()
    except Exception:
        pass
    return proc


def _launch() -> int:
    base = _base_dir()
    os.chdir(str(base))
    logs_dir = _ensure_logs_dir(base)
    launcher_log = logs_dir / "launcher.log"

    host = "127.0.0.1"
    port = _pick_free_port(host)
    url = f"http://{host}:{port}/"
    _log_line(launcher_log, f"Launcher starting | url={url}")

    server_proc: subprocess.Popen | None = None
    edge_profile_dir: Path | None = None
    try:
        server_proc = _spawn_server_proc(base, host, port, logs_dir)
        _log_line(launcher_log, f"Server spawned | pid={getattr(server_proc, 'pid', None)}")

        if not _wait_for_server(f"http://{host}:{port}", wait_s=60.0):
            _log_line(launcher_log, "Server did not become healthy in time")
            return 2

        edge_profile_dir = base / "temp_edge_profile" / f"edge_{port}_{random.randint(1000, 9999)}"
        _log_line(launcher_log, f"Opening Edge app window | profile={edge_profile_dir}")
        _run_edge_app(url, edge_profile_dir)
        _log_line(launcher_log, "Edge closed; stopping services")
        return 0
    finally:
        try:
            if server_proc is not None and server_proc.poll() is None:
                _kill_process_tree(int(server_proc.pid or 0))
        except Exception:
            pass
        try:
            if edge_profile_dir is not None and edge_profile_dir.exists():
                # best-effort cleanup (Edge may keep some files locked briefly)
                ok = _rmtree_with_retries(edge_profile_dir, attempts=80, initial_sleep_s=0.2)
                if not ok:
                    _log_line(launcher_log, f"WARNING: Failed to remove Edge profile dir: {edge_profile_dir}")
        except Exception:
            pass


def main(argv: list[str] | None = None) -> int:
    if argv is None:
        argv = sys.argv[1:]

    base = _base_dir()
    os.chdir(str(base))
    _ensure_logs_dir(base)

    mode, rest = _parse_mode(argv)
    if mode == "server":
        return _run_server(rest)
    if mode == "acas":
        return _run_acas(rest)
    if mode == "get_acas_data":
        return _run_get_acas_data(rest)
    return _launch()


if __name__ == "__main__":
    raise SystemExit(main())
