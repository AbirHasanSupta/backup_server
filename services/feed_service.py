"""services/feed_service.py — Unified Social Feed & Device Sharing Service."""

from __future__ import annotations

import os
from collections import OrderedDict
from typing import Any, Dict, List, Tuple

from repositories import device_repo, social_repo


class FeedService:
    @staticmethod
    def format_display_name(username: str | None, device_name: str | None, device_model: str | None = None) -> str | None:
        return device_repo.format_device_display_name(
            username=username,
            device_name=device_name,
            device_model=device_model,
            fallback="",
        ) or None

    def build_unified_feed(
        self,
        device_id: str,
        offset: int = 0,
        limit: int = 50,
        sort_by: str = "date",
        sort_dir: str = "desc",
    ) -> Tuple[List[Dict[str, Any]], bool, int]:
        """Build, globally sort, and paginate the unified device-to-device feed."""
        video_exts = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".3gp", ".m4v", ".wmv"}
        norm_sort_by = sort_by if sort_by in ("date", "name", "type", "size") else "date"
        reverse = (sort_dir or "desc").lower() != "asc"

        # 1. Received shares and own sent shares
        received = social_repo.get_device_shares_for_target(device_id)
        sent = social_repo.get_device_shares_by_sharer(device_id)

        seen_share_ids = set()
        all_shares = []

        for s in received:
            if s["share_id"] not in seen_share_ids:
                seen_share_ids.add(s["share_id"])
                all_shares.append({**s, "is_own_post": s["shared_by_device_id"] == device_id})

        for s in sent:
            if s["share_id"] not in seen_share_ids:
                seen_share_ids.add(s["share_id"])
                all_shares.append({**s, "is_own_post": True})

        # Exclude shares dedicated strictly to Reels
        all_shares = [
            s for s in all_shares
            if s.get("post_kind") not in ("reel_repost", "reels_only")
        ]

        # Group shares by share_group_id
        groups: OrderedDict[str, dict] = OrderedDict()
        display_name_cache: Dict[str, str] = {}
        for s in all_shares:
            gid = s.get("share_group_id") or f"__solo__{s['share_id']}"
            if gid not in groups:
                sharer_dev_id = s.get("shared_by_device_id") or ""
                if sharer_dev_id in display_name_cache:
                    shared_by = display_name_cache[sharer_dev_id]
                elif sharer_dev_id == "desktop-server":
                    shared_by = device_repo.get_device_display_name("desktop-server")
                    display_name_cache[sharer_dev_id] = shared_by
                else:
                    formatted = self.format_display_name(
                        s.get("shared_by_username"), s.get("shared_by_name"), device_model=s.get("shared_by_model")
                    )
                    if formatted and formatted != "Unknown device":
                        shared_by = formatted
                    else:
                        shared_by = device_repo.get_device_display_name(sharer_dev_id, fallback=sharer_dev_id or "Unknown device")
                    display_name_cache[sharer_dev_id] = shared_by

                groups[gid] = {
                    "group_id": gid,
                    "caption": s.get("group_caption") or s.get("caption"),
                    "shared_by": shared_by,
                    "shared_by_device_id": sharer_dev_id,
                    "created_at": s["created_at"],
                    "is_own_post": s["is_own_post"],
                    "post_kind": s.get("post_kind"),
                    "post_title": s.get("post_title"),
                    "items": [],
                }

            ext = os.path.splitext(s["relative_path"])[1].lower()
            groups[gid]["items"].append({
                "share_id": s["share_id"],
                "media_id": s["media_id"],
                "path": s["relative_path"],
                "size": s["size"],
                "modified_time": s["modified_time"],
                "is_video": s["source_type"] in ("rewind", "rewind_shared") or ext in video_exts,
            })

        group_list = list(groups.values())
        for g in group_list:
            g["items"].sort(key=lambda it: it["share_id"])
            g["_anchor_mid"] = g["items"][0]["media_id"] if g["items"] else None

        # Only fetch reactions for each post's anchor media_id (not every album item)
        # so we can keep unreacted posts above reacted posts globally before paginating.
        anchor_mids = [g["_anchor_mid"] for g in group_list if g["_anchor_mid"] is not None]
        counts_map, user_map = social_repo.get_reactions_for_media_ids(
            anchor_mids, current_source_id=device_id, scope="post"
        )

        def _sort_key(g: dict):
            first = g["items"][0] if g["items"] else {}
            first_path = str(first.get("path") or "")
            name = os.path.basename(first_path.replace("\\", "/")).lower()
            if norm_sort_by == "name":
                return (name, g["created_at"] or 0)
            if norm_sort_by == "size":
                total_size = sum(int(it.get("size") or 0) for it in g["items"])
                return (total_size, name)
            if norm_sort_by == "type":
                ext = os.path.splitext(name)[1].lower().lstrip(".")
                return (ext, name)
            # Default: date (post creation time)
            return (g.get("created_at") or first.get("modified_time") or 0, name)

        unreacted = [g for g in group_list if not (user_map.get(g["_anchor_mid"]) if g["_anchor_mid"] else None)]
        reacted = [g for g in group_list if (user_map.get(g["_anchor_mid"]) if g["_anchor_mid"] else None)]
        unreacted.sort(key=_sort_key, reverse=reverse)
        reacted.sort(key=_sort_key, reverse=reverse)
        sorted_groups = unreacted + reacted

        total = len(sorted_groups)
        safe_offset = max(0, offset)
        safe_limit = max(1, min(limit, 200))
        page_groups = sorted_groups[safe_offset: safe_offset + safe_limit]

        # Fetch comment counts ONLY for the paginated slice's anchor IDs
        page_anchor_mids = [g["_anchor_mid"] for g in page_groups if g["_anchor_mid"] is not None]
        comment_counts = social_repo.get_comment_counts_for_media_ids(page_anchor_mids, scope="post")

        posts = []
        for g in page_groups:
            anchor_mid = g["_anchor_mid"]
            posts.append({
                "kind": "share",
                "group_id": g["group_id"],
                "caption": g["caption"],
                "shared_by": g["shared_by"],
                "shared_by_device_id": g["shared_by_device_id"],
                "created_at": g["created_at"],
                "is_own_post": g["is_own_post"],
                "post_kind": g.get("post_kind"),
                "post_title": g.get("post_title"),
                "media_id": anchor_mid,
                "reaction_counts": counts_map.get(anchor_mid, {}) if anchor_mid else {},
                "user_reactions": user_map.get(anchor_mid, []) if anchor_mid else [],
                "comment_count": comment_counts.get(anchor_mid, 0) if anchor_mid else 0,
                "items": g["items"],
            })

        has_more = (safe_offset + safe_limit) < total
        return posts, has_more, total


feed_service = FeedService()
