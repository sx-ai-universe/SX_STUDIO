import { Boxes, CheckCircle2, Download, Languages, Type } from "lucide-react";
import { GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type FontInfo } from "../services/engine";
import { useApp } from "../stores/app";

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
// besides the PC's recommended runtime / assistant / captions model: what the caption tools use
// (Bangla and English captions; Gemma writes English words in English in Bangla captions and fixes them,
//  large-v3 is the second listen of the caption AI fix)
const REC_ASR = ["whisper-bn-medium", "whisper-en-distil", "gemma3-12b", "whisper-large-v3"];

/** Everything to get back on a new PC: the recommended AI models (downloaded here) and the caption fonts,
 *  which are built into the app and need no download. */
export function DownloadLibrary() {
  const { notify, go } = useApp();
  const { data: models, reload } = useEngineData(Engine.models, [], 3000);
  const { data: fontData } = useEngineData(Engine.fonts, []);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) notify(ok, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
    finally { reload(); }
  };

  const rec = models ? [models.recommended.runtime, models.recommended.llm, models.recommended.asr, ...REC_ASR] : [];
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

      {fontList("Bangla caption fonts", Languages, bangla)}
      {fontList("English caption fonts", Type, english)}
    </div>
  );
}
