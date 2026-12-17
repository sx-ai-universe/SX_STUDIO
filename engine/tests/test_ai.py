"""Phase 5: model manager, jobs, tool validation, assistant flow and AI API routes.
Network downloads are simulated with httpx.MockTransport — no real files are fetched here."""
import hashlib
import io
import json
import re
import time
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient

from sx_engine.ai import assistant, tools
from sx_engine.ai.llm import runtime
from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.core.jobs import JobManager
from sx_engine.models import manager

H = {"X-SX-Token": "test-token"}


# ---------------- catalog ----------------
def test_catalog_is_pinned_and_hashed():
    cat = manager.catalog()
    assert {m["kind"] for m in cat} == {"asr", "llm", "runtime"}
    for m in cat:
        assert m["files"], m["id"]
        for f in m["files"]:
            assert re.fullmatch(r"[0-9a-f]{64}", f["sha256"]), (m["id"], f["path"])
            assert f["size"] > 0 and f["url"].startswith("https://")
            # pinned: a commit hash (Hugging Face), a fixed release tag (GitHub) or one exact PyPI wheel file
            # (a versioned file name, and the sha256 is checked) — never "main"/"latest"
            assert re.search(r"/resolve/[0-9a-f]{40}/|/releases/download/b\d+/|^https://files\.pythonhosted\.org/packages/"
                             r"[0-9a-f/]+/[\w.]+-\d[\w.]*-py3-none-win_amd64\.whl$", f["url"]), f["url"]


def test_model_dir_cannot_escape():
    with pytest.raises(ValueError):
        manager.model_dir("../evil")


def test_runtime_choice_follows_driver():
    gpu = lambda cuda: {"gpus": [{"cuda_driver_version": cuda, "vram_total_mb": 12288}], "ram_total_gb": 32}
    assert manager.best_runtime(gpu("13.5")) == "llama-cuda13"
    assert manager.best_runtime(gpu("12.6")) == "llama-cuda12"
    assert manager.best_runtime({"gpus": [], "ram_total_gb": 16}) == "llama-cpu"


# ---------------- downloads (simulated) ----------------
def _fake_spec(monkeypatch, mid, files):
    spec = {"id": mid, "kind": "asr", "name": mid, "description": "", "license": "MIT", "source": "test",
            "revision": "r1", "vram_gb": 0.1, "files": files}
    monkeypatch.setattr(manager, "catalog", lambda: [spec])
    return spec


def _serve(monkeypatch, blobs: dict[str, bytes], seen: list | None = None):
    def handler(req: httpx.Request):
        data = blobs[req.url.path]
        if seen is not None:
            seen.append(req.headers.get("range"))
        rng = req.headers.get("range")
        if rng:
            start = int(rng.split("=")[1].rstrip("-"))
            return httpx.Response(206, content=data[start:])
        return httpx.Response(200, content=data)
    real = httpx.Client
    monkeypatch.setattr(manager.httpx, "Client", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))


def _wait(job, timeout=20):
    t = time.time()
    while job.status in ("queued", "running") and time.time() - t < timeout:
        time.sleep(0.05)
    return job


def _file(path, data, **kw):
    return {"url": f"https://example.test/{path}", "path": path, "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), **kw}


def test_install_verify_remove(monkeypatch):
    data = b"model-bytes" * 5000
    _fake_spec(monkeypatch, "fake-ok", [_file("model.bin", data)])
    _serve(monkeypatch, {"/model.bin": data})
    job = _wait(manager.start_install("fake-ok"))
    assert job.status == "done", job.error
    assert manager.is_installed("fake-ok")
    assert (manager.model_dir("fake-ok") / "model.bin").read_bytes() == data
    v = _wait(manager.start_verify("fake-ok"))
    assert v.result == {"ok": True, "checked": 1}
    # tamper → verify fails and the model is no longer trusted
    (manager.model_dir("fake-ok") / "model.bin").write_bytes(b"x" + data[1:])
    v = _wait(manager.start_verify("fake-ok"))
    assert v.result["ok"] is False and not manager.is_installed("fake-ok")
    manager.remove("fake-ok")
    assert not manager.model_dir("fake-ok").exists()


def test_hash_mismatch_is_rejected(monkeypatch):
    good = b"a" * 1000
    _fake_spec(monkeypatch, "fake-bad", [_file("model.bin", good)])
    _serve(monkeypatch, {"/model.bin": b"b" * 1000})  # server sends different bytes of the same size
    job = _wait(manager.start_install("fake-bad"))
    assert job.status == "failed" and "SHA-256" in job.error
    assert not manager.is_installed("fake-bad")
    assert not (manager.model_dir("fake-bad") / "model.bin").exists()


def test_resume_uses_range(monkeypatch):
    data = bytes(range(256)) * 400
    _fake_spec(monkeypatch, "fake-resume", [_file("model.bin", data)])
    d = manager.model_dir("fake-resume")
    d.mkdir(parents=True, exist_ok=True)
    (d / "model.bin.part").write_bytes(data[:30000])  # an interrupted earlier download
    seen = []
    _serve(monkeypatch, {"/model.bin": data}, seen)
    job = _wait(manager.start_install("fake-resume"))
    assert job.status == "done", job.error
    assert seen == ["bytes=30000-"]
    assert (d / "model.bin").read_bytes() == data


def _zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for n, b in entries.items():
            z.writestr(n, b)
    return buf.getvalue()


def test_zip_runtime_extracts_and_records_hashes(monkeypatch):
    z = _zip({"llama-server.exe": b"exe", "ggml.dll": b"dll"})
    _fake_spec(monkeypatch, "fake-zip", [_file("rt.zip", z, extract=True)])
    _serve(monkeypatch, {"/rt.zip": z})
    job = _wait(manager.start_install("fake-zip"))
    assert job.status == "done", job.error
    d = manager.model_dir("fake-zip")
    assert (d / "llama-server.exe").read_bytes() == b"exe" and not (d / "rt.zip").exists()
    assert set(manager.manifest("fake-zip")["files"]) == {"llama-server.exe", "ggml.dll"}


def test_zip_with_path_traversal_is_refused(monkeypatch):
    z = _zip({"../../escaped.txt": b"nope"})
    _fake_spec(monkeypatch, "fake-evil", [_file("rt.zip", z, extract=True)])
    _serve(monkeypatch, {"/rt.zip": z})
    job = _wait(manager.start_install("fake-evil"))
    assert job.status == "failed" and "Unsafe" in job.error
    assert not (settings.models_dir.parent / "escaped.txt").exists()


def test_job_cancel():
    jm = JobManager(workers=1)

    def slow(job):
        for _ in range(200):
            job.check_cancel()
            time.sleep(0.01)
    j = jm.submit("t", "slow", slow)
    time.sleep(0.1)
    assert jm.cancel(j.id)
    _wait(j)
    assert j.status == "cancelled"


# ---------------- tool validation ----------------
def test_tool_validation():
    with pytest.raises(tools.ToolCallError, match="Unknown tool"):
        tools.validate("delete_everything", {})
    with pytest.raises(tools.ToolCallError):
        tools.validate("create_project", {"name": "x", "evil": 1})  # extra field
    with pytest.raises(tools.ToolCallError):
        tools.validate("set_performance_mode", {"mode": "turbo"})
    with pytest.raises(tools.ToolCallError):
        tools.validate("create_project", {"name": ""})
    t, a = tools.validate("create_project", {"name": "বাংলা ভিডিও"})
    assert t.confirm and a.name == "বাংলা ভিডিও"


# ---------------- assistant flow (fake model) ----------------
@pytest.fixture
def fake_llm(monkeypatch):
    from sx_engine.projects.db import init_db
    init_db()
    answers: list[str] = []
    calls: list[list] = []
    monkeypatch.setattr(runtime, "chat", lambda messages, **kw: (calls.append(messages), answers.pop(0))[1])
    monkeypatch.setattr(runtime, "model_id", "fake")
    return answers, calls


def test_assistant_plain_reply(fake_llm):
    answers, _ = fake_llm
    answers.append(json.dumps({"reply": "হ্যালো!", "tool": "none", "arguments": {}}))
    r = assistant.chat([{"role": "user", "content": "হাই"}])
    assert r == {"reply": "হ্যালো!", "tool_call": None, "model": "fake"}


def test_assistant_read_tool_answers_from_real_data(fake_llm):
    answers, calls = fake_llm
    answers.append(json.dumps({"reply": "", "tool": "list_projects", "arguments": {}}))
    r = assistant.chat([{"role": "user", "content": "list my projects"}])
    assert r["tool_call"]["valid"] and "projects" in r["tool_call"]["result"]
    assert len(calls) == 1  # facts are written by SX Studio, not re-phrased by the model
    names = [p["name"] for p in r["tool_call"]["result"]["projects"]]
    assert all(n in r["reply"] for n in names) or r["reply"] == "You have no projects yet."


def test_assistant_bangla_question_gets_bangla_confirm(fake_llm):
    answers, calls = fake_llm
    answers.append(json.dumps({"reply": "Done!", "tool": "set_performance_mode", "arguments": {"mode": "quality"}}))
    r = assistant.chat([{"role": "user", "content": "মোড কোয়ালিটি করো"}])
    assert "Confirm" in r["reply"] and "অনুমতি" in r["reply"]  # never the model's false "Done!"
    assert "Bangla" in calls[0][0]["content"]


def test_assistant_change_tool_needs_confirmation(fake_llm):
    answers, _ = fake_llm
    answers.append(json.dumps({"reply": "Shall I create it?", "tool": "create_project", "arguments": {"name": "Vlog 1"}}))
    before = len(tools.service.list_projects())
    r = assistant.chat([{"role": "user", "content": "create project Vlog 1"}])
    assert r["tool_call"]["needs_confirmation"] and "result" not in r["tool_call"]
    assert len(tools.service.list_projects()) == before  # nothing happened yet


def test_assistant_invalid_tool_is_not_run(fake_llm):
    answers, _ = fake_llm
    answers.append(json.dumps({"reply": "ok", "tool": "set_performance_mode", "arguments": {"mode": "ultra"}}))
    r = assistant.chat([{"role": "user", "content": "go ultra"}])
    assert r["tool_call"]["valid"] is False and "mode" in r["tool_call"]["error"]


# ---------------- API ----------------
@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def test_api_models_list(client):
    r = client.get("/models", headers=H).json()
    ids = {m["id"] for m in r["models"]}
    assert {"whisper-large-v3-turbo", "qwen3-8b", "llama-cuda13"} <= ids
    assert r["recommended"]["llm"] in ids and r["recommended"]["asr"] in ids
    assert all(not m["installed"] for m in r["models"])  # test models folder is empty


def test_api_model_errors(client):
    assert client.post("/models/nope/install", headers=H).status_code == 404
    assert client.delete("/models/nope", headers=H).status_code == 404
    assert client.post("/models/whisper-tiny/install").status_code == 401


def test_api_ai_offline_is_honest(client):
    st = client.get("/ai/status", headers=H).json()
    assert st["online"] is False and st["models"] == [] and st["can_start"] is False
    r = client.post("/ai/chat", headers=H, json={"messages": [{"role": "user", "content": "hi"}]})
    assert r.status_code == 409
    assert client.post("/llm/start", headers=H, json={}).status_code == 409


def test_api_tool_run_validates(client):
    assert client.post("/ai/tools/run", headers=H, json={"name": "rm_rf", "arguments": {}}).status_code == 422
    r = client.post("/ai/tools/run", headers=H, json={"name": "create_project", "arguments": {"name": "AI টেস্ট"}})
    assert r.status_code == 200 and r.json()["result"]["created"] == "AI টেস্ট"


def test_api_transcribe_errors(client, tmp_path):
    assert client.post("/asr/transcribe", headers=H, json={"path": str(tmp_path / "missing.mp4")}).status_code == 404
    f = tmp_path / "a.wav"
    f.write_bytes(b"RIFF")
    r = client.post("/asr/transcribe", headers=H, json={"path": str(f)})
    assert r.status_code == 409 and "No Whisper model" in r.json()["detail"]
