import { Circle, Layers, Pause, Play, Sparkles, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Panel, PrimaryButton } from "../../components/ui";
import { Audio } from "../../services/engine";
import { useApp } from "../../stores/app";
import { btn, errText, tcs } from "./shared";

/** WAV from the chosen input: PCM samples are collected in the app and written exactly (16 / 24-bit, mono / stereo). */
function wav(chunks: Float32Array[][], sr: number, ch: number, bits: 16 | 24): Blob {
  const n = chunks.reduce((s, c) => s + c[0].length, 0), bps = bits / 8;
  const buf = new ArrayBuffer(44 + n * ch * bps), v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * ch * bps, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * bps, true); v.setUint16(32, ch * bps, true); v.setUint16(34, bits, true);
  w(36, "data"); v.setUint32(40, n * ch * bps, true);
  let o = 44;
  for (const c of chunks) {
    for (let i = 0; i < c[0].length; i++) {
      for (let k = 0; k < ch; k++) {
        const x = Math.max(-1, Math.min(1, c[Math.min(k, c.length - 1)][i]));
        if (bits === 16) { v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2; }
        else { const y = Math.round(x < 0 ? x * 0x800000 : x * 0x7fffff); v.setUint8(o, y & 255); v.setUint8(o + 1, (y >> 8) & 255); v.setUint8(o + 2, (y >> 16) & 255); o += 3; }
      }
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

export function Recorder({ onOpen, onSendToMix }: { onOpen: (assetId: string) => void; onSendToMix: (assetId: string) => void }) {
  const { notify } = useApp();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [dev, setDev] = useState("");
  const [sr, setSr] = useState(48000);
  const [bits, setBits] = useState<16 | 24>(24);
  const [ch, setCh] = useState<1 | 2>(1);
  const [gain, setGain] = useState(0);
  const [monitor, setMonitor] = useState(false);
  const [state, setState] = useState<"idle" | "rec" | "paused">("idle");
  const [level, setLevel] = useState(-90);
  const [peakHold, setPeakHold] = useState(-90);
  const [time, setTime] = useState(0);
  const [name, setName] = useState("");
  const [saved, setSaved] = useState<{ path: string; asset_id: string; duration: number } | null>(null);
  const r = useRef<{ ctx: AudioContext; stream: MediaStream; g: GainNode; mon: GainNode; proc: ScriptProcessorNode; chunks: Float32Array[][] } | null>(null);
  const st = useRef(state);
  st.current = state;

  const listDevices = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach((t) => t.stop());
      const d = (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === "audioinput");
      setDevices(d); if (!dev && d[0]) setDev(d[0].deviceId);
    } catch (e) { notify(`Microphone not available: ${errText(e)} — allow the microphone in Windows Settings ▸ Privacy ▸ Microphone.`, "error"); }
  };
  useEffect(() => { listDevices(); return () => close(); }, []);
  useEffect(() => { if (r.current) r.current.g.gain.value = 10 ** (gain / 20); }, [gain]);
  useEffect(() => { if (r.current) r.current.mon.gain.value = monitor ? 1 : 0; }, [monitor]);

  const close = () => {
    const x = r.current; if (!x) return;
    x.proc.disconnect(); x.stream.getTracks().forEach((t) => t.stop()); x.ctx.close(); r.current = null;
  };
  const start = async () => {
    setSaved(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: dev ? { exact: dev } : undefined, channelCount: ch, sampleRate: sr,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const ctx = new AudioContext({ sampleRate: sr });
      const src = ctx.createMediaStreamSource(stream);
      const g = ctx.createGain(); g.gain.value = 10 ** (gain / 20);
      const mon = ctx.createGain(); mon.gain.value = monitor ? 1 : 0;
      const proc = ctx.createScriptProcessor(4096, 2, 2);
      const chunks: Float32Array[][] = [];
      proc.onaudioprocess = (e) => {
        const ins = Array.from({ length: Math.min(ch, e.inputBuffer.numberOfChannels) }, (_, k) => new Float32Array(e.inputBuffer.getChannelData(k)));
        let pk = 0; for (const c of ins) for (let i = 0; i < c.length; i++) pk = Math.max(pk, Math.abs(c[i]));
        const db = 20 * Math.log10(pk + 1e-9);
        setLevel(db); setPeakHold((p) => Math.max(db, p - 0.5));
        if (st.current === "rec") { chunks.push(ins); setTime((t) => t + ins[0].length / ctx.sampleRate); }
      };
      src.connect(g); g.connect(proc); proc.connect(ctx.destination); g.connect(mon); mon.connect(ctx.destination);
      r.current = { ctx, stream, g, mon, proc, chunks };
      setTime(0); setState("rec");
    } catch (e) { notify(errText(e), "error"); }
  };
  const stop = async () => {
    const x = r.current; if (!x) return;
    setState("idle");
    const rate = x.ctx.sampleRate;
    const chunks = x.chunks;
    close();
    if (!chunks.length) return;
    try {
      const s = await Audio.record(wav(chunks, rate, ch, bits), name.trim() || undefined);
      setSaved(s); notify(`Recording saved (${tcs(s.duration)})`, "success");
    } catch (e) { notify(errText(e), "error"); }
  };

  const sel = "bg-chip border border-line rounded-lg px-2 h-9 outline-none text-sm w-full";
  const pct = (d: number) => `${Math.max(0, Math.min(100, ((d + 60) / 60) * 100))}%`;
  const busy = state !== "idle";
  return (
    <Panel title="Record">
      <div className="grid gap-3 md:grid-cols-3 text-xs">
        <label className="space-y-0.5 md:col-span-3"><span className="text-muted">Input device</span>
          <select className={sel} value={dev} disabled={busy} onChange={(e) => setDev(e.target.value)}>
            {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || "Microphone"}</option>)}
            {devices.length === 0 && <option>No microphone found</option>}</select></label>
        <label className="space-y-0.5"><span className="text-muted">Sample rate</span>
          <select className={sel} value={sr} disabled={busy} onChange={(e) => setSr(+e.target.value)}>{[44100, 48000, 96000].map((x) => <option key={x} value={x}>{x / 1000} kHz</option>)}</select></label>
        <label className="space-y-0.5"><span className="text-muted">Bit depth</span>
          <select className={sel} value={bits} disabled={busy} onChange={(e) => setBits(+e.target.value as 16 | 24)}><option value={16}>16-bit</option><option value={24}>24-bit</option></select></label>
        <label className="space-y-0.5"><span className="text-muted">Channels</span>
          <select className={sel} value={ch} disabled={busy} onChange={(e) => setCh(+e.target.value as 1 | 2)}><option value={1}>Mono (voice)</option><option value={2}>Stereo</option></select></label>
        <label className="space-y-0.5 md:col-span-2"><span className="text-muted">Input gain: {gain > 0 ? "+" : ""}{gain} dB</span>
          <input type="range" min={-24} max={24} step={1} value={gain} onChange={(e) => setGain(+e.target.value)} className="w-full accent-violet-500" /></label>
        <label className="flex items-center gap-2 mt-4"><input type="checkbox" className="accent-violet-500" checked={monitor} onChange={(e) => setMonitor(e.target.checked)} /> Monitoring (use headphones)</label>
        <label className="space-y-0.5 md:col-span-3"><span className="text-muted">Name (optional)</span>
          <input type="text" className={sel} value={name} onChange={(e) => setName(e.target.value)} placeholder="Recording + date" /></label>
      </div>
      <div className="mt-4">
        <div className="h-3 rounded-full bg-black/40 overflow-hidden relative">
          <div className={`h-full ${level > -3 ? "bg-rose-500" : level > -12 ? "bg-amber-400" : "bg-emerald-400"}`} style={{ width: busy ? pct(level) : "0%" }} />
          <div className="absolute top-0 bottom-0 w-0.5 bg-white" style={{ left: busy ? pct(peakHold) : "0%" }} />
        </div>
        <div className="flex justify-between text-[10px] text-faint mt-0.5"><span>−60</span><span>−12</span><span>−3</span><span>0 dB</span></div>
        <p className="text-[11px] text-faint">Aim for speech peaks around −12 to −6 dB; red means too loud (it will clip).</p>
      </div>
      <div className="flex items-center gap-2 mt-3">
        {state === "idle" && <PrimaryButton onClick={start} disabled={!devices.length}><Circle size={14} className="fill-rose-500 text-rose-500" /> Record</PrimaryButton>}
        {state === "rec" && <button className={btn} onClick={() => setState("paused")}><Pause size={14} /> Pause</button>}
        {state === "paused" && <button className={btn} onClick={() => setState("rec")}><Play size={14} /> Resume</button>}
        {busy && <button className={btn} onClick={stop}><Square size={14} /> Stop & save</button>}
        <span className="tabular-nums text-sm">{tcs(time)}</span>
        {state === "rec" && <span className="text-xs text-rose-400 animate-pulse">● recording</span>}
        {state === "paused" && <span className="text-xs text-amber-300">paused</span>}
      </div>
      {saved && (
        <div className="rounded-xl bg-chip px-3 py-2 text-sm mt-3 space-y-1.5">
          <div className="break-all text-xs text-muted">{saved.path}</div>
          <div className="flex flex-wrap gap-1.5">
            <button className={btn} onClick={() => onOpen(saved.asset_id)}><Sparkles size={14} /> Clean & enhance</button>
            <button className={btn} onClick={() => onSendToMix(saved.asset_id)}><Layers size={14} /> Send to Multitrack</button>
            {window.sx && <button className={btn} onClick={() => window.sx!.showInFolder(saved.path)}>Show</button>}
          </div>
        </div>
      )}
    </Panel>
  );
}
