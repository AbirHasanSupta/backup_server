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


if __name__ == "__main__":
    unittest.main()
