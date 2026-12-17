import { Check, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { FontSampleImage } from "../../components/FontSampleImage";
import { loadFontFace, tooBigForWindow, type CaptionAnimation, type CaptionStyle, type FontInfo } from "../../services/engine";

/* ---------------- looks ---------------- */
/** Every look sets the whole appearance (not just a few fields), so switching looks never leaves leftovers. */
const BASE: Partial<CaptionStyle> = {
  color: "#FFFFFF", stroke_width: 4, stroke_color: "#000000", shadow_opacity: 0.6, shadow_color: "#000000", shadow_blur: 8,
  shadow_dx: 0, shadow_dy: 4, background_color: null, background_opacity: 0.6, background_radius: 14, background_padding: 18,
  letter_spacing: 0, line_spacing: 1.25, animation: "none", highlight_color: "#FFD400",
};
export const LOOKS: { name: string; note: string; style: Partial<CaptionStyle> }[] = [
  { name: "Classic", note: "White, black outline", style: { size: 64 } },
  { name: "Yellow bold", note: "Big yellow, thick outline", style: { color: "#FFD400", stroke_width: 6, size: 72, shadow_opacity: 0.5 } },
  { name: "Box", note: "White on a dark box", style: { stroke_width: 0, shadow_opacity: 0, background_color: "#000000", background_opacity: 0.65, size: 60 } },
  { name: "Karaoke reel", note: "Pops, spoken word yellow", style: { stroke_width: 8, size: 88, position_y: 0.72, max_width: 0.85, animation: "pop" } },
  { name: "Word by word", note: "Words appear as spoken", style: { stroke_width: 6, size: 76, animation: "reveal", highlight_color: "#22D3EE" } },
  { name: "Highlight", note: "Spoken word lights up", style: { stroke_width: 5, size: 70, animation: "karaoke", highlight_color: "#A3E635" } },
  { name: "Reel purple", note: "Purple outline, higher up", style: { stroke_width: 8, stroke_color: "#7C3AED", shadow_opacity: 0.7, size: 90, position_y: 0.7, max_width: 0.85 } },
  { name: "Neon glow", note: "Soft cyan glow", style: { color: "#E0FBFF", stroke_width: 0, shadow_color: "#22D3EE", shadow_opacity: 1, shadow_blur: 22, shadow_dy: 0, size: 70 } },
  { name: "Pink glow", note: "Magenta glow", style: { color: "#FFF0FB", stroke_width: 0, shadow_color: "#E879F9", shadow_opacity: 1, shadow_blur: 22, shadow_dy: 0, size: 70 } },
  { name: "Cinematic", note: "Warm, no outline, soft shadow", style: { color: "#F5F1E8", stroke_width: 0, shadow_opacity: 0.85, shadow_blur: 10, size: 56, letter_spacing: 1 } },
  { name: "Documentary", note: "Clean box, lower third", style: { stroke_width: 0, shadow_opacity: 0, background_color: "#0B0B0F", background_opacity: 0.55, background_radius: 6, size: 54, position_y: 0.88 } },
  { name: "News red", note: "White on a red bar", style: { stroke_width: 0, shadow_opacity: 0, background_color: "#DC2626", background_opacity: 0.95, background_radius: 4, size: 58 } },
  { name: "Yellow box", note: "Black text on yellow", style: { color: "#111111", stroke_width: 0, shadow_opacity: 0, background_color: "#FFD400", background_opacity: 1, background_radius: 10, size: 62 } },
  { name: "Minimal", note: "Small, thin outline", style: { stroke_width: 2, shadow_opacity: 0.4, size: 48 } },
  { name: "Orange pop", note: "Pop-in, orange spoken word", style: { stroke_width: 7, size: 84, animation: "pop", highlight_color: "#FB923C", position_y: 0.75 } },
  { name: "Soft fade", note: "Fades in and out", style: { stroke_width: 3, shadow_opacity: 0.7, shadow_blur: 12, size: 62, animation: "fade" } },
];
export const lookStyle = (l: { style: Partial<CaptionStyle> }) => ({ ...BASE, ...l.style });

/* ---------------- colours ---------------- */
type ColorKey = "color" | "highlight_color" | "stroke_color" | "shadow_color" | "background_color";
const COMBOS: { name: string; c: Partial<CaptionStyle> }[] = [
  { name: "Yellow & white", c: { color: "#FFFFFF", highlight_color: "#FFD400", stroke_color: "#000000", shadow_color: "#000000" } },
  { name: "Cyan & white", c: { color: "#FFFFFF", highlight_color: "#22D3EE", stroke_color: "#001018", shadow_color: "#001018" } },
  { name: "Orange & white", c: { color: "#FFFFFF", highlight_color: "#FB923C", stroke_color: "#1A0A00", shadow_color: "#000000" } },
  { name: "Purple & white", c: { color: "#FFFFFF", highlight_color: "#A855F7", stroke_color: "#12002A", shadow_color: "#12002A" } },
  { name: "Red & white", c: { color: "#FFFFFF", highlight_color: "#EF4444", stroke_color: "#000000", shadow_color: "#000000" } },
  { name: "Lime & white", c: { color: "#FFFFFF", highlight_color: "#A3E635", stroke_color: "#0A1400", shadow_color: "#000000" } },
  { name: "Pink & white", c: { color: "#FFFFFF", highlight_color: "#F472B6", stroke_color: "#1F0012", shadow_color: "#000000" } },
  { name: "Gold & cream", c: { color: "#FFF7E0", highlight_color: "#F5B700", stroke_color: "#2A1A00", shadow_color: "#000000" } },
  { name: "Black on yellow", c: { color: "#111111", highlight_color: "#DC2626", stroke_color: "#FFD400", shadow_color: "#000000" } },
  { name: "Ice blue", c: { color: "#E0F2FE", highlight_color: "#38BDF8", stroke_color: "#082F49", shadow_color: "#082F49" } },
  { name: "Mint", c: { color: "#ECFDF5", highlight_color: "#34D399", stroke_color: "#022C22", shadow_color: "#000000" } },
  { name: "Sunset", c: { color: "#FFF1E6", highlight_color: "#FF5E62", stroke_color: "#3B0A1A", shadow_color: "#3B0A1A" } },
  { name: "Royal", c: { color: "#FFFFFF", highlight_color: "#FACC15", stroke_color: "#1E1B4B", shadow_color: "#1E1B4B" } },
  { name: "Neon cyan", c: { color: "#E0FBFF", highlight_color: "#FFFFFF", stroke_color: "#00141A", shadow_color: "#22D3EE" } },
  { name: "Neon pink", c: { color: "#FFF0FB", highlight_color: "#FFFFFF", stroke_color: "#1A0014", shadow_color: "#E879F9" } },
  { name: "Mono", c: { color: "#FFFFFF", highlight_color: "#9CA3AF", stroke_color: "#000000", shadow_color: "#000000" } },
];
const SWATCHES = [
  "#FFFFFF", "#F5F5F4", "#D4D4D8", "#9CA3AF", "#52525B", "#27272A", "#111111", "#000000",
  "#FFD400", "#FACC15", "#F5B700", "#FB923C", "#F97316", "#EF4444", "#DC2626", "#991B1B",
  "#A3E635", "#84CC16", "#22C55E", "#10B981", "#34D399", "#14B8A6", "#06B6D4", "#22D3EE",
  "#38BDF8", "#3B82F6", "#2563EB", "#1E3A8A", "#6366F1", "#7C3AED", "#A855F7", "#C084FC",
  "#E879F9", "#D946EF", "#EC4899", "#F472B6", "#FB7185", "#FDA4AF", "#FDE68A", "#FFF7E0",
];
const TARGETS: [ColorKey, string][] = [["color", "Text"], ["highlight_color", "Spoken word"], ["stroke_color", "Outline"], ["shadow_color", "Shadow / glow"], ["background_color", "Box"]];

/* ---------------- shared bits ---------------- */
type Set = (p: Partial<CaptionStyle>) => void;
function Slider({ style, set, label, k, min, max, step, fmt = String }: { style: CaptionStyle; set: Set; label: string; k: keyof CaptionStyle; min: number; max: number; step: number; fmt?: (v: number) => string }) {
  const v = Number(style[k] ?? 0);
  return (
    <label className="block rounded-xl bg-chip px-3 py-2">
      <span className="flex items-center justify-between text-xs"><span className="text-muted">{label}</span><span className="tabular-nums text-fg">{fmt(v)}</span></span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => set({ [k]: +e.target.value } as Partial<CaptionStyle>)} className="w-full accent-violet-500 mt-1" />
    </label>
  );
}
const H = ({ children }: { children: React.ReactNode }) => <div className="text-[11px] uppercase tracking-wider text-faint pt-1">{children}</div>;

/** How a look appears, drawn by the browser with the chosen font (the export itself is drawn by SX Engine). */
export function Sample({ st, family, font, text = "আজকে আমরা শিখব", px = 26 }: { st: Partial<CaptionStyle>; family?: string | null; font?: FontInfo; text?: string; px?: number }) {
  const k = px / Math.max(24, Number(st.size ?? 64));
  if (font && tooBigForWindow(font)) {
    const bg = st.background_color && (st.background_opacity ?? 0) > 0;
    return <FontSampleImage fontId={font.id} text={text} px={px} style={{
      color: st.color ?? "#FFFFFF", stroke_width: (st.stroke_width ?? 0) * k * 2, stroke_color: st.stroke_color ?? "#000000",
      shadow_color: st.shadow_color ?? "#000000", shadow_opacity: st.shadow_opacity ?? 0, shadow_blur: (st.shadow_blur ?? 0) * k * 2,
      shadow_dx: (st.shadow_dx ?? 0) * k * 2, shadow_dy: (st.shadow_dy ?? 0) * k * 2,
      background_color: bg ? st.background_color : null, background_opacity: st.background_opacity ?? 0.6,
      background_padding: (st.background_padding ?? 18) * k * 2, background_radius: (st.background_radius ?? 0) * k * 2,
    }} />;
  }
  const words = text.split(" ");
  const hl = st.animation && st.animation !== "none" && st.animation !== "fade";
  const shadow = (st.shadow_opacity ?? 0) > 0
    ? `${(st.shadow_dx ?? 0) * k}px ${(st.shadow_dy ?? 0) * k}px ${Math.max(1, (st.shadow_blur ?? 0) * k * 1.4)}px ${hexA(st.shadow_color ?? "#000000", st.shadow_opacity ?? 0)}` : undefined;
  return (
    <span lang="bn" style={{
      fontFamily: family ? `"${family}"` : undefined, fontSize: px, lineHeight: 1.3, color: st.color ?? "#FFFFFF",
      WebkitTextStroke: (st.stroke_width ?? 0) > 0 ? `${Math.max(0.6, (st.stroke_width ?? 0) * k * 1.6)}px ${st.stroke_color}` : undefined,
      paintOrder: "stroke fill", textShadow: shadow, letterSpacing: (st.letter_spacing ?? 0) * k,
      background: st.background_color ? hexA(st.background_color, st.background_opacity ?? 0.6) : undefined,
      padding: st.background_color ? `${Math.max(2, (st.background_padding ?? 18) * k * 0.6)}px ${Math.max(4, (st.background_padding ?? 18) * k)}px` : undefined,
      borderRadius: (st.background_radius ?? 0) * k,
    }}>
      {words.map((w, i) => <span key={i} style={{ color: hl && i === 1 ? st.highlight_color : undefined }}>{w}{i < words.length - 1 ? " " : ""}</span>)}
    </span>
  );
}
function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}
function useFace(f: FontInfo | undefined) {
  const [fam, setFam] = useState<string | null>(null);
  useEffect(() => { let ok = true; if (f) loadFontFace(f).then((x) => ok && setFam(x)).catch(() => ok && setFam(null)); return () => { ok = false; }; }, [f?.id]);
  return fam;
}

/* ---------------- Text: fonts as cards + size/spacing ---------------- */
export function TextPanel({ style, set, bangla, other, sample }: { style: CaptionStyle; set: Set; bangla: FontInfo[]; other: FontInfo[]; sample: string }) {
  const [q, setQ] = useState("");
  const [showOther, setShowOther] = useState(false);
  // Bangla fonts (default, unchanged) or English fonts — colours, effects, size… stay as they are; only the font list changes
  // (Bijoy / ANSI Bangla fonts draw Bangla shapes on English letters: not English fonts)
  const english = other.filter((f) => f.latin_coverage >= 0.9 && !/\b(ANSI|Bijoy|SutonnyMJ)/i.test(`${f.family} ${f.file}`));
  const [lang, setLangState] = useState<"bn" | "en">(() =>
    english.some((f) => f.id === style.font_id) ? "en" : bangla.some((f) => f.id === style.font_id) ? "bn" : ((localStorage.getItem("sx-cap-fontlang") as "bn" | "en") || "bn"));
  const setLang = (l: "bn" | "en") => { setLangState(l); localStorage.setItem("sx-cap-fontlang", l); setQ(""); };
  const base = lang === "en" ? english : showOther ? [...bangla, ...other] : bangla;
  const list = base.filter((f) => `${f.family} ${f.style} ${f.file}`.toLowerCase().includes(q.toLowerCase()));
  const shownSample = lang === "en" && /[\u0980-\u09FF]/.test(sample) ? "Hello everyone" : sample;
  // fonts whose files carry the same name (e.g. several "Begum Zia Regular"): show the file name to tell them apart
  const sameName: Record<string, number> = {};
  for (const f of [...bangla, ...other]) sameName[`${f.family} ${f.style}`] = (sameName[`${f.family} ${f.style}`] ?? 0) + 1;
  return (
    <div className="flex flex-col gap-3 min-h-0 h-full">
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-2 flex-1 bg-chip border border-line rounded-full px-3 h-9">
          <Search size={14} className="text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={lang === "en" ? `Search ${english.length} English fonts` : `Search ${bangla.length} Bangla fonts`} className="flex-1 min-w-0 bg-transparent text-sm outline-none" />
        </div>
        {lang === "bn" && <label className="text-[11px] text-faint flex items-center gap-1 whitespace-nowrap"><input type="checkbox" checked={showOther} onChange={(e) => setShowOther(e.target.checked)} className="accent-violet-500" /> English-only too</label>}
        <div className="flex shrink-0 rounded-full bg-chip border border-line p-0.5 text-xs font-medium" role="tablist" data-no-translate>
          {([["bn", "বাংলা"], ["en", "English"]] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={lang === k} onClick={() => setLang(k)}
              className={`px-3 h-7 rounded-full transition ${lang === k ? "grad-accent text-white shadow" : "text-muted hover:text-fg"}`}>{l}</button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 overflow-y-auto scroll-thin pr-1 min-h-[180px] flex-1 content-start">
        {list.map((f) => <FontCard key={f.id} f={f} same={(sameName[`${f.family} ${f.style}`] ?? 0) > 1} st={style} on={style.font_id === f.id} sample={shownSample} onPick={() => set({ font_id: f.id })} />)}
        {list.length === 0 && <p className="text-sm text-muted col-span-2">No font matches “{q}”.</p>}
      </div>
      <div className="shrink-0 space-y-2">
        <H>Size</H>
        <div className="grid grid-cols-4 gap-1.5">
          {[["S", 48], ["M", 64], ["L", 80], ["XL", 100]].map(([l, v]) => (
            <button key={l} onClick={() => set({ size: v as number })} className={`h-8 rounded-lg text-xs ${Math.round(style.size) === v ? "grad-accent text-white" : "bg-chip"}`}>{l} · {v}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Slider style={style} set={set} label="Size" k="size" min={24} max={160} step={1} fmt={(v) => `${v}px`} />
          <Slider style={style} set={set} label="Letter space" k="letter_spacing" min={-4} max={20} step={0.5} fmt={(v) => `${v}px`} />
          <Slider style={style} set={set} label="Line height" k="line_spacing" min={0.9} max={2} step={0.05} fmt={(v) => `${v.toFixed(2)}×`} />
          <Slider style={style} set={set} label="Max width" k="max_width" min={0.4} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} />
        </div>
        <p className="text-[11px] text-faint">Sizes are for 1080p and scale for 4K, 720p and vertical video.</p>
      </div>
    </div>
  );
}
function FontCard({ f, st, on, sample, onPick, same = false }: { f: FontInfo; st: CaptionStyle; on: boolean; sample: string; onPick: () => void; same?: boolean }) {
  const fam = useFace(f);
  return (
    <button onClick={onPick} title={`${f.family} ${f.style}`}
      className={`relative text-left rounded-xl p-3 h-[104px] flex flex-col justify-between overflow-hidden transition ${on ? "ring-2 ring-violet-400 bg-violet-500/15" : "bg-gradient-to-br from-zinc-800/80 to-black/70 hover:ring-1 ring-violet-400/60"}`}>
      <div className="truncate"><Sample st={{ ...st, size: 64, background_color: null, animation: "none" }} family={fam} font={f} text={sample} px={24} /></div>
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className="truncate text-muted" data-no-translate>{same ? f.file.split(/[\\/]/).pop()!.replace(/\.(ttf|otf|ttc)$/i, "") : <>{f.family} <span className="text-faint">{f.style}</span></>}</span>
        {f.source === "user" && <span className="ml-auto px-1.5 rounded bg-fuchsia-500/20 text-fuchsia-200 shrink-0">yours</span>}
      </div>
      {on && <Check size={14} className="absolute top-2 right-2 text-violet-300" />}
    </button>
  );
}

/* ---------------- Style: looks, colour, effects, animation, position ---------------- */
const TABS = ["Looks", "Text", "Color", "Effects", "Animation", "Position"] as const;
type Tab = (typeof TABS)[number];
const ANIM_CARDS: [CaptionAnimation, string, string][] = [
  ["none", "Still", "The whole line at once"], ["karaoke", "Highlight", "The spoken word changes colour"],
  ["reveal", "Word by word", "Words appear as they are spoken"], ["pop", "Pop + highlight", "Each word pops in"],
  ["fade", "Fade", "Line fades in and out"],
  ["typewriter", "Typewriter", "Typed in with a cursor, then the spoken word lights up"],
  ["slide_up", "Slide up", "Line slides up, then the spoken word lights up"],
  ["blur_in", "Blur in", "Line comes out of a blur, then the spoken word lights up"],
];

export function StylePanel({ style, set, bangla, other, withText, onSave, sample }: {
  style: CaptionStyle; set: Set; bangla: FontInfo[]; other: FontInfo[]; withText: boolean; onSave: (name: string) => void; sample: string;
}) {
  const tabs = TABS.filter((t) => withText || t !== "Text");
  const [tab, setTab] = useState<Tab>("Looks");
  const cur = tabs.includes(tab) ? tab : "Looks";
  const [target, setTarget] = useState<ColorKey>("color");
  const [name, setName] = useState("");
  const font = bangla.find((f) => f.id === style.font_id) ?? other.find((f) => f.id === style.font_id);
  const fam = useFace(font);
  const anim = style.animation ?? "none";
  return (
    <div className="flex flex-col gap-3 h-full min-h-0">
      <div className="grid grid-cols-3 gap-1 bg-black/25 rounded-xl p-1 shrink-0">
        {tabs.map((t) => <button key={t} onClick={() => setTab(t)} className={`h-8 rounded-lg text-xs ${cur === t ? "grad-accent text-white" : "text-muted hover:text-fg"}`}>{t}</button>)}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto scroll-thin pr-1">
        {cur === "Looks" && (
          <div className="space-y-2">
            {LOOKS.map((l) => {
              const ls = lookStyle(l);
              const on = (["color", "stroke_width", "stroke_color", "background_color", "animation", "highlight_color", "shadow_color"] as const).every((k) => style[k] === ls[k]);
              return (
                <button key={l.name} onClick={() => set(ls)} title={`Use “${l.name}” (keeps your font)`}
                  className={`w-full rounded-2xl overflow-hidden text-left transition ${on ? "ring-2 ring-violet-400" : "hover:ring-1 ring-violet-400/60"}`}>
                  <div className="h-[92px] grid place-items-center px-3" style={{ background: "radial-gradient(120% 140% at 30% 20%, #3b3350 0%, #15121d 55%, #0b0a10 100%)" }}>
                    <Sample st={ls} family={fam} font={font} text={sample} px={30} />
                  </div>
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-chip text-xs"><b className="font-medium">{l.name}</b><span className="text-faint truncate">{l.note}</span>{on && <Check size={13} className="ml-auto text-violet-300" />}</div>
                </button>
              );
            })}
            <div className="flex gap-2 pt-1">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name your current look" className="flex-1 min-w-0 bg-chip border border-line rounded-full px-3 h-9 text-sm outline-none" />
              <button disabled={!name.trim()} onClick={() => { onSave(name); setName(""); }} className="px-3 h-9 rounded-full text-sm bg-chip hover:brightness-125 disabled:opacity-40">Save as template</button>
            </div>
          </div>
        )}

        {cur === "Text" && <TextPanel style={style} set={set} bangla={bangla} other={other} sample={sample} />}

        {cur === "Color" && (
          <div className="space-y-3">
            <H>Colour sets</H>
            <div className="grid grid-cols-2 gap-1.5">
              {COMBOS.map((c) => (
                <button key={c.name} onClick={() => set(c.c)} className="flex items-center gap-2 px-2.5 h-10 rounded-xl bg-chip text-xs hover:brightness-125 text-left">
                  <span className="flex -space-x-1.5 shrink-0">{(["color", "highlight_color", "stroke_color", "shadow_color"] as const).map((k) => <i key={k} className="w-4 h-4 rounded-full ring-2 ring-black/50" style={{ background: c.c[k] as string }} />)}</span>
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
            </div>
            <H>Colour for</H>
            <div className="grid grid-cols-5 gap-1">
              {TARGETS.map(([k, l]) => (
                <button key={k} onClick={() => setTarget(k)} className={`rounded-lg py-1.5 text-[11px] flex flex-col items-center gap-1 ${target === k ? "bg-violet-500/25 ring-1 ring-violet-400" : "bg-chip"}`}>
                  <i className="w-5 h-5 rounded-md ring-1 ring-white/20" style={{ background: (style[k] as string | null) ?? "transparent" }} />{l}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-8 gap-1.5">
              {SWATCHES.map((c) => (
                <button key={c} title={c} onClick={() => set({ [target]: c } as Partial<CaptionStyle>)}
                  className={`aspect-square rounded-lg ring-1 ${(style[target] as string | null)?.toUpperCase() === c ? "ring-2 ring-white" : "ring-white/10"}`} style={{ background: c }} />
              ))}
            </div>
            <div className="flex items-center gap-2 rounded-xl bg-chip px-3 py-2">
              <span className="text-xs text-muted flex-1">{TARGETS.find(([k]) => k === target)?.[1]} — any colour</span>
              <input key={`${target}${style[target]}`} defaultValue={(style[target] as string | null) ?? ""} placeholder="#RRGGBB"
                onChange={(e) => /^#[0-9a-fA-F]{6}$/.test(e.target.value) && set({ [target]: e.target.value.toUpperCase() } as Partial<CaptionStyle>)}
                className="w-[84px] bg-black/30 rounded px-2 py-1 text-xs uppercase tabular-nums outline-none" />
              <input type="color" value={(style[target] as string | null) ?? "#000000"} onChange={(e) => set({ [target]: e.target.value.toUpperCase() } as Partial<CaptionStyle>)} className="w-9 h-9 rounded bg-transparent cursor-pointer" />
            </div>
            {target === "background_color" && style.background_color && <button className="text-xs text-muted underline" onClick={() => set({ background_color: null })}>No box</button>}
            <p className="text-[11px] text-faint">“Spoken word” is used by every animation except Still and Fade.</p>
          </div>
        )}

        {cur === "Effects" && (
          <div className="space-y-2">
            <H>Outline</H>
            <div className="grid grid-cols-2 gap-2">
              <Slider style={style} set={set} label="Width" k="stroke_width" min={0} max={16} step={0.5} fmt={(v) => `${v}px`} />
              <ColorBox style={style} set={set} k="stroke_color" label="Colour" />
            </div>
            <H>Shadow / glow</H>
            <div className="grid grid-cols-2 gap-2">
              <Slider style={style} set={set} label="Strength" k="shadow_opacity" min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} />
              <Slider style={style} set={set} label="Softness" k="shadow_blur" min={0} max={40} step={1} fmt={(v) => `${v}px`} />
              <Slider style={style} set={set} label="Offset X" k="shadow_dx" min={-20} max={20} step={1} fmt={(v) => `${v}px`} />
              <Slider style={style} set={set} label="Offset Y" k="shadow_dy" min={-20} max={20} step={1} fmt={(v) => `${v}px`} />
              <button className="h-9 rounded-xl bg-chip text-xs hover:brightness-125" onClick={() => set({ shadow_opacity: 0.6, shadow_blur: 8, shadow_dx: 0, shadow_dy: 4, shadow_color: "#000000" })}>Drop shadow</button>
              <button className="h-9 rounded-xl bg-chip text-xs hover:brightness-125" onClick={() => set({ shadow_opacity: 1, shadow_blur: 22, shadow_dx: 0, shadow_dy: 0, shadow_color: style.highlight_color ?? "#A855F7" })}>Outer glow</button>
            </div>
            <H>Background box</H>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => set({ background_color: style.background_color ? null : "#000000" })}
                className={`h-[58px] rounded-xl text-xs ${style.background_color ? "bg-violet-500/25 ring-1 ring-violet-400" : "bg-chip"}`}>{style.background_color ? "Box on" : "Box off"}</button>
              {style.background_color ? <ColorBox style={style} set={set} k="background_color" label="Box colour" /> : <div className="rounded-xl bg-chip/50" />}
              {style.background_color && <>
                <Slider style={style} set={set} label="Opacity" k="background_opacity" min={0.1} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} />
                <Slider style={style} set={set} label="Rounding" k="background_radius" min={0} max={48} step={1} fmt={(v) => `${v}px`} />
                <Slider style={style} set={set} label="Padding" k="background_padding" min={0} max={48} step={1} fmt={(v) => `${v}px`} />
              </>}
            </div>
          </div>
        )}

        {cur === "Animation" && (
          <div className="space-y-2">
            {ANIM_CARDS.map(([v, l, d]) => (
              <button key={v} onClick={() => set({ animation: v })}
                className={`w-full rounded-2xl overflow-hidden text-left ${anim === v ? "ring-2 ring-violet-400" : "hover:ring-1 ring-violet-400/60"}`}>
                <div className="h-16 grid place-items-center" style={{ background: "linear-gradient(135deg,#221d30,#0c0b12)" }}>
                  <Sample st={{ ...style, animation: v }} family={fam} font={font} text={sample} px={22} />
                </div>
                <div className="px-3 py-1.5 bg-chip text-xs flex gap-2"><b className="font-medium">{l}</b><span className="text-faint">{d}</span></div>
              </button>
            ))}
            {anim !== "none" && anim !== "fade" && <ColorBox style={style} set={set} k="highlight_color" label="Spoken word colour" />}
            <p className="text-[11px] text-faint">Animations follow each word's speech timing. Play the video to see them.</p>
          </div>
        )}

        {cur === "Position" && (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2">
              {([["Top", 0.12], ["Middle", 0.5], ["Bottom", 0.85]] as const).map(([l, v]) => (
                <button key={l} onClick={() => set({ position_y: v })} className={`rounded-xl p-2 text-xs ${Math.abs((style.position_y ?? 0.85) - v) < 0.02 ? "bg-violet-500/25 ring-1 ring-violet-400" : "bg-chip"}`}>
                  <div className="relative mx-auto w-full aspect-video rounded bg-black/50 mb-1"><i className="absolute left-[20%] right-[20%] h-[12%] rounded-sm bg-white/80" style={{ top: `${v * 100 - 6}%` }} /></div>{l}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Slider style={style} set={set} label="Height" k="position_y" min={0.05} max={0.95} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} />
              <Slider style={style} set={set} label="Max width" k="max_width" min={0.4} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} />
            </div>
            <p className="text-[11px] text-faint">Turn on “Safe area” under the video to keep captions inside what every screen shows.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ColorBox({ style, set, k, label }: { style: CaptionStyle; set: Set; k: ColorKey; label: string }) {
  const v = (style[k] as string | null) ?? "#000000";
  return (
    <label className="flex items-center gap-2 rounded-xl bg-chip px-3 py-2">
      <span className="text-xs text-muted flex-1">{label}</span>
      <span className="text-[11px] tabular-nums text-faint">{v}</span>
      <input type="color" value={v} onChange={(e) => set({ [k]: e.target.value.toUpperCase() } as Partial<CaptionStyle>)} className="w-8 h-8 rounded bg-transparent cursor-pointer" />
    </label>
  );
}

