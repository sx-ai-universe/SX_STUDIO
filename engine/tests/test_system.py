import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from sx_engine.api.app import create_app
from sx_engine.gpu import recommend

H = {"X-SX-Token": "test-token"}


@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def test_drives_listed(client):
    d = client.get("/system/drives", headers=H).json()
    assert len(d) >= 1 and all(x["total_gb"] > 0 for x in d)


def test_info_has_nvdec_and_encoders(client):
    ff = client.get("/system/info", headers=H).json()["ffmpeg"]
    assert "nvdec_h264" in ff and "libx264" in ff["encoders"]


def test_performance_mode_roundtrip(client):
    r = client.get("/settings/performance", headers=H).json()
    assert r["settings"]["performance_mode"] == "balanced"  # default
    assert set(r["modes"]) == {"performance", "balanced", "quality", "power_saving", "cpu"}

    r = client.put("/settings/performance", json={"performance_mode": "cpu"}, headers=H).json()
    assert r["settings"]["performance_mode"] == "cpu"
    assert r["recommendation"]["transcription"]["device"] == "cpu"
    assert r["recommendation"]["encoding"]["hardware"] is False

    # Persisted: a fresh read returns the saved value.
    assert client.get("/settings/performance", headers=H).json()["settings"]["performance_mode"] == "cpu"
    client.put("/settings/performance", json={"performance_mode": "balanced"}, headers=H)


def test_performance_validation(client):
    assert client.put("/settings/performance", json={"performance_mode": "turbo"}, headers=H).status_code == 422
    assert client.put("/settings/performance", json={"vram_budget_percent": 99}, headers=H).status_code == 422
    assert client.put("/settings/performance", json={"performance_mode": "cpu"}).status_code == 401


def test_ws_stats_streams_with_token(client):
    with client.websocket_connect("/ws/stats?token=test-token&interval=0.5") as ws:
        a = ws.receive_json()
        b = ws.receive_json()
    assert 0 <= a["ram_percent"] <= 100 and "cpu_percent" in b


def test_ws_stats_rejects_bad_token(client):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws/stats?token=wrong") as ws:
            ws.receive_json()


def test_real_server_has_websocket_support():
    # TestClient works without it, but the real uvicorn server needs a WebSocket library.
    import websockets  # noqa: F401


def test_token_is_redacted_from_logs():
    import logging

    from sx_engine.__main__ import RedactTokens

    rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s"',
                            ("127.0.0.1", "GET", "/ws/stats?token=abc123secret&interval=1"), None)
    RedactTokens().filter(rec)
    assert "abc123secret" not in rec.getMessage() and "token=***" in rec.getMessage()


# ---- recommendation logic, with made-up hardware so it is tested without a GPU too ----
RTX3060 = {"gpus": [{"vram_total_mb": 12288}], "ram_total_gb": 32, "cpu": {"threads": 20},
           "ffmpeg": {"nvenc_h264": True, "nvenc_hevc": True, "nvdec_h264": True, "encoders": {"libx264": True}}}
NO_GPU = {"gpus": [], "ram_total_gb": 8, "cpu": {"threads": 4},
          "ffmpeg": {"nvenc_h264": False, "encoders": {"libx264": True}}}


def test_rtx3060_quality_uses_large_model_on_gpu():
    r = recommend.recommend(RTX3060, "quality", 75)
    assert r["vram_budget_gb"] == 9.0
    assert r["transcription"] == {**r["transcription"], "model": "large-v3", "device": "cuda"}
    assert r["encoding"]["video_codec"] == "h264_nvenc" and r["encoding"]["preset"] == "p7"
    assert r["llm"]["device"] == "cuda"


def test_no_gpu_falls_back_to_cpu():
    for mode in ("performance", "balanced", "quality"):
        r = recommend.recommend(NO_GPU, mode, 75)
        assert r["transcription"]["device"] == "cpu"
        assert r["encoding"]["video_codec"] == "libx264" and not r["encoding"]["hardware"]
        assert r["decoding"]["hardware"] is False


def test_small_vram_budget_picks_smaller_model():
    r = recommend.recommend(RTX3060, "quality", 30)  # 3.6 GB budget
    assert r["transcription"]["model"] in ("large-v3-turbo", "medium")
