import { ArrowLeft, ChevronDown, ChevronUp, Circle, CircleDashed, Copy, Crosshair, Film, Hash, Music, Diamond, Download, Eye, EyeOff, Image as ImageIcon, Pause, Play,
  Redo2, Repeat, Save, ScanEye, SkipBack, SkipForward, Sparkles, Spline, Square, StepBack, StepForward, Trash2, Triangle, Type, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GhostButton, PrimaryButton } from "../../components/ui";
import { useEngineData } from "../../hooks/useEngineData";
import { isActive, useJob } from "../../hooks/useJob";
import { JobBar } from "../AIModels";
import { Engine, mgFrame, type Asset, type MgAnimator, type MgComp, type MgEase, type MgLayer, type MgShape } from "../../services/engine";
import { useApp } from "../../stores/app";
import { ExportDialog } from "./ExportDialog";
import { GraphEditor } from "./GraphEditor";
import { applyTrack, BUILTIN_IMAGES, drawFrame, flatten, EASES, fmtTime, inside, keyAt, keyTimes, layerCorners, moveKeys, newId, num, removeKeysAt, setValue,
  toggleKey, valueAt, type Prop } from "./model";
import { useMedia, usePictures } from "./pictures";
import { Timeline } from "./Timeline";

const SIZES: [string, number, number][] = [["1920×1080 · 16:9", 1920, 1080], ["1080×1920 · 9:16 Reels", 1080, 1920],
  ["1080×1080 · 1:1", 1080, 1080], ["1080×1350 · 4:5", 1080, 1350], ["3840×2160 · 4K", 3840, 2160]];
const FPS = [24, 25, 30, 50, 60];
const CATS: [string, string][] = [["custom", "My presets"], ["titles", "Animated Titles"], ["lower_thirds", "Lower Thirds"],
  ["callouts", "Callouts & Annotations"], ["social", "Social Media Graphics"], ["infographics", "Infographics"], ["logo", "Logo Animation"],
  ["shapes", "Shape Animation"], ["transitions", "Motion Transitions"], ["backgrounds", "Animated Backgrounds"], ["text", "Text Animation"]];
const inp = "bg-black/25 border border-line rounded-lg px-2 h-8 outline-none text-sm min-w-0";

export function Editor({ initial, id, onBack }: { initial: MgComp; id: string | null; onBack: () => void }) {
  const { notify } = useApp();
  const [comp, setCompState] = useState<MgComp>(initial);
  const [compId, setCompId] = useState<string | null>(id);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState<string | null>(initial.layers.at(-1)?.id ?? null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [exact, setExact] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const compRef = useRef(comp); compRef.current = comp;
  const undo = useRef<MgComp[]>([]), redo = useRef<MgComp[]>([]), lastMerge = useRef<{ key: string; at: number } | null>(null);
  const { pics, version, missing, error: picError } = usePictures(comp);
  const { data: fontData } = useEngineData(Engine.fonts, []);
  const { data: assets } = useEngineData(() => Engine.assets(), []);
  const fonts = useMemo(() => (fontData?.fonts ?? []).filter((f) => f.valid).sort((a, b) =>
    Number(b.bengali_shaping && b.bengali_coverage >= 0.9) - Number(a.bengali_shaping && a.bengali_coverage >= 0.9) || a.family.localeCompare(b.family)), [fontData]);
  const images = (assets ?? []).filter((a) => a.kind === "image" && a.status === "ok");
  const videos = (assets ?? []).filter((a) => a.kind === "video" && a.status === "ok");
  const sounds = (assets ?? []).filter((a) => (a.kind === "audio" || (a.kind === "video" && a.has_audio)) && a.status === "ok");
  const [mediaTick, setMediaTick] = useState(0);
  const [pick, setPick] = useState(false);                         // next canvas click = the spot to track
  const [trackPt, setTrackPt] = useState<{ x: number; y: number; t: number; box: number } | null>(null);
  const redraw = useCallback(() => setMediaTick((x) => x + 1), []);
  const err = useCallback((e: unknown) => notify(e instanceof Error ? e.message : String(e), "error"), [notify]);

  /** Every change goes through here: undo history (typing into one field counts as one step). */
  const change = useCallback((next: MgComp, merge?: string) => {
    const now = Date.now(), m = lastMerge.current;
    if (!(merge && m && m.key === merge && now - m.at < 1200)) {
      undo.current.push(compRef.current);
      if (undo.current.length > 150) undo.current.shift();
      redo.current = [];
    }
    lastMerge.current = merge ? { key: merge, at: now } : null;
    compRef.current = next;
    setCompState(next); setDirty(true);
  }, []);
  const updateLayer = useCallback((lid: string, fn: (l: MgLayer) => MgLayer, merge?: string) =>
    change({ ...compRef.current, layers: compRef.current.layers.map((l) => (l.id === lid ? fn(l) : l)) }, merge), [change]);
  const doUndo = () => { const p = undo.current.pop(); if (p) { redo.current.push(compRef.current); setCompState(p); setDirty(true); } };
  const doRedo = () => { const n = redo.current.pop(); if (n) { undo.current.push(compRef.current); setCompState(n); setDirty(true); } };

  const layer = comp.layers.find((l) => l.id === sel) ?? null;
  const dt = 1 / comp.fps;
  useMedia(comp, t, playing, assets ?? null, pics, redraw);
  const seek = useCallback((x: number) => setT(Math.min(Math.max(0, Math.round(x * comp.fps) / comp.fps), comp.duration)), [comp.fps, comp.duration]);

  // ---------------- playback ----------------
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const d = (now - last) / 1000; last = now;
      setT((x) => {
        let n = x + d;
        if (n >= compRef.current.duration) { if (loop) n = n % compRef.current.duration; else { setPlaying(false); return compRef.current.duration; } }
        return n;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, loop]);

  // ---------------- canvas ----------------
  const wrap = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 800, h: 450 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const fit = Math.max(0.05, Math.min(box.w / comp.width, box.h / comp.height));
  const dpr = window.devicePixelRatio || 1;
  useEffect(() => {
    const c = cv.current; if (!c) return;
    const W = Math.round(comp.width * fit * dpr), H = Math.round(comp.height * fit * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const ctx = c.getContext("2d")!;
    drawFrame(ctx, comp, Math.min(t, comp.duration - 1e-4), fit * dpr, pics);
    const mp = layer?.motion_path;
    if (layer && mp?.on && mp.points.length >= 2 && !playing) {   // the path it moves along, with handles to drag
      ctx.setTransform(fit * dpr, 0, 0, fit * dpr, 0, 0);
      ctx.strokeStyle = "#22d3ee"; ctx.lineWidth = 2 / fit; ctx.setLineDash([8 / fit, 6 / fit]);
      ctx.beginPath(); flatten(mp.points, mp.smooth).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle = "#22d3ee";
      mp.points.forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 7 / fit, 0, Math.PI * 2); ctx.fill(); });
    }
    if (layer && !playing) {
      const pts = layerCorners(layer, t, pics);
      if (pts) {
        ctx.setTransform(fit * dpr, 0, 0, fit * dpr, 0, 0);
        ctx.strokeStyle = "#a78bfa"; ctx.lineWidth = 1.5 / fit; ctx.setLineDash([6 / fit, 4 / fit]);
        ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = "#a78bfa";
        ctx.beginPath(); ctx.arc(num(layer, "x", t), num(layer, "y", t), 5 / fit, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (trackPt && !playing) {   // the spot to follow: a cross in its square
      ctx.setTransform(fit * dpr, 0, 0, fit * dpr, 0, 0);
      ctx.strokeStyle = "#facc15"; ctx.lineWidth = 2 / fit;
      const { x, y, box: b } = trackPt;
      ctx.strokeRect(x - b / 2, y - b / 2, b, b);
      ctx.beginPath(); ctx.moveTo(x - b / 4, y); ctx.lineTo(x + b / 4, y); ctx.moveTo(x, y - b / 4); ctx.lineTo(x, y + b / 4); ctx.stroke();
    }
  }, [comp, t, fit, dpr, pics, version, layer, playing, mediaTick, trackPt]);

  const drag = useRef<{ id: string; px: number; py: number; x: number; y: number; point?: number; points?: [number, number][] } | null>(null);
  const toComp = (e: React.PointerEvent) => {
    const r = cv.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * comp.width, ((e.clientY - r.top) / r.height) * comp.height] as [number, number];
  };
  const onDown = (e: React.PointerEvent) => {
    const p = toComp(e);
    if (pick) { setTrackPt({ x: p[0], y: p[1], t, box: trackPt?.box ?? 160 }); setPick(false); return; }
    const mp = layer?.motion_path;
    if (layer && mp?.on) {   // a handle of the selected layer's path: move that point
      const i = mp.points.findIndex(([x, y]) => Math.hypot(x - p[0], y - p[1]) < 14 / fit);
      if (i >= 0) {
        change(compRef.current);
        drag.current = { id: layer.id, px: p[0], py: p[1], x: 0, y: 0, point: i, points: mp.points };
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }
    }
    const hit = [...comp.layers].reverse().find((l) => !l.hidden && l.start <= t && t < l.end && (() => { const c = layerCorners(l, t, pics); return c && inside(p, c); })());
    if (!hit) { setSel(null); return; }
    setSel(hit.id);
    change(compRef.current);  // one undo step for the whole drag
    drag.current = { id: hit.id, px: p[0], py: p[1], x: num(hit, "x", t), y: num(hit, "y", t), points: hit.motion_path?.on ? hit.motion_path.points : undefined };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const p = toComp(e);
    const nx = Math.round(d.x + p[0] - d.px), ny = Math.round(d.y + p[1] - d.py), dx = Math.round(p[0] - d.px), dy = Math.round(p[1] - d.py);
    const next = { ...compRef.current, layers: compRef.current.layers.map((l) => {
      if (l.id !== d.id) return l;
      if (d.points && l.motion_path) {   // on a path: move one handle, or the whole path
        const pts = d.points.map(([x, y], i) => (d.point === undefined || d.point === i ? [x + dx, y + dy] : [x, y]) as [number, number]);
        return { ...l, motion_path: { ...l.motion_path, points: pts } };
      }
      return setValue(setValue(l, "x", t, nx), "y", t, ny);
    }) };
    compRef.current = next; setCompState(next); setDirty(true);
  };

  // ---------------- layers ----------------
  const addLayer = (type: MgLayer["type"], kind?: MgShape["kind"], counter = false) => {
    const base: MgLayer = { id: newId(), name: counter ? "Counter" : type === "text" ? "Text" : type === "image" ? "Image" : type === "particles" ? "Particles" : kind === "ellipse" ? "Circle" : kind === "triangle" ? "Triangle" : kind === "arc" ? "Ring" : kind === "path" ? "Line" : "Box",
      type, start: 0, end: comp.duration, hidden: false, reveal_dir: "left", keys: {},
      transform: { x: comp.width / 2, y: comp.height / 2, scale_x: 1, scale_y: 1, rotation: 0, opacity: 1, anchor_x: 0.5, anchor_y: 0.5, skew_x: 0, blur: 0, reveal: 1 } };
    const font = comp.layers.find((x) => x.text?.font_id)?.text?.font_id ?? fonts.find((f) => f.family === "Noto Sans Bengali" && f.style === "Regular")?.id ?? fonts[0]?.id ?? null;
    if (type === "text") base.text = { text: "নতুন লেখা", font_id: font, size: 96, color: "#FFFFFF", stroke_width: 0, stroke_color: "#000000",
      shadow_opacity: 0.4, shadow_blur: 10, shadow_dx: 0, shadow_dy: 4, letter_spacing: 0, line_spacing: 1.2, align: "center", max_width: 0,
      counter: counter ? { value: 100, decimals: 0, prefix: "", suffix: "%", bengali: true, group: true } : null };
    if (counter) base.keys = { count: [{ t: Math.min(t, comp.duration - 0.1), v: 0, ease: "out" }, { t: Math.min(comp.duration, t + 1.5), v: 100, ease: "linear" }] };
    if (type === "shape" && kind === "path") {   // a line that draws itself on, with an arrow head
      base.shape = { kind, w: 600, h: 240, radius: 0, color: "#FACC15", fill: false, stroke_width: 12, stroke_color: "#FACC15",
        points: LINES.curve, smooth: true, closed: false, arrow: "end", draw_start: 0, draw_end: 1 };
      base.keys = { draw_end: [{ t: Math.min(t, comp.duration - 0.1), v: 0, ease: "in_out" }, { t: Math.min(comp.duration, t + 1), v: 1, ease: "linear" }] };
    } else if (type === "shape") base.shape = kind === "arc"
      ? { kind, w: 300, h: 300, radius: 0, color: "#7C3AED", fill: false, stroke_width: 24, stroke_color: "#22D3EE", start_angle: -90, sweep: 270 }
      : { kind: kind ?? "rect", w: kind === "rect" ? 500 : 240, h: 240, radius: kind === "rect" ? 24 : 0, color: "#7C3AED", fill: true, stroke_width: 0, stroke_color: "#FFFFFF" };
    if (type === "image") base.image = { asset_id: images[0]?.id ?? BUILTIN_IMAGES[0][0] };   // your own image, or the sample logo
    if (type === "video") {
      const v = videos[0];
      if (!v) { notify("Import a video in Assets first, then add it here.", "info"); return; }
      const k = Math.min(comp.width / (v.width || comp.width), comp.height / (v.height || comp.height));   // fit the frame
      Object.assign(base.transform, { scale_x: k, scale_y: k });
      base.name = v.name; base.video = { asset_id: v.id, offset: 0, volume: 1, muted: false };
      base.end = Math.min(comp.duration, (v.duration ?? comp.duration));
    }
    if (type === "audio") {
      const a = sounds[0];
      if (!a) { notify("Import a music or sound file in Assets first, then add it here.", "info"); return; }
      base.name = a.name; base.audio = { asset_id: a.id, offset: 0, volume: 1, fade_in: 0, fade_out: 0.5 };
      base.end = Math.min(comp.duration, (a.duration ?? comp.duration));
    }
    if (type === "particles") base.particles = { count: 150, emit_time: 0, prewarm: false, emitter_w: 0, emitter_h: 0, direction: -90, spread: 360,
      speed: 500, speed_var: 0.6, gravity: 600, wind: 0, life: 1.6, life_var: 0.4, size: 14, size_var: 0.5, size_end: 0.6, shape: "circle",
      colors: ["#FFFFFF", "#A78BFA", "#F0ABFC"], spin: 0, fade_in: 0.05, fade_out: 0.4, seed: Math.floor(Math.random() * 100000) };
    change({ ...comp, layers: [...comp.layers, base] }); setSel(base.id);
  };
  const moveLayer = (lid: string, dir: 1 | -1) => {
    const i = comp.layers.findIndex((l) => l.id === lid), j = i + dir;
    if (i < 0 || j < 0 || j >= comp.layers.length) return;
    const ls = [...comp.layers]; [ls[i], ls[j]] = [ls[j], ls[i]];
    change({ ...comp, layers: ls });
  };
  const dupLayer = (l: MgLayer) => { const c = { ...structuredClone(l), id: newId(), name: `${l.name} copy` }; const i = comp.layers.indexOf(l);
    const ls = [...comp.layers]; ls.splice(i + 1, 0, c); change({ ...comp, layers: ls }); setSel(c.id); };
  const delLayer = (lid: string) => { change({ ...comp, layers: comp.layers.filter((l) => l.id !== lid) }); setSel(null); };

  // ---------------- save ----------------
  const save = async () => {
    try { const r = await Engine.mgSaveComp(compRef.current, compId); setCompId(r.id); setDirty(false); notify("Saved", "success"); } catch (e) { err(e); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.("input,textarea,select");
      if (e.ctrlKey && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
      if (typing) return;
      if (e.ctrlKey && e.key.toLowerCase() === "z") { e.preventDefault(); doUndo(); }
      else if (e.ctrlKey && e.key.toLowerCase() === "y") { e.preventDefault(); doRedo(); }
      else if (e.key === " ") { e.preventDefault(); setPlaying((p) => !p); }
      else if (e.key === "ArrowRight") seek(t + dt);
      else if (e.key === "ArrowLeft") seek(t - dt);
      else if (e.key === "Delete" && sel) delLayer(sel);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const sizeIdx = SIZES.findIndex(([, w, h]) => w === comp.width && h === comp.height);
  const allKeys = useMemo(() => [...new Set(comp.layers.flatMap(keyTimes))].sort((a, b) => a - b), [comp]);
  const jumpKey = (dir: 1 | -1) => { const k = dir > 0 ? allKeys.find((x) => x > t + 1e-3) : [...allKeys].reverse().find((x) => x < t - 1e-3); if (k != null) seek(k); };

  return (
    <div className="h-full flex flex-col gap-3 min-h-0">
      {/* top bar */}
      <div className="glass px-3 py-2 flex flex-wrap items-center gap-2 text-sm">
        <button onClick={() => { if (!dirty || confirm("Leave without saving your changes?")) onBack(); }} className="flex items-center gap-1 px-3 h-9 rounded-full hover:bg-chip"><ArrowLeft size={16} /> Library</button>
        <input value={comp.name} onChange={(e) => change({ ...comp, name: e.target.value }, "name")} className={`${inp} w-56 font-medium`} />
        <select value={sizeIdx} onChange={(e) => { const s = SIZES[+e.target.value]; if (s) change({ ...comp, width: s[1], height: s[2] }); }} className={inp}>
          {SIZES.map(([l], i) => <option key={l} value={i}>{l}</option>)}{sizeIdx < 0 && <option value={-1}>{comp.width}×{comp.height} · custom</option>}
        </select>
        <input type="number" title="Width" value={comp.width} min={16} max={4096} step={2} onChange={(e) => change({ ...comp, width: Math.max(16, Math.min(4096, Math.round(+e.target.value / 2) * 2)) }, "w")} className={`${inp} w-20`} />
        <input type="number" title="Height" value={comp.height} min={16} max={4096} step={2} onChange={(e) => change({ ...comp, height: Math.max(16, Math.min(4096, Math.round(+e.target.value / 2) * 2)) }, "h")} className={`${inp} w-20`} />
        <select value={comp.fps} onChange={(e) => change({ ...comp, fps: +e.target.value })} className={inp} title="Frames per second">
          {FPS.map((f) => <option key={f} value={f}>{f} fps</option>)}
        </select>
        <label className="flex items-center gap-1 text-muted">Length <input type="number" min={0.5} max={120} step={0.5} value={comp.duration}
          onChange={(e) => { const d = Math.max(0.5, Math.min(120, +e.target.value || 0.5)); change({ ...comp, duration: d, layers: comp.layers.map((l) => ({ ...l, end: l.end >= comp.duration - 1e-3 ? d : Math.min(l.end, d) })) }, "dur"); }}
          className={`${inp} w-16`} />s</label>
        <label className="flex items-center gap-1 text-muted" title="Off = see-through (transparent) background">
          <input type="checkbox" checked={!!comp.background} onChange={(e) => change({ ...comp, background: e.target.checked ? "#0F172A" : null })} className="accent-violet-500" /> Background
          {comp.background && <input type="color" value={comp.background} onChange={(e) => change({ ...comp, background: e.target.value }, "bg")} className="w-7 h-7 bg-transparent" />}
        </label>
        <div className="flex-1" />
        <button title="Undo (Ctrl+Z)" onClick={doUndo} disabled={!undo.current.length} className="p-2 rounded-full hover:bg-chip disabled:opacity-40"><Undo2 size={17} /></button>
        <button title="Redo (Ctrl+Y)" onClick={doRedo} disabled={!redo.current.length} className="p-2 rounded-full hover:bg-chip disabled:opacity-40"><Redo2 size={17} /></button>
        <button title="See this frame exactly as the export draws it" onClick={async () => { try { setExact(await mgFrame(comp, t, 1280)); } catch (e) { err(e); } }} className="flex items-center gap-1 px-3 h-9 rounded-full hover:bg-chip"><ScanEye size={16} /> Exact frame</button>
        <div className="relative">
          <GhostButton className="!h-9 !px-4" onClick={() => setPresetOpen((v) => !v)}>Save as preset</GhostButton>
          {presetOpen && <PresetForm comp={comp} onDone={() => setPresetOpen(false)} />}
        </div>
        <GhostButton className="!h-9 !px-4" onClick={save}><Save size={15} /> {dirty ? "Save*" : "Save"}</GhostButton>
        <PrimaryButton className="!h-9 !px-5" onClick={() => setExporting(true)}><Download size={15} /> Export</PrimaryButton>
      </div>

      <div className="flex-1 min-h-0 flex gap-3">
        {/* layers */}
        <div className="glass w-60 shrink-0 p-3 flex flex-col min-h-0">
          <div className="text-sm font-semibold mb-2">Layers</div>
          <div className="grid grid-cols-5 gap-1 mb-2">
            {([["Text", () => addLayer("text"), Type], ["Counting number", () => addLayer("text", undefined, true), Hash], ["Box", () => addLayer("shape", "rect"), Square],
              ["Circle", () => addLayer("shape", "ellipse"), Circle], ["Ring / arc / pie", () => addLayer("shape", "arc"), CircleDashed],
              ["Triangle / arrow head", () => addLayer("shape", "triangle"), Triangle], ["Line / arrow (draws on)", () => addLayer("shape", "path"), Spline], ["Image or logo", () => addLayer("image"), ImageIcon],
              ["Video", () => addLayer("video"), Film], ["Music or sound", () => addLayer("audio"), Music], ["Particles", () => addLayer("particles"), Sparkles]] as const).map(([label, fn, Icon]) => (
              <button key={label} title={`Add ${label.toLowerCase()}`} onClick={fn} className="h-9 rounded-lg bg-chip hover:brightness-125 grid place-items-center"><Icon size={16} /></button>
            ))}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto scroll-thin space-y-1">
            {[...comp.layers].reverse().map((l) => (
              <div key={l.id} onClick={() => setSel(l.id)}
                className={`group flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm cursor-pointer border ${l.id === sel ? "border-violet-400 bg-violet-500/15" : "border-transparent hover:bg-chip"}`}>
                <button title={l.hidden ? "Show" : "Hide"} onClick={(e) => { e.stopPropagation(); updateLayer(l.id, (x) => ({ ...x, hidden: !x.hidden })); }} className="text-muted">{l.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</button>
                <span className={`text-faint ${l.clip ? "pl-2" : ""}`} title={l.clip ? "Clipped to the layer below" : undefined}>{l.text?.counter ? <Hash size={13} /> : l.type === "text" ? <Type size={13} /> : l.type === "image" ? <ImageIcon size={13} /> : l.type === "video" ? <Film size={13} /> : l.type === "audio" ? <Music size={13} /> : l.shape?.kind === "arc" ? <CircleDashed size={13} /> : <Square size={13} />}</span>
                <input value={l.name} onChange={(e) => updateLayer(l.id, (x) => ({ ...x, name: e.target.value }), `name-${l.id}`)} onClick={(e) => e.stopPropagation()}
                  className="flex-1 min-w-0 bg-transparent outline-none truncate" />
                <span className="hidden group-hover:flex items-center gap-0.5 text-muted">
                  <button title="Up" onClick={(e) => { e.stopPropagation(); moveLayer(l.id, 1); }}><ChevronUp size={14} /></button>
                  <button title="Down" onClick={(e) => { e.stopPropagation(); moveLayer(l.id, -1); }}><ChevronDown size={14} /></button>
                  <button title="Duplicate" onClick={(e) => { e.stopPropagation(); dupLayer(l); }}><Copy size={13} /></button>
                  <button title="Delete" onClick={(e) => { e.stopPropagation(); delLayer(l.id); }} className="text-red-300"><Trash2 size={13} /></button>
                </span>
              </div>
            ))}
            {!comp.layers.length && <p className="text-xs text-faint p-2">Add a text, shape or image layer with the buttons above.</p>}
          </div>
        </div>

        {/* canvas */}
        <div className="flex-1 min-w-0 flex flex-col gap-2 min-h-0">
          <div ref={wrap} className="flex-1 min-h-[200px] relative grid place-items-center overflow-hidden glass !p-0">
            <canvas ref={cv} className="checker shadow-xl touch-none" style={{ width: comp.width * fit, height: comp.height * fit, cursor: pick ? "crosshair" : drag.current ? "grabbing" : "default" }}
              onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => { drag.current = null; }} />
            {exact && (
              <div className="absolute inset-0 bg-black/80 grid place-items-center p-6 z-10" onClick={() => setExact(null)}>
                <div className="text-center"><img src={exact} alt="" className="checker max-h-[70vh] max-w-full mx-auto rounded" />
                  <p className="text-xs text-muted mt-2">The engine's own drawing of {fmtTime(t, comp.fps)} — this is what the export contains. Click to close.</p></div>
              </div>
            )}
          </div>
          {(missing > 0 || picError) && <p className="text-xs text-amber-300">{picError ?? `${missing} character(s) can't be drawn with the chosen font and would show as empty boxes.`}</p>}
          {/* transport */}
          <div className="glass px-3 py-2 flex items-center gap-1.5 text-sm">
            <button title="Start" onClick={() => seek(0)} className="p-1.5 rounded-full hover:bg-chip"><SkipBack size={16} /></button>
            <button title="Previous keyframe" onClick={() => jumpKey(-1)} className="p-1.5 rounded-full hover:bg-chip"><Diamond size={13} className="-scale-x-100" /></button>
            <button title="Previous frame (←)" onClick={() => seek(t - dt)} className="p-1.5 rounded-full hover:bg-chip"><StepBack size={16} /></button>
            <button title="Play / pause (Space)" onClick={() => { if (!playing && t >= comp.duration - 1e-3) setT(0); setPlaying(!playing); }} className="w-9 h-9 rounded-full grad-accent text-white grid place-items-center">{playing ? <Pause size={16} /> : <Play size={16} />}</button>
            <button title="Next frame (→)" onClick={() => seek(t + dt)} className="p-1.5 rounded-full hover:bg-chip"><StepForward size={16} /></button>
            <button title="Next keyframe" onClick={() => jumpKey(1)} className="p-1.5 rounded-full hover:bg-chip"><Diamond size={13} /></button>
            <button title="End" onClick={() => seek(comp.duration)} className="p-1.5 rounded-full hover:bg-chip"><SkipForward size={16} /></button>
            <button title="Loop" onClick={() => setLoop(!loop)} className={`p-1.5 rounded-full ${loop ? "text-violet-300 bg-violet-500/15" : "hover:bg-chip text-muted"}`}><Repeat size={16} /></button>
            <span className="font-mono text-xs ml-2">{fmtTime(t, comp.fps)} / {fmtTime(comp.duration, comp.fps)}</span>
            <span className="text-xs text-faint ml-1">frame {Math.round(t * comp.fps)}</span>
          </div>
        </div>

        {/* properties */}
        <div className="glass w-[330px] shrink-0 p-3 overflow-y-auto scroll-thin text-sm">
          {!layer ? <p className="text-muted text-sm">Click a layer on the canvas or in the list to edit it.</p> : (
            <>
            <Props l={layer} t={t} fonts={fonts} images={images} videos={videos} sounds={sounds} dur={comp.duration}
              set={(fn, merge) => updateLayer(layer.id, fn, merge)} />
            {!layer.video && !layer.audio && comp.layers.some((x) => x.type === "video") && (
              <TrackPanel comp={comp} l={layer} t={t} pick={pick} setPick={setPick} pt={trackPt} setPt={setTrackPt}
                onDone={(points) => { updateLayer(layer.id, (x) => applyTrack(x, points)); setTrackPt(null); }} />
            )}
            </>
          )}
        </div>
      </div>

      <Timeline comp={comp} t={t} sel={sel} onSeek={seek} onSelect={setSel}
        onBegin={() => change(compRef.current)}
        onLive={(next) => { compRef.current = next; setCompState(next); setDirty(true); }}
        moveKeys={(l, from, to) => moveKeys(l, from, to)} removeKeys={(l, at) => removeKeysAt(l, at)} />

      {exporting && <ExportDialog comp={comp} onClose={() => setExporting(false)} />}
    </div>
  );
}

/** Motion tracking: the selected layer follows a spot in a video layer. */
function TrackPanel({ comp, l, t, pick, setPick, pt, setPt, onDone }: { comp: MgComp; l: MgLayer; t: number; pick: boolean;
  setPick: (v: boolean) => void; pt: { x: number; y: number; t: number; box: number } | null;
  setPt: (p: { x: number; y: number; t: number; box: number } | null) => void; onDone: (points: [number, number, number][]) => void }) {
  const { notify } = useApp();
  const vids = comp.layers.filter((x) => x.type === "video");
  const [vid, setVid] = useState(vids.at(-1)?.id ?? "");
  const [job, setJob] = useJob((j) => {
    if (j.status === "done") {
      const r = j.result as { points: [number, number, number][]; lost_at: number | null };
      onDone(r.points);
      notify(r.lost_at != null ? `Followed until ${r.lost_at.toFixed(2)}s, then the spot was lost (covered or changed too much). Pick it again there to go on.`
        : `Tracked ${r.points.length} frames — “${l.name}” now follows the spot`, r.lost_at != null ? "info" : "success");
    } else if (j.status === "failed") notify(`Tracking failed: ${j.error}`, "error");
  });
  const v = vids.find((x) => x.id === vid) ?? vids.at(-1);
  return (
    <div className="space-y-1.5 pt-1">
      <div className="text-xs uppercase tracking-wide text-faint">Motion tracking</div>
      <p className="text-[11px] text-faint">Make “{l.name}” follow something in a video: go to the first frame, pick the spot, press Track.</p>
      {vids.length > 1 && <select value={v?.id} onChange={(e) => setVid(e.target.value)} className={`${inp} w-full`}>{vids.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
      <div className="flex items-center gap-1.5">
        <button onClick={() => setPick(!pick)} className={`flex items-center gap-1 px-3 h-8 rounded-full text-xs ${pick ? "grad-accent text-white" : "bg-chip"}`}>
          <Crosshair size={14} /> {pick ? "Click the spot on the video…" : pt ? "Pick again" : "Pick the spot"}</button>
        {pt && <label className="flex items-center gap-1 text-xs text-muted">Box <input type="number" min={16} max={400} step={4} value={pt.box}
          onChange={(e) => setPt({ ...pt, box: Math.max(16, Math.min(400, +e.target.value)) })} className={`${inp} w-16`} /></label>}
      </div>
      {pt && Math.abs(pt.t - t) > 1e-3 && <p className="text-[11px] text-amber-300">The spot was picked at {pt.t.toFixed(2)}s; tracking starts there.</p>}
      <div className="flex items-center gap-2">
        <button disabled={!pt || !v || isActive(job)} onClick={async () => { try { setJob(await Engine.mgTrack(comp, v!.id, pt!.t, pt!.x, pt!.y, pt!.box)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }}
          className="px-4 h-8 rounded-full grad-accent text-white text-xs disabled:opacity-40">Track</button>
        {job && isActive(job) && <button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button>}
      </div>
      {job && isActive(job) && <JobBar j={job} />}
      <p className="text-[11px] text-faint">Box = the size of the spot's square: big enough to hold a clear pattern (a face, a logo, a corner).</p>
    </div>
  );
}

function PresetForm({ comp, onDone }: { comp: MgComp; onDone: () => void }) {
  const { notify } = useApp();
  const [name, setName] = useState(comp.name);
  const [cat, setCat] = useState("custom");
  // preset builder: which texts the preset asks for when it is used, and under what label
  const texts = comp.layers.filter((l) => l.type === "text" && !l.text?.counter);
  const [fields, setFields] = useState(() => texts.map((l) => ({ layer_id: l.id, label: l.name, on: true })));
  return (
    <div className="absolute right-0 top-11 z-30 w-80 glass !bg-panel-strong p-3 space-y-2 text-sm">
      <div className="font-semibold">Save as a reusable preset</div>
      <input value={name} onChange={(e) => setName(e.target.value)} className={`${inp} w-full`} placeholder="Preset name" />
      <select value={cat} onChange={(e) => setCat(e.target.value)} className={`${inp} w-full`}>{CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      {!!fields.length && (
        <div className="space-y-1">
          <div className="text-xs text-muted">Ask for these texts when the preset is used (“Fill in”):</div>
          {fields.map((f, i) => (
            <div key={f.layer_id} className="flex items-center gap-1.5">
              <input type="checkbox" checked={f.on} onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} className="accent-violet-500" />
              <input value={f.label} disabled={!f.on} onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                className={`${inp} flex-1 !h-7 text-xs disabled:opacity-40`} title={texts[i]?.text?.text} />
            </div>))}
        </div>
      )}
      <div className="flex gap-2 justify-end">
        <button onClick={onDone} className="px-3 h-8 rounded-full hover:bg-chip">Cancel</button>
        <button disabled={!name.trim()} onClick={async () => { try { await Engine.mgSavePreset(name, cat, comp, fields.filter((f) => f.on).map(({ layer_id, label }) => ({ layer_id, label }))); notify("Saved to the library", "success"); onDone(); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }}
          className="px-4 h-8 rounded-full grad-accent text-white disabled:opacity-50">Save</button>
      </div>
    </div>
  );
}

type FontLite = { id: string; family: string; style: string; source: string };

/** One animatable value: number (or colour) field + keyframe diamond + the ease of the key at the playhead. */
function Row({ l, p, t, label, set, step = 1, min, max, show = (v: number) => v, read = (v: number) => v, color = false }: {
  l: MgLayer; p: Prop; t: number; label: string; set: (fn: (l: MgLayer) => MgLayer, merge?: string) => void; step?: number;
  min?: number; max?: number; show?: (v: number) => number; read?: (v: number) => number; color?: boolean }) {
  const v = valueAt(l, p, t), k = keyAt(l, p, t), animated = !!l.keys[p]?.length;
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-20 text-muted text-xs">{label}</span>
      {color ? <input type="color" value={v as string} onChange={(e) => set((x) => setValue(x, p, t, e.target.value.toUpperCase()), `${p}`)} className="w-10 h-7 bg-transparent" />
        : <input type="number" step={step} min={min} max={max} value={+show(v as number).toFixed(3)}
          onChange={(e) => { const n = +e.target.value; if (Number.isFinite(n)) set((x) => setValue(x, p, t, read(n)), `${p}`); }} className={`${inp} flex-1 w-0`} />}
      <button title={k ? "Remove the keyframe here" : animated ? "Add a keyframe here" : "Animate: add the first keyframe here"} onClick={() => set((x) => toggleKey(x, p, t))}
        className={`p-1 rounded ${k ? "text-violet-300" : animated ? "text-violet-300/60" : "text-faint hover:text-fg"}`}>
        <Diamond size={14} fill={k ? "currentColor" : "none"} />
      </button>
      {k ? (
        <select title="How it moves from this keyframe to the next" value={k.ease}
          onChange={(e) => set((x) => ({ ...x, keys: { ...x.keys, [p]: x.keys[p]!.map((q) => (q === keyAt(x, p, t) ? { ...q, ease: e.target.value as MgEase, bez: e.target.value === "bezier" ? (q.bez ?? [0.25, 0.1, 0.25, 1]) : q.bez } : q)) } }))}
          className={`${inp} w-[86px] !px-1 text-xs`}>{EASES.map(([e, n]) => <option key={e} value={e}>{n}</option>)}</select>
      ) : <span className="w-[86px]" />}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="space-y-1.5 pb-3 mb-3 border-b border-line last:border-0"><div className="text-xs uppercase tracking-wide text-faint">{title}</div>{children}</div>;
}

function Props({ l, t, fonts, images, videos, sounds, dur, set }: { l: MgLayer; t: number; fonts: FontLite[]; images: { id: string; name: string }[];
  videos: Asset[]; sounds: Asset[]; dur: number;
  set: (fn: (l: MgLayer) => MgLayer, merge?: string) => void }) {
  const tx = l.text, sh = l.shape;
  const st = <K extends keyof NonNullable<MgLayer["text"]>>(k: K, v: NonNullable<MgLayer["text"]>[K]) => set((x) => ({ ...x, text: { ...x.text!, [k]: v } }), `t-${String(k)}`);
  const ss = <K extends keyof NonNullable<MgLayer["shape"]>>(k: K, v: NonNullable<MgLayer["shape"]>[K]) => set((x) => ({ ...x, shape: { ...x.shape!, [k]: v } }), `s-${String(k)}`);
  const bez = (["opacity", "x", "y", "scale_x", "scale_y", "rotation", "rotate_x", "rotate_y", "reveal", "blur", "skew_x", "w", "h", "sweep", "count", "draw_start", "draw_end", "path_pos"] as Prop[]).map((p) => [p, keyAt(l, p, t)] as const).find(([, k]) => k?.ease === "bezier");
  const ct = tx?.counter;
  const sc = <K extends keyof NonNullable<NonNullable<MgLayer["text"]>["counter"]>>(k: K, v: NonNullable<NonNullable<MgLayer["text"]>["counter"]>[K]) =>
    set((x) => ({ ...x, text: { ...x.text!, counter: { ...x.text!.counter!, [k]: v } } }), `c-${String(k)}`);
  const numIn = (label: string, v: number, on: (n: number) => void, step = 1) => (
    <label className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">{label}</span>
      <input type="number" step={step} value={+v.toFixed(3)} onChange={(e) => Number.isFinite(+e.target.value) && on(+e.target.value)} className={`${inp} flex-1 w-0`} /></label>
  );
  return (
    <div>
      <div className="flex items-center gap-2 mb-3"><span className="font-semibold truncate flex-1">{l.name}</span>
        {keyTimes(l).some((k) => Math.abs(k - t) < 1e-3) && <button title="Delete all keyframes of this layer at the playhead" onClick={() => set((x) => removeKeysAt(x, t))}
          className="text-xs text-red-300 flex items-center gap-1"><X size={12} /> keys here</button>}</div>
      {tx && (
        <Section title="Text">
          <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={!!ct} className="accent-violet-500"
            onChange={(e) => set((x) => e.target.checked
              ? { ...x, text: { ...x.text!, counter: { value: 100, decimals: 0, prefix: "", suffix: "", bengali: true, group: true } } }
              : { ...x, text: { ...x.text!, counter: null }, keys: Object.fromEntries(Object.entries(x.keys).filter(([p]) => p !== "count")) })} /> Counting number (animate it with the ◆ next to Number)</label>
          {ct ? (<>
            <Row l={l} p="count" t={t} label="Number" set={set} step={ct.decimals ? 10 ** -ct.decimals : 1} />
            <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Before / after</span>
              <input value={ct.prefix} placeholder="৳" onChange={(e) => sc("prefix", e.target.value)} className={`${inp} w-0 flex-1`} />
              <input value={ct.suffix} placeholder="%" onChange={(e) => sc("suffix", e.target.value)} className={`${inp} w-0 flex-1`} /></div>
            <div className="flex items-center gap-3 text-xs text-muted">
              <label className="flex items-center gap-1">Decimals <input type="number" min={0} max={4} value={ct.decimals} onChange={(e) => sc("decimals", Math.max(0, Math.min(4, Math.round(+e.target.value))))} className={`${inp} w-12`} /></label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={ct.bengali} onChange={(e) => sc("bengali", e.target.checked)} className="accent-violet-500" /> বাংলা digits</label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={ct.group} onChange={(e) => sc("group", e.target.checked)} className="accent-violet-500" /> 1,000</label></div>
          </>) : <textarea value={tx.text} onChange={(e) => st("text", e.target.value)} rows={2} className="w-full bg-black/25 border border-line rounded-lg p-2 outline-none text-[15px]" />
          }
          <select value={tx.font_id ?? ""} onChange={(e) => st("font_id", e.target.value)} className={`${inp} w-full`}>
            {fonts.map((f) => <option key={f.id} value={f.id}>{f.family} {f.style}{f.source === "user" ? " (yours)" : ""}</option>)}
          </select>
          {numIn("Size", tx.size, (n) => st("size", Math.max(4, n)))}
          <Row l={l} p="color" t={t} label="Colour" set={set} color />
          <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Outline</span>
            <input type="number" min={0} value={tx.stroke_width} onChange={(e) => st("stroke_width", Math.max(0, +e.target.value))} className={`${inp} w-16`} />
            <input type="color" value={tx.stroke_color} onChange={(e) => st("stroke_color", e.target.value.toUpperCase())} className="w-10 h-7 bg-transparent" /></div>
          <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Shadow</span>
            <input type="range" min={0} max={1} step={0.05} value={tx.shadow_opacity} onChange={(e) => st("shadow_opacity", +e.target.value)} className="flex-1 accent-violet-500" />
            <input type="number" title="Softness" min={0} value={tx.shadow_blur} onChange={(e) => st("shadow_blur", Math.max(0, +e.target.value))} className={`${inp} w-14`} /></div>
          {numIn("Letter gap", tx.letter_spacing, (n) => st("letter_spacing", n))}
          {numIn("Line height", tx.line_spacing, (n) => st("line_spacing", Math.max(0.6, n)), 0.05)}
          {numIn("Wrap at px", tx.max_width, (n) => st("max_width", Math.max(0, n)), 10)}
          <div className="flex gap-1">{(["left", "center", "right"] as const).map((a) => (
            <button key={a} onClick={() => st("align", a)} className={`flex-1 h-7 rounded-lg text-xs ${tx.align === a ? "grad-accent text-white" : "bg-chip"}`}>{a}</button>))}</div>
        </Section>
      )}
      {sh && (
        <Section title="Shape">
          {sh.kind === "path" ? <LineControls l={l} t={t} set={set} /> : <>
          <div className="flex gap-1">{(["rect", "ellipse", "triangle", "arc"] as const).map((k) => (
            <button key={k} onClick={() => ss("kind", k)} className={`flex-1 h-7 rounded-lg text-xs ${sh.kind === k ? "grad-accent text-white" : "bg-chip"}`}>{k === "rect" ? "Box" : k === "ellipse" ? "Circle" : k === "triangle" ? "Triangle" : "Arc"}</button>))}</div>
          {sh.kind === "arc" && (<>
            <Row l={l} p="sweep" t={t} label="Sweep °" set={set} min={-360} max={360} />
            {numIn("Start °", sh.start_angle ?? -90, (n) => ss("start_angle", n))}
            <p className="text-[11px] text-faint">Filled = pie slice. Not filled = ring of the outline's width (progress ring). −90° = top.</p>
          </>)}
          <Row l={l} p="w" t={t} label="Width" set={set} min={0} />
          <Row l={l} p="h" t={t} label="Height" set={set} min={0} />
          {sh.kind === "rect" && numIn("Corners", sh.radius, (n) => ss("radius", Math.max(0, n)))}
          <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={sh.fill} onChange={(e) => ss("fill", e.target.checked)} className="accent-violet-500" /> Filled</label>
          <Row l={l} p="color" t={t} label="Fill colour" set={set} color />
          <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Outline</span>
            <input type="number" min={0} value={sh.stroke_width} onChange={(e) => ss("stroke_width", Math.max(0, +e.target.value))} className={`${inp} w-16`} />
            <input type="color" value={sh.stroke_color} onChange={(e) => ss("stroke_color", e.target.value.toUpperCase())} className="w-10 h-7 bg-transparent" /></div>
          </>}
        </Section>
      )}
      {tx && !ct && <AnimatorSection l={l} set={set} />}
      {l.image && (
        <Section title="Image / logo">
          <select value={l.image.asset_id} onChange={(e) => set((x) => ({ ...x, image: { asset_id: e.target.value } }))} className={`${inp} w-full`}>
            {images.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            {BUILTIN_IMAGES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
          <p className="text-[11px] text-faint">Your own logo: import its PNG in Assets, then pick it here.</p>
        </Section>
      )}
      {l.video && (
        <Section title="Video">
          <select value={l.video.asset_id} onChange={(e) => set((x) => ({ ...x, video: { ...x.video!, asset_id: e.target.value } }))} className={`${inp} w-full`}>
            {videos.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          {numIn("From (s)", l.video.offset, (n) => set((x) => ({ ...x, video: { ...x.video!, offset: Math.max(0, n) } }), "v-off"), 0.1)}
          <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Volume</span>
            <input type="range" min={0} max={2} step={0.05} value={l.video.volume} onChange={(e) => set((x) => ({ ...x, video: { ...x.video!, volume: +e.target.value } }), "v-vol")} className="flex-1 accent-violet-500" />
            <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" checked={l.video.muted} onChange={(e) => set((x) => ({ ...x, video: { ...x.video!, muted: e.target.checked } }))} className="accent-violet-500" /> Mute</label></div>
          <p className="text-[11px] text-faint">"From" = where in the video file this layer starts playing. The original file is never changed.</p>
        </Section>
      )}
      {l.audio && (
        <Section title="Music / sound">
          <select value={l.audio.asset_id} onChange={(e) => set((x) => ({ ...x, audio: { ...x.audio!, asset_id: e.target.value } }))} className={`${inp} w-full`}>
            {sounds.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          {numIn("From (s)", l.audio.offset, (n) => set((x) => ({ ...x, audio: { ...x.audio!, offset: Math.max(0, n) } }), "a-off"), 0.1)}
          <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Volume</span>
            <input type="range" min={0} max={2} step={0.05} value={l.audio.volume} onChange={(e) => set((x) => ({ ...x, audio: { ...x.audio!, volume: +e.target.value } }), "a-vol")} className="flex-1 accent-violet-500" />
            <span className="text-xs w-10 text-right">{Math.round(l.audio.volume * 100)}%</span></div>
          {numIn("Fade in (s)", l.audio.fade_in, (n) => set((x) => ({ ...x, audio: { ...x.audio!, fade_in: Math.max(0, n) } }), "a-fi"), 0.1)}
          {numIn("Fade out (s)", l.audio.fade_out, (n) => set((x) => ({ ...x, audio: { ...x.audio!, fade_out: Math.max(0, n) } }), "a-fo"), 0.1)}
          <p className="text-[11px] text-faint">Heard in ProRes, WebM and MP4 exports (GIF and PNG have no sound).</p>
        </Section>
      )}
      {l.particles && <ParticlesSection l={l} set={set} />}
      {!l.audio && <>
      <Section title="Transform">
        <Row l={l} p="x" t={t} label="Position X" set={set} />
        <Row l={l} p="y" t={t} label="Position Y" set={set} />
        <Row l={l} p="scale_x" t={t} label="Scale X %" set={set} show={(v) => v * 100} read={(v) => v / 100} />
        <Row l={l} p="scale_y" t={t} label="Scale Y %" set={set} show={(v) => v * 100} read={(v) => v / 100} />
        <Row l={l} p="rotation" t={t} label="Rotation °" set={set} />
        <Row l={l} p="opacity" t={t} label="Opacity %" set={set} min={0} max={100} show={(v) => v * 100} read={(v) => Math.min(1, Math.max(0, v / 100))} />
        <Row l={l} p="skew_x" t={t} label="Skew °" set={set} />
        <Row l={l} p="blur" t={t} label="Blur px" set={set} min={0} />
        <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Anchor</span>
          <input type="number" step={0.05} value={l.transform.anchor_x} onChange={(e) => set((x) => ({ ...x, transform: { ...x.transform, anchor_x: +e.target.value } }), "ax")} className={`${inp} w-16`} />
          <input type="number" step={0.05} value={l.transform.anchor_y} onChange={(e) => set((x) => ({ ...x, transform: { ...x.transform, anchor_y: +e.target.value } }), "ay")} className={`${inp} w-16`} />
          <span className="text-[10px] text-faint">0–1 of the layer</span></div>
      </Section>
      {l.type !== "particles" && (
        <Section title="3D">
          <Row l={l} p="rotate_x" t={t} label="Turn X °" set={set} />
          <Row l={l} p="rotate_y" t={t} label="Turn Y °" set={set} />
          {numIn("Perspective", l.transform.perspective ?? 1500, (n) => set((x) => ({ ...x, transform: { ...x.transform, perspective: Math.max(0, n) } }), "persp"), 50)}
          <p className="text-[11px] text-faint">Turn X tips the layer forward/back, Turn Y swings it left/right. Smaller perspective = stronger depth (0 = flat).</p>
        </Section>
      )}
      <MotionPathSection l={l} t={t} set={set} />
      <EffectsSection l={l} set={set} />
      <Section title="Clipping mask">
        <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={!!l.clip} onChange={(e) => set((x) => ({ ...x, clip: e.target.checked }))} className="accent-violet-500" />
          Show only on the layer below (e.g. a shine over a logo, colour inside text)</label>
      </Section>
      <Section title="Mask reveal">
        <Row l={l} p="reveal" t={t} label="Shown %" set={set} min={0} max={100} show={(v) => v * 100} read={(v) => Math.min(1, Math.max(0, v / 100))} />
        <div className="flex gap-1">{(["left", "right", "up", "down", "center"] as const).map((d) => (
          <button key={d} title={`Wipe from the ${d}`} onClick={() => set((x) => ({ ...x, reveal_dir: d }))} className={`flex-1 h-7 rounded-lg text-xs ${l.reveal_dir === d ? "grad-accent text-white" : "bg-chip"}`}>{d}</button>))}</div>
      </Section>
      </>}
      {bez && (
        <Section title={`Curve of the ${bez[0]} keyframe`}>
          <GraphEditor bez={bez[1]!.bez as [number, number, number, number]} onChange={(b) => set((x) => ({ ...x, keys: { ...x.keys, [bez[0]]: x.keys[bez[0]]!.map((q) =>
            (Math.abs(q.t - t) < 1e-3 ? { ...q, bez: b } : q)) } }), "bez")} />
        </Section>
      )}
      <Section title="Time on screen">
        <div className="flex items-center gap-1.5 text-xs"><span className="w-20 text-muted">From / to (s)</span>
          <input type="number" step={0.1} min={0} max={dur} value={+l.start.toFixed(2)} onChange={(e) => set((x) => ({ ...x, start: Math.max(0, Math.min(+e.target.value, x.end - 0.1)) }), "st")} className={`${inp} w-16`} />
          <input type="number" step={0.1} min={0} max={dur} value={+l.end.toFixed(2)} onChange={(e) => set((x) => ({ ...x, end: Math.min(dur, Math.max(+e.target.value, x.start + 0.1)) }), "en")} className={`${inp} w-16`} /></div>
      </Section>
    </div>
  );
}

const FX_DEFAULT: NonNullable<MgLayer["effects"]> = { glow: { on: false, color: "", radius: 20, strength: 1 },
  shadow: { on: false, color: "#000000", opacity: 0.6, blur: 12, dx: 0, dy: 10 } };

function EffectsSection({ l, set }: { l: MgLayer; set: (fn: (l: MgLayer) => MgLayer, merge?: string) => void }) {
  const fx = l.effects ?? FX_DEFAULT;
  const g = <K extends keyof typeof fx.glow>(k: K, v: (typeof fx.glow)[K]) => set((x) => { const e = x.effects ?? FX_DEFAULT; return { ...x, effects: { ...e, glow: { ...e.glow, [k]: v } } }; }, `g-${String(k)}`);
  const d = <K extends keyof typeof fx.shadow>(k: K, v: (typeof fx.shadow)[K]) => set((x) => { const e = x.effects ?? FX_DEFAULT; return { ...x, effects: { ...e, shadow: { ...e.shadow, [k]: v } } }; }, `d-${String(k)}`);
  const n = (label: string, v: number, on: (n: number) => void, step = 1, min = 0) => (
    <label className="flex items-center gap-1 text-xs text-muted">{label}<input type="number" step={step} min={min} value={+v.toFixed(2)}
      onChange={(e) => Number.isFinite(+e.target.value) && on(Math.max(min, +e.target.value))} className={`${inp} w-14`} /></label>);
  return (
    <Section title="Effects">
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={fx.glow.on} onChange={(e) => g("on", e.target.checked)} className="accent-violet-500" /> Glow</label>
      {fx.glow.on && <div className="flex flex-wrap items-center gap-2 pl-5">
        {n("Size", fx.glow.radius, (v) => g("radius", v))}
        {n("Strength", fx.glow.strength, (v) => g("strength", Math.min(4, v)), 0.1)}
        <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" checked={!fx.glow.color} onChange={(e) => g("color", e.target.checked ? "" : "#FF4FD8")} className="accent-violet-500" /> own colours</label>
        {fx.glow.color && <input type="color" value={fx.glow.color} onChange={(e) => g("color", e.target.value.toUpperCase())} className="w-10 h-7 bg-transparent" />}
      </div>}
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={fx.shadow.on} onChange={(e) => d("on", e.target.checked)} className="accent-violet-500" /> Drop shadow</label>
      {fx.shadow.on && <div className="flex flex-wrap items-center gap-2 pl-5">
        {n("Softness", fx.shadow.blur, (v) => d("blur", v))}
        {n("Opacity %", fx.shadow.opacity * 100, (v) => d("opacity", Math.min(100, v) / 100), 5)}
        {n("X", fx.shadow.dx, (v) => d("dx", v), 1, -500)}
        {n("Y", fx.shadow.dy, (v) => d("dy", v), 1, -500)}
        <input type="color" value={fx.shadow.color} onChange={(e) => d("color", e.target.value.toUpperCase())} className="w-10 h-7 bg-transparent" />
      </div>}
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={!!l.motion_blur} onChange={(e) => set((x) => ({ ...x, motion_blur: e.target.checked }))} className="accent-violet-500" /> Motion blur (fast moves look smooth)</label>
    </Section>
  );
}

function ParticlesSection({ l, set }: { l: MgLayer; set: (fn: (l: MgLayer) => MgLayer, merge?: string) => void }) {
  const p = l.particles!;
  const sp = <K extends keyof typeof p>(k: K, v: (typeof p)[K]) => set((x) => ({ ...x, particles: { ...x.particles!, [k]: v } }), `p-${String(k)}`);
  const n = (label: string, k: "count" | "emit_time" | "emitter_w" | "emitter_h" | "direction" | "spread" | "speed" | "speed_var" | "gravity" | "wind" | "life" | "life_var" | "size" | "size_var" | "size_end" | "spin" | "fade_in" | "fade_out" | "seed",
    step = 1, min = -100000, max = 100000) => (
    <label className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">{label}</span>
      <input type="number" step={step} min={min} max={max} value={+(+p[k]).toFixed(3)} onChange={(e) => Number.isFinite(+e.target.value) && sp(k, Math.min(max, Math.max(min, +e.target.value)))} className={`${inp} flex-1 w-0`} /></label>);
  return (
    <Section title="Particles">
      <div className="flex gap-1">{(["circle", "square", "star", "confetti"] as const).map((k) => (
        <button key={k} onClick={() => sp("shape", k)} className={`flex-1 h-7 rounded-lg text-xs ${p.shape === k ? "grad-accent text-white" : "bg-chip"}`}>{k}</button>))}</div>
      <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Colours</span>
        {p.colors.map((c, i) => <input key={i} type="color" value={c} onChange={(e) => sp("colors", p.colors.map((x, j) => (j === i ? e.target.value.toUpperCase() : x)))} className="w-8 h-7 bg-transparent" />)}
        {p.colors.length < 8 && <button onClick={() => sp("colors", [...p.colors, "#FFFFFF"])} className="text-xs px-2 h-7 rounded-lg bg-chip">+</button>}
        {p.colors.length > 1 && <button onClick={() => sp("colors", p.colors.slice(0, -1))} className="text-xs px-2 h-7 rounded-lg bg-chip">−</button>}</div>
      {n("How many", "count", 10, 1, 2000)}
      {n("Emit for (s)", "emit_time", 0.1, 0, 120)}
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={p.prewarm} onChange={(e) => sp("prewarm", e.target.checked)} className="accent-violet-500" /> Already flowing at the start (snow, rain, backgrounds)</label>
      {n("Area width", "emitter_w", 10, 0, 8192)}
      {n("Area height", "emitter_h", 10, 0, 8192)}
      {n("Direction °", "direction", 5)}
      {n("Spread °", "spread", 5, 0, 360)}
      {n("Speed", "speed", 10, 0, 10000)}
      {n("Speed vary", "speed_var", 0.05, 0, 1)}
      {n("Gravity", "gravity", 10)}
      {n("Wind", "wind", 10)}
      {n("Life (s)", "life", 0.1, 0.05, 120)}
      {n("Life vary", "life_var", 0.05, 0, 0.95)}
      {n("Size", "size", 1, 0.5, 1000)}
      {n("Size vary", "size_var", 0.05, 0, 1)}
      {n("Size at end ×", "size_end", 0.1, 0, 10)}
      {n("Spin °/s", "spin", 10)}
      {n("Fade in", "fade_in", 0.05, 0, 1)}
      {n("Fade out", "fade_out", 0.05, 0, 1)}
      {n("Random seed", "seed", 1, 0, 2147483647)}
      <p className="text-[11px] text-faint">Direction −90° = up, 90° = down. "Emit for 0" = all at once (a burst). Same seed = the same particles every time, in the preview and the export.</p>
    </Section>
  );
}

type SetL = (fn: (l: MgLayer) => MgLayer, merge?: string) => void;
const fieldNum = (label: string, v: number, on: (n: number) => void, step = 1, min = -100000, max = 100000) => (
  <label className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">{label}</span>
    <input type="number" step={step} min={min} max={max} value={+v.toFixed(3)} onChange={(e) => Number.isFinite(+e.target.value) && on(Math.min(max, Math.max(min, +e.target.value)))} className={`${inp} flex-1 w-0`} /></label>);

/** Line shapes, as points from 0 to 1 of the shape's width and height. */
const LINES: Record<string, [number, number][]> = {
  straight: [[0.03, 0.5], [0.97, 0.5]],
  curve: [[0.03, 0.85], [0.5, 0.1], [0.97, 0.7]],
  wave: [[0.02, 0.5], [0.2, 0.15], [0.4, 0.85], [0.6, 0.15], [0.8, 0.85], [0.98, 0.5]],
  zigzag: [[0.02, 0.8], [0.2, 0.2], [0.4, 0.8], [0.6, 0.2], [0.8, 0.8], [0.98, 0.2]],
  swoosh: [[0.02, 0.55], [0.35, 0.8], [0.7, 0.6], [0.98, 0.25]],
  circle: [[0.5, 0.04], [0.96, 0.5], [0.5, 0.96], [0.04, 0.5]],
  check: [[0.08, 0.55], [0.38, 0.88], [0.94, 0.08]],
};
const ptsText = (pts: [number, number][], d = 3) => pts.map(([x, y]) => `${+x.toFixed(d)},${+y.toFixed(d)}`).join("  ");
const parsePts = (s: string): [number, number][] | null => {
  const pts = s.trim().split(/\s+/).map((q) => q.split(",").map(Number)).filter((q) => q.length === 2 && q.every(Number.isFinite)) as [number, number][];
  return pts.length >= 2 ? pts : null;
};

function LineControls({ l, t, set }: { l: MgLayer; t: number; set: SetL }) {
  const sh = l.shape!;
  const ss = <K extends keyof MgShape>(k: K, v: MgShape[K]) => set((x) => ({ ...x, shape: { ...x.shape!, [k]: v } }), `s-${String(k)}`);
  const [txt, setTxt] = useState(ptsText(sh.points ?? []));
  useEffect(() => setTxt(ptsText(sh.points ?? [])), [l.id, sh.points]);
  return (<>
    <div className="flex flex-wrap gap-1">{Object.keys(LINES).map((k) => (
      <button key={k} onClick={() => set((x) => ({ ...x, shape: { ...x.shape!, points: LINES[k], closed: k === "circle", smooth: !["zigzag", "check", "straight"].includes(k) } }))}
        className="px-2 h-7 rounded-lg text-xs bg-chip hover:brightness-125">{k}</button>))}</div>
    <div className="flex gap-1">{(["none", "end", "both"] as const).map((a) => (
      <button key={a} onClick={() => ss("arrow", a)} className={`flex-1 h-7 rounded-lg text-xs ${(sh.arrow ?? "none") === a ? "grad-accent text-white" : "bg-chip"}`}>{a === "none" ? "No arrow" : a === "end" ? "Arrow →" : "Arrows ↔"}</button>))}</div>
    <Row l={l} p="draw_start" t={t} label="Draw from %" set={set} min={0} max={100} show={(v) => v * 100} read={(v) => Math.min(1, Math.max(0, v / 100))} />
    <Row l={l} p="draw_end" t={t} label="Draw to %" set={set} min={0} max={100} show={(v) => v * 100} read={(v) => Math.min(1, Math.max(0, v / 100))} />
    <button onClick={() => set((x) => ({ ...x, keys: { ...x.keys, draw_start: [], draw_end: [{ t, v: 0, ease: "in_out" }, { t: Math.min(x.end, t + 1), v: 1, ease: "linear" }] } }))}
      className="w-full h-7 rounded-lg text-xs bg-chip hover:brightness-125">Draw on from the playhead (1 s)</button>
    <Row l={l} p="w" t={t} label="Width" set={set} min={0} />
    <Row l={l} p="h" t={t} label="Height" set={set} min={0} />
    <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Line</span>
      <input type="number" min={0} value={sh.stroke_width} onChange={(e) => ss("stroke_width", Math.max(0, +e.target.value))} className={`${inp} w-16`} />
      <input type="color" value={sh.stroke_color} onChange={(e) => ss("stroke_color", e.target.value.toUpperCase())} className="w-10 h-7 bg-transparent" /></div>
    <div className="flex items-center gap-3 text-xs text-muted">
      <label className="flex items-center gap-1"><input type="checkbox" checked={sh.smooth ?? true} onChange={(e) => ss("smooth", e.target.checked)} className="accent-violet-500" /> Smooth</label>
      <label className="flex items-center gap-1"><input type="checkbox" checked={!!sh.closed} onChange={(e) => ss("closed", e.target.checked)} className="accent-violet-500" /> Closed loop</label></div>
    <input value={txt} onChange={(e) => { setTxt(e.target.value); const q = parsePts(e.target.value); if (q) ss("points", q); }} title="Points: x,y from 0 to 1 of the width and height"
      className={`${inp} w-full font-mono text-xs`} />
    <p className="text-[11px] text-faint">Pick a line, then animate "Draw to" (0 → 100%) to draw it on, or "Draw from" to wipe it away. Points are x,y from 0 to 1.</p>
  </>);
}

const ANIM_DEFAULT: MgAnimator = { on: false, by: "letter", order: "forward", stagger: 0.05, duration: 0.5, delay: 0, ease: "out", exit: false,
  opacity: 0, dx: 0, dy: 40, scale: 1, rotation: 0, blur: 0 };
/** Ready-made letter animations. */
const ANIM_STYLES: [string, Partial<MgAnimator>][] = [
  ["Rise", { opacity: 0, dx: 0, dy: 60, scale: 1, rotation: 0, blur: 0, ease: "out", stagger: 0.05, duration: 0.5 }],
  ["Pop", { opacity: 0, dx: 0, dy: 0, scale: 0, rotation: 0, blur: 0, ease: "back", stagger: 0.05, duration: 0.45 }],
  ["Blur in", { opacity: 0, dx: 0, dy: 0, scale: 1.15, rotation: 0, blur: 18, ease: "out", stagger: 0.06, duration: 0.6 }],
  ["Drop", { opacity: 0, dx: 0, dy: -120, scale: 1, rotation: 0, blur: 0, ease: "back", stagger: 0.06, duration: 0.55 }],
  ["Spin", { opacity: 0, dx: 0, dy: 0, scale: 0.3, rotation: -180, blur: 0, ease: "out", stagger: 0.05, duration: 0.6 }],
  ["Slide", { opacity: 0, dx: 80, dy: 0, scale: 1, rotation: 0, blur: 6, ease: "out", stagger: 0.04, duration: 0.5 }],
  ["Typewriter", { opacity: 0, dx: 0, dy: 0, scale: 1, rotation: 0, blur: 0, ease: "linear", stagger: 0.07, duration: 0.02 }],
];

function AnimatorSection({ l, set }: { l: MgLayer; set: SetL }) {
  const an = { ...ANIM_DEFAULT, ...(l.text!.animator ?? {}) };
  const sa = (v: Partial<MgAnimator>, m = "anim") => set((x) => ({ ...x, text: { ...x.text!, animator: { ...ANIM_DEFAULT, ...(x.text!.animator ?? {}), ...v } } }), m);
  const chips = <K extends keyof MgAnimator>(k: K, opts: [MgAnimator[K], string][]) => (
    <div className="flex gap-1">{opts.map(([v, n]) => (
      <button key={String(v)} onClick={() => sa({ [k]: v } as Partial<MgAnimator>)} className={`flex-1 h-7 rounded-lg text-xs ${an[k] === v ? "grad-accent text-white" : "bg-chip"}`}>{n}</button>))}</div>);
  return (
    <Section title="Animate letters">
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={an.on} onChange={(e) => sa({ on: e.target.checked })} className="accent-violet-500" />
        Each letter (or word) comes in one after another</label>
      {an.on && <>
        <div className="flex flex-wrap gap-1">{ANIM_STYLES.map(([n, v]) => (
          <button key={n} onClick={() => sa(v)} className="px-2 h-7 rounded-lg text-xs bg-chip hover:brightness-125">{n}</button>))}</div>
        {chips("by", [["letter", "Letters"], ["word", "Words"]])}
        {chips("order", [["forward", "→"], ["backward", "←"], ["center", "Middle out"], ["random", "Random"]])}
        <div className="flex items-center gap-1.5"><span className="w-20 text-muted text-xs">Ease</span>
          <select value={an.ease} onChange={(e) => sa({ ease: e.target.value as MgAnimator["ease"] })} className={`${inp} flex-1`}>
            {([["out", "Ease out"], ["in_out", "Ease in-out"], ["in", "Ease in"], ["linear", "Linear"], ["back", "Overshoot"]] as const).map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></div>
        {fieldNum("Each after (s)", an.stagger, (n) => sa({ stagger: n }), 0.01, 0, 5)}
        {fieldNum("Each takes (s)", an.duration, (n) => sa({ duration: n }), 0.05, 0.02, 20)}
        {fieldNum("Wait (s)", an.delay, (n) => sa({ delay: n }), 0.1, 0, 120)}
        <div className="text-[11px] text-faint pt-1">Each letter starts from:</div>
        {fieldNum("Opacity %", an.opacity * 100, (n) => sa({ opacity: n / 100 }), 5, 0, 100)}
        {fieldNum("Move X", an.dx, (n) => sa({ dx: n }), 5)}
        {fieldNum("Move Y", an.dy, (n) => sa({ dy: n }), 5)}
        {fieldNum("Scale %", an.scale * 100, (n) => sa({ scale: n / 100 }), 5, 0, 2000)}
        {fieldNum("Rotation °", an.rotation, (n) => sa({ rotation: n }), 5)}
        {fieldNum("Blur px", an.blur, (n) => sa({ blur: n }), 1, 0, 200)}
        <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={an.exit} onChange={(e) => sa({ exit: e.target.checked })} className="accent-violet-500" />
          Also leave the same way at the end</label>
        <p className="text-[11px] text-faint">Bangla conjuncts (ক্ষ, স্ব…) stay whole: a letter here is a whole cluster with its vowel signs.</p>
      </>}
    </Section>
  );
}

/** Ready-made paths around the layer's position (composition pixels). */
const PATHS: Record<string, (x: number, y: number) => [number, number][]> = {
  arc: (x, y) => [[x - 500, y + 200], [x, y - 200], [x + 500, y + 200]],
  "s-curve": (x, y) => [[x - 600, y + 250], [x - 250, y - 250], [x + 250, y + 250], [x + 600, y - 250]],
  wave: (x, y) => [[x - 700, y], [x - 420, y - 160], [x - 140, y + 160], [x + 140, y - 160], [x + 420, y + 160], [x + 700, y]],
  loop: (x, y) => [[x - 600, y + 150], [x - 100, y + 150], [x + 100, y - 200], [x - 150, y - 250], [x - 150, y + 50], [x + 600, y + 150]],
  straight: (x, y) => [[x - 600, y], [x + 600, y]],
};

function MotionPathSection({ l, t, set }: { l: MgLayer; t: number; set: SetL }) {
  const mp = l.motion_path;
  const [txt, setTxt] = useState(ptsText(mp?.points ?? [], 0));
  useEffect(() => setTxt(ptsText(mp?.points ?? [], 0)), [l.id, mp?.points]);
  const turnOn = (name: string) => set((x) => {
    const px = num(x, "x", t), py = num(x, "y", t);
    const keys = x.keys.path_pos?.length ? x.keys : { ...x.keys, path_pos: [{ t: x.start, v: 0, ease: "in_out" as MgEase }, { t: x.end, v: 1, ease: "linear" as MgEase }] };
    return { ...x, keys, motion_path: { on: true, points: PATHS[name](px, py), smooth: name !== "straight", orient: x.motion_path?.orient ?? false, pos: 0 } };
  });
  return (
    <Section title="Move along a path">
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={!!mp?.on}
        onChange={(e) => (e.target.checked ? (mp?.points.length ?? 0) >= 2 ? set((x) => ({ ...x, motion_path: { ...x.motion_path!, on: true } })) : turnOn("arc")
          : set((x) => ({ ...x, motion_path: { ...x.motion_path!, on: false } })))} className="accent-violet-500" /> Follow a curved path (instead of Position X/Y)</label>
      {mp?.on && <>
        <div className="flex flex-wrap gap-1">{Object.keys(PATHS).map((k) => (
          <button key={k} onClick={() => turnOn(k)} className="px-2 h-7 rounded-lg text-xs bg-chip hover:brightness-125">{k}</button>))}</div>
        <Row l={l} p="path_pos" t={t} label="Along %" set={set} min={0} max={100} show={(v) => v * 100} read={(v) => Math.min(1, Math.max(0, v / 100))} />
        <div className="flex items-center gap-3 text-xs text-muted">
          <label className="flex items-center gap-1"><input type="checkbox" checked={mp.smooth} onChange={(e) => set((x) => ({ ...x, motion_path: { ...x.motion_path!, smooth: e.target.checked } }))} className="accent-violet-500" /> Smooth</label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={mp.orient} onChange={(e) => set((x) => ({ ...x, motion_path: { ...x.motion_path!, orient: e.target.checked } }))} className="accent-violet-500" /> Turn with the path</label></div>
        <input value={txt} onChange={(e) => { setTxt(e.target.value); const q = parsePts(e.target.value); if (q) set((x) => ({ ...x, motion_path: { ...x.motion_path!, points: q } }), "mp-pts"); }}
          title="Points: x,y in pixels" className={`${inp} w-full font-mono text-xs`} />
        <p className="text-[11px] text-faint">Drag the blue dots on the picture to shape the path, or drag the layer to move the whole path. "Along" 0 → 100% is the trip (animate it with ◆).</p>
      </>}
    </Section>
  );
}
