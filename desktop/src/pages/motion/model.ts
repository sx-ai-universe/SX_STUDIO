/* Motion Graphics Studio maths for the live preview. Mirrors engine/sx_engine/motion/comp.py line for line
   (easing, keyframes, render scale, layer placement), so the preview is what the export draws. Text and images are
   drawn by the engine (HarfBuzz shaping for Bangla) and only placed here. */
import type { MgAnimator, MgComp, MgCounter, MgEase, MgKey, MgLayer, MgParticles } from "../../services/engine";

export const EASES: [MgEase, string][] = [["linear", "Linear"], ["in", "Ease in"], ["out", "Ease out"], ["in_out", "Ease in-out"],
  ["hold", "Hold"], ["bezier", "Cubic Bezier"]];
export const TRANSFORM_PROPS = ["x", "y", "scale_x", "scale_y", "rotation", "opacity", "skew_x", "blur", "reveal", "rotate_x", "rotate_y"] as const;
export type Prop = (typeof TRANSFORM_PROPS)[number] | "w" | "h" | "color" | "sweep" | "count" | "draw_start" | "draw_end" | "path_pos";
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
  if (p === "draw_start") return l.shape?.draw_start ?? 0;
  if (p === "draw_end") return l.shape?.draw_end ?? 1;
  if (p === "path_pos") return l.motion_path?.pos ?? 0;
  return l.transform[p] ?? 0;   // (rotate_x / rotate_y are missing in graphics saved before 3D existed)
}

export function valueAt(l: MgLayer, p: Prop, t: number): number | string {
  const mp = l.motion_path;
  if (mp?.on && mp.points.length >= 2 && (p === "x" || p === "y" || p === "rotation")) {   // the path gives the position
    const [[px, py], ang] = pathPoint(mp.points, mp.smooth, rawValue(l, "path_pos", t) as number);
    return p === "x" ? px : p === "y" ? py : (rawValue(l, "rotation", t) as number) + (mp.orient ? ang : 0);
  }
  return rawValue(l, p, t);
}
function rawValue(l: MgLayer, p: Prop, t: number): number | string {
  const keys = l.keys[p];
  if (!keys?.length) return baseValue(l, p);
  const [a, b, u] = segment(keys, t);
  if (p === "color") return a === b ? (a.v as string) : mixColor(a.v as string, b.v as string, u);
  return (a.v as number) + ((b.v as number) - (a.v as number)) * u;
}
export const num = (l: MgLayer, p: Prop, t: number) => valueAt(l, p, t) as number;

type Pt = [number, number];
/** The curve through the points as short straight pieces (uniform Catmull-Rom when smooth): same as comp.flatten. */
export function flatten(points: Pt[], smooth: boolean, closed = false, seg = 16): Pt[] {
  let P = points.map(([a, b]) => [a, b] as Pt);
  if (P.length < 2) return P;
  if (closed) P = [...P, P[0]];
  if (!smooth || P.length < 3) return P;
  const n = P.length, out: Pt[] = [P[0]];
  for (let i = 0; i < n - 1; i++) {
    const p0 = closed ? (i > 0 ? P[i - 1] : P[n - 2]) : P[Math.max(0, i - 1)];
    const p3 = closed ? (i + 2 < n ? P[i + 2] : P[1]) : P[Math.min(n - 1, i + 2)];
    const p1 = P[i], p2 = P[i + 1];
    for (let j = 1; j <= seg; j++) {
      const u = j / seg, u2 = u * u, u3 = u2 * u;
      out.push([0, 1].map((c) => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * u + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * u2
        + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * u3)) as Pt);
    }
  }
  return out;
}
function lengths(pts: Pt[]): number[] {
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return acc;
}
function at(pts: Pt[], acc: number[], d: number): [Pt, number] {
  d = Math.max(0, Math.min(acc[acc.length - 1], d));
  let i = 1;
  while (i < acc.length - 1 && acc[i] < d) i++;
  const seg = acc[i] - acc[i - 1], u = seg <= 1e-12 ? 0 : (d - acc[i - 1]) / seg;
  const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
  return [[x0 + (x1 - x0) * u, y0 + (y1 - y0) * u], i];
}
export function pathPoint(points: Pt[], smooth: boolean, pos: number): [Pt, number] {
  const pts = flatten(points, smooth), acc = lengths(pts);
  if (acc[acc.length - 1] <= 1e-9) return [pts[0], 0];
  const [q, i] = at(pts, acc, pos * acc[acc.length - 1]);
  return [q, (Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]) * 180) / Math.PI];
}
function trim(pts: Pt[], a: number, b: number): Pt[] {
  const acc = lengths(pts), L = acc[acc.length - 1];
  if (L <= 1e-9 || b <= a) return [];
  const [pa, ia] = at(pts, acc, a * L), [pb, ib] = at(pts, acc, b * L);
  return [pa, ...pts.slice(ia, ib), pb];
}
function arrowHead(pts: Pt[], sw: number): Pt[] | null {
  for (let j = pts.length - 1; j > 0; j--) {
    const [x0, y0] = pts[j - 1], [x1, y1] = pts[j], L = Math.hypot(x1 - x0, y1 - y0);
    if (L > 1e-6) {
      const dx = (x1 - x0) / L, dy = (y1 - y0) / L, [ex, ey] = pts[pts.length - 1];
      const bx = ex - dx * sw * 3, by = ey - dy * sw * 3, hw = sw * 1.8;
      return [[ex + dx * sw * 0.6, ey + dy * sw * 0.6], [bx - dy * hw, by + dx * hw], [bx + dy * hw, by - dx * hw]];
    }
  }
  return null;
}
/** A line shape as drawn: the visible part and its arrow heads (comp.path_strokes). */
export function pathStrokes(l: MgLayer, W: number, H: number, a: number, b: number): [Pt[], Pt[][]] {
  const s = l.shape!;
  const vis = trim(flatten((s.points ?? []).map(([u, v]) => [u * W, v * H] as Pt), s.smooth ?? true, s.closed ?? false), a, b);
  const heads: (Pt[] | null)[] = [];
  if (vis.length >= 2 && s.stroke_width > 0) {
    const L = lengths(vis), hs = Math.min(s.stroke_width, L[L.length - 1] / 4);
    if (s.arrow === "end" || s.arrow === "both") heads.push(arrowHead(vis, hs));
    if (s.arrow === "both") heads.push(arrowHead([...vis].reverse(), hs));
  }
  return [vis, heads.filter((h): h is Pt[] => !!h)];
}

// ---------- text animator (comp.anim_*) ----------
const animEase = (kind: MgAnimator["ease"], x: number) => (kind === "back" ? bezier(0.34, 1.56, 0.64, 1, clamp(x)) : ease(kind, x));
export function animOrders(n: number, order: MgAnimator["order"]): number[] {
  const idx = Array.from({ length: n }, (_, i) => i);
  if (order === "backward") return idx.map((i) => n - 1 - i);
  if (order === "center") return idx.map((i) => Math.floor(Math.abs(i - (n - 1) / 2)));
  if (order === "random") {
    const rank = [...idx].sort((a, b) => prand(977, a, 3) - prand(977, b, 3) || a - b), out = new Array(n).fill(0);
    rank.forEach((i, r) => (out[i] = r));
    return out;
  }
  return idx;
}
export function animState(an: MgAnimator, o: number, omax: number, tl: number, life: number) {
  let f = 1 - animEase(an.ease, (tl - an.delay - o * an.stagger) / an.duration);
  if (an.exit) f = Math.max(f, animEase(an.ease, (tl - (life - an.duration - omax * an.stagger + o * an.stagger)) / an.duration));
  return { op: 1 + (an.opacity - 1) * f, dx: an.dx * f, dy: an.dy * f, sc: 1 + (an.scale - 1) * f, rot: an.rotation * f, blur: an.blur * f };
}
export const animated = (l: MgLayer) => l.type === "text" && !!l.text?.animator?.on && !l.text.counter;
/** Where the animator's pieces of a text layer are kept (they depend on the text and its scale). */
export function unitsKey(l: MgLayer): string {
  const { counter: _c, ...rest } = l.text!;
  return `units|${JSON.stringify(rest)}|${renderScale(l)}`;
}
export const MB_SAMPLES = 8, MB_SHUTTER = 0.5;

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

export type Pic = { img: CanvasImageSource; w: number; h: number; scale: number;
  units?: { img: CanvasImageSource; x: number; y: number; w: number; h: number }[] };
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
const fx: Record<string, HTMLCanvasElement> = {};
/** A reusable off-screen canvas of the given size, cleared. */
function scratch(name: string, W: number, H: number): HTMLCanvasElement {
  const o = (fx[name] ??= document.createElement("canvas"));
  if (o.width !== W || o.height !== H) { o.width = W; o.height = H; }
  const x = o.getContext("2d")!; x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.filter = "none";
  x.globalCompositeOperation = "source-over"; x.clearRect(0, 0, W, H);
  return o;
}

/* ---------- particles (same integer maths as comp.prand / comp.particle) ---------- */
export function prand(seed: number, i: number, k: number): number {
  let x = (Math.imul(seed, 374761393) + Math.imul(i, 668265263) + Math.imul(k, 2246822519 | 0)) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}
export function particle(p: MgParticles, i: number, ageT: number) {
  const r = (k: number) => prand(p.seed, i, k);
  const life = p.life, span = p.emit_time + (p.prewarm ? life : 0);
  const born = (p.prewarm ? -life : 0) + r(0) * span, L = life * (1 - p.life_var * r(1)), age = ageT - born;
  if (age < 0 || age >= L) return null;
  const ang = ((p.direction + (r(4) - 0.5) * p.spread) * Math.PI) / 180, v = p.speed * (1 - p.speed_var * r(5));
  const x = (r(2) - 0.5) * p.emitter_w + Math.cos(ang) * v * age + 0.5 * p.wind * age * age;
  const y = (r(3) - 0.5) * p.emitter_h + Math.sin(ang) * v * age + 0.5 * p.gravity * age * age;
  const u = age / L, size = p.size * (1 - p.size_var * r(6)) * (1 + (p.size_end - 1) * u);
  let a = 1;
  if (p.fade_in > 0) a *= Math.min(1, u / p.fade_in);
  if (p.fade_out > 0) a *= Math.min(1, (1 - u) / p.fade_out);
  const rot = r(7) * 360 + p.spin * (2 * r(8) - 1) * age, n = p.colors.length;
  const col = p.colors[Math.min(n - 1, Math.floor(r(9) * n))];
  const flip = p.shape === "confetti" ? Math.cos(r(10) * 2 * Math.PI + age * Math.abs(p.spin) * Math.PI / 180 * 1.7) : 1;
  return { x, y, size, a, rot, col, flip };
}
function particleOutline(shape: MgParticles["shape"], size: number): [number, number][] {
  const h = size / 2;
  if (shape === "square") return [[-h, -h], [h, -h], [h, h], [-h, h]];
  if (shape === "confetti") return [[-h, -h * 0.5], [h, -h * 0.5], [h, h * 0.5], [-h, h * 0.5]];
  if (shape === "star") return Array.from({ length: 10 }, (_, j) => { const r = j % 2 === 0 ? h : h * 0.4; return [r * Math.sin((j * Math.PI) / 5), -r * Math.cos((j * Math.PI) / 5)] as [number, number]; });
  return Array.from({ length: 32 }, (_, j) => [h * Math.cos((j * Math.PI) / 16), h * Math.sin((j * Math.PI) / 16)] as [number, number]);
}
/** The 2x2 part of T·R·Skew·S for a layer at time t (canvas pixels per layer pixel, before 3D). */
function linear(l: MgLayer, t: number, a: number, b: number) {
  const rot = (num(l, "rotation", t) * Math.PI) / 180, skew = Math.tan((num(l, "skew_x", t) * Math.PI) / 180);
  const c = Math.cos(rot), s = Math.sin(rot);
  return [c * a, (c * skew - s) * b, s * a, (s * skew + c) * b];
}
/** 3x3 (row-major) picture pixel -> canvas pixel with 3D turns and perspective; the same matrix as comp.homography. */
export function homography(l: MgLayer, t: number, w: number, h: number, k: number, scale: number): number[] {
  const [m00, m01, m10, m11] = linear(l, t, (num(l, "scale_x", t) * scale) / k, (num(l, "scale_y", t) * scale) / k);
  const x = num(l, "x", t) * scale, y = num(l, "y", t) * scale;
  const ax = l.transform.anchor_x * w, ay = l.transform.anchor_y * h;
  const X = [m00, m01, -(m00 * ax + m01 * ay)], Y = [m10, m11, -(m10 * ax + m11 * ay)];
  const rx = (num(l, "rotate_x", t) * Math.PI) / 180, ry = (num(l, "rotate_y", t) * Math.PI) / 180;
  const cX = Math.cos(rx), sX = Math.sin(rx), cY = Math.cos(ry), sY = Math.sin(ry);
  const A0 = X.map((v) => cY * v), A1 = Y.map((v, i) => cX * v + sY * sX * X[i]), A2 = Y.map((v, i) => sX * v - sY * cX * X[i]);
  const d = (l.transform.perspective ?? 1500) * scale;
  if (d > 0) {
    const r2 = [A2[0], A2[1], A2[2] + d];
    return [...A0.map((v, i) => d * v + x * r2[i]), ...A1.map((v, i) => d * v + y * r2[i]), ...r2];
  }
  return [A0[0], A0[1], A0[2] + x, A1[0], A1[1], A1[2] + y, 0, 0, 1];
}
const is3d = (l: MgLayer, t: number) => Math.abs(num(l, "rotate_x", t)) > 1e-6 || Math.abs(num(l, "rotate_y", t)) > 1e-6;

/** The picture drawn through a projective matrix as a mesh of small triangles (canvas 2D has no perspective). */
function drawMesh(c: CanvasRenderingContext2D, img: CanvasImageSource, W: number, H: number, M: number[]) {
  const N = 16;
  const P = (u: number, v: number): [number, number] => {
    const z = M[6] * u + M[7] * v + M[8];
    return [(M[0] * u + M[1] * v + M[2]) / z, (M[3] * u + M[4] * v + M[5]) / z];
  };
  const tri = (s: [number, number][], d: [number, number][]) => {
    const [s0, s1, s2] = s, [d0, d1, d2] = d;
    const den = (s1[0] - s0[0]) * (s2[1] - s0[1]) - (s2[0] - s0[0]) * (s1[1] - s0[1]);
    if (Math.abs(den) < 1e-12) return;
    const a = ((d1[0] - d0[0]) * (s2[1] - s0[1]) - (d2[0] - d0[0]) * (s1[1] - s0[1])) / den;
    const cc = ((d2[0] - d0[0]) * (s1[0] - s0[0]) - (d1[0] - d0[0]) * (s2[0] - s0[0])) / den;
    const b = ((d1[1] - d0[1]) * (s2[1] - s0[1]) - (d2[1] - d0[1]) * (s1[1] - s0[1])) / den;
    const dd = ((d2[1] - d0[1]) * (s1[0] - s0[0]) - (d1[1] - d0[1]) * (s2[0] - s0[0])) / den;
    const e = d0[0] - a * s0[0] - cc * s0[1], f = d0[1] - b * s0[0] - dd * s0[1];
    const gx = (d0[0] + d1[0] + d2[0]) / 3, gy = (d0[1] + d1[1] + d2[1]) / 3;
    const grow = (p: [number, number]) => { const vx = p[0] - gx, vy = p[1] - gy, n = Math.hypot(vx, vy) || 1; return [p[0] + (vx / n) * 0.7, p[1] + (vy / n) * 0.7]; };
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
    c.beginPath(); const [p0, p1, p2] = [grow(d0), grow(d1), grow(d2)];
    c.moveTo(p0[0], p0[1]); c.lineTo(p1[0], p1[1]); c.lineTo(p2[0], p2[1]); c.closePath(); c.clip();   // (grown a little: no seams)
    c.setTransform(a, b, cc, dd, e, f); c.drawImage(img, 0, 0, W, H); c.restore();
  };
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const u0 = (W * i) / N, u1 = (W * (i + 1)) / N, v0 = (H * j) / N, v1 = (H * (j + 1)) / N;
    const q00 = P(u0, v0), q10 = P(u1, v0), q01 = P(u0, v1), q11 = P(u1, v1);
    tri([[u0, v0], [u1, v0], [u0, v1]], [q00, q10, q01]);
    tri([[u1, v0], [u1, v1], [u0, v1]], [q10, q11, q01]);
  }
}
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

  /** With motion blur: the layer drawn at MB_SAMPLES moments over half a frame and averaged (as the engine). */
  function drawLayer(ctx: CanvasRenderingContext2D, l: MgLayer): "drawn" | "none" | "wait" {
    if (!l.motion_blur || l.hidden) return drawOne(ctx, l);
    const t0 = t, acc = scratch("mb", Wc, Hc), ac = acc.getContext("2d")!;
    let res: "drawn" | "none" | "wait" = "none";
    for (let j = 0; j < MB_SAMPLES; j++) {
      t = t0 - ((MB_SHUTTER / comp.fps) * j) / (MB_SAMPLES - 1);
      const one = scratch("mb1", Wc, Hc), r = drawOne(one.getContext("2d")!, l);
      if (r === "wait") { t = t0; return "wait"; }
      if (r !== "drawn") continue;
      res = "drawn";
      ac.globalCompositeOperation = "lighter"; ac.globalAlpha = 1 / MB_SAMPLES; ac.drawImage(one, 0, 0);
    }
    t = t0;
    ac.globalCompositeOperation = "source-over"; ac.globalAlpha = 1;
    if (res === "drawn") { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(acc, 0, 0); ctx.restore(); }
    return res;
  }

  function drawOne(ctx: CanvasRenderingContext2D, l: MgLayer): "drawn" | "none" | "wait" {
    if (l.hidden || !(l.start <= t && t < l.end)) return "none";
    const op = num(l, "opacity", t), sx = num(l, "scale_x", t), sy = num(l, "scale_y", t), rv = num(l, "reveal", t);
    if (op <= 0.001 || Math.abs(sx) < 1e-4 || Math.abs(sy) < 1e-4 || (rv <= 0 && l.type !== "particles")) return "none";
    let W: number, H: number, k = 1, pic: CanvasImageSource | null = null, units: Pic["units"];
    if (l.type === "particles") { W = 0; H = 0; }
    else if (animated(l)) {
      const u = pics.get(unitsKey(l));
      if (!u) return "wait";
      W = u.w; H = u.h; k = u.scale; units = u.units;
    }
    else if (l.type === "shape") { W = Math.max(1, Math.ceil(num(l, "w", t))); H = Math.max(1, Math.ceil(num(l, "h", t))); }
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
    const ef = l.effects, special = l.type === "particles" || !!units || is3d(l, t) || !!(ef?.glow.on || ef?.shadow.on);
    if (special) return drawSpecial(ctx, l, W!, H!, k, pic, op, sx, sy, rv, units);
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
    else drawShape(ctx, l, W, H);
    ctx.restore();
    return "drawn";
  }

  function drawShape(ctx: CanvasRenderingContext2D, l: MgLayer, W: number, H: number) {
    if (l.shape!.kind === "path") {   // a line that draws on (round ends and joins, arrow heads)
      const s = l.shape!, [vis, heads] = pathStrokes(l, W, H, num(l, "draw_start", t), num(l, "draw_end", t));
      if (vis.length < 2 || s.stroke_width <= 0) return;
      ctx.beginPath(); vis.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.lineWidth = s.stroke_width; ctx.strokeStyle = s.stroke_color; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke();
      ctx.fillStyle = s.stroke_color;
      for (const h of heads) { ctx.beginPath(); h.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill(); }
      return;
    }
    if (l.shape!.kind === "arc") {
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
  }

  /** Particles, 3D turns and layer effects: the layer is drawn on its own first, then blurred, given its
   *  drop shadow and glow, and laid on with its opacity (the order comp.Compositor._finish uses). */
  function drawSpecial(ctx: CanvasRenderingContext2D, l: MgLayer, W: number, H: number, k: number, pic: CanvasImageSource | null,
    op: number, sx: number, sy: number, rv: number, units?: Pic["units"]): "drawn" | "none" {
    const A = scratch("a", Wc, Hc), a = A.getContext("2d")!;
    if (units) {   // text animator: every letter placed on its own (comp.Compositor._animated_text)
      const an = l.text!.animator!, orders = animOrders(units.length, an.order), omax = Math.max(0, ...orders);
      const M = homography(l, t, W, H, k, scale), flat = !is3d(l, t);
      if (!flat && (M[8] <= 0)) return "none";
      units.forEach((u, i) => {
        const st = animState(an, orders[i], omax, t - l.start, l.end - l.start);
        if (st.op <= 0.002 || Math.abs(st.sc) < 1e-4) return;
        const cx = u.x + u.w / 2, cy = u.y + u.h / 2, r = (st.rot * Math.PI) / 180, c = Math.cos(r) * st.sc, sn = Math.sin(r) * st.sc;
        const U = [c, -sn, cx + st.dx * k - (c * cx - sn * cy) + (c * u.x - sn * u.y), sn, c, cy + st.dy * k - (sn * cx + c * cy) + (sn * u.x + c * u.y), 0, 0, 1];
        const MU = [0, 1, 2].flatMap((r_) => [0, 1, 2].map((c_) => M[r_ * 3] * U[c_] + M[r_ * 3 + 1] * U[3 + c_] + M[r_ * 3 + 2] * U[6 + c_]));
        a.save(); a.globalAlpha = Math.min(1, st.op); a.filter = st.blur * scale > 0.05 ? `blur(${st.blur * scale}px)` : "none";
        a.imageSmoothingQuality = "high";
        if (flat) { a.setTransform(MU[0] / MU[8], MU[3] / MU[8], MU[1] / MU[8], MU[4] / MU[8], MU[2] / MU[8], MU[5] / MU[8]); a.drawImage(u.img, 0, 0, u.w, u.h); }
        else drawMesh(a, u.img, u.w, u.h, MU);
        a.restore();
      });
    } else if (l.type === "particles") {
      const p = l.particles!, [m00, m01, m10, m11] = linear(l, t, sx * scale, sy * scale);
      const x = num(l, "x", t) * scale, y = num(l, "y", t) * scale, age = t - l.start;
      for (let i = 0; i < p.count; i++) {
        const q = particle(p, i, age);
        if (!q || q.size <= 0.05 || q.a <= 0.002) continue;
        const cr = Math.cos((q.rot * Math.PI) / 180), sr = Math.sin((q.rot * Math.PI) / 180);
        a.beginPath();
        particleOutline(p.shape, q.size).forEach(([qx, qy0], j) => {
          const qy = qy0 * q.flip, lx = q.x + cr * qx - sr * qy, ly = q.y + sr * qx + cr * qy;
          const X = m00 * lx + m01 * ly + x, Y = m10 * lx + m11 * ly + y;
          if (j) a.lineTo(X, Y); else a.moveTo(X, Y);
        });
        a.closePath(); a.globalAlpha = q.a; a.fillStyle = q.col; a.fill();
      }
      a.globalAlpha = 1;
    } else {
      // the layer's own picture (shapes drawn into one), with its mask reveal
      const P = scratch("pic", Math.max(1, Math.ceil(W)), Math.max(1, Math.ceil(H))), pc = P.getContext("2d")!;
      pc.save(); revealClip(pc, rv, l.reveal_dir, W, H);
      if (pic) pc.drawImage(pic, 0, 0, W, H); else drawShape(pc, l, W, H);
      pc.restore();
      if (is3d(l, t)) {
        const M = homography(l, t, W, H, k, scale);
        const zs = [[0, 0], [W, 0], [0, H], [W, H]].map(([u, v]) => M[6] * u + M[7] * v + M[8]);
        if (Math.min(...zs) <= 1e-3 * Math.max(1e-9, Math.abs(M[8])) || M[8] <= 0) return "none";   // behind the viewer
        a.imageSmoothingQuality = "high";
        drawMesh(a, P, W, H, M);
      } else {
        const [m00, m01, m10, m11] = linear(l, t, (sx * scale) / k, (sy * scale) / k);
        const ax = l.transform.anchor_x * W, ay = l.transform.anchor_y * H, x = num(l, "x", t) * scale, y = num(l, "y", t) * scale;
        a.setTransform(m00, m10, m01, m11, x - (m00 * ax + m01 * ay), y - (m10 * ax + m11 * ay));
        a.imageSmoothingQuality = "high";
        a.drawImage(P, 0, 0, W, H);
        a.setTransform(1, 0, 0, 1, 0, 0);
      }
    }
    let src = A;
    const blur = num(l, "blur", t) * scale;
    if (blur > 0.05) { const B = scratch("b", Wc, Hc), b = B.getContext("2d")!; b.filter = `blur(${blur}px)`; b.drawImage(A, 0, 0); b.filter = "none"; src = B; }
    const C = scratch("c", Wc, Hc), c = C.getContext("2d")!;
    const tint = (color: string) => {   // the layer's shape filled with one colour
      const S = scratch("s", Wc, Hc), s2 = S.getContext("2d")!;
      s2.drawImage(src, 0, 0); s2.globalCompositeOperation = "source-in"; s2.fillStyle = color; s2.fillRect(0, 0, Wc, Hc);
      s2.globalCompositeOperation = "source-over"; return S;
    };
    const sh = l.effects?.shadow, gl = l.effects?.glow;
    if (sh?.on && sh.opacity > 0) {
      c.globalAlpha = sh.opacity; c.filter = sh.blur > 0 ? `blur(${sh.blur * scale}px)` : "none";
      c.drawImage(tint(sh.color), Math.round(sh.dx * scale), Math.round(sh.dy * scale));
      c.globalAlpha = 1; c.filter = "none";
    }
    if (gl?.on && gl.strength > 0) {
      const g = gl.color ? tint(gl.color) : src, n = Math.ceil(gl.strength);
      c.filter = gl.radius > 0 ? `blur(${gl.radius * scale}px)` : "none"; c.globalAlpha = gl.strength / n;
      for (let i = 0; i < n; i++) c.drawImage(g, 0, 0);   // several soft copies: a stronger glow (as the engine)
      c.globalAlpha = 1; c.filter = "none";
    }
    c.drawImage(src, 0, 0);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = op; ctx.drawImage(C, 0, 0); ctx.restore();
    return "drawn";
  }
}

/** The layer's corners on the composition (for hit-testing and the selection box). */
export function layerCorners(l: MgLayer, t: number, pics: Pics): [number, number][] | null {
  let W: number, H: number, k = 1;
  if (l.type === "particles") {   // a handle around the emitter, so it can be picked and moved
    const x = num(l, "x", t), y = num(l, "y", t), hw = Math.max(40, l.particles!.emitter_w / 2), hh = Math.max(40, l.particles!.emitter_h / 2);
    return [[x - hw, y - hh], [x + hw, y - hh], [x + hw, y + hh], [x - hw, y + hh]];
  }
  if (l.type === "shape") { W = num(l, "w", t); H = num(l, "h", t); }
  else {
    const p = pics.get(pictureKey(l, l.type === "text" ? (l.keys.color?.[0]?.v as string | undefined) : undefined,
      l.text?.counter ? textAt(l, t) : undefined)) ?? (l.text?.counter ? lastCounter.get(l.id) : undefined);
    if (!p) return null;
    W = p.w; H = p.h; k = p.scale;
  }
  if (is3d(l, t)) {
    const M = homography(l, t, W, H, k, 1);
    return ([[0, 0], [W, 0], [W, H], [0, H]] as const).map(([u, v]) => {
      const z = M[6] * u + M[7] * v + M[8];
      return [(M[0] * u + M[1] * v + M[2]) / z, (M[3] * u + M[4] * v + M[5]) / z] as [number, number];
    });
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
