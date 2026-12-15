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
  gpu: { util_percent: number; vram_used_mb: number; vram_total_mb: number; temperature_c?: number } | null;
  disk: { path: string; used_gb: number; total_gb: number; percent: number };
};
export type Readiness = { checks: Record<string, boolean>; percent: number };
export type DayCount = { date: string; count: number };
export type AiStatus = { online: boolean; provider: string | null; models: string[]; reason: string | null };

export type Drive = { mount: string; fstype: string; total_gb: number; free_gb: number; percent: number };
export type PerfMode = "performance" | "balanced" | "quality" | "cpu";
export type Performance = {
  settings: { performance_mode: PerfMode; vram_budget_percent: number };
  modes: Record<PerfMode, { label: string; summary: string }>;
  recommendation: {
    mode: PerfMode; vram_budget_gb: number;
    transcription: { model: string; device: string; compute_type: string; why: string };
    encoding: { video_codec: string | null; hevc_codec: string; preset: string; hardware: boolean; why: string };
    decoding: { hardware: boolean };
    llm: { size: string; quantization: string; device: string; why: string };
    max_parallel_jobs: number; cpu_threads: number;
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

export const Engine = {
  drives: () => api<Drive[]>("/system/drives"),
  performance: () => api<Performance>("/settings/performance"),
  setPerformance: (patch: Partial<Performance["settings"]>) =>
    api<Performance>("/settings/performance", { method: "PUT", body: JSON.stringify(patch) }),
  info: () => api<SystemInfo>("/system/info"),
  stats: () => api<SystemStats>("/system/stats"),
  readiness: () => api<Readiness>("/system/readiness"),
  summary: () => api<{ projects: number; assets: number }>("/dashboard/summary"),
  activity: (days: number) => api<DayCount[]>(`/activity?days=${days}`),
  aiStatus: () => api<AiStatus>("/ai/status"),
  projects: (limit?: number) => api<Project[]>(`/projects${limit ? `?limit=${limit}` : ""}`),
  createProject: (name: string, type: ProjectType) =>
    api<Project>("/projects", { method: "POST", body: JSON.stringify({ name, type }) }),
  updateProject: (id: string, patch: Partial<Pick<Project, "name" | "status">>) =>
    api<Project>(`/projects/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteProject: (id: string) => api<void>(`/projects/${id}`, { method: "DELETE" }),
};
