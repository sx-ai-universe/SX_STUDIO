import { ArrowDownToLine, BookCheck, Combine, Download, Eye, FileJson, FileText, Film, Flame, FolderOpen, Layers, Maximize, Pause, Play, Plus, Redo2, Scissors, SkipBack, SkipForward, Sparkles, SpellCheck, Square, Subtitles, Trash2, Undo2 } from "lucide-react";
import { CaptionTimeline } from "./CaptionTimeline";
import { StylePanel, TextPanel } from "./CaptionStylePanels";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog, GhostButton, PrimaryButton } from "../../components/ui";
import { useEngineData } from "../../hooks/useEngineData";
import { isActive, useJob } from "../../hooks/useJob";
import { readPendingTemplate } from "../MotionGraphics";
import { LayersOnPicture, LayersPanel, newLayer } from "./Layers";
import { clearIncoming, readIncoming } from "../../components/GoToCaptionStudio";
import { Engine, captionPreview, mediaUrl, renderCue, type Asset, type CaptionAnimation, type CaptionStyle, type CaptionTrack, type CapLayer, type AiSuggestion, type Cue, type CuePos, type CueWord, type SpellingChange } from "../../services/engine";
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


/* ---------------- live caption overlay (engine-rendered, same as export) ---------------- */
/** Word timings of a cue's (possibly edited) text — same rule as the engine's word_times(). */
export function wordTimes(c: Cue): [number, number][] {
  const words = c.text.split(/\s+/).filter(Boolean);
  if (words.length && c.words?.length === words.length) return c.words.map((w) => [w.start, w.end]);
  const total = words.reduce((s, w) => s + w.length, 0) || 1;
  let t = c.start;
  return words.map((w) => { const d = ((c.end - c.start) * w.length) / total; const r: [number, number] = [t, t + d]; t += d; return r; });
}

export const INTRO_ANIMS = ["typewriter", "slide_up", "blur_in"];
/** Which animation state the cue is in at time t: a cache key and a representative time for the engine. */
export function animState(c: Cue, t: number, anim: string | undefined): { key: string; t: number } | null {
  if (!anim || anim === "none" || anim === "fade") return null;
  if (INTRO_ANIMS.includes(anim)) {   // the entrance: a new picture every frame (then the spoken word, below)
    const dt = t - c.start;
    if (dt < 2.6) return { key: `f${Math.floor(dt * 30)}`, t: c.start + (Math.floor(dt * 30) + 0.5) / 30 };
  }
  const wt = wordTimes(c);
  let k = -1;
  wt.forEach(([s], i) => { if (Math.max(c.start, s) <= t) k = i; });
  const s0 = k < 0 ? c.start : Math.max(c.start, wt[k][0]);
  const s1 = k + 1 < wt.length ? Math.max(c.start, wt[k + 1][0]) : c.end;
  return { key: `w${k}`, t: (s0 + s1) / 2 };
}

/** One Undo / Redo step: the caption lines and the layers together. */
type Snap = { c: Cue[]; l: CapLayer[] };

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
  ["pop", "Pop in + highlight"], ["fade", "Fade in / out"], ["typewriter", "Typewriter"], ["slide_up", "Slide up"], ["blur_in", "Blur in"],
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

export function CaptionEditor({ track, asset, onChanged, quickExport = false }: { track: CaptionTrack; asset: Asset; onChanged: () => void; quickExport?: boolean }) {
  const { notify } = useApp();
  const [cues, setCues] = useState<Cue[]>(track.cues ?? []);
  const [style, setStyle] = useState<CaptionStyle>(track.style);
  const [layers, setLayers] = useState<CapLayer[]>(track.layers ?? []);
  const [selLayer, setSelLayer] = useState<string | null>(null);
  const [past, setPast] = useState<Snap[]>([]);
  const [future, setFuture] = useState<Snap[]>([]);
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
  const { data: allAssets, reload: reloadAllAssets } = useEngineData(() => Engine.assets(), []);
  const [spell, setSpell] = useState<SpellingChange[] | null>(null);
  const [fixList, setFixList] = useState<Record<string, string> | null>(null);
  const [safe, setSafe] = useState(false);
  const { data: wave } = useEngineData(() => (asset.has_waveform ? Engine.waveform(asset.id) : Promise.resolve(null)), [asset.id]);
  const fps = asset.fps || 30;
  const [exportOpen, setExportOpen] = useState(false);
  const [follow, setFollow] = useState(true);
  const wide = useWide(2400);

  /* ---- history ---- */
  const commit = useCallback((next: Cue[], key?: string) => {
    const now = Date.now();
    const coalesce = key && lastKey.current?.key === key && now - lastKey.current.at < 1500;
    lastKey.current = key ? { key, at: now } : null;
    if (!coalesce) { setPast((p) => [...p.slice(-99), { c: cues, l: layers }]); setFuture([]); }
    setCues(next); setDirty((d) => d + 1);
  }, [cues, layers]);
  /** Layers share the same Undo / Redo as the caption lines (a drag is one step). */
  const commitLayers = useCallback((next: CapLayer[], key?: string) => {
    const now = Date.now();
    const coalesce = key && lastKey.current?.key === key && now - lastKey.current.at < 1500;
    lastKey.current = key ? { key, at: now } : null;
    if (!coalesce) { setPast((p) => [...p.slice(-99), { c: cues, l: layers }]); setFuture([]); }
    setLayers(next); setDirty((d) => d + 1);
  }, [cues, layers]);
  const undo = () => { if (!past.length) return; const s = past[past.length - 1]; setFuture((f) => [{ c: cues, l: layers }, ...f]); setCues(s.c); setLayers(s.l); setPast((p) => p.slice(0, -1)); lastKey.current = null; setDirty((d) => d + 1); };
  const redo = () => { if (!future.length) return; const s = future[0]; setPast((p) => [...p, { c: cues, l: layers }]); setCues(s.c); setLayers(s.l); setFuture((f) => f.slice(1)); lastKey.current = null; setDirty((d) => d + 1); };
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

  // something sent from another tool ("Go to Caption Studio") is put on this video as a layer
  useEffect(() => {
    const inc = readIncoming();
    if (!inc || !("layer" in inc)) return;
    clearIncoming();
    (async () => {
      const a = inc.layer.asset_id ? (await Engine.assets().catch(() => [])).find((x) => x.id === inc.layer.asset_id) : undefined;
      const l = newLayer({ ...inc.layer, path: inc.layer.path ?? a?.path }, 0, asset.duration ?? 1, inc.layer.kind === "image" || inc.layer.kind === "text" ? null : a?.duration);
      setLayers((ls) => [...ls, l]); setSelLayer(l.id); setDirty((d) => d + 1); reloadAllAssets();
      notify(`“${inc.label}” added as a layer — drag it on the picture, resize from the corner, change it under Layers`, "success");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- autosave ---- */
  useEffect(() => {
    if (!dirty) return;
    setSaved("saving");
    const t = setTimeout(async () => {
      try {
        const sent = dirty;
        const r = await Engine.saveCaptions(track.id, { cues, style, layers });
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
    // ~20 updates a second is smooth for captions; every frame re-drew the whole editor and slowed long videos
    let last = 0;
    const tick = (now: number) => {
      if (video.current && now - last >= 50) { last = now; setTime(video.current.currentTime); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const activeIdx = useMemo(() => cues.findIndex((c) => c.start <= time && time < c.end), [cues, time]);
  const overlay = useCueImage(activeIdx >= 0 ? cues[activeIdx] : null, style, rect.w, rect.h, time);

  /** Scrolls only the line list (scrollIntoView would also move the page and push the video away). */
  const scrollToRow = (i: number, center = false) => {
    const box = list.current, el = box?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    if (!box || !el) return;
    const top = el.offsetTop, bottom = top + el.offsetHeight;
    let to: number | null = null;
    if (center) to = top - box.clientHeight / 2 + el.offsetHeight / 2;
    else if (top < box.scrollTop + 8) to = top - 8;
    else if (bottom > box.scrollTop + box.clientHeight - 8) to = top - box.clientHeight * 0.3;
    if (to !== null) box.scrollTo({ top: Math.max(0, to), behavior: "smooth" });
  };
  useEffect(() => {
    if (!playing || !follow || activeIdx < 0) return;
    if (document.activeElement?.closest?.("[data-i]")) return;  // the user is typing in a line
    scrollToRow(activeIdx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx, playing, follow]);

  const seek = (t: number, play = false) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, t); setTime(v.currentTime);
    if (play) v.play();
  };

  /* ---- keyboard: Space play/pause, Ctrl+Z / Ctrl+Shift+Z outside text fields ---- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.("input,textarea,select");
      if (typing) return;
      if (e.code === "Space") { e.preventDefault(); const v = video.current; if (v) { if (v.paused) v.play(); else v.pause(); } }
      else if (e.key === "," || e.key === ".") { e.preventDefault(); seek(time + (e.key === "," ? -1 : 1) / fps); }
      else if (e.ctrlKey && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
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
      if (dirty && saved !== "saved") await Engine.saveCaptions(track.id, { cues, style, layers });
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
  /* ---- AI fix: lines with doubtful words are listened to again and an AI writes them right (as suggestions) ---- */
  const [sugs, setSugs] = useState<Record<string, string>>({});
  const { data: aiInfo } = useEngineData(Engine.captionAi, []);
  const [aiJob, setAiJob] = useJob((j) => {
    if (j.status === "done") {
      const list = ((j.result as { suggestions: AiSuggestion[] }).suggestions ?? []);
      const now = cuesRef.current, found: Record<string, string> = {};
      // only lines still as they were when the AI read them
      list.forEach((x) => { const c = now.find((q) => q.id === x.id); if (c && c.text.trim() === x.old) found[c.id] = x.new; });
      setSugs((s) => ({ ...s, ...found }));
      const n = Object.keys(found).length;
      notify(n ? `AI suggests ${n} correction(s) — they are shown under the lines` : "AI checked the lines and found nothing to change", n ? "success" : "info");
    } else if (j.status === "failed") notify(`AI fix failed: ${j.error}`, "error");
  });
  const cuesRef = useRef(cues);
  cuesRef.current = cues;
  const aiFix = async (only?: number) => {
    const lines: Record<number, string[]> = {};
    cues.forEach((c, i) => { const d = c.words.filter(isDoubt).map((w) => w.word); if ((only === undefined && d.length) || only === i) lines[i] = d; });
    if (!Object.keys(lines).length) { notify("No doubtful lines to check", "info"); return; }
    try {
      if (dirty && saved !== "saved") await Engine.saveCaptions(track.id, { cues, style, layers });
      setAiJob(await Engine.aiFixCaptions(track.id, lines));
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const applySug = (i: number) => {
    const c = cues[i], t = c && sugs[c.id];
    if (!t) return;
    setCue(i, { text: t, words: retime(c, t) });
    setSugs((s) => { const n = { ...s }; delete n[c.id]; return n; });
  };
  const useAllSugs = () => {
    let n = 0;
    commit(cues.map((c) => { const t = sugs[c.id]; if (!t) return c; n++; return { ...c, text: t, words: retime(c, t) }; }));
    setSugs({});
    notify(`${n} line(s) corrected — Ctrl+Z undoes it`, "success");
  };
  const aiRunning = isActive(aiJob);
  const sugCount = Object.keys(sugs).length;

  const rowsRef = useRef({ seek, setCue, setTime_, split, merge, remove, applySug, aiFix });
  rowsRef.current = { seek, setCue, setTime_, split, merge, remove, applySug, aiFix };
  // The line list is only rebuilt when the lines or the active line change, not 20 times a second while playing
  // One set of actions for every row, so a row only redraws when its own line changes (typing in one line of 500+
  // used to redraw all of them on every key press).
  const act = useRef<RowActions>(null!);
  act.current = {
    play: (c) => rowsRef.current.seek(c.start + 0.001, true),
    text: (i, c, t) => rowsRef.current.setCue(i, { text: t, words: retime(c, t) }, `text:${c.id}`),
    remember: (a, b) => rememberRef.current(a, b),
    time: (i, f, v) => rowsRef.current.setTime_(i, f, v),
    fromPlayhead: (i, f) => rowsRef.current.setTime_(i, f, String(video.current?.currentTime ?? 0)),
    split: (i, caret) => rowsRef.current.split(i, caret),
    merge: (i) => rowsRef.current.merge(i),
    remove: (i) => rowsRef.current.remove(i),
    applySug: (i) => rowsRef.current.applySug(i),
    dropSug: (id) => setSugs((s) => { const n = { ...s }; delete n[id]; return n; }),
    aiFix: (i) => rowsRef.current.aiFix(i),
  };
  const rows = useMemo(() => cues.map((c, i) => (
    <CueRow key={c.id} c={c} i={i} active={i === activeIdx} last={i === cues.length - 1} act={act} sug={sugs[c.id]} ai={!!aiInfo?.available && !aiRunning} />
  )), [cues, activeIdx, sugs, aiInfo, aiRunning]);
  const remember = async (from: string, to: string) => {
    try { setFixList((await Engine.addSpellingFix(from, to)).fixes); notify(`From now on “${from}” is written “${to}” in new captions`, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const rememberRef = useRef(remember);
  rememberRef.current = remember;
  const doubtful = cues.reduce((n, c) => n + c.words.filter(isDoubt).length, 0);
  const nextDoubt = () => {
    const from = activeIdx >= 0 ? activeIdx + 1 : cues.findIndex((c) => c.start > time);
    const order = [...cues.keys()].slice(Math.max(0, from)).concat([...cues.keys()].slice(0, Math.max(0, from)));
    const i = order.find((k) => cues[k].words.some(isDoubt));
    if (i === undefined) return;
    seek(cues[i].start + 0.001);
    scrollToRow(i, true);
  };

  /* ---- export ---- */
  const [burnJob, setBurnJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; encoder: string; realtime_x: number }; setExported(r.output); notify(`Video with captions ready (${r.encoder}, ${r.realtime_x}x realtime)`, "success"); }
    else if (j.status === "failed") notify(`Burn failed: ${j.error}`, "error");
  });
  const [alphaJob, setAlphaJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; xml?: string }; setExported(r.xml ? `${r.xml}\n${r.output}` : r.output); notify(r.xml ? "Transparent captions + XML ready — import the XML in Premiere" : "Transparent captions video ready", "success"); }
    else if (j.status === "failed") notify(`Export failed: ${j.error}`, "error");
  });
  /** Video to SRT & JSON: one button per format; each asks where to save */
  const quickSave = async (fmt: string) => {
    let folder: string | null = null;
    if (window.sx) { folder = await window.sx.pickFolder(); if (!folder) return; }
    try {
      if (dirty && saved !== "saved") await Engine.saveCaptions(track.id, { cues, style, layers });
      const r = ["mp3", "wav", "m4a"].includes(fmt) ? await Engine.exportCaptionAudio(track.id, fmt as "mp3", folder)
        : await Engine.exportCaptionsFile(track.id, fmt as "srt", folder);
      setExported(r.path); notify(`${fmt.toUpperCase()} saved`, "success");
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const saveFile = async (fmt: "srt" | "vtt" | "json" | "txt", folder: string | null) => {
    try {
      if (dirty && saved !== "saved") await Engine.saveCaptions(track.id, { cues, style, layers });
      const r = await Engine.exportCaptionsFile(track.id, fmt, folder); setExported(r.path); notify(`${fmt.toUpperCase()} saved`, "success");
    }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };

  const src = asset.playable ? asset.urls.original : asset.urls.proxy;
  const fonts = (fontData?.fonts ?? []).filter((f) => f.valid && !f.duplicate_of);
  const bangla = fonts.filter((f) => f.bengali_shaping && f.bengali_coverage >= 0.9);
  const other = fonts.filter((f) => !bangla.includes(f));
  const missing = overlay?.pos.notdef ?? 0;

  const burning = isActive(burnJob) || isActive(alphaJob);
  const sample = cues.find((c) => c.text.length > 8)?.text.split(/\s+/).slice(0, 3).join(" ") || "আজকে আমরা শিখব";
  const styleProps = { style, set: editStyle, bangla, other, sample };
  return (
    <div className="flex flex-col gap-3 xl:h-full">
      {/* ---- toolbar ---- */}
      <div className="glass px-3 py-2 flex flex-wrap items-center gap-2 shrink-0">
        <span className="font-semibold truncate max-w-[260px]" title={track.name}>{track.name}</span>
        <span className={`text-xs ${saved === "error" ? "text-red-400" : "text-faint"}`}>{saved === "saving" ? "Saving…" : saved === "error" ? "Not saved" : "Saved"}</span>
        <Sep />
        <IconBtn title="Undo (Ctrl+Z)" disabled={!past.length} onClick={undo}><Undo2 size={16} /></IconBtn>
        <IconBtn title="Redo (Ctrl+Shift+Z)" disabled={!future.length} onClick={redo}><Redo2 size={16} /></IconBtn>
        <Sep />
        <GhostButton onClick={checkSpelling}><SpellCheck size={15} /> Fix spelling</GhostButton>
        <GhostButton onClick={async () => { try { setFixList((await Engine.spellingFixes()).fixes); } catch (e) { notify(String(e), "error"); } }}><BookCheck size={15} /> My word fixes</GhostButton>
        {doubtful > 0 && <button onClick={nextDoubt} className="px-3 h-9 rounded-full bg-amber-500/15 text-amber-300 text-xs" title="Words the speech recognition was not sure of — listen and check them">
          Check {doubtful} doubtful →</button>}
        {doubtful > 0 && aiInfo?.available && !aiRunning && <button onClick={() => aiFix()} className="px-3 h-9 rounded-full bg-violet-500/20 text-violet-200 text-xs flex items-center gap-1.5"
          title="Listen to the doubtful lines again and let the AI write them right (Bangla in Bangla, English in English). You see each suggestion before it is used.">
          <Sparkles size={13} /> AI fix doubtful lines</button>}
        {aiRunning && aiJob && <span className="px-3 h-9 rounded-full bg-violet-500/15 text-violet-200 text-xs flex items-center gap-2">
          <Sparkles size={13} /> {aiJob.message || "AI…"} {Math.round((aiJob.progress ?? 0) * 100)}%
          <button className="underline text-faint" onClick={() => Engine.cancelJob(aiJob.id)}>Cancel</button></span>}
        {sugCount > 0 && !aiRunning && <button onClick={useAllSugs} className="px-3 h-9 rounded-full bg-emerald-500/15 text-emerald-300 text-xs">
          Use all {sugCount} AI fixes</button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <GhostButton onClick={async () => { try { setExact(await captionPreview(track.id, time, style, 1280)); } catch (e) { notify(String(e), "error"); } }}><Eye size={15} /> Exact frame</GhostButton>
          <PrimaryButton disabled={burning || !cues.length} onClick={() => setExportOpen(true)}><Download size={15} /> Export</PrimaryButton>
          {burning && <GhostButton onClick={() => { const j = isActive(burnJob) ? burnJob : alphaJob; if (j) Engine.cancelJob(j.id); }}>Cancel</GhostButton>}
        </div>
        {quickExport && (
          <div className="w-full flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted mr-1">Export:</span>
            {([["srt", "SRT"], ["json", "JSON"], ["vtt", "VTT (web)"], ["txt", "TXT"], ["ass", "ASS"], ["csv", "CSV"], ["mp3", "MP3"], ["wav", "WAV"], ["m4a", "M4A"]] as const).map(([f, l]) => (
              <button key={f} disabled={!cues.length || (["mp3", "wav", "m4a"].includes(f) && asset.has_audio === false)} onClick={() => quickSave(f)}
                title={["mp3", "wav", "m4a"].includes(f) ? "The video's sound as an audio file" : "Subtitle / text file"}
                className="px-3 h-8 rounded-full bg-chip border border-line text-xs hover:border-violet-400 disabled:opacity-40 flex items-center gap-1"><Download size={12} /> {l}</button>
            ))}
          </div>
        )}
        {burnJob && isActive(burnJob) && <div className="w-full"><JobBar j={burnJob} /></div>}
        {alphaJob && isActive(alphaJob) && <div className="w-full"><JobBar j={alphaJob} /></div>}
        {exported && (
          <div className="w-full rounded-xl bg-chip px-3 py-1.5 text-sm flex items-center gap-3">
            <span className="flex-1 break-all text-xs">Saved: {exported}</span>
            {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(exported.split("\n")[0])}><FolderOpen size={15} /> Show</GhostButton>}
            <button className="text-faint text-xs" onClick={() => setExported(null)}>✕</button>
          </div>
        )}
      </div>

      <div className={`grid gap-3 xl:flex-1 xl:min-h-0 ${wide ? "grid-cols-[minmax(420px,560px)_minmax(0,1fr)_minmax(400px,500px)_minmax(400px,480px)]" : "xl:grid-cols-[minmax(340px,420px)_minmax(0,1fr)_minmax(360px,420px)]"}`}>
        {/* ---- subtitle lines (left) ---- */}
        <section className="glass p-4 min-w-0 flex flex-col h-[70vh] xl:h-auto xl:min-h-0 order-2 xl:order-1">
          <div className="flex items-center justify-between mb-2 shrink-0">
            <h2 className="font-semibold">Lines <span className="text-faint font-normal text-sm">({cues.length})</span></h2>
            <div className="flex items-center gap-1.5">
              <button onClick={() => setFollow((f) => !f)} title="Scroll the list with the video while it plays"
                className={`px-2.5 h-8 rounded-full text-xs ${follow ? "bg-violet-500/20 text-violet-200" : "bg-chip text-muted"}`}>Follow</button>
              <IconBtn title="Add a line at the playhead" onClick={() => addAt(time)}><Plus size={16} /></IconBtn>
            </div>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 mb-3 text-sm shrink-0">
            <div className="flex items-center gap-1.5 bg-chip rounded-full pl-3 pr-1 h-9 min-w-0">
              <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find" className="w-0 flex-1 bg-transparent outline-none" />
              <span className="text-faint">→</span>
              <input value={repl} onChange={(e) => setRepl(e.target.value)} placeholder="Replace" className="w-0 flex-1 bg-transparent outline-none" />
              <button className="px-2 h-7 rounded-full bg-black/30 text-xs" onClick={replaceAll}>All</button>
            </div>
            <div className="flex items-center gap-1.5 bg-chip rounded-full pl-3 pr-1 h-9">
              <span className="text-muted text-xs">Shift</span>
              <input value={shiftMs} onChange={(e) => setShiftMs(e.target.value.replace(/[^\d-]/g, ""))} className="w-12 bg-transparent outline-none text-right tabular-nums" />
              <span className="text-xs text-faint">ms</span>
              <button className="px-2 h-7 rounded-full bg-black/30 text-xs" onClick={shiftAll}>Apply</button>
            </div>
          </div>
          <div ref={list} className="relative space-y-2 flex-1 min-h-0 overflow-y-auto scroll-thin pr-1">
            {cues.length === 0 && <p className="text-sm text-muted">No lines yet. Move the playhead and press + to add one.</p>}
            {rows}
          </div>
        </section>

        {/* ---- preview + timeline (centre, stays put) ---- */}
        <section className="glass p-4 min-w-0 flex flex-col xl:min-h-0 order-1 xl:order-2">
          {src ? (
            <div ref={box} className="relative overflow-hidden aspect-video xl:aspect-auto xl:flex-1 xl:min-h-[220px] [&:fullscreen]:bg-black">
              <video ref={video} src={mediaUrl(src)} className="absolute inset-0 w-full h-full object-contain bg-transparent" playsInline
                onPlay={() => setPlaying(true)} onPause={() => { setPlaying(false); if (video.current) setTime(video.current.currentTime); }}
                onSeeked={(e) => setTime(e.currentTarget.currentTime)} onTimeUpdate={(e) => { if (!playing) setTime(e.currentTarget.currentTime); }}
                onClick={() => { const v = video.current; if (v) { if (v.paused) v.play(); else v.pause(); } }} />
              {safe && rect.w > 0 && (
                <div className="absolute pointer-events-none border border-dashed border-cyan-300/50"
                  style={{ left: rect.x + rect.w * 0.05, top: rect.y + rect.h * 0.05, width: rect.w * 0.9, height: rect.h * 0.9 }}>
                  <div className="absolute border border-dashed border-amber-300/40" style={{ left: "5.5%", top: "5.5%", right: "5.5%", bottom: "5.5%" }} />
                </div>
              )}
              <LayersOnPicture layers={layers} assets={allAssets ?? []} rect={rect} W={asset.width || 1920} H={asset.height || 1080} time={time} playing={playing}
                selected={selLayer} onSelect={setSelLayer} onChange={(id, p, key) => commitLayers(layers.map((l) => (l.id === id ? { ...l, ...p } : l)), key)} />
              {overlay && <img src={overlay.url} alt="" draggable={false} className="absolute pointer-events-none select-none"
                style={{ left: rect.x + overlay.pos.x, top: rect.y + overlay.pos.y, width: overlay.pos.w, height: overlay.pos.h }} />}
            </div>
          ) : (
            <div className="rounded-xl bg-black/40 aspect-video grid place-items-center text-sm text-muted p-6 text-center">
              This video can't be played directly. Open it in Assets and press “Create preview copy”, then come back.
            </div>
          )}
          <div className="flex items-center gap-2 mt-3 shrink-0">
            <IconBtn title="Back one frame (,)" onClick={() => seek(time - 1 / fps)}><SkipBack size={15} /></IconBtn>
            <button className="w-10 h-10 rounded-full grad-accent grid place-items-center text-white" onClick={() => { const v = video.current; if (v) { if (v.paused) v.play(); else v.pause(); } }} title="Play / pause (Space)">
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <IconBtn title="Forward one frame (.)" onClick={() => seek(time + 1 / fps)}><SkipForward size={15} /></IconBtn>
            <IconBtn title="Stop" onClick={() => { video.current?.pause(); seek(0); }}><Square size={13} /></IconBtn>
            <span className="text-xs tabular-nums text-muted ml-1">{tc(time)} / {tc(asset.duration ?? 0)}</span>
            {missing > 0 && <span className="text-xs text-amber-400 ml-2">⚠ {missing} letter(s) missing in this font</span>}
            <div className="ml-auto flex items-center gap-1">
              <button onClick={() => setSafe((v) => !v)} title="Show the title-safe and action-safe areas"
                className={`px-2.5 h-8 rounded-full text-xs ${safe ? "bg-cyan-500/20 text-cyan-200" : "bg-chip text-muted"}`}>Safe area</button>
              <span className="text-[11px] text-faint px-1">{asset.width && asset.height ? `${asset.width}×${asset.height}` : ""}</span>
              <IconBtn title="Full screen" onClick={() => box.current?.requestFullscreen?.()}><Maximize size={14} /></IconBtn>
            </div>
          </div>
          <div className="shrink-0">
            <CaptionTimeline cues={cues} duration={asset.duration ?? 1} time={time} active={activeIdx} wave={wave} isDoubt={isDoubt}
              onSeek={seek} onSelect={(i) => { seek(cues[i].start + 0.001); scrollToRow(i, true); }}
              onRetime={(i, a, b) => commit(cues.map((c, j) => (j === i ? { ...c, start: a, end: b, words: shiftWords(c, a, b) } : c)))} />
            <LayersPanel layers={layers} assets={allAssets ?? []} fonts={fonts} total={asset.duration ?? 1} time={time} selected={selLayer} onSelect={setSelLayer}
              onChange={(id, p, key) => commitLayers(layers.map((l) => (l.id === id ? { ...l, ...p } : l)), key)}
              onAdd={(l) => { commitLayers([...layers, l]); setSelLayer(l.id); }}
              onRemove={(id) => { commitLayers(layers.filter((l) => l.id !== id)); if (selLayer === id) setSelLayer(null); }}
              onReloadAssets={reloadAllAssets} />
          </div>
        </section>

        {/* ---- fonts (own panel on very wide screens) ---- */}
        {wide && (
          <section className="glass p-4 min-w-0 flex flex-col min-h-0 order-3">
            <h2 className="font-semibold mb-3 shrink-0">Font & size</h2>
            <div className="flex-1 min-h-0"><TextPanel {...styleProps} /></div>
          </section>
        )}

        {/* ---- style (right) ---- */}
        <section className="glass p-4 min-w-0 flex flex-col h-[80vh] xl:h-auto xl:min-h-0 order-3 xl:order-4">
          <h2 className="font-semibold mb-3 shrink-0">Style</h2>
          <div className="flex-1 min-h-0">
            <StylePanel {...styleProps} withText={!wide} onSave={async (name) => {
              try { await Engine.saveTemplate(name, "captions", style); notify("Saved to Templates", "success"); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
            }} />
          </div>
        </section>
      </div>

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} isVideo={asset.kind === "video"} ready={saved === "saved"}
        onText={(fmt, folder) => saveFile(fmt, folder)}
        onBurn={async (folder) => { try { setExported(null); setBurnJob(await Engine.burnCaptions(track.id, folder)); setExportOpen(false); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }}
        onAlpha={async (folder, xml) => { try { setExported(null); setAlphaJob(await Engine.transparentCaptions(track.id, folder, xml)); setExportOpen(false); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }} />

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

type RowActions = {
  play: (c: Cue) => void; text: (i: number, c: Cue, t: string) => void; remember: (from: string, to: string) => void;
  time: (i: number, f: "start" | "end", v: string) => void; fromPlayhead: (i: number, f: "start" | "end") => void;
  split: (i: number, caret: number) => void; merge: (i: number) => void; remove: (i: number) => void;
  applySug: (i: number) => void; dropSug: (id: string) => void; aiFix: (i: number) => void;
};

const CueRow = memo(function CueRow({ c, i, active, last, act, sug, ai }: {
  c: Cue; i: number; active: boolean; last: boolean; act: React.RefObject<RowActions>; sug?: string; ai: boolean;
}) {
  const a = () => act.current!;
  const onPlay = () => a().play(c), onText = (t: string) => a().text(i, c, t), onRemember = (x: string, y: string) => a().remember(x, y);
  const onTime = (f: "start" | "end", v: string) => a().time(i, f, v), onSetFromPlayhead = (f: "start" | "end") => a().fromPlayhead(i, f);
  const onSplit = (caret: number) => a().split(i, caret), onMerge = () => a().merge(i), onRemove = () => a().remove(i);
  const ta = useRef<HTMLTextAreaElement>(null);
  const before = useRef<string | null>(null);  // the line's text before this round of typing
  const [offer, setOffer] = useState<{ from: string; to: string }[]>([]);
  const doubt = c.words.filter(isDoubt).map((w) => w.word);
  return (
    <div data-i={i} className={`rounded-xl border px-3.5 py-3 transition ${active ? "border-fuchsia-400 bg-fuchsia-500/10" : "border-line bg-chip"}`}>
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
        className="mt-2 w-full bg-transparent outline-none resize-none text-[17px] leading-relaxed" lang="bn" />
      {doubt.length > 0 && <div className="text-[11px] text-amber-300/90 flex items-center gap-2" lang="bn">Not sure: {doubt.join(", ")}
        {ai && !sug && <button onClick={() => a().aiFix(i)} className="ml-auto px-2 h-6 rounded-full bg-violet-500/20 text-violet-200 flex items-center gap-1" title="Listen to this line again and let the AI write it right">
          <Sparkles size={11} /> AI fix</button>}</div>}
      {sug && (
        <div className="mt-1.5 rounded-lg bg-violet-500/10 border border-violet-400/30 px-2.5 py-1.5 flex items-center gap-2" lang="bn">
          <Sparkles size={12} className="text-violet-300 shrink-0" />
          <span className="flex-1 text-[15px]">{sug}</span>
          <button onClick={() => a().applySug(i)} className="px-2 h-6 rounded-full bg-emerald-500/20 text-emerald-300 text-[11px] shrink-0">Use</button>
          <button onClick={() => a().dropSug(c.id)} className="text-faint text-[11px] shrink-0" title="Keep the line as it is">✕</button>
        </div>
      )}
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
});


/** True while the window is at least `px` wide (a 5120×1440 monitor gets an extra panel). */
function useWide(px: number) {
  const q = `(min-width: ${px}px)`;
  const [on, setOn] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const h = () => setOn(m.matches); m.addEventListener("change", h); return () => m.removeEventListener("change", h); }, [q]);
  return on;
}

/* ---------------- export: every file goes to a folder the user chose ---------------- */
function ExportDialog({ open, onClose, isVideo, ready, onText, onBurn, onAlpha }: {
  open: boolean; onClose: () => void; isVideo: boolean; ready: boolean;
  onText: (fmt: "srt" | "vtt" | "json" | "txt", folder: string | null) => void; onBurn: (folder: string | null) => void; onAlpha: (folder: string | null, xml: boolean) => void;
}) {
  const { notify } = useApp();
  const { data: storage, reload } = useEngineData(() => (open ? Engine.storage() : Promise.resolve(null)), [open]);
  const [ask, setAsk] = useState(() => localStorage.getItem("sx-export-ask") === "1");
  const [typed, setTyped] = useState("");
  const folder = storage?.effective.output_dir ?? "";
  const change = async () => {
    const p = window.sx ? await window.sx.pickFolder() : typed.trim();
    if (!p) return;
    try { await Engine.setStorage({ output_dir: p }); reload(); notify(`Exports now go to ${p}`, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const where = async (): Promise<string | null | false> => {
    if (!ask || !window.sx) return null;  // null = the folder shown above
    const p = await window.sx.pickFolder();
    return p ?? false;
  };
  const go = (fn: (f: string | null) => void) => async () => { const f = await where(); if (f !== false) fn(f); };
  const Item = ({ icon, title, text, onClick, disabled, primary }: { icon: React.ReactNode; title: string; text: string; onClick: () => void; disabled?: boolean; primary?: boolean }) => (
    <button disabled={disabled} onClick={onClick}
      className={`text-left rounded-2xl p-3 flex gap-3 items-start transition disabled:opacity-40 ${primary ? "bg-violet-500/15 ring-1 ring-violet-400/50 hover:bg-violet-500/25" : "bg-chip hover:brightness-125"}`}>
      <span className="w-9 h-9 rounded-xl bg-black/30 grid place-items-center shrink-0 text-violet-300">{icon}</span>
      <span><b className="text-sm font-medium block">{title}</b><span className="text-xs text-muted">{text}</span></span>
    </button>
  );
  return (
    <Dialog open={open} onClose={onClose} title="Export captions">
      <div className="rounded-xl bg-chip px-3 py-2.5 flex items-center gap-2 text-sm">
        <FolderOpen size={16} className="text-violet-300 shrink-0" />
        <span className="flex-1 min-w-0"><span className="text-xs text-faint block">Save to</span><span className="break-all">{folder || "…"}</span></span>
        {window.sx ? <GhostButton onClick={change}>Change…</GhostButton> : (
          <span className="flex gap-1"><input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="D:\\SX Exports" className="w-40 bg-black/30 rounded-full px-3 h-8 text-xs outline-none" /><GhostButton onClick={change} disabled={!typed.trim()}>Set</GhostButton></span>
        )}
      </div>
      {window.sx && <label className="flex items-center gap-2 text-xs text-muted mt-2"><input type="checkbox" checked={ask} onChange={(e) => { setAsk(e.target.checked); localStorage.setItem("sx-export-ask", e.target.checked ? "1" : "0"); }} className="accent-violet-500" /> Ask me where to save every time</label>}
      {!ready && <p className="text-xs text-amber-300 mt-2">Saving your last change… one moment.</p>}
      <div className="text-[11px] uppercase tracking-wider text-faint mt-4 mb-2">Subtitle files</div>
      <div className="grid grid-cols-2 gap-2">
        <Item icon={<Subtitles size={17} />} title="SRT" text="Premiere, YouTube, every player" onClick={go((f) => onText("srt", f))} />
        <Item icon={<Subtitles size={17} />} title="VTT" text="Web players" onClick={go((f) => onText("vtt", f))} />
        <Item icon={<FileJson size={17} />} title="JSON" text="Lines with every word's timing" onClick={go((f) => onText("json", f))} />
        <Item icon={<FileText size={17} />} title="Text" text="Just the words, one line each" onClick={go((f) => onText("txt", f))} />
      </div>
      <div className="text-[11px] uppercase tracking-wider text-faint mt-4 mb-2">Video</div>
      <div className="grid grid-cols-1 gap-2">
        <Item primary icon={<Layers size={17} />} title="Transparent captions + Premiere XML" disabled={!isVideo || !ready}
          text="Captions on a see-through background (.mov) and an XML that opens in Premiere/Resolve with your video on V1 and the captions on V2." onClick={go((f) => onAlpha(f, true))} />
        <Item icon={<Film size={17} />} title="Transparent captions only (.mov)" disabled={!isVideo || !ready}
          text="Same size, frame rate and length as your video — put it on a track above it in any editor." onClick={go((f) => onAlpha(f, false))} />
        <Item icon={<Flame size={17} />} title="Video with captions burned in (.mp4)" disabled={!isVideo || !ready}
          text="A new copy of the video with the captions drawn in. Your original is never changed." onClick={go((f) => onBurn(f))} />
      </div>
    </Dialog>
  );
}
