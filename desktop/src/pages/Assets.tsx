import { AlertTriangle, AudioLines, Film, FolderOpen, FolderSearch, Image as ImageIcon, Link2, Plus, Scissors, Search, Trash2, Upload, Wand2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog, EmptyState, ErrorNote, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, mediaUrl, type Asset, type AssetKind, type ImportResult, type JobInfo, type SilenceResult, type Transcript, type Waveform } from "../services/engine";
import { useApp } from "../stores/app";
import { JobBar } from "./AIModels";

const KINDS: { id: AssetKind | "all"; label: string }[] = [
  { id: "all", label: "All" }, { id: "video", label: "Video" }, { id: "audio", label: "Audio" }, { id: "image", label: "Images" }];

export const fmtDur = (s?: number | null) => {
  if (s == null) return "";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const fmtSize = (b?: number | null) => (b == null ? "" : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(1)} MB`);

/** Polls a job until it ends. */
function useJob(onDone?: (j: JobInfo) => void) {
  const [job, setJob] = useState<JobInfo | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.status)) return;
    const t = setInterval(async () => {
      try {
        const j = await Engine.job(job.id);
        setJob(j);
        if (!["queued", "running"].includes(j.status)) done.current?.(j);
      } catch { /* engine restarting */ }
    }, 600);
    return () => clearInterval(t);
  }, [job]);
  return [job, setJob] as const;
}

export function Assets() {
  const { notify, refresh } = useApp();
  const [kind, setKind] = useState<AssetKind | "all">("all");
  const [q, setQ] = useState("");
  const [project, setProject] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const [lastImport, setLastImport] = useState<ImportResult | null>(null);
  const { data: projects } = useEngineData(Engine.projects);
  const params = useMemo(() => ({ kind: kind === "all" ? undefined : kind, q: q || undefined, project_id: project || undefined }), [kind, q, project]);
  const { data: assets, error, reload } = useEngineData(() => Engine.assets(params), [params.kind, params.q, params.project_id]);

  const [importJob, setImportJob] = useJob((j) => {
    if (j.status === "done") {
      const r = j.result as ImportResult;
      setLastImport(r);
      notify(`Imported ${r.imported.length}${r.updated.length ? `, updated ${r.updated.length}` : ""}${r.errors.length ? `, ${r.errors.length} could not be read` : ""}`,
        r.errors.length ? "error" : "success");
    } else if (j.status === "failed") notify(`Import failed: ${j.error}`, "error");
    reload(); refresh();
  });
  const [searchJob, setSearchJob] = useJob((j) => {
    const r = j.result as { relinked: unknown[]; still_missing: number } | null;
    notify(j.status === "done" && r ? `Found ${r.relinked.length} missing file(s); ${r.still_missing} still missing` : `Search failed: ${j.error}`,
      j.status === "done" ? "success" : "error");
    reload();
  });

  const importPaths = async (paths: string[]) => {
    if (!paths.length) return;
    setLastImport(null);
    try { setImportJob(await Engine.importAssets(paths, project || undefined)); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDrag(false);
    const files = [...e.dataTransfer.files];
    const paths = window.sx ? files.map((f) => window.sx!.pathForFile(f)).filter(Boolean) : [];
    if (!paths.length) { notify("Drag & drop import works in the SX Studio desktop app. Paste a file path instead.", "info"); return; }
    importPaths(paths);
  };

  const missing = assets?.filter((a) => a.status === "missing").length ?? 0;
  const current = assets?.find((a) => a.id === selected) ?? null;
  const importing = importJob && ["queued", "running"].includes(importJob.status);

  return (
    <div className={`grid gap-5 ${current ? "2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}>
      <div className="space-y-5 min-w-0">
        <Panel title="Assets" action={
          <div className="flex gap-2">
            {window.sx && <GhostButton onClick={async () => { const f = await window.sx!.pickFolder(); if (f) importPaths([f]); }}><FolderOpen size={15} /> Folder</GhostButton>}
            {window.sx && <PrimaryButton onClick={async () => importPaths(await window.sx!.pickFiles())}><Plus size={15} /> Import</PrimaryButton>}
          </div>}>
          <p className="text-sm text-muted">Your original files stay exactly where they are and are never changed — SX Studio only remembers where they are.</p>
          {!window.sx && (
            <form className="flex gap-2 mt-3" onSubmit={(e) => { e.preventDefault(); importPaths(pathInput.split("\n").map((s) => s.trim()).filter(Boolean)); setPathInput(""); }}>
              <input value={pathInput} onChange={(e) => setPathInput(e.target.value)} placeholder="Paste a file or folder path (C:\Videos\clip.mp4)"
                className="flex-1 rounded-xl bg-chip border border-line px-3 h-10 text-sm outline-none" />
              <PrimaryButton type="submit" disabled={!pathInput.trim()}>Import</PrimaryButton>
            </form>
          )}
          <div className={`mt-3 rounded-2xl border-2 border-dashed px-4 py-5 text-center text-sm transition ${drag ? "border-violet-400 bg-violet-500/10 text-fg" : "border-line text-faint"}`}>
            <Upload size={18} className="inline mr-2" /> Drop videos, audio, images or whole folders here
          </div>
          {importJob && importing && <JobBar j={importJob} />}
          {lastImport && (lastImport.errors.length > 0 || lastImport.skipped.length > 0) && (
            <div className="mt-3 text-xs space-y-1">
              {[...lastImport.errors, ...lastImport.skipped].slice(0, 6).map((e) => (
                <div key={e.path} className="text-amber-400 truncate" title={e.path}>⚠ {e.path.split(/[\\/]/).pop()}: {e.reason}</div>))}
            </div>
          )}
        </Panel>

        <Panel>
          <div className="flex flex-wrap items-center gap-2 mb-4">
            {KINDS.map((k) => (
              <button key={k.id} onClick={() => setKind(k.id)} className={`px-3 py-1 rounded-full text-sm ${kind === k.id ? "grad-accent text-white" : "bg-chip text-muted hover:text-fg"}`}>{k.label}</button>
            ))}
            <select value={project} onChange={(e) => setProject(e.target.value)} className="bg-chip border border-line rounded-full px-3 py-1 text-sm outline-none">
              <option value="">All projects</option>
              {projects?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <div className="flex items-center gap-2 rounded-full bg-chip border border-line px-3 h-8 flex-1 min-w-[160px]">
              <Search size={14} className="text-muted" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="flex-1 bg-transparent outline-none text-sm" />
            </div>
          </div>
          {missing > 0 && (
            <div className="mb-4 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-sm flex items-center gap-3">
              <AlertTriangle size={16} className="text-amber-400 shrink-0" />
              <span className="flex-1">{missing} file(s) were moved or renamed. Choose a folder and SX Studio will find them by their content.</span>
              {window.sx && <GhostButton disabled={!!searchJob && ["queued", "running"].includes(searchJob.status)}
                onClick={async () => { const f = await window.sx!.pickFolder(); if (f) setSearchJob(await Engine.searchMissing(f)); }}>
                <FolderSearch size={15} /> Find</GhostButton>}
            </div>
          )}
          {searchJob && ["queued", "running"].includes(searchJob.status) && <div className="mb-3"><JobBar j={searchJob} /></div>}
          {error && <ErrorNote message={error} />}
          {assets && assets.length === 0 && (
            <EmptyState icon={<Film size={28} />} title="No media yet" text="Import videos, audio or images to start. They will appear here with thumbnails and details." />
          )}
          <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(190px,1fr))]">
            {assets?.map((a) => <AssetCard key={a.id} a={a} active={a.id === selected} onClick={() => setSelected(a.id === selected ? null : a.id)} />)}
          </div>
        </Panel>
      </div>
      {current && <AssetDetail key={current.id} id={current.id} projects={projects ?? []} onChanged={reload}
        onRemoved={() => { setSelected(null); reload(); refresh(); }} />}
    </div>
  );
}

function AssetCard({ a, active, onClick }: { a: Asset; active: boolean; onClick: () => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const strip = mediaUrl(a.urls.strip);
  const Icon = a.kind === "audio" ? AudioLines : a.kind === "image" ? ImageIcon : Film;
  return (
    <button onClick={onClick} className={`text-left rounded-2xl overflow-hidden border transition ${active ? "border-violet-400 ring-2 ring-violet-400/40" : "border-line hover:border-violet-400/50"} bg-chip`}>
      <div className="relative aspect-video bg-black/40 grid place-items-center overflow-hidden"
        onMouseMove={(e) => { if (!strip) return; const r = e.currentTarget.getBoundingClientRect(); setHover(Math.min(9, Math.floor(((e.clientX - r.left) / r.width) * 10))); }}
        onMouseLeave={() => setHover(null)}>
        {hover !== null && strip ? (
          <div className="absolute inset-0 bg-no-repeat" style={{ backgroundImage: `url("${strip}")`, backgroundSize: "1000% 100%", backgroundPosition: `${(hover / 9) * 100}% 0` }} />
        ) : a.urls.thumb ? (
          <img src={mediaUrl(a.urls.thumb)} alt="" className="absolute inset-0 w-full h-full object-cover" loading="lazy" />
        ) : <Icon size={34} className="text-violet-300/70" />}
        {a.duration != null && a.kind !== "image" && <span className="absolute bottom-1.5 right-1.5 text-[11px] px-1.5 py-0.5 rounded bg-black/70 text-white tabular-nums">{fmtDur(a.duration)}</span>}
        {a.status !== "ok" && <span className="absolute top-1.5 left-1.5 text-[11px] px-1.5 py-0.5 rounded bg-amber-500 text-black font-medium">{a.status === "missing" ? "Missing" : "Changed"}</span>}
        {a.kind === "video" && !a.playable && !a.has_proxy && a.status === "ok" && <span className="absolute top-1.5 right-1.5 text-[10px] px-1.5 py-0.5 rounded bg-black/70 text-amber-300">needs preview</span>}
      </div>
      <div className="px-3 py-2">
        <div className="text-sm font-medium truncate" title={a.name}>{a.name}</div>
        <div className="text-[11px] text-faint truncate">
          {a.width ? `${a.width}×${a.height}` : a.kind}{a.fps ? ` · ${Math.round(a.fps * 100) / 100} fps` : ""}{a.vcodec ? ` · ${a.vcodec}` : a.acodec ? ` · ${a.acodec}` : ""} · {fmtSize(a.size)}
        </div>
      </div>
    </button>
  );
}

function AssetDetail({ id, projects, onChanged, onRemoved }: { id: string; projects: { id: string; name: string }[]; onChanged: () => void; onRemoved: () => void }) {
  const { notify } = useApp();
  const { data: a, reload, error } = useEngineData(() => Engine.asset(id), [id]);
  const [wave, setWave] = useState<Waveform | null>(null);
  const [sil, setSil] = useState<SilenceResult | null>(null);
  const [noise, setNoise] = useState(-35);
  const [minSil, setMinSil] = useState(0.5);
  const [time, setTime] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [relinkPath, setRelinkPath] = useState("");
  const [mismatch, setMismatch] = useState<string | null>(null);
  const player = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [proxyJob, setProxyJob] = useJob((j) => { notify(j.status === "done" ? `Preview copy ready (${(j.result as { encoder: string }).encoder})` : `Preview copy failed: ${j.error}`, j.status === "done" ? "success" : "error"); reload(); onChanged(); });
  const [asrJob, setAsrJob] = useJob();

  useEffect(() => { if (a?.has_waveform) Engine.waveform(id).then(setWave).catch(() => setWave(null)); }, [id, a?.has_waveform]);
  useEffect(() => { if (a?.silence) setSil(a.silence); }, [a?.silence]);

  const seek = useCallback((t: number) => { if (player.current) { player.current.currentTime = t; setTime(t); } }, []);
  if (error) return <Panel><ErrorNote message={error} /></Panel>;
  if (!a) return <Panel><p className="text-sm text-muted">Loading…</p></Panel>;

  const src = a.kind === "video" ? (a.has_proxy && !a.playable ? a.urls.proxy : a.playable ? a.urls.original : a.urls.proxy) : a.urls.original;
  const proxyRunning = proxyJob && ["queued", "running"].includes(proxyJob.status);
  const row = (k: string, v: React.ReactNode) => v || v === 0 ? <div className="flex justify-between gap-3 py-1.5 border-b border-line text-sm"><span className="text-muted">{k}</span><span className="text-right break-all">{v}</span></div> : null;

  const relink = async (path: string, force = false) => {
    try { await Engine.relinkAsset(a.id, path, force); setMismatch(null); notify("File relinked", "success"); reload(); onChanged(); }
    catch (e) { const m = e instanceof Error ? e.message : String(e); if (m.includes("not the same file")) setMismatch(path); else notify(m, "error"); }
  };

  return (
    <div className="space-y-5 min-w-0">
      <Panel title={<span className="truncate block max-w-[520px]" title={a.name}>{a.name}</span>}>
        {a.status === "missing" ? (
          <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 text-sm space-y-3">
            <div className="flex items-center gap-2"><AlertTriangle size={16} className="text-amber-400" /> The original file is not at <code className="text-xs break-all">{a.path}</code></div>
            <div className="flex flex-wrap gap-2">
              {window.sx && <GhostButton onClick={async () => { const f = (await window.sx!.pickFiles())[0]; if (f) relink(f); }}><Link2 size={15} /> Locate file…</GhostButton>}
              {!window.sx && <><input value={relinkPath} onChange={(e) => setRelinkPath(e.target.value)} placeholder="New path of the file" className="flex-1 rounded-xl bg-chip border border-line px-3 h-10 text-sm outline-none" />
                <GhostButton disabled={!relinkPath.trim()} onClick={() => relink(relinkPath.trim())}><Link2 size={15} /> Relink</GhostButton></>}
            </div>
            {mismatch && <div className="text-amber-300">That file has different content than the original. <button className="underline" onClick={() => relink(mismatch, true)}>Use it anyway</button></div>}
          </div>
        ) : a.kind === "image" ? (
          <img src={mediaUrl(a.urls.original)} alt={a.name} className="w-full max-h-[420px] object-contain rounded-xl bg-black/30" />
        ) : src ? (
          a.kind === "video"
            ? <video ref={player} src={mediaUrl(src)} controls className="w-full max-h-[420px] rounded-xl bg-black" onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} />
            : <audio ref={player} src={mediaUrl(src)} controls className="w-full" onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} />
        ) : (
          <div className="rounded-xl bg-black/40 aspect-video grid place-items-center text-center p-6">
            <div className="space-y-3">
              {a.urls.thumb && <img src={mediaUrl(a.urls.thumb)} alt="" className="mx-auto max-h-40 rounded-lg opacity-70" />}
              <p className="text-sm text-muted">This video ({a.vcodec}{a.info?.pix_fmt?.includes("10") ? ", 10-bit" : ""}) can't be played directly in the app.<br />Make a small preview copy — your original stays untouched.</p>
              {!proxyRunning && <PrimaryButton onClick={async () => setProxyJob(await Engine.makeProxy(a.id))}><Wand2 size={15} /> Create preview copy</PrimaryButton>}
            </div>
          </div>
        )}
        {proxyJob && proxyRunning && <JobBar j={proxyJob} />}
        {a.has_audio && wave && <WaveView wave={wave} sil={sil} time={time} onSeek={seek} />}
        {a.info?.notes?.map((n) => <p key={n} className="text-xs text-amber-300 mt-2">ⓘ {n}</p>)}
      </Panel>

      {a.has_audio && a.status !== "missing" && (
        <Panel title={<span className="flex items-center gap-2"><Scissors size={17} className="text-violet-400" /> Silence detection</span>}>
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2"><span className="w-24 shrink-0 text-muted">Quieter than</span>
              <input type="range" min={-60} max={-20} value={noise} onChange={(e) => setNoise(+e.target.value)} className="flex-1 min-w-0 accent-violet-500" /><span className="w-16 shrink-0 text-right whitespace-nowrap">{noise} dB</span></label>
            <label className="flex items-center gap-2"><span className="w-24 shrink-0 text-muted">Longer than</span>
              <input type="range" min={0.2} max={3} step={0.1} value={minSil} onChange={(e) => setMinSil(+e.target.value)} className="flex-1 min-w-0 accent-violet-500" /><span className="w-16 shrink-0 text-right whitespace-nowrap">{minSil.toFixed(1)} s</span></label>
          </div>
          <div className="flex items-center gap-3 mt-3">
            <GhostButton onClick={async () => { try { setSil(await Engine.detectSilence(a.id, noise, minSil)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }}>Detect silence</GhostButton>
            {sil && <span className="text-sm text-muted">{sil.silences.length} silent part(s) · {sil.silence_seconds}s silence · {sil.speech_seconds}s sound</span>}
          </div>
          {sil && sil.silences.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
              {sil.silences.slice(0, 40).map(([s, e]) => <button key={s} onClick={() => seek(s)} className="px-2 py-0.5 rounded bg-chip hover:brightness-125 tabular-nums">{fmtDur(s)}–{fmtDur(e)}</button>)}
            </div>
          )}
          <p className="text-xs text-faint mt-2">Cutting the silent parts arrives with the Silence &amp; Cut module (Phase 7).</p>
        </Panel>
      )}

      {a.has_audio && a.status !== "missing" && (
        <Panel title="Transcribe">
          <div className="flex items-center gap-3">
            <GhostButton disabled={!!asrJob && ["queued", "running"].includes(asrJob.status)} onClick={async () => {
              try { setAsrJob(await Engine.transcribe(a.path, "auto")); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
            }}>Transcribe with Whisper</GhostButton>
            <span className="text-xs text-faint min-w-0">Uses the Whisper model from the AI Model Manager.</span>
          </div>
          {asrJob && ["queued", "running"].includes(asrJob.status) && <JobBar j={asrJob} />}
          {asrJob?.status === "failed" && <div className="mt-2"><ErrorNote message={asrJob.error ?? ""} /></div>}
          {asrJob?.status === "done" && (() => { const t = asrJob.result as Transcript; return (
            <div className="mt-3 max-h-60 overflow-y-auto scroll-thin space-y-1 text-sm">
              {t.segments.map((s, i) => <button key={i} onClick={() => seek(s.start)} className="w-full text-left flex gap-3 rounded-lg bg-chip px-3 py-1.5 hover:brightness-125">
                <span className="text-faint tabular-nums w-12 shrink-0">{fmtDur(s.start)}</span><span>{s.text}</span></button>)}
              {t.segments.length === 0 && <p className="text-muted">No speech found.</p>}
            </div>); })()}
        </Panel>
      )}

      <Panel title="Details">
        {row("Type", a.kind)}
        {row("Duration", fmtDur(a.duration))}
        {row("Resolution", a.width ? `${a.width} × ${a.height}${a.info?.rotation ? ` (rotated ${a.info.rotation}°)` : ""}` : null)}
        {row("Frame rate", a.fps ? `${a.fps} fps${a.info?.vfr ? " (variable)" : ""}` : null)}
        {row("Video", a.vcodec ? `${a.vcodec}${a.info?.pix_fmt ? ` · ${a.info.pix_fmt}` : ""}${a.info?.hdr ? " · HDR" : ""}` : null)}
        {row("Audio", a.acodec ? `${a.acodec}${a.info?.sample_rate ? ` · ${a.info.sample_rate / 1000} kHz` : ""}${a.info?.channels ? ` · ${a.info.channels} ch` : ""}` : a.kind !== "image" ? "none" : null)}
        {row("Bit rate", a.info?.bit_rate ? `${(a.info.bit_rate / 1e6).toFixed(1)} Mb/s` : null)}
        {row("Container", a.info?.container)}
        {row("Size", fmtSize(a.size))}
        {row("Location", <code className="text-xs">{a.path}</code>)}
        <div className="flex items-center justify-between gap-3 py-2 text-sm">
          <span className="text-muted">Project</span>
          <select value={a.project_id ?? ""} onChange={async (e) => { await Engine.setAssetProject(a.id, e.target.value || null); reload(); onChanged(); }}
            className="bg-chip border border-line rounded-full px-3 py-1 text-sm outline-none max-w-[60%]">
            <option value="">— none —</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="flex justify-end mt-2">
          <GhostButton onClick={() => setConfirmRemove(true)}><Trash2 size={15} /> Remove from library</GhostButton>
        </div>
      </Panel>

      <Dialog open={confirmRemove} onClose={() => setConfirmRemove(false)} title="Remove from library?">
        <p className="text-sm text-muted"><b className="text-fg">{a.name}</b> will be removed from SX Studio's library together with its thumbnails and preview copy.
          <br /><br />Your original file is <b className="text-fg">not deleted</b>; it stays at <code className="text-xs">{a.path}</code>.</p>
        <div className="flex justify-end gap-2 mt-5">
          <GhostButton onClick={() => setConfirmRemove(false)}>Cancel</GhostButton>
          <PrimaryButton onClick={async () => { setConfirmRemove(false); await Engine.removeAsset(a.id); notify("Removed from library", "success"); onRemoved(); }}><Trash2 size={15} /> Remove</PrimaryButton>
        </div>
      </Dialog>
    </div>
  );
}

function WaveView({ wave, sil, time, onSeek }: { wave: Waveform; sil: SilenceResult | null; time: number; onSeek: (t: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth * dpr, H = c.clientHeight * dpr;
    c.width = W; c.height = H;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, W, H);
    const d = wave.duration || 1;
    if (sil) {
      g.fillStyle = "rgba(251,191,36,0.18)";
      for (const [s, e] of sil.silences) g.fillRect((s / d) * W, 0, ((e - s) / d) * W, H);
    }
    const n = wave.peaks.length, mid = H / 2;
    for (let x = 0; x < W; x++) {
      const i = Math.min(n - 1, Math.floor((x / W) * n));
      const p = wave.peaks[i] * mid * 0.95, r = wave.rms[i] * mid * 0.95;
      g.fillStyle = "rgba(167,139,250,0.45)"; g.fillRect(x, mid - p, 1, p * 2);
      g.fillStyle = "rgba(217,70,239,0.9)"; g.fillRect(x, mid - r, 1, r * 2);
    }
    g.fillStyle = "#fff"; g.fillRect((time / d) * W, 0, Math.max(1, dpr), H);
  }, [wave, sil, time]);
  return <canvas ref={ref} className="w-full h-20 mt-3 rounded-lg bg-black/30 cursor-pointer" title="Click to jump"
    onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(((e.clientX - r.left) / r.width) * wave.duration); }} />;
}
