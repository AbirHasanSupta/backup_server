"""Short-lived pairing challenges for authenticated Android-to-browser login."""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import secrets
import time

from fastapi import APIRouter, Header, HTTPException, Query, Request, status
from pydantic import BaseModel

from core.config import load_config
from core.security import extract_bearer_token, verify_api_key_or_device_token
from network_info import get_client_ip
from repositories import device_repo, web_login_repo

router = APIRouter(tags=["Web Login"])
REQUEST_TTL_SECONDS = 180
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class ApproveWebLoginRequest(BaseModel):
    code: str


class PollWebLoginRequest(BaseModel):
    poll_secret: str


def _qr_svg(code: str) -> str:
    import qrcode
    from qrcode.image.svg import SvgPathImage

    value = json.dumps({"type": "phone_backup_web_login", "code": code}, separators=(",", ":"))
    qr = qrcode.QRCode(box_size=6, border=3)
    qr.add_data(value)
    qr.make(fit=True)
    image = qr.make_image(image_factory=SvgPathImage)
    buffer = io.BytesIO()
    image.save(buffer)
    svg = buffer.getvalue().decode("utf-8")
    return svg[svg.find("<svg"):]


@router.post("/api/web-login/requests")
async def create_web_login_request(request: Request):
    """Create a short-lived challenge; it grants no access until Android approves it."""
    now = time.time()
    # Nginx overwrites X-Real-IP with the socket peer; unlike X-Forwarded-For,
    # it cannot be extended with a client-supplied spoofed prefix.
    client_ip = str(request.headers.get("x-real-ip") or get_client_ip(request)).strip() or "127.0.0.1"
    if web_login_repo.count_recent_requests(client_ip, now - 60) >= 10:
        raise HTTPException(status_code=429, detail="Too many login requests. Try again in a minute.")

    code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(8))
    request_id = secrets.token_urlsafe(18)
    poll_secret = secrets.token_urlsafe(32)
    web_login_repo.create_request(
        request_id=request_id,
        code_hash=_sha256(code),
        poll_hash=_sha256(poll_secret),
        client_ip=client_ip,
        created_at=now,
        expires_at=now + REQUEST_TTL_SECONDS,
    )
    return {
        "request_id": request_id,
        "poll_secret": poll_secret,
        "code": code,
        "qr_svg": _qr_svg(code),
        "expires_in": REQUEST_TTL_SECONDS,
    }


@router.post("/api/web-login/requests/{request_id}/poll")
async def poll_web_login_request(request_id: str, body: PollWebLoginRequest):
    """Poll a challenge using its private browser-only polling secret."""
    row = web_login_repo.get_request(request_id)
    if not row or not hmac.compare_digest(str(row.get("poll_hash") or ""), _sha256(body.poll_secret)):
        raise HTTPException(status_code=404, detail="Login request not found.")
    now = time.time()
    if float(row.get("expires_at") or 0) <= now:
        return {"status": "expired"}
    challenge_status = row.get("status")
    if challenge_status == "consumed":
        return {"status": "expired"}
    if challenge_status not in ("approved", "issued") or not row.get("device_id"):
        return {"status": "pending"}

    device_id = str(row["device_id"])
    device = device_repo.get_device_by_id(device_id)
    if not device or device.get("status") != "accepted":
        raise HTTPException(status_code=403, detail="The approving device is no longer available.")

    # Deterministic only for this high-entropy, browser-held challenge secret so a
    # lost poll response can be retried without persisting a bearer token in clear text.
    server_key = str(load_config().get("API_KEY") or "").encode("utf-8")
    if not server_key:
        raise HTTPException(status_code=503, detail="Web login is not configured on this server.")
    session_token = hmac.new(
        server_key,
        f"web-login:{request_id}:{body.poll_secret}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    token_hash = _sha256(session_token)
    if challenge_status == "approved":
        issued = web_login_repo.issue_session(
            request_id=request_id,
            token_hash=token_hash,
            device_id=device_id,
            now=now,
            expires_at=now + SESSION_TTL_SECONDS,
        )
        if not issued:
            row = web_login_repo.get_request(request_id) or {}
            if row.get("status") != "issued" or not device_repo.is_web_session_token(device_id, session_token):
                return {"status": "expired"}
    elif not device_repo.is_web_session_token(device_id, session_token):
        # A logged-out or expired session must not be resurrected by replaying
        # the browser's short-lived polling secret.
        return {"status": "expired"}
    return {
        "status": "approved",
        "device_id": device_id,
        "device_name": device_repo.format_device_display_name(device.get("username"), device.get("device_name")),
        "token": session_token,
        "expires_in": SESSION_TTL_SECONDS,
    }


@router.post("/api/web-login/approve")
async def approve_web_login(
    body: ApproveWebLoginRequest,
    device_id: str = Query(...),
    authorization: str | None = Header(None),
):
    """Approve a browser challenge using the native Android device credential."""
    bearer = extract_bearer_token(authorization)
    if not bearer or not device_repo.verify_registered_device_token(device_id, bearer):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Reconnect this phone to the server before linking a browser.")
    device = device_repo.get_device_by_id(device_id)
    if not device or device.get("status") != "accepted":
        raise HTTPException(status_code=403, detail="This phone is not an approved device on the server.")

    code = "".join(ch for ch in body.code.upper() if ch.isalnum())
    if len(code) != 8:
        raise HTTPException(status_code=400, detail="Enter the 8-character code shown in the browser.")
    approved = web_login_repo.approve_request(_sha256(code), device_id, time.time())
    if not approved:
        raise HTTPException(status_code=404, detail="That code is invalid, expired, or already linked.")
    return {"ok": True, "device_name": device_repo.format_device_display_name(device.get("username"), device.get("device_name"))}


@router.post("/api/web-login/logout")
async def logout_web_session(
    device_id: str = Query(...),
    authorization: str | None = Header(None),
    token: str | None = Query(None),
):
    bearer = extract_bearer_token(authorization) or token
    verify_api_key_or_device_token(authorization, token, device_id, device_repo.verify_device_token)
    if bearer and device_repo.is_web_session_token(device_id, bearer):
        web_login_repo.revoke_session(device_id, _sha256(bearer))
    return {"ok": True}
