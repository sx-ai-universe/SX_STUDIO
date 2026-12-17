import { Eye, EyeOff, Film, FolderOpen, Image as ImageIcon, Layers as LayersIcon, Music, Plus, Trash2, Type } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isActive, useJob } from "../../hooks/useJob";
import { Engine, mediaUrl, renderCue, type Asset, type CapLayer, type FontInfo, type ImportResult } from "../../services/engine";
import { useApp } from "../../stores/app";

/** Extra layers in Caption Studio: videos (motion graphics, B-roll), pictures, sounds and text on the video.
 *  They are drawn exactly where the export puts them (engine captions/layers.py). */

const uid = () => Math.random().toString(36).slice(2, 10);
const ICON = { video: Film, image: ImageIcon, audio: Music, text: Type } as const;
const tc = (s: number) => `${Math.floor(s / 60).toString().padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`;
const visual = (l: CapLayer) => l.kind !== "audio";

/** A new layer with sensible defaults: videos fill the frame (motion graphics are made at the video's size), pictures
 *  sit small in the middle, text in its natural size, everything from the playhead on. */
export function newLayer(p: Partial<CapLayer> & Pick<CapLayer, "kind" | "name">, at: number, total: number, length?: number | null): CapLayer {
  const len = Math.max(0.5, length ?? (p.kind === "text" || p.kind === "image" ? 4 : 5));
  const start = Math.min(Math.max(0, at), Math.max(0, total - 0.5));
  return {
    id: uid(), src_in: 0, x: 0.5, y: p.kind === "text" ? 0.3 : 0.5, w: p.kind === "video" ? 1 : p.kind === "image" ? 0.3 : null,
    opacity: 1, volume: 1, ...p, start, end: Math.min(total, start + len),
    ...(p.kind === "text" ? { text: p.text ?? "Your text", style: { size: 60, color: "#ffffff", stroke_width: 3, stroke_color: "#000000", ...p.style } } : {}),
  } as CapLayer;
}

/** The text layer's own picture, drawn by the engine (Bangla through HarfBuzz) at the video's size. */
function useTextImage(l: CapLayer, W: number, H: number) {
  const [img, setImg] = useState<{ url: string; w: number; h: number } | null>(null);
  const key = l.kind === "text" ? JSON.stringify([l.text, l.style, W, H]) : "";
  useEffect(() => {
    if (!key) return;
    let stop = false;
    const t = setTimeout(() => {
      renderCue(l.text || " ", { max_width: 0.95, ...l.style }, W, H).then((r) => {
        const im = new Image();
        im.onload = () => { if (!stop) setImg({ url: r.url, w: im.naturalWidth, h: im.naturalHeight }); };
        im.src = r.url;
      }).catch(() => { if (!stop) setImg(null); });
    }, 150);
    return () => { stop = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return img;
}

type Rect = { x: number; y: number; w: number; h: number };

/** One layer on the preview: drag to move, drag the corner to resize. Media plays in step with the video. */
function OnPicture({ l, asset, rect, W, H, time, playing, selected, onSelect, onChange }: {
  l: CapLayer; asset?: Asset; rect: Rect; W: number; H: number; time: number; playing: boolean; selected: boolean;
  onSelect: () => void; onChange: (patch: Partial<CapLayer>, key: string) => void;
}) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const text = useTextImage(l, W, H);
  const on = !l.hidden && time >= l.start && time < l.end;
  const src = asset ? mediaUrl(l.kind === "image" ? asset.urls.original : asset.playable ? asset.urls.original : asset.urls.proxy) : undefined;

  // keep sound / video in step with the main video
  useEffect(() => {
    const m = media.current;
    if (!m) return;
    m.volume = Math.min(1, l.volume);
    m.muted = l.volume === 0;
    if (!on) { if (!m.paused) m.pause(); return; }
    const want = time - l.start + l.src_in;
    if (Math.abs(m.currentTime - want) > (playing ? 0.35 : 0.04)) m.currentTime = want;
    if (playing && m.paused) m.play().catch(() => undefined);
    if (!playing && !m.paused) m.pause();
  }, [time, playing, on, l.start, l.src_in, l.volume]);

  if (l.kind === "audio") return src ? <audio ref={media} src={src} preload="auto" /> : null;
  if (!rect.w) return null;
  const naturalW = l.kind === "text" && text ? text.w / W : 0.3;
  const w = (l.w ?? naturalW) * rect.w;

  const drag = (e: React.PointerEvent, mode: "move" | "size") => {
    e.preventDefault(); e.stopPropagation(); onSelect();
    const x0 = e.clientX, y0 = e.clientY, lx = l.x, ly = l.y, lw = l.w ?? naturalW;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / rect.w, dy = (ev.clientY - y0) / rect.h;
      if (mode === "move") onChange({ x: +(lx + dx).toFixed(4), y: +(ly + dy).toFixed(4) }, `move:${l.id}`);
      else onChange({ w: +Math.max(0.02, lw + dx * 2).toFixed(4) }, `size:${l.id}`);   // grows around its centre
    };
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
  };

  return (
    <div className={`absolute ${on ? "" : "hidden"} ${selected ? "outline outline-2 outline-violet-400" : "hover:outline hover:outline-1 hover:outline-violet-300/60"} cursor-move select-none`}
      style={{ left: rect.x + l.x * rect.w, top: rect.y + l.y * rect.h, width: w, transform: "translate(-50%,-50%)", opacity: l.opacity }}
      onPointerDown={(e) => drag(e, "move")} title={`${l.name} — drag to move, drag the corner to resize`}>
      {l.kind === "video" && (src
        ? <video ref={media} src={src} className="block w-full pointer-events-none" playsInline preload="auto" />
        : <div className="aspect-video grid place-items-center bg-violet-500/20 border border-dashed border-violet-300 text-[11px] text-violet-100 p-1 text-center">{l.name}<br />(shown in the export)</div>)}
      {l.kind === "image" && src && <img src={src} alt="" draggable={false} className="block w-full pointer-events-none" />}
      {l.kind === "text" && text && <img src={text.url} alt="" draggable={false} className="block w-full pointer-events-none" />}
      {selected && <span onPointerDown={(e) => drag(e, "size")} title="Drag to resize"
        className="absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-sm bg-violet-400 border border-white cursor-nwse-resize" />}
    </div>
  );
}

export function LayersOnPicture(p: { layers: CapLayer[]; assets: Asset[]; rect: Rect; W: number; H: number; time: number; playing: boolean;
  selected: string | null; onSelect: (id: string) => void; onChange: (id: string, patch: Partial<CapLayer>, key: string) => void }) {
  return <>{p.layers.map((l) => (
    <OnPicture key={l.id} l={l} asset={p.assets.find((a) => a.id === l.asset_id)} rect={p.rect} W={p.W} H={p.H} time={p.time}
      playing={p.playing} selected={p.selected === l.id} onSelect={() => p.onSelect(l.id)} onChange={(x, k) => p.onChange(l.id, x, k)} />
  ))}</>;
}

/** The time bar of one layer: drag the middle to move it, the edges to make it start / end earlier or later. */
function Lane({ l, total, time, onChange }: { l: CapLayer; total: number; time: number; onChange: (p: Partial<CapLayer>, key: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = (e: React.PointerEvent, mode: "move" | "start" | "end") => {
    e.preventDefault(); e.stopPropagation();
    const box = ref.current!.getBoundingClientRect(), x0 = e.clientX, s0 = l.start, e0 = l.end;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const d = ((ev.clientX - x0) / box.width) * total;
      const r = (v: number) => Math.round(v * 1000) / 1000;
      if (mode === "move") { const s = Math.min(Math.max(0, s0 + d), total - (e0 - s0)); onChange({ start: r(s), end: r(s + e0 - s0) }, `time:${l.id}`); }
      else if (mode === "start") onChange({ start: r(Math.min(Math.max(0, s0 + d), e0 - 0.1)), src_in: r(Math.max(0, l.src_in + (Math.max(0, s0 + d) - s0))) }, `time:${l.id}`);
      else onChange({ end: r(Math.max(Math.min(total, e0 + d), s0 + 0.1)) }, `time:${l.id}`);
    };
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
  };
  return (
    <div ref={ref} className="relative h-5 rounded bg-black/30">
      <div className="absolute top-0 bottom-0 w-px bg-rose-400 pointer-events-none z-10" style={{ left: `${(time / total) * 100}%` }} />
      <div className="absolute top-0.5 bottom-0.5 rounded bg-violet-500/60 border border-violet-300/60 cursor-grab"
        style={{ left: `${(l.start / total) * 100}%`, width: `${Math.max(0.4, ((l.end - l.start) / total) * 100)}%` }}
        onPointerDown={(e) => drag(e, "move")} title={`${tc(l.start)} → ${tc(l.end)} — drag to move`}>
        <span className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-white/40 rounded-l" onPointerDown={(e) => drag(e, "start")} />
        <span className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-white/40 rounded-r" onPointerDown={(e) => drag(e, "end")} />
      </div>
    </div>
  );
}

const Slider = ({ label, v, set, min, max, step, fmt }: { label: string; v: number; set: (v: number) => void; min: number; max: number; step: number; fmt: (v: number) => string }) => (
  <label className="flex items-center gap-2 text-xs"><span className="w-16 text-muted shrink-0">{label}</span>
    <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => set(+e.target.value)} className="flex-1 accent-violet-500 min-w-0" />
    <span className="w-11 text-right tabular-nums text-muted">{fmt(v)}</span></label>
);

/** Layers panel under the timeline: add text / files, and every control for each layer. */
export function LayersPanel({ layers, assets, fonts, total, time, selected, onSelect, onChange, onAdd, onRemove, onReloadAssets }: {
  layers: CapLayer[]; assets: Asset[]; fonts: FontInfo[]; total: number; time: number; selected: string | null;
  onSelect: (id: string | null) => void; onChange: (id: string, patch: Partial<CapLayer>, key?: string) => void;
  onAdd: (l: CapLayer) => void; onRemove: (id: string) => void; onReloadAssets: () => void;
}) {
  const { notify } = useApp();
  const [open, setOpen] = useState(true);
  const [job, setJob] = useJob((j) => {
    onReloadAssets();
    if (j.status !== "done") { notify(`Could not add the file: ${j.error ?? j.status}`, "error"); return; }
    const r = j.result as ImportResult;
    const got = [...r.imported, ...r.updated] as { id: string; name: string; kind?: string }[];
    got.forEach((it) => addAsset(it.id, it.name, it.kind));
    if (!got.length) notify(r.errors[0]?.reason ?? r.skipped[0]?.reason ?? "Nothing was added", "error");
  });
  const addAsset = (id: string, name: string, kind?: string, path?: string) => {
    const a = assets.find((x) => x.id === id);
    const k = (kind ?? a?.kind) === "image" ? "image" : (kind ?? a?.kind) === "audio" ? "audio" : "video";
    onAdd(newLayer({ kind: k, name, asset_id: id, path: path ?? a?.path }, time, total, k === "image" ? null : a?.duration));
  };
  // a freshly imported file has no path in the import result: fill it in once the library knows it
  useEffect(() => {
    for (const l of layers) if (!l.path && l.asset_id) { const a = assets.find((x) => x.id === l.asset_id); if (a) onChange(l.id, { path: a.path, end: l.kind !== "image" && a.duration ? Math.min(total, l.start + a.duration) : l.end }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assets, layers]);
  const pickFiles = async () => {
    if (!window.sx) { notify("Choose a file from your library below — the desktop app opens a file picker.", "info"); return; }
    const paths = await window.sx.pickFiles();
    if (paths.length) try { setJob(await Engine.importAssets(paths)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };

  return (
    <div className="mt-2 rounded-xl border border-line bg-black/15">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button className="font-semibold text-sm flex items-center gap-1.5" onClick={() => setOpen((v) => !v)} title="Show / hide the layers">
          <LayersIcon size={15} className="text-violet-400" /> Layers <span className="text-muted font-normal">({layers.length})</span></button>
        <span className="text-[11px] text-faint hidden 2xl:inline">Videos, pictures, sounds and text on your video — drag them on the picture, resize from the corner</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button className="px-2.5 h-7 rounded-full bg-chip text-xs flex items-center gap-1" onClick={() => { const l = newLayer({ kind: "text", name: "Text" }, time, total); onAdd(l); onSelect(l.id); setOpen(true); }}><Plus size={13} /> Text</button>
          <button className="px-2.5 h-7 rounded-full bg-chip text-xs flex items-center gap-1" disabled={isActive(job)} onClick={pickFiles}><FolderOpen size={13} /> {isActive(job) ? "Adding…" : "File…"}</button>
          <select value="" onChange={(e) => { const a = assets.find((x) => x.id === e.target.value); if (a) addAsset(a.id, a.name, a.kind, a.path); setOpen(true); }}
            className="bg-chip rounded-full px-2 h-7 text-xs outline-none max-w-[160px]" title="Add a file from your Assets library">
            <option value="">+ From library…</option>
            {assets.filter((a) => a.status === "ok").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      </div>
      {open && layers.length > 0 && (
        <div className="max-h-[34vh] overflow-y-auto scroll-thin px-3 pb-3 space-y-2">
          {layers.map((l) => {
            const Icon = ICON[l.kind];
            const sel = selected === l.id;
            const set = (p: Partial<CapLayer>, key?: string) => onChange(l.id, p, key);
            return (
              <div key={l.id} className={`rounded-lg p-2 ${sel ? "bg-violet-500/15 ring-1 ring-violet-400/60" : "bg-chip"}`} onClick={() => onSelect(l.id)}>
                <div className="flex items-center gap-2">
                  <Icon size={14} className="text-violet-300 shrink-0" />
                  <span className="text-sm truncate flex-1 min-w-0" title={l.path ?? l.name}>{l.kind === "text" ? (l.text || "Text") : l.name}</span>
                  <span className="text-[11px] tabular-nums text-muted">{tc(l.start)} → {tc(l.end)}</span>
                  <button className="text-[11px] px-2 h-6 rounded-full bg-black/30" title="Start here (playhead)" onClick={(e) => { e.stopPropagation(); const len = l.end - l.start; set({ start: +time.toFixed(3), end: +Math.min(total, time + len).toFixed(3) }); }}>Start here</button>
                  <button className="text-[11px] px-2 h-6 rounded-full bg-black/30" title="End here (playhead)" onClick={(e) => { e.stopPropagation(); if (time > l.start + 0.1) set({ end: +time.toFixed(3) }); }}>End here</button>
                  <button title={l.hidden ? "Show" : "Hide"} onClick={(e) => { e.stopPropagation(); set({ hidden: !l.hidden }); }}>{l.hidden ? <EyeOff size={14} className="text-muted" /> : <Eye size={14} />}</button>
                  <button title="Remove this layer" onClick={(e) => { e.stopPropagation(); onRemove(l.id); }}><Trash2 size={14} className="text-rose-300" /></button>
                </div>
                <div className="mt-1.5"><Lane l={l} total={total} time={time} onChange={set} /></div>
                {sel && (
                  <div className="grid gap-x-4 gap-y-1.5 mt-2 sm:grid-cols-2" onClick={(e) => e.stopPropagation()}>
                    {l.kind === "text" && (<>
                      <textarea value={l.text ?? ""} onChange={(e) => set({ text: e.target.value }, `text:${l.id}`)} rows={2}
                        className="sm:col-span-2 bg-black/30 rounded-lg px-2 py-1 text-sm outline-none resize-y" placeholder="Write your text" />
                      <label className="flex items-center gap-2 text-xs"><span className="w-16 text-muted shrink-0">Font</span>
                        <select value={l.style?.font_id ?? ""} onChange={(e) => set({ style: { ...l.style, font_id: e.target.value || undefined } })} className="flex-1 min-w-0 bg-black/30 rounded px-2 h-7 outline-none">
                          <option value="">Same as captions</option>
                          {fonts.map((f) => <option key={f.id} value={f.id}>{f.family} {f.style}</option>)}
                        </select></label>
                      <label className="flex items-center gap-2 text-xs"><span className="w-16 text-muted shrink-0">Colour</span>
                        <input type="color" value={l.style?.color ?? "#ffffff"} onChange={(e) => set({ style: { ...l.style, color: e.target.value } }, `color:${l.id}`)} className="w-8 h-6 bg-transparent" />
                        <span className="text-muted">Outline</span>
                        <input type="color" value={l.style?.stroke_color ?? "#000000"} onChange={(e) => set({ style: { ...l.style, stroke_color: e.target.value } }, `scolor:${l.id}`)} className="w-8 h-6 bg-transparent" />
                        <input type="range" min={0} max={12} step={1} value={l.style?.stroke_width ?? 0} onChange={(e) => set({ style: { ...l.style, stroke_width: +e.target.value } }, `sw:${l.id}`)} className="flex-1 accent-violet-500 min-w-0" /></label>
                      <Slider label="Text size" v={l.style?.size ?? 60} set={(v) => set({ style: { ...l.style, size: v }, w: null }, `tsize:${l.id}`)} min={12} max={240} step={1} fmt={(v) => `${v}`} />
                    </>)}
                    {visual(l) && <Slider label="Size" v={Math.round((l.w ?? 0.3) * 100)} set={(v) => set({ w: v / 100 }, `w:${l.id}`)} min={2} max={200} step={1} fmt={(v) => `${v}%`} />}
                    {visual(l) && <Slider label="Opacity" v={Math.round(l.opacity * 100)} set={(v) => set({ opacity: v / 100 }, `op:${l.id}`)} min={0} max={100} step={1} fmt={(v) => `${v}%`} />}
                    {visual(l) && <Slider label="Left / right" v={Math.round(l.x * 100)} set={(v) => set({ x: v / 100 }, `x:${l.id}`)} min={-20} max={120} step={1} fmt={(v) => `${v}%`} />}
                    {visual(l) && <Slider label="Up / down" v={Math.round(l.y * 100)} set={(v) => set({ y: v / 100 }, `y:${l.id}`)} min={-20} max={120} step={1} fmt={(v) => `${v}%`} />}
                    {(l.kind === "audio" || l.kind === "video") && <Slider label="Volume" v={Math.round(l.volume * 100)} set={(v) => set({ volume: v / 100 }, `vol:${l.id}`)} min={0} max={200} step={1} fmt={(v) => (v ? `${v}%` : "Mute")} />}
                    {visual(l) && <div className="flex gap-1.5 text-[11px]">
                      <button className="px-2 h-6 rounded-full bg-black/30" onClick={() => set({ x: 0.5, y: 0.5 })}>Centre</button>
                      {l.kind !== "text" && <button className="px-2 h-6 rounded-full bg-black/30" onClick={() => set({ x: 0.5, y: 0.5, w: 1 })}>Fill the frame</button>}
                      <button className="px-2 h-6 rounded-full bg-black/30" onClick={() => set({ start: 0, end: total })}>Whole video</button>
                    </div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
