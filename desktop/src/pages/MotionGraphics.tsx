import { useToolStep } from "../lib/toolSteps";
import { useEffect, useState } from "react";
import { Engine, type MgComp } from "../services/engine";
import { useApp } from "../stores/app";
import { Editor } from "./motion/Editor";
import { Library } from "./motion/Library";

export const PENDING_TEMPLATE = "sx-pending-template";

/** A template picked in Templates, for `category`. It is cleared a few seconds after use, not at once: page
 *  transitions can mount the page twice and the second mount must still see it. */
export function readPendingTemplate<T>(category: "captions" | "motion"): { name: string; data: T } | null {
  try {
    const t = JSON.parse(localStorage.getItem(PENDING_TEMPLATE) ?? "null");
    if (t?.category !== category) return null;
    window.setTimeout(() => { if (localStorage.getItem(PENDING_TEMPLATE) === JSON.stringify(t)) localStorage.removeItem(PENDING_TEMPLATE); }, 4000);
    return t;
  } catch { return null; }
}

/** Motion Graphics Studio: the preset library, and the layer/keyframe editor. */
export function MotionGraphics() {
  const { notify } = useApp();
  const [open, setOpen] = useState<{ comp: MgComp; id: string | null; n: number } | null>(null);
  useToolStep("mg-open", open, setOpen);                     // Back: editor → library
  // a motion template chosen in Templates (old form-style ones are turned into layers by the engine)
  const [pending] = useState(() => readPendingTemplate<Record<string, unknown>>("motion"));
  useEffect(() => {
    if (!pending) return;
    Engine.mgClean(pending.data).then((c) => { setOpen({ comp: { ...c, name: pending.name }, id: null, n: Date.now() }); notify(`Template “${pending.name}” opened — change it to yours`, "info"); })
      .catch((e) => notify(e instanceof Error ? e.message : String(e), "error"));
  }, [pending, notify]);
  if (open) return <Editor key={open.n} initial={open.comp} id={open.id} onBack={() => setOpen(null)} />;
  return <Library onOpen={(comp, id) => setOpen({ comp: structuredClone(comp), id, n: Date.now() })} />;
}
