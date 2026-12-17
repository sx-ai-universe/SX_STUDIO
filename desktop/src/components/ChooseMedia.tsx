import { Film, FolderOpen, Music } from "lucide-react";
import { useState } from "react";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, mediaUrl, type Asset, type ImportResult } from "../services/engine";
import { JobBar } from "../pages/AIModels";
import { fmtDur } from "../pages/Assets";
import { useApp } from "../stores/app";
import { GhostButton, Panel, PrimaryButton } from "./ui";

/**
 * A tool's first screen: import a video / audio (Choose file…, drop, or paste a path) or pick one from the
 * library. The same start as Caption Studio, for every tool that works on one file. Originals are never changed.
 */
export function ChooseMedia({ title, icon, intro, media, onPick, onImported }: {
  title: string; icon?: React.ReactNode; intro?: string; media: Asset[];
  onPick: (id: string) => void; onImported?: () => void;
}) {
  const { notify } = useApp();
  const [pathInput, setPathInput] = useState("");
  const [job, setJob] = useJob((j) => {
    if (j.status === "done") {
      const r = j.result as ImportResult;
      const first = r.imported[0]?.id ?? r.updated[0]?.id;
      onImported?.();
      if (first) onPick(first);
      notify(first ? "File added — opening it" : r.errors[0]?.reason ?? "Nothing was imported", r.errors.length ? "error" : "success");
    } else if (j.status === "failed") notify(`Import failed: ${j.error}`, "error");
  });
  const add = async (paths: string[]) => {
    if (!paths.length) return;
    try { setJob(await Engine.importAssets(paths)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const pick = async () => {
    if (window.sx) { const p = await window.sx.pickMedia(); if (p) add([p]); }
    else notify("In the browser preview paste the file path below; the desktop app opens a file picker.", "info");
  };

  return (
    <Panel title={<span className="flex items-center gap-2">{icon} {title}</span>}>
      {intro && <p className="text-sm text-muted mb-4">{intro}</p>}
      <div className="rounded-2xl border-2 border-dashed border-violet-400/40 bg-violet-500/5 p-6 text-center"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const paths = window.sx ? [...e.dataTransfer.files].map((f) => window.sx!.pathForFile(f)).filter(Boolean) : []; if (paths.length) add(paths); else notify("Drag & drop works in the desktop app — paste the path instead.", "info"); }}>
        <Film size={34} className="mx-auto text-violet-300" />
        <div className="font-semibold mt-2">Import a video or audio</div>
        <p className="text-sm text-muted mt-1">Choose a file from any drive or folder, or drop it here. The original is never changed.</p>
        <div className="flex justify-center gap-2 mt-4"><PrimaryButton disabled={isActive(job)} onClick={pick}><FolderOpen size={15} /> Choose file…</PrimaryButton></div>
        <form className="flex gap-2 mt-3 max-w-xl mx-auto" onSubmit={(e) => { e.preventDefault(); add([pathInput.trim().replace(/^"|"$/g, "")]); setPathInput(""); }}>
          <input value={pathInput} onChange={(e) => setPathInput(e.target.value)} placeholder="…or paste a path, e.g. D:\Videos\clip.mp4" className="flex-1 min-w-0 bg-chip border border-line rounded-full px-4 h-10 text-sm outline-none" />
          <GhostButton type="submit" disabled={!pathInput.trim()}>Import</GhostButton>
        </form>
        {job && isActive(job) && <div className="mt-3 text-left"><JobBar j={job} /></div>}
      </div>
      {media.length > 0 && (
        <div className="mt-5">
          <div className="text-sm text-muted mb-2">Or open one from your library</div>
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
            {media.map((a) => (
              <button key={a.id} onClick={() => onPick(a.id)} disabled={a.status !== "ok"} title={a.path}
                className="text-left rounded-xl bg-chip border border-line hover:border-violet-400 overflow-hidden disabled:opacity-40">
                <div className="aspect-video bg-black/40 grid place-items-center">
                  {a.has_thumb && a.urls.thumb ? <img src={mediaUrl(a.urls.thumb)} alt="" className="w-full h-full object-cover" />
                    : a.kind === "audio" ? <Music size={26} className="text-violet-300" /> : <Film size={26} className="text-violet-300" />}
                </div>
                <div className="px-2.5 py-2">
                  <div className="text-sm truncate">{a.name}</div>
                  <div className="text-[11px] text-muted">{fmtDur(a.duration)}{a.status !== "ok" ? ` · ${a.status}` : ""}</div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </Panel>
  );
}
