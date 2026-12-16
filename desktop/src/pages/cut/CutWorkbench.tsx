import { Check, ChevronLeft, ChevronRight, CircleHelp, FileCode2, FileJson, FileText, Film, FolderOpen, Minus, Pause, Play, Plus, Redo2, Search, SkipForward, Undo2, X, ZoomIn } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, GhostButton, Panel, PrimaryButton } from "../../components/ui";
import { useEngineData } from "../../hooks/useEngineData";
import { isActive, useJob } from "../../hooks/useJob";
import { Engine, mediaUrl, type Asset, type CutEdit, type CutEdl, type JobInfo, type Waveform } from "../../services/engine";
import { useApp } from "../../stores/app";
import { JobBar } from "../AIModels";
import { fmtDur } from "../Assets";
import { tc } from "../captions/CaptionEditor";

type Module = "silence" | "autocut";
type Status = CutEdit["status"];

/** Colours per kind of region (the same in the timeline and the list). */
export const KIND_COLOR: Record<string, string> = {
  "long pause": "#38bdf8", "short pause": "#7dd3fc", "low volume": "#94a3b8", breath: "#5eead4", filler: "#f472b6",
  retake: "#fbbf24", "repeated take": "#fb923c", "repeated word": "#34d399", "possible mistake": "#f87171",
  "black frames": "#a3a3a3", "frozen frames": "#c4b5fd",
};
const STATUS_FILL: Record<Status, string> = { remove: "rgba(248,113,113,0.38)", review: "rgba(251,191,36,0.30)", keep: "rgba(148,163,184,0.10)" };
const STATUS_LABEL: Record<Status, string> = { remove: "Remove", review: "Review", keep: "Keep" };

export function Slider({ label, v, set, min, max, step, fmt, hint }: { label: string; v: number; set: (n: number) => void; min: number; max: number; step: number; fmt: (v: number) => string; hint: string }) {
  return (
    <label className="flex items-center gap-2 text-sm" title={hint}>
      <span className="w-36 shrink-0 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => set(+e.target.value)} className="flex-1 min-w-0 accent-violet-500" />
      <span className="w-16 shrink-0 text-right tabular-nums whitespace-nowrap">{fmt(v)}</span>
    </label>
  );
}
export function Toggle({ label, on, set, hint }: { label: string; on: boolean; set: (v: boolean) => void; hint?: string }) {
  return (
    <label className="flex items-start gap-2 text-sm cursor-pointer" title={hint}>
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} className="mt-0.5 accent-violet-500" />
      <span>{label}{hint && <span className="block text-xs text-faint">{hint}</span>}</span>
    </label>
  );
}
function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return <div className="rounded-xl bg-chip py-2 px-2 text-center"><div className="text-[11px] text-muted">{label}</div><div className={`text-base font-semibold tabular-nums ${tone ?? ""}`}>{value}</div></div>;
}

/**
 * The shared editing screen of Silence & Cut and Auto Cut: media preview, waveform timeline with every detected
 * region, review list with Keep / Remove / Review and fine adjustment, batch review, undo / redo, and export.
 * Nothing touches the source file: the edit list is saved in SX Engine and every export is a new file.
 */
export function CutWorkbench({ module, title, icon, intro, settings, analyze, analyzeLabel, side, jumpZoom }: {
  module: Module; title: string; icon: React.ReactNode; intro: string;
  settings: (asset: Asset) => React.ReactNode;
  analyze: (asset: Asset) => Promise<JobInfo>; analyzeLabel: string;
  side?: (edl: CutEdl, seek: (t: number, play?: boolean) => void) => React.ReactNode;
  jumpZoom?: { value: number; set: (v: number) => void };
}) {
  const { notify, go } = useApp();
  const key = `sx-${module}-asset`;
  const [assetId, setAssetId] = useState<string | null>(() => localStorage.getItem(key));
  const { data: assets } = useEngineData(() => Engine.assets(), []);
  const media = (assets ?? []).filter((a) => a.kind !== "image" && a.has_audio);
  const asset = media.find((a) => a.id === assetId) ?? null;
  useEffect(() => { if (assetId) localStorage.setItem(key, assetId); }, [assetId, key]);

  const [edl, setEdl] = useState<CutEdl | null>(null);
  const [edits, setEdits] = useState<CutEdit[]>([]);
  const hist = useRef<{ past: CutEdit[][]; future: CutEdit[][] }>({ past: [], future: [] });
  const [, bump] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [kindF, setKindF] = useState<string>("all");
  const [statusF, setStatusF] = useState<Status | "all">("all");
  const [wave, setWave] = useState<Waveform | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [skip, setSkip] = useState(true);
  const [tab, setTab] = useState<"settings" | "review">("settings");
  const [fade, setFade] = useState(10);
  const [xfade, setXfade] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const [check, setCheck] = useState<string | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const loaded = useRef(false);

  const load = useCallback(async (id: string) => {
    try {
      const d = await Engine.cutEdl(module, id);
      if ("edits" in d && d.edits) { setEdl(d as CutEdl); setEdits((d as CutEdl).edits); setTab("review"); }
      else { setEdl(null); setEdits([]); setTab("settings"); }
    } catch { setEdl(null); setEdits([]); }
    hist.current = { past: [], future: [] }; loaded.current = true; bump((n) => n + 1);
  }, [module]);
  useEffect(() => {
    setEdl(null); setEdits([]); setWave(null); setOutput(null); setCheck(null); setSel(null); loaded.current = false;
    if (!asset) return;
    load(asset.id);
    if (asset.has_waveform) Engine.waveform(asset.id).then(setWave).catch(() => setWave(null));
  }, [asset?.id, asset?.has_waveform, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // every change is saved in SX Engine (so approvals survive a restart)
  useEffect(() => {
    if (!asset || !edl || !loaded.current) return;
    const t = setTimeout(() => { Engine.cutSaveEdl(module, asset.id, edits).catch((e) => notify(String(e), "error")); }, 500);
    return () => clearTimeout(t);
  }, [edits]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (next: CutEdit[]) => { hist.current.past.push(edits); if (hist.current.past.length > 200) hist.current.past.shift(); hist.current.future = []; setEdits(next); };
  const undo = () => { const p = hist.current.past.pop(); if (!p) return; hist.current.future.push(edits); setEdits(p); };
  const redo = () => { const f = hist.current.future.pop(); if (!f) return; hist.current.past.push(edits); setEdits(f); };
  const setStatus = (ids: Set<string>, st: Status) => commit(edits.map((e) => (ids.has(e.id) ? { ...e, status: st } : e)));
  const nudge = (id: string, side: "start" | "end", d: number) => commit(edits.map((e) => {
    if (e.id !== id) return e;
    const v = Math.max(0, +(e[side] + d).toFixed(3));
    return side === "start" ? { ...e, start: Math.min(v, e.end - 0.05) } : { ...e, end: Math.max(v, e.start + 0.05) };
  }));
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!edl || e.defaultPrevented || !e.ctrlKey) return;
      if ((e.target as HTMLElement)?.closest?.("input[type=text],textarea")) return;
      const z = e.key.toLowerCase();
      // the review history goes first; settings sliders still use the app-wide field undo when it is empty
      if (z === "z" && !e.shiftKey && hist.current.past.length) { e.preventDefault(); undo(); }
      else if ((z === "y" || (z === "z" && e.shiftKey)) && hist.current.future.length) { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  });

  const [job, setJob] = useJob((j) => {
    if (j.status === "done" && asset) { load(asset.id); notify(`${title}: analysis ready`, "success"); }
    else if (j.status === "failed") notify(`Analysis failed: ${j.error}`, "error");
  });
  const [xjob, setXjob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { output: string; new_duration: number; encoder: string; realtime_x: number; crossfade: boolean }; setOutput(r.output); notify(`New video ready: ${fmtDur(r.new_duration)} (${r.encoder}, ${r.realtime_x}x realtime${r.crossfade ? ", crossfades" : ""})`, "success"); }
    else if (j.status === "failed") notify(`Export failed: ${j.error}`, "error");
  });

  const dur = edl?.duration ?? asset?.duration ?? 0;
  const removed = useMemo(() => edits.filter((e) => e.status === "remove").sort((a, b) => a.start - b.start), [edits]);
  const removedSec = removed.reduce((s, e) => s + (e.end - e.start), 0);
  const kinds = useMemo(() => [...new Set(edits.map((e) => e.kind))], [edits]);
  const shown = edits.filter((e) => (kindF === "all" || e.kind === kindF) && (statusF === "all" || e.status === statusF));
  const count = (st: Status) => edits.filter((e) => e.status === st).length;

  /* preview: plays the result by jumping over the parts marked Remove */
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = player.current;
      if (v) {
        if (skip) { const c = removed.find((e) => v.currentTime >= e.start && v.currentTime < e.end - 0.02); if (c) v.currentTime = c.end; }
        setTime(v.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, skip, removed]);
  const seek = (t: number, play = false) => { const v = player.current; if (!v) return; v.currentTime = Math.max(0, t); setTime(v.currentTime); if (play) v.play(); };

  const doExport = async (format: "video" | "xml" | "edl" | "json") => {
    if (!asset) return;
    setOutput(null); setCheck(null);
    try {
      const r = await Engine.cutExport({ asset_id: asset.id, module, format, fade_ms: fade, crossfade: xfade, jump_zoom: jumpZoom?.value ?? 1 });
      if ("status" in r) setXjob(r);
      else { setOutput(r.output); if (r.check) setCheck(`Checked: ${r.check.clips} clips, ${r.check.frames} frames, no gaps`); notify(`Saved ${format.toUpperCase()} (${r.pieces} pieces)`, "success"); }
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };

  if (assets && media.length === 0) {
    return <Panel title={title}><EmptyState icon={<Film size={28} />} title="Import a video first" text={`${title} works on a video or audio file with sound from your Assets library.`}
      action={<PrimaryButton onClick={() => go("assets")}>Open Assets</PrimaryButton>} /></Panel>;
  }
  const src = asset ? (asset.playable ? asset.urls.original : asset.urls.proxy) : undefined;
  const selected = edits.find((e) => e.id === sel) ?? null;

  return (
    <div className="space-y-4">
      {/* ---- top bar: file, analyse, progress, undo / redo ---- */}
      <div className="glass px-3 py-2 flex flex-wrap items-center gap-2 text-sm">
        {icon}<span className="font-semibold mr-1">{title}</span>
        <select value={assetId ?? ""} onChange={(e) => setAssetId(e.target.value || null)} className="bg-chip border border-line rounded-full px-3 h-9 outline-none max-w-[300px]">
          <option value="">— choose a video or audio —</option>
          {media.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}</option>)}
        </select>
        <PrimaryButton disabled={!asset || isActive(job) || asset.status !== "ok"} onClick={async () => {
          if (!asset) return;
          try { setJob(await analyze(asset)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
        }}><Search size={15} /> {isActive(job) ? "Analysing…" : analyzeLabel}</PrimaryButton>
        {job && isActive(job) && <div className="flex-1 min-w-[220px] flex items-center gap-2"><div className="flex-1 -mt-3"><JobBar j={job} /></div><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></div>}
        <div className="ml-auto flex items-center gap-1">
          <button title="Undo (Ctrl+Z)" disabled={!hist.current.past.length} onClick={undo} className="w-9 h-9 rounded-full grid place-items-center hover:bg-chip disabled:opacity-30"><Undo2 size={17} /></button>
          <button title="Redo (Ctrl+Y)" disabled={!hist.current.future.length} onClick={redo} className="w-9 h-9 rounded-full grid place-items-center hover:bg-chip disabled:opacity-30"><Redo2 size={17} /></button>
        </div>
      </div>
      {!asset && <Panel title={title}><p className="text-sm text-muted">{intro}</p><p className="text-xs text-faint mt-2">Choose a file above. Your original is never changed: every result is a new file.</p></Panel>}

      {asset && (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(340px,1fr)]">
          {/* ---- left: preview, timeline, numbers, export ---- */}
          <div className="space-y-4 min-w-0">
            <Panel title="Preview">
              {src ? (
                asset.kind === "video"
                  ? <video ref={player} src={mediaUrl(src)} className="w-full max-h-[40vh] rounded-xl bg-black" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={(e) => setTime(e.currentTarget.currentTime)} />
                  : <audio ref={player as unknown as React.RefObject<HTMLAudioElement>} src={mediaUrl(src)} className="w-full" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
              ) : <p className="text-sm text-muted">This file can't be played directly; make a preview copy in Assets to watch it here. Cutting still works.</p>}
              <div className="flex flex-wrap items-center gap-3 mt-3">
                <button className="w-9 h-9 rounded-full grad-accent grid place-items-center text-white" onClick={() => { const v = player.current; if (v) { if (v.paused) v.play(); else v.pause(); } }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} className="accent-violet-500" /> Hear the result (skip parts marked Remove)</label>
                <span className="ml-auto text-xs tabular-nums text-muted">{tc(time)} / {tc(dur)}</span>
              </div>
              <Timeline wave={wave ?? (edl?.wave ? { duration: dur, peaks: edl.wave, rms: [] } : null)} dur={dur} edits={edits} edl={edl} time={time} sel={sel}
                onSeek={(t) => seek(t)} onPick={(id) => { setSel(id); setTab("review"); const e = edits.find((x) => x.id === id); if (e) seek(Math.max(0, e.start - 1)); }} />
              <div className="flex flex-wrap gap-3 text-[11px] text-muted mt-2">
                <span><i className="inline-block w-3 h-2 rounded-sm align-middle mr-1" style={{ background: STATUS_FILL.remove }} />Remove</span>
                <span><i className="inline-block w-3 h-2 rounded-sm align-middle mr-1" style={{ background: STATUS_FILL.review }} />Needs review (kept until approved)</span>
                <span><i className="inline-block w-3 h-2 rounded-sm align-middle mr-1 border border-slate-400/50" />Keep</span>
                <span><i className="inline-block w-3 h-1 rounded-sm align-middle mr-1 bg-emerald-400/70" />Speech (voice detection)</span>
                {module === "autocut" && <span><i className="inline-block w-0.5 h-3 align-middle mr-1 bg-cyan-300" />Shot change</span>}
              </div>
            </Panel>
            {edl && (
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                <Stat label="Original" value={fmtDur(dur)} />
                <Stat label="Removed" value={`${removedSec.toFixed(1)} s`} tone="text-red-300" />
                <Stat label="New length" value={fmtDur(Math.max(0, dur - removedSec))} />
                <Stat label="Remove" value={String(count("remove"))} tone="text-red-300" />
                <Stat label="Review" value={String(count("review"))} tone="text-amber-300" />
                <Stat label="Keep" value={String(count("keep"))} />
              </div>
            )}
            {edl && (
              <Panel title="Export">
                <div className="grid gap-2 sm:grid-cols-2">
                  <Slider label="Audio fade at each cut" v={fade} set={setFade} min={5} max={200} step={5} fmt={(v) => `${v} ms`} hint="Short fades stop clicks at the cuts" />
                  <Toggle label="Crossfade the sound across cuts" on={xfade} set={setXfade} hint="The two sides overlap for the fade time; length and picture stay in sync" />
                  {jumpZoom && asset.kind === "video" && <Slider label="Smart jump cut zoom" v={jumpZoom.value} set={jumpZoom.set} min={1} max={1.2} step={0.01} fmt={(v) => (v <= 1.001 ? "off" : `${Math.round(v * 100)}%`)} hint="After a cut inside one shot the picture switches between 100% and this zoom, so the jump looks like a camera change" />}
                </div>
                <div className="flex flex-wrap gap-2 mt-3">
                  <PrimaryButton disabled={!removed.length || isActive(xjob)} onClick={() => doExport("video")}><Film size={15} /> New video without {removed.length} part(s)</PrimaryButton>
                  <GhostButton disabled={!removed.length} onClick={() => doExport("xml")} title="Premiere Pro: File ▸ Import. The original file is referenced, not copied."><FileCode2 size={15} /> Premiere XML</GhostButton>
                  <GhostButton disabled={!removed.length} onClick={() => doExport("edl")} title="CMX3600 edit list (Premiere: File ▸ Import, then link the source clip)"><FileText size={15} /> EDL</GhostButton>
                  <GhostButton onClick={() => doExport("json")} title="Every edit with its source times, reason, confidence and status"><FileJson size={15} /> SX edit list</GhostButton>
                </div>
                {xjob && isActive(xjob) && <><JobBar j={xjob} /><button className="text-xs underline text-muted" onClick={() => Engine.cancelJob(xjob.id)}>Cancel</button></>}
                {output && (
                  <div className="rounded-xl bg-chip px-3 py-2 text-sm flex items-center gap-3 mt-3">
                    <span className="flex-1 break-all text-xs">{output}{check && <span className="block text-emerald-300 mt-0.5">{check}</span>}</span>
                    {window.sx && <GhostButton onClick={() => window.sx!.showInFolder(output)}><FolderOpen size={15} /> Show</GhostButton>}
                  </div>
                )}
                <p className="text-xs text-faint mt-2">Only parts marked <b>Remove</b> are cut. Parts that need review stay in until you approve them. Saved to your exports folder as new files.</p>
              </Panel>
            )}
          </div>

          {/* ---- right: settings / review ---- */}
          <div className="min-w-0">
            <div className="glass p-1 flex gap-1 mb-3 text-sm">
              {(["settings", "review"] as const).map((t) => (
                <button key={t} onClick={() => setTab(t)} className={`flex-1 h-9 rounded-xl ${tab === t ? "grad-accent text-white" : "hover:bg-chip"}`}>
                  {t === "settings" ? "Settings" : `Review${edl ? ` (${edits.length})` : ""}`}</button>
              ))}
            </div>
            {tab === "settings" && <Panel title="Settings">{settings(asset)}</Panel>}
            {tab === "review" && (
              <Panel title="Detected regions" action={edl ? <span className="text-xs text-muted">{removed.length} remove · {count("review")} review</span> : undefined}>
                {!edl && <p className="text-sm text-muted">Nothing analysed yet. Set things up in Settings and press “{analyzeLabel}”.</p>}
                {edl && side?.(edl, seek)}
                {edl && (<>
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    <Chip on={kindF === "all"} onClick={() => setKindF("all")}>All kinds</Chip>
                    {kinds.map((k) => <Chip key={k} on={kindF === k} onClick={() => setKindF(k)} color={KIND_COLOR[k]}>{k} ({edits.filter((e) => e.kind === k).length})</Chip>)}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-xs mt-1.5">
                    {(["all", "remove", "review", "keep"] as const).map((s) => <Chip key={s} on={statusF === s} onClick={() => setStatusF(s)}>{s === "all" ? "Any status" : STATUS_LABEL[s]}</Chip>)}
                  </div>
                  <div className="flex flex-wrap gap-2 mt-2 text-xs">
                    <span className="text-muted self-center">Shown ({shown.length}):</span>
                    <button className="px-2.5 h-7 rounded-full bg-red-500/15 text-red-200 hover:bg-red-500/25" onClick={() => setStatus(new Set(shown.map((e) => e.id)), "remove")}>Remove all</button>
                    <button className="px-2.5 h-7 rounded-full bg-chip hover:brightness-125" onClick={() => setStatus(new Set(shown.map((e) => e.id)), "keep")}>Keep all</button>
                    <button className="px-2.5 h-7 rounded-full bg-amber-500/15 text-amber-200 hover:bg-amber-500/25" title="Parts waiting for review that are at least 80% sure are approved for removal"
                      onClick={() => setStatus(new Set(shown.filter((e) => e.status === "review" && (e.confidence ?? 0) >= 0.8).map((e) => e.id)), "remove")}>Approve sure ones (≥80%)</button>
                  </div>
                  <div className="space-y-1.5 mt-3 max-h-[58vh] overflow-y-auto scroll-thin pr-1">
                    {shown.length === 0 && <p className="text-sm text-muted">Nothing here with these filters.</p>}
                    {shown.slice(0, 500).map((e) => (
                      <Region key={e.id} e={e} selected={e.id === sel} onPick={() => { setSel(e.id); seek(Math.max(0, e.start - 1)); }}
                        onStatus={(st) => setStatus(new Set([e.id]), st)} onNudge={(s, d) => nudge(e.id, s, d)} onListen={() => seek(Math.max(0, e.start - 1.5), true)} />
                    ))}
                    {shown.length > 500 && <p className="text-xs text-faint">Showing the first 500 — use the filters to see the rest.</p>}
                  </div>
                  {selected && <p className="text-[11px] text-faint mt-2">Selected: {selected.kind} {tc(selected.start)}–{tc(selected.end)} · found at {tc(selected.src_start)}–{tc(selected.src_end)} in the original</p>}
                </>)}
              </Panel>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Chip({ on, onClick, children, color }: { on: boolean; onClick: () => void; children: React.ReactNode; color?: string }) {
  return <button onClick={onClick} className={`px-2.5 h-7 rounded-full border capitalize ${on ? "border-violet-400 bg-violet-500/20 text-fg" : "border-line bg-chip text-muted hover:text-fg"}`}>
    {color && <i className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle" style={{ background: color }} />}{children}</button>;
}

function Region({ e, selected, onPick, onStatus, onNudge, onListen }: { e: CutEdit; selected: boolean; onPick: () => void; onStatus: (s: Status) => void; onNudge: (side: "start" | "end", d: number) => void; onListen: () => void }) {
  const tone = e.status === "remove" ? "border-red-400/50 bg-red-500/10" : e.status === "review" ? "border-amber-400/50 bg-amber-500/10" : "border-line bg-chip opacity-75";
  const conf = e.confidence ?? null;
  return (
    <div onClick={onPick} className={`rounded-xl px-3 py-2 text-sm border cursor-pointer ${tone} ${selected ? "ring-2 ring-violet-400" : ""}`}>
      <div className="flex items-center gap-2">
        <i className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: KIND_COLOR[e.kind] ?? "#a78bfa" }} />
        <span className="font-medium capitalize">{e.kind}</span>
        <span className="tabular-nums text-xs text-muted">{tc(e.start)} → {tc(e.end)}</span>
        <span className="text-xs text-faint">{(e.end - e.start).toFixed(2)} s</span>
        {conf != null && <span className="ml-auto flex items-center gap-1 text-[11px] text-muted" title="How sure SX Engine is">
          <span className="w-10 h-1.5 rounded-full bg-black/30 overflow-hidden"><span className="block h-full" style={{ width: `${conf * 100}%`, background: conf >= 0.8 ? "#4ade80" : conf >= 0.6 ? "#fbbf24" : "#f87171" }} /></span>{Math.round(conf * 100)}%</span>}
      </div>
      <div className="text-xs text-muted mt-0.5">{e.reason}</div>
      {e.text && <div className="text-xs mt-0.5 italic text-fg/90 line-clamp-2">“{e.text}”{e.ref && <span className="not-italic text-faint"> → kept: “{e.ref}”</span>}</div>}
      <div className="flex flex-wrap items-center gap-1 mt-1.5" onClick={(x) => x.stopPropagation()}>
        {(["remove", "review", "keep"] as const).map((s) => (
          <button key={s} onClick={() => onStatus(s)} className={`px-2 h-6 rounded-full text-[11px] ${e.status === s ? (s === "remove" ? "bg-red-500 text-white" : s === "review" ? "bg-amber-500 text-black" : "bg-slate-500 text-white") : "bg-black/20 hover:bg-black/35"}`}>
            {s === "remove" ? <><X size={11} className="inline -mt-0.5" /> Remove</> : s === "keep" ? <><Check size={11} className="inline -mt-0.5" /> Keep</> : <><CircleHelp size={11} className="inline -mt-0.5" /> Review</>}</button>
        ))}
        <span className="ml-auto flex items-center gap-0.5 text-[11px] text-muted" title="Adjust the start / end by 50 ms">
          start<button className="w-5 h-5 rounded hover:bg-black/30 grid place-items-center" onClick={() => onNudge("start", -0.05)}><ChevronLeft size={12} /></button>
          <button className="w-5 h-5 rounded hover:bg-black/30 grid place-items-center" onClick={() => onNudge("start", 0.05)}><ChevronRight size={12} /></button>
          end<button className="w-5 h-5 rounded hover:bg-black/30 grid place-items-center" onClick={() => onNudge("end", -0.05)}><ChevronLeft size={12} /></button>
          <button className="w-5 h-5 rounded hover:bg-black/30 grid place-items-center" onClick={() => onNudge("end", 0.05)}><ChevronRight size={12} /></button>
        </span>
        <button title="Listen around this part" onClick={onListen} className="w-6 h-6 rounded-full hover:bg-black/30 grid place-items-center"><SkipForward size={12} /></button>
      </div>
    </div>
  );
}

/** Waveform + speech band + regions + markers + playhead, with zoom. Click a region to select it, elsewhere to seek. */
function Timeline({ wave, dur, edits, edl, time, sel, onSeek, onPick }: { wave: Waveform | null; dur: number; edits: CutEdit[]; edl: CutEdl | null; time: number; sel: string | null; onSeek: (t: number) => void; onPick: (id: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState(0);      // left edge, seconds
  const d = dur || 1, span = d / zoom;
  const left = Math.min(Math.max(0, off), Math.max(0, d - span));
  useEffect(() => { if (zoom > 1 && (time < left || time > left + span)) setOff(Math.max(0, time - span * 0.2)); }, [time, zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1, W = c.clientWidth * dpr, H = c.clientHeight * dpr;
    c.width = W; c.height = H;
    const g = c.getContext("2d")!;
    const X = (t: number) => ((t - left) / span) * W;
    g.clearRect(0, 0, W, H);
    for (const e of edits) {
      const x0 = X(e.start), x1 = X(e.end);
      if (x1 < 0 || x0 > W) continue;
      g.fillStyle = STATUS_FILL[e.status]; g.fillRect(x0, 0, Math.max(1, x1 - x0), H - 6 * dpr);
      g.fillStyle = KIND_COLOR[e.kind] ?? "#a78bfa"; g.fillRect(x0, 0, Math.max(1, x1 - x0), 3 * dpr);
      if (e.status === "keep") { g.strokeStyle = "rgba(148,163,184,0.5)"; g.strokeRect(x0, 0.5, Math.max(1, x1 - x0), H - 7 * dpr); }
      if (e.id === sel) { g.strokeStyle = "#fff"; g.lineWidth = 2 * dpr; g.strokeRect(x0, 1, Math.max(2, x1 - x0), H - 8 * dpr); g.lineWidth = 1; }
    }
    if (wave) {
      const n = wave.peaks.length, mid = (H - 6 * dpr) / 2;
      g.fillStyle = "rgba(196,181,253,0.85)";
      for (let x = 0; x < W; x++) {
        const t = left + (x / W) * span;
        const i = Math.min(n - 1, Math.floor((t / d) * n));
        const p = (wave.peaks[i] ?? 0) * mid * 0.92;
        g.fillRect(x, mid - p, 1, p * 2);
      }
    }
    g.fillStyle = "rgba(52,211,153,0.75)";
    for (const [a, b] of edl?.speech ?? []) { const x0 = X(a), x1 = X(b); if (x1 >= 0 && x0 <= W) g.fillRect(x0, H - 4 * dpr, Math.max(1, x1 - x0), 3 * dpr); }
    for (const m of edl?.markers ?? []) {
      const x = X(m.time);
      if (x < 0 || x > W) continue;
      if (m.kind === "shot change") { g.fillStyle = "rgba(103,232,249,0.9)"; g.fillRect(x, 0, Math.max(1, dpr), H * 0.35); }
      else if (m.kind === "b-roll") { g.fillStyle = "rgba(232,121,249,0.25)"; g.fillRect(x, H - 14 * dpr, Math.max(1, X(m.end ?? m.time) - x), 8 * dpr); }
    }
    g.fillStyle = "#fff"; g.fillRect(X(time), 0, Math.max(1, dpr), H);
  }, [wave, d, span, left, edits, edl, time, sel]);
  const at = (clientX: number, r: DOMRect) => left + ((clientX - r.left) / r.width) * span;
  return (
    <div className="mt-3">
      <canvas ref={ref} className="w-full h-28 rounded-lg bg-black/30 cursor-pointer"
        onClick={(ev) => { const t = at(ev.clientX, ev.currentTarget.getBoundingClientRect()); const hit = edits.find((e) => t >= e.start && t <= e.end); if (hit) onPick(hit.id); else onSeek(t); }}
        onWheel={(ev) => { if (!ev.ctrlKey) return; ev.preventDefault(); const t = at(ev.clientX, ev.currentTarget.getBoundingClientRect()); const z = Math.min(200, Math.max(1, zoom * (ev.deltaY < 0 ? 1.25 : 0.8))); setZoom(z); setOff(t - (t - left) * (zoom / z)); }} />
      <div className="flex items-center gap-2 mt-1.5 text-xs text-muted">
        <ZoomIn size={13} />
        <button className="w-6 h-6 rounded hover:bg-chip grid place-items-center" onClick={() => setZoom((z) => Math.max(1, z / 1.5))}><Minus size={12} /></button>
        <span className="w-12 text-center tabular-nums">{zoom.toFixed(1)}×</span>
        <button className="w-6 h-6 rounded hover:bg-chip grid place-items-center" onClick={() => { setZoom((z) => Math.min(200, z * 1.5)); setOff(time - span / 3); }}><Plus size={12} /></button>
        {zoom > 1 && <input type="range" min={0} max={Math.max(0, d - span)} step={0.01} value={left} onChange={(e) => setOff(+e.target.value)} className="flex-1 accent-violet-500" />}
        {zoom === 1 && <span className="text-faint">Ctrl + mouse wheel on the timeline to zoom</span>}
      </div>
    </div>
  );
}
