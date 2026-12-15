"""FastAPI app: logins, the tracker page, its shared data and the Tally bridge.
Run with `python -m server.cli serve`. Behind Cloudflare Tunnel it listens on 127.0.0.1 only."""
from __future__ import annotations

import json
import logging
import os
import re
import secrets
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.templating import Jinja2Templates
from sqlalchemy import delete, func, select
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.sessions import SessionMiddleware

from . import __version__, auth, config, db, tally
from .models import AuditLog, StateKey, User, utcnow

log = logging.getLogger("tracker.web")
templates = Jinja2Templates(directory=str(Path(__file__).parent / "templates"))
KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,40}$")
_write_lock = threading.Lock()          # one process: saves are applied one at a time


def ensure_bootstrap() -> None:
    with db.session_scope() as s:
        if s.scalar(select(func.count(User.id))) == 0:
            pw = os.environ.get("TRACKER_ADMIN_PASSWORD") or secrets.token_urlsafe(9)
            s.add(User(username="admin", password_hash=auth.hash_password(pw), role="admin"))
            msg = f"Created first login  ->  user: admin   password: {pw}   (change it under Account)"
            print("\n" + "=" * len(msg) + "\n" + msg + "\n" + "=" * len(msg) + "\n", flush=True)
            log.warning(msg)


@asynccontextmanager
async def lifespan(app: FastAPI):
    if db.get_engine() is None:
        db.init_engine()
    ensure_bootstrap()
    yield


app = FastAPI(title="E-Invoicing Tracker", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(GZipMiddleware, minimum_size=2048)
app.add_middleware(SessionMiddleware, secret_key=config.secret_key(), session_cookie="einvtracker",
                   same_site="lax", max_age=12 * 3600, https_only=config.https())


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


def is_api(request: Request) -> bool:
    return request.url.path.startswith("/api/")


@app.exception_handler(auth.LoginRequired)
async def _login_required(request: Request, exc):
    if is_api(request):
        return JSONResponse({"ok": False, "error": "login required"}, status_code=401)
    return RedirectResponse(f"/login?next={quote(str(request.url.path))}", status_code=303)


@app.exception_handler(auth.Forbidden)
async def _forbidden(request: Request, exc):
    if is_api(request):
        return JSONResponse({"ok": False, "error": "admins only"}, status_code=403)
    return HTMLResponse("<h1>Admins only</h1><p><a href='/'>Back</a></p>", status_code=403)


@app.exception_handler(auth.CsrfError)
async def _csrf(request: Request, exc):
    if is_api(request):
        return JSONResponse({"ok": False, "error": "session expired, reload the page"}, status_code=403)
    return HTMLResponse("<h1>Form expired</h1><p>Please go back, reload the page and try again.</p>", status_code=400)


class Ctx:
    def __init__(self, request: Request):
        self.request = request
        self.s = db.SessionLocal()
        self.user: User | None = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, *a):
        if exc_type:
            self.s.rollback()
        self.s.close()

    def login(self, admin: bool = False) -> User:
        self.user = auth.current_user(self.request, self.s)
        if admin:
            auth.require_admin(self.user)
        return self.user

    def render(self, name: str, status: int = 200, **kw):
        kw.update(request=self.request, user=self.user, csrf=auth.csrf_token(self.request), version=__version__,
                  flashes=self.request.session.pop("flashes", []))
        return templates.TemplateResponse(self.request, name, kw, status_code=status)


def flash(request: Request, msg: str, kind: str = "ok"):
    request.session.setdefault("flashes", []).append([kind, msg])


def redirect(url: str):
    return RedirectResponse(url, status_code=303)


def audit(s, username, action, summary):
    s.add(AuditLog(username=username, action=action, summary=summary))


def client_ip(request: Request) -> str:
    """Behind Cloudflare Tunnel every request arrives from localhost, so trust Cloudflare's header only then."""
    peer = request.client.host if request.client else ""
    if peer in ("127.0.0.1", "::1") and request.headers.get("cf-connecting-ip"):
        return request.headers["cf-connecting-ip"]
    return peer


# --------------------------------------------------------------------------- health
@app.get("/health")
def health():
    with db.session_scope() as s:
        s.execute(select(func.count(User.id)))
    return {"ok": True, "app": "einvoicing-tracker", "version": __version__}


# --------------------------------------------------------------------------- login & users
@app.get("/login", response_class=HTMLResponse)
def login_page(request: Request, next: str = "/"):
    with Ctx(request) as c:
        return c.render("login.html", next=next, error=None)


@app.post("/login")
async def login_post(request: Request):
    form = await auth.read_form(request)
    username = (form.get("username") or "").strip()
    keys = (client_ip(request),)
    with Ctx(request) as c:
        if auth.login_blocked(keys):
            return c.render("login.html", status=429, next=form.get("next") or "/", error="Too many failed attempts. Wait 15 minutes and try again.")
        u = c.s.scalars(select(User).where(User.username == username)).first()
        if u is None or not u.active or not auth.verify_password(form.get("password") or "", u.password_hash):
            auth.login_failed(keys)
            log.warning("failed login for %r from %s", username, keys[0])
            return c.render("login.html", status=401, next=form.get("next") or "/", error="Wrong username or password.")
        auth.login_ok(keys)
        request.session.clear()
        request.session["uid"] = u.id
        audit(c.s, u.username, "login", f"from {keys[0]}"); c.s.commit()
        nxt = form.get("next") or "/"
        return redirect(nxt if nxt.startswith("/") and not nxt.startswith("//") else "/")


@app.post("/logout")
async def logout(request: Request):
    await auth.read_form(request)
    request.session.clear()
    return redirect("/login")


@app.get("/account", response_class=HTMLResponse)
def account(request: Request):
    with Ctx(request) as c:
        c.login()
        return c.render("account.html", error=None)


@app.post("/account")
async def account_post(request: Request):
    form = await auth.read_form(request)
    with Ctx(request) as c:
        u = c.login()
        new = form.get("new_password") or ""
        if not auth.verify_password(form.get("old_password") or "", u.password_hash):
            return c.render("account.html", status=400, error="Current password is wrong.")
        if len(new) < 10 or new != form.get("confirm"):
            return c.render("account.html", status=400, error="New password must be at least 10 characters and match the confirmation.")
        u.password_hash = auth.hash_password(new)
        audit(c.s, u.username, "password", "changed own password"); c.s.commit()
        flash(request, "Password changed.")
        return redirect("/")


@app.get("/users", response_class=HTMLResponse)
def users_page(request: Request):
    with Ctx(request) as c:
        c.login(admin=True)
        users = c.s.scalars(select(User).order_by(User.username)).all()
        logs = c.s.scalars(select(AuditLog).order_by(AuditLog.id.desc()).limit(200)).all()
        return c.render("users.html", users=users, logs=logs, error=None, new_pw=None)


@app.post("/users")
async def users_post(request: Request):
    form = await auth.read_form(request)
    with Ctx(request) as c:
        me = c.login(admin=True)
        act, name = form.get("action"), (form.get("username") or "").strip()
        u = c.s.scalars(select(User).where(User.username == name)).first()
        new_pw = None
        if act == "add":
            if not re.match(r"^[A-Za-z0-9._@-]{2,64}$", name):
                flash(request, "Username: 2–64 letters, digits or . _ @ -", "err"); return redirect("/users")
            if u:
                flash(request, f"{name} already exists.", "err"); return redirect("/users")
            new_pw = secrets.token_urlsafe(9)
            c.s.add(User(username=name, password_hash=auth.hash_password(new_pw), role="admin" if form.get("admin") else "user"))
            audit(c.s, me.username, "user", f"added {name}")
        elif u and act == "reset":
            new_pw = secrets.token_urlsafe(9)
            u.password_hash = auth.hash_password(new_pw); u.active = True
            audit(c.s, me.username, "user", f"reset password of {name}")
        elif u and act in ("disable", "enable") and u.id != me.id:
            u.active = act == "enable"
            audit(c.s, me.username, "user", f"{act}d {name}")
        elif u and act in ("make-admin", "make-user") and u.id != me.id:
            u.role = "admin" if act == "make-admin" else "user"
            audit(c.s, me.username, "user", f"{name} is now {u.role}")
        c.s.commit()
        if new_pw:
            flash(request, f"Password for {name}: {new_pw}  (give it to them privately; they change it under Account)")
        return redirect("/users")


# --------------------------------------------------------------------------- the tracker page and its files
STATIC_OK = re.compile(r"^(?:vendor/)?[A-Za-z0-9._-]+\.(?:js|css|png|svg|ico)$")


@app.get("/", response_class=HTMLResponse)
@app.get("/index.html", response_class=HTMLResponse)
def index(request: Request):
    with Ctx(request) as c:
        c.login()
    return FileResponse(config.APP_DIR / "index.html", headers={"Cache-Control": "no-store"})


# --------------------------------------------------------------------------- shared data API
@app.get("/api/me")
def me(request: Request):
    with Ctx(request) as c:
        u = c.login()
        return {"app": "einvoicing-tracker", "user": u.username, "admin": u.role == "admin", "csrf": auth.csrf_token(request), "version": __version__}


def _rows(s, keys=None):
    q = select(StateKey)
    if keys:
        q = q.where(StateKey.key.in_(keys))
    return s.scalars(q).all()


def _state_json(rows) -> str:
    # The stored JSON is put into the reply as it is (no parse and re-encode of large data).
    parts = [f'{json.dumps(r.key)}:{{"version":{r.version},"by":{json.dumps(r.updated_by)},"at":{json.dumps(r.updated_at.isoformat() + "Z")},"value":{r.value}}}' for r in rows]
    return '{"keys":{' + ",".join(parts) + "}}"


@app.get("/api/state")
def get_state(request: Request, keys: str = ""):
    with Ctx(request) as c:
        c.login()
        want = [k for k in keys.split(",") if KEY_RE.match(k)] if keys else None
        return Response(_state_json(_rows(c.s, want)), media_type="application/json")


@app.get("/api/state/versions")
def state_versions(request: Request):
    with Ctx(request) as c:
        c.login()
        return {r.key: r.version for r in c.s.execute(select(StateKey.key, StateKey.version)).all()}


@app.put("/api/state")
async def put_state(request: Request):
    auth.check_csrf_header(request)
    body = await request.json()
    changes = body.get("changes") if isinstance(body, dict) else None
    if not isinstance(changes, dict) or not changes or not all(KEY_RE.match(k) for k in changes):
        return JSONResponse({"ok": False, "error": "bad request"}, status_code=400)
    with Ctx(request) as c:
        u = c.login()
        with _write_lock:
            rows = {r.key: r for r in _rows(c.s, list(changes))}
            conflicts = [k for k, ch in changes.items() if int(ch.get("base") or 0) != (rows[k].version if k in rows else 0)]
            if conflicts:
                return Response(_state_json([rows[k] for k in conflicts if k in rows])[:-1] + ',"conflicts":' + json.dumps(conflicts) + "}",
                                media_type="application/json", status_code=409)
            out, sizes = {}, []
            for k, ch in changes.items():
                v = ch.get("value")
                if v is None:
                    if k in rows:
                        c.s.execute(delete(StateKey).where(StateKey.key == k))
                    out[k] = 0
                    sizes.append(f"{k} removed")
                    continue
                txt = json.dumps(v, separators=(",", ":"))
                r = rows.get(k)
                if r is None:
                    r = StateKey(key=k, value=txt, version=1, updated_by=u.username)
                    c.s.add(r)
                else:
                    r.value, r.version, r.updated_at, r.updated_by = txt, r.version + 1, utcnow(), u.username
                out[k] = r.version
                sizes.append(f"{k} ({len(txt) // 1024} KB)")
            audit(c.s, u.username, "save", ", ".join(sizes))
            c.s.commit()
        return {"ok": True, "versions": out}


# --------------------------------------------------------------------------- Tally
@app.get("/api/tally/ping")
def tally_ping(request: Request):
    with Ctx(request) as c:
        c.login()
    return tally.ping()


@app.post("/api/tally/import")
async def tally_import(request: Request):
    auth.check_csrf_header(request)
    body = await request.json()
    with Ctx(request) as c:
        u = c.login()
        xml = str(body.get("xml", ""))
        if not tally.allowed(xml):
            return JSONResponse({"ok": False, "error": "only voucher imports and customer/supplier ledgers are allowed"}, status_code=400)
        try:
            raw = tally.send(xml)
        except Exception as e:
            audit(c.s, u.username, "tally", f"deal {body.get('deal')} {body.get('side')}: not reachable"); c.s.commit()
            return {"ok": False, "error": f"Tally not reachable from the server: {e}"}
        audit(c.s, u.username, "tally", f"posted deal {body.get('deal')} {body.get('side')}"); c.s.commit()
        return {"ok": True, "raw": raw}


# --------------------------------------------------------------------------- app files (last: catch-all)
@app.get("/{path:path}")
def static_file(path: str):
    # Only the app's code is served, never data files (app/data, app/demo) even if someone puts them there.
    if not STATIC_OK.match(path):
        return Response(status_code=404)
    f = (config.APP_DIR / path).resolve()
    if config.APP_DIR.resolve() not in f.parents or not f.is_file():
        return Response(status_code=404)
    return FileResponse(f, headers={"Cache-Control": "no-cache"})
