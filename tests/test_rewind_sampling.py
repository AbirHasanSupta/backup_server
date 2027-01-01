import random
import unittest
import uuid
from datetime import datetime
from unittest.mock import patch

import database
import rewind


def _make_item(idx: int, year: int, month: int, day: int, ext: str = ".jpg") -> dict:
    dt = datetime(year, month, day, idx % 24, idx % 60, 0)
    return {
        "source_type": "device",
        "source_key": "dev_test",
        "relative_path": f"DCIM/{year}/{month:02d}/{day:02d}/img_{idx:05d}{ext}",
        "size": 1000 + idx,
        "modified_time": int(dt.timestamp()),
        "capture_time": int(dt.timestamp()),
        "cap_year": year,
        "cap_month": month,
        "cap_day": day,
    }


class RewindSamplingTests(unittest.TestCase):
    def test_yearly_5000_skewed_covers_all_12_months(self):
        # Simulate severe Jan/Feb skew: 4,800 items in Jan+Feb, only 20 in each of Mar-Dec.
        items: list[dict] = []
        idx = 0
        for _ in range(2400):
            items.append(_make_item(idx, 2026, 1, (idx % 28) + 1))
            idx += 1
        for _ in range(2400):
            items.append(_make_item(idx, 2026, 2, (idx % 28) + 1))
            idx += 1
        for m in range(3, 13):
            for _ in range(20):
                items.append(_make_item(idx, 2026, m, (idx % 28) + 1))
                idx += 1

        self.assertEqual(len(items), 5000)

        sample_a = rewind._sample_with_temporal_diversity(items, limit=15, is_yearly=True, rng=random.Random(101))
        sample_b = rewind._sample_with_temporal_diversity(items, limit=15, is_yearly=True, rng=random.Random(202))

        self.assertEqual(len(sample_a), 15)
        self.assertEqual(len({it["relative_path"] for it in sample_a}), 15)
        self.assertEqual({it["cap_month"] for it in sample_a}, set(range(1, 13)))
        self.assertEqual({it["cap_month"] for it in sample_b}, set(range(1, 13)))

        # Chronological progression preserved
        times_a = [it["capture_time"] for it in sample_a]
        self.assertEqual(times_a, sorted(times_a))

        # Distinct random selections across runs
        self.assertNotEqual(
            [it["relative_path"] for it in sample_a],
            [it["relative_path"] for it in sample_b],
        )

    def test_monthly_5000_skewed_covers_full_month(self):
        # 4,000 items on Day 1 + ~33 items on each of Days 2..31
        items: list[dict] = []
        idx = 0
        for _ in range(4000):
            items.append(_make_item(idx, 2026, 1, 1))
            idx += 1
        for d in range(2, 32):
            for _ in range(33):
                items.append(_make_item(idx, 2026, 1, d))
                idx += 1

        sample = rewind._sample_with_temporal_diversity(items, limit=15, is_yearly=False, rng=random.Random(7))
        self.assertEqual(len(sample), 15)
        self.assertEqual(len({it["relative_path"] for it in sample}), 15)

        days = [it["cap_day"] for it in sample]
        self.assertEqual(days, sorted(days))
        self.assertLessEqual(days[0], 3)
        self.assertGreaterEqual(days[-1], 28)

    def test_single_bucket_falls_back_to_uniform_random(self):
        items = [_make_item(i, 2026, 6, 15) for i in range(500)]
        sample = rewind._sample_with_temporal_diversity(items, limit=15, is_yearly=False, rng=random.Random(42))
        self.assertEqual(len(sample), 15)
        # Should NOT just be the first 15 items (indices 0..14)
        paths = {it["relative_path"] for it in sample}
        first_15 = {it["relative_path"] for it in items[:15]}
        self.assertNotEqual(paths, first_15)

    def test_small_pool_returns_all_sorted(self):
        items = [_make_item(i, 2026, m, 10) for i, m in enumerate([12, 3, 7, 1])]
        sample = rewind._sample_with_temporal_diversity(items, limit=15, is_yearly=True, rng=random.Random(1))
        self.assertEqual([it["cap_month"] for it in sample], [1, 3, 7, 12])

    def test_missing_cap_month_falls_back_to_capture_time(self):
        items = []
        for m in range(1, 13):
            for j in range(50):
                it = _make_item(m * 100 + j, 2026, m, 15)
                it["cap_month"] = None
                it["cap_day"] = None
                items.append(it)
        sample = rewind._sample_with_temporal_diversity(items, limit=15, is_yearly=True, rng=random.Random(9))
        months = {datetime.fromtimestamp(it["capture_time"]).month for it in sample}
        self.assertEqual(months, set(range(1, 13)))

    def test_get_reel_items_sqlite_reads_past_400_rows(self):
        database.init_db()
        dev_id = f"test_rewind_{uuid.uuid4().hex[:8]}"
        rows = []
        idx = 0
        now_ts = int(datetime(2025, 12, 31, 12, 0, 0).timestamp())
        # Insert 600 items in Jan+Feb and 10 items in each of Mar-Dec (700 total > old 400 cap)
        for m in (1, 2):
            for _ in range(300):
                dt = datetime(2025, m, (idx % 28) + 1, 12, 0, 0)
                rows.append(("device", dev_id, f"DCIM/2025/{m:02d}/p_{idx:04d}.jpg", 1000, int(dt.timestamp()), int(dt.timestamp()), m, dt.day, 2025, now_ts))
                idx += 1
        for m in range(3, 13):
            for _ in range(10):
                dt = datetime(2025, m, 15, 12, 0, 0)
                rows.append(("device", dev_id, f"DCIM/2025/{m:02d}/p_{idx:04d}.jpg", 1000, int(dt.timestamp()), int(dt.timestamp()), m, 15, 2025, now_ts))
                idx += 1

        conn = database.get_conn()
        try:
            conn.executemany(
                """
                INSERT INTO media_index
                    (source_type, source_key, relative_path, size, modified_time, capture_time, cap_month, cap_day, cap_year, indexed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
            conn.commit()
        finally:
            conn.close()

        try:
            with patch("rewind.load_config", return_value={"SHARED_DIRS": []}), \
                 patch("rewind._shared_sources_for_device", return_value=([("device", dev_id)], {})):
                items = rewind.get_reel_items(dev_id, 2025, None, randomize=True)
            self.assertEqual(len(items), rewind.MAX_ITEMS)
            self.assertEqual({it["cap_month"] for it in items}, set(range(1, 13)))
        finally:
            conn = database.get_conn()
            try:
                conn.execute("DELETE FROM media_index WHERE source_type = 'device' AND source_key = ?", (dev_id,))
                conn.commit()
            finally:
                conn.close()


if __name__ == "__main__":
    unittest.main()
