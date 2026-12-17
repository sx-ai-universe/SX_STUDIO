import { Activity, FolderOpen, Headphones, Layers, Mic, Play, Redo2, Repeat, Sparkles, Square, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { GoToCaptionStudio } from "../../components/GoToCaptionStudio";
import { Panel, PrimaryButton } from "../../components/ui";
import { isActive, useJob } from "../../hooks/useJob";
import { Audio, Engine, type Asset, type AudioOut, type Fx, type Loud } from "../../services/engine";
import { useApp } from "../../stores/app";
import { JobBar } from "../AIModels";
import { AnalyzerView } from "./Analyzer";
import { btn, errText, ExportBox, FxRack, newFx, OUT_DEFAULT, PresetBar, tcs, useHistory, Wave } from "./shared";
import { sendToVoiceStudio } from "../VoiceStudio";

const QUICK: { id: string; label: string }[] = [
  { id: "noise", label: "Noise" }, { id: "isolate", label: "Voice isolation" }, { id: "dereverb", label: "De-reverb" },
  { id: "wind", label: "Wind" }, { id: "declick", label: "Click / pop" }, { id: "plosive", label: "Plosive (p / b)" },
  { id: "declip", label: "Clipping" }, { id: "hum", label: "Hum" }, { id: "deesser", label: "De-esser" },
];

type Result = { output: string; asset_id: string | null; before: Loud; after: Loud; duration: number };

/** One file: an effect chain with A/B listening, presets, undo / redo and export to a new file. */
export function Enhance({ asset, onSendToMix }: { asset: Asset; onSendToMix: (assetId: string) => void }) {
  const { notify, go } = useApp();
  const key = `sx-audio-chain-${asset.id}`;
  const h = useHistory<Fx[]>((() => { try { return JSON.parse(localStorage.getItem(key) ?? "") as Fx[]; } catch { return []; } })());
  const chain = h.value;
  const [out, setOut] = useState<AudioOut>(() => ({ ...OUT_DEFAULT, keep_video: asset.kind === "video", format: asset.kind === "video" ? "aac" : "wav" }));
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [start, setStart] = useState(0);
  const [dur, setDur] = useState(12);
  const [which, setWhich] = useState<"A" | "B" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loop, setLoop] = useState(true);
  const [urls, setUrls] = useState<{ A?: string; B?: string; sig?: string }>({});
  const [result, setResult] = useState<Result | null>(null);
  const [showAn, setShowAn] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const length = asset.duration ?? 0;

  useEffect(() => { localStorage.setItem(key, JSON.stringify(chain)); }, [chain, key]);
  // a dashboard shortcut (Noise removal, Equalizer, Mastering…) chose the effects to start with
  useEffect(() => {
    const q = localStorage.getItem("sx-audio-quick");
    if (!q) return;
    localStorage.removeItem("sx-audio-quick");
    Audio.effects().then((r) => {
      const want = (JSON.parse(q) as string[]).filter((id) => !chain.some((f) => f.id === id));
      const add = want.map((id) => r.effects.find((e) => e.id === id)).filter(Boolean).map((d) => ({ ...newFx(d!), trial: true }));
      if (add.length) h.set((c) => [...c, ...add]);
    }).catch(() => {});
  }, []);
  // before / after of one effect
  const [aud, setAud] = useState<{ i: number; on: boolean } | null>(null);
  const audition = async (i: number, on: boolean) => {
    const a = audio.current!;
    if (aud && aud.i === i && aud.on === on && !a.paused) { a.pause(); setAud(null); return; }
    const t = aud || which ? a.currentTime : 0;
    const part = chain.slice(0, i + 1).map((f, j) => (j === i ? { ...f, on } : f));
    setBusy(`Preparing ${on ? "after" : "before"}…`);
    try {
      const u = await Audio.preview({ asset_id: asset.id }, part, start, dur, false, {});
      a.src = u; a.loop = loop; a.currentTime = t; await a.play(); setAud({ i, on }); setWhich(null);
    } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); }
  };
  const [info, setInfo] = useState(asset.info);
  useEffect(() => {          // the waveform is made in the library right after import: wait for it
    let stop = false, n = 0;
    const get = () => Engine.waveform(asset.id).then((w) => !stop && setPeaks(w.peaks)).catch(() => { if (!stop && n++ < 30) setTimeout(get, 2000); });
    get();
    Engine.asset(asset.id).then((a) => !stop && setInfo(a.info)).catch(() => {});
    return () => { stop = true; };
  }, [asset.id]);
  const sig = JSON.stringify([chain, start, dur, out.lufs, out.true_peak, out.channels]);

  // A = original, B = processed; switching keeps the time so you hear the difference at the same word
  const play = async (w: "A" | "B") => {
    const a = audio.current!;
    if (which === w) { a.pause(); setWhich(null); return; }
    const t = which ? a.currentTime : 0;
    try {
      let u = urls.sig === sig ? urls[w] : undefined;
      if (!u) {
        setBusy(w === "B" && out.lufs != null ? "Measuring the whole file once for exact loudness…" : "Preparing preview…");
        const o = { lufs: out.lufs, true_peak: out.true_peak, channels: out.channels, format: "wav" as const };
        u = await Audio.preview({ asset_id: asset.id }, chain, start, dur, w === "A", o);
        setUrls((x) => ({ ...(x.sig === sig ? x : {}), sig, [w]: u }));
      }
      a.src = u; a.loop = loop; a.currentTime = t; await a.play(); setWhich(w);
    } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); }
  };
  useEffect(() => { if (audio.current) audio.current.loop = loop; }, [loop]);

  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as Result; setResult(r); notify(`New file ready: ${r.after.input_i.toFixed(1)} LUFS`, "success"); }
    else if (j.status === "failed") notify(`Processing failed: ${j.error}`, "error");
  });
  const quickOn = (id: string) => chain.some((f) => f.id === id);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4 min-w-0">
        <Panel title={<span className="truncate">{asset.name}</span>} action={<span className="text-xs text-muted">{tcs(length)} · {info ? `${info.sample_rate} Hz · ${info.channels === 1 ? "mono" : `${info.channels} ch`}` : ""}</span>}>
          <div className="relative rounded-xl bg-black/30 overflow-hidden cursor-pointer" title="Click: preview starts here"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setStart(Math.max(0, Math.min(length - 1, ((e.clientX - r.left) / r.width) * length))); }}>
            {peaks ? <Wave peaks={peaks} height={90} /> : <div className="h-[90px] grid place-items-center text-xs text-faint">Waveform is being made in the library…</div>}
            <div className="absolute top-0 bottom-0 bg-violet-500/25 border-x border-violet-400 pointer-events-none"
              style={{ left: `${(start / Math.max(length, 0.1)) * 100}%`, width: `${(Math.min(dur, length - start) / Math.max(length, 0.1)) * 100}%` }} />
          </div>
          <audio ref={audio} onEnded={() => setWhich(null)} className="hidden" />
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <button className={btn} onClick={() => play("A")}>{which === "A" ? <Square size={14} /> : <Play size={14} />} A · Original</button>
            <PrimaryButton onClick={() => play("B")}>{which === "B" ? <Square size={14} /> : <Headphones size={14} />} B · Processed</PrimaryButton>
            <label className="flex items-center gap-1 text-xs text-muted"><Repeat size={13} /><input type="checkbox" className="accent-violet-500" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> loop</label>
            <label className="flex items-center gap-1 text-xs text-muted">from <b className="tabular-nums text-white">{tcs(start)}</b> for
              <select className="bg-chip border border-line rounded-md h-7 px-1" value={dur} onChange={(e) => setDur(+e.target.value)}>{[5, 12, 20, 30, 60].map((d) => <option key={d} value={d}>{d} s</option>)}</select></label>
            {busy && <span className="text-xs text-muted">{busy}</span>}
          </div>
          <p className="text-[11px] text-faint mt-2">Click the waveform to choose the part. Press A and B while playing — the switch keeps the same moment, so you hear only the difference.</p>
        </Panel>

        <Panel title="AI enhancement & repair" action={<span className="text-[11px] text-faint">DSP filters — no model download needed</span>}>
          <div className="flex flex-wrap gap-1.5">
            {QUICK.map((q) => (
              <button key={q.id} onClick={() => h.set((c) => (quickOn(q.id) ? c.filter((f) => f.id !== q.id) : [{ id: q.id, on: true, params: {}, trial: true }, ...c]))}
                className={`px-3 h-8 rounded-full border text-sm ${quickOn(q.id) ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}>{q.label}</button>
            ))}
          </div>
          <p className="text-[11px] text-faint mt-2">Each one is added to the chain on the right, where you set its strength, mode and amount, turn it off to compare, or reset it.
            For separating a voice from music with an AI model use <b>Stems</b> on the dashboard.</p>
        </Panel>

        <Panel title="Analyzer" action={<button className={btn} onClick={() => setShowAn((v) => !v)}><Activity size={14} /> {showAn ? "Hide" : "Analyse"}</button>}>
          {showAn ? <AnalyzerView source={{ asset_id: asset.id }} /> : <p className="text-xs text-faint">Loudness (LUFS), true peak, RMS, spectrum, stereo scope, phase, clipping, background level and dynamic range of this file.</p>}
          {result?.asset_id && showAn && <div className="mt-4 border-t border-line pt-3"><div className="text-xs text-muted mb-2">The new file</div><AnalyzerView source={{ asset_id: result.asset_id }} /></div>}
        </Panel>
      </div>

      <div className="space-y-4">
        <Panel title="Effect chain" action={<div className="flex gap-1">
          <button className={btn} disabled={!h.canUndo} onClick={h.undo} title="Undo (Ctrl+Z)"><Undo2 size={14} /></button>
          <button className={btn} disabled={!h.canRedo} onClick={h.redo} title="Redo (Ctrl+Shift+Z)"><Redo2 size={14} /></button></div>}>
          <FxRack chain={chain} setChain={h.set} trial audition={audition} auditioning={aud} />
          {chain.some((f) => f.trial) && <p className="text-[11px] text-amber-300 mt-2">Effects still being tried are heard in B but are only used in the new file after Apply.</p>}
          <div className="mt-3 border-t border-line pt-3"><div className="text-xs text-muted mb-1.5">Presets</div>
            <PresetBar chain={chain} out={out} apply={(p, name) => { h.set(p.chain); setOut((o) => ({ ...o, ...p.out })); notify(`Preset "${name}"`, "info"); }} /></div>
        </Panel>
        <Panel title="Export">
          <ExportBox out={out} setOut={setOut} video={asset.kind === "video"} />
          <div className="mt-3 space-y-2">
            <PrimaryButton disabled={isActive(job)} onClick={async () => {
              try { setResult(null); setJob(await Audio.process({ asset_id: asset.id }, chain.filter((f) => !f.trial), out)); } catch (e) { notify(errText(e), "error"); }
            }}><Sparkles size={15} /> Make new file</PrimaryButton>
            {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
            {result && (
              <div className="rounded-xl bg-chip px-3 py-2 text-sm space-y-1.5">
                <div>Loudness {result.before.input_i.toFixed(1)} → <b>{result.after.input_i.toFixed(1)} LUFS</b>, true peak {result.after.input_tp.toFixed(1)} dBTP</div>
                <div className="break-all text-xs text-muted">{result.output}</div>
                <div className="flex flex-wrap gap-1.5">
                  {window.sx && <button className={btn} onClick={() => window.sx!.showInFolder(result.output)}><FolderOpen size={14} /> Show</button>}
                  {result.asset_id && <button className={btn} onClick={() => onSendToMix(result.asset_id!)}><Layers size={14} /> Send to Multitrack</button>}
                  {result.asset_id && <button className={btn} title="Use the cleaned recording in Voice Studio (e.g. as a voice-cloning sample)" onClick={() => { sendToVoiceStudio({ asset_id: result.asset_id!, path: result.output }); go("voice-studio"); }}><Mic size={14} /> Send to Voice Studio</button>}
                  <GoToCaptionStudio path={result.output} as="main" />
                </div>
              </div>
            )}
            <p className="text-[11px] text-faint">Saved as a new file in Videos\SX Studio\Audio and added to your library. Your original is never changed.</p>
          </div>
        </Panel>
      </div>
    </div>
  );
}
