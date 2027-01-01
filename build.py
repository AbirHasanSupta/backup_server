"""
build.py — Phone Backup Server | PyInstaller Build
Run with:  python build.py
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path



# ── Paths ──────────────────────────────────────────────────────────────────────
ROOT  = Path(__file__).resolve().parent
VENV  = ROOT / ".venv"
DIST  = ROOT / "dist"
BUILD = ROOT / "build"
OUT   = ROOT / "Phone Backup Server.exe"

SEP = "=" * 53


def banner(msg: str) -> None:
    print(f"\n{SEP}\n  {msg}\n{SEP}\n")


def step(n: int, total: int, msg: str) -> None:
    print(f"[{n}/{total}] {msg}")


def run(*args: str, check: bool = True) -> int:
    """Run a subprocess command, streaming output live."""
    result = subprocess.run(args, check=False)
    if check and result.returncode != 0:
        print(f"\n[ERROR] Command failed with exit code {result.returncode}:")
        print("  " + " ".join(args))
        sys.exit(result.returncode)
    return result.returncode


def resolve_python() -> str:
    """Return the Python executable inside .venv, falling back to system Python."""
    candidates = [
        VENV / "Scripts" / "python.exe",   # Windows
        VENV / "bin" / "python",           # Linux/macOS
    ]
    for c in candidates:
        if c.exists():
            return str(c)
    print("[WARN] No .venv found — using system Python")
    return sys.executable


def main() -> None:
    banner("Phone Backup Server | PyInstaller Build")

    # ── 1. Resolve Python interpreter ────────────────────────────────────────
    step(1, 5, "Resolving Python interpreter...")
    python = resolve_python()
    print(f"      Using: {python}")

    # Frozen executables cannot inspect the source checkout at runtime, so
    # embed a file generated from the current Git tag before packaging.
    run(python, str(ROOT / "scripts" / "sync_version.py"))

    # ── 2. Ensure PyInstaller is installed ───────────────────────────────────
    step(2, 5, "Checking PyInstaller...")
    rc = run(python, "-m", "PyInstaller", "--version", check=False)
    if rc != 0:
        print("      Installing PyInstaller...")
        run(python, "-m", "pip", "install", "pyinstaller", "--quiet")

    # ── 3. Clean previous build artefacts ────────────────────────────────────
    step(3, 5, "Cleaning previous build...")
    def _force_remove(action, path_str, exc):
        import stat
        try:
            os.chmod(path_str, stat.S_IWRITE)
            os.unlink(path_str)
        except Exception:
            pass

    for path in (DIST, BUILD):
        if path.exists():
            shutil.rmtree(path, onerror=_force_remove)
            print(f"      Cleaned: {path}")
    if OUT.exists():
        try:
            OUT.unlink()
            print(f"      Removed: {OUT}")
        except Exception:
            pass


    # ── 4. Run PyInstaller ───────────────────────────────────────────────────
    step(4, 5, "Building executable (this may take 2-3 minutes)...")
    print()

    # Helper to format --add-data with OS-correct separator
    sep = ";" if sys.platform == "win32" else ":"

    hidden_imports = [
        "uvicorn",
        "uvicorn.logging",
        "uvicorn.loops",
        "uvicorn.loops.auto",
        "uvicorn.protocols",
        "uvicorn.protocols.http",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan",
        "uvicorn.lifespan.on",
        "uvicorn.lifespan.off",
        "uvicorn.middleware.proxy_headers",
        "websockets",
        "fastapi",
        "multipart",
        "anyio",
        "anyio._backends._asyncio",
        "starlette",
        "starlette.routing",
        "starlette.middleware",
        "starlette.responses",
        "starlette.requests",
        "starlette.websockets",
        "tkinterdnd2",
        "pystray",
        "pystray._win32",
        "PIL",
        "PIL.Image",
        "pillow_heif",
        "qrcode",
        "qrcode.image.svg",
        "tzdata",
        "zoneinfo",
        "config",
        "database",
        "state",
        "upload",
        "server",
        "memories",
        "rewind",
        "thumbnail",
        "video_preview",
        "ffmpeg_utils",
        "trips",
        "network_info",
        "version",
        "api",
        "api.deps",
        "api.v1",
        "api.v1.health",
        "api.v1.status",
        "api.v1.auth",
        "api.v1.sync",
        "api.v1.files",
        "api.v1.feed",
        "api.v1.reels",
        "api.v1.memories",
        "api.v1.trips",
        "api.v1.cleanup",
        "api.v1.web_login",
        "api.v1.websockets",
        "api.v1.admin",
        "core",
        "core.config",
        "core.security",
        "core.locks",
        "core.exceptions",
        "core.google_drive",
        "core.path_utils",
        "core.shared_folders",
        "core.timeutil",
        "repositories",
        "repositories.base",
        "repositories.device_repo",
        "repositories.file_repo",
        "repositories.media_repo",
        "repositories.social_repo",
        "repositories.reels_repo",
        "repositories.trips_repo",
        "repositories.web_login_repo",
        "routers",
        "routers.websocket_hub",
        "services",
        "services.sync_service",
        "services.feed_service",
        "services.library_service",
        "services.reels_service",
        "services.media_service",
        "services.media_trim_service",
        "services.preview_service",
        "services.thumbnail_service",
        "services.trips_service",
        "services.ws_service",
        "services.lock_service",
        "services.redis_service",
        "services.places_trips_cache",
        "storage",
        "storage.base",
        "storage.local",
        "storage.s3",
        "storage.manager",
        "tasks",
        "tasks.video_tasks",
        "tasks.rewind_tasks",
        "tasks.indexing_tasks",
    ]

    add_data_files = [
        "config.py",
        "database.py",
        "state.py",
        "upload.py",
        "server.py",
        "memories.py",
        "rewind.py",
        "thumbnail.py",
        "video_preview.py",
        "ffmpeg_utils.py",
        "trips.py",
        "network_info.py",
        "version.py",
    ]

    add_data_directories = ["web_admin", "web_app"]


    cmd = [
        python, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--windowed",
        "--name", "Phone Backup Server",
        "--icon", str(ROOT / "assets" / "icon.ico"),
        "--add-data", f"{ROOT / 'VERSION'}{sep}.",
        "--add-data", f"{ROOT / 'assets'}{sep}assets",
        "--collect-all", "customtkinter",
        "--collect-all", "tkinterdnd2",
        "--collect-all", "tzdata",
        "--collect-all", "pillow_heif",
        "--collect-all", "api",
        "--collect-all", "core",
        "--collect-all", "repositories",
        "--collect-all", "routers",
        "--collect-all", "services",
        "--collect-all", "storage",
        "--collect-all", "tasks",
    ]

    for imp in hidden_imports:
        cmd += ["--hidden-import", imp]

    for src in add_data_files:
        cmd += ["--add-data", f"{ROOT / src}{sep}."]

    # The static admin and account web applications are mounted relative to
    # server.py at runtime, so include them in the one-file executable.
    for src in add_data_directories:
        cmd += ["--add-data", f"{ROOT / src}{sep}{src}"]

    # Large-video previews need ffmpeg.  ffprobe lets the server detect directly
    # playable H.264/AAC sources and skip cache creation altogether; only
    # incompatible videos use the compatibility transcode.
    # Include both when available so the desktop app does not rely on PATH.
    ffmpeg_path = shutil.which("ffmpeg")
    if ffmpeg_path:
        cmd += ["--add-binary", f"{ffmpeg_path}{sep}."]
        ffprobe_path = shutil.which("ffprobe")
        if ffprobe_path:
            cmd += ["--add-binary", f"{ffprobe_path}{sep}."]
        else:
            print("[WARN] ffprobe was not found; previews will use the compatible encode path.")
    else:
        print("[WARN] ffmpeg was not found; large-video previews will use the original file.")

    cmd.append(str(ROOT / "desktop_app.py"))

    run(*cmd)

    # ── 5. Copy EXE to project root ──────────────────────────────────────────
    step(5, 5, "Copying output to project root...")
    built_exe = DIST / "Phone Backup Server.exe"
    if not built_exe.exists():
        print(f"[ERROR] Expected output not found at: {built_exe}")
        sys.exit(1)

    shutil.copy2(built_exe, OUT)
    size_bytes = OUT.stat().st_size
    size_mb    = size_bytes / (1024 * 1024)

    print(f"\n{SEP}")
    print("  BUILD SUCCESSFUL!")
    print(f"  Output: {OUT}")
    print(f"{SEP}")
    print(f"\n  File size: {size_bytes:,} bytes  (~{size_mb:.1f} MB)")
    print("\n  Done. You can now distribute \"Phone Backup Server.exe\"")
    print("  Users do NOT need Python installed.\n")


if __name__ == "__main__":
    main()
