"""CPU/GPU workload control: modes never use every processor, heat slows work down, VRAM decides batch size."""
import subprocess
import sys

import psutil

from sx_engine.gpu import workload as W


def test_no_mode_uses_all_processors_and_power_saving_uses_least():
    t = {m: W.profile(m)["threads"] for m in W.PROFILES}
    assert all(2 <= n <= max(2, W.THREADS - 2) or W.THREADS <= 4 for n in t.values())
    assert t["power_saving"] < t["balanced"] <= t["performance"]
    assert W.profile("power_saving")["whisper_batch"] < W.profile("performance")["whisper_batch"]


def test_hot_halves_the_work_and_cool_down_waits_only_while_hot(monkeypatch):
    normal = W.profile("balanced")
    monkeypatch.setattr(W.thermal, "state", "hot")
    hot = W.profile("balanced")
    assert hot["threads"] == max(2, normal["threads"] // 2)
    assert hot["whisper_batch"] == normal["whisper_batch"] // 2
    waited = W.thermal.cool_down(max_wait=0.2)
    assert 0.0 < waited < 3
    monkeypatch.setattr(W.thermal, "state", "ok")
    assert W.thermal.cool_down(max_wait=5) < 0.05


def test_warnings_from_temperatures(monkeypatch):
    th = W.Thermal()
    th.gpu, th.cpu_c = {"temperature_c": 70}, None
    th._judge()
    assert th.state == "ok" and th.warnings == []
    th.gpu = {"temperature_c": 88}
    th._judge()
    assert th.state == "hot" and "GPU is 88" in th.warnings[0]
    th.gpu, th.cpu_c = {"temperature_c": 60}, 90.0
    th._judge()
    assert th.state == "warm" and "CPU is 90" in th.warnings[0]


def test_batch_shrinks_when_vram_is_short(monkeypatch):
    monkeypatch.setattr(W, "vram", lambda: {"total_mb": 12288, "used_mb": 1000, "free_mb": 11288})
    assert W.fit_batch(16, 250) == 16
    monkeypatch.setattr(W, "vram", lambda: {"total_mb": 12288, "used_mb": 10500, "free_mb": 1788})
    assert W.fit_batch(16, 250) == 2
    monkeypatch.setattr(W, "vram", lambda: None)  # no NVIDIA GPU: nothing forced
    assert W.fit_batch(4, 250) == 4
    assert W.is_oom(RuntimeError("CUDA failed with error out of memory"))
    assert not W.is_oom(RuntimeError("file not found"))


def test_child_processes_get_fewer_processors_and_lower_priority():
    p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(3)"])
    try:
        W.tune(p, threads=2)
        ps = psutil.Process(p.pid)
        assert len(ps.cpu_affinity()) == min(2, W.THREADS)
        if sys.platform == "win32" and W.profile()["priority"] == "below_normal":
            assert ps.nice() == psutil.BELOW_NORMAL_PRIORITY_CLASS
    finally:
        p.kill()
