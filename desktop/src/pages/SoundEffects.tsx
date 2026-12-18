import { Bot, Clapperboard, Download, Film, Library, Loader2, Pencil, Plus, Sparkles, Volume2, Wand2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ChooseMedia } from "../components/ChooseMedia";
import { GoToCaptionStudio } from "../components/GoToCaptionStudio";
import { Panel } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { useToolStep } from "../lib/toolSteps";
import { Audio, Engine, mediaUrl, Sfx, type AudioOut, type AudioProject, type SfxPlanItem, type Sound } from "../services/engine";
import { useApp } from "../stores/app";
import { Enhance } from "./audio/Enhance";
import { clipFrom, clipLen, Multitrack, newTrack } from "./audio/Multitrack";
import { btn, errText, ExportBox, OUT_DEFAULT, tcs } from "./audio/shared";
import { Sounds } from "./audio/Sounds";

type Mode = "library" | "generate" | "assistant" | "edit" | "design";
const MODES: { id: Mode; label: string; icon: typeof Sparkles; text: string }[] = [
  { id: "library", label: "Sound library", icon: Library, text: "Categories, folders, tags, favourites, search, waveform, duplicates, batch processing" },
  { id: "generate", label: "AI sound generator", icon: Sparkles, text: "Describe a sound and get several versions (ElevenLabs, with your key)" },
  { id: "assistant", label: "Sound design assistant", icon: Bot, text: "Describe a scene; the local AI plans which sounds go where, how loud, with which effects" },
  { id: "edit", label: "Sound editor", icon: Pencil, text: "Trim, fade, loop, reverse, pitch, speed, reverb, delay, EQ, distortion… with A/B listening" },
  { id: "design", label: "Sound design for video", icon: Clapperboard, text: "Layer sounds under a video on tracks, then export the mix, stems for Premiere Pro and a new video" },
];
const KEY_PROJ = "sx-sfx-project";
const vidKey = (id: string) => `sx-sfx-video-${id}`;
const sfxProject = (name: string): AudioProject => {
  const t = (n: number, label: string, voice = false) => ({ ...newTrack(n, voice), name: label });
  return { id: Math.random().toString(36).slice(2) + Date.now().toString(36), name, tracks: [t(1, "Original sound", true), t(2, "SFX 1"), t(3, "SFX 2"), t(4, "Ambience"), t(5, "Music")],
    groups: [], master: { volume_db: 0, effects: [] }, ducking: { amount_db: 12, threshold_db: -30, attack: 20, release: 400 }, markers: [] };
};

export function SoundEffects() {
  const { notify } = useApp();
  const [mode, setMode] = useState<Mode | null>(() => (localStorage.getItem("sx-sfx-mode") as Mode) || null);
  const [editId, setEditId] = useState<string | null>(() => localStorage.getItem("sx-sfx-edit"));
  const [projId, setProjId] = useState<string | null>(() => localStorage.getItem(KEY_PROJ));
  useToolStep("sfx-mode", mode, setMode);
  useToolStep("sfx-edit", editId, setEditId);
  useToolStep("sfx-project", projId, setProjId);
  const { data: assets, reload: reloadAssets } = useEngineData(() => Engine.assets(), []);
  const [project, setProject] = useState<AudioProject | null>(null);
  const [genText, setGenText] = useState<{ text: string; category: string } | null>(null);
  useEffect(() => { mode ? localStorage.setItem("sx-sfx-mode", mode) : localStorage.removeItem("sx-sfx-mode"); }, [mode]);
  useEffect(() => { editId ? localStorage.setItem("sx-sfx-edit", editId) : localStorage.removeItem("sx-sfx-edit"); }, [editId]);
  useEffect(() => { projId ? localStorage.setItem(KEY_PROJ, projId) : localStorage.removeItem(KEY_PROJ); }, [projId]);
  useEffect(() => {
    if (!projId) { setProject(null); return; }
    if (project?.id === projId) return;
    Audio.project(projId).then(setProject).catch(() => setProjId(null));
  }, [projId]);

  const editAsset = (assets ?? []).find((a) => a.id === editId) ?? null;
  // a sound opened with Edit may have been added to the library after the list was loaded: load it again.
  // Every hook must stay above the `if (!mode) return` below: a hook after it crashes the page (React error #310)
  // the first time a mode is picked — which is what happens on a fresh install, when no mode is remembered yet.
  useEffect(() => { if (mode === "edit" && editId && assets && !editAsset) reloadAssets(); }, [mode, editId, assets]);

  /** put a library sound on the sound-design timeline (a free SFX track, or the one asked for) */
  const place = async (assetId: string, at?: number, opts?: Partial<{ gain_db: number; fade_in: number; fade_out: number; track: string }>) => {
    const list = assets ?? (await Engine.assets());
    const a = list.find((x) => x.id === assetId) ?? (await Engine.asset(assetId).catch(() => null));
    if (!a) { notify("This sound is not in the library any more", "error"); return; }
    if (!projId) { notify("Open a video in “Sound design for video” first — then sounds go on its timeline", "info"); setMode("design"); return; }
    const p = await Audio.project(projId);
    let ti = p.tracks.findIndex((t) => t.name === opts?.track);
    if (ti < 0) ti = Math.max(1, p.tracks.findIndex((t) => t.name.startsWith("SFX")));
    const start = at ?? 0;
    const clip = { ...clipFrom({ ...a, duration: a.duration ?? 1 }, start), gain_db: opts?.gain_db ?? 0, fade_in: opts?.fade_in ?? 0, fade_out: opts?.fade_out ?? 0 };
    // layer: if the track is busy there, use the next free SFX track (or a new one)
    const busy = (t: AudioProject["tracks"][number]) => t.clips.some((c) => c.start < start + clipLen(clip) && start < c.start + clipLen(c));
    if (busy(p.tracks[ti])) {
      const free = p.tracks.findIndex((t, i) => i > 0 && t.name.startsWith("SFX") && !busy(t));
      if (free >= 0) ti = free;
      else { p.tracks.splice(ti + 1, 0, { ...newTrack(p.tracks.length + 1), name: `SFX ${p.tracks.filter((t) => t.name.startsWith("SFX")).length + 1}` }); ti += 1; }
    }
    p.tracks[ti] = { ...p.tracks[ti], clips: [...p.tracks[ti].clips, clip] };
    const saved = await Audio.saveProject(p);
    setProject(saved);
    notify(`"${a.name}" placed on ${saved.tracks[ti].name} at ${tcs(start)}`, "success");
  };

  const title = <span className="flex items-center gap-2"><Volume2 size={18} className="text-violet-400" /> Sound Effects Studio</span>;
  const tabs = (
    <div className="flex flex-wrap gap-1.5">
      {MODES.map((m) => (
        <button key={m.id} onClick={() => setMode(m.id)} className={`px-3 h-9 rounded-xl border text-sm flex items-center gap-1.5 ${mode === m.id ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}>
          <m.icon size={14} /> {m.label}</button>
      ))}
    </div>
  );

  if (!mode) {
    return (
      <Panel title={title}>
        <p className="text-sm text-muted mb-4">Find, generate, edit and place sound effects. Everything is a new file — your original sounds and videos are never changed.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {MODES.map((m) => (
            <button key={m.id} onClick={() => setMode(m.id)} className="text-left p-4 rounded-2xl border border-line bg-chip hover:border-violet-400">
              <m.icon size={20} className="text-violet-400 mb-2" /><div className="font-medium">{m.label}</div><div className="text-xs text-muted mt-1">{m.text}</div></button>
          ))}
        </div>
      </Panel>
    );
  }

  return (
    <div className="space-y-4">
      <Panel title={title} action={tabs}><p className="text-xs text-muted">{MODES.find((m) => m.id === mode)?.text}</p></Panel>
      {mode === "library" && <Sounds onSendToMix={(id) => place(id)} onEdit={(s: Sound) => { setEditId(s.asset_id); setMode("edit"); }} />}
      {mode === "generate" && <Generator preset={genText} onDone={() => reloadAssets()} />}
      {mode === "assistant" && <Assistant project={project} onPlace={place} onGenerate={(text, category) => { setGenText({ text, category }); setMode("generate"); }} />}
      {mode === "edit" && (editAsset ? <Enhance key={editAsset.id} asset={editAsset} onSendToMix={(id) => { reloadAssets(); place(id); }} />
        : assets && <ChooseMedia title="Sound editor" icon={<Pencil size={18} className="text-violet-400" />} intro="Choose a sound (or open one from the Sound library with Edit)."
          media={assets.filter((a) => a.kind !== "image" && a.has_audio)} onPick={setEditId} onImported={reloadAssets} />)}
      {mode === "design" && (project && assets ? (
        <Design key={project.id} project={project} assets={assets} onClose={() => { setProjId(null); }} />
      ) : assets && (
        <ChooseMedia title="Sound design for video" icon={<Film size={18} className="text-violet-400" />} intro="Choose the video. Its own sound goes on the first track; your effects go on the SFX, Ambience and Music tracks."
          media={assets.filter((a) => a.kind === "video")} onImported={reloadAssets} onPick={async (id) => {
            const v = assets.find((a) => a.id === id)!;
            const p = sfxProject(`${v.name.replace(/\.[^.]+$/, "")} — sound design`);
            if (v.has_audio) p.tracks[0].clips.push(clipFrom({ ...v, duration: v.duration ?? 1 }, 0));
            try { const s = await Audio.saveProject(p); localStorage.setItem(vidKey(s.id), v.path); setProject(s); setProjId(s.id); } catch (e) { notify(errText(e), "error"); }
          }} />
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- AI generator */
function Generator({ preset, onDone }: { preset: { text: string; category: string } | null; onDone: () => void }) {
  const { notify } = useApp();
  const { data: prov } = useEngineData(() => Sfx.providers(), []);
  const { data: lib } = useEngineData(() => Audio.sounds(), []);
  const [f, setF] = useState({ text: preset?.text ?? "", style: "Cinematic", intensity: 3, auto: true, duration: 3, variations: 2, loop: false, influence: 0.3, category: preset?.category ?? "Other" });
  const [made, setMade] = useState<Sound[]>([]);
  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { sounds: Sound[] }; setMade(r.sounds); onDone(); notify(`${r.sounds.length} sound(s) made and added to the library`, "success"); }
    else if (j.status === "failed") notify(j.error ?? "Generation failed", "error");
  });
  const audio = useRef<HTMLAudioElement>(null);
  const play = async (s: Sound) => { const id = await Audio.soundAsset(s.id).catch(() => null); const a = id && (await Engine.asset(id).catch(() => null)); const u = a && mediaUrl(a.urls.original); if (u) { audio.current!.src = u; audio.current!.play(); } };
  const el = prov?.elevenlabs;
  const inp = "bg-chip border border-line rounded-lg h-9 px-2 text-sm outline-none";
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Panel title={<span className="flex items-center gap-2"><Sparkles size={16} className="text-violet-400" /> Describe the sound</span>}>
        <audio ref={audio} className="hidden" />
        <textarea value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} rows={3} maxLength={450} placeholder="e.g. heavy wooden door slowly creaking open in a stone castle"
          className="w-full bg-chip border border-line rounded-xl p-3 text-sm outline-none mb-3" />
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
          <label className="space-y-1"><span className="text-muted">Style</span><select className={`${inp} w-full`} value={f.style} onChange={(e) => setF({ ...f, style: e.target.value })}>{(prov?.styles ?? []).map((s) => <option key={s}>{s}</option>)}</select></label>
          <label className="space-y-1"><span className="text-muted">Intensity {f.intensity}</span><input type="range" min={1} max={5} value={f.intensity} onChange={(e) => setF({ ...f, intensity: +e.target.value })} className="w-full" /></label>
          <label className="space-y-1"><span className="text-muted">Versions</span><select className={`${inp} w-full`} value={f.variations} onChange={(e) => setF({ ...f, variations: +e.target.value })}>{[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</select></label>
          <label className="space-y-1"><span className="text-muted flex items-center gap-1"><input type="checkbox" checked={f.auto} onChange={(e) => setF({ ...f, auto: e.target.checked })} /> Length: let the AI decide</span>
            {!f.auto && <span className="flex items-center gap-2"><input type="range" min={0.5} max={30} step={0.5} value={f.duration} onChange={(e) => setF({ ...f, duration: +e.target.value })} className="flex-1" /><span>{f.duration} s</span></span>}</label>
          <label className="space-y-1"><span className="text-muted">Follow the text closely {Math.round(f.influence * 100)}%</span><input type="range" min={0} max={1} step={0.05} value={f.influence} onChange={(e) => setF({ ...f, influence: +e.target.value })} className="w-full" /></label>
          <label className="space-y-1"><span className="text-muted">Save in category</span><select className={`${inp} w-full`} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{(lib?.categories ?? ["Other"]).map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.loop} onChange={(e) => setF({ ...f, loop: e.target.checked })} /> Seamless loop (ambience)</label>
        </div>
        <div className="flex items-center gap-2 mt-4">
          <button className={`${btn} grad-accent text-white border-transparent h-10 px-4`} disabled={!f.text.trim() || isActive(job) || !el?.available} onClick={async () => {
            try { setMade([]); setJob(await Sfx.generate({ text: f.text, style: f.style, intensity: f.intensity, duration: f.auto ? null : f.duration, variations: f.variations, loop: f.loop, influence: f.influence, category: f.category })); }
            catch (e) { notify(errText(e), "error"); }
          }}>{isActive(job) ? <Loader2 size={15} className="animate-spin" /> : <Wand2 size={15} />} Generate</button>
          {isActive(job) && <><span className="text-xs text-muted">{job!.message}</span><button className={btn} onClick={() => Engine.cancelJob(job!.id)}>Cancel</button></>}
        </div>
        {made.length > 0 && <div className="mt-4 space-y-1">{made.map((s) => (
          <div key={s.id} className="flex items-center gap-2 text-sm px-2 py-1 rounded-lg bg-chip"><button className={btn} onClick={() => play(s)}>▶</button><span className="flex-1">{s.name}</span><span className="text-xs text-faint">{tcs(s.duration)}</span></div>
        ))}<p className="text-[11px] text-faint">Saved in Exports ▸ Sound Effects ▸ Generated and in the Sound library.</p></div>}
      </Panel>
      <Panel title="Provider">
        {el && <div className="text-xs space-y-1.5">
          <div className="font-medium text-sm">ElevenLabs Sound Effects</div>
          <div className={el.available ? "text-emerald-300" : "text-amber-300"}>{el.available ? "API key found — ready" : "Needs your ElevenLabs API key: Voice Studio ▸ Voices ▸ ElevenLabs."}</div>
          <div className="text-muted">Up to {el.max_seconds} s per sound · {el.prompts}</div>
          <div className="text-muted">{el.cost}</div><div className="text-muted">{el.licence}</div>
        </div>}
        <div className="text-[11px] text-faint mt-4 space-y-1">
          <div className="text-muted">Local (offline) generation — checked, not offered:</div>
          {prov?.local.checked.map((c) => <div key={c.name}>• <b>{c.name}</b>: {c.why}</div>)}
        </div>
      </Panel>
    </div>
  );
}

/* ---------------------------------------------------------------- sound design assistant */
function Assistant({ project, onPlace, onGenerate }: { project: AudioProject | null; onPlace: (assetId: string, at: number, o: { gain_db: number; fade_in: number; fade_out: number }) => Promise<void>;
  onGenerate: (text: string, category: string) => void }) {
  const { notify } = useApp();
  const [scene, setScene] = useState("");
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<{ summary: string; items: SfxPlanItem[]; model: string } | null>(null);
  const { data: lib } = useEngineData(() => Audio.sounds(), []);
  const len = project ? Math.max(0, ...project.tracks.flatMap((t) => t.clips.map((c) => c.start + clipLen(c)))) : null;
  const byId = Object.fromEntries((lib?.sounds ?? []).map((s) => [s.id, s]));
  return (
    <Panel title={<span className="flex items-center gap-2"><Bot size={16} className="text-violet-400" /> Sound design assistant</span>}>
      <p className="text-xs text-muted mb-2">Describe the scene in Bangla or English. The AI model on this PC suggests sounds, timing, loudness, fades, effects and layers, and picks sounds that are really in your library.{project ? ` Video: ${project.name} (${tcs(len ?? 0)}).` : ""}</p>
      <textarea value={scene} onChange={(e) => setScene(e.target.value)} rows={4} placeholder="e.g. 0–3 s: logo appears; 3 s: a car drives past in the rain; 8 s: door slams; ending: big title hit"
        className="w-full bg-chip border border-line rounded-xl p-3 text-sm outline-none mb-2" />
      <button className={`${btn} grad-accent text-white border-transparent`} disabled={busy || scene.trim().length < 2} onClick={async () => {
        setBusy(true); try { setPlan(await Sfx.assist(scene, len)); } catch (e) { notify(errText(e), "error"); } finally { setBusy(false); }
      }}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Bot size={14} />} Plan the sound design</button>
      {plan && (
        <div className="mt-4 space-y-2">
          {plan.summary && <p className="text-sm">{plan.summary}</p>}
          {plan.items.map((it, i) => {
            const s = it.library_id ? byId[it.library_id] : null;
            return (
              <div key={i} className="p-3 rounded-xl border border-line bg-chip text-sm">
                <div className="flex flex-wrap items-center gap-2"><b>{tcs(it.start)}</b><span>{it.moment}</span><span className="text-violet-300">→ {it.sound}</span><span className="text-[11px] text-faint">{it.category}</span></div>
                <div className="text-xs text-muted mt-1">{it.volume_db} dB · fade {it.fade_in}s / {it.fade_out}s · {it.effects}{it.layer_with ? ` · layer: ${it.layer_with}` : ""}</div>
                <div className="text-xs text-faint mt-0.5">{it.why}</div>
                <div className="flex gap-2 mt-2">
                  {s && !s.missing ? <button className={btn} onClick={async () => onPlace(await Audio.soundAsset(s.id), it.start, { gain_db: it.volume_db, fade_in: it.fade_in, fade_out: it.fade_out })}><Plus size={13} /> Place “{s.name}” at {tcs(it.start)}</button>
                    : <span className="text-xs text-amber-300">No matching sound in your library.</span>}
                  <button className={btn} onClick={() => onGenerate(it.sound, it.category)}><Sparkles size={13} /> Generate it</button>
                </div>
              </div>
            );
          })}
          <p className="text-[11px] text-faint">Suggestions from {plan.model}. Nothing is placed until you press Place.</p>
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------- sound design for a video */
function Design({ project, assets, onClose }: { project: AudioProject; assets: Awaited<ReturnType<typeof Engine.assets>>; onClose: () => void }) {
  const { notify } = useApp();
  const videoPath = localStorage.getItem(vidKey(project.id));
  const vAsset = assets.find((a) => a.path === videoPath);
  const vref = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, format: "wav", lufs: -14 });
  const [stems, setStems] = useState(true);
  const [withVideo, setWithVideo] = useState(true);
  const [res, setRes] = useState<{ folder: string; files: { label: string; output: string }[]; video: string | null } | null>(null);
  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { setRes(j.result as never); notify("Sound design exported", "success"); }
    else if (j.status === "failed") notify(j.error ?? "Export failed", "error");
  });
  return (
    <div className="space-y-4">
      {vAsset && (
        <Panel title={<span className="flex items-center gap-2"><Film size={16} className="text-violet-400" /> {vAsset.name}</span>}>
          <div className="flex flex-wrap gap-4 items-start">
            <video ref={vref} src={mediaUrl(vAsset.urls.original) ?? undefined} controls muted className="w-80 rounded-lg bg-black" onTimeUpdate={(e) => setT(e.currentTarget.currentTime)} />
            <div className="text-xs text-muted space-y-1 max-w-sm">
              <div>Video time: <b className="text-white">{tcs(t)}</b></div>
              <div>Find the moment here, then in the timeline below move the playhead to {tcs(t)} and add a sound from your library — or use the assistant / library, which place sounds for you. Sounds that overlap go on the next SFX track (layering).</div>
              <div>The video is muted here; press Play in the timeline to hear the mix.</div>
            </div>
          </div>
        </Panel>
      )}
      <Multitrack initial={project} assets={assets} onClose={onClose} />
      <Panel title={<span className="flex items-center gap-2"><Download size={16} className="text-violet-400" /> Export the sound design</span>}>
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <ExportBox out={out} setOut={setOut} />
          <div className="text-sm space-y-2">
            <label className="flex items-center gap-2"><input type="checkbox" checked={stems} onChange={(e) => setStems(e.target.checked)} /> One file per track (stems) for Premiere Pro</label>
            <p className="text-[11px] text-faint">Every stem starts at 0 and is as long as the mix: put them on Premiere tracks at the start of your sequence and they line up.</p>
            {videoPath && <label className="flex items-center gap-2"><input type="checkbox" checked={withVideo} onChange={(e) => setWithVideo(e.target.checked)} /> Also a new copy of the video with this sound</label>}
            <button className={`${btn} grad-accent text-white border-transparent`} disabled={isActive(job)} onClick={async () => {
              try { const p = await Audio.project(project.id); setRes(null); setJob(await Sfx.designExport(p, out, withVideo ? videoPath : null, stems)); } catch (e) { notify(errText(e), "error"); }
            }}>{isActive(job) ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export</button>
            {isActive(job) && <div className="text-xs text-muted">{job!.message} {Math.round((job!.progress ?? 0) * 100)}% <button className={btn} onClick={() => Engine.cancelJob(job!.id)}>Cancel</button></div>}
            {res && <div className="text-xs space-y-1">
              <div className="text-emerald-300">Saved in {res.folder}</div>
              {res.files.map((f) => <div key={f.output} className="text-muted">• {f.label}: {f.output.split(/[\\/]/).pop()}</div>)}
              {res.video && <div className="text-muted">• Video: {res.video.split(/[\\/]/).pop()}</div>}
              <div className="flex gap-2 pt-1">
                <button className={btn} onClick={() => window.sx?.showInFolder(res.files[0]?.output ?? res.folder)}>Show in folder</button>
                {res.video && <GoToCaptionStudio path={res.video} as="main" />}
              </div>
            </div>}
          </div>
        </div>
      </Panel>
    </div>
  );
}
