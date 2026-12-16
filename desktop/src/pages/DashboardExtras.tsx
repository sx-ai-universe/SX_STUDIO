import { useT } from "../i18n";
import { AudioLines, Baseline, MessageSquareText, PenTool, Scissors, Type } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Panel } from "../components/ui";
import { useLiveStats } from "../hooks/useLiveStats";
import type { SystemStats } from "../services/engine";
import { useApp } from "../stores/app";
import type { PageId } from "../modules/registry";

/* ---------------- System Pulse: live CPU / RAM / GPU / VRAM rings ---------------- */
type Gauge = { key: string; label: string; from: string; to: string; value: (s: SystemStats) => number | null; detail: (s: SystemStats) => string };

const GAUGES: Gauge[] = [
  { key: "cpu", label: "CPU", from: "#38bdf8", to: "#6366f1", value: (s) => s.cpu_percent, detail: () => "processor load" },
  { key: "ram", label: "RAM", from: "#a78bfa", to: "#d946ef", value: (s) => s.ram_percent, detail: (s) => `${s.ram_used_gb} / ${s.ram_total_gb} GB` },
  { key: "gpu", label: "GPU", from: "#f472b6", to: "#f43f5e", value: (s) => s.gpu?.util_percent ?? null,
    detail: (s) => s.gpu ? (s.gpu.temperature_c != null ? `${s.gpu.temperature_c}°C` : "NVIDIA") : "no NVIDIA GPU" },
  { key: "vram", label: "VRAM", from: "#22d3ee", to: "#10b981", value: (s) => s.gpu ? (100 * s.gpu.vram_used_mb) / s.gpu.vram_total_mb : null,
    detail: (s) => s.gpu ? `${(s.gpu.vram_used_mb / 1024).toFixed(1)} / ${(s.gpu.vram_total_mb / 1024).toFixed(0)} GB` : "—" },
];

function Ring({ g, value, detail }: { g: Gauge; value: number | null; detail: string }) {
  const R = 54, C = 2 * Math.PI * R;
  const v = value == null ? 0 : Math.max(0, Math.min(100, value));
  const hot = v >= 90;
  return (
    <div className="flex flex-col items-center">
      <div className="relative w-[130px] h-[130px] short:w-[96px] short:h-[96px] tiny:w-[70px] tiny:h-[70px]">
        <svg viewBox="0 0 140 140" className="w-full h-full -rotate-90">
          <defs>
            <linearGradient id={`ring-${g.key}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor={g.from} /><stop offset="1" stopColor={g.to} />
            </linearGradient>
            <filter id={`glow-${g.key}`} x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.5" /></filter>
          </defs>
          <circle cx="70" cy="70" r={R} fill="none" stroke="currentColor" strokeOpacity=".08" strokeWidth="12" />
          {/* tick marks */}
          {Array.from({ length: 40 }, (_, i) => (
            <line key={i} x1="70" y1="6" x2="70" y2={i % 5 ? 9 : 12} stroke="currentColor" strokeOpacity={i / 40 * 100 < v ? 0.5 : 0.12}
              strokeWidth="1.5" transform={`rotate(${i * 9} 70 70)`} />
          ))}
          <circle cx="70" cy="70" r={R} fill="none" stroke={`url(#ring-${g.key})`} strokeLinecap="round"
            strokeDasharray={`${(v / 100) * C} ${C}`} strokeOpacity=".25" strokeWidth="18" />
          <circle cx="70" cy="70" r={R} fill="none" stroke={`url(#ring-${g.key})`} strokeWidth="12" strokeLinecap="round"
            strokeDasharray={`${(v / 100) * C} ${C}`} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-3xl short:text-xl tiny:text-base font-bold tabular-nums ${hot ? "text-red-400" : ""}`}>{value == null ? "—" : `${Math.round(v)}%`}</span>
          <span className="text-xs font-semibold tracking-widest" style={{ color: g.from }}>{g.label}</span>
        </div>
      </div>
      <span className="text-xs text-muted mt-1 tabular-nums tiny:hidden">{detail}</span>
    </div>
  );
}

function Wave({ history }: { history: SystemStats[] }) {
  const W = 600, H = 90;
  const step = W / 59;
  const path = (f: (s: SystemStats) => number | null) => {
    const vals = history.map(f);
    const x0 = W - (vals.length - 1) * step;
    return vals.map((v, i) => `${i ? "L" : "M"}${(x0 + i * step).toFixed(1)},${(H - ((v ?? 0) / 100) * (H - 4) - 2).toFixed(1)}`).join(" ");
  };
  if (history.length < 2) return <div className="flex-1 min-h-[50px]" />;
  return (
    <div className="relative flex-1 min-h-[50px] short:min-h-[36px]">
    <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 w-full h-full" preserveAspectRatio="none">
      {[25, 50, 75].map((y) => <line key={y} x1="0" x2={W} y1={H - (y / 100) * H} y2={H - (y / 100) * H} stroke="currentColor" strokeOpacity=".07" />)}
      {GAUGES.map((g) => (
        <path key={g.key} d={path(g.value)} fill="none" stroke={g.from} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
    </div>
  );
}

export function SystemPulse() {
  const t = useT();
  const { latest, history, connected } = useLiveStats();
  return (
    <Panel className="h-full flex flex-col" title={t("System Pulse")} action={
      <span className="flex items-center gap-2 text-xs text-muted bg-chip rounded-full px-3 py-1.5">
        <span className={`w-2 h-2 rounded-full ${connected ? "bg-ok" : "bg-faint"}`} />
        {connected ? "Live · every second" : "Connecting…"}
      </span>}>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 justify-items-center">
        {GAUGES.map((g) => <Ring key={g.key} g={g} value={latest ? g.value(latest) : null} detail={latest ? g.detail(latest) : "…"} />)}
      </div>
      <div className="mt-3 short:hidden flex-1 flex flex-col rounded-2xl bg-chip px-3 pt-2 pb-1">
        <div className="flex items-center justify-between text-xs text-muted mb-1">
          <span>Last 60 seconds</span>
          <span className="flex gap-3">{GAUGES.map((g) => <span key={g.key} className="flex items-center gap-1"><i className="w-2.5 h-0.5 rounded" style={{ background: g.from }} />{g.label}</span>)}</span>
        </div>
        <Wave history={history} />
      </div>
    </Panel>
  );
}

/* ---------------- Studio Cube: a 3D cube of tools — drag to spin, click a face to open ---------------- */
const FACES: { id: PageId; title: string; grad: string; icon: React.ReactNode; rot: string }[] = [
  { id: "caption-studio", title: "Caption Studio", grad: "linear-gradient(135deg,#2563eb,#7c3aed)", icon: <MessageSquareText size={44} />, rot: "rotateY(0deg)" },
  { id: "motion-graphics", title: "Motion Graphics", grad: "linear-gradient(135deg,#7c3aed,#c026d3)", icon: <PenTool size={44} />, rot: "rotateY(90deg)" },
  { id: "auto-cut", title: "Auto Cut", grad: "linear-gradient(135deg,#db2777,#f43f5e)", icon: <Scissors size={44} />, rot: "rotateY(180deg)" },
  { id: "audio-studio", title: "Audio Studio", grad: "linear-gradient(135deg,#0891b2,#2563eb)", icon: <AudioLines size={44} />, rot: "rotateY(-90deg)" },
  { id: "font-manager", title: "Font Manager", grad: "linear-gradient(135deg,#9333ea,#4f46e5)", icon: <Baseline size={44} />, rot: "rotateX(90deg)" },
  { id: "text-animation", title: "Text Animation", grad: "linear-gradient(135deg,#ea580c,#db2777)", icon: <Type size={44} />, rot: "rotateX(-90deg)" },
];

export function StudioCube() {
  const t = useT();
  const go = useApp((s) => s.go);
  const S = 190; // cube edge in px
  const rot = useRef({ x: -22, y: 32 });
  const vel = useRef({ x: 0, y: 0.25 });
  const drag = useRef<{ x: number; y: number; moved: number } | null>(null);
  const cube = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);

  // Saves the GPU: the cube only animates while the mouse is on it (or it is still spinning from a flick).
  // When idle it stands still and costs nothing.
  const raf = useRef(0);
  const draw = () => { if (cube.current) cube.current.style.transform = `rotateX(${rot.current.x}deg) rotateY(${rot.current.y}deg)`; };
  const run = () => {
    if (raf.current) return;
    const tick = () => {
      if (!drag.current) {
        rot.current.y += vel.current.y;
        rot.current.x += vel.current.x;
        vel.current.y += ((hoverRef.current ? 0.3 : 0) - vel.current.y) * 0.04;
        vel.current.x += (0 - vel.current.x) * 0.06;
        rot.current.x += (-22 - rot.current.x) * 0.02;
      }
      draw();
      const moving = drag.current || hoverRef.current || Math.abs(vel.current.y) > 0.02 || Math.abs(vel.current.x) > 0.02;
      raf.current = moving && !document.hidden ? requestAnimationFrame(tick) : 0;
    };
    raf.current = requestAnimationFrame(tick);
  };
  const hoverRef = useRef(false);
  useEffect(() => { hoverRef.current = hover; if (hover) run(); }, [hover]);
  useEffect(() => { draw(); return () => cancelAnimationFrame(raf.current); }, []);

  return (
    <Panel className="h-full flex flex-col" title={t("Studio Cube")} action={<span className="text-xs text-muted bg-chip rounded-full px-3 py-1.5">Drag to spin · click a face</span>}>
      <div className="relative flex-1 min-h-[220px] short:min-h-[130px] tiny:min-h-[96px] select-none overflow-hidden rounded-2xl touch-none cursor-grab active:cursor-grabbing"
        style={{ perspective: "900px", background: "radial-gradient(ellipse at 50% 85%, rgba(168,85,247,.35), transparent 60%)" }}
        onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, moved: 0 }; run(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => {
          const d = drag.current; if (!d) return;
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          d.x = e.clientX; d.y = e.clientY; d.moved += Math.abs(dx) + Math.abs(dy);
          rot.current.y += dx * 0.5; rot.current.x = Math.max(-80, Math.min(80, rot.current.x - dy * 0.5));
          vel.current = { x: -dy * 0.15, y: dx * 0.15 };
          draw();
        }}
        onPointerUp={(e) => {
          const d = drag.current; drag.current = null;
          if (d && d.moved < 6) {
            // a click, not a drag: open the face under the pointer
            (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
            const face = document.elementsFromPoint(e.clientX, e.clientY).find((el) => (el as HTMLElement).dataset.face);
            if (face) go((face as HTMLElement).dataset.face as PageId);
          }
        }}>
        {/* orbit rings */}
        <div className="absolute left-1/2 top-1/2 w-[420px] h-[420px] -ml-[210px] -mt-[210px] rounded-full border border-violet-400/25"
          style={{ transform: "rotateX(75deg)" }} />
        <div className="absolute left-1/2 top-1/2 w-[320px] h-[320px] -ml-[160px] -mt-[160px] rounded-full border border-sky-400/20"
          style={{ transform: "rotateX(75deg) rotateY(18deg)" }} />
        {/* floor shadow */}
        <div className="absolute left-1/2 bottom-6 w-[240px] h-[40px] -ml-[120px] rounded-[50%] bg-violet-600/40 blur-2xl" />
        <div className="absolute left-1/2 top-1/2 short:scale-[.72] tiny:scale-50" style={{ width: S, height: S, marginLeft: -S / 2, marginTop: -S / 2 - 8, transformStyle: "preserve-3d" }}>
          <div ref={cube} className="absolute inset-0" style={{ transformStyle: "preserve-3d" }}>
            {FACES.map((f) => (
              <div key={f.id} data-face={f.id}
                className="absolute inset-0 rounded-3xl flex flex-col items-center justify-center gap-3 text-white border border-white/25 hover:brightness-125"
                style={{ background: f.grad, transform: `${f.rot} translateZ(${S / 2}px)`, backfaceVisibility: "hidden",
                  boxShadow: "inset 0 0 40px rgba(255,255,255,.18), 0 0 30px rgba(139,92,246,.35)" }}>
                <span className="pointer-events-none drop-shadow-lg">{f.icon}</span>
                <span className="pointer-events-none font-semibold text-[17px] drop-shadow">{f.title}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Panel>
  );
}
