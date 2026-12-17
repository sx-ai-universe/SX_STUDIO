"""Every Audio Studio effect as a real FFmpeg filter graph.

An effect chain is a list of {"id", "on", "params"}. `compose()` turns it into filter_complex chains from an input
label to an output label; effects that need more than one branch (multiband, saturation mix, reverb) build their
own sub-graph, and the reverb adds its impulse response as an extra input. Parameters are checked and clamped here,
so nothing the app sends can break the graph.

Honest limits (shown in the app): de-reverb gates the echo tail between words (strong hall reverb needs an AI
model); voice isolation without the AI pack keeps the centre of a stereo mix and the speech band.
"""
from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import numpy as np

# ---------------------------------------------------------------- registry
P = dict  # a parameter: {"label", "min", "max", "default", "step", "unit"} or {"label", "choices", "default"}


def num(label: str, lo: float, hi: float, default: float, step: float = 1, unit: str = "") -> P:
    return {"label": label, "min": lo, "max": hi, "default": default, "step": step, "unit": unit}


def pick(label: str, choices: list[str], default: str) -> P:
    return {"label": label, "choices": choices, "default": default}


@dataclass
class Ctx:
    """What an effect may need to know about the sound it works on."""
    sr: int = 48000
    channels: int = 2
    duration: float = 0.0
    work: Path | None = None                      # folder for generated files (reverb impulse responses)
    inputs: list[list[str]] = field(default_factory=list)   # extra ffmpeg inputs added by effects
    first_input: int = 1                          # index of the first extra input
    n: int = 0                                    # label counter

    def label(self, base: str = "x") -> str:
        self.n += 1
        return f"{base}{self.n}"

    def add_input(self, args: list[str]) -> int:
        self.inputs.append(args)
        return self.first_input + len(self.inputs) - 1


Build = Callable[[dict, Ctx], str]   # linear "f1,f2" or a graph using {i} (input label) and {o} (output label)

EFFECTS: dict[str, dict] = {}


def effect(eid: str, name: str, group: str, params: dict[str, P], help: str, graph: bool = False):  # noqa: A002
    def deco(fn: Build) -> Build:
        EFFECTS[eid] = {"id": eid, "name": name, "group": group, "params": params, "help": help, "graph": graph, "build": fn}
        return fn
    return deco


db2lin = lambda d: 10 ** (d / 20)  # noqa: E731
GROUPS = {"repair": "Clean-up & repair", "enhance": "Voice enhancement", "eq": "Equalizer", "dynamics": "Dynamics",
          "time": "Reverb, delay & modulation", "utility": "Gain, speed, pitch & fades"}

# ---------------------------------------------------------------- clean-up & repair
NOISE_SOURCES = {   # high-pass, afftdn noise type, extra low cut
    "General": (70, "w", 0), "Fan": (60, "w", 0), "AC": (80, "w", -2), "Traffic": (120, "w", -5),
    "Hiss": (0, "w", 0), "Static": (0, "w", 0), "Vinyl / crackle": (40, "v", 0),
}


@effect("noise", "Noise removal", "repair", {
    "source": pick("Noise type", list(NOISE_SOURCES), "General"),
    "strength": num("Strength", 0, 40, 12, 1, "dB"),
    "floor": num("Noise floor", -80, -20, -45, 1, "dB"),
    "mode": pick("Mode", ["Adaptive", "Smooth (non-local means)"], "Adaptive"),
}, "Removes steady background noise: fan, AC, traffic, hiss, static. Adaptive follows the noise as it changes.")
def _noise(p, c):
    hp, nt, low = NOISE_SOURCES.get(p["source"], NOISE_SOURCES["General"])
    f = [f"highpass=f={hp}:poles=2"] if hp else []
    if low:
        f.append(f"lowshelf=f=200:g={low}")
    if p["mode"].startswith("Smooth"):
        f.append(f"anlmdn=s={0.00001 + p['strength'] / 40 * 0.0009:.6f}:p=0.002:r=0.006")
    else:
        f.append(f"afftdn=nr={p['strength']:g}:nf={p['floor']:g}:nt={nt}:tn=1")
    if p["source"] == "Hiss":
        f.append(f"highshelf=f=7000:g={-p['strength'] / 6:.2f}")
    if p["source"] == "Static":
        f.insert(0, "adeclick=w=20:o=50:a=2:t=3")
    return ",".join(f)


@effect("hum", "Electrical hum removal", "repair", {
    "freq": pick("Mains frequency", ["50 Hz", "60 Hz"], "50 Hz"),
    "harmonics": num("Harmonics", 1, 10, 6),
    "strength": num("Strength", 0, 40, 24, 1, "dB"),
}, "Narrow notches at the mains hum (50 Hz in Bangladesh / Europe, 60 Hz in the US) and its harmonics.")
def _hum(p, c):
    base = 50 if p["freq"].startswith("50") else 60
    return ",".join(f"equalizer=f={base * k}:t=q:w={30 + 5 * k}:g={-p['strength']:g}"
                    for k in range(1, int(p["harmonics"]) + 1) if base * k < c.sr / 2 - 100)


@effect("wind", "Wind noise removal", "repair", {
    "cut": num("Low cut", 60, 300, 150, 5, "Hz"),
    "strength": num("Strength", 0, 1, 0.6, 0.05),
}, "Steep low cut plus a dynamic low-band reduction that only acts when wind rumble is loud.")
def _wind(p, c):
    s = p["strength"]
    return (f"highpass=f={p['cut']:g}:poles=2,highpass=f={p['cut']:g}:poles=2,"
            f"adynamicequalizer=dfrequency=250:dqfactor=0.7:dftype=lowpass:tfrequency=250:tqfactor=0.7:tftype=lowshelf"
            f":auto=on:ratio={1 + 8 * s:.2f}:range={max(1.0, 30 * s):.1f}:mode=cutabove:attack=5:release=120")


@effect("declick", "Click & pop removal", "repair", {
    "kind": pick("Remove", ["Clicks", "Pops (bigger)"], "Clicks"),
    "threshold": num("Sensitivity", 1, 10, 4, 0.5),
}, "Finds short clicks and pops and fills them in from the sound around them.")
def _declick(p, c):
    w = 55 if p["kind"] == "Clicks" else 120
    return f"adeclick=w={w}:o=75:a=2:t={11 - p['threshold']:g}"


@effect("plosive", "Plosive reduction", "repair", {
    "amount": num("Amount", 0, 1, 0.6, 0.05),
    "freq": num("Below", 60, 250, 150, 5, "Hz"),
}, "Softens 'p' and 'b' pops: the low band is pulled down only when a plosive blast hits.")
def _plosive(p, c):
    a = p["amount"]
    return (f"adynamicequalizer=dfrequency={p['freq']:g}:dqfactor=0.7:dftype=lowpass:tfrequency={p['freq']:g}:tqfactor=0.7"
            f":tftype=lowshelf:auto=on:ratio={2 + 10 * a:.2f}:attack=1:release=60:range={max(1.0, 36 * a):.1f}:mode=cutabove")


@effect("declip", "Clipping repair", "repair", {
    "threshold": num("Sensitivity", 1, 10, 6, 0.5),
}, "Rebuilds the tops of waves that were cut off (clipped) by a too-loud recording. Works best on light clipping.")
def _declip(p, c):
    return f"volume=-1dB,adeclip=w=55:o=75:a=8:t={11 - p['threshold']:g}:hsize=1000"


@effect("dereverb", "Room echo reduction", "repair", {
    "amount": num("Amount", 0, 1, 0.5, 0.05),
    "release": num("Tail", 40, 400, 120, 10, "ms"),
}, "Pulls down the room echo tail between words (a downward expander). Strong hall reverb needs the AI pack.")
def _dereverb(p, c):
    a = p["amount"]
    return (f"agate=mode=downward:range={db2lin(-(6 + 30 * a)):.4f}:threshold={db2lin(-38 + 10 * a):.4f}"
            f":ratio={1.5 + 4 * a:.2f}:attack=2:release={p['release']:g}:knee=4,afftdn=nr={4 + 8 * a:.1f}:nf=-50:tn=1")


# ---------------------------------------------------------------- voice enhancement
@effect("clarity", "Voice clarity", "enhance", {
    "amount": num("Amount", 0, 1, 0.5, 0.05),
}, "Clearer words: less mud around 250 Hz, more presence around 3 kHz, a little air.")
def _clarity(p, c):
    a = p["amount"]
    return (f"equalizer=f=250:t=q:w=1:g={-4 * a:.2f},equalizer=f=3200:t=q:w=0.9:g={5 * a:.2f},"
            f"highshelf=f=10000:g={2 * a:.2f}")


@effect("dialogue", "Dialogue enhancement", "enhance", {
    "amount": num("Amount", 0, 1, 0.5, 0.05),
}, "Lifts speech above music and room sound: the centre of a stereo mix is made louder, then the voice band is "
   "evened out.", graph=True)
def _dialogue(p, c):
    a = p["amount"]
    return (f"[{{i}}]aformat=channel_layouts=stereo,dialoguenhance=original={1 - 0.7 * a:.2f}:enhance={1 + 2 * a:.2f}:voice=2,"
            f"pan=stereo|FL=FL+FC|FR=FR+FC,equalizer=f=2500:t=q:w=1:g={3 * a:.2f},"
            f"acompressor=threshold=-20dB:ratio={1.5 + 2 * a:.2f}:attack=10:release=150[{{o}}]")


@effect("presence", "Speech presence", "enhance", {
    "amount": num("Amount", 0, 1, 0.5, 0.05),
}, "Speech normaliser: quiet words come up, loud ones stay put, so the voice sounds present and even.")
def _presence(p, c):
    a = p["amount"]
    return f"speechnorm=e={2 + 10 * a:.1f}:r=0.0001:l=1:p=0.9"


@effect("isolate", "Voice isolation (DSP)", "enhance", {
    "amount": num("Amount", 0, 1, 0.7, 0.05),
}, "Keeps the voice: the centre of a stereo mix and the speech band; music and noise outside it go down. The AI "
   "pack separates voice from music much better.", graph=True)
def _isolate(p, c):
    a = p["amount"]
    return (f"[{{i}}]aformat=channel_layouts=stereo,dialoguenhance=original={1 - 0.95 * a:.2f}:enhance={1 + 2 * a:.2f}:voice=4,"
            f"pan=stereo|FL=FC+{0.3 * (1 - a):.2f}*FL|FR=FC+{0.3 * (1 - a):.2f}*FR,"
            f"highpass=f={70 + 60 * a:.0f}:poles=2,lowpass=f={14000 - 6000 * a:.0f}:poles=2,afftdn=nr={6 + 10 * a:.0f}:tn=1[{{o}}]")


# ---------------------------------------------------------------- equalizer
@effect("highpass", "High-pass filter", "eq", {
    "freq": num("Frequency", 20, 1000, 80, 1, "Hz"), "slope": pick("Slope", ["12 dB/oct", "24 dB/oct"], "12 dB/oct")},
    "Removes everything below the frequency: rumble, desk bumps, handling noise.")
def _hp(p, c):
    one = f"highpass=f={p['freq']:g}:poles=2"
    return one if p["slope"].startswith("12") else f"{one},{one}"


@effect("lowpass", "Low-pass filter", "eq", {
    "freq": num("Frequency", 1000, 20000, 16000, 100, "Hz"), "slope": pick("Slope", ["12 dB/oct", "24 dB/oct"], "12 dB/oct")},
    "Removes everything above the frequency: hiss, harsh highs.")
def _lp(p, c):
    one = f"lowpass=f={min(p['freq'], c.sr / 2 - 100):g}:poles=2"
    return one if p["slope"].startswith("12") else f"{one},{one}"


@effect("lowshelf", "Low shelf", "eq", {"freq": num("Frequency", 30, 1000, 150, 5, "Hz"), "gain": num("Gain", -18, 18, 3, 0.5, "dB")},
        "Raises or lowers everything below the frequency (bass, warmth).")
def _ls(p, c):
    return f"lowshelf=f={p['freq']:g}:g={p['gain']:g}"


@effect("highshelf", "High shelf", "eq", {"freq": num("Frequency", 1000, 18000, 8000, 100, "Hz"), "gain": num("Gain", -18, 18, 2, 0.5, "dB")},
        "Raises or lowers everything above the frequency (air, brightness).")
def _hs(p, c):
    return f"highshelf=f={p['freq']:g}:g={p['gain']:g}"


@effect("notch", "Notch filter", "eq", {"freq": num("Frequency", 20, 20000, 1000, 1, "Hz"), "q": num("Q (narrowness)", 1, 50, 10, 0.5)},
        "Cuts one narrow frequency: a whistle, a ring, a tone.")
def _notch(p, c):
    return f"bandreject=f={p['freq']:g}:t=q:w={p['q']:g}"


GRAPHIC = {3: [100, 1000, 8000], 5: [60, 250, 1000, 4000, 12000], 7: [60, 150, 400, 1000, 2500, 6000, 15000],
           10: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]}


def _graphic(n: int):
    bands = GRAPHIC[n]
    width = {3: 2.0, 5: 1.6, 7: 1.3, 10: 1.0}[n]   # octaves

    def build(p, c):
        f = [f"equalizer=f={hz}:t=o:w={width}:g={p[f'b{k}']:g}" for k, hz in enumerate(bands) if p[f"b{k}"] and hz < c.sr / 2]
        return ",".join(f) or "anull"
    lab = lambda hz: f"{hz / 1000:g} kHz" if hz >= 1000 else f"{hz} Hz"  # noqa: E731
    effect(f"eq{n}", f"{n}-band EQ", "eq", {f"b{k}": num(lab(hz), -18, 18, 0, 0.5, "dB") for k, hz in enumerate(bands)},
           f"Graphic equalizer with {n} bands.")(build)


for _n in GRAPHIC:
    _graphic(_n)

BAND_TYPES = {"Peak": "equalizer", "Low shelf": "lowshelf", "High shelf": "highshelf", "Notch": "bandreject",
              "High-pass": "highpass", "Low-pass": "lowpass"}
PEQ_DEFAULTS = [(100, "Low shelf"), (400, "Peak"), (2500, "Peak"), (10000, "High shelf")]
_peq: dict[str, P] = {}
for _k, (_f, _t) in enumerate(PEQ_DEFAULTS, 1):
    _peq |= {f"t{_k}": pick(f"Band {_k} type", list(BAND_TYPES), _t), f"f{_k}": num(f"Band {_k} frequency", 20, 20000, _f, 1, "Hz"),
             f"g{_k}": num(f"Band {_k} gain", -18, 18, 0, 0.5, "dB"), f"q{_k}": num(f"Band {_k} Q", 0.1, 20, 1, 0.1),
             f"on{_k}": pick(f"Band {_k}", ["On", "Off"], "On")}


@effect("parametric", "Parametric EQ", "eq", _peq, "Four fully adjustable bands: type, frequency, gain and Q (bandwidth = frequency / Q).")
def _parametric(p, c):
    f = []
    for k in range(1, 5):
        if p[f"on{k}"] != "On":
            continue
        t, hz, g, q = BAND_TYPES[p[f"t{k}"]], min(p[f"f{k}"], c.sr / 2 - 100), p[f"g{k}"], p[f"q{k}"]
        if t in ("highpass", "lowpass"):
            f.append(f"{t}=f={hz:g}:poles=2")
        elif t == "bandreject":
            f.append(f"{t}=f={hz:g}:t=q:w={q:g}")
        elif g:
            f.append(f"{t}=f={hz:g}:t=q:w={q:g}:g={g:g}")
    return ",".join(f) or "anull"


# ---------------------------------------------------------------- dynamics
@effect("compressor", "Compressor", "dynamics", {
    "threshold": num("Threshold", -60, 0, -18, 0.5, "dB"), "ratio": num("Ratio", 1, 20, 3, 0.1, ":1"),
    "attack": num("Attack", 0.1, 200, 10, 0.1, "ms"), "release": num("Release", 5, 2000, 150, 5, "ms"),
    "knee": num("Knee", 1, 8, 2.8, 0.1, "dB"), "makeup": num("Makeup gain", 0, 24, 2, 0.5, "dB"),
}, "Evens out loud and quiet parts. Threshold = where it starts, ratio = how strongly.")
def _comp(p, c):
    return (f"acompressor=threshold={p['threshold']:g}dB:ratio={p['ratio']:g}:attack={p['attack']:g}:release={p['release']:g}"
            f":knee={p['knee']:g}:makeup={db2lin(p['makeup']):.4f}")


@effect("limiter", "Limiter", "dynamics", {
    "ceiling": num("Ceiling", -12, 0, -1, 0.1, "dB"), "attack": num("Attack", 0.1, 80, 5, 0.1, "ms"),
    "release": num("Release", 1, 1000, 50, 1, "ms"), "input": num("Input gain", 0, 24, 0, 0.5, "dB"),
}, "Nothing goes above the ceiling: protects against peaks and lets you make the sound louder.")
def _limiter(p, c):
    return (f"volume={p['input']:g}dB,alimiter=limit={db2lin(p['ceiling']):.4f}:attack={p['attack']:g}:release={p['release']:g}"
            f":level=false")


@effect("gate", "Noise gate", "dynamics", {
    "threshold": num("Threshold", -80, -10, -45, 0.5, "dB"), "range": num("Reduction", 0, 90, 40, 1, "dB"),
    "attack": num("Attack", 0.1, 100, 2, 0.1, "ms"), "release": num("Release", 5, 2000, 150, 5, "ms"),
}, "Silences the sound between words when it falls below the threshold.")
def _gate(p, c):
    return (f"agate=threshold={db2lin(p['threshold']):.5f}:range={db2lin(-p['range']):.5f}:attack={p['attack']:g}"
            f":release={p['release']:g}:ratio=10")


@effect("expander", "Expander", "dynamics", {
    "threshold": num("Threshold", -80, -10, -40, 0.5, "dB"), "ratio": num("Ratio", 1, 8, 2, 0.1, ":1"),
    "range": num("Max reduction", 0, 60, 18, 1, "dB"), "release": num("Release", 5, 2000, 200, 5, "ms"),
}, "A gentle gate: quiet parts get quieter by the ratio, so background noise drops without hard cuts.")
def _expander(p, c):
    return (f"agate=threshold={db2lin(p['threshold']):.5f}:ratio={p['ratio']:g}:range={db2lin(-p['range']):.5f}"
            f":attack=5:release={p['release']:g}:knee=6")


@effect("deesser", "De-esser", "dynamics", {
    "intensity": num("Intensity", 0, 1, 0.5, 0.05), "freq": num("Frequency", 3000, 12000, 6500, 100, "Hz"),
}, "Softens sharp 's' and 'sh' sounds.")
def _deesser(p, c):
    return f"deesser=i={p['intensity']:g}:m=0.5:f={min(0.99, p['freq'] / (c.sr / 2)):.3f}:s=o"


@effect("multiband", "Multiband compressor", "dynamics", {
    "low_split": num("Low / mid split", 60, 1000, 250, 10, "Hz"), "high_split": num("Mid / high split", 1000, 12000, 3500, 100, "Hz"),
    "low": num("Low amount", 0, 1, 0.4, 0.05), "mid": num("Mid amount", 0, 1, 0.3, 0.05), "high": num("High amount", 0, 1, 0.3, 0.05),
    "threshold": num("Threshold", -50, 0, -24, 0.5, "dB"),
}, "Three bands (low, mid, high), each compressed on its own, then put back together.", graph=True)
def _multiband(p, c):
    lo, hi = p["low_split"], max(p["high_split"], p["low_split"] + 100)
    a, b, d = (c.label("mb") for _ in range(3))
    comp = lambda amt: f"acompressor=threshold={p['threshold']:g}dB:ratio={1 + 5 * amt:.2f}:attack=8:release=120:makeup={db2lin(3 * amt):.3f}"  # noqa: E731
    return (f"[{{i}}]acrossover=split={lo:g} {hi:g}:order=4th[{a}][{b}][{d}];"
            f"[{a}]{comp(p['low'])}[{a}c];[{b}]{comp(p['mid'])}[{b}c];[{d}]{comp(p['high'])}[{d}c];"
            f"[{a}c][{b}c][{d}c]amix=inputs=3:normalize=0[{{o}}]")


@effect("transient", "Punch (transient shaper)", "dynamics", {
    "attack": num("Attack (punch)", -1, 1, 0.4, 0.05), "sustain": num("Sustain", -1, 1, 0, 0.05),
}, "More or less punch at the start of each sound, longer or shorter ring after it.", graph=True)
def _transient(p, c):
    # the difference between a fast and a slow envelope follower is the transient; mix it back in or out
    a, s = p["attack"], p["sustain"]
    x, y, z = (c.label("tr") for _ in range(3))
    return (f"[{{i}}]asplit=3[{x}][{y}][{z}];"
            f"[{y}]acompressor=threshold=-40dB:ratio=20:attack=0.1:release=40:makeup=1,volume={-a:.2f}[{y}f];"
            f"[{z}]acompressor=threshold=-40dB:ratio=20:attack=40:release=300:makeup=1,volume={a:.2f}[{z}s];"
            f"[{x}]acompressor=threshold=-30dB:ratio={1 + abs(s) * 4:.2f}:attack=30:release={300 if s >= 0 else 60}:makeup=1,"
            f"volume={db2lin(3 * s):.3f}[{x}b];"
            f"[{x}b][{y}f][{z}s]amix=inputs=3:normalize=0:weights=1 0.5 0.5[{{o}}]")


@effect("saturation", "Saturation", "dynamics", {
    "drive": num("Drive", 0, 24, 6, 0.5, "dB"), "type": pick("Character", ["Tape (tanh)", "Tube (atan)", "Warm (cubic)", "Hard"], "Tape (tanh)"),
    "mix": num("Mix", 0, 1, 0.5, 0.05),
}, "Adds warm harmonics by gently clipping the waves.", graph=True)
def _saturation(p, c):
    t = {"Tape (tanh)": "tanh", "Tube (atan)": "atan", "Warm (cubic)": "cubic", "Hard": "hard"}[p["type"]]
    d, w = p["drive"], p["mix"]
    x, y = c.label("sat"), c.label("sat")
    return (f"[{{i}}]asplit=2[{x}][{y}];[{y}]volume={d:g}dB,asoftclip=type={t}:oversample=2,volume={-d * 0.8:.2f}dB[{y}s];"
            f"[{x}][{y}s]amix=inputs=2:normalize=0:weights={1 - w:.3f} {w:.3f}[{{o}}]")


# ---------------------------------------------------------------- reverb, delay, modulation
def impulse_response(work: Path, sr: int, decay: float, predelay_ms: float, damping: float) -> Path:
    """A stereo room impulse response: decaying noise, high frequencies dying faster (damping), slightly different
    left and right so the reverb is wide."""
    key = hashlib.sha1(f"{sr}-{decay:.2f}-{predelay_ms:.0f}-{damping:.0f}".encode()).hexdigest()[:10]
    out = work / f"ir-{key}.wav"
    if out.exists():
        return out
    work.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(7)
    n = int(sr * decay)
    t = np.arange(n) / sr
    env = np.exp(-6.9 * t / max(decay, 0.05))          # -60 dB at `decay`
    ir = rng.standard_normal((2, n)) * env
    # damping: a one-pole low-pass whose cut-off falls over time
    k = np.exp(-2 * math.pi * damping / sr)
    for ch in range(2):
        y, prev = ir[ch], 0.0
        for i in range(0, n, 256):                    # blockwise for speed: cut-off drops as the tail goes on
            kk = k ** (1 + 2 * i / max(n, 1))
            seg = y[i:i + 256]
            out_seg = np.empty_like(seg)
            for j, v in enumerate(seg):
                prev = (1 - kk) * v + kk * prev
                out_seg[j] = prev
            y[i:i + 256] = out_seg
    pre = np.zeros((2, int(sr * predelay_ms / 1000)))
    ir = np.concatenate([pre, ir], axis=1)
    ir /= np.max(np.abs(ir)) + 1e-9
    import wave
    with wave.open(str(out), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((np.clip(ir.T, -1, 1) * 32767).astype("<i2").tobytes())
    return out


@effect("reverb", "Reverb", "time", {
    "size": num("Room size (decay)", 0.2, 6, 1.4, 0.1, "s"), "predelay": num("Pre-delay", 0, 200, 20, 1, "ms"),
    "damping": num("Brightness", 1000, 16000, 6000, 100, "Hz"), "mix": num("Mix", 0, 1, 0.2, 0.01),
}, "Real convolution reverb with a generated room: small rooms to large halls.", graph=True)
def _reverb(p, c):
    ir = impulse_response(c.work or Path("."), c.sr, p["size"], p["predelay"], p["damping"])
    k = c.add_input(["-i", str(ir)])
    x, y = c.label("rv"), c.label("rv")
    w = p["mix"]
    return (f"[{{i}}]aformat=channel_layouts=stereo,asplit=2[{x}][{y}];[{y}][{k}:a]afir=dry=0:wet=1:irgain=-12dB:irnorm=1[{y}w];"
            f"[{x}][{y}w]amix=inputs=2:normalize=0:weights={1 - w:.3f} {w * 2:.3f}[{{o}}]")


@effect("delay", "Delay", "time", {
    "time": num("Time", 10, 2000, 350, 5, "ms"), "feedback": num("Feedback", 0, 0.9, 0.35, 0.05),
    "mix": num("Mix", 0, 1, 0.3, 0.01),
}, "Repeats the sound after the delay time; feedback makes more, quieter repeats.")
def _delay(p, c):
    taps = [i for i in range(1, 9) if p["feedback"] ** (i - 1) > 0.02][:8] or [1]
    delays = "|".join(f"{p['time'] * i:g}" for i in taps)
    decays = "|".join(f"{p['mix'] * p['feedback'] ** (i - 1):.4f}" for i in taps)
    return f"aecho=in_gain=1:out_gain={1 / (1 + p['mix']):.3f}:delays={delays}:decays={decays}"


@effect("echo", "Echo", "time", {
    "time": num("Distance", 100, 3000, 800, 10, "ms"), "decay": num("Decay", 0.05, 0.9, 0.4, 0.05),
    "repeats": num("Repeats", 1, 6, 3),
}, "A distant echo, like a canyon or a big hall.")
def _echo(p, c):
    n, t, d = int(p["repeats"]), p["time"], p["decay"]
    delays = "|".join(f"{t * i:g}" for i in range(1, n + 1))
    decays = "|".join(f"{d ** i:.4f}" for i in range(1, n + 1))
    return f"aecho=in_gain=0.9:out_gain=0.8:delays={delays}:decays={decays}"


@effect("chorus", "Chorus", "time", {
    "depth": num("Depth", 0.5, 10, 2, 0.1, "ms"), "speed": num("Speed", 0.1, 5, 0.6, 0.1, "Hz"),
    "mix": num("Mix", 0, 1, 0.4, 0.05),
}, "Thickens a sound with slightly detuned, delayed copies.")
def _chorus(p, c):
    return (f"chorus=in_gain=0.7:out_gain={0.9 - 0.2 * p['mix']:.2f}:delays=40|55:decays={p['mix']:.2f}|{p['mix'] * 0.8:.2f}"
            f":speeds={p['speed']:g}|{p['speed'] * 1.3:.2f}:depths={p['depth']:g}|{p['depth'] * 0.8:.2f}")


# ---------------------------------------------------------------- utility
@effect("gain", "Gain", "utility", {"gain": num("Gain", -48, 24, 0, 0.5, "dB")}, "Makes the sound louder or quieter.")
def _gain(p, c):
    return f"volume={p['gain']:g}dB"


@effect("stereo", "Stereo width & pan", "utility", {
    "width": num("Width", 0, 2, 1, 0.05), "pan": num("Pan", -1, 1, 0, 0.05), "mono": pick("Mono", ["Off", "On"], "Off"),
}, "Narrower or wider stereo, left / right balance, or mono.")
def _stereo(p, c):
    if p["mono"] == "On":
        return "aformat=channel_layouts=stereo,pan=mono|c0=0.5*c0+0.5*c1,aformat=channel_layouts=stereo"
    return f"aformat=channel_layouts=stereo,stereotools=mlev=1:slev={p['width']:g}:balance_out={p['pan']:g}"


@effect("speed", "Speed", "utility", {
    "speed": num("Speed", 0.25, 4, 1, 0.01, "x"), "keep_pitch": pick("Pitch", ["Keep pitch", "Change with speed"], "Keep pitch"),
}, "Faster or slower. 'Keep pitch' uses Rubber Band time-stretching so voices don't sound like chipmunks.")
def _speed(p, c):
    s = p["speed"]
    if p["keep_pitch"] == "Keep pitch":
        return f"rubberband=tempo={s:g}:formant=preserved"
    return f"asetrate={round(c.sr * s)},aresample={c.sr}"


@effect("pitch", "Pitch", "utility", {
    "semitones": num("Semitones", -12, 12, 0, 0.5, "st"), "formant": pick("Formant", ["Keep voice character", "Shift with pitch"], "Keep voice character"),
}, "Higher or lower pitch without changing the speed (Rubber Band).")
def _pitch(p, c):
    return f"rubberband=pitch={2 ** (p['semitones'] / 12):.6f}:formant={'preserved' if p['formant'].startswith('Keep') else 'shifted'}"


@effect("fade", "Fade in / out", "utility", {
    "fade_in": num("Fade in", 0, 30, 0, 0.1, "s"), "fade_out": num("Fade out", 0, 30, 0, 0.1, "s"),
    "curve": pick("Curve", ["Smooth", "Linear", "Exponential"], "Smooth"),
}, "Fades the start and the end.")
def _fade(p, c):
    cur = {"Smooth": "qsin", "Linear": "tri", "Exponential": "exp"}[p["curve"]]
    f = []
    if p["fade_in"] > 0:
        f.append(f"afade=t=in:st=0:d={p['fade_in']:g}:curve={cur}")
    if p["fade_out"] > 0 and c.duration > 0:
        f.append(f"afade=t=out:st={max(0, c.duration - p['fade_out']):.3f}:d={p['fade_out']:g}:curve={cur}")
    return ",".join(f) or "anull"


@effect("reverse", "Reverse", "utility", {}, "Plays the sound backwards (keep it to short clips: it reads the whole sound into memory).")
def _reverse(p, c):
    if c.duration > 600:
        raise ValueError("Reverse works on sounds up to 10 minutes long.")
    return "areverse"


@effect("trim", "Trim / crop", "utility", {
    "start": num("Start", 0, 3600, 0, 0.01, "s"), "end": num("End (0 = to the end)", 0, 3600, 0, 0.01, "s"),
}, "Keeps only the part between start and end.")
def _trim(p, c):
    end = p["end"] if p["end"] > p["start"] else 0
    if end and c.duration:
        end = min(end, c.duration)
    if c.duration:
        c.duration = (end or c.duration) - p["start"]          # later effects (fades) see the new length
    return f"atrim=start={p['start']:g}" + (f":end={end:g}" if end else "") + ",asetpts=PTS-STARTPTS"


@effect("loop", "Loop", "utility", {"times": num("Play times", 1, 32, 2, 1, "x")}, "Repeats the whole sound.")
def _loop(p, c):
    n = int(p["times"])
    if c.duration:
        c.duration *= n
    return f"aloop=loop={n - 1}:size={max(1, int((c.duration / n if c.duration else 600) * c.sr) + c.sr)}" if n > 1 else "anull"


@effect("distortion", "Distortion", "dynamics", {
    "drive": num("Drive", 0, 40, 12, 0.5, "dB"), "tone": num("Tone (low-pass)", 1000, 20000, 9000, 100, "Hz"), "mix": num("Mix", 0, 1, 1, 0.01),
}, "Hard, gritty clipping for impacts, robots and lo-fi sounds.", graph=True)
def _distortion(p, c):
    x, y = c.label("ds"), c.label("ds")
    k = 10 ** (p["drive"] / 20)
    return (f"[{{i}}]asplit=2[{x}][{y}];[{y}]volume={k:.3f},aeval=tanh(val(ch)*1.5)/1.1:c=same,lowpass=f={p['tone']:g}[{y}d];"
            f"[{x}][{y}d]amix=inputs=2:normalize=0:weights={1 - p['mix']:.2f} {p['mix']:.2f}[{{o}}]")


# ---------------------------------------------------------------- checking and composing
def defaults(eid: str) -> dict:
    return {k: v["default"] for k, v in EFFECTS[eid]["params"].items()}


def clean_params(eid: str, params: dict | None) -> dict:
    spec = EFFECTS[eid]["params"]
    out = {}
    for k, s in spec.items():
        v = (params or {}).get(k, s["default"])
        if "choices" in s:
            out[k] = v if v in s["choices"] else s["default"]
        else:
            try:
                x = float(v)
            except (TypeError, ValueError):
                x = s["default"]
            out[k] = s["default"] if x != x else min(max(x, s["min"]), s["max"])
    return out


def clean_chain(chain: list[dict] | None) -> list[dict]:
    out = []
    for e in chain or []:
        eid = e.get("id")
        if eid not in EFFECTS:
            raise ValueError(f"Unknown effect: {eid}")
        out.append({"id": eid, "on": bool(e.get("on", True)), "params": clean_params(eid, e.get("params"))})
    if len(out) > 40:
        raise ValueError("At most 40 effects in one chain.")
    return out


def compose(chain: list[dict], ctx: Ctx, src: str = "0:a", out: str = "fx") -> tuple[list[str], str]:
    """filter_complex chains from [src] to [out] for the effects that are on. Returns (chains, out label)."""
    parts: list[str] = []
    cur = src
    for e in clean_chain(chain):
        if not e["on"]:
            continue
        spec = EFFECTS[e["id"]]
        nxt = ctx.label("e")
        g = spec["build"](e["params"], ctx)
        if not g or g == "anull":
            continue
        parts.append(g.replace("{i}", cur).replace("{o}", nxt) if spec["graph"] else f"[{cur}]{g}[{nxt}]")
        cur = nxt
    parts.append(f"[{cur}]anull[{out}]")
    return parts, out


def registry() -> dict:
    """What the app shows: groups, effects, their parameters and help."""
    return {"groups": GROUPS, "effects": [{k: v for k, v in e.items() if k not in ("build", "graph")} for e in EFFECTS.values()]}
