import { Download, FolderOpen, Layers, Split, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { GoToCaptionStudio } from "../../components/GoToCaptionStudio";
import { Panel, PrimaryButton } from "../../components/ui";
import { isActive, useJob } from "../../hooks/useJob";
import { Audio, Engine, type Asset } from "../../services/engine";
import { useApp } from "../../stores/app";
import { JobBar } from "../AIModels";
import { btn, errText, tcs } from "./shared";

type St = { installed: boolean; info: { gpu_build: boolean; cuda: boolean; installed: string } | null; folder: string; size: number; cuda_available: boolean; models: Record<string, string>; licence: string };
type Res = { stems: Record<string, { path: string; asset_id: string | null }>; folder: string; device: string; seconds: number };
const NAMES: Record<string, string> = { vocals: "Voice", no_vocals: "Music (no voice)", drums: "Drums", bass: "Bass", other: "Other" };

export function Stems({ media, onDone, onSendToMix }: { media: Asset[]; onDone: () => void; onSendToMix: (id: string) => void }) {
  const { notify } = useApp();
  const [st, setSt] = useState<St | null>(null);
  const [gpu, setGpu] = useState(true);
  const [src, setSrc] = useState("");
  const [model, setModel] = useState("htdemucs");
  const [two, setTwo] = useState(true);
  const [res, setRes] = useState<Res | null>(null);
  const load = () => Audio.stems().then((s) => { setSt(s as St); setGpu((s as St).cuda_available); }).catch((e) => notify(errText(e), "error"));
  useEffect(() => { load(); }, []);
  const [inst, setInst] = useJob((j) => { if (j.status === "done") { notify("Stem separation installed", "success"); load(); } else if (j.status === "failed") notify(`Install failed: ${j.error}`, "error"); });
  const [job, setJob] = useJob((j) => { if (j.status === "done") { setRes(j.result as Res); onDone(); notify("Stems ready", "success"); } else if (j.status === "failed") notify(`Separation failed: ${j.error}`, "error"); });
  if (!st) return null;

  return (
    <Panel title={<span className="flex items-center gap-2"><Split size={16} className="text-violet-400" /> Stem separation (AI)</span>} action={<span className="text-[11px] text-faint">{st.licence}</span>}>
      {!st.installed ? (
        <div className="space-y-3 text-sm max-w-2xl">
          <p className="text-muted">Separates a voice from the music (or drums / bass / other) with Meta's <b>Demucs</b> model. It needs PyTorch, which is too big to ship with the app, so it is installed once, on request, into your models folder:</p>
          <div className="rounded-xl bg-chip px-3 py-2 text-xs break-all">{st.folder}</div>
          <label className="flex items-center gap-2"><input type="radio" checked={gpu} disabled={!st.cuda_available} onChange={() => setGpu(true)} className="accent-violet-500" /> NVIDIA GPU build — fast (≈ 3 GB download){!st.cuda_available && " · no NVIDIA GPU found"}</label>
          <label className="flex items-center gap-2"><input type="radio" checked={!gpu} onChange={() => setGpu(false)} className="accent-violet-500" /> CPU build — slower (≈ 250 MB download, ≈ 1 GB on disk)</label>
          <PrimaryButton disabled={isActive(inst)} onClick={async () => { try { setInst(await Audio.stemsInstall(gpu)); } catch (e) { notify(errText(e), "error"); } }}><Download size={15} /> Install</PrimaryButton>
          {inst && isActive(inst) && <><JobBar j={inst} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(inst.id)}>Cancel</button></>}
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="text-xs text-faint flex flex-wrap items-center gap-2">Installed {st.info?.installed} · {st.info?.cuda ? "NVIDIA GPU" : "CPU"} · {(st.size / 2 ** 30).toFixed(1)} GB
            <button className="underline hover:text-rose-400 flex items-center gap-1" onClick={async () => { if (confirm("Remove stem separation (PyTorch + Demucs) from the models folder? Your stems stay.")) { try { await Audio.stemsRemove(); load(); } catch (e) { notify(errText(e), "error"); } } }}><Trash2 size={11} /> Remove</button></div>
          <div className="grid gap-2 md:grid-cols-3 text-xs">
            <label className="space-y-0.5 md:col-span-3"><span className="text-muted">File</span>
              <select className="w-full bg-chip border border-line rounded-lg px-2 h-9" value={src} onChange={(e) => setSrc(e.target.value)}>
                <option value="">— choose from your library —</option>{media.map((a) => <option key={a.id} value={a.id}>{a.name} · {tcs(a.duration ?? 0)}</option>)}</select></label>
            <label className="space-y-0.5"><span className="text-muted">Separate into</span>
              <select className="w-full bg-chip border border-line rounded-lg px-2 h-9" value={two ? "2" : "4"} onChange={(e) => setTwo(e.target.value === "2")}>
                <option value="2">Voice + music (2)</option><option value="4">Voice, drums, bass, other (4)</option></select></label>
            <label className="space-y-0.5"><span className="text-muted">Model</span>
              <select className="w-full bg-chip border border-line rounded-lg px-2 h-9" value={model} onChange={(e) => setModel(e.target.value)}>
                {Object.entries(st.models).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          </div>
          <PrimaryButton disabled={!src || isActive(job)} onClick={async () => { try { setRes(null); setJob(await Audio.stemsSeparate({ asset_id: src }, model, two)); } catch (e) { notify(errText(e), "error"); } }}><Split size={15} /> Separate</PrimaryButton>
          {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
          {res && (
            <div className="rounded-xl bg-chip p-3 space-y-2">
              <div className="text-xs text-muted">Done on {res.device} in {res.seconds} s · {res.folder}</div>
              {Object.entries(res.stems).map(([k, v]) => (
                <div key={k} className="flex flex-wrap items-center gap-2">
                  <span className="w-32 font-medium">{NAMES[k] ?? k}</span>
                  {v.asset_id && <button className={btn} onClick={() => onSendToMix(v.asset_id!)}><Layers size={13} /> Mix</button>}
                  {window.sx && <button className={btn} onClick={() => window.sx!.showInFolder(v.path)}><FolderOpen size={13} /></button>}
                  <GoToCaptionStudio path={v.path} as="layer" label="Caption Studio" />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
