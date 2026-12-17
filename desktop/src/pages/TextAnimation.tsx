import { GoToCaptionStudio } from "../components/GoToCaptionStudio";
import { Captions, Pause, Play, Type } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, renderCue, type CaptionAnimation, type CaptionStyle, type CuePos } from "../services/engine";
import { useApp } from "../stores/app";
import { ANIMS } from "./captions/CaptionEditor";

const W = 960, H = 540, FPS = 15;

/** Try the caption animations on your own Bangla / English words. Every frame is drawn by SX Engine,
 *  exactly as the export draws it. */
export function TextAnimation() {
  const { go } = useApp();
  const { data: fontData } = useEngineData(Engine.fonts);
  const fonts = fontData?.fonts ?? [];
  const bangla = fonts.filter((f) => f.bengali_shaping && f.bengali_coverage >= 0.9);
  const [text, setText] = useState("আজকে আমরা নতুন মাইক্রোফোন দেখবো");
  const [anim, setAnim] = useState<CaptionAnimation>("pop");
  const [fontId, setFontId] = useState<string | null>(null);
  const [color, setColor] = useState("#FFFFFF");
  const [hi, setHi] = useState("#FFD400");
  const [size, setSize] = useState(80);
  const [frames, setFrames] = useState<{ url: string; pos: CuePos }[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);   // plays only when the Play button is pressed
  const playingRef = useRef(false);
  playingRef.current = playing;
  const [i, setI] = useState(0);
  const urls = useRef<string[]>([]);

  useEffect(() => { if (!fontId && bangla.length) setFontId(bangla.find((f) => f.source === "user")?.id ?? bangla[0].id); }, [bangla, fontId]);

  const style: Partial<CaptionStyle> = useMemo(() => ({ font_id: fontId, size, color, highlight_color: hi, animation: anim, stroke_width: 6,
    stroke_color: "#000000", shadow_opacity: 0.6, position_y: 0.5, max_width: 0.85 }), [fontId, size, color, hi, anim]);
  const words = text.split(/\s+/).filter(Boolean);
  const dur = Math.min(8, 0.5 + words.length * 0.45 + 0.5);

  // render every frame of one pass of the animation (debounced), then loop it
  useEffect(() => {
    if (!fontId || !words.length) return;
    let stop = false;
    const t = setTimeout(async () => {
      setProgress(0);
      const n = Math.ceil(dur * FPS);
      const out: { url: string; pos: CuePos }[] = [];
      const step = (dur - 1) / words.length;
      const ws = words.map((w, k) => ({ word: w, start: 0.5 + k * step, end: 0.5 + (k + 1) * step }));
      let last = "";
      for (let f = 0; f < n && !stop; f++) {
        const tt = f / FPS;
        // identical states (e.g. the same highlighted word) are rendered once
        const key = anim === "pop" || anim === "fade" || ["typewriter", "slide_up", "blur_in"].includes(anim) ? `${f}` : `${ws.filter((w) => w.start <= tt).length}`;
        if (key === last && out.length && f > 6 && f < n - 4) { out.push(out[out.length - 1]); continue; }
        last = key;
        try { out.push(await renderCue(text, style, W, H, { start: 0, end: dur, words: ws, t: tt })); } catch { break; }
        setProgress((f + 1) / n);
      }
      if (stop) return;
      urls.current.forEach((u) => URL.revokeObjectURL(u));
      urls.current = [...new Set(out.map((o) => o.url))];
      // stopped: show the finished line (the last frame), so the text can be seen without playing
      setFrames(out); setI(playingRef.current ? 0 : out.length - 1); setProgress(null);
    }, 300);
    return () => { stop = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, JSON.stringify(style)]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  useEffect(() => {
    if (!playing || !frames.length) return;
    const id = setInterval(() => setI((x) => (x + 1) % (frames.length + 8)), 1000 / FPS); // short gap between loops
    return () => clearInterval(id);
  }, [playing, frames.length]);

  const fr = frames[playing ? i : Math.min(i, frames.length - 1)];   // paused in the gap between loops: keep the line on screen
  const sel = "bg-chip border border-line rounded-xl px-3 h-9 outline-none";
  return (
    <div className="space-y-5">
      <Panel title={<span className="flex items-center gap-2"><Type size={18} className="text-violet-400" /> Text Animation</span>}>
        <div className="grid gap-5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] items-start">
          <div>
            {/* never taller than the screen allows: the page fits without scrolling */}
            <div className="relative rounded-xl overflow-hidden mx-auto" style={{ aspectRatio: `${W}/${H}`, width: `min(100%, calc((100vh - 300px) * ${W / H}))`, background: "linear-gradient(135deg,#1e1b4b,#3b0764 55%,#0f172a)" }}>
              {fr && <img src={fr.url} alt="" className="absolute" style={{ left: `${(fr.pos.x / W) * 100}%`, top: `${(fr.pos.y / H) * 100}%`, width: `${(fr.pos.w / W) * 100}%` }} />}
              {progress != null && <div className="absolute bottom-2 left-2 text-xs bg-black/60 rounded px-2 py-1">Drawing frames… {Math.round(progress * 100)}%</div>}
            </div>
            <div className="flex items-center gap-3 mt-3">
              <button className="w-9 h-9 rounded-full grad-accent grid place-items-center text-white" onClick={() => { if (!playing && i >= frames.length - 1) setI(0); setPlaying(!playing); }} title={playing ? "Pause" : "Play the animation"}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <span className="text-xs text-muted">Every frame is drawn by SX Engine's Bangla renderer — exactly what the exported video shows.</span>
            </div>
          </div>
          <div className="space-y-3 text-sm">
            <label className="block"><span className="text-muted">Your text</span>
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={200} className="mt-1 w-full bg-chip border border-line rounded-xl px-3 py-2 outline-none" /></label>
            <div className="grid grid-cols-2 gap-2">
              {ANIMS.map(([v, l]) => (
                <button key={v} onClick={() => setAnim(v)} className={`px-3 py-2 rounded-xl border text-left ${anim === v ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}>{l}</button>
              ))}
            </div>
            <label className="flex items-center gap-2"><span className="w-20 text-muted">Font</span>
              <select value={fontId ?? ""} onChange={(e) => setFontId(e.target.value)} className={`flex-1 min-w-0 ${sel}`}>
                {bangla.map((f) => <option key={f.id} value={f.id}>{f.family} {f.style}{f.source === "user" ? " (yours)" : ""}</option>)}
              </select></label>
            <label className="flex items-center gap-2"><span className="w-20 text-muted">Size</span>
              <input type="range" min={40} max={140} value={size} onChange={(e) => setSize(+e.target.value)} className="flex-1 accent-violet-500" /><span className="w-12 text-right">{size}px</span></label>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2"><span className="text-muted">Text</span><input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-9 h-8 bg-transparent" /></label>
              {anim !== "none" && anim !== "fade" && <label className="flex items-center gap-2"><span className="text-muted">Highlight</span><input type="color" value={hi} onChange={(e) => setHi(e.target.value)} className="w-9 h-8 bg-transparent" /></label>}
            </div>
            <div className="rounded-xl bg-chip p-3 text-xs text-muted space-y-2">
              <p>To use it on a video: open Caption Studio, pick your captions, and choose the same <b>Animation</b> under Caption style. The highlight follows Whisper's word timings; if you edit a line, timing is spread over the line.</p>
              <div className="flex flex-wrap gap-2">
                <PrimaryButton onClick={() => go("caption-studio")}><Captions size={15} /> Open Caption Studio</PrimaryButton>
                <GoToCaptionStudio as="layer" label="Put this text on my video" layer={{ kind: "text", name: text.slice(0, 40) || "Text", text, style: { font_id: fontId ?? undefined, size, color, stroke_width: 6, stroke_color: "#000000" } }} />
              </div>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
