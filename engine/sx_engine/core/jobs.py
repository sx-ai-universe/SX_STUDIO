"""Background jobs (downloads, transcription, ...) with real progress, cancel and error reporting.

Jobs live in memory for the lifetime of the engine. Progress is whatever the job itself reports —
nothing here invents numbers.
"""
from __future__ import annotations

import logging
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable

log = logging.getLogger(__name__)


class Cancelled(Exception):
    pass


@dataclass
class Job:
    kind: str
    title: str
    target: str | None = None  # e.g. model id, so the UI can match jobs to items
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    status: str = "queued"  # queued / running / done / failed / cancelled
    progress: float | None = None  # 0..1, None = unknown
    message: str = ""
    error: str | None = None
    result: Any = None
    created: float = field(default_factory=time.time)
    updated: float = field(default_factory=time.time)
    _cancel: threading.Event = field(default_factory=threading.Event, repr=False)

    def update(self, progress: float | None = None, message: str | None = None) -> None:
        if progress is not None:
            self.progress = max(0.0, min(1.0, progress))
        if message is not None:
            self.message = message
        self.updated = time.time()

    def check_cancel(self) -> None:
        if self._cancel.is_set():
            raise Cancelled()

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def to_dict(self) -> dict:
        return {k: getattr(self, k) for k in ("id", "kind", "title", "target", "status", "progress", "message",
                                              "error", "created", "updated")} | {
            "result": self.result if self.status == "done" else None}


class JobManager:
    def __init__(self, workers: int = 3) -> None:
        self._workers = workers
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="sx-job")
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()

    def submit(self, kind: str, title: str, fn: Callable[[Job], Any], target: str | None = None) -> Job:
        job = Job(kind=kind, title=title, target=target)
        with self._lock:
            self._jobs[job.id] = job
            self._trim()
            if self._pool._shutdown:  # engine was restarted in the same process
                self._pool = ThreadPoolExecutor(max_workers=self._workers, thread_name_prefix="sx-job")
            self._pool.submit(self._run, job, fn)
        return job

    def _run(self, job: Job, fn: Callable[[Job], Any]) -> None:
        if job.cancelled:
            job.status = "cancelled"
            return
        job.status = "running"
        job.update()
        try:
            job.result = fn(job)
            job.status = "done"
            job.update(1.0)
        except Cancelled:
            job.status = "cancelled"
            job.update(message="Cancelled")
        except Exception as e:  # report the real error to the UI
            job.status = "failed"
            job.error = str(e) or e.__class__.__name__
            job.update()
            log.error("Job %s (%s) failed: %s\n%s", job.id, job.title, e, traceback.format_exc())

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def active_for(self, target: str) -> Job | None:
        return next((j for j in self._jobs.values() if j.target == target and j.status in ("queued", "running")), None)

    def list(self) -> list[Job]:
        return sorted(self._jobs.values(), key=lambda j: j.created, reverse=True)

    def cancel(self, job_id: str) -> bool:
        job = self._jobs.get(job_id)
        if job is None or job.status not in ("queued", "running"):
            return False
        job._cancel.set()
        if job.status == "queued":
            job.status = "cancelled"
        return True

    def _trim(self, keep: int = 100) -> None:
        done = [j for j in self.list() if j.status not in ("queued", "running")]
        for j in done[keep:]:
            self._jobs.pop(j.id, None)

    def shutdown(self) -> None:
        for j in self._jobs.values():
            j._cancel.set()
        self._pool.shutdown(wait=False, cancel_futures=True)


jobs = JobManager()
