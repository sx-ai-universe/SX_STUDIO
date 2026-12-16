import { AudioLines, Scissors } from "lucide-react";
import { useEffect, useState } from "react";
import { useEngineData } from "../hooks/useEngineData";
import { Engine } from "../services/engine";
import { CutWorkbench, Slider, Toggle } from "./cut/CutWorkbench";

type S = {
  threshold_db: number; min_silence: number; long_pause: number; retain: number; pad_start: number; pad_end: number;
  low_volume: boolean; low_volume_db: number; breaths: boolean; remove_breaths: boolean; use_vad: boolean; fillers: boolean;
};
const DEF: S = { threshold_db: -40, min_silence: 0.5, long_pause: 1.5, retain: 0.25, pad_start: 0.05, pad_end: 0.08,
  low_volume: true, low_volume_db: 12, breaths: true, remove_breaths: false, use_vad: true, fillers: false };

/** Silence & Cut: audio-focused. Waveform loudness + voice detection find silences, pauses, quiet noise and breaths;
 *  filler words come from the transcript as a separate, optional control. */
export function SilenceCut() {
  const [s, setS] = useState<S>(() => { try { return { ...DEF, ...JSON.parse(localStorage.getItem("sx-silence-settings") ?? "{}") }; } catch { return DEF; } });
  useEffect(() => { localStorage.setItem("sx-silence-settings", JSON.stringify(s)); }, [s]);
  const set = <K extends keyof S>(k: K) => (v: S[K]) => setS((o) => ({ ...o, [k]: v }));
  const [lang, setLang] = useState("bn");
  const { data: models } = useEngineData(Engine.models, []);
  const asr = (models?.models ?? []).filter((m) => m.kind === "asr" && m.installed);
  const [model, setModel] = useState<string | null>(null);
  useEffect(() => { if (!model && asr.length) setModel(asr.find((m) => m.id === "whisper-bn-medium")?.id ?? asr[0].id); }, [asr, model]);

  return (
    <CutWorkbench module="silence" title="Silence & Cut" icon={<Scissors size={18} className="text-violet-400" />} analyzeLabel="Find silences"
      intro="Finds silences, long and short pauses, quiet noise and breaths from the sound itself (waveform + voice detection), lets you review every one, then makes a new video or a Premiere Pro file. A cut never goes into speech."
      analyze={(a) => Engine.cutAnalyze("silence", { asset_id: a.id, settings: s, language: lang, model_id: model })}
      settings={() => (
        <div className="space-y-4">
          <section className="space-y-2">
            <div className="text-xs uppercase tracking-wide text-faint flex items-center gap-1.5"><AudioLines size={13} /> Audio silence</div>
            <Slider label="Silence = quieter than" v={s.threshold_db} set={set("threshold_db")} min={-70} max={-20} step={1} fmt={(v) => `${v} dB`} hint="Higher = more counts as silence (background noise or music: raise it)" />
            <Slider label="Minimum silence" v={s.min_silence} set={set("min_silence")} min={0.2} max={3} step={0.05} fmt={(v) => `${v.toFixed(2)} s`} hint="Shorter quiet parts are natural gaps between words and are left alone" />
            <Slider label="Long pause from" v={s.long_pause} set={set("long_pause")} min={0.6} max={5} step={0.1} fmt={(v) => `${v.toFixed(1)} s`} hint="Silences at least this long are listed as long pauses, the rest as short pauses" />
            <Slider label="Keep of each pause" v={s.retain} set={set("retain")} min={0} max={1} step={0.05} fmt={(v) => `${v.toFixed(2)} s`} hint="This much of every pause stays in, so the talk keeps a natural pace" />
            <Slider label="Padding before cut" v={s.pad_start} set={set("pad_start")} min={0} max={0.4} step={0.01} fmt={(v) => `${v.toFixed(2)} s`} hint="Kept after the speech, before the cut starts" />
            <Slider label="Padding after cut" v={s.pad_end} set={set("pad_end")} min={0} max={0.4} step={0.01} fmt={(v) => `${v.toFixed(2)} s`} hint="Kept before the next speech starts" />
          </section>
          <section className="space-y-2">
            <div className="text-xs uppercase tracking-wide text-faint">Detection</div>
            <Toggle label="Voice detection (VAD)" on={s.use_vad} set={set("use_vad")} hint="Silero voice detection: a cut never goes into speech. Recommended." />
            <Toggle label="Find quiet noise without speech" on={s.low_volume} set={set("low_volume")} hint="Hum, room noise, mumbling — listed for review" />
            {s.low_volume && <Slider label="…up to above silence" v={s.low_volume_db} set={set("low_volume_db")} min={3} max={25} step={1} fmt={(v) => `+${v} dB`} hint="How much louder than the silence level still counts as quiet noise" />}
            <Toggle label="Find breaths between sentences" on={s.breaths} set={set("breaths")} hint="Listed for review; they stay in unless you approve" />
            {s.breaths && <Toggle label="Remove breaths automatically" on={s.remove_breaths} set={set("remove_breaths")} />}
          </section>
          <section className="space-y-2 rounded-xl border border-line p-3">
            <div className="text-xs uppercase tracking-wide text-faint">Filler words (from the transcript)</div>
            <Toggle label="Find filler words (উম, হুম, um, uh…)" on={s.fillers} set={set("fillers")} hint="Needs a transcript: made once with Whisper and reused by Captions and Auto Cut" />
            {s.fillers && (asr.length === 0 ? <p className="text-xs text-amber-300">No Whisper model installed (AI Model Manager).</p> : (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <select value={lang} onChange={(e) => setLang(e.target.value)} className="bg-chip border border-line rounded-lg px-2 h-9 outline-none"><option value="bn">বাংলা</option><option value="en">English</option><option value="auto">Detect</option></select>
                <select value={model ?? ""} onChange={(e) => setModel(e.target.value)} className="bg-chip border border-line rounded-lg px-2 h-9 outline-none">{asr.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
              </div>))}
          </section>
          <button className="text-xs underline text-muted" onClick={() => setS(DEF)}>Reset to defaults</button>
        </div>
      )}
    />
  );
}
