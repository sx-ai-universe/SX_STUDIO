import { Boxes, CheckCircle2, Cpu, Download, Gauge, Languages, Laptop, Type } from "lucide-react";
import { GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type FontInfo } from "../services/engine";
import { useApp } from "../stores/app";

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
// besides the PC's recommended runtime / assistant / captions model: what the caption tools use
// (Bangla and English captions; Gemma writes English words in English in Bangla captions and fixes them,
//  large-v3 is the second listen of the caption AI fix)
const REC_ASR = ["whisper-bn-medium", "whisper-en-distil", "gemma3-12b", "whisper-large-v3"];
const HEAVY = ["gemma3-12b", "whisper-large-v3"]; // fast only on a strong graphics card

// Which models each kind of PC should download (the same models, sized to the hardware).
const TIERS = [
  { id: "cpu", icon: Laptop, title: "Laptop / no graphics card",
    who: "No NVIDIA graphics card, or an office laptop. Everything runs on the CPU: it works, only slower.",
    models: ["llama-cpu", "qwen3-1.7b", "whisper-small", "whisper-bn-medium", "whisper-en-distil"],
    note: "With 16 GB RAM or more, take Qwen3 4B instead of 1.7B. Skip Gemma 3 12B and Whisper Large v3: far too slow without a graphics card." },
  { id: "mid", icon: Gauge, title: "Medium graphics card (4–8 GB)",
    who: "NVIDIA GTX 1650, RTX 2060, RTX 3050 / 4050 / 4060 and most gaming laptops.",
    models: ["llama-cuda13", "whisper-gpu", "qwen3-4b", "whisper-large-v3-turbo", "whisper-bn-medium", "whisper-en-distil"],
    note: "If the NVIDIA driver is old, the app uses the CUDA 12 runtime instead. Gemma 3 12B is too big for these cards." },
  { id: "high", icon: Cpu, title: "Strong graphics card (10 GB or more)",
    who: "NVIDIA RTX 3060 12 GB (like this studio PC), RTX 3080, 4070, 4080, 4090 and better.",
    models: ["llama-cuda13", "whisper-gpu", "qwen3-8b", "whisper-large-v3-turbo", "whisper-bn-medium", "whisper-en-distil", "gemma3-12b", "whisper-large-v3"],
    note: "Everything: the best AI assistant and the Bangla caption AI (English words in English, spelling fixes)." },
] as const;

/** Everything to get back on a new PC: the recommended AI models (downloaded here) and the caption fonts,
 *  which are built into the app and need no download. */
export function DownloadLibrary() {
  const { notify, go } = useApp();
  const { data: models, reload } = useEngineData(Engine.models, [], 3000);
  const { data: fontData } = useEngineData(Engine.fonts, []);
  const { data: info } = useEngineData(Engine.info, []);
  const vram = (info?.gpus?.[0]?.vram_total_mb ?? 0) / 1024;
  const tier = !info ? null : vram >= 9.5 ? "high" : vram >= 3.5 ? "mid" : "cpu";

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) notify(ok, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
    finally { reload(); }
  };

  // this PC: the hardware-picked runtime / assistant / captions model, the caption models, and the two heavy
  // caption AI models only when the graphics card is strong enough to run them at a useful speed
  const rec = models ? [models.recommended.runtime, models.recommended.llm, models.recommended.asr,
    ...(tier !== "cpu" ? ["whisper-gpu"] : []), ...REC_ASR.filter((id) => tier === "high" || !HEAVY.includes(id))] : [];
  const byId = (id: string) => models?.models.find((m) => m.id === id);
  // a GPU set on this PC takes the runtime that fits its driver (CUDA 13 or 12)
  const runtime = models?.recommended.runtime;
  const fix = (id: string) => (id === "llama-cuda13" && runtime && runtime !== "llama-cpu" ? runtime : id);
  const recModels = (models?.models ?? []).filter((m) => rec.includes(m.id));
  const missing = recModels.filter((m) => !m.installed && !m.job && m.compatible);

  // the same split Caption Studio uses: Bangla = shapes Bangla fully; English = full English letters
  const all = (fontData?.fonts ?? []).filter((f) => !f.duplicate_of && f.valid);
  const isBn = (f: FontInfo) => f.bengali_shaping && f.bengali_coverage >= 0.9;
  const bangla = all.filter(isBn);
  const english = all.filter((f) => !isBn(f) && f.latin_coverage >= 0.9 && !/\b(ANSI|Bijoy|SutonnyMJ)/i.test(`${f.family} ${f.file}`));

  const fontList = (title: string, Icon: typeof Type, list: FontInfo[]) => (
    <Panel title={<span className="flex items-center gap-2"><Icon size={18} className="text-violet-400" /> {title}</span>}
      action={<span className="text-xs text-ok flex items-center gap-1"><CheckCircle2 size={14} /> {`Built into the app · ${list.length}`}</span>}>
      <div className="flex flex-wrap gap-1.5">
        {list.map((f) => <span key={f.id} className="text-xs px-2.5 py-1 rounded-full bg-chip border border-line" data-no-translate>{f.family}{f.style !== "Regular" ? ` ${f.style}` : ""}</span>)}
      </div>
    </Panel>
  );

  return (
    <div className="space-y-5">
      <Panel title="Download Library">
        <p className="text-sm text-muted">
          On a new PC, get everything back from here. AI models download once and go to the AI Model Manager.
          The caption fonts are built into SX Studio: they are in Caption Studio as soon as the app is installed.
        </p>
      </Panel>

      <Panel title={<span className="flex items-center gap-2"><Boxes size={18} className="text-violet-400" /> AI models (recommended)</span>}
        action={<PrimaryButton disabled={!missing.length} onClick={() => act(async () => { for (const m of missing) await Engine.installModel(m.id); }, "Downloading the recommended models")}>
          <Download size={15} /> {missing.length ? `Install all (${missing.length})` : "All installed"}</PrimaryButton>}>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {recModels.map((m) => (
            <div key={m.id} className="rounded-xl border border-line bg-chip px-3 py-2.5 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate">{m.name}</div>
                <div className="text-xs text-faint">{mb(m.download_bytes)}{m.job ? ` · ${m.job.message || "Downloading…"}` : ""}</div>
              </div>
              {m.installed ? <span className="text-xs text-ok flex items-center gap-1 shrink-0"><CheckCircle2 size={14} /> Installed</span>
                : m.job ? <span className="text-xs text-violet-300 shrink-0">{Math.round((m.job.progress ?? 0) * 100)}%</span>
                : <GhostButton onClick={() => act(() => Engine.installModel(m.id))}><Download size={14} /> Install</GhostButton>}
            </div>
          ))}
        </div>
        <button className="text-xs underline text-muted mt-3" onClick={() => go("ai-models")}>Open AI Model Manager for all models</button>
      </Panel>

      <Panel title={<span className="flex items-center gap-2"><Gauge size={18} className="text-violet-400" /> Which models for which PC</span>}>
        <p className="text-sm text-muted mb-3">The card above is already chosen for this PC. On another PC, pick the column that matches it.</p>
        <div className="grid gap-3 lg:grid-cols-3">
          {TIERS.map((t) => {
            const list = t.models.map((id) => byId(fix(id))).filter((m): m is NonNullable<typeof m> => !!m);
            const todo = list.filter((m) => !m.installed && !m.job && m.compatible);
            const mine = t.id === tier;
            return (
              <div key={t.id} className={`rounded-2xl border px-4 py-3.5 flex flex-col ${mine ? "border-violet-400/60 bg-violet-500/5" : "border-line bg-chip"}`}>
                <div className="flex items-center gap-2 flex-wrap">
                  <t.icon size={17} className="text-violet-400" /><span className="font-semibold">{t.title}</span>
                  {mine && <span className="text-[11px] px-2 py-0.5 rounded-full grad-accent text-white">This PC</span>}
                </div>
                <p className="text-xs text-muted mt-1">{t.who}</p>
                <ul className="mt-2 space-y-1 text-sm flex-1">
                  {list.map((m) => (
                    <li key={m.id} className="flex items-center gap-2">
                      {m.installed ? <CheckCircle2 size={13} className="text-ok shrink-0" /> : <span className="w-[13px] h-[13px] rounded-full border border-line shrink-0" />}
                      <span className="flex-1 truncate">{m.name}</span><span className="text-xs text-faint">{mb(m.download_bytes)}</span>
                    </li>))}
                </ul>
                <p className="text-xs text-faint mt-2">{t.note}</p>
                <p className="text-xs text-muted mt-1">{`About ${mb(list.reduce((a, m) => a + m.download_bytes, 0))} in all`}</p>
                <GhostButton disabled={!todo.length} onClick={() => act(async () => { for (const m of todo) await Engine.installModel(m.id); }, "Downloading this set")}>
                  <Download size={14} /> {todo.length ? `Install this set (${todo.length})` : "All installed"}</GhostButton>
              </div>);
          })}
        </div>
      </Panel>

      {fontList("Bangla caption fonts", Languages, bangla)}
      {fontList("English caption fonts", Type, english)}
    </div>
  );
}
