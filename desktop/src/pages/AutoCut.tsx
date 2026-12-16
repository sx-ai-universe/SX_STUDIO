import { Clapperboard, Lightbulb, Mic, Newspaper, Smartphone, UserRound, Video, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type CutEdl, type CutMode } from "../services/engine";
import { useApp } from "../stores/app";
import { tc } from "./captions/CaptionEditor";
import { CutWorkbench, Slider, Toggle } from "./cut/CutWorkbench";

type O = { min_silence: number; retain: number; retakes: boolean; duplicates: boolean; fillers: boolean; stutters: boolean; mistakes: boolean; black: boolean; freeze: boolean };
/** What each mode turns on (the engine has the same table: sx_engine/edit/auto_cut.py MODES). */
const MODES: { id: CutMode; label: string; icon: React.ReactNode; hint: string; o: O; zoom: number }[] = [
  { id: "talking_head", label: "Talking Head", icon: <UserRound size={18} />, hint: "One person to camera: tight pauses, retakes and fillers out", zoom: 1.08,
    o: { min_silence: 0.45, retain: 0.18, retakes: true, duplicates: true, fillers: true, stutters: false, mistakes: true, black: true, freeze: true } },
  { id: "interview", label: "Interview", icon: <Mic size={18} />, hint: "Two voices: keeps thinking pauses, only clear retakes", zoom: 1.0,
    o: { min_silence: 0.9, retain: 0.4, retakes: true, duplicates: false, fillers: false, stutters: false, mistakes: true, black: true, freeze: true } },
  { id: "documentary", label: "Documentary", icon: <Newspaper size={18} />, hint: "Gentle: only long pauses, natural pace kept", zoom: 1.0,
    o: { min_silence: 1.6, retain: 0.6, retakes: false, duplicates: false, fillers: false, stutters: false, mistakes: false, black: true, freeze: false } },
  { id: "social", label: "Social Media", icon: <Smartphone size={18} />, hint: "Fast reels / shorts: every gap and filler out", zoom: 1.12,
    o: { min_silence: 0.3, retain: 0.08, retakes: true, duplicates: true, fillers: true, stutters: false, mistakes: true, black: true, freeze: true } },
  { id: "vlog", label: "Vlog", icon: <Video size={18} />, hint: "Relaxed but tidy", zoom: 1.06,
    o: { min_silence: 0.6, retain: 0.25, retakes: true, duplicates: true, fillers: true, stutters: false, mistakes: false, black: true, freeze: true } },
];

/** Auto Cut: AI-assisted. Whisper transcript + the shared audio / picture analysis give suggestions with a
 *  confidence and the words they are about; uncertain ones wait for your approval. */
export function AutoCut() {
  const { go } = useApp();
  const [mode, setMode] = useState<CutMode>(() => (localStorage.getItem("sx-autocut-mode") as CutMode) ?? "talking_head");
  const [o, setO] = useState<O>(() => MODES.find((m) => m.id === mode)!.o);
  const [zoom, setZoom] = useState(() => MODES.find((m) => m.id === mode)!.zoom);
  const pick = (m: CutMode) => { const d = MODES.find((x) => x.id === m)!; setMode(m); setO(d.o); setZoom(d.zoom); localStorage.setItem("sx-autocut-mode", m); };
  const set = <K extends keyof O>(k: K) => (v: O[K]) => setO((x) => ({ ...x, [k]: v }));
  const [lang, setLang] = useState("bn");
  const { data: models } = useEngineData(Engine.models, []);
  const asr = (models?.models ?? []).filter((m) => m.kind === "asr" && m.installed);
  const [model, setModel] = useState<string | null>(null);
  useEffect(() => { if (!model && asr.length) setModel(asr.find((m) => m.id === "whisper-bn-medium")?.id ?? asr[0].id); }, [asr, model]);

  return (
    <CutWorkbench module="autocut" title="Auto Cut" icon={<Workflow size={18} className="text-violet-400" />} analyzeLabel="Analyse with AI"
      intro="Listens (Whisper transcript), looks (shots, black and frozen frames) and suggests what to cut: pauses, retakes, sentences said twice, fillers and unclear words — each with how sure it is and the words or time it is about. Nothing uncertain is removed until you approve it."
      jumpZoom={{ value: zoom, set: setZoom }}
      analyze={(a) => Engine.cutAnalyze("autocut", { asset_id: a.id, mode, settings: o, language: lang, model_id: model })}
      side={(edl, seek) => <Insights edl={edl} seek={seek} />}
      settings={() => (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {MODES.map((m) => (
              <button key={m.id} onClick={() => pick(m.id)} title={m.hint}
                className={`rounded-xl border p-2.5 text-left text-sm ${mode === m.id ? "grad-accent text-white border-transparent" : "bg-chip border-line hover:brightness-125"}`}>
                <div className="flex items-center gap-2 font-medium">{m.icon}{m.label}</div>
                <div className={`text-[11px] mt-0.5 ${mode === m.id ? "text-white/80" : "text-faint"}`}>{m.hint}</div>
              </button>
            ))}
          </div>
          <section className="space-y-2">
            <div className="text-xs uppercase tracking-wide text-faint">Transcript (Whisper)</div>
            {asr.length === 0 ? <p className="text-sm text-amber-300">No Whisper model installed. <button className="underline" onClick={() => go("ai-models")}>Install one</button>.</p> : (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <select value={lang} onChange={(e) => setLang(e.target.value)} className="bg-chip border border-line rounded-lg px-2 h-9 outline-none"><option value="bn">বাংলা</option><option value="en">English</option><option value="auto">Detect</option></select>
                <select value={model ?? ""} onChange={(e) => setModel(e.target.value)} className="bg-chip border border-line rounded-lg px-2 h-9 outline-none">{asr.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
              </div>)}
            <p className="text-[11px] text-faint">Made once per file and reused (Captions, Silence &amp; Cut fillers).</p>
          </section>
          <section className="space-y-2">
            <div className="text-xs uppercase tracking-wide text-faint">Pauses</div>
            <Slider label="Minimum pause" v={o.min_silence} set={set("min_silence")} min={0.2} max={3} step={0.05} fmt={(v) => `${v.toFixed(2)} s`} hint="Shorter gaps are natural and stay" />
            <Slider label="Keep of each pause" v={o.retain} set={set("retain")} min={0} max={1} step={0.02} fmt={(v) => `${v.toFixed(2)} s`} hint="Natural pacing between sentences" />
          </section>
          <section className="space-y-2">
            <div className="text-xs uppercase tracking-wide text-faint">Speech</div>
            <Toggle label="Retakes (started again)" on={o.retakes} set={set("retakes")} hint="The same words said again right after: the first try" />
            <Toggle label="Sentences said twice" on={o.duplicates} set={set("duplicates")} hint="A whole line repeated later (another take): the earlier one" />
            <Toggle label="Filler words" on={o.fillers} set={set("fillers")} hint="উম, হুম, um, uh…" />
            <Toggle label="Possible mistakes" on={o.mistakes} set={set("mistakes")} hint="Words Whisper was unsure of — only listed for review" />
            <Toggle label="Same word twice" on={o.stutters} set={set("stutters")} hint="Off by default: Bangla repeats words on purpose (ছোট ছোট)" />
          </section>
          <section className="space-y-2">
            <div className="text-xs uppercase tracking-wide text-faint">Picture</div>
            <Toggle label="Black frames" on={o.black} set={set("black")} />
            <Toggle label="Frozen frames (when silent)" on={o.freeze} set={set("freeze")} />
            <p className="text-[11px] text-faint">Shot changes are always found: they decide which cuts are jump cuts and where B-roll helps.</p>
          </section>
        </div>
      )}
    />
  );
}

/** AI suggestions (with what they are based on) and B-roll ideas, above the region list. */
function Insights({ edl, seek }: { edl: CutEdl; seek: (t: number, play?: boolean) => void }) {
  const [open, setOpen] = useState(true);
  const r = edl.report;
  const broll = edl.markers.filter((m) => m.kind === "b-roll");
  return (
    <div className="rounded-xl border border-violet-400/30 bg-violet-500/5 p-3 mb-3 text-sm">
      <button className="w-full flex items-center gap-2 font-medium" onClick={() => setOpen(!open)}><Lightbulb size={15} className="text-amber-300" /> AI editing suggestions
        <span className="ml-auto text-xs text-muted">{r.words ?? 0} words · {r.words_per_minute ?? 0}/min · {r.shots ?? 0} shot changes</span></button>
      {open && (<>
        <ul className="mt-2 space-y-1">
          {(r.suggestions ?? []).map((s, i) => <li key={i} className="flex gap-2 text-xs"><span className="text-muted tabular-nums w-9 shrink-0">{Math.round(s.confidence * 100)}%</span><span>{s.text}</span></li>)}
        </ul>
        {broll.length > 0 && (
          <div className="mt-2">
            <div className="text-xs text-muted mb-1 flex items-center gap-1"><Clapperboard size={12} /> B-roll ideas (long talking without a cut)</div>
            <div className="space-y-1 max-h-32 overflow-y-auto scroll-thin pr-1">
              {broll.map((m, i) => (
                <button key={i} onClick={() => seek(m.time, true)} className="w-full text-left text-xs rounded-lg bg-black/20 hover:bg-black/30 px-2 py-1">
                  <span className="tabular-nums text-muted">{tc(m.time)}–{tc(m.end ?? m.time)}</span> · <b>{m.keywords?.join(", ")}</b>
                  <span className="block text-faint truncate">“{m.text}”</span></button>
              ))}
            </div>
          </div>
        )}
        <p className="text-[11px] text-faint mt-2">Transcript: {r.model_id}{r.transcript_reused ? " (reused, not made again)" : ""}</p>
      </>)}
    </div>
  );
}
