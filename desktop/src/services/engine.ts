// Talks to SX Engine. In the desktop app the address and token come from Electron;
// in a plain browser (developer preview) they come from .env.development.local.

export type EngineConn = { url: string; token: string };

declare global {
  interface Window {
    sx?: {
      isDesktop: true;
      getEngine: () => Promise<{ url: string | null; token: string | null; status: string; error: string | null }>;
      appVersion: () => Promise<string>;
      pickMedia: () => Promise<string | null>;
      openUserFontsFolder: () => Promise<string>;
      pickFiles: () => Promise<string[]>;
      pickFolder: () => Promise<string | null>;
      pathForFile: (file: File) => string;
      showInFolder: (path: string) => Promise<boolean>;
      dataLocation?: () => Promise<{ data_dir: string | null; on_c: boolean; old_roaming: string; old_local: string }>;
      changeDataLocation?: () => Promise<{ changed: boolean }>;
      clearAppCache?: () => Promise<{ freed: number }>;
      onEngineStatus: (cb: (s: string) => void) => () => void;
    };
  }
}

export class EngineError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

let conn: EngineConn | null = null;

export async function connect(): Promise<EngineConn> {
  if (window.sx) {
    for (let i = 0; i < 100; i++) {
      const e = await window.sx.getEngine();
      if (e.status === "ready" && e.url && e.token) return (conn = { url: e.url, token: e.token });
      if (e.status === "error") throw new EngineError(e.error ?? "SX Engine failed to start");
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new EngineError("SX Engine did not become ready");
  }
  const url = import.meta.env.VITE_SX_ENGINE_URL as string | undefined;
  const token = import.meta.env.VITE_SX_ENGINE_TOKEN as string | undefined;
  if (!url || !token) throw new EngineError("Not running inside SX Studio and no dev engine is configured");
  return (conn = { url, token });
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-SX-Token": conn!.token, ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { const b = await res.json(); detail = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail); } catch { /* no body */ }
    throw new EngineError(detail, res.status);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

// ---- Types returned by the engine ----
export type Project = {
  id: string; name: string; type: string; type_label: string;
  status: "draft" | "completed" | "archived"; created_at: string; updated_at: string;
};
export type ProjectType = "video_editing" | "captions" | "motion_graphics" | "auto_cut" | "audio";
export type SystemInfo = {
  os: string;
  cpu: { name: string; cores: number; threads: number };
  ram_total_gb: number;
  gpus: { name: string; vram_total_mb: number; driver_version: string; cuda_driver_version: string }[];
  ffmpeg: {
    ffmpeg_path: string | null; version: string | null; nvenc_h264: boolean; nvenc_hevc: boolean;
    nvdec_h264: boolean; encoders: Record<string, boolean>;
  };
};
export type SystemStats = {
  cpu_percent: number; ram_percent: number; ram_used_gb: number; ram_total_gb: number;
  gpu: { util_percent: number; vram_used_mb: number; vram_total_mb: number; temperature_c?: number;
    power_w?: number; power_limit_w?: number; encoder_percent?: number; decoder_percent?: number } | null;
  cpu_temperature_c?: number | null;
  workload?: { mode: PerfMode; threads: number; threads_total: number; priority: string;
    thermal: "ok" | "warm" | "hot"; warnings: string[]; cpu_sensor: boolean };
  disk: { path: string; used_gb: number; total_gb: number; percent: number };
};
export type Readiness = { checks: Record<string, boolean>; percent: number };
export type DayCount = { date: string; count: number };
export type AiStatus = {
  online: boolean; state: LlmState; provider: string | null; models: string[]; reason: string | null;
  can_start: boolean; installed: string[]; asr_loaded: { model_id: string; device: string } | null; ollama: string[] | null;
};
export type LlmState = "stopped" | "starting" | "running" | "error";
export type LlmStatus = { state: LlmState; backend: string | null; model_id: string | null; error: string | null; gpu_layers: number | null };
export type JobInfo = {
  id: string; kind: string; title: string; target: string | null; status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number | null; message: string; error: string | null; created: number; updated: number; result: unknown;
};
export type ModelInfo = {
  id: string; kind: "asr" | "llm" | "runtime"; name: string; description: string; license: string; source: string; revision: string;
  vram_gb: number | null; ram_gb: number | null; download_bytes: number; installed: boolean; disk_bytes: number; partial: boolean;
  compatible: boolean; incompatible_reason: string | null; job: JobInfo | null;
};
export type ModelsResponse = {
  models: ModelInfo[]; folder: string; free_bytes: number;
  recommended: { asr: string; llm: string; runtime: string };
  recommendation: { transcription: { model: string; device: string; compute_type: string; why: string }; llm: { model_id: string; device: string; why: string } };
};
export type FontPack = { id: string; name: string; lang: "bn" | "en"; source: "github" | "fontspace"; page?: string; licence?: string;
  files: number; bytes: number; installed: boolean };
export type FontLibrary = { packs: FontPack[]; folder: string; github: { set: boolean; hint: string | null; error?: string } };
export type Word = { start: number; end: number; word: string; probability: number };
export type Transcript = {
  file: string; model_id: string; device: string; compute_type: string; language: string; language_probability: number;
  duration: number; processing_seconds: number; speed_x: number | null; text: string;
  segments: { start: number; end: number; text: string; words: Word[] }[];
};
export type ToolCall = {
  name: string; arguments: Record<string, unknown>; valid: boolean; error?: string; description?: string;
  needs_confirmation?: boolean; result?: Record<string, unknown>;
};
export type AssetKind = "video" | "audio" | "image";
export type Asset = {
  id: string; project_id: string | null; name: string; path: string; kind: AssetKind; size: number | null;
  duration: number | null; width: number | null; height: number | null; fps: number | null; vcodec: string | null;
  acodec: string | null; has_audio: boolean | null; playable: boolean | null; status: "ok" | "missing" | "changed" | "error";
  error: string | null; created_at: string; has_thumb: boolean; has_strip: boolean; has_waveform: boolean; has_proxy: boolean;
  urls: Partial<Record<"thumb" | "strip" | "proxy" | "original", string>>;
  info?: { pix_fmt: string | null; rotation: number; vfr: boolean; hdr: boolean; sample_rate: number | null; channels: number | null;
    bit_rate: number | null; container: string | null; notes: string[] } | null;
  silence?: SilenceResult | null;
};
export type SilenceResult = {
  noise_db: number; min_silence: number; duration: number; silences: [number, number][]; speech: [number, number][];
  silence_seconds: number; speech_seconds: number;
};
export type Waveform = { duration: number; peaks: number[]; rms: number[] };
export type ImportResult = {
  imported: { id: string; name: string; kind: AssetKind; warnings: string[] }[];
  updated: { id: string; name: string }[]; skipped: { path: string; reason: string }[]; errors: { path: string; reason: string }[];
};

/** An extra layer in Caption Studio: a video, picture, sound or text on the video (engine captions/layers.py).
 *  x / y = centre as a part of the frame, w = width as a part of the frame (null = natural size, text). */
export type LayerKind = "video" | "image" | "audio" | "text";
export type CapLayer = {
  id: string; kind: LayerKind; name: string; path?: string; asset_id?: string; start: number; end: number; src_in: number;
  x: number; y: number; w: number | null; opacity: number; volume: number; hidden?: boolean; text?: string; style?: Partial<CaptionStyle>;
};

export type CueWord = { start: number; end: number; word: string; p?: number };
export type SpellingChange = { id: string; start: number; before: string; after: string; changes: { from: string; to: string }[] };
export type Cue = { id: string; start: number; end: number; text: string; words: CueWord[] };
export type CaptionStyle = {
  font_id: string | null; size: number; color: string; stroke_width: number; stroke_color: string;
  shadow_opacity: number; shadow_color: string; shadow_blur: number; shadow_dx: number; shadow_dy: number;
  background_color: string | null; background_opacity: number; background_radius: number; background_padding: number;
  letter_spacing: number; line_spacing: number; position_y: number; max_width: number; weight: number | null;
  animation?: CaptionAnimation; highlight_color?: string;
};
export type CaptionAnimation = "none" | "karaoke" | "reveal" | "pop" | "fade" | "typewriter" | "slide_up" | "blur_in";
export type CaptionTrack = {
  id: string; asset_id: string; name: string; language: string | null; source: "whisper" | "srt" | "manual";
  model_id: string | null; count: number; style: CaptionStyle; created_at: string; updated_at: string | null; cues?: Cue[];
  layers?: CapLayer[];
};
export type SilencePlan = {
  duration: number; padding: number; min_cut: number; noise_db: number; min_silence: number;
  cuts: [number, number][]; silences: [number, number][]; removed_seconds: number; new_duration: number; cut_count: number;
};

/** One edit of the shared SX Edit Decision List (Silence & Cut and Auto Cut). Only status "remove" is applied. */
export type CutEdit = {
  id: string; kind: string; reason: string; source: "audio" | "transcript" | "video";
  src_start: number; src_end: number; start: number; end: number;
  confidence: number | null; status: "remove" | "keep" | "review"; text: string; ref?: string; jump?: boolean;
};
export type CutMarker = { kind: string; time: number; end?: number; confidence: number; keywords?: string[]; text?: string };
export type CutEdl = {
  format: "sx-edl"; module: "silence" | "autocut"; asset_id: string; source: string; duration: number; fps: number | null;
  created: string; settings: Record<string, unknown>; edits: CutEdit[]; markers: CutMarker[]; speech: [number, number][];
  transcript?: { start: number; end: number; text: string }[]; wave?: number[];
  report: { counts: Record<string, number>; speech_seconds?: number; words?: number; words_per_minute?: number; shots?: number;
    model_id?: string; transcript_reused?: boolean; suggestions?: { text: string; confidence: number }[] };
};
export type CleanupPart = "cache" | "library" | "projects" | "motion" | "presets" | "activity" | "temp" | "media";
export type EngineMemory = { whisper: { model_id: string; device: string } | null; assistant: string | null; process_mb: number | null; gpu_used_mb: number | null; gpu_total_mb: number | null };
export type ResetEntry = { at: string; parts: CleanupPart[]; freed_bytes: number; items: Record<string, number>; seconds: number };
export type CleanupReport = {
  parts: Record<CleanupPart, { bytes: number; files?: number; items?: number; captions?: number }>;
  database_bytes: number; memory: EngineMemory; history: ResetEntry[];
};
export type CutMode = "talking_head" | "interview" | "documentary" | "social" | "vlog";

export type AutoCutPlan = {
  duration: number; words: number; counts: Record<string, number>; removed_seconds: number; new_duration: number; cut_count: number;
  model_id: string; transcript_reused: boolean;
  cuts: { start: number; end: number; reason: string; text: string }[];
};

export type CuePos = { x: number; y: number; w: number; h: number; notdef: number };

/** One caption drawn by SX Engine exactly as the export draws it, for a frame of w x h. Caller revokes the URL. */
export type CueAnim = { start: number; end: number; words: CueWord[]; t: number };
export async function renderCue(text: string, style: Partial<CaptionStyle>, width: number, height: number, anim?: CueAnim): Promise<{ url: string; pos: CuePos }> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}/captions/render-cue`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-SX-Token": conn!.token },
    body: JSON.stringify({ text, style, width: Math.round(width), height: Math.round(height), ...(anim ?? {}) }),
  });
  if (!res.ok) {
    let d = res.statusText;
    try { const b = await res.json(); d = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail); } catch { /* */ }
    throw new EngineError(d, res.status);
  }
  return { url: URL.createObjectURL(await res.blob()), pos: JSON.parse(res.headers.get("X-SX-Cue-Pos") ?? "{}") };
}

export type AudioSettings = {
  noise: number; highpass: number; warmth: number; mud: number; presence: number; de_ess: boolean;
  compress: number; target_lufs: number | null; true_peak: number;
};
export type Loudness = { input_i: number; input_tp: number; input_lra: number; input_thresh: number; target_offset: number };

/** A short WAV of the processed (or original, with bypass) sound, as a blob URL. */
export async function audioPreview(assetId: string, settings: AudioSettings, start: number, duration: number, bypass: boolean): Promise<string> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}/audio/preview`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-SX-Token": conn!.token },
    body: JSON.stringify({ asset_id: assetId, settings, start, duration, bypass }),
  });
  if (!res.ok) {
    let d = res.statusText;
    try { const b = await res.json(); d = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail); } catch { /* */ }
    throw new EngineError(d, res.status);
  }
  return URL.createObjectURL(await res.blob());
}

export type MotionKind = "lower_third" | "title" | "callout";
export type Graphic = {
  kind: MotionKind; title: string; subtitle: string; font_id: string | null; accent: string; text_color: string;
  box_color: string; box_opacity: number; position: "left" | "center" | "right"; size: number; duration: number;
};
export type Template = { id: string; name: string; category: "captions" | "motion"; builtin: boolean; license: string; data: Record<string, unknown>; created_at?: string };

async function postBlob(path: string, body: unknown): Promise<Response> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-SX-Token": conn!.token }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    let d = res.statusText;
    try { const b = await res.json(); d = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail); } catch { /* */ }
    throw new EngineError(d, res.status);
  }
  return res;
}

// ---------------- Motion Graphics Studio (layers + keyframes; maths in pages/motion/model.ts) ----------------
export type MgEase = "linear" | "in" | "out" | "in_out" | "hold" | "bezier";
export type MgKey = { t: number; v: number | string; ease: MgEase; bez?: [number, number, number, number] };
export type MgTransform = { x: number; y: number; scale_x: number; scale_y: number; rotation: number; opacity: number;
  anchor_x: number; anchor_y: number; skew_x: number; blur: number; reveal: number;
  /** 3D: turn around the horizontal / vertical axis (degrees), seen with this perspective distance (px, 0 = flat) */
  rotate_x?: number; rotate_y?: number; perspective?: number };
/** Particles: every particle's path comes from (seed, particle number), the same in the engine and the preview. */
export type MgParticles = { count: number; emit_time: number; prewarm: boolean; emitter_w: number; emitter_h: number; direction: number;
  spread: number; speed: number; speed_var: number; gravity: number; wind: number; life: number; life_var: number; size: number;
  size_var: number; size_end: number; shape: "circle" | "square" | "star" | "confetti"; colors: string[]; spin: number;
  fade_in: number; fade_out: number; seed: number };
export type MgEffects = { glow: { on: boolean; color: string; radius: number; strength: number };
  shadow: { on: boolean; color: string; opacity: number; blur: number; dx: number; dy: number } };
export type MgText = { text: string; font_id: string | null; size: number; color: string; stroke_width: number; stroke_color: string;
  shadow_opacity: number; shadow_blur: number; shadow_dx: number; shadow_dy: number; letter_spacing: number; line_spacing: number;
  align: "left" | "center" | "right"; max_width: number; counter?: MgCounter | null; animator?: MgAnimator };
/** Text animator: letters (or words) come in one after another from these values (and leave the same way with exit). */
export type MgAnimator = { on: boolean; by: "letter" | "word"; order: "forward" | "backward" | "center" | "random"; stagger: number;
  duration: number; delay: number; ease: "linear" | "in" | "out" | "in_out" | "back"; exit: boolean;
  opacity: number; dx: number; dy: number; scale: number; rotation: number; blur: number };
/** Moving along a curve: the curve sets x/y; "path_pos" (0..1) is animated. */
export type MgMotionPath = { on: boolean; points: [number, number][]; smooth: boolean; orient: boolean; pos?: number };
/** A counting number: the text shows `prefix + value + suffix`; the "count" property is animated. */
export type MgCounter = { value: number; decimals: number; prefix: string; suffix: string; bengali: boolean; group: boolean };
export type MgShape = { kind: "rect" | "ellipse" | "triangle" | "arc" | "path"; w: number; h: number; radius: number; color: string; fill: boolean;
  stroke_width: number; stroke_color: string; start_angle?: number; sweep?: number;
  /** a line ("path"): points as 0..1 of w/h; draw_start/draw_end = the part shown (animated: the line draws on) */
  points?: [number, number][]; smooth?: boolean; closed?: boolean; arrow?: "none" | "end" | "both"; draw_start?: number; draw_end?: number };
export type MgLayer = { id: string; name: string; type: "text" | "shape" | "image" | "video" | "audio" | "particles"; start: number; end: number; hidden: boolean; clip?: boolean;
  particles?: MgParticles; effects?: MgEffects; motion_blur?: boolean; motion_path?: MgMotionPath;
  text?: MgText; shape?: MgShape; image?: { asset_id: string }; transform: MgTransform;
  /** offset = where in the file the layer starts playing (seconds) */
  video?: { asset_id: string; offset: number; volume: number; muted: boolean };
  audio?: { asset_id: string; offset: number; volume: number; fade_in: number; fade_out: number };
  reveal_dir: "left" | "right" | "up" | "down" | "center"; keys: Partial<Record<string, MgKey[]>> };
export type MgComp = { version: 1; name: string; width: number; height: number; fps: number; duration: number;
  background: string | null; layers: MgLayer[] };
export type MgField = { layer_id: string; label: string };
export type MgPreset = { id: string; name: string; category: string; builtin: boolean; comp: MgComp; fields?: MgField[]; created_at?: string };
export type MgCategory = { id: string; name: string; phase: number };
export type MgFormat = "prores" | "webm" | "mp4" | "gif" | "png" | "json";

/** A text or image layer's own picture (blob URL), the scale it was drawn at, and characters the font lacks. */
export async function mgLayerImage(comp: MgComp, layerId: string, color?: string): Promise<{ url: string; scale: number; missing: number }> {
  const res = await postBlob("/mg/layer-image", { comp, layer_id: layerId, color: color ?? null });
  return { url: URL.createObjectURL(await res.blob()), scale: +(res.headers.get("X-SX-Scale") ?? 1), missing: +(res.headers.get("X-SX-Missing") ?? 0) };
}

/** A text layer cut into letters/words for the text animator (PNG pieces and where they sit in the whole picture). */
export async function mgTextUnits(comp: MgComp, layerId: string): Promise<{ w: number; h: number; scale: number;
  units: { x: number; y: number; w: number; h: number; png: string }[] }> {
  return api("/mg/text-units", { method: "POST", body: JSON.stringify({ comp, layer_id: layerId }) });
}

/** The engine's own drawing of one frame (what the export will contain). */
export async function mgFrame(comp: MgComp, t: number, width: number): Promise<string> {
  const res = await postBlob("/mg/frame", { comp, t, width });
  return URL.createObjectURL(await res.blob());
}

/** One frame of a motion graphic (transparent PNG) as a blob URL + how many characters the font cannot draw. */
export async function motionFrame(graphic: Graphic, t: number, width: number, height: number): Promise<{ url: string; missing: number }> {
  const res = await postBlob("/motion/preview", { graphic, t, width, height });
  return { url: URL.createObjectURL(await res.blob()), missing: Number(res.headers.get("X-SX-Missing") ?? 0) };
}

/** Template thumbnail as a blob URL (the endpoint needs the engine token, so <img src> can't load it directly). */
export async function templatePreview(id: string, width = 480): Promise<string> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}/templates/${encodeURIComponent(id)}/preview?width=${width}`, { headers: { "X-SX-Token": conn!.token } });
  if (!res.ok) throw new EngineError(res.statusText, res.status);
  return URL.createObjectURL(await res.blob());
}

/** Exact export frame (video + caption) as a blob URL. */
export async function captionPreview(trackId: string, t: number, style: Partial<CaptionStyle>, width = 960): Promise<string> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}/captions/${trackId}/preview`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-SX-Token": conn!.token },
    body: JSON.stringify({ t, style, width }),
  });
  if (!res.ok) throw new EngineError(res.statusText, res.status);
  return URL.createObjectURL(await res.blob());
}

/** Absolute URL for a signed engine media link (thumbnails, video). */
/* ---------------- Shared SX Audio Engine (Audio Studio + Voice Studio) ---------------- */
export type FxParam = { label: string; default: number | string; min?: number; max?: number; step?: number; unit?: string; choices?: string[] };
export type FxDef = { id: string; name: string; group: string; params: Record<string, FxParam>; help: string };
export type Fx = { id: string; on: boolean; params: Record<string, number | string>; trial?: boolean };
export type AudioFormat = "wav" | "flac" | "mp3" | "aac" | "m4a";
export type AudioOut = { format: AudioFormat; sample_rate?: number | null; bit_depth?: 16 | 24 | 32; bitrate?: number; channels?: 1 | 2 | null;
  lufs?: number | null; true_peak?: number; normalize?: boolean; folder?: string | null; name?: string; keep_video?: boolean };
export type AudioSource = { asset_id?: string; path?: string };
export type Loud = { input_i: number; input_tp: number; input_lra: number; input_thresh: number };
export type AudioPreset = { chain: Fx[]; out: Partial<AudioOut> };
export type AudioClip = { id: string; name: string; path: string; asset_id?: string | null; start: number; src_in: number; src_out: number;
  gain_db: number; fade_in: number; fade_out: number; speed: number; pitch: number; reverse: boolean; loop: number; muted?: boolean };
export type AudioTrack = { id: string; name: string; volume_db: number; pan: number; mute: boolean; solo: boolean; group?: string | null;
  effects: Fx[]; automation: [number, number][]; voice: boolean; duck: boolean; clips: AudioClip[]; color?: string };
export type AudioProject = { id: string; name: string; tracks: AudioTrack[]; groups: { id: string; name: string; volume_db: number; mute: boolean }[];
  master: { volume_db: number; effects: Fx[] }; ducking: { amount_db: number; threshold_db: number; attack: number; release: number };
  markers: { t: number; name: string }[]; updated?: string };
export type AudioHistory = { id: string; at: string; module: "audio" | "voice"; kind: string; output: string; asset_id?: string | null;
  source?: string; name?: string; before?: Loud; after?: Loud; duration?: number; text?: string; voice?: string; provider?: string;
  settings?: Record<string, unknown>; project?: string };
export type AudioAnalysis = { duration: number; sample_rate: number; channels: number; integrated: number | null; lra: number | null;
  true_peak: number | null; sample_peak: number | null; rms: number | null; peak: number | null; noise_floor: number | null;
  dynamic_range: number | null; crest: number | null; dc_offset: number | null; plr: number | null; background: number | null;
  curve: [number, number | null, number | null][]; spectrum: [number, number][]; phase: number | null; phase_curve: [number, number | null][];
  clips: [number, number][]; clipped_runs: number; scope: [number, number][]; notes: { level: "ok" | "warn" | "bad"; text: string }[] };

async function apiBlob(path: string, body?: unknown): Promise<string> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}${path}`, body === undefined ? { headers: { "X-SX-Token": conn!.token } }
    : { method: "POST", headers: { "Content-Type": "application/json", "X-SX-Token": conn!.token }, body: JSON.stringify(body) });
  if (!res.ok) {
    let d = res.statusText;
    try { const b = await res.json(); d = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail); } catch { /* */ }
    throw new EngineError(d, res.status);
  }
  return URL.createObjectURL(await res.blob());
}

export type Sound = { id: string; name: string; path: string; category: string; source: "user" | "sx" | "ai"; licence: string; favorite: boolean;
  duration: number; asset_id: string | null; bpm: number | null; beats: number[] | null; beat_confidence?: number; missing?: boolean;
  format?: string; codec?: string; sample_rate?: number; channels?: number; size?: number; peaks?: number[]; tags: string[]; folder: string;
  project: string; last_used: string | null; added?: string; source_info?: string };
export type SoundLib = { groups: Record<string, string[]>; categories: string[]; sounds: Sound[]; folders: string[]; projects: string[]; tags: string[] };
export type SfxPlanItem = { moment: string; sound: string; category: string; library_id: string; start: number; volume_db: number;
  fade_in: number; fade_out: number; effects: string; layer_with: string; why: string };
export const Sfx = {
  providers: () => api<{ elevenlabs: { available: boolean; max_seconds: number; licence: string; cost: string; prompts: string };
    local: { available: boolean; checked: { name: string; why: string }[] }; styles: string[] }>("/sfx/providers"),
  generate: (b: { text: string; style?: string | null; intensity: number; duration?: number | null; variations: number; loop: boolean; influence: number; category: string }) =>
    api<JobInfo>("/sfx/generate", { method: "POST", body: JSON.stringify(b) }),
  assist: (scene: string, duration?: number | null) => api<{ summary: string; items: SfxPlanItem[]; model: string }>("/sfx/assist", { method: "POST", body: JSON.stringify({ scene, duration }) }),
  designExport: (project: AudioProject, out: AudioOut, video_path: string | null, stems: boolean) =>
    api<JobInfo>("/sfx/design-export", { method: "POST", body: JSON.stringify({ project, out, video_path, stems }) }),
  batch: (ids: string[], out: Partial<AudioOut>, rename: string, metadata: Record<string, string>, chain: Fx[] = []) =>
    api<JobInfo>("/audio/v2/sounds/batch", { method: "POST", body: JSON.stringify({ ids, out, rename, metadata, chain }) }),
};

export const Audio = {
  effects: () => api<{ groups: Record<string, string>; effects: FxDef[] }>("/audio/v2/effects"),
  presets: () => api<{ mastering: Record<string, AudioPreset>; user: Record<string, AudioPreset> }>("/audio/v2/presets"),
  savePreset: (name: string, p: AudioPreset) => api<AudioPreset>(`/audio/v2/presets/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify(p) }),
  deletePreset: (name: string) => api<void>(`/audio/v2/presets/${encodeURIComponent(name)}`, { method: "DELETE" }),
  preview: (source: AudioSource, chain: Fx[], start: number, dur: number, bypass: boolean, out?: Partial<AudioOut>) =>
    apiBlob("/audio/v2/preview", { source, chain, start, dur, bypass, out: out ?? {} }),
  process: (source: AudioSource, chain: Fx[], out: AudioOut, label = "Processed", module: "audio" | "voice" = "audio") =>
    api<JobInfo>("/audio/v2/process", { method: "POST", body: JSON.stringify({ source, chain, out, label, module }) }),
  analyze: (source: AudioSource) => api<JobInfo>("/audio/v2/analyze", { method: "POST", body: JSON.stringify({ source }) }),
  beats: (path: string, start = 0, dur = 120) => api<{ bpm: number; beats: number[]; confidence: number }>("/audio/v2/beats", { method: "POST", body: JSON.stringify({ path, start, dur }) }),
  normalize: (path: string, start: number, end: number, target_db = -1) =>
    api<{ peak_db: number; gain_db: number }>("/audio/v2/clip/normalize", { method: "POST", body: JSON.stringify({ path, start, end, target_db }) }),
  speech: (path: string, start: number, end: number, noise_db = -38, min_silence = 0.5) =>
    api<{ keep: [number, number][] }>("/audio/v2/clip/speech", { method: "POST", body: JSON.stringify({ path, start, end, noise_db, min_silence }) }),
  sync: (ref: Partial<AudioClip>, other: Partial<AudioClip>) => api<{ offset: number; confidence: number }>("/audio/v2/clip/sync", { method: "POST", body: JSON.stringify({ ref, other }) }),
  history: () => api<AudioHistory[]>("/audio/v2/history"),
  forget: (id: string) => api<void>(`/audio/v2/history/${id}`, { method: "DELETE" }),
  projects: () => api<{ id: string; name: string; updated: string; tracks: number; clips: number; length: number }[]>("/audio/v2/projects"),
  project: (id: string) => api<AudioProject>(`/audio/v2/projects/${id}`),
  saveProject: (p: Partial<AudioProject>) => api<AudioProject>("/audio/v2/projects", { method: "PUT", body: JSON.stringify(p) }),
  deleteProject: (id: string) => api<void>(`/audio/v2/projects/${id}`, { method: "DELETE" }),
  projectPreview: (project: Partial<AudioProject>, start: number, dur: number) => apiBlob("/audio/v2/projects/preview", { project, start, dur }),
  projectExport: (project: Partial<AudioProject>, out: AudioOut, start?: number, end?: number) =>
    api<JobInfo>("/audio/v2/projects/export", { method: "POST", body: JSON.stringify({ project, out, start, end }) }),
  record: async (wav: Blob, name?: string) => {
    if (!conn) await connect();
    const res = await fetch(`${conn!.url}/audio/v2/record${name ? `?name=${encodeURIComponent(name)}` : ""}`, { method: "POST", headers: { "X-SX-Token": conn!.token }, body: wav });
    if (!res.ok) { let d = res.statusText; try { d = (await res.json()).detail; } catch { /* */ } throw new EngineError(String(d), res.status); }
    return res.json() as Promise<{ path: string; asset_id: string; duration: number }>;
  },
  status: () => api<{ cuda: boolean; gpu: { name: string; vram_used_mb: number; vram_total_mb: number; util: number } | null; dsp: string; note: string }>("/audio/v2/status"),
  sounds: () => api<SoundLib>("/audio/v2/sounds"),
  importSounds: (paths: string[], category: string, folder = "", project = "") =>
    api<{ added: Sound[]; duplicates: { path: string; same_as: string }[]; not_audio: string[] }>("/audio/v2/sounds/import", { method: "POST", body: JSON.stringify({ paths, category, folder, project }) }),
  makeSxPack: () => api<Sound[]>("/audio/v2/sounds/sx-pack", { method: "POST" }),
  updateSound: (id: string, patch: Partial<Sound> & { used?: boolean }) => api<Sound>(`/audio/v2/sounds/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteSound: (id: string) => api<void>(`/audio/v2/sounds/${id}`, { method: "DELETE" }),
  soundBeats: (id: string) => api<Sound>(`/audio/v2/sounds/${id}/beats`, { method: "POST" }),
  stems: () => api<unknown>("/audio/v2/stems"),
  stemsInstall: (gpu: boolean) => api<JobInfo>("/audio/v2/stems/install", { method: "POST", body: JSON.stringify({ gpu }) }),
  stemsRemove: () => api<void>("/audio/v2/stems", { method: "DELETE" }),
  stemsSeparate: (source: AudioSource, model: string, two: boolean, device: "auto" | "cpu" | "cuda" = "auto") =>
    api<JobInfo>("/audio/v2/stems/separate", { method: "POST", body: JSON.stringify({ source, model, two, device }) }),
};

/* ---------------- Voice Studio ---------------- */
export type LocalVoiceModel = { id: string; name: string; engine: string; language: string; languages: string[]; size_mb: number; licence: string;
  voices: { id: string; name: string; gender: string; accent?: string }[]; quality: string; ram: string; vram: string; offline: boolean; controls: string[];
  installed?: boolean; verified?: boolean; verified_at?: string };
export type VoiceCtl = { label: string; min: number; max: number; default: number; step: number; help?: string };
export type VoiceProviders = {
  local: { runtime: boolean; torch_ready: boolean; cuda: boolean | null; cuda_available: boolean; folder: string; models: LocalVoiceModel[]; controls: Record<string, VoiceCtl>;
    evaluated: { name: string; why: string }[]; gpu: { name: string; vram_used_mb: number; vram_total_mb: number; util: number } | null };
  elevenlabs: { set: boolean; hint: string | null; error?: string };
};
export type ElevenModel = { id: string; name: string; description: string; languages: { id: string; name: string }[]; style: boolean; speaker_boost: boolean; max_chars: number | null; audio_tags?: boolean };
export type ElevenVoice = { id: string; name: string; category: string; preview: string | null; gender?: string; accent?: string; age?: string; use?: string; language?: string; description?: string };
export type VoiceChoice = { provider: "local" | "elevenlabs"; model: string; voice?: string; label?: string; language?: string | null;
  params?: Record<string, number | boolean>; read_numbers?: boolean; use_lexicon?: boolean };
export type LexItem = { word: string; say: string; case?: boolean; lang?: "all" | "bn" | "en" };
export type SampleCheck = { ok: boolean; duration: number; integrated: number | null; background: number | null; clipped: number | null;
  sample_rate?: number; channels?: number; codec?: string; notes: { level: "ok" | "warn" | "bad"; text: string }[] };
export type Segment = { index: number; text: string; take: number; path: string; duration: number; peaks: number[]; voice: string; at: string };

export const Voice = {
  providers: () => api<VoiceProviders>("/voice/providers"),
  setKey: (key: string) => api<{ set: boolean; hint: string }>("/voice/keys/elevenlabs", { method: "PUT", body: JSON.stringify({ key }) }),
  deleteKey: () => api<void>("/voice/keys/elevenlabs", { method: "DELETE" }),
  account: () => api<{ tier: string; characters_used: number; characters_limit: number; voice_slots_used: number; voice_limit: number; can_clone: boolean; resets: number }>("/voice/eleven/account"),
  models: () => api<ElevenModel[]>("/voice/eleven/models"),
  voices: () => api<ElevenVoice[]>("/voice/eleven/voices"),
  deleteVoice: (id: string) => api<void>(`/voice/eleven/voices/${id}`, { method: "DELETE" }),
  install: (model: string, gpu?: boolean) => api<JobInfo>("/voice/local/install", { method: "POST", body: JSON.stringify({ model, gpu }) }),
  removeLocal: (model: string) => api<void>(`/voice/local/${model}`, { method: "DELETE" }),
  speak: (text: string, voice: VoiceChoice, out: AudioOut, chain: Fx[] = [], language?: string | null) =>
    api<JobInfo>("/voice/speak", { method: "POST", body: JSON.stringify({ text, voice, out, chain, language }) }),
  dialogue: (lines: { speaker: string; text: string; pause?: number | null }[], speakers: Record<string, VoiceChoice>, out: AudioOut, gap: number, name: string,
    volumes: Record<string, number> = {}, stems = false, regenerate: number[] = []) =>
    api<JobInfo>("/voice/dialogue", { method: "POST", body: JSON.stringify({ lines, speakers, out, gap, name, volumes, stems, regenerate }) }),
  clones: () => api<{ at: string; voice_id: string; name: string; speaker: string; statement: string; files: string[] }[]>("/voice/clones"),
  segments: (session: string | null, items: { index: number; text: string }[], voice: VoiceChoice, language?: string | null) =>
    api<JobInfo>("/voice/segments", { method: "POST", body: JSON.stringify({ session, items, voice, language }) }),
  segmentUrl: (path: string) => apiBlob(`/voice/segments/file?path=${encodeURIComponent(path)}`),
  build: (segments: Record<string, unknown>[], out: AudioOut, name: string, text: string) =>
    api<JobInfo>("/voice/build", { method: "POST", body: JSON.stringify({ segments, out, name, text }) }),
  sampleCheck: (path: string) => api<SampleCheck>("/voice/sample-check", { method: "POST", body: JSON.stringify({ path }) }),
  clone: (name: string, paths: string[], consent: { speaker: string; own_voice_or_permission: boolean; no_impersonation: boolean }, description = "", remove_noise = false) =>
    api<{ voice_id: string }>("/voice/clone", { method: "POST", body: JSON.stringify({ name, paths, consent, description, remove_noise }) }),
  lexicon: () => api<LexItem[]>("/voice/lexicon"),
  saveLexicon: (items: LexItem[]) => api<LexItem[]>("/voice/lexicon", { method: "PUT", body: JSON.stringify({ items }) }),
  prepare: (text: string, language?: string | null) => api<{ text: string; unreadable: string[] }>("/voice/prepare", { method: "POST", body: JSON.stringify({ text, language }) }),
};

export const mediaUrl = (rel?: string) => (rel && conn ? `${conn.url}${rel}` : undefined);

export type ChatReply = { reply: string; tool_call: ToolCall | null; model: string };

export type Drive = { mount: string; fstype: string; total_gb: number; free_gb: number; percent: number };
export type PerfMode = "performance" | "balanced" | "quality" | "power_saving" | "cpu";
export type Performance = {
  settings: { performance_mode: PerfMode; vram_budget_percent: number };
  modes: Record<PerfMode, { label: string; summary: string }>;
  recommendation: {
    mode: PerfMode; vram_budget_gb: number;
    transcription: { model: string; device: string; compute_type: string; why: string };
    encoding: { video_codec: string | null; hevc_codec: string; preset: string; hardware: boolean; why: string };
    decoding: { hardware: boolean };
    llm: { size: string; quantization: string; device: string; why: string };
    max_parallel_jobs: number; cpu_threads: number; cpu_threads_total?: number; priority?: string;
  };
};

/** Live stats over WebSocket. Calls onData every `interval` seconds; returns a stop function. */
export async function streamStats(onData: (s: SystemStats) => void, onClose: () => void, interval = 1): Promise<() => void> {
  if (!conn) await connect();
  const url = `${conn!.url.replace(/^http/, "ws")}/ws/stats?token=${encodeURIComponent(conn!.token)}&interval=${interval}`;
  const ws = new WebSocket(url);
  ws.onmessage = (e) => onData(JSON.parse(e.data));
  ws.onclose = onClose;
  return () => { ws.onclose = null; ws.close(); };
}

export type AiSuggestion = { id?: string; index: number; old: string; new: string };
export type FontInfo = {
  id: string; file: string; source: "bundled" | "user"; category: string; family: string; style: string;
  weight: number; is_variable: boolean; axes: Record<string, [number, number, number]>; glyph_count: number;
  bengali_coverage: number; bengali_missing: string[]; bengali_shaping: boolean; latin_coverage: number;
  size_kb: number; valid: boolean; problems: string[]; duplicate_of: string | null; supports_bengali: boolean;
};
export type RenderStyle = {
  size?: number; weight?: number | null; color?: string; stroke_width?: number; stroke_color?: string;
  shadow_color?: string; shadow_opacity?: number; shadow_blur?: number; shadow_dx?: number; shadow_dy?: number;
  letter_spacing?: number; line_spacing?: number; align?: "left" | "center" | "right"; max_width?: number | null;
  background_color?: string | null; background_opacity?: number; background_padding?: number; background_radius?: number;
};
export type RenderStats = { notdef: number; glyphs: number; lines: number; fonts_used: string[]; size: [number, number] };
export type CheckResult = { text: string; glyphs: number; notdef: number; fonts_used: string[]; fallback: boolean };

/** Renders text in SX Engine (HarfBuzz + FreeType) and returns a blob URL of the PNG. Caller revokes it. */
export async function renderText(text: string, fontId: string, style: RenderStyle): Promise<{ url: string; stats: RenderStats }> {
  if (!conn) await connect();
  const res = await fetch(`${conn!.url}/typography/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-SX-Token": conn!.token },
    body: JSON.stringify({ text, font_id: fontId, ...style }),
  });
  if (!res.ok) {
    let d = res.statusText;
    try { const b = await res.json(); d = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail); } catch { /* */ }
    throw new EngineError(d, res.status);
  }
  const stats = JSON.parse(res.headers.get("X-SX-Render-Stats") ?? "{}") as RenderStats;
  return { url: URL.createObjectURL(await res.blob()), stats };
}

export type FontCatalog = {
  fonts: { id: string; family: string; kind: "stylish" | "normal"; note: string; size_kb: number; files: number; installed: boolean; license_name: string }[];
  foundries: { name: string; url: string; note: string }[];
};

export type Storage = {
  picked: Record<"output_dir" | "models_dir" | "cache_dir", string | null>;
  effective: Record<"output_dir" | "models_dir" | "cache_dir" | "data_dir", string>;
};

/** Fonts this large (some Bangla fonts are 20 MB+) freeze the whole window for seconds the first time the
 * browser lays out text with them. They are shown as pictures drawn by the engine instead (FontSampleImage). */
export const BIG_FONT_KB = 6000;
export const tooBigForWindow = (f?: FontInfo | null) => !!f && f.size_kb > BIG_FONT_KB;

/** Loads an internal font into the page so the browser can draw it too (for side-by-side comparison). */
const loadedFaces = new Map<string, Promise<string>>();
export function loadFontFace(f: FontInfo): Promise<string> {
  if (tooBigForWindow(f)) return Promise.reject(new EngineError("Font too large to draw in the window", 413));
  if (!loadedFaces.has(f.id)) {
    loadedFaces.set(f.id, (async () => {
      if (!conn) await connect();
      const res = await fetch(`${conn!.url}/fonts/${f.id}/file`, { headers: { "X-SX-Token": conn!.token } });
      if (!res.ok) throw new EngineError("Font file unavailable", res.status);
      const family = `sx-${f.id}`;
      const face = new FontFace(family, await res.arrayBuffer());
      await face.load();
      document.fonts.add(face);
      return family;
    })());
  }
  return loadedFaces.get(f.id)!;
}

export const Engine = {
  fonts: () => api<{ fonts: FontInfo[]; folders: { path: string; source: string }[] }>("/fonts"),
  fontCatalog: () => api<FontCatalog>("/fonts/catalog"),
  installFont: (id: string) => api<{ id: string; installed: boolean }>(`/fonts/catalog/${id}`, { method: "POST" }),
  removeCatalogFont: (id: string) => api<{ id: string; installed: boolean }>(`/fonts/catalog/${id}`, { method: "DELETE" }),
  uploadFont: (file: File) => api<{ path: string; family: string; style: string; bangla: boolean; id: string | null }>(
    `/fonts/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file, headers: { "Content-Type": "application/octet-stream" } }),
  fontBackup: () => api<{ found: boolean; path: string | null; fonts: number; missing: number; save_to?: string | null }>("/fonts/backup"),
  restoreFonts: () => api<{ added: string[]; skipped: string[] }>("/fonts/backup/restore", { method: "POST" }),
  backupFonts: () => api<{ path: string; fonts: number; onedrive: boolean }>("/fonts/backup", { method: "POST" }),
  refreshFonts: () => api<{ fonts: FontInfo[]; folders: { path: string; source: string }[] }>("/fonts/refresh", { method: "POST" }),
  typographySamples: () => api<{ sentences: string[]; features: { label: string; text: string }[] }>("/typography/samples"),
  checkText: (fontId: string, texts: string[]) =>
    api<{ font: string; results: CheckResult[] }>("/typography/check", { method: "POST", body: JSON.stringify({ font_id: fontId, texts }) }),
  drives: () => api<Drive[]>("/system/drives"),
  performance: () => api<Performance>("/settings/performance"),
  setPerformance: (patch: Partial<Performance["settings"]>) =>
    api<Performance>("/settings/performance", { method: "PUT", body: JSON.stringify(patch) }),
  info: () => api<SystemInfo>("/system/info"),
  stats: () => api<SystemStats>("/system/stats"),
  readiness: () => api<Readiness>("/system/readiness"),
  summary: () => api<{ projects: number; assets: number }>("/dashboard/summary"),
  activity: (days: number) => api<DayCount[]>(`/activity?days=${days}`),
  activityMinutes: (sinceMs: number) => api<number[]>(`/activity/minutes?since=${Math.floor(sinceMs)}`),
  aiStatus: () => api<AiStatus>("/ai/status"),
  models: () => api<ModelsResponse>("/models"),
  assets: (p: { project_id?: string; kind?: AssetKind; q?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString();
    return api<Asset[]>(`/assets${qs ? `?${qs}` : ""}`);
  },
  asset: (id: string) => api<Asset>(`/assets/${id}`),
  importAssets: (paths: string[], projectId?: string) =>
    api<JobInfo>("/assets/import", { method: "POST", body: JSON.stringify({ paths, project_id: projectId ?? null }) }),
  setAssetProject: (id: string, projectId: string | null) =>
    api<Asset>(`/assets/${id}`, { method: "PATCH", body: JSON.stringify({ project_id: projectId }) }),
  removeAsset: (id: string) => api<void>(`/assets/${id}`, { method: "DELETE" }),
  relinkAsset: (id: string, path: string, force = false) =>
    api<Asset>(`/assets/${id}/relink`, { method: "POST", body: JSON.stringify({ path, force }) }),
  searchMissing: (folder: string) => api<JobInfo>("/assets/relink-search", { method: "POST", body: JSON.stringify({ folder }) }),
  waveform: (id: string) => api<Waveform>(`/assets/${id}/waveform`),
  detectSilence: (id: string, noise_db: number, min_silence: number) =>
    api<SilenceResult>(`/assets/${id}/silence`, { method: "POST", body: JSON.stringify({ noise_db, min_silence }) }),
  captionTracks: (assetId?: string) => api<CaptionTrack[]>(`/captions${assetId ? `?asset_id=${assetId}` : ""}`),
  captionTrack: (id: string) => api<CaptionTrack>(`/captions/${id}`),
  captionAi: () => api<{ available: boolean }>("/captions-ai"),
  /** Lines (index -> its doubtful words) for the AI to check; the job's result is { suggestions: AiSuggestion[] }. */
  aiFixCaptions: (id: string, lines: Record<number, string[]>) =>
    api<JobInfo>(`/captions/${id}/ai-fix`, { method: "POST", body: JSON.stringify({ lines }) }),
  autoCaptions: (assetId: string, language: "auto" | "bn" | "en", modelId: string | null, maxChars: number, fast = false) =>
    api<JobInfo>("/captions/auto", { method: "POST", body: JSON.stringify({ asset_id: assetId, language, model_id: modelId, max_chars: maxChars, fast }) }),
  importCaptions: (assetId: string, text: string, name: string) =>
    api<CaptionTrack>("/captions/import", { method: "POST", body: JSON.stringify({ asset_id: assetId, text, name }) }),
  blankCaptions: (assetId: string) => api<CaptionTrack>("/captions/blank", { method: "POST", body: JSON.stringify({ asset_id: assetId }) }),
  saveCaptions: (id: string, body: { cues?: Cue[]; style?: CaptionStyle; name?: string; layers?: CapLayer[] }) =>
    api<CaptionTrack>(`/captions/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  removeCaptions: (id: string) => api<void>(`/captions/${id}`, { method: "DELETE" }),
  spellingFixes: () => api<{ fixes: Record<string, string>; builtin: number }>("/captions-spelling"),
  addSpellingFix: (wrong: string, right: string) => api<{ fixes: Record<string, string> }>("/captions-spelling", { method: "POST", body: JSON.stringify({ wrong, right }) }),
  removeSpellingFix: (wrong: string) => api<{ fixes: Record<string, string> }>(`/captions-spelling/${encodeURIComponent(wrong)}`, { method: "DELETE" }),
  fixSpelling: (id: string, apply: boolean) => api<{ changes: SpellingChange[]; count: number; applied: boolean }>(`/captions/${id}/fix-spelling?apply=${apply}`, { method: "POST" }),
  exportCaptionsFile: (id: string, format: "srt" | "vtt" | "json" | "txt" | "ass" | "csv", folder?: string | null) =>
    api<{ path: string }>(`/captions/${id}/save?format=${format}${folder ? `&folder=${encodeURIComponent(folder)}` : ""}`, { method: "POST" }),
  exportCaptionAudio: (id: string, format: "mp3" | "wav" | "m4a", folder?: string | null) =>
    api<{ path: string }>(`/captions/${id}/audio?format=${format}${folder ? `&folder=${encodeURIComponent(folder)}` : ""}`, { method: "POST" }),
  burnCaptions: (id: string, folder?: string | null) => api<JobInfo>(`/captions/${id}/burn${folder ? `?folder=${encodeURIComponent(folder)}` : ""}`, { method: "POST" }),
  transparentCaptions: (id: string, folder: string | null, xml: boolean) =>
    api<JobInfo>(`/captions/${id}/transparent?xml=${xml}${folder ? `&folder=${encodeURIComponent(folder)}` : ""}`, { method: "POST" }),
  storage: () => api<Storage>("/settings/storage"),
  setStorage: (patch: Partial<Record<"output_dir" | "models_dir" | "cache_dir", string | null>>) =>
    api<Storage>("/settings/storage", { method: "PUT", body: JSON.stringify(patch) }),
  planSilenceCut: (assetId: string, noise_db: number, min_silence: number, padding: number, min_cut: number) =>
    api<SilencePlan>("/edit/silence/detect", { method: "POST", body: JSON.stringify({ asset_id: assetId, noise_db, min_silence, padding, min_cut }) }),
  renderSilenceCut: (assetId: string, cuts: [number, number][]) =>
    api<JobInfo>("/edit/silence/render", { method: "POST", body: JSON.stringify({ asset_id: assetId, cuts }) }),
  audioPresets: () => api<{ default: AudioSettings; presets: Record<string, AudioSettings> }>("/audio/presets"),
  measureAudio: (assetId: string, settings: AudioSettings) =>
    api<{ original: Loudness; processed: Loudness; target: number | null }>("/audio/measure", { method: "POST", body: JSON.stringify({ asset_id: assetId, settings }) }),
  renderAudio: (assetId: string, settings: AudioSettings) =>
    api<JobInfo>("/audio/render", { method: "POST", body: JSON.stringify({ asset_id: assetId, settings }) }),
  analyzeAutoCut: (body: { asset_id: string; language: string; model_id?: string | null; noise_db: number; min_silence: number; padding: number; pauses: boolean; retakes: boolean; fillers: boolean; stutters: boolean }) =>
    api<JobInfo>("/edit/autocut/analyze", { method: "POST", body: JSON.stringify(body) }),
  cleanupReport: () => api<CleanupReport>("/system/cleanup"),
  freeMemory: () => api<{ before: EngineMemory; after: EngineMemory }>("/system/free-memory", { method: "POST" }),
  resetWork: (parts: CleanupPart[]) => api<ResetEntry>("/system/reset", { method: "POST", body: JSON.stringify({ parts, confirm: "RESET" }) }),
  cutAnalyze: (module: "silence" | "autocut", body: { asset_id: string; settings: Record<string, unknown>; mode?: CutMode; language?: string; model_id?: string | null }) =>
    api<JobInfo>(`/edit/v2/${module}/analyze`, { method: "POST", body: JSON.stringify(body) }),
  cutEdl: (module: "silence" | "autocut", assetId: string) => api<CutEdl | Record<string, never>>(`/edit/v2/edl/${module}/${assetId}`),
  cutSaveEdl: (module: "silence" | "autocut", assetId: string, edits: CutEdit[]) =>
    api<{ saved: number }>(`/edit/v2/edl/${module}/${assetId}`, { method: "PUT", body: JSON.stringify({ edits }) }),
  cutExport: (body: { asset_id: string; module: "silence" | "autocut"; format: "video" | "xml" | "edl" | "json"; fade_ms: number; crossfade: boolean; jump_zoom: number }) =>
    api<JobInfo | { output: string; pieces: number; check?: { clips: number; frames: number; ok: boolean } }>("/edit/v2/export", { method: "POST", body: JSON.stringify(body) }),
  autoCutXml: (assetId: string, cuts: [number, number][]) =>
    api<{ output: string; pieces: number }>("/edit/autocut/xml", { method: "POST", body: JSON.stringify({ asset_id: assetId, cuts }) }),
  motionKinds: () => api<{ kinds: Record<MotionKind, string>; default: Graphic }>("/motion/kinds"),
  exportMotion: (graphic: Graphic, format: "prores" | "webm", width: number, height: number, fps: number) =>
    api<JobInfo>("/motion/export", { method: "POST", body: JSON.stringify({ graphic, format, width, height, fps }) }),
  burnMotion: (graphic: Graphic, assetId: string, at: number) =>
    api<JobInfo>("/motion/burn", { method: "POST", body: JSON.stringify({ graphic, asset_id: assetId, at }) }),
  templates: (category?: string) => api<{ categories: Record<string, string>; templates: Template[] }>(`/templates${category ? `?category=${category}` : ""}`),
  mgCatalog: () => api<{ categories: MgCategory[]; presets: MgPreset[] }>("/mg/catalog"),
  mgSavePreset: (name: string, category: string, comp: MgComp, fields?: MgField[] | null) =>
    api<MgPreset>("/mg/presets", { method: "POST", body: JSON.stringify({ name, category, comp, fields: fields ?? null }) }),
  mgDeletePreset: (id: string) => api<{ ok: boolean }>(`/mg/presets/${id}`, { method: "DELETE" }),
  mgComps: () => api<{ id: string; name: string; width: number; height: number; duration: number; layers: number; updated_at: string }[]>("/mg/comps"),
  mgComp: (id: string) => api<{ id: string; comp: MgComp }>(`/mg/comps/${id}`),
  mgSaveComp: (comp: MgComp, id?: string | null) =>
    api<{ id: string; comp: MgComp }>(id ? `/mg/comps/${id}` : "/mg/comps", { method: id ? "PUT" : "POST", body: JSON.stringify({ comp }) }),
  mgDeleteComp: (id: string) => api<{ ok: boolean }>(`/mg/comps/${id}`, { method: "DELETE" }),
  /** A sentence -> a ready composition (the local AI picks a preset and writes its texts). 409 = the AI is not running. */
  mgGenerate: (prompt: string, preset?: string) => api<{ comp: MgComp; preset: string; preset_name: string; category: string; why: string; model: string }>(
    "/mg/generate", { method: "POST", body: JSON.stringify({ prompt, preset: preset ?? null }) }),
  mgClean: (comp: unknown) => api<MgComp>("/mg/clean", { method: "POST", body: JSON.stringify({ comp }) }),
  mgExport: (comp: MgComp, format: MgFormat, assetId?: string | null, at = 0) =>
    api<JobInfo>("/mg/export", { method: "POST", body: JSON.stringify({ comp, format, asset_id: assetId ?? null, at }) }),
  mgTrack: (comp: MgComp, layerId: string, t: number, x: number, y: number, box: number) =>
    api<JobInfo>("/mg/track", { method: "POST", body: JSON.stringify({ comp, layer_id: layerId, t, x, y, box }) }),
  saveTemplate: (name: string, category: "captions" | "motion", data: object) =>
    api<Template>("/templates", { method: "POST", body: JSON.stringify({ name, category, data }) }),
  deleteTemplate: (id: string) => api<{ ok: boolean }>(`/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
  makeProxy: (id: string) => api<JobInfo>(`/assets/${id}/proxy`, { method: "POST" }),
  fontLibrary: () => api<FontLibrary>("/library/fonts"),
  downloadFonts: (ids: string[]) => api<JobInfo>("/library/fonts/download", { method: "POST", body: JSON.stringify({ ids }) }),
  setGithubToken: (token: string) => api<{ set: boolean; hint: string | null }>("/library/github-token", { method: "PUT", body: JSON.stringify({ token }) }),
  deleteGithubToken: () => api<{ set: boolean }>("/library/github-token", { method: "DELETE" }),
  installModel: (id: string) => api<JobInfo>(`/models/${id}/install`, { method: "POST" }),
  verifyModel: (id: string) => api<JobInfo>(`/models/${id}/verify`, { method: "POST" }),
  removeModel: (id: string) => api<void>(`/models/${id}`, { method: "DELETE" }),
  jobs: () => api<JobInfo[]>("/jobs"),
  job: (id: string) => api<JobInfo>(`/jobs/${id}`),
  cancelJob: (id: string) => api<{ cancelled: boolean }>(`/jobs/${id}/cancel`, { method: "POST" }),
  llmStatus: () => api<LlmStatus>("/llm/status"),
  llmStart: (modelId?: string) => api<LlmStatus>("/llm/start", { method: "POST", body: JSON.stringify({ model_id: modelId ?? null }) }),
  llmStop: () => api<LlmStatus>("/llm/stop", { method: "POST" }),
  chat: (messages: { role: "user" | "assistant"; content: string }[]) =>
    api<ChatReply>("/ai/chat", { method: "POST", body: JSON.stringify({ messages }) }),
  runTool: (name: string, args: Record<string, unknown>) =>
    api<{ result: Record<string, unknown> }>("/ai/tools/run", { method: "POST", body: JSON.stringify({ name, arguments: args }) }),
  transcribe: (path: string, language: "auto" | "bn" | "en", modelId?: string) =>
    api<JobInfo>("/asr/transcribe", { method: "POST", body: JSON.stringify({ path, language, model_id: modelId ?? null }) }),
  projects: (limit?: number) => api<Project[]>(`/projects${limit ? `?limit=${limit}` : ""}`),
  createProject: (name: string, type: ProjectType) =>
    api<Project>("/projects", { method: "POST", body: JSON.stringify({ name, type }) }),
  updateProject: (id: string, patch: Partial<Pick<Project, "name" | "status">>) =>
    api<Project>(`/projects/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteProject: (id: string) => api<void>(`/projects/${id}`, { method: "DELETE" }),
};
