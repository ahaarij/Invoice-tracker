"""Logins: salted PBKDF2 password hashes, cookie sessions, admin/user roles, CSRF tokens (from fxlog)."""
from __future__ import annotations

import hashlib
import hmac
import secrets
import threading
import time

from fastapi import Request
from sqlalchemy.orm import Session

from .models import User

ITERATIONS = 260_000


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), ITERATIONS)
    return f"pbkdf2_sha256${ITERATIONS}${salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, iters, salt, digest = stored.split("$")
    except ValueError:
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), int(iters))
    return hmac.compare_digest(dk.hex(), digest)


# Failed-login throttle per IP address (in memory: the app runs as one process).
MAX_FAILURES = 5
WINDOW_SECONDS = 15 * 60
_failures: dict[str, list[float]] = {}
_failures_lock = threading.Lock()


def _recent(key: str, now: float) -> list[float]:
    hits = [t for t in _failures.get(key, []) if now - t < WINDOW_SECONDS]
    if hits:
        _failures[key] = hits
    else:
        _failures.pop(key, None)
    return hits


def login_blocked(keys) -> bool:
    now = time.monotonic()
    with _failures_lock:
        return any(len(_recent(k, now)) >= MAX_FAILURES for k in keys)


def login_failed(keys) -> None:
    now = time.monotonic()
    with _failures_lock:
        for k in keys:
            _failures[k] = _recent(k, now) + [now]


def login_ok(keys) -> None:
    with _failures_lock:
        for k in keys:
            _failures.pop(k, None)


class LoginRequired(Exception):
    pass


class Forbidden(Exception):
    pass


class CsrfError(Exception):
    pass


def current_user(request: Request, s: Session) -> User:
    uid = request.session.get("uid")
    user = s.get(User, uid) if uid else None
    if user is None or not user.active:
        request.session.clear()
        raise LoginRequired()
    return user


def require_admin(user: User) -> None:
    if user.role != "admin":
        raise Forbidden()


def csrf_token(request: Request) -> str:
    tok = request.session.get("csrf")
    if not tok:
        tok = secrets.token_urlsafe(32)
        request.session["csrf"] = tok
    return tok


async def read_form(request: Request) -> dict:
    """Parse a POSTed form and check its CSRF token."""
    form = await request.form()
    sent, expected = form.get("_csrf", ""), request.session.get("csrf", "")
    if not expected or not hmac.compare_digest(str(sent), str(expected)):
        raise CsrfError()
    return {k: v for k, v in form.items() if k != "_csrf"}


def check_csrf_header(request: Request) -> None:
    """JSON API calls send the session's CSRF token in X-CSRF-Token."""
    sent, expected = request.headers.get("x-csrf-token", ""), request.session.get("csrf", "")
    if not expected or not hmac.compare_digest(str(sent), str(expected)):
        raise CsrfError()
