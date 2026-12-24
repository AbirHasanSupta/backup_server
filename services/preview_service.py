"""services/preview_service.py — Low-Latency Video Preview Streaming & Cache Service."""

from __future__ import annotations

import asyncio
import os
from email.utils import formatdate
from mimetypes import guess_type
from typing import Generator
from urllib.parse import quote

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, Response, StreamingResponse

from thumbnail import get_image_preview_path, get_image_thumbnail_path
from video_preview import get_video_preview_path, is_video_path

TRANSCODED_IMAGE_EXTENSIONS = {".heic", ".heif", ".tif", ".tiff"}
NATIVE_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".svg", ".ico"}
IMAGE_EXTENSIONS = TRANSCODED_IMAGE_EXTENSIONS | NATIVE_IMAGE_EXTENSIONS

_MEDIA_TYPE_FALLBACKS = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".avif": "image/avif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".3gp": "video/3gpp",
    ".wmv": "video/x-ms-wmv",
    ".flv": "video/x-flv",
    ".ts": "video/mp2t",
    ".mts": "video/mp2t",
}


def guess_media_type(path: str, default: str = "application/octet-stream") -> str:
    """Resolve MIME type reliably even in slim Linux images missing /etc/mime.types entries."""
    guessed = guess_type(path)[0]
    if guessed:
        return guessed
    ext = os.path.splitext(path)[1].lower()
    return _MEDIA_TYPE_FALLBACKS.get(ext, default)

_NGINX_ACCEL_ROOTS = (
    ("/backup_storage/", "/_internal/backup_storage/"),
    ("/app_data/", "/_internal/app_data/"),
    ("/host_g/", "/_internal/host_g/"),
)


def maybe_nginx_accel_response(
    path: str,
    media_type: str,
    cache_control: str = "public, max-age=604800, immutable",
) -> Response | None:
    """Return an X-Accel-Redirect response when Nginx zero-copy acceleration is active."""
    if os.environ.get("NGINX_ACCEL_ENABLED", "").lower() not in ("1", "true", "yes"):
        return None
    norm = os.path.abspath(path).replace("\\", "/")
    for disk_prefix, internal_prefix in _NGINX_ACCEL_ROOTS:
        if norm.startswith(disk_prefix):
            rel = norm[len(disk_prefix):]
            accel_uri = internal_prefix + quote(rel, safe="/")
            return Response(
                content=b"",
                status_code=200,
                media_type=media_type,
                headers={
                    "X-Accel-Redirect": accel_uri,
                    "Accept-Ranges": "bytes",
                    "Cache-Control": cache_control,
                },
            )
    return None


class PreviewService:
    @staticmethod
    def is_video(path: str) -> bool:
        return is_video_path(path)

    @staticmethod
    def is_image(path: str) -> bool:
        return os.path.splitext(path)[1].lower() in IMAGE_EXTENSIONS

    @staticmethod
    def needs_browser_image_preview(path: str) -> bool:
        return os.path.splitext(path)[1].lower() in TRANSCODED_IMAGE_EXTENSIONS

    @staticmethod
    def get_preview_path(source_path: str, schedule_missing: bool = True) -> str:
        return get_video_preview_path(source_path, schedule_missing=schedule_missing)

    @staticmethod
    def get_image_preview_response(file_path: str) -> FileResponse | Response | None:
        """Return a browser-compatible JPEG preview response for HEIC/HEIF/TIFF images."""
        if not os.path.isfile(file_path):
            return None
        preview_path = get_image_preview_path(file_path) or get_image_thumbnail_path(file_path)
        if not preview_path or not os.path.isfile(preview_path):
            return None
        cache_control = "public, max-age=604800, immutable"
        accel = maybe_nginx_accel_response(preview_path, "image/jpeg", cache_control=cache_control)
        if accel is not None:
            return accel
        return FileResponse(
            preview_path,
            media_type="image/jpeg",
            headers={"Cache-Control": cache_control},
        )

    @classmethod
    async def build_media_preview_response(
        cls,
        file_path: str,
        request: Request,
        *,
        direct_video: bool = False,
    ) -> StreamingResponse | FileResponse | Response:
        """Serve video streams, transcoded JPEG previews for HEIC/TIFF, or native images."""
        if not os.path.isfile(file_path):
            raise HTTPException(status_code=404, detail="File not found")

        if cls.is_video(file_path):
            if direct_video:
                return cls.stream_file_range(file_path, request, cache_control="public, max-age=604800, immutable")
            cached = await asyncio.to_thread(cls.get_preview_path, file_path, True)
            cache_ctrl = "public, max-age=604800, immutable" if cached != file_path else "private, max-age=86400"
            return cls.stream_file_range(cached, request, cache_control=cache_ctrl)

        if cls.needs_browser_image_preview(file_path):
            resp = await asyncio.to_thread(cls.get_image_preview_response, file_path)
            if resp is not None:
                return resp
            raise HTTPException(status_code=415, detail="Unable to generate browser preview for this image")

        if cls.is_image(file_path):
            return cls.stream_file_range(file_path, request, cache_control="public, max-age=86400, immutable")

        raise HTTPException(status_code=400, detail="Preview is only available for image and video files")

    @staticmethod
    def stream_file_range(path: str, request: Request, cache_control: str = "public, max-age=604800, immutable") -> StreamingResponse | FileResponse | Response:
        """Serve media file supporting HTTP 206 Byte-Range streaming for smooth seeking."""
        if not os.path.isfile(path):
            raise HTTPException(status_code=404, detail="File not found")

        media_type = guess_media_type(path, default="video/mp4")
        accel = maybe_nginx_accel_response(path, media_type, cache_control=cache_control)
        if accel is not None:
            return accel

        stat_res = os.stat(path)
        file_size = stat_res.st_size

        last_modified = formatdate(stat_res.st_mtime, usegmt=True)
        range_header = request.headers.get("range")

        if not range_header:
            return FileResponse(
                path,
                media_type=media_type,
                headers={
                    "Accept-Ranges": "bytes",
                    "Content-Length": str(file_size),
                    "Last-Modified": last_modified,
                    "Cache-Control": cache_control,
                },
            )

        try:
            byte_range = range_header.replace("bytes=", "").split("-")
            start = int(byte_range[0]) if byte_range[0] else 0
            end = int(byte_range[1]) if len(byte_range) > 1 and byte_range[1] else file_size - 1
            start = max(0, min(start, file_size - 1))
            end = max(start, min(end, file_size - 1))
        except Exception:
            raise HTTPException(status_code=416, detail="Requested Range Not Satisfiable")

        chunk_length = (end - start) + 1

        def file_iterator() -> Generator[bytes, None, None]:
            with open(path, "rb") as f:
                f.seek(start)
                remaining = chunk_length
                while remaining > 0:
                    read_bytes = min(remaining, 512 * 1024)
                    chunk = f.read(read_bytes)
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk

        headers = {
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Accept-Ranges": "bytes",
            "Content-Length": str(chunk_length),
            "Last-Modified": last_modified,
            "Cache-Control": cache_control,
        }

        return StreamingResponse(
            file_iterator(),
            status_code=206,
            media_type=media_type,
            headers=headers,
        )


preview_service = PreviewService()
