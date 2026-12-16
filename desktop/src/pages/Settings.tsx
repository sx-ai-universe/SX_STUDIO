import { CheckCircle2, FolderOpen, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { DrivesPanel, LiveMonitor } from "../components/system/LiveMonitor";
import { PerformancePanel } from "../components/system/PerformancePanel";
import { CleanupPanel } from "../components/system/CleanupPanel";
import { ErrorNote, GhostButton, Panel, PrimaryButton } from "../components/ui";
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

      <StoragePanel />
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

      <div className="xl:col-span-2"><CleanupPanel /></div>
      <div className="xl:col-span-2"><PerformancePanel /></div>
      <LiveMonitor />
      <DrivesPanel />
    </div>
  );
}

/** Where SX Studio puts big files. Nothing has to live on C: — pick any drive. */
function StoragePanel() {
  const { notify } = useApp();
  const { data, reload } = useEngineData(Engine.storage, []);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const rows: { key: "output_dir" | "models_dir" | "cache_dir"; label: string; text: string }[] = [
    { key: "output_dir", label: "Exports", text: "Videos, SRT, JSON, XML and transparent captions you export." },
    { key: "models_dir", label: "AI models", text: "Whisper and language models you download (several GB each). Already downloaded models stay in the old folder — move them there yourself or download again." },
    { key: "cache_dir", label: "Previews & cache", text: "Thumbnails, waveforms and preview copies. Safe to delete; rebuilt when needed." },
  ];
  const set = async (key: string, value: string | null) => {
    try { await Engine.setStorage({ [key]: value }); reload(); notify(value ? `Saved: ${value}` : "Back to the default folder", "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  return (
    <Panel title="Storage folders">
      <DataLocation />
      <p className="text-sm text-muted mb-3">Optional: send one kind of file somewhere else. By default all of them go into the SX Studio folder above.</p>
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.key} className="rounded-xl bg-chip px-4 py-3 flex flex-wrap items-center gap-3">
            <div className="min-w-[220px] flex-1">
              <div className="font-medium text-sm">{r.label}</div>
              <div className="text-xs break-all text-fg/90 mt-0.5">{data?.effective[r.key] ?? "…"}</div>
              <div className="text-[11px] text-faint mt-0.5">{r.text}</div>
            </div>
            {window.sx ? (
              <GhostButton onClick={async () => { const p = await window.sx!.pickFolder(); if (p) set(r.key, p); }}><FolderOpen size={15} /> Choose…</GhostButton>
            ) : (
              <span className="flex gap-1.5">
                <input value={typed[r.key] ?? ""} onChange={(e) => setTyped({ ...typed, [r.key]: e.target.value })} placeholder="D:\\SX Studio" className="w-48 bg-black/30 rounded-full px-3 h-9 text-xs outline-none" />
                <GhostButton disabled={!typed[r.key]?.trim()} onClick={() => set(r.key, typed[r.key].trim())}>Set</GhostButton>
              </span>
            )}
            {data?.picked[r.key] && <button className="text-xs text-muted underline" onClick={() => set(r.key, null)}>Use default</button>}
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** The one folder (any drive) that holds everything SX Studio writes. Nothing goes to C: once it is set. */
function DataLocation() {
  const [loc, setLoc] = useState<{ data_dir: string | null; on_c: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { window.sx?.dataLocation?.().then(setLoc).catch(() => setLoc(null)); }, []);
  if (!window.sx?.dataLocation) return null;
  const bad = !loc?.data_dir || loc.on_c;
  return (
    <div className={`rounded-2xl px-4 py-3 mb-4 flex flex-wrap items-center gap-3 ${bad ? "bg-red-500/10 ring-1 ring-red-400/40" : "bg-violet-500/15 ring-1 ring-violet-400/40"}`}>
      <div className="flex-1 min-w-[260px]">
        <div className="font-semibold">SX Studio folder — everything goes here</div>
        <div className="text-sm break-all mt-0.5">{loc?.data_dir ?? "Not chosen yet — files still go to C: (AppData)"}</div>
        <div className="text-xs text-muted mt-0.5">Database, your fonts, cache, AI models, exports, temp files and the app's own files. Changing it moves your files there and restarts SX Studio.</div>
      </div>
      <PrimaryButton disabled={busy} onClick={async () => { setBusy(true); try { await window.sx!.changeDataLocation!(); } finally { setBusy(false); } }}>
        <FolderOpen size={15} /> {loc?.data_dir ? "Change…" : "Choose folder…"}
      </PrimaryButton>
    </div>
  );
}
