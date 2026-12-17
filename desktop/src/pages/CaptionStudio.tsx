import { useToolStep } from "../lib/toolSteps";
import { ArrowLeft, ArrowRight, Film, FileUp, FolderOpen, MessageSquareText, Sparkles, Subtitles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Dialog, ErrorNote, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, type CaptionTrack, type ImportResult } from "../services/engine";
import { useApp } from "../stores/app";
import { JobBar } from "./AIModels";
import { fmtDur } from "./Assets";
import { CaptionEditor } from "./captions/CaptionEditor";
import { clearIncoming, hasIncomingLayer, readIncoming } from "../components/GoToCaptionStudio";

const remember = (k: string, v: string | null) => { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); };

/** Caption Studio (mode "captions": start from Whisper) and SRT Editor (mode "srt": start from a subtitle file). */
export function CaptionStudio({ mode = "captions" }: { mode?: "captions" | "srt" }) {
  const { notify, go } = useApp();
  const [assetId, setAssetId] = useState<string | null>(() => localStorage.getItem("sx-cap-asset"));
  const [trackId, setTrackId] = useState<string | null>(() => localStorage.getItem("sx-cap-track"));
  useToolStep(`${mode}-asset`, assetId, setAssetId);     // Back: editor → captions list → choose a file
  useToolStep(`${mode}-track`, trackId, setTrackId);
  /** What was open when Back was pressed: the start screen offers to go straight back to it. */
  const [last, setLast] = useState<{ assetId: string; trackId: string; label: string } | null>(() => {
    try { return JSON.parse(localStorage.getItem("sx-cap-last") ?? "null"); } catch { return null; }
  });
  const [lang, setLang] = useState<"auto" | "bn" | "en">("bn");
  const [model, setModel] = useState("");
  const [maxChars, setMaxChars] = useState(42);
  const [fast, setFast] = useState(() => localStorage.getItem("sx-cap-fast") === "1");
  const [confirmDel, setConfirmDel] = useState<CaptionTrack | null>(null);
  const [setup, setSetup] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const { data: assets, reload: reloadAssets } = useEngineData(() => Engine.assets(), []);
  const [pathInput, setPathInput] = useState("");
  const [importJob, setImportJob] = useJob((j) => {
    if (j.status === "done") {
      const r = j.result as ImportResult;
      const first = r.imported[0]?.id ?? r.updated[0]?.id;
      if (first) { setAssetId(first); setTrackId(null); setSetup(true); }
      notify(r.imported.length || r.updated.length ? "Video added — now make or import its captions" : r.errors[0]?.reason ?? "Nothing was imported", r.errors.length ? "error" : "success");
    } else if (j.status === "failed") notify(`Import failed: ${j.error}`, "error");
    reloadAssets();
  });
  const importVideo = async (paths: string[]) => {
    if (!paths.length) return;
    try { setImportJob(await Engine.importAssets(paths)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };
  const pickVideo = async () => {
    if (window.sx) { const p = await window.sx.pickMedia(); if (p) importVideo([p]); }
    else notify("In the browser preview paste the file path below; the desktop app opens a file picker.", "info");
  };
  // a result sent from another tool ("Go to Caption Studio")
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => {
    const inc = readIncoming();
    if (!inc) return;
    if ("main" in inc) {
      clearIncoming(); reloadAssets();
      setAssetId(inc.main); setTrackId(null); setSetup(true);
      notify(`“${inc.label}” opened — make or import its captions, then add layers`, "success");
    } else setWaiting(inc.label);       // put on a video as a layer as soon as its captions are open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const media = (assets ?? []).filter((a) => a.kind !== "image");
  const asset = media.find((a) => a.id === assetId) ?? null;
  const { data: tracks, reload: reloadTracks } = useEngineData(() => (assetId ? Engine.captionTracks(assetId) : Promise.resolve([])), [assetId]);
  const { data: track, error: trackErr } = useEngineData(() => (trackId ? Engine.captionTrack(trackId) : Promise.resolve(null)), [trackId]);
  const { data: models } = useEngineData(Engine.models, []);
  const asr = (models?.models ?? []).filter((m) => m.kind === "asr" && m.installed);

  useEffect(() => { remember("sx-cap-asset", assetId); }, [assetId]);
  useEffect(() => { remember("sx-cap-track", trackId); }, [trackId]);
  useEffect(() => { if (tracks && trackId && !tracks.some((t) => t.id === trackId)) setTrackId(null); }, [tracks, trackId]);
  // A Bangla-only model writes English speech in Bangla letters and the English-only one cannot write Bangla:
  // each language lists only the models that can write it, best first.
  const ONLY: Record<string, string> = { "whisper-bn-medium": "bn", "whisper-en-distil": "en" };
  const asrFor = asr.filter((m) => !ONLY[m.id] || ONLY[m.id] === lang);
  const bestFor = (l: string) => {
    const order = l === "en" ? ["whisper-en-distil", "whisper-large-v3", "whisper-large-v3-turbo"]
      : ["whisper-bn-medium", "whisper-large-v3", "whisper-large-v3-turbo"];
    return order.map((id) => asrFor.find((m) => m.id === id)).find(Boolean)?.id ?? asrFor[0]?.id ?? "";
  };
  useEffect(() => { if (asrFor.length && !asrFor.some((m) => m.id === model)) setModel(bestFor(lang)); }, [asr, model, lang]);

  const [job, setJob] = useJob((j) => {
    if (j.status === "done") {
      const r = j.result as { track_id: string; count: number; language: string; speed_x: number };
      notify(`${r.count} caption lines made (${r.language}, ${r.speed_x}x realtime)`, "success");
      reloadTracks(); setTrackId(r.track_id); setSetup(false);
    } else if (j.status === "failed") notify(`Captions failed: ${j.error}`, "error");
  });

  const importFile = async (f: File) => {
    if (!assetId) return;
    if (f.size > 5_000_000) { notify("That file is too big for a subtitle file", "error"); return; }
    try {
      const t = await Engine.importCaptions(assetId, await f.text(), f.name.replace(/\.(srt|vtt|json)$/i, "")) as CaptionTrack & { spelling_fixed?: number };
      notify(`${t.count} lines imported${t.spelling_fixed ? `, ${t.spelling_fixed} spelling fix(es)` : ""} — word timing added`, "success"); reloadTracks(); setTrackId(t.id); setSetup(false);
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };

  const title = mode === "srt" ? "Video to SRT & JSON" : "Caption Studio";
  const Icon = mode === "srt" ? Subtitles : MessageSquareText;

  const importCard = (
    <div className="rounded-2xl border-2 border-dashed border-violet-400/40 bg-violet-500/5 p-6 text-center"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const paths = window.sx ? [...e.dataTransfer.files].map((f) => window.sx!.pathForFile(f)).filter(Boolean) : []; if (paths.length) importVideo(paths); else notify("Drag & drop works in the desktop app — paste the path instead.", "info"); }}>
      <Film size={34} className="mx-auto text-violet-300" />
      <div className="font-semibold mt-2">Import a video</div>
      <p className="text-sm text-muted mt-1">Choose a file from any drive or folder, or drop it here. The original is never changed.</p>
      <div className="flex justify-center gap-2 mt-4"><PrimaryButton disabled={isActive(importJob)} onClick={pickVideo}><FolderOpen size={15} /> Choose file…</PrimaryButton></div>
      <form className="flex gap-2 mt-3 max-w-xl mx-auto" onSubmit={(e) => { e.preventDefault(); importVideo([pathInput.trim().replace(/^"|"$/g, "")]); setPathInput(""); }}>
        <input value={pathInput} onChange={(e) => setPathInput(e.target.value)} placeholder="…or paste a path, e.g. D:\Videos\clip.mp4" className="flex-1 min-w-0 bg-chip border border-line rounded-full px-4 h-10 text-sm outline-none" />
        <GhostButton type="submit" disabled={!pathInput.trim()}>Import</GhostButton>
      </form>
      {importJob && isActive(importJob) && <div className="mt-3 text-left"><JobBar j={importJob} /></div>}
    </div>
  );

  if (assets && media.length === 0) {
    return <Panel title={<span className="flex items-center gap-2"><Icon size={18} className="text-violet-400" /> {title}</span>}>{importCard}</Panel>;
  }

  const open = !!(asset && track && track.asset_id === asset.id);
  /** Back to the start: pick or import another video (captions are saved as you go, nothing is lost). */
  const toStart = () => {
    if (open && asset && track) {
      const l = { assetId: asset.id, trackId: track.id, label: `${asset.name} · ${track.name}` };
      setLast(l); localStorage.setItem("sx-cap-last", JSON.stringify(l));
    }
    setSetup(false); setTrackId(null); setAssetId(null);
  };
  const goBackTo = () => { if (!last) return; setAssetId(last.assetId); setTrackId(last.trackId); setSetup(false); };
  const canReturn = !!last && !open && media.some((a) => a.id === last.assetId);
  const returnBar = canReturn && (
    <div className="flex flex-wrap items-center gap-3 mb-3 rounded-2xl border border-violet-400/40 bg-violet-500/10 px-4 py-3 text-sm">
      <span className="flex-1 min-w-0 truncate"><span className="text-muted">Where you were: </span><b>{last!.label}</b></span>
      <PrimaryButton onClick={goBackTo} title="Open the captions you were editing before you pressed Back">Go back to it <ArrowRight size={15} /></PrimaryButton>
    </div>
  );
  return (
    <div className={`flex flex-col gap-3 ${open && !setup ? "xl:h-full" : ""}`}>
      {open && !setup && (
        <div className="glass px-3 py-2 flex flex-wrap items-center gap-2 text-sm">
          <GhostButton onClick={toStart} title="Back to the start: open another video or captions (your captions are already saved)"><ArrowLeft size={15} /> Back</GhostButton>
          <Icon size={18} className="text-violet-400" /><span className="font-semibold mr-1">{title}</span>
          <select value={assetId ?? ""} onChange={(e) => { setAssetId(e.target.value || null); setTrackId(null); }} className="bg-chip border border-line rounded-full px-3 h-9 outline-none max-w-[260px]">
            {media.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}</option>)}
          </select>
          <select value={trackId ?? ""} onChange={(e) => setTrackId(e.target.value || null)} className="bg-chip border border-line rounded-full px-3 h-9 outline-none max-w-[300px]">
            {tracks?.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.count} lines</option>)}
          </select>
          <GhostButton onClick={() => setSetup(true)}><Sparkles size={15} /> New captions</GhostButton>
          <GhostButton onClick={pickVideo}><FolderOpen size={15} /> Import video</GhostButton>
          {job && isActive(job) && <div className="flex-1 min-w-[200px]"><JobBar j={job} /></div>}
        </div>
      )}
      {(!open || setup) && <Panel title={<span className="flex items-center gap-2"><Icon size={18} className="text-violet-400" /> {title}</span>}>
        {returnBar}
        {waiting && hasIncomingLayer() && (
          <div className="flex flex-wrap items-center gap-3 mb-3 rounded-2xl border border-violet-400/40 bg-violet-500/10 px-4 py-3 text-sm">
            <span className="flex-1 min-w-0"><b>“{waiting}”</b> is ready to go on a video: choose the video and open its captions (or press <b>Start empty</b>) — it is added as a layer.</span>
            <GhostButton onClick={() => { clearIncoming(); setWaiting(null); }}>Not now</GhostButton>
          </div>
        )}
        {(asset || setup) && (
          <div className="flex items-center gap-2 mb-3">
            {open && setup
              ? <GhostButton onClick={() => setSetup(false)} title="Close this and go back to the captions you were editing"><ArrowLeft size={15} /> Cancel</GhostButton>
              : <GhostButton onClick={toStart} title="Back to the start: import or choose another video"><ArrowLeft size={15} /> Back</GhostButton>}
          </div>
        )}
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="space-y-3 min-w-0">
            {!asset && importCard}
            <label className="block text-sm">
              <span className="text-muted">Video or audio</span>
              <select value={assetId ?? ""} onChange={(e) => { setAssetId(e.target.value || null); setTrackId(null); }}
                className="mt-1 w-full bg-chip border border-line rounded-xl px-3 h-10 outline-none">
                <option value="">— or choose one already imported —</option>
                {media.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}{a.status !== "ok" ? ` (${a.status})` : ""}</option>)}
              </select>
            </label>
            {asset && (
              <div className="space-y-1.5">
                <div className="text-sm text-muted">Caption tracks</div>
                {tracks?.length === 0 && <p className="text-xs text-faint">None yet — make one on the right.</p>}
                {tracks?.map((t) => (
                  <div key={t.id} className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm cursor-pointer border ${t.id === trackId ? "border-violet-400 bg-violet-500/10" : "border-line bg-chip"}`}
                    onClick={() => setTrackId(t.id)}>
                    <span className="flex-1 truncate">{t.name}</span>
                    <span className="text-xs text-faint">{t.count} lines · {t.source}</span>
                    <button title="Delete this caption track" onClick={(e) => { e.stopPropagation(); setConfirmDel(t); }} className="text-red-300 hover:text-red-200"><Trash2 size={14} /></button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {asset && (
            <div className="grid gap-3 md:grid-cols-2 min-w-0">
              {(

                <div className="rounded-2xl bg-chip border border-line p-4 space-y-3">
                  <div className="font-medium flex items-center gap-2"><Sparkles size={16} className="text-fuchsia-400" /> Make captions with AI</div>
                  {asr.length === 0 ? (
                    <div className="text-sm text-muted">No Whisper model installed. <button className="underline" onClick={() => go("ai-models")}>Install one in AI Model Manager</button>.</div>
                  ) : (<>
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <label><span className="text-muted text-xs">Language</span>
                        <select value={lang} onChange={(e) => { setLang(e.target.value as typeof lang); setModel(""); }} className="mt-1 w-full bg-black/30 rounded-lg px-2 h-9 outline-none">
                          <option value="bn">বাংলা</option><option value="en">English</option><option value="auto">Detect</option>
                        </select></label>
                      <label><span className="text-muted text-xs">Model</span>
                        <select value={model} onChange={(e) => setModel(e.target.value)} className="mt-1 w-full bg-black/30 rounded-lg px-2 h-9 outline-none">
                          {asrFor.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </select></label>
                    </div>
                    {lang === "en" && !asr.some((m) => m.id === "whisper-en-distil") && (
                      <div className="text-xs text-muted">For the best English captions install <b>English Whisper</b> in <button className="underline" onClick={() => go("ai-models")}>AI Model Manager</button>.</div>)}
                    <label className="flex items-center gap-2 text-sm"><span className="text-muted text-xs w-28">Max letters / line</span>
                      <input type="range" min={16} max={80} value={maxChars} onChange={(e) => setMaxChars(+e.target.value)} className="flex-1 accent-violet-500" /><span className="w-8 text-right">{maxChars}</span></label>
                    <label className="flex items-start gap-2 text-sm cursor-pointer">
                      <input type="checkbox" checked={fast} onChange={(e) => { setFast(e.target.checked); localStorage.setItem("sx-cap-fast", e.target.checked ? "1" : "0"); }} className="mt-0.5 accent-violet-500" />
                      <span>Fast mode <span className="text-xs text-faint">— about 25% quicker, a few more wrong words</span></span></label>
                    {model === "whisper-tiny" && lang !== "en" && <p className="text-xs text-amber-300">Tiny is too small for Bangla — use Large v3 for good Bangla captions.</p>}
                    <PrimaryButton disabled={isActive(job) || asset.status !== "ok"} onClick={async () => {
                      try { setJob(await Engine.autoCaptions(asset.id, lang, model || null, maxChars, fast)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
                    }}><Sparkles size={15} /> Generate captions</PrimaryButton>
                    {job && isActive(job) && <><JobBar j={job} /><button className="text-xs text-muted underline" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
                  </>)}
                </div>
              )}
              <div className="rounded-2xl bg-chip border border-line p-4 space-y-3">
                <div className="font-medium flex items-center gap-2"><FileUp size={16} className="text-violet-300" /> {mode === "srt" ? "Open a subtitle file" : "Use a subtitle file"}</div>
                <p className="text-sm text-muted">Import an .srt, .vtt or .json file (Bangla or English). It is read in a moment: every word gets its timing (for word animations) and Bangla spelling is fixed.</p>
                <input ref={file} type="file" accept=".srt,.vtt,.json,text/vtt,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ""; }} />
                <div className="flex flex-wrap gap-2">
                  <GhostButton onClick={() => file.current?.click()}><FileUp size={15} /> Import SRT / VTT / JSON</GhostButton>
                  <GhostButton onClick={async () => { const t = await Engine.blankCaptions(asset.id); reloadTracks(); setTrackId(t.id); }}>Start empty</GhostButton>
                </div>
              </div>
            </div>
          )}
        </div>
      </Panel>}

      {trackErr && <ErrorNote message={trackErr} />}
      {open && asset && track && (
        <div className="xl:flex-1 xl:min-h-0"><CaptionEditor key={track.id} track={track} asset={asset} onChanged={reloadTracks} quickExport={mode === "srt"} /></div>
      )}

      <Dialog open={!!confirmDel} onClose={() => setConfirmDel(null)} title="Delete caption track?">
        <p className="text-sm text-muted"><b className="text-fg">{confirmDel?.name}</b> ({confirmDel?.count} lines) will be deleted from SX Studio. Your video and any exported files are not touched.</p>
        <div className="flex justify-end gap-2 mt-5">
          <GhostButton onClick={() => setConfirmDel(null)}>Cancel</GhostButton>
          <PrimaryButton onClick={async () => { const t = confirmDel!; setConfirmDel(null); await Engine.removeCaptions(t.id); if (t.id === trackId) setTrackId(null); reloadTracks(); }}><Trash2 size={15} /> Delete</PrimaryButton>
        </div>
      </Dialog>
    </div>
  );
}
