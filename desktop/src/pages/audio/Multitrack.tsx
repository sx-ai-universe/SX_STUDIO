import {
  ArrowLeftRight, Blend, ClipboardPaste, Combine, Copy, CopyPlus, Download, Flag, Magnet, Minus, Pause, Play, Plus, Redo2, Scissors,
  SlidersHorizontal, Trash2, Undo2, Volume2, VolumeX, Wand2, ZoomIn, ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Panel, PrimaryButton } from "../../components/ui";
import { isActive, useJob } from "../../hooks/useJob";
import { Audio, Engine, type Asset, type AudioClip, type AudioOut, type AudioProject, type AudioTrack } from "../../services/engine";
import { useApp } from "../../stores/app";
import { JobBar } from "../AIModels";
import { btn, errText, ExportBox, FxRack, OUT_DEFAULT, tcs, useHistory, Wave } from "./shared";
import { GoToCaptionStudio } from "../../components/GoToCaptionStudio";

const uid = () => Math.random().toString(36).slice(2, 10);
const COLORS = ["#a78bfa", "#38bdf8", "#34d399", "#fbbf24", "#f472b6", "#fb7185"];
export const clipLen = (c: AudioClip) => ((c.src_out - c.src_in) / c.speed) * c.loop;
const projLen = (p: AudioProject) => Math.max(0, ...p.tracks.flatMap((t) => t.clips.map((c) => c.start + clipLen(c))));
export const newTrack = (n: number, voice = false): AudioTrack => ({ id: uid(), name: voice ? "Voice" : `Track ${n}`, volume_db: 0, pan: 0, mute: false, solo: false,
  group: null, effects: [], automation: [], voice, duck: false, clips: [], color: COLORS[(n - 1) % COLORS.length] });
export const newProject = (name = "Untitled mix"): AudioProject => ({ id: uid() + uid(), name, tracks: [newTrack(1, true), newTrack(2)], groups: [],
  master: { volume_db: 0, effects: [] }, ducking: { amount_db: 12, threshold_db: -30, attack: 20, release: 400 }, markers: [] });
export const clipFrom = (a: { id?: string | null; path: string; name: string; duration: number }, start: number): AudioClip => ({
  id: uid(), name: a.name, path: a.path, asset_id: a.id ?? null, start, src_in: 0, src_out: Math.max(0.1, a.duration), gain_db: 0,
  fade_in: 0, fade_out: 0, speed: 1, pitch: 0, reverse: false, loop: 1 });

type Sel = { kind: "clip"; t: number; c: number } | { kind: "track"; t: number } | { kind: "master" } | null;
const H = 76;

export function Multitrack({ initial, assets, onClose }: { initial: AudioProject; assets: Asset[]; onClose: () => void }) {
  const { notify } = useApp();
  const h = useHistory<AudioProject>(initial);
  const p = h.value;
  const [sel, setSel] = useState<Sel>(null);
  const [pps, setPps] = useState(40);
  const [ph, setPh] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [snap, setSnap] = useState(true);
  const [clipboard, setClipboard] = useState<AudioClip | null>(null);
  const [adding, setAdding] = useState(false);
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, lufs: -14 });
  const [waves, setWaves] = useState<Record<string, number[]>>({});
  const [saved, setSaved] = useState<"saved" | "saving" | "error">("saved");
  const audio = useRef<HTMLAudioElement>(null);
  const playFrom = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const total = projLen(p);
  const durOf = useMemo(() => Object.fromEntries(assets.map((a) => [a.id, a.duration ?? 0])), [assets]);

  // keep the project saved
  useEffect(() => {
    setSaved("saving");
    const t = setTimeout(() => Audio.saveProject(p).then(() => setSaved("saved")).catch((e) => { setSaved("error"); notify(errText(e), "error"); }), 700);
    return () => clearTimeout(t);
  }, [p]);
  // waveforms of the files used
  useEffect(() => {
    for (const id of new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.asset_id)).filter(Boolean) as string[])) {
      if (waves[id]) continue;
      Engine.waveform(id).then((w) => setWaves((o) => ({ ...o, [id]: w.peaks }))).catch(() => {});
    }
  }, [p.tracks]);

  const upd = (f: (p: AudioProject) => AudioProject, merge = false) => h.set(f, merge);
  const updTrack = (ti: number, f: (t: AudioTrack) => AudioTrack, merge = false) => upd((o) => ({ ...o, tracks: o.tracks.map((t, i) => (i === ti ? f(t) : t)) }), merge);
  const updClip = (ti: number, ci: number, f: (c: AudioClip) => AudioClip, merge = false) => updTrack(ti, (t) => ({ ...t, clips: t.clips.map((c, i) => (i === ci ? f(c) : c)) }), merge);
  const selClip = sel?.kind === "clip" ? p.tracks[sel.t]?.clips[sel.c] : undefined;

  /* ---------- transport: the real mix (every effect) is rendered from the playhead ---------- */
  const stop = () => { audio.current?.pause(); setPlaying(false); };
  const play = async () => {
    if (playing) { stop(); return; }
    if (total <= 0) { notify("Add a clip first", "info"); return; }
    const from = ph >= total - 0.05 ? 0 : ph;
    setLoading(true);
    try {
      const u = await Audio.projectPreview(p, from, Math.min(30, total - from));
      playFrom.current = from;
      audio.current!.src = u; await audio.current!.play(); setPlaying(true);
    } catch (e) { notify(errText(e), "error"); } finally { setLoading(false); }
  };
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => { const a = audio.current; if (a) setPh(playFrom.current + a.currentTime); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  /* ---------- clip tools ---------- */
  const snapT = (t: number, skip?: string) => {
    if (!snap) return t;
    const pts = [0, ph, ...p.markers.map((m) => m.t), ...p.tracks.flatMap((tr) => tr.clips.filter((c) => c.id !== skip).flatMap((c) => [c.start, c.start + clipLen(c)]))];
    const near = pts.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), t);
    return Math.abs(near - t) * pps < 8 ? near : t;
  };
  const need = (): [number, number, AudioClip] | null => {
    if (sel?.kind !== "clip" || !selClip) { notify("Select a clip first", "info"); return null; }
    return [sel.t, sel.c, selClip];
  };
  const split = () => {
    const s = need(); if (!s) return;
    const [ti, ci, c] = s;
    if (ph <= c.start + 0.02 || ph >= c.start + clipLen(c) - 0.02) { notify("Put the playhead inside the clip", "info"); return; }
    if (c.loop > 1 || c.reverse) { notify("Split works on clips without loop / reverse", "info"); return; }
    const at = c.src_in + (ph - c.start) * c.speed;
    updTrack(ti, (t) => ({ ...t, clips: [...t.clips.slice(0, ci), { ...c, src_out: at, fade_out: 0 }, { ...c, id: uid(), start: ph, src_in: at, fade_in: 0 }, ...t.clips.slice(ci + 1)] }));
  };
  const remove = () => { const s = need(); if (!s) return; updTrack(s[0], (t) => ({ ...t, clips: t.clips.filter((_, i) => i !== s[1]) })); setSel(null); };
  const duplicate = () => { const s = need(); if (!s) return; const c = s[2]; updTrack(s[0], (t) => ({ ...t, clips: [...t.clips, { ...c, id: uid(), start: c.start + clipLen(c) }] })); };
  const paste = () => {
    if (!clipboard) return;
    const ti = sel && sel.kind !== "master" ? sel.t : 0;
    updTrack(ti, (t) => ({ ...t, clips: [...t.clips, { ...clipboard, id: uid(), start: ph }] }));
  };
  const next = (ti: number, c: AudioClip) => p.tracks[ti].clips.map((x, i) => [x, i] as const).filter(([x]) => x.id !== c.id && x.start >= c.start).sort((a, b) => a[0].start - b[0].start)[0];
  const merge = () => {
    const s = need(); if (!s) return;
    const [ti, , c] = s;
    const n = next(ti, c);
    const end = c.start + clipLen(c);
    if (!n || n[0].path !== c.path || Math.abs(n[0].start - end) > 0.02 || Math.abs(n[0].src_in - c.src_out) > 0.02 || n[0].speed !== c.speed || c.loop > 1 || n[0].loop > 1) {
      notify("Merge joins this clip with the next one when they are neighbouring parts of the same file (e.g. after Split)", "info"); return;
    }
    updTrack(ti, (t) => ({ ...t, clips: t.clips.filter((x) => x.id !== n[0].id).map((x) => (x.id === c.id ? { ...x, src_out: n[0].src_out, fade_out: n[0].fade_out } : x)) }));
  };
  const crossfade = (len = 0.5) => {
    const s = need(); if (!s) return;
    const [ti, , c] = s;
    const n = next(ti, c);
    if (!n) { notify("No clip after this one on the track", "info"); return; }
    const end = c.start + clipLen(c);
    const L = Math.min(len, clipLen(c) / 2, clipLen(n[0]) / 2);
    updTrack(ti, (t) => ({ ...t, clips: t.clips.map((x) => (x.id === c.id ? { ...x, fade_out: L } : x.id === n[0].id ? { ...x, start: Math.max(0, end - L), fade_in: L } : x)) }));
  };
  const normalize = async () => {
    const s = need(); if (!s) return;
    try { const r = await Audio.normalize(s[2].path, s[2].src_in, s[2].src_out, -1); updClip(s[0], s[1], (c) => ({ ...c, gain_db: Math.max(-60, Math.min(24, r.gain_db)) })); notify(`Peak ${r.peak_db.toFixed(1)} dB → gain ${r.gain_db.toFixed(1)} dB`, "success"); }
    catch (e) { notify(errText(e), "error"); }
  };
  const removeSilence = async () => {
    const s = need(); if (!s) return;
    const [ti, ci, c] = s;
    if (c.speed !== 1 || c.loop > 1 || c.reverse) { notify("Silence removal works on clips at normal speed without loop / reverse", "info"); return; }
    try {
      const { keep } = await Audio.speech(c.path, c.src_in, c.src_out, -38, 0.5);
      if (keep.length === 0) { notify("No sound found in this clip", "info"); return; }
      let t0 = c.start;
      const parts = keep.map(([a, b]) => { const x = { ...c, id: uid(), start: t0, src_in: a, src_out: b, fade_in: 0.01, fade_out: 0.01 }; t0 += b - a; return x; });
      updTrack(ti, (t) => ({ ...t, clips: [...t.clips.slice(0, ci), ...parts, ...t.clips.slice(ci + 1)] }));
      notify(`Silence removed: ${(clipLen(c) - (t0 - c.start)).toFixed(1)} s shorter, ${parts.length} parts`, "success");
    } catch (e) { notify(errText(e), "error"); }
  };

  /* ---------- keys ---------- */
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input,textarea,select")) return;
      if (e.code === "Space") { e.preventDefault(); play(); }
      else if (e.key === "s" && !e.ctrlKey) split();
      else if (e.key === "Delete") remove();
      else if (e.key === "m") upd((o) => ({ ...o, markers: [...o.markers, { t: ph, name: `M${o.markers.length + 1}` }] }));
      else if (e.ctrlKey && e.key === "c" && selClip) setClipboard(selClip);
      else if (e.ctrlKey && e.key === "x" && selClip) { setClipboard(selClip); remove(); }
      else if (e.ctrlKey && e.key === "v") paste();
      else if (e.ctrlKey && e.key === "d") { e.preventDefault(); duplicate(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  /* ---------- dragging clips: move / trim ---------- */
  const drag = (e: React.PointerEvent, ti: number, ci: number, mode: "move" | "l" | "r") => {
    e.stopPropagation();
    if (e.button !== 0) return;
    setSel({ kind: "clip", t: ti, c: ci });
    const c0 = p.tracks[ti].clips[ci];
    const x0 = e.clientX;
    const maxSrc = (c0.asset_id && durOf[c0.asset_id]) || c0.src_out;
    let first = true;
    const mv = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / pps;
      if (Math.abs(ev.clientX - x0) < 2 && first) return;
      updClip(ti, ci, (c) => {
        if (mode === "move") return { ...c, start: Math.max(0, snapT(c0.start + dt, c0.id)) };
        if (mode === "l") {
          const si = Math.min(c0.src_out - 0.05, Math.max(0, c0.src_in + dt * c0.speed));
          return { ...c, src_in: si, start: Math.max(0, c0.start + (si - c0.src_in) / c0.speed) };
        }
        return { ...c, src_out: Math.max(c0.src_in + 0.05, Math.min(maxSrc, c0.src_out + dt * c0.speed)) };
      }, !first);
      first = false;
    };
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };
  const addClip = (a: Asset) => {
    const ti = sel && sel.kind !== "master" ? sel.t : 0;
    updTrack(ti, (t) => ({ ...t, clips: [...t.clips, clipFrom({ ...a, duration: a.duration ?? 1 }, ph)] }));
    setAdding(false);
  };

  const [job, setJob] = useJob((j) => {
    if (j.status === "done") notify("Mix exported", "success"); else if (j.status === "failed") notify(`Export failed: ${j.error}`, "error");
  });
  const width = Math.max(total + 10, 60) * pps;
  const grid = pps >= 60 ? 1 : pps >= 20 ? 5 : pps >= 6 ? 10 : 30;
  const media = assets.filter((a) => a.has_audio && a.status === "ok");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input value={p.name} onChange={(e) => upd((o) => ({ ...o, name: e.target.value }), true)} className="bg-chip border border-line rounded-lg px-3 h-9 text-sm font-semibold w-64 outline-none" />
        <span className={`text-xs ${saved === "error" ? "text-rose-400" : "text-faint"}`}>{saved === "saved" ? "Saved" : saved === "saving" ? "Saving…" : "Not saved"}</span>
        <div className="flex-1" />
        <button className={btn} disabled={!h.canUndo} onClick={h.undo} title="Undo (Ctrl+Z)"><Undo2 size={14} /></button>
        <button className={btn} disabled={!h.canRedo} onClick={h.redo} title="Redo (Ctrl+Shift+Z)"><Redo2 size={14} /></button>
        <button className={btn} onClick={() => setPps((x) => Math.max(2, x / 1.5))} title="Zoom out"><ZoomOut size={14} /></button>
        <button className={btn} onClick={() => setPps((x) => Math.min(400, x * 1.5))} title="Zoom in"><ZoomIn size={14} /></button>
        <button className={`${btn} ${snap ? "border-violet-400" : ""}`} onClick={() => setSnap(!snap)} title="Snap to clip edges, playhead and markers"><Magnet size={14} /></button>
        <button className={btn} onClick={onClose}>All mixes</button>
      </div>

      <div className="grid gap-3 xl:grid-cols-[52px_minmax(0,1fr)_320px]">
        {/* left: tools */}
        <div className="flex xl:flex-col gap-1.5 flex-wrap">
          {([
            [Plus, "Add audio to the selected track", () => setAdding((v) => !v)], [Scissors, "Split at playhead (S)", split], [Combine, "Merge with next part", merge],
            [Copy, "Copy (Ctrl+C)", () => selClip && setClipboard(selClip)], [ClipboardPaste, "Paste at playhead (Ctrl+V)", paste],
            [CopyPlus, "Duplicate (Ctrl+D)", duplicate], [Blend, "Crossfade with the next clip", () => crossfade()], [Wand2, "Remove silence inside the clip", removeSilence],
            [Volume2, "Normalize clip to −1 dB peak", normalize], [Flag, "Add marker at playhead (M)", () => upd((o) => ({ ...o, markers: [...o.markers, { t: ph, name: `M${o.markers.length + 1}` }] }))],
            [Trash2, "Delete clip (Del)", remove],
          ] as const).map(([I, title, f], i) => <button key={i} title={title} onClick={f} className="w-11 h-10 rounded-lg bg-chip border border-line grid place-items-center hover:border-violet-400"><I size={16} /></button>)}
        </div>

        {/* center: timeline */}
        <div className="rounded-xl border border-line overflow-hidden min-w-0">
          {adding && (
            <div className="p-2 border-b border-line max-h-48 overflow-auto">
              <div className="text-xs text-muted mb-1">Add to {sel && sel.kind !== "master" ? p.tracks[sel.t]?.name : p.tracks[0]?.name} at {tcs(ph)} — your library (video files give their sound):</div>
              <div className="flex flex-wrap gap-1">{media.map((a) => <button key={a.id} className={btn} onClick={() => addClip(a)}>{a.name} <span className="text-faint text-xs">{tcs(a.duration ?? 0)}</span></button>)}
                {media.length === 0 && <span className="text-xs text-faint">The library has no audio yet — import or record first.</span>}</div>
            </div>
          )}
          <div className="flex">
            <div className="w-44 shrink-0 border-r border-line bg-black/20">
              <div className="h-6 border-b border-line" />
              {p.tracks.map((t, ti) => (
                <div key={t.id} onClick={() => setSel({ kind: "track", t: ti })} style={{ height: H }}
                  className={`border-b border-line px-2 py-1 text-xs cursor-pointer ${sel?.kind === "track" && sel.t === ti ? "bg-violet-500/15" : ""}`}>
                  <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ background: t.color || "#a78bfa" }} />
                    <input value={t.name} onChange={(e) => updTrack(ti, (x) => ({ ...x, name: e.target.value }), true)} className="flex-1 min-w-0 bg-transparent outline-none font-medium" /></div>
                  <div className="flex gap-1 mt-1">
                    <button title="Mute" onClick={(e) => { e.stopPropagation(); updTrack(ti, (x) => ({ ...x, mute: !x.mute })); }} className={`px-1.5 rounded ${t.mute ? "bg-rose-500 text-white" : "bg-chip"}`}>M</button>
                    <button title="Solo" onClick={(e) => { e.stopPropagation(); updTrack(ti, (x) => ({ ...x, solo: !x.solo })); }} className={`px-1.5 rounded ${t.solo ? "bg-amber-500 text-black" : "bg-chip"}`}>S</button>
                    {t.voice && <span className="px-1 rounded bg-sky-500/30" title="Voice: other tracks marked Duck get quieter while it speaks">voice</span>}
                    {t.duck && <span className="px-1 rounded bg-emerald-500/30" title="Ducked under the voice">duck</span>}
                    {t.effects.length > 0 && <span className="px-1 rounded bg-violet-500/30">{t.effects.length} fx</span>}
                  </div>
                  <input type="range" min={-60} max={12} step={0.5} value={t.volume_db} title={`Volume ${t.volume_db} dB`} onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updTrack(ti, (x) => ({ ...x, volume_db: +e.target.value }), true)} className="w-full accent-violet-500 mt-1" />
                </div>
              ))}
              <button onClick={() => upd((o) => ({ ...o, tracks: [...o.tracks, newTrack(o.tracks.length + 1)] }))} className="w-full h-8 text-xs text-muted hover:text-white flex items-center justify-center gap-1"><Plus size={12} /> Track</button>
              <div onClick={() => setSel({ kind: "master" })} className={`h-8 border-t border-line px-2 text-xs flex items-center gap-1 cursor-pointer ${sel?.kind === "master" ? "bg-violet-500/15" : ""}`}><SlidersHorizontal size={12} /> Master · {p.master.volume_db} dB</div>
            </div>
            <div ref={scroller} className="flex-1 overflow-x-auto relative" onPointerDown={() => setSel(null)}>
              <div style={{ width }} className="relative">
                <div className="h-6 border-b border-line relative cursor-pointer select-none bg-black/20" onPointerDown={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); stop(); setPh(Math.max(0, (e.clientX - r.left) / pps)); }}>
                  {Array.from({ length: Math.ceil(width / pps / grid) }, (_, i) => <span key={i} className="absolute top-0 text-[10px] text-faint border-l border-line pl-0.5 h-full" style={{ left: i * grid * pps }}>{tcs(i * grid)}</span>)}
                  {p.markers.map((m, i) => <span key={i} title={m.name} onPointerDown={(e) => { e.stopPropagation(); setPh(m.t); }} className="absolute top-0 h-full w-1.5 bg-amber-400 cursor-pointer" style={{ left: m.t * pps }} />)}
                </div>
                {p.tracks.map((t, ti) => (
                  <div key={t.id} className={`relative border-b border-line ${t.mute ? "opacity-40" : ""}`} style={{ height: H }}>
                    {t.clips.map((c, ci) => {
                      const L = clipLen(c), d = (c.asset_id && durOf[c.asset_id]) || c.src_out, w = waves[c.asset_id ?? ""];
                      const on = sel?.kind === "clip" && sel.t === ti && sel.c === ci;
                      return (
                        <div key={c.id} onPointerDown={(e) => drag(e, ti, ci, "move")} title={`${c.name} · ${tcs(L)}`}
                          className={`absolute top-1 bottom-1 rounded-md overflow-hidden cursor-grab border ${on ? "border-white" : "border-transparent"} ${c.muted ? "opacity-40" : ""}`}
                          style={{ left: c.start * pps, width: Math.max(4, L * pps), background: `${t.color || "#a78bfa"}33` }}>
                          {w && <div className={c.reverse ? "-scale-x-100" : ""} style={{ height: "100%" }}><Wave peaks={w} height={H - 22} color={t.color || "#a78bfa"} from={c.src_in / d} to={c.src_out / d} className="mt-4" /></div>}
                          <div className="absolute top-0 left-1 right-1 text-[10px] truncate text-white/90">{c.name}{c.speed !== 1 ? ` · ${c.speed}×` : ""}{c.pitch ? ` · ${c.pitch > 0 ? "+" : ""}${c.pitch} st` : ""}{c.loop > 1 ? ` · ×${c.loop}` : ""}{c.gain_db ? ` · ${c.gain_db > 0 ? "+" : ""}${c.gain_db.toFixed(1)} dB` : ""}</div>
                          {c.fade_in > 0 && <div className="absolute top-0 left-0 bottom-0 bg-gradient-to-r from-black/60 to-transparent pointer-events-none" style={{ width: c.fade_in * pps }} />}
                          {c.fade_out > 0 && <div className="absolute top-0 right-0 bottom-0 bg-gradient-to-l from-black/60 to-transparent pointer-events-none" style={{ width: c.fade_out * pps }} />}
                          <div onPointerDown={(e) => drag(e, ti, ci, "l")} className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40" />
                          <div onPointerDown={(e) => drag(e, ti, ci, "r")} className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40" />
                        </div>
                      );
                    })}
                    {t.automation.length > 0 && (
                      <svg className="absolute inset-0 pointer-events-none" width={width} height={H}>
                        <polyline fill="none" stroke="#fbbf24" strokeWidth={1.5} points={[[0, t.automation[0][1]], ...t.automation, [width / pps, t.automation[t.automation.length - 1][1]]].map(([x, v]) => `${x * pps},${H - ((v + 60) / 72) * (H - 8) - 4}`).join(" ")} />
                        {t.automation.map(([x, v], i) => <circle key={i} cx={x * pps} cy={H - ((v + 60) / 72) * (H - 8) - 4} r={3} fill="#fbbf24" />)}
                      </svg>
                    )}
                  </div>
                ))}
                <div className="absolute top-0 bottom-0 w-px bg-rose-400 pointer-events-none" style={{ left: ph * pps }} />
              </div>
            </div>
          </div>
        </div>

        {/* right: inspector */}
        <Panel title={selClip ? "Clip" : sel?.kind === "track" ? "Track" : sel?.kind === "master" ? "Master" : "Inspector"} className="min-w-0">
          {!sel && <p className="text-xs text-faint">Select a clip, a track name or Master. Drag clips to move them, their edges to trim. Space = play, S = split, M = marker, Del = delete.</p>}
          {selClip && sel?.kind === "clip" && <ClipInspector c={selClip} tracks={p.tracks} ti={sel.t} set={(f, m) => updClip(sel.t, sel.c, f, m)}
            sync={async () => {
              // line this clip up with the clip on another track that shares the same sound (e.g. camera audio vs. recorder)
              const refs = p.tracks.flatMap((t, i) => (i === sel.t ? [] : t.clips)).filter((c) => !c.reverse && c.speed === 1 && c.loop === 1);
              if (!refs.length || selClip.speed !== 1 || selClip.reverse) { notify("Sync needs a clip on another track (normal speed, not reversed)", "info"); return; }
              const ref = refs.reduce((b, c) => (Math.abs(c.start - selClip.start) < Math.abs(b.start - selClip.start) ? c : b));
              try {
                const r = await Audio.sync(ref, selClip);
                if (r.confidence < 0.2) { notify(`No clear match with "${ref.name}" (confidence ${r.confidence})`, "error"); return; }
                updClip(sel.t, sel.c, (c) => ({ ...c, start: Math.max(0, ref.start + r.offset) }));
                notify(`Synced to "${ref.name}" (moved to ${tcs(Math.max(0, ref.start + r.offset))}, confidence ${r.confidence})`, "success");
              } catch (e) { notify(errText(e), "error"); }
            }}
            moveTo={(to) => { upd((o) => { const tr = o.tracks.map((t) => ({ ...t, clips: [...t.clips] })); const [c] = tr[sel.t].clips.splice(sel.c, 1); tr[to].clips.push(c); return { ...o, tracks: tr }; }); setSel(null); }} />}
          {sel?.kind === "track" && p.tracks[sel.t] && <TrackInspector t={p.tracks[sel.t]} ph={ph} groups={p.groups} set={(f, m) => updTrack(sel.t, f, m)}
            del={() => { upd((o) => ({ ...o, tracks: o.tracks.filter((_, i) => i !== sel.t) })); setSel(null); }}
            addGroup={(name) => { const id = uid(); upd((o) => ({ ...o, groups: [...o.groups, { id, name, volume_db: 0, mute: false }] })); return id; }} />}
          {sel?.kind === "master" && <MasterInspector p={p} upd={upd} />}
        </Panel>
      </div>

      {/* bottom: transport and export */}
      <div className="rounded-xl border border-line p-3 grid gap-3 lg:grid-cols-[auto_minmax(0,1fr)] items-start">
        <div className="flex items-center gap-2">
          <audio ref={audio} onEnded={() => setPlaying(false)} className="hidden" />
          <PrimaryButton onClick={play} disabled={loading}>{playing ? <Pause size={15} /> : <Play size={15} />} {loading ? "Mixing…" : playing ? "Pause" : "Play"}</PrimaryButton>
          <button className={btn} onClick={() => { stop(); setPh(0); }}>⏮</button>
          <span className="tabular-nums text-sm w-28">{tcs(ph)} / {tcs(total)}</span>
          {p.markers.length > 0 && <select className="bg-chip border border-line rounded-lg h-8 px-1 text-xs" value="" onChange={(e) => { const m = p.markers[+e.target.value]; if (m) setPh(m.t); }}>
            <option value="">Markers…</option>{p.markers.map((m, i) => <option key={i} value={i}>{m.name} · {tcs(m.t)}</option>)}</select>}
        </div>
        <details className="text-sm"><summary className="cursor-pointer text-muted flex items-center gap-1.5"><Download size={14} /> Export the mix</summary>
          <div className="mt-2 grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]">
            <ExportBox out={out} setOut={setOut} />
            <div className="space-y-2">
              <PrimaryButton disabled={isActive(job) || total <= 0} onClick={async () => { try { setJob(await Audio.projectExport(p, out)); } catch (e) { notify(errText(e), "error"); } }}><Download size={15} /> Export</PrimaryButton>
              {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
              {job?.status === "done" && (() => { const r = job.result as { output: string; after: { input_i: number; input_tp: number } }; return (
                <div className="text-xs space-y-1"><div>{r.after.input_i.toFixed(1)} LUFS · {r.after.input_tp.toFixed(1)} dBTP</div><div className="break-all text-muted">{r.output}</div>
                  <div className="flex gap-1">{window.sx && <button className={btn} onClick={() => window.sx!.showInFolder(r.output)}>Show</button>}<GoToCaptionStudio path={r.output} as="layer" /></div></div>); })()}
            </div>
          </div>
        </details>
      </div>
    </div>
  );
}

function Num({ label, v, set, min, max, step = 0.1, unit = "" }: { label: string; v: number; set: (n: number, merge: boolean) => void; min: number; max: number; step?: number; unit?: string }) {
  return (
    <label className="flex items-center gap-2 text-xs"><span className="w-20 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => set(+e.target.value, true)} className="flex-1 min-w-0 accent-violet-500" />
      <input type="number" min={min} max={max} step={step} value={+v.toFixed(3)} onChange={(e) => set(Math.min(max, Math.max(min, +e.target.value)), false)} className="w-16 bg-chip border border-line rounded px-1 h-6 text-right" />
      <span className="w-5 text-faint">{unit}</span></label>
  );
}

function ClipInspector({ c, tracks, ti, set, moveTo, sync }: { c: AudioClip; tracks: AudioTrack[]; ti: number; set: (f: (c: AudioClip) => AudioClip, merge?: boolean) => void; moveTo: (t: number) => void; sync: () => void }) {
  const s = (k: keyof AudioClip) => (v: number, m: boolean) => set((x) => ({ ...x, [k]: v }), m);
  return (
    <div className="space-y-1.5">
      <div className="text-xs truncate" title={c.path}>{c.name}</div>
      <Num label="Start" v={c.start} set={s("start")} min={0} max={36000} step={0.01} unit="s" />
      <Num label="In (file)" v={c.src_in} set={(v, m) => set((x) => ({ ...x, src_in: Math.min(v, x.src_out - 0.05) }), m)} min={0} max={c.src_out} step={0.01} unit="s" />
      <Num label="Out (file)" v={c.src_out} set={(v, m) => set((x) => ({ ...x, src_out: Math.max(v, x.src_in + 0.05) }), m)} min={c.src_in} max={Math.max(c.src_out, 36000)} step={0.01} unit="s" />
      <Num label="Clip gain" v={c.gain_db} set={s("gain_db")} min={-60} max={24} step={0.5} unit="dB" />
      <Num label="Fade in" v={c.fade_in} set={s("fade_in")} min={0} max={30} step={0.05} unit="s" />
      <Num label="Fade out" v={c.fade_out} set={s("fade_out")} min={0} max={30} step={0.05} unit="s" />
      <Num label="Speed" v={c.speed} set={s("speed")} min={0.25} max={4} step={0.05} unit="×" />
      <Num label="Pitch" v={c.pitch} set={s("pitch")} min={-12} max={12} step={0.5} unit="st" />
      <Num label="Loop" v={c.loop} set={(v, m) => set((x) => ({ ...x, loop: Math.round(v) }), m)} min={1} max={64} step={1} unit="×" />
      <div className="flex flex-wrap gap-3 text-xs pt-1">
        <label className="flex items-center gap-1"><input type="checkbox" className="accent-violet-500" checked={c.reverse} onChange={(e) => set((x) => ({ ...x, reverse: e.target.checked }))} /> <ArrowLeftRight size={12} /> Reverse</label>
        <label className="flex items-center gap-1"><input type="checkbox" className="accent-violet-500" checked={!!c.muted} onChange={(e) => set((x) => ({ ...x, muted: e.target.checked }))} /> <VolumeX size={12} /> Mute clip</label>
      </div>
      <label className="flex items-center gap-2 text-xs"><span className="text-muted">Track</span>
        <select value={ti} onChange={(e) => moveTo(+e.target.value)} className="flex-1 bg-chip border border-line rounded h-7">{tracks.map((t, i) => <option key={t.id} value={i}>{t.name}</option>)}</select></label>
      <button className={btn} onClick={sync} title="Moves this clip so its sound lines up with the nearest clip on another track"><ArrowLeftRight size={13} /> Sync to other track</button>
      <p className="text-[10px] text-faint">Speed keeps the pitch and pitch keeps the speed (Rubber Band, formants kept).</p>
    </div>
  );
}

function TrackInspector({ t, ph, groups, set, del, addGroup }: { t: AudioTrack; ph: number; groups: AudioProject["groups"]; set: (f: (t: AudioTrack) => AudioTrack, merge?: boolean) => void; del: () => void; addGroup: (n: string) => string }) {
  const [db, setDb] = useState(-6);
  return (
    <div className="space-y-2">
      <Num label="Volume" v={t.volume_db} set={(v, m) => set((x) => ({ ...x, volume_db: v }), m)} min={-60} max={12} step={0.5} unit="dB" />
      <Num label="Pan" v={t.pan} set={(v, m) => set((x) => ({ ...x, pan: v }), m)} min={-1} max={1} step={0.05} unit="" />
      <div className="flex flex-wrap gap-3 text-xs">
        <label className="flex items-center gap-1" title="Voice tracks control the ducking"><input type="checkbox" className="accent-violet-500" checked={t.voice} onChange={(e) => set((x) => ({ ...x, voice: e.target.checked, duck: e.target.checked ? false : x.duck }))} /> Voice</label>
        <label className="flex items-center gap-1" title="Gets quieter while a voice track speaks"><input type="checkbox" className="accent-violet-500" checked={t.duck} disabled={t.voice} onChange={(e) => set((x) => ({ ...x, duck: e.target.checked }))} /> Duck under voice</label>
      </div>
      <label className="flex items-center gap-2 text-xs"><span className="text-muted">Group</span>
        <select value={t.group ?? ""} onChange={(e) => { let g = e.target.value || null; if (g === "+") { const n = prompt("Group name"); g = n ? addGroup(n) : t.group ?? null; } set((x) => ({ ...x, group: g })); }} className="flex-1 bg-chip border border-line rounded h-7">
          <option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="+">+ New group…</option></select></label>
      <div className="border-t border-line pt-2"><div className="text-xs text-muted mb-1">Volume automation</div>
        <div className="flex items-center gap-1 text-xs"><input type="number" value={db} step={1} min={-60} max={12} onChange={(e) => setDb(+e.target.value)} className="w-14 bg-chip border border-line rounded px-1 h-6" /> dB
          <button className={btn} onClick={() => set((x) => ({ ...x, automation: [...x.automation.filter((a) => Math.abs(a[0] - ph) > 0.01), [ph, db] as [number, number]].sort((a, b) => a[0] - b[0]) }))}>Add point at {tcs(ph)}</button></div>
        {t.automation.map(([at, v], i) => (
          <div key={i} className="flex items-center gap-2 text-xs mt-0.5"><span className="tabular-nums w-14">{tcs(at)}</span><span className="tabular-nums w-14">{v} dB</span>
            <button className="text-faint hover:text-rose-400" onClick={() => set((x) => ({ ...x, automation: x.automation.filter((_, j) => j !== i) }))}><Minus size={12} /></button></div>
        ))}
      </div>
      <div className="border-t border-line pt-2"><div className="text-xs text-muted mb-1">Track effects</div><FxRack compact chain={t.effects} setChain={(c, m) => set((x) => ({ ...x, effects: typeof c === "function" ? c(x.effects) : c }), m)} /></div>
      <button className="text-xs text-rose-400 underline" onClick={del}>Delete track</button>
    </div>
  );
}

function MasterInspector({ p, upd }: { p: AudioProject; upd: (f: (p: AudioProject) => AudioProject, merge?: boolean) => void }) {
  const d = p.ducking;
  const sd = (k: keyof AudioProject["ducking"]) => (v: number, m: boolean) => upd((o) => ({ ...o, ducking: { ...o.ducking, [k]: v } }), m);
  return (
    <div className="space-y-2">
      <Num label="Master" v={p.master.volume_db} set={(v, m) => upd((o) => ({ ...o, master: { ...o.master, volume_db: v } }), m)} min={-60} max={12} step={0.5} unit="dB" />
      {p.groups.length > 0 && <div className="border-t border-line pt-2 space-y-1"><div className="text-xs text-muted">Groups</div>
        {p.groups.map((g, i) => <div key={g.id} className="flex items-center gap-1">
          <button onClick={() => upd((o) => ({ ...o, groups: o.groups.map((x, j) => (j === i ? { ...x, mute: !x.mute } : x)) }))} className={`px-1.5 rounded text-xs ${g.mute ? "bg-rose-500" : "bg-chip"}`}>M</button>
          <div className="flex-1"><Num label={g.name} v={g.volume_db} set={(v, m) => upd((o) => ({ ...o, groups: o.groups.map((x, j) => (j === i ? { ...x, volume_db: v } : x)) }), m)} min={-60} max={12} step={0.5} unit="dB" /></div></div>)}</div>}
      <div className="border-t border-line pt-2"><div className="text-xs text-muted mb-1">Ducking (music under voice)</div>
        <Num label="Amount" v={d.amount_db} set={sd("amount_db")} min={0} max={40} step={1} unit="dB" />
        <Num label="Threshold" v={d.threshold_db} set={sd("threshold_db")} min={-60} max={0} step={1} unit="dB" />
        <Num label="Attack" v={d.attack} set={sd("attack")} min={1} max={500} step={1} unit="ms" />
        <Num label="Release" v={d.release} set={sd("release")} min={20} max={3000} step={10} unit="ms" />
        <p className="text-[10px] text-faint">Mark the speech track as Voice and the music as Duck under voice (in each track).</p></div>
      <div className="border-t border-line pt-2"><div className="text-xs text-muted mb-1">Master effects (mastering)</div>
        <FxRack compact chain={p.master.effects} setChain={(c, m) => upd((o) => ({ ...o, master: { ...o.master, effects: typeof c === "function" ? c(o.master.effects) : c } }), m)} /></div>
    </div>
  );
}
