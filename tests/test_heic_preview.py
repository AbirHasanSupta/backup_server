"""Tests for HEIC/HEIF thumbnail and browser-compatible image preview endpoints."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import PIL.Image
import pillow_heif

import database
import thumbnail
from api.v1 import admin
from server import app
from services.preview_service import PreviewService, guess_media_type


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


class HeicPreviewTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.cache_dir = os.path.join(self.temp_dir.name, "thumb_cache")
        os.makedirs(self.cache_dir, exist_ok=True)

        self.device_id = "test-device-heic"
        database.init_db()
        database.upsert_device("HEIC Phone", "127.0.0.1", device_id=self.device_id)
        self.token = database.ensure_device_token(self.device_id)

        self.heic_path = os.path.join(self.temp_dir.name, "IMG_0001.HEIC")
        heif_file = pillow_heif.from_pillow(PIL.Image.new("RGB", (120, 80), color=(40, 120, 200)))
        heif_file.save(self.heic_path, quality=80)

        self.jpg_path = os.path.join(self.temp_dir.name, "IMG_0002.jpg")
        PIL.Image.new("RGB", (64, 64), color=(200, 60, 40)).save(self.jpg_path, format="JPEG")

        self.txt_path = os.path.join(self.temp_dir.name, "notes.txt")
        with open(self.txt_path, "w", encoding="utf-8") as f:
            f.write("plain text")

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_thumbnail_and_preview_generation_produce_jpegs_for_heic(self) -> None:
        with patch.object(thumbnail, "DEFAULT_THUMBNAIL_CACHE_DIR", self.cache_dir):
            thumb_out = thumbnail.get_image_thumbnail_path(self.heic_path)
            prev_out = thumbnail.get_image_preview_path(self.heic_path)

        self.assertIsNotNone(thumb_out)
        self.assertIsNotNone(prev_out)
        self.assertNotEqual(thumb_out, prev_out)
        with PIL.Image.open(thumb_out) as t_img:
            self.assertEqual(t_img.format, "JPEG")
        with PIL.Image.open(prev_out) as p_img:
            self.assertEqual(p_img.format, "JPEG")
            self.assertEqual(p_img.size, (120, 80))

    @patch("api.v1.files.get_storage")
    def test_files_preview_transcodes_heic_and_keeps_download_raw(self, mock_get_storage) -> None:
        mock_get_storage.return_value.get_file_path.return_value = self.heic_path

        with patch.object(thumbnail, "DEFAULT_THUMBNAIL_CACHE_DIR", self.cache_dir):
            status, headers, body = _async_request(
                "GET",
                f"/api/files/preview?path=IMG_0001.HEIC&device_id={self.device_id}",
                headers={"Authorization": f"Bearer {self.token}"},
            )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "image/jpeg")
        self.assertTrue(body.startswith(b"\xff\xd8\xff"))

        dl_status, _, dl_body = _async_request(
            "GET",
            f"/api/files/download?path=IMG_0001.HEIC&device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(dl_status, 200)
        with open(self.heic_path, "rb") as f:
            self.assertEqual(dl_body, f.read())

    @patch("api.v1.files.get_storage")
    def test_files_preview_native_image_and_non_media_rejection(self, mock_get_storage) -> None:
        mock_get_storage.return_value.get_file_path.return_value = self.jpg_path
        status, headers, body = _async_request(
            "GET",
            f"/api/files/preview?path=IMG_0002.jpg&device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "image/jpeg")
        self.assertTrue(body.startswith(b"\xff\xd8\xff"))

        mock_get_storage.return_value.get_file_path.return_value = self.txt_path
        txt_status, _, _ = _async_request(
            "GET",
            f"/api/files/preview?path=notes.txt&device_id={self.device_id}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(txt_status, 400)

    def test_nginx_accel_redirects_transcoded_heic_preview(self) -> None:
        fake_cache = "/app_data/thumbnail_cache/heic_prev.jpg"
        with patch("services.preview_service.get_image_preview_path", return_value=fake_cache), patch(
            "os.path.isfile", return_value=True
        ), patch("os.path.abspath", side_effect=lambda p: p), patch.dict(
            os.environ, {"NGINX_ACCEL_ENABLED": "true"}, clear=False
        ):
            resp = PreviewService.get_image_preview_response("/backup_storage/Phone/IMG_0001.HEIC")

        self.assertIsNotNone(resp)
        self.assertEqual(resp.media_type, "image/jpeg")
        self.assertEqual(resp.headers["X-Accel-Redirect"], "/_internal/app_data/thumbnail_cache/heic_prev.jpg")

    def test_guess_media_type_fallback_for_slim_containers(self) -> None:
        with patch("services.preview_service.guess_type", return_value=(None, None)):
            self.assertEqual(guess_media_type("/photos/img.webp"), "image/webp")
            self.assertEqual(guess_media_type("/photos/img.HEIC"), "image/heic")
            self.assertEqual(guess_media_type("/videos/clip.mkv"), "video/x-matroska")

    @patch("api.v1.files._find_shared_dir")
    def test_shared_folder_preview_serves_jpeg_for_heic(self, mock_find_shared) -> None:
        mock_find_shared.return_value = {
            "id": "shared_0",
            "label": "Shared",
            "path": self.temp_dir.name,
            "device_ids": ["all"],
        }
        with patch.object(thumbnail, "DEFAULT_THUMBNAIL_CACHE_DIR", self.cache_dir):
            status, headers, body = _async_request(
                "GET",
                f"/api/shared/shared_0/preview?relative_path=IMG_0001.HEIC&device_id={self.device_id}",
                headers={"Authorization": f"Bearer {self.token}"},
            )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "image/jpeg")
        self.assertTrue(body.startswith(b"\xff\xd8\xff"))

    @patch("api.v1.feed._library_drive_metadata", return_value=None)
    @patch("api.v1.feed._resolve_share_path")
    @patch("api.v1.feed._authorize_share_access")
    def test_share_item_preview_serves_jpeg_for_heic(
        self, mock_auth_share, mock_resolve_path, _mock_drive
    ) -> None:
        mock_auth_share.return_value = {"share_id": 99, "source_type": "desktop"}
        mock_resolve_path.return_value = self.heic_path

        with patch.object(thumbnail, "DEFAULT_THUMBNAIL_CACHE_DIR", self.cache_dir):
            status, headers, body = _async_request(
                "GET",
                f"/api/share/99/preview?device_id={self.device_id}",
                headers={"Authorization": f"Bearer {self.token}"},
            )
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "image/jpeg")
        self.assertTrue(body.startswith(b"\xff\xd8\xff"))


class AdminHeifFilterAndUrlTests(unittest.IsolatedAsyncioTestCase):
    async def test_admin_device_files_includes_heif_and_encodes_preview_url(self) -> None:
        rows = [
            {"path": "DCIM/Photo #1.HEIF", "size": 1234, "modified_time": 1700000000},
        ]
        with patch.object(admin, "_auth"), patch.object(
            admin.file_repo, "search_files_for_device", return_value=rows
        ):
            res = await admin.search_device_files(
                device_id="dev-1",
                category="photos",
                authorization="Bearer key",
                token=None,
            )

        self.assertEqual(res["total"], 1)
        item = res["files"][0]
        self.assertEqual(item["category"], "photos")
        self.assertIn("/api/files/preview?", item["preview_url"])
        self.assertIn("%231.HEIF", item["preview_url"])


if __name__ == "__main__":
    unittest.main()
