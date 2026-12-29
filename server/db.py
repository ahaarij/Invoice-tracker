"""Database engine and sessions. SQLite by default (WAL), any SQLAlchemy URL works."""
from __future__ import annotations

from contextlib import contextmanager

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from . import config


class Base(DeclarativeBase):
    pass


_engine = None
SessionLocal = sessionmaker(expire_on_commit=False)


def init_engine(url: str | None = None):
    global _engine
    url = url or config.database_url()
    kw = {}
    if url.startswith("sqlite"):
        kw["connect_args"] = {"check_same_thread": False, "timeout": 30}
    _engine = create_engine(url, future=True, **kw)
    if url.startswith("sqlite"):
        @event.listens_for(_engine, "connect")
        def _pragmas(dbapi_conn, _):
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA busy_timeout=30000")
            cur.close()
    SessionLocal.configure(bind=_engine)
    from . import models  # noqa: F401
    Base.metadata.create_all(_engine)
    if url.startswith("sqlite"):
        # approved weekly registers can never be changed or deleted, not even by an admin or a script
        with _engine.begin() as cx:
            for op in ("UPDATE", "DELETE"):
                cx.exec_driver_sql(f"CREATE TRIGGER IF NOT EXISTS weekly_registers_no_{op.lower()} BEFORE {op} ON weekly_registers "
                                   f"BEGIN SELECT RAISE(ABORT, 'approved weekly registers cannot be changed or deleted'); END")
    return _engine


def get_engine():
    return _engine


@contextmanager
def session_scope():
    s = SessionLocal()
    try:
        yield s
        s.commit()
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()
