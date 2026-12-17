/**
 * Back / Forward inside a tool. Opening a file, a project or an editor inside a tool is a step: the top-bar Back
 * (Alt+← / mouse back button) first returns to the tool's previous screen (e.g. "choose a file"), and only when the
 * tool is back at its start goes to the previous tool. Forward opens the screen again.
 *
 * A tool marks its screen values with useToolStep(name, value, setValue). Steps live while the tool is open.
 */
import { useEffect, useRef } from "react";

type Step = { key: string; from: unknown; to: unknown };
const past: Step[] = [];
const future: Step[] = [];
const setters = new Map<string, (v: unknown) => void>();
let moving = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

export const onToolSteps = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const canToolBack = () => past.some((s) => setters.has(s.key));
export const canToolForward = () => future.some((s) => setters.has(s.key));
/** The tool was left: its steps go with it. */
export const clearToolSteps = () => { past.length = 0; future.length = 0; changed(); };

function move(from: Step[], to: Step[], back: boolean): boolean {
  while (from.length) {
    const s = from.pop()!;
    const set = setters.get(s.key);
    if (!set) continue;
    moving = true;
    try { set(back ? s.from : s.to); } finally { setTimeout(() => { moving = false; }, 0); }
    to.push(s);
    changed();
    return true;
  }
  changed();
  return false;
}
export const toolBack = () => move(past, future, true);
export const toolForward = () => move(future, past, false);

/** Mark one screen value of a tool (the open file, project, editor…) so Back / Forward step through it.
 *  `start` is the tool's first screen (nothing open): a tool that opens with the last file already loaded can
 *  still go Back to "choose a file". */
export function useToolStep<T>(key: string, value: T, setValue: (v: T) => void, start: T | null = null) {
  const prev = useRef(value);
  const set = useRef(setValue);
  set.current = setValue;
  useEffect(() => {
    setters.set(key, (v) => set.current(v as T));
    if (!Object.is(prev.current, start) && prev.current !== undefined) past.push({ key, from: start, to: prev.current });
    changed();
    return () => {   // the tool closed: its steps go with it
      setters.delete(key);
      for (const list of [past, future]) for (let i = list.length - 1; i >= 0; i--) if (list[i].key === key) list.splice(i, 1);
      changed();
    };
  }, [key]);
  useEffect(() => {
    const from = prev.current;
    prev.current = value;
    if (Object.is(from, value) || moving) return;
    past.push({ key, from, to: value });
    if (past.length > 100) past.shift();
    future.length = 0;
    changed();
  }, [key, value]);
}
