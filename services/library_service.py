"""services/library_service.py — Phone Backup Library Filtering, Removal & Deletion."""

from __future__ import annotations

import os
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable

from core.exceptions import StoragePathTraversalError
from repositories import device_repo, file_repo
from services import places_trips_cache
from state import add_log
from storage.local import LocalStorageBackend
from storage.manager import get_storage


def _normalize_rel_path(path: str | None) -> str:
    parts = [seg for seg in str(path or "").replace("\\", "/").split("/") if seg and seg not in (".", "..")]
    return "/".join(parts)


def _build_disk_exists_checker(device_id: str, prefix: str = "") -> Callable[[str], bool]:
    """Return a fast per-device predicate checking if a relative path exists on disk.

    For local storage, walks the target directory tree once instead of issuing
    thousands of sequential stat calls (critical on Windows/Docker bind mounts),
    and falls back to ``os.path.isfile`` only for paths not seen in the walk
    (preserving case-insensitive mount and symlink semantics).
    """
    storage = get_storage()
    if isinstance(storage, LocalStorageBackend):
        device_root = os.path.abspath(storage._get_root(device_id))
        if not os.path.isdir(device_root):
            return lambda _rel_path: False

        norm_prefix = _normalize_rel_path(prefix)
        scan_root = device_root
        if norm_prefix:
            try:
                safe_prefix = storage.sanitize_path(norm_prefix)
                candidate = os.path.abspath(os.path.join(device_root, safe_prefix))
                if os.path.commonpath([device_root, candidate]) == device_root:
                    scan_root = candidate
            except Exception:
                scan_root = device_root

        existing_paths: set[str] = set()
        if os.path.isdir(scan_root):
            for dirpath, _, filenames in os.walk(scan_root):
                rel_dir = os.path.relpath(dirpath, device_root).replace("\\", "/")
                if rel_dir == ".":
                    rel_dir = ""
                for fname in filenames:
                    existing_paths.add(f"{rel_dir}/{fname}" if rel_dir else fname)

        def _local_exists(rel_path: str) -> bool:
            try:
                safe_rel = storage.sanitize_path(rel_path)
                if safe_rel.replace("\\", "/") in existing_paths:
                    return True
                full_path = os.path.abspath(os.path.join(device_root, safe_rel))
                if os.path.commonpath([device_root, full_path]) != device_root:
                    return False
                return os.path.isfile(full_path)
            except Exception:
                return False

        return _local_exists

    def _backend_exists(rel_path: str) -> bool:
        try:
            return bool(storage.exists(rel_path, device_id=device_id))
        except Exception:
            return False

    return _backend_exists


def list_device_files(device_id: str, prefix: str = "", missing_only: bool = False) -> list[dict[str, Any]]:
    """List backed-up files for a device, optionally filtered to entries missing on disk."""
    files = file_repo.get_files_for_device(device_id, prefix)
    norm_prefix = _normalize_rel_path(prefix)
    if norm_prefix:
        prefix_slash = f"{norm_prefix}/"
        files = [
            item for item in files
            if _normalize_rel_path(item.get("path")) == norm_prefix
            or _normalize_rel_path(item.get("path")).startswith(prefix_slash)
        ]

    if not missing_only:
        return files

    exists_on_disk = _build_disk_exists_checker(device_id, prefix=norm_prefix)
    missing: list[dict[str, Any]] = []
    for item in files:
        rel_path = item.get("path") or ""
        if rel_path and not exists_on_disk(rel_path):
            row = dict(item)
            row["missing_on_disk"] = True
            missing.append(row)
    return missing


def browse_device_files(
    device_id: str,
    prefix: str = "",
    missing_only: bool = False,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Browse folders and files for a device, optionally filtered to missing-on-disk items."""
    norm_prefix = _normalize_rel_path(prefix)
    norm_prefix_slash = f"{norm_prefix}/" if norm_prefix else ""
    if not missing_only:
        return file_repo.get_files_browse(device_id, norm_prefix_slash)

    missing_rows = list_device_files(device_id, prefix=norm_prefix, missing_only=True)
    prefix_len = len(norm_prefix_slash)
    folders: dict[str, dict[str, Any]] = {}
    files: list[dict[str, Any]] = []

    for row in missing_rows:
        path = _normalize_rel_path(row.get("path"))
        if not path:
            continue
        if norm_prefix_slash and not path.startswith(norm_prefix_slash):
            continue
        rest = path[prefix_len:]
        if not rest:
            continue
        slash_idx = rest.find("/")
        if slash_idx == -1:
            files.append(row)
        else:
            folder_name = rest[:slash_idx]
            if not folder_name:
                continue
            entry = folders.setdefault(
                folder_name,
                {
                    "name": folder_name,
                    "path": norm_prefix_slash + folder_name,
                    "file_count": 0,
                    "total_size": 0,
                },
            )
            entry["file_count"] += 1
            entry["total_size"] += int(row.get("size") or 0)

    return list(folders.values()), files


def search_device_files(
    device_id: str,
    query: str,
    category: str = "all",
    limit: int = 100,
    missing_only: bool = False,
) -> list[dict[str, Any]]:
    """Search backed-up files for a device, optionally filtered to missing-on-disk items."""
    safe_limit = max(1, min(int(limit or 100), 500))
    if not missing_only:
        return file_repo.search_files_for_device(device_id, query, category, safe_limit)

    rows = file_repo.search_files_for_device(device_id, query, category, limit=None)
    exists_on_disk = _build_disk_exists_checker(device_id)
    matched: list[dict[str, Any]] = []
    for row in rows:
        rel_path = row.get("path") or ""
        if rel_path and not exists_on_disk(rel_path):
            item = dict(row)
            item["missing_on_disk"] = True
            matched.append(item)
            if len(matched) >= safe_limit:
                break
    return matched


def _prune_empty_local_dirs(device_root: str, candidate_dirs: set[str]) -> None:
    """Remove empty subdirectories beneath device_root without touching device_root itself."""
    norm_root = os.path.abspath(device_root)
    for start_dir in sorted(candidate_dirs, key=len, reverse=True):
        cur = os.path.abspath(start_dir)
        while cur != norm_root:
            try:
                if os.path.commonpath([norm_root, cur]) != norm_root:
                    break
            except ValueError:
                break
            try:
                if os.path.isdir(cur):
                    os.rmdir(cur)
                else:
                    break
            except OSError:
                break
            cur = os.path.dirname(cur)


def remove_or_delete_device_files(
    device_id: str,
    paths: list[str] | None = None,
    folders: list[str] | None = None,
    *,
    delete_disk: bool = False,
    missing_only: bool = False,
) -> dict[str, Any]:
    """Remove DB records (soft remove) or delete both disk files and DB records (hard delete)."""
    matched_rows = file_repo.list_device_files_by_paths_or_folders(
        device_id,
        paths=paths,
        folders=folders,
    )
    if missing_only and matched_rows:
        exists_on_disk = _build_disk_exists_checker(device_id)
        matched_rows = [r for r in matched_rows if r.get("path") and not exists_on_disk(r["path"])]

    target_paths = [r["path"] for r in matched_rows if r.get("path")]

    deleted_from_disk = 0
    failed_disk_paths: list[str] = []
    db_delete_paths = list(target_paths)

    if delete_disk:
        storage = get_storage()
        if isinstance(storage, LocalStorageBackend):
            device_root = os.path.abspath(storage._get_root(device_id))
            parent_dirs: set[str] = set()
            for folder in folders or []:
                norm_folder = str(folder or "").replace("\\", "/").strip("/")
                if norm_folder:
                    try:
                        safe_folder = storage.sanitize_path(norm_folder)
                        folder_full = os.path.abspath(os.path.join(device_root, safe_folder))
                        if os.path.commonpath([device_root, folder_full]) == device_root:
                            parent_dirs.add(folder_full)
                    except Exception:
                        pass

            failed_set: set[str] = set()
            for rel_path in target_paths:
                try:
                    safe_rel = storage.sanitize_path(rel_path)
                    full_path = os.path.abspath(os.path.join(device_root, safe_rel))
                    if os.path.commonpath([device_root, full_path]) != device_root:
                        raise StoragePathTraversalError(f"Invalid path: {rel_path}")
                    parent_dirs.add(os.path.dirname(full_path))
                    if os.path.isfile(full_path):
                        os.remove(full_path)
                        deleted_from_disk += 1
                except Exception:
                    failed_set.add(rel_path)
                    failed_disk_paths.append(rel_path)

            if parent_dirs:
                _prune_empty_local_dirs(device_root, parent_dirs)
            db_delete_paths = [p for p in target_paths if p not in failed_set]
        else:
            failed_set = set()
            for rel_path in target_paths:
                try:
                    if storage.exists(rel_path, device_id=device_id):
                        if storage.delete(rel_path, device_id=device_id):
                            deleted_from_disk += 1
                        else:
                            failed_set.add(rel_path)
                            failed_disk_paths.append(rel_path)
                except Exception:
                    failed_set.add(rel_path)
                    failed_disk_paths.append(rel_path)
            db_delete_paths = [p for p in target_paths if p not in failed_set]

    removed_from_db = file_repo.delete_file_records(device_id, db_delete_paths) if db_delete_paths else 0

    try:
        places_trips_cache.invalidate_all_for_device(device_id)
    except Exception:
        pass

    stats = device_repo.get_device_stats("", device_id=device_id)
    dev_name = device_repo.get_device_display_name(device_id)
    if delete_disk:
        add_log(
            f"🗑️  Library delete: {dev_name} deleted {deleted_from_disk} file(s) from disk "
            f"and removed {removed_from_db} record(s) from DB"
        )
    elif removed_from_db:
        add_log(f"🧹 Library remove: {dev_name} removed {removed_from_db} record(s) from DB")

    return {
        "ok": len(failed_disk_paths) == 0,
        "action": "delete_disk" if delete_disk else "remove",
        "requested_count": len(target_paths),
        "removed_from_db": removed_from_db,
        "deleted_from_disk": deleted_from_disk,
        "failed_disk_paths": failed_disk_paths,
        "device_total_files": stats.get("total_files", 0),
        "device_total_size": stats.get("total_size", 0),
    }


# ── Timeline keyset pagination & shared-folder sorted snapshot cache ─────────

_SHARED_TIMELINE_CACHE_LOCK = threading.Lock()
_SHARED_TIMELINE_CACHE: dict[str, tuple[list[dict[str, Any]], list[dict[str, Any]], float, float]] = {}
_SHARED_TIMELINE_TTL = 30.0  # seconds


def _row_sort_ts(row: dict[str, Any]) -> int:
    try:
        mt = int(row.get("modified_time") or 0)
        if mt > 0:
            return mt
    except (TypeError, ValueError):
        pass
    try:
        ut = int(row.get("uploaded_time") or 0)
        if ut > 0:
            return ut
    except (TypeError, ValueError):
        pass
    return 0


def _month_key_from_ts(ts: int, tz_offset_minutes: int | None = None) -> str:
    if ts <= 0:
        return "unknown"
    sec = ts / 1000.0 if ts >= 1_000_000_000_000 else float(ts)
    if tz_offset_minutes is not None:
        safe_offset = max(-840, min(840, int(tz_offset_minutes)))
        sec += -safe_offset * 60
    try:
        dt = datetime.fromtimestamp(sec, tz=timezone.utc)
        return f"{dt.year:04d}-{dt.month:02d}"
    except (OSError, OverflowError, ValueError):
        return "unknown"


def _compute_month_counts_from_sorted(
    sorted_rows: list[dict[str, Any]],
    tz_offset_minutes: int | None = None,
) -> list[dict[str, Any]]:
    counts: dict[str, dict[str, Any]] = {}
    for row in sorted_rows:
        ts = int(row.get("sort_ts") or 0)
        mk = _month_key_from_ts(ts, tz_offset_minutes=tz_offset_minutes)
        entry = counts.get(mk)
        if entry is None:
            counts[mk] = {"month_key": mk, "count": 1, "max_ts": ts}
        else:
            entry["count"] += 1
            if ts > entry["max_ts"]:
                entry["max_ts"] = ts
    result = list(counts.values())
    known = sorted([e for e in result if e["month_key"] != "unknown"], key=lambda e: e["month_key"], reverse=True)
    unknown = [e for e in result if e["month_key"] == "unknown"]
    return known + unknown


def slice_timeline_rows(
    rows: list[dict[str, Any]],
    *,
    limit: int = 150,
    before_ts: int | None = None,
    before_path: str | None = None,
    include_months: bool = False,
    tz_offset_minutes: int | None = None,
    presorted_rows: list[dict[str, Any]] | None = None,
    precomputed_months: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Slice rows newest-first using the same keyset cursor contract as SQL."""
    safe_limit = max(1, min(int(limit or 150), 500))
    if presorted_rows is not None:
        ordered = presorted_rows
    else:
        ordered = []
        for r in rows:
            item = {
                "path": r.get("path") or "",
                "size": int(r.get("size") or 0),
                "modified_time": int(r.get("modified_time") or 0),
                "uploaded_time": int(r.get("uploaded_time") or 0) if r.get("uploaded_time") is not None else None,
            }
            item["sort_ts"] = _row_sort_ts(item)
            ordered.append(item)
        ordered.sort(key=lambda x: (-x["sort_ts"], x["path"]))

    if before_ts is not None:
        b_ts = int(before_ts)
        if before_path is not None and before_path != "":
            b_path = str(before_path)
            filtered = [
                r for r in ordered
                if r["sort_ts"] < b_ts or (r["sort_ts"] == b_ts and r["path"] > b_path)
            ]
        else:
            filtered = [r for r in ordered if r["sort_ts"] <= b_ts]
    else:
        filtered = ordered

    page = filtered[:safe_limit]
    has_more = len(filtered) > safe_limit
    next_cursor = None
    if has_more and page:
        last = page[-1]
        next_cursor = {"before_ts": int(last.get("sort_ts") or 0), "before_path": str(last.get("path") or "")}

    resp: dict[str, Any] = {
        "files": page,
        "has_more": has_more,
        "next_cursor": next_cursor,
        "total": len(ordered),
    }
    if include_months:
        resp["month_counts"] = (
            precomputed_months
            if precomputed_months is not None
            else _compute_month_counts_from_sorted(ordered, tz_offset_minutes=tz_offset_minutes)
        )
    return resp


def get_device_timeline_page(
    device_id: str,
    *,
    limit: int = 150,
    before_ts: int | None = None,
    before_path: str | None = None,
    include_months: bool = False,
    tz_offset_minutes: int | None = None,
    missing_only: bool = False,
) -> dict[str, Any]:
    """Return a newest-first keyset-paginated timeline slice for a phone backup."""
    if missing_only:
        missing = list_device_files(device_id, missing_only=True)
        resp = slice_timeline_rows(
            missing,
            limit=limit,
            before_ts=before_ts,
            before_path=before_path,
            include_months=include_months,
            tz_offset_minutes=tz_offset_minutes,
        )
        resp["device_id"] = device_id
        resp["missing_only"] = True
        return resp

    page, has_more = file_repo.get_timeline_files_page(
        device_id,
        limit=limit,
        before_ts=before_ts,
        before_path=before_path,
    )
    next_cursor = None
    if has_more and page:
        last = page[-1]
        next_cursor = {
            "before_ts": int(last.get("sort_ts") or _row_sort_ts(last)),
            "before_path": str(last.get("path") or ""),
        }
    resp: dict[str, Any] = {
        "device_id": device_id,
        "files": page,
        "has_more": has_more,
        "next_cursor": next_cursor,
    }
    if include_months:
        month_counts, total = file_repo.get_timeline_month_counts(
            device_id,
            tz_offset_minutes=tz_offset_minutes,
        )
        resp["month_counts"] = month_counts
        resp["total"] = total
    return resp


def get_shared_timeline_page(
    source_id: str,
    root: str,
    *,
    limit: int = 150,
    before_ts: int | None = None,
    before_path: str | None = None,
    include_months: bool = False,
    tz_offset_minutes: int | None = None,
) -> dict[str, Any]:
    """Return a cached, newest-first keyset-paginated slice for a local shared folder."""
    if not os.path.isdir(root):
        return {
            "files": [],
            "has_more": False,
            "next_cursor": None,
            "total": 0,
            "warning": "Directory does not exist on server",
            **({"month_counts": []} if include_months else {}),
        }

    try:
        root_mtime = os.stat(root).st_mtime
    except OSError:
        root_mtime = 0.0

    now = time.monotonic()
    with _SHARED_TIMELINE_CACHE_LOCK:
        cached = _SHARED_TIMELINE_CACHE.get(source_id)
        if cached and (now - cached[2]) < _SHARED_TIMELINE_TTL and cached[3] == root_mtime:
            ordered = cached[0]
        else:
            ordered = None  # type: ignore[assignment]

    if ordered is None:
        raw_files: list[dict[str, Any]] = []
        for dirpath, _, filenames in os.walk(root):
            for fname in filenames:
                full = os.path.join(dirpath, fname)
                try:
                    st = os.stat(full)
                    rel = os.path.relpath(full, root).replace("\\", "/")
                    mt = int(st.st_mtime)
                    raw_files.append({
                        "path": rel,
                        "size": st.st_size,
                        "modified_time": mt,
                        "sort_ts": mt,
                    })
                except OSError:
                    continue
        raw_files.sort(key=lambda x: (-x["sort_ts"], x["path"]))
        with _SHARED_TIMELINE_CACHE_LOCK:
            _SHARED_TIMELINE_CACHE[source_id] = (raw_files, [], time.monotonic(), root_mtime)
        ordered = raw_files

    return slice_timeline_rows(
        [],
        limit=limit,
        before_ts=before_ts,
        before_path=before_path,
        include_months=include_months,
        tz_offset_minutes=tz_offset_minutes,
        presorted_rows=ordered,
    )
