import { Boxes, CheckCircle2, Download, KeyRound, Languages, Type } from "lucide-react";
import { useState } from "react";
import { ErrorNote, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, type FontPack } from "../services/engine";
import { useApp } from "../stores/app";

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const REC_ASR = ["whisper-bn-medium", "whisper-en-distil"];

/** Everything to get back on a new PC: the recommended AI models and every caption font, each to its own place. */
export function DownloadLibrary() {
  const { notify, go } = useApp();
  const { data, error, reload } = useEngineData(Engine.fontLibrary, []);
  const { data: models, reload: reloadModels } = useEngineData(Engine.models, [], 3000);
  const [token, setToken] = useState("");
  const [tokenErr, setTokenErr] = useState("");
  const [job, setJob] = useJob((j) => {
    const r = j.result as { downloaded: string[]; failed: { name: string; error: string }[] } | null;
    if (j.status === "done" && r) {
      if (r.downloaded.length) notify(`${r.downloaded.length} font${r.downloaded.length > 1 ? "s" : ""} downloaded — ready in Caption Studio`, "success");
      if (r.failed.length) notify(r.failed[0].error, "error");
    } else if (j.status === "failed") notify(j.error ?? "Download failed", "error");
    reload();
  });
  const busy = isActive(job);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) notify(ok, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const get = (packs: FontPack[]) => act(async () => setJob(await Engine.downloadFonts(packs.map((p) => p.id))));

  if (error) return <Panel title="Download Library"><ErrorNote message={error} /></Panel>;
  if (!data) return <Panel title="Download Library"><p className="text-sm text-muted">Loading…</p></Panel>;

  const en = data.packs.filter((p) => p.lang === "en");
  const bn = data.packs.filter((p) => p.lang === "bn");
  const rec = models ? [models.recommended.runtime, models.recommended.llm, models.recommended.asr, ...REC_ASR] : [];
  const recModels = (models?.models ?? []).filter((m) => rec.includes(m.id));
  const missingModels = recModels.filter((m) => !m.installed && !m.job && m.compatible);

  const fontPanel = (title: string, icon: typeof Type, packs: FontPack[], text: string) => {
    const Icon = icon;
    const missing = packs.filter((p) => !p.installed);
    return (
      <Panel title={<span className="flex items-center gap-2"><Icon size={18} className="text-violet-400" /> {title}</span>}
        action={<PrimaryButton disabled={busy || !missing.length} onClick={() => get(missing)}>
          <Download size={15} /> {missing.length ? `Download all (${missing.length})` : "All downloaded"}</PrimaryButton>}>
        <p className="text-sm text-muted mb-3">{text}</p>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {packs.map((p) => (
            <div key={p.id} className={`rounded-xl border px-3 py-2.5 flex items-center gap-3 ${p.installed ? "border-line bg-chip" : "border-violet-400/40 bg-violet-500/5"}`}>
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate" data-no-translate>{p.name}</div>
                <div className="text-xs text-faint">{p.files} file{p.files > 1 ? "s" : ""} · {mb(p.bytes)}{p.licence ? ` · ${p.licence}` : ""}</div>
              </div>
              {p.installed
                ? <span className="text-xs text-ok flex items-center gap-1 shrink-0"><CheckCircle2 size={14} /> Installed</span>
                : <GhostButton disabled={busy} onClick={() => get([p])}><Download size={14} /> Download</GhostButton>}
            </div>
          ))}
        </div>
      </Panel>
    );
  };

  return (
    <div className="space-y-5">
      <Panel title="Download Library">
        <p className="text-sm text-muted">
          On a new PC, get everything back from here. Each download goes to its own place: AI models to the AI Model Manager,
          fonts straight into Caption Studio's font list. Every file is checked before it is used.
        </p>
        {job && (
          <div className="mt-3">
            <div className="h-2 rounded-full bg-black/30 overflow-hidden"><div className="h-full grad-accent transition-all" style={{ width: `${Math.round((job.progress ?? 0) * 100)}%` }} /></div>
            <p className="text-xs text-muted mt-1">{job.message}</p>
          </div>
        )}
      </Panel>

      <Panel title={<span className="flex items-center gap-2"><Boxes size={18} className="text-violet-400" /> AI models (recommended)</span>}
        action={<PrimaryButton disabled={!missingModels.length} onClick={() => act(async () => { for (const m of missingModels) await Engine.installModel(m.id); reloadModels(); }, "Downloading the recommended models")}>
          <Download size={15} /> {missingModels.length ? `Install all (${missingModels.length})` : "All installed"}</PrimaryButton>}>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {recModels.map((m) => (
            <div key={m.id} className="rounded-xl border border-line bg-chip px-3 py-2.5 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate">{m.name}</div>
                <div className="text-xs text-faint">{mb(m.download_bytes)}{m.job ? ` · ${m.job.message || "Downloading…"}` : ""}</div>
              </div>
              {m.installed ? <span className="text-xs text-ok flex items-center gap-1 shrink-0"><CheckCircle2 size={14} /> Installed</span>
                : m.job ? <span className="text-xs text-violet-300 shrink-0">{Math.round((m.job.progress ?? 0) * 100)}%</span>
                : <GhostButton onClick={() => act(async () => { await Engine.installModel(m.id); reloadModels(); })}><Download size={14} /> Install</GhostButton>}
            </div>
          ))}
        </div>
        <button className="text-xs underline text-muted mt-3" onClick={() => go("ai-models")}>Open AI Model Manager for all models</button>
      </Panel>

      {fontPanel("English caption fonts", Type, en, "Downloaded from their page on FontSpace into the English list of Caption Studio's fonts.")}

      <Panel title={<span className="flex items-center gap-2"><KeyRound size={18} className="text-violet-400" /> GitHub token (only if the backup is private)</span>}>
        <p className="text-sm text-muted">
          The Bangla fonts are kept in your SX_STUDIO backup on GitHub. If that repository is public they download with no token.
          If it is private, paste a GitHub token that can read it once; it is kept encrypted on this PC only.
        </p>
        {data.github.set ? (
          <div className="flex items-center gap-3 mt-3 text-sm">
            <span className="text-ok flex items-center gap-1"><CheckCircle2 size={14} /> Token saved <span data-no-translate>{data.github.hint}</span></span>
            <GhostButton onClick={() => act(async () => { await Engine.deleteGithubToken(); reload(); }, "Token removed")}>Remove</GhostButton>
          </div>
        ) : (
          <div className="flex gap-2 mt-3">
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_… or ghp_…"
              className="flex-1 bg-black/30 rounded-lg px-3 h-9 outline-none text-sm" />
            <PrimaryButton disabled={token.trim().length < 10} onClick={async () => {
              setTokenErr("");
              try { await Engine.setGithubToken(token.trim()); setToken(""); notify("Token saved", "success"); reload(); }
              catch (e) { setTokenErr(e instanceof Error ? e.message : String(e)); }
            }}>Save</PrimaryButton>
          </div>
        )}
        {data.github.error && <p className="text-xs text-amber-400 mt-2">{data.github.error}</p>}
        {tokenErr && <p className="text-sm text-red-400 mt-2">{tokenErr}</p>}
      </Panel>

      {fontPanel("Bangla caption fonts", Languages, bn, "Downloaded from your GitHub backup into the Bangla list of Caption Studio's fonts.")}

      <p className="text-xs text-faint">Fonts are saved in <code data-no-translate>{data.folder}</code></p>
    </div>
  );
}
