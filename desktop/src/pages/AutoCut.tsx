import { FileCode2, FolderOpen, Pause, Play, Scissors, SkipForward, Wand2, Workflow } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, mediaUrl, type AutoCutPlan, type Waveform } from "../services/engine";
import { useApp } from "../stores/app";
import { JobBar } from "./AIModels";
import { fmtDur } from "./Assets";
import { tc } from "./captions/CaptionEditor";
import { CutWave, Slider, Stat } from "./SilenceCut";

const REASON_STYLE: Record<string, string> = { pause: "bg-sky-500/20 text-sky-200", retake: "bg-amber-500/20 text-amber-200", filler: "bg-pink-500/20 text-pink-200", "repeated word": "bg-emerald-500/20 text-emerald-200" };
const REASON_LABEL: Record<string, string> = { pause: "Pause", retake: "Retake", filler: "Filler", "repeated word": "Repeated word" };

export function AutoCut() {
  const { notify, go } = useApp();
  const [assetId, setAssetId] = useState<string | null>(() => localStorage.getItem("sx-autocut-asset"));
  const { data: assets } = useEngineData(() => Engine.assets(), []);
  const { data: models } = useEngineData(Engine.models, []);
  const asr = (models?.models ?? []).filter((m) => m.kind === "asr" && m.installed);
  const media = (assets ?? []).filter((a) => a.kind !== "image" && a.has_audio);
  const asset = media.find((a) => a.id === assetId) ?? null;

  const [lang, setLang] = useState("bn");
  const [model, setModel] = useState<string | null>(null);
  const [opts, setOpts] = useState({ pauses: true, retakes: true, fillers: true, stutters: false });
  const [noise, setNoise] = useState(-35);
  const [minSil, setMinSil] = useState(0.6);
  const [padding, setPadding] = useState(0.15);
  const [plan, setPlan] = useState<AutoCutPlan | null>(null);
  const [on, setOn] = useState<boolean[]>([]);
  const [wave, setWave] = useState<Waveform | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [skip, setSkip] = useState(true);
  const [output, setOutput] = useState<string | null>(null);
  const player = useRef<HTMLVideoElement>(null);

  useEffect(() => { if (!model && asr.length) setModel(asr.find((m) => m.id === "whisper-large-v3")?.id ?? asr.find((m) => m.id === "whisper-large-v3-turbo")?.id ?? asr[0].id); }, [asr, model]);
  useEffect(() => { if (assetId) localStorage.setItem("sx-autocut-asset", assetId); }, [assetId]);
  useEffect(() => { setPlan(null); setWave(null); setOutput(null); if (asset?.has_waveform) Engine.waveform(asset.id).then(setWave).catch(() => setWave(null)); }, [asset?.id, asset?.has_waveform]);

  const ticked = useMemo(() => (plan ? plan.cuts.filter((_, i) => on[i]) : []), [plan, on]);
  const cuts = useMemo(() => ticked.map((c) => [c.start, c.end] as [number, number]), [ticked]);
  const removed = cuts.reduce((s, [a, b]) => s + (b - a), 0);
  const duration = asset?.duration ?? 0;

  const [anJob, setAnJob] = useJob((j) => {
    if (j.status === "done") { const p = j.result as AutoCutPlan; setPlan(p); setOn(p.cuts.map(() => true)); notify(`Found ${p.cut_count} cut(s) — review them before applying`, "success"); }
    else if (j.status === "failed") notify(`Analysis failed: ${j.error}`, "error");
  });
  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; new_duration: number; encoder: string }; setOutput(r.output); notify(`New video ready: ${fmtDur(r.new_duration)} (${r.encoder})`, "success"); }
    else if (j.status === "failed") notify(`Cut failed: ${j.error}`, "error");
  });

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = player.current;
      if (v) {
        if (skip) { const c = cuts.find(([a, b]) => v.currentTime >= a && v.currentTime < b - 0.02); if (c) v.currentTime = c[1]; }
        setTime(v.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, skip, cuts]);
  const seek = (t: number, play = false) => { const v = player.current; if (!v) return; v.currentTime = Math.max(0, t); setTime(v.currentTime); if (play) v.play(); };

  if (assets && media.length === 0) {
    return <Panel title="Auto Cut"><EmptyState icon={<Workflow size={28} />} title="Import a video first" text="Auto Cut works on a video or audio file with speech from your Assets library."
      action={<PrimaryButton onClick={() => go("assets")}>Open Assets</PrimaryButton>} /></Panel>;
  }
  const src = asset ? (asset.playable ? asset.urls.original : asset.urls.proxy) : undefined;
  const sel = "bg-chip border border-line rounded-xl px-3 h-9 outline-none";

  return (
    <div className="space-y-5">
      <Panel title={<span className="flex items-center gap-2"><Workflow size={18} className="text-violet-400" /> Auto Cut</span>}>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div className="space-y-3 text-sm">
            <label className="block"><span className="text-muted">Video or audio</span>
              <select value={assetId ?? ""} onChange={(e) => setAssetId(e.target.value || null)} className={`mt-1 w-full ${sel} h-10`}>
                <option value="">— choose from Assets —</option>
                {media.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}</option>)}
              </select></label>
            <div className="flex flex-wrap gap-2">
              <select value={lang} onChange={(e) => setLang(e.target.value)} className={sel}><option value="bn">Bangla</option><option value="en">English</option><option value="auto">Detect language</option></select>
              <select value={model ?? ""} onChange={(e) => setModel(e.target.value)} className={sel} disabled={!asr.length}>
                {asr.length ? asr.map((m) => <option key={m.id} value={m.id}>{m.name}</option>) : <option>No speech model installed</option>}
              </select>
            </div>
            {!asr.length && <p className="text-xs text-amber-300">Install a Whisper model in AI Model Manager to find retakes and fillers. Pauses work without it.</p>}
            <p className="text-xs text-faint">Uses the same transcript as Caption Studio, so if you already made captions for this file it is ready in seconds.</p>
          </div>
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap gap-x-5 gap-y-1.5">
              {([["pauses", "Pauses"], ["retakes", "Retakes (phrase said again)"], ["fillers", "Filler sounds (উম, um)"], ["stutters", "Repeated single words"]] as const).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} className="accent-violet-500" />{l}</label>
              ))}
            </div>
            {opts.stutters && <p className="text-xs text-amber-300">Careful: Bangla often repeats words on purpose (ছোট ছোট, বড় বড়). Check each one.</p>}
            {opts.pauses && <>
              <Slider label="Quieter than" v={noise} set={setNoise} min={-60} max={-20} step={1} fmt={(v) => `${v} dB`} hint="Higher = more counts as silence" />
              <Slider label="Pause longer than" v={minSil} set={setMinSil} min={0.2} max={3} step={0.1} fmt={(v) => `${v.toFixed(1)} s`} hint="Only pauses at least this long are cut" />
              <Slider label="Keep around words" v={padding} set={setPadding} min={0} max={0.6} step={0.05} fmt={(v) => `${v.toFixed(2)} s`} hint="Breathing room kept around speech" />
            </>}
            <PrimaryButton disabled={!asset || isActive(anJob) || (!asr.length && (opts.retakes || opts.fillers || opts.stutters))} onClick={async () => {
              if (!asset) return;
              try { setPlan(null); setOutput(null); setAnJob(await Engine.analyzeAutoCut({ asset_id: asset.id, language: lang, model_id: model, noise_db: noise, min_silence: minSil, padding, ...opts })); }
              catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
            }}><Wand2 size={15} /> Find cuts</PrimaryButton>
            {anJob && isActive(anJob) && <JobBar j={anJob} />}
          </div>
        </div>
      </Panel>

      {asset && (
        <div className="grid gap-5 2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <Panel title="Preview">
            {src ? <video ref={player} src={mediaUrl(src)} className="w-full max-h-[46vh] rounded-xl bg-black" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={(e) => setTime(e.currentTarget.currentTime)} />
              : <p className="text-sm text-muted">This file can't be played directly; create a preview copy in Assets. Cutting still works.</p>}
            <div className="flex items-center gap-3 mt-3">
              <button className="w-9 h-9 rounded-full grad-accent grid place-items-center text-white" onClick={() => { const v = player.current; if (v) { if (v.paused) v.play(); else v.pause(); } }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} className="accent-violet-500" /> Skip the ticked cuts while playing</label>
              <span className="ml-auto text-xs tabular-nums text-muted">{tc(time)}</span>
            </div>
            <CutWave wave={wave} duration={duration} cuts={plan ? plan.cuts.map((c) => [c.start, c.end] as [number, number]) : []} on={on} time={time} onSeek={seek} />
            {plan && <div className="grid grid-cols-3 gap-3 mt-4 text-center">
              <Stat label="Original" value={fmtDur(duration)} /><Stat label="Removed" value={`${removed.toFixed(1)} s`} accent /><Stat label="New length" value={fmtDur(duration - removed)} />
            </div>}
          </Panel>

          <Panel title={plan ? `Cuts (${ticked.length} of ${plan.cut_count} ticked)` : "Cuts"}
            action={plan && plan.cut_count > 0 ? <div className="flex gap-2 text-xs">
              {Object.keys(plan.counts).map((r) => <button key={r} className="underline text-muted" onClick={() => setOn(plan.cuts.map((c, i) => (c.reason.includes(r) ? !plan.cuts.filter((x) => x.reason.includes(r)).every((x) => on[plan.cuts.indexOf(x)]) : on[i])))}>{REASON_LABEL[r] ?? r} ({plan.counts[r]})</button>)}
              <button className="underline text-muted" onClick={() => setOn(plan.cuts.map(() => true))}>All</button>
              <button className="underline text-muted" onClick={() => setOn(plan.cuts.map(() => false))}>None</button></div> : undefined}>
            {!plan && <p className="text-sm text-muted">Press “Find cuts”. Every cut is listed with the reason and the words it removes; untick any you want to keep.</p>}
            <div className="space-y-1.5 max-h-[50vh] overflow-y-auto scroll-thin pr-1">
              {plan?.cuts.map((c, i) => (
                <div key={i} className={`rounded-xl px-3 py-1.5 text-sm border ${on[i] ? "border-red-400/50 bg-red-500/10" : "border-line bg-chip opacity-70"}`}>
                  <div className="flex items-center gap-2">
                    <input type="checkbox" checked={!!on[i]} onChange={(e) => setOn((o) => o.map((x, j) => (j === i ? e.target.checked : x)))} className="accent-red-500" />
                    <span className="tabular-nums">{tc(c.start)} → {tc(c.end)}</span>
                    <span className="text-xs text-faint">{(c.end - c.start).toFixed(2)} s</span>
                    {c.reason.split(" + ").map((r) => <span key={r} className={`text-[11px] px-1.5 py-0.5 rounded ${REASON_STYLE[r] ?? "bg-chip"}`}>{REASON_LABEL[r] ?? r}</span>)}
                    <button title="Listen around this cut" onClick={() => seek(Math.max(0, c.start - 1.5), true)} className="ml-auto w-7 h-7 rounded-full hover:bg-black/30 grid place-items-center"><SkipForward size={13} /></button>
                  </div>
                  {c.text && <div className="text-xs text-muted mt-0.5 pl-6 line-through decoration-red-400/60">{c.text}</div>}
                </div>
              ))}
            </div>
            {plan && (
              <div className="mt-4 space-y-2">
                <div className="flex flex-wrap gap-2">
                  <PrimaryButton disabled={!cuts.length || isActive(job)} onClick={async () => {
                    try { setOutput(null); setJob(await Engine.renderSilenceCut(asset.id, cuts)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
                  }}><Scissors size={15} /> Make new video</PrimaryButton>
                  <GhostButton disabled={!cuts.length} onClick={async () => {
                    try { const r = await Engine.autoCutXml(asset.id, cuts); setOutput(r.output); notify(`Premiere Pro XML saved (${r.pieces} pieces)`, "success"); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
                  }}><FileCode2 size={15} /> Premiere Pro XML</GhostButton>
                </div>
                {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
                {output && <div className="rounded-xl bg-chip px-3 py-2 text-sm flex items-center gap-3"><span className="flex-1 break-all text-xs">{output}</span>
                  {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(output)}><FolderOpen size={15} /> Show</GhostButton>}</div>}
                <p className="text-xs text-faint">The XML opens in Premiere Pro (File ▸ Import) as a sequence of the kept parts that uses your original file — you can still adjust every cut there.</p>
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
