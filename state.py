"""
state.py — Shared in-memory state between the FastAPI server and the desktop GUI.

The GUI (tkinter thread) and the API (asyncio thread) communicate via:
  • pending_connections  – dict of connection-approval requests awaiting user action
  • resolve_connection() – called by tkinter to accept/reject a pending request
  • add_log / get_logs   – ring buffer of recent activity messages

When Redis is available (Docker), activity and logs are also mirrored there so
the isolated sync-api and app-api containers share the same operator-visible
status. Desktop/SQLite without Redis keeps the previous process-local behavior.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from typing import Any

logger = logging.getLogger("backup_server.state")

# ─── Connection approval ──────────────────────────────────────────────────────
# Keyed by a UUID request ID.
# Each entry: {'name': str, 'ip': str, 'future': asyncio.Future, 'loop': asyncio.AbstractEventLoop, '_shown': bool}
pending_connections: dict[str, dict[str, Any]] = {}

_REDIS_ACTIVITY_HASH = "backup:activity:map"
_REDIS_LOGS_LIST = "backup:activity:logs"
_REDIS_PENDING_HASH = "backup:pending:connections"
_REDIS_PAIRING_DECISION_PREFIX = "backup:pairing:decision:"
_REDIS_BOOT_TS_KEY = "backup:server:boot_ts"
_ACTIVITY_TTL_SEC = 15 * 60
_PENDING_TTL_SEC = 45


def register_pending_connection(
    req_id: str,
    entry: dict[str, Any],
) -> None:
    """Store a pending pairing request locally and mirror metadata to Redis."""
    pending_connections[req_id] = entry
    now = time.time()
    meta = {
        "id": req_id,
        "name": entry.get("name", ""),
        "ip": entry.get("ip", ""),
        "device_id": entry.get("device_id", ""),
        "device_model": entry.get("device_model", "") or "",
        "username": entry.get("username", "") or "",
        "display_name": entry.get("display_name", ""),
        "created_at": now,
    }
    client = _redis()
    if client:
        try:
            client.hset(_REDIS_PENDING_HASH, req_id, json.dumps(meta, separators=(",", ":")))
            client.publish("channel:broadcast", json.dumps({"event": "pairing_request", "data": meta}))
        except Exception as exc:
            logger.debug("Redis pending connection mirror failed: %s", exc)
    else:
        try:
            from services.ws_service import ws_service
            ws_service.broadcast_event("pairing_request", meta)
        except Exception:
            pass


def remove_pending_connection(req_id: str) -> None:
    """Clean up a pending pairing request locally and in Redis."""
    pending_connections.pop(req_id, None)
    client = _redis()
    if client:
        try:
            client.hdel(_REDIS_PENDING_HASH, req_id)
        except Exception as exc:
            logger.debug("Redis pending connection delete failed: %s", exc)


def list_pending_connections_snapshot() -> list[dict[str, Any]]:
    """Return pending pairing requests across all workers (local + Redis)."""
    now = time.time()
    merged: dict[str, dict[str, Any]] = {}

    client = _redis()
    if client:
        try:
            remote = client.hgetall(_REDIS_PENDING_HASH) or {}
            stale: list[str] = []
            for req_id, raw in remote.items():
                try:
                    data = json.loads(raw)
                except Exception:
                    stale.append(str(req_id))
                    continue
                if not isinstance(data, dict) or (now - float(data.get("created_at") or 0)) > _PENDING_TTL_SEC:
                    stale.append(str(req_id))
                    continue
                merged[str(req_id)] = {
                    "id": str(req_id),
                    "name": data.get("name", ""),
                    "ip": data.get("ip", ""),
                    "device_id": data.get("device_id", ""),
                    "device_model": data.get("device_model", ""),
                    "username": data.get("username", ""),
                    "display_name": data.get("display_name", ""),
                }
            if stale:
                client.hdel(_REDIS_PENDING_HASH, *stale)
        except Exception as exc:
            logger.debug("Redis pending connection list failed: %s", exc)

    for req_id, entry in list(pending_connections.items()):
        merged[req_id] = {
            "id": req_id,
            "name": entry.get("name", ""),
            "ip": entry.get("ip", ""),
            "device_id": entry.get("device_id", ""),
            "device_model": entry.get("device_model", ""),
            "username": entry.get("username", ""),
            "display_name": entry.get("display_name", ""),
        }

    return list(merged.values())


async def wait_for_pending_decision(req_id: str, future: Any, timeout: float = 30.0) -> bool:
    """Await local Future or cross-worker Redis decision for a pairing request."""
    import asyncio

    client = _redis()
    if not client:
        return bool(await asyncio.wait_for(future, timeout=timeout))

    stop_flag = threading.Event()
    loop = asyncio.get_running_loop()

    def _redis_decision_watcher() -> None:
        decision_key = f"{_REDIS_PAIRING_DECISION_PREFIX}{req_id}"
        channel_name = f"channel:pairing:{req_id}"
        pubsub = None
        try:
            pubsub = client.pubsub()
            pubsub.subscribe(channel_name)
            while not stop_flag.is_set() and not future.done():
                val = client.get(decision_key)
                if val is not None:
                    accepted = str(val) == "1"
                    loop.call_soon_threadsafe(
                        lambda f=future, a=accepted: f.set_result(a) if not f.done() else None
                    )
                    return
                msg = pubsub.get_message(ignore_subscribe_messages=True, timeout=0.5)
                if msg and msg.get("type") == "message":
                    accepted = str(msg.get("data")) == "1"
                    loop.call_soon_threadsafe(
                        lambda f=future, a=accepted: f.set_result(a) if not f.done() else None
                    )
                    return
        except Exception as exc:
            logger.debug("Redis pairing watcher stopped for %s: %s", req_id, exc)
        finally:
            if pubsub is not None:
                try:
                    pubsub.close()
                except Exception:
                    pass

    watcher = threading.Thread(target=_redis_decision_watcher, daemon=True, name=f"pair-watch-{req_id[:8]}")
    watcher.start()
    try:
        return bool(await asyncio.wait_for(future, timeout=timeout))
    finally:
        stop_flag.set()


def resolve_connection(req_id: str, accepted: bool) -> None:
    """Resolve a pending connection request (local future + cross-worker Redis)."""
    entry = pending_connections.pop(req_id, None)
    if entry is not None:
        future = entry["future"]
        loop = entry["loop"]
        loop.call_soon_threadsafe(
            lambda f=future, a=accepted: f.set_result(a) if not f.done() else None
        )

    client = _redis()
    if client:
        try:
            decision_val = "1" if accepted else "0"
            pipe = client.pipeline()
            pipe.hdel(_REDIS_PENDING_HASH, req_id)
            pipe.setex(f"{_REDIS_PAIRING_DECISION_PREFIX}{req_id}", 60, decision_val)
            pipe.publish(f"channel:pairing:{req_id}", decision_val)
            pipe.publish(
                "channel:broadcast",
                json.dumps({"event": "pairing_resolved", "data": {"id": req_id, "accepted": bool(accepted)}}),
            )
            pipe.execute()
        except Exception as exc:
            logger.debug("Redis pending connection resolve failed: %s", exc)
    else:
        try:
            from services.ws_service import ws_service
            ws_service.broadcast_event("pairing_resolved", {"id": req_id, "accepted": bool(accepted)})
        except Exception:
            pass


def get_cluster_boot_time(fallback_start_time: float) -> float:
    """Return consistent server boot timestamp across Gunicorn workers via Redis."""
    client = _redis()
    if not client:
        return fallback_start_time
    try:
        client.set(_REDIS_BOOT_TS_KEY, str(fallback_start_time), nx=True)
        raw = client.get(_REDIS_BOOT_TS_KEY)
        if raw is not None:
            return float(raw)
    except Exception:
        pass
    return fallback_start_time


# ─── Activity log ─────────────────────────────────────────────────────────────
_LOG_LIMIT = 200
_logs: list[dict] = []
_logs_lock = threading.Lock()

_activity_lock = threading.Lock()
_active_activities: dict[str, dict[str, Any]] = {}

_device_name_cache: dict[str, str] = {}
_device_name_cache_lock = threading.Lock()
_last_cache_refresh = 0.0


def _redis():
    """Best-effort Redis client; never raises into request handlers."""
    try:
        from services.redis_service import get_redis_client
        return get_redis_client()
    except Exception:
        return None


def update_device_display_name_cache(
    mapping: dict[str, str] | None = None,
    identifier: str | None = None,
    name: str | None = None,
) -> None:
    """Update in-memory device display name cache for fast log resolution."""
    with _device_name_cache_lock:
        if mapping:
            _device_name_cache.update(mapping)
        if identifier and name:
            _device_name_cache[identifier] = name


def _resolve_device_names_in_message(msg: str) -> str:
    """Safely replace raw device IDs/IPs in log messages with human-readable display names."""
    if not msg or not isinstance(msg, str):
        return msg

    global _last_cache_refresh
    now = time.time()
    with _device_name_cache_lock:
        should_refresh = (now - _last_cache_refresh > 5.0) or not _device_name_cache

    if should_refresh:
        try:
            from database import format_device_display_name, get_devices
            devs = get_devices()
            new_cache = {}
            for d in devs:
                did = str(d.get("device_id") or "").strip()
                dip = str(d.get("device_ip") or "").strip()
                dname = format_device_display_name(d)
                if did:
                    new_cache[did] = dname
                if dip and dip != "127.0.0.1":
                    new_cache[dip] = dname
            with _device_name_cache_lock:
                _device_name_cache.update(new_cache)
                _last_cache_refresh = now
        except Exception:
            pass

    with _device_name_cache_lock:
        cache = dict(_device_name_cache)

    if not cache:
        return msg

    result = msg
    for raw_id, display_name in sorted(cache.items(), key=lambda x: len(x[0]), reverse=True):
        if not raw_id or raw_id == display_name:
            continue
        if raw_id in result:
            result = result.replace(f"for source {raw_id}", f"for {display_name}")
            result = result.replace(f"source {raw_id}", display_name)
            result = result.replace(raw_id, display_name)

    return result


def add_log(message: str) -> None:
    resolved = _resolve_device_names_in_message(message)
    entry = {"time": int(time.time()), "message": resolved}
    with _logs_lock:
        _logs.append(entry)
        del _logs[:-_LOG_LIMIT]

    client = _redis()
    if not client:
        try:
            from services.ws_service import ws_service
            ws_service.broadcast_event("log", entry)
        except Exception:
            pass
        return
    try:
        pipe = client.pipeline()
        pipe.rpush(_REDIS_LOGS_LIST, json.dumps(entry, separators=(",", ":")))
        pipe.ltrim(_REDIS_LOGS_LIST, -_LOG_LIMIT, -1)
        pipe.publish("channel:broadcast", json.dumps({"event": "log", "data": entry}, separators=(",", ":")))
        pipe.execute()
    except Exception as exc:
        logger.debug("Redis activity log mirror failed: %s", exc)


def get_logs() -> list[dict]:
    client = _redis()
    if client:
        try:
            raw_items = client.lrange(_REDIS_LOGS_LIST, 0, -1)
            if raw_items:
                parsed: list[dict] = []
                for raw in raw_items:
                    try:
                        item = json.loads(raw)
                    except Exception:
                        continue
                    if isinstance(item, dict) and "message" in item:
                        parsed.append(item)
                if parsed:
                    return parsed
        except Exception as exc:
            logger.debug("Redis activity log read failed: %s", exc)

    with _logs_lock:
        return list(_logs)


def clear_logs() -> None:
    with _logs_lock:
        _logs.clear()
    client = _redis()
    if not client:
        return
    try:
        client.delete(_REDIS_LOGS_LIST)
    except Exception as exc:
        logger.debug("Redis activity log clear failed: %s", exc)


def set_current_activity(
    message: str | None,
    device_ip: str | None = None,
    device_id: str | None = None,
) -> None:
    key = device_id or device_ip or "default"
    payload = None
    with _activity_lock:
        if message:
            payload = {
                "time": int(time.time()),
                "message": message,
                "device_ip": device_ip,
                "device_id": device_id,
            }
            _active_activities[key] = payload
        else:
            _active_activities.pop(key, None)

    client = _redis()
    if not client:
        return
    try:
        if payload is not None:
            client.hset(_REDIS_ACTIVITY_HASH, key, json.dumps(payload, separators=(",", ":")))
        else:
            client.hdel(_REDIS_ACTIVITY_HASH, key)
    except Exception as exc:
        logger.debug("Redis activity mirror failed: %s", exc)


def _merged_activities() -> list[dict[str, Any]]:
    """Combine local + Redis activities, dropping stale Redis entries."""
    merged: dict[str, dict[str, Any]] = {}
    now = int(time.time())

    with _activity_lock:
        for key, value in _active_activities.items():
            merged[key] = dict(value)

    client = _redis()
    if client:
        try:
            remote = client.hgetall(_REDIS_ACTIVITY_HASH) or {}
            stale_fields: list[str] = []
            for field, raw in remote.items():
                key = str(field)
                try:
                    data = json.loads(raw)
                except Exception:
                    stale_fields.append(key)
                    continue
                if not isinstance(data, dict):
                    stale_fields.append(key)
                    continue
                age = now - int(data.get("time") or 0)
                if age > _ACTIVITY_TTL_SEC:
                    stale_fields.append(key)
                    continue
                existing = merged.get(key)
                if existing is None or int(data.get("time") or 0) >= int(existing.get("time") or 0):
                    merged[key] = data
            if stale_fields:
                client.hdel(_REDIS_ACTIVITY_HASH, *stale_fields)
        except Exception as exc:
            logger.debug("Redis activity read failed: %s", exc)

    return list(merged.values())


def get_current_activity() -> dict[str, Any] | None:
    activities = _merged_activities()
    if not activities:
        return None
    latest = max(activities, key=lambda a: a.get("time", 0))
    res = dict(latest)
    if len(activities) > 1:
        res["active_devices_count"] = len(activities)
    return res


def get_all_active_activities() -> list[dict[str, Any]]:
    return _merged_activities()
