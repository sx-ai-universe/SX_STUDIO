import { ArrowRight, Database, Film, FolderOpen, Layers, Maximize, MoreHorizontal, Pause, Play, Plus, Scissors, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SxHero3D } from "../components/SxHero3D";
import { StudioCube, SystemPulse } from "./DashboardExtras";
import { EmptyState, ErrorNote, GhostButton, Panel, PrimaryButton, timeAgo } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type DayCount, type Project } from "../services/engine";
import { useApp } from "../stores/app";
import type { PageId } from "../modules/registry";

export function Dashboard() {
  return (
    // On a very wide screen (2400px+, e.g. 5120x1440) everything sits in 4 columns and fills exactly one screen height.
    <div className="flex-1 min-h-0 grid gap-5 grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_minmax(0,0.62fr)]
      min-[2400px]:grid-cols-4 min-[2400px]:grid-rows-[auto_auto_minmax(230px,1fr)_minmax(370px,1.45fr)] [&>*]:min-w-0">
      <div className="min-[2400px]:col-span-2 min-[2400px]:row-start-1"><Welcome /></div>
      <div className="min-[2400px]:col-start-3 min-[2400px]:row-start-1"><CreativeGrowth /></div>
      <div className="xl:col-span-2 min-[2400px]:col-span-4 min-[2400px]:row-start-2"><StatCards /></div>
      <div className="min-[2400px]:col-span-2 min-[2400px]:row-start-3"><CreativeModules /></div>
      <div className="min-[2400px]:col-start-4 min-[2400px]:row-start-1 flex"><VideoPreview /></div>
      <div className="min-[2400px]:col-start-3 min-[2400px]:row-start-3"><WeeklyStats /></div>
      <div className="min-[2400px]:col-start-4 min-[2400px]:row-start-3"><RecentProjects /></div>
      <div className="min-[2400px]:col-span-2 min-[2400px]:row-start-4"><SystemPulse /></div>
      <div className="min-[2400px]:col-span-2 min-[2400px]:col-start-3 min-[2400px]:row-start-4"><StudioCube /></div>
    </div>
  );
}

/* ---------------- Welcome ---------------- */
function Welcome() {
  const { userName, setNewProjectOpen, go } = useApp();
  return (
    <section className="glass relative overflow-hidden p-8 min-h-[236px] h-full flex items-center">
      <div className="relative z-10 max-w-[56%]">
        <h1 className="text-[38px] font-extrabold leading-tight">Welcome back,<br /><span className="grad-text">{userName}</span> 👋</h1>
        <p className="text-lg text-muted mt-2">Your Creative World. Powered by AI.</p>
        <div className="flex flex-wrap gap-3 mt-6">
          <PrimaryButton onClick={() => setNewProjectOpen(true)}><Plus size={18} /> Start New Project</PrimaryButton>
          <GhostButton onClick={() => go("help")}><Play size={16} /> Watch Tutorial</GhostButton>
        </div>
      </div>
      <div className="absolute right-0 top-0 bottom-0 w-[52%] pointer-events-none"><SxHero3D /></div>
    </section>
  );
}

/* ---------------- Creative Growth (real activity) ---------------- */
type Range = "week" | "month";
function CreativeGrowth() {
  const [range, setRange] = useState<Range>("month");
  const days = range === "week" ? 7 : new Date().getDate();
  const { data, error } = useEngineData(() => Engine.activity(days), [days]);
  const total = data?.reduce((a, d) => a + d.count, 0) ?? 0;

  return (
    <Panel className="h-full" title="Creative Growth" action={
      <select value={range} onChange={(e) => setRange(e.target.value as Range)}
        className="bg-chip border border-line rounded-full px-3 py-1.5 text-sm outline-none">
        <option value="week">This Week</option>
        <option value="month">This Month</option>
      </select>}>
      {error ? <ErrorNote message={error} /> : (
        <>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-bold">{total}</span>
            <span className="text-sm text-muted">project actions {range === "week" ? "in the last 7 days" : "this month"}</span>
          </div>
          <GrowthChart data={data ?? []} />
        </>
      )}
    </Panel>
  );
}

function GrowthChart({ data }: { data: DayCount[] }) {
  const W = 460, H = 130, P = 6;
  const cum = useMemo(() => { let s = 0; return data.map((d) => (s += d.count)); }, [data]);
  const max = Math.max(1, ...cum);
  if (cum.length === 0 || cum[cum.length - 1] === 0)
    return <p className="text-sm text-muted mt-6">No activity yet. Create a project and your growth will show here.</p>;
  const pts = cum.map((v, i) => [P + (i * (W - 2 * P)) / Math.max(1, cum.length - 1), H - P - (v / max) * (H - 2 * P)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[140px] mt-2" preserveAspectRatio="none">
      <defs>
        <linearGradient id="gl" x1="0" x2="1"><stop offset="0" stopColor="#3b82f6" /><stop offset="1" stopColor="#a855f7" /></linearGradient>
        <linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8b5cf6" stopOpacity=".45" /><stop offset="1" stopColor="#8b5cf6" stopOpacity="0" /></linearGradient>
      </defs>
      <path d={`${line} L${lx},${H} L${P},${H} Z`} fill="url(#ga)" />
      <path d={line} fill="none" stroke="url(#gl)" strokeWidth="3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={lx} cy={ly} r="5" fill="#fff" stroke="#3b82f6" strokeWidth="3" />
    </svg>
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
      <div className="glass p-5 flex items-center gap-4">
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
  return <div className="grid place-items-center w-14 h-14 rounded-2xl shrink-0" style={{ background: `${color}22`, color }}>{children}</div>;
}

function StatCard({ icon, color, value, label, sub, hint }: { icon: React.ReactNode; color: string; value: React.ReactNode; label: string; sub?: string; hint?: string }) {
  return (
    <div className="glass p-5 flex items-center gap-4" title={hint}>
      <IconTile color={color}>{icon}</IconTile>
      <div className="min-w-0">
        <div className="text-2xl font-bold">{value}</div>
        <div className="text-sm text-muted">{label}</div>
        {sub && <div className="text-xs text-faint mt-0.5 truncate">{sub}</div>}
      </div>
    </div>
  );
}

/* ---------------- Creative modules ---------------- */
// extrude = stacked drop-shadows that give the icon a solid 3D side
const ext = (a: string, b: string) => [1, 2, 3, 4, 5, 6].map((i) => `drop-shadow(${i > 3 ? 1 : 1}px 1px 0 ${i > 3 ? b : a})`).join(" ") + " drop-shadow(6px 10px 10px rgba(0,0,0,.45))";
const CARDS: { id: PageId; title: string; sub: string; grad: string; edge: string; extrude: string; icon: React.ReactNode }[] = [
  { id: "caption-studio", title: "Caption Studio", sub: "AI subtitle & captions", grad: "linear-gradient(135deg,#2563eb,#7c3aed)", edge: "#312e81",
    extrude: ext("#c7d2fe", "#4338ca"), icon: <span className="text-7xl font-black italic">Aa</span> },
  { id: "motion-graphics", title: "Motion Graphics", sub: "Create stunning motion", grad: "linear-gradient(135deg,#7c3aed,#a21caf)", edge: "#581c87",
    extrude: ext("#f5d0fe", "#7e22ce"), icon: <Play size={66} fill="currentColor" /> },
  { id: "auto-cut", title: "Auto Cut", sub: "Smart video editing", grad: "linear-gradient(135deg,#db2777,#f43f5e)", edge: "#881337",
    extrude: ext("#fecdd3", "#be123c"), icon: <Scissors size={66} strokeWidth={2.4} /> },
];

function CreativeModules() {
  const go = useApp((s) => s.go);
  return (
    <Panel className="h-full flex flex-col" title={<span className="flex items-center gap-2"><span className="text-violet-400">✦</span> Creative Modules</span>}>
      <div className="flex-1 grid grid-cols-3 gap-5 pb-3 px-1">
        {CARDS.map((c) => <ModuleCard3D key={c.id} c={c} onOpen={() => go(c.id)} />)}
      </div>
    </Panel>
  );
}

/** A card with real depth: it tilts toward the mouse, the icon and text float at different heights, and a light follows the pointer. */
function ModuleCard3D({ c, onOpen }: { c: (typeof CARDS)[number]; onOpen: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [tilt, setTilt] = useState({ x: 0, y: 0, mx: 50, my: 30, on: false });
  return (
    <button ref={ref} onClick={onOpen}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
        setTilt({ x: (0.5 - py) * 18, y: (px - 0.5) * 22, mx: px * 100, my: py * 100, on: true });
      }}
      onPointerLeave={() => setTilt({ x: 0, y: 0, mx: 50, my: 30, on: false })}
      className="relative min-h-[170px] h-full rounded-3xl text-left text-white outline-none"
      style={{
        background: c.grad, transformStyle: "preserve-3d",
        transform: `perspective(900px) rotateX(${tilt.x + 4}deg) rotateY(${tilt.y}deg) translateZ(${tilt.on ? 24 : 0}px)`,
        transition: tilt.on ? "transform .08s linear" : "transform .6s cubic-bezier(.2,.8,.2,1)",
        // stacked shadows give the card a real edge/thickness, then a soft drop shadow under it
        boxShadow: `inset 0 1px 0 rgba(255,255,255,.45), inset 0 0 40px rgba(255,255,255,.12),
          0 1px 0 ${c.edge}, 0 2px 0 ${c.edge}, 0 3px 0 ${c.edge}, 0 4px 0 ${c.edge}, 0 5px 0 ${c.edge}, 0 6px 0 ${c.edge}, 0 7px 0 ${c.edge}, 0 8px 0 ${c.edge},
          0 22px 40px -8px ${c.edge}cc`,
      }}>
      <span className="absolute inset-0 rounded-3xl pointer-events-none" style={{
        background: `radial-gradient(circle at ${tilt.mx}% ${tilt.my}%, rgba(255,255,255,${tilt.on ? 0.35 : 0.18}), transparent 55%)` }} />
      <span className="absolute inset-0 rounded-3xl overflow-hidden pointer-events-none">
        <span className="absolute -right-10 -top-10 w-40 h-40 rounded-full bg-white/10" />
        <span className="absolute -left-8 -bottom-12 w-32 h-32 rounded-full bg-black/10" />
      </span>
      <span className="sx-anim absolute left-1/2 top-[32%] -translate-x-1/2 -translate-y-1/2 scale-75 min-[2400px]:scale-100" style={{ transformStyle: "preserve-3d" }}>
        <span className="block" style={{ animation: "sx-float 4s ease-in-out infinite", filter: c.extrude }}>{c.icon}</span>
      </span>
      <span className="absolute bottom-4 left-5 right-16" style={{ transform: "translateZ(40px)" }}>
        <span className="block font-semibold text-[18px] drop-shadow truncate">{c.title}</span>
        <span className="block text-sm text-white/85 truncate">{c.sub}</span>
      </span>
      <span className="absolute bottom-4 right-4 grid place-items-center w-10 h-10 rounded-full bg-white/25 backdrop-blur"
        style={{ transform: "translateZ(50px)", boxShadow: "0 6px 14px rgba(0,0,0,.25)" }}><ArrowRight size={18} /></span>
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
      <div className="relative flex-1 min-h-[170px] rounded-2xl overflow-hidden"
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
  const { data, error } = useEngineData(() => Engine.activity(7));
  const max = Math.max(1, ...(data?.map((d) => d.count) ?? [1]));
  const empty = data && data.every((d) => d.count === 0);
  return (
    <Panel className="h-full flex flex-col" title="Statistics" action={<span className="text-sm text-muted bg-chip rounded-full px-3 py-1.5">Last 7 days</span>}>
      {error ? <ErrorNote message={error} /> : (
        <div className="relative flex-1 flex flex-col">
          <div className="flex-1 flex items-end justify-between gap-3 min-h-[150px] px-2">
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
  const { go, setNewProjectOpen } = useApp();
  const { data, error, loading } = useEngineData(() => Engine.projects(3));
  return (
    <Panel className="h-full" title="Recent Projects" action={
      <button onClick={() => go("projects")} className="text-sm bg-chip rounded-full px-3 py-1.5 flex items-center gap-1 hover:brightness-125">
        View All <ArrowRight size={14} />
      </button>}>
      {error ? <ErrorNote message={error} /> : loading ? <p className="text-sm text-muted">Loading…</p> :
        !data?.length ? (
          <EmptyState icon={<FolderOpen size={32} />} title="No projects yet" text="Your projects will appear here."
            action={<PrimaryButton onClick={() => setNewProjectOpen(true)}><Plus size={16} /> New Project</PrimaryButton>} />
        ) : (
          <ul className="divide-y divide-[var(--panel-border)]">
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
