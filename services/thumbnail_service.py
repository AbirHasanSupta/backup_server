"""services/thumbnail_service.py — High-Performance Thumbnail Generation & Caching."""

from __future__ import annotations

import os
from mimetypes import guess_type
from fastapi import HTTPException
from fastapi.responses import FileResponse, Response

from services.preview_service import maybe_nginx_accel_response
from thumbnail import (
    get_image_feed_path,
    get_image_grid_thumbnail_path,
    get_image_thumbnail_path,
    get_video_grid_thumbnail_path,
    get_video_thumbnail_path,
)
from video_preview import is_video_path

_GRID_CACHE_CONTROL = "public, max-age=2592000, immutable"
_STD_CACHE_CONTROL = "public, max-age=604800, immutable"


class ThumbnailService:
    @staticmethod
    def get_thumbnail_response(file_path: str, *, variant: str | None = None) -> FileResponse | Response:
        """Return cached thumbnail file response with long-lived client cache headers."""
        if not os.path.isfile(file_path):
            raise HTTPException(status_code=404, detail="File not found")

        cache_control = _GRID_CACHE_CONTROL if variant in ("grid", "feed") else _STD_CACHE_CONTROL

        if is_video_path(file_path):
            if variant == "grid":
                thumb_path = get_video_grid_thumbnail_path(file_path) or get_video_thumbnail_path(file_path)
            else:
                thumb_path = get_video_thumbnail_path(file_path)
            if thumb_path and os.path.isfile(thumb_path):
                accel = maybe_nginx_accel_response(thumb_path, "image/jpeg", cache_control=cache_control)
                if accel is not None:
                    return accel
                return FileResponse(
                    thumb_path,
                    media_type="image/jpeg",
                    headers={"Cache-Control": cache_control},
                )
            raise HTTPException(status_code=500, detail="Failed to generate video thumbnail")

        # High-resolution progressive JPEG for feed/lightbox; tiny micro-thumb for dense grids
        if variant == "feed":
            thumb_path = get_image_feed_path(file_path) or get_image_thumbnail_path(file_path)
        elif variant == "grid":
            thumb_path = get_image_grid_thumbnail_path(file_path) or get_image_thumbnail_path(file_path)
        else:
            thumb_path = get_image_thumbnail_path(file_path)
        if thumb_path and os.path.isfile(thumb_path):
            accel = maybe_nginx_accel_response(thumb_path, "image/jpeg", cache_control=cache_control)
            if accel is not None:
                return accel
            return FileResponse(
                thumb_path,
                media_type="image/jpeg",
                headers={"Cache-Control": cache_control},
            )

        media_type = guess_type(file_path)[0] or "image/jpeg"
        accel = maybe_nginx_accel_response(file_path, media_type, cache_control="public, max-age=86400, immutable")
        if accel is not None:
            return accel
        return FileResponse(
            file_path,
            media_type=media_type,
            headers={"Cache-Control": "public, max-age=86400, immutable"},
        )


thumbnail_service = ThumbnailService()
