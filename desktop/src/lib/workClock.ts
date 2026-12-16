/**
 * Work time in SX Studio, minute by minute: a minute counts as worked when there was any click, typing or scrolling
 * in the app during it. Kept on this computer (localStorage) for two days; used by the Dashboard's Creative Growth
 * chart in 10-minute steps.
 */
const KEY = "sx-work-minutes";
const KEEP_MIN = 2 * 24 * 60;
let minutes: Set<number> | null = null;
let lastSaved = -1;

const nowMin = () => Math.floor(Date.now() / 60000);
function load(): Set<number> {
  if (minutes) return minutes;
  try { minutes = new Set<number>(JSON.parse(localStorage.getItem(KEY) ?? "[]")); } catch { minutes = new Set(); }
  return minutes;
}
function mark() {
  const m = nowMin();
  if (m === lastSaved) return;   // once a minute is enough
  lastSaved = m;
  const s = load();
  s.add(m);
  for (const k of s) if (k < m - KEEP_MIN) s.delete(k);
  try { localStorage.setItem(KEY, JSON.stringify([...s])); } catch { /* storage full: skip */ }
}

let installed = false;
export function installWorkClock() {
  if (installed) return;
  installed = true;
  for (const ev of ["pointerdown", "keydown", "wheel"]) window.addEventListener(ev, mark, { passive: true, capture: true });
}

export type Slot = { start: Date; worked: number };   // worked = minutes (0–10) with work in this 10-minute slot
/** Today's 10-minute slots, from midnight up to the one running now. */
export function todaySlots(extra: number[] = []): Slot[] {
  const s = new Set([...load(), ...extra]);   // + minutes with a saved action in the engine (also before this version)
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const first = Math.floor(day.getTime() / 60000);
  const n = Math.floor((nowMin() - first) / 10) + 1;
  return Array.from({ length: n }, (_, k) => {
    let worked = 0;
    for (let m = first + k * 10; m < first + k * 10 + 10; m++) if (s.has(m)) worked++;
    return { start: new Date((first + k * 10) * 60000), worked };
  });
}
