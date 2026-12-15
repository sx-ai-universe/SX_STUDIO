import { useEffect, useState } from "react";
import { streamStats, type SystemStats } from "../services/engine";

const HISTORY = 60; // seconds of history kept for the mini charts

/** Live system stats over WebSocket, with the last 60 samples for charts. Reconnects if the link drops. */
export function useLiveStats() {
  const [latest, setLatest] = useState<SystemStats | null>(null);
  const [history, setHistory] = useState<SystemStats[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let stop: (() => void) | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let alive = true;

    const open = async () => {
      try {
        stop = await streamStats(
          (s) => { setConnected(true); setLatest(s); setHistory((h) => [...h.slice(-(HISTORY - 1)), s]); },
          () => { setConnected(false); if (alive) retry = setTimeout(open, 2000); },
        );
        if (!alive) stop();
      } catch {
        setConnected(false);
        if (alive) retry = setTimeout(open, 2000);
      }
    };
    open();
    return () => { alive = false; clearTimeout(retry); stop?.(); };
  }, []);

  return { latest, history, connected };
}
