"""Project operations. Deleting a project removes its record only — never media files."""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func, select

from sx_engine.projects.db import Activity, Asset, Project, SessionLocal, utcnow

PROJECT_TYPES = {
    "video_editing": "Video Editing",
    "captions": "Caption Studio",
    "motion_graphics": "Motion Graphics",
    "auto_cut": "Auto Cut",
    "audio": "Audio Studio",
}


def _to_dict(p: Project) -> dict:
    return {
        "id": p.id,
        "name": p.name,
        "type": p.type,
        "type_label": PROJECT_TYPES.get(p.type, p.type),
        "status": p.status,
        "created_at": p.created_at.isoformat(),
        "updated_at": p.updated_at.isoformat(),
    }


def list_projects(limit: int | None = None) -> list[dict]:
    with SessionLocal() as s:
        q = select(Project).order_by(Project.updated_at.desc())
        if limit:
            q = q.limit(limit)
        return [_to_dict(p) for p in s.scalars(q)]


def create_project(name: str, type_: str) -> dict:
    with SessionLocal() as s:
        p = Project(name=name.strip(), type=type_)
        s.add(p)
        s.flush()
        s.add(Activity(project_id=p.id, kind="project_created"))
        s.commit()
        return _to_dict(p)


def update_project(pid: str, name: str | None, status: str | None) -> dict | None:
    with SessionLocal() as s:
        p = s.get(Project, pid)
        if p is None:
            return None
        if name is not None:
            p.name = name.strip()
        if status is not None:
            p.status = status
        p.updated_at = utcnow()
        s.add(Activity(project_id=p.id, kind="project_updated"))
        s.commit()
        return _to_dict(p)


def delete_project(pid: str) -> bool:
    with SessionLocal() as s:
        p = s.get(Project, pid)
        if p is None:
            return False
        s.delete(p)
        s.add(Activity(project_id=pid, kind="project_deleted"))
        s.commit()
        return True


def summary() -> dict:
    with SessionLocal() as s:
        return {
            "projects": s.scalar(select(func.count()).select_from(Project)) or 0,
            "assets": s.scalar(select(func.count()).select_from(Asset)) or 0,
        }


def activity_minutes(since_ms: int) -> list[int]:
    """Minutes (Unix time // 60) that had a logged action (project, captions, import) since since_ms."""
    since = datetime.fromtimestamp(since_ms / 1000, tz=timezone.utc)
    with SessionLocal() as s:
        rows = s.scalars(select(Activity.at).where(Activity.at >= since)).all()
    return sorted({int((r if r.tzinfo else r.replace(tzinfo=timezone.utc)).timestamp() // 60) for r in rows})


def activity_by_day(days: int) -> list[dict]:
    """Real per-day event counts for the last `days` days (local dates), oldest first."""
    today = date.today()
    start = today - timedelta(days=days - 1)
    since = datetime.combine(start, datetime.min.time()).astimezone(timezone.utc)
    with SessionLocal() as s:
        rows = s.scalars(select(Activity.at).where(Activity.at >= since)).all()
    counts = Counter(
        (r if r.tzinfo else r.replace(tzinfo=timezone.utc)).astimezone().date() for r in rows
    )
    return [{"date": (start + timedelta(days=i)).isoformat(), "count": counts.get(start + timedelta(days=i), 0)}
            for i in range(days)]
