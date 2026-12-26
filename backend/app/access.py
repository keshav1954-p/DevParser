import os
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from threading import BoundedSemaphore, Lock
from typing import Annotated
from urllib.parse import urlparse
from uuid import UUID

import httpx
import jwt
from dotenv import load_dotenv
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

load_dotenv(Path(__file__).resolve().parents[1] / ".env", encoding="utf-8-sig")
URL = os.getenv("SUPABASE_URL", "").rstrip("/")
KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
ISSUER = os.getenv("SUPABASE_JWT_ISSUER") or URL + "/auth/v1"
AUDIENCE = os.getenv("SUPABASE_JWT_AUDIENCE") or "authenticated"
JWKS = os.getenv("SUPABASE_JWKS_URL") or ISSUER + "/.well-known/jwks.json"
UPLOAD = int(os.getenv("UPLOAD_BYTES", "32000"))
LIMITS = {
    name: int(os.getenv("LIMIT_" + name.upper(), default))
    for name, default in {
        "static": 30,
        "review": 4,
        "explain": 6,
        "refactor": 4,
        "upload": 10,
    }.items()
}
capacity = int(os.getenv("MAX_ACTIVE", "3"))
if min(capacity, *LIMITS.values(), UPLOAD) < 1 or UPLOAD > 65536:
    raise RuntimeError("Invalid resource limits")
if URL or KEY:
    for address in (URL, ISSUER, JWKS):
        parsed = urlparse(address)
        if not parsed.hostname or not (
            parsed.scheme == "https"
            or (
                parsed.scheme == "http"
                and parsed.hostname in {"localhost", "127.0.0.1"}
            )
        ):
            raise RuntimeError("Use HTTPS or local Supabase")
    if not KEY.startswith("sb_publishable_"):
        raise RuntimeError("Set a Supabase publishable key")
keys = jwt.PyJWKClient(JWKS, lifespan=300, timeout=5) if URL else None
bearer = HTTPBearer(auto_error=False)
slots = BoundedSemaphore(capacity)
lock = Lock()
windows = {}


def throttle(user, operation):
    now = time.monotonic()
    with lock:
        for key in list(windows):
            if windows[key][-1] <= now - 60:
                del windows[key]
        events = windows.setdefault((user, operation), deque())
        while events and events[0] <= now - 60:
            events.popleft()
        if len(events) >= LIMITS[operation]:
            raise HTTPException(429, "Rate limit reached. Retry in a minute.")
        events.append(now)


@dataclass(frozen=True)
class Account:
    id: UUID
    token: str = field(repr=False)

    def db(self, path, method="GET", body=None, **params):
        try:
            response = httpx.request(
                method,
                URL + "/rest/v1/" + path,
                params=params,
                json=body,
                headers={
                    "apikey": KEY,
                    "Authorization": "Bearer " + self.token,
                    "Prefer": "return=representation",
                },
                timeout=10,
                trust_env=False,
            )
            if response.status_code in (401, 403, 404, 409):
                raise HTTPException(
                    response.status_code,
                    "Access denied, missing resource or stale revision.",
                )
            response.raise_for_status()
            return response.json() if response.content else []
        except (httpx.HTTPError, ValueError):
            raise HTTPException(
                503, "Database unavailable or migration missing."
            ) from None

    def one(self, table, identifier, **params):
        rows = self.db(table, id=f"eq.{identifier}", **params)
        if not rows:
            raise HTTPException(404, "Record not found.")
        return rows[0]


def authenticate(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> Account:
    if not credentials:
        raise HTTPException(401, "Sign in required.")
    if not keys:
        raise HTTPException(503, "Configure Supabase in the backend.")
    token = credentials.credentials
    try:
        header = jwt.get_unverified_header(token)
        if header.get("alg") not in ("ES256", "RS256") or not header.get("kid"):
            raise ValueError
        signing = keys.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing.key,
            algorithms=["ES256", "RS256"],
            issuer=ISSUER,
            audience=AUDIENCE,
            options={"require": ["exp", "iat", "sub", "role"]},
        )
        if claims["role"] != "authenticated" or claims.get("is_anonymous"):
            raise HTTPException(403, "Verified account required.")
        return Account(UUID(claims["sub"]), token)
    except jwt.exceptions.PyJWKClientConnectionError:
        raise HTTPException(503, "Signing keys unavailable.") from None
    except (jwt.PyJWTError, ValueError, TypeError, AttributeError):
        raise HTTPException(401, "Invalid or expired access token.") from None
