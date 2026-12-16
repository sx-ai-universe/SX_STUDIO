import { Cpu, Gauge, Leaf, Scale, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useEngineData } from "../../hooks/useEngineData";
import { Engine, type Performance, type PerfMode } from "../../services/engine";
import { useApp } from "../../stores/app";
import { ErrorNote, Panel } from "../ui";

const ICONS: Record<PerfMode, React.ReactNode> = {
  performance: <Gauge size={20} />, balanced: <Scale size={20} />, quality: <Sparkles size={20} />, power_saving: <Leaf size={20} />, cpu: <Cpu size={20} />,
};
const ORDER: PerfMode[] = ["performance", "balanced", "quality", "power_saving", "cpu"];

export function PerformancePanel() {
  const notify = useApp((s) => s.notify);
  const { data, error } = useEngineData(Engine.performance);
  const [perf, setPerf] = useState<Performance | null>(null);
  const [budget, setBudget] = useState(75);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => { if (data) { setPerf(data); setBudget(data.settings.vram_budget_percent); } }, [data]);

  const save = async (patch: Partial<Performance["settings"]>) => {
    setSaveError(null);
    try {
      const p = await Engine.setPerformance(patch);
      setPerf(p);
      setBudget(p.settings.vram_budget_percent);
      if (patch.performance_mode) notify(`Performance mode: ${p.modes[p.settings.performance_mode].label}`, "success");
    } catch (e) { setSaveError(e instanceof Error ? e.message : String(e)); }
  };

  if (error) return <Panel title="Performance Mode"><ErrorNote message={error} /></Panel>;
  if (!perf) return <Panel title="Performance Mode"><p className="text-sm text-muted">Detecting hardware…</p></Panel>;
  const r = perf.recommendation;
  const mode = perf.settings.performance_mode;

  return (
    <Panel title="Performance Mode">
      <div className="grid grid-cols-2 2xl:grid-cols-5 gap-3">
        {ORDER.map((m) => (
          <button key={m} onClick={() => m !== mode && save({ performance_mode: m })}
            className={`text-left rounded-2xl p-4 border transition ${m === mode ? "border-violet-400 bg-violet-500/15" : "border-line bg-chip hover:brightness-125"}`}>
            <div className="flex items-center gap-2 font-semibold"><span className="text-violet-400">{ICONS[m]}</span>{perf.modes[m].label}</div>
            <p className="text-xs text-muted mt-1.5">{perf.modes[m].summary}</p>
          </button>
        ))}
      </div>

      <label className="block mt-5">
        <div className="flex justify-between text-sm">
          <span>GPU memory SX Studio may use</span>
          <span className="font-semibold">{budget}% · {r.vram_budget_gb ? `${(r.vram_budget_gb * budget / perf.settings.vram_budget_percent).toFixed(1)} GB` : "no GPU"}</span>
        </div>
        <input type="range" min={30} max={90} step={5} value={budget} disabled={mode === "cpu"}
          onChange={(e) => setBudget(+e.target.value)}
          onMouseUp={() => budget !== perf.settings.vram_budget_percent && save({ vram_budget_percent: budget })}
          onKeyUp={() => budget !== perf.settings.vram_budget_percent && save({ vram_budget_percent: budget })}
          className="w-full accent-violet-500 mt-2" />
        <p className="text-xs text-faint">The rest stays free for Windows, your browser and Premiere Pro.</p>
      </label>
      {saveError && <div className="mt-3"><ErrorNote message={saveError} /></div>}

      <h3 className="font-semibold mt-5 mb-2">What SX Studio will use in this mode</h3>
      <div className="grid gap-2 text-sm">
        <Rec label="Transcription (captions)" value={`Whisper ${r.transcription.model} · ${r.transcription.device === "cuda" ? "GPU" : "CPU"} · ${r.transcription.compute_type}`} why={r.transcription.why} />
        <Rec label="Video export" value={r.encoding.video_codec ? `${r.encoding.video_codec} · preset ${r.encoding.preset}` : "No encoder available"} why={r.encoding.why} />
        <Rec label="Video decoding" value={r.decoding.hardware ? "GPU (NVDEC)" : "CPU"} why={r.decoding.hardware ? "NVDEC passed a real decode test on this PC." : "Hardware decoding off in this mode or not available."} />
        <Rec label="AI assistant model" value={`${r.llm.size} parameters · ${r.llm.quantization} · ${r.llm.device === "cuda" ? "GPU" : "CPU"}`} why={r.llm.why} />
        <Rec label="Background jobs" value={`${r.max_parallel_jobs} at a time · ${r.cpu_threads} of ${r.cpu_threads_total ?? r.cpu_threads} CPU threads${r.priority === "below_normal" ? " · low priority" : ""}`} why="GPU jobs run one by one so they never fight over video memory. Low priority keeps Windows and other apps smooth; if the PC gets too hot, SX Studio slows down by itself." />
      </div>
      <p className="text-xs text-faint mt-3">Used by captions, export, silence cut, audio clean-up, motion graphics and the AI.</p>
    </Panel>
  );
}

function Rec({ label, value, why }: { label: string; value: string; why: string }) {
  return (
    <div className="rounded-xl bg-chip px-3 py-2" title={why}>
      <div className="flex justify-between gap-3"><span className="text-muted">{label}</span><span className="font-medium text-right">{value}</span></div>
      <div className="text-xs text-faint mt-0.5">{why}</div>
    </div>
  );
}
