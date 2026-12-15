import { useEffect, useRef, useState } from "react";
import { Engine, type JobInfo } from "../services/engine";

export const isActive = (j?: JobInfo | null) => !!j && (j.status === "queued" || j.status === "running");

/** Polls a background job until it ends, then calls onDone once. */
export function useJob(onDone?: (j: JobInfo) => void) {
  const [job, setJob] = useState<JobInfo | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!isActive(job)) return;
    const t = setInterval(async () => {
      try {
        const j = await Engine.job(job!.id);
        setJob(j);
        if (!isActive(j)) done.current?.(j);
      } catch { /* engine restarting */ }
    }, 600);
    return () => clearInterval(t);
  }, [job]);
  return [job, setJob] as const;
}
