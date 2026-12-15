import { Clapperboard, Download, FolderOpen, Pause, PenTool, Play, Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, motionFrame, type Graphic, type MotionKind } from "../services/engine";
import { useApp } from "../stores/app";
import { JobBar } from "./AIModels";
import { fmtDur } from "./Assets";

const PW = 960, PH = 540, FPS = 12;
const SIZES: [string, number, number][] = [["1920 × 1080 (Full HD)", 1920, 1080], ["3840 × 2160 (4K)", 3840, 2160], ["1080 × 1920 (vertical / Reels)", 1080, 1920]];
export const PENDING_TEMPLATE = "sx-pending-template";

/** A template picked in Templates, for `category`. It is cleared a few seconds after use, not at once: page
 *  transitions can mount the page twice and the second mount must still see it. */
export function readPendingTemplate<T>(category: "captions" | "motion"): { name: string; data: T } | null {
  try {
    const t = JSON.parse(localStorage.getItem(PENDING_TEMPLATE) ?? "null");
    if (t?.category !== category) return null;
    window.setTimeout(() => { if (localStorage.getItem(PENDING_TEMPLATE) === JSON.stringify(t)) localStorage.removeItem(PENDING_TEMPLATE); }, 4000);
    return t;
  } catch { return null; }
}

export function MotionGraphics() {
  const { notify } = useApp();
  const { data: kinds } = useEngineData(Engine.motionKinds, []);
  const { data: fontData } = useEngineData(Engine.fonts, []);
  const { data: assets } = useEngineData(() => Engine.assets(), []);
  const videos = (assets ?? []).filter((a) => a.kind === "video" && a.status === "ok");
  const bangla = (fontData?.fonts ?? []).filter((f) => f.bengali_shaping && f.bengali_coverage >= 0.9);
  const [g, setG] = useState<Graphic | null>(null);
  const [frames, setFrames] = useState<string[]>([]);
  const [missing, setMissing] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [playing, setPlaying] = useState(true);
  const [i, setI] = useState(0);
  const [fmt, setFmt] = useState<"prores" | "webm">("prores");
  const [size, setSize] = useState(0);
  const [assetId, setAssetId] = useState<string>("");
  const [at, setAt] = useState(2);
  const [tplName, setTplName] = useState("");
  const [output, setOutput] = useState<string | null>(null);
  const urls = useRef<string[]>([]);

  // a template chosen in Templates (read once, without side effects, so a double-run effect can't lose it)
  const [pending] = useState(() => readPendingTemplate<Partial<Graphic>>("motion"));
  useEffect(() => {
    if (!kinds || g) return;
    if (pending) { setG({ ...kinds.default, ...pending.data }); notify(`Template “${pending.name}” loaded — change the text to yours`, "info"); }
    else setG(kinds.default);
  }, [kinds, g, pending, notify]);
  useEffect(() => { if (g && !g.font_id && bangla.length) setG({ ...g, font_id: bangla.find((f) => f.source === "user")?.id ?? bangla[0].id }); }, [g, bangla]);
  useEffect(() => { if (!assetId && videos.length) setAssetId(videos[0].id); }, [videos, assetId]);

  const set = <K extends keyof Graphic>(k: K, v: Graphic[K]) => setG((o) => (o ? { ...o, [k]: v } : o));
  const key = JSON.stringify(g);
  useEffect(() => {
    if (!g || !g.title.trim()) return;
    let stop = false;
    const t = setTimeout(async () => {
      const n = Math.round(g.duration * FPS);
      const out: string[] = [];
      setProgress(0);
      for (let f = 0; f < n && !stop; f++) {
        try { const r = await motionFrame(g, f / FPS, PW, PH); out.push(r.url); if (f === Math.floor(n / 2)) setMissing(r.missing); }
        catch (e) { if (!stop) notify(e instanceof Error ? e.message : String(e), "error"); break; }
        setProgress((f + 1) / n);
      }
      if (stop) { out.forEach((u) => URL.revokeObjectURL(u)); return; }
      urls.current.forEach((u) => URL.revokeObjectURL(u));
      urls.current = out; setFrames(out); setI(0); setProgress(null);
    }, 350);
    return () => { stop = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  useEffect(() => {
    if (!playing || !frames.length) return;
    const id = setInterval(() => setI((x) => (x + 1) % (frames.length + 6)), 1000 / FPS);
    return () => clearInterval(id);
  }, [playing, frames.length]);

  const [job, setJob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string }; setOutput(r.output); notify("Motion graphic ready", "success"); }
    else if (j.status === "failed") notify(`Failed: ${j.error}`, "error");
  });
  if (!g || !kinds) return <Panel title="Motion Graphics"><p className="text-sm text-muted">Loading…</p></Panel>;

  const sel = "bg-chip border border-line rounded-xl px-3 h-9 outline-none";
  const color = (label: string, k: "accent" | "text_color" | "box_color") => (
    <label className="flex items-center gap-2"><span className="text-muted">{label}</span><input type="color" value={g[k]} onChange={(e) => set(k, e.target.value)} className="w-9 h-8 bg-transparent" /></label>
  );
  return (
    <div className="space-y-5">
      <Panel title={<span className="flex items-center gap-2"><PenTool size={18} className="text-violet-400" /> Motion Graphics</span>}>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div>
            <div className="relative w-full rounded-xl overflow-hidden" style={{ aspectRatio: `${PW}/${PH}`, background: "linear-gradient(135deg,#334155,#1e293b 60%,#0f172a)" }}>
              {frames[i] && <img src={frames[i]} alt="" className="absolute inset-0 w-full h-full" />}
              {progress != null && <div className="absolute bottom-2 left-2 text-xs bg-black/60 rounded px-2 py-1">Drawing frames… {Math.round(progress * 100)}%</div>}
            </div>
            <div className="flex items-center gap-3 mt-3">
              <button className="w-9 h-9 rounded-full grad-accent grid place-items-center text-white" onClick={() => setPlaying(!playing)}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <span className="text-xs text-muted">Transparent background — the grey here is only for the preview.</span>
            </div>
            {missing > 0 && <p className="text-xs text-amber-300 mt-2">{missing} character(s) can't be drawn with this font (emoji or symbols) and would show as empty boxes. Remove them or pick another font.</p>}
          </div>
          <div className="space-y-3 text-sm">
            <div className="flex gap-2">
              {(Object.entries(kinds.kinds) as [MotionKind, string][]).map(([k, l]) => (
                <button key={k} onClick={() => set("kind", k)} className={`flex-1 px-3 h-9 rounded-xl border ${g.kind === k ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}>{l}</button>
              ))}
            </div>
            <label className="block"><span className="text-muted">{g.kind === "callout" ? "Text" : "Title"}</span>
              <input value={g.title} onChange={(e) => set("title", e.target.value)} maxLength={120} className={`mt-1 w-full ${sel}`} /></label>
            {g.kind !== "callout" && <label className="block"><span className="text-muted">Second line</span>
              <input value={g.subtitle} onChange={(e) => set("subtitle", e.target.value)} maxLength={160} className={`mt-1 w-full ${sel}`} /></label>}
            <label className="flex items-center gap-2"><span className="w-20 text-muted">Font</span>
              <select value={g.font_id ?? ""} onChange={(e) => set("font_id", e.target.value)} className={`flex-1 min-w-0 ${sel}`}>
                {bangla.map((f) => <option key={f.id} value={f.id}>{f.family} {f.style}{f.source === "user" ? " (yours)" : ""}</option>)}
              </select></label>
            <div className="flex flex-wrap gap-4">{color("Accent", "accent")}{color("Text", "text_color")}{g.kind === "lower_third" && color("Box", "box_color")}</div>
            {g.kind === "lower_third" && <label className="flex items-center gap-2"><span className="w-20 text-muted">Position</span>
              <select value={g.position} onChange={(e) => set("position", e.target.value as Graphic["position"])} className={sel}>
                <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></label>}
            <label className="flex items-center gap-2"><span className="w-20 text-muted">Size</span>
              <input type="range" min={0.5} max={2} step={0.05} value={g.size} onChange={(e) => set("size", +e.target.value)} className="flex-1 accent-violet-500" /><span className="w-12 text-right">{Math.round(g.size * 100)}%</span></label>
            <label className="flex items-center gap-2"><span className="w-20 text-muted">On screen</span>
              <input type="range" min={1.5} max={10} step={0.5} value={g.duration} onChange={(e) => set("duration", +e.target.value)} className="flex-1 accent-violet-500" /><span className="w-12 text-right">{g.duration}s</span></label>
            <div className="flex gap-2">
              <input value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="Template name" className={`flex-1 ${sel}`} />
              <GhostButton disabled={!tplName.trim()} onClick={async () => {
                try { await Engine.saveTemplate(tplName, "motion", g); notify("Saved to Templates", "success"); setTplName(""); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
              }}><Save size={14} /> Save as template</GhostButton>
            </div>
          </div>
        </div>
      </Panel>

      <div className="grid gap-5 xl:grid-cols-2">
        <Panel title="Export with transparent background">
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-2">
              <select value={fmt} onChange={(e) => setFmt(e.target.value as "prores" | "webm")} className={sel}>
                <option value="prores">ProRes 4444 .mov (Premiere Pro, After Effects, DaVinci)</option>
                <option value="webm">WebM VP9 with alpha (smaller file)</option>
              </select>
              <select value={size} onChange={(e) => setSize(+e.target.value)} className={sel}>{SIZES.map(([l], k) => <option key={l} value={k}>{l}</option>)}</select>
            </div>
            <PrimaryButton disabled={isActive(job)} onClick={async () => { try { setOutput(null); setJob(await Engine.exportMotion(g, fmt, SIZES[size][1], SIZES[size][2], 30)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }}>
              <Download size={15} /> Export clip</PrimaryButton>
            <p className="text-xs text-faint">Put the clip on a track above your video in your editor; everything outside the graphic is see-through.</p>
          </div>
        </Panel>
        <Panel title="Place on a video">
          {videos.length === 0 ? <p className="text-sm text-muted">Import a video in Assets to place the graphic on it.</p> : (
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap gap-2">
                <select value={assetId} onChange={(e) => setAssetId(e.target.value)} className={`flex-1 min-w-0 ${sel}`}>{videos.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}</option>)}</select>
                <label className="flex items-center gap-2"><span className="text-muted">Start at</span>
                  <input type="number" min={0} step={0.5} value={at} onChange={(e) => setAt(Math.max(0, +e.target.value))} className={`w-20 ${sel}`} /> s</label>
              </div>
              <PrimaryButton disabled={isActive(job) || !assetId} onClick={async () => { try { setOutput(null); setJob(await Engine.burnMotion(g, assetId, at)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } }}>
                <Clapperboard size={15} /> Make new video with this graphic</PrimaryButton>
              <p className="text-xs text-faint">A new video is saved in Videos\SX Studio; your original is not changed.</p>
            </div>
          )}
        </Panel>
      </div>
      {(job && isActive(job)) || output ? (
        <Panel title="Result">
          {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
          {output && <div className="rounded-xl bg-chip px-3 py-2 text-sm flex items-center gap-3"><span className="flex-1 break-all text-xs">{output}</span>
            {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(output)}><FolderOpen size={15} /> Show</GhostButton>}</div>}
        </Panel>
      ) : null}
    </div>
  );
}
