import { useEffect, useState } from "react";
import { renderText, type RenderStats, type RenderStyle } from "../services/engine";

/** Renders text through SX Engine (the same renderer used for export) with a short debounce. */
export function useRenderedText(text: string, fontId: string | null | undefined, style: RenderStyle, delayMs = 250) {
  const [url, setUrl] = useState<string | null>(null);
  const [stats, setStats] = useState<RenderStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(style);

  useEffect(() => {
    if (!fontId || !text.trim()) { setUrl(null); setStats(null); return; }
    let cancelled = false;
    let made: string | null = null;
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        const r = await renderText(text, fontId, style);
        made = r.url;
        if (cancelled) { URL.revokeObjectURL(r.url); return; }
        setUrl(r.url); setStats(r.stats); setError(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setBusy(false);
      }
    }, delayMs);
    return () => { cancelled = true; clearTimeout(t); if (made) setTimeout(() => URL.revokeObjectURL(made!), 1000); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, fontId, key, delayMs]);

  return { url, stats, error, busy };
}
