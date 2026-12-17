import asyncio
import io
import json
import os
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from server import app
import database
from storage.local import LocalStorageBackend


def async_request(method: str, path: str, headers: dict | None = None, body: bytes | dict | None = None) -> tuple[int, dict, bytes]:
    if "?" in path:
        raw_path, query_string = path.split("?", 1)
    else:
        raw_path, query_string = path, ""

    headers_list = []
    if headers:
        for k, v in headers.items():
            headers_list.append((k.lower().encode("latin1"), str(v).encode("latin1")))

    req_body = b""
    if isinstance(body, dict):
        req_body = json.dumps(body).encode("utf-8")
        headers_list.append((b"content-type", b"application/json"))
        headers_list.append((b"content-length", str(len(req_body)).encode("latin1")))
    elif isinstance(body, bytes):
        req_body = body
        headers_list.append((b"content-length", str(len(req_body)).encode("latin1")))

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
    response_headers = {}
    response_body = bytearray()

    async def receive():
        return {"type": "http.request", "body": req_body, "more_body": False}

    async def send(message):
        nonlocal response_status, response_headers, response_body
        if message["type"] == "http.response.start":
            response_status = message["status"]
            for k, v in message.get("headers", []):
                response_headers[k.decode("latin1").lower()] = v.decode("latin1")
        elif message["type"] == "http.response.body":
            response_body.extend(message.get("body", b""))

    asyncio.run(app(scope, receive, send))
    return response_status, response_headers, bytes(response_body)


class WebFilesEndpointsTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.device_id = "test-device-web"
        self.token = "test-token-12345"

        database.init_db()
        database.upsert_device("Test Phone", "127.0.0.1", device_id=self.device_id)
        self.token = database.ensure_device_token(self.device_id)

        self.sample_file_rel = "photos/sample.jpg"
        self.sample_file_full = os.path.join(self.temp_dir.name, "photos", "sample.jpg")
        os.makedirs(os.path.dirname(self.sample_file_full), exist_ok=True)
        with open(self.sample_file_full, "wb") as f:
            f.write(b"\xFF\xD8\xFF\xE0\x00\x10JFIF" + b"\x00" * 100)

    def tearDown(self):
        self.temp_dir.cleanup()

    @patch("api.v1.files.get_storage")
    def test_metadata_endpoint(self, mock_get_storage):
        mock_storage = mock_get_storage.return_value
        mock_storage.get_file_path.return_value = self.sample_file_full

        status, headers, body = async_request(
            "GET",
            f"/api/files/metadata?relative_path={self.sample_file_rel}&device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"}
        )
        self.assertEqual(status, 200, body.decode("utf-8", errors="replace"))
        data = json.loads(body.decode("utf-8"))
        self.assertTrue(data.get("ok"))
        self.assertIn("metadata", data)
        meta = data["metadata"]
        self.assertEqual(meta["filename"], "sample.jpg")
        self.assertIn("size", meta)

    @patch("api.v1.files.get_storage")
    def test_download_zip_endpoint(self, mock_get_storage):
        mock_storage = mock_get_storage.return_value
        mock_storage.get_file_path.return_value = self.sample_file_full

        status, headers, body = async_request(
            "POST",
            "/api/files/download-zip",
            headers={"Authorization": f"Bearer {self.token}"},
            body={"paths": [self.sample_file_rel], "device_id": self.device_id, "filename": "test_export.zip"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "application/zip")
        self.assertIn("test_export.zip", headers.get("content-disposition", ""))

        buf = io.BytesIO(body)
        with zipfile.ZipFile(buf, "r") as zf:
            names = zf.namelist()
            self.assertIn("sample.jpg", names)

    def test_download_zip_empty_paths(self):
        status, _, body = async_request(
            "POST",
            "/api/files/download-zip",
            headers={"Authorization": f"Bearer {self.token}"},
            body={"paths": [], "device_id": self.device_id}
        )
        self.assertEqual(status, 400)

    @patch("api.v1.files.get_storage")
    def test_download_zip_missing_files_404(self, mock_get_storage):
        mock_storage = mock_get_storage.return_value
        mock_storage.get_file_path.return_value = os.path.join(self.temp_dir.name, "nonexistent.jpg")

        status, _, body = async_request(
            "POST",
            "/api/files/download-zip",
            headers={"Authorization": f"Bearer {self.token}"},
            body={"paths": ["nonexistent.jpg"], "device_id": self.device_id}
        )
        self.assertEqual(status, 404)

    def test_metadata_missing_path_400(self):
        status, _, body = async_request(
            "GET",
            f"/api/files/metadata?device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"}
        )
        self.assertEqual(status, 400)

    @patch("api.v1.files.get_storage")
    def test_metadata_missing_file_404(self, mock_get_storage):
        mock_storage = mock_get_storage.return_value
        mock_storage.get_file_path.return_value = os.path.join(self.temp_dir.name, "ghost.jpg")

        status, _, body = async_request(
            "GET",
            f"/api/files/metadata?relative_path=ghost.jpg&device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"}
        )
        self.assertEqual(status, 404)


class PhoneBackupLibraryManagementTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.device_id = "test-device-manage"
        database.init_db()
        database.upsert_device("Manage Phone", "127.0.0.1", device_id=self.device_id)
        self.token = database.ensure_device_token(self.device_id)
        self.storage = LocalStorageBackend(custom_root=self.temp_dir.name)
        self.device_root = self.storage._get_root(self.device_id)

        # Clean any leftover rows for this test device_id
        from repositories import file_repo
        existing = file_repo.get_files_for_device(self.device_id)
        if existing:
            file_repo.delete_file_records(self.device_id, [r["path"] for r in existing])

        # Create 3 DB records: 2 exist on disk, 1 is missing from disk
        self.present_a = "DCIM/Camera/keep.jpg"
        self.present_b = "DCIM/Vacation/beach.jpg"
        self.missing_c = "DCIM/GhostFolder/gone.jpg"
        self.missing_d = "DCIM/Camera/deleted_manually.jpg"

        for rel, data, on_disk in [
            (self.present_a, b"keep-bytes", True),
            (self.present_b, b"beach-bytes", True),
            (self.missing_c, b"gone-bytes", False),
            (self.missing_d, b"manual-bytes", False),
        ]:
            if on_disk:
                self.storage.save_bytes(rel, data, device_id=self.device_id)
            database.insert_file_and_touch_device(
                rel, len(data), 1700000000, 1700000001, "127.0.0.1", device_id=self.device_id
            )

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_missing_only_filter_for_browse_list_and_search(self):
        with patch("services.library_service.get_storage", return_value=self.storage):
            # Browse root with missing_only=true -> only DCIM folder
            st, _, body = async_request(
                "GET",
                f"/api/files/browse?device_id={self.device_id}&missing_only=true",
                headers={"Authorization": f"Bearer {self.token}"},
            )
            self.assertEqual(st, 200)
            data = json.loads(body.decode("utf-8"))
            self.assertEqual([f["name"] for f in data["folders"]], ["DCIM"])
            self.assertEqual(data["folders"][0]["file_count"], 2)

            # Browse DCIM with missing_only=true -> Camera (1) and GhostFolder (1), NOT Vacation!
            st, _, body = async_request(
                "GET",
                f"/api/files/browse?device_id={self.device_id}&prefix=DCIM&missing_only=true",
                headers={"Authorization": f"Bearer {self.token}"},
            )
            self.assertEqual(st, 200)
            data = json.loads(body.decode("utf-8"))
            folder_names = sorted(f["name"] for f in data["folders"])
            self.assertEqual(folder_names, ["Camera", "GhostFolder"])

            # List missing_only=true -> only missing_c and missing_d
            st, _, body = async_request(
                "GET",
                f"/api/files/list?device_id={self.device_id}&missing_only=true",
                headers={"Authorization": f"Bearer {self.token}"},
            )
            self.assertEqual(st, 200)
            listed = sorted(f["path"] for f in json.loads(body.decode("utf-8"))["files"])
            self.assertEqual(listed, sorted([self.missing_c, self.missing_d]))
            self.assertTrue(all(f["missing_on_disk"] for f in json.loads(body.decode("utf-8"))["files"]))

            # Search with missing_only=true
            st, _, body = async_request(
                "GET",
                f"/api/files/search?device_id={self.device_id}&q=.jpg&missing_only=true",
                headers={"Authorization": f"Bearer {self.token}"},
            )
            self.assertEqual(st, 200)
            searched = sorted(f["path"] for f in json.loads(body.decode("utf-8"))["files"])
            self.assertEqual(searched, sorted([self.missing_c, self.missing_d]))

    def test_soft_remove_db_only_and_reupload(self):
        with patch("services.library_service.get_storage", return_value=self.storage):
            # Soft remove present_a from DB only
            st, _, body = async_request(
                "POST",
                "/api/files/remove",
                headers={"Authorization": f"Bearer {self.token}"},
                body={"device_id": self.device_id, "paths": [self.present_a]},
            )
            self.assertEqual(st, 200, body.decode("utf-8"))
            res = json.loads(body.decode("utf-8"))
            self.assertTrue(res["ok"])
            self.assertEqual(res["action"], "remove")
            self.assertEqual(res["removed_from_db"], 1)
            self.assertEqual(res["deleted_from_disk"], 0)
            self.assertEqual(res["device_total_files"], 3)

            # Actual file MUST still exist on disk
            self.assertTrue(self.storage.exists(self.present_a, device_id=self.device_id))

            # Must not appear in browse/list anymore
            st, _, body = async_request(
                "GET",
                f"/api/files/list?device_id={self.device_id}",
                headers={"Authorization": f"Bearer {self.token}"},
            )
            paths = {f["path"] for f in json.loads(body.decode("utf-8"))["files"]}
            self.assertNotIn(self.present_a, paths)

            # Differential check now reports missing so it can be re-uploaded
            st, _, body = async_request(
                "POST",
                "/files/check",
                headers={"Authorization": f"Bearer {self.token}"},
                body={
                    "device_id": self.device_id,
                    "files": [{"relative_path": self.present_a, "modified_time": 1700000000, "size": 10}],
                },
            )
            self.assertEqual(st, 200)
            chk = json.loads(body.decode("utf-8"))
            self.assertEqual(chk["missing"], 1)

            # Re-uploading makes it appear again
        with patch("api.v1.sync.get_storage", return_value=self.storage):
            st, _, body = async_request(
                "POST",
                f"/upload/raw?relative_path={self.present_a}&modified_time=1700000002&size=10&device_id={self.device_id}",
                headers={"Authorization": f"Bearer {self.token}"},
                body=b"keep-bytes",
            )
            self.assertEqual(st, 200, body.decode("utf-8"))
            self.assertEqual(json.loads(body.decode("utf-8"))["status"], "uploaded")

        st, _, body = async_request(
            "GET",
            f"/api/files/list?device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        paths = {f["path"] for f in json.loads(body.decode("utf-8"))["files"]}
        self.assertIn(self.present_a, paths)

    def test_hard_delete_from_disk_and_db_and_empty_dirs(self):
        with patch("services.library_service.get_storage", return_value=self.storage):
            st, _, body = async_request(
                "POST",
                "/api/files/delete",
                headers={"Authorization": f"Bearer {self.token}"},
                body={"device_id": self.device_id, "paths": [self.present_b, self.missing_c]},
            )
            self.assertEqual(st, 200, body.decode("utf-8"))
            res = json.loads(body.decode("utf-8"))
            self.assertTrue(res["ok"])
            self.assertEqual(res["action"], "delete_disk")
            self.assertEqual(res["removed_from_db"], 2)
            self.assertEqual(res["deleted_from_disk"], 1)
            self.assertEqual(res["device_total_files"], 2)

            # File removed from disk AND empty Vacation folder cleaned up; device root remains
            self.assertFalse(self.storage.exists(self.present_b, device_id=self.device_id))
            self.assertFalse(os.path.exists(os.path.join(self.device_root, "DCIM", "Vacation")))
            self.assertTrue(os.path.isdir(self.device_root))

    def test_remove_with_folder_and_missing_only_keeps_present_files(self):
        with patch("services.library_service.get_storage", return_value=self.storage):
            st, _, body = async_request(
                "POST",
                "/api/files/remove",
                headers={"Authorization": f"Bearer {self.token}"},
                body={"device_id": self.device_id, "folders": ["DCIM/Camera"], "missing_only": True},
            )
            self.assertEqual(st, 200, body.decode("utf-8"))
            res = json.loads(body.decode("utf-8"))
            # Only missing_d in DCIM/Camera is removed; present_a remains!
            self.assertEqual(res["removed_from_db"], 1)

        st, _, body = async_request(
            "GET",
            f"/api/files/list?device_id={self.device_id}&prefix=DCIM/Camera",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        paths = [f["path"] for f in json.loads(body.decode("utf-8"))["files"]]
        self.assertEqual(paths, [self.present_a])

    def test_android_default_endpoints_preserve_exact_response_shape(self):
        st, _, body = async_request(
            "GET",
            f"/files/list?device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(st, 200)
        list_data = json.loads(body.decode("utf-8"))
        self.assertEqual(set(list_data.keys()), {"device_id", "files"})

        st, _, body = async_request(
            "GET",
            f"/files/browse?device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(st, 200)
        browse_data = json.loads(body.decode("utf-8"))
        self.assertEqual(set(browse_data.keys()), {"folders", "files"})

        st, _, body = async_request(
            "GET",
            f"/files/search?device_id={self.device_id}&q=keep",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(st, 200)
        search_data = json.loads(body.decode("utf-8"))
        self.assertEqual(set(search_data.keys()), {"device_id", "query", "files"})

    def test_anomalous_slashes_do_not_create_empty_folders_or_cycles(self):
        database.insert_file_and_touch_device(
            "/DCIM//Weird_Dir/img.jpg", 12, 1700000000, 1700000001, "127.0.0.1", device_id=self.device_id
        )
        try:
            with patch("services.library_service.get_storage", return_value=self.storage):
                st, _, body = async_request(
                    "GET",
                    f"/api/files/browse?device_id={self.device_id}&prefix=DCIM&missing_only=true",
                    headers={"Authorization": f"Bearer {self.token}"},
                )
                self.assertEqual(st, 200)
                folders = json.loads(body.decode("utf-8"))["folders"]
                self.assertTrue(all(f["name"] and f["path"] != "DCIM" for f in folders))
        finally:
            from repositories import file_repo
            file_repo.delete_file_records(self.device_id, ["/DCIM//Weird_Dir/img.jpg"])


if __name__ == "__main__":
    unittest.main()
