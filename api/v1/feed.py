"""api/v1/feed.py — Social Feed, Shared Folders & Post Sharing Router."""

from __future__ import annotations

import asyncio
import base64
import json
import mimetypes
import os
import shutil
import time
import uuid
from pydantic import BaseModel
from fastapi import APIRouter, Header, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, StreamingResponse

from core.config import APP_DATA_DIR, SHARED_DIRECT_POST_DIR, SHARED_QUIZ_DIR, SHARED_REWIND_DIR, get_shared_dirs
from core.path_utils import normalize_fs_path
from core.security import verify_api_key_or_device_token
from repositories import device_repo, social_repo
from repositories.base import is_postgres
from services.feed_service import feed_service
from services.media_trim_service import VIDEO_EXTENSIONS, trim_video_file, validate_trim_range
from services.preview_service import preview_service
from services.thumbnail_service import thumbnail_service
from storage.manager import get_storage
import rewind
import threading

router = APIRouter(tags=["Social Feed & Shares"])

QUIZ_SHARE_MAX_TOTAL = 30
QUIZ_SHARE_MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_POST_FILES = 300
DIRECT_POST_MAX_FILES = 300
DIRECT_POST_MAX_FILE_BYTES = 100 * 1024 * 1024

# Deduplicate overlapping warm jobs under multi-client Docker load.
_feed_warm_lock = threading.Lock()
_feed_warm_active = False


def _schedule_feed_thumbnail_warm(posts: list[dict], *, offset: int = 0, limit: int = 12) -> None:
    """Prefetch first-page feed thumbnails (Postgres/Docker only).

    Desktop/SQLite keeps prior behavior: no background ffmpeg work on list.
    Only the first page is warmed, and at most one warm job runs per process.
    """
    global _feed_warm_active
    if offset != 0 or not posts or not is_postgres():
        return

    share_ids: list[int] = []
    for post in posts:
        for item in post.get("items") or []:
            sid = item.get("share_id")
            if sid is None:
                continue
            try:
                share_ids.append(int(sid))
            except (TypeError, ValueError):
                continue
            if len(share_ids) >= limit:
                break
        if len(share_ids) >= limit:
            break
    if not share_ids:
        return

    with _feed_warm_lock:
        if _feed_warm_active:
            return
        _feed_warm_active = True

    def _run() -> None:
        global _feed_warm_active
        try:
            from thumbnail import warm_thumbnails

            paths: list[str] = []
            for sid in share_ids:
                try:
                    share = social_repo.get_device_share_by_id(sid)
                    if not share or _library_drive_source(share):
                        continue
                    path = _resolve_share_path(share)
                    if path and os.path.isfile(path):
                        paths.append(path)
                except Exception:
                    continue
            warm_thumbnails(paths, limit=limit, prefer_feed_images=True)
        except Exception:
            pass
        finally:
            with _feed_warm_lock:
                _feed_warm_active = False

    threading.Thread(target=_run, daemon=True, name="feed-thumb-warm").start()


class ReactRequest(BaseModel):
    source_id: str
    emoji: str
    scope: str = "post"


class CommentRequest(BaseModel):
    source_id: str
    text: str
    scope: str = "post"
    parent_comment_id: int | None = None


class CommentDeleteRequest(BaseModel):
    source_id: str


class ShareItem(BaseModel):
    source_type: str
    source_key: str
    relative_path: str
    size: int = 0
    modified_time: int = 0


class CreateShareRequest(BaseModel):
    shared_by_device_id: str
    target_device_ids: list[str]
    caption: str | None = None
    items: list[ShareItem]
    post_kind: str | None = None
    post_title: str | None = None


class EditCaptionRequest(BaseModel):
    caption: str | None = None


class AddTargetRequest(BaseModel):
    device_id: str


class RemoveTargetRequest(BaseModel):
    device_id: str


def _authorize_share_access(share_id: int, device_id: str) -> dict:
    share = social_repo.get_device_share_by_id(share_id)
    if not share:
        raise HTTPException(status_code=404, detail="Share not found")
    if share.get("is_library_reel"):
        if share["source_type"] == "reel_backup" and share["source_key"] == device_id:
            return share
        if share["source_type"] == "reel_shared":
            for entry in get_shared_dirs():
                if entry.get("id") == share["source_key"]:
                    tags = entry.get("device_ids", ["all"])
                    if not tags or "all" in tags or device_id in tags:
                        return share
    if not (share["shared_by_device_id"] == device_id or social_repo.is_share_target(share_id, device_id)):
        raise HTTPException(status_code=403, detail="Share not available for this device")
    return share


def _resolve_share_path(share: dict) -> str:
    source_type = share["source_type"]
    source_key = share["source_key"]
    relative_path = share["relative_path"]
    storage = get_storage()

    if source_type in ("phone", "reel_backup"):
        return storage.get_file_path(relative_path, device_id=source_key)

    if source_type == "desktop":
        full_p = normalize_fs_path(relative_path)
        if os.path.isfile(full_p):
            return full_p
        candidate = os.path.join(SHARED_DIRECT_POST_DIR, os.path.basename(relative_path.replace("\\", "/")))
        if os.path.isfile(candidate):
            return candidate
        return full_p

    if source_type in ("shared", "reel_shared"):
        found = None
        for entry in get_shared_dirs():
            if entry.get("id") == source_key:
                found = entry
                break
        if not found:
            raise HTTPException(status_code=404, detail="Shared source not found")
        root = normalize_fs_path(found["path"])
        if not os.path.isdir(root):
            raise HTTPException(status_code=404, detail="Shared directory not found on server")
        safe_rel = os.path.normpath(relative_path.replace("\\", "/")).lstrip("/")
        full_p = os.path.abspath(os.path.join(root, safe_rel))
        if os.path.commonpath([root, full_p]) != root and not os.path.exists(full_p):
            raise HTTPException(status_code=400, detail="Invalid path")
        return full_p

    if source_type == "rewind":
        year_str, _, month_str = relative_path.partition("-")
        path = rewind.get_rewind_path(source_key, int(year_str), int(month_str) if month_str else None)
        if not path:
            raise HTTPException(status_code=404, detail="Reel not ready")
        return path

    if source_type == "rewind_shared":
        fname = os.path.basename(relative_path.replace("\\", "/"))
        candidate = os.path.join(SHARED_REWIND_DIR, fname)
        if os.path.isfile(candidate):
            return candidate
        return normalize_fs_path(relative_path)

    if source_type == "quiz_shared":
        fname = os.path.basename(relative_path.replace("\\", "/"))
        candidate = os.path.join(SHARED_QUIZ_DIR, fname)
        if os.path.isfile(candidate):
            return candidate
        return normalize_fs_path(relative_path)

    if source_type == "direct_post_shared":
        fname = os.path.basename(relative_path.replace("\\", "/"))
        candidate = os.path.join(SHARED_DIRECT_POST_DIR, fname)
        if os.path.isfile(candidate):
            return candidate
        return normalize_fs_path(relative_path)

    raise HTTPException(status_code=400, detail="Unknown share source type")


def _library_drive_source(share: dict) -> dict | None:
    if share.get("source_type") not in ("shared", "reel_shared"):
        return None
    source_key = str(share.get("source_key") or "")
    local_folder_id = (
        source_key[len("local_drive_"):]
        if source_key.startswith("local_drive_")
        else None
    )
    for entry in get_shared_dirs():
        if entry.get("type") != "google_drive" and entry.get("kind") != "google_drive":
            continue
        if entry.get("id") == source_key:
            return entry
        if local_folder_id and entry.get("drive_folder_id") == local_folder_id:
            return entry
    return None


async def _library_drive_metadata(share: dict) -> tuple[str, dict] | None:
    entry = _library_drive_source(share)
    if not entry:
        return None
    try:
        from core.google_drive import ensure_descendant, folder_id_from_link

        root_id = str(entry.get("drive_folder_id") or folder_id_from_link(entry.get("path") or ""))
        relative_path = str(share.get("relative_path") or "").replace("\\", "/").strip("/")
        file_id = relative_path.split("/", 1)[0]
        if not file_id:
            raise HTTPException(status_code=404, detail="Google Drive file not found")
        metadata = await asyncio.to_thread(ensure_descendant, root_id, file_id)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Google Drive file is not available") from exc
    if share.get("is_library_reel"):
        video_extensions = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".3gp", ".m4v", ".wmv"}
        filename = relative_path.split("/", 1)[-1]
        mime_type = str(metadata.get("mimeType") or "").lower()
        is_video = (
            mime_type.startswith("video/")
            or (
                mime_type in ("", "application/octet-stream", "binary/octet-stream")
                and os.path.splitext(filename)[1].lower() in video_extensions
            )
        )
        if not is_video:
            raise HTTPException(status_code=404, detail="Google Drive video is not available")
    return file_id, metadata


@router.get("/feed")
@router.get("/api/feed")
async def get_feed(
    device_id: str,
    offset: int = 0,
    limit: int = 50,
    sort_by: str = "date",
    sort_dir: str = "desc",
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    # Feed assembly is synchronous PostgreSQL work.  Offload it so a slow
    # social scroll cannot pin this Uvicorn event loop and stall upload I/O.
    safe_sort_by = sort_by if isinstance(sort_by, str) else "date"
    safe_sort_dir = sort_dir if isinstance(sort_dir, str) else "desc"
    posts, has_more, total = await asyncio.to_thread(
        feed_service.build_unified_feed, device_id, offset, limit, safe_sort_by, safe_sort_dir
    )
    _schedule_feed_thumbnail_warm(posts, offset=offset)
    norm_sort_by = safe_sort_by if safe_sort_by in ("date", "name", "type", "size") else "date"
    norm_sort_dir = "asc" if (safe_sort_dir or "desc").lower() == "asc" else "desc"
    return {
        "items": posts,
        "has_more": has_more,
        "total": total,
        "sort_by": norm_sort_by,
        "sort_dir": norm_sort_dir,
    }


@router.get("/api/shared/list")
@router.get("/shared/list")
async def list_shared_folders(
    device_id: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    all_dirs = get_shared_dirs()

    async def source_for(entry: dict) -> dict:
        label = entry.get("label")
        if entry.get("type") == "google_drive" and str(label or "").strip().casefold() in ("", "google drive folder"):
            try:
                from core.google_drive import folder_id_from_link, folder_name
                folder_id = entry.get("drive_folder_id") or folder_id_from_link(entry.get("path", ""))
                label = await asyncio.to_thread(folder_name, folder_id) or label
            except Exception:
                pass
        label = label or entry.get("path") or entry["id"]
        return {
            "id": entry["id"],
            "label": label,
            "type": entry.get("type"),
            "drive_folder_id": entry.get("drive_folder_id"),
            "drive_link": entry.get("path") if entry.get("type") == "google_drive" else None,
        }

    if not device_id:
        sources = await asyncio.gather(*(source_for(d) for d in all_dirs if d.get("id")))
        return {"sources": sources, "shared_dirs": all_dirs}

    accessible = []
    for entry in all_dirs:
        tags = entry.get("device_ids", ["all"])
        if not tags or "all" in tags or device_id in tags:
            accessible.append(entry)
    sources = await asyncio.gather(*(source_for(d) for d in accessible if d.get("id")))
    return {"sources": sources, "shared_dirs": accessible}


@router.get("/api/share/devices")
@router.get("/share/devices")
async def list_share_target_devices(
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    devices = social_repo.get_share_target_devices(device_id)
    for d in devices:
        d["display_name"] = feed_service.format_display_name(d.get("username"), d.get("device_name"))
    return {"devices": devices}


@router.post("/api/media/{media_id}/react")
@router.post("/media/{media_id}/react")
async def react_media(
    media_id: int,
    body: ReactRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, body.source_id, device_repo.verify_device_token)
    res = social_repo.toggle_reaction(media_id, body.source_id, body.emoji.strip(), scope=body.scope)
    try:
        from services.ws_service import ws_service
        owner_ids = social_repo.get_media_owner_device_ids(media_id)
        share_group_id = social_repo.get_media_share_group_id(media_id)
        actor_name = device_repo.get_device_display_name(body.source_id, fallback=body.source_id)
        ws_service.notify_new_reaction(
            media_id=media_id,
            reaction=res.get("emoji", body.emoji.strip()),
            device_id=body.source_id,
            counts=res.get("counts", {}),
            scope=body.scope,
            action=res.get("action", "added"),
            owner_device_ids=owner_ids,
            group_id=share_group_id,
            actor_name=actor_name,
        )
    except Exception:
        pass
    return res


@router.get("/api/media/{media_id}/reactions")
@router.get("/media/{media_id}/reactions")
async def get_media_reactions(
    media_id: int,
    device_id: str | None = None,
    scope: str = Query("post"),
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    res = social_repo.get_media_reactions(media_id, scope=scope)
    for r in res.get("reactions", []):
        r["display_name"] = feed_service.format_display_name(r.get("username"), r.get("device_name")) or r["source_id"]
        r["is_own"] = device_id is not None and r["source_id"] == device_id
    return res


@router.get("/api/media/{media_id}/comments")
@router.get("/media/{media_id}/comments")
async def list_comments(
    media_id: int,
    device_id: str | None = None,
    scope: str = Query("post"),
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    comments = social_repo.get_comments_for_media(media_id, scope=scope)
    is_creator = social_repo.is_media_or_post_creator(media_id, device_id) if device_id else False
    for c in comments:
        c["is_own"] = device_id is not None and c["source_id"] == device_id
        c["can_delete"] = c["is_own"] or is_creator
        c["display_name"] = feed_service.format_display_name(c.get("username"), c.get("device_name"))
    return {"comments": comments}


@router.post("/api/media/{media_id}/comments")
@router.post("/media/{media_id}/comments")
async def add_comment(
    media_id: int,
    body: CommentRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, body.source_id, device_repo.verify_device_token)
    text = (body.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Comment cannot be empty")
    parent_id = body.parent_comment_id
    parent_author_id: str | None = None
    if parent_id is not None:
        parent = social_repo.get_comment_by_id(parent_id)
        if not parent or int(parent.get("media_id", -1)) != int(media_id):
            raise HTTPException(status_code=400, detail="Invalid parent comment")
        parent_scope = (parent.get("scope") or "post").strip().lower()
        req_scope = (body.scope or "post").strip().lower()
        if parent_scope != req_scope:
            raise HTTPException(status_code=400, detail="Parent comment belongs to a different thread")
        # Notify the specific comment author being replied to before flattening to the root thread.
        parent_author_id = str(parent.get("source_id") or "").strip() or None
        # Flatten nesting to 1 level by anchoring replies on the root comment.
        if parent.get("parent_comment_id") is not None:
            parent_id = int(parent["parent_comment_id"])
    comment = social_repo.add_comment(
        media_id,
        body.source_id,
        text[:2000],
        scope=body.scope,
        parent_comment_id=parent_id,
    )
    comment["is_own"] = True
    comment["can_delete"] = True
    comment["display_name"] = feed_service.format_display_name(comment.get("username"), comment.get("device_name")) or body.source_id

    try:
        from services.ws_service import ws_service
        total_comments = social_repo.get_comment_counts_for_media_ids([media_id], scope=body.scope).get(media_id, 0)
        owner_ids = social_repo.get_media_owner_device_ids(media_id)
        share_group_id = social_repo.get_media_share_group_id(media_id)
        ws_service.notify_new_comment(
            media_id=media_id,
            comment=text[:2000],
            device_id=body.source_id,
            total_comments=total_comments,
            scope=body.scope,
            comment_id=comment.get("id"),
            parent_comment_id=parent_id,
            owner_device_ids=owner_ids,
            parent_comment_author_id=parent_author_id,
            group_id=share_group_id,
            actor_name=comment.get("display_name") or body.source_id,
        )
    except Exception:
        pass

    return comment



@router.post("/api/comments/{comment_id}/delete")
@router.post("/comments/{comment_id}/delete")
async def delete_comment(
    comment_id: int,
    body: CommentDeleteRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, body.source_id, device_repo.verify_device_token)
    ok = social_repo.delete_comment(comment_id, body.source_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Comment not found or not yours")
    return {"ok": True}


@router.post("/api/share/create")
@router.post("/share/create")
async def create_share_post(
    body: CreateShareRequest,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, body.shared_by_device_id, device_repo.verify_device_token)
    if not body.items:
        raise HTTPException(status_code=400, detail="No items to share")
    if not body.target_device_ids:
        raise HTTPException(status_code=400, detail="No target devices")

    # Persist rewind reel videos from the transient cache into a durable shared
    # location so the feed post survives server restarts and cache clears.
    # This mirrors the identical logic in upload.py's create_share endpoint
    # (which the desktop app uses) but must live here too because the v1 router
    # is registered first and handles POST /api/share/create in Docker.
    persisted_paths: list[str] = []
    try:
        for it in body.items:
            if it.source_type != "rewind":
                continue
            # relative_path for rewind items is "YEAR-MONTH" (e.g. "2026-8")
            year_str, _, month_str = it.relative_path.partition("-")
            try:
                year_val = int(year_str)
                month_val = int(month_str) if month_str else None
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid rewind reel path format")

            live_path = await asyncio.to_thread(
                rewind.get_rewind_path, it.source_key, year_val, month_val
            )
            if not live_path or not os.path.isfile(live_path):
                raise HTTPException(status_code=404, detail="Reel not ready — generate it first")

            dest_path = os.path.join(SHARED_REWIND_DIR, f"{uuid.uuid4().hex}.mp4")
            await asyncio.to_thread(shutil.copy2, live_path, dest_path)
            persisted_paths.append(dest_path)

            # Store only the basename so _resolve_share_path works regardless of
            # which absolute path APP_DATA_DIR is mounted at in Docker.
            it.relative_path = os.path.basename(dest_path)
            it.source_type = "rewind_shared"
            # Record the real file size — the client sends 0 because it does not
            # know the server-generated video's size.
            try:
                st = os.stat(dest_path)
                it.size = st.st_size
                it.modified_time = int(st.st_mtime)
            except OSError:
                pass
    except HTTPException:
        for p in persisted_paths:
            try:
                os.remove(p)
            except OSError:
                pass
        raise
    except Exception as exc:
        for p in persisted_paths:
            try:
                os.remove(p)
            except OSError:
                pass
        raise HTTPException(status_code=500, detail=f"Failed to persist rewind reel: {exc}") from exc

    items = [it.model_dump() for it in body.items]
    res = social_repo.create_device_share(
        body.shared_by_device_id,
        body.target_device_ids,
        body.caption,
        items,
        body.post_kind,
        body.post_title,
    )
    # Only clean up persisted reel files on an explicit failure.
    # Previously this checked `res.get("ok")` which is absent in the Postgres
    # response shape, causing the reel to be deleted right after a successful share.
    if res.get("ok") is False:
        for p in persisted_paths:
            try:
                os.remove(p)
            except OSError:
                pass
    try:
        from services.ws_service import ws_service
        shared_by = device_repo.get_device_display_name(body.shared_by_device_id)
        # Accept both "group_id" (SQLite) and "share_group_id" (legacy Postgres) keys.
        group_id = res.get("group_id") or res.get("share_group_id") or ""
        ws_service.notify_new_share(
            target_device_ids=body.target_device_ids,
            group_id=group_id,
            caption=body.caption,
            shared_by=shared_by,
            shared_by_device_id=body.shared_by_device_id,
            post_kind=body.post_kind,
        )
    except Exception:
        pass
    return res



@router.post("/api/share/direct-post/create")
@router.post("/share/direct-post/create")
async def create_direct_post(
    request: Request,
    authorization: str = Header(None),
    token: str = Query(None),
):
    content_type = (request.headers.get("content-type") or "").lower()
    raw_files_data: list[tuple[str, bytes, tuple[float, float] | None]] = []
    file_paths: list[str] = []

    if "application/json" in content_type:
        body = await request.json()
        shared_by_device_id = str(body.get("shared_by_device_id") or "")
        targets = body.get("target_device_ids") or []
        caption = str(body.get("caption") or "").strip()[:2000]
        for p in (body.get("file_paths") or []):
            if isinstance(p, str) and p.strip():
                file_paths.append(p.strip())
        json_files = body.get("files") or []
        if len(json_files) + len(file_paths) > DIRECT_POST_MAX_FILES:
            raise HTTPException(status_code=400, detail=f"Too many files (max {DIRECT_POST_MAX_FILES})")
        for idx, file_obj in enumerate(json_files):
            if isinstance(file_obj, str) and file_obj.strip():
                file_paths.append(file_obj.strip())
                continue
            if isinstance(file_obj, dict):
                if file_obj.get("path"):
                    file_paths.append(str(file_obj["path"]).strip())
                    continue
                fname = str(file_obj.get("name") or f"file_{idx + 1}")
                b64_str = file_obj.get("base64") or file_obj.get("data") or ""
                if "," in b64_str:
                    b64_str = b64_str.split(",", 1)[1]
                trim_range: tuple[float, float] | None = None
                if file_obj.get("trim_start") is not None or file_obj.get("trim_end") is not None:
                    try:
                        trim_range = validate_trim_range(
                            file_obj.get("trim_start"),
                            file_obj.get("trim_end"),
                        )
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=f"Invalid trim range for {fname}: {exc}")
                if b64_str:
                    # Reject obviously oversized payloads before allocating decoded bytes.
                    max_b64_len = ((DIRECT_POST_MAX_FILE_BYTES + 2) // 3) * 4 + 1024
                    if len(b64_str) > max_b64_len:
                        raise HTTPException(status_code=413, detail=f"{fname} exceeds the 100 MB limit")
                    try:
                        decoded_bytes = base64.b64decode(b64_str)
                    except Exception:
                        raise HTTPException(status_code=400, detail=f"Invalid base64 payload for {fname}")
                    if len(decoded_bytes) > DIRECT_POST_MAX_FILE_BYTES:
                        raise HTTPException(status_code=413, detail=f"{fname} exceeds the 100 MB limit")
                    raw_files_data.append((fname, decoded_bytes, trim_range))
    else:
        form = await request.form()
        shared_by_device_id = str(form.get("shared_by_device_id") or "")
        target_raw = form.get("target_device_ids")
        targets = json.loads(target_raw) if isinstance(target_raw, str) else (target_raw or [])
        caption = str(form.get("caption") or "").strip()[:2000]

        trim_meta_map: dict[str, dict] = {}
        trim_meta_raw = form.get("trim_meta")
        if isinstance(trim_meta_raw, str) and trim_meta_raw.strip():
            try:
                parsed_tm = json.loads(trim_meta_raw)
                if isinstance(parsed_tm, dict):
                    trim_meta_map = parsed_tm
            except Exception:
                raise HTTPException(status_code=400, detail="Invalid trim_meta JSON")

        file_paths_raw = form.get("file_paths")
        if file_paths_raw:
            try:
                parsed_fp = json.loads(file_paths_raw)
                if isinstance(parsed_fp, list):
                    file_paths.extend([str(p).strip() for p in parsed_fp if str(p).strip()])
                elif isinstance(parsed_fp, str) and parsed_fp.strip():
                    file_paths.append(parsed_fp.strip())
            except Exception:
                file_paths.append(str(file_paths_raw).strip())
        for fp in form.getlist("file_paths"):
            if isinstance(fp, str) and fp.strip() and fp.strip() not in file_paths:
                file_paths.append(fp.strip())

        uploads = form.getlist("files")
        if len(uploads) + len(file_paths) > DIRECT_POST_MAX_FILES:
            raise HTTPException(status_code=400, detail=f"Too many files (max {DIRECT_POST_MAX_FILES})")
        for idx, upload in enumerate(uploads):
            if hasattr(upload, "read"):
                content = await upload.read()
                original_name = getattr(upload, "filename", None) or f"file_{idx + 1}"
            elif isinstance(upload, bytes):
                content = upload
                original_name = f"file_{idx + 1}"
            else:
                continue
            if len(content) > DIRECT_POST_MAX_FILE_BYTES:
                raise HTTPException(status_code=413, detail=f"{original_name} exceeds the 100 MB limit")
            trim_range = None
            tm_entry = trim_meta_map.get(str(idx)) or trim_meta_map.get(original_name)
            if isinstance(tm_entry, dict) and (tm_entry.get("start") is not None or tm_entry.get("end") is not None):
                try:
                    trim_range = validate_trim_range(tm_entry.get("start"), tm_entry.get("end"))
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail=f"Invalid trim range for {original_name}: {exc}")
            if content:
                raw_files_data.append((original_name, content, trim_range))

    verify_api_key_or_device_token(authorization, token, shared_by_device_id, device_repo.verify_device_token)
    if not raw_files_data and not file_paths:
        raise HTTPException(status_code=400, detail="No files or file paths provided")
    if not targets:
        raise HTTPException(status_code=400, detail="No target devices")

    persisted_paths = []
    share_items = []
    try:
        # 1. Server file path references — instant, zero copy
        for raw_p in file_paths:
            p_str = str(raw_p).strip()
            if not p_str:
                continue
            norm_p = normalize_fs_path(p_str)
            if not os.path.exists(norm_p):
                norm_p = os.path.abspath(p_str)
            if os.path.isdir(norm_p):
                with os.scandir(norm_p) as it:
                    for entry in it:
                        if entry.is_file(follow_symlinks=False):
                            try:
                                st = entry.stat()
                                share_items.append({
                                    "source_type": "desktop",
                                    "source_key": shared_by_device_id or "desktop-server",
                                    "relative_path": entry.path,
                                    "size": st.st_size,
                                    "modified_time": int(st.st_mtime),
                                })
                            except (OSError, PermissionError):
                                continue
                continue
            if not os.path.isfile(norm_p):
                raise HTTPException(status_code=404, detail=f"File not found on server: {p_str}")
            st = os.stat(norm_p)
            share_items.append({
                "source_type": "desktop",
                "source_key": shared_by_device_id or "desktop-server",
                "relative_path": p_str,
                "size": st.st_size,
                "modified_time": int(st.st_mtime),
            })

        # 2. Uploaded file contents — write to SHARED_DIRECT_POST_DIR (trimming videos if requested)
        for idx, (orig_name, content, trim_range) in enumerate(raw_files_data):
            safe_name = os.path.basename(str(orig_name).replace("\\", "/")) or f"file_{idx + 1}"
            _, ext = os.path.splitext(safe_name)
            ext = ext.lower() if ext else ".bin"
            dest = os.path.join(SHARED_DIRECT_POST_DIR, f"{uuid.uuid4().hex}{ext}")
            with open(dest, "wb") as f:
                f.write(content)
            final_path = dest
            final_size = len(content)

            if trim_range is not None and ext in VIDEO_EXTENSIONS:
                trimmed_dest = os.path.join(SHARED_DIRECT_POST_DIR, f"{uuid.uuid4().hex}.mp4")
                try:
                    await asyncio.to_thread(
                        trim_video_file,
                        dest,
                        trimmed_dest,
                        trim_range[0],
                        trim_range[1],
                    )
                except RuntimeError as exc:
                    try:
                        os.remove(dest)
                    except OSError:
                        pass
                    raise HTTPException(status_code=422, detail=str(exc))
                try:
                    os.remove(dest)
                except OSError:
                    pass
                final_path = trimmed_dest
                final_size = os.path.getsize(trimmed_dest)

            persisted_paths.append(final_path)
            share_items.append({
                "source_type": "direct_post_shared",
                "source_key": shared_by_device_id,
                "relative_path": final_path,
                "size": final_size,
                "modified_time": int(time.time()),
            })

        if not share_items:
            raise HTTPException(status_code=400, detail="No valid items to share")

        res = social_repo.create_device_share(
            shared_by_device_id,
            targets,
            caption or None,
            share_items,
        )
        try:
            from services.ws_service import ws_service
            server_name = device_repo.get_device_display_name(shared_by_device_id)
            group_id = res.get("group_id") or res.get("share_group_id") or ""
            ws_service.notify_new_share(
                target_device_ids=targets,
                group_id=group_id,
                caption=caption or None,
                shared_by=server_name,
                shared_by_device_id=shared_by_device_id,
            )
        except Exception:
            pass
        return res
    except Exception:
        for p in persisted_paths:
            try:
                os.remove(p)
            except OSError:
                pass
        raise


@router.post("/api/share/quiz/create")
@router.post("/share/quiz/create")
async def create_quiz_post(
    request: Request,
    authorization: str = Header(None),
    token: str = Query(None),
):
    body = await request.json()
    shared_by_device_id = str(body.get("shared_by_device_id") or "")
    targets = body.get("target_device_ids") or []
    caption = str(body.get("caption") or "")
    score = int(body.get("score", 0))
    total = int(body.get("total", 0))
    quiz_data = body.get("quiz_data") or {}
    images_b64 = body.get("images_base64") or []

    verify_api_key_or_device_token(authorization, token, shared_by_device_id, device_repo.verify_device_token)
    if not images_b64:
        raise HTTPException(status_code=400, detail="No quiz images provided")
    if not targets:
        raise HTTPException(status_code=400, detail="No target devices")

    group_id = str(uuid.uuid4())
    persisted_paths = []
    share_items = []
    try:
        meta_path = os.path.join(SHARED_QUIZ_DIR, f"{group_id}.json")
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump({"score": score, "total": total, "items": quiz_data.get("items", [])}, f)

        for img_str in images_b64:
            if "," in img_str:
                img_str = img_str.split(",", 1)[1]
            content = base64.b64decode(img_str)
            dest = os.path.join(SHARED_QUIZ_DIR, f"{uuid.uuid4().hex}.png")
            with open(dest, "wb") as f:
                f.write(content)
            persisted_paths.append(dest)
            share_items.append({
                "source_type": "quiz_shared",
                "source_key": shared_by_device_id,
                "relative_path": dest,
                "size": len(content),
                "modified_time": int(time.time()),
            })

        return social_repo.create_device_share(
            shared_by_device_id,
            targets,
            caption.strip() or None,
            share_items,
            "quiz",
            f"{score}/{total}",
            group_id,
        )
    except Exception:
        for p in persisted_paths:
            try:
                os.remove(p)
            except OSError:
                pass
        try:
            os.remove(os.path.join(SHARED_QUIZ_DIR, f"{group_id}.json"))
        except OSError:
            pass
        raise


@router.get("/api/share/group/{group_id}/targets")
@router.get("/share/group/{group_id}/targets")
async def get_share_group_targets(
    group_id: str,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    targets = social_repo.get_share_targets_for_group(group_id, device_id)
    for t in targets:
        t["display_name"] = feed_service.format_display_name(t.get("username"), t.get("device_name"))
    return {"targets": targets}


@router.post("/api/share/group/{group_id}/delete")
@router.post("/share/group/{group_id}/delete")
async def delete_share_group(
    group_id: str,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    ok = social_repo.delete_device_share_group(group_id, device_id)
    if not ok:
        raise HTTPException(status_code=403, detail="Not authorized or group not found")
    return {"ok": True}


@router.post("/api/share/group/{group_id}/remove_target")
@router.post("/share/group/{group_id}/remove_target")
async def remove_share_group_target(
    group_id: str,
    body: RemoveTargetRequest,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    ok = social_repo.remove_share_group_target(group_id, body.device_id, device_id)
    if not ok:
        raise HTTPException(status_code=403, detail="Not authorized or group not found")
    return {"ok": True}


@router.post("/api/share/group/{group_id}/add_target")
@router.post("/share/group/{group_id}/add_target")
async def add_share_group_target(
    group_id: str,
    body: AddTargetRequest,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    ok = social_repo.add_share_group_targets(group_id, [body.device_id], device_id)
    if not ok:
        raise HTTPException(status_code=403, detail="Not authorized or group not found")
    return {"ok": True}


@router.post("/api/share/group/{group_id}/edit_caption")
@router.post("/share/group/{group_id}/edit_caption")
async def edit_share_group_caption(
    group_id: str,
    body: EditCaptionRequest,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    caption = (body.caption or "").strip() or None
    ok = social_repo.edit_device_share_group_caption(group_id, device_id, caption)
    if not ok:
        raise HTTPException(status_code=403, detail="Not authorized or group not found")
    return {"ok": True, "caption": caption}


@router.post("/api/share/{share_id}/delete")
@router.post("/share/{share_id}/delete")
async def delete_share_by_id(
    share_id: int,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    ok = social_repo.delete_device_share(share_id, device_id)
    if not ok:
        raise HTTPException(status_code=403, detail="Not authorized or share not found")
    return {"ok": True}


@router.post("/api/share/{share_id}/remove_target")
@router.post("/share/{share_id}/remove_target")
async def remove_share_target(
    share_id: int,
    body: RemoveTargetRequest,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    ok = social_repo.remove_share_target(share_id, body.device_id, device_id)
    if not ok:
        raise HTTPException(status_code=403, detail="Not authorized or share not found")
    return {"ok": True}


@router.get("/api/share/{share_id}/download")
@router.get("/share/{share_id}/download")
async def download_share_item(
    share_id: int,
    request: Request,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    share = _authorize_share_access(share_id, device_id)
    drive_file = await _library_drive_metadata(share)
    if drive_file:
        from api.v1.files import _drive_media_response
        file_id, metadata = drive_file
        return await asyncio.to_thread(_drive_media_response, file_id, request, metadata)
    path = _resolve_share_path(share)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="File not found")
    return preview_service.stream_file_range(path, request)


@router.get("/api/share/{share_id}/preview")
@router.get("/share/{share_id}/preview")
async def preview_share_item(
    share_id: int,
    request: Request,
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    share = _authorize_share_access(share_id, device_id)
    drive_file = await _library_drive_metadata(share)
    if drive_file:
        import re
        from api.v1.files import _drive_media_response, _fetch_drive_thumbnail
        file_id, metadata = drive_file
        mime = str(metadata.get("mimeType") or "").lower()
        rel_path = str(share.get("relative_path") or "").lower()
        if (
            mime in ("image/heic", "image/heif", "image/tiff", "image/x-tiff")
            or rel_path.endswith((".heic", ".heif", ".tif", ".tiff"))
        ):
            thumbnail_url = metadata.get("thumbnailLink")
            if thumbnail_url:
                candidates = [re.sub(r"=s\d+$", "=s2048", thumbnail_url), thumbnail_url]
                for candidate in candidates:
                    try:
                        content, media_type = await asyncio.to_thread(_fetch_drive_thumbnail, candidate)
                        if content and str(media_type or "").lower().startswith("image/"):
                            return StreamingResponse(
                                iter([content]), media_type=media_type,
                                headers={"Cache-Control": "private, max-age=3600"},
                            )
                    except Exception:
                        continue
        return await asyncio.to_thread(_drive_media_response, file_id, request, metadata)
    path = _resolve_share_path(share)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="File not found")
    direct_video = share.get("source_type") in ("rewind", "rewind_shared")
    return await preview_service.build_media_preview_response(path, request, direct_video=direct_video)


@router.get("/api/share/{share_id}/thumbnail")
@router.get("/share/{share_id}/thumbnail")
async def thumbnail_share_item(
    share_id: int,
    device_id: str,
    size: str | None = None,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    share = _authorize_share_access(share_id, device_id)
    raw_size = size if isinstance(size, str) else ""
    variant = "feed" if raw_size.strip().lower() == "feed" else None
    drive_file = await _library_drive_metadata(share)
    if drive_file:
        import re
        import urllib.parse
        from api.v1.files import _drive_media_response, _fetch_drive_thumbnail
        file_id, metadata = drive_file
        mime = str(metadata.get("mimeType") or "").lower()
        thumbnail_url = metadata.get("thumbnailLink")
        target_dim = 1600 if variant == "feed" else 800
        candidates: list[str] = []
        if thumbnail_url:
            sized = re.sub(r"=s\d+$", f"=s{target_dim}", thumbnail_url)
            if sized != thumbnail_url:
                candidates.append(sized)
            candidates.append(thumbnail_url)
        candidates.append(
            f"https://drive.google.com/thumbnail?id={urllib.parse.quote(file_id, safe='')}&sz=w{target_dim}"
        )
        for candidate in candidates:
            try:
                content, media_type = await asyncio.to_thread(_fetch_drive_thumbnail, candidate)
                if content and str(media_type or "").lower().startswith("image/"):
                    return StreamingResponse(
                        iter([content]), media_type=media_type,
                        headers={"Cache-Control": "private, max-age=3600"},
                    )
            except Exception:
                continue
        rel_lower = str(share.get("relative_path") or "").lower()
        is_image = mime.startswith("image/") or (
            mime in ("", "application/octet-stream", "binary/octet-stream")
            and rel_lower.endswith((".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif", ".avif"))
        )
        if is_image:
            return await asyncio.to_thread(_drive_media_response, file_id, request=Request({"type": "http", "method": "GET", "path": "/", "headers": []}), metadata=metadata)
        raise HTTPException(status_code=404, detail="Google Drive thumbnail is not available")
    path = _resolve_share_path(share)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="File not found")
    # ffmpeg/Pillow must not block the uvicorn event loop (critical under Gunicorn).
    return await asyncio.to_thread(thumbnail_service.get_thumbnail_response, path, variant=variant)


@router.get("/api/notifications/pending")
@router.get("/notifications/pending")
async def get_pending_notifications(
    device_id: str,
    authorization: str = Header(None),
    token: str = Query(None),
):
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    posts = social_repo.get_unseen_share_notifications(device_id)
    for p in posts:
        sharer_id = p.get("shared_by_device_id")
        if sharer_id == "desktop-server":
            server_name = device_repo.get_device_display_name("desktop-server")
            p["shared_by"] = server_name
            p["shared_by_name"] = server_name
            p["shared_by_device_name"] = server_name
            p["device_name"] = server_name
        else:
            disp = feed_service.format_display_name(p.get("shared_by_username"), p.get("shared_by_name"))
            name_val = disp if disp and disp != "Unknown device" else device_repo.get_device_display_name(sharer_id, fallback=sharer_id or "Nearby Device")
            p["shared_by"] = name_val
            p["shared_by_name"] = p.get("shared_by_name") or name_val
            p["shared_by_device_name"] = p.get("shared_by_device_name") or name_val
            p["device_name"] = p.get("device_name") or name_val
    return {"posts": posts}


@router.post("/api/notifications/seen")
@router.post("/notifications/seen")
async def mark_notifications_seen(
    request: Request,
    authorization: str = Header(None),
    token: str = Query(None),
):
    body = await request.json()
    device_id = str(body.get("device_id") or "")
    group_ids = body.get("group_ids") or []
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    social_repo.mark_share_notifications_seen(device_id, group_ids)
    return {"ok": True}
