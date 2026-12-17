import { Activity, AudioLines, Clock, Cpu, FolderOpen, Layers, Mic, Plus, Sparkles, Split, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ChooseMedia } from "../components/ChooseMedia";
import { GoToCaptionStudio } from "../components/GoToCaptionStudio";
import { Panel } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { useToolStep } from "../lib/toolSteps";
import { Audio, Engine, type AudioProject } from "../services/engine";
import { useApp } from "../stores/app";
import { AnalyzerView } from "./audio/Analyzer";
import { Enhance } from "./audio/Enhance";
import { clipFrom, Multitrack, newProject } from "./audio/Multitrack";
import { Recorder } from "./audio/Recorder";
import { Stems } from "./audio/Stems";
import { btn, errText, tcs } from "./audio/shared";

type Mode = "enhance" | "mix" | "record" | "analyze" | "stems" | "history";
const MODES: { id: Mode; label: string; icon: typeof Sparkles; text: string }[] = [
  { id: "enhance", label: "Clean & Enhance", icon: Sparkles, text: "Noise, hum, wind, clicks, de-reverb, EQ, compressor, de-esser, reverb… with A/B listening" },
  { id: "mix", label: "Multitrack", icon: Layers, text: "Tracks, clips, trim / split / fades, mixer, automation, ducking, master" },
  { id: "record", label: "Record", icon: Mic, text: "Microphone recording: device, gain, monitoring, 16 / 24-bit" },
  { id: "analyze", label: "Analyzer", icon: Activity, text: "LUFS, true peak, spectrum, stereo, phase, clipping, background" },
  { id: "stems", label: "Stems", icon: Split, text: "Separate voice / music / drums / bass with an AI model (Demucs)" },
  { id: "history", label: "History", icon: Clock, text: "Every file made here and in Voice Studio" },
];

/** Hand-over to the Audio Studio multitrack from other tools (Voice Studio, Enhance, Recorder). */
export const AUDIO_INCOMING = "sx-audio-incoming";
export const sendToAudioStudio = (item: { asset_id: string; voice?: boolean }) => localStorage.setItem(AUDIO_INCOMING, JSON.stringify(item));

export function AudioStudio() {
  const { notify } = useApp();
  const [mode, setMode] = useState<Mode | null>(() => (localStorage.getItem("sx-audio-mode") as Mode) || null);
  const [assetId, setAssetId] = useState<string | null>(() => localStorage.getItem("sx-audio-asset"));
  const [projId, setProjId] = useState<string | null>(() => localStorage.getItem("sx-audio-project"));
  useToolStep("audio-mode", mode, setMode);
  useToolStep("audio-asset", assetId, setAssetId);
  useToolStep("audio-project", projId, setProjId);
  const { data: assets, reload: reloadAssets } = useEngineData(() => Engine.assets(), []);
  const media = (assets ?? []).filter((a) => a.kind !== "image" && a.has_audio);
  const asset = media.find((a) => a.id === assetId) ?? null;
  const [project, setProject] = useState<AudioProject | null>(null);
  const [projects, setProjects] = useState<Awaited<ReturnType<typeof Audio.projects>> | null>(null);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof Audio.history>> | null>(null);
  const [gpu, setGpu] = useState<{ cuda: boolean; note: string } | null>(null);
  const [anId, setAnId] = useState<string | null>(null);

  useEffect(() => { mode ? localStorage.setItem("sx-audio-mode", mode) : localStorage.removeItem("sx-audio-mode"); }, [mode]);
  useEffect(() => { if (assetId) localStorage.setItem("sx-audio-asset", assetId); else localStorage.removeItem("sx-audio-asset"); }, [assetId]);
  useEffect(() => { if (projId) localStorage.setItem("sx-audio-project", projId); else localStorage.removeItem("sx-audio-project"); }, [projId]);
  const loadLists = () => { Audio.projects().then(setProjects).catch(() => setProjects([])); Audio.history().then(setHistory).catch(() => setHistory([])); };
  useEffect(() => { loadLists(); Audio.status().then(setGpu).catch(() => {}); }, [mode]);
  useEffect(() => {
    if (!projId) { setProject(null); return; }
    if (project?.id === projId) return;
    Audio.project(projId).then(setProject).catch(() => { setProjId(null); });
  }, [projId]);

  // something sent here from another tool (Voice Studio, Enhance, Recorder) goes on a track of the open (or a new) mix
  useEffect(() => {
    const raw = localStorage.getItem(AUDIO_INCOMING);
    if (!raw || !assets) return;
    localStorage.removeItem(AUDIO_INCOMING);
    try {
      const item = JSON.parse(raw) as { asset_id: string; voice?: boolean };
      const a = assets.find((x) => x.id === item.asset_id);
      if (!a) return;
      (async () => {
        const base = project ?? (projId ? await Audio.project(projId).catch(() => null) : null) ?? newProject();
        const ti = item.voice ? Math.max(0, base.tracks.findIndex((t) => t.voice)) : base.tracks.length > 1 ? 1 : 0;
        const end = Math.max(0, ...base.tracks[ti].clips.map((c) => c.start + (c.src_out - c.src_in) / c.speed * c.loop));
        const p = { ...base, tracks: base.tracks.map((t, i) => (i === ti ? { ...t, clips: [...t.clips, clipFrom({ ...a, duration: a.duration ?? 1 }, end)] } : t)) };
        const saved = await Audio.saveProject(p);
        setProject(saved); setProjId(saved.id); setMode("mix");
        notify(`"${a.name}" added to ${saved.tracks[ti].name} in ${saved.name}`, "success");
      })().catch((e) => notify(errText(e), "error"));
    } catch { /* */ }
  }, [assets]);
  const sendToMix = (id: string, voice = false) => { sendToAudioStudio({ asset_id: id, voice }); reloadAssets(); };

  const title = <span className="flex items-center gap-2"><AudioLines size={18} className="text-violet-400" /> Audio Studio</span>;
  const tabs = (
    <div className="flex flex-wrap gap-1.5">
      {MODES.map((m) => (
        <button key={m.id} onClick={() => setMode(m.id)} className={`px-3 h-9 rounded-xl border text-sm flex items-center gap-1.5 ${mode === m.id ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}>
          <m.icon size={14} /> {m.label}</button>
      ))}
    </div>
  );

  /* ---------- dashboard ---------- */
  if (!mode) {
    return (
      <div className="space-y-5">
        <Panel title={title} action={gpu && <span className="text-[11px] text-faint flex items-center gap-1" title={gpu.note}><Cpu size={12} /> {gpu.cuda ? "NVIDIA GPU found (AI models)" : "CPU"} · effects on CPU</span>}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {MODES.map((m) => (
              <button key={m.id} onClick={() => setMode(m.id)} className="text-left rounded-2xl bg-chip border border-line hover:border-violet-400 p-4">
                <div className="flex items-center gap-2 font-semibold"><m.icon size={18} className="text-violet-300" /> {m.label}</div>
                <p className="text-xs text-muted mt-1">{m.text}</p>
              </button>
            ))}
          </div>
        </Panel>
        <div className="grid gap-5 xl:grid-cols-2">
          <Panel title="Recent mixes" action={<button className={btn} onClick={() => { const p = newProject(); Audio.saveProject(p).then((s) => { setProject(s); setProjId(s.id); setMode("mix"); }); }}><Plus size={14} /> New mix</button>}>
            {projects?.length ? projects.slice(0, 6).map((p) => (
              <button key={p.id} onClick={() => { setProjId(p.id); setMode("mix"); }} className="w-full text-left flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-chip text-sm">
                <Layers size={14} className="text-violet-300" /><span className="flex-1 truncate">{p.name}</span><span className="text-xs text-faint">{p.tracks} tracks · {p.clips} clips · {tcs(p.length)}</span></button>
            )) : <p className="text-xs text-faint">No mixes yet.</p>}
          </Panel>
          <Panel title="Recent files">
            {history?.length ? history.slice(0, 6).map((x) => (
              <div key={x.id} className="flex items-center gap-2 px-2 py-1.5 text-sm"><span className="text-[10px] uppercase px-1.5 rounded bg-chip text-muted">{x.module === "voice" ? "voice" : x.kind}</span>
                <span className="flex-1 truncate" title={x.output}>{x.output.split(/[\\/]/).pop()}</span>
                {x.after && <span className="text-xs text-faint">{x.after.input_i.toFixed(1)} LUFS</span>}</div>
            )) : <p className="text-xs text-faint">Nothing made yet.</p>}
          </Panel>
        </div>
        <ChooseMedia title="Open a file to clean & enhance" icon={<Sparkles size={16} className="text-violet-400" />} media={media}
          onPick={(id) => { setAssetId(id); setMode("enhance"); }} onImported={reloadAssets} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3"><button onClick={() => setMode(null)} className="font-semibold flex items-center gap-2">{title}</button>{tabs}</div>

      {mode === "enhance" && (asset ? <Enhance key={asset.id} asset={asset} onSendToMix={(id) => sendToMix(id)} />
        : assets && <ChooseMedia title="Clean & Enhance" icon={<Sparkles size={18} className="text-violet-400" />} media={media} onPick={setAssetId} onImported={reloadAssets}
            intro="Choose a video or an audio file. A new file is made; your original is never changed." />)}

      {mode === "mix" && (project && assets ? <Multitrack key={project.id} initial={project} assets={assets} onClose={() => { setProjId(null); loadLists(); }} /> : (
        <Panel title="Multitrack mixes" action={<button className={btn} onClick={() => { const p = newProject(); Audio.saveProject(p).then((s) => { setProject(s); setProjId(s.id); }).catch((e) => notify(errText(e), "error")); }}><Plus size={14} /> New mix</button>}>
          {projects?.length ? projects.map((p) => (
            <div key={p.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-chip text-sm">
              <button className="flex-1 text-left truncate" onClick={() => setProjId(p.id)}>{p.name}</button>
              <span className="text-xs text-faint">{p.tracks} tracks · {p.clips} clips · {tcs(p.length)} · {p.updated}</span>
              <button title="Delete mix (your audio files are kept)" className="text-faint hover:text-rose-400" onClick={async () => { if (confirm(`Delete the mix "${p.name}"? Your audio files are kept.`)) { await Audio.deleteProject(p.id); loadLists(); } }}><Trash2 size={14} /></button>
            </div>
          )) : <p className="text-sm text-faint">No mixes yet — make a new one.</p>}
        </Panel>
      ))}

      {mode === "record" && <Recorder onOpen={(id) => { reloadAssets(); setAssetId(id); setMode("enhance"); }} onSendToMix={(id) => sendToMix(id, true)} />}

      {mode === "analyze" && (
        <Panel title="Analyzer">
          <select value={anId ?? ""} onChange={(e) => setAnId(e.target.value || null)} className="bg-chip border border-line rounded-xl px-3 h-10 outline-none text-sm w-full max-w-xl mb-4">
            <option value="">— choose a file from your library —</option>{media.map((a) => <option key={a.id} value={a.id}>{a.name} · {tcs(a.duration ?? 0)}</option>)}</select>
          {anId && <AnalyzerView key={anId} source={{ asset_id: anId }} />}
        </Panel>
      )}

      {mode === "stems" && <Stems media={media} onDone={() => reloadAssets()} onSendToMix={(id) => sendToMix(id)} />}

      {mode === "history" && (
        <Panel title="History" action={<span className="text-xs text-faint">Removing an entry keeps the file</span>}>
          {history?.length ? history.map((x) => (
            <div key={x.id} className="flex flex-wrap items-center gap-2 px-2 py-2 border-b border-line text-sm">
              <span className="text-[10px] uppercase px-1.5 rounded bg-chip text-muted">{x.module === "voice" ? `voice · ${x.provider ?? ""}` : x.kind}</span>
              <span className="flex-1 min-w-0 truncate" title={x.output}>{x.output.split(/[\\/]/).pop()}{x.text ? ` — “${x.text.slice(0, 60)}”` : ""}</span>
              <span className="text-xs text-faint">{x.at}</span>
              {x.after && <span className="text-xs text-faint">{x.before ? `${x.before.input_i.toFixed(1)} → ` : ""}{x.after.input_i.toFixed(1)} LUFS</span>}
              {window.sx && <button className={btn} onClick={() => window.sx!.showInFolder(x.output)}><FolderOpen size={13} /></button>}
              {x.asset_id && <button className={btn} onClick={() => { setAssetId(x.asset_id!); setMode("enhance"); }}><Sparkles size={13} /> Enhance</button>}
              {x.asset_id && <button className={btn} onClick={() => sendToMix(x.asset_id!, x.module === "voice")}><Layers size={13} /> Mix</button>}
              <GoToCaptionStudio path={x.output} as="layer" label="Caption Studio" />
              <button className="text-faint hover:text-rose-400" title="Remove from history" onClick={async () => { await Audio.forget(x.id); loadLists(); }}><Trash2 size={13} /></button>
            </div>
          )) : <p className="text-sm text-faint">Nothing made yet.</p>}
        </Panel>
      )}
    </div>
  );
}
