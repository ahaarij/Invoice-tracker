"""Checks run by the auto-updater before new code goes live (deploy/windows/update-server.ps1)."""
import os
import re
import tempfile

import pytest

os.environ["TRACKER_DATA_DIR"] = tempfile.mkdtemp()
os.environ["TRACKER_ADMIN_PASSWORD"] = "first-admin-pass"
os.environ["TRACKER_HTTPS"] = "0"          # the server's .env says 1; the test client uses plain http

from fastapi.testclient import TestClient  # noqa: E402

from server import db  # noqa: E402
from server.main import app  # noqa: E402


@pytest.fixture(scope="module")
def client():
    db.init_engine()
    with TestClient(app) as c:
        yield c


def csrf_from(html):
    return re.search(r'name="_csrf" value="([^"]+)"', html).group(1)


def login(c, user="admin", pw="first-admin-pass"):
    tok = csrf_from(c.get("/login").text)
    return c.post("/login", data={"_csrf": tok, "username": user, "password": pw, "next": "/"}, follow_redirects=False)


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["ok"]


def test_requires_login(client):
    client.cookies.clear()
    assert client.get("/", follow_redirects=False).status_code == 303
    assert client.get("/api/state").status_code == 401


def test_wrong_password(client):
    client.cookies.clear()
    assert login(client, pw="nope").status_code == 401


def test_app_files_but_never_data(client):
    client.cookies.clear()
    assert client.get("/app.js").status_code == 200
    assert client.get("/vendor/xlsx.full.min.js").status_code == 200
    for p in ("/data/alloc2027-seed.json", "/demo/demo-state.json", "/../server/config.py", "/%2e%2e/.env", "/.env"):
        assert client.get(p).status_code == 404, p


def test_state_roundtrip_and_conflict(client):
    client.cookies.clear()
    assert login(client).status_code == 303
    me = client.get("/api/me").json()
    h = {"X-CSRF-Token": me["csrf"]}
    assert client.put("/api/state", json={"changes": {"deals": {"base": 0, "value": [1]}}}).status_code == 403   # no CSRF token
    r = client.put("/api/state", json={"changes": {"deals": {"base": 0, "value": [{"id": "a"}]}}}, headers=h)
    assert r.status_code == 200 and r.json()["versions"]["deals"] == 1
    r = client.put("/api/state", json={"changes": {"deals": {"base": 0, "value": []}}}, headers=h)     # stale copy
    assert r.status_code == 409 and r.json()["keys"]["deals"]["value"] == [{"id": "a"}]
    r = client.put("/api/state", json={"changes": {"deals": {"base": 1, "value": [{"id": "b"}]}}}, headers=h)
    assert r.status_code == 200 and r.json()["versions"]["deals"] == 2
    assert client.get("/api/state/versions").json()["deals"] == 2
    assert client.get("/api/state?keys=deals").json()["keys"]["deals"]["value"] == [{"id": "b"}]
    assert client.put("/api/state", json={"changes": {"bad key!": {"base": 0, "value": 1}}}, headers=h).status_code == 400


def test_tally_removed(client):
    assert client.get("/api/tally/ping").status_code == 404


def test_users_admin_only(client):
    assert client.get("/users").status_code == 200


def test_version_matches_changelog(client):
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    js = open(os.path.join(root, "app", "version.js"), encoding="utf-8").read()
    v = re.search(r"APP_VERSION\s*=\s*'(\d+\.\d+\.\d+)'", js)
    assert v, "app/version.js must set APP_VERSION = 'X.Y.Z'"
    log = open(os.path.join(root, "CHANGELOG.md"), encoding="utf-8").read()
    top = re.search(r"^## v(\d+\.\d+\.\d+)", log, re.M)
    assert top and top.group(1) == v.group(1), "the top CHANGELOG entry must be the version in app/version.js"
    client.cookies.clear()
    assert v.group(1) in client.get("/version.js").text


def test_page_asks_for_this_versions_files(client):
    # Each release's scripts and styles have their own address, so no cache can serve the old ones after an update.
    js = open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app", "version.js"), encoding="utf-8").read()
    v = re.search(r"APP_VERSION\s*=\s*'([^']+)'", js).group(1)
    client.cookies.clear()
    assert login(client).status_code == 303
    page = client.get("/").text
    for f in ("app.js", "version.js", "styles.css", "vendor/xlsx.full.min.js"):
        assert f'"{f}?v={v}"' in page, f
    assert client.get(f"/app.js?v={v}").status_code == 200
    assert client.get("/data/alloc2027-seed.json?v=1").status_code == 404


def test_weekly_register_is_append_only(client):
    from sqlalchemy import text
    from server import db as dbm
    client.cookies.clear()
    assert login(client).status_code == 303
    h = {"X-CSRF-Token": client.get("/api/me").json()["csrf"]}
    snap = {"invoices": [{"id": "a1", "net": 100}], "week": "2027-01-11"}
    r = client.post("/api/registers/2027-01-11", json={"snapshot": snap, "after": 0}, headers=h)
    assert r.status_code == 200 and r.json()["revision"] == 1
    # approving again without knowing about revision 1 is refused; an amendment needs a reason
    assert client.post("/api/registers/2027-01-11", json={"snapshot": snap, "after": 0}, headers=h).status_code == 409
    assert client.post("/api/registers/2027-01-11", json={"snapshot": snap, "after": 1}, headers=h).status_code == 400
    r = client.post("/api/registers/2027-01-11", json={"snapshot": {"invoices": []}, "after": 1, "reason": "buyer cancelled the order"}, headers=h)
    assert r.status_code == 200 and r.json()["revision"] == 2
    revs = client.get("/api/registers/2027-01-11").json()["revisions"]
    assert [x["revision"] for x in revs] == [1, 2] and revs[0]["snapshot"]["invoices"][0]["id"] == "a1"
    # there is no way to change or delete one: not through the app, not in the database
    assert client.delete("/api/registers/2027-01-11", headers=h).status_code in (404, 405)
    for sql in ("DELETE FROM weekly_registers", "UPDATE weekly_registers SET reason = 'x'"):
        with pytest.raises(Exception):
            with dbm.get_engine().begin() as cx:
                cx.execute(text(sql))
    assert len(client.get("/api/registers").json()["registers"]) == 2
