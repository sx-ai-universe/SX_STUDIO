import { Cpu, History, RotateCcw, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { useEngineData } from "../../hooks/useEngineData";
import { Engine, type CleanupPart } from "../../services/engine";
import { useApp } from "../../stores/app";
import { GhostButton, Panel, PrimaryButton } from "../ui";

const fmt = (b: number) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : b >= 2 ** 20 ? `${(b / 2 ** 20).toFixed(0)} MB` : b > 0 ? `${Math.max(1, Math.round(b / 1024))} KB` : "0");

const PARTS: { id: CleanupPart; label: string; hint: string; on: boolean }[] = [
  { id: "cache", label: "Previews & analysis cache", hint: "Thumbnails, waveforms, preview copies, transcripts, cut analysis — made again when needed", on: true },
  { id: "library", label: "Assets library list", hint: "The list only. Your original video / audio files stay where they are", on: true },
  { id: "projects", label: "Projects & captions", hint: "Projects and the caption tracks made in Caption Studio", on: true },
  { id: "motion", label: "Motion Graphics compositions", hint: "Saved compositions", on: true },
  { id: "activity", label: "Creative Growth history", hint: "The work chart on the Dashboard starts from zero", on: true },
  { id: "temp", label: "Temporary files & old logs", hint: "Left-overs from renders", on: true },
  { id: "presets", label: "My saved Motion presets", hint: "Presets you saved yourself (off by default)", on: false },
  { id: "media", label: "All videos & audio in every tool", hint: "Every file you worked on leaves the app: Assets, Caption Studio, SRT Editor, Silence & Cut, Auto Cut, Audio Studio… with their captions, cut analysis and previews. Your original files on disk and your exports stay. Off by default", on: false },
];
/** Browser-side work (not settings): last opened files, recent items, the work clock. */
const WORK_KEYS = ["sx-work-minutes", "sx-cap-last", "sx-cap-asset", "sx-cap-track", "sx-audio-asset", "sx-silence-asset", "sx-autocut-asset", "sx-mg-recent", "sx-pending-template", "sx-cap-incoming"];

/** Settings ▸ Clean up & reset: free memory / GPU, clear caches, reset your work. App settings never change. */
export function CleanupPanel() {
  const { notify, go } = useApp();
  const { data, reload } = useEngineData(Engine.cleanupReport, [], 10000);
  const [pick, setPick] = useState<Set<CleanupPart>>(() => new Set(PARTS.filter((p) => p.on).map((p) => p.id)));
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const m = data?.memory;

  const freeMemory = async () => {
    setBusy("memory");
    try {
      const r = await Engine.freeMemory();
      const app = (await window.sx?.clearAppCache?.())?.freed ?? 0;
      const ram = (r.before.process_mb ?? 0) - (r.after.process_mb ?? 0);
      const gpu = (r.before.gpu_used_mb ?? 0) - (r.after.gpu_used_mb ?? 0);
      notify(`Memory freed: engine ${Math.max(0, ram)} MB RAM, ${Math.max(0, gpu)} MB GPU${app ? `, app cache ${fmt(app)}` : ""}`, "success");
      reload();
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } finally { setBusy(null); }
  };

  const reset = async () => {
    setBusy("reset");
    try {
      const r = await Engine.resetWork([...pick]);
      await window.sx?.clearAppCache?.();
      for (const k of WORK_KEYS) localStorage.removeItem(k);
      for (const k of Object.keys(localStorage)) if (k.startsWith("sx-edl")) localStorage.removeItem(k);
      sessionStorage.clear();
      notify(`Reset done: ${fmt(r.freed_bytes)} freed. Starting fresh…`, "success");
      go("dashboard");
      setTimeout(() => window.location.reload(), 900);       // a fresh window: nothing old kept in memory
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); setBusy(null); }
  };

  const size = (id: CleanupPart) => {
    const p = data?.parts[id];
    if (!p) return "…";
    if (id === "library") return `${p.items ?? 0} files`;
    if (id === "projects") return `${p.items ?? 0} projects · ${p.captions ?? 0} captions`;
    if (id === "activity") return `${p.items ?? 0} entries`;
    if (id === "media") return `${p.items ?? 0} files · ${fmt(p.bytes)}`;
    return fmt(p.bytes);
  };
  const total = [...pick].filter((id) => id !== "media").reduce((s, id) => s + (data?.parts[id]?.bytes ?? 0), 0) + ((pick.has("library") || pick.has("media")) && !pick.has("cache") ? data?.parts.cache.bytes ?? 0 : 0);

  return (
    <Panel title="Clean up & reset" action={<span className="text-xs text-muted flex items-center gap-1"><ShieldCheck size={13} className="text-ok" /> Originals, exports, AI models, fonts and settings are never touched</span>}>
      <div className="grid gap-5 lg:grid-cols-3">
        {/* memory */}
        <div className="rounded-2xl bg-chip p-4">
          <div className="font-medium flex items-center gap-2"><Cpu size={16} className="text-violet-400" /> Make the app lighter</div>
          <p className="text-xs text-muted mt-1">Unloads AI models from memory and the GPU, stops the assistant server and clears the app's own cache. Your work stays. Models load again by themselves when a tool needs them.</p>
          <div className="text-sm mt-3 space-y-1">
            <div className="flex justify-between"><span className="text-muted">Engine memory</span><span className="tabular-nums">{m?.process_mb != null ? `${m.process_mb} MB` : "…"}</span></div>
            <div className="flex justify-between"><span className="text-muted">GPU memory used</span><span className="tabular-nums">{m?.gpu_used_mb != null ? `${(m.gpu_used_mb / 1024).toFixed(1)} / ${((m.gpu_total_mb ?? 0) / 1024).toFixed(0)} GB` : "—"}</span></div>
            <div className="flex justify-between"><span className="text-muted">Whisper loaded</span><span>{m?.whisper ? `${m.whisper.model_id} (${m.whisper.device})` : "no"}</span></div>
            <div className="flex justify-between"><span className="text-muted">AI assistant running</span><span>{m?.assistant ?? "no"}</span></div>
          </div>
          <PrimaryButton className="mt-3 w-full justify-center" disabled={!!busy} onClick={freeMemory}><Sparkles size={15} /> {busy === "memory" ? "Freeing…" : "Free memory & GPU now"}</PrimaryButton>
        </div>

        {/* reset */}
        <div className="rounded-2xl bg-chip p-4 lg:col-span-2">
          <div className="font-medium flex items-center gap-2"><RotateCcw size={16} className="text-violet-400" /> Reset my work</div>
          <p className="text-xs text-muted mt-1">Start clean, like a fresh install of your work — the app itself, its settings and installed models stay as they are.</p>
          <div className="grid sm:grid-cols-2 gap-2 mt-3">
            {PARTS.map((p) => (
              <label key={p.id} className="flex items-start gap-2 text-sm rounded-xl px-3 py-2 bg-black/15 cursor-pointer" title={p.hint}>
                <input type="checkbox" checked={pick.has(p.id)} className="mt-0.5 accent-violet-500"
                  onChange={(e) => setPick((s) => { const n = new Set(s); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })} />
                <span className="flex-1 min-w-0">{p.label}<span className="block text-[11px] text-faint">{p.hint}</span></span>
                <span className="text-xs tabular-nums text-muted whitespace-nowrap">{size(p.id)}</span>
              </label>
            ))}
          </div>
          {!confirm ? (
            <div className="flex items-center gap-3 mt-3">
              <GhostButton disabled={!pick.size || !!busy} onClick={() => { setConfirm(true); setTyped(""); }}><Trash2 size={15} /> Reset selected…</GhostButton>
              <span className="text-xs text-muted">Frees about {fmt(total)}{pick.has("library") && !pick.has("cache") ? " (previews go with the library)" : ""}</span>
            </div>
          ) : (
            <div className="mt-3 rounded-xl border border-red-400/50 bg-red-500/10 p-3 text-sm">
              <p>This can't be undone. The selected work is deleted for good; your original files and exports stay. Type <b>RESET</b> to confirm.</p>
              <div className="flex gap-2 mt-2">
                <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="RESET"
                  className="rounded-lg bg-black/30 border border-line px-3 h-9 outline-none w-32 tracking-widest" />
                <button disabled={typed.trim().toUpperCase() !== "RESET" || !!busy} onClick={reset}
                  className="px-4 h-9 rounded-lg bg-red-500 text-white disabled:opacity-40">{busy === "reset" ? "Resetting…" : "Reset now"}</button>
                <GhostButton onClick={() => setConfirm(false)}>Cancel</GhostButton>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* history */}
      <div className="mt-5">
        <div className="text-sm font-medium flex items-center gap-2"><History size={15} className="text-violet-400" /> Reset history</div>
        {!data?.history.length ? <p className="text-xs text-faint mt-1">No reset yet.</p> : (
          <div className="mt-2 space-y-1 max-h-48 overflow-y-auto scroll-thin pr-1">
            {data.history.map((h, i) => (
              <div key={i} className="flex flex-wrap gap-x-3 text-xs rounded-lg bg-chip px-3 py-1.5">
                <span className="tabular-nums text-muted">{h.at}</span>
                <span className="flex-1">{h.parts.map((p) => PARTS.find((x) => x.id === p)?.label ?? p).join(", ")}</span>
                <span className="tabular-nums">{fmt(h.freed_bytes)} freed</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}
