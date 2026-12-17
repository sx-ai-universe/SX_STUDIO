import { GoToCaptionStudio } from "../components/GoToCaptionStudio";
import { useToolStep } from "../lib/toolSteps";
import { AudioLines, FolderOpen, Gauge, Headphones, Play, Sparkles, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { GhostButton, Panel, PrimaryButton } from "../components/ui";
import { ChooseMedia } from "../components/ChooseMedia";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { audioPreview, Engine, type AudioSettings, type Loudness } from "../services/engine";
import { useApp } from "../stores/app";
import { JobBar } from "./AIModels";
import { fmtDur } from "./Assets";
import { tc } from "./captions/CaptionEditor";

const TARGETS: { label: string; v: number | null }[] = [
  { label: "YouTube / Facebook (−14 LUFS)", v: -14 },
  { label: "Podcast (−16 LUFS)", v: -16 },
  { label: "TV / broadcast (−23 LUFS)", v: -23 },
  { label: "Keep current loudness", v: null },
];

export function AudioStudio() {
  const { notify } = useApp();
  const [assetId, setAssetId] = useState<string | null>(() => localStorage.getItem("sx-audio-asset"));
  useToolStep("audio-asset", assetId, setAssetId);           // Back: file → choose a file
  const { data: assets, reload: reloadAssets } = useEngineData(() => Engine.assets(), []);
  const { data: presets } = useEngineData(() => Engine.audioPresets(), []);
  const media = (assets ?? []).filter((a) => a.kind !== "image" && a.has_audio);
  const asset = media.find((a) => a.id === assetId) ?? null;
  const [s, setS] = useState<AudioSettings | null>(null);
  const [preset, setPreset] = useState("YouTube voice");
  const [start, setStart] = useState(0);
  const [playing, setPlaying] = useState<"orig" | "clean" | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [meter, setMeter] = useState<{ original: Loudness; processed: Loudness; target: number | null } | null>(null);
  const [result, setResult] = useState<{ output: string; before: Loudness; after: Loudness } | null>(null);
  const audio = useRef<HTMLAudioElement>(null);

  useEffect(() => { if (presets && !s) setS(presets.presets["YouTube voice"] ?? presets.default); }, [presets, s]);
  useEffect(() => { if (assetId) localStorage.setItem("sx-audio-asset", assetId); setMeter(null); setResult(null); setStart(0); }, [assetId]);
  useEffect(() => setMeter(null), [s]);

  const set = <K extends keyof AudioSettings>(k: K, v: AudioSettings[K]) => { setS((o) => (o ? { ...o, [k]: v } : o)); setPreset("Custom"); };

  const play = async (which: "orig" | "clean") => {
    if (!asset || !s) return;
    const a = audio.current!;
    if (playing === which) { a.pause(); setPlaying(null); return; }
    setLoading(which === "clean" && s.target_lufs != null && !meter ? "Measuring the whole file once (for exact loudness)…" : "Preparing preview…");
    try {
      const url = await audioPreview(asset.id, s, start, 10, which === "orig");
      a.src = url; await a.play(); setPlaying(which);
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
    finally { setLoading(null); }
  };

  const measure = async () => {
    if (!asset || !s) return;
    setLoading("Measuring loudness…");
    try { setMeter(await Engine.measureAudio(asset.id, s)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
    finally { setLoading(null); }
  };

  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; before: Loudness; after: Loudness }; setResult(r); notify(`Clean audio ready: ${r.after.input_i.toFixed(1)} LUFS`, "success"); }
    else if (j.status === "failed") notify(`Audio clean-up failed: ${j.error}`, "error");
  });

  // first screen: import or pick a file (Back from an open file comes here)
  if (assets && !asset) {
    return <ChooseMedia title="Audio Studio" icon={<AudioLines size={18} className="text-violet-400" />} media={media} onPick={(id) => setAssetId(id)} onImported={reloadAssets}
      intro="Cleans the voice: removes hiss and hum, makes speech clearer and even, and sets YouTube / Facebook loudness. The picture is copied untouched." />;
  }

  return (
    <div className="space-y-5">
      <Panel title={<span className="flex items-center gap-2"><AudioLines size={18} className="text-violet-400" /> Audio Studio</span>}>
        <div className="grid gap-4 lg:grid-cols-2">
          <label className="block text-sm"><span className="text-muted">Video or audio</span>
            <select value={assetId ?? ""} onChange={(e) => setAssetId(e.target.value || null)} className="mt-1 w-full bg-chip border border-line rounded-xl px-3 h-10 outline-none">
              <option value="">— choose from Assets —</option>
              {media.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}</option>)}
            </select></label>
          <div className="text-sm"><span className="text-muted">Preset</span>
            <div className="mt-1 flex flex-wrap gap-2">
              {presets && Object.keys(presets.presets).map((k) => (
                <button key={k} onClick={() => { setS(presets.presets[k]); setPreset(k); }}
                  className={`px-3 h-9 rounded-xl border text-sm ${preset === k ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}>{k}</button>
              ))}
              {preset === "Custom" && <span className="px-3 h-9 rounded-xl border border-dashed border-line grid place-items-center text-muted">Custom</span>}
            </div></div>
        </div>
        <p className="text-xs text-faint mt-3">Removes background hiss and hum, makes the voice clearer and even, and sets the loudness that YouTube / Facebook expect. The picture is copied untouched and your original is never changed.</p>
      </Panel>

      {asset && s && (
        <div className="grid gap-5 2xl:grid-cols-2">
          <Panel title="Clean-up">
            <div className="space-y-2.5 text-sm">
              <Slider label="Noise reduction" v={s.noise} set={(v) => set("noise", v)} min={0} max={40} step={1} fmt={(v) => (v ? `${v} dB` : "Off")} hint="Removes steady background noise (fan, AC, hiss). Too much makes the voice sound watery." />
              <Slider label="Rumble cut" v={s.highpass} set={(v) => set("highpass", v)} min={0} max={200} step={10} fmt={(v) => (v ? `${v} Hz` : "Off")} hint="Removes low rumble, desk bumps and traffic hum." />
              <Slider label="Warmth" v={s.warmth} set={(v) => set("warmth", v)} min={-6} max={6} step={0.5} fmt={db} hint="Fuller, deeper voice." />
              <Slider label="Boxiness" v={s.mud} set={(v) => set("mud", v)} min={-6} max={6} step={0.5} fmt={db} hint="Negative = less 'room / box' sound." />
              <Slider label="Clarity" v={s.presence} set={(v) => set("presence", v)} min={-6} max={6} step={0.5} fmt={db} hint="Makes words easier to understand." />
              <Slider label="Evenness" v={s.compress} set={(v) => set("compress", v)} min={0} max={1} step={0.05} fmt={(v) => (v ? `${Math.round(v * 100)}%` : "Off")} hint="Compressor: quiet and loud words become closer in volume." />
              <label className="flex items-center gap-2"><span className="w-32 shrink-0 text-muted">De-esser</span>
                <input type="checkbox" checked={s.de_ess} onChange={(e) => set("de_ess", e.target.checked)} className="accent-violet-500" /> <span className="text-xs text-faint">softens sharp “s / sh” sounds</span></label>
              <label className="flex items-center gap-2"><span className="w-32 shrink-0 text-muted">Loudness</span>
                <select value={String(s.target_lufs)} onChange={(e) => set("target_lufs", e.target.value === "null" ? null : +e.target.value)} className="flex-1 bg-chip border border-line rounded-xl px-3 h-9 outline-none">
                  {TARGETS.map((t) => <option key={String(t.v)} value={String(t.v)}>{t.label}</option>)}
                </select></label>
            </div>
          </Panel>

          <Panel title="Listen and compare">
            <audio ref={audio} onEnded={() => setPlaying(null)} className="hidden" />
            <Slider label="Preview from" v={start} set={setStart} min={0} max={Math.max(0, (asset.duration ?? 10) - 10)} step={1} fmt={tc} hint="10 seconds are played from here" />
            <div className="flex flex-wrap gap-2 mt-3">
              <GhostButton onClick={() => play("orig")}>{playing === "orig" ? <Square size={14} /> : <Play size={14} />} Original</GhostButton>
              <PrimaryButton onClick={() => play("clean")}>{playing === "clean" ? <Square size={14} /> : <Headphones size={14} />} Cleaned</PrimaryButton>
              <GhostButton onClick={measure}><Gauge size={14} /> Measure loudness</GhostButton>
            </div>
            {loading && <p className="text-xs text-muted mt-2">{loading}</p>}
            {meter && (
              <div className="grid grid-cols-2 gap-3 mt-4 text-center">
                <Meter title="Now" l={meter.original} />
                <Meter title="After clean-up" l={meter.processed} target={meter.target} />
              </div>
            )}
            <div className="mt-5 space-y-2">
              <PrimaryButton disabled={isActive(job)} onClick={async () => {
                try { setResult(null); setJob(await Engine.renderAudio(asset.id, s)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
              }}><Sparkles size={15} /> Make new file with clean audio</PrimaryButton>
              {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
              {result && (
                <div className="rounded-xl bg-chip px-3 py-2 text-sm space-y-1">
                  <div>Loudness {result.before.input_i.toFixed(1)} → <b>{result.after.input_i.toFixed(1)} LUFS</b>, peak {result.after.input_tp.toFixed(1)} dBTP</div>
                  <div className="flex items-center gap-3"><span className="flex-1 break-all text-xs">{result.output}</span>
                    {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(result.output)}><FolderOpen size={15} /> Show</GhostButton>}
                    <GoToCaptionStudio path={result.output} as="main" /></div>
                </div>
              )}
              <p className="text-xs text-faint">Saved to Videos\SX Studio as a new file. Video is copied without re-encoding, so picture quality stays exactly the same.</p>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}

const db = (v: number) => (v ? `${v > 0 ? "+" : ""}${v} dB` : "0");

function Meter({ title, l, target }: { title: string; l: Loudness; target?: number | null }) {
  const i = target != null && title !== "Now" ? target : l.input_i;
  return (
    <div className="rounded-xl bg-chip py-2">
      <div className="text-xs text-muted">{title}</div>
      <div className="text-lg font-semibold tabular-nums">{i.toFixed(1)} LUFS</div>
      <div className="text-xs text-faint">peak {target != null && title !== "Now" ? "≤ −1.5" : l.input_tp.toFixed(1)} dBTP</div>
    </div>
  );
}

function Slider({ label, v, set, min, max, step, fmt, hint }: { label: string; v: number; set: (n: number) => void; min: number; max: number; step: number; fmt: (v: number) => string; hint: string }) {
  return (
    <label className="flex items-center gap-2" title={hint}>
      <span className="w-32 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => set(+e.target.value)} className="flex-1 min-w-0 accent-violet-500" />
      <span className="w-16 shrink-0 text-right tabular-nums whitespace-nowrap">{fmt(v)}</span>
    </label>
  );
}
