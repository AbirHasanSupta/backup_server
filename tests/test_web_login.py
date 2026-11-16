"""Regression tests for scoped browser sessions and login replay protection."""

from __future__ import annotations

import unittest
from unittest.mock import patch

from fastapi import HTTPException

from api.v1 import admin, cleanup, sync, web_login


class WebLoginPollTests(unittest.IsolatedAsyncioTestCase):
    def _poll_patches(self, challenge_status: str, session_active: bool):
        return (
            patch.object(
                web_login.web_login_repo,
                "get_request",
                return_value={
                    "poll_hash": web_login._sha256("poll-secret"),
                    "expires_at": 1000,
                    "status": challenge_status,
                    "device_id": "phone-1",
                },
            ),
            patch.object(web_login.time, "time", return_value=500),
            patch.object(web_login, "load_config", return_value={"API_KEY": "server-key"}),
            patch.object(
                web_login.device_repo,
                "get_device_by_id",
                return_value={"status": "accepted", "device_name": "Phone", "username": None},
            ),
            patch.object(web_login.device_repo, "format_device_display_name", return_value="Phone"),
            patch.object(web_login.web_login_repo, "issue_session", return_value=True),
            patch.object(web_login.device_repo, "is_web_session_token", return_value=session_active),
        )

    async def test_approved_challenge_issues_session_once(self) -> None:
        patches = self._poll_patches("approved", True)
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5] as issue, patches[6]:
            result = await web_login.poll_web_login_request(
                "request-1", web_login.PollWebLoginRequest(poll_secret="poll-secret")
            )

        self.assertEqual(result["status"], "approved")
        self.assertEqual(result["device_id"], "phone-1")
        self.assertEqual(len(result["token"]), 64)
        issue.assert_called_once()
        self.assertEqual(issue.call_args.kwargs["request_id"], "request-1")

    async def test_issued_challenge_can_retry_only_while_session_is_active(self) -> None:
        patches = self._poll_patches("issued", True)
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5] as issue, patches[6]:
            result = await web_login.poll_web_login_request(
                "request-1", web_login.PollWebLoginRequest(poll_secret="poll-secret")
            )
        self.assertEqual(result["status"], "approved")
        issue.assert_not_called()

        patches = self._poll_patches("issued", False)
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5] as issue, patches[6]:
            result = await web_login.poll_web_login_request(
                "request-1", web_login.PollWebLoginRequest(poll_secret="poll-secret")
            )
        self.assertEqual(result, {"status": "expired"})
        issue.assert_not_called()

    async def test_consumed_challenge_cannot_be_replayed_after_logout(self) -> None:
        patches = self._poll_patches("consumed", False)
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5] as issue, patches[6]:
            result = await web_login.poll_web_login_request(
                "request-1", web_login.PollWebLoginRequest(poll_secret="poll-secret")
            )
        self.assertEqual(result, {"status": "expired"})
        issue.assert_not_called()


class ScopedWebHistoryTests(unittest.IsolatedAsyncioTestCase):
    async def test_browser_session_history_is_limited_to_its_device(self) -> None:
        with (
            patch.object(admin.device_repo, "is_web_session_token", return_value=True),
            patch.object(admin.file_repo, "get_sync_sessions_count", return_value=1) as count,
            patch.object(admin.file_repo, "get_sync_sessions", return_value=[{"device_id": "phone-1"}]) as sessions,
            patch.object(admin, "_auth") as auth,
        ):
            result = await admin.get_all_sync_history(
                device_id="phone-1", authorization="Bearer scoped-session"
            )

        auth.assert_not_called()
        count.assert_called_once_with("phone-1")
        sessions.assert_called_once_with("phone-1", 50, 0)
        self.assertEqual(result["sessions"], [{"device_id": "phone-1"}])

    async def test_browser_session_without_device_scope_is_not_admin_auth(self) -> None:
        with patch.object(admin, "_auth", side_effect=HTTPException(status_code=401)) as auth:
            with self.assertRaises(HTTPException):
                await admin.get_all_sync_history(authorization="Bearer scoped-session")
        auth.assert_called_once()


class BrowserSessionScopeTests(unittest.IsolatedAsyncioTestCase):
    async def test_browser_session_cannot_call_phone_sync_api(self) -> None:
        with (
            patch("core.security.load_config", return_value={"API_KEY": "server-key"}),
            patch.object(sync.device_repo, "verify_registered_device_token", return_value=False),
        ):
            with self.assertRaises(HTTPException) as raised:
                await sync.check_files(
                    sync.CheckFilesRequest(device_id="phone-1", files=[]),
                    authorization="Bearer scoped-browser-session",
                )
        self.assertEqual(raised.exception.status_code, 401)

    async def test_browser_session_cannot_call_phone_cleanup_api(self) -> None:
        with (
            patch("core.security.load_config", return_value={"API_KEY": "server-key"}),
            patch.object(cleanup.device_repo, "verify_registered_device_token", return_value=False),
        ):
            with self.assertRaises(HTTPException) as raised:
                await cleanup.cleanup_candidates(
                    source_id="phone-1",
                    authorization="Bearer scoped-browser-session",
                )
        self.assertEqual(raised.exception.status_code, 401)


if __name__ == "__main__":
    unittest.main()
