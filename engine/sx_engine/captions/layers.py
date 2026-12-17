"""Extra layers in Caption Studio: videos (motion graphics, B-roll), pictures, sounds and text placed on the video.

A layer is shown from `start` to `end` (seconds on the video). Pictures and videos sit at (x, y) — the centre, as a
part of the frame (0..1) — and are `w` of the frame wide (None = natural size, for text). Sounds are mixed with the
video's own sound at `volume`. The exported video is a new file; the layer files are only read.
"""
from __future__ import annotations

import uuid
from pathlib import Path

from PIL import Image

from sx_engine.captions import burn as cburn
from sx_engine.media import ff

KINDS = ("video", "image", "audio", "text")
MAX_LAYERS = 60
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma"}


def kind_of(path: str) -> str:
    ext = Path(path).suffix.lower()
    return "image" if ext in IMAGE_EXT else "audio" if ext in AUDIO_EXT else "video"


def _num(v, lo: float, hi: float, default: float) -> float:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return default
    return default if x != x else min(max(x, lo), hi)


def clean(layers: list[dict] | None, duration: float | None) -> list[dict]:
    """Check and tidy layers sent by the app. Raises ValueError for anything that cannot be used."""
    if not layers:
        return []
    if len(layers) > MAX_LAYERS:
        raise ValueError(f"At most {MAX_LAYERS} layers.")
    dur = float(duration or 0) or 24 * 3600
    out = []
    for l in layers:
        kind = l.get("kind")
        if kind not in KINDS:
            raise ValueError(f"Unknown layer kind: {kind}")
        start = _num(l.get("start"), 0, dur, 0)
        end = _num(l.get("end"), 0, dur, min(dur, start + 5))
        if end - start < 0.04:
            end = min(dur, start + 0.04)
        d = {"id": str(l.get("id") or uuid.uuid4())[:40], "kind": kind, "name": str(l.get("name") or kind)[:120],
             "start": round(start, 3), "end": round(end, 3), "src_in": round(_num(l.get("src_in"), 0, 24 * 3600, 0), 3),
             "x": _num(l.get("x"), -1, 2, 0.5), "y": _num(l.get("y"), -1, 2, 0.5),
             "w": None if l.get("w") is None else _num(l.get("w"), 0.01, 4, 0.3),
             "opacity": _num(l.get("opacity"), 0, 1, 1), "volume": _num(l.get("volume"), 0, 4, 1),
             "hidden": bool(l.get("hidden"))}
        if kind == "text":
            d["text"] = str(l.get("text") or "")[:500]
            st = l.get("style") if isinstance(l.get("style"), dict) else {}
            d["style"] = {k: st[k] for k in ("font_id", "size", "color", "stroke_width", "stroke_color", "weight",
                                            "background_color", "background_opacity", "shadow_opacity") if k in st}
        else:
            p = str(l.get("path") or "")
            if not p or not Path(p).is_file():
                raise ValueError(f"Layer file not found: {p or '(none)'}")
            d["path"] = p
            if l.get("asset_id"):
                d["asset_id"] = str(l["asset_id"])[:40]     # its library entry (preview copy, thumbnail)
        out.append(d)
    return out


def text_image(layer: dict, W: int, H: int) -> Image.Image:
    """The text layer drawn by SX Engine's Bangla renderer, at the video's size (exactly what the export shows)."""
    st = cburn.CaptionStyle.from_dict({"max_width": 0.95, **(layer.get("style") or {})})
    img, _ = cburn.render_cue(layer.get("text") or " ", st, W, H)
    return img


def _has_audio(path: str) -> bool:
    try:
        return any(s.get("codec_type") == "audio" for s in ff.probe(path).get("streams", []))
    except ff.FFmpegError:
        return False


def graph(layers: list[dict], W: int, H: int, fps: float, work: Path, first_input: int) -> tuple[list[str], list[str], list[str], str]:
    """FFmpeg inputs and filters that put the layers on the video.

    Returns (input args, filter chains, audio labels, label of the last video). The chains start from "[base]" and
    end at the returned label; audio labels are ready to be mixed with the video's own sound."""
    args: list[str] = []
    chains: list[str] = []
    audio: list[str] = []
    cur = "[base]"
    k = first_input
    work.mkdir(parents=True, exist_ok=True)
    for n, l in enumerate(x for x in layers if not x.get("hidden")):
        s, e = l["start"], l["end"]
        length = max(e - s, 0.04)
        visual = l["kind"] in ("video", "image", "text")
        if l["kind"] == "text":
            if not (l.get("text") or "").strip():
                continue
            png = work / f"layer-{n}.png"
            text_image(l, W, H).save(png)
            args += ["-loop", "1", "-framerate", f"{fps:.6g}", "-t", f"{e + 0.1:.3f}", "-i", str(png)]
            vf = "format=rgba"
        elif l["kind"] == "image":
            args += ["-loop", "1", "-framerate", f"{fps:.6g}", "-t", f"{e + 0.1:.3f}", "-i", l["path"]]
            vf = "format=rgba"
        else:
            if l["kind"] == "video" and Path(l["path"]).suffix.lower() == ".webm":
                args += ["-c:v", "libvpx-vp9"]          # keeps the transparency of a motion graphic
            args += ["-i", l["path"]]
            vf = (f"trim=start={l['src_in']:.3f}:duration={length:.3f},setpts=PTS-STARTPTS+{s:.3f}/TB,format=rgba"
                  if l["kind"] == "video" else "")
        if visual:
            if l.get("w") is not None:
                vf += f",scale={max(2, round(l['w'] * W))}:-1"
            if l["opacity"] < 1:
                vf += f",colorchannelmixer=aa={l['opacity']:.3f}"
            chains.append(f"[{k}:v]{vf}[ly{n}]")
            chains.append(f"{cur}[ly{n}]overlay=x={l['x'] * W:.1f}-overlay_w/2:y={l['y'] * H:.1f}-overlay_h/2"
                          f":eof_action=pass:enable='between(t,{s:.3f},{e:.3f})'[lv{n}]")
            cur = f"[lv{n}]"
        if l["kind"] in ("audio", "video") and l["volume"] > 0 and _has_audio(l["path"]):
            chains.append(f"[{k}:a]atrim=start={l['src_in']:.3f}:duration={length:.3f},asetpts=PTS-STARTPTS,"
                          f"volume={l['volume']:.3f},adelay={round(s * 1000)}:all=1[la{n}]")
            audio.append(f"[la{n}]")
        k += 1
    return args, chains, audio, cur
