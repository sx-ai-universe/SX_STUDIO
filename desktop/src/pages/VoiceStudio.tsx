import { BookA, Download, FolderOpen, KeyRound, Layers, Library, Mic, MessagesSquare, Play, Plus, ShieldCheck, Sparkles, Square, Trash2, UserRound, Wand2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { GoToCaptionStudio } from "../components/GoToCaptionStudio";
import { Panel, PrimaryButton } from "../components/ui";
import { isActive, useJob } from "../hooks/useJob";
import { useToolStep } from "../lib/toolSteps";
import { Audio, Engine, mediaUrl, Voice, type AudioHistory, type AudioOut, type ElevenModel, type ElevenVoice, type Fx, type LexItem, type VoiceChoice, type VoiceProviders } from "../services/engine";
import { useApp } from "../stores/app";
type AppState = ReturnType<typeof useApp.getState>;
import { JobBar } from "./AIModels";
import { sendToAudioStudio } from "./AudioStudio";
import { btn, errText, ExportBox, FxRack, OUT_DEFAULT, tcs } from "./audio/shared";

type Tab = "speak" | "dialogue" | "voices" | "clone" | "dictionary" | "history";
const TABS: { id: Tab; label: string; icon: typeof Mic }[] = [
  { id: "speak", label: "Text to speech", icon: Mic }, { id: "dialogue", label: "Dialogue", icon: MessagesSquare },
  { id: "voices", label: "Voices & providers", icon: Library }, { id: "clone", label: "Clone a voice", icon: UserRound },
  { id: "dictionary", label: "Pronunciation", icon: BookA }, { id: "history", label: "History", icon: Sparkles },
];

/* ---------- what the user can choose: only voices that really exist ---------- */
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
  return { prov, el, reload: load };
}

function VoicePicker({ v, set, prov, el }: { v: VoiceChoice | null; set: (v: VoiceChoice) => void; prov: VoiceProviders | null; el: ReturnType<typeof useVoices>["el"] }) {
  const local = prov?.local.models.filter((m) => m.verified) ?? [];
  const key = v ? (v.provider === "local" ? `local|${v.model}` : `el|${v.voice}`) : "";
  return (
    <select value={key} onChange={(e) => {
      const [p, id] = e.target.value.split("|");
      if (p === "local") { const m = local.find((x) => x.id === id)!; set({ provider: "local", model: id, label: m.name, params: {} }); }
      else if (p === "el") { const x = el!.voices.find((y) => y.id === id)!; set({ provider: "elevenlabs", voice: id, label: x.name, model: v?.provider === "elevenlabs" ? v.model : el!.models[0]?.id ?? "", params: {} }); }
    }} className="w-full bg-chip border border-line rounded-lg px-2 h-9 text-sm outline-none">
      <option value="">— choose a voice —</option>
      {local.length > 0 && <optgroup label="Local (on this PC, free, non-commercial licence)">{local.map((m) => <option key={m.id} value={`local|${m.id}`}>{m.name}</option>)}</optgroup>}
      {el?.voices.length ? <optgroup label="ElevenLabs (cloud, your account)">{el.voices.map((x) => <option key={x.id} value={`el|${x.id}`}>{x.name}{x.category === "cloned" ? " (your clone)" : ""}{x.accent ? ` · ${x.accent}` : ""}{x.gender ? ` · ${x.gender}` : ""}</option>)}</optgroup> : null}
    </select>
  );
}

/** Only the controls the chosen provider / model really has. */
function Controls({ v, set, prov, el }: { v: VoiceChoice; set: (v: VoiceChoice) => void; prov: VoiceProviders; el: ReturnType<typeof useVoices>["el"] }) {
  const p = v.params ?? {};
  const sp = (k: string, x: number | boolean) => set({ ...v, params: { ...p, [k]: x } });
  const row = (k: string, label: string, min: number, max: number, step: number, def: number, help?: string) => (
    <label key={k} className="flex items-center gap-2 text-xs" title={help}><span className="w-28 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={Number(p[k] ?? def)} onChange={(e) => sp(k, +e.target.value)} className="flex-1 accent-violet-500" />
      <span className="w-12 text-right tabular-nums">{Number(p[k] ?? def).toFixed(step < 1 ? 2 : 0)}</span></label>
  );
  if (v.provider === "local") return <div className="space-y-1.5">{Object.entries(prov.local.controls).map(([k, c]) => row(k, c.label, c.min, c.max, c.step, c.default, c.help))}</div>;
  const m = el?.models.find((x) => x.id === v.model);
  return (
    <div className="space-y-1.5">
      <label className="flex items-center gap-2 text-xs"><span className="w-28 shrink-0 text-muted">Model</span>
        <select value={v.model} onChange={(e) => set({ ...v, model: e.target.value, language: null })} className="flex-1 bg-chip border border-line rounded-lg h-8 px-1">
          {el?.models.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      {m && m.languages.length > 0 && <label className="flex items-center gap-2 text-xs"><span className="w-28 shrink-0 text-muted">Language</span>
        <select value={v.language ?? ""} onChange={(e) => set({ ...v, language: e.target.value || null })} className="flex-1 bg-chip border border-line rounded-lg h-8 px-1">
          <option value="">Automatic</option>{m.languages.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
      {m && !m.languages.some((l) => l.id === "bn") && <p className="text-[11px] text-amber-300">This model does not list Bengali. For Bengali choose a model that lists it.</p>}
      {row("stability", "Stability", 0, 1, 0.01, 0.5, "Lower = more expressive, higher = steadier")}
      {row("similarity", "Similarity", 0, 1, 0.01, 0.75, "How close to the original voice")}
      {m?.style && row("style", "Style / emotion", 0, 1, 0.01, 0, "Exaggerates the voice's style (supported by this model)")}
      {row("speed", "Speed", 0.7, 1.2, 0.01, 1)}
      {m?.speaker_boost && <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-violet-500" checked={!!p.speaker_boost} onChange={(e) => sp("speaker_boost", e.target.checked)} /> Speaker boost</label>}
      {row("seed", "Take (seed)", 0, 9999, 1, 0)}
      {m?.max_chars && <p className="text-[10px] text-faint">Long texts are split at sentences (this model takes {m.max_chars} characters at once).</p>}
    </div>
  );
}

/* ---------- a finished file: play it and send it on ---------- */
function Result({ r, go }: { r: { output: string; asset_id: string | null; duration?: number; after?: { input_i: number }; project_id?: string }; go: (p: "audio-studio") => void }) {
  const [url, setUrl] = useState<string | undefined>();
  useEffect(() => { if (r.asset_id) Engine.asset(r.asset_id).then((a) => setUrl(mediaUrl(a.urls.original))).catch(() => {}); }, [r.asset_id]);
  return (
    <div className="rounded-xl bg-chip px-3 py-2 text-sm space-y-2">
      {url && <audio src={url} controls className="w-full h-9" />}
      <div className="text-xs text-muted break-all">{r.output}{r.after ? ` · ${r.after.input_i.toFixed(1)} LUFS` : ""}</div>
      <div className="flex flex-wrap gap-1.5">
        {window.sx && <button className={btn} onClick={() => window.sx!.showInFolder(r.output)}><FolderOpen size={13} /> Show</button>}
        {r.project_id && <button className={btn} onClick={() => { localStorage.setItem("sx-audio-project", r.project_id!); localStorage.setItem("sx-audio-mode", "mix"); go("audio-studio"); }}><Layers size={13} /> Open the tracks in Audio Studio</button>}
        {r.asset_id && !r.project_id && <button className={btn} onClick={() => { sendToAudioStudio({ asset_id: r.asset_id!, voice: true }); go("audio-studio"); }}><Layers size={13} /> Send to Audio Studio (mix)</button>}
        {r.asset_id && <button className={btn} onClick={() => { localStorage.setItem("sx-audio-asset", r.asset_id!); localStorage.setItem("sx-audio-mode", "enhance"); go("audio-studio"); }}><Wand2 size={13} /> Clean & Enhance</button>}
        <GoToCaptionStudio path={r.output} as="layer" />
      </div>
    </div>
  );
}

export function VoiceStudio() {
  const { notify, go } = useApp();
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem("sx-voice-tab") as Tab) || "speak");
  useToolStep("voice-tab", tab, setTab, "speak");
  useEffect(() => localStorage.setItem("sx-voice-tab", tab), [tab]);
  const vs = useVoices();
  const { prov, el } = vs;
  const anyVoice = !!prov && (prov.local.models.some((m) => m.verified) || !!el?.voices.length);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-semibold flex items-center gap-2"><Mic size={18} className="text-violet-400" /> Voice Studio</span>
        {TABS.map((t) => <button key={t.id} onClick={() => setTab(t.id)} className={`px-3 h-9 rounded-xl border text-sm flex items-center gap-1.5 ${tab === t.id ? "grad-accent text-white border-transparent" : "bg-chip border-line"}`}><t.icon size={14} /> {t.label}</button>)}
      </div>
      {prov && !anyVoice && tab !== "voices" && (
        <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm">No voice is ready yet. Install a local voice (Bengali / English) or add your ElevenLabs key in <button className="underline" onClick={() => setTab("voices")}>Voices & providers</button>.</div>
      )}
      {tab === "speak" && <Speak vs={vs} notify={notify} go={go} />}
      {tab === "dialogue" && <DialogueTab vs={vs} notify={notify} go={go} />}
      {tab === "voices" && <VoicesTab vs={vs} notify={notify} />}
      {tab === "clone" && <CloneTab vs={vs} notify={notify} />}
      {tab === "dictionary" && <Dictionary notify={notify} />}
      {tab === "history" && <HistoryTab go={go} />}
    </div>
  );
}
type N = AppState["notify"];
type G = AppState["go"];

/* ---------- text to speech ---------- */
function Speak({ vs, notify, go }: { vs: ReturnType<typeof useVoices>; notify: N; go: G }) {
  const { prov, el } = vs;
  const [text, setText] = useState(() => localStorage.getItem("sx-voice-text") ?? "");
  const [v, setV] = useState<VoiceChoice | null>(() => { try { return JSON.parse(localStorage.getItem("sx-voice-choice") ?? "null"); } catch { return null; } });
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, format: "mp3", lufs: -16 });
  const [chain, setChain] = useState<Fx[]>([]);
  const [prepared, setPrepared] = useState("");
  const [res, setRes] = useState<Parameters<typeof Result>[0]["r"] | null>(null);
  const [skip, setSkip] = useState<string[]>([]);
  const lang = v?.provider === "local" ? prov?.local.models.find((m) => m.id === v.model)?.language : v?.language;
  useEffect(() => {
    localStorage.setItem("sx-voice-text", text);
    const t = setTimeout(() => text.trim() && Voice.prepare(text, lang ?? null).then((r) => { setPrepared(r.text); setSkip(v?.provider === "local" ? r.unreadable : []); }).catch(() => {}), 500);
    return () => clearTimeout(t);
  }, [text, lang, v?.provider]);
  useEffect(() => { if (v) localStorage.setItem("sx-voice-choice", JSON.stringify(v)); }, [v]);
  const valid = v && (v.provider === "local" ? prov?.local.models.some((m) => m.id === v.model && m.verified) : el?.voices.some((x) => x.id === v.voice));
  const [job, setJob] = useJob((j) => { if (j.status === "done") { setRes(j.result as never); notify("Voice ready", "success"); } else if (j.status === "failed") notify(`Voice failed: ${j.error}`, "error"); });

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4 min-w-0">
        <Panel title="Text">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={10} placeholder="এখানে লিখুন… / Type here…" className="w-full bg-chip border border-line rounded-xl p-3 text-base outline-none resize-y" style={{ fontFamily: "inherit" }} />
          <div className="flex justify-between text-[11px] text-faint mt-1"><span>{text.length} characters</span><span>Numbers are read in Bengali words for Bengali text; your pronunciation dictionary is applied.</span></div>
          {skip.length > 0 && <p className="text-xs text-amber-300 mt-2">This voice can only read {lang === "bn" ? "Bengali letters" : "English letters"} and will skip: <b>{skip.join(", ")}</b>. Write them {lang === "bn" ? "in Bengali" : "in English"} or add them in Pronunciation.</p>}
          {prepared && prepared !== text.trim() && <details className="mt-2 text-xs"><summary className="cursor-pointer text-muted">What the voice will read</summary><p className="mt-1 whitespace-pre-wrap">{prepared}</p></details>}
        </Panel>
        {res && <Panel title="Result"><Result r={res} go={go} /></Panel>}
      </div>
      <div className="space-y-4">
        <Panel title="Voice">
          <VoicePicker v={valid ? v : null} set={setV} prov={prov} el={el} />
          {v && valid && prov && <div className="mt-3"><Controls v={v} set={setV} prov={prov} el={el} /></div>}
          {v?.provider === "local" && valid && <p className="text-[11px] text-amber-300 mt-2">Meta MMS licence: CC-BY-NC-4.0 — not for commercial use.</p>}
        </Panel>
        <Panel title="Voice effects (optional)"><FxRack compact chain={chain} setChain={(c) => setChain(typeof c === "function" ? c(chain) : c)} /></Panel>
        <Panel title="Export">
          <ExportBox out={out} setOut={setOut} />
          <div className="mt-3 space-y-2">
            <PrimaryButton disabled={!valid || !text.trim() || isActive(job)} onClick={async () => { try { setRes(null); setJob(await Voice.speak(text, v!, out, chain, v!.provider === "elevenlabs" ? v!.language : undefined)); } catch (e) { notify(errText(e), "error"); } }}><Play size={15} /> Generate</PrimaryButton>
            {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- multi-speaker dialogue ---------- */
function DialogueTab({ vs, notify, go }: { vs: ReturnType<typeof useVoices>; notify: N; go: G }) {
  const { prov, el } = vs;
  const [script, setScript] = useState(() => localStorage.getItem("sx-voice-dialogue") ?? "Rafi: আসসালামু আলাইকুম, কেমন আছেন?\nNadia: ভালো আছি, ধন্যবাদ।");
  const [speakers, setSpeakers] = useState<Record<string, VoiceChoice>>(() => { try { return JSON.parse(localStorage.getItem("sx-voice-speakers") ?? "{}"); } catch { return {}; } });
  const [gap, setGap] = useState(0.35);
  const [name, setName] = useState("Dialogue");
  const [out, setOut] = useState<AudioOut>({ ...OUT_DEFAULT, format: "wav", lufs: -16 });
  const [res, setRes] = useState<Parameters<typeof Result>[0]["r"] | null>(null);
  useEffect(() => { localStorage.setItem("sx-voice-dialogue", script); }, [script]);
  useEffect(() => { localStorage.setItem("sx-voice-speakers", JSON.stringify(speakers)); }, [speakers]);
  const lines = useMemo(() => script.split("\n").map((l) => l.match(/^\s*([^:：]{1,40})[:：]\s*(.+)$/)).filter(Boolean).map((m) => ({ speaker: m![1].trim(), text: m![2].trim() })), [script]);
  const names = [...new Set(lines.map((l) => l.speaker))];
  const [job, setJob] = useJob((j) => { if (j.status === "done") { setRes(j.result as never); notify("Dialogue ready", "success"); } else if (j.status === "failed") notify(`Dialogue failed: ${j.error}`, "error"); });
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4 min-w-0">
        <Panel title="Script" action={<span className="text-xs text-faint">One line each: Name: text</span>}>
          <textarea value={script} onChange={(e) => setScript(e.target.value)} rows={12} className="w-full bg-chip border border-line rounded-xl p-3 outline-none resize-y" />
          <p className="text-[11px] text-faint mt-1">{lines.length} lines · {names.length} speakers. Each speaker gets a track in an Audio Studio mix, so you can move, trim or add music afterwards.</p>
        </Panel>
        {res && <Panel title="Result"><Result r={res} go={go} /></Panel>}
      </div>
      <div className="space-y-4">
        <Panel title="Speakers">
          {names.length === 0 && <p className="text-xs text-faint">Write lines like “Rafi: hello”.</p>}
          {names.map((n) => (
            <div key={n} className="mb-3"><div className="text-sm font-medium mb-1">{n}</div>
              <VoicePicker v={speakers[n] ?? null} set={(v) => setSpeakers((s) => ({ ...s, [n]: v }))} prov={prov} el={el} />
              {speakers[n] && prov && <details className="mt-1"><summary className="text-xs text-muted cursor-pointer">Settings</summary><div className="mt-1"><Controls v={speakers[n]} set={(v) => setSpeakers((s) => ({ ...s, [n]: v }))} prov={prov} el={el} /></div></details>}
            </div>
          ))}
          <label className="flex items-center gap-2 text-xs"><span className="text-muted w-28">Pause between lines</span><input type="range" min={0} max={2} step={0.05} value={gap} onChange={(e) => setGap(+e.target.value)} className="flex-1 accent-violet-500" /><span className="w-10 text-right">{gap.toFixed(2)} s</span></label>
        </Panel>
        <Panel title="Export">
          <input value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-chip border border-line rounded-lg px-2 h-8 text-sm mb-2" />
          <ExportBox out={out} setOut={setOut} />
          <div className="mt-3 space-y-2">
            <PrimaryButton disabled={!lines.length || names.some((n) => !speakers[n]) || isActive(job)} onClick={async () => { try { setRes(null); setJob(await Voice.dialogue(lines, Object.fromEntries(names.map((n) => [n, speakers[n]])), out, gap, name)); } catch (e) { notify(errText(e), "error"); } }}><MessagesSquare size={15} /> Generate dialogue</PrimaryButton>
            {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- voices & providers ---------- */
function VoicesTab({ vs, notify }: { vs: ReturnType<typeof useVoices>; notify: N }) {
  const { prov, el, reload } = vs;
  const [key, setKey] = useState("");
  const [gpu, setGpu] = useState<boolean | null>(null);
  const [acct, setAcct] = useState<Awaited<ReturnType<typeof Voice.account>> | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (prov?.elevenlabs.set) Voice.account().then(setAcct).catch(() => setAcct(null)); }, [prov?.elevenlabs.set]);
  const [job, setJob] = useJob((j) => { if (j.status === "done") { notify("Voice installed and tested", "success"); reload(); } else if (j.status === "failed") notify(`Install failed: ${j.error}`, "error"); });
  if (!prov) return null;
  const useGpu = gpu ?? prov.local.cuda_available;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Panel title="Local voices (free, on this PC)" action={<span className="text-[11px] text-faint">{prov.local.torch_ready ? `PyTorch ready · ${prov.local.cuda ? "NVIDIA GPU" : "CPU"}` : "needs PyTorch (installed with the first voice)"}</span>}>
        <div className="space-y-2">
          {prov.local.models.map((m) => (
            <div key={m.id} className="rounded-xl bg-chip px-3 py-2 text-sm flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-0"><div className="font-medium">{m.name} <span className="text-xs text-faint">· {m.language === "bn" ? "বাংলা" : m.language} · ≈{m.size_mb} MB</span></div>
                <div className="text-[11px] text-amber-300">{m.licence}</div>
                {m.verified && <div className="text-[11px] text-emerald-300 flex items-center gap-1"><ShieldCheck size={11} /> Installed and tested {m.verified_at}</div>}</div>
              {m.verified ? <button className={btn} onClick={async () => { if (confirm(`Remove ${m.name}?`)) { await Voice.removeLocal(m.id).catch((e) => notify(errText(e), "error")); reload(); } }}><Trash2 size={13} /> Remove</button>
                : <button className={btn} disabled={isActive(job)} onClick={async () => { try { setJob(await Voice.install(m.id, useGpu)); } catch (e) { notify(errText(e), "error"); } }}><Download size={13} /> Install</button>}
            </div>
          ))}
          {!prov.local.torch_ready && (
            <div className="text-xs space-y-1 pt-1">
              <label className="flex items-center gap-2"><input type="radio" className="accent-violet-500" checked={useGpu} disabled={!prov.local.cuda_available} onChange={() => setGpu(true)} /> NVIDIA GPU build of PyTorch (≈3 GB){!prov.local.cuda_available && " — no NVIDIA GPU found"}</label>
              <label className="flex items-center gap-2"><input type="radio" className="accent-violet-500" checked={!useGpu} onChange={() => setGpu(false)} /> CPU build (≈250 MB download, ≈1 GB on disk)</label>
              <p className="text-faint">Installed once into {prov.local.folder}; Stem separation in Audio Studio uses the same PyTorch.</p>
            </div>
          )}
          {job && isActive(job) && <><JobBar j={job} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
          <p className="text-[11px] text-faint">Only models whose language was checked are listed, and a model is offered for speaking only after a test sentence worked on this PC. Other languages and voices: ElevenLabs.</p>
        </div>
      </Panel>

      <Panel title="ElevenLabs (cloud)" action={<KeyRound size={14} className="text-muted" />}>
        {prov.elevenlabs.set ? (
          <div className="space-y-2 text-sm">
            <div className="flex items-center gap-2">Key saved <span className="text-faint">{prov.elevenlabs.hint}</span> <span className="text-[11px] text-emerald-300">encrypted with your Windows account</span>
              <button className="text-xs underline text-muted ml-auto" onClick={async () => { await Voice.deleteKey(); reload(); }}>Remove key</button></div>
            {acct && <div className="text-xs text-muted">Plan {acct.tier} · {acct.characters_used?.toLocaleString()} / {acct.characters_limit?.toLocaleString()} characters used · {acct.can_clone ? "voice cloning available" : "no cloning on this plan"}</div>}
            {el?.error && <p className="text-xs text-rose-400">{el.error}</p>}
            <audio ref={audio} onEnded={() => setPlaying(null)} className="hidden" />
            <div className="max-h-96 overflow-auto space-y-1">
              {el?.voices.map((x) => (
                <div key={x.id} className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-chip text-xs">
                  {x.preview ? <button className="text-violet-300" onClick={() => { const a = audio.current!; if (playing === x.id) { a.pause(); setPlaying(null); } else { a.src = x.preview!; a.play(); setPlaying(x.id); } }}>{playing === x.id ? <Square size={13} /> : <Play size={13} />}</button> : <span className="w-[13px]" />}
                  <span className="font-medium">{x.name}</span><span className="text-faint truncate flex-1">{[x.category, x.gender, x.accent, x.age, x.use].filter(Boolean).join(" · ")}</span>
                  {x.category === "cloned" && <button title="Delete this cloned voice from your ElevenLabs account" className="text-faint hover:text-rose-400" onClick={async () => { if (confirm(`Delete the voice "${x.name}" from your ElevenLabs account?`)) { await Voice.deleteVoice(x.id).catch((e) => notify(errText(e), "error")); reload(); } }}><Trash2 size={12} /></button>}
                </div>
              ))}
            </div>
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
  );
}

/* ---------- cloning, with consent ---------- */
function CloneTab({ vs, notify }: { vs: ReturnType<typeof useVoices>; notify: N }) {
  const [name, setName] = useState("");
  const [speaker, setSpeaker] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const [own, setOwn] = useState(false);
  const [noImp, setNoImp] = useState(false);
  const [noise, setNoise] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!vs.prov?.elevenlabs.set) return <Panel title="Clone a voice"><p className="text-sm text-muted">Voice cloning uses ElevenLabs Instant Voice Cloning. Add your ElevenLabs key first (Voices & providers). Local cloning is not available.</p></Panel>;
  return (
    <Panel title="Clone a voice (ElevenLabs Instant Voice Cloning)">
      <div className="grid gap-3 md:grid-cols-2 text-sm max-w-4xl">
        <label className="space-y-1"><span className="text-xs text-muted">Name for the new voice</span><input value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-chip border border-line rounded-lg px-3 h-9" /></label>
        <label className="space-y-1"><span className="text-xs text-muted">Whose voice is it? (speaker's name)</span><input value={speaker} onChange={(e) => setSpeaker(e.target.value)} className="w-full bg-chip border border-line rounded-lg px-3 h-9" /></label>
        <div className="md:col-span-2 space-y-1">
          <div className="text-xs text-muted">Recordings of that voice (1–5 minutes of clean speech in total is best)</div>
          {paths.map((p, i) => <div key={p} className="flex items-center gap-2 text-xs"><span className="flex-1 truncate">{p}</span><button onClick={() => setPaths(paths.filter((_, j) => j !== i))} className="text-faint hover:text-rose-400"><Trash2 size={12} /></button></div>)}
          <button className={btn} onClick={async () => { if (!window.sx) { notify("Choosing files works in the desktop app", "info"); return; } const f = await window.sx.pickFiles(); if (f?.length) setPaths([...new Set([...paths, ...f])]); }}><Plus size={13} /> Add recordings…</button>
        </div>
        <div className="md:col-span-2 rounded-xl border border-amber-400/40 bg-amber-500/5 p-3 space-y-2 text-xs">
          <label className="flex items-start gap-2"><input type="checkbox" className="accent-violet-500 mt-0.5" checked={own} onChange={(e) => setOwn(e.target.checked)} /> This is my own voice, or I have the speaker's clear permission to clone it.</label>
          <label className="flex items-start gap-2"><input type="checkbox" className="accent-violet-500 mt-0.5" checked={noImp} onChange={(e) => setNoImp(e.target.checked)} /> I will not use it to impersonate anyone, deceive people or make them believe the speaker said something they did not.</label>
          <p className="text-faint">Your confirmation is saved with the date in your data folder. ElevenLabs' own terms also apply.</p>
        </div>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-violet-500" checked={noise} onChange={(e) => setNoise(e.target.checked)} /> Remove background noise from the recordings</label>
        <div className="md:col-span-2"><PrimaryButton disabled={busy || !name.trim() || !speaker.trim() || !paths.length || !own || !noImp} onClick={async () => {
          setBusy(true);
          try { await Voice.clone(name, paths, { speaker, own_voice_or_permission: own, no_impersonation: noImp }, "", noise); notify("Voice created in your ElevenLabs account", "success"); vs.reload(); setPaths([]); setName(""); }
          catch (e) { notify(errText(e), "error"); } finally { setBusy(false); }
        }}><UserRound size={15} /> {busy ? "Uploading…" : "Create voice"}</PrimaryButton></div>
      </div>
    </Panel>
  );
}

/* ---------- pronunciation dictionary ---------- */
function Dictionary({ notify }: { notify: N }) {
  const [items, setItems] = useState<LexItem[] | null>(null);
  const [test, setTest] = useState("আমার SX স্টুডিওর দাম ১২৫০ টাকা, ছাড় ১৫%");
  const [prev, setPrev] = useState("");
  useEffect(() => { Voice.lexicon().then(setItems).catch(() => setItems([])); }, []);
  useEffect(() => { const t = setTimeout(() => Voice.prepare(test).then((r) => setPrev(r.text)).catch(() => {}), 400); return () => clearTimeout(t); }, [test, items]);
  if (!items) return null;
  const save = async (x: LexItem[]) => { try { setItems(await Voice.saveLexicon(x)); } catch (e) { notify(errText(e), "error"); } };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Panel title="Pronunciation dictionary" action={<button className={btn} onClick={() => setItems([...items, { word: "", say: "" }])}><Plus size={13} /> Word</button>}>
        <p className="text-xs text-muted mb-2">Write a word and how it should be said (e.g. “SX” → “এস এক্স”, a name, an abbreviation). Used by every voice.</p>
        {items.map((x, i) => (
          <div key={i} className="flex items-center gap-2 mb-1">
            <input value={x.word} placeholder="word" onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, word: e.target.value } : y)))} onBlur={() => save(items)} className="flex-1 bg-chip border border-line rounded-lg px-2 h-8 text-sm" />
            <span className="text-faint">→</span>
            <input value={x.say} placeholder="say it like" onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, say: e.target.value } : y)))} onBlur={() => save(items)} className="flex-1 bg-chip border border-line rounded-lg px-2 h-8 text-sm" />
            <button className="text-faint hover:text-rose-400" onClick={() => save(items.filter((_, j) => j !== i))}><Trash2 size={13} /></button>
          </div>
        ))}
      </Panel>
      <Panel title="Try it">
        <input value={test} onChange={(e) => setTest(e.target.value)} className="w-full bg-chip border border-line rounded-lg px-3 h-9 text-sm" />
        <p className="text-sm mt-3">{prev}</p>
        <p className="text-[11px] text-faint mt-2">Bengali text: numbers become words (১২৫০ → এক হাজার দুইশো পঞ্চাশ), % → শতাংশ, ৳ → টাকা, phone numbers digit by digit.</p>
      </Panel>
    </div>
  );
}

function HistoryTab({ go }: { go: G }) {
  const [h, setH] = useState<AudioHistory[] | null>(null);
  const load = () => Audio.history().then((x) => setH(x.filter((y) => y.module === "voice"))).catch(() => setH([]));
  useEffect(() => { load(); }, []);
  return (
    <Panel title="Voice history" action={<span className="text-xs text-faint">Removing an entry keeps the file</span>}>
      {h?.length ? h.map((x) => (
        <div key={x.id} className="py-2 border-b border-line space-y-1">
          <div className="flex items-center gap-2 text-xs text-muted"><span className="uppercase">{x.kind}</span><span>{x.provider}</span><span>{x.voice}</span><span className="ml-auto">{x.at}</span>
            <button className="text-faint hover:text-rose-400" onClick={async () => { await Audio.forget(x.id); load(); }}><Trash2 size={12} /></button></div>
          {x.text && <div className="text-sm">{x.text}</div>}
          <Result r={{ output: x.output, asset_id: x.asset_id ?? null, after: x.after }} go={go} />
        </div>
      )) : <p className="text-sm text-faint">Nothing generated yet.</p>}
      {h && h.length > 0 && <p className="text-[11px] text-faint mt-2">{tcs(h.reduce((s, x) => s + (x.duration ?? 0), 0))} of speech made.</p>}
    </Panel>
  );
}
