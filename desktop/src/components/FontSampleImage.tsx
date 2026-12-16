import { useEffect, useState } from "react";
import { renderText, type RenderStyle } from "../services/engine";

/** Text drawn by the engine (HarfBuzz) as a picture: for fonts too large for the window to draw without freezing. */
const cache = new Map<string, Promise<string>>();
export function FontSampleImage({ fontId, text, px, style = {} }: { fontId: string; text: string; px: number; style?: RenderStyle }) {
  const [url, setUrl] = useState<string | null>(null);
  const key = JSON.stringify([fontId, text, px, style]);
  useEffect(() => {
    let on = true;
    if (!cache.has(key)) {
      if (cache.size > 200) cache.clear();
      // drawn at 2x for a sharp picture on high-DPI screens
      cache.set(key, renderText(text, fontId, { color: "#FFFFFF", ...style, size: px * 2 }).then((r) => r.url));
    }
    cache.get(key)!.then((u) => on && setUrl(u)).catch(() => { cache.delete(key); });
    return () => { on = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!url) return <span style={{ display: "inline-block", height: px * 1.3 }} />;
  return <img src={url} alt={text} draggable={false} style={{ height: px * 1.5, width: "auto", maxWidth: "none", display: "inline-block", verticalAlign: "middle" }} />;
}
