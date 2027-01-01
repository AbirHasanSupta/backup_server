"""Tests for high-res feed image variant and global server-side feed sorting."""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from unittest.mock import patch

import PIL.Image

import thumbnail
from server import app
from services.feed_service import FeedService


def _async_request(
    method: str,
    path: str,
    headers: dict | None = None,
) -> tuple[int, dict[str, str], bytes]:
    if "?" in path:
        raw_path, query_string = path.split("?", 1)
    else:
        raw_path, query_string = path, ""

    headers_list = [
        (k.lower().encode("latin1"), str(v).encode("latin1"))
        for k, v in (headers or {}).items()
    ]

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "path": raw_path,
        "raw_path": raw_path.encode("ascii"),
        "query_string": query_string.encode("ascii"),
        "headers": headers_list,
        "client": ("127.0.0.1", 12345),
        "server": ("127.0.0.1", 8000),
    }

    response_status = 200
    response_headers: dict[str, str] = {}
    response_body = bytearray()

    async def _run_asgi():
        received_body = False
        response_done = asyncio.Event()

        async def receive():
            nonlocal received_body
            if not received_body:
                received_body = True
                return {"type": "http.request", "body": b"", "more_body": False}
            await response_done.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            nonlocal response_status
            if message["type"] == "http.response.start":
                response_status = message["status"]
                for k, v in message.get("headers", []):
                    response_headers[k.decode("latin1").lower()] = v.decode("latin1")
            elif message["type"] == "http.response.body":
                response_body.extend(message.get("body", b""))
                if not message.get("more_body", False):
                    response_done.set()

        await app(scope, receive, send)

    asyncio.run(_run_asgi())
    return response_status, response_headers, bytes(response_body)


class FeedImageVariantTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.cache_dir = os.path.join(self.temp_dir.name, "thumb_cache")
        os.makedirs(self.cache_dir, exist_ok=True)
        self.large_jpg = os.path.join(self.temp_dir.name, "large.jpg")
        PIL.Image.new("RGB", (2400, 1800), color=(30, 140, 220)).save(self.large_jpg, format="JPEG", quality=92)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_feed_variant_is_capped_at_1600_and_populates_thumb_in_single_pass(self) -> None:
        with patch.object(thumbnail, "DEFAULT_THUMBNAIL_CACHE_DIR", self.cache_dir):
            feed_path = thumbnail.get_image_feed_path(self.large_jpg)
            # Calling thumbnail path next should hit the file already created by get_image_feed_path
            self.assertEqual(len([n for n in os.listdir(self.cache_dir) if n.endswith(".jpg")]), 2)
            thumb_path = thumbnail.get_image_thumbnail_path(self.large_jpg)

        self.assertIsNotNone(thumb_path)
        self.assertIsNotNone(feed_path)
        self.assertNotEqual(thumb_path, feed_path)

        with PIL.Image.open(thumb_path) as t_img:
            self.assertLessEqual(max(t_img.size), 512)
        with PIL.Image.open(feed_path) as f_img:
            self.assertEqual(f_img.format, "JPEG")
            self.assertEqual(f_img.size, (1600, 1200))
            self.assertTrue(bool(f_img.info.get("progressive")))

    @patch("api.v1.feed.verify_api_key_or_device_token")
    @patch("api.v1.feed._library_drive_metadata", return_value=None)
    @patch("api.v1.feed._resolve_share_path")
    @patch("api.v1.feed._authorize_share_access")
    def test_share_thumbnail_endpoint_respects_size_feed(
        self, mock_auth_share, mock_resolve_path, _mock_drive, _mock_verify
    ) -> None:
        mock_auth_share.return_value = {"share_id": 77, "source_type": "desktop"}
        mock_resolve_path.return_value = self.large_jpg

        with patch.object(thumbnail, "DEFAULT_THUMBNAIL_CACHE_DIR", self.cache_dir):
            status_thumb, headers_thumb, body_thumb = _async_request(
                "GET",
                "/api/share/77/thumbnail?device_id=dev-1",
                headers={"Authorization": "Bearer test-token"},
            )
            status_feed, headers_feed, body_feed = _async_request(
                "GET",
                "/api/share/77/thumbnail?device_id=dev-1&size=feed",
                headers={"Authorization": "Bearer test-token"},
            )

        self.assertEqual(status_thumb, 200)
        self.assertEqual(status_feed, 200)
        self.assertEqual(headers_thumb.get("content-type"), "image/jpeg")
        self.assertEqual(headers_feed.get("content-type"), "image/jpeg")
        self.assertTrue(body_thumb.startswith(b"\xff\xd8\xff"))
        self.assertTrue(body_feed.startswith(b"\xff\xd8\xff"))

        import io
        with PIL.Image.open(io.BytesIO(body_thumb)) as t_img:
            self.assertEqual(t_img.size, (512, 384))
        with PIL.Image.open(io.BytesIO(body_feed)) as f_img:
            self.assertEqual(f_img.size, (1600, 1200))


class FeedGlobalSortingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.shares = [
            {
                "share_id": 1, "media_id": 101, "source_type": "phone", "source_key": "d1",
                "relative_path": "DCIM/charlie.jpg", "size": 300, "modified_time": 1000,
                "caption": "c", "group_caption": "c", "shared_by_device_id": "d1",
                "shared_by_username": "alice", "shared_by_name": "Alice",
                "created_at": 100, "share_group_id": "g_charlie", "post_kind": None, "post_title": None,
            },
            {
                "share_id": 2, "media_id": 102, "source_type": "phone", "source_key": "d1",
                "relative_path": "DCIM/alpha.png", "size": 100, "modified_time": 2000,
                "caption": "a", "group_caption": "a", "shared_by_device_id": "d1",
                "shared_by_username": "alice", "shared_by_name": "Alice",
                "created_at": 200, "share_group_id": "g_alpha", "post_kind": None, "post_title": None,
            },
            {
                "share_id": 3, "media_id": 103, "source_type": "phone", "source_key": "d1",
                "relative_path": "DCIM/bravo.mp4", "size": 500, "modified_time": 3000,
                "caption": "b", "group_caption": "b", "shared_by_device_id": "d1",
                "shared_by_username": "alice", "shared_by_name": "Alice",
                "created_at": 300, "share_group_id": "g_bravo", "post_kind": None, "post_title": None,
            },
            {
                "share_id": 4, "media_id": 104, "source_type": "phone", "source_key": "d1",
                "relative_path": "DCIM/delta.jpg", "size": 50, "modified_time": 4000,
                "caption": "d", "group_caption": "d", "shared_by_device_id": "d1",
                "shared_by_username": "alice", "shared_by_name": "Alice",
                "created_at": 400, "share_group_id": "g_delta", "post_kind": None, "post_title": None,
            },
        ]

    def _run_feed(self, *, offset=0, limit=10, sort_by="date", sort_dir="desc", user_reactions=None):
        user_map = user_reactions or {}
        with patch("services.feed_service.social_repo.get_device_shares_for_target", return_value=self.shares), \
             patch("services.feed_service.social_repo.get_device_shares_by_sharer", return_value=[]), \
             patch("services.feed_service.social_repo.get_reactions_for_media_ids", return_value=({}, user_map)), \
             patch("services.feed_service.social_repo.get_comment_counts_for_media_ids", return_value={}) as mock_comments:
            posts, has_more, total = FeedService().build_unified_feed(
                "viewer", offset=offset, limit=limit, sort_by=sort_by, sort_dir=sort_dir
            )
            return posts, has_more, total, mock_comments

    def test_global_sort_before_pagination_name_asc(self) -> None:
        page1, has_more1, total1, mock_comments = self._run_feed(offset=0, limit=2, sort_by="name", sort_dir="asc")
        page2, has_more2, total2, _ = self._run_feed(offset=2, limit=2, sort_by="name", sort_dir="asc")
        self.assertEqual([p["group_id"] for p in page1], ["g_alpha", "g_bravo"])
        self.assertEqual([p["group_id"] for p in page2], ["g_charlie", "g_delta"])
        self.assertTrue(has_more1)
        self.assertFalse(has_more2)
        self.assertEqual(total1, 4)
        self.assertEqual(total2, 4)
        # Comment counts only requested for page 1 anchor IDs
        mock_comments.assert_called_once_with([102, 103], scope="post")

    def test_sort_by_size_and_unreacted_before_reacted(self) -> None:
        posts, _, _, _ = self._run_feed(
            sort_by="size",
            sort_dir="desc",
            user_reactions={103: ["❤️"]},  # g_bravo is largest (500) but reacted -> goes to bottom
        )
        self.assertEqual(
            [p["group_id"] for p in posts],
            ["g_charlie", "g_alpha", "g_delta", "g_bravo"],
        )

    def test_sort_by_type_asc(self) -> None:
        posts, _, _, _ = self._run_feed(sort_by="type", sort_dir="asc")
        self.assertEqual(
            [p["group_id"] for p in posts],
            ["g_charlie", "g_delta", "g_bravo", "g_alpha"],
        )

    def test_sort_by_date_asc(self) -> None:
        posts, _, _, _ = self._run_feed(sort_by="date", sort_dir="asc")
        self.assertEqual(
            [p["group_id"] for p in posts],
            ["g_charlie", "g_alpha", "g_bravo", "g_delta"],
        )

    def test_missing_sharer_name_falls_back_and_caches_display_name(self) -> None:
        unnamed_shares = [
            {**s, "shared_by_username": None, "shared_by_name": None, "shared_by_device_id": "d_no_name"}
            for s in self.shares[:2]
        ]
        with patch("services.feed_service.social_repo.get_device_shares_for_target", return_value=unnamed_shares), \
             patch("services.feed_service.social_repo.get_device_shares_by_sharer", return_value=[]), \
             patch("services.feed_service.social_repo.get_reactions_for_media_ids", return_value=({}, {})), \
             patch("services.feed_service.social_repo.get_comment_counts_for_media_ids", return_value={}), \
             patch("services.feed_service.device_repo.get_device_display_name", return_value="Pixel 9") as mock_name:
            posts, _, _ = FeedService().build_unified_feed("viewer", offset=0, limit=10)

        self.assertEqual([p["shared_by"] for p in posts], ["Pixel 9", "Pixel 9"])
        mock_name.assert_called_once_with("d_no_name", fallback="d_no_name")

    @patch("api.v1.feed.verify_api_key_or_device_token")
    @patch("api.v1.feed.feed_service.build_unified_feed", return_value=([], False, 0))
    def test_feed_endpoint_returns_normalized_sort_metadata(self, mock_build, _mock_verify) -> None:
        import json
        status, _, body = _async_request(
            "GET",
            "/api/feed?device_id=dev-1&offset=0&limit=15&sort_by=size&sort_dir=asc",
            headers={"Authorization": "Bearer test-token"},
        )
        self.assertEqual(status, 200)
        payload = json.loads(body.decode("utf-8"))
        self.assertEqual(payload["sort_by"], "size")
        self.assertEqual(payload["sort_dir"], "asc")
        mock_build.assert_called_once_with("dev-1", 0, 15, "size", "asc")

    def test_sqlite_feed_queries_exclude_library_reels(self) -> None:
        import database
        import time

        with tempfile.TemporaryDirectory() as tmpdir:
            test_db = os.path.join(tmpdir, "test_feed.db")
            with patch.object(database, "DB_PATH", test_db):
                # Reset thread-local cached connections so DB_PATH patch takes effect.
                for local_obj in (database._local, database._read_local):
                    old = getattr(local_obj, "conn", None)
                    if old is not None:
                        try:
                            old.real_close()
                        except Exception:
                            pass
                        local_obj.conn = None
                try:
                    database.init_db()
                    database.upsert_device("Phone A", "127.0.0.1", device_id="devA")
                    database.upsert_device("Phone B", "127.0.0.1", device_id="devB")
                    conn = database.get_conn()
                    now = int(time.time())
                    conn.execute(
                        "INSERT INTO device_share_groups (id, shared_by_device_id, caption, created_at) VALUES (?, ?, ?, ?)",
                        ("grp1", "devA", "Real post", now),
                    )
                    cur = conn.execute(
                        "INSERT INTO device_shares (media_id, source_type, source_key, relative_path, size, modified_time, shared_by_device_id, created_at, share_group_id, is_library_reel) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (1, "phone", "devA", "DCIM/post.jpg", 100, now, "devA", now, "grp1", 0),
                    )
                    real_share_id = cur.lastrowid
                    cur2 = conn.execute(
                        "INSERT INTO device_shares (media_id, source_type, source_key, relative_path, size, modified_time, shared_by_device_id, created_at, share_group_id, is_library_reel) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (2, "reel_backup", "devA", "DCIM/lib.mp4", 200, now, "devA", now, None, 1),
                    )
                    reel_share_id = cur2.lastrowid
                    conn.execute(
                        "INSERT INTO device_share_targets (share_id, target_device_id, seen) VALUES (?, ?, 0)",
                        (real_share_id, "devB"),
                    )
                    conn.execute(
                        "INSERT INTO device_share_targets (share_id, target_device_id, seen) VALUES (?, ?, 0)",
                        (reel_share_id, "devB"),
                    )
                    conn.commit()
                    conn.close()

                    by_sharer = database.get_device_shares_by_sharer("devA")
                    for_target = database.get_device_shares_for_target("devB")
                    self.assertEqual([r["share_id"] for r in by_sharer], [real_share_id])
                    self.assertEqual([r["share_id"] for r in for_target], [real_share_id])
                    self.assertIn("shared_by_model", by_sharer[0])
                    self.assertIn("shared_by_model", for_target[0])
                finally:
                    for local_obj in (database._local, database._read_local):
                        old = getattr(local_obj, "conn", None)
                        if old is not None:
                            try:
                                old.real_close()
                            except Exception:
                                pass
                            local_obj.conn = None


if __name__ == "__main__":
    unittest.main()
