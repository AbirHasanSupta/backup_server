"""Tests for Docker multi-worker admin telemetry, sessions, cleanup audit, moderation, and X-Accel."""

from __future__ import annotations

import asyncio
import os
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

import config
import state
from api.v1 import admin
from repositories import web_login_repo
from services.preview_service import maybe_nginx_accel_response


class FakeRedis:
    def __init__(self):
        self.kv: dict[str, str] = {}
        self.hashes: dict[str, dict[str, str]] = {}
        self.published: list[tuple[str, str]] = []

    def hset(self, key: str, field: str, val: str):
        self.hashes.setdefault(key, {})[field] = val

    def hdel(self, key: str, field: str):
        return self.hashes.get(key, {}).pop(field, None)

    def hgetall(self, key: str):
        return dict(self.hashes.get(key, {}))

    def expire(self, key: str, ttl: int):
        return True

    def set(self, key: str, val: str, nx: bool = False):
        if nx and key in self.kv:
            return False
        self.kv[key] = val
        return True

    def setex(self, key: str, ttl: int, val: str):
        self.kv[key] = val

    def get(self, key: str):
        return self.kv.get(key)

    def publish(self, channel: str, msg: str):
        self.published.append((channel, msg))

    def pipeline(self):
        pipe = MagicMock()
        ops: list = []
        pipe.hdel = lambda k, f: ops.append(("hdel", k, f))
        pipe.setex = lambda k, t, v: ops.append(("setex", k, t, v))
        pipe.publish = lambda c, m: ops.append(("publish", c, m))

        def _exec():
            for op in ops:
                if op[0] == "hdel":
                    self.hdel(op[1], op[2])
                elif op[0] == "setex":
                    self.setex(op[1], op[2], op[3])
                elif op[0] == "publish":
                    self.publish(op[1], op[2])

        pipe.execute = _exec
        return pipe


class MultiWorkerStateTests(unittest.TestCase):
    def test_redis_pending_connection_lifecycle_and_boot_time(self) -> None:
        fake = FakeRedis()
        with patch.object(state, "_redis", return_value=fake):
            loop = asyncio.new_event_loop()
            try:
                fut = loop.create_future()
                state.register_pending_connection(
                    "req-1",
                    {
                        "future": fut,
                        "loop": loop,
                        "name": "Pixel 9",
                        "ip": "10.0.0.5",
                        "device_id": "dev-1",
                        "device_model": "Pixel 9",
                        "username": "alice",
                        "display_name": "alice (Pixel 9)",
                    },
                )
                snap = state.list_pending_connections_snapshot()
                self.assertEqual(len(snap), 1)
                self.assertEqual(snap[0]["name"], "Pixel 9")

                state.resolve_connection("req-1", True)
                self.assertEqual(fake.get(f"{state._REDIS_PAIRING_DECISION_PREFIX}req-1"), "1")
                self.assertEqual(state.list_pending_connections_snapshot(), [])

                t1 = state.get_cluster_boot_time(1000.0)
                t2 = state.get_cluster_boot_time(2000.0)
                self.assertEqual(t1, 1000.0)
                self.assertEqual(t2, 1000.0)
            finally:
                state.pending_connections.pop("req-1", None)
                loop.close()


class ConfigEnvLockedTests(unittest.TestCase):
    def test_get_env_locked_keys_respects_set_env_vars(self) -> None:
        with patch.dict(os.environ, {"API_KEY": "secret", "ADVERTISED_IPS": "192.168.1.10"}, clear=False):
            locked = config.get_env_locked_keys()
            self.assertIn("API_KEY", locked)
            self.assertIn("ADVERTISED_IPS", locked)


class NginxAccelTests(unittest.TestCase):
    def test_maybe_nginx_accel_response_disabled_returns_none(self) -> None:
        with patch.dict(os.environ, {"NGINX_ACCEL_ENABLED": "false"}, clear=False):
            self.assertIsNone(maybe_nginx_accel_response("/backup_storage/a/b.mp4", "video/mp4"))

    def test_maybe_nginx_accel_response_enabled_maps_prefix(self) -> None:
        with patch.dict(os.environ, {"NGINX_ACCEL_ENABLED": "true"}, clear=False), patch(
            "os.path.abspath", side_effect=lambda p: p
        ):
            resp = maybe_nginx_accel_response("/backup_storage/dev 1/clip.mp4", "video/mp4")
            self.assertIsNotNone(resp)
            self.assertEqual(resp.headers["X-Accel-Redirect"], "/_internal/backup_storage/dev%201/clip.mp4")


class AdminEndpointsAndRepoTests(unittest.IsolatedAsyncioTestCase):
    async def test_admin_system_health_endpoint(self) -> None:
        with patch.object(admin, "_auth", return_value=None), patch.object(
            admin,
            "load_config",
            return_value={"BACKUP_ROOT": tempfile.gettempdir(), "VIDEO_PREVIEW_CACHE_DIR": tempfile.gettempdir()},
        ), patch("services.redis_service.get_redis_client", return_value=None), patch.object(
            admin, "get_all_active_activities", return_value=[]
        ):
            res = await admin.get_system_health(authorization="Bearer ok", token=None)
            self.assertIn("database", res)
            self.assertIn("redis", res)
            self.assertIn("celery", res)
            self.assertIn("storage", res)
            self.assertEqual(res["database"]["backend"], "sqlite")

    async def test_admin_sessions_list_and_revoke(self) -> None:
        with patch.object(admin, "_auth", return_value=None), patch.object(
            admin.web_login_repo,
            "list_active_sessions",
            return_value=[
                {
                    "session_id": "abcd1234",
                    "device_id": "dev-1",
                    "device_name": "Phone",
                    "username": None,
                    "created_at": 10,
                    "expires_at": 9999999999,
                }
            ],
        ), patch.object(admin.web_login_repo, "revoke_session_by_prefix", return_value=True):
            listed = await admin.list_admin_browser_sessions(authorization="Bearer ok", token=None)
            self.assertEqual(len(listed["sessions"]), 1)
            revoked = await admin.revoke_admin_browser_session("dev-1", "abcd1234", authorization="Bearer ok", token=None)
            self.assertTrue(revoked["ok"])

    async def test_admin_sessions_revoke_missing_raises_404(self) -> None:
        with patch.object(admin, "_auth", return_value=None), patch.object(
            admin.web_login_repo, "revoke_session_by_prefix", return_value=False
        ):
            with self.assertRaises(HTTPException) as ctx:
                await admin.revoke_admin_browser_session("dev-1", "missing", authorization="Bearer ok", token=None)
            self.assertEqual(ctx.exception.status_code, 404)

    async def test_admin_cleanup_log_and_comment_moderation(self) -> None:
        with patch.object(admin, "_auth", return_value=None), patch.object(
            admin.file_repo,
            "get_cleanup_log",
            return_value=[{"source_id": "dev-1", "path": "DCIM/a.jpg", "size_bytes": 2048, "deleted_at": 100.0}],
        ), patch.object(
            admin.file_repo,
            "get_cleanup_log_count",
            return_value={"total": 1, "total_bytes": 2048},
        ):
            out = await admin.get_admin_cleanup_log(device_id=None, offset=0, limit=50, authorization="Bearer ok", token=None)
            self.assertEqual(out["total"], 1)
            self.assertEqual(out["total_bytes"], 2048)

        with patch.object(admin, "_auth", return_value=None), patch.object(
            admin.social_repo,
            "get_all_device_shares",
            return_value=[{"share_group_id": "grp-1", "share_id": 1, "media_id": 42}],
        ), patch.object(
            admin.social_repo,
            "get_comments_for_media",
            return_value=[{"id": 7, "source_id": "dev-1", "text": "Nice!", "created_at": 100.0}],
        ), patch.object(
            admin.social_repo, "get_media_reactions", return_value={"counts": {"❤️": 1}, "reactions": []}
        ), patch.object(
            admin.social_repo, "admin_delete_comment", return_value=True
        ):
            comments = await admin.get_admin_post_comments("grp-1", authorization="Bearer ok", token=None)
            self.assertEqual(len(comments["comments"]), 1)
            deleted = await admin.delete_admin_comment(7, authorization="Bearer ok", token=None)
            self.assertTrue(deleted["ok"])


class WebLoginRepoSqliteTests(unittest.TestCase):
    def test_list_and_revoke_session_by_prefix_sqlite(self) -> None:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute(
            "CREATE TABLE devices (device_id TEXT PRIMARY KEY, device_name TEXT, device_model TEXT, username TEXT, device_ip TEXT)"
        )
        conn.execute(
            """CREATE TABLE web_login_requests (
                request_id TEXT PRIMARY KEY, status TEXT
            )"""
        )
        conn.execute(
            """CREATE TABLE web_login_sessions (
                token_hash TEXT PRIMARY KEY, device_id TEXT, request_id TEXT,
                created_at REAL, expires_at REAL
            )"""
        )
        conn.execute("INSERT INTO devices VALUES ('d1', 'Pixel', 'Pixel 9', 'alice', '10.0.0.2')")
        conn.execute("INSERT INTO web_login_requests VALUES ('req1', 'approved')")
        conn.execute(
            "INSERT INTO web_login_sessions VALUES ('abcdef1234567890abcdef', 'd1', 'req1', 100.0, 9999999999.0)"
        )
        conn.commit()

        def _exec_read(sql, params=()):
            q = sql.replace("?", "?")
            return [dict(r) for r in conn.execute(q, params).fetchall()]

        def _get_conn():
            return conn

        with patch.object(web_login_repo, "execute_read_query", side_effect=_exec_read), patch.object(
            web_login_repo, "get_conn", side_effect=_get_conn
        ):
            sessions = web_login_repo.list_active_sessions(now=200.0)
            self.assertEqual(len(sessions), 1)
            self.assertEqual(sessions[0]["session_id"], "abcdef1234567890")
            removed = web_login_repo.revoke_session_by_prefix("d1", "abcdef1234567890")
            self.assertTrue(removed)
            self.assertEqual(web_login_repo.list_active_sessions(now=260.0), [])
        conn.close()


if __name__ == "__main__":
    unittest.main()
