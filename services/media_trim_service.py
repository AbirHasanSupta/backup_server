"""services/media_trim_service.py — Safe server-side FFmpeg video trimming."""

from __future__ import annotations

import logging
import math
import os
import subprocess
from typing import Tuple

from ffmpeg_utils import configured_ffmpeg_threads, resolve_ffmpeg_path

logger = logging.getLogger("backup_server.media_trim")

MIN_TRIM_DURATION_SEC = 0.5
TRIM_TIMEOUT_SEC = 120
VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv", ".3gp"}


def validate_trim_range(
    start_sec: float | int | str | None,
    end_sec: float | int | str | None,
    max_duration: float | None = None,
) -> Tuple[float, float]:
    """Validate and normalize `[start_sec, end_sec]` trim bounds.

    Raises ValueError on invalid, negative, NaN, or too-short ranges.
    """
    if start_sec is None or end_sec is None:
        raise ValueError("Both trim start and end times are required.")
    try:
        start = float(start_sec)
        end = float(end_sec)
    except (TypeError, ValueError) as exc:
        raise ValueError("Trim times must be numeric.") from exc

    if not math.isfinite(start) or not math.isfinite(end):
        raise ValueError("Trim times must be finite numbers.")
    if start < 0:
        raise ValueError("Trim start cannot be negative.")
    if end <= start:
        raise ValueError("Trim end must be greater than trim start.")
    if (end - start) < MIN_TRIM_DURATION_SEC:
        raise ValueError(f"Trimmed clip must be at least {MIN_TRIM_DURATION_SEC}s long.")
    if max_duration is not None and math.isfinite(max_duration) and max_duration > 0:
        if start >= max_duration:
            raise ValueError("Trim start exceeds video duration.")
        end = min(end, max_duration)
        if (end - start) < MIN_TRIM_DURATION_SEC:
            raise ValueError(f"Trimmed clip must be at least {MIN_TRIM_DURATION_SEC}s long.")
    return round(start, 3), round(end, 3)


def build_trim_command(
    ffmpeg_bin: str,
    input_path: str,
    output_path: str,
    start_sec: float,
    end_sec: float,
    *,
    stream_copy: bool = False,
) -> list[str]:
    """Build FFmpeg command array for trimming a video file safely."""
    duration = round(end_sec - start_sec, 3)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{start_sec:.3f}",
        "-i",
        input_path,
        "-t",
        f"{duration:.3f}",
    ]
    if stream_copy:
        cmd.extend(["-c", "copy", "-movflags", "+faststart", output_path])
    else:
        threads = str(configured_ffmpeg_threads())
        cmd.extend([
            "-threads",
            threads,
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            output_path,
        ])
    return cmd


def trim_video_file(
    input_path: str,
    output_path: str,
    start_sec: float,
    end_sec: float,
    *,
    timeout: int = TRIM_TIMEOUT_SEC,
) -> str:
    """Trim `input_path` to `[start_sec, end_sec]` and write to `output_path`.

    Uses H.264/AAC re-encoding with `-ss` before `-i` for frame-accurate trims
    and wide mobile playback compatibility. Falls back cleanly with RuntimeError
    if FFmpeg is missing or fails.
    """
    start, end = validate_trim_range(start_sec, end_sec)
    if not os.path.isfile(input_path):
        raise FileNotFoundError(f"Input video not found: {input_path}")

    ffmpeg_bin = resolve_ffmpeg_path()
    if not ffmpeg_bin:
        raise RuntimeError("FFmpeg is not installed on the server; video trimming is unavailable.")

    run_opts: dict = {"capture_output": True, "text": True, "timeout": timeout}
    if os.name == "nt":
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startupinfo.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
        run_opts["startupinfo"] = startupinfo

    cmd = build_trim_command(ffmpeg_bin, input_path, output_path, start, end, stream_copy=False)
    try:
        proc = subprocess.run(cmd, **run_opts)
    except subprocess.TimeoutExpired as exc:
        _safe_remove(output_path)
        raise RuntimeError("Video trimming timed out on the server.") from exc

    if proc.returncode != 0 or not os.path.isfile(output_path) or os.path.getsize(output_path) == 0:
        err_msg = (proc.stderr or "").strip()[:240]
        _safe_remove(output_path)
        logger.warning("FFmpeg trim failed for %s: %s", input_path, err_msg)
        raise RuntimeError(f"Video trimming failed{f': {err_msg}' if err_msg else '.'}")

    return output_path


def _safe_remove(path: str) -> None:
    try:
        if path and os.path.exists(path):
            os.remove(path)
    except OSError:
        pass
