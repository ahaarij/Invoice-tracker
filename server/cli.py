"""Command line: python -m server.cli <command>

  serve [--host 127.0.0.1 --port 8765]   run the tracker
  create-user NAME [--admin] [--password PW]
  backup FILE|FOLDER [--keep N]          safe copy of the SQLite database, even while running
  import-backup FILE.json [--as NAME]    load a tracker backup (Setup -> Download backup) into the server
"""
from __future__ import annotations

import argparse
import getpass
import json
import logging
import sys

from . import auth, db


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m server.cli")
    sub = p.add_subparsers(dest="cmd", required=True)
    sv = sub.add_parser("serve")
    sv.add_argument("--host", default="127.0.0.1")
    sv.add_argument("--port", type=int, default=8765)
    cu = sub.add_parser("create-user")
    cu.add_argument("username")
    cu.add_argument("--admin", action="store_true")
    cu.add_argument("--password")
    bk = sub.add_parser("backup")
    bk.add_argument("dest")
    bk.add_argument("--keep", type=int, default=0)
    ib = sub.add_parser("import-backup")
    ib.add_argument("path")
    ib.add_argument("--as", dest="who", default="import")
    a = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    if a.cmd == "serve":
        print(f"Starting the E-Invoicing Tracker... open http://localhost:{a.port}  (Ctrl+C to stop)", flush=True)
        import uvicorn
        db.init_engine()
        uvicorn.run("server.main:app", host=a.host, port=a.port, workers=1, log_level="info", proxy_headers=False)
        return
    if a.cmd == "backup":
        backup(a.dest, a.keep)
        return
    db.init_engine()
    if a.cmd == "create-user":
        from sqlalchemy import select
        from .models import User
        pw = a.password or getpass.getpass("Password: ")
        if len(pw) < 10:
            sys.exit("Password must be at least 10 characters.")
        with db.session_scope() as s:
            u = s.scalars(select(User).where(User.username == a.username)).first()
            if u is None:
                u = User(username=a.username)
                s.add(u)
            u.password_hash = auth.hash_password(pw)
            u.role = "admin" if a.admin else (u.role or "user")
            u.active = True
        print(f"User {a.username} saved ({'admin' if a.admin else u.role}).")
    elif a.cmd == "import-backup":
        import_backup(a.path, a.who)


def import_backup(path: str, who: str) -> None:
    from sqlalchemy import select
    from .main import KEY_RE
    from .models import AuditLog, StateKey, utcnow
    data = json.load(open(path, encoding="utf-8"))
    if not isinstance(data, dict) or "companies" not in data:
        sys.exit("This is not a tracker backup (Setup -> Download backup).")
    with db.session_scope() as s:
        n = 0
        for k, v in data.items():
            if not KEY_RE.match(k):
                continue
            r = s.get(StateKey, k)
            txt = json.dumps(v, separators=(",", ":"))
            if r is None:
                s.add(StateKey(key=k, value=txt, version=1, updated_by=who))
            else:
                r.value, r.version, r.updated_at, r.updated_by = txt, r.version + 1, utcnow(), who
            n += 1
        s.add(AuditLog(username=who, action="import", summary=f"backup {path}: {n} parts"))
    print(f"Imported {n} parts of the tracker's data. Users with the page open get them within 20 seconds.")


def backup(dest: str, keep: int = 0) -> None:
    import sqlite3
    from datetime import datetime
    from pathlib import Path
    from . import config
    url = config.database_url()
    if not url.startswith("sqlite:///"):
        sys.exit("backup only handles the SQLite database.")
    src = Path(url[len("sqlite:///"):])
    if not src.exists():
        sys.exit(f"No database at {src}")
    out = Path(dest)
    folder = out.is_dir() or not out.suffix
    if folder:
        out.mkdir(parents=True, exist_ok=True)
        out = out / f"tracker-{datetime.now():%Y%m%d-%H%M%S}.db"
    a, b = sqlite3.connect(src), sqlite3.connect(out)
    try:
        a.backup(b)
    finally:
        a.close()
        b.close()
    print(f"Backed up {src} -> {out}")
    if folder and keep > 0:
        for old in sorted(out.parent.glob("tracker-*.db"))[:-keep]:
            old.unlink()


if __name__ == "__main__":
    main()
