import { useT } from "../i18n";
import { ArrowRight, Database, Film, FolderOpen, Layers, Maximize, MoreHorizontal, Pause, Play, Plus, Scissors, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SxHero3D } from "../components/SxHero3D";
import { StudioCube, SystemPulse } from "./DashboardExtras";
import { ErrorNote, GhostButton, Panel, PrimaryButton, timeAgo } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type DayCount, type Project } from "../services/engine";
import { useApp } from "../stores/app";
import type { PageId } from "../modules/registry";
import { todaySlots } from "../lib/workClock";

export function Dashboard() {
  return (
    // Same layout as before; on a very wide screen (2400px+) the rows shrink/grow so it fits exactly one screen height.
    <div className="flex-1 min-h-0 grid gap-5 short:gap-3.5 tiny:gap-2.5 grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_minmax(0,0.62fr)]
      fit:grid-rows-[auto_auto_auto_minmax(0,1fr)_minmax(0,1.5fr)] [&>*]:min-w-0 [&>*]:min-h-0">
      <div><Welcome /></div>
      <div><CreativeGrowth /></div>
      <div className="xl:col-span-2"><StatCards /></div>
      <div><CreativeModules /></div>
      <div className="flex"><VideoPreview /></div>
      <div><WeeklyStats /></div>
      <div><RecentProjects /></div>
      <div><SystemPulse /></div>
      <div><StudioCube /></div>
    </div>
  );
}

/* ---------------- Welcome ---------------- */
function Welcome() {
  const t = useT();
  const { userName, setNewProjectOpen, go } = useApp();
  return (
    <section className="sx-live glass relative overflow-hidden p-8 min-h-[236px] short:p-6 short:min-h-[168px] tiny:p-5 tiny:min-h-[140px] h-full flex items-center">
      <div className="relative z-10 max-w-[56%] short:max-w-[64%]">
        <h1 className="text-[38px] short:text-[30px] tiny:text-[26px] font-extrabold leading-tight">{t("Welcome back,")}<br className="short:hidden" />{" "}<span className="grad-text">{userName}</span> 👋</h1>
        <p className="text-lg short:text-base text-muted mt-2 short:mt-1">{t("Your Creative World. Powered by AI.")}</p>
        <div className="flex flex-wrap gap-3 mt-6 short:mt-3 tiny:mt-2">
          <PrimaryButton onClick={() => setNewProjectOpen(true)}><Plus size={18} /> {t("Start New Project")}</PrimaryButton>
          <GhostButton onClick={() => go("help")}><Play size={16} /> {t("Watch Tutorial")}</GhostButton>
        </div>
      </div>
      <div className="absolute right-0 top-0 bottom-0 w-[52%] pointer-events-none"><SxHero3D /></div>
    </section>
  );
}

/* ---------------- Creative Growth (real activity) ---------------- */
type Range = "today" | "week" | "month";
/** One point of the chart: how much work it holds, and what its tooltip says. */
type Pt = { count: number; title: string; line: string };
function CreativeGrowth() {
  const t = useT();
  const [range, setRange] = useState<Range>("today");
  const days = range === "week" ? 7 : new Date().getDate();
  const { data, error } = useEngineData(() => (range === "today" ? Promise.resolve([] as DayCount[]) : Engine.activity(days)), [days, range]);
  // today: redrawn every minute, so each new 10-minute step shows up while you work
  const [tick, setTick] = useState(0);
  const midnight = new Date().setHours(0, 0, 0, 0);
  const { data: logged } = useEngineData(() => (range === "today" ? Engine.activityMinutes(midnight) : Promise.resolve([] as number[])), [range, Math.floor(tick / 5)]);
  useEffect(() => { if (range !== "today") return; const id = setInterval(() => setTick((n) => n + 1), 60000); return () => clearInterval(id); }, [range]);
  const chart = useMemo(() => {
    if (range === "today") return tenMinuteGrowth(logged ?? []);
    const d = data ?? [];
    const fmtDay = (s: string) => new Date(s + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return { pts: d.map((x, i): Pt => ({ count: x.count, title: fmtDay(x.date) + (i === d.length - 1 ? " · today" : ""), line: `${x.count} action${x.count === 1 ? "" : "s"} that day` })), g: growthOf(d) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, data, tick, logged]);

  return (
    <Panel className="h-full" title={t("Creative Growth")} action={
      <select value={range} onChange={(e) => setRange(e.target.value as Range)}
        className="bg-chip border border-line rounded-full px-3 py-1.5 text-sm outline-none">
        <option value="today">Today (every 10 min)</option>
        <option value="week">This Week</option>
        <option value="month">This Month</option>
      </select>}>
      {error && range !== "today" ? <ErrorNote message={error} /> : <GrowthChart pts={chart.pts} g={chart.g} empty={range === "today" ? "No work yet today. Work in any tool and the line climbs every 10 minutes." : undefined} />}
    </Panel>
  );
}

/** Growth of each day on its own: 1.00x = no work that day; a day with the usual amount of work
 *  (the average of the working days in this range) is 2.00x; twice that is 3.00x, and so on.
 *  So the line drops on a day off and climbs higher on a day with more work than usual. Real project actions only. */
function growthOf(data: DayCount[]): number[] {
  const worked = data.filter((d) => d.count > 0);
  const avg = worked.length ? worked.reduce((a, d) => a + d.count, 0) / worked.length : 0;
  return data.map((d) => (avg ? 1 + d.count / avg : 1));
}

/** Today in 10-minute steps. Each step's work (minutes with clicks / typing, 0–10) is added to a level that also
 *  slowly fades: steady work keeps lifting the line step by step (for hours, towards ~7x), a pause lets it sink
 *  back towards 1.00x. Shown from a little before the first work of the day (at least the last 2 hours). */
function tenMinuteGrowth(logged: number[]): { pts: Pt[]; g: number[] } {
  const slots = todaySlots(logged);
  let level = 0;
  const all = slots.map((s) => { level = level * 0.85 + s.worked / 10; return 1 + level; });
  const firstWork = slots.findIndex((s) => s.worked > 0);
  const from = Math.max(0, Math.min(firstWork < 0 ? slots.length : firstWork - 1, slots.length - 12));
  const hm = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const pts = slots.slice(from).map((s, i, a): Pt => ({
    count: s.worked,
    title: `${hm(s.start)} – ${hm(new Date(s.start.getTime() + 600000))}${i === a.length - 1 ? " · now" : ""}`,
    line: s.worked ? `worked ${s.worked} of 10 minutes` : "no work",
  }));
  return { pts, g: all.slice(from) };
}

/** Monotone cubic path through the points (smooth, never swings above or below the data). */
function smoothPath(p: [number, number][]): string {
  if (p.length < 2) return p.length ? `M${p[0][0]},${p[0][1]}` : "";
  const n = p.length, d: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
  m.push(d[0]);
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = Math.hypot(a, b);
    if (h > 3) { m[i] = (3 * a * d[i]) / h; m[i + 1] = (3 * b * d[i]) / h; }
  }
  let s = `M${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const dx = (p[i + 1][0] - p[i][0]) / 3;
    s += ` C${(p[i][0] + dx).toFixed(1)},${(p[i][1] + m[i] * dx).toFixed(1)} ${(p[i + 1][0] - dx).toFixed(1)},${(p[i + 1][1] - m[i + 1] * dx).toFixed(1)} ${p[i + 1][0].toFixed(1)},${p[i + 1][1].toFixed(1)}`;
  }
  return s;
}

function GrowthChart({ pts: data, g, empty }: { pts: Pt[]; g: number[]; empty?: string }) {
  const ro = useRef<ResizeObserver | null>(null);
  const [size, setSize] = useState({ w: 460, h: 150 });
  const [hover, setHover] = useState<number | null>(null);
  const box = (el: HTMLDivElement | null) => {   // measure whenever the chart box appears
    ro.current?.disconnect();
    if (!el) return;
    ro.current = new ResizeObserver(([e]) => setSize({ w: Math.max(200, e.contentRect.width), h: Math.max(50, e.contentRect.height) }));
    ro.current.observe(el);
  };
  const vals = g;
  if (!data.some((d) => d.count > 0))
    return <p className="text-sm text-muted mt-6">{empty ?? "No activity yet. Create a project and your growth will show here."}</p>;

  const top = Math.max(...vals);
  const step = top <= 4 ? 1 : top <= 8 ? 2 : top <= 20 ? 5 : Math.pow(10, Math.ceil(Math.log10(top / 4)));
  const yMax = Math.max(2, Math.ceil(top / step) * step);   // axis from 1.00x up to a round number
  const ticks: number[] = [];
  for (let v = yMax; v > 1 + 1e-9; v -= step) ticks.push(v);
  ticks.push(1);
  const { w: W, h: H } = size, L = 62, R = 22, T = 26, B = 8;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, data.length - 1);
  const y = (v: number) => T + (1 - (v - 1) / (yMax - 1)) * (H - T - B);
  const pts = g.map((v, i) => [x(i), y(v)] as [number, number]);
  const line = smoothPath(pts);
  const [lx, ly] = pts[pts.length - 1];
  const today = g[g.length - 1];
  const hv = hover != null && hover < data.length ? hover : null;   // the range changed under the mouse: fewer points now

  return (
    <div ref={box} className="relative w-full h-[150px] short:h-[96px] tiny:h-[62px] mt-1 select-none"
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const i = Math.round(((e.clientX - r.left - L) / (W - L - R)) * Math.max(1, data.length - 1));
        setHover(Math.min(data.length - 1, Math.max(0, i)));
      }} onMouseLeave={() => setHover(null)}>
      <svg width={W} height={H} className="absolute inset-0 overflow-visible">
        <defs>
          <linearGradient id="gl" x1="0" x2="1"><stop offset="0" stopColor="#3b82f6" /><stop offset="1" stopColor="#a855f7" /></linearGradient>
          <linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8b5cf6" stopOpacity=".45" /><stop offset="1" stopColor="#8b5cf6" stopOpacity="0" /></linearGradient>
        </defs>
        {ticks.map((v) => (
          <g key={v}>
            <text x={L - 14} y={y(v) + 5} textAnchor="end" className="fill-current text-muted" fontSize="14">{v.toFixed(2)}x</text>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="currentColor" className="text-line" strokeDasharray="2 6" />
          </g>
        ))}
        <path d={`${line} L${lx},${H - B} L${pts[0][0]},${H - B} Z`} fill="url(#ga)" />
        <path d={line} fill="none" stroke="url(#gl)" strokeWidth="3" strokeLinecap="round" />
        {g.map((v, i) => (     // one dot per day
          <circle key={i} cx={x(i)} cy={y(v)} r={hv === i ? 5 : data[i].count ? 2.6 : 1.6} fill={data[i].count ? "#c4b5fd" : "#6d5fa8"} />
        ))}
        {hv != null && <line x1={x(hv)} x2={x(hv)} y1={T - 6} y2={H - B} stroke="#a78bfa" strokeOpacity=".5" />}
        <circle cx={lx} cy={ly} r="6" fill="#fff" stroke="#3b82f6" strokeWidth="3" style={{ filter: "drop-shadow(0 0 6px #a855f7)" }} />
        <text x={lx} y={Math.max(16, ly - 14)} textAnchor="end" className="fill-current" fontSize="22" fontWeight="700">{today.toFixed(2)}x</text>
      </svg>
      {hv != null && (
        <div className="absolute pointer-events-none glass !bg-panel-strong px-3 py-2 text-xs whitespace-nowrap z-10"
          style={{ left: Math.min(Math.max(x(hv) - 70, 0), W - 150), top: Math.max(0, y(g[hv]) - 74) }}>
          <div className="font-semibold">{data[hv].title}</div>
          <div className="text-muted">{data[hv].line}</div>
          <div className="grad-text font-bold text-sm">{g[hv].toFixed(2)}x growth</div>
        </div>
      )}
    </div>
  );
}

/* ---------------- Stat cards (real numbers) ---------------- */
function StatCards() {
  const { data: sum } = useEngineData(Engine.summary);
  const { data: ready } = useEngineData(Engine.readiness, [], 30000);
  const { data: stats } = useEngineData(Engine.stats, [], 3000);
  const missing = ready ? Object.entries(ready.checks).filter(([, ok]) => !ok).map(([k]) => k.replace("_", " ")) : [];

  return (
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-5">
      <StatCard icon={<FolderOpen size={28} />} color="#a855f7" value={sum?.projects ?? "–"} label="Projects" />
      <StatCard icon={<Layers size={28} />} color="#6366f1" value={sum?.assets ?? "–"} label="Assets" />
      <StatCard icon={<Zap size={28} />} color="#22d3ee" value={ready ? `${ready.percent}%` : "–"} label="System Ready"
        hint={ready ? (missing.length ? `Missing: ${missing.join(", ")}` : "Engine, database, FFmpeg, GPU and NVENC all OK") : undefined}
        sub={stats ? `CPU ${Math.round(stats.cpu_percent)}% · RAM ${Math.round(stats.ram_percent)}%${stats.gpu ? ` · GPU ${stats.gpu.util_percent}%` : ""}` : undefined} />
      <div className="glass p-5 short:py-3 tiny:py-2 flex items-center gap-4">
        <IconTile color="#3b82f6"><Database size={28} /></IconTile>
        <div className="flex-1 min-w-0">
          <div className="text-2xl font-bold">{stats ? `${stats.disk.used_gb} GB` : "–"}
            <span className="text-sm font-normal text-muted"> / {stats ? `${stats.disk.total_gb} GB` : "–"}</span></div>
          <div className="text-sm text-muted">Storage Used ({stats?.disk.path ?? "…"})</div>
          <div className="flex items-center gap-3 mt-2">
            <div className="flex-1 h-2 rounded-full bg-chip overflow-hidden">
              <div className="h-full grad-accent" style={{ width: `${stats?.disk.percent ?? 0}%` }} />
            </div>
            <span className="text-sm font-semibold">{stats ? `${Math.round(stats.disk.percent)}%` : ""}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function IconTile({ color, children }: { color: string; children: React.ReactNode }) {
  return <div className="grid place-items-center w-14 h-14 short:w-11 short:h-11 rounded-2xl shrink-0" style={{ background: `${color}22`, color }}>{children}</div>;
}

function StatCard({ icon, color, value, label, sub, hint }: { icon: React.ReactNode; color: string; value: React.ReactNode; label: string; sub?: string; hint?: string }) {
  return (
    <div className="glass p-5 short:py-3 tiny:py-2 flex items-center gap-4" title={hint}>
      <IconTile color={color}>{icon}</IconTile>
      <div className="min-w-0">
        <div className="text-2xl font-bold">{value}</div>
        <div className="text-sm text-muted">{label}</div>
        {sub && <div className="text-xs text-faint mt-0.5 truncate tiny:hidden">{sub}</div>}
      </div>
    </div>
  );
}

/* ---------------- Creative modules ---------------- */
// extrude = stacked drop-shadows that give the icon a solid 3D side
const ext = (a: string, b: string) => [1, 2, 3, 4, 5, 6].map((i) => `drop-shadow(${i > 3 ? 1 : 1}px 1px 0 ${i > 3 ? b : a})`).join(" ") + " drop-shadow(6px 10px 10px rgba(0,0,0,.45))";
const CARDS: { id: PageId; title: string; sub: string; grad: string; edge: string; extrude: string; icon: React.ReactNode }[] = [
  { id: "caption-studio", title: "Caption Studio", sub: "AI subtitle & captions", grad: "linear-gradient(135deg,#2563eb,#7c3aed)", edge: "#312e81",
    extrude: ext("#c7d2fe", "#4338ca"), icon: <span className="text-6xl font-black italic">Aa</span> },
  { id: "motion-graphics", title: "Motion Graphics", sub: "Create stunning motion", grad: "linear-gradient(135deg,#7c3aed,#a21caf)", edge: "#581c87",
    extrude: ext("#f5d0fe", "#7e22ce"), icon: <Play size={58} fill="currentColor" /> },
  { id: "auto-cut", title: "Auto Cut", sub: "Smart video editing", grad: "linear-gradient(135deg,#db2777,#f43f5e)", edge: "#881337",
    extrude: ext("#fecdd3", "#be123c"), icon: <Scissors size={58} strokeWidth={2.4} /> },
];

function CreativeModules() {
  const t = useT();
  const go = useApp((s) => s.go);
  return (
    <Panel className="h-full" title={<span className="flex items-center gap-2"><span className="text-violet-400">✦</span> {t("Creative Modules")}</span>}>
      <div className="grid grid-cols-3 gap-4">
        {CARDS.map((c) => <ModuleCard3D key={c.id} c={c} onOpen={() => go(c.id)} />)}
      </div>
    </Panel>
  );
}

/** A card with real depth: it tilts toward the mouse, the icon and text float at different heights, and a light follows the pointer. */
function ModuleCard3D({ c, onOpen }: { c: (typeof CARDS)[number]; onOpen: () => void }) {
  const [tilt, setTilt] = useState({ x: 0, y: 0, mx: 50, my: 30, on: false });
  return (
    <button onClick={onOpen}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
        setTilt({ x: (0.5 - py) * 10, y: (px - 0.5) * 12, mx: px * 100, my: py * 100, on: true });
      }}
      onPointerLeave={() => setTilt({ x: 0, y: 0, mx: 50, my: 30, on: false })}
      className="sx-live group relative h-[150px] short:h-[112px] tiny:h-[86px] rounded-2xl p-4 text-left text-white overflow-hidden"
      style={{
        background: c.grad,
        transform: `perspective(700px) rotateX(${tilt.x}deg) rotateY(${tilt.y}deg) translateY(${tilt.on ? -4 : 0}px)`,
        transition: tilt.on ? "transform .08s linear" : "transform .5s cubic-bezier(.2,.8,.2,1)",
        boxShadow: `inset 0 1px 0 rgba(255,255,255,.4), inset 0 -6px 0 ${c.edge}99, 0 12px 24px -10px ${c.edge}`,
      }}>
      <span className="absolute inset-0 pointer-events-none" style={{
        background: `radial-gradient(circle at ${tilt.mx}% ${tilt.my}%, rgba(255,255,255,${tilt.on ? 0.3 : 0.12}), transparent 60%)` }} />
      <div className="sx-anim sx-idle absolute top-2 short:top-0 left-1/2 -translate-x-1/2 short:scale-75 tiny:scale-[.55] origin-top">
        <div style={{ animation: "sx-float2 4s ease-in-out infinite", filter: c.extrude }}>{c.icon}</div>
      </div>
      <div className="absolute bottom-4 short:bottom-3 tiny:bottom-2 left-4 right-14">
        <div className="font-semibold text-[17px]">{c.title}</div>
        <div className="text-sm text-white/80">{c.sub}</div>
      </div>
      <span className="absolute bottom-4 right-4 grid place-items-center w-9 h-9 rounded-full bg-white/25"><ArrowRight size={18} /></span>
    </button>
  );
}

/* ---------------- Video preview (plays a real local file) ---------------- */
function VideoPreview() {
  const ref = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);

  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
  const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <section className="glass p-3 flex flex-col flex-1 min-w-0">
      <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        setSrc(URL.createObjectURL(f)); setName(f.name); setPlaying(false); setT(0);
      }} />
      <div className="relative flex-1 min-h-[170px] short:min-h-[110px] tiny:min-h-[70px] rounded-2xl overflow-hidden"
        style={{ background: "linear-gradient(180deg,#6d28d9 0%,#a855f7 45%,#f0abfc 75%,#4c1d95 100%)" }}>
        {src ? (
          <video ref={ref} src={src} className="absolute inset-0 w-full h-full object-contain bg-black"
            onTimeUpdate={(e) => setT(e.currentTarget.currentTime)} onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onClick={() => (playing ? ref.current?.pause() : ref.current?.play())} />
        ) : (
          <button onClick={() => fileRef.current?.click()} className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white">
            <span className="grid place-items-center w-16 h-16 rounded-full bg-black/60"><Film size={26} /></span>
            <span className="text-sm font-medium drop-shadow">Choose a video to preview</span>
          </button>
        )}
        {src && !playing && (
          <button onClick={() => ref.current?.play()} className="absolute inset-0 m-auto grid place-items-center w-16 h-16 rounded-full bg-black/70 text-white" title="Play">
            <Play size={28} fill="currentColor" />
          </button>
        )}
      </div>
      <div className="px-2 pt-3 pb-1">
        <input type="range" min={0} max={dur || 0} step={0.01} value={t} disabled={!src}
          onChange={(e) => { if (ref.current) ref.current.currentTime = +e.target.value; }}
          className="w-full accent-white h-1" />
        <div className="flex items-center justify-between text-xs mt-1">
          <div className="flex items-center gap-2">
            <button disabled={!src} onClick={() => (playing ? ref.current?.pause() : ref.current?.play())} title={playing ? "Pause" : "Play"}>
              {playing ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <span>{fmt(t)} / {fmt(dur)}</span>
          </div>
          <span className="truncate max-w-[45%] text-faint" title={name}>{name}</span>
          <div className="flex items-center gap-2">
            {src && <button className="text-faint hover:text-fg" onClick={() => fileRef.current?.click()}>Change</button>}
            <button disabled={!src} onClick={() => ref.current?.requestFullscreen()} title="Fullscreen"><Maximize size={15} /></button>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------- Weekly statistics (real activity) ---------------- */
function WeeklyStats() {
  const t = useT();
  const { data, error } = useEngineData(() => Engine.activity(7));
  const max = Math.max(1, ...(data?.map((d) => d.count) ?? [1]));
  const empty = data && data.every((d) => d.count === 0);
  return (
    <Panel className="h-full flex flex-col" title={t("Statistics")} action={<span className="text-sm text-muted bg-chip rounded-full px-3 py-1.5">Last 7 days</span>}>
      {error ? <ErrorNote message={error} /> : (
        <div className="relative flex-1 flex flex-col">
          <div className="flex-1 flex items-end justify-between gap-3 min-h-[90px] h-[150px] fit:h-auto fit:min-h-[56px] tiny:min-h-[36px] px-2">
            {(data ?? []).map((d) => {
              const day = new Date(d.date + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" });
              return (
                <div key={d.date} className="flex-1 flex flex-col items-center gap-2 h-full justify-end" title={`${d.count} actions`}>
                  <div className="w-full max-w-[28px] rounded-lg"
                    style={{ height: `${Math.max(4, (d.count / max) * 100)}%`, background: "linear-gradient(180deg,#a855f7,#3b82f6)", opacity: d.count ? 1 : 0.25 }} />
                  <span className="text-sm text-muted">{day}</span>
                </div>
              );
            })}
          </div>
          {empty && <p className="absolute inset-x-0 top-10 text-center text-sm text-muted">No activity in the last 7 days.</p>}
        </div>
      )}
    </Panel>
  );
}

/* ---------------- Recent projects (from the database) ---------------- */
function RecentProjects() {
  const t = useT();
  const { go, setNewProjectOpen } = useApp();
  const { data, error, loading } = useEngineData(() => Engine.projects(3));
  return (
    <Panel className="h-full flex flex-col" title={t("Recent Projects")} action={
      <button onClick={() => go("projects")} className="text-sm bg-chip rounded-full px-3 py-1.5 flex items-center gap-1 hover:brightness-125">
        {t("View All")} <ArrowRight size={14} />
      </button>}>
      {error ? <ErrorNote message={error} /> : loading ? <p className="text-sm text-muted">Loading…</p> :
        !data?.length ? (
          // compact, so the button always stays inside the card even when the row is short
          <div className="flex-1 min-h-0 flex items-center justify-center gap-4 flex-wrap text-center">
            <FolderOpen size={28} className="text-faint shrink-0" />
            <div className="text-left">
              <div className="font-semibold">No projects yet</div>
              <div className="text-sm text-muted">Your projects will appear here.</div>
            </div>
            <PrimaryButton onClick={() => setNewProjectOpen(true)}><Plus size={16} /> New Project</PrimaryButton>
          </div>
        ) : (
          <ul className="flex-1 min-h-0 overflow-y-auto scroll-thin pr-1 divide-y divide-[var(--panel-border)]">
            {data.map((p) => <ProjectRow key={p.id} p={p} />)}
          </ul>
        )}
    </Panel>
  );
}

function ProjectRow({ p }: { p: Project }) {
  const go = useApp((s) => s.go);
  return (
    <li className="flex items-center gap-4 py-2.5">
      <div className="w-[84px] h-[46px] rounded-lg grid place-items-center shrink-0"
        style={{ background: "linear-gradient(160deg,#4f46e5,#a855f7 60%,#f0abfc)" }}>
        <span className="grid place-items-center w-7 h-7 rounded-full bg-black/50 text-white"><Play size={13} fill="currentColor" /></span>
      </div>
      <div className="flex-1 min-w-0">
        <div className="font-medium truncate">{p.name}</div>
        <div className="text-sm text-muted">{p.type_label} • <span className="capitalize">{p.status}</span></div>
      </div>
      <span className="text-sm text-muted">{timeAgo(p.updated_at)}</span>
      <button onClick={() => go("projects")} title="Manage in Projects" className="p-1 rounded-lg hover:bg-chip"><MoreHorizontal size={18} /></button>
    </li>
  );
}
