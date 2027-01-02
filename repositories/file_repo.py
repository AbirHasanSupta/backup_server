"""repositories/file_repo.py — File & Sync Session Repository."""

from __future__ import annotations

import time
from typing import Any, Dict, List, Set
from repositories.base import execute_read_one, execute_read_query, execute_write, is_postgres
from database import (
    batch_check_files as db_batch_check_files,
    is_uploaded_compatible as db_is_uploaded_compatible,
    insert_file as db_insert_file,
    insert_file_and_touch_device as db_insert_file_and_touch_device,
    get_files_for_device as db_get_files_for_device,
    search_files_for_device as db_search_files_for_device,
    get_files_browse as db_get_files_browse,
    remove_file_record as db_remove_file_record,
    get_upload_cache as db_get_upload_cache,
    insert_sync_session as db_insert_sync_session,
    get_sync_sessions as db_get_sync_sessions,
    clear_sync_sessions as db_clear_sync_sessions,
    get_cleanup_candidates as db_get_cleanup_candidates,
    log_cleanup_deletions as db_log_cleanup_deletions,
    get_stats as db_get_stats,
)


def batch_check_files(items: List[Dict[str, Any]]) -> Set[str]:
    """Return set of keys ``path|mtime|size`` that already exist in the DB."""
    if not items:
        return set()

    if not is_postgres():
        return db_batch_check_files(items)

    present_keys: Set[str] = set()
    device_groups: Dict[str, List[Dict[str, Any]]] = {}
    for item in items:
        did = item.get("device_id") or ""
        device_groups.setdefault(did, []).append(item)

    CHUNK_SIZE = 400
    for did, group in device_groups.items():
        for chunk_idx in range(0, len(group), CHUNK_SIZE):
            chunk = group[chunk_idx:chunk_idx + CHUNK_SIZE]
            paths = [(i.get("path") or "").replace("\\", "/") for i in chunk]
            placeholders = ",".join(["?"] * len(paths))
            if did:
                query = (
                    f"SELECT path, size, modified_time, external_id FROM files "
                    f"WHERE (device_id = ? OR device_id IS NULL) AND path IN ({placeholders})"
                )
                params: list = [did] + paths
            else:
                query = (
                    f"SELECT path, size, modified_time, external_id FROM files "
                    f"WHERE device_id IS NULL AND path IN ({placeholders})"
                )
                params = list(paths)

            rows = execute_read_query(query, params)

            row_map: Dict[str, list] = {}
            eid_map: Dict[str, list] = {}
            for r in rows:
                p = (r.get("path") or "").replace("\\", "/")
                row_map.setdefault(p, []).append(r)
                if r.get("external_id"):
                    eid_map.setdefault(r["external_id"], []).append(r)

            for item in chunk:
                p = (item.get("path") or "").replace("\\", "/")
                try:
                    s = int(item.get("size") or 0)
                    m = int(item.get("modified_time") or 0)
                except (TypeError, ValueError):
                    continue
                eid = item.get("external_id")
                found = False
                size_ref, mtime_ref = s, m

                def _meta_ok(row: dict, _s: int = size_ref, _m: int = mtime_ref) -> bool:
                    try:
                        row_size = int(row.get("size") or 0)
                        row_mtime = int(row.get("modified_time") or 0)
                    except (TypeError, ValueError):
                        return False
                    if row_size != _s:
                        return False
                    return not _m or not row_mtime or row_mtime == _m

                if eid and eid in eid_map:
                    found = any(
                        (r.get("path") or "").replace("\\", "/") == p and _meta_ok(r)
                        for r in eid_map[eid]
                    )
                elif p in row_map:
                    found = any(_meta_ok(r) for r in row_map[p])

                if found:
                    # Keep the key format identical to SyncService.check_files
                    present_keys.add(f"{item.get('path')}|{m}|{s}")

    return present_keys


def is_uploaded_compatible(
    path: str,
    size: int,
    modified_time: int,
    external_id: str | None = None,
    device_id: str | None = None,
) -> bool:
    if is_postgres():
        if not device_id:
            return False
        if external_id:
            row = execute_read_one(
                "SELECT size, modified_time FROM files WHERE device_id = ? AND external_id = ?",
                (device_id, external_id),
            )
        else:
            row = execute_read_one(
                "SELECT size, modified_time FROM files WHERE device_id = ? AND path = ?",
                (device_id, path),
            )
        if not row:
            return False
        return row["size"] == size and row["modified_time"] == modified_time
    return db_is_uploaded_compatible(path, size, modified_time, external_id, device_id=device_id)


def insert_file(
    path: str,
    size: int,
    modified_time: int,
    uploaded_time: int,
    device_ip: str,
    external_id: str | None = None,
    sha256: str | None = None,
    device_id: str | None = None,
) -> None:
    if is_postgres():
        target_id = device_id or device_ip
        execute_write(
            """
            INSERT INTO files (device_id, external_id, path, size, modified_time, sha256, uploaded_time, device_ip)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (target_id, external_id, path, size, modified_time, sha256, uploaded_time, device_ip),
        )
        return
    db_insert_file(path, size, modified_time, uploaded_time, device_ip, external_id, sha256, device_id=device_id)


def insert_file_and_touch_device(
    path: str,
    size: int,
    modified_time: int,
    uploaded_time: int,
    device_ip: str,
    external_id: str | None = None,
    sha256: str | None = None,
    device_id: str | None = None,
) -> Dict[str, Any]:
    insert_file(path, size, modified_time, uploaded_time, device_ip, external_id, sha256, device_id=device_id)
    from repositories.device_repo import touch_device_and_get_stats
    return touch_device_and_get_stats(device_ip, device_id=device_id, files_delta=1, size_delta=size)


def get_file_record(device_id: str, relative_path: str) -> Dict[str, Any] | None:
    """Return backup DB record metadata (hash, size, timestamps) for one file."""
    if not device_id or not relative_path:
        return None
    norm = relative_path.replace("\\", "/").lstrip("/")
    row = execute_read_one(
        "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? AND path = ? LIMIT 1",
        (device_id, norm),
    )
    if not row and norm != relative_path:
        row = execute_read_one(
            "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? AND path = ? LIMIT 1",
            (device_id, relative_path),
        )
    return dict(row) if row else None


def get_files_for_device(device_id: str, prefix: str = "") -> List[Dict[str, Any]]:
    if is_postgres():
        if prefix:
            norm = prefix.strip("/")
            norm_dir = f"{norm}/%"
            return execute_read_query(
                "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? AND (path = ? OR path LIKE ?) ORDER BY path",
                (device_id, norm, norm_dir),
            )
        return execute_read_query(
            "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? ORDER BY path",
            (device_id,),
        )
    return db_get_files_for_device(device_id, prefix)


_TIMELINE_TS_EXPR = (
    "CASE WHEN modified_time > 0 THEN modified_time "
    "WHEN uploaded_time > 0 THEN uploaded_time ELSE 0 END"
)


def get_timeline_files_page(
    device_id: str,
    *,
    limit: int = 150,
    before_ts: int | None = None,
    before_path: str | None = None,
) -> tuple[List[Dict[str, Any]], bool]:
    """Return a newest-first keyset-paginated slice of device files (no sha256 bloat).

    Uses ``idx_files_device_sort_ts`` / ``idx_files_dev_sort_ts`` so every page
    runs in O(log N + limit) without sorting the full table or scanning OFFSET.
    """
    safe_limit = max(1, min(int(limit or 150), 500))
    fetch_limit = safe_limit + 1

    if before_ts is not None:
        if before_path is not None and before_path != "":
            sql = (
                f"SELECT path, size, modified_time, uploaded_time, ({_TIMELINE_TS_EXPR}) AS sort_ts "
                f"FROM files WHERE device_id = ? "
                f"AND (({_TIMELINE_TS_EXPR}) < ? OR (({_TIMELINE_TS_EXPR}) = ? AND path > ?)) "
                f"ORDER BY ({_TIMELINE_TS_EXPR}) DESC, path ASC LIMIT ?"
            )
            params: tuple[Any, ...] = (device_id, int(before_ts), int(before_ts), str(before_path), fetch_limit)
        else:
            sql = (
                f"SELECT path, size, modified_time, uploaded_time, ({_TIMELINE_TS_EXPR}) AS sort_ts "
                f"FROM files WHERE device_id = ? AND ({_TIMELINE_TS_EXPR}) <= ? "
                f"ORDER BY ({_TIMELINE_TS_EXPR}) DESC, path ASC LIMIT ?"
            )
            params = (device_id, int(before_ts), fetch_limit)
    else:
        sql = (
            f"SELECT path, size, modified_time, uploaded_time, ({_TIMELINE_TS_EXPR}) AS sort_ts "
            f"FROM files WHERE device_id = ? "
            f"ORDER BY ({_TIMELINE_TS_EXPR}) DESC, path ASC LIMIT ?"
        )
        params = (device_id, fetch_limit)

    rows = execute_read_query(sql, params)
    has_more = len(rows) > safe_limit
    page = rows[:safe_limit]
    return page, has_more


def get_timeline_month_counts(
    device_id: str,
    *,
    tz_offset_minutes: int | None = None,
) -> tuple[List[Dict[str, Any]], int]:
    """Return compact per-month file counts ordered newest-first plus total count.

    ``tz_offset_minutes`` follows JS ``Date.prototype.getTimezoneOffset()``
    (e.g. ``-360`` for UTC+6), so subtracting ``tz_offset_minutes * 60`` aligns
    month buckets with the phone's local calendar.
    """
    offset_sec = 0
    if tz_offset_minutes is not None:
        safe_offset = max(-840, min(840, int(tz_offset_minutes)))
        offset_sec = -safe_offset * 60

    norm_sec = (
        f"(CASE WHEN ({_TIMELINE_TS_EXPR}) >= 1000000000000 "
        f"THEN ({_TIMELINE_TS_EXPR}) / 1000.0 ELSE ({_TIMELINE_TS_EXPR}) END) + {offset_sec}"
    )
    if is_postgres():
        sql = (
            f"SELECT "
            f"CASE WHEN ({_TIMELINE_TS_EXPR}) <= 0 THEN 'unknown' "
            f"ELSE TO_CHAR(TO_TIMESTAMP({norm_sec}) AT TIME ZONE 'UTC', 'YYYY-MM') END AS month_key, "
            f"COUNT(*) AS count, "
            f"MAX({_TIMELINE_TS_EXPR}) AS max_ts "
            f"FROM files WHERE device_id = ? "
            f"GROUP BY month_key "
            f"ORDER BY CASE WHEN month_key = 'unknown' THEN 1 ELSE 0 END ASC, month_key DESC"
        )
    else:
        sql = (
            f"SELECT "
            f"CASE WHEN ({_TIMELINE_TS_EXPR}) <= 0 THEN 'unknown' "
            f"ELSE strftime('%Y-%m', {norm_sec}, 'unixepoch') END AS month_key, "
            f"COUNT(*) AS count, "
            f"MAX({_TIMELINE_TS_EXPR}) AS max_ts "
            f"FROM files WHERE device_id = ? "
            f"GROUP BY month_key "
            f"ORDER BY CASE WHEN month_key = 'unknown' THEN 1 ELSE 0 END ASC, month_key DESC"
        )
    rows = execute_read_query(sql, (device_id,))
    total = 0
    result: List[Dict[str, Any]] = []
    for r in rows:
        cnt = int(r.get("count") or 0)
        total += cnt
        result.append({
            "month_key": str(r.get("month_key") or "unknown"),
            "count": cnt,
            "max_ts": int(r.get("max_ts") or 0),
        })
    return result, total


def get_video_files_for_device(
    device_id: str,
    limit: int | None = None,
    offset: int = 0,
) -> List[Dict[str, Any]]:
    """Return only video rows for the backup-reels catalog.

    This avoids loading an entire device library merely to discard photos in
    the request handler.  The query is still portable through the repository
    layer and is intentionally used only by the Docker/Postgres catalog path.
    """
    video_patterns = ("%.mp4", "%.mov", "%.avi", "%.mkv", "%.webm", "%.3gp", "%.m4v", "%.wmv")
    if is_postgres():
        predicates = " OR ".join(["LOWER(path) LIKE ?"] * len(video_patterns))
        sql = f"SELECT path, size, modified_time FROM files WHERE device_id = ? AND ({predicates}) ORDER BY modified_time DESC, path ASC"
        params: tuple[Any, ...] = (device_id, *video_patterns)
        if limit is not None:
            sql += " LIMIT ? OFFSET ?"
            params += (max(1, int(limit)), max(0, int(offset)))
        return execute_read_query(sql, params)
    rows = [
        row for row in db_get_files_for_device(device_id)
        if str(row.get("path") or "").lower().endswith((".mp4", ".mov", ".avi", ".mkv", ".webm", ".3gp", ".m4v", ".wmv"))
    ]
    rows.sort(key=lambda row: (-int(row.get("modified_time") or 0), str(row.get("path") or "")))
    return rows[max(0, int(offset)):] if limit is None else rows[max(0, int(offset)):max(0, int(offset)) + max(1, int(limit))]


def search_files_for_device(
    device_id: str,
    query: str,
    category: str = "all",
    limit: int | None = 100,
) -> List[Dict[str, Any]]:
    if is_postgres() or limit is None:
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        sql = (
            "SELECT path, size, modified_time, sha256, uploaded_time FROM files "
            "WHERE device_id = ? AND LOWER(path) LIKE LOWER(?) ESCAPE '\\' ORDER BY path"
        )
        params: list[Any] = [device_id, f"%{escaped}%"]
        if limit is not None:
            sql += " LIMIT ?"
            params.append(max(1, min(limit, 500)))
        return execute_read_query(sql, params)
    return db_search_files_for_device(device_id, query, limit=limit)


def get_files_browse(
    device_id: str,
    prefix: str = "",
    folder_path: str = "",
    **kwargs,
) -> tuple[list[dict], list[dict]]:
    norm_prefix = (prefix or folder_path).strip("/")
    norm_prefix = f"{norm_prefix}/" if norm_prefix else ""
    if is_postgres():
        like_pattern = f"{norm_prefix}%" if norm_prefix else "%"
        rows = execute_read_query(
            "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? AND path LIKE ? ORDER BY path",
            (device_id, like_pattern),
        )
        prefix_len = len(norm_prefix)
        folders: dict[str, dict] = {}
        files: list[dict] = []
        for r in rows:
            path = r["path"]
            if norm_prefix and not path.startswith(norm_prefix):
                continue
            rest = path[prefix_len:]
            if not rest:
                continue
            slash_idx = rest.find("/")
            if slash_idx == -1:
                files.append(dict(r))
            else:
                folder_name = rest[:slash_idx]
                entry = folders.setdefault(
                    folder_name,
                    {"name": folder_name, "path": norm_prefix + folder_name, "file_count": 0, "total_size": 0},
                )
                entry["file_count"] += 1
                entry["total_size"] += r["size"] or 0
        return list(folders.values()), files
    return db_get_files_browse(device_id, norm_prefix)


def remove_file_record(device_id: str, relative_path: str, size: int = 0, modified_time: int = 0) -> bool:
    if is_postgres():
        n = execute_write("DELETE FROM files WHERE device_id = ? AND path = ?", (device_id, relative_path))
        return n > 0
    return db_remove_file_record(device_id, relative_path, size, modified_time)


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def list_device_files_by_paths_or_folders(
    device_id: str,
    paths: List[str] | None = None,
    folders: List[str] | None = None,
) -> List[Dict[str, Any]]:
    """Return matching file rows for explicit paths and/or folder prefixes."""
    if not device_id:
        return []
    matched: Dict[str, Dict[str, Any]] = {}

    norm_paths = []
    for p in paths or []:
        raw_norm = str(p or "").replace("\\", "/")
        stripped = raw_norm.lstrip("/")
        for candidate in (raw_norm, stripped):
            if candidate and candidate not in norm_paths:
                norm_paths.append(candidate)

    chunk_size = 400
    for idx in range(0, len(norm_paths), chunk_size):
        chunk = norm_paths[idx:idx + chunk_size]
        placeholders = ",".join(["?"] * len(chunk))
        rows = execute_read_query(
            f"SELECT path, size, modified_time FROM files WHERE device_id = ? AND path IN ({placeholders})",
            [device_id] + chunk,
        )
        for row in rows:
            matched[row["path"]] = row

    for folder in folders or []:
        norm_folder = str(folder or "").replace("\\", "/").strip("/")
        if norm_folder == "":
            rows = execute_read_query(
                "SELECT path, size, modified_time FROM files WHERE device_id = ?",
                (device_id,),
            )
        else:
            escaped_prefix = _escape_like(norm_folder)
            rows = execute_read_query(
                "SELECT path, size, modified_time FROM files "
                "WHERE device_id = ? AND (path = ? OR path LIKE ? ESCAPE '\\')",
                (device_id, norm_folder, f"{escaped_prefix}/%"),
            )
        for row in rows:
            matched[row["path"]] = row

    return list(matched.values())


def delete_file_records(device_id: str, paths: List[str]) -> int:
    """Delete file rows, prune derived media/trip index entries, and recalculate device counters."""
    if not device_id or not paths:
        return 0

    clean_paths = list(dict.fromkeys(str(p or "").replace("\\", "/") for p in paths if str(p or "").strip()))
    if not clean_paths:
        return 0

    deleted_count = 0
    chunk_size = 400
    for idx in range(0, len(clean_paths), chunk_size):
        chunk = clean_paths[idx:idx + chunk_size]
        placeholders = ",".join(["?"] * len(chunk))
        params = [device_id] + chunk
        deleted_count += execute_write(
            f"DELETE FROM files WHERE device_id = ? AND path IN ({placeholders})",
            params,
        )
        if not is_postgres():
            execute_write(
                f"DELETE FROM trip_media WHERE media_id IN ("
                f"SELECT id FROM media_index WHERE source_type = 'phone' AND source_key = ? AND relative_path IN ({placeholders})"
                f")",
                params,
            )
        execute_write(
            f"DELETE FROM media_index WHERE source_type = 'phone' AND source_key = ? AND relative_path IN ({placeholders})",
            params,
        )
        if is_postgres():
            execute_write(
                f"DELETE FROM trip_media WHERE source_type = 'phone' AND source_key = ? AND relative_path IN ({placeholders})",
                params,
            )

    execute_write(
        """
        UPDATE devices
        SET files_backed_up = (SELECT COUNT(*) FROM files WHERE device_id = ?),
            total_bytes = COALESCE((SELECT SUM(size) FROM files WHERE device_id = ?), 0)
        WHERE device_id = ?
        """,
        (device_id, device_id, device_id),
    )
    return deleted_count


def get_upload_cache(device_id: str) -> List[Dict[str, Any]]:
    if is_postgres():
        return execute_read_query("SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ?", (device_id,))
    return db_get_upload_cache(device_id)


def insert_sync_session(data: Dict[str, Any]) -> int:
    now_ms = int(time.time() * 1000)
    dev_id = str(data.get("device_id") or "")
    dev_name = data.get("device_name")
    if not dev_name and dev_id:
        try:
            from repositories import device_repo
            dev_name = device_repo.get_device_display_name(dev_id)
        except Exception:
            dev_name = dev_id

    st = int(data.get("started_at") or now_ms)
    fin = int(data.get("ended_at") or data.get("finished_at") or now_ms)
    dur_sec = float(data.get("duration_sec") or ((data.get("duration_ms") or max(0, fin - st)) / 1000.0))
    dur_ms = int(data.get("duration_ms") or int(dur_sec * 1000))
    up = int(data.get("uploaded") if data.get("uploaded") is not None else (data.get("files_uploaded") or 0))
    # Prefer an explicit non-zero transfer size; fall back to size aliases only when
    # bytes_uploaded was omitted/defaulted to 0 (Pydantic / older clients).
    bu = int(data.get("bytes_uploaded") or 0)
    alias = int(data.get("total_size") or data.get("totalSize") or data.get("bytes") or 0)
    by = bu if bu > 0 else (alias if alias > 0 else bu)
    sk = int(data.get("skipped") if data.get("skipped") is not None else (data.get("files_skipped") or 0))
    fa = int(data.get("errors") if data.get("errors") is not None else (data.get("files_failed") or 0))
    stat = str(data.get("outcome") or data.get("status") or "completed")
    ip = data.get("device_ip")
    tot = int(data.get("total_files") or 0)
    trigger = str(data.get("trigger") or "manual")
    scanned = int(data.get("scanned") or 0)
    checked = int(data.get("checked") or 0)

    if is_postgres():
        execute_write(
            """
            INSERT INTO sync_sessions (
                device_id, device_name, started_at, finished_at, duration_sec, duration_ms,
                files_uploaded, bytes_uploaded, files_skipped, files_failed, status, total_files, device_ip
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (dev_id, dev_name, st, fin, dur_sec, dur_ms, up, by, sk, fa, stat, tot, ip),
        )
        return 1

    return db_insert_sync_session(
        device_id=dev_id,
        device_name=dev_name,
        started_at=st,
        ended_at=fin,
        duration_ms=dur_ms,
        trigger=trigger,
        outcome=stat,
        scanned=scanned,
        checked=checked,
        uploaded=up,
        skipped=sk,
        errors=fa,
        total_files=tot,
    )


def get_sync_sessions(device_id: str | None = None, limit: int = 50, offset: int = 0) -> List[Dict[str, Any]]:
    def _as_int(value: Any, default: int = 0) -> int:
        try:
            if value is None:
                return default
            return int(value)
        except (TypeError, ValueError):
            return default

    if is_postgres():
        if device_id:
            rows = execute_read_query(
                """
                SELECT s.*, COALESCE(s.device_name, d.device_name, s.device_id) AS device_name
                FROM sync_sessions s
                LEFT JOIN devices d ON s.device_id = d.device_id
                WHERE s.device_id = ?
                ORDER BY s.started_at DESC LIMIT ? OFFSET ?
                """,
                (device_id, limit, offset),
            )
        else:
            rows = execute_read_query(
                """
                SELECT s.*, COALESCE(s.device_name, d.device_name, s.device_id) AS device_name
                FROM sync_sessions s
                LEFT JOIN devices d ON s.device_id = d.device_id
                ORDER BY s.started_at DESC LIMIT ? OFFSET ?
                """,
                (limit, offset),
            )
        for r in rows:
            dur_sec = r.get("duration_sec")
            if dur_sec is None:
                dur_sec = _as_int(r.get("duration_ms")) / 1000.0
            r["duration_seconds"] = float(dur_sec or 0)
            r["file_count"] = _as_int(r.get("files_uploaded") if r.get("files_uploaded") is not None else r.get("uploaded"))
            r["uploaded"] = r["file_count"]
            r["files_uploaded"] = r["file_count"]
            r["total_bytes"] = _as_int(r.get("bytes_uploaded"))
            r["bytes_uploaded"] = r["total_bytes"]
            r["status"] = r.get("status") or r.get("outcome") or "completed"
            r["outcome"] = r["status"]
            r["errors"] = _as_int(r.get("files_failed") if r.get("files_failed") is not None else r.get("errors"))
            r["files_failed"] = r["errors"]
            r["files_skipped"] = _as_int(r.get("files_skipped") if r.get("files_skipped") is not None else r.get("skipped"))
            r["skipped"] = r["files_skipped"]
        return rows

    rows = db_get_sync_sessions(device_id, limit, offset)
    for r in rows:
        r["duration_seconds"] = _as_int(r.get("duration_ms")) / 1000.0
        r["file_count"] = _as_int(r.get("uploaded") if r.get("uploaded") is not None else r.get("files_uploaded"))
        r["files_uploaded"] = r["file_count"]
        r["uploaded"] = r["file_count"]
        r["total_bytes"] = _as_int(r.get("bytes_uploaded") if r.get("bytes_uploaded") is not None else r.get("total_size"))
        r["bytes_uploaded"] = r["total_bytes"]
        r["status"] = r.get("outcome") or r.get("status") or "completed"
        r["outcome"] = r["status"]
        r["files_failed"] = _as_int(r.get("errors"))
        r["errors"] = r["files_failed"]
        r["files_skipped"] = _as_int(r.get("skipped"))
        r["skipped"] = r["files_skipped"]
    return rows


def get_sync_sessions_count(device_id: str | None = None) -> int:
    if is_postgres():
        if device_id:
            row = execute_read_one("SELECT COUNT(*) AS c FROM sync_sessions WHERE device_id = ?", (device_id,))
        else:
            row = execute_read_one("SELECT COUNT(*) AS c FROM sync_sessions")
        return int(row["c"]) if row and "c" in row else 0
    from database import get_sync_sessions_count as db_get_sync_sessions_count
    return db_get_sync_sessions_count(device_id)


def clear_sync_sessions(device_id: str | None = None) -> bool:
    if is_postgres():
        if device_id:
            execute_write("DELETE FROM sync_sessions WHERE device_id = ?", (device_id,))
        else:
            execute_write("DELETE FROM sync_sessions")
        return True
    return db_clear_sync_sessions(device_id)


def get_cleanup_candidates(device_id: str) -> List[Dict[str, Any]]:
    if is_postgres():
        rows = execute_read_query(
            "SELECT id, path, size, modified_time FROM files WHERE device_id = ?",
            (device_id,),
        )
        capture_rows = execute_read_query(
            "SELECT relative_path, cap_time AS capture_time FROM media_index WHERE source_type = 'phone' AND source_key = ?",
            (device_id,),
        )
        capture_map = {r["relative_path"]: r["capture_time"] for r in capture_rows}
        candidates = []
        for r in rows:
            candidates.append({
                "id": r["id"],
                "path": r["path"],
                "size": r["size"],
                "modified_time": r["modified_time"],
                "capture_time": capture_map.get(r["path"]),
            })
        return candidates
    return db_get_cleanup_candidates(device_id)


def log_cleanup_deletions(device_id: str, deleted_files: List[Dict[str, Any]]) -> Dict[str, Any]:
    return db_log_cleanup_deletions(device_id, deleted_files)


def get_global_stats() -> Dict[str, Any]:
    if is_postgres():
        row = execute_read_one("SELECT COUNT(*) as total_files, COALESCE(SUM(size), 0) as total_size FROM files")
        dev_count = execute_read_one("SELECT COUNT(*) as cnt FROM devices WHERE status = 'accepted'")
        return {
            "total_files": row["total_files"] if row else 0,
            "total_size": row["total_size"] if row else 0,
            "total_devices": dev_count["cnt"] if dev_count else 0,
        }
    return db_get_stats()


def get_cleanup_log(device_id: str | None = None, limit: int = 100, offset: int = 0) -> List[Dict[str, Any]]:
    """Return phone-side deletion audit entries from cleanup_log."""
    safe_limit = max(1, min(int(limit or 100), 500))
    safe_offset = max(0, int(offset or 0))
    if device_id:
        sql = """
            SELECT c.id, c.file_id, c.source_id, c.path, c.size_bytes, c.deleted_at,
                   d.device_name, d.username, d.device_model
            FROM cleanup_log c
            LEFT JOIN devices d ON d.device_id = c.source_id
            WHERE c.source_id = ?
            ORDER BY c.deleted_at DESC, c.id DESC
            LIMIT ? OFFSET ?
        """
        return execute_read_query(sql, (device_id, safe_limit, safe_offset))
    sql = """
        SELECT c.id, c.file_id, c.source_id, c.path, c.size_bytes, c.deleted_at,
               d.device_name, d.username, d.device_model
        FROM cleanup_log c
        LEFT JOIN devices d ON d.device_id = c.source_id
        ORDER BY c.deleted_at DESC, c.id DESC
        LIMIT ? OFFSET ?
    """
    return execute_read_query(sql, (safe_limit, safe_offset))


def get_cleanup_log_count(device_id: str | None = None) -> Dict[str, int]:
    """Return total cleanup_log entry count and total freed bytes."""
    if device_id:
        row = execute_read_one(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM cleanup_log WHERE source_id = ?",
            (device_id,),
        )
    else:
        row = execute_read_one(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM cleanup_log"
        )
    return {
        "total": int((row or {}).get("cnt") or 0),
        "total_bytes": int((row or {}).get("total_bytes") or 0),
    }
