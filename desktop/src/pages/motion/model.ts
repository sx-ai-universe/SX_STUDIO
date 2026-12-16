/* Motion Graphics Studio maths for the live preview. Mirrors engine/sx_engine/motion/comp.py line for line
   (easing, keyframes, render scale, layer placement), so the preview is what the export draws. Text and images are
   drawn by the engine (HarfBuzz shaping for Bangla) and only placed here. */
import type { MgComp, MgCounter, MgEase, MgKey, MgLayer } from "../../services/engine";

export const EASES: [MgEase, string][] = [["linear", "Linear"], ["in", "Ease in"], ["out", "Ease out"], ["in_out", "Ease in-out"],
  ["hold", "Hold"], ["bezier", "Cubic Bezier"]];
export const TRANSFORM_PROPS = ["x", "y", "scale_x", "scale_y", "rotation", "opacity", "skew_x", "blur", "reveal"] as const;
export type Prop = (typeof TRANSFORM_PROPS)[number] | "w" | "h" | "color" | "sweep" | "count";
export const BUILTIN_IMAGES: [string, string][] = [["builtin:sx-logo", "SX logo (sample)"]];

const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);

export function bezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  x = clamp(x); x1 = clamp(x1); x2 = clamp(x2);
  const bx = (s: number) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (bx(mid) < x) lo = mid; else hi = mid; }
  const s = (lo + hi) / 2;
  return 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3;
}

export function ease(kind: MgEase, x: number, bez?: number[]): number {
  x = clamp(x);
  switch (kind) {
    case "linear": return x;
    case "in": return x ** 3;
    case "out": return 1 - (1 - x) ** 3;
    case "in_out": return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
    case "hold": return x < 1 ? 0 : 1;
    case "bezier": return bez && bez.length === 4 ? bezier(bez[0], bez[1], bez[2], bez[3], x) : x;
  }
  return x;
}

const rgb = (c: string) => { const h = c.replace("#", ""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const hex = (v: number[]) => "#" + v.map((x) => Math.round(clamp(x, 0, 255)).toString(16).padStart(2, "0")).join("").toUpperCase();
export const mixColor = (a: string, b: string, u: number) => { const A = rgb(a), B = rgb(b); return hex(A.map((x, i) => x + (B[i] - x) * u)); };

export function segment(keys: MgKey[], t: number): [MgKey, MgKey, number] {
  if (t <= keys[0].t) return [keys[0], keys[0], 0];
  const last = keys[keys.length - 1];
  if (t >= last.t) return [last, last, 1];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (a.t <= t && t < b.t) return [a, b, ease(a.ease, (t - a.t) / Math.max(b.t - a.t, 1e-9), a.bez)];
  }
  return [last, last, 1];
}

export function baseValue(l: MgLayer, p: Prop): number | string {
  if (p === "w" || p === "h") return l.shape![p];
  if (p === "color") return (l.shape ?? l.text)!.color;
  if (p === "sweep") return l.shape!.sweep ?? 360;
  if (p === "count") return l.text!.counter!.value;
  return l.transform[p];
}

export function valueAt(l: MgLayer, p: Prop, t: number): number | string {
  const keys = l.keys[p];
  if (!keys?.length) return baseValue(l, p);
  const [a, b, u] = segment(keys, t);
  if (p === "color") return a === b ? (a.v as string) : mixColor(a.v as string, b.v as string, u);
  return (a.v as number) + ((b.v as number) - (a.v as number)) * u;
}
export const num = (l: MgLayer, p: Prop, t: number) => valueAt(l, p, t) as number;

const BN = "০১২৩৪৫৬৭৮৯";
/** The counter's number as shown (same steps as the engine: rounded half up, 1,234 grouping, Bangla digits). */
export function counterText(c: MgCounter, v: number): string {
  const d = c.decimals, n = Math.floor(Math.abs(v) * 10 ** d + 0.5);
  let whole = String(Math.floor(n / 10 ** d));
  const frac = d ? String(n % 10 ** d).padStart(d, "0") : "";
  if (c.group) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let s = (v < 0 && n ? "-" : "") + whole + (d ? "." + frac : "");
  if (c.bengali) s = s.replace(/[0-9]/g, (x) => BN[+x]);
  return c.prefix + s + c.suffix;
}
/** The text a text layer shows at t (a counter's number, or its own text). */
export const textAt = (l: MgLayer, t: number) => (l.text!.counter ? counterText(l.text!.counter, num(l, "count", t)) : l.text!.text);

export function renderScale(l: MgLayer): number {
  const vals = [Math.abs(l.transform.scale_x), Math.abs(l.transform.scale_y)];
  for (const p of ["scale_x", "scale_y"]) for (const k of l.keys[p] ?? []) vals.push(Math.abs(k.v as number));
  return clamp(Math.ceil(Math.max(...vals) * 4) / 4, 1, 3);
}

/** What a text/image picture depends on (colour aside): when this changes, the engine draws it again. */
export function pictureKey(l: MgLayer, color?: string, text?: string): string {
  if (l.type === "image") return `img|${l.image?.asset_id}`;
  if (l.type === "video") return `vid|${l.id}`;
  if (l.type === "audio") return `aud|${l.id}`;
  const { color: base, counter, ...rest } = l.text!;
  if (counter) rest.text = text ?? counterText(counter, counter.value);
  return `txt|${JSON.stringify(rest)}|${renderScale(l)}|${color ?? base}`;
}
/** The texts a counter shows over its time on screen (one per frame, without repeats; at most `max`). */
export function counterTexts(l: MgLayer, fps: number, max = 400): string[] {
  const s = new Set<string>();
  for (let f = Math.floor(l.start * fps); f <= Math.ceil(l.end * fps) && s.size < max; f++) s.add(textAt(l, Math.min(l.end, f / fps)));
  return [...s];
}
/** The colours a text layer is drawn in (its own, or each colour key). */
export function pictureColors(l: MgLayer): string[] {
  if (l.type !== "text") return [];
  const ks = l.keys.color;
  return ks?.length ? [...new Set(ks.map((k) => k.v as string))] : [l.text!.color];
}

export type Pic = { img: CanvasImageSource; w: number; h: number; scale: number };
export type Pics = Map<string, Pic>;

function arcAngles(l: MgLayer, t: number): [number, number] {
  const a0 = ((l.shape!.start_angle ?? -90) * Math.PI) / 180;
  return [a0, a0 + (num(l, "sweep", t) * Math.PI) / 180];
}

function shapePath(ctx: CanvasRenderingContext2D, l: MgLayer, W: number, H: number) {
  const s = l.shape!, sw = s.stroke_width;
  ctx.beginPath();
  if (s.kind === "ellipse") ctx.ellipse(W / 2, H / 2, Math.max(0, W / 2 - sw / 2), Math.max(0, H / 2 - sw / 2), 0, 0, Math.PI * 2);
  else if (s.kind === "triangle") { const i = sw / 2; ctx.moveTo(i, i); ctx.lineTo(W - i, H / 2); ctx.lineTo(i, H - i); ctx.closePath(); }
  else ctx.roundRect(sw / 2, sw / 2, Math.max(0, W - sw), Math.max(0, H - sw), Math.max(0, Math.min(s.radius, W / 2, H / 2) - sw / 2));
}

function revealClip(ctx: CanvasRenderingContext2D, r: number, dir: MgLayer["reveal_dir"], W: number, H: number) {
  if (r >= 0.9999) return;
  ctx.beginPath();
  if (dir === "left") ctx.rect(0, 0, W * r, H);
  else if (dir === "right") ctx.rect(W * (1 - r), 0, W * r, H);
  else if (dir === "up") ctx.rect(0, H * (1 - r), W, H * r);
  else if (dir === "down") ctx.rect(0, 0, W, H * r);
  else ctx.rect(W * (1 - r) / 2, 0, W * r, H);
  ctx.clip();
}

let blendCanvas: HTMLCanvasElement | null = null, baseCanvas: HTMLCanvasElement | null = null, clipCanvas: HTMLCanvasElement | null = null;
const lastCounter = new Map<string, Pic>();

/** Draws frame t of the composition; `scale` = canvas pixels per composition pixel. Returns layers still loading. */
export function drawFrame(ctx: CanvasRenderingContext2D, comp: MgComp, t: number, scale: number, pics: Pics,
  opts: { background?: string | null } = {}): number {
  const bg = opts.background !== undefined ? opts.background : comp.background;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height); }
  let waiting = 0, hasBase = false;
  const Wc = ctx.canvas.width, Hc = ctx.canvas.height;
  const off = (c: HTMLCanvasElement | null) => {
    const o = c ?? document.createElement("canvas");
    if (o.width !== Wc || o.height !== Hc) { o.width = Wc; o.height = Hc; }
    const x = o.getContext("2d")!; x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, Wc, Hc);
    return o;
  };
  comp.layers.forEach((l, i) => {
    if (l.type === "audio") return;
    const clipNext = !!comp.layers[i + 1]?.clip;
    if (!l.clip) {
      // an ordinary layer: drawn on its own first when layers above are clipped to it (they show only on it)
      if (!clipNext) { hasBase = false; const r = drawLayer(ctx, l); if (r === "wait") waiting++; return; }
      baseCanvas = off(baseCanvas);
      const r = drawLayer(baseCanvas.getContext("2d")!, l);
      if (r === "wait") waiting++;
      hasBase = r === "drawn";
      if (hasBase) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(baseCanvas, 0, 0); }
      return;
    }
    if (!hasBase) return;
    clipCanvas = off(clipCanvas);
    const cx = clipCanvas.getContext("2d")!;
    const r = drawLayer(cx, l);
    if (r === "wait") waiting++;
    if (r !== "drawn") return;
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.globalCompositeOperation = "destination-in"; cx.drawImage(baseCanvas!, 0, 0);
    cx.globalCompositeOperation = "source-over";
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(clipCanvas, 0, 0);
  });
  return waiting;

  function drawLayer(ctx: CanvasRenderingContext2D, l: MgLayer): "drawn" | "none" | "wait" {
    if (l.hidden || !(l.start <= t && t < l.end)) return "none";
    const op = num(l, "opacity", t), sx = num(l, "scale_x", t), sy = num(l, "scale_y", t), rv = num(l, "reveal", t);
    if (op <= 0.001 || Math.abs(sx) < 1e-4 || Math.abs(sy) < 1e-4 || rv <= 0) return "none";
    let W: number, H: number, k = 1, pic: CanvasImageSource | null = null;
    if (l.type === "shape") { W = Math.max(1, Math.ceil(num(l, "w", t))); H = Math.max(1, Math.ceil(num(l, "h", t))); }
    else {
      let p: Pic | undefined;
      const ks = l.type === "text" ? l.keys.color : undefined;
      const txt = l.text?.counter ? textAt(l, t) : undefined;
      if (ks?.length) {
        const [a, b, u] = segment(ks, t);
        const pa = pics.get(pictureKey(l, a.v as string, txt)), pb = pics.get(pictureKey(l, b.v as string, txt));
        if (pa && (a === b || u <= 0)) p = pa;
        else if (pb && u >= 1) p = pb;
        else if (pa && pb) { // the two key colours blended over the same shapes: exact colour mix (as the engine)
          blendCanvas ??= document.createElement("canvas");
          blendCanvas.width = pa.w; blendCanvas.height = pa.h;
          const b2 = blendCanvas.getContext("2d")!;
          b2.clearRect(0, 0, pa.w, pa.h); b2.globalCompositeOperation = "source-over"; b2.globalAlpha = 1; b2.drawImage(pa.img, 0, 0);
          b2.globalCompositeOperation = "source-atop"; b2.globalAlpha = u; b2.drawImage(pb.img, 0, 0);
          p = { ...pa, img: blendCanvas };
        }
      } else p = pics.get(pictureKey(l, undefined, txt));
      if (!p && txt !== undefined) p = lastCounter.get(l.id);   // a counter number still loading: keep the last one
      if (!p) return "wait";
      if (txt !== undefined) lastCounter.set(l.id, p);
      pic = p.img; W = p.w; H = p.h; k = p.scale;
    }
    const rot = (num(l, "rotation", t) * Math.PI) / 180, skew = Math.tan((num(l, "skew_x", t) * Math.PI) / 180);
    const blur = num(l, "blur", t) * scale;
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.translate(num(l, "x", t), num(l, "y", t));
    ctx.rotate(rot);
    ctx.transform(1, 0, skew, 1, 0, 0);
    ctx.scale(sx / k, sy / k);
    ctx.translate(-l.transform.anchor_x * W, -l.transform.anchor_y * H);
    revealClip(ctx, rv, l.reveal_dir, W, H);
    ctx.globalAlpha = op;
    ctx.filter = blur > 0.05 ? `blur(${blur}px)` : "none";
    ctx.imageSmoothingQuality = "high";
    if (pic) ctx.drawImage(pic, 0, 0, W, H);
    else if (l.shape!.kind === "arc") {
      const s = l.shape!, sw = s.stroke_width, [a0, a1] = arcAngles(l, t), full = Math.abs(a1 - a0) >= Math.PI * 2 - 1e-4;
      if (Math.abs(a1 - a0) > 0.0008) {
        if (s.fill) {
          ctx.beginPath(); if (!full) ctx.moveTo(W / 2, H / 2);
          ctx.ellipse(W / 2, H / 2, W / 2, H / 2, 0, a0, a1, a1 < a0); ctx.closePath();
          ctx.fillStyle = valueAt(l, "color", t) as string; ctx.fill();
        }
        if (sw > 0) {
          ctx.beginPath(); ctx.ellipse(W / 2, H / 2, Math.max(0, W / 2 - sw / 2), Math.max(0, H / 2 - sw / 2), 0, a0, a1, a1 < a0);
          ctx.lineWidth = sw; ctx.strokeStyle = s.stroke_color; ctx.lineCap = full ? "butt" : "round"; ctx.stroke();
        }
      }
    } else {
      const s = l.shape!;
      shapePath(ctx, l, W, H);
      if (s.fill) { ctx.fillStyle = valueAt(l, "color", t) as string; ctx.fill(); }
      if (s.stroke_width > 0) { ctx.lineWidth = s.stroke_width; ctx.strokeStyle = s.stroke_color; ctx.lineJoin = "round"; ctx.stroke(); }
    }
    ctx.restore();
    return "drawn";
  }
}

/** The layer's corners on the composition (for hit-testing and the selection box). */
export function layerCorners(l: MgLayer, t: number, pics: Pics): [number, number][] | null {
  let W: number, H: number, k = 1;
  if (l.type === "shape") { W = num(l, "w", t); H = num(l, "h", t); }
  else {
    const p = pics.get(pictureKey(l, l.type === "text" ? (l.keys.color?.[0]?.v as string | undefined) : undefined,
      l.text?.counter ? textAt(l, t) : undefined)) ?? (l.text?.counter ? lastCounter.get(l.id) : undefined);
    if (!p) return null;
    W = p.w; H = p.h; k = p.scale;
  }
  const rot = (num(l, "rotation", t) * Math.PI) / 180, skew = Math.tan((num(l, "skew_x", t) * Math.PI) / 180);
  const a = num(l, "scale_x", t) / k, b = num(l, "scale_y", t) / k, c = Math.cos(rot), s = Math.sin(rot);
  const m00 = c * a, m01 = (c * skew - s) * b, m10 = s * a, m11 = (s * skew + c) * b;
  const ax = l.transform.anchor_x * W, ay = l.transform.anchor_y * H, x = num(l, "x", t), y = num(l, "y", t);
  return ([[0, 0], [W, 0], [W, H], [0, H]] as const).map(([px, py]) =>
    [x + m00 * (px - ax) + m01 * (py - ay), y + m10 * (px - ax) + m11 * (py - ay)] as [number, number]);
}

export function inside(pt: [number, number], poly: [number, number][]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

// ---------------- editing helpers (all return new objects) ----------------
export const newId = () => Math.random().toString(16).slice(2, 12).padEnd(10, "0");
export const keyAt = (l: MgLayer, p: Prop, t: number) => (l.keys[p] ?? []).find((k) => Math.abs(k.t - t) < 1e-3);

/** Sets a value: on the key at t if the prop is animated (a new key if none is there), else the base value. */
export function setValue(l: MgLayer, p: Prop, t: number, v: number | string): MgLayer {
  const ks = l.keys[p];
  if (ks?.length) {
    const i = ks.findIndex((k) => Math.abs(k.t - t) < 1e-3);
    const prev = segment(ks, t)[0];
    const next = i >= 0 ? ks.map((k, j) => (j === i ? { ...k, v } : k)) : [...ks, { t, v, ease: prev.ease, bez: prev.bez }].sort((a, b) => a.t - b.t);
    return { ...l, keys: { ...l.keys, [p]: next } };
  }
  if (p === "w" || p === "h") return { ...l, shape: { ...l.shape!, [p]: v as number } };
  if (p === "color") return l.shape ? { ...l, shape: { ...l.shape, color: v as string } } : { ...l, text: { ...l.text!, color: v as string } };
  return { ...l, transform: { ...l.transform, [p]: v as number } };
}

/** Diamond click: adds a key with the current value, or removes the key at t (the last one turns it static). */
export function toggleKey(l: MgLayer, p: Prop, t: number): MgLayer {
  const ks = l.keys[p] ?? [];
  const at = ks.findIndex((k) => Math.abs(k.t - t) < 1e-3);
  if (at >= 0) {
    const rest = ks.filter((_, j) => j !== at);
    const keys = { ...l.keys };
    if (rest.length) keys[p] = rest;
    else delete keys[p];
    const base = setValue({ ...l, keys: {} }, p, t, ks[at].v);   // the value stays as it was
    return { ...base, keys };
  }
  const v = valueAt(l, p, t);
  return { ...l, keys: { ...l.keys, [p]: [...ks, { t, v, ease: "out" as MgEase }].sort((a, b) => a.t - b.t) } };
}

export function keyTimes(l: MgLayer): number[] {
  const s = new Set<number>();
  for (const ks of Object.values(l.keys)) for (const k of ks ?? []) s.add(Math.round(k.t * 1000) / 1000);
  return [...s].sort((a, b) => a - b);
}

/** Moves every key of the layer that sits at `from` to `to` (dragging a diamond on the timeline). */
export function moveKeys(l: MgLayer, from: number, to: number): MgLayer {
  const keys: MgLayer["keys"] = {};
  for (const [p, ks] of Object.entries(l.keys))
    keys[p] = (ks ?? []).filter((k) => Math.abs(k.t - to) >= 1e-3 || Math.abs(k.t - from) < 1e-3)
      .map((k) => (Math.abs(k.t - from) < 1e-3 ? { ...k, t: to } : k)).sort((a, b) => a.t - b.t);
  return { ...l, keys };
}

export function removeKeysAt(l: MgLayer, t: number): MgLayer {
  const keys: MgLayer["keys"] = {};
  for (const [p, ks] of Object.entries(l.keys)) {
    const rest = (ks ?? []).filter((k) => Math.abs(k.t - t) >= 1e-3);
    if (rest.length) keys[p] = rest;
  }
  return { ...l, keys };
}

export const fmtTime = (t: number, fps: number) => {
  const s = Math.floor(t), f = Math.round((t - s) * fps);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
};

/** Makes `l` follow tracked points [t, x, y] (keys on x and y), keeping its distance from the spot at the first point. */
export function applyTrack(l: MgLayer, points: [number, number, number][]): MgLayer {
  if (!points.length) return l;
  const t0 = points[0][0], a = t0, b = points[points.length - 1][0];
  const dx = num(l, "x", t0) - points[0][1], dy = num(l, "y", t0) - points[0][2];
  const keys = { ...l.keys };
  for (const [p, d, col] of [["x", dx, 1], ["y", dy, 2]] as const) {
    const keep = (l.keys[p] ?? []).filter((k) => k.t < a - 1e-4 || k.t > b + 1e-4);
    keys[p] = [...keep, ...points.map((q) => ({ t: q[0], v: Math.round((q[col] + d) * 100) / 100, ease: "linear" as MgEase }))].sort((m, n) => m.t - n.t);
  }
  return { ...l, keys };
}
