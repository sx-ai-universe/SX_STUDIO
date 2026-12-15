import { FileUp, MessageSquareText, Sparkles, Subtitles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Dialog, EmptyState, ErrorNote, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { isActive, useJob } from "../hooks/useJob";
import { Engine, type CaptionTrack } from "../services/engine";
import { useApp } from "../stores/app";
import { JobBar } from "./AIModels";
import { fmtDur } from "./Assets";
import { CaptionEditor } from "./captions/CaptionEditor";

const remember = (k: string, v: string | null) => { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); };

/** Caption Studio (mode "captions": start from Whisper) and SRT Editor (mode "srt": start from a subtitle file). */
export function CaptionStudio({ mode = "captions" }: { mode?: "captions" | "srt" }) {
  const { notify, go } = useApp();
  const [assetId, setAssetId] = useState<string | null>(() => localStorage.getItem("sx-cap-asset"));
  const [trackId, setTrackId] = useState<string | null>(() => localStorage.getItem("sx-cap-track"));
  const [lang, setLang] = useState<"auto" | "bn" | "en">("bn");
  const [model, setModel] = useState("");
  const [maxChars, setMaxChars] = useState(42);
  const [confirmDel, setConfirmDel] = useState<CaptionTrack | null>(null);
  const [setup, setSetup] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const { data: assets } = useEngineData(() => Engine.assets(), []);
  const media = (assets ?? []).filter((a) => a.kind !== "image");
  const asset = media.find((a) => a.id === assetId) ?? null;
  const { data: tracks, reload: reloadTracks } = useEngineData(() => (assetId ? Engine.captionTracks(assetId) : Promise.resolve([])), [assetId]);
  const { data: track, error: trackErr } = useEngineData(() => (trackId ? Engine.captionTrack(trackId) : Promise.resolve(null)), [trackId]);
  const { data: models } = useEngineData(Engine.models, []);
  const asr = (models?.models ?? []).filter((m) => m.kind === "asr" && m.installed);

  useEffect(() => { remember("sx-cap-asset", assetId); }, [assetId]);
  useEffect(() => { remember("sx-cap-track", trackId); }, [trackId]);
  useEffect(() => { if (tracks && trackId && !tracks.some((t) => t.id === trackId)) setTrackId(null); }, [tracks, trackId]);
  useEffect(() => { if (!model && asr.length) setModel(asr.find((m) => m.id === "whisper-large-v3")?.id ?? asr.find((m) => m.id === "whisper-large-v3-turbo")?.id ?? asr[0].id); }, [asr, model]);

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
      const t = await Engine.importCaptions(assetId, await f.text(), f.name.replace(/\.(srt|vtt)$/i, ""));
      notify(`${t.count} lines imported`, "success"); reloadTracks(); setTrackId(t.id);
    } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
  };

  const title = mode === "srt" ? "SRT Editor" : "Caption Studio";
  const Icon = mode === "srt" ? Subtitles : MessageSquareText;

  if (assets && media.length === 0) {
    return <Panel title={title}><EmptyState icon={<Icon size={28} />} title="Import a video first"
      text="Captions are made for a video or audio file from your Assets library."
      action={<PrimaryButton onClick={() => go("assets")}>Open Assets</PrimaryButton>} /></Panel>;
  }

  const open = !!(asset && track && track.asset_id === asset.id);
  return (
    <div className="space-y-3">
      {open && !setup && (
        <div className="glass px-3 py-2 flex flex-wrap items-center gap-2 text-sm">
          <Icon size={18} className="text-violet-400" /><span className="font-semibold mr-1">{title}</span>
          <select value={assetId ?? ""} onChange={(e) => { setAssetId(e.target.value || null); setTrackId(null); }} className="bg-chip border border-line rounded-full px-3 h-9 outline-none max-w-[260px]">
            {media.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtDur(a.duration)}</option>)}
          </select>
          <select value={trackId ?? ""} onChange={(e) => setTrackId(e.target.value || null)} className="bg-chip border border-line rounded-full px-3 h-9 outline-none max-w-[300px]">
            {tracks?.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.count} lines</option>)}
          </select>
          <GhostButton onClick={() => setSetup(true)}><Sparkles size={15} /> New captions</GhostButton>
          {job && isActive(job) && <div className="flex-1 min-w-[200px]"><JobBar j={job} /></div>}
        </div>
      )}
      {(!open || setup) && <Panel title={<span className="flex items-center gap-2"><Icon size={18} className="text-violet-400" /> {title}</span>}>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="space-y-3 min-w-0">
            <label className="block text-sm">
              <span className="text-muted">Video or audio</span>
              <select value={assetId ?? ""} onChange={(e) => { setAssetId(e.target.value || null); setTrackId(null); }}
                className="mt-1 w-full bg-chip border border-line rounded-xl px-3 h-10 outline-none">
                <option value="">— choose from Assets —</option>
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
            <div className={`grid gap-3 ${mode === "srt" ? "" : "md:grid-cols-2"} min-w-0`}>
              {mode === "captions" && (
                <div className="rounded-2xl bg-chip border border-line p-4 space-y-3">
                  <div className="font-medium flex items-center gap-2"><Sparkles size={16} className="text-fuchsia-400" /> Make captions with AI</div>
                  {asr.length === 0 ? (
                    <div className="text-sm text-muted">No Whisper model installed. <button className="underline" onClick={() => go("ai-models")}>Install one in AI Model Manager</button>.</div>
                  ) : (<>
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <label><span className="text-muted text-xs">Language</span>
                        <select value={lang} onChange={(e) => setLang(e.target.value as typeof lang)} className="mt-1 w-full bg-black/30 rounded-lg px-2 h-9 outline-none">
                          <option value="bn">বাংলা</option><option value="en">English</option><option value="auto">Detect</option>
                        </select></label>
                      <label><span className="text-muted text-xs">Model</span>
                        <select value={model} onChange={(e) => setModel(e.target.value)} className="mt-1 w-full bg-black/30 rounded-lg px-2 h-9 outline-none">
                          {asr.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </select></label>
                    </div>
                    <label className="flex items-center gap-2 text-sm"><span className="text-muted text-xs w-28">Max letters / line</span>
                      <input type="range" min={16} max={80} value={maxChars} onChange={(e) => setMaxChars(+e.target.value)} className="flex-1 accent-violet-500" /><span className="w-8 text-right">{maxChars}</span></label>
                    {model === "whisper-tiny" && lang !== "en" && <p className="text-xs text-amber-300">Tiny is too small for Bangla — use Large v3 for good Bangla captions.</p>}
                    <PrimaryButton disabled={isActive(job) || asset.status !== "ok"} onClick={async () => {
                      try { setJob(await Engine.autoCaptions(asset.id, lang, model || null, maxChars)); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
                    }}><Sparkles size={15} /> Generate captions</PrimaryButton>
                    {job && isActive(job) && <><JobBar j={job} /><button className="text-xs text-muted underline" onClick={() => Engine.cancelJob(job.id)}>Cancel</button></>}
                  </>)}
                </div>
              )}
              <div className="rounded-2xl bg-chip border border-line p-4 space-y-3">
                <div className="font-medium flex items-center gap-2"><FileUp size={16} className="text-violet-300" /> {mode === "srt" ? "Open a subtitle file" : "Use a subtitle file"}</div>
                <p className="text-sm text-muted">Import an .srt or .vtt file (Bangla or English) to edit, retime, restyle or burn into this video.</p>
                <input ref={file} type="file" accept=".srt,.vtt,text/vtt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ""; }} />
                <div className="flex flex-wrap gap-2">
                  <GhostButton onClick={() => file.current?.click()}><FileUp size={15} /> Import SRT / VTT</GhostButton>
                  <GhostButton onClick={async () => { const t = await Engine.blankCaptions(asset.id); reloadTracks(); setTrackId(t.id); }}>Start empty</GhostButton>
                </div>
              </div>
            </div>
          )}
        </div>
        {open && <div className="mt-3 text-right"><button className="text-xs text-muted underline" onClick={() => setSetup(false)}>Back to the editor</button></div>}
      </Panel>}

      {trackErr && <ErrorNote message={trackErr} />}
      {open && asset && track && (
        <CaptionEditor key={track.id} track={track} asset={asset} onChanged={reloadTracks} />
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
