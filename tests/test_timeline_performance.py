"""Unit tests for fast keyset-paginated timeline API & grid micro-thumbnails."""

from __future__ import annotations

import os
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

import database
import thumbnail
from repositories import file_repo
from services import library_service


class TimelineAndMicroThumbTests(unittest.TestCase):
    def test_keyset_pagination_and_month_counts_sqlite(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            db_path = os.path.join(tmp, "test.db")
            with patch.object(database, "DB_PATH", db_path), patch.object(file_repo, "is_postgres", return_value=False):
                database.init_db()
                conn = sqlite3.connect(db_path)
                try:
                    # Check expression index exists and eliminates TEMP B-TREE sort
                    plan = conn.execute(
                        "EXPLAIN QUERY PLAN "
                        "SELECT path, size, modified_time, uploaded_time, "
                        "(CASE WHEN modified_time > 0 THEN modified_time WHEN uploaded_time > 0 THEN uploaded_time ELSE 0 END) AS sort_ts "
                        "FROM files WHERE device_id = ? "
                        "ORDER BY (CASE WHEN modified_time > 0 THEN modified_time WHEN uploaded_time > 0 THEN uploaded_time ELSE 0 END) DESC, path ASC LIMIT ?",
                        ("dev1", 50),
                    ).fetchall()
                    plan_text = " ".join(str(row[-1]) for row in plan)
                    self.assertIn("idx_files_device_sort_ts", plan_text)
                    self.assertNotIn("TEMP B-TREE", plan_text.upper())

                    # Insert rows spanning multiple months, ties on timestamp, and modified_time=0 fallback
                    rows = [
                        ("dev1", "a/tie1.jpg", 100, 1780000000, 1780000000, "1.1.1.1"),
                        ("dev1", "b/tie2.jpg", 100, 1780000000, 1780000000, "1.1.1.1"),
                        ("dev1", "c/tie3.jpg", 100, 1780000000, 1780000000, "1.1.1.1"),
                        ("dev1", "d/fallback.jpg", 120, 0, 1775000000, "1.1.1.1"),
                        ("dev1", "e/older.jpg", 130, 1770000000, 1770000000, "1.1.1.1"),
                        ("dev1", "f/unknown.jpg", 140, 0, 0, "1.1.1.1"),
                        ("dev2", "other/skip.jpg", 140, 1790000000, 1790000000, "1.1.1.2"),
                    ]
                    conn.executemany(
                        "INSERT INTO files (device_id, path, size, modified_time, uploaded_time, device_ip) "
                        "VALUES (?, ?, ?, ?, ?, ?)",
                        rows,
                    )
                    conn.commit()
                finally:
                    conn.close()

                # Page through strictly 2 items at a time — no duplicates, no skips!
                collected = []
                cursor = None
                page_num = 0
                months_seen = None
                total_seen = None
                while True:
                    page_num += 1
                    res = library_service.get_device_timeline_page(
                        "dev1",
                        limit=2,
                        before_ts=cursor["before_ts"] if cursor else None,
                        before_path=cursor["before_path"] if cursor else None,
                        include_months=(page_num == 1),
                    )
                    if page_num == 1:
                        months_seen = res["month_counts"]
                        total_seen = res["total"]
                    for item in res["files"]:
                        self.assertNotIn("sha256", item)
                        collected.append(item["path"])
                    if not res["has_more"]:
                        break
                    cursor = res["next_cursor"]
                    self.assertIsNotNone(cursor)

                self.assertEqual(
                    collected,
                    [
                        "a/tie1.jpg",
                        "b/tie2.jpg",
                        "c/tie3.jpg",
                        "d/fallback.jpg",
                        "e/older.jpg",
                        "f/unknown.jpg",
                    ],
                )
                self.assertEqual(total_seen, 6)
                self.assertIsNotNone(months_seen)
                self.assertEqual(months_seen[-1]["month_key"], "unknown")
                self.assertEqual(months_seen[-1]["count"], 1)

    def test_shared_timeline_page_caching_and_cursor(self):
        with tempfile.TemporaryDirectory() as tmp:
            for idx in range(5):
                p = os.path.join(tmp, f"img_{idx}.jpg")
                with open(p, "wb") as f:
                    f.write(b"x" * (10 + idx))
                os.utime(p, (1770000000 + idx * 10000, 1770000000 + idx * 10000))

            library_service._SHARED_TIMELINE_CACHE.clear()
            p1 = library_service.get_shared_timeline_page("src_test", tmp, limit=2, include_months=True)
            self.assertEqual(len(p1["files"]), 2)
            self.assertTrue(p1["has_more"])
            self.assertEqual(p1["total"], 5)
            self.assertEqual([x["path"] for x in p1["files"]], ["img_4.jpg", "img_3.jpg"])

            cur = p1["next_cursor"]
            p2 = library_service.get_shared_timeline_page(
                "src_test", tmp, limit=5, before_ts=cur["before_ts"], before_path=cur["before_path"]
            )
            self.assertEqual([x["path"] for x in p2["files"]], ["img_2.jpg", "img_1.jpg", "img_0.jpg"])
            self.assertFalse(p2["has_more"])

    def test_grid_micro_thumbnail_smaller_and_faster(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "large.jpg")
            cache_dir = os.path.join(tmp, "cache")
            os.makedirs(cache_dir, exist_ok=True)
            # Create a noisy-ish 1600x1200 JPEG so size difference is realistic
            img = Image.effect_noise((1600, 1200), 64).convert("RGB")
            img.save(src, format="JPEG", quality=92)

            with patch.object(thumbnail, "DEFAULT_THUMBNAIL_CACHE_DIR", cache_dir):
                grid_path = thumbnail.get_image_grid_thumbnail_path(src)
                std_path = thumbnail.get_image_thumbnail_path(src)

            self.assertIsNotNone(grid_path)
            self.assertIsNotNone(std_path)
            with Image.open(grid_path) as g:
                self.assertLessEqual(max(g.size), 256)
            with Image.open(std_path) as s:
                self.assertLessEqual(max(s.size), 512)
            self.assertLess(os.path.getsize(grid_path), os.path.getsize(std_path))


if __name__ == "__main__":
    unittest.main()
