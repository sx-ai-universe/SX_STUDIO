import { AudioLines, Brain, CheckCircle2, Cpu, Download, FileAudio, Play, ShieldCheck, Square, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Dialog, ErrorNote, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type JobInfo, type ModelInfo, type ModelsResponse, type Transcript } from "../services/engine";
import { useApp } from "../stores/app";

const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

export function AIModels() {
  const { notify } = useApp();
  // Poll faster while something is downloading so the progress bar is live.
  const [busy, setBusy] = useState(false);
  const { data, error, reload } = useEngineData(Engine.models, [], busy ? 1000 : 5000);
  const { data: llm, reload: reloadLlm } = useEngineData(Engine.llmStatus, [], 2000);
  const { data: info } = useEngineData(Engine.info, []);
  const [confirmRemove, setConfirmRemove] = useState<ModelInfo | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => { setBusy(!!data?.models.some((m) => m.job)); }, [data]);

  const groups = useMemo(() => {
    const by = (k: ModelInfo["kind"]) => (data?.models ?? []).filter((m) => m.kind === k);
    return [
      { kind: "runtime" as const, title: "AI Runtime", icon: Cpu, text: "The engine that runs language models. Install the one marked Recommended for your PC.", items: by("runtime").filter((m) => m.id !== "whisper-gpu") },
      { kind: "asr" as const, title: "Speech to Text (Whisper)", icon: AudioLines, text: "Turns speech in your videos into text with word timings — used for captions.", items: [...by("asr"), ...by("runtime").filter((m) => m.id === "whisper-gpu")] },
      { kind: "llm" as const, title: "Language Models (SX AI Assistant)", icon: Brain, text: "The brain of the SX AI Assistant. Runs fully on this PC; nothing is sent to the internet.", items: by("llm") },
    ];
  }, [data]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) notify(ok, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
    finally { reload(); }
  };

  const startAi = async () => {
    setStarting(true);
    try { const s = await Engine.llmStart(); notify(`AI started: ${s.model_id}`, "success"); }
    catch (e) { notify(`Could not start AI: ${e instanceof Error ? e.message : e}`, "error"); }
    finally { setStarting(false); reloadLlm(); }
  };

  if (error) return <Panel title="AI Model Manager"><ErrorNote message={error} /></Panel>;
  if (!data) return <Panel title="AI Model Manager"><p className="text-sm text-muted">Loading…</p></Panel>;

  const rec = data.recommended;
  // what to download on a new PC: one model for each job, with what it is for
  const recFor: Record<string, string> = { [rec.runtime]: "for SX AI", [rec.llm]: "SX AI Assistant", [rec.asr]: "captions",
    "whisper-bn-medium": "Bangla captions", "whisper-en-distil": "English captions" };
  // NVIDIA card: the GPU files that make captions many times faster (not inside the installer, to keep it small)
  if (info?.gpus?.length) recFor["whisper-gpu"] = "fast captions";
  // the two heavy caption AI models only on a strong graphics card (same rule as the Download Library)
  if ((info?.gpus?.[0]?.vram_total_mb ?? 0) / 1024 >= 9.5) {
    recFor["gemma3-12b"] = "Bangla caption AI";
    recFor["whisper-large-v3"] = "Bangla caption check";
  }
  const missingRec = data.models.filter((m) => recFor[m.id] && !m.installed && !m.job && m.compatible);
  const canStart = data.models.some((m) => m.kind === "llm" && m.installed) && data.models.some((m) => m.id === rec.runtime && m.installed);

  return (
    <div className="space-y-5">
      <Panel title="AI Model Manager">
        <p className="text-sm text-muted">
          Models are downloaded from their official sources at a fixed version, and every file is checked with SHA-256 before use.
          Interrupted downloads continue where they stopped.
        </p>
        <div className="grid sm:grid-cols-3 gap-3 mt-4 text-sm">
          <Info label="Saved in" value={<code className="text-xs break-all">{data.folder}</code>} />
          <Info label="Free space" value={gb(data.free_bytes)} />
          <Info label="Recommended for this PC" value={`${name(data, rec.asr)} · ${name(data, rec.llm)}`} />
        </div>
        <p className="text-xs text-faint mt-2">{data.recommendation.llm.why} Change it in Settings → Performance mode.</p>
        {missingRec.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-violet-400/40 bg-violet-500/5 px-3 py-2.5 text-sm">
            <span className="flex-1 min-w-[200px]">{missingRec.length} recommended model{missingRec.length > 1 ? "s are" : " is"} not installed: {missingRec.map((m) => m.name).join(", ")}</span>
            <PrimaryButton onClick={() => act(async () => { for (const m of missingRec) await Engine.installModel(m.id); }, "Downloading the recommended models")}>
              <Download size={15} /> Install all recommended</PrimaryButton>
          </div>)}
      </Panel>

      <Panel title="SX AI status" action={
        llm?.state === "running"
          ? <GhostButton onClick={() => act(Engine.llmStop, "AI stopped").then(reloadLlm)}><Square size={15} /> Stop AI</GhostButton>
          : <PrimaryButton disabled={!canStart || starting || llm?.state === "starting"} onClick={startAi}><Play size={15} /> {starting || llm?.state === "starting" ? "Starting…" : "Start AI"}</PrimaryButton>}>
        <div className="flex items-center gap-2 text-sm">
          <span className={`w-2.5 h-2.5 rounded-full ${llm?.state === "running" ? "bg-ok" : llm?.state === "error" ? "bg-red-400" : llm?.state === "starting" ? "bg-amber-400 animate-pulse" : "bg-faint"}`} />
          {llm?.state === "running" ? <>Running <b>{name(data, llm.model_id ?? "")}</b> {llm.gpu_layers ? "on GPU" : "on CPU"}</>
            : llm?.state === "starting" ? "Loading the model into memory…"
            : llm?.state === "error" ? <span className="text-red-400">{llm.error}</span>
            : canStart ? "Installed but not running. Press Start AI." : "Install the AI Runtime and one language model below to use the SX AI Assistant."}
        </div>
      </Panel>

      {groups.map((g) => (
        <Panel key={g.kind} title={<span className="flex items-center gap-2"><g.icon size={18} className="text-violet-400" /> {g.title}</span>}>
          <p className="text-sm text-muted mb-3">{g.text}</p>
          <div className="grid gap-3 xl:grid-cols-2">
            {g.items.map((m) => (
              <ModelCard key={m.id} m={m} recommended={recFor[m.id]}
                onInstall={() => act(() => Engine.installModel(m.id))}
                onCancel={() => m.job && act(() => Engine.cancelJob(m.job!.id), "Download paused — press Install to continue")}
                onVerify={() => act(() => Engine.verifyModel(m.id))}
                onRemove={() => setConfirmRemove(m)} />
            ))}
          </div>
        </Panel>
      ))}

      <TranscribeTest models={data.models.filter((m) => m.kind === "asr" && m.installed)} />

      <Dialog open={!!confirmRemove} onClose={() => setConfirmRemove(null)} title="Remove model?">
        <p className="text-sm text-muted">
          <b className="text-fg">{confirmRemove?.name}</b> will be deleted from this PC ({gb(confirmRemove?.disk_bytes ?? 0)}).
          You can download it again later. Your projects and videos are not touched.
        </p>
        <div className="flex justify-end gap-2 mt-5">
          <GhostButton onClick={() => setConfirmRemove(null)}>Cancel</GhostButton>
          <PrimaryButton onClick={() => { const m = confirmRemove!; setConfirmRemove(null); act(() => Engine.removeModel(m.id), `${m.name} removed`); }}>
            <Trash2 size={15} /> Remove
          </PrimaryButton>
        </div>
      </Dialog>
    </div>
  );
}

const name = (d: ModelsResponse, id: string) => d.models.find((m) => m.id === id)?.name ?? id;

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="rounded-xl bg-chip px-3 py-2.5"><div className="text-xs text-faint">{label}</div><div className="mt-0.5">{value}</div></div>;
}

function ModelCard({ m, recommended, onInstall, onCancel, onVerify, onRemove }:
  { m: ModelInfo; recommended?: string; onInstall: () => void; onCancel: () => void; onVerify: () => void; onRemove: () => void }) {
  const j = m.job;
  return (
    <div className={`rounded-2xl border px-4 py-3.5 ${recommended ? "border-violet-400/60 bg-violet-500/5" : "border-line bg-chip"}`}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{m.name}</span>
            {recommended && <span className="text-[11px] px-2 py-0.5 rounded-full grad-accent text-white">{`Recommended · ${recommended}`}</span>}
            {m.installed && <span className="text-xs text-ok flex items-center gap-1"><CheckCircle2 size={13} /> Installed</span>}
          </div>
          <p className="text-sm text-muted mt-0.5">{m.description}</p>
          <p className="text-xs text-faint mt-1">
            Download {gb(m.download_bytes)}{m.vram_gb ? ` · needs ~${m.vram_gb} GB VRAM` : ""} · {m.license} · {m.source}
          </p>
          {!m.compatible && <p className="text-xs text-amber-400 mt-1">{m.incompatible_reason}</p>}
        </div>
        <div className="flex gap-1.5 shrink-0">
          {j ? (
            <GhostButton onClick={onCancel} title="Pause download"><X size={15} /> Cancel</GhostButton>
          ) : m.installed ? (
            <>
              <GhostButton onClick={onVerify} title="Check every file again"><ShieldCheck size={15} /> Verify</GhostButton>
              <GhostButton onClick={onRemove} title="Delete from this PC"><Trash2 size={15} /></GhostButton>
            </>
          ) : (
            <PrimaryButton onClick={onInstall} disabled={!m.compatible}><Download size={15} /> {m.partial ? "Resume" : "Install"}</PrimaryButton>
          )}
        </div>
      </div>
      {j && <JobBar j={j} />}
    </div>
  );
}

export function JobBar({ j }: { j: JobInfo }) {
  return (
    <div className="mt-3">
      <div className="h-2 rounded-full bg-black/30 overflow-hidden">
        <div className={`h-full grad-accent transition-all ${j.progress === null ? "w-1/3 animate-pulse" : ""}`}
          style={j.progress !== null ? { width: `${Math.round(j.progress * 100)}%` } : undefined} />
      </div>
      <div className="text-xs text-muted mt-1 flex justify-between gap-2">
        <span className="truncate">{j.message || (j.status === "queued" ? "Waiting…" : "Working…")}</span>
        {j.progress !== null && <span>{Math.round(j.progress * 100)}%</span>}
      </div>
    </div>
  );
}

/* Real transcription of a media file, to try Whisper before Caption Studio exists. */
function TranscribeTest({ models }: { models: ModelInfo[] }) {
  const { notify } = useApp();
  const [path, setPath] = useState("");
  const [lang, setLang] = useState<"auto" | "bn" | "en">("auto");
  const [model, setModel] = useState<string>("");
  const [job, setJob] = useState<JobInfo | null>(null);

  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.status)) return;
    const t = setInterval(async () => {
      try { setJob(await Engine.job(job.id)); } catch { /* engine restarting */ }
    }, 700);
    return () => clearInterval(t);
  }, [job]);

  const pick = async () => { const p = await window.sx?.pickMedia(); if (p) setPath(p); };
  const start = async () => {
    try { setJob(await Engine.transcribe(path.trim(), lang, model || undefined)); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const t = job?.status === "done" ? (job.result as Transcript) : null;
  const running = job && ["queued", "running"].includes(job.status);

  return (
    <Panel title={<span className="flex items-center gap-2"><FileAudio size={18} className="text-violet-400" /> Try transcription</span>}>
      {models.length === 0 ? <p className="text-sm text-muted">Install a Whisper model above to try it.</p> : (
        <>
          <p className="text-sm text-muted mb-3">Pick a video or audio file. The original file is only read, never changed.</p>
          <div className="flex flex-wrap gap-2">
            {window.sx && <GhostButton onClick={pick}>Choose file…</GhostButton>}
            <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\path\to\video.mp4"
              className="flex-1 min-w-[240px] rounded-xl bg-chip border border-line px-3 h-10 text-sm outline-none" />
            <select value={lang} onChange={(e) => setLang(e.target.value as typeof lang)} className="bg-chip border border-line rounded-xl px-3 h-10 text-sm">
              <option value="auto">Auto language</option><option value="bn">বাংলা</option><option value="en">English</option>
            </select>
            <select value={model} onChange={(e) => setModel(e.target.value)} className="bg-chip border border-line rounded-xl px-3 h-10 text-sm">
              <option value="">Recommended model</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <PrimaryButton disabled={!path.trim() || !!running} onClick={start}>Transcribe</PrimaryButton>
          </div>
          {job && running && <JobBar j={job} />}
          {job?.status === "failed" && <div className="mt-3"><ErrorNote message={job.error ?? "Failed"} /></div>}
          {t && (
            <div className="mt-4">
              <p className="text-xs text-faint">
                {t.model_id} on {t.device.toUpperCase()} · language {t.language} ({Math.round(t.language_probability * 100)}%) ·
                {" "}{t.duration}s audio in {t.processing_seconds}s{t.speed_x ? ` (${t.speed_x}× realtime)` : ""}
              </p>
              <div className="mt-2 max-h-80 overflow-y-auto scroll-thin space-y-1.5">
                {t.segments.map((s, i) => (
                  <div key={i} className="flex gap-3 text-sm rounded-lg bg-chip px-3 py-1.5">
                    <span className="text-faint tabular-nums w-24 shrink-0">{fmt(s.start)} → {fmt(s.end)}</span>
                    <span>{s.text}</span>
                  </div>
                ))}
                {t.segments.length === 0 && <p className="text-sm text-muted">No speech found.</p>}
              </div>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
