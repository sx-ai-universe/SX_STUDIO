import { ChevronDown, ChevronUp, Plus, Power, RotateCcw, Save, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Audio, type AudioOut, type AudioPreset, type Fx, type FxDef } from "../../services/engine";
import { useApp } from "../../stores/app";

/* ---------- the effect registry, loaded once ---------- */
let REG: Promise<{ groups: Record<string, string>; effects: FxDef[] }> | null = null;
export function useFxRegistry() {
  const [r, setR] = useState<{ groups: Record<string, string>; effects: FxDef[]; byId: Record<string, FxDef> } | null>(null);
  useEffect(() => {
    REG ??= Audio.effects();
    REG.then((x) => setR({ ...x, byId: Object.fromEntries(x.effects.map((e) => [e.id, e])) })).catch(() => { REG = null; });
  }, []);
  return r;
}
export const newFx = (d: FxDef): Fx => ({ id: d.id, on: true, params: Object.fromEntries(Object.entries(d.params).map(([k, p]) => [k, p.default])) });

/* ---------- undo / redo for any value ---------- */
export function useHistory<T>(initial: T) {
  const [st, setSt] = useState({ past: [] as T[], now: initial, future: [] as T[] });
  const set = (v: T | ((o: T) => T), merge = false) => setSt((s) => {
    const n = typeof v === "function" ? (v as (o: T) => T)(s.now) : v;
    if (n === s.now) return s;
    return { past: merge ? s.past : [...s.past.slice(-99), s.now], now: n, future: [] };
  });
  const undo = () => setSt((s) => (s.past.length ? { past: s.past.slice(0, -1), now: s.past[s.past.length - 1], future: [s.now, ...s.future] } : s));
  const redo = () => setSt((s) => (s.future.length ? { past: [...s.past, s.now], now: s.future[0], future: s.future.slice(1) } : s));
  const reset = (v: T) => setSt({ past: [], now: v, future: [] });
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || t.closest("input[type=text],textarea")) return;
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  return { value: st.now, set, undo, redo, reset, canUndo: st.past.length > 0, canRedo: st.future.length > 0 };
}

/* ---------- one parameter ---------- */
export function Param({ name, p, v, set }: { name: string; p: FxDef["params"][string]; v: number | string; set: (v: number | string) => void }) {
  if (p.choices) {
    return (
      <label className="flex items-center gap-2 text-xs"><span className="w-28 shrink-0 text-muted">{p.label}</span>
        <select value={String(v)} onChange={(e) => set(e.target.value)} className="flex-1 bg-chip border border-line rounded-lg px-2 h-7 outline-none">
          {p.choices.map((c) => <option key={c}>{c}</option>)}
        </select></label>
    );
  }
  const n = Number(v);
  return (
    <label className="flex items-center gap-2 text-xs" title={name}>
      <span className="w-28 shrink-0 text-muted truncate">{p.label}</span>
      <input type="range" min={p.min} max={p.max} step={p.step ?? 0.01} value={n} onChange={(e) => set(+e.target.value)}
        onDoubleClick={() => set(p.default)} className="flex-1 min-w-0 accent-violet-500" />
      <input type="number" min={p.min} max={p.max} step={p.step ?? 0.01} value={n} onChange={(e) => set(Math.min(p.max!, Math.max(p.min!, +e.target.value)))}
        className="w-16 bg-chip border border-line rounded-md px-1 h-6 text-right tabular-nums outline-none" />
      <span className="w-7 text-faint">{p.unit ?? ""}</span>
    </label>
  );
}

/* ---------- the effect chain ---------- */
export function FxRack({ chain, setChain, groups, compact = false, trial = false, audition, auditioning }: {
  chain: Fx[]; setChain: (c: Fx[] | ((o: Fx[]) => Fx[]), merge?: boolean) => void; groups?: string[]; compact?: boolean;
  /** new effects start as a trial: Apply keeps them, Cancel takes them away */
  trial?: boolean;
  /** before / after of one effect: play the chain with this effect off (false) or on (true) */
  audition?: (i: number, on: boolean) => void; auditioning?: { i: number; on: boolean } | null;
}) {
  const reg = useFxRegistry();
  const [open, setOpen] = useState<number | null>(chain.length ? 0 : null);
  const [adding, setAdding] = useState(false);
  if (!reg) return <p className="text-xs text-muted">Loading effects…</p>;
  const upd = (i: number, f: (x: Fx) => Fx, merge = false) => setChain((c) => c.map((x, j) => (j === i ? f(x) : x)), merge);
  const move = (i: number, d: number) => setChain((c) => { const n = [...c]; const j = i + d; if (j < 0 || j >= n.length) return c; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const shown = reg.effects.filter((e) => !groups || groups.includes(e.group));
  return (
    <div className="space-y-1.5">
      {chain.length === 0 && <p className="text-xs text-faint">No effects yet. Add one below — they run top to bottom.</p>}
      {chain.map((fx, i) => {
        const d = reg.byId[fx.id];
        if (!d) return null;
        return (
          <div key={i} className={`rounded-xl border ${fx.on ? "border-line bg-chip" : "border-dashed border-line opacity-60"}`}>
            <div className="flex items-center gap-1.5 px-2 h-8 text-sm">
              <button title={fx.on ? "Turn off (bypass)" : "Turn on"} onClick={() => upd(i, (x) => ({ ...x, on: !x.on }))}
                className={fx.on ? "text-emerald-400" : "text-faint"}><Power size={14} /></button>
              <button className="flex-1 text-left truncate" onClick={() => setOpen(open === i ? null : i)} title={d.help}>{d.name}
                <span className="text-[10px] text-faint ml-1.5">{reg.groups[d.group]}</span></button>
              <button title="Up" onClick={() => move(i, -1)} className="text-muted"><ChevronUp size={14} /></button>
              <button title="Down" onClick={() => move(i, 1)} className="text-muted"><ChevronDown size={14} /></button>
              {audition && <>
                <button title="Before: this effect off" onClick={() => audition(i, false)} className={`text-[10px] px-1 rounded ${auditioning?.i === i && !auditioning.on ? "bg-white text-black" : "bg-black/30 text-muted"}`}>A</button>
                <button title="After: this effect on" onClick={() => audition(i, true)} className={`text-[10px] px-1 rounded ${auditioning?.i === i && auditioning.on ? "bg-violet-500 text-white" : "bg-black/30 text-muted"}`}>B</button></>}
              <button title="Reset to default" onClick={() => upd(i, () => ({ ...newFx(d), on: fx.on }))} className="text-muted"><RotateCcw size={13} /></button>
              <button title="Remove" onClick={() => setChain((c) => c.filter((_, j) => j !== i))} className="text-muted hover:text-rose-400"><X size={14} /></button>
            </div>
            {fx.trial && (
              <div className="flex items-center gap-2 px-2 pb-1.5 text-xs">
                <span className="text-amber-300 flex-1">Trying — listen with A / B</span>
                <button className="px-2 h-6 rounded bg-emerald-500/80 text-white" onClick={() => upd(i, (x) => ({ ...x, trial: false }))}>Apply</button>
                <button className="px-2 h-6 rounded bg-chip border border-line" onClick={() => setChain((c) => c.filter((_, j) => j !== i))}>Cancel</button>
              </div>
            )}
            {open === i && (
              <div className="px-2 pb-2 space-y-1">
                {!compact && <p className="text-[11px] text-faint pb-1">{d.help}</p>}
                {Object.entries(d.params).map(([k, p]) => (
                  <Param key={k} name={k} p={p} v={fx.params[k] ?? p.default} set={(v) => upd(i, (x) => ({ ...x, params: { ...x.params, [k]: v } }), true)} />
                ))}
              </div>
            )}
          </div>
        );
      })}
      {adding ? (
        <div className="rounded-xl border border-line p-2 max-h-72 overflow-auto">
          {Object.entries(reg.groups).filter(([g]) => shown.some((e) => e.group === g)).map(([g, label]) => (
            <div key={g} className="mb-1.5"><div className="text-[11px] uppercase tracking-wide text-faint mb-1">{label}</div>
              <div className="flex flex-wrap gap-1">{shown.filter((e) => e.group === g).map((e) => (
                <button key={e.id} title={e.help} onClick={() => { setChain((c) => [...c, { ...newFx(e), trial }]); setOpen(chain.length); setAdding(false); }}
                  className="px-2 h-7 rounded-lg bg-chip border border-line text-xs hover:border-violet-400">{e.name}</button>))}</div>
            </div>
          ))}
          <button onClick={() => setAdding(false)} className="text-xs underline text-muted">Close</button>
        </div>
      ) : (
        <button onClick={() => setAdding(true)} className="w-full h-8 rounded-xl border border-dashed border-line text-sm text-muted hover:text-white flex items-center justify-center gap-1"><Plus size={14} /> Add effect</button>
      )}
    </div>
  );
}

/* ---------- presets ---------- */
export function PresetBar({ chain, out, apply }: { chain: Fx[]; out: Partial<AudioOut>; apply: (p: AudioPreset, name: string) => void }) {
  const { notify } = useApp();
  const [p, setP] = useState<{ mastering: Record<string, AudioPreset>; user: Record<string, AudioPreset> } | null>(null);
  const load = () => Audio.presets().then(setP).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!p) return null;
  const btn = "px-2.5 h-7 rounded-lg bg-chip border border-line text-xs hover:border-violet-400";
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1">{Object.entries(p.mastering).map(([k, v]) => <button key={k} className={btn} onClick={() => apply(v, k)}>{k}</button>)}</div>
      <div className="flex flex-wrap gap-1 items-center">
        {Object.entries(p.user).map(([k, v]) => (
          <span key={k} className="flex items-center"><button className={btn} onClick={() => apply(v, k)}>{k}</button>
            <button title="Delete preset" className="text-faint hover:text-rose-400 px-0.5" onClick={async () => { await Audio.deletePreset(k); load(); }}><Trash2 size={11} /></button></span>
        ))}
        <button className={`${btn} flex items-center gap-1`} onClick={async () => {
          const name = prompt("Name for this preset");
          if (!name) return;
          try { await Audio.savePreset(name, { chain, out }); load(); notify("Preset saved", "success"); } catch (e) { notify(String(e), "error"); }
        }}><Save size={12} /> Save as preset</button>
      </div>
    </div>
  );
}

/* ---------- export settings ---------- */
export const OUT_DEFAULT: AudioOut = { format: "wav", bit_depth: 24, bitrate: 192, lufs: null, true_peak: -1, normalize: false };
export function ExportBox({ out, setOut, video = false }: { out: AudioOut; setOut: (o: AudioOut) => void; video?: boolean }) {
  const s = (k: keyof AudioOut, v: unknown) => setOut({ ...out, [k]: v });
  const sel = "bg-chip border border-line rounded-lg px-2 h-8 outline-none text-sm";
  const lossy = ["mp3", "aac", "m4a"].includes(out.format);
  return (
    <div className="grid grid-cols-2 gap-2 text-xs">
      <label className="space-y-0.5"><span className="text-muted">Format</span>
        <select className={`${sel} w-full`} value={out.format} onChange={(e) => s("format", e.target.value)}>
          <option value="wav">WAV (lossless)</option><option value="flac">FLAC (lossless, smaller)</option>
          <option value="mp3">MP3</option><option value="aac">AAC</option><option value="m4a">M4A</option></select></label>
      <label className="space-y-0.5"><span className="text-muted">Sample rate</span>
        <select className={`${sel} w-full`} value={out.sample_rate ?? ""} onChange={(e) => s("sample_rate", e.target.value ? +e.target.value : null)}>
          <option value="">Same as source</option>{[22050, 32000, 44100, 48000, 96000].map((r) => <option key={r} value={r}>{r / 1000} kHz</option>)}</select></label>
      {lossy ? (
        <label className="space-y-0.5"><span className="text-muted">Bitrate</span>
          <select className={`${sel} w-full`} value={out.bitrate ?? 192} onChange={(e) => s("bitrate", +e.target.value)}>
            {[96, 128, 160, 192, 256, 320].map((r) => <option key={r} value={r}>{r} kbps</option>)}</select></label>
      ) : (
        <label className="space-y-0.5"><span className="text-muted">Bit depth</span>
          <select className={`${sel} w-full`} value={out.bit_depth ?? 24} onChange={(e) => s("bit_depth", +e.target.value)}>
            <option value={16}>16-bit</option><option value={24}>24-bit</option>{out.format === "wav" && <option value={32}>32-bit float</option>}</select></label>
      )}
      <label className="space-y-0.5"><span className="text-muted">Channels</span>
        <select className={`${sel} w-full`} value={out.channels ?? ""} onChange={(e) => s("channels", e.target.value ? +e.target.value : null)}>
          <option value="">Same as source</option><option value={1}>Mono</option><option value={2}>Stereo</option></select></label>
      <label className="space-y-0.5"><span className="text-muted">Loudness</span>
        <select className={`${sel} w-full`} value={out.lufs == null ? "" : out.lufs} onChange={(e) => setOut({ ...out, lufs: e.target.value === "" ? null : +e.target.value, normalize: false })}>
          <option value="">Keep</option><option value={-14}>−14 LUFS (YouTube, social)</option><option value={-16}>−16 LUFS (podcast)</option>
          <option value={-19}>−19 LUFS (mono podcast)</option><option value={-23}>−23 LUFS (broadcast)</option><option value={-24}>−24 LUFS (cinema / US TV)</option></select></label>
      <label className="space-y-0.5"><span className="text-muted">True peak ceiling</span>
        <select className={`${sel} w-full`} value={out.true_peak ?? -1} onChange={(e) => s("true_peak", +e.target.value)}>
          {[-0.1, -1, -1.5, -2, -3].map((r) => <option key={r} value={r}>{r} dBTP</option>)}</select></label>
      <label className="col-span-2 flex items-center gap-2"><input type="checkbox" className="accent-violet-500" checked={!!out.normalize} disabled={out.lufs != null}
        onChange={(e) => s("normalize", e.target.checked)} /> Peak-normalize (when loudness is "Keep")</label>
      {video && <label className="col-span-2 flex items-center gap-2"><input type="checkbox" className="accent-violet-500" checked={!!out.keep_video}
        onChange={(e) => setOut({ ...out, keep_video: e.target.checked, format: e.target.checked ? "aac" : out.format })} /> Keep the picture (new video file, picture copied untouched)</label>}
      <div className="col-span-2 space-y-0.5"><span className="text-muted">Export location</span>
        <div className="flex gap-1"><span className="flex-1 truncate bg-chip border border-line rounded-lg px-2 h-8 leading-8" title={out.folder ?? ""}>{out.folder || "Default (Videos\\SX Studio)"}</span>
          <button type="button" className="px-2 h-8 rounded-lg bg-chip border border-line" onClick={async () => { const f = window.sx ? await window.sx.pickFolder() : null; if (f) setOut({ ...out, folder: f }); }}>Choose…</button>
          {out.folder && <button type="button" className="px-2 h-8 rounded-lg bg-chip border border-line" onClick={() => setOut({ ...out, folder: null })}>Default</button>}</div></div>
      <label className="col-span-2 space-y-0.5"><span className="text-muted">File name (optional)</span>
        <input type="text" value={out.name ?? ""} onChange={(e) => s("name", e.target.value)} placeholder="automatic" className={`${sel} w-full`} /></label>
    </div>
  );
}

/* ---------- waveform drawing ---------- */
export function Wave({ peaks, height = 64, color = "#a78bfa", from = 0, to = 1, className = "" }: { peaks: number[]; height?: number; color?: string; from?: number; to?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const top = useMemo(() => Math.max(0.02, ...peaks), [peaks]);   // drawn relative to the file's loudest point
  const part = useMemo(() => peaks.slice(Math.floor(from * peaks.length), Math.max(Math.floor(from * peaks.length) + 1, Math.ceil(to * peaks.length))), [peaks, from, to]);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const draw = () => {
      const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
      c.width = w * dpr; c.height = h * dpr;
      const g = c.getContext("2d")!;
      g.scale(dpr, dpr); g.clearRect(0, 0, w, h); g.fillStyle = color;
      const n = part.length;
      for (let x = 0; x < w; x++) {
        const a = Math.floor((x / w) * n), b = Math.max(a + 1, Math.floor(((x + 1) / w) * n));
        let m = 0; for (let i = a; i < b && i < n; i++) m = Math.max(m, part[i]);
        const y = Math.max(0.5, (m / top) * h * 0.47);
        g.fillRect(x, h / 2 - y, 1, y * 2);
      }
    };
    draw();
    const ro = new ResizeObserver(draw); ro.observe(c);
    return () => ro.disconnect();
  }, [part, color, top]);
  return <canvas ref={ref} className={`w-full block ${className}`} style={{ height }} />;
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const tcs = (t: number) => { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, "0")}`; };
export const btn = "px-2.5 h-8 rounded-lg bg-chip border border-line text-sm hover:border-violet-400 disabled:opacity-40 flex items-center gap-1.5";
