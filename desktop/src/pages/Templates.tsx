import { LayoutTemplate, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, templatePreview, type Template } from "../services/engine";
import { useApp } from "../stores/app";
import { PENDING_TEMPLATE } from "./MotionGraphics";

export function Templates() {
  const { notify, go } = useApp();
  const [cat, setCat] = useState<string>("all");
  const { data, reload } = useEngineData(() => Engine.templates(), []);
  const list = (data?.templates ?? []).filter((t) => cat === "all" || (cat === "mine" ? !t.builtin : t.category === cat));

  const use = (t: Template) => {
    localStorage.setItem(PENDING_TEMPLATE, JSON.stringify({ category: t.category, name: t.name, data: t.data, at: Date.now() }));
    go(t.category === "motion" ? "motion-graphics" : "caption-studio");
  };

  return (
    <Panel title={<span className="flex items-center gap-2"><LayoutTemplate size={18} className="text-violet-400" /> Templates</span>}
      action={<div className="flex gap-1.5 text-sm">
        {[["all", "All"], ["captions", "Caption styles"], ["motion", "Motion graphics"], ["mine", "Mine"]].map(([k, l]) => (
          <button key={k} onClick={() => setCat(k)} className={`px-3 h-8 rounded-full ${cat === k ? "grad-accent text-white" : "bg-chip"}`}>{l}</button>
        ))}
      </div>}>
      {cat === "mine" && list.length === 0 && <p className="text-sm text-muted">You haven't saved any yet. Use “Save as template” in Caption Studio or Motion Graphics.</p>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {list.map((t) => <Card key={t.id} t={t} onUse={() => use(t)} onDelete={t.builtin ? undefined : async () => {
          try { await Engine.deleteTemplate(t.id); reload(); notify("Template deleted", "success"); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
        }} />)}
      </div>
      <p className="text-xs text-faint mt-4">Built-in templates are SX Studio's own designs and are free to use in any video, including commercial work. Templates store only settings, never your media or fonts.</p>
    </Panel>
  );
}

function Card({ t, onUse, onDelete }: { t: Template; onUse: () => void; onDelete?: () => void }) {
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null, stop = false;
    templatePreview(t.id).then((u) => { url = u; if (!stop) setImg(u); else URL.revokeObjectURL(u); }).catch(() => setImg(null));
    return () => { stop = true; if (url) URL.revokeObjectURL(url); };
  }, [t.id]);
  return (
    <div className="rounded-2xl bg-chip border border-line overflow-hidden flex flex-col">
      <div className="aspect-video bg-black/40">{img && <img src={img} alt="" className="w-full h-full object-cover" />}</div>
      <div className="p-3 flex-1 flex flex-col gap-1.5">
        <div className="flex items-center gap-2"><span className="font-medium">{t.name}</span>
          <span className="ml-auto text-[11px] px-1.5 py-0.5 rounded bg-black/30 text-muted">{t.category === "motion" ? "Motion" : "Captions"}</span></div>
        <div className="text-[11px] text-faint">{t.builtin ? "Built-in · free to use" : "Your template"}</div>
        <div className="flex gap-2 mt-auto pt-1">
          <PrimaryButton onClick={onUse}>Use</PrimaryButton>
          {onDelete && <GhostButton onClick={onDelete}><Trash2 size={14} /></GhostButton>}
        </div>
      </div>
    </div>
  );
}
