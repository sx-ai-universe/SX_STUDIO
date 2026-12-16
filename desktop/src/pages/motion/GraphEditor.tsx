import { useRef } from "react";
import { bezier } from "./model";

type Bez = [number, number, number, number];
const PRESETS: [string, Bez][] = [["Smooth", [0.25, 0.1, 0.25, 1]], ["Soft landing", [0.22, 1, 0.36, 1]], ["Snappy", [0.7, 0, 0.84, 0]],
  ["Overshoot", [0.34, 1.56, 0.64, 1]], ["Anticipate", [0.36, -0.4, 0.6, 1]], ["Even", [0.42, 0, 0.58, 1]]];
const W = 300, H = 220, PX = 26, PY = 46;           // the 0..1 square sits inside, with room for overshoot above and below
const gx = (x: number) => PX + x * (W - 2 * PX);
const gy = (y: number) => H - PY - y * (H - 2 * PY);

/** The speed curve of a keyframe: time across, value up. Drag the two handles; y above 1 / below 0 overshoots. */
export function GraphEditor({ bez, onChange }: { bez: Bez; onChange: (b: Bez) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<0 | 1 | null>(null);
  const [x1, y1, x2, y2] = bez;
  const path = Array.from({ length: 61 }, (_, i) => { const x = i / 60; return `${i ? "L" : "M"}${gx(x).toFixed(1)},${gy(bezier(x1, y1, x2, y2, x)).toFixed(1)}`; }).join(" ");
  const move = (e: React.PointerEvent) => {
    if (drag.current === null) return;
    const r = svg.current!.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, ((e.clientX - r.left) * (W / r.width) - PX) / (W - 2 * PX)));
    const y = Math.min(3, Math.max(-2, (H - PY - (e.clientY - r.top) * (H / r.height)) / (H - 2 * PY)));
    const v = [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
    onChange((drag.current === 0 ? [v[0], v[1], x2, y2] : [x1, y1, v[0], v[1]]) as Bez);
  };
  const handle = (i: 0 | 1, x: number, y: number) => (
    <circle cx={gx(x)} cy={gy(y)} r={7} className="fill-violet-300 stroke-white cursor-grab" strokeWidth={2}
      onPointerDown={(e) => { drag.current = i; (e.target as Element).setPointerCapture(e.pointerId); }} />
  );
  return (
    <div className="space-y-1.5">
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg bg-black/30 touch-none select-none"
        onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <rect x={gx(0)} y={gy(1)} width={gx(1) - gx(0)} height={gy(0) - gy(1)} className="fill-white/[0.03] stroke-white/15" />
        {[0.25, 0.5, 0.75].map((g) => <line key={g} x1={gx(g)} x2={gx(g)} y1={gy(1)} y2={gy(0)} className="stroke-white/10" />)}
        <line x1={gx(0)} y1={gy(0)} x2={gx(x1)} y2={gy(y1)} className="stroke-violet-300/70" strokeWidth={1.5} />
        <line x1={gx(1)} y1={gy(1)} x2={gx(x2)} y2={gy(y2)} className="stroke-violet-300/70" strokeWidth={1.5} />
        <path d={path} fill="none" className="stroke-fuchsia-400" strokeWidth={3} strokeLinecap="round" />
        <text x={gx(0)} y={H - 14} className="fill-white/40 text-[10px]">start</text>
        <text x={gx(1)} y={H - 14} textAnchor="end" className="fill-white/40 text-[10px]">next keyframe →</text>
        {handle(0, x1, y1)}{handle(1, x2, y2)}
      </svg>
      <div className="flex flex-wrap gap-1">{PRESETS.map(([n, b]) => (
        <button key={n} onClick={() => onChange(b)} className={`px-2 h-6 rounded-full text-[11px] ${b.every((v, i) => v === bez[i]) ? "grad-accent text-white" : "bg-chip"}`}>{n}</button>))}</div>
      <p className="text-[11px] text-faint font-mono">cubic-bezier({bez.join(", ")})</p>
    </div>
  );
}
