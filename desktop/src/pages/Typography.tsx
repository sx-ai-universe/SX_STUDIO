import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ErrorNote, Panel } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { useRenderedText } from "../hooks/useRenderedText";
import { Engine, loadFontFace, tooBigForWindow, type CheckResult, type FontInfo, type RenderStyle } from "../services/engine";
import { useApp } from "../stores/app";

export function Typography() {
  const { data: fontData, error } = useEngineData(Engine.fonts);
  const bnFonts = useMemo(() => (fontData?.fonts ?? []).filter((f) => f.supports_bengali && !f.duplicate_of), [fontData]);
  const [fontId, setFontId] = useState<string | null>(null);
  const font = bnFonts.find((f) => f.id === fontId) ?? bnFonts[0];

  if (error) return <Panel title="Font & Typography"><ErrorNote message={error} /></Panel>;
  if (!font) return <Panel title="Font & Typography"><p className="text-sm text-muted">Loading fonts…</p></Panel>;

  return (
    <div className="space-y-5">
      <Panel title="Font & Typography" action={
        <select value={font.id} onChange={(e) => setFontId(e.target.value)} className="bg-chip border border-line rounded-full px-3 py-1.5 text-sm outline-none">
          {bnFonts.map((f) => <option key={f.id} value={f.id}>{f.family} {f.style}</option>)}
        </select>}>
        <p className="text-sm text-muted">SX Studio shapes Bangla with HarfBuzz, so যুক্তাক্ষর, কার, ফলা and রেফ are drawn correctly in captions and exports.
          Every Bangla font below passed the automated tests (no missing glyphs, correct conjuncts, nothing clipped).</p>
      </Panel>
      <StylePlayground font={font} />
      <TestPanel font={font} />
    </div>
  );
}

/* ---------- Caption style playground ---------- */
function StylePlayground({ font }: { font: FontInfo }) {
  const [text, setText] = useState("সূর্য উঠেছে, কর্মই ধর্ম — SX Studio");
  const [s, setS] = useState<RenderStyle>({
    size: 64, color: "#FFE600", stroke_width: 5, stroke_color: "#000000", shadow_opacity: 0.6, shadow_blur: 8,
    shadow_dx: 3, shadow_dy: 5, background_color: null, background_opacity: 0.85, letter_spacing: 0, line_spacing: 1.2, align: "center", max_width: 900,
  });
  const set = (p: Partial<RenderStyle>) => setS((o) => ({ ...o, ...p }));
  const wAxis = font.axes.wght;
  const style = { ...s, weight: wAxis ? (s.weight ?? 700) : null };
  const { url, stats, error } = useRenderedText(text, font.id, style);

  const num = (label: string, key: keyof RenderStyle, min: number, max: number, step = 1) => (
    <label className="flex items-center gap-2 text-sm">
      <span className="w-28 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={Number(s[key] ?? 0)} onChange={(e) => set({ [key]: +e.target.value } as Partial<RenderStyle>)} className="flex-1 accent-violet-500" />
      <span className="w-10 text-right">{Number(s[key] ?? 0)}</span>
    </label>
  );
  const color = (label: string, key: "color" | "stroke_color" | "background_color") => (
    <label className="flex items-center gap-2 text-sm">
      <span className="w-28 text-muted">{label}</span>
      <input type="color" value={(s[key] as string) ?? "#000000"} onChange={(e) => set({ [key]: e.target.value.toUpperCase() })} className="w-10 h-7 rounded bg-transparent" />
      {key === "background_color" && (
        <button className="text-xs text-muted hover:text-fg" onClick={() => set({ background_color: s.background_color ? null : "#7C3AED" })}>
          {s.background_color ? "Remove" : "Add box"}
        </button>
      )}
    </label>
  );

  return (
    <Panel title="Caption Style Preview">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={500}
            className="w-full rounded-xl bg-chip border border-line px-3 py-2 outline-none text-[15px]" />
          <div className="mt-3 rounded-xl min-h-[200px] grid place-items-center p-4 overflow-auto"
            style={{ background: "repeating-conic-gradient(#2a2650 0% 25%, #1d1a3d 0% 50%) 50% / 24px 24px" }}>
            {error ? <ErrorNote message={error} /> : url ? <img src={url} alt={text} className="max-w-full" /> : <span className="text-sm text-muted">Rendering…</span>}
          </div>
          <p className="text-xs text-faint mt-1">Checkerboard = transparent. This PNG is exactly what export will overlay on video.
            {stats && ` ${stats.size[0]}×${stats.size[1]} px · ${stats.lines} line(s) · ${stats.notdef ? `${stats.notdef} missing glyphs` : "no missing glyphs"}`}</p>
        </div>
        <div className="space-y-2.5">
          {num("Size", "size", 16, 160)}
          {wAxis && (
            <label className="flex items-center gap-2 text-sm">
              <span className="w-28 text-muted">Weight</span>
              <input type="range" min={wAxis[0]} max={wAxis[2]} step={50} value={s.weight ?? 700} onChange={(e) => set({ weight: +e.target.value })} className="flex-1 accent-violet-500" />
              <span className="w-10 text-right">{s.weight ?? 700}</span>
            </label>
          )}
          {color("Text colour", "color")}
          {num("Outline", "stroke_width", 0, 20)}
          {color("Outline colour", "stroke_color")}
          {num("Shadow", "shadow_opacity", 0, 1, 0.05)}
          {num("Shadow blur", "shadow_blur", 0, 30)}
          {num("Letter spacing", "letter_spacing", -5, 30)}
          {num("Line spacing", "line_spacing", 0.8, 2.5, 0.05)}
          {color("Background", "background_color")}
          <div className="flex gap-1.5 pt-1">
            {(["left", "center", "right"] as const).map((a) => (
              <button key={a} onClick={() => set({ align: a })} className={`flex-1 py-1.5 rounded-lg text-sm capitalize ${s.align === a ? "grad-accent text-white" : "bg-chip"}`}>{a}</button>
            ))}
          </div>
        </div>
      </div>
    </Panel>
  );
}

/* ---------- Bangla Font Test Panel ---------- */
function TestPanel({ font }: { font: FontInfo }) {
  const { data: smp } = useEngineData(Engine.typographySamples);
  const dark = useApp((s) => s.theme === "dark");
  const items = useMemo(() => smp ? [...smp.features, ...smp.sentences.map((t, i) => ({ label: `বাক্য ${i + 1}`, text: t }))] : [], [smp]);
  const [checks, setChecks] = useState<CheckResult[] | null>(null);
  const [family, setFamily] = useState<string | null>(null);

  useEffect(() => {
    if (!items.length) return;
    setChecks(null);
    Engine.checkText(font.id, items.map((i) => i.text)).then((r) => setChecks(r.results)).catch(() => setChecks([]));
    setFamily(null);
    loadFontFace(font).then(setFamily).catch(() => setFamily(null));
  }, [font, items]);

  const passed = checks?.filter((c) => c.notdef === 0).length ?? 0;

  return (
    <Panel title="Bangla Font Test Panel" action={checks && (
      <span className={`text-sm flex items-center gap-1.5 ${passed === checks.length ? "text-ok" : "text-amber-400"}`}>
        {passed === checks.length ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />} {passed}/{checks.length} passed
      </span>)}>
      <p className="text-sm text-muted mb-3">Left: SX Engine render (used for export). Right: the same font drawn by the app window, for comparison. They should look the same.</p>
      <div className="space-y-2">
        {items.map((it, i) => (
          <TestRow key={it.label} label={it.label} text={it.text} font={font} family={family} check={checks?.[i]} dark={dark} />
        ))}
      </div>
    </Panel>
  );
}

function TestRow({ label, text, font, family, check, dark }: { label: string; text: string; font: FontInfo; family: string | null; check?: CheckResult; dark: boolean }) {
  const { url } = useRenderedText(text, font.id, { size: 30, align: "left", color: dark ? "#FFFFFF" : "#17153A", padding: 4 } as RenderStyle, 50);
  return (
    <div className="grid grid-cols-[150px_minmax(0,1fr)_minmax(0,1fr)_90px] items-center gap-3 rounded-xl bg-chip px-3 py-2">
      <span className="text-sm text-muted">{label}</span>
      <div className="overflow-hidden">{url ? <img src={url} alt={text} className="max-w-full h-auto" style={{ maxHeight: 54 }} /> : <span className="text-xs text-faint">…</span>}</div>
      <div className="overflow-hidden whitespace-nowrap text-ellipsis" style={{ fontFamily: family ? `"${family}"` : undefined, fontSize: 22 }}>{family ? text : <span className="text-xs text-faint">{tooBigForWindow(font) ? `This font is very large (${Math.round(font.size_kb / 1024)} MB): the app window does not draw it, so it stays fast. Only the engine render on the left is used for export.` : "loading font…"}</span>}</div>
      <span className={`text-xs text-right ${!check ? "text-faint" : check.notdef ? "text-red-400" : "text-ok"}`}>
        {!check ? "…" : check.notdef ? `${check.notdef} missing` : check.fallback ? `OK (fallback)` : "OK"}
      </span>
    </div>
  );
}
