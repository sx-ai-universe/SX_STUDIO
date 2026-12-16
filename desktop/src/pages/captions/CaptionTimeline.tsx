import { ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Cue, Waveform } from "../../services/engine";

type Drag = { i: number; mode: "move" | "start" | "end"; x0: number; s0: number; e0: number };

/** Multi-track caption timeline: waveform, caption lines (drag to move, drag edges to retime), words.
 *  Zoom with the buttons or Ctrl + mouse wheel; click anywhere to move the playhead. */
export function CaptionTimeline({ cues, duration, time, active, wave, isDoubt, onSeek, onRetime, onSelect }: {
  cues: Cue[]; duration: number; time: number; active: number; wave: Waveform | null;
  isDoubt: (w: Cue["words"][number]) => boolean;
  onSeek: (t: number) => void; onRetime: (i: number, start: number, end: number) => void; onSelect: (i: number) => void;
}) {
  const [zoom, setZoom] = useState(1);              // 1 = whole video fits
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(800);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [ghost, setGhost] = useState<{ i: number; s: number; e: number } | null>(null);
  const [view, setView] = useState({ left: 0, width: 2000 });   // the visible part: only that is drawn
  const d = Math.max(duration, 0.1);
  const W = width * zoom, pps = W / d;              // pixels per second
  const x = (t: number) => t * pps;

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { setWidth(el.clientWidth); setView({ left: el.scrollLeft, width: el.clientWidth }); });
    ro.observe(el); setWidth(el.clientWidth);
    let raf = 0;
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setView({ left: el.scrollLeft, width: el.clientWidth })); };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, []);

  // keep the playhead in view while playing
  useEffect(() => {
    const el = scroller.current;
    if (!el || zoom === 1) return;
    const px = x(time);
    if (px < el.scrollLeft + 40 || px > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = px - el.clientWidth / 3;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time, zoom]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1, cw = Math.min(W, 16000), H = 56;
    c.width = cw * dpr; c.height = H * dpr; c.style.width = `${W}px`; c.style.height = `${H}px`;
    const g = c.getContext("2d")!;
    g.scale((cw * dpr) / W, dpr);
    g.clearRect(0, 0, W, H);
    if (!wave) return;
    const n = wave.peaks.length, mid = H / 2;
    g.fillStyle = "rgba(167,139,250,0.75)";
    for (let px = 0; px < W; px += Math.max(1, W / cw)) {
      const p = wave.peaks[Math.min(n - 1, Math.floor((px / W) * n))] * mid * 0.95;
      g.fillRect(px, mid - p, Math.max(1, W / cw), p * 2);
    }
  }, [wave, W]);

  // seconds ruler with a sensible step for the zoom
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * pps >= 70) ?? 600;
  const ticks = Array.from({ length: Math.floor(d / step) + 1 }, (_, k) => k * step);

  const toTime = (clientX: number) => {
    const el = scroller.current!;
    return Math.min(d, Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft) / pps));
  };
  const begin = (ev: React.PointerEvent, i: number, mode: Drag["mode"]) => {
    ev.stopPropagation();
    scroller.current?.setPointerCapture(ev.pointerId);
    setDrag({ i, mode, x0: ev.clientX, s0: cues[i].start, e0: cues[i].end });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const dt = (e.clientX - drag.x0) / pps;
    const prev = cues[drag.i - 1], next = cues[drag.i + 1];
    const lo = prev ? prev.end : 0, hi = next ? next.start : d;
    let s = drag.s0, en = drag.e0;
    if (drag.mode === "move") { const len = en - s; s = Math.min(Math.max(lo, s + dt), hi - len); en = s + len; }
    else if (drag.mode === "start") s = Math.min(Math.max(lo, s + dt), en - 0.1);
    else en = Math.max(Math.min(hi, en + dt), s + 0.1);
    setGhost({ i: drag.i, s: Math.round(s * 1000) / 1000, e: Math.round(en * 1000) / 1000 });
  };
  const onUp = () => {
    if (drag && ghost && (ghost.s !== drag.s0 || ghost.e !== drag.e0)) onRetime(ghost.i, ghost.s, ghost.e);
    setDrag(null); setGhost(null);
  };

  // Lines and words are drawn once per change, not on every playhead move, and only around the visible part
  const lo = (view.left - view.width) / pps, hi = (view.left + 2 * view.width) / pps;
  const layers = useMemo(() => (
    <>
          {/* caption lines */}
          <div className="relative h-11 border-b border-line">
            {cues.map((c, i) => {
              if (c.end < lo || c.start > hi) return null;
              const g = ghost?.i === i ? ghost : null, s = g ? g.s : c.start, e = g ? g.e : c.end;
              return (
                <div key={c.id} title={c.text}
                  className={`absolute top-1.5 bottom-1.5 rounded-md text-[11px] leading-[28px] px-1.5 overflow-hidden whitespace-nowrap cursor-grab active:cursor-grabbing
                    ${i === active ? "bg-fuchsia-500/80 text-white ring-1 ring-fuchsia-200" : "bg-violet-600/55 text-white/90 hover:bg-violet-500/70"}`}
                  style={{ left: x(s), width: Math.max(3, x(e) - x(s)) }} lang="bn"
                  onClick={(ev) => { ev.stopPropagation(); onSelect(i); }}
                  onPointerDown={(ev) => begin(ev, i, "move")}>
                  <span onPointerDown={(ev) => begin(ev, i, "start")}
                    className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-white/30" />
                  {x(e) - x(s) > 28 ? c.text : ""}
                  <span onPointerDown={(ev) => begin(ev, i, "end")}
                    className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-white/30" />
                </div>
              );
            })}
          </div>
          {/* words */}
          <div className="relative h-7">
            {pps < 12 ? <div className="px-2 text-[10px] leading-7 text-faint">Zoom in to see the words</div> : cues.flatMap((c) => c.end < lo || c.start > hi ? [] : c.words.map((w, k) => (
              <div key={`${c.id}-${k}`} title={`${w.word}${w.p !== undefined ? ` · ${Math.round(w.p * 100)}% sure` : ""}`}
                className={`absolute top-1 bottom-1 rounded-sm text-[10px] leading-[20px] px-0.5 overflow-hidden whitespace-nowrap
                  ${isDoubt(w) ? "bg-amber-500/60 text-white" : "bg-cyan-500/25 text-cyan-100/80"}`}
                style={{ left: x(w.start), width: Math.max(2, x(w.end) - x(w.start) - 1) }} lang="bn">
                {x(w.end) - x(w.start) > 22 ? w.word : ""}
              </div>
            )))}
          </div>
    </>
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [cues, pps, active, ghost, Math.floor(lo / 30), isDoubt]);

  return (
    <div className="mt-3 rounded-xl bg-black/25 border border-line">
      <div className="flex items-center gap-2 px-2 py-1 text-[11px] text-faint border-b border-line">
        <span className="font-medium text-muted">Timeline</span>
        <span>Drag a line to move it, drag its edges to retime it.</span>
        <div className="ml-auto flex items-center gap-1">
          <button title="Zoom out" onClick={() => setZoom((z) => Math.max(1, z / 1.6))} className="w-6 h-6 grid place-items-center rounded hover:bg-white/10"><ZoomOut size={13} /></button>
          <input type="range" min={1} max={40} step={0.1} value={zoom} onChange={(e) => setZoom(+e.target.value)} className="w-24 accent-violet-500" title="Zoom" />
          <button title="Zoom in" onClick={() => setZoom((z) => Math.min(40, z * 1.6))} className="w-6 h-6 grid place-items-center rounded hover:bg-white/10"><ZoomIn size={13} /></button>
        </div>
      </div>
      <div ref={scroller} className="relative overflow-x-auto scroll-thin select-none"
        onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); setZoom((z) => Math.min(40, Math.max(1, z * (e.deltaY < 0 ? 1.2 : 1 / 1.2)))); } }}
        onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}>
        <div className="relative" style={{ width: W }} onClick={(e) => { if (!drag) onSeek(toTime(e.clientX)); }}>
          {/* ruler */}
          <div className="relative h-5 border-b border-line">
            {ticks.map((t) => (
              <div key={t} className="absolute top-0 h-full border-l border-white/15 pl-1 text-[10px] text-faint tabular-nums" style={{ left: x(t) }}>
                {Math.floor(t / 60)}:{String(Math.floor(t % 60)).padStart(2, "0")}
              </div>
            ))}
          </div>
          {/* audio */}
          <div className="relative h-14 border-b border-line"><canvas ref={canvas} className="absolute inset-0" /></div>
          {layers}
          <div className="pointer-events-none absolute top-0 bottom-0 w-px bg-white shadow-[0_0_6px_white]" style={{ left: x(time) }} />
        </div>
      </div>
      <div className="flex gap-3 px-2 py-1 text-[10px] text-faint">
        <span><i className="inline-block w-2 h-2 rounded-sm bg-violet-600/70 mr-1" />Lines</span>
        <span><i className="inline-block w-2 h-2 rounded-sm bg-cyan-500/40 mr-1" />Words</span>
        <span><i className="inline-block w-2 h-2 rounded-sm bg-amber-500/70 mr-1" />Doubtful — listen and check</span>
      </div>
    </div>
  );
}
