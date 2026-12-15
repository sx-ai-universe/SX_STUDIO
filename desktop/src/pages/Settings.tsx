import { CheckCircle2, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { DrivesPanel, LiveMonitor } from "../components/system/LiveMonitor";
import { PerformancePanel } from "../components/system/PerformancePanel";
import { ErrorNote, Panel } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine } from "../services/engine";
import { useApp } from "../stores/app";

const Ok = ({ ok }: { ok: boolean }) => ok ? <CheckCircle2 size={16} className="text-ok inline" /> : <XCircle size={16} className="text-red-400 inline" />;

export function Settings() {
  const { theme, toggleTheme, userName, setUserName } = useApp();
  const [name, setName] = useState(userName);
  const [version, setVersion] = useState<string>("0.1.0 (preview)");
  const { data: info, error } = useEngineData(Engine.info);
  const { data: stats } = useEngineData(Engine.stats, [], 2000);

  useEffect(() => { window.sx?.appVersion().then(setVersion); }, []);

  const row = (k: string, v: React.ReactNode, key: string = k) => (
    <div key={key} className="flex justify-between gap-4 py-2 border-b border-line last:border-0"><span className="text-muted">{k}</span><span className="text-right">{v}</span></div>
  );

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Panel title="Profile & Appearance">
        <label className="block mb-4">
          <span className="text-sm text-muted">Display name</span>
          <div className="flex gap-2 mt-1">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40}
              className="flex-1 rounded-xl bg-chip border border-line px-4 h-11 outline-none" />
            <button onClick={() => name.trim() && setUserName(name.trim())} disabled={!name.trim() || name.trim() === userName}
              className="rounded-xl px-4 grad-accent text-white disabled:opacity-40">Save</button>
          </div>
        </label>
        <div className="flex items-center justify-between">
          <span>Theme</span>
          <div className="flex bg-chip rounded-full p-1">
            {(["dark", "light"] as const).map((t) => (
              <button key={t} onClick={() => theme !== t && toggleTheme()}
                className={`px-4 py-1.5 rounded-full text-sm capitalize ${theme === t ? "grad-accent text-white" : ""}`}>{t}</button>
            ))}
          </div>
        </div>
        <p className="text-xs text-faint mt-4">These preferences are remembered between sessions.</p>
      </Panel>

      <Panel title="System">
        {error && <ErrorNote message={error} />}
        {info && (
          <>
            {row("Windows", info.os)}
            {row("CPU", `${info.cpu.name} (${info.cpu.cores} cores / ${info.cpu.threads} threads)`)}
            {row("RAM", `${info.ram_total_gb} GB${stats ? ` · ${Math.round(stats.ram_percent)}% used` : ""}`)}
            {info.gpus.length ? info.gpus.map((g, i) => row("GPU", `${g.name} · ${(g.vram_total_mb / 1024).toFixed(0)} GB VRAM · driver ${g.driver_version} · CUDA ${g.cuda_driver_version}`, `gpu-${i}`))
              : row("GPU", "No NVIDIA GPU detected — CPU mode")}
            {stats?.gpu && row("GPU now", `${stats.gpu.util_percent}% · VRAM ${(stats.gpu.vram_used_mb / 1024).toFixed(1)} / ${(stats.gpu.vram_total_mb / 1024).toFixed(0)} GB${stats.gpu.temperature_c != null ? ` · ${stats.gpu.temperature_c}°C` : ""}`)}
            {row("FFmpeg", info.ffmpeg.version ? <><Ok ok /> {info.ffmpeg.version.split(" Copyright")[0]}</> : <><Ok ok={false} /> Not found</>)}
            {row("NVENC H.264 / HEVC", <><Ok ok={info.ffmpeg.nvenc_h264} /> / <Ok ok={info.ffmpeg.nvenc_hevc} /> <span className="text-xs text-faint">(tested by a real encode)</span></>)}
            {row("NVDEC H.264", <><Ok ok={info.ffmpeg.nvdec_h264} /> <span className="text-xs text-faint">(tested by a real decode)</span></>)}
            {row("CPU encoders", Object.entries(info.ffmpeg.encoders).map(([k, ok]) => <span key={k} className="ml-2 whitespace-nowrap"><Ok ok={ok} /> {k}</span>))}
            {row("SX Studio version", version)}
          </>
        )}
        {!info && !error && <p className="text-sm text-muted">Detecting hardware…</p>}
      </Panel>

      <div className="xl:col-span-2"><PerformancePanel /></div>
      <LiveMonitor />
      <DrivesPanel />
    </div>
  );
}
