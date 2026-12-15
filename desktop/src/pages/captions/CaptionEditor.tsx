import { ArrowDownToLine, BookCheck, Combine, Download, Eye, FolderOpen, Flame, Maximize, Pause, Play, Plus, Redo2, Scissors, SkipBack, SkipForward, SpellCheck, Square, Trash2, Undo2 } from "lucide-react";
import { CaptionTimeline } from "./CaptionTimeline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog, GhostButton, PrimaryButton } from "../../components/ui";
import { useEngineData } from "../../hooks/useEngineData";
import { isActive, useJob } from "../../hooks/useJob";
import { readPendingTemplate } from "../MotionGraphics";
import { Engine, captionPreview, mediaUrl, renderCue, type Asset, type CaptionAnimation, type CaptionStyle, type CaptionTrack, type Cue, type CuePos, type CueWord, type SpellingChange } from "../../services/engine";
import { useApp } from "../../stores/app";
import { JobBar } from "../AIModels";

/* ---------------- time codes ---------------- */
export const tc = (s: number) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), sec = Math.floor((ms % 60000) / 1000), r = ms % 1000;
  return `${h ? `${h}:` : ""}${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(r).padStart(3, "0")}`;
};
export const parseTc = (v: string): number | null => {
  const m = v.trim().replace(",", ".").match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$|^(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  if (m[5] !== undefined) return parseFloat(m[5]);
  return (+(m[1] ?? 0)) * 3600 + +m[2] * 60 + +m[3] + (m[4] ? +m[4].padEnd(3, "0") / 1000 : 0);
};
const newId = () => Math.random().toString(16).slice(2, 12);

export const PRESETS: { name: string; style: Partial<CaptionStyle> }[] = [
  { name: "Classic", style: { color: "#FFFFFF", stroke_width: 4, stroke_color: "#000000", shadow_opacity: 0.6, background_color: null, size: 64 } },
  { name: "Yellow bold", style: { color: "#FFD400", stroke_width: 6, stroke_color: "#000000", shadow_opacity: 0.5, background_color: null, size: 72 } },
  { name: "Box", style: { color: "#FFFFFF", stroke_width: 0, shadow_opacity: 0, background_color: "#000000", background_opacity: 0.65, size: 60 } },
  { name: "Reel", style: { color: "#FFFFFF", stroke_width: 8, stroke_color: "#7C3AED", shadow_opacity: 0.7, background_color: null, size: 90, position_y: 0.7, max_width: 0.85 } },
  { name: "Karaoke reel", style: { color: "#FFFFFF", stroke_width: 8, stroke_color: "#000000", shadow_opacity: 0.6, background_color: null, size: 88, position_y: 0.72, max_width: 0.85, animation: "pop", highlight_color: "#FFD400" } },
  { name: "Word by word", style: { color: "#FFFFFF", stroke_width: 6, stroke_color: "#000000", shadow_opacity: 0.6, background_color: null, size: 76, animation: "reveal", highlight_color: "#22D3EE" } },
];

/* ---------------- live caption overlay (engine-rendered, same as export) ---------------- */
/** Word timings of a cue's (possibly edited) text — same rule as the engine's word_times(). */
export function wordTimes(c: Cue): [number, number][] {
  const words = c.text.split(/\s+/).filter(Boolean);
  if (words.length && c.words?.length === words.length) return c.words.map((w) => [w.start, w.end]);
  const total = words.reduce((s, w) => s + w.length, 0) || 1;
  let t = c.start;
  return words.map((w) => { const d = ((c.end - c.start) * w.length) / total; const r: [number, number] = [t, t + d]; t += d; return r; });
}

/** Which animation state the cue is in at time t: a cache key and a representative time for the engine. */
export function animState(c: Cue, t: number, anim: string | undefined): { key: string; t: number } | null {
  if (!anim || anim === "none" || anim === "fade") return null;
  const wt = wordTimes(c);
  let k = -1;
  wt.forEach(([s], i) => { if (Math.max(c.start, s) <= t) k = i; });
  const s0 = k < 0 ? c.start : Math.max(c.start, wt[k][0]);
  const s1 = k + 1 < wt.length ? Math.max(c.start, wt[k + 1][0]) : c.end;
  return { key: `w${k}`, t: (s0 + s1) / 2 };
}

function useCueImage(cue: Cue | null, style: CaptionStyle, w: number, h: number, time: number) {
  const text = cue?.text ?? null;
  const st = cue ? animState(cue, time, style.animation) : null;
  const cache = useRef(new Map<string, { url: string; pos: CuePos }>());
  const [img, setImg] = useState<{ url: string; pos: CuePos } | null>(null);
  const styleKey = JSON.stringify(style);
  useEffect(() => () => { cache.current.forEach((v) => URL.revokeObjectURL(v.url)); cache.current.clear(); }, []);
  useEffect(() => {
    if (cache.current.size > 60) { cache.current.forEach((v) => URL.revokeObjectURL(v.url)); cache.current.clear(); }
  }, [styleKey, w, h]);
  useEffect(() => {
    if (!text || w < 64 || h < 64) { setImg(null); return; }
    const key = `${text}|${styleKey}|${Math.round(w)}x${Math.round(h)}|${st ? `${cue!.start}-${st.key}` : ""}`;
    const hit = cache.current.get(key);
    if (hit) { setImg(hit); return; }
    let stop = false;
    const t = setTimeout(() => {
      renderCue(text, style, w, h, st && cue ? { start: cue.start, end: cue.end, words: cue.words ?? [], t: st.t } : undefined).then((r) => { cache.current.set(key, r); if (!stop) setImg(r); }).catch(() => { if (!stop) setImg(null); });
    }, st ? 0 : 60);
    return () => { stop = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, styleKey, w, h, st?.key, cue?.start]);
  return img;
}

export const ANIMS: [CaptionAnimation, string][] = [
  ["none", "Still"], ["karaoke", "Highlight the spoken word"], ["reveal", "Words appear as spoken"],
  ["pop", "Pop in + highlight"], ["fade", "Fade in / out"],
];

/* ---------------- editor ---------------- */
/** Doubtful words, worth a listen. Whisper is over-sure on Bangla (95% of words score above 0.73, misheard ones
 *  included), so a Bangla word under 0.8 is doubtful, except very common short words. English words inside Bangla
 *  speech score low but are nearly always right. A word mixing in other scripts or broken characters is always
 *  doubtful (Whisper sometimes writes "�Уপার"). */
export const DOUBT = 0.8;
const COMMON = new Set("একটা একটি এটা এই যে সে তো না আর যদি এবং আমরা আমি আপনি কিন্তু হবে আছে".split(" "));
export const isDoubt = (w: CueWord) => {
  const t = w.word.replace(/[।,.!?;:"'“”‘’()–—-]/g, "");
  if (/[^\u0980-\u09FFA-Za-z0-9\u200C\u200D]/.test(t)) return true;
  return (w.p ?? 1) < DOUBT && /[\u0980-\u09FF]/.test(t) && !COMMON.has(t);
};

/** New word list for edited text: a word keeps its timing when the word count is unchanged; otherwise the
 *  line's time is shared by length, so word animations keep working after a correction. */
export function retime(c: Cue, text: string): CueWord[] {
  const toks = text.trim().split(/\s+/).filter(Boolean);
  if (!toks.length || !c.words.length) return [];
  if (toks.length === c.words.length) return c.words.map((w, k) => (w.word === toks[k] ? w : { start: w.start, end: w.end, word: toks[k] }));
  const a = c.words[0].start, b = c.words[c.words.length - 1].end, total = toks.reduce((n, t) => n + t.length, 0);
  let at = a;
  return toks.map((t) => { const d = ((b - a) * t.length) / total; const w = { start: Math.round(at * 1000) / 1000, end: Math.round((at + d) * 1000) / 1000, word: t }; at += d; return w; });
}

/** Single words the user changed (same word count), offered as "always fix this". */
function wordFixes(before: string, after: string): { from: string; to: string }[] {
  const strip = (w: string) => w.replace(/^["'“‘(]+|[।,.!?;:"'”’)॥]+$/g, "");
  const a = before.trim().split(/\s+/), b = after.trim().split(/\s+/);
  if (a.length !== b.length) return [];
  const out = a.map((w, k) => ({ from: strip(w), to: strip(b[k]) })).filter((x) => x.from && x.to && x.from !== x.to);
  return out.length <= 3 ? out : [];
}

export function CaptionEditor({ track, asset, onChanged }: { track: CaptionTrack; asset: Asset; onChanged: () => void }) {
  const { notify } = useApp();
  const [cues, setCues] = useState<Cue[]>(track.cues ?? []);
  const [style, setStyle] = useState<CaptionStyle>(track.style);
  const [past, setPast] = useState<Cue[][]>([]);
  const [future, setFuture] = useState<Cue[][]>([]);
  const [dirty, setDirty] = useState(0);
  const [saved, setSaved] = useState<"saved" | "saving" | "error">("saved");
  const lastKey = useRef<{ key: string; at: number } | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState({ x: 0, y: 0, w: 0, h: 0 });
  const list = useRef<HTMLDivElement>(null);
  const [shiftMs, setShiftMs] = useState("0");
  const [find, setFind] = useState("");
  const [repl, setRepl] = useState("");
  const [exact, setExact] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const { data: fontData } = useEngineData(Engine.fonts);
  const [spell, setSpell] = useState<SpellingChange[] | null>(null);
  const [fixList, setFixList] = useState<Record<string, string> | null>(null);
  const [safe, setSafe] = useState(false);
  const { data: wave } = useEngineData(() => (asset.has_waveform ? Engine.waveform(asset.id) : Promise.resolve(null)), [asset.id]);
  const fps = asset.fps || 30;

  /* ---- history ---- */
  const commit = useCallback((next: Cue[], key?: string) => {
    const now = Date.now();
    const coalesce = key && lastKey.current?.key === key && now - lastKey.current.at < 1500;
    lastKey.current = key ? { key, at: now } : null;
    if (!coalesce) { setPast((p) => [...p.slice(-99), cues]); setFuture([]); }
    setCues(next); setDirty((d) => d + 1);
  }, [cues]);
  const undo = () => { if (!past.length) return; setFuture((f) => [cues, ...f]); setCues(past[past.length - 1]); setPast((p) => p.slice(0, -1)); lastKey.current = null; setDirty((d) => d + 1); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, cues]); setCues(future[0]); setFuture((f) => f.slice(1)); lastKey.current = null; setDirty((d) => d + 1); };
  const editStyle = (patch: Partial<CaptionStyle>) => { setStyle((s) => ({ ...s, ...patch })); setDirty((d) => d + 1); };
  // a caption template chosen in Templates is applied to this track once
  useEffect(() => {
    const t = readPendingTemplate<Partial<CaptionStyle>>("captions");
    if (!t) return;
    const { font_id, ...rest } = t.data;
    editStyle(font_id ? { ...rest, font_id } : rest);
    notify(`Template “${t.name}” applied to these captions`, "success");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- autosave ---- */
  useEffect(() => {
    if (!dirty) return;
    setSaved("saving");
    const t = setTimeout(async () => {
      try {
        const sent = dirty;
        const r = await Engine.saveCaptions(track.id, { cues, style });
        if (sent === dirty) { setStyle(r.style); }
        setSaved("saved"); onChanged();
      } catch (e) { setSaved("error"); notify(`Captions not saved: ${e instanceof Error ? e.message : e}`, "error"); }
    }, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  /* ---- player geometry (caption overlay sits exactly on the picture) ---- */
  useEffect(() => {
    const v = video.current, b = box.current;
    if (!v || !b) return;
    const measure = () => {
      const vw = v.videoWidth || asset.width || 16, vh = v.videoHeight || asset.height || 9;
      const ew = v.clientWidth, eh = v.clientHeight, k = Math.min(ew / vw, eh / vh);
      setRect({ x: v.offsetLeft + (ew - vw * k) / 2, y: v.offsetTop + (eh - vh * k) / 2, w: vw * k, h: vh * k });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(v); v.addEventListener("loadedmetadata", measure); measure();
    return () => { ro.disconnect(); v.removeEventListener("loadedmetadata", measure); };
  }, [asset.width, asset.height]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => { if (video.current) setTime(video.current.currentTime); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const activeIdx = useMemo(() => cues.findIndex((c) => c.start <= time && time < c.end), [cues, time]);
  const overlay = useCueImage(activeIdx >= 0 ? cues[activeIdx] : null, style, rect.w, rect.h, time);

  useEffect(() => {
    if (!playing || activeIdx < 0 || !list.current) return;
    const el = list.current.querySelector<HTMLElement>(`[data-i="${activeIdx}"]`);
    if (el && document.activeElement?.closest("[data-i]") === null) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeIdx, playing]);

  const seek = (t: number, play = false) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, t); setTime(v.currentTime);
    if (play) v.play();
  };

  /* ---- keyboard: Space play/pause, Ctrl+Z / Ctrl+Y outside text fields ---- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.("input,textarea,select");
      if (typing) return;
      if (e.code === "Space") { e.preventDefault(); const v = video.current; if (v) { if (v.paused) v.play(); else v.pause(); } }
      else if (e.key === "," || e.key === ".") { e.preventDefault(); seek(time + (e.key === "," ? -1 : 1) / fps); }
      else if (e.ctrlKey && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
      else if (e.ctrlKey && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* ---- cue operations ---- */
  const setCue = (i: number, patch: Partial<Cue>, key?: string) => commit(cues.map((c, j) => (j === i ? { ...c, ...patch } : c)), key);
  const setTime_ = (i: number, field: "start" | "end", raw: string) => {
    const v = parseTc(raw);
    const c = cues[i];
    if (v === null) { notify("Time format: mm:ss.mmm (for example 01:02.500)", "error"); return; }
    const next = { ...c, [field]: Math.round(v * 1000) / 1000 };
    if (next.end <= next.start) { notify("End time must be after start time", "error"); return; }
    commit(cues.map((x, j) => (j === i ? next : x)).sort((a, b) => a.start - b.start));
  };
  const split = (i: number, caret: number) => {
    const c = cues[i];
    const text = c.text;
    let pos = caret > 0 && caret < text.length ? caret : text.lastIndexOf(" ", Math.floor(text.length / 2));
    if (pos <= 0) pos = Math.floor(text.length / 2);
    const a = text.slice(0, pos).trim(), b = text.slice(pos).trim();
    if (!a || !b) { notify("Put the cursor where the line should be split", "info"); return; }
    let at: number;
    const aw = a.split(/\s+/).length;
    if (c.words.length > aw) at = (c.words[aw - 1].end + c.words[aw].start) / 2;
    else at = c.start + (c.end - c.start) * (a.length / (a.length + b.length));
    at = Math.round(at * 1000) / 1000;
    commit([...cues.slice(0, i), { ...c, end: at, text: a, words: c.words.slice(0, aw) },
      { id: newId(), start: at, end: c.end, text: b, words: c.words.slice(aw) }, ...cues.slice(i + 1)]);
  };
  const merge = (i: number) => {
    if (i >= cues.length - 1) return;
    const a = cues[i], b = cues[i + 1];
    commit([...cues.slice(0, i), { ...a, end: b.end, text: `${a.text} ${b.text}`, words: [...a.words, ...b.words] }, ...cues.slice(i + 2)]);
  };
  const remove = (i: number) => commit(cues.filter((_, j) => j !== i));
  const addAt = (t: number) => {
    const next = cues.find((c) => c.start > t);
    const end = Math.min(t + 2, next ? next.start : t + 2, asset.duration ?? t + 2);
    if (end - t < 0.2) { notify("No room for a new line here — move the playhead to a gap", "info"); return; }
    commit([...cues, { id: newId(), start: Math.round(t * 1000) / 1000, end: Math.round(end * 1000) / 1000, text: "নতুন লাইন", words: [] }].sort((a, b) => a.start - b.start));
  };
  const shiftAll = () => {
    const d = parseFloat(shiftMs) / 1000;
    if (!d) return;
    commit(cues.map((c) => ({ ...c, start: Math.max(0, c.start + d), end: Math.max(0.1, c.end + d), words: c.words.map((w) => ({ ...w, start: w.start + d, end: w.end + d })) })).filter((c) => c.end > c.start));
    notify(`All lines moved ${d > 0 ? "later" : "earlier"} by ${Math.abs(d)} s`, "success");
  };
  const replaceAll = () => {
    if (!find) return;
    let n = 0;
    const next = cues.map((c) => { const parts = c.text.split(find); n += parts.length - 1; return parts.length > 1 ? { ...c, text: parts.join(repl) } : c; });
    if (n) commit(next);
    notify(n ? `Replaced ${n} time(s)` : "Not found", n ? "success" : "info");
  };

  /* ---- spelling ---- */
  const checkSpelling = async () => {
    try {
      if (dirty && saved !== "saved") await Engine.saveCaptions(track.id, { cues, style });
      setSpell((await Engine.fixSpelling(track.id, false)).changes);
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const applySpelling = async () => {
    try {
      const r = await Engine.fixSpelling(track.id, true);
      const t = await Engine.captionTrack(track.id);
      commit(t.cues ?? []);
      setSpell(null);
      notify(`${r.count} word(s) fixed — Ctrl+Z undoes it`, "success");
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const remember = async (from: string, to: string) => {
    try { setFixList((await Engine.addSpellingFix(from, to)).fixes); notify(`From now on “${from}” is written “${to}” in new captions`, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const doubtful = cues.reduce((n, c) => n + c.words.filter(isDoubt).length, 0);
  const nextDoubt = () => {
    const from = activeIdx >= 0 ? activeIdx + 1 : cues.findIndex((c) => c.start > time);
    const order = [...cues.keys()].slice(Math.max(0, from)).concat([...cues.keys()].slice(0, Math.max(0, from)));
    const i = order.find((k) => cues[k].words.some(isDoubt));
    if (i === undefined) return;
    seek(cues[i].start + 0.001);
    list.current?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  /* ---- export ---- */
  const [burnJob, setBurnJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; encoder: string; realtime_x: number }; setExported(r.output); notify(`Video with captions ready (${r.encoder}, ${r.realtime_x}x realtime)`, "success"); }
    else if (j.status === "failed") notify(`Burn failed: ${j.error}`, "error");
  });
  const saveFile = async (fmt: "srt" | "vtt") => {
    try { const r = await Engine.exportCaptionsFile(track.id, fmt); setExported(r.path); notify(`${fmt.toUpperCase()} saved`, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };

  const src = asset.playable ? asset.urls.original : asset.urls.proxy;
  const fonts = (fontData?.fonts ?? []).filter((f) => f.valid && !f.duplicate_of);
  const bangla = fonts.filter((f) => f.bengali_shaping && f.bengali_coverage >= 0.9);
  const other = fonts.filter((f) => !bangla.includes(f));
  const missing = overlay?.pos.notdef ?? 0;

  const burning = isActive(burnJob);
  return (
    <div className="space-y-3">
      {/* ---- toolbar ---- */}
      <div className="glass px-3 py-2 flex flex-wrap items-center gap-2">
        <span className="font-semibold truncate max-w-[260px]" title={track.name}>{track.name}</span>
        <span className={`text-xs ${saved === "error" ? "text-red-400" : "text-faint"}`}>{saved === "saving" ? "Saving…" : saved === "error" ? "Not saved" : "Saved"}</span>
        <Sep />
        <IconBtn title="Undo (Ctrl+Z)" disabled={!past.length} onClick={undo}><Undo2 size={16} /></IconBtn>
        <IconBtn title="Redo (Ctrl+Y)" disabled={!future.length} onClick={redo}><Redo2 size={16} /></IconBtn>
        <Sep />
        <GhostButton onClick={checkSpelling}><SpellCheck size={15} /> Fix spelling</GhostButton>
        <GhostButton onClick={async () => { try { setFixList((await Engine.spellingFixes()).fixes); } catch (e) { notify(String(e), "error"); } }}><BookCheck size={15} /> My word fixes</GhostButton>
        {doubtful > 0 && <button onClick={nextDoubt} className="px-3 h-9 rounded-full bg-amber-500/15 text-amber-300 text-xs" title="Words the speech recognition was not sure of — listen and check them">
          Check {doubtful} doubtful →</button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <GhostButton onClick={async () => { try { setExact(await captionPreview(track.id, time, style, 1280)); } catch (e) { notify(String(e), "error"); } }}><Eye size={15} /> Exact frame</GhostButton>
          <GhostButton onClick={() => saveFile("srt")}><Download size={15} /> SRT</GhostButton>
          <GhostButton onClick={() => saveFile("vtt")}><Download size={15} /> VTT</GhostButton>
          <PrimaryButton disabled={burning || !cues.length || asset.kind !== "video" || saved !== "saved"}
            onClick={async () => { try { setExported(null); setBurnJob(await Engine.burnCaptions(track.id)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }}>
            <Flame size={15} /> Burn into video
          </PrimaryButton>
          {burning && <GhostButton onClick={() => burnJob && Engine.cancelJob(burnJob.id)}>Cancel</GhostButton>}
        </div>
        {burnJob && burning && <div className="w-full"><JobBar j={burnJob} /></div>}
        {exported && (
          <div className="w-full rounded-xl bg-chip px-3 py-1.5 text-sm flex items-center gap-3">
            <span className="flex-1 break-all text-xs">Saved: {exported}</span>
            {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(exported)}><FolderOpen size={15} /> Show</GhostButton>}
          </div>
        )}
      </div>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px] min-[1800px]:grid-cols-[minmax(320px,0.95fr)_minmax(0,1.85fr)_minmax(300px,0.95fr)]">
        {/* ---- preview + timeline ---- */}
        <section className="glass p-4 min-w-0 xl:order-1 min-[1800px]:order-2">
          {src ? (
            <div ref={box} className="relative rounded-xl overflow-hidden bg-black">
              <video ref={video} src={mediaUrl(src)} className="w-full max-h-[52vh] block mx-auto" playsInline
                onPlay={() => setPlaying(true)} onPause={() => { setPlaying(false); if (video.current) setTime(video.current.currentTime); }}
                onSeeked={(e) => setTime(e.currentTarget.currentTime)} onTimeUpdate={(e) => { if (!playing) setTime(e.currentTarget.currentTime); }}
                onClick={() => { const v = video.current; if (v) { if (v.paused) v.play(); else v.pause(); } }} />
              {safe && rect.w > 0 && (
                <div className="absolute pointer-events-none border border-dashed border-cyan-300/50"
                  style={{ left: rect.x + rect.w * 0.05, top: rect.y + rect.h * 0.05, width: rect.w * 0.9, height: rect.h * 0.9 }}>
                  <div className="absolute border border-dashed border-amber-300/40" style={{ left: "5.5%", top: "5.5%", right: "5.5%", bottom: "5.5%" }} />
                </div>
              )}
              {overlay && <img src={overlay.url} alt="" draggable={false} className="absolute pointer-events-none select-none"
                style={{ left: rect.x + overlay.pos.x, top: rect.y + overlay.pos.y, width: overlay.pos.w, height: overlay.pos.h }} />}
            </div>
          ) : (
            <div className="rounded-xl bg-black/40 aspect-video grid place-items-center text-sm text-muted p-6 text-center">
              This video can't be played directly. Open it in Assets and press “Create preview copy”, then come back.
            </div>
          )}
          <div className="flex items-center gap-2 mt-3">
            <IconBtn title="Back one frame (,)" onClick={() => seek(time - 1 / fps)}><SkipBack size={15} /></IconBtn>
            <button className="w-10 h-10 rounded-full grad-accent grid place-items-center text-white" onClick={() => { const v = video.current; if (v) { if (v.paused) v.play(); else v.pause(); } }} title="Play / pause (Space)">
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <IconBtn title="Forward one frame (.)" onClick={() => seek(time + 1 / fps)}><SkipForward size={15} /></IconBtn>
            <IconBtn title="Stop" onClick={() => { video.current?.pause(); seek(0); }}><Square size={13} /></IconBtn>
            <span className="text-xs tabular-nums text-muted ml-1">{tc(time)} / {tc(asset.duration ?? 0)}</span>
            <div className="ml-auto flex items-center gap-1">
              <button onClick={() => setSafe((v) => !v)} title="Show the title-safe and action-safe areas"
                className={`px-2.5 h-8 rounded-full text-xs ${safe ? "bg-cyan-500/20 text-cyan-200" : "bg-chip text-muted"}`}>Safe area</button>
              <span className="text-[11px] text-faint px-1">{asset.width && asset.height ? `${asset.width}×${asset.height}` : ""}</span>
              <IconBtn title="Full screen" onClick={() => box.current?.requestFullscreen?.()}><Maximize size={14} /></IconBtn>
            </div>
          </div>
          {missing > 0 && <p className="text-xs text-amber-400 mt-2">⚠ {missing} letter(s) are missing in this font — choose another font.</p>}
          <CaptionTimeline cues={cues} duration={asset.duration ?? 1} time={time} active={activeIdx} wave={wave} isDoubt={isDoubt}
            onSeek={seek} onSelect={(i) => { seek(cues[i].start + 0.001); list.current?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }}
            onRetime={(i, a, b) => commit(cues.map((c, j) => (j === i ? { ...c, start: a, end: b, words: shiftWords(c, a, b) } : c)))} />
        </section>

        {/* ---- style inspector ---- */}
        <div className="min-w-0 xl:order-2 min-[1800px]:order-3">
          <StylePanel style={style} onChange={editStyle} bangla={bangla} other={other} onSave={async (name) => {
            try { await Engine.saveTemplate(name, "captions", style); notify("Saved to Templates", "success"); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
          }} />
        </div>

        {/* ---- subtitle lines ---- */}
        <section className="glass p-4 min-w-0 xl:order-3 xl:col-span-2 min-[1800px]:col-span-1 min-[1800px]:order-1">
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-semibold">Lines <span className="text-faint font-normal text-sm">({cues.length})</span></h2>
            <IconBtn title="Add a line at the playhead" onClick={() => addAt(time)}><Plus size={16} /></IconBtn>
          </div>
          <div className="flex flex-wrap gap-2 mb-3 text-sm">
            <div className="flex items-center gap-1.5 bg-chip rounded-full pl-3 pr-1 h-9 flex-1 min-w-[220px]">
              <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find" className="w-0 flex-1 bg-transparent outline-none" />
              <span className="text-faint">→</span>
              <input value={repl} onChange={(e) => setRepl(e.target.value)} placeholder="Replace" className="w-0 flex-1 bg-transparent outline-none" />
              <button className="px-2 h-7 rounded-full bg-black/30 text-xs" onClick={replaceAll}>All</button>
            </div>
            <div className="flex items-center gap-1.5 bg-chip rounded-full pl-3 pr-1 h-9">
              <span className="text-muted text-xs">Shift</span>
              <input value={shiftMs} onChange={(e) => setShiftMs(e.target.value.replace(/[^\d-]/g, ""))} className="w-14 bg-transparent outline-none text-right tabular-nums" />
              <span className="text-xs text-faint">ms</span>
              <button className="px-2 h-7 rounded-full bg-black/30 text-xs" onClick={shiftAll}>Apply</button>
            </div>
          </div>
          <div ref={list} className="space-y-2 max-h-[calc(100vh-260px)] overflow-y-auto scroll-thin pr-1">
            {cues.length === 0 && <p className="text-sm text-muted">No lines yet. Move the playhead and press + to add one.</p>}
            {cues.map((c, i) => (
              <CueRow key={c.id} c={c} i={i} active={i === activeIdx} last={i === cues.length - 1}
                onPlay={() => seek(c.start + 0.001, true)} onText={(t) => setCue(i, { text: t, words: retime(c, t) }, `text:${c.id}`)} onRemember={remember}
                onTime={(f, v) => setTime_(i, f, v)} onSetFromPlayhead={(f) => setTime_(i, f, String(time))}
                onSplit={(caret) => split(i, caret)} onMerge={() => merge(i)} onRemove={() => remove(i)} />
            ))}
          </div>
        </section>
      </div>

      <Dialog open={!!spell} onClose={() => setSpell(null)} title="Fix Bangla spelling">
        {spell && (spell.length === 0 ? <p className="text-sm text-muted">Nothing to fix — no known misspellings found. Words the speech recognition was unsure of are still worth a listen (orange).</p> : (
          <>
            <p className="text-sm text-muted mb-3">{spell.reduce((n, s) => n + s.changes.length, 0)} word(s) in {spell.length} line(s). Check them, then apply. You can undo with Ctrl+Z.</p>
            <div className="max-h-[50vh] overflow-y-auto scroll-thin space-y-2 pr-1">
              {spell.map((s) => (
                <div key={s.id} className="rounded-lg bg-chip px-3 py-2 text-sm" lang="bn">
                  <div className="text-[11px] text-faint">{tc(s.start)}</div>
                  <div className="flex flex-wrap gap-1.5 mt-1">{s.changes.map((x, k) => <span key={k}><s className="text-red-300/80">{x.from}</s> → <b className="text-emerald-300">{x.to}</b></span>)}</div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 mt-4"><GhostButton onClick={() => setSpell(null)}>Cancel</GhostButton><PrimaryButton onClick={applySpelling}>Apply all</PrimaryButton></div>
          </>
        ))}
      </Dialog>

      <Dialog open={!!fixList} onClose={() => setFixList(null)} title="My word fixes">
        {fixList && <FixList fixes={fixList} onChange={setFixList} />}
      </Dialog>

      <Dialog open={!!exact} onClose={() => { if (exact) URL.revokeObjectURL(exact); setExact(null); }} title={`Exact export frame at ${tc(time)}`}>
        {exact && <img src={exact} alt="" className="w-full rounded-lg" />}
        <p className="text-xs text-faint mt-2">Drawn by SX Engine exactly as the burned video will look.</p>
      </Dialog>
    </div>
  );
}

function Sep() { return <span className="h-6 w-px bg-white/10 mx-0.5" />; }

/** Words moved / stretched with their line when it is dragged on the timeline. */
function shiftWords(c: Cue, a: number, b: number): CueWord[] {
  const k = (b - a) / Math.max(0.001, c.end - c.start);
  return c.words.map((w) => ({ ...w, start: Math.round((a + (w.start - c.start) * k) * 1000) / 1000, end: Math.round((a + (w.end - c.start) * k) * 1000) / 1000 }));
}

function IconBtn({ children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...p} className="w-9 h-9 rounded-full bg-chip grid place-items-center hover:brightness-125 disabled:opacity-40">{children}</button>;
}

function TimeInput({ value, onCommit, title }: { value: number; onCommit: (v: string) => void; title: string }) {
  const [v, setV] = useState(tc(value));
  useEffect(() => setV(tc(value)), [value]);
  return <input value={v} title={title} onChange={(e) => setV(e.target.value)}
    onBlur={() => { if (v !== tc(value)) onCommit(v); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setV(tc(value)); }}
    className="w-[92px] bg-black/30 rounded px-1.5 py-0.5 text-xs tabular-nums outline-none focus:ring-1 ring-violet-400" />;
}

function FixList({ fixes, onChange }: { fixes: Record<string, string>; onChange: (f: Record<string, string>) => void }) {
  const { notify } = useApp();
  const [w, setW] = useState(""), [r, setR] = useState("");
  const add = async () => {
    try { onChange((await Engine.addSpellingFix(w, r)).fixes); setW(""); setR(""); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const rows = Object.entries(fixes);
  return (
    <div className="text-sm" lang="bn">
      <p className="text-muted mb-3">These words are corrected automatically in every new caption, on top of SX Studio's built-in Bangla spelling list. Correct a word in a line and press “Always” to add it here.</p>
      <div className="flex gap-2 mb-3">
        <input value={w} onChange={(e) => setW(e.target.value)} placeholder="Wrong word" className="flex-1 bg-chip rounded-lg px-3 h-9 outline-none" />
        <span className="self-center text-faint">→</span>
        <input value={r} onChange={(e) => setR(e.target.value)} placeholder="Right spelling" className="flex-1 bg-chip rounded-lg px-3 h-9 outline-none" />
        <PrimaryButton disabled={!w.trim() || !r.trim()} onClick={add}>Add</PrimaryButton>
      </div>
      <div className="max-h-[45vh] overflow-y-auto scroll-thin space-y-1">
        {rows.length === 0 && <p className="text-faint">No fixes of your own yet.</p>}
        {rows.map(([a, b]) => (
          <div key={a} className="flex items-center gap-2 bg-chip rounded-lg px-3 py-1.5">
            <s className="text-red-300/80">{a}</s><span className="text-faint">→</span><b className="text-emerald-300 flex-1">{b}</b>
            <button title="Remove" className="text-red-300" onClick={async () => onChange((await Engine.removeSpellingFix(a)).fixes)}><Trash2 size={13} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}

function CueRow({ c, i, active, last, onPlay, onText, onTime, onSetFromPlayhead, onSplit, onMerge, onRemove, onRemember }: {
  c: Cue; i: number; active: boolean; last: boolean; onPlay: () => void; onText: (t: string) => void; onRemember: (from: string, to: string) => void;
  onTime: (f: "start" | "end", v: string) => void; onSetFromPlayhead: (f: "start" | "end") => void;
  onSplit: (caret: number) => void; onMerge: () => void; onRemove: () => void;
}) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const before = useRef<string | null>(null);  // the line's text before this round of typing
  const [offer, setOffer] = useState<{ from: string; to: string }[]>([]);
  const doubt = c.words.filter(isDoubt).map((w) => w.word);
  return (
    <div data-i={i} className={`rounded-xl border px-3 py-2 transition ${active ? "border-fuchsia-400 bg-fuchsia-500/10" : "border-line bg-chip"}`}>
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-[11px] text-faint w-6">{i + 1}</span>
        <button onClick={onPlay} title="Play this line" className="w-6 h-6 rounded-full bg-black/30 grid place-items-center"><Play size={11} /></button>
        <TimeInput value={c.start} onCommit={(v) => onTime("start", v)} title="Start (mm:ss.mmm)" />
        <button title="Set start to the playhead" onClick={() => onSetFromPlayhead("start")} className="text-faint hover:text-fg"><ArrowDownToLine size={13} /></button>
        <span className="text-faint text-xs">→</span>
        <TimeInput value={c.end} onCommit={(v) => onTime("end", v)} title="End (mm:ss.mmm)" />
        <button title="Set end to the playhead" onClick={() => onSetFromPlayhead("end")} className="text-faint hover:text-fg"><ArrowDownToLine size={13} /></button>
        <span className="text-[11px] text-faint ml-1">{(c.end - c.start).toFixed(1)}s</span>
        <div className="ml-auto flex gap-1">
          <button title="Split at the text cursor" onClick={() => onSplit(ta.current?.selectionStart ?? 0)} className="w-7 h-7 rounded-full hover:bg-black/30 grid place-items-center"><Scissors size={13} /></button>
          {!last && <button title="Merge with the next line" onClick={onMerge} className="w-7 h-7 rounded-full hover:bg-black/30 grid place-items-center"><Combine size={13} /></button>}
          <button title="Delete this line" onClick={onRemove} className="w-7 h-7 rounded-full hover:bg-black/30 grid place-items-center text-red-300"><Trash2 size={13} /></button>
        </div>
      </div>
      <textarea ref={ta} value={c.text} onChange={(e) => { if (before.current === null) before.current = c.text; onText(e.target.value); }} rows={Math.min(3, Math.max(1, Math.ceil(c.text.length / 48)))}
        onBlur={() => { if (before.current !== null) setOffer(wordFixes(before.current, c.text)); before.current = null; }}
        className="mt-1.5 w-full bg-transparent outline-none resize-none text-[15px] leading-relaxed" lang="bn" />
      {doubt.length > 0 && <div className="text-[11px] text-amber-300/90" lang="bn">Not sure: {doubt.join(", ")}</div>}
      {offer.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]" lang="bn">
          {offer.map((x) => (
            <button key={x.from} className="px-2 h-6 rounded-full bg-emerald-500/15 text-emerald-300" title="Fix this word the same way in all new captions"
              onClick={() => { onRemember(x.from, x.to); setOffer((o) => o.filter((y) => y !== x)); }}>Always “{x.from}” → “{x.to}”</button>
          ))}
          <button className="text-faint" onClick={() => setOffer([])}>✕</button>
        </div>
      )}
    </div>
  );
}

const COLOR_SETS: { name: string; c: Partial<CaptionStyle> }[] = [
  { name: "Yellow & white", c: { color: "#FFFFFF", highlight_color: "#FFD400", stroke_color: "#000000" } },
  { name: "Cyan & white", c: { color: "#FFFFFF", highlight_color: "#22D3EE", stroke_color: "#001018" } },
  { name: "Orange & white", c: { color: "#FFFFFF", highlight_color: "#FB923C", stroke_color: "#1A0A00" } },
  { name: "Purple & white", c: { color: "#FFFFFF", highlight_color: "#A855F7", stroke_color: "#12002A" } },
  { name: "Red highlight", c: { color: "#FFFFFF", highlight_color: "#EF4444", stroke_color: "#000000" } },
  { name: "Cinematic", c: { color: "#F5F1E8", highlight_color: "#E8C27A", stroke_color: "#000000", stroke_width: 0, shadow_opacity: 0.85, shadow_blur: 10 } },
  { name: "Documentary", c: { color: "#FFFFFF", highlight_color: "#FFFFFF", stroke_color: "#000000", stroke_width: 0, background_color: "#000000", background_opacity: 0.55 } },
];
const TABS = ["Presets", "Text", "Color", "Effects", "Animation", "Position"] as const;

function StylePanel({ style, onChange, bangla, other, onSave }: { style: CaptionStyle; onChange: (p: Partial<CaptionStyle>) => void; bangla: { id: string; family: string; style: string; source: string }[]; other: { id: string; family: string; style: string }[]; onSave: (name: string) => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Presets");
  const [tplName, setTplName] = useState("");
  const [fontQ, setFontQ] = useState("");
  const slider = (label: string, key: keyof CaptionStyle, min: number, max: number, step: number, fmt: (v: number) => string = (v) => String(v)) => (
    <label className="flex items-center gap-2 text-sm">
      <span className="w-24 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={Number(style[key] ?? 0)} onChange={(e) => onChange({ [key]: +e.target.value } as Partial<CaptionStyle>)} className="flex-1 min-w-0 accent-violet-500" />
      <span className="w-14 shrink-0 text-right tabular-nums whitespace-nowrap text-xs">{fmt(Number(style[key] ?? 0))}</span>
    </label>
  );
  const color = (label: string, key: "color" | "stroke_color" | "background_color" | "shadow_color" | "highlight_color") => (
    <label className="flex items-center justify-between gap-2 text-sm bg-chip rounded-xl px-3 py-1.5">
      <span className="text-muted">{label}</span>
      <span className="flex items-center gap-2">
        <input value={(style[key] as string | null) ?? ""} onChange={(e) => /^#[0-9a-fA-F]{6}$/.test(e.target.value) && onChange({ [key]: e.target.value.toUpperCase() })}
          className="w-[74px] bg-black/30 rounded px-1.5 py-0.5 text-xs uppercase tabular-nums outline-none" placeholder="#RRGGBB" key={String(style[key])} defaultValue={(style[key] as string | null) ?? ""} />
        <input type="color" value={(style[key] as string | null) ?? "#000000"} onChange={(e) => onChange({ [key]: e.target.value.toUpperCase() })} className="w-8 h-8 rounded bg-transparent cursor-pointer" />
      </span>
    </label>
  );
  const fonts = bangla.filter((f) => `${f.family} ${f.style}`.toLowerCase().includes(fontQ.toLowerCase()));
  const anim = style.animation ?? "none";
  return (
    <section className="glass p-4">
      <h2 className="font-semibold mb-2">Style</h2>
      <div className="flex flex-wrap gap-1 mb-4 bg-black/20 rounded-xl p-1">
        {TABS.map((t) => <button key={t} onClick={() => setTab(t)} className={`flex-1 min-w-[64px] px-2 h-8 rounded-lg text-xs ${tab === t ? "grad-accent text-white" : "text-muted hover:text-fg"}`}>{t}</button>)}
      </div>

      {tab === "Presets" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {PRESETS.map((p) => (
              <button key={p.name} onClick={() => onChange(p.style)} className="rounded-xl bg-black/40 h-16 grid place-items-center hover:ring-1 ring-violet-400 transition" title={`Apply “${p.name}”`}>
                <span className="text-[15px] font-bold" lang="bn" style={{ color: p.style.color, WebkitTextStroke: p.style.stroke_width ? `${Math.min(2, p.style.stroke_width / 4)}px ${p.style.stroke_color}` : undefined, background: p.style.background_color ? `${p.style.background_color}a6` : undefined, padding: "0 6px", borderRadius: 4 }}>
                  আজকে <span style={{ color: p.style.animation && p.style.animation !== "none" ? p.style.highlight_color : undefined }}>আমরা</span>
                </span>
                <span className="text-[10px] text-faint -mt-2">{p.name}</span>
              </button>
            ))}
          </div>
          <p className="text-xs text-faint">More looks — and your saved ones — are in Templates.</p>
          <div className="flex gap-2">
            <input value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="Name this look" className="flex-1 min-w-0 bg-chip border border-line rounded-full px-3 py-1.5 text-sm outline-none" />
            <button disabled={!tplName.trim()} onClick={() => { onSave(tplName); setTplName(""); }} className="px-3 py-1.5 rounded-full text-sm bg-chip hover:brightness-125 disabled:opacity-40">Save as template</button>
          </div>
        </div>
      )}

      {tab === "Text" && (
        <div className="space-y-2.5">
          <input value={fontQ} onChange={(e) => setFontQ(e.target.value)} placeholder="Search fonts" className="w-full bg-chip border border-line rounded-full px-3 py-1.5 text-sm outline-none" />
          <div className="max-h-56 overflow-y-auto scroll-thin space-y-1 pr-1">
            {fonts.map((f) => (
              <button key={f.id} onClick={() => onChange({ font_id: f.id })}
                className={`w-full text-left rounded-lg px-3 py-1.5 text-sm flex items-center gap-2 ${style.font_id === f.id ? "bg-violet-500/25 ring-1 ring-violet-400" : "bg-chip hover:brightness-125"}`}>
                <span className="flex-1 truncate">{f.family} <span className="text-faint">{f.style}</span></span>
                {f.source === "user" && <span className="text-[10px] px-1.5 rounded bg-fuchsia-500/20 text-fuchsia-200">yours</span>}
              </button>
            ))}
            {other.length > 0 && !fontQ && (
              <details className="text-xs text-faint"><summary className="cursor-pointer py-1">Other fonts ({other.length}, no Bangla)</summary>
                {other.map((f) => <button key={f.id} onClick={() => onChange({ font_id: f.id })} className="block w-full text-left px-3 py-1 hover:text-fg">{f.family} {f.style}</button>)}
              </details>
            )}
          </div>
          {slider("Size", "size", 24, 160, 1, (v) => `${v}px`)}
          {slider("Letter space", "letter_spacing", -4, 20, 0.5, (v) => `${v}px`)}
          {slider("Line height", "line_spacing", 0.9, 2, 0.05, (v) => `${v.toFixed(2)}×`)}
          {slider("Max width", "max_width", 0.4, 1, 0.01, (v) => `${Math.round(v * 100)}%`)}
          <p className="text-xs text-faint">Sizes are for a 1080p video and scale automatically for 4K, 720p and vertical videos.</p>
        </div>
      )}

      {tab === "Color" && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5 mb-2">
            {COLOR_SETS.map((c) => (
              <button key={c.name} onClick={() => onChange(c.c)} title={c.name} className="flex items-center gap-1.5 px-2.5 h-8 rounded-full bg-chip text-xs hover:brightness-125">
                <i className="w-3 h-3 rounded-full" style={{ background: c.c.color }} /><i className="w-3 h-3 rounded-full -ml-2.5 ring-1 ring-black/40" style={{ background: c.c.highlight_color }} />{c.name}
              </button>
            ))}
          </div>
          {color("Text", "color")}
          {color("Spoken word", "highlight_color")}
          {color("Outline", "stroke_color")}
          {color("Shadow", "shadow_color")}
          {style.background_color && color("Box", "background_color")}
          <p className="text-xs text-faint">“Spoken word” is used by the highlight and pop animations.</p>
        </div>
      )}

      {tab === "Effects" && (
        <div className="space-y-2.5">
          <div className="text-xs uppercase tracking-wide text-faint">Outline</div>
          {slider("Width", "stroke_width", 0, 16, 0.5, (v) => `${v}px`)}
          <div className="text-xs uppercase tracking-wide text-faint pt-1">Shadow / glow</div>
          {slider("Strength", "shadow_opacity", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`)}
          {slider("Softness", "shadow_blur", 0, 40, 1, (v) => `${v}px`)}
          {slider("Offset X", "shadow_dx", -20, 20, 1, (v) => `${v}px`)}
          {slider("Offset Y", "shadow_dy", -20, 20, 1, (v) => `${v}px`)}
          <div className="flex gap-1.5">
            <button className="px-2.5 h-7 rounded-full bg-chip text-xs" onClick={() => onChange({ shadow_opacity: 0.6, shadow_blur: 8, shadow_dx: 0, shadow_dy: 4, shadow_color: "#000000" })}>Drop shadow</button>
            <button className="px-2.5 h-7 rounded-full bg-chip text-xs" onClick={() => onChange({ shadow_opacity: 0.9, shadow_blur: 22, shadow_dx: 0, shadow_dy: 0, shadow_color: style.highlight_color ?? "#A855F7" })}>Outer glow</button>
          </div>
          <div className="text-xs uppercase tracking-wide text-faint pt-1 flex items-center gap-2">Background box
            <input type="checkbox" checked={!!style.background_color} onChange={(e) => onChange({ background_color: e.target.checked ? "#000000" : null })} className="accent-violet-500" />
          </div>
          {style.background_color && <>
            {slider("Opacity", "background_opacity", 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`)}
            {slider("Rounding", "background_radius", 0, 48, 1, (v) => `${v}px`)}
            {slider("Padding", "background_padding", 0, 48, 1, (v) => `${v}px`)}
          </>}
        </div>
      )}

      {tab === "Animation" && (
        <div className="space-y-2">
          {ANIMS.map(([v, l]) => (
            <button key={v} onClick={() => onChange({ animation: v })}
              className={`w-full text-left rounded-xl px-3 py-2 text-sm ${anim === v ? "bg-violet-500/25 ring-1 ring-violet-400" : "bg-chip hover:brightness-125"}`}>{l}</button>
          ))}
          {anim !== "none" && anim !== "fade" && color("Spoken word", "highlight_color")}
          <p className="text-xs text-faint">Word animations follow the speech timing of each word. Play the video to see them.</p>
        </div>
      )}

      {tab === "Position" && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-3 gap-1.5">
            {[["Top", 0.12], ["Middle", 0.5], ["Bottom", 0.85]].map(([l, v]) => (
              <button key={l as string} onClick={() => onChange({ position_y: v as number })}
                className={`h-9 rounded-lg text-sm ${Math.abs((style.position_y ?? 0.85) - (v as number)) < 0.02 ? "grad-accent text-white" : "bg-chip"}`}>{l}</button>
            ))}
          </div>
          {slider("Height", "position_y", 0.05, 0.95, 0.01, (v) => `${Math.round(v * 100)}%`)}
          {slider("Max width", "max_width", 0.4, 1, 0.01, (v) => `${Math.round(v * 100)}%`)}
          <p className="text-xs text-faint">Turn on “Safe area” under the video to keep captions inside what every screen shows.</p>
        </div>
      )}
    </section>
  );
}
