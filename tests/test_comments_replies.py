import asyncio
import unittest
import uuid
from unittest.mock import patch

import database
from fastapi import HTTPException
from api.v1 import feed as feed_router
from repositories import device_repo


class CommentRepliesTest(unittest.TestCase):
    def setUp(self):
        database.init_db()
        tag = uuid.uuid4().hex[:8]
        self.dev_a = f"test_reply_a_{tag}"
        self.dev_b = f"test_reply_b_{tag}"
        self.media_1 = 900_000_000 + (int(tag, 16) % 10_000_000)
        self.media_2 = self.media_1 + 1
        self.created_comment_ids: list[int] = []
        device_repo.upsert_device("Pixel A", "192.0.2.10", self.dev_a, "ModelA", "alice")
        device_repo.upsert_device("Pixel B", "192.0.2.11", self.dev_b, "ModelB", "bob")

    def tearDown(self):
        conn = database.get_conn()
        try:
            for cid in self.created_comment_ids:
                conn.execute("DELETE FROM comments WHERE id = ?", (cid,))
            conn.execute("DELETE FROM comments WHERE media_id IN (?, ?)", (self.media_1, self.media_2))
            conn.commit()
        finally:
            conn.close()
        device_repo.remove_device(self.dev_a)
        device_repo.remove_device(self.dev_b)

    def test_create_list_reply_and_flatten_depth(self):
        with patch("api.v1.feed.verify_api_key_or_device_token", return_value=True):
            root = asyncio.run(
                feed_router.add_comment(
                    media_id=self.media_1,
                    body=feed_router.CommentRequest(source_id=self.dev_a, text="Root comment", scope="post"),
                    authorization="Bearer tok1",
                    token=None,
                )
            )
            self.created_comment_ids.append(root["id"])
            self.assertIsNone(root["parent_comment_id"])

            reply1 = asyncio.run(
                feed_router.add_comment(
                    media_id=self.media_1,
                    body=feed_router.CommentRequest(
                        source_id=self.dev_b,
                        text="@alice nice shot",
                        scope="post",
                        parent_comment_id=root["id"],
                    ),
                    authorization="Bearer tok2",
                    token=None,
                )
            )
            self.created_comment_ids.append(reply1["id"])
            self.assertEqual(reply1["parent_comment_id"], root["id"])

            # Replying to a reply flattens to the root comment (1-level depth).
            reply2 = asyncio.run(
                feed_router.add_comment(
                    media_id=self.media_1,
                    body=feed_router.CommentRequest(
                        source_id=self.dev_a,
                        text="@bob thanks!",
                        scope="post",
                        parent_comment_id=reply1["id"],
                    ),
                    authorization="Bearer tok1",
                    token=None,
                )
            )
            self.created_comment_ids.append(reply2["id"])
            self.assertEqual(reply2["parent_comment_id"], root["id"])

            listed = asyncio.run(
                feed_router.list_comments(
                    media_id=self.media_1,
                    device_id=self.dev_a,
                    scope="post",
                    authorization="Bearer tok1",
                    token=None,
                )
            )
            self.assertEqual(len(listed["comments"]), 3)
            self.assertIsNone(listed["comments"][0]["parent_comment_id"])
            self.assertEqual(listed["comments"][1]["parent_comment_id"], root["id"])
            self.assertEqual(listed["comments"][2]["parent_comment_id"], root["id"])

    def test_rejects_mismatched_media_or_scope_parent(self):
        with patch("api.v1.feed.verify_api_key_or_device_token", return_value=True):
            root = asyncio.run(
                feed_router.add_comment(
                    media_id=self.media_1,
                    body=feed_router.CommentRequest(source_id=self.dev_a, text="Post root", scope="post"),
                    authorization="Bearer tok1",
                    token=None,
                )
            )
            self.created_comment_ids.append(root["id"])

            with self.assertRaises(HTTPException) as ctx_media:
                asyncio.run(
                    feed_router.add_comment(
                        media_id=self.media_2,
                        body=feed_router.CommentRequest(
                            source_id=self.dev_b,
                            text="Wrong media",
                            scope="post",
                            parent_comment_id=root["id"],
                        ),
                        authorization="Bearer tok2",
                        token=None,
                    )
                )
            self.assertEqual(ctx_media.exception.status_code, 400)

            with self.assertRaises(HTTPException) as ctx_scope:
                asyncio.run(
                    feed_router.add_comment(
                        media_id=self.media_1,
                        body=feed_router.CommentRequest(
                            source_id=self.dev_b,
                            text="Wrong scope",
                            scope="reel",
                            parent_comment_id=root["id"],
                        ),
                        authorization="Bearer tok2",
                        token=None,
                    )
                )
            self.assertEqual(ctx_scope.exception.status_code, 400)

            with self.assertRaises(HTTPException) as ctx_missing:
                asyncio.run(
                    feed_router.add_comment(
                        media_id=self.media_1,
                        body=feed_router.CommentRequest(
                            source_id=self.dev_b,
                            text="Nonexistent parent",
                            scope="post",
                            parent_comment_id=999999999,
                        ),
                        authorization="Bearer tok2",
                        token=None,
                    )
                )
            self.assertEqual(ctx_missing.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
