import { BookA, Cpu, Download, FileAudio, FolderOpen, Heart, History, KeyRound, Layers, LayoutGrid, Library, Mic, MessagesSquare, Pencil, Play, Plus, RefreshCw, Scissors, Search, ShieldCheck, Square, Trash2, UserRound, Wand2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { GoToCaptionStudio } from "../components/GoToCaptionStudio";
import { Panel, PrimaryButton } from "../components/ui";
import { isActive, useJob } from "../hooks/useJob";
import { useToolStep } from "../lib/toolSteps";
import { Audio, Engine, mediaUrl, Voice, type AudioHistory, type AudioOut, type ElevenModel, type ElevenVoice, type Fx, type JobInfo, type LexItem, type SampleCheck, type Segment, type VoiceChoice, type VoiceProviders } from "../services/engine";
import { useApp } from "../stores/app";
type AppState = ReturnType<typeof useApp.getState>;
import { JobBar } from "./AIModels";
import { sendToAudioStudio } from "./AudioStudio";
import { btn, errText, ExportBox, FxRack, OUT_DEFAULT, tcs, Wave } from "./audio/shared";

type Tab = "home" | "speak" | "editor" | "dialogue" | "voices" | "clone" | "dictionary" | "history";
const TABS: { id: Tab; label: string; icon: typeof Mic; text: string }[] = [
  { id: "home", label: "Dashboard", icon: LayoutGrid, text: "" },
  { id: "speak", label: "Text to speech", icon: Mic, text: "Write a script and make it speak" },
  { id: "editor", label: "Voice editor", icon: Scissors, text: "Sentence by sentence: regenerate, compare takes, pauses, trim, speed" },
  { id: "dialogue", label: "Multi-speaker", icon: MessagesSquare, text: "Dialogue with a voice for each speaker" },
  { id: "voices", label: "Voice library", icon: Library, text: "Real voices you can use: local and ElevenLabs" },
  { id: "clone", label: "Voice cloning", icon: UserRound, text: "Your own voice (or with permission), checked recordings" },
  { id: "dictionary", label: "Pronunciation", icon: BookA, text: "How names, brands and abbreviations are said" },
  { id: "history", label: "History", icon: History, text: "Everything you generated: search, reuse, regenerate" },
];
/** Audio Studio → Voice Studio hand-over (a cleaned recording for cloning / analysis). */
const VOICE_INCOMING = "sx-voice-incoming";
export const sendToVoiceStudio = (item: { asset_id: string; path: string }) => localStorage.setItem(VOICE_INCOMING, JSON.stringify(item));
/** Expression directions Eleven v3 reads from the text. Other voices have no expression control. */
const EMOTIONS: [string, string][] = [["Happy", "happy"], ["Sad", "sad"], ["Angry", "angry"], ["Excited", "excited"], ["Calm", "calm"], ["Serious", "serious"],
  ["Emotional", "emotional"], ["Confident", "confident"], ["Dramatic", "dramatic"], ["Whisper", "whispers"], ["Storytelling", "storytelling"],
  ["Suspense", "suspenseful"], ["Documentary narration", "documentary narration"]];
const vkey = (v: VoiceChoice) => (v.provider === "local" ? `local|${v.model}|${v.voice ?? ""}` : `el|${v.voice}`);
const favs = (): string[] => { try { return JSON.parse(localStorage.getItem("sx-voice-favs") ?? "[]"); } catch { return []; } };
const waitJob = async (j: JobInfo): Promise<JobInfo> => { let x = j; while (isActive(x)) { await new Promise((r) => setTimeout(r, 700)); x = await Engine.job(x.id); } return x; };
const splitSentences = (t: string) => t.split(/(?<=[।.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);

/* ---------- what the user can choose: only voices that really exist ---------- */
type VoiceOpt = { key: string; choice: VoiceChoice; name: string; provider: string; gender?: string; accent?: string; language: string; description?: string;
  model?: string; preview?: string | null; category?: string; use?: string };
function useVoices() {
  const [prov, setProv] = useState<VoiceProviders | null>(null);
  const [el, setEl] = useState<{ voices: ElevenVoice[]; models: ElevenModel[]; error?: string } | null>(null);
  const load = async () => {
    try {
      const p = await Voice.providers(); setProv(p);
      if (p.elevenlabs.set) {
        try { const [voices, models] = await Promise.all([Voice.voices(), Voice.models()]); setEl({ voices, models }); }
        catch (e) { setEl({ voices: [], models: [], error: errText(e) }); }
      } else setEl(null);
    } catch { /* engine not up */ }
  };
  useEffect(() => { load(); }, []);
  const options = useMemo<VoiceOpt[]>(() => {
    const out: VoiceOpt[] = [];
    for (const m of prov?.local.models.filter((x) => x.verified) ?? [])
      for (const v of m.voices) {
        const c: VoiceChoice = { provider: "local", model: m.id, voice: v.id, label: m.voices.length > 1 ? v.name : m.name, params: {} };
        out.push({ key: vkey(c), choice: c, name: m.voices.length > 1 ? v.name : m.name, provider: "Local", gender: v.gender, accent: v.accent, language: m.languages.join(", "), model: m.name, description: m.quality });
      }
    for (const x of el?.voices ?? []) {
      const c: VoiceChoice = { provider: "elevenlabs", voice: x.id, label: x.name, model: el?.models[0]?.id ?? "", params: {} };
      out.push({ key: vkey(c), choice: c, name: x.name, provider: "ElevenLabs", gender: x.gender, accent: x.accent, language: x.language ?? "multilingual (by model)",
        description: x.description, preview: x.preview, category: x.category, use: x.use });
    }
    return out;
  }, [prov, el]);
  return { prov, el, options, reload: load };
}
type VS = ReturnType<typeof useVoices>;

function VoicePicker({ v, set, vs }: { v: VoiceChoice | null; set: (v: VoiceChoice) => void; vs: VS }) {
  const f = favs();
  const cur = v ? vs.options.find((o) => o.key === vkey(v)) : undefined;
  const opt = (o: VoiceOpt) => <option key={o.key} value={o.key}>{o.name}{o.category === "cloned" ? " (your clone)" : ""}{o.gender ? ` · ${o.gender}` : ""}{o.accent ? ` · ${o.accent}` : ""}</option>;
  return (
    <select value={cur?.key ?? ""} onChange={(e) => {
      const o = vs.options.find((x) => x.key === e.target.value);
      if (!o) return;
      set({ ...o.choice, model: o.choice.provider === "elevenlabs" && v?.provider === "elevenlabs" ? v.model : o.choice.model, params: v && v.provider === o.choice.provider ? v.params : {} });
    }} className="w-full bg-chip border border-line rounded-lg px-2 h-9 text-sm outline-none">
      <option value="">— choose a voice —</option>
      {f.length > 0 && <optgroup label="Favourites">{vs.options.filter((o) => f.includes(o.key)).map(opt)}</optgroup>}
      {vs.prov?.local.models.filter((m) => m.verified).map((m) => <optgroup key={m.id} label={`Local · ${m.name}`}>{vs.options.filter((o) => o.choice.model === m.id && o.provider === "Local").map(opt)}</optgroup>)}
      {vs.el?.voices.length ? <optgroup label="ElevenLabs (cloud, your account)">{vs.options.filter((o) => o.provider === "ElevenLabs").map(opt)}</optgroup> : null}
    </select>
  );
}

/** Only the controls the chosen provider / model really has; for the rest, say why there is none. */
function Controls({ v, set, vs }: { v: VoiceChoice; set: (v: VoiceChoice) => void; vs: VS }) {
  const p = v.params ?? {};
  const sp = (k: string, x: number | boolean) => set({ ...v, params: { ...p, [k]: x } });
  const row = (k: string, label: string, min: number, max: number, step: number, def: number, help?: string) => (
    <label key={k} className="flex items-center gap-2 text-xs" title={help}><span className="w-28 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={Number(p[k] ?? def)} onChange={(e) => sp(k, +e.target.value)} className="flex-1 accent-violet-500" />
      <span className="w-12 text-right tabular-nums">{Number(p[k] ?? def).toFixed(step < 1 ? 2 : 0)}</span></label>
  );
  const none = (what: string) => <p className="text-[10px] text-faint">{what}</p>;
  if (v.provider === "local") {
    const m = vs.prov?.local.models.find((x) => x.id === v.model);
    if (!m || !vs.prov) return null;
    return <div className="space-y-1.5">
      {Object.entries(vs.prov.local.controls).filter(([k]) => m.controls.includes(k)).map(([k, c]) => row(k, c.label, c.min, c.max, c.step, c.default, c.help))}
      {none(`Language: ${m.languages.join(", ")} · Accent: ${m.voices.find((x) => x.id === v.voice)?.accent ?? "—"} (fixed by the voice). Pitch, stability, style and emotion: this model has no such control — use the Pitch effect below for pitch. Volume: the loudness target in Export.`)}
    </div>;
  }
  const m = vs.el?.models.find((x) => x.id === v.model);
  return (
    <div className="space-y-1.5">
      <label className="flex items-center gap-2 text-xs"><span className="w-28 shrink-0 text-muted">Model</span>
        <select value={v.model} onChange={(e) => set({ ...v, model: e.target.value, language: null })} className="flex-1 bg-chip border border-line rounded-lg h-8 px-1">
          {vs.el?.models.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      {m && m.languages.length > 0 && <label className="flex items-center gap-2 text-xs"><span className="w-28 shrink-0 text-muted">Language</span>
        <select value={v.language ?? ""} onChange={(e) => set({ ...v, language: e.target.value || null })} className="flex-1 bg-chip border border-line rounded-lg h-8 px-1">
          <option value="">Automatic</option>{m.languages.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
      {m && !m.languages.some((l) => l.id === "bn") && <p className="text-[11px] text-amber-300">This model does not list Bengali. For Bengali choose a model that lists it.</p>}
      {row("stability", "Stability", 0, 1, 0.01, 0.5, "Lower = more expressive, higher = steadier")}
      {row("similarity", "Similarity", 0, 1, 0.01, 0.75, "How close to the original voice")}
      {m?.style ? row("style", "Style", 0, 1, 0.01, 0, "Exaggerates the voice's style (supported by this model)") : none("Style: not supported by this model.")}
      {row("speed", "Speed", 0.7, 1.2, 0.01, 1)}
      {m?.speaker_boost && <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-violet-500" checked={!!p.speaker_boost} onChange={(e) => sp("speaker_boost", e.target.checked)} /> Speaker boost</label>}
      {row("seed", "Take (seed)", 0, 9999, 1, 0)}
      {none("Accent comes from the voice. Pitch: ElevenLabs has no pitch control — use the Pitch effect.")}
      {m?.max_chars && <p className="text-[10px] text-faint">Long texts are split at sentences (this model takes {m.max_chars} characters at once).</p>}
    </div>
  );
}

/** Emotion & expression: Eleven v3 reads [tags]; everything else gets an honest explanation. */
function Emotions({ v, vs, insert }: { v: VoiceChoice | null; vs: VS; insert: (tag: string) => void }) {
  const ok = v?.provider === "elevenlabs" && !!vs.el?.models.find((x) => x.id === v.model)?.audio_tags;
  return (
    <div>
      <div className="flex flex-wrap gap-1">{EMOTIONS.map(([l, t]) => <button key={t} disabled={!ok} onClick={() => insert(`[${t}] `)} className="px-2 h-7 rounded-lg bg-chip border border-line text-xs disabled:opacity-40">{l}</button>)}</div>
      <p className="text-[11px] text-faint mt-2">{ok ? "Click to put the direction where your cursor is. Eleven v3 follows it for the words after it — how strongly depends on the voice."
        : "Only ElevenLabs' Eleven v3 model understands expression directions. The local voices and the other ElevenLabs models read text in one neutral style (they have no emotion setting), so nothing is faked here. Choose an ElevenLabs voice and the Eleven v3 model to use them."}</p>
    </div>
  );
}

/* ---------- a finished file: play it and send it on ---------- */
type Res = { output: string; asset_id: string | null; duration?: number; after?: { input_i: number }; project_id?: string; speakers?: { speaker: string; output: string; asset_id: string }[];
  timeline?: { line: number; speaker: string; start: number; duration: number }[] };
function Result({ r, go }: { r: Res; go: G }) {
  const [url, setUrl] = useState<string | undefined>();
  useEffect(() => { if (r.asset_id) Engine.asset(r.asset_id).then((a) => setUrl(mediaUrl(a.urls.original))).catch(() => {}); }, [r.asset_id]);
  return (
    <div className="rounded-xl bg-chip px-3 py-2 text-sm space-y-2">
      {url && <audio src={url} controls className="w-full h-9" />}
      <div className="text-xs text-muted break-all">{r.output}{r.after ? ` · ${r.after.input_i.toFixed(1)} LUFS` : ""}</div>
      {r.speakers?.length ? <div className="text-xs space-y-0.5">{r.speakers.map((s) => <div key={s.output} className="flex items-center gap-2"><span className="text-faint w-24 truncate">{s.speaker} alone</span><span className="truncate flex-1">{s.output}</span>
        {window.sx && <button onClick={() => window.sx!.showInFolder(s.output)}><FolderOpen size={12} /></button>}</div>)}</div> : null}
      <div className="flex flex-wrap gap-1.5">
        {window.sx && <button className={btn} onClick={() => window.sx!.showInFolder(r.output)}><FolderOpen size={13} /> Show</button>}
        {r.project_id && <button className={btn} onClick={() => { localStorage.setItem("sx-audio-project", r.project_id!); localStorage.setItem("sx-audio-mode", "mix"); go("audio-studio"); }}><Layers size={13} /> Open the tracks in Audio Studio</button>}
        {r.asset_id && !r.project_id && <button className={btn} onClick={() => { sendToAudioStudio({ asset_id: r.asset_id!, voice: true }); go("audio-studio"); }}><Layers size={13} /> Send to Audio Studio (mix)</button>}
        {r.asset_id && <button className={btn} title="EQ, compression, noise, loudness — the result comes back to Voice Studio's history" onClick={() => { localStorage.setItem("sx-audio-asset", r.asset_id!); localStorage.setItem("sx-audio-mode", "enhance"); go("audio-studio"); }}><Wand2 size={13} /> Process in Audio Studio</button>}
        <GoToCaptionStudio path={r.output} as="layer" />
      </div>
    </div>
  );
}

export function VoiceStudio() {
  const { notify, go } = useApp();
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem("sx-voice-tab") as Tab) || "home");
  useToolStep("voice-tab", tab, setTab, "home");
  useEffect(() => localStorage.setItem("sx-voice-tab", tab), [tab]);
  const vs = useVoices();
  const anyVoice = vs.options.length > 0;
  const [incoming, setIncoming] = useState<{ asset_id: string; path: string } | null>(null);
  useEffect(() => {
    const raw = localStorage.getItem(VOICE_INCOMING);
    if (raw) { localStorage.removeItem(VOICE_INCOMING); try { setIncoming(JSON.parse(raw)); setTab("clone"); } catch { /* */ } }
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold flex items-center gap-2 mr-2"><Mic size={18} className="text-violet-400" /> Voice Studio</span>
        {TABS.map((t) => <button key={t.id} onClick={() => setTab(t.id)} title={t.text} className={`px-3 h-9 rounded-xl border text-sm flex items-center gap-1.5 ${tab === t.id ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}><t.icon size={14} /> {t.label}</button>)}
      </div>
      {vs.prov && !anyVoice && !["voices", "home", "dictionary", "history"].includes(tab) && (
        <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm">No voice is ready yet. Install a local voice (Bengali / English) or add your ElevenLabs key in <button className="underline" onClick={() => setTab("voices")}>Voice library</button>.</div>
      )}
      {tab === "home" && <Home vs={vs} setTab={setTab} go={go} />}
      {tab === "speak" && <Speak vs={vs} notify={notify} go={go} setTab={setTab} />}
      {tab === "editor" && <Editor vs={vs} notify={notify} go={go} />}
      {tab === "dialogue" && <DialogueTab vs={vs} notify={notify} go={go} />}
      {tab === "voices" && <VoicesTab vs={vs} notify={notify} setTab={setTab} />}
      {tab === "clone" && <CloneTab vs={vs} notify={notify} incoming={incoming} />}
      {tab === "dictionary" && <Dictionary notify={notify} />}
      {tab === "history" && <HistoryTab go={go} setTab={setTab} notify={notify} />}
    </div>
  );
}
type N = AppState["notify"];
type G = AppState["go"];

/* ---------- dashboard ---------- */
function Home({ vs, setTab, go }: { vs: VS; setTab: (t: Tab) => void; go: G }) {
  const { prov, el } = vs;
  const [recent, setRecent] = useState<AudioHistory[]>([]);
  const [acct, setAcct] = useState<Awaited<ReturnType<typeof Voice.account>> | null>(null);
  useEffect(() => { Audio.history().then((h) => setRecent(h.filter((x) => x.module === "voice").slice(0, 5))).catch(() => {}); }, []);
  useEffect(() => { if (prov?.elevenlabs.set) Voice.account().then(setAcct).catch(() => setAcct(null)); }, [prov?.elevenlabs.set]);
  const local = prov?.local.models.filter((m) => m.verified) ?? [];
  const gpu = prov?.local.gpu;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <Panel title={<span className="flex items-center gap-2"><Cpu size={15} className="text-cyan-300" /> Local engine</span>}>
          {prov ? <div className="text-sm space-y-1">
            <div>{local.length ? `${local.length} voice model(s) ready: ${local.map((m) => m.name).join(", ")}` : "No local voice installed yet."}</div>
            <div className="text-xs text-muted">{gpu ? `${gpu.name} · VRAM ${(gpu.vram_used_mb / 1024).toFixed(1)} / ${(gpu.vram_total_mb / 1024).toFixed(1)} GB in use · GPU ${gpu.util}%` : "No NVIDIA GPU found — voices run on the CPU."}
              {" · "}{prov.local.torch_ready ? `PyTorch on ${prov.local.cuda ? "GPU" : "CPU"}` : "PyTorch not installed"}</div>
            <div className="text-[11px] text-faint">Works offline once installed. Each generation runs in its own process that closes afterwards, so no model stays in memory / VRAM.</div>
          </div> : <p className="text-sm text-faint">Engine not connected.</p>}
        </Panel>
        <Panel title={<span className="flex items-center gap-2"><KeyRound size={15} className="text-violet-300" /> Cloud provider: ElevenLabs</span>}>
          {prov?.elevenlabs.set ? <div className="text-sm space-y-1">
            <div>Connected · key {prov.elevenlabs.hint} · {el?.voices.length ?? 0} voices</div>
            {acct ? <div className="text-xs text-muted">Plan {acct.tier} · {acct.characters_used?.toLocaleString()} / {acct.characters_limit?.toLocaleString()} characters used{acct.resets ? ` · resets ${new Date(acct.resets * 1000).toLocaleDateString()}` : ""}</div>
              : el?.error ? <div className="text-xs text-rose-400">{el.error}</div> : null}
          </div> : <div className="text-sm text-muted">Not connected. <button className="underline" onClick={() => setTab("voices")}>Add your API key</button> to use ElevenLabs voices and cloning.</div>}
        </Panel>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[{ id: "speak" as Tab, label: "Create new voice-over", icon: Plus, text: "Start a new script" }, ...TABS.filter((t) => t.id !== "home")].map((t, i) => (
          <button key={i} onClick={() => setTab(t.id)} className="text-left rounded-2xl glass border border-line hover:border-violet-400 p-4">
            <t.icon size={20} className="text-violet-300" /><div className="font-medium mt-2">{t.label}</div><div className="text-xs text-muted mt-1">{t.text}</div>
          </button>
        ))}
      </div>
      <Panel title="Recent voices">
        {recent.length ? recent.map((x) => <div key={x.id} className="mb-2"><div className="text-xs text-muted mb-1">{x.voice ?? x.kind} · {x.at} · {(x.text ?? "").slice(0, 80)}</div><Result r={{ output: x.output, asset_id: x.asset_id ?? null, after: x.after }} go={go} /></div>)
          : <p className="text-sm text-faint">Nothing generated yet.</p>}
      </Panel>
    </div>
  );
}

/* ---------- text to speech ---------- */
function Speak({ vs, notify, go, setTab }: { vs: VS; notify: N; go: G; setTab: (t: Tab) => void }) {
  const { prov } = vs;
  const [text, setText] = useState(() => localStorage.getItem("sx-voice-text") ?? "");
  const [v, setV] = useState<VoiceChoice | null>(() => { try { return JSON.parse(localStorage.getItem("sx-voice-choice") ?? "null"); } catch { return null; } });
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, format: "mp3", lufs: -16 });
  const [chain, setChain] = useState<Fx[]>([]);
  const [prepared, setPrepared] = useState("");
  const [res, setRes] = useState<Res | null>(null);
  const [skip, setSkip] = useState<string[]>([]);
  const [compare, setCompare] = useState<VoiceChoice[]>([]);
  const [cmp, setCmp] = useState<{ label: string; url?: string; err?: string }[]>([]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const lang = v?.provider === "local" ? prov?.local.models.find((m) => m.id === v.model)?.language : v?.language;
  useEffect(() => {
    localStorage.setItem("sx-voice-text", text);
    const t = setTimeout(() => text.trim() && Voice.prepare(text, lang ?? null).then((r) => { setPrepared(r.text); setSkip(v?.provider === "local" ? r.unreadable : []); }).catch(() => {}), 500);
    return () => clearTimeout(t);
  }, [text, lang, v?.provider]);
  useEffect(() => { if (v) localStorage.setItem("sx-voice-choice", JSON.stringify(v)); }, [v]);
  useEffect(() => { const add = localStorage.getItem("sx-voice-use"); if (add) { try { setV(JSON.parse(add)); } catch { /* */ } setTimeout(() => localStorage.removeItem("sx-voice-use"), 0); } }, []);
  const valid = !!v && vs.options.some((o) => o.key === vkey(v));
  const [job, setJob] = useJob((j) => { if (j.status === "done") { setRes(j.result as never); notify("Voice ready", "success"); } else if (j.status === "failed") notify(`Voice failed: ${j.error}`, "error"); });
  const selection = () => { const t = ta.current; return t && t.selectionEnd > t.selectionStart ? text.slice(t.selectionStart, t.selectionEnd) : ""; };
  const run = async (what: string) => { try { setRes(null); setJob(await Voice.speak(what, v!, out, chain, v!.provider === "elevenlabs" ? v!.language : undefined)); } catch (e) { notify(errText(e), "error"); } };
  const insert = (s: string) => { const t = ta.current; const a = t?.selectionStart ?? text.length; setText(text.slice(0, a) + s + text.slice(a)); setTimeout(() => t?.focus(), 0); };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4 min-w-0">
        <Panel title="Script" action={<div className="flex gap-1">
          <button className={btn} title="Insert a pause" onClick={() => insert(" … ")}>+ pause</button>
          <button className={btn} disabled={!text.trim()} onClick={() => { localStorage.setItem("sx-voice-editor-text", text); if (v) localStorage.setItem("sx-voice-editor-voice", JSON.stringify(v)); setTab("editor"); }}><Scissors size={13} /> Sentence by sentence</button></div>}>
          <textarea ref={ta} value={text} onChange={(e) => setText(e.target.value)} rows={10} placeholder="এখানে লিখুন… / Type here…" className="w-full bg-chip border border-line rounded-xl p-3 text-base outline-none resize-y" style={{ fontFamily: "inherit" }} />
          <div className="flex justify-between text-[11px] text-faint mt-1"><span>{text.length} characters · {splitSentences(text).length} sentences</span><span>Numbers and abbreviations are read in the voice's language; your pronunciation dictionary is applied.</span></div>
          {skip.length > 0 && <p className="text-xs text-amber-300 mt-2">This voice can only read {lang === "bn" ? "Bengali letters" : "English letters"} and will skip: <b>{skip.join(", ")}</b>. Write them {lang === "bn" ? "in Bengali" : "in English"} or add them in Pronunciation.</p>}
          {prepared && prepared !== text.trim() && <details className="mt-2 text-xs"><summary className="cursor-pointer text-muted">What the voice will read</summary><p className="mt-1 whitespace-pre-wrap">{prepared}</p></details>}
        </Panel>
        <Panel title="Emotion & expression"><Emotions v={valid ? v : null} vs={vs} insert={insert} /></Panel>
        {res && <Panel title="Result"><Result r={res} go={go} /></Panel>}
        <Panel title="Compare voices" action={<span className="text-[11px] text-faint">The first sentence (or your selection) with each voice</span>}>
          {compare.map((c, i) => <div key={i} className="flex gap-2 mb-1"><div className="flex-1"><VoicePicker v={c} set={(x) => setCompare(compare.map((y, j) => (j === i ? x : y)))} vs={vs} /></div>
            <button className="text-faint hover:text-rose-400" onClick={() => setCompare(compare.filter((_, j) => j !== i))}><Trash2 size={13} /></button></div>)}
          <div className="flex gap-2 mt-1">
            {compare.length < 4 && <button className={btn} onClick={() => setCompare([...compare, ...(v ? [v] : [])].slice(0, 4))}><Plus size={13} /> Voice</button>}
            <button className={btn} disabled={!compare.length || !text.trim()} onClick={async () => {
              const line = selection() || splitSentences(text)[0];
              setCmp(compare.map((c) => ({ label: c.label ?? "" })));
              await Promise.all(compare.map(async (c, i) => {
                try {
                  const j = await waitJob(await Voice.segments("compare", [{ index: 900 + i, text: line }], c, c.provider === "elevenlabs" ? c.language : undefined));
                  if (j.status !== "done") throw new Error(j.error ?? j.status);
                  const s = (j.result as { segments: Segment[] }).segments[0];
                  const url = await Voice.segmentUrl(s.path);
                  setCmp((x) => x.map((y, k) => (k === i ? { ...y, url } : y)));
                } catch (e) { setCmp((x) => x.map((y, k) => (k === i ? { ...y, err: errText(e) } : y))); }
              }));
            }}><Play size={13} /> Compare</button>
          </div>
          {cmp.map((c, i) => <div key={i} className="flex items-center gap-2 mt-2 text-xs"><span className="w-32 truncate">{c.label}</span>{c.url ? <audio src={c.url} controls className="h-8 flex-1" /> : <span className="text-faint">{c.err ?? "making…"}</span>}</div>)}
        </Panel>
      </div>
      <div className="space-y-4">
        <Panel title="Voice">
          <VoicePicker v={valid ? v : null} set={setV} vs={vs} />
          {v && valid && <div className="mt-3"><Controls v={v} set={setV} vs={vs} /></div>}
          {v?.provider === "local" && valid && <p className="text-[11px] text-amber-300 mt-2">{prov?.local.models.find((m) => m.id === v.model)?.licence}</p>}
        </Panel>
        <Panel title="Voice effects (optional)"><FxRack compact chain={chain} setChain={(c) => setChain(typeof c === "function" ? c(chain) : c)} /></Panel>
        <Panel title="Export">
          <ExportBox out={out} setOut={setOut} />
          <div className="mt-3 space-y-2">
            <PrimaryButton disabled={!valid || !text.trim() || isActive(job)} onClick={() => run(text)}><Play size={15} /> Generate full script</PrimaryButton>
            <div className="flex gap-1.5">
              <button className={btn} disabled={!valid || isActive(job)} onClick={() => { const s = selection(); if (!s) notify("Select some text in the script first", "info"); else run(s); }}>Selected text</button>
              <button className={btn} disabled={!valid || isActive(job)} onClick={() => { const t = ta.current; const a = t?.selectionStart ?? 0; const s = splitSentences(text.slice(0, a + 1)).length - 1; const all = splitSentences(text); run(all[Math.max(0, s)] ?? all[0] ?? ""); }}>This sentence</button>
              <button className={btn} disabled={!valid || isActive(job)} onClick={() => { const a = ta.current?.selectionStart ?? 0; const paras = text.split(/\n\s*\n/); let n = 0; const p = paras.find((x) => (n += x.length + 2) > a) ?? paras[0]; run(p); }}>This paragraph</button>
            </div>
            {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- voice editor: every sentence its own takes ---------- */
type Row = { text: string; takes: Segment[]; pick: number; pause: number; gain: number; speed: number; pitch: number; fin: number; fout: number; trim0: number; trim1: number };
const newRow = (text: string): Row => ({ text, takes: [], pick: 0, pause: 0.35, gain: 0, speed: 1, pitch: 0, fin: 0, fout: 0, trim0: 0, trim1: 0 });
function Editor({ vs, notify, go }: { vs: VS; notify: N; go: G }) {
  const [session] = useState(() => localStorage.getItem("sx-voice-ed-session") ?? Math.random().toString(36).slice(2, 12));
  useEffect(() => localStorage.setItem("sx-voice-ed-session", session), [session]);
  const [rows, setRows] = useState<Row[]>(() => {
    const t = localStorage.getItem("sx-voice-editor-text");
    if (t) return splitSentences(t).map(newRow);
    try { return JSON.parse(localStorage.getItem("sx-voice-ed-rows") ?? "[]"); } catch { return []; }
  });
  const [v, setV] = useState<VoiceChoice | null>(() => { try { return JSON.parse(localStorage.getItem("sx-voice-editor-voice") ?? localStorage.getItem("sx-voice-choice") ?? "null"); } catch { return null; } });
  const [busy, setBusy] = useState<number[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, format: "wav", lufs: -16 });
  const [res, setRes] = useState<Res | null>(null);
  const [draft, setDraft] = useState("");
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => localStorage.setItem("sx-voice-ed-rows", JSON.stringify(rows)), [rows]);
  useEffect(() => { localStorage.removeItem("sx-voice-editor-text"); localStorage.removeItem("sx-voice-editor-voice"); }, []);
  const valid = !!v && vs.options.some((o) => o.key === vkey(v));
  const upd = (i: number, f: (r: Row) => Row) => setRows((rs) => rs.map((r, j) => (j === i ? f(r) : r)));
  const speak = async (idx: number[]) => {
    if (!valid) { notify("Choose a voice first", "info"); return; }
    setBusy((b) => [...b, ...idx]);
    try {
      const j = await waitJob(await Voice.segments(session, idx.map((i) => ({ index: i, text: rows[i].text })), v!, v!.provider === "elevenlabs" ? v!.language : undefined));
      if (j.status !== "done") throw new Error(j.error ?? j.status);
      for (const s of (j.result as { segments: Segment[] }).segments) upd(s.index, (r) => ({ ...r, takes: [...r.takes, s], pick: r.takes.length }));
    } catch (e) { notify(errText(e), "error"); } finally { setBusy((b) => b.filter((x) => !idx.includes(x))); }
  };
  const play = async (s: Segment) => { const a = player.current!; a.src = await Voice.segmentUrl(s.path); a.play(); };
  const autoTrim = (r: Row): Row => {
    const s = r.takes[r.pick]; if (!s?.peaks.length) return r;
    const th = Math.max(...s.peaks) * 0.06; const n = s.peaks.length; const per = s.duration / n;
    const a = s.peaks.findIndex((p) => p > th); const b = n - 1 - [...s.peaks].reverse().findIndex((p) => p > th);
    return { ...r, trim0: Math.max(0, (a - 1) * per), trim1: Math.max(0, (n - b - 2) * per) };
  };
  const [job, setJob] = useJob((j) => { if (j.status === "done") { setRes(j.result as never); notify("Joined voice ready", "success"); } else if (j.status === "failed") notify(`Failed: ${j.error}`, "error"); });
  const ready = rows.length > 0 && rows.every((r) => r.takes.length);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
      <audio ref={player} className="hidden" />
      <div className="space-y-3 min-w-0">
        <Panel title="Sentences" action={<div className="flex gap-1">
          <button className={btn} disabled={!rows.length || !valid || busy.length > 0} onClick={() => speak(rows.map((_, i) => i).filter((i) => !rows[i].takes.length))}><Play size={13} /> Speak missing</button>
          <button className={btn} onClick={() => { if (rows.length && !confirm("Start a new script? (the takes stay in the history folder)")) return; setRows([]); setRes(null); }}><Plus size={13} /> New</button></div>}>
          {rows.length === 0 && <div className="space-y-2">
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={6} placeholder="Paste a script — it is split into sentences" className="w-full bg-chip border border-line rounded-xl p-3 outline-none" />
            <button className={btn} disabled={!draft.trim()} onClick={() => setRows(splitSentences(draft).map(newRow))}><Scissors size={13} /> Split into sentences</button></div>}
          {rows.map((r, i) => {
            const s = r.takes[r.pick];
            return (
              <div key={i} className="rounded-xl bg-chip/60 border border-line p-2 mb-2">
                <div className="flex items-start gap-2">
                  <span className="text-xs text-faint w-6 pt-1.5">{i + 1}</span>
                  <textarea value={r.text} rows={1} onChange={(e) => upd(i, (x) => ({ ...x, text: e.target.value }))} className="flex-1 bg-transparent outline-none text-sm resize-y min-h-8 pt-1" title="Edit the text, then Regenerate (replace this segment). Put | where you want to split." />
                  <button className={btn} disabled={busy.includes(i) || !valid} onClick={() => speak([i])} title="Make a new take (older takes are kept)"><RefreshCw size={13} className={busy.includes(i) ? "animate-spin" : ""} /> {r.takes.length ? "Regenerate" : "Speak"}</button>
                </div>
                {s && <div className="flex items-center gap-2 mt-1 pl-8">
                  <button className="text-violet-300" onClick={() => play(s)}><Play size={14} /></button>
                  <div className="flex-1 h-8 rounded bg-black/30 overflow-hidden relative"><Wave peaks={s.peaks} height={32} />
                    <div className="absolute inset-y-0 left-0 bg-black/60" style={{ width: `${(r.trim0 / s.duration) * 100}%` }} /><div className="absolute inset-y-0 right-0 bg-black/60" style={{ width: `${(r.trim1 / s.duration) * 100}%` }} /></div>
                  <select value={r.pick} onChange={(e) => upd(i, (x) => ({ ...x, pick: +e.target.value }))} className="bg-chip border border-line rounded h-7 text-xs" title="Compare versions: every take is kept">
                    {r.takes.map((t, k) => <option key={k} value={k}>Take {k + 1} · {t.voice} · {t.duration.toFixed(1)} s</option>)}</select>
                  <button className={btn} onClick={() => setOpen(open === i ? null : i)}><Pencil size={12} /></button>
                </div>}
                {open === i && s && <div className="grid grid-cols-2 gap-x-4 gap-y-1 pl-8 mt-2 text-xs">
                  {([["pause", "Pause after", 0, 3, 0.05, "s"], ["gain", "Volume", -24, 12, 0.5, "dB"], ["speed", "Speed", 0.5, 2, 0.01, "×"], ["pitch", "Pitch", -12, 12, 0.5, "st"],
                     ["fin", "Fade in", 0, 2, 0.01, "s"], ["fout", "Fade out", 0, 2, 0.01, "s"], ["trim0", "Trim start", 0, s.duration / 2, 0.01, "s"], ["trim1", "Trim end", 0, s.duration / 2, 0.01, "s"]] as const).map(([k, l, a, b, st, u]) => (
                    <label key={k} className="flex items-center gap-2"><span className="w-20 text-muted">{l}</span><input type="range" min={a} max={b} step={st} value={r[k]} onChange={(e) => upd(i, (x) => ({ ...x, [k]: +e.target.value }))} className="flex-1 accent-violet-500" /><span className="w-12 text-right">{r[k].toFixed(2)} {u}</span></label>))}
                  <div className="col-span-2 flex gap-1 mt-1">
                    <button className={btn} onClick={() => upd(i, autoTrim)} title="Cuts the silence at the start and end of this take">Remove silence</button>
                    {i < rows.length - 1 && <button className={btn} onClick={() => setRows((rs) => [...rs.slice(0, i), newRow(`${rs[i].text} ${rs[i + 1].text}`), ...rs.slice(i + 2)])} title="Joins the text with the next sentence (speak again after)">Merge with next</button>}
                    {r.text.includes("|") && <button className={btn} onClick={() => setRows((rs) => [...rs.slice(0, i), ...rs[i].text.split("|").map((x) => newRow(x.trim())).filter((x) => x.text), ...rs.slice(i + 1)])}>Split at |</button>}
                    <button className={btn} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Trash2 size={12} /> Delete</button>
                  </div>
                </div>}
              </div>
            );
          })}
        </Panel>
        {res && <Panel title="Result"><Result r={res} go={go} /></Panel>}
      </div>
      <div className="space-y-4">
        <Panel title="Voice"><VoicePicker v={valid ? v : null} set={setV} vs={vs} />{v && valid && <div className="mt-3"><Controls v={v} set={setV} vs={vs} /></div>}
          <p className="text-[11px] text-faint mt-2">A regenerated sentence uses the voice chosen here, so you can also replace one sentence with another voice.</p></Panel>
        <Panel title="Join & export">
          <ExportBox out={out} setOut={setOut} />
          <div className="mt-3 space-y-2">
            <PrimaryButton disabled={!ready || isActive(job)} onClick={async () => {
              try {
                setRes(null);
                setJob(await Voice.build(rows.map((r) => ({ path: r.takes[r.pick].path, pause_after: r.pause, gain_db: r.gain, speed: r.speed, pitch: r.pitch, fade_in: r.fin, fade_out: r.fout, trim_start: r.trim0, trim_end: r.trim1 })),
                  out, out.name || "Voice edit", rows.map((r) => r.text).join(" ")));
              } catch (e) { notify(errText(e), "error"); }
            }}><Layers size={15} /> Join & export</PrimaryButton>
            {!ready && rows.length > 0 && <p className="text-[11px] text-faint">Every sentence needs at least one take.</p>}
            {job && isActive(job) && <JobBar j={job} />}
            <p className="text-[11px] text-faint">Takes are never overwritten. The joined file is a new file and also an Audio Studio mix (one clip per sentence) you can keep editing.</p>
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- multi-speaker dialogue ---------- */
function DialogueTab({ vs, notify, go }: { vs: VS; notify: N; go: G }) {
  const [script, setScript] = useState(() => localStorage.getItem("sx-voice-dialogue") ?? "Speaker 1: Where are you going?\nSpeaker 2: I am going to the market.\nSpeaker 1: When will you return?\nSpeaker 2: Before evening.");
  const [speakers, setSpeakers] = useState<Record<string, VoiceChoice>>(() => { try { return JSON.parse(localStorage.getItem("sx-voice-speakers") ?? "{}"); } catch { return {}; } });
  const [vol, setVol] = useState<Record<string, number>>({});
  const [pauses, setPauses] = useState<Record<number, number>>({});
  const [sel, setSel] = useState<number[]>([]);
  const [stems, setStems] = useState(true);
  const [gap, setGap] = useState(0.35);
  const [name, setName] = useState("Dialogue");
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, format: "wav", lufs: -16 });
  const [res, setRes] = useState<Res | null>(null);
  useEffect(() => { localStorage.setItem("sx-voice-dialogue", script); }, [script]);
  useEffect(() => { localStorage.setItem("sx-voice-speakers", JSON.stringify(speakers)); }, [speakers]);
  const lines = useMemo(() => script.split("\n").map((l) => l.match(/^\s*([^:：]{1,40})[:：]\s*(.+)$/)).filter(Boolean).map((m) => ({ speaker: m![1].trim(), text: m![2].trim() })), [script]);
  const names = [...new Set(lines.map((l) => l.speaker))];
  const [job, setJob] = useJob((j) => { if (j.status === "done") { setRes(j.result as never); setSel([]); notify("Dialogue ready", "success"); } else if (j.status === "failed") notify(`Dialogue failed: ${j.error}`, "error"); });
  const setLineEmotion = (i: number, tag: string) => {
    const all = script.split("\n"); let n = -1;
    setScript(all.map((l) => { if (/^\s*([^:：]{1,40})[:：]\s*(.+)$/.test(l)) n++; if (n !== i || !/[:：]/.test(l)) return l;
      const [who, ...rest] = l.split(/[:：]/); const txt = rest.join(":").replace(/^\s*\[[^\]]+\]\s*/, ""); return `${who}: ${tag ? `[${tag}] ` : ""}${txt.trim()}`; }).join("\n"));
  };
  const tags = (sp: string) => { const c = speakers[sp]; return c?.provider === "elevenlabs" && !!vs.el?.models.find((x) => x.id === c.model)?.audio_tags; };
  const total = res?.timeline?.length ? Math.max(...res.timeline.map((t) => t.start + t.duration)) : 0;
  const generate = async (regen: number[] = []) => {
    try { setRes(null); setJob(await Voice.dialogue(lines.map((l, i) => ({ ...l, pause: pauses[i] ?? null })), Object.fromEntries(names.map((n) => [n, speakers[n]])), out, gap, name, vol, stems, regen)); }
    catch (e) { notify(errText(e), "error"); }
  };
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4 min-w-0">
        <Panel title="Script" action={<span className="text-xs text-faint">One line each: Name: text</span>}>
          <textarea value={script} onChange={(e) => setScript(e.target.value)} rows={8} className="w-full bg-chip border border-line rounded-xl p-3 outline-none resize-y" />
        </Panel>
        <Panel title="Lines, timing & emotion">
          {lines.map((l, i) => (
            <div key={i} className="flex items-center gap-2 text-xs py-1 border-b border-line/50">
              <input type="checkbox" className="accent-violet-500" checked={sel.includes(i)} onChange={(e) => setSel(e.target.checked ? [...sel, i] : sel.filter((x) => x !== i))} title="Select to regenerate" />
              <span className="w-20 truncate font-medium">{l.speaker}</span><span className="flex-1 truncate">{l.text}</span>
              <select disabled={!tags(l.speaker)} title={tags(l.speaker) ? "Emotion for this line (Eleven v3)" : "This speaker's voice has no emotion control (only ElevenLabs Eleven v3 has)"} value={(l.text.match(/^\[([^\]]+)\]/) ?? [])[1] ?? ""} onChange={(e) => setLineEmotion(i, e.target.value)} className="bg-chip border border-line rounded h-7 w-28 disabled:opacity-40">
                <option value="">neutral</option>{EMOTIONS.map(([lb, t]) => <option key={t} value={t}>{lb}</option>)}</select>
              <label className="flex items-center gap-1" title="Pause after this line"><input type="number" min={0} max={5} step={0.05} value={pauses[i] ?? gap} onChange={(e) => setPauses({ ...pauses, [i]: +e.target.value })} className="w-14 bg-chip border border-line rounded h-7 px-1" />s</label>
            </div>
          ))}
          <div className="flex gap-2 mt-2"><button className={btn} disabled={!sel.length || isActive(job) || !res} onClick={() => generate(sel)}><RefreshCw size={13} /> Regenerate selected ({sel.length})</button>
            <span className="text-[11px] text-faint self-center">Lines you did not change are reused, so only the selected / edited lines are spoken again.</span></div>
        </Panel>
        {res?.timeline && <Panel title="Speaker timeline">
          {names.map((n) => <div key={n} className="flex items-center gap-2 mb-1 text-xs"><span className="w-20 truncate">{n}</span><div className="relative flex-1 h-6 rounded bg-black/30">
            {res.timeline!.filter((t) => t.speaker === n).map((t) => <div key={t.line} title={`${lines[t.line]?.text} (${tcs(t.start)})`} className="absolute inset-y-0.5 rounded grad-accent" style={{ left: `${(t.start / total) * 100}%`, width: `${(t.duration / total) * 100}%` }} />)}</div></div>)}
          <div className="text-[11px] text-faint">{tcs(total)} in total</div>
        </Panel>}
        {res && <Panel title="Result"><Result r={res} go={go} /></Panel>}
      </div>
      <div className="space-y-4">
        <Panel title="Speakers">
          {names.length === 0 && <p className="text-xs text-faint">Write lines like “Rafi: hello”.</p>}
          {names.map((n) => (
            <div key={n} className="mb-3"><div className="text-sm font-medium mb-1">{n}</div>
              <VoicePicker v={speakers[n] ?? null} set={(v) => setSpeakers((s) => ({ ...s, [n]: v }))} vs={vs} />
              <label className="flex items-center gap-2 text-xs mt-1"><span className="text-muted w-14">Volume</span><input type="range" min={-24} max={12} step={0.5} value={vol[n] ?? 0} onChange={(e) => setVol({ ...vol, [n]: +e.target.value })} className="flex-1 accent-violet-500" /><span className="w-12 text-right">{(vol[n] ?? 0).toFixed(1)} dB</span></label>
              {speakers[n] && <details className="mt-1"><summary className="text-xs text-muted cursor-pointer">Settings</summary><div className="mt-1"><Controls v={speakers[n]} set={(v) => setSpeakers((s) => ({ ...s, [n]: v }))} vs={vs} /></div></details>}
            </div>
          ))}
          <label className="flex items-center gap-2 text-xs"><span className="text-muted w-28">Default pause</span><input type="range" min={0} max={2} step={0.05} value={gap} onChange={(e) => setGap(+e.target.value)} className="flex-1 accent-violet-500" /><span className="w-10 text-right">{gap.toFixed(2)} s</span></label>
        </Panel>
        <Panel title="Export">
          <input value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-chip border border-line rounded-lg px-2 h-8 text-sm mb-2" />
          <ExportBox out={out} setOut={setOut} />
          <label className="flex items-center gap-2 text-xs mt-2"><input type="checkbox" className="accent-violet-500" checked={stems} onChange={(e) => setStems(e.target.checked)} /> Also export each speaker alone (same timing)</label>
          <div className="mt-3 space-y-2">
            <PrimaryButton disabled={!lines.length || names.some((n) => !speakers[n]) || isActive(job)} onClick={() => generate()}><MessagesSquare size={15} /> Generate dialogue</PrimaryButton>
            {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- voice library & providers ---------- */
function VoicesTab({ vs, notify, setTab }: { vs: VS; notify: N; setTab: (t: Tab) => void }) {
  const { prov, el, reload } = vs;
  const [key, setKey] = useState("");
  const [gpu, setGpu] = useState<boolean | null>(null);
  const [q, setQ] = useState("");
  const [gender, setGender] = useState("all");
  const [provider, setProvider] = useState("all");
  const [onlyFav, setOnlyFav] = useState(false);
  const [fv, setFv] = useState(favs);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [job, setJob] = useJob((j) => { if (j.status === "done") { notify("Voice installed and tested", "success"); reload(); } else if (j.status === "failed") notify(`Install failed: ${j.error}`, "error"); });
  if (!prov) return null;
  const useGpu = gpu ?? prov.local.cuda_available;
  const toggleFav = (k: string) => { const n = fv.includes(k) ? fv.filter((x) => x !== k) : [...fv, k]; setFv(n); localStorage.setItem("sx-voice-favs", JSON.stringify(n)); };
  const shown = vs.options.filter((o) => (gender === "all" || o.gender === gender) && (provider === "all" || o.provider === provider) && (!onlyFav || fv.includes(o.key))
    && `${o.name} ${o.description ?? ""} ${o.accent ?? ""} ${o.use ?? ""} ${o.language}`.toLowerCase().includes(q.toLowerCase()));
  const preview = async (o: VoiceOpt) => {
    const a = audio.current!;
    if (playing === o.key) { a.pause(); setPlaying(null); return; }
    if (o.preview) { a.src = o.preview; a.play(); setPlaying(o.key); return; }
    setPlaying(o.key);
    try {
      const m = prov.local.models.find((x) => x.id === o.choice.model);
      const j = await waitJob(await Voice.segments("preview", [{ index: 950, text: m?.language === "bn" ? "আমি আপনার ভিডিওর জন্য কথা বলতে পারি।" : `Hi, I am ${o.name.split(" ")[0]}. I can narrate your next video.` }], o.choice));
      if (j.status !== "done") throw new Error(j.error ?? "failed");
      a.src = await Voice.segmentUrl((j.result as { segments: Segment[] }).segments[0].path); a.play();
    } catch (e) { notify(errText(e), "error"); setPlaying(null); }
  };
  return (
    <div className="space-y-4">
      <Panel title={<span className="flex items-center gap-2"><Library size={16} className="text-violet-400" /> Voice library <span className="text-xs text-faint font-normal">only voices that really work on this PC or in your ElevenLabs account</span></span>}>
        <audio ref={audio} onEnded={() => setPlaying(null)} className="hidden" />
        <div className="flex flex-wrap gap-2 mb-3">
          <div className="relative flex-1 min-w-48"><Search size={14} className="absolute left-2.5 top-2.5 text-faint" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search: deep, narrator, news, British…" className="w-full bg-chip border border-line rounded-lg pl-8 h-9 text-sm outline-none" /></div>
          {[["all", "All"], ["male", "Male"], ["female", "Female"]].map(([g, l]) => <button key={g} className={`${btn} ${gender === g ? "border-violet-400" : ""}`} onClick={() => setGender(g)}>{l}</button>)}
          <select value={provider} onChange={(e) => setProvider(e.target.value)} className="bg-chip border border-line rounded-lg h-8 text-xs px-1"><option value="all">All providers</option><option>Local</option><option>ElevenLabs</option></select>
          <button className={`${btn} ${onlyFav ? "border-rose-400" : ""}`} onClick={() => setOnlyFav(!onlyFav)}><Heart size={13} /> Favourites</button>
          {el && <button className={btn} onClick={reload} title="Sync voices from ElevenLabs"><RefreshCw size={13} /> Sync</button>}
        </div>
        {shown.length === 0 ? <p className="text-sm text-faint">{vs.options.length ? "No voice matches." : "No voices yet — install a local voice or connect ElevenLabs below."}</p> : (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((o) => (
              <div key={o.key} className="rounded-xl bg-chip border border-line p-3 text-sm">
                <div className="flex items-center gap-2"><button className="text-violet-300" onClick={() => preview(o)}>{playing === o.key ? <Square size={15} /> : <Play size={15} />}</button>
                  <span className="font-medium flex-1 truncate">{o.name}</span>
                  <button onClick={() => toggleFav(o.key)}><Heart size={14} className={fv.includes(o.key) ? "fill-rose-400 text-rose-400" : "text-faint"} /></button></div>
                <div className="text-xs text-muted mt-1">{[o.gender, o.accent, o.use, o.category === "cloned" ? "your clone" : o.category].filter(Boolean).join(" · ")}</div>
                {o.description && <div className="text-[11px] text-faint mt-0.5 line-clamp-2">{o.description}</div>}
                <div className="text-[11px] text-faint mt-1">{o.provider}{o.model ? ` · ${o.model}` : ""} · {o.language}</div>
                <div className="text-[10px] text-faint truncate" title="Voice ID">ID {o.choice.provider === "local" ? `${o.choice.model}/${o.choice.voice}` : o.choice.voice}</div>
                <div className="flex items-center gap-2 mt-2"><span className="text-[11px] text-emerald-300 flex items-center gap-1 flex-1"><ShieldCheck size={11} /> available</span>
                  <button className={btn} onClick={() => { localStorage.setItem("sx-voice-use", JSON.stringify(o.choice)); setTab("speak"); }}><Plus size={12} /> Use in script</button></div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Local voice models (free, offline)" action={<span className="text-[11px] text-faint">{prov.local.gpu ? `${prov.local.gpu.name} · ${(prov.local.gpu.vram_used_mb / 1024).toFixed(1)}/${(prov.local.gpu.vram_total_mb / 1024).toFixed(1)} GB VRAM` : "CPU only"}</span>}>
          <div className="space-y-2">
            {prov.local.models.map((m) => (
              <div key={m.id} className="rounded-xl bg-chip px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex-1 min-w-0 font-medium">{m.name}</div>
                  {m.verified ? <>
                    <button className={btn} disabled={isActive(job)} title="Test it again with a sentence" onClick={async () => { try { setJob(await Voice.install(m.id, useGpu)); } catch (e) { notify(errText(e), "error"); } }}><ShieldCheck size={13} /> Verify</button>
                    <button className={btn} onClick={async () => { if (confirm(`Remove ${m.name}?`)) { await Voice.removeLocal(m.id).catch((e) => notify(errText(e), "error")); reload(); } }}><Trash2 size={13} /> Remove</button></>
                    : <button className={btn} disabled={isActive(job)} onClick={async () => { try { setJob(await Voice.install(m.id, useGpu)); } catch (e) { notify(errText(e), "error"); } }}><Download size={13} /> Install</button>}
                </div>
                <div className="grid grid-cols-2 gap-x-3 text-[11px] text-muted mt-1">
                  <span>Languages: {m.languages.join(", ")}</span><span>Voices: {m.voices.length} ({m.voices.filter((x) => x.gender === "male").length} male, {m.voices.filter((x) => x.gender === "female").length} female)</span>
                  <span>Quality: {m.quality}</span><span>Download ≈{m.size_mb} MB</span><span>RAM {m.ram} · VRAM {m.vram}</span><span>Offline: {m.offline ? "yes, after install" : "no"}</span>
                  <span className="col-span-2">Controls: {m.controls.join(", ")}</span>
                </div>
                <div className="text-[11px] text-amber-300">{m.licence}</div>
                {m.verified && <div className="text-[11px] text-emerald-300 flex items-center gap-1"><ShieldCheck size={11} /> Installed and tested {m.verified_at}</div>}
              </div>
            ))}
            {!prov.local.torch_ready && (
              <div className="text-xs space-y-1 pt-1">
                <div className="text-muted">For the Bengali / English MMS voices (PyTorch):</div>
                <label className="flex items-center gap-2"><input type="radio" className="accent-violet-500" checked={useGpu} disabled={!prov.local.cuda_available} onChange={() => setGpu(true)} /> NVIDIA GPU (≈3 GB){!prov.local.cuda_available && " — no NVIDIA GPU found"}</label>
                <label className="flex items-center gap-2"><input type="radio" className="accent-violet-500" checked={!useGpu} onChange={() => setGpu(false)} /> CPU only (≈250 MB)</label>
                <p className="text-faint">If the GPU is not usable, the voice runs on the CPU automatically. Kokoro always runs on the CPU (it is fast enough).</p>
              </div>
            )}
            {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
            <details className="text-[11px] text-faint"><summary className="cursor-pointer">Models we checked and did not add</summary>{prov.local.evaluated.map((x) => <p key={x.name}><b>{x.name}</b>: {x.why}</p>)}</details>
          </div>
        </Panel>

        <Panel title="ElevenLabs (cloud)" action={<KeyRound size={14} className="text-muted" />}>
          {prov.elevenlabs.set ? (
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2">Key saved <span className="text-faint">{prov.elevenlabs.hint}</span> <span className="text-[11px] text-emerald-300">encrypted with your Windows account</span>
                <button className="text-xs underline text-muted ml-auto" onClick={async () => { await Voice.deleteKey(); reload(); }}>Remove key</button></div>
              {el?.error && <p className="text-xs text-rose-400">{el.error}</p>}
              <p className="text-xs text-muted">{el?.voices.length ?? 0} voices · {el?.models.length ?? 0} models synced. Busy / rate-limited requests are retried automatically.</p>
            </div>
          ) : (
            <form className="space-y-2 text-sm" onSubmit={async (e) => { e.preventDefault(); try { await Voice.setKey(key); setKey(""); notify("Key checked with ElevenLabs and saved", "success"); reload(); } catch (er) { notify(errText(er), "error"); } }}>
              <p className="text-xs text-muted">Paste your API key from elevenlabs.io ▸ Profile ▸ API keys. It is checked with ElevenLabs, then saved encrypted with your Windows account on this PC only — never shown again, never uploaded anywhere else.</p>
              {prov.elevenlabs.error && <p className="text-xs text-amber-300">{prov.elevenlabs.error}</p>}
              <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk_…" autoComplete="off" className="w-full bg-chip border border-line rounded-lg px-3 h-9 outline-none" />
              <PrimaryButton type="submit" disabled={!key.trim()}><KeyRound size={14} /> Save key</PrimaryButton>
            </form>
          )}
        </Panel>
      </div>
    </div>
  );
}

/* ---------- cloning, with checks and consent ---------- */
function CloneTab({ vs, notify, incoming }: { vs: VS; notify: N; incoming: { asset_id: string; path: string } | null }) {
  const [name, setName] = useState("");
  const [speaker, setSpeaker] = useState("");
  const [paths, setPaths] = useState<string[]>(() => (incoming ? [incoming.path] : []));
  const [checks, setChecks] = useState<Record<string, SampleCheck | "…" | string>>({});
  const [own, setOwn] = useState(false);
  const [noImp, setNoImp] = useState(false);
  const [noise, setNoise] = useState(false);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: string; name: string } | null>(null);
  const [test, setTest] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<Awaited<ReturnType<typeof Voice.clones>>>([]);
  const loadProfiles = () => Voice.clones().then(setProfiles).catch(() => {});
  useEffect(() => { loadProfiles(); }, []);
  const check = async (p: string) => { setChecks((c) => ({ ...c, [p]: "…" })); try { const r = await Voice.sampleCheck(p); setChecks((c) => ({ ...c, [p]: r })); } catch (e) { setChecks((c) => ({ ...c, [p]: errText(e) })); } };
  useEffect(() => { paths.filter((p) => !checks[p]).forEach(check); }, [paths]);
  const total = paths.reduce((s, p) => s + (typeof checks[p] === "object" ? (checks[p] as SampleCheck).duration : 0), 0);
  const bad = paths.some((p) => typeof checks[p] === "object" && !(checks[p] as SampleCheck).ok);
  const el = vs.prov?.elevenlabs.set;
  const cloned = vs.el?.voices.filter((x) => x.category === "cloned") ?? [];
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4">
        {incoming && <div className="rounded-xl border border-cyan-400/40 bg-cyan-500/10 px-4 py-2 text-sm">From Audio Studio: <b>{incoming.path.split(/[\\/]/).pop()}</b> was added as a sample and is being checked below.</div>}
        <Panel title="1–8 · New voice profile (cloud: ElevenLabs Instant Voice Cloning)">
          {!el ? <p className="text-sm text-muted">Cloud cloning needs your ElevenLabs key (Voice library ▸ ElevenLabs). You can still check recordings here.</p> : null}
          <div className="grid gap-3 md:grid-cols-2 text-sm mt-2">
            <label className="space-y-1"><span className="text-xs text-muted">Voice name</span><input value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-chip border border-line rounded-lg px-3 h-9" /></label>
            <label className="space-y-1"><span className="text-xs text-muted">Whose voice is it? (speaker's name)</span><input value={speaker} onChange={(e) => setSpeaker(e.target.value)} className="w-full bg-chip border border-line rounded-lg px-3 h-9" /></label>
            <div className="md:col-span-2 space-y-1">
              <div className="text-xs text-muted">Recordings of that voice — each is checked (format, length, background noise, clipping)</div>
              {paths.map((p, i) => { const c = checks[p]; return (
                <div key={p} className="rounded-lg bg-chip px-2 py-1.5 text-xs">
                  <div className="flex items-center gap-2"><FileAudio size={13} /><span className="flex-1 truncate">{p}</span><button onClick={() => setPaths(paths.filter((_, j) => j !== i))} className="text-faint hover:text-rose-400"><Trash2 size={12} /></button></div>
                  {c === "…" ? <div className="text-faint">checking…</div> : typeof c === "string" ? <div className="text-rose-400">{c}</div> : c ? <div className="mt-1">
                    <div className="text-faint">{c.codec} · {c.sample_rate} Hz · {c.channels === 1 ? "mono" : `${c.channels} ch`} · {tcs(c.duration)}{c.integrated != null ? ` · ${c.integrated.toFixed(1)} LUFS` : ""}</div>
                    {c.notes.map((n, k) => <div key={k} className={n.level === "ok" ? "text-emerald-300" : n.level === "warn" ? "text-amber-300" : "text-rose-400"}>{n.text}</div>)}</div> : null}
                </div>); })}
              <button className={btn} onClick={async () => { if (!window.sx) { notify("Choosing files works in the desktop app", "info"); return; } const f = await window.sx.pickFiles(); if (f?.length) setPaths([...new Set([...paths, ...f])]); }}><Plus size={13} /> Add recordings…</button>
              {paths.length > 0 && <div className="text-[11px] text-faint">{tcs(total)} in total (1–3 minutes of clean speech is best).{bad && " Some recordings have problems — clean them in Audio Studio (Noise removal), then send them back here."}</div>}
            </div>
            <div className="md:col-span-2 rounded-xl border border-amber-400/40 bg-amber-500/5 p-3 space-y-2 text-xs">
              <label className="flex items-start gap-2"><input type="checkbox" className="accent-violet-500 mt-0.5" checked={own} onChange={(e) => setOwn(e.target.checked)} /> This is my own voice, or I have the speaker's clear permission to clone it.</label>
              <label className="flex items-start gap-2"><input type="checkbox" className="accent-violet-500 mt-0.5" checked={noImp} onChange={(e) => setNoImp(e.target.checked)} /> I will not use it to impersonate anyone, deceive people or make them believe the speaker said something they did not.</label>
              <p className="text-faint">Your confirmation is saved with the date in your data folder. ElevenLabs' own terms also apply.</p>
            </div>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-violet-500" checked={noise} onChange={(e) => setNoise(e.target.checked)} /> Let ElevenLabs remove background noise</label>
            <div className="md:col-span-2"><PrimaryButton disabled={!el || busy || !name.trim() || !speaker.trim() || !paths.length || !own || !noImp} onClick={async () => {
              setBusy(true);
              try { const r = await Voice.clone(name, paths, { speaker, own_voice_or_permission: own, no_impersonation: noImp }, "", noise); setMade({ id: r.voice_id, name }); notify("Voice created in your ElevenLabs account", "success"); vs.reload(); loadProfiles(); }
              catch (e) { notify(errText(e), "error"); } finally { setBusy(false); }
            }}><UserRound size={15} /> {busy ? "Uploading…" : "Create voice"}</PrimaryButton></div>
          </div>
        </Panel>
        {made && <Panel title="9–10 · Test sentence">
          <button className={btn} onClick={async () => {
            setTest("…");
            try {
              const c: VoiceChoice = { provider: "elevenlabs", voice: made.id, label: made.name, model: vs.el?.models.find((m) => m.languages.some((l) => l.id === "bn"))?.id ?? vs.el?.models[0]?.id ?? "", params: {} };
              const j = await waitJob(await Voice.segments("clone-test", [{ index: 0, text: "This is my new voice. এটি আমার নতুন কণ্ঠ।" }], c));
              if (j.status !== "done") throw new Error(j.error ?? "failed");
              setTest(await Voice.segmentUrl((j.result as { segments: Segment[] }).segments[0].path));
            } catch (e) { setTest(null); notify(errText(e), "error"); }
          }}><Play size={13} /> Generate a test sentence</button>
          {test && test !== "…" && <audio src={test} controls className="w-full h-9 mt-2" />}
          <p className="text-[11px] text-faint mt-2">The profile is saved in your ElevenLabs account and listed in the Voice library.</p>
        </Panel>}
      </div>
      <div className="space-y-4">
        <Panel title="Your cloned voices">
          {cloned.length === 0 && profiles.length === 0 ? <p className="text-xs text-faint">None yet.</p> : null}
          {cloned.map((x) => { const p = profiles.find((y) => y.voice_id === x.id); return (
            <div key={x.id} className="rounded-lg bg-chip px-2 py-1.5 text-xs mb-1">
              <div className="flex items-center gap-2"><span className="font-medium flex-1">{x.name}</span><span className="text-emerald-300">ready</span>
                <button title="Delete from your ElevenLabs account" className="text-faint hover:text-rose-400" onClick={async () => { if (confirm(`Delete the voice "${x.name}" from your ElevenLabs account?`)) { await Voice.deleteVoice(x.id).catch((e) => notify(errText(e), "error")); vs.reload(); } }}><Trash2 size={12} /></button></div>
              <div className="text-faint">ID {x.id} · ElevenLabs · Instant Voice Cloning{x.language ? ` · ${x.language}` : ""}</div>
              {p && <div className="text-faint">Speaker {p.speaker} · consent {p.at} · {p.files.length} sample(s)</div>}
              {x.preview && <audio src={x.preview} controls className="w-full h-7 mt-1" />}
            </div>); })}
        </Panel>
        <Panel title="How cloning works">
          <div className="text-xs text-muted space-y-1.5">
            <p><b>Instant voice cloning</b> (used here, ElevenLabs): your samples are uploaded and the voice is copied in about a minute. No model is trained.</p>
            <p><b>Professional / trained cloning</b>: a model is trained on 30 minutes or more of speech — on ElevenLabs' website (higher plans).</p>
            <p><b>Speaker conditioning</b> (e.g. XTTS-v2, locally): the voice is imitated from a short sample at every generation. Not offered: no Bengali, and its licence does not allow commercial use.</p>
            <p><b>Local cloning</b> is therefore not available yet — we do not fake it.</p>
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- pronunciation dictionary ---------- */
function Dictionary({ notify }: { notify: N }) {
  const [items, setItems] = useState<LexItem[] | null>(null);
  const [test, setTest] = useState("আমার SX Studio-র দাম ১২৫০ টাকা, ছাড় ১৫%। YouTube আর NVIDIA GPU");
  const [tlang, setTlang] = useState<"bn" | "en">("bn");
  const [prev, setPrev] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => { Voice.lexicon().then(setItems).catch(() => setItems([])); }, []);
  useEffect(() => { const t = setTimeout(() => Voice.prepare(test, tlang).then((r) => setPrev(r.text)).catch(() => {}), 400); return () => clearTimeout(t); }, [test, items, tlang]);
  if (!items) return null;
  const save = async (x: LexItem[]) => { try { setItems(await Voice.saveLexicon(x)); } catch (e) { notify(errText(e), "error"); } };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Panel title="Pronunciation dictionary" action={<button className={btn} onClick={() => setItems([{ word: "", say: "", lang: "bn" }, ...items])}><Plus size={13} /> Word</button>}>
        <p className="text-xs text-muted mb-2">A word, name, brand or abbreviation → how to say it (e.g. “Premiere Pro” → “প্রিমিয়ার প্রো”). Saved for all your projects. “বাংলা” entries are used only by Bengali voices, “English” only by English voices.</p>
        <div className="relative mb-2"><Search size={13} className="absolute left-2 top-2.5 text-faint" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your words" className="w-full bg-chip border border-line rounded-lg pl-7 h-8 text-sm" /></div>
        {items.map((x, i) => (`${x.word} ${x.say}`.toLowerCase().includes(q.toLowerCase()) || !x.word) && (
          <div key={i} className="flex items-center gap-2 mb-1">
            <input value={x.word} placeholder="word" onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, word: e.target.value } : y)))} onBlur={() => save(items)} className="flex-1 bg-chip border border-line rounded-lg px-2 h-8 text-sm" />
            <span className="text-faint">→</span>
            <input value={x.say} placeholder="say it like" onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, say: e.target.value } : y)))} onBlur={() => save(items)} className="flex-1 bg-chip border border-line rounded-lg px-2 h-8 text-sm" />
            <select value={x.lang ?? "all"} onChange={(e) => save(items.map((y, j) => (j === i ? { ...y, lang: e.target.value as LexItem["lang"] } : y)))} className="bg-chip border border-line rounded-lg h-8 text-xs" title="Language profile">
              <option value="all">All</option><option value="bn">বাংলা</option><option value="en">English</option></select>
            <label title="Match capital letters exactly" className="text-[10px] text-faint flex items-center gap-0.5"><input type="checkbox" checked={!!x.case} onChange={(e) => save(items.map((y, j) => (j === i ? { ...y, case: e.target.checked } : y)))} />Aa</label>
            <button className="text-faint hover:text-rose-400" onClick={() => save(items.filter((_, j) => j !== i))}><Trash2 size={13} /></button>
          </div>
        ))}
      </Panel>
      <Panel title="Try it">
        <div className="flex gap-2"><input value={test} onChange={(e) => setTest(e.target.value)} className="flex-1 bg-chip border border-line rounded-lg px-3 h-9 text-sm" />
          <select value={tlang} onChange={(e) => setTlang(e.target.value as "bn" | "en")} className="bg-chip border border-line rounded-lg h-9 text-xs"><option value="bn">Bengali voice</option><option value="en">English voice</option></select></div>
        <p className="text-sm mt-3">{prev}</p>
        <div className="text-[11px] text-faint mt-2 space-y-1">
          <p>Bengali voice: numbers become words (১২৫০ → এক হাজার দুইশো পঞ্চাশ), % → শতাংশ, ৳ → টাকা, phone numbers digit by digit, capital-letter abbreviations in Bengali letters (SX → এস এক্স).</p>
          <p>English voice: 1,250 → one thousand two hundred fifty, 15% → fifteen percent, SX → S X.</p>
          <p>ElevenLabs gets the same text; the dictionary is applied before any voice.</p>
        </div>
      </Panel>
    </div>
  );
}

/* ---------- history ---------- */
function HistoryTab({ go, setTab, notify }: { go: G; setTab: (t: Tab) => void; notify: N }) {
  const [h, setH] = useState<AudioHistory[] | null>(null);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const [exp, setExp] = useState<string | null>(null);
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, format: "mp3" });
  const load = () => Audio.history().then((x) => setH(x.filter((y) => y.module === "voice"))).catch(() => setH([]));
  useEffect(() => { load(); }, []);
  const kinds = [...new Set(h?.map((x) => x.kind) ?? [])];
  const shown = h?.filter((x) => (kind === "all" || x.kind === kind) && `${x.text ?? ""} ${x.voice ?? ""} ${x.provider ?? ""} ${x.output}`.toLowerCase().includes(q.toLowerCase())) ?? [];
  const reuse = (x: AudioHistory, now: boolean) => {
    localStorage.setItem("sx-voice-text", x.text ?? "");
    if (x.settings?.provider) localStorage.setItem("sx-voice-use", JSON.stringify(x.settings));
    setTab("speak");
    if (now) notify("Text and voice loaded — press Generate", "info");
  };
  return (
    <Panel title="Voice history" action={<span className="text-xs text-faint">Removing an entry keeps the file</span>}>
      <div className="flex gap-2 mb-3"><div className="relative flex-1"><Search size={14} className="absolute left-2.5 top-2.5 text-faint" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search text, voice, file…" className="w-full bg-chip border border-line rounded-lg pl-8 h-9 text-sm outline-none" /></div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} className="bg-chip border border-line rounded-lg h-9 text-xs"><option value="all">All kinds</option>{kinds.map((k) => <option key={k}>{k}</option>)}</select></div>
      {shown.length ? shown.map((x) => (
        <div key={x.id} className="py-2 border-b border-line space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted"><span className="uppercase">{x.kind}</span><span>{x.provider}</span><span>{x.voice}</span>
            {x.settings?.model ? <span className="text-faint">{String(x.settings.model)}</span> : null}{x.settings?.language ? <span className="text-faint">{String(x.settings.language)}</span> : null}
            {x.duration ? <span>{tcs(x.duration)}</span> : null}<span className="ml-auto">{x.at}</span>
            {x.kind === "tts" && <><button className={btn} onClick={() => reuse(x, false)}>Reuse</button><button className={btn} onClick={() => reuse(x, true)}><RefreshCw size={12} /> Regenerate</button></>}
            {x.asset_id && <button className={btn} onClick={() => setExp(exp === x.id ? null : x.id)}><Download size={12} /> Export as…</button>}
            <button className="text-faint hover:text-rose-400" onClick={async () => { await Audio.forget(x.id); load(); }}><Trash2 size={12} /></button></div>
          {x.text && <div className="text-sm">{x.text}</div>}
          {x.settings?.params && Object.keys(x.settings.params as object).length ? <div className="text-[11px] text-faint">{Object.entries(x.settings.params as object).map(([k, v]) => `${k} ${v}`).join(" · ")}</div> : null}
          {exp === x.id && <div className="rounded-xl bg-chip p-2"><ExportBox out={out} setOut={setOut} />
            <button className={`${btn} mt-2`} onClick={async () => { try { const j = await waitJob(await Audio.process({ asset_id: x.asset_id! }, [], out, "Voice export", "voice")); if (j.status === "done") { notify("Exported", "success"); setExp(null); load(); } else notify(j.error ?? "Failed", "error"); } catch (e) { notify(errText(e), "error"); } }}>Export</button></div>}
          <Result r={{ output: x.output, asset_id: x.asset_id ?? null, after: x.after, project_id: x.project }} go={go} />
        </div>
      )) : <p className="text-sm text-faint">{h?.length ? "Nothing matches." : "Nothing generated yet."}</p>}
      {h && h.length > 0 && <p className="text-[11px] text-faint mt-2">{tcs(h.reduce((s, x) => s + (x.duration ?? 0), 0))} of speech made · the history stores references to your files, never copies.</p>}
    </Panel>
  );
}
