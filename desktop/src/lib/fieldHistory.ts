/**
 * Undo / Redo for every tool. After each click, choice or bit of typing inside the tool (<main>), the tool's own
 * React state is compared with how it was just before; what changed is one step. Undo puts those values back,
 * Redo puts them forward again — this covers buttons and cards (style, animation, mode…) as well as text boxes,
 * sliders, dropdowns and checkboxes, without each tool having to keep its own history.
 *
 * Keys: Ctrl+Z = undo, Ctrl+Shift+Z = redo (also the Undo / Redo buttons in the top bar).
 * Editors with their own history (Caption editor, Motion Graphics, cut review) handle the keys first and call
 * preventDefault; this only steps in when they did not.
 *
 * It reads React's state hooks from the fiber tree (React 18): the state queue of each useState / useReducer is
 * stable for the life of a component, so it identifies the value; `queue.dispatch` sets it back.
 */
type Queue = { dispatch: (v: unknown) => void; lastRenderedState: unknown };
type Change = { q: Queue; before: unknown; after: unknown } | { m: HTMLMediaElement; before: number; after: number };
type Media = Map<HTMLMediaElement, { t: number; at: number; playing: boolean }>;
type Entry = { changes: Change[]; at: number; typing: boolean };
type Fiber = { tag: number; type: unknown; stateNode: unknown; child: Fiber | null; sibling: Fiber | null; return: Fiber | null; memoizedState: unknown; alternate: Fiber | null };

const undoStack: Entry[] = [];
const redoStack: Entry[] = [];
let applying = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

/* ---------- reading the tool's state ---------- */
function rootOf(el: Element): Fiber | null {
  const k = Object.keys(el).find((x) => x.startsWith("__reactFiber$"));
  let f = k ? ((el as unknown as Record<string, Fiber>)[k]) : null;
  while (f && f.return) f = f.return;
  // HostRoot: its FiberRoot knows which tree is on screen now
  const root = f && (f.stateNode as { current?: Fiber } | null);
  return root?.current ?? null;
}
function find(f: Fiber | null, el: Element): Fiber | null {
  for (let x = f; x; x = x.sibling) {
    if (x.stateNode === el) return x;
    const c = find(x.child, el);
    if (c) return c;
  }
  return null;
}
const isQueue = (q: unknown): q is Queue => !!q && typeof (q as Queue).dispatch === "function" && "lastRenderedState" in (q as object);
/** Values that are not "the user's choices": running jobs, functions, DOM nodes. */
function keepable(v: unknown): boolean {
  if (typeof v === "function") return false;
  if (v && typeof v === "object") {
    if (v instanceof Node || v instanceof Event) return false;
    const o = v as Record<string, unknown>;
    if ("status" in o && "progress" in o && "id" in o) return false;   // a job
  }
  return true;
}
function snapshot(): Map<Queue, unknown> {
  const out = new Map<Queue, unknown>();
  const main = document.querySelector("main");
  if (!main) return out;
  const host = find(rootOf(main), main);
  if (!host) return out;
  const walk = (f: Fiber | null) => {
    for (let x = f; x; x = x.sibling) {
      if (typeof x.type === "function" || (x.type && typeof x.type === "object")) {
        let h = x.memoizedState as { queue?: unknown; next?: unknown } | null;
        let guard = 0;
        while (h && typeof h === "object" && guard++ < 200) {
          if (isQueue(h.queue)) out.set(h.queue, h.queue.lastRenderedState);
          h = h.next as typeof h;
        }
      }
      walk(x.child);
    }
  };
  walk(host.child);
  return out;
}

/** Where each video / audio in the tool is: a jump (clicking a region, the timeline…) is a step too. */
function mediaNow(): Media {
  const out: Media = new Map();
  document.querySelectorAll("main video, main audio").forEach((m) => {
    const el = m as HTMLMediaElement;
    out.set(el, { t: el.currentTime, at: performance.now(), playing: !el.paused });
  });
  return out;
}
/* State that changes by itself (a playing clock, progress, data arriving) is not the user's step. */
const volatile = new WeakSet<Queue>();
let sample: Map<Queue, unknown> | null = null;
function watchIdle() {
  window.setInterval(() => {
    if (before !== null || applying || document.hidden) return;
    const now = snapshot();
    if (sample) for (const [q, v] of now) if (sample.has(q) && !Object.is(sample.get(q), v)) volatile.add(q);
    sample = now;
  }, 400);
}
const rebase = () => { sample = null; };

/* ---------- recording ---------- */
let before: Map<Queue, unknown> | null = null;
let beforeMedia: Media | null = null;
let timer = 0;
let typing = false;

function begin(e: Event) {
  if (applying) return;
  const t = e.target as HTMLElement | null;
  if (!t?.closest?.("main")) return;
  if (t.closest("button[title^='Undo'],button[title^='Redo']")) return;   // a tool's own undo buttons
  if (before === null) { before = snapshot(); beforeMedia = mediaNow(); }
}
function settle(e: Event) {
  if (applying || before === null) return;
  const t = e.target as HTMLElement | null;
  if (t && t !== document.body && !t.closest?.("main")) return;
  if (e.type === "input" || e.type === "keyup") typing = typing || (e.target as HTMLElement)?.matches?.("input[type=text],input[type=number],input:not([type]),textarea") === true;
  clearTimeout(timer);
  timer = window.setTimeout(commit, 350);
}
function commit() {
  const b = before, bm = beforeMedia;
  before = null; beforeMedia = null;
  rebase();
  if (!b) return;
  const now = snapshot();
  const changes: Change[] = [];
  for (const [q, v] of now) {
    if (!b.has(q) || volatile.has(q)) continue;   // new panel, or something that changes by itself
    const old = b.get(q);
    if (!Object.is(old, v) && keepable(old) && keepable(v)) changes.push({ q, before: old, after: v });
  }
  for (const [m, a] of mediaNow()) {
    const o = bm?.get(m);
    if (!o) continue;
    const expected = o.t + (o.playing ? (a.at - o.at) / 1000 * m.playbackRate : 0);
    if (Math.abs(a.t - expected) > 0.4) changes.push({ m, before: o.t, after: a.t });   // a jump, not playing on
  }
  const wasTyping = typing;
  typing = false;
  if (!changes.length) return;
  const top = undoStack[undoStack.length - 1];
  const t = Date.now();
  // typing in one box is one step, not one per letter
  if (wasTyping && top?.typing && t - top.at < 1500 && changes.every((c) => "q" in c && top.changes.some((x) => "q" in x && x.q === c.q))) {
    for (const c of changes) (top.changes.find((x) => "q" in x && "q" in c && x.q === c.q) as { after: unknown }).after = c.after;
    top.at = t;
  } else {
    undoStack.push({ changes, at: t, typing: wasTyping });
    if (undoStack.length > 200) undoStack.shift();
  }
  redoStack.length = 0;
  changed();
}

/* ---------- undo / redo ---------- */
function step(from: Entry[], to: Entry[], undo: boolean): boolean {
  if (before !== null) { clearTimeout(timer); commit(); }   // finish a step still being recorded
  const live = snapshot();
  while (from.length) {
    const e = from.pop()!;
    const alive = e.changes.filter((c) => ("q" in c ? live.has(c.q) : c.m.isConnected));
    if (!alive.length) continue;                    // that part of the tool is gone
    applying = true;
    try {
      for (const c of alive) {
        if ("q" in c) c.q.dispatch(undo ? c.before : c.after);
        else c.m.currentTime = undo ? c.before : c.after;
      }
    } finally { setTimeout(() => { applying = false; rebase(); }, 60); }
    e.at = 0;                                       // the next typing starts a new step
    to.push(e);
    changed();
    return true;
  }
  changed();
  return false;
}
export const undoField = () => step(undoStack, redoStack, true);
export const redoField = () => step(redoStack, undoStack, false);
export const canUndo = () => undoStack.length > 0 || before !== null;
export const canRedo = () => redoStack.length > 0;
export const onHistory = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** A tool was left: its state is gone, so is its history. */
export const clearFieldHistory = () => { undoStack.length = 0; redoStack.length = 0; before = null; beforeMedia = null; clearTimeout(timer); rebase(); changed(); };

/** The Undo / Redo buttons: send the same keys from the page, so an editor with its own history gets them first. */
export const sendUndoKey = (redo = false) =>
  (document.querySelector("main") ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: redo, cancelable: true, bubbles: true }));

/** Ctrl+Z → undo, Ctrl+Shift+Z → redo (the key may come as "Z" with Shift held). */
export const undoKey = (e: KeyboardEvent): "undo" | "redo" | null =>
  (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z" ? (e.shiftKey ? "redo" : "undo") : null;

let installed = false;
export function installFieldHistory() {
  if (installed) return;
  installed = true;
  watchIdle();
  document.addEventListener("pointerdown", begin, true);
  document.addEventListener("keydown", (e) => { if (!e.ctrlKey && !e.metaKey && !e.altKey) begin(e); }, true);
  document.addEventListener("focusin", begin, true);
  document.addEventListener("click", begin, true);   // a click without a pointer (Enter / Space on a button)
  for (const k of ["click", "input", "change", "keyup"]) document.addEventListener(k, settle, true);
  // bubble phase on window, after the editors' own handlers
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    const what = undoKey(e);
    if (!what) return;
    const t = e.target as HTMLElement;
    if (t instanceof HTMLElement && t !== document.body && !t.closest("main")) return;   // a dialog, the search box…
    // inside a text box with nothing of ours to undo: let the box undo its own typing
    if (t?.matches?.("input,textarea") && !undoStack.length && !redoStack.length && before === null) return;
    e.preventDefault();
    if (what === "redo") redoField(); else undoField();
  });
}
