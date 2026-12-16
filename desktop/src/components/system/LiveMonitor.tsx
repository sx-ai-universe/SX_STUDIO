import { useEngineData } from "../../hooks/useEngineData";
import { useLiveStats } from "../../hooks/useLiveStats";
import { Engine, type SystemStats } from "../../services/engine";
import { Panel } from "../ui";

type Metric = { label: string; color: string; value: (s: SystemStats) => number | null; detail: (s: SystemStats) => string };

const METRICS: Metric[] = [
  { label: "CPU", color: "#60a5fa", value: (s) => s.cpu_percent, detail: (s) => `${Math.round(s.cpu_percent)}%${s.cpu_temperature_c != null ? ` · ${Math.round(s.cpu_temperature_c)}°C` : ""}` },
  { label: "RAM", color: "#a78bfa", value: (s) => s.ram_percent, detail: (s) => `${s.ram_used_gb} / ${s.ram_total_gb} GB` },
  { label: "GPU", color: "#f472b6", value: (s) => s.gpu?.util_percent ?? null, detail: (s) => s.gpu ? `${s.gpu.util_percent}%${s.gpu.temperature_c != null ? ` · ${s.gpu.temperature_c}°C` : ""}` : "No NVIDIA GPU" },
  { label: "VRAM", color: "#22d3ee", value: (s) => s.gpu ? (100 * s.gpu.vram_used_mb) / s.gpu.vram_total_mb : null,
    detail: (s) => s.gpu ? `${(s.gpu.vram_used_mb / 1024).toFixed(1)} / ${(s.gpu.vram_total_mb / 1024).toFixed(0)} GB` : "—" },
];

function Spark({ values, color }: { values: number[]; color: string }) {
  const W = 200, H = 44;
  if (values.length < 2) return <div className="h-11" />;
  const step = W / 59; // 60 samples across the width; new samples enter from the right
  const x0 = W - (values.length - 1) * step;
  const pts = values.map((v, i) => `${(x0 + i * step).toFixed(1)},${(H - (Math.min(100, v) / 100) * (H - 2) - 1).toFixed(1)}`);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-11" preserveAspectRatio="none">
      <polygon points={`${x0},${H} ${pts.join(" ")} ${W},${H}`} fill={color} opacity="0.15" />
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function LiveMonitor() {
  const { latest, history, connected } = useLiveStats();
  return (
    <Panel title="Live System Monitor" action={
      <span className="flex items-center gap-2 text-xs text-muted">
        <span className={`w-2 h-2 rounded-full ${connected ? "bg-ok" : "bg-faint"}`} />
        {connected ? "Live · every second" : "Connecting…"}
      </span>}>
      <div className="grid grid-cols-2 gap-3">
        {METRICS.map((m) => {
          const vals = history.map(m.value).filter((v): v is number => v != null);
          return (
            <div key={m.label} className="rounded-xl bg-chip p-3">
              <div className="flex justify-between text-sm">
                <span className="font-medium" style={{ color: m.color }}>{m.label}</span>
                <span>{latest ? m.detail(latest) : "…"}</span>
              </div>
              <Spark values={vals} color={m.color} />
            </div>
          );
        })}
      </div>
      {latest?.workload && <WorkloadLine s={latest} />}
    </Panel>
  );
}

/** What SX Studio itself may use right now, and a warning when the PC runs hot. */
function WorkloadLine({ s }: { s: SystemStats }) {
  const w = s.workload!;
  const g = s.gpu;
  return (
    <div className="mt-3 text-xs">
      {w.warnings.length > 0 && (
        <div className={`rounded-xl px-3 py-2 mb-2 font-medium ${w.thermal === "hot" ? "bg-red-500/15 text-red-300" : "bg-amber-500/15 text-amber-300"}`}>
          {w.warnings.join(" · ")}
        </div>
      )}
      <div className="text-faint">
        SX Studio may use {w.threads} of {w.threads_total} CPU threads{w.priority === "below_normal" ? " at low priority" : ""}
        {g?.power_w != null ? ` · GPU ${g.power_w} W of ${g.power_limit_w} W` : ""}
        {g?.encoder_percent ? ` · video encoder ${g.encoder_percent}%` : ""}
        {!w.cpu_sensor ? " · CPU temperature: Windows does not report it (run LibreHardwareMonitor to see it)" : ""}
      </div>
    </div>
  );
}

export function DrivesPanel() {
  const { data } = useEngineData(Engine.drives, [], 30000);
  return (
    <Panel title="Storage">
      {!data ? <p className="text-sm text-muted">Reading drives…</p> : (
        <ul className="space-y-2.5">
          {data.map((d) => (
            <li key={d.mount}>
              <div className="flex justify-between text-sm">
                <span className="font-medium">{d.mount.replace(/\\$/, "")}</span>
                <span className="text-muted">{d.free_gb} GB free of {d.total_gb} GB</span>
              </div>
              <div className="h-2 rounded-full bg-chip overflow-hidden mt-1">
                <div className="h-full" style={{ width: `${d.percent}%`, background: d.percent > 90 ? "#ef4444" : "linear-gradient(90deg,#8b5cf6,#d946ef)" }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
