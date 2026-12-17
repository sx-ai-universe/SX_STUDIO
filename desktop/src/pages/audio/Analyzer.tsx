import { Activity, AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { isActive, useJob } from "../../hooks/useJob";
import { Audio, type AudioAnalysis, type AudioSource } from "../../services/engine";
import { JobBar } from "../AIModels";
import { btn, errText, tcs } from "./shared";

const f1 = (v: number | null | undefined, u = "") => (v == null ? "—" : `${v.toFixed(1)}${u}`);

/** Real measurements of a file: loudness, peaks, spectrum, stereo, phase, clipping, background level. */
export function AnalyzerView({ source, label, auto = true }: { source: AudioSource; label?: string; auto?: boolean }) {
  const [r, setR] = useState<AudioAnalysis | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [job, setJob] = useJob((j) => {
    if (j.status === "done") setR(j.result as AudioAnalysis);
    else if (j.status === "failed") setErr(j.error ?? "failed");
  });
  const run = async () => { setErr(null); setR(null); try { setJob(await Audio.analyze(source)); } catch (e) { setErr(errText(e)); } };
  useEffect(() => { if (auto) run(); }, [source.asset_id, source.path]);

  if (!r) {
    return (
      <div className="space-y-2">
        {job && isActive(job) ? <JobBar j={job} /> : <button className={btn} onClick={run}><Activity size={14} /> Analyse {label ?? ""}</button>}
        {err && <p className="text-sm text-rose-400">{err}</p>}
      </div>
    );
  }
  const stat = (k: string, v: string, hint: string) => (
    <div className="rounded-xl bg-chip px-3 py-2" title={hint}><div className="text-[11px] text-muted">{k}</div><div className="text-base font-semibold tabular-nums">{v}</div></div>
  );
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        {r.notes.map((n, i) => (
          <div key={i} className={`flex items-start gap-2 text-sm ${n.level === "bad" ? "text-rose-300" : n.level === "warn" ? "text-amber-300" : "text-emerald-300"}`}>
            {n.level === "bad" ? <XCircle size={15} className="mt-0.5 shrink-0" /> : n.level === "warn" ? <AlertTriangle size={15} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={15} className="mt-0.5 shrink-0" />}{n.text}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-6 gap-2">
        {stat("Integrated", f1(r.integrated, " LUFS"), "Average loudness of the whole file (EBU R128)")}
        {stat("True peak", f1(r.true_peak, " dBTP"), "Highest peak between samples — keep below −1 for streaming")}
        {stat("Loudness range", f1(r.lra, " LU"), "How much the loudness moves (LRA)")}
        {stat("RMS", f1(r.rms, " dB"), "Average level")}
        {stat("Sample peak", f1(r.peak, " dB"), "Highest sample")}
        {stat("Background", f1(r.background, " dB"), "Level of the quietest 10 % (between words) — the room / noise")}
        {stat("Noise floor", f1(r.noise_floor, " dB"), "Lowest level FFmpeg astats found")}
        {stat("Dynamic range", f1(r.dynamic_range, " dB"), "Peak to noise floor")}
        {stat("Crest", f1(r.crest, " dB"), "Peak minus RMS")}
        {stat("PLR", f1(r.plr, " dB"), "Peak to loudness ratio")}
        {stat("Phase", r.phase == null ? "—" : r.phase.toFixed(2), "+1 = same in both speakers, 0 = wide, below 0 = cancels in mono")}
        {stat("Clipped spots", String(r.clipped_runs), "Runs of 3+ samples at full scale")}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Box title="Loudness over time (short-term, LUFS)"><Curve pts={r.curve.map(([t, , s]) => [t, s])} lo={-50} hi={0} dur={r.duration} line={r.integrated} /></Box>
        <Box title="Spectrum (average)"><Spectrum s={r.spectrum} /></Box>
        <Box title="Stereo scope"><Scope pts={r.scope} /></Box>
        <Box title="Phase correlation over time"><Curve pts={r.phase_curve} lo={-1} hi={1} dur={r.duration} line={0} />
          {r.clips.length > 0 && <div className="text-xs text-rose-300 mt-2">Clipping at: {r.clips.slice(0, 30).map(([t]) => tcs(t)).join(", ")}{r.clips.length > 30 ? " …" : ""}</div>}
        </Box>
      </div>
      <p className="text-[11px] text-faint">{r.sample_rate} Hz · {r.channels} ch · {tcs(r.duration)} · measured by FFmpeg ebur128 / astats and the engine (nothing estimated).</p>
    </div>
  );
}

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="rounded-xl border border-line p-3"><div className="text-xs text-muted mb-2">{title}</div>{children}</div>;
}

function Curve({ pts, lo, hi, dur, line }: { pts: [number, number | null][]; lo: number; hi: number; dur: number; line?: number | null }) {
  const W = 600, H = 140, y = (v: number) => H - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * H, x = (t: number) => (t / Math.max(dur, 0.1)) * W;
  let d = "";
  for (const [t, v] of pts) { if (v == null) continue; d += `${d ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`; }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-36" preserveAspectRatio="none">
      {line != null && <line x1={0} x2={W} y1={y(line)} y2={y(line)} stroke="#f59e0b" strokeDasharray="4 4" strokeWidth={1} />}
      <path d={d} fill="none" stroke="#a78bfa" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      <text x={4} y={12} fontSize={10} fill="#888">{hi}</text><text x={4} y={H - 3} fontSize={10} fill="#888">{lo}</text>
    </svg>
  );
}

function Spectrum({ s }: { s: [number, number][] }) {
  if (!s.length) return <p className="text-xs text-faint">Too short for a spectrum.</p>;
  const W = 600, H = 140, max = Math.max(...s.map((b) => b[1])), lo = max - 80;
  const x = (f: number) => (Math.log10(f / 20) / 3) * W, y = (v: number) => H - ((Math.max(lo, v) - lo) / 80) * H;
  const d = s.map(([f, v], i) => `${i ? "L" : "M"}${x(f).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-36" preserveAspectRatio="none">
      {[100, 1000, 10000].map((f) => <g key={f}><line x1={x(f)} x2={x(f)} y1={0} y2={H} stroke="#444" /><text x={x(f) + 3} y={H - 3} fontSize={10} fill="#888">{f >= 1000 ? `${f / 1000}k` : f}</text></g>)}
      <path d={`${d}L${W},${H}L0,${H}Z`} fill="#a78bfa33" stroke="#a78bfa" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Scope({ pts }: { pts: [number, number][] }) {
  const S = 150, m = Math.max(0.05, ...pts.map(([a, b]) => Math.max(Math.abs(a), Math.abs(b))));
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="h-36 mx-auto block">
      <line x1={S / 2} x2={S / 2} y1={0} y2={S} stroke="#444" /><line x1={0} x2={S} y1={S / 2} y2={S / 2} stroke="#444" />
      <text x={S / 2 + 2} y={10} fontSize={8} fill="#888">M</text><text x={S - 10} y={S / 2 - 2} fontSize={8} fill="#888">S</text>
      {pts.map(([a, b], i) => <circle key={i} cx={S / 2 + (a / m) * S * 0.48} cy={S / 2 - (b / m) * S * 0.48} r={0.7} fill="#a78bfa" opacity={0.6} />)}
    </svg>
  );
}
