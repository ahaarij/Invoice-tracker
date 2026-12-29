from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True)
    password_hash: Mapped[str] = mapped_column(String(256))
    role: Mapped[str] = mapped_column(String(16), default="user")      # admin | user
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class StateKey(Base):
    """One top-level part of the tracker's data (companies, targets, invoices, deals, alloc, ...), as JSON.
    Each save bumps its version; a save based on an older version is refused, so nobody overwrites
    someone else's change without seeing it."""
    __tablename__ = "state"
    key: Mapped[str] = mapped_column(String(48), primary_key=True)
    value: Mapped[str] = mapped_column(Text)
    version: Mapped[int] = mapped_column(Integer, default=1)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_by: Mapped[str | None] = mapped_column(String(64))


class AuditLog(Base):
    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    username: Mapped[str | None] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(32))
    summary: Mapped[str | None] = mapped_column(Text)


class WeeklyRegister(Base):
    """An approved weekly invoice register: what was reviewed and sent for one week (Monday to Sunday).
    Append-only. Nothing in the app updates or deletes a row, and the database refuses it too (see db.py),
    whoever asks, admins included. A change after approval is a new revision of the same week, with its reason;
    every earlier revision stays as it was."""
    __tablename__ = "weekly_registers"
    __table_args__ = (UniqueConstraint("week", "revision"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    week: Mapped[str] = mapped_column(String(10), index=True)          # the Monday, YYYY-MM-DD
    revision: Mapped[int] = mapped_column(Integer)                     # 1 = first approval, 2+ = amendments
    snapshot: Mapped[str] = mapped_column(Text)                        # the week's invoices as approved (JSON)
    sha256: Mapped[str] = mapped_column(String(64))
    invoices: Mapped[int] = mapped_column(Integer, default=0)
    reason: Mapped[str | None] = mapped_column(Text)                   # why it was amended (revision 2+)
    approved_by: Mapped[str] = mapped_column(String(64))
    approved_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
