"""Unit tests for author/target scoping of share, comment, and reaction WS events."""

from __future__ import annotations

import asyncio
import unittest
import uuid
from unittest.mock import patch

import database
from api.v1 import feed as feed_router
from repositories import device_repo, social_repo
from services.ws_service import WebSocketService


class NotificationTargetingTests(unittest.TestCase):
    def setUp(self):
        database.init_db()
        tag = uuid.uuid4().hex[:8]
        self.owner = f"test_owner_{tag}"
        self.viewer = f"test_viewer_{tag}"
        self.outsider = f"test_outsider_{tag}"
        self.created_comment_ids: list[int] = []
        self.created_share_groups: list[str] = []
        device_repo.upsert_device("Owner Phone", "192.0.2.1", self.owner, "ModelA", "alice")
        device_repo.upsert_device("Viewer Phone", "192.0.2.2", self.viewer, "ModelB", "bob")
        device_repo.upsert_device("Outsider Phone", "192.0.2.3", self.outsider, "ModelC", "carol")

        res = social_repo.create_device_share(
            shared_by_device_id=self.owner,
            target_device_ids=[self.viewer],
            caption="Test photo",
            items=[{
                "source_type": "device",
                "source_key": self.owner,
                "relative_path": f"DCIM/test_{tag}.jpg",
                "size": 1234,
                "modified_time": 1700000000,
            }],
        )
        self.group_id = res["group_id"]
        self.created_share_groups.append(self.group_id)
        conn = database.get_conn()
        try:
            row = conn.execute(
                "SELECT media_id FROM device_shares WHERE share_group_id = ? LIMIT 1",
                (self.group_id,),
            ).fetchone()
            self.media_id = int(row["media_id"])
        finally:
            conn.close()

    def tearDown(self):
        conn = database.get_conn()
        try:
            for cid in self.created_comment_ids:
                conn.execute("DELETE FROM comments WHERE id = ?", (cid,))
            conn.execute("DELETE FROM reactions WHERE media_id = ?", (self.media_id,))
            conn.commit()
        finally:
            conn.close()
        for gid in self.created_share_groups:
            social_repo.delete_device_share_group(gid, self.owner)
        for did in (self.owner, self.viewer, self.outsider):
            device_repo.remove_device(did)

    def test_notify_new_share_does_not_broadcast_to_non_targets(self):
        with (
            patch.object(WebSocketService, "notify_device") as mock_notify,
            patch.object(WebSocketService, "broadcast_event") as mock_broadcast,
        ):
            WebSocketService.notify_new_share(
                target_device_ids=[self.viewer, self.viewer, self.owner],
                group_id=self.group_id,
                caption="Private",
                shared_by="alice",
                shared_by_device_id=self.owner,
            )
            mock_broadcast.assert_not_called()
            self.assertEqual(mock_notify.call_count, 1)
            target_id, event_name, payload = mock_notify.call_args.args
            self.assertEqual(target_id, self.viewer)
            self.assertEqual(event_name, "new_share")
            self.assertEqual(payload["target_device_ids"], [self.viewer])

    def test_get_media_owner_device_ids_returns_author_only(self):
        owners = social_repo.get_media_owner_device_ids(self.media_id)
        self.assertEqual(owners, [self.owner])

    def test_comment_and_reaction_events_carry_owner_and_reply_author(self):
        with (
            patch("api.v1.feed.verify_api_key_or_device_token", return_value=True),
            patch("services.ws_service.ws_service.notify_new_reaction") as mock_react,
            patch("services.ws_service.ws_service.notify_new_comment") as mock_comment,
        ):
            asyncio.run(
                feed_router.react_media(
                    media_id=self.media_id,
                    body=feed_router.ReactRequest(source_id=self.viewer, emoji="❤️", scope="post"),
                    authorization="Bearer tok",
                    token=None,
                )
            )
            self.assertEqual(mock_react.call_args.kwargs["owner_device_ids"], [self.owner])
            self.assertEqual(mock_react.call_args.kwargs["group_id"], self.group_id)

            root = asyncio.run(
                feed_router.add_comment(
                    media_id=self.media_id,
                    body=feed_router.CommentRequest(source_id=self.viewer, text="Nice!", scope="post"),
                    authorization="Bearer tok",
                    token=None,
                )
            )
            self.created_comment_ids.append(root["id"])
            self.assertEqual(mock_comment.call_args.kwargs["owner_device_ids"], [self.owner])
            self.assertIsNone(mock_comment.call_args.kwargs["parent_comment_author_id"])
            self.assertEqual(mock_comment.call_args.kwargs["group_id"], self.group_id)

            reply = asyncio.run(
                feed_router.add_comment(
                    media_id=self.media_id,
                    body=feed_router.CommentRequest(
                        source_id=self.outsider,
                        text="Agreed!",
                        scope="post",
                        parent_comment_id=root["id"],
                    ),
                    authorization="Bearer tok",
                    token=None,
                )
            )
            self.created_comment_ids.append(reply["id"])
            self.assertEqual(mock_comment.call_args.kwargs["owner_device_ids"], [self.owner])
            self.assertEqual(mock_comment.call_args.kwargs["parent_comment_author_id"], self.viewer)
            self.assertEqual(mock_comment.call_args.kwargs["group_id"], self.group_id)


if __name__ == "__main__":
    unittest.main()
