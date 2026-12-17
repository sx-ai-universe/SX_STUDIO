"""SQLite database: projects and the activity log the dashboard charts are built from."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import BigInteger, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from sx_engine.core.config import settings

SCHEMA_VERSION = 3


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class Meta(Base):
    __tablename__ = "meta"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(Text)


class Project(Base):
    __tablename__ = "projects"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name: Mapped[str] = mapped_column(String(200))
    type: Mapped[str] = mapped_column(String(50), default="video_editing")
    status: Mapped[str] = mapped_column(String(20), default="draft")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    settings_json: Mapped[str] = mapped_column(Text, default="{}")


class Asset(Base):
    """Media the user imported. Only the path is stored; the file itself is never moved or changed."""
    __tablename__ = "assets"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id", ondelete="SET NULL"), nullable=True)
    path: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(20))  # video / audio / image
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # --- schema v2 (Phase 6) ---
    name: Mapped[str | None] = mapped_column(String(300), nullable=True)
    size: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    mtime: Mapped[float | None] = mapped_column(Float, nullable=True)
    fingerprint: Mapped[str | None] = mapped_column(String(64), nullable=True)  # size + head/tail hash, for relink
    duration: Mapped[float | None] = mapped_column(Float, nullable=True)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fps: Mapped[float | None] = mapped_column(Float, nullable=True)
    vcodec: Mapped[str | None] = mapped_column(String(40), nullable=True)
    acodec: Mapped[str | None] = mapped_column(String(40), nullable=True)
    has_audio: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    playable: Mapped[bool | None] = mapped_column(Boolean, nullable=True)  # the app window can play the original
    probe_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str | None] = mapped_column(String(20), nullable=True)  # ok / missing / changed / error
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CaptionTrack(Base):
    """Captions for one asset: timed lines (+ word timings) and the caption style. Phase 7."""
    __tablename__ = "caption_tracks"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    asset_id: Mapped[str] = mapped_column(ForeignKey("assets.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200), default="Captions")
    language: Mapped[str | None] = mapped_column(String(10), nullable=True)
    source: Mapped[str] = mapped_column(String(20), default="manual")  # whisper / srt / manual
    model_id: Mapped[str | None] = mapped_column(String(60), nullable=True)
    cues_json: Mapped[str] = mapped_column(Text, default="[]")
    style_json: Mapped[str] = mapped_column(Text, default="{}")
    layers_json: Mapped[str | None] = mapped_column(Text, nullable=True, default="[]")   # extra layers (captions/layers.py)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Activity(Base):
    __tablename__ = "activity"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    kind: Mapped[str] = mapped_column(String(40))  # project_created / project_updated / project_deleted
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


settings.data_dir.mkdir(parents=True, exist_ok=True)
engine = create_engine(f"sqlite:///{settings.db_path}", connect_args={"check_same_thread": False})


@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_conn, _):
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA journal_mode=WAL")  # survives crashes better, readers don't block writers
    cur.execute("PRAGMA foreign_keys=ON")
    cur.close()


SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def _migrate() -> None:
    """Additive migrations only (new nullable columns): existing data is never dropped or rewritten."""
    with engine.begin() as c:
        for model in (Asset, CaptionTrack):
            tbl = model.__tablename__
            have = {r[1] for r in c.execute(text(f"PRAGMA table_info({tbl})"))}
            for col in model.__table__.columns:
                if col.name not in have:
                    c.execute(text(f"ALTER TABLE {tbl} ADD COLUMN {col.name} {col.type.compile(engine.dialect)}"))


def init_db() -> None:
    Base.metadata.create_all(engine)
    _migrate()
    with SessionLocal() as s:
        m = s.get(Meta, "schema_version")
        if m is None:
            s.add(Meta(key="schema_version", value=str(SCHEMA_VERSION)))
        elif int(m.value) < SCHEMA_VERSION:
            m.value = str(SCHEMA_VERSION)
        s.commit()
