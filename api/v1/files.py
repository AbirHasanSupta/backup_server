"""api/v1/files.py — Library Browsing, Search, Download, Preview & Thumbnail Router."""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import time
from typing import Any
from pydantic import BaseModel
from fastapi import APIRouter, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse, StreamingResponse

from core.config import get_shared_dirs, load_config, save_config
from core.google_drive import EXPORT_FORMATS, GoogleDriveError, all_files as drive_all_files, browse as drive_browse, ensure_descendant as drive_ensure_descendant, folder_id_from_link
from core.path_utils import normalize_fs_path
from core.security import verify_api_key_or_device_token
from repositories import device_repo, file_repo, social_repo
from services import library_service
from services.preview_service import preview_service
from services.thumbnail_service import thumbnail_service
from storage.manager import get_storage
from video_preview import arm_active_video_preview

router = APIRouter(tags=["Files & Library"])

# ── In-memory cache for browse_shared_files ─────────────────────────────────
# Keyed by (source_id, norm_prefix). Value: (result_dict, cached_at, dir_mtime)
# TTL: 10 s; also invalidated when the directory mtime changes.
_BROWSE_SHARED_CACHE: dict[tuple[str, str], tuple[dict, float, float]] = {}
_BROWSE_SHARED_TTL = 10.0  # seconds

# Warm the next folder level after a Google Drive listing. The mobile client
# expands folders over separate requests, so doing this work after returning
# the current listing makes the next tap use a cached response.
_DRIVE_PREFETCH_SEMAPHORE = asyncio.Semaphore(4)
_DRIVE_PREFETCH_TASKS: dict[tuple[str, str], asyncio.Task] = {}


async def _prefetch_drive_folder(root_id: str, prefix: str) -> None:
    try:
        async with _DRIVE_PREFETCH_SEMAPHORE:
            await asyncio.to_thread(drive_browse, root_id, prefix, root_id=root_id)
    except Exception:
        # Prefetch must never affect the interactive browse response.
        pass


def _schedule_drive_prefetch(root_id: str, folders: list[dict]) -> None:
    for folder in folders[:12]:
        prefix = str(folder.get("path") or "")
        folder_id = prefix.split("/", 1)[0]
        task_key = (root_id, folder_id)
        if not folder_id or task_key in _DRIVE_PREFETCH_TASKS:
            continue
        task = asyncio.create_task(_prefetch_drive_folder(root_id, prefix))
        _DRIVE_PREFETCH_TASKS[task_key] = task
        task.add_done_callback(lambda done, key=task_key: _DRIVE_PREFETCH_TASKS.pop(key, None))

# Bound concurrent full-tree shared-folder walks under Docker/Postgres so sync
# I/O cannot exhaust the thread pool. Desktop SQLite keeps unlimited concurrency.
_HEAVY_FS_SEM: asyncio.Semaphore | None = None


def _heavy_fs_semaphore() -> asyncio.Semaphore | None:
    """Lazy semaphore: only enabled for the Postgres/Docker deployment path."""
    global _HEAVY_FS_SEM
    try:
        from core.config import load_config
        if load_config().get("DATABASE_BACKEND") != "postgres":
            return None
    except Exception:
        return None
    if _HEAVY_FS_SEM is None:
        _HEAVY_FS_SEM = asyncio.Semaphore(2)
    return _HEAVY_FS_SEM


@contextlib.asynccontextmanager
async def _heavy_fs_slot():
    sem = _heavy_fs_semaphore()
    if sem is None:
        yield
        return
    async with sem:
        yield


class WarmPreviewsRequest(BaseModel):
    paths: list[str]
    device_id: str | None = None


class AddGoogleDriveFolderRequest(BaseModel):
    link: str
    label: str | None = None


class DownloadZipRequest(BaseModel):
    paths: list[str]
    device_id: str | None = None
    source_id: str | None = None
    filename: str | None = "backup_download.zip"


class ManageLibraryFilesRequest(BaseModel):
    device_id: str
    paths: list[str] = []
    folders: list[str] = []
    missing_only: bool = False


@router.get("/api/shared/google-drive/api-key")
@router.get("/shared/google-drive/api-key")
async def get_shared_google_drive_api_key(
    device_id: str,
    response: Response,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    response.headers["Cache-Control"] = "no-store, private"
    key = str(load_config().get("GOOGLE_DRIVE_API_KEY") or "").strip()
    return {"api_key": key, "configured": bool(key)}


def _find_shared_dir(source_id: str) -> dict | None:
    for entry in get_shared_dirs():
        if entry.get("id") == source_id:
            return entry
    return None


def _is_folder_tagged_for_device(entry: dict, device_id: str | None) -> bool:
    if not device_id:
        return True
    tags = entry.get("device_ids", ["all"])
    return not tags or "all" in tags or device_id in tags


def _drive_source(entry: dict) -> bool:
    return entry.get("type") == "google_drive" or entry.get("kind") == "google_drive"


def _drive_file_id(relative_path: str) -> str:
    # Drive source paths carry the opaque file ID as their first segment and
    # the original filename as their final segment for the existing UI.
    parts = relative_path.replace("\\", "/").strip("/").split("/")
    if len(parts) < 2 or not parts[0]:
        raise HTTPException(status_code=400, detail="Invalid Google Drive file path")
    return parts[0]


def _drive_media_response(file_id: str, request: Request, metadata: dict | None = None):
    import os
    import urllib.error
    import urllib.parse
    import urllib.request
    from config import load_config

    api_key = str(load_config().get("GOOGLE_DRIVE_API_KEY") or os.environ.get("GOOGLE_DRIVE_API_KEY") or "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Google Drive API key is not configured")
    metadata = metadata or {}
    mime_type = str(metadata.get("mimeType") or "")
    export = EXPORT_FORMATS.get(mime_type)
    candidates: list[str] = []
    if export:
        export_link = (metadata.get("exportLinks") or {}).get(export[0])
        if export_link:
            candidates.append(export_link)
        candidates.append(
            f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(file_id, safe='')}/export?mimeType={urllib.parse.quote(export[0], safe='')}&key={urllib.parse.quote(api_key)}"
        )
    else:
        # Prefer the API alt=media endpoint with supportsAllDrives=true so large
        # files do not hit Google Drive's HTML virus-scan confirmation page.
        # Keep webContentLink as a fallback if the key is restricted.
        candidates.append(
            f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(file_id, safe='')}?alt=media&supportsAllDrives=true&key={urllib.parse.quote(api_key)}"
        )
        web_content_link = metadata.get("webContentLink")
        if web_content_link and web_content_link not in candidates:
            candidates.append(web_content_link)

    headers = {}
    if request.headers.get("range"):
        headers["Range"] = request.headers["range"]

    upstream = None
    last_http_status: int | None = None
    last_error: Exception | None = None
    expect_html = mime_type.lower().startswith("text/html")
    for url in candidates:
        try:
            resp = urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60)
            media_type = str(resp.headers.get_content_type() or "").lower()
            if media_type.startswith("text/html") and not expect_html and len(candidates) > 1:
                resp.close()
                continue
            upstream = resp
            break
        except urllib.error.HTTPError as exc:
            last_http_status = exc.code
            last_error = exc
        except (urllib.error.URLError, TimeoutError) as exc:
            last_error = exc

    if upstream is None:
        status_code = 404 if last_http_status == 404 else 502
        raise HTTPException(status_code=status_code, detail="Google Drive file could not be downloaded") from last_error

    response_headers = {}
    for header in ("Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition"):
        if upstream.headers.get(header):
            response_headers[header] = upstream.headers[header]
    media_type = upstream.headers.get_content_type()

    def _stream():
        try:
            while chunk := upstream.read(1024 * 1024):
                yield chunk
        finally:
            upstream.close()

    return StreamingResponse(_stream(), status_code=upstream.status, media_type=media_type, headers=response_headers)


def _fetch_drive_thumbnail(url: str) -> tuple[bytes, str]:
    import urllib.request
    with urllib.request.urlopen(url, timeout=15) as response:
        return response.read(), response.headers.get_content_type()


@router.get("/files/list")
@router.get("/api/files/list")
async def list_files(
    device_id: str,
    prefix: str = "",
    missing_only: bool = False,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    files = await asyncio.to_thread(library_service.list_device_files, device_id, prefix, missing_only)
    resp: dict[str, Any] = {"device_id": device_id, "files": files}
    if missing_only:
        resp["missing_only"] = True
    return resp


@router.get("/files/browse")
@router.get("/api/files/browse")
async def browse_files(
    device_id: str,
    prefix: str = "",
    folder_path: str = "",
    missing_only: bool = False,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    target_prefix = (prefix or folder_path).strip("/")
    folders, files = await asyncio.to_thread(library_service.browse_device_files, device_id, target_prefix, missing_only)
    resp: dict[str, Any] = {"folders": folders, "files": files}
    if missing_only:
        resp["missing_only"] = True
    return resp


@router.get("/api/files/search")
@router.get("/files/search")
async def search_files(
    device_id: str,
    q: str = "",
    category: str = "all",
    limit: int = 100,
    missing_only: bool = False,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    files = await asyncio.to_thread(library_service.search_device_files, device_id, q, category, limit, missing_only)
    resp: dict[str, Any] = {"device_id": device_id, "query": q, "files": files}
    if missing_only:
        resp["missing_only"] = True
    return resp


@router.post("/api/files/remove")
@router.post("/files/remove")
async def remove_library_files(
    body: ManageLibraryFilesRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    """Soft-remove phone backup records from the database without touching disk files."""
    if not (body.device_id or "").strip():
        raise HTTPException(status_code=400, detail="Missing device_id")
    verify_api_key_or_device_token(authorization, token, body.device_id, device_repo.verify_device_token)
    if not body.paths and not body.folders:
        raise HTTPException(status_code=400, detail="No files or folders selected")
    return await asyncio.to_thread(
        library_service.remove_or_delete_device_files,
        body.device_id,
        body.paths,
        body.folders,
        delete_disk=False,
        missing_only=body.missing_only,
    )


@router.post("/api/files/delete")
@router.post("/files/delete")
async def delete_library_files(
    body: ManageLibraryFilesRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    """Hard-delete phone backup files from both disk and the database."""
    if not (body.device_id or "").strip():
        raise HTTPException(status_code=400, detail="Missing device_id")
    verify_api_key_or_device_token(authorization, token, body.device_id, device_repo.verify_device_token)
    if not body.paths and not body.folders:
        raise HTTPException(status_code=400, detail="No files or folders selected")
    return await asyncio.to_thread(
        library_service.remove_or_delete_device_files,
        body.device_id,
        body.paths,
        body.folders,
        delete_disk=True,
        missing_only=body.missing_only,
    )


@router.get("/api/files/download")
@router.get("/files/download")
async def download_file(
    request: Request,
    path: str | None = None,
    relative_path: str | None = None,
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    target_path = relative_path or path
    if not target_path:
        raise HTTPException(status_code=400, detail="Missing path or relative_path parameter")
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    storage = get_storage()
    full_path = storage.get_file_path(target_path, device_id=device_id)
    return preview_service.stream_file_range(full_path, request)


@router.get("/api/files/preview")
@router.get("/files/preview")
async def preview_file(
    request: Request,
    path: str | None = None,
    relative_path: str | None = None,
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    target_path = relative_path or path
    if not target_path:
        raise HTTPException(status_code=400, detail="Missing path or relative_path parameter")
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    storage = get_storage()
    full_path = storage.get_file_path(target_path, device_id=device_id)

    return await preview_service.build_media_preview_response(full_path, request)


@router.get("/api/files/timeline")
@router.get("/files/timeline")
async def get_timeline_files(
    device_id: str,
    limit: int = Query(150, ge=1, le=500),
    before_ts: int | None = Query(None),
    before_path: str | None = Query(None),
    include_months: bool = False,
    tz_offset_minutes: int | None = Query(None, ge=-840, le=840),
    missing_only: bool = False,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    return await asyncio.to_thread(
        library_service.get_device_timeline_page,
        device_id,
        limit=limit,
        before_ts=before_ts,
        before_path=before_path,
        include_months=include_months,
        tz_offset_minutes=tz_offset_minutes,
        missing_only=missing_only,
    )


@router.get("/api/files/thumbnail")
@router.get("/files/thumbnail")
async def get_thumbnail(
    path: str | None = None,
    relative_path: str | None = None,
    device_id: str | None = None,
    size: str | None = Query(None),
    authorization: str = Header(None),
    token: str = Query(None),
):
    target_path = relative_path or path
    if not target_path:
        raise HTTPException(status_code=400, detail="Missing path or relative_path parameter")
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    storage = get_storage()
    full_path = storage.get_file_path(target_path, device_id=device_id)
    variant = size if size in ("grid", "feed") else None
    return await asyncio.to_thread(thumbnail_service.get_thumbnail_response, full_path, variant=variant)


@router.post("/api/files/warm_previews")
@router.post("/files/warm_previews")
async def warm_previews(
    body: WarmPreviewsRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, body.device_id, device_repo.verify_device_token)
    storage = get_storage()
    for rel_path in body.paths[:3]:
        try:
            full_path = storage.get_file_path(rel_path, device_id=body.device_id)
            if preview_service.is_video(full_path):
                arm_active_video_preview(body.device_id or "device", full_path)
                preview_service.get_preview_path(full_path, schedule_missing=True)
        except Exception:
            pass
    return {"ok": True}


def _clean_str(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, (bytes, bytearray)):
        try:
            val = val.decode("utf-8", errors="replace")
        except Exception:
            val = str(val)
    s = str(val).strip().rstrip("\x00")
    return s if s else None


def _extract_media_metadata(full_path: str) -> dict:
    if not os.path.exists(full_path) or not os.path.isfile(full_path):
        return {}
    stat = os.stat(full_path)
    res = {
        "size": stat.st_size,
        "modified_time": int(stat.st_mtime),
        "filename": os.path.basename(full_path),
        "extension": os.path.splitext(full_path)[1].lower(),
    }
    ext = res["extension"]
    if ext in {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".tiff", ".bmp", ".gif"}:
        try:
            from PIL import Image, ExifTags
            try:
                import pillow_heif
                pillow_heif.register_heif_opener()
            except Exception:
                pass
            with Image.open(full_path) as img:
                res["width"] = img.width
                res["height"] = img.height
                if img.format:
                    res["format"] = _clean_str(img.format)
                if img.width and img.height:
                    res["megapixels"] = round((img.width * img.height) / 1_000_000, 1)
                exif = img.getexif()
                if exif:
                    tags = {ExifTags.TAGS.get(k, k): v for k, v in exif.items()}
                    try:
                        sub_ifd = exif.get_ifd(0x8769)
                        if sub_ifd:
                            tags.update({ExifTags.TAGS.get(k, k): v for k, v in sub_ifd.items()})
                    except Exception:
                        pass
                    try:
                        gps_ifd = exif.get_ifd(0x8825)
                        if gps_ifd:
                            gps_tags = {ExifTags.GPSTAGS.get(k, k): v for k, v in gps_ifd.items()}
                            lat = gps_tags.get("GPSLatitude")
                            lat_ref = gps_tags.get("GPSLatitudeRef")
                            lon = gps_tags.get("GPSLongitude")
                            lon_ref = gps_tags.get("GPSLongitudeRef")
                            if lat and lat_ref and lon and lon_ref:
                                def _to_deg(v):
                                    try:
                                        return float(v[0]) + float(v[1]) / 60.0 + float(v[2]) / 3600.0
                                    except Exception:
                                        return 0.0
                                dec_lat = _to_deg(lat)
                                dec_lon = _to_deg(lon)
                                if dec_lat != 0.0 or dec_lon != 0.0:
                                    if str(_clean_str(lat_ref) or "").upper() == "S":
                                        dec_lat = -dec_lat
                                    if str(_clean_str(lon_ref) or "").upper() == "W":
                                        dec_lon = -dec_lon
                                    res["latitude"] = round(dec_lat, 6)
                                    res["longitude"] = round(dec_lon, 6)
                    except Exception:
                        pass

                    res["make"] = _clean_str(tags.get("Make"))
                    res["model"] = _clean_str(tags.get("Model"))
                    res["lens_model"] = _clean_str(tags.get("LensModel"))
                    f_num = tags.get("FNumber")
                    if f_num:
                        try:
                            res["f_number"] = round(float(f_num), 1)
                        except Exception:
                            pass
                    exp = tags.get("ExposureTime")
                    if exp:
                        try:
                            fexp = float(exp)
                            if 0 < fexp < 1.0:
                                res["exposure_time"] = f"1/{round(1.0 / fexp)}"
                            else:
                                res["exposure_time"] = f"{round(fexp, 2)}s"
                        except Exception:
                            res["exposure_time"] = _clean_str(exp)
                    iso = tags.get("ISOSpeedRatings") or tags.get("PhotographicSensitivity")
                    if iso:
                        try:
                            res["iso"] = int(iso)
                        except Exception:
                            res["iso"] = _clean_str(iso)
                    fl = tags.get("FocalLength")
                    if fl:
                        try:
                            res["focal_length"] = round(float(fl), 1)
                        except Exception:
                            pass
                    dt = tags.get("DateTimeOriginal") or tags.get("DateTime")
                    if dt:
                        res["datetime_original"] = _clean_str(dt)
        except Exception:
            pass
    elif ext in {".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv", ".3gp"}:
        try:
            import json
            import subprocess
            from video_preview import _ffprobe_path
            ffprobe = _ffprobe_path()
            if ffprobe:
                run_opts = {"capture_output": True, "text": True, "timeout": 3}
                if os.name == "nt":
                    startupinfo = subprocess.STARTUPINFO()
                    startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
                    startupinfo.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
                    run_opts["startupinfo"] = startupinfo
                proc = subprocess.run(
                    [
                        ffprobe, "-v", "quiet", "-print_format", "json",
                        "-show_format", "-show_streams", full_path,
                    ],
                    **run_opts,
                )
                if proc.returncode == 0:
                    info = json.loads(proc.stdout)
                    fmt = info.get("format", {})
                    res["duration"] = round(float(fmt.get("duration", 0)), 1)
                    tags = fmt.get("tags", {})
                    res["creation_time"] = _clean_str(tags.get("creation_time"))
                    for s in info.get("streams", []):
                        if s.get("codec_type") == "video":
                            res["width"] = s.get("width")
                            res["height"] = s.get("height")
                            res["codec"] = _clean_str(s.get("codec_name"))
                            break
        except Exception:
            pass
    return res


@router.get("/api/files/metadata")
@router.get("/files/metadata")
async def get_file_metadata(
    path: str | None = None,
    relative_path: str | None = None,
    device_id: str | None = None,
    source_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    target_path = relative_path or path
    if not target_path:
        raise HTTPException(status_code=400, detail="Missing path or relative_path parameter")
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)

    if source_id and source_id != "phone":
        shared_dirs = {s["id"]: s["path"] for s in get_shared_dirs()}
        src_dir = shared_dirs.get(source_id)
        if not src_dir:
            raise HTTPException(status_code=404, detail="Shared source not found")
        src_norm = os.path.realpath(os.path.normpath(os.path.abspath(src_dir)))
        full_path = os.path.realpath(os.path.normpath(os.path.abspath(os.path.join(src_norm, target_path.lstrip("/\\")))))
        try:
            if os.path.commonpath([src_norm, full_path]) != src_norm:
                raise HTTPException(status_code=400, detail="Invalid path")
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid path")
    else:
        storage = get_storage()
        try:
            full_path = storage.get_file_path(target_path, device_id=device_id)
        except Exception:
            raise HTTPException(status_code=404, detail="File not found")

    meta = await asyncio.to_thread(_extract_media_metadata, full_path)
    if not meta:
        raise HTTPException(status_code=404, detail="Metadata unavailable or file not found")

    if not source_id or source_id == "phone":
        rec = (
            await asyncio.to_thread(file_repo.get_file_record, device_id, target_path)
            if device_id
            else None
        )
        if rec:
            meta["sha256"] = rec.get("sha256") or None
            meta["uploaded_time"] = rec.get("uploaded_time")
            if rec.get("modified_time") and not meta.get("modified_time"):
                meta["modified_time"] = rec.get("modified_time")
            meta["backup_verified"] = bool(rec.get("sha256"))
        else:
            meta["sha256"] = None
            meta["backup_verified"] = False
    else:
        meta["sha256"] = None
        meta["backup_verified"] = False

    return {"ok": True, "metadata": meta}


@router.post("/api/files/download-zip")
@router.post("/files/download-zip")
async def download_zip(
    body: DownloadZipRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, body.device_id, device_repo.verify_device_token)
    if not body.paths:
        raise HTTPException(status_code=400, detail="No files selected")
    if len(body.paths) > 500:
        raise HTTPException(status_code=400, detail="Maximum 500 files per ZIP download")

    import io
    import zipfile

    def _build_zip() -> tuple[bytes, int]:
        storage = get_storage()
        buffer = io.BytesIO()
        shared_dirs = {s["id"]: s["path"] for s in get_shared_dirs()} if body.source_id and body.source_id != "phone" else {}
        added_names = set()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
            for p in body.paths:
                try:
                    if body.source_id and body.source_id != "phone":
                        src_dir = shared_dirs.get(body.source_id)
                        if not src_dir:
                            continue
                        full = os.path.normpath(os.path.join(src_dir, p.lstrip("/\\")))
                        if os.path.commonpath([src_dir, full]) != src_dir:
                            continue
                    else:
                        full = storage.get_file_path(p, device_id=body.device_id)
                    if os.path.isfile(full):
                        arcname = os.path.basename(full)
                        base, ext = os.path.splitext(arcname)
                        counter = 1
                        while arcname in added_names:
                            arcname = f"{base}_{counter}{ext}"
                            counter += 1
                        added_names.add(arcname)
                        zf.write(full, arcname=arcname)
                except Exception:
                    continue
        return buffer.getvalue(), len(added_names)

    zip_bytes, count = await asyncio.to_thread(_build_zip)
    if count == 0:
        raise HTTPException(status_code=404, detail="None of the selected files could be found on disk")

    raw_name = (body.filename or "backup_download").strip()
    clean_name = re.sub(r'[^\w\-. ]', '_', os.path.basename(raw_name)) or "backup_download"
    if not clean_name.lower().endswith(".zip"):
        clean_name += ".zip"

    headers = {"Content-Disposition": f'attachment; filename="{clean_name}"'}
    return Response(content=zip_bytes, media_type="application/zip", headers=headers)


# Shared Folders endpoints
@router.get("/api/shared/{source_id}/files")
@router.get("/shared/{source_id}/files")
async def list_shared_files(
    source_id: str,
    prefix: str = "",
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if not _is_folder_tagged_for_device(entry, device_id):
        raise HTTPException(status_code=403, detail="Shared source not tagged for this device")

    if _drive_source(entry):
        try:
            root_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
            norm_prefix = prefix.replace("\\", "/").strip("/")
            if norm_prefix:
                folder_id, _, base_path = norm_prefix.partition("/")
            else:
                folder_id, base_path = root_id, ""
            if folder_id != root_id:
                nested = await asyncio.to_thread(drive_ensure_descendant, root_id, folder_id)
                if nested.get("mimeType") != "application/vnd.google-apps.folder":
                    raise GoogleDriveError("Invalid Google Drive folder path.")
            files = await asyncio.to_thread(
                drive_all_files, folder_id, root_id=root_id, base_path=base_path
            )
        except GoogleDriveError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return {"files": files, "source_id": source_id, "label": entry.get("label")}

    root = os.path.abspath(normalize_fs_path(entry["path"]))
    if not os.path.isdir(root):
        return {"files": [], "warning": "Directory does not exist on server"}

    norm_prefix = prefix.strip("/").replace("\\", "/")
    target_dir = os.path.join(root, norm_prefix) if norm_prefix else root
    target_dir = os.path.abspath(target_dir)
    if os.path.commonpath([root, target_dir]) != root:
        raise HTTPException(status_code=400, detail="Invalid path")
    if not os.path.isdir(target_dir):
        return {"files": [], "source_id": source_id, "label": entry.get("label")}

    def _walk():
        files = []
        for dirpath, _, filenames in os.walk(target_dir):
            for fname in filenames:
                full = os.path.join(dirpath, fname)
                try:
                    stat = os.stat(full)
                    rel = os.path.relpath(full, root).replace("\\", "/")
                    files.append({
                        "path": rel,
                        "size": stat.st_size,
                        "modified_time": int(stat.st_mtime),
                    })
                except OSError:
                    continue
        return files

    async with _heavy_fs_slot():
        files = await asyncio.to_thread(_walk)
    return {"files": files, "source_id": source_id, "label": entry.get("label")}


@router.get("/shared/{source_id}/search")
@router.get("/api/shared/{source_id}/search")
async def search_shared_files(
    source_id: str,
    q: str,
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if not _is_folder_tagged_for_device(entry, device_id):
        raise HTTPException(status_code=403, detail="Shared source not tagged for this device")
    q = q.strip().lower()
    if not q:
        return {"files": []}
    if _drive_source(entry):
        try:
            root_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
            files = await asyncio.to_thread(drive_all_files, root_id)
        except GoogleDriveError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return {"files": [f for f in files if q in f.get("name", "").lower()]}
    root = os.path.abspath(normalize_fs_path(entry["path"]))
    if not os.path.isdir(root):
        return {"files": []}

    def _search():
        matched = []
        for dirpath, _, filenames in os.walk(root):
            for fname in filenames:
                if q in fname.lower():
                    full = os.path.join(dirpath, fname)
                    try:
                        stat = os.stat(full)
                        rel = os.path.relpath(full, root).replace("\\", "/")
                        matched.append({
                            "path": rel,
                            "size": stat.st_size,
                            "modified_time": int(stat.st_mtime),
                        })
                    except OSError:
                        pass
        return matched

    async with _heavy_fs_slot():
        files = await asyncio.to_thread(_search)
    return {"files": files}


@router.get("/shared/{source_id}/browse")
@router.get("/api/shared/{source_id}/browse")
async def browse_shared_files(
    source_id: str,
    prefix: str = "",
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if not _is_folder_tagged_for_device(entry, device_id):
        raise HTTPException(status_code=403, detail="Shared source not tagged for this device")

    if _drive_source(entry):
        try:
            root_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
            if prefix:
                nested_id = prefix.split("/", 1)[0]
                if nested_id != root_id:
                    nested = await asyncio.to_thread(drive_ensure_descendant, root_id, nested_id)
                    if nested.get("mimeType") != "application/vnd.google-apps.folder":
                        raise GoogleDriveError("Invalid Google Drive folder path.")
            result = await asyncio.to_thread(drive_browse, root_id, prefix, root_id=root_id)
        except GoogleDriveError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        _schedule_drive_prefetch(root_id, result.get("folders") or [])
        return result

    root = os.path.abspath(normalize_fs_path(entry["path"]))
    norm_prefix = prefix.strip("/").replace("\\", "/")
    target_dir = os.path.join(root, norm_prefix) if norm_prefix else root
    target_dir = os.path.abspath(target_dir)
    if os.path.commonpath([root, target_dir]) != root:
        raise HTTPException(status_code=400, detail="Invalid path")
    if not os.path.isdir(target_dir):
        return {"folders": [], "files": []}

    def _scan_with_cache() -> dict:
        cache_key = (source_id, norm_prefix)
        now = time.monotonic()
        try:
            dir_mtime = os.stat(target_dir).st_mtime
        except OSError:
            dir_mtime = 0.0

        cached = _BROWSE_SHARED_CACHE.get(cache_key)
        if cached:
            result, cached_at, cached_mtime = cached
            if (now - cached_at) < _BROWSE_SHARED_TTL and cached_mtime == dir_mtime:
                return result

        folders = []
        files = []
        for e in os.scandir(target_dir):
            try:
                rel = f"{norm_prefix}/{e.name}" if norm_prefix else e.name
                if e.is_dir(follow_symlinks=False):
                    folders.append({"name": e.name, "path": rel})
                elif e.is_file(follow_symlinks=False):
                    st = e.stat()
                    files.append({"name": e.name, "path": rel, "size": st.st_size, "modified_time": int(st.st_mtime)})
            except OSError:
                pass
        result = {"folders": folders, "files": files}
        _BROWSE_SHARED_CACHE[cache_key] = (result, now, dir_mtime)
        return result

    return await asyncio.to_thread(_scan_with_cache)


@router.get("/api/shared/{source_id}/download")
@router.get("/shared/{source_id}/download")
async def download_shared_file(
    source_id: str,
    relative_path: str,
    request: Request,
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if not _is_folder_tagged_for_device(entry, device_id):
        raise HTTPException(status_code=403, detail="Shared source not tagged for this device")

    if _drive_source(entry):
        try:
            root_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
            metadata = await asyncio.to_thread(drive_ensure_descendant, root_id, _drive_file_id(relative_path))
        except GoogleDriveError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return await asyncio.to_thread(_drive_media_response, _drive_file_id(relative_path), request, metadata)

    root = os.path.realpath(os.path.abspath(normalize_fs_path(entry["path"])))
    safe_rel = os.path.normpath(relative_path.replace("\\", "/"))
    full_path = os.path.realpath(os.path.abspath(os.path.join(root, safe_rel)))
    try:
        inside = os.path.commonpath([root, full_path]) == root
    except ValueError:
        inside = False
    if not inside or not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="File not found")
    return preview_service.stream_file_range(full_path, request)


@router.get("/api/shared/{source_id}/preview")
@router.get("/shared/{source_id}/preview")
async def preview_shared_file(
    source_id: str,
    relative_path: str,
    request: Request,
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if not _is_folder_tagged_for_device(entry, device_id):
        raise HTTPException(status_code=403, detail="Shared source not tagged for this device")

    if _drive_source(entry):
        file_id = _drive_file_id(relative_path)
        try:
            root_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
            metadata = await asyncio.to_thread(drive_ensure_descendant, root_id, file_id)
        except GoogleDriveError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        mime = str(metadata.get("mimeType", "")).lower()
        if mime.startswith("video/"):
            return await asyncio.to_thread(_drive_media_response, file_id, request, metadata)
        if mime.startswith("image/"):
            if mime in ("image/heic", "image/heif", "image/tiff", "image/x-tiff") or relative_path.lower().endswith((".heic", ".heif", ".tif", ".tiff")):
                thumbnail = metadata.get("thumbnailLink")
                if thumbnail:
                    for candidate in (re.sub(r"=s\d+$", "=s2048", thumbnail), thumbnail):
                        try:
                            content, media_type = await asyncio.to_thread(_fetch_drive_thumbnail, candidate)
                            return StreamingResponse(iter([content]), media_type=media_type, headers={"Cache-Control": "private, max-age=3600"})
                        except Exception:
                            continue
            return await asyncio.to_thread(_drive_media_response, file_id, request, metadata)
        raise HTTPException(status_code=400, detail="Preview is only available for image and video files")

    root = os.path.realpath(os.path.abspath(normalize_fs_path(entry["path"])))
    safe_rel = os.path.normpath(relative_path.replace("\\", "/"))
    full_path = os.path.realpath(os.path.abspath(os.path.join(root, safe_rel)))
    try:
        inside = os.path.commonpath([root, full_path]) == root
    except ValueError:
        inside = False
    if not inside or not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="File not found")
    return await preview_service.build_media_preview_response(full_path, request)


@router.get("/api/shared/{source_id}/timeline")
@router.get("/shared/{source_id}/timeline")
async def get_shared_timeline_files(
    source_id: str,
    limit: int = Query(150, ge=1, le=500),
    before_ts: int | None = Query(None),
    before_path: str | None = Query(None),
    include_months: bool = False,
    tz_offset_minutes: int | None = Query(None, ge=-840, le=840),
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if not _is_folder_tagged_for_device(entry, device_id):
        raise HTTPException(status_code=403, detail="Shared source not tagged for this device")

    if _drive_source(entry):
        try:
            root_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
            files = await asyncio.to_thread(drive_all_files, root_id, root_id=root_id, base_path="")
        except GoogleDriveError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        page = library_service.slice_timeline_rows(
            files,
            limit=limit,
            before_ts=before_ts,
            before_path=before_path,
            include_months=include_months,
            tz_offset_minutes=tz_offset_minutes,
        )
        page["source_id"] = source_id
        return page

    root = os.path.abspath(normalize_fs_path(entry["path"]))
    async with _heavy_fs_slot():
        page = await asyncio.to_thread(
            library_service.get_shared_timeline_page,
            source_id,
            root,
            limit=limit,
            before_ts=before_ts,
            before_path=before_path,
            include_months=include_months,
            tz_offset_minutes=tz_offset_minutes,
        )
    page["source_id"] = source_id
    return page


@router.get("/api/shared/{source_id}/thumbnail")
@router.get("/shared/{source_id}/thumbnail")
async def thumbnail_shared_file(
    source_id: str,
    relative_path: str,
    device_id: str | None = None,
    size: str | None = Query(None),
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if not _is_folder_tagged_for_device(entry, device_id):
        raise HTTPException(status_code=403, detail="Shared source not tagged for this device")

    if _drive_source(entry):
        try:
            root_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
            metadata = await asyncio.to_thread(drive_ensure_descendant, root_id, _drive_file_id(relative_path))
        except GoogleDriveError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        thumbnail = metadata.get("thumbnailLink")
        if not thumbnail:
            raise HTTPException(status_code=404, detail="Thumbnail is not available")
        if size == "grid":
            thumbnail = re.sub(r"=s\d+$", "=s320", thumbnail)
        elif size == "feed":
            thumbnail = re.sub(r"=s\d+$", "=s2048", thumbnail)
        try:
            content, media_type = await asyncio.to_thread(_fetch_drive_thumbnail, thumbnail)
        except Exception as exc:
            raise HTTPException(status_code=404, detail="Google Drive thumbnail is not available") from exc
        return StreamingResponse(iter([content]), media_type=media_type, headers={"Cache-Control": "private, max-age=3600"})

    root = os.path.realpath(os.path.abspath(normalize_fs_path(entry["path"])))
    safe_rel = os.path.normpath(relative_path.replace("\\", "/"))
    full_path = os.path.realpath(os.path.abspath(os.path.join(root, safe_rel)))
    try:
        inside = os.path.commonpath([root, full_path]) == root
    except ValueError:
        inside = False
    if not inside or not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="File not found")
    variant = size if size in ("grid", "feed") else None
    return await asyncio.to_thread(thumbnail_service.get_thumbnail_response, full_path, variant=variant)


@router.post("/api/shared/{source_id}/warm_previews")
@router.post("/shared/{source_id}/warm_previews")
async def warm_shared_previews(
    source_id: str,
    body: WarmPreviewsRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, body.device_id, device_repo.verify_device_token)
    entry = _find_shared_dir(source_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Shared source not found")
    if _drive_source(entry):
        return {"ok": True, "scheduled": 0}
    root = os.path.abspath(normalize_fs_path(entry["path"]))
    for rel_path in body.paths[:3]:
        try:
            full_path = os.path.abspath(os.path.join(root, rel_path))
            if preview_service.is_video(full_path):
                arm_active_video_preview(body.device_id or "shared", full_path)
                preview_service.get_preview_path(full_path, schedule_missing=True)
        except Exception:
            pass
    return {"ok": True}


@router.post("/api/shared/google-drive/add")
@router.post("/shared/google-drive/add")
async def add_shared_google_drive_folder(
    body: AddGoogleDriveFolderRequest,
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    try:
        folder_id = folder_id_from_link(body.link)
        from core.google_drive import FOLDER_MIME, get_file, list_children
        metadata = await asyncio.to_thread(get_file, folder_id)
        if metadata.get("mimeType") != FOLDER_MIME:
            raise GoogleDriveError("That link is not a Google Drive folder. Paste a folder link.")
        await asyncio.to_thread(list_children, folder_id)
    except GoogleDriveError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    cfg = load_config()
    dirs = list(cfg.get("SHARED_DIRS", []))
    existing = next((d for d in dirs if _drive_source(d) and d.get("drive_folder_id") == folder_id), None)
    if existing:
        if str(existing.get("label") or "").strip().casefold() in ("", "google drive folder") and metadata.get("name"):
            existing["label"] = str(metadata["name"]).strip()
            cfg["SHARED_DIRS"] = dirs
            save_config(cfg)
        return {"ok": True, "entry": existing, "existing": True}
    requested_label = (body.label or "").strip()
    if not requested_label or requested_label.casefold() == "google drive folder":
        requested_label = str(metadata.get("name") or "Google Drive Folder").strip()
    entry = {
        "id": f"drive_{folder_id}",
        "path": body.link.strip(),
        "drive_folder_id": folder_id,
        "type": "google_drive",
        "label": requested_label or "Google Drive Folder",
        # A device-token request creates a source for that device only. Admin
        # API-key requests may intentionally publish it to every paired device.
        "device_ids": [device_id] if device_id else ["all"],
        # New shared Drive folders appear in the shared Reels shelf by default.
        # Existing entries keep their stored setting until an admin changes it.
        "available_in_reels": True,
    }
    dirs.append(entry)
    cfg["SHARED_DIRS"] = dirs
    save_config(cfg)
    return {"ok": True, "entry": entry, "existing": False}
