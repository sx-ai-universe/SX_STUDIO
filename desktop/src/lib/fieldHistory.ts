/**
 * Undo / Redo for every tool: each change to a field on the page (text, number, slider, dropdown, checkbox, colour)
 * is remembered, and Ctrl+Z / Ctrl+Y (or the Undo / Redo buttons in the top bar) put it back.
 * Editors with their own history (Caption editor, Motion Graphics) handle the keys first; this only steps in when
 * they did not (they call preventDefault).
 */
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Snap = string | boolean;
type Entry = { el: Field; before: Snap; after: Snap; at: number };

const SKIP = new Set(["file", "button", "submit", "reset", "image", "hidden", "password"]);
const undoStack: Entry[] = [];
const redoStack: Entry[] = [];
const known = new WeakMap<Field, Snap>();
let applying = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

function fieldOf(t: EventTarget | null): Field | null {
  const el = t as HTMLElement | null;
  if (!el || !el.closest) return null;
  let f = el.closest("input,textarea,select") as Field | null;
  if (!f) f = (el.closest("label") as HTMLLabelElement | null)?.control as Field | null ?? null;
  if (!f || !f.closest("main")) return null;
  if (f instanceof HTMLInputElement && SKIP.has(f.type)) return null;
  return f;
}
const isToggle = (f: Field) => f instanceof HTMLInputElement && (f.type === "checkbox" || f.type === "radio");
const snap = (f: Field): Snap => (isToggle(f) ? (f as HTMLInputElement).checked : f.value);
const isText = (f: Field) => f instanceof HTMLTextAreaElement || (f instanceof HTMLInputElement && !isToggle(f) && f.type !== "color");

function set(f: Field, v: Snap) {
  applying = true;
  try {
    if (isToggle(f)) { if ((f as HTMLInputElement).checked !== v) (f as HTMLInputElement).click(); }
    else {
      const proto = f instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : f instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(f, v as string);
      f.dispatchEvent(new Event("input", { bubbles: true }));
      f.dispatchEvent(new Event("change", { bubbles: true }));
    }
    known.set(f, snap(f));
  } finally { applying = false; }
}

function record(e: Event) {
  if (applying) return;
  const f = fieldOf(e.target);
  if (!f) return;
  const after = snap(f);
  const before = known.has(f) ? known.get(f)! : after;
  known.set(f, after);
  if (before === after) return;
  const top = undoStack[undoStack.length - 1];
  const now = Date.now();
  // typing or dragging a slider is one step, not one per letter
  if (top && top.el === f && !isToggle(f) && f.tagName !== "SELECT" && now - top.at < 1200) { top.after = after; top.at = now; }
  else { undoStack.push({ el: f, before, after, at: now }); if (undoStack.length > 200) undoStack.shift(); }
  redoStack.length = 0;
  changed();
}

function step(from: Entry[], to: Entry[], undo: boolean): boolean {
  while (from.length) {
    const e = from.pop()!;
    if (!e.el.isConnected) continue;   // that tool was closed
    set(e.el, undo ? e.before : e.after);
    e.at = 0;   // the next typing starts a new step
    to.push(e);
    changed();
    return true;
  }
  changed();
  return false;
}
export const undoField = () => step(undoStack, redoStack, true);
export const redoField = () => step(redoStack, undoStack, false);
export const canUndo = () => undoStack.some((e) => e.el.isConnected);
export const canRedo = () => redoStack.some((e) => e.el.isConnected);
export const onHistory = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** A tool was left: its fields are gone, so is their history. */
export const clearFieldHistory = () => { undoStack.length = 0; redoStack.length = 0; changed(); };

/** The Undo / Redo buttons: send the same keys, so an editor with its own history gets them first. */
export const sendUndoKey = (redo = false) =>
  // from the page (like a real key press), so tools listening in the capture phase get it first
  (document.querySelector("main") ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: redo ? "y" : "z", ctrlKey: true, cancelable: true, bubbles: true }));

let installed = false;
export function installFieldHistory() {
  if (installed) return;
  installed = true;
  const remember = (e: Event) => { const f = fieldOf(e.target); if (f && !applying) known.set(f, snap(f)); };
  document.addEventListener("pointerdown", remember, true);
  document.addEventListener("focusin", remember, true);
  document.addEventListener("input", record, true);
  document.addEventListener("change", record, true);
  // bubble phase on window, after the editors' own handlers
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    const redo = k === "y" || (k === "z" && e.shiftKey);
    if (k !== "z" && k !== "y") return;
    const t = e.target as HTMLElement;
    if (t instanceof HTMLElement && t !== document.body && !t.closest("main")) return;   // a dialog, the search box…
    const f = fieldOf(e.target);
    if (f && isText(f) && !undoStack.length && !redoStack.length) return;   // nothing of ours: let the field do it
    e.preventDefault();
    if (redo) redoField(); else undoField();
  });
}
