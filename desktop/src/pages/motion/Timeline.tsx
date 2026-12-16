import { ZoomIn } from "lucide-react";
import { useRef, useState } from "react";
import type { MgComp, MgLayer } from "../../services/engine";
import { keyTimes } from "./model";

type Drag = { kind: "seek" } | { kind: "move" | "start" | "end"; id: string; x0: number; s0: number; e0: number }
  | { kind: "key"; id: string; x0: number; from: number; base: MgComp };

/** Layers as bars (drag to move, drag the ends to trim), their keyframes as diamonds (drag to retime, right-click to
 *  delete), a ruler to scrub. Top layer first, as in the layer list. */
export function Timeline({ comp, t, sel, onSeek, onSelect, onBegin, onLive, moveKeys, removeKeys }: {
  comp: MgComp; t: number; sel: string | null; onSeek: (t: number) => void; onSelect: (id: string) => void;
  onBegin: () => void; onLive: (c: MgComp) => void;
  moveKeys: (l: MgLayer, from: number, to: number) => MgLayer; removeKeys: (l: MgLayer, at: number) => MgLayer }) {
  const [zoom, setZoom] = useState(120);       // pixels per second
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const width = Math.max(comp.duration * zoom, 200);
  const snap = (x: number) => Math.round(x * comp.fps) / comp.fps;
  const timeAt = (clientX: number) => {
    const r = area.current!.getBoundingClientRect();
    return Math.min(comp.duration, Math.max(0, (clientX - r.left + area.current!.scrollLeft) / zoom));
  };
  const step = zoom >= 240 ? 0.25 : zoom >= 100 ? 0.5 : zoom >= 40 ? 1 : 5;
  const ticks: number[] = [];
  for (let s = 0; s <= comp.duration + 1e-6; s += step) ticks.push(+s.toFixed(3));

  const begin = (e: React.PointerEvent, d: Drag) => {
    e.stopPropagation();
    if (d.kind !== "seek") onBegin();
    drag.current = d;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (d.kind === "seek") onSeek(timeAt(e.clientX));
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    if (d.kind === "seek") { onSeek(timeAt(e.clientX)); return; }
    const dx = (e.clientX - d.x0) / zoom;
    if (d.kind === "key") {
      const to = snap(Math.min(comp.duration, Math.max(0, d.from + dx)));
      onLive({ ...d.base, layers: d.base.layers.map((l) => (l.id === d.id ? moveKeys(l, d.from, to) : l)) });
      onSeek(to);
      return;
    }
    const len = d.e0 - d.s0;
    onLive({ ...comp, layers: comp.layers.map((l) => {
      if (l.id !== d.id) return l;
      if (d.kind === "move") { const s = snap(Math.min(comp.duration - len, Math.max(0, d.s0 + dx))); return { ...l, start: s, end: s + len }; }
      if (d.kind === "start") return { ...l, start: snap(Math.min(d.e0 - 0.1, Math.max(0, d.s0 + dx))) };
      return { ...l, end: snap(Math.max(d.s0 + 0.1, Math.min(comp.duration, d.e0 + dx))) };
    }) });
  };
  const end = () => { drag.current = null; };

  const rows = [...comp.layers].reverse();
  return (
    <div className="glass p-2 text-xs select-none">
      <div className="flex items-center gap-2 mb-1 px-1">
        <span className="font-semibold text-sm">Timeline</span>
        <span className="text-faint">Drag bars to move or trim layers · drag a ◆ to retime it · right-click a ◆ to delete it</span>
        <span className="flex-1" />
        <ZoomIn size={14} className="text-muted" />
        <input type="range" min={20} max={480} value={zoom} onChange={(e) => setZoom(+e.target.value)} className="w-32 accent-violet-500" title="Timeline zoom" />
      </div>
      <div className="flex max-h-[190px] min-h-[96px]">
        <div className="w-40 shrink-0 pt-6 overflow-hidden">
          {rows.map((l) => (
            <div key={l.id} onClick={() => onSelect(l.id)} className={`h-7 flex items-center px-2 truncate cursor-pointer rounded-l ${l.id === sel ? "bg-violet-500/20 text-fg" : "text-muted"}`}>{l.name}</div>
          ))}
        </div>
        <div ref={area} className="flex-1 overflow-auto scroll-thin relative" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
          <div style={{ width, position: "relative" }}>
            <div className="h-6 relative border-b border-line cursor-ew-resize" onPointerDown={(e) => begin(e, { kind: "seek" })}>
              {ticks.map((s) => (
                <div key={s} className="absolute top-0 h-full border-l border-line/70 text-[10px] text-faint pl-1" style={{ left: s * zoom }}>{Number.isInteger(s) ? `${s}s` : ""}</div>
              ))}
            </div>
            {rows.map((l) => (
              <div key={l.id} className={`h-7 relative ${l.id === sel ? "bg-violet-500/10" : ""}`} onPointerDown={(e) => { onSelect(l.id); begin(e, { kind: "seek" }); }}>
                <div className={`absolute top-1 bottom-1 rounded-md ${l.hidden ? "opacity-40" : ""} ${l.id === sel ? "bg-violet-500/60" : "bg-slate-500/50"} cursor-grab`}
                  style={{ left: l.start * zoom, width: Math.max(4, (l.end - l.start) * zoom) }}
                  onPointerDown={(e) => { onSelect(l.id); begin(e, { kind: "move", id: l.id, x0: e.clientX, s0: l.start, e0: l.end }); }}>
                  <div className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize" onPointerDown={(e) => begin(e, { kind: "start", id: l.id, x0: e.clientX, s0: l.start, e0: l.end })} />
                  <div className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize" onPointerDown={(e) => begin(e, { kind: "end", id: l.id, x0: e.clientX, s0: l.start, e0: l.end })} />
                </div>
                {keyTimes(l).map((k) => (
                  <div key={k} title={`${k.toFixed(2)}s — drag to move, right-click to delete`}
                    className={`absolute top-1/2 w-3 h-3 -ml-1.5 -mt-1.5 rotate-45 border cursor-pointer ${Math.abs(k - t) < 1e-3 ? "bg-amber-300 border-amber-100" : "bg-violet-200 border-violet-500"}`}
                    style={{ left: k * zoom }}
                    onPointerDown={(e) => { if (e.button !== 0) return; onSelect(l.id); onSeek(k); begin(e, { kind: "key", id: l.id, x0: e.clientX, from: k, base: comp }); }}
                    onContextMenu={(e) => { e.preventDefault(); onBegin(); onLive({ ...comp, layers: comp.layers.map((x) => (x.id === l.id ? removeKeys(x, k) : x)) }); }} />
                ))}
              </div>
            ))}
            <div className="absolute top-0 bottom-0 w-px bg-fuchsia-400 pointer-events-none" style={{ left: t * zoom }}>
              <div className="w-3 h-3 -ml-1.5 bg-fuchsia-400 rounded-sm" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
