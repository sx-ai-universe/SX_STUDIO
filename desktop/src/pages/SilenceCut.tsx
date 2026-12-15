import { FolderOpen, Pause, Play, Scissors, Search, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, mediaUrl, type SilencePlan, type Waveform } from "../services/engine";
import { useApp } from "../stores/app";
import { JobBar } from "./AIModels";
import { fmtDur } from "./Assets";
import { tc } from "./captions/CaptionEditor";

export function SilenceCut() {
  const { notify, go } = useApp();
  const [assetId, setAssetId] = useState<string | null>(() => localStorage.getItem("sx-cut-asset"));
  const [noise, setNoise] = useState(-35);
  const [minSil, setMinSil] = useState(0.6);
  const [padding, setPadding] = useState(0.15);
  const [plan, setPlan] = useState<SilencePlan | null>(null);
  const [on, setOn] = useState<boolean[]>([]);
  const [busy, setBusy] = useState(false);
  const [wave, setWave] = useState<Waveform | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [skip, setSkip] = useState(true);
  const [output, setOutput] = useState<string | null>(null);
  const player = useRef<HTMLVideoElement>(null);

  const { data: assets } = useEngineData(() => Engine.assets(), []);
  const media = (assets ?? []).filter((a) => a.kind !== "image" && a.has_audio);
  const asset = media.find((a) => a.id === assetId) ?? null;

  useEffect(() => { if (assetId) localStorage.setItem("sx-cut-asset", assetId); }, [assetId]);
  useEffect(() => { setPlan(null); setWave(null); setOutput(null); if (asset?.has_waveform) Engine.waveform(asset.id).then(setWave).catch(() => setWave(null)); }, [asset?.id, asset?.has_waveform]);

  const cuts = useMemo(() => (plan ? plan.cuts.filter((_, i) => on[i]) : []), [plan, on]);
  const removed = cuts.reduce((s, [a, b]) => s + (b - a), 0);
  const duration = asset?.duration ?? 0;

  const analyze = async () => {
    if (!asset) return;
    setBusy(true); setOutput(null);
    try {
      const p = await Engine.planSilenceCut(asset.id, noise, minSil, padding, 0.3);
      setPlan(p); setOn(p.cuts.map(() => true));
      if (!p.cut_count) notify("No pauses found with these settings — try a higher “quieter than” level", "info");
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
    finally { setBusy(false); }
  };

  /* preview: play while jumping over the ticked cuts, exactly like the result will */
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = player.current;
      if (v) {
        const t = v.currentTime;
        if (skip) { const c = cuts.find(([a, b]) => t >= a && t < b - 0.02); if (c) v.currentTime = c[1]; }
        setTime(v.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, skip, cuts]);

  const seek = (t: number, play = false) => { const v = player.current; if (!v) return; v.currentTime = Math.max(0, t); setTime(v.currentTime); if (play) v.play(); };

  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; new_duration: number; encoder: string; realtime_x: number }; setOutput(r.output); notify(`New video ready: ${fmtDur(r.new_duration)} (${r.encoder}, ${r.realtime_x}x realtime)`, "success"); }
    else if (j.status === "failed") notify(`Cut failed: ${j.error}`, "error");
  });

  if (assets && media.length === 0) {
    return <Panel title="Silence & Cut"><EmptyState icon={<Scissors size={28} />} title="Import a video first" text="Silence & Cut works on a video or audio file with sound from your Assets library."
      action={<PrimaryButton onClick={() => go("assets")}>Open Assets</PrimaryButton>} /></Panel>;
  }
  const src = asset ? (asset.playable ? asset.urls.original : asset.urls.proxy) : undefined;

  return (
    <div className="space-y-5">
      <Panel title={<span className="flex items-center gap-2"><Scissors size={18} className="text-violet-400" /> Silence &amp; Cut</span>}>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div className="space-y-3">
            <label className="block text-sm"><span className="text-muted">Video or audio</span>
              <select value={assetId ?? ""} onChange={(e) => setAssetId(e.target.value || null)} className="mt-1 w-full bg-chip border border-line rounded-xl px-3 h-10 outline-none">
                <option value="">— choose from Assets —</option>
                {media.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}</option>)}
              </select></label>
            <p className="text-xs text-faint">Finds the pauses, shows you every cut, then makes a new video without them. Your original is never changed.</p>
          </div>
          <div className="space-y-2 text-sm">
            <Slider label="Quieter than" v={noise} set={setNoise} min={-60} max={-20} step={1} fmt={(v) => `${v} dB`} hint="Higher = more parts count as silence (use if there is background noise or music)" />
            <Slider label="Longer than" v={minSil} set={setMinSil} min={0.2} max={3} step={0.1} fmt={(v) => `${v.toFixed(1)} s`} hint="Only pauses at least this long are cut" />
            <Slider label="Keep around words" v={padding} set={setPadding} min={0} max={0.6} step={0.05} fmt={(v) => `${v.toFixed(2)} s`} hint="Breathing room kept before and after speech so words are not clipped" />
            <PrimaryButton disabled={!asset || busy || asset.status !== "ok"} onClick={analyze}><Search size={15} /> {busy ? "Finding pauses…" : "Find pauses"}</PrimaryButton>
          </div>
        </div>
      </Panel>

      {asset && (
        <div className="grid gap-5 2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <Panel title="Preview">
            {src ? (
              asset.kind === "video"
                ? <video ref={player} src={mediaUrl(src)} className="w-full max-h-[46vh] rounded-xl bg-black" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={(e) => setTime(e.currentTarget.currentTime)} />
                : <audio ref={player as unknown as React.RefObject<HTMLAudioElement>} src={mediaUrl(src)} className="w-full" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
            ) : <p className="text-sm text-muted">This video can't be played directly; create a preview copy in Assets to watch it here. Cutting still works.</p>}
            <div className="flex items-center gap-3 mt-3">
              <button className="w-9 h-9 rounded-full grad-accent grid place-items-center text-white" onClick={() => { const v = player.current; if (v) { if (v.paused) v.play(); else v.pause(); } }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} className="accent-violet-500" /> Skip the cuts while playing (hear the result)</label>
              <span className="ml-auto text-xs tabular-nums text-muted">{tc(time)}</span>
            </div>
            <CutWave wave={wave} duration={duration} cuts={plan?.cuts ?? []} on={on} time={time} onSeek={seek} />
            {plan && (
              <div className="grid grid-cols-3 gap-3 mt-4 text-center">
                <Stat label="Original" value={fmtDur(duration)} />
                <Stat label="Removed" value={`${removed.toFixed(1)} s`} accent />
                <Stat label="New length" value={fmtDur(duration - removed)} />
              </div>
            )}
          </Panel>

          <Panel title={plan ? `Cuts (${cuts.length} of ${plan.cut_count} ticked)` : "Cuts"}
            action={plan && plan.cut_count > 0 ? <div className="flex gap-2 text-xs">
              <button className="underline text-muted" onClick={() => setOn(plan.cuts.map(() => true))}>All</button>
              <button className="underline text-muted" onClick={() => setOn(plan.cuts.map(() => false))}>None</button></div> : undefined}>
            {!plan && <p className="text-sm text-muted">Press “Find pauses”. Every cut is listed here; untick any you want to keep.</p>}
            <div className="space-y-1.5 max-h-[50vh] overflow-y-auto scroll-thin pr-1">
              {plan?.cuts.map(([a, b], i) => (
                <div key={i} className={`flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm border ${on[i] ? "border-red-400/50 bg-red-500/10" : "border-line bg-chip opacity-70"}`}>
                  <input type="checkbox" checked={!!on[i]} onChange={(e) => setOn((o) => o.map((x, j) => (j === i ? e.target.checked : x)))} className="accent-red-500" />
                  <span className="tabular-nums">{tc(a)} → {tc(b)}</span>
                  <span className="text-xs text-faint">{(b - a).toFixed(2)} s</span>
                  <button title="Listen around this cut" onClick={() => seek(Math.max(0, a - 1.5), true)} className="ml-auto w-7 h-7 rounded-full hover:bg-black/30 grid place-items-center"><SkipForward size={13} /></button>
                </div>
              ))}
            </div>
            {plan && (
              <div className="mt-4 space-y-2">
                <PrimaryButton disabled={!cuts.length || isActive(job)} onClick={async () => {
                  try { setOutput(null); setJob(await Engine.renderSilenceCut(asset.id, cuts)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
                }}><Scissors size={15} /> Make new video without {cuts.length} cut(s)</PrimaryButton>
                {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
                {output && (
                  <div className="rounded-xl bg-chip px-3 py-2 text-sm flex items-center gap-3">
                    <span className="flex-1 break-all text-xs">{output}</span>
                    {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(output)}><FolderOpen size={15} /> Show</GhostButton>}
                  </div>
                )}
                <p className="text-xs text-faint">Saved to your Videos\SX Studio folder as a new file. Cuts are frame-accurate with tiny audio fades so they don't click.</p>
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}

export function Slider({ label, v, set, min, max, step, fmt, hint }: { label: string; v: number; set: (n: number) => void; min: number; max: number; step: number; fmt: (v: number) => string; hint: string }) {
  return (
    <label className="flex items-center gap-2" title={hint}>
      <span className="w-32 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => set(+e.target.value)} className="flex-1 min-w-0 accent-violet-500" />
      <span className="w-16 shrink-0 text-right tabular-nums whitespace-nowrap">{fmt(v)}</span>
    </label>
  );
}

export function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return <div className="rounded-xl bg-chip py-2"><div className="text-xs text-muted">{label}</div><div className={`text-lg font-semibold tabular-nums ${accent ? "text-red-300" : ""}`}>{value}</div></div>;
}

export function CutWave({ wave, duration, cuts, on, time, onSeek }: { wave: Waveform | null; duration: number; cuts: [number, number][]; on: boolean[]; time: number; onSeek: (t: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1, W = c.clientWidth * dpr, H = c.clientHeight * dpr;
    c.width = W; c.height = H;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, W, H);
    const d = duration || 1;
    cuts.forEach(([a, b], i) => { g.fillStyle = on[i] ? "rgba(248,113,113,0.35)" : "rgba(148,163,184,0.15)"; g.fillRect((a / d) * W, 0, Math.max(1, ((b - a) / d) * W), H); });
    if (wave) {
      const n = wave.peaks.length, mid = H / 2;
      for (let x = 0; x < W; x++) {
        const i = Math.min(n - 1, Math.floor((x / W) * n));
        const p = wave.peaks[i] * mid * 0.95;
        g.fillStyle = "rgba(167,139,250,0.85)"; g.fillRect(x, mid - p, 1, p * 2);
      }
    }
    g.fillStyle = "#fff"; g.fillRect((time / d) * W, 0, Math.max(1, dpr), H);
  }, [wave, duration, cuts, on, time]);
  return <canvas ref={ref} className="w-full h-24 mt-3 rounded-lg bg-black/30 cursor-pointer" title="Red = will be cut. Click to jump."
    onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(((e.clientX - r.left) / r.width) * duration); }} />;
}
