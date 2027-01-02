"""Static poster-frame thumbnails for video memory cards (single cached JPEG)."""

from __future__ import annotations

import hashlib
import os
import stat as stat_mod
import subprocess
import threading

from config import APP_DATA_DIR
from ffmpeg_utils import resolve_ffmpeg_path
from state import add_log

DEFAULT_THUMBNAIL_CACHE_DIR = os.path.join(APP_DATA_DIR, "thumbnail_cache")

# Separate bounded pools so slow FFmpeg video thumbnail jobs never block fast
# Pillow image micro-thumbnails during a cold timeline scroll burst.
try:
    _max_thumbnail_workers = int(os.environ.get("THUMBNAIL_WORKERS", max(2, min(8, os.cpu_count() or 4))))
except (TypeError, ValueError):
    _max_thumbnail_workers = max(2, min(8, os.cpu_count() or 4))
_max_thumbnail_workers = max(1, min(_max_thumbnail_workers, os.cpu_count() or 4))
_thumbnail_semaphore = threading.Semaphore(_max_thumbnail_workers)

_max_image_workers = max(4, min(12, os.cpu_count() or 4))
_image_semaphore = threading.Semaphore(_max_image_workers)

# In-flight deduplication so concurrent requests for the exact same video share results
_inflight_lock = threading.Lock()
_inflight: dict[str, threading.Event] = {}
_heif_lock = threading.Lock()
_heif_registered = False


def _ensure_heif_opener() -> bool:
    """Register pillow-heif opener once so HEIC/HEIF works without relying on memories import."""
    global _heif_registered
    if _heif_registered:
        return True
    with _heif_lock:
        if _heif_registered:
            return True
        try:
            import pillow_heif

            pillow_heif.register_heif_opener()
            _heif_registered = True
            return True
        except Exception as exc:
            add_log(f"[Thumbnail] pillow-heif registration failed: {exc}")
            return False


_ready_cache_dir: str | None = None


def _cache_dir() -> str:
    global _ready_cache_dir
    target = DEFAULT_THUMBNAIL_CACHE_DIR
    if _ready_cache_dir != target:
        os.makedirs(target, exist_ok=True)
        _ready_cache_dir = target
    return target


def _stable_path_token(source_path: str, st: os.stat_result | None = None) -> str:
    """Identity that survives Windows↔Docker path remaps on the same mount.

    Prefer device+inode when available so `D:\\PhoneBackup\\...` and
    `/backup_storage/...` share one thumbnail cache entry. Fall back to a
    slash-normalized path string when inode is unavailable (e.g. some
    network/FAT mounts report st_ino == 0).
    """
    try:
        info = st if st is not None else os.stat(source_path)
        if getattr(info, "st_ino", 0):
            return f"ino:{info.st_dev}:{info.st_ino}"
    except OSError:
        pass
    return source_path.replace("\\", "/").lower()


def _cache_key(
    source_path: str,
    mtime: float,
    size: int,
    *,
    prefix: str = "",
    st: os.stat_result | None = None,
) -> str:
    raw = f"{prefix}{_stable_path_token(source_path, st=st)}:{mtime}:{size}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _run_options() -> dict:
    opts: dict = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.PIPE,
        "timeout": 20,
    }
    if os.name == "nt":
        opts["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startupinfo.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
        opts["startupinfo"] = startupinfo
    return opts


def _build_video_thumbnail(
    source_path: str,
    *,
    max_width: int = 480,
    qscale: int | None = None,
    prefix: str = "",
) -> str | None:
    try:
        stat = os.stat(source_path)
    except OSError:
        return None
    if not stat_mod.S_ISREG(stat.st_mode):
        return None

    key = _cache_key(source_path, stat.st_mtime, stat.st_size, prefix=prefix, st=stat)
    cache_dir = _cache_dir()
    out_path = os.path.join(cache_dir, f"{key}.jpg")
    if os.path.isfile(out_path):
        return out_path

    ffmpeg = resolve_ffmpeg_path()
    if not ffmpeg:
        return None

    # Deduplicate concurrent requests for the identical video
    event = None
    is_owner = False
    with _inflight_lock:
        if os.path.isfile(out_path):
            return out_path
        if key in _inflight:
            event = _inflight[key]
        else:
            event = threading.Event()
            _inflight[key] = event
            is_owner = True

    # If another thread is already building this exact thumbnail, wait for it
    if event and not is_owner:
        event.wait(timeout=20)
        return out_path if os.path.isfile(out_path) else None

    # We are the worker for this key
    try:
        with _thumbnail_semaphore:
            if os.path.isfile(out_path):
                return out_path

            partial = f"{out_path}.part-{os.getpid()}-{threading.get_ident()}"
            os.makedirs(cache_dir, exist_ok=True)
            last_err = None
            for seek in ("0.5", "0"):
                cmd = [
                    ffmpeg, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
                    "-ss", seek, "-i", source_path,
                    "-frames:v", "1",
                    "-vf", f"scale={max_width}:-2:flags=fast_bilinear",
                    "-threads", "1",
                ]
                if qscale is not None:
                    cmd.extend(["-q:v", str(qscale)])
                cmd.extend(["-f", "mjpeg", partial])
                try:
                    subprocess.run(cmd, **_run_options(), check=True)
                except Exception as e:
                    last_err = e
                    continue
                if os.path.isfile(partial) and os.path.getsize(partial) > 0:
                    os.replace(partial, out_path)
                    return out_path

            if last_err is not None:
                stderr = getattr(last_err, "stderr", None)
                stderr_text = stderr.decode("utf-8", "replace").strip()[-500:] if isinstance(stderr, bytes) else ""
                add_log(f"[Thumbnail] failed for {source_path}: {last_err} :: {stderr_text}")
            if os.path.isfile(partial):
                try:
                    os.remove(partial)
                except OSError:
                    pass
            return None
    finally:
        with _inflight_lock:
            evt = _inflight.pop(key, None)
            if evt:
                evt.set()


def get_video_thumbnail_path(source_path: str) -> str | None:
    return _build_video_thumbnail(source_path, max_width=480, qscale=None, prefix="")


def get_video_grid_thumbnail_path(source_path: str, max_width: int = 280) -> str | None:
    """Generate a compact micro-thumbnail for dense timeline grids (~6–12 KB)."""
    return _build_video_thumbnail(source_path, max_width=max_width, qscale=6, prefix=f"vid_g{max_width}_")


def _generate_image_jpeg(
    source_path: str,
    *,
    max_size: int,
    quality: int,
    prefix: str,
    wait_timeout: float = 10.0,
    high_quality_resample: bool = False,
    also_save_thumbnail_max: int | None = None,
) -> str | None:
    """Generate and cache a downscaled, EXIF-oriented JPEG copy of an image."""
    try:
        stat = os.stat(source_path)
    except OSError:
        return None
    if not stat_mod.S_ISREG(stat.st_mode):
        return None

    cache_dir = _cache_dir()
    key = _cache_key(source_path, stat.st_mtime, stat.st_size, prefix=prefix, st=stat)
    out_path = os.path.join(cache_dir, f"{key}.jpg")
    if os.path.isfile(out_path):
        return out_path

    event = None
    is_owner = False
    with _inflight_lock:
        if os.path.isfile(out_path):
            return out_path
        if key in _inflight:
            event = _inflight[key]
        else:
            event = threading.Event()
            _inflight[key] = event
            is_owner = True

    if event and not is_owner:
        event.wait(timeout=wait_timeout)
        return out_path if os.path.isfile(out_path) else None

    try:
        with _image_semaphore:
            if os.path.isfile(out_path):
                return out_path

            _ensure_heif_opener()
            partial = f"{out_path}.part-{os.getpid()}-{threading.get_ident()}"
            try:
                import PIL.Image
                import PIL.ImageOps

                with PIL.Image.open(source_path) as img:
                    # Instruct libjpeg to DCT-downscale during decode for huge speed & RAM gains
                    # on 12MP–108MP phone photos. For compact thumbnails, targeting max_size lets
                    # libjpeg pick 1/8 DCT scaling (4x fewer pixels, ~22% faster, still ~2x sharp).
                    if getattr(img, "format", None) == "JPEG":
                        try:
                            draft_target = max(max_size * 2, 512) if high_quality_resample else max_size
                            img.draft("RGB", (draft_target, draft_target))
                        except Exception:
                            pass
                    try:
                        img = PIL.ImageOps.exif_transpose(img)
                    except Exception:
                        pass
                    if img.mode not in ("RGB", "L"):
                        img = img.convert("RGB")
                    resample_attr = "LANCZOS" if high_quality_resample else "BILINEAR"
                    resample = getattr(PIL.Image.Resampling, resample_attr, getattr(PIL.Image, resample_attr, PIL.Image.BILINEAR))
                    img.thumbnail((max_size, max_size), resample)
                    os.makedirs(cache_dir, exist_ok=True)
                    img.save(partial, format="JPEG", quality=quality, optimize=True, progressive=high_quality_resample)

                    # Reuse the already-decoded, EXIF-oriented image to populate the
                    # compact thumbnail cache in the same pass (zero double decoding).
                    if also_save_thumbnail_max and also_save_thumbnail_max < max_size:
                        thumb_key = _cache_key(
                            source_path,
                            stat.st_mtime,
                            stat.st_size,
                            prefix=f"img_{also_save_thumbnail_max}_",
                            st=stat,
                        )
                        thumb_out = os.path.join(cache_dir, f"{thumb_key}.jpg")
                        if not os.path.isfile(thumb_out):
                            thumb_partial = f"{thumb_out}.part-{os.getpid()}-{threading.get_ident()}"
                            try:
                                thumb_copy = img.copy()
                                thumb_copy.thumbnail(
                                    (also_save_thumbnail_max, also_save_thumbnail_max),
                                    getattr(PIL.Image.Resampling, "BILINEAR", PIL.Image.BILINEAR),
                                )
                                thumb_copy.save(thumb_partial, format="JPEG", quality=80, optimize=True)
                                if os.path.isfile(thumb_partial) and os.path.getsize(thumb_partial) > 0:
                                    os.replace(thumb_partial, thumb_out)
                            except Exception:
                                if os.path.isfile(thumb_partial):
                                    try:
                                        os.remove(thumb_partial)
                                    except OSError:
                                        pass

                if os.path.isfile(partial) and os.path.getsize(partial) > 0:
                    os.replace(partial, out_path)
                    return out_path
            except Exception as exc:
                add_log(f"[Thumbnail] image JPEG conversion failed for {source_path}: {exc}")
            finally:
                if os.path.isfile(partial):
                    try:
                        os.remove(partial)
                    except OSError:
                        pass
            return None
    finally:
        with _inflight_lock:
            evt = _inflight.pop(key, None)
            if evt:
                evt.set()


def get_image_grid_thumbnail_path(source_path: str, max_size: int = 256) -> str | None:
    """Generate and return a tiny, ultra-fast micro-thumbnail for 3-column timeline grids."""
    return _generate_image_jpeg(
        source_path,
        max_size=max_size,
        quality=72,
        prefix=f"img_grid_{max_size}_",
        wait_timeout=10.0,
    )


def get_image_thumbnail_path(source_path: str, max_size: int = 512) -> str | None:
    """Generate and return a fast, lightweight JPEG thumbnail for image files using Pillow."""
    return _generate_image_jpeg(
        source_path,
        max_size=max_size,
        quality=80,
        prefix=f"img_{max_size}_",
        wait_timeout=10.0,
    )


def get_image_feed_path(source_path: str, max_size: int = 1600) -> str | None:
    """Generate and cache a crisp, screen-sized progressive JPEG for large feed cards.

    Also populates the 512px thumbnail cache from the same decoded image if missing.
    """
    return _generate_image_jpeg(
        source_path,
        max_size=max_size,
        quality=86,
        prefix=f"img_feed_{max_size}_",
        wait_timeout=15.0,
        high_quality_resample=True,
        also_save_thumbnail_max=512,
    )


def get_image_preview_path(source_path: str, max_size: int = 2048) -> str | None:
    """Generate and cache a high-resolution JPEG preview for non-browser image formats (e.g. HEIC)."""
    return _generate_image_jpeg(
        source_path,
        max_size=max_size,
        quality=88,
        prefix=f"img_prev_{max_size}_",
        wait_timeout=15.0,
    )


# ─── Cache management helpers (used by desktop_app settings + shutdown) ────────

def get_thumbnail_cache_stats() -> dict:
    """Return {files, bytes} for the thumbnail cache directory."""
    cache_dir = _cache_dir()
    total_files = 0
    total_bytes = 0
    try:
        for name in os.listdir(cache_dir):
            p = os.path.join(cache_dir, name)
            if os.path.isfile(p):
                total_files += 1
                try:
                    total_bytes += os.path.getsize(p)
                except OSError:
                    pass
    except OSError:
        pass
    return {"files": total_files, "bytes": total_bytes}


def clear_thumbnail_cache() -> dict:
    """Delete all files in the thumbnail cache directory.
    Returns {files, bytes} of what was removed.
    """
    global _ready_cache_dir
    import shutil
    cache_dir = _cache_dir()
    _ready_cache_dir = None
    removed_files = 0
    removed_bytes = 0
    try:
        for name in os.listdir(cache_dir):
            p = os.path.join(cache_dir, name)
            try:
                if os.path.isfile(p):
                    size = os.path.getsize(p)
                    os.remove(p)
                    removed_files += 1
                    removed_bytes += size
                elif os.path.isdir(p):
                    shutil.rmtree(p, ignore_errors=True)
            except OSError:
                pass
    except OSError:
        pass
    return {"files": removed_files, "bytes": removed_bytes}


def warm_thumbnails(paths: list[str], limit: int = 12, *, prefer_feed_images: bool = False) -> None:
    """Best-effort prefetch of thumbnails (and optional 1600px feed JPEGs for photos)."""
    from video_preview import is_video_path

    for source_path in paths[: max(0, limit)]:
        try:
            if not source_path or not os.path.isfile(source_path):
                continue
            if is_video_path(source_path):
                get_video_thumbnail_path(source_path)
            elif prefer_feed_images:
                get_image_feed_path(source_path)
            else:
                get_image_thumbnail_path(source_path)
        except Exception:
            continue
