import asyncio
import os
import tempfile
import unittest
import uuid
from unittest.mock import patch

from fastapi import HTTPException
from PIL import Image

import database
from api.v1 import files as files_router
from repositories import device_repo, file_repo


class FileMetadataTest(unittest.TestCase):
    def setUp(self):
        database.init_db()
        tag = uuid.uuid4().hex[:8]
        self.device_id = f"test_meta_{tag}"
        self.rel_path = f"DCIM/meta_{tag}.jpg"
        self.tmpdir = tempfile.TemporaryDirectory()
        self.img_path = os.path.join(self.tmpdir.name, f"meta_{tag}.jpg")
        img = Image.new("RGB", (120, 80), color=(32, 128, 220))
        img.save(self.img_path, format="JPEG")

        device_repo.upsert_device("Meta Phone", "192.0.2.50", self.device_id, "ModelX", "metauser")
        file_repo.insert_file(
            self.rel_path,
            os.path.getsize(self.img_path),
            1700000000,
            1700000100,
            "192.0.2.50",
            None,
            "a" * 64,
            device_id=self.device_id,
        )

    def tearDown(self):
        file_repo.delete_file_records(self.device_id, [self.rel_path])
        device_repo.remove_device(self.device_id)
        self.tmpdir.cleanup()

    def test_metadata_includes_dimensions_format_and_backup_hash(self):
        class _DummyStorage:
            def __init__(self, path):
                self._path = path

            def get_file_path(self, rel, device_id=None):
                return self._path

        with patch("api.v1.files.verify_api_key_or_device_token", return_value=True), \
             patch("api.v1.files.get_storage", return_value=_DummyStorage(self.img_path)):
            res = asyncio.run(
                files_router.get_file_metadata(
                    path=None,
                    relative_path=self.rel_path,
                    device_id=self.device_id,
                    source_id="phone",
                    authorization="Bearer test",
                    token=None,
                )
            )

        self.assertTrue(res["ok"])
        meta = res["metadata"]
        self.assertEqual(meta["width"], 120)
        self.assertEqual(meta["height"], 80)
        self.assertEqual(meta["format"], "JPEG")
        self.assertEqual(meta["sha256"], "a" * 64)
        self.assertEqual(meta["uploaded_time"], 1700000100)
        self.assertTrue(meta["backup_verified"])
        self.assertGreater(meta["size"], 0)

    def test_metadata_rejects_shared_traversal(self):
        with patch("api.v1.files.verify_api_key_or_device_token", return_value=True), \
             patch("api.v1.files.get_shared_dirs", return_value=[{"id": "s1", "path": self.tmpdir.name}]):
            with self.assertRaises(HTTPException) as ctx:
                asyncio.run(
                    files_router.get_file_metadata(
                        path=None,
                        relative_path="../../etc/passwd",
                        device_id=self.device_id,
                        source_id="s1",
                        authorization="Bearer test",
                        token=None,
                    )
                )
        self.assertEqual(ctx.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
