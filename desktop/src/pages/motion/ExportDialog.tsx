import { GoToCaptionStudio } from "../../components/GoToCaptionStudio";
import { Download, FolderOpen, X } from "lucide-react";
import { useState } from "react";
import { GhostButton, PrimaryButton } from "../../components/ui";
import { useEngineData } from "../../hooks/useEngineData";
import { isActive, useJob } from "../../hooks/useJob";
import { Engine, type MgComp, type MgFormat } from "../../services/engine";
import { useApp } from "../../stores/app";
import { JobBar } from "../AIModels";
import { fmtDur } from "../Assets";

const FORMATS: [MgFormat, string, string][] = [
  ["prores", "ProRes 4444 .mov (transparent)", "For Premiere Pro, After Effects, DaVinci: put it on a track above your video."],
  ["webm", "WebM VP9 (transparent)", "Smaller file with a see-through background; for the web and many editors."],
  ["png", "PNG sequence (transparent)", "One PNG per frame in a folder: works in every editor."],
  ["mp4", "MP4 video", "On the background colour (black if none), or laid on one of your videos."],
  ["gif", "GIF (transparent)", "Animated GIF for chats and web pages; at most 25 frames a second."],
  ["json", "JSON project file", "The editable composition, to keep or to open on another computer."],
];

export function ExportDialog({ comp, onClose }: { comp: MgComp; onClose: () => void }) {
  const { notify } = useApp();
  const [fmt, setFmt] = useState<MgFormat>("prores");
  const [onVideo, setOnVideo] = useState(false);
  const [assetId, setAssetId] = useState("");
  const [at, setAt] = useState(0);
  const [output, setOutput] = useState<string | null>(null);
  const { data: assets } = useEngineData(() => Engine.assets(), []);
  const videos = (assets ?? []).filter((a) => a.kind === "video" && a.status === "ok");
  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; missing_glyphs?: number }; setOutput(r.output); notify("Export ready", "success");
      if (r.missing_glyphs) notify(`${r.missing_glyphs} character(s) had no glyph in the chosen font`, "error"); }
    else if (j.status === "failed") notify(`Failed: ${j.error}`, "error");
  });
  const go = async () => {
    try { setOutput(null); setJob(await Engine.mgExport(comp, fmt, fmt === "mp4" && onVideo ? (assetId || videos[0]?.id) : null, at)); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  return (
    <div className="fixed inset-0 z-40 bg-black/60 grid place-items-center p-6" onClick={onClose}>
      <div className="glass !bg-panel-strong w-full max-w-xl p-5 space-y-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center"><span className="text-lg font-semibold flex-1">Export “{comp.name}”</span>
          <button onClick={onClose} className="p-1 rounded-full hover:bg-chip"><X size={18} /></button></div>
        <p className="text-xs text-muted">{comp.width}×{comp.height} · {comp.fps} fps · {comp.duration}s · {Math.round(comp.duration * comp.fps)} frames</p>
        <div className="space-y-1.5">
          {FORMATS.map(([f, name, why]) => (
            <label key={f} className={`flex gap-3 rounded-xl border px-3 py-2 cursor-pointer ${fmt === f ? "border-violet-400 bg-violet-500/10" : "border-line bg-chip"}`}>
              <input type="radio" checked={fmt === f} onChange={() => setFmt(f)} className="accent-violet-500 mt-1" />
              <span><span className="font-medium">{name}</span><span className="block text-xs text-faint">{why}</span></span>
            </label>
          ))}
        </div>
        {fmt === "mp4" && (
          <div className="rounded-xl bg-chip border border-line p-3 space-y-2">
            <label className="flex items-center gap-2"><input type="checkbox" checked={onVideo} onChange={(e) => setOnVideo(e.target.checked)} className="accent-violet-500" /> Lay it on one of my videos (a new file; the original is not changed)</label>
            {onVideo && (videos.length ? (
              <div className="flex gap-2 items-center">
                <select value={assetId || videos[0].id} onChange={(e) => setAssetId(e.target.value)} className="flex-1 min-w-0 bg-black/25 border border-line rounded-lg px-2 h-8">
                  {videos.map((v) => <option key={v.id} value={v.id}>{v.name} · {fmtDur(v.duration)}</option>)}</select>
                <span className="text-muted">at</span><input type="number" min={0} step={0.5} value={at} onChange={(e) => setAt(Math.max(0, +e.target.value))} className="w-20 bg-black/25 border border-line rounded-lg px-2 h-8" /> s
              </div>) : <p className="text-xs text-muted">Import a video in Assets first.</p>)}
          </div>
        )}
        <div className="flex items-center gap-2">
          <PrimaryButton disabled={isActive(job)} onClick={go}><Download size={15} /> Export</PrimaryButton>
          {job && isActive(job) && <button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button>}
        </div>
        {job && isActive(job) && <JobBar j={job} />}
        {output && <div className="rounded-xl bg-chip px-3 py-2 flex items-center gap-3"><span className="flex-1 break-all text-xs">{output}</span>
          {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(output)}><FolderOpen size={15} /> Show</GhostButton>}
          {/\.(mov|webm|mp4)$/i.test(output) && <GoToCaptionStudio path={output} as={/\.mp4$/i.test(output) && onVideo ? "main" : "layer"} layer={{ kind: "video" }} />}</div>}
      </div>
    </div>
  );
}
