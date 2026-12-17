"""Audio Studio multitrack projects: clips on tracks, a mixer, automation, ducking, and a real mixdown.

A project is JSON (saved under the data folder). The mixdown is one FFmpeg graph:
  clip: trim → (reverse) → speed / pitch (Rubber Band) → loop → clip gain → fades → placed at its start
  track: clips mixed → track effects → volume automation → volume, pan (+ group volume / mute)
  ducking: tracks marked "duck" are pulled down by a side-chain compressor keyed by the voice tracks
  master: tracks mixed → master effects → master volume → export stage (format, loudness, true peak)
Original files are only read. Every clip keeps a stable reference: its library asset id and its path.
"""
from __future__ import annotations

import json
import math
import time
import uuid
from pathlib import Path
from typing import Callable

from sx_engine.audio import effects as E
from sx_engine.audio import engine as A
from sx_engine.core.jobs import Job, jobs
from sx_engine.media import ff

SR = 48000
MAX_CLIPS = 300


def _dir() -> Path:
    d = A.home() / "projects"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _f(v, lo, hi, default):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return default
    return default if x != x else min(max(x, lo), hi)


def clean(p: dict) -> dict:
    """Check a project sent by the app; clamp every number, check every file."""
    tracks = []
    n_clips = 0
    for t in (p.get("tracks") or [])[:32]:
        clips = []
        for c in (t.get("clips") or []):
            path = str(c.get("path") or "")
            if not path or not Path(path).is_file():
                raise ValueError(f"Clip file not found: {path or '(none)'}")
            src_in = _f(c.get("src_in"), 0, 24 * 3600, 0)
            src_out = _f(c.get("src_out"), src_in + 0.01, 24 * 3600, src_in + 1)
            clips.append({
                "id": str(c.get("id") or uuid.uuid4().hex[:10])[:40], "name": str(c.get("name") or Path(path).name)[:120],
                "path": path, "asset_id": c.get("asset_id"), "start": _f(c.get("start"), 0, 24 * 3600, 0),
                "src_in": src_in, "src_out": src_out, "gain_db": _f(c.get("gain_db"), -60, 24, 0),
                "fade_in": _f(c.get("fade_in"), 0, 60, 0), "fade_out": _f(c.get("fade_out"), 0, 60, 0),
                "speed": _f(c.get("speed"), 0.25, 4, 1), "pitch": _f(c.get("pitch"), -12, 12, 0),
                "reverse": bool(c.get("reverse")), "loop": int(_f(c.get("loop"), 1, 64, 1)), "muted": bool(c.get("muted")),
            })
        n_clips += len(clips)
        auto = sorted(([_f(a[0], 0, 24 * 3600, 0), _f(a[1], -60, 12, 0)] for a in (t.get("automation") or [])[:200]), key=lambda a: a[0])
        tracks.append({
            "id": str(t.get("id") or uuid.uuid4().hex[:10])[:40], "name": str(t.get("name") or "Track")[:80],
            "volume_db": _f(t.get("volume_db"), -60, 12, 0), "pan": _f(t.get("pan"), -1, 1, 0),
            "mute": bool(t.get("mute")), "solo": bool(t.get("solo")), "group": t.get("group") or None,
            "effects": E.clean_chain(t.get("effects")), "automation": auto,
            "voice": bool(t.get("voice")), "duck": bool(t.get("duck")), "clips": clips, "color": str(t.get("color") or "")[:20],
        })
    if n_clips > MAX_CLIPS:
        raise ValueError(f"At most {MAX_CLIPS} clips in a project.")
    groups = [{"id": str(g.get("id"))[:40], "name": str(g.get("name") or "Group")[:60], "volume_db": _f(g.get("volume_db"), -60, 12, 0),
               "mute": bool(g.get("mute"))} for g in (p.get("groups") or [])[:16] if g.get("id")]
    m = p.get("master") or {}
    d = p.get("ducking") or {}
    return {
        "id": str(p.get("id") or uuid.uuid4().hex[:12])[:40], "name": str(p.get("name") or "Untitled mix")[:120],
        "tracks": tracks, "groups": groups,
        "master": {"volume_db": _f(m.get("volume_db"), -60, 12, 0), "effects": E.clean_chain(m.get("effects"))},
        "ducking": {"amount_db": _f(d.get("amount_db"), 0, 40, 12), "threshold_db": _f(d.get("threshold_db"), -60, 0, -30),
                    "attack": _f(d.get("attack"), 1, 500, 20), "release": _f(d.get("release"), 20, 3000, 400)},
        "markers": [{"t": _f(x.get("t"), 0, 24 * 3600, 0), "name": str(x.get("name") or "")[:60]} for x in (p.get("markers") or [])[:200]],
        "updated": time.strftime("%Y-%m-%d %H:%M:%S"),
    }


def clip_length(c: dict) -> float:
    return (c["src_out"] - c["src_in"]) / c["speed"] * c["loop"]


def length(p: dict) -> float:
    return max([c["start"] + clip_length(c) for t in p["tracks"] for c in t["clips"]] or [0.0])


# ---------------------------------------------------------------- store
def list_projects() -> list[dict]:
    out = []
    for f in sorted(_dir().glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            p = json.loads(f.read_text(encoding="utf-8"))
            out.append({"id": p["id"], "name": p["name"], "updated": p.get("updated"), "tracks": len(p["tracks"]),
                        "clips": sum(len(t["clips"]) for t in p["tracks"]), "length": round(length(p), 2)})
        except Exception:  # noqa: BLE001 — a broken file is skipped, not fatal
            continue
    return out


def get(pid: str) -> dict:
    f = _dir() / f"{Path(pid).name}.json"
    if not f.exists():
        raise KeyError("project")
    return json.loads(f.read_text(encoding="utf-8"))


def save(p: dict) -> dict:
    c = clean(p)
    (_dir() / f"{c['id']}.json").write_text(json.dumps(c, ensure_ascii=False), encoding="utf-8")
    return c


def delete(pid: str) -> None:
    (_dir() / f"{Path(pid).name}.json").unlink(missing_ok=True)


# ---------------------------------------------------------------- mixdown
def _automation(points: list[list[float]]) -> str | None:
    """A volume expression that moves in a straight line (in dB) between the points."""
    if not points:
        return None
    if len(points) == 1:
        return f"{10 ** (points[0][1] / 20):.5f}"
    expr = f"{points[-1][1]:.3f}"
    for (t0, d0), (t1, d1) in reversed(list(zip(points[:-1], points[1:]))):
        seg = f"({d0:.3f}+({d1 - d0:.3f})*(t-{t0:.3f})/{max(t1 - t0, 1e-3):.3f})"
        expr = f"if(lt(t,{t1:.3f}),{seg},{expr})"
    expr = f"if(lt(t,{points[0][0]:.3f}),{points[0][1]:.3f},{expr})"
    return f"pow(10,({expr})/20)"


def _pan(p: float) -> str:
    l, r = math.cos((p + 1) * math.pi / 4) * math.sqrt(2), math.sin((p + 1) * math.pi / 4) * math.sqrt(2)
    return f"pan=stereo|c0={min(l, 1.0):.4f}*c0|c1={min(r, 1.0):.4f}*c1"


def graph(p: dict, work: Path) -> tuple[list[str], str, float]:
    """FFmpeg inputs and filter graph of the whole mix, ending at [mix]. Returns (input args, graph, length)."""
    args: list[str] = []
    parts: list[str] = []
    k = 0
    total = length(p)
    if total <= 0:
        raise ValueError("The project has no clips yet.")
    groups = {g["id"]: g for g in p["groups"]}
    soloed = any(t["solo"] for t in p["tracks"])
    ctx = E.Ctx(sr=SR, channels=2, duration=total, work=A.home() / "ir")
    track_out: list[tuple[str, dict]] = []
    playing: list[tuple[int, dict, list[str]]] = []
    for ti, t in enumerate(p["tracks"]):
        g = groups.get(t["group"] or "")
        if (soloed and not t["solo"]) or t["mute"] or (g and g["mute"]):
            continue
        labels = []
        for ci, c in enumerate(t["clips"]):
            if c["muted"]:
                continue
            args += ["-i", c["path"]]
            seg = [f"atrim=start={c['src_in']:.4f}:end={c['src_out']:.4f}", "asetpts=PTS-STARTPTS",
                   f"aformat=sample_fmts=fltp:sample_rates={SR}:channel_layouts=stereo"]
            if c["reverse"]:
                seg.append("areverse")
            if c["speed"] != 1 or c["pitch"]:
                rb = []
                if c["speed"] != 1:
                    rb.append(f"tempo={c['speed']:g}")
                if c["pitch"]:
                    rb.append(f"pitch={2 ** (c['pitch'] / 12):.6f}")
                seg.append("rubberband=" + ":".join(rb) + ":formant=preserved")
            if c["loop"] > 1:
                n = round((c["src_out"] - c["src_in"]) / c["speed"] * SR)
                seg.append(f"aloop=loop={c['loop'] - 1}:size={n}")
            seg.append(f"volume={c['gain_db']:g}dB")
            ln = clip_length(c)
            if c["fade_in"] > 0:
                seg.append(f"afade=t=in:st=0:d={min(c['fade_in'], ln):.3f}:curve=qsin")
            if c["fade_out"] > 0:
                seg.append(f"afade=t=out:st={max(0, ln - c['fade_out']):.3f}:d={min(c['fade_out'], ln):.3f}:curve=qsin")
            seg.append(f"adelay={round(c['start'] * 1000)}:all=1")
            lab = f"c{ti}_{ci}"
            parts.append(f"[{k}:a]{','.join(seg)}[{lab}]")
            labels.append(lab)
            k += 1
        if labels:
            playing.append((ti, t, labels))
    ctx.first_input = k                                 # reverb impulse responses come after every clip input
    for ti, t, labels in playing:
        g = groups.get(t["group"] or "")
        tl = f"t{ti}"
        parts.append(f"{''.join(f'[{x}]' for x in labels)}amix=inputs={len(labels)}:normalize=0:duration=longest[{tl}m]"
                     if len(labels) > 1 else f"[{labels[0]}]anull[{tl}m]")
        fx, fx_out = E.compose(t["effects"], ctx, f"{tl}m", f"{tl}fx")
        parts += fx
        post = []
        auto = _automation(t["automation"])
        if auto:
            post.append(f"volume='{auto}':eval=frame")
        post.append(f"volume={t['volume_db'] + (g['volume_db'] if g else 0):g}dB")
        post.append(_pan(t["pan"]))
        parts.append(f"[{fx_out}]{','.join(post)}[{tl}]")
        track_out.append((tl, t))
    if not track_out:
        raise ValueError("Every track is muted.")
    # ducking: music tracks are pulled down while a voice track speaks
    voices = [lab for lab, t in track_out if t["voice"]]
    ducked = [lab for lab, t in track_out if t["duck"] and not t["voice"]]
    finals = {lab: lab for lab, _ in track_out}
    if voices and ducked:
        d = p["ducking"]
        key_sources = []
        for v in voices:
            parts.append(f"[{v}]asplit=2[{v}a][{v}k]")
            finals[v] = f"{v}a"
            key_sources.append(f"[{v}k]")
        parts.append(f"{''.join(key_sources)}amix=inputs={len(key_sources)}:normalize=0,apad=whole_dur={total:.3f}[key]" if len(key_sources) > 1 else f"{key_sources[0]}apad=whole_dur={total:.3f}[key]")
        parts.append(f"[key]asplit={len(ducked)}" + "".join(f"[key{i}]" for i in range(len(ducked))) if len(ducked) > 1 else "[key]anull[key0]")
        ratio = max(1.5, min(20.0, 1 + d["amount_db"] / 3))
        for i, m in enumerate(ducked):
            parts.append(f"[{m}][key{i}]sidechaincompress=threshold={10 ** (d['threshold_db'] / 20):.5f}:ratio={ratio:.2f}"
                         f":attack={d['attack']:g}:release={d['release']:g}:makeup=1[{m}d]")
            finals[m] = f"{m}d"
    outs = [finals[lab] for lab, _ in track_out]
    parts.append(f"{''.join(f'[{x}]' for x in outs)}amix=inputs={len(outs)}:normalize=0:duration=longest[mm]" if len(outs) > 1 else f"[{outs[0]}]anull[mm]")
    mfx, mout = E.compose(p["master"]["effects"], ctx, "mm", "mfx")
    parts += mfx
    parts.append(f"[{mout}]volume={p['master']['volume_db']:g}dB,apad=whole_dur={total:.3f},atrim=end={total:.3f}[mix]")
    for x in ctx.inputs:                                # effect inputs, numbered from first_input on
        args += x
    return args, ";".join(parts), total


def mixdown(p: dict, out: Path, *, start: float | None = None, end: float | None = None,
            on_progress: Callable[[float], None] | None = None, cancelled: Callable[[], bool] | None = None) -> float:
    """The mix (or a part) as a 32-bit float WAV, before the export stage."""
    work = A.home() / "tmp"
    work.mkdir(parents=True, exist_ok=True)
    args, g, total = graph(p, work)
    if start is not None or end is not None:
        a, b = max(0.0, start or 0.0), min(total, end if end is not None else total)
        if b - a < 0.05:
            raise ValueError("Choose a longer part.")
        g = g[: g.rfind("[mix]")] + f",atrim=start={a:.3f}:end={b:.3f},asetpts=PTS-STARTPTS[mix]"
        total = b - a
    ff.run([*args, "-filter_complex", g, "-map", "[mix]", "-c:a", "pcm_f32le", "-ar", str(SR), "-ac", "2", str(out)],
           duration=total, on_progress=on_progress, cancelled=cancelled, timeout=12 * 3600)
    return total


def preview(pid_or_project: dict, start: float, dur: float = 15.0) -> bytes:
    """A few seconds of the real mix with every effect, as WAV, for listening."""
    p = clean(pid_or_project)
    tmp = A.home() / "tmp" / f"pv-{uuid.uuid4().hex[:8]}.wav"
    try:
        mixdown(p, tmp, start=start, end=start + max(1.0, min(dur, 60.0)))
        return ff.run(["-i", str(tmp), "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"], capture=True)
    finally:
        tmp.unlink(missing_ok=True)


def start_export(project: dict, out: dict, start: float | None = None, end: float | None = None) -> Job:
    p = save(project)
    o = A.clean_out(out)
    dest = A.unique(A.out_dir(o["folder"]), o["name"] or p["name"], A.FORMATS[o["format"]][0])

    def run(job: Job) -> dict:
        t0 = time.time()
        tmp = A.home() / "tmp" / f"mix-{uuid.uuid4().hex[:8]}.wav"
        try:
            job.update(0.02, "Mixing…")
            mixdown(p, tmp, start=start, end=end, on_progress=lambda x: job.update(0.02 + 0.7 * x, f"Mixing… {round(x * 100)}%"),
                    cancelled=lambda: job.cancelled)
            info = A.info_of(tmp)
            job.update(0.75, "Loudness and format…")
            A.write(tmp, info, [], o, dest, on_progress=lambda x: job.update(0.75 + 0.2 * x, "Writing…"), cancelled=lambda: job.cancelled)
        finally:
            tmp.unlink(missing_ok=True)
        info2 = A.info_of(dest)
        after = A.measure(dest, info2)
        aid = A.add_to_library(dest)
        h = A.remember({"module": "audio", "kind": "mix", "project": p["id"], "name": p["name"], "output": str(dest),
                        "asset_id": aid, "out": o, "after": after, "seconds": round(time.time() - t0, 1)})
        return {"output": str(dest), "asset_id": aid, "after": after, "duration": info2["duration"], "history_id": h["id"]}
    return jobs.submit("audio-mix", f"Mixdown {p['name']}", run, target=f"mix:{p['id']}")
