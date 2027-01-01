"""Regression tests for online and offline Google Drive Reels behavior."""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from api.v1 import admin, feed, files, reels
from fastapi import HTTPException
from fastapi import Response
from starlette.requests import Request


class GoogleDriveReelSourceTests(unittest.TestCase):
    def test_new_admin_drive_share_defaults_to_reels(self) -> None:
        request = admin.AddSharedFolderRequest(path="https://drive.google.com/drive/folders/folder_id")

        self.assertTrue(request.available_in_reels)

    def test_disabled_drive_share_stays_offline_visible_but_not_online(self) -> None:
        entry = {
            "id": "drive-folder",
            "type": "google_drive",
            "drive_folder_id": "folder_id",
            "path": "https://drive.google.com/drive/folders/folder_id",
            "device_ids": ["phone"],
            "available_in_reels": False,
        }

        self.assertEqual(reels._online_shared_reel_entries([entry], "phone"), [])
        offline_sources = reels._visible_drive_sources([entry], "phone")
        self.assertEqual([source["drive_folder_id"] for source in offline_sources], ["folder_id"])

    def test_drive_video_catalog_filters_non_videos_and_caches_tree(self) -> None:
        reels._drive_reel_cache.clear()
        entry = {"id": "drive-folder", "drive_folder_id": "folder_id"}
        drive_files = [
            {
                "path": "video_id/Nested/movie.mp4",
                "name": "movie.mp4",
                "mime_type": "video/mp4",
                "size": 4096,
                "modified_time": 123,
            },
            {
                "path": "image_id/Nested/cover.jpg",
                "name": "cover.jpg",
                "mime_type": "image/jpeg",
                "size": 512,
                "modified_time": 124,
            },
        ]
        redis_values = {}

        class FakeRedis:
            def get(self, key):
                return redis_values.get(key)

            def setex(self, key, _ttl, value):
                redis_values[key] = value

        try:
            with (
                patch.object(reels, "drive_all_files", return_value=drive_files) as list_drive,
                patch("services.redis_service.get_redis_client", return_value=FakeRedis()),
            ):
                first = reels._drive_video_candidates(entry)
                # Simulate a different Gunicorn worker with an empty local cache.
                reels._drive_reel_cache.clear()
                second = reels._drive_video_candidates(entry)

            self.assertEqual(len(first), 1)
            self.assertEqual(first[0]["source_type"], "reel_shared")
            self.assertEqual(first[0]["source_key"], "drive-folder")
            self.assertEqual(first[0]["path"], "video_id/Nested/movie.mp4")
            self.assertEqual(second, first)
            list_drive.assert_called_once_with("folder_id")
        finally:
            reels._drive_reel_cache.clear()


class GoogleDriveReelEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def _call_endpoint(self, entry: dict, drive_candidates: list[dict]):
        catalog_row = {
            "source_type": "reel_shared",
            "source_key": entry["id"],
            "share_id": 17,
            "media_id": 29,
            "path": drive_candidates[0]["path"] if drive_candidates else "",
            "size": 4096,
            "modified_time": 123,
            "created_at": 123,
            "label": entry.get("label") or "Shared folder",
        }
        with (
            patch.object(reels, "verify_api_key_or_device_token"),
            patch.object(reels, "get_shared_dirs", return_value=[entry]),
            patch.object(reels.reels_repo, "get_recently_watched_reel_ids", return_value=(set(), set())),
            patch.object(reels, "_drive_video_candidates", return_value=drive_candidates) as catalog_drive,
            patch.object(reels.reels_repo, "bulk_get_or_create_library_reel_shares", return_value=[catalog_row]),
            patch.object(reels, "_schedule_reel_thumbnail_warm"),
            patch.object(reels.social_repo, "get_reactions_for_media_ids", return_value=({}, {})),
            patch.object(reels.social_repo, "get_comment_counts_for_media_ids", return_value={}),
            patch.object(reels.reels_repo, "get_repost_counts_for_media_ids", return_value={}),
            patch.object(reels.reels_repo, "get_user_reposted_info", return_value=(set(), set())),
            patch.object(reels.reels_repo, "get_saved_reel_ids", return_value=set()),
            patch.object(reels.reels_repo, "get_reel_view_counts", return_value={}),
            patch.object(reels.reels_repo, "get_reel_durations", return_value={}),
            patch.object(reels.reels_service, "calculate_bayesian_quality", return_value=0),
            patch.object(reels.reels_service, "deterministic_seed_jitter", return_value=0),
        ):
            response = await reels.get_shared_and_backups_reels(
                device_id="phone", source="shared", authorization="Bearer test"
            )
        return response, catalog_drive

    async def test_online_shared_shelf_contains_drive_video(self) -> None:
        entry = {
            "id": "drive-folder",
            "type": "google_drive",
            "drive_folder_id": "folder_id",
            "path": "https://drive.google.com/drive/folders/folder_id",
            "label": "Family Reels",
            "device_ids": ["phone"],
            "available_in_reels": True,
        }
        candidate = {
            "source_type": "reel_shared",
            "source_key": "drive-folder",
            "path": "video_id/movie.mp4",
            "size": 4096,
            "modified_time": 123,
        }

        result, drive_catalog = await self._call_endpoint(entry, [candidate])

        self.assertEqual(result["reels"][0]["library_source"], "reel_shared")
        self.assertEqual(result["reels"][0]["path"], candidate["path"])
        self.assertEqual(result["reels"][0]["shared_by"], "Family Reels")
        self.assertEqual(result["drive_sources"][0]["drive_folder_id"], "folder_id")
        drive_catalog.assert_called_once()

    async def test_admin_hidden_drive_folder_is_offline_sync_only(self) -> None:
        entry = {
            "id": "drive-folder",
            "type": "google_drive",
            "drive_folder_id": "folder_id",
            "path": "https://drive.google.com/drive/folders/folder_id",
            "device_ids": ["phone"],
            "available_in_reels": False,
        }

        result, drive_catalog = await self._call_endpoint(entry, [])

        self.assertEqual(result["reels"], [])
        self.assertEqual(result["drive_sources"][0]["id"], "drive-folder")
        drive_catalog.assert_not_called()


class GoogleDriveShareCreationTests(unittest.IsolatedAsyncioTestCase):
    async def test_mobile_added_drive_folder_defaults_on_and_duplicate_keeps_setting(self) -> None:
        config = {"SHARED_DIRS": []}
        request = files.AddGoogleDriveFolderRequest(
            link="https://drive.google.com/drive/folders/folder_id"
        )
        with (
            patch.object(files, "verify_api_key_or_device_token"),
            patch.object(files, "load_config", return_value=config),
            patch.object(files, "save_config"),
            patch("core.google_drive.folder_id_from_link", return_value="folder_id"),
            patch("core.google_drive.get_file", return_value={"mimeType": "application/vnd.google-apps.folder", "name": "Drive"}),
            patch("core.google_drive.list_children", return_value=[]),
        ):
            created = await files.add_shared_google_drive_folder(request, device_id="phone")
            self.assertTrue(created["entry"]["available_in_reels"])

            created["entry"]["available_in_reels"] = False
            duplicate = await files.add_shared_google_drive_folder(request, device_id="phone")

        self.assertTrue(duplicate["existing"])
        self.assertFalse(duplicate["entry"]["available_in_reels"])

    async def test_admin_and_phone_key_endpoints_return_effective_configured_key(self) -> None:
        config = {"GOOGLE_DRIVE_API_KEY": "effective-drive-key"}
        with (
            patch.object(admin, "_auth") as admin_auth,
            patch.object(admin, "load_config", return_value=config),
            patch.object(files, "verify_api_key_or_device_token") as device_auth,
            patch.object(files, "load_config", return_value=config),
        ):
            admin_response = Response()
            phone_response = Response()
            admin_result = await admin.get_google_drive_api_key(
                admin_response, authorization="Bearer test", token=None
            )
            phone_result = await files.get_shared_google_drive_api_key(
                device_id="phone", response=phone_response, authorization="Bearer test", token=None
            )

        self.assertEqual(admin_result, {"api_key": "effective-drive-key", "configured": True})
        self.assertEqual(phone_result, admin_result)
        self.assertEqual(admin_response.headers["cache-control"], "no-store, private")
        self.assertEqual(phone_response.headers["cache-control"], "no-store, private")
        admin_auth.assert_called_once()
        device_auth.assert_called_once_with("Bearer test", None, "phone", files.device_repo.verify_device_token)


class GoogleDriveReelPlaybackTests(unittest.IsolatedAsyncioTestCase):
    async def test_drive_reel_preview_uses_descendant_checked_media_stream(self) -> None:
        share = {
            "source_type": "reel_shared",
            "source_key": "drive-folder",
            "relative_path": "file_id/Nested/movie.mp4",
            "is_library_reel": True,
        }
        metadata = {"mimeType": "video/mp4"}
        request = Request({"type": "http", "method": "GET", "path": "/", "headers": []})
        with (
            patch.object(feed, "verify_api_key_or_device_token"),
            patch.object(feed, "_authorize_share_access", return_value=share),
            patch.object(feed, "_library_drive_metadata", new=AsyncMock(return_value=("file_id", metadata))),
            patch("api.v1.files._drive_media_response", return_value="drive-stream") as media_response,
            patch.object(feed, "_resolve_share_path") as filesystem_path,
        ):
            result = await feed.preview_share_item(7, request, "phone")

        self.assertEqual(result, "drive-stream")
        media_response.assert_called_once_with("file_id", request, metadata)
        filesystem_path.assert_not_called()

    async def test_drive_reel_metadata_checks_root_membership_and_video_type(self) -> None:
        share = {
            "source_type": "reel_shared",
            "source_key": "drive-folder",
            "relative_path": "file_id/Nested/movie.mp4",
            "is_library_reel": True,
        }
        entry = {
            "id": "drive-folder",
            "type": "google_drive",
            "drive_folder_id": "root_id",
        }
        with (
            patch.object(feed, "get_shared_dirs", return_value=[entry]),
            patch("core.google_drive.ensure_descendant", return_value={"mimeType": "video/mp4"}) as check_descendant,
        ):
            result = await feed._library_drive_metadata(share)

        self.assertEqual(result, ("file_id", {"mimeType": "video/mp4"}))
        check_descendant.assert_called_once_with("root_id", "file_id")

        with (
            patch.object(feed, "get_shared_dirs", return_value=[entry]),
            patch("core.google_drive.ensure_descendant", return_value={"mimeType": "image/jpeg"}),
        ):
            with self.assertRaises(HTTPException) as error:
                await feed._library_drive_metadata(share)
        self.assertEqual(error.exception.status_code, 404)

    async def test_shared_drive_feed_allows_photos_videos_and_local_drive_id(self) -> None:
        entry = {
            "id": "drive_root123",
            "type": "google_drive",
            "drive_folder_id": "root123",
        }
        photo_share = {
            "source_type": "shared",
            "source_key": "drive_root123",
            "relative_path": "img_id/Trips/photo.jpg",
            "is_library_reel": False,
        }
        local_drive_video_share = {
            "source_type": "shared",
            "source_key": "local_drive_root123",
            "relative_path": "vid_id/Trips/clip.mp4",
            "is_library_reel": False,
        }
        with (
            patch.object(feed, "get_shared_dirs", return_value=[entry]),
            patch("core.google_drive.ensure_descendant", side_effect=[
                {"mimeType": "image/jpeg"},
                {"mimeType": "video/mp4"},
            ]) as check_descendant,
        ):
            photo_res = await feed._library_drive_metadata(photo_share)
            video_res = await feed._library_drive_metadata(local_drive_video_share)

        self.assertEqual(photo_res, ("img_id", {"mimeType": "image/jpeg"}))
        self.assertEqual(video_res, ("vid_id", {"mimeType": "video/mp4"}))
        self.assertEqual(check_descendant.call_args_list[0].args, ("root123", "img_id"))
        self.assertEqual(check_descendant.call_args_list[1].args, ("root123", "vid_id"))

    async def test_shared_drive_feed_thumbnail_resizes_and_falls_back(self) -> None:
        share = {
            "source_type": "shared",
            "source_key": "drive_root123",
            "relative_path": "img_id/photo.jpg",
            "is_library_reel": False,
        }
        metadata = {
            "mimeType": "image/jpeg",
            "thumbnailLink": "https://lh3.googleusercontent.com/drive/abc=s220",
        }
        with (
            patch.object(feed, "verify_api_key_or_device_token"),
            patch.object(feed, "_authorize_share_access", return_value=share),
            patch.object(feed, "_library_drive_metadata", new=AsyncMock(return_value=("img_id", metadata))),
            patch("api.v1.files._fetch_drive_thumbnail", return_value=(b"jpeg-bytes", "image/jpeg")) as fetch_thumb,
        ):
            res = await feed.thumbnail_share_item(11, "phone")

        self.assertEqual(res.media_type, "image/jpeg")
        fetch_thumb.assert_called_once_with("https://lh3.googleusercontent.com/drive/abc=s800")

        # When all thumbnail URLs fail for an image, fall back to full Drive media response.
        with (
            patch.object(feed, "verify_api_key_or_device_token"),
            patch.object(feed, "_authorize_share_access", return_value=share),
            patch.object(feed, "_library_drive_metadata", new=AsyncMock(return_value=("img_id", {"mimeType": "image/jpeg"}))),
            patch("api.v1.files._fetch_drive_thumbnail", side_effect=RuntimeError("403")),
            patch("api.v1.files._drive_media_response", return_value="drive-img-fallback") as media_fallback,
        ):
            fallback_res = await feed.thumbnail_share_item(11, "phone")

        self.assertEqual(fallback_res, "drive-img-fallback")
        media_fallback.assert_called_once()

    async def test_shared_drive_feed_download_returns_raw_stream_for_heic(self) -> None:
        share = {
            "source_type": "shared",
            "source_key": "drive_root123",
            "relative_path": "heic_id/photo.heic",
            "is_library_reel": False,
        }
        metadata = {
            "mimeType": "image/heic",
            "thumbnailLink": "https://lh3.googleusercontent.com/drive/heic=s220",
        }
        request = Request({"type": "http", "method": "GET", "path": "/", "headers": []})
        with (
            patch.object(feed, "verify_api_key_or_device_token"),
            patch.object(feed, "_authorize_share_access", return_value=share),
            patch.object(feed, "_library_drive_metadata", new=AsyncMock(return_value=("heic_id", metadata))),
            patch("api.v1.files._drive_media_response", return_value="raw-heic-stream") as media_response,
            patch("api.v1.files._fetch_drive_thumbnail") as fetch_thumb,
        ):
            result = await feed.download_share_item(12, request, "phone")

        self.assertEqual(result, "raw-heic-stream")
        media_response.assert_called_once_with("heic_id", request, metadata)
        fetch_thumb.assert_not_called()

    def test_drive_all_files_preserves_base_path_and_root_cache(self) -> None:
        from core import google_drive

        def fake_children(folder_id: str) -> list[dict]:
            if folder_id == "sub_id":
                return [
                    {"id": "sub2_id", "name": "Day1", "mimeType": google_drive.FOLDER_MIME},
                    {"id": "f1", "name": "a.jpg", "mimeType": "image/jpeg", "size": "10"},
                ]
            if folder_id == "sub2_id":
                return [{"id": "f2", "name": "b.jpg", "mimeType": "image/jpeg", "size": "20"}]
            return []

        with (
            patch.object(google_drive, "list_children", side_effect=fake_children),
            patch.object(google_drive, "_remember_descendants") as remember,
        ):
            items = google_drive.all_files("sub_id", root_id="root_id", base_path="Trips")

        self.assertEqual(
            [item["path"] for item in items],
            ["f1/Trips/a.jpg", "f2/Trips/Day1/b.jpg"],
        )
        for call in remember.call_args_list:
            self.assertEqual(call.args[0], "root_id")

    async def test_list_shared_files_passes_drive_base_path(self) -> None:
        entry = {
            "id": "drive_root123",
            "type": "google_drive",
            "drive_folder_id": "root123",
            "label": "Drive Trips",
            "device_ids": ["all"],
        }
        with (
            patch.object(files, "verify_api_key_or_device_token"),
            patch.object(files, "_find_shared_dir", return_value=entry),
            patch.object(files, "drive_ensure_descendant", return_value={"mimeType": "application/vnd.google-apps.folder"}),
            patch.object(files, "drive_all_files", return_value=[{"path": "f1/Trips/a.jpg"}]) as all_files_mock,
        ):
            result = await files.list_shared_files("drive_root123", prefix="sub_id/Trips", device_id="phone")

        self.assertEqual(result["files"], [{"path": "f1/Trips/a.jpg"}])
        all_files_mock.assert_called_once_with("sub_id", root_id="root123", base_path="Trips")

    def test_drive_media_response_skips_html_and_falls_back_to_web_content_link(self) -> None:
        import io
        from unittest.mock import MagicMock

        html_resp = MagicMock()
        html_resp.status = 200
        html_resp.headers.get_content_type.return_value = "text/html"
        html_resp.headers.get.return_value = None

        mp4_resp = MagicMock()
        mp4_resp.status = 200
        mp4_resp.headers.get_content_type.return_value = "video/mp4"
        mp4_resp.headers.get.side_effect = lambda k: "4" if k == "Content-Length" else None
        mp4_resp.read.side_effect = [b"data", b""]

        request = Request({"type": "http", "method": "GET", "path": "/", "headers": []})
        metadata = {
            "mimeType": "video/mp4",
            "webContentLink": "https://drive.google.com/uc?id=vid1&export=download",
        }
        with (
            patch("config.load_config", return_value={}),
            patch.dict("os.environ", {"GOOGLE_DRIVE_API_KEY": "env-key"}, clear=False),
            patch("urllib.request.urlopen", side_effect=[html_resp, mp4_resp]) as urlopen_mock,
        ):
            response = files._drive_media_response("vid1", request, metadata)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.media_type, "video/mp4")
        html_resp.close.assert_called_once()
        self.assertIn("alt=media&supportsAllDrives=true&key=env-key", urlopen_mock.call_args_list[0].args[0].full_url)
        self.assertEqual(urlopen_mock.call_args_list[1].args[0].full_url, metadata["webContentLink"])

    async def test_search_shared_files_prefers_drive_folder_id(self) -> None:
        entry = {
            "id": "drive_root123",
            "type": "google_drive",
            "drive_folder_id": "root123",
            "path": "https://drive.google.com/drive/folders/fallback",
            "device_ids": ["all"],
        }
        with (
            patch.object(files, "verify_api_key_or_device_token"),
            patch.object(files, "_find_shared_dir", return_value=entry),
            patch.object(files, "drive_all_files", return_value=[{"name": "clip.mp4"}, {"name": "doc.pdf"}]) as all_files_mock,
        ):
            res = await files.search_shared_files("drive_root123", q="clip", device_id="phone")

        self.assertEqual(res, {"files": [{"name": "clip.mp4"}]})
        all_files_mock.assert_called_once_with("root123")


if __name__ == "__main__":
    unittest.main()
