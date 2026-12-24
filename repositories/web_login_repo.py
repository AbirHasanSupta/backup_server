"""Persistence helpers for one-time Android-to-browser login links."""

from __future__ import annotations

from typing import Any

from database import get_conn
from repositories.base import execute_read_one, execute_read_query, execute_write, is_postgres


def create_request(
    request_id: str,
    code_hash: str,
    poll_hash: str,
    client_ip: str,
    created_at: float,
    expires_at: float,
) -> None:
    execute_write("DELETE FROM web_login_requests WHERE expires_at <= ?", (created_at,))
    execute_write("DELETE FROM web_login_sessions WHERE expires_at <= ?", (created_at,))
    execute_write(
        """INSERT INTO web_login_requests
           (request_id, code_hash, poll_hash, client_ip, created_at, expires_at, status)
           VALUES (?, ?, ?, ?, ?, ?, 'pending')""",
        (request_id, code_hash, poll_hash, client_ip, created_at, expires_at),
    )


def count_recent_requests(client_ip: str, since: float) -> int:
    row = execute_read_one(
        "SELECT COUNT(*) AS total FROM web_login_requests WHERE client_ip = ? AND created_at >= ?",
        (client_ip, since),
    )
    return int((row or {}).get("total") or 0)


def get_request(request_id: str) -> dict[str, Any] | None:
    return execute_read_one(
        "SELECT request_id, code_hash, poll_hash, expires_at, status, device_id FROM web_login_requests WHERE request_id = ?",
        (request_id,),
    )


def approve_request(code_hash: str, device_id: str, now: float) -> bool:
    return execute_write(
        """UPDATE web_login_requests SET status = 'approved', device_id = ?
           WHERE code_hash = ? AND status = 'pending' AND expires_at > ?""",
        (device_id, code_hash, now),
    ) == 1


def issue_session(request_id: str, token_hash: str, device_id: str, now: float, expires_at: float) -> bool:
    """Atomically issue one session for an approved challenge, preserving poll retry."""
    if is_postgres():
        from database_pg import get_pg_connection
        with get_pg_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT status FROM web_login_requests WHERE request_id = %s FOR UPDATE",
                    (request_id,),
                )
                row = cur.fetchone()
                if not row or row[0] != "approved":
                    conn.rollback()
                    return False
                cur.execute(
                    """INSERT INTO web_login_sessions(token_hash, device_id, created_at, expires_at, request_id)
                       VALUES (%s, %s, %s, %s, %s) ON CONFLICT(token_hash) DO NOTHING""",
                    (token_hash, device_id, now, expires_at, request_id),
                )
                cur.execute(
                    "UPDATE web_login_requests SET status = 'issued' WHERE request_id = %s AND status = 'approved'",
                    (request_id,),
                )
            conn.commit()
        return True

    conn = get_conn()
    try:
        cursor = conn.execute(
            "UPDATE web_login_requests SET status = 'issued' WHERE request_id = ? AND status = 'approved'",
            (request_id,),
        )
        if cursor.rowcount != 1:
            conn.rollback()
            return False
        conn.execute(
            """INSERT INTO web_login_sessions(token_hash, device_id, created_at, expires_at, request_id)
               VALUES (?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO NOTHING""",
            (token_hash, device_id, now, expires_at, request_id),
        )
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise


def is_session_token(device_id: str, token_hash: str, now: float) -> bool:
    return execute_read_one(
        """SELECT s.token_hash FROM web_login_sessions s
           JOIN devices d ON d.device_id = s.device_id
           WHERE s.device_id = ? AND s.token_hash = ? AND s.expires_at > ? AND d.status = 'accepted'""",
        (device_id, token_hash, now),
    ) is not None


def revoke_session(device_id: str, token_hash: str) -> bool:
    if is_postgres():
        from database_pg import get_pg_connection
        with get_pg_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT request_id FROM web_login_sessions WHERE device_id = %s AND token_hash = %s FOR UPDATE",
                    (device_id, token_hash),
                )
                row = cur.fetchone()
                if not row:
                    conn.rollback()
                    return False
                if row[0]:
                    cur.execute(
                        "UPDATE web_login_requests SET status = 'consumed' WHERE request_id = %s",
                        (row[0],),
                    )
                cur.execute(
                    "DELETE FROM web_login_sessions WHERE device_id = %s AND token_hash = %s",
                    (device_id, token_hash),
                )
                removed = cur.rowcount > 0
            conn.commit()
        return removed

    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT request_id FROM web_login_sessions WHERE device_id = ? AND token_hash = ?",
            (device_id, token_hash),
        ).fetchone()
        if not row:
            return False
        request_id = row["request_id"]
        if request_id:
            conn.execute(
                "UPDATE web_login_requests SET status = 'consumed' WHERE request_id = ?",
                (request_id,),
            )
        cursor = conn.execute(
            "DELETE FROM web_login_sessions WHERE device_id = ? AND token_hash = ?",
            (device_id, token_hash),
        )
        conn.commit()
        return cursor.rowcount > 0
    except Exception:
        conn.rollback()
        raise


def list_active_sessions(now: float) -> list[dict[str, Any]]:
    """List active scoped browser sessions without exposing full token hashes."""
    sql = """
        SELECT s.token_hash, s.device_id, s.created_at, s.expires_at, s.request_id,
               d.device_name, d.device_model, d.username, d.device_ip
        FROM web_login_sessions s
        LEFT JOIN devices d ON d.device_id = s.device_id
        WHERE s.expires_at > ?
        ORDER BY s.created_at DESC
    """
    rows = execute_read_query(sql, (now,))
    result: list[dict[str, Any]] = []
    for row in rows:
        th = str(row.get("token_hash") or "")
        result.append({
            "session_id": th[:16],
            "device_id": row.get("device_id") or "",
            "device_name": row.get("device_name") or "",
            "device_model": row.get("device_model") or "",
            "username": row.get("username"),
            "device_ip": row.get("device_ip") or "",
            "created_at": float(row.get("created_at") or 0),
            "expires_at": float(row.get("expires_at") or 0),
        })
    return result


def revoke_session_by_prefix(device_id: str, session_id_prefix: str) -> bool:
    """Revoke an active browser session identified by device_id + 16-char hash prefix."""
    prefix = (session_id_prefix or "").strip()
    if len(prefix) < 8 or not device_id:
        return False
    rows = execute_read_query(
        "SELECT token_hash FROM web_login_sessions WHERE device_id = ?",
        (device_id,),
    )
    matches = [str(r.get("token_hash") or "") for r in rows if str(r.get("token_hash") or "").startswith(prefix)]
    if len(matches) != 1:
        return False
    return revoke_session(device_id, matches[0])
