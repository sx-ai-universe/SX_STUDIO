import { MessageSquareText } from "lucide-react";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, type CapLayer, type ImportResult } from "../services/engine";
import { useApp } from "../stores/app";
import { GhostButton } from "./ui";

/**
 * Caption Studio is the place where everything comes together: any tool's result can be sent there in one click.
 *  - "main": the result becomes the video you work on (a cut video, cleaned audio…)
 *  - "layer": the result is put on the open video as a layer you can move, resize, time and change
 *    (a motion graphic, a picture, a sound, a text…)
 */
export type Incoming =
  | { main: string; label: string }
  | { layer: Partial<CapLayer> & Pick<CapLayer, "kind" | "name">; label: string };

const KEY = "sx-cap-incoming";
export const readIncoming = (): Incoming | null => { try { return JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { return null; } };
export const clearIncoming = () => localStorage.removeItem(KEY);
export const hasIncomingLayer = () => !!(readIncoming() as { layer?: unknown } | null)?.layer;

export function GoToCaptionStudio({ path, as, layer, label = "Go to Caption Studio", className }: {
  /** a file on disk (it is added to Assets so Caption Studio can show it) */
  path?: string;
  as: "main" | "layer";
  /** for a layer: kind, name, text… (kind is guessed from the file when a path is given) */
  layer?: Partial<CapLayer>;
  label?: string; className?: string;
}) {
  const { go, notify } = useApp();
  const send = (item: Incoming) => { localStorage.setItem(KEY, JSON.stringify(item)); go("caption-studio"); };
  const name = layer?.name ?? (path ? path.split(/[\\/]/).pop()! : "Layer");
  const [job, setJob] = useJob((j) => {
    if (j.status !== "done") { notify(`Could not open it: ${j.error ?? j.status}`, "error"); return; }
    const r = j.result as ImportResult;
    const it = r.imported[0] ?? r.updated[0];
    if (!it) { notify(r.errors[0]?.reason ?? r.skipped[0]?.reason ?? "This file could not be added", "error"); return; }
    if (as === "main") send({ main: it.id, label: name });
    else {
      const k = (it as { kind?: string }).kind;
      const kind = k === "image" ? "image" : k === "audio" ? "audio" : layer?.kind ?? "video";
      send({ layer: { ...layer, kind, name, path, asset_id: it.id }, label: name });
    }
  });
  const click = async () => {
    if (!path) { send({ layer: { kind: "text", name, ...layer }, label: name }); return; }
    try { setJob(await Engine.importAssets([path])); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  return (
    <GhostButton className={className} disabled={isActive(job)} onClick={click}
      title={as === "main" ? "Open this in Caption Studio to add captions, layers and everything else"
        : "Put this on your video in Caption Studio as a layer you can move, resize and change"}>
      <MessageSquareText size={15} /> {isActive(job) ? "Opening…" : label}
    </GhostButton>
  );
}
