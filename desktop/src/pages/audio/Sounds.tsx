import { Activity, ChevronDown, Download, ChevronRight, Clock, Folder, FolderPlus, Heart, Layers, Music2, Pencil, Play, Search, Sparkles, Square, Tag, Trash2, Wand2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Panel } from "../../components/ui";
import { isActive, useJob } from "../../hooks/useJob";
import { Audio, Engine, mediaUrl, Sfx, type Sound, type SoundLib } from "../../services/engine";
import { useApp } from "../../stores/app";
import { btn, errText, tcs, Wave } from "./shared";

const fmtSize = (b?: number) => (!b ? "" : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);
const SRC: Record<Sound["source"], string> = { sx: "SX-made", user: "yours", ai: "AI generated" };

/** Sound library (Sound Effects Studio + Audio Studio): categories, folders, tags, favourites, recent, search,
 *  waveform, real file details, duplicates, multi-select batch processing, send to the mix or the editor. */
export function Sounds({ onSendToMix, onEdit }: { onSendToMix: (assetId: string, beats?: number[] | null) => void; onEdit?: (s: Sound) => void }) {
  const { notify } = useApp();
  const [data, setData] = useState<SoundLib | null>(null);
  const [view, setView] = useState<string>("All");          // All | ★ | Recent | cat:X | folder:X | tag:X
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [importCat, setImportCat] = useState("Other");
  const [importFolder, setImportFolder] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [info, setInfo] = useState<string | null>(null);
  const [batch, setBatch] = useState({ format: "wav", sample_rate: "", lufs: "", rename: "{name}", artist: "", comment: "" });
  const [bjob, setBjob] = useJob((j) => {
    if (j.status === "done") { const r = j.result as { ok: number; failed: number; folder: string }; notify(`${r.ok} done, ${r.failed} failed → ${r.folder}`, r.failed ? "info" : "success"); }
    else if (j.status === "failed") notify(j.error ?? "Batch failed", "error");
  });
  const audio = useRef<HTMLAudioElement>(null);
  const load = () => Audio.sounds().then(setData).catch((e) => notify(errText(e), "error"));
  useEffect(() => { load(); }, []);
  if (!data) return null;

  const match = (s: Sound) => view === "All" || (view === "★" && s.favorite) || (view === "Recent" && !!s.last_used)
    || (view.startsWith("cat:") && s.category === view.slice(4)) || (view.startsWith("folder:") && s.folder === view.slice(7))
    || (view.startsWith("tag:") && s.tags.includes(view.slice(4)));
  const ql = q.toLowerCase();
  let shown = data.sounds.filter((s) => match(s) && (!ql || [s.name, s.category, s.folder, ...s.tags].some((x) => x.toLowerCase().includes(ql))));
  if (view === "Recent") shown = [...shown].sort((a, b) => (b.last_used ?? "").localeCompare(a.last_used ?? "")).slice(0, 50);
  const play = async (s: Sound) => {
    const a = audio.current!;
    if (playing === s.id) { a.pause(); setPlaying(null); return; }
    const id = await Audio.soundAsset(s.id).catch(() => null);
    const asset = id && await Engine.asset(id).catch(() => null);
    const u = asset && mediaUrl(asset.urls.original);
    if (!u) { notify("This file cannot be found any more", "error"); return; }
    a.src = u; a.play(); setPlaying(s.id);
    Audio.updateSound(s.id, { used: true }).catch(() => {});
  };
  const patch = async (s: Sound, p: Partial<Sound>) => { try { await Audio.updateSound(s.id, p); load(); } catch (e) { notify(errText(e), "error"); } };
  const doImport = async (paths: string[] | null | undefined) => {
    if (!paths?.length) return;
    setBusy("Adding your sounds…");
    try {
      const r = await Audio.importSounds(paths, importCat, importFolder.trim());
      notify(`${r.added.length} sound(s) added to ${importCat}`, "success");
      setInfo([r.duplicates.length ? `Already in the library (same sound): ${r.duplicates.map((d) => `${d.path.split(/[\\/]/).pop()} = ${d.same_as}`).join(", ")}` : "",
        r.not_audio.length ? `Not audio: ${r.not_audio.map((x) => x.split(/[\\/]/).pop()).join(", ")}` : ""].filter(Boolean).join(" · ") || null);
      load();
    } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); }
  };
  /** a copy of the sound in a folder you choose (same format; the original stays where it is) */
  const exportSound = async (s: Sound) => {
    if (!window.sx) { notify("Choosing a folder works in the desktop app", "info"); return; }
    const folder = await window.sx.pickFolder(); if (!folder) return;
    const f = (s.format ?? "").toLowerCase();
    try { setBjob(await Sfx.batch([s.id], { format: ["wav", "flac", "mp3", "aac", "m4a"].includes(f) ? f : "wav", folder } as never, "{name}", {})); }
    catch (e) { notify(errText(e), "error"); }
  };
  const toggle = (id: string) => setSel((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const side = (key: string, label: React.ReactNode, n?: number) => (
    <button key={key} onClick={() => setView(key)} className={`w-full text-left px-2 h-7 rounded-lg text-[13px] flex items-center gap-1.5 ${view === key ? "bg-violet-500/20 text-white" : "text-muted hover:bg-chip"}`}>
      <span className="flex-1 truncate">{label}</span>{n ? <span className="text-[11px] text-faint">{n}</span> : null}</button>
  );
  const count = (f: (s: Sound) => boolean) => data.sounds.filter(f).length;

  return (
    <div className="grid gap-4 lg:grid-cols-[230px_minmax(0,1fr)]">
      <Panel title="Library">
        <audio ref={audio} onEnded={() => setPlaying(null)} className="hidden" />
        {side("All", "All sounds", data.sounds.length)}
        {side("★", <span className="flex items-center gap-1"><Heart size={12} /> Favourites</span>, count((s) => s.favorite))}
        {side("Recent", <span className="flex items-center gap-1"><Clock size={12} /> Recently used</span>, count((s) => !!s.last_used))}
        <div className="text-[11px] uppercase text-faint mt-3 mb-1">Categories</div>
        {Object.entries(data.groups).map(([g, cats]) => {
          const n = count((s) => cats.includes(s.category));
          return (
            <div key={g}>
              <button onClick={() => setOpen(open === g ? null : g)} className="w-full text-left px-1 h-7 text-[13px] flex items-center gap-1 text-white/90">
                {open === g ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<span className="flex-1">{g}</span><span className="text-[11px] text-faint">{n || ""}</span></button>
              {open === g && <div className="pl-3">{cats.map((c) => side(`cat:${c}`, c, count((s) => s.category === c)))}</div>}
            </div>
          );
        })}
        {data.folders.length > 0 && <><div className="text-[11px] uppercase text-faint mt-3 mb-1">Folders</div>
          {data.folders.map((f) => side(`folder:${f}`, <span className="flex items-center gap-1"><Folder size={12} /> {f}</span>, count((s) => s.folder === f)))}</>}
        {data.tags.length > 0 && <><div className="text-[11px] uppercase text-faint mt-3 mb-1">Tags</div>
          <div className="flex flex-wrap gap-1">{data.tags.map((t) => <button key={t} onClick={() => setView(`tag:${t}`)} className={`px-1.5 rounded text-[11px] ${view === `tag:${t}` ? "bg-violet-500/30" : "bg-chip text-muted"}`}>#{t}</button>)}</div></>}
      </Panel>
      <Panel title={<span className="flex items-center gap-2"><Music2 size={16} className="text-violet-400" /> Sound library</span>}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative flex-1 min-w-48"><Search size={14} className="absolute left-2.5 top-2.5 text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, category, folder or tag…" className="w-full bg-chip border border-line rounded-lg pl-8 h-9 text-sm outline-none" /></div>
          <select value={importCat} onChange={(e) => setImportCat(e.target.value)} className="bg-chip border border-line rounded-lg h-8 px-1 text-xs" title="Category for imported sounds">{data.categories.map((c) => <option key={c}>{c}</option>)}</select>
          <input value={importFolder} onChange={(e) => setImportFolder(e.target.value)} placeholder="Folder (optional)" className="bg-chip border border-line rounded-lg h-8 px-2 text-xs w-32 outline-none" />
          <button className={btn} onClick={async () => { if (!window.sx) { notify("Choosing files works in the desktop app", "info"); return; } doImport(await window.sx.pickFiles()); }}><FolderPlus size={14} /> Import files</button>
          <button className={btn} onClick={async () => { if (!window.sx) { notify("Choosing files works in the desktop app", "info"); return; } const d = await window.sx.pickFolder(); if (d) doImport([d]); }}><FolderPlus size={14} /> Import folder</button>
          {data.sounds.filter((s) => s.source === "sx").length < 24 && <button className={btn} onClick={async () => { setBusy("Making the SX sound pack…"); try { await Audio.makeSxPack(); load(); } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); } }}><Sparkles size={14} /> Add SX sound pack</button>}
        </div>
        {busy && <p className="text-xs text-muted mb-2">{busy}</p>}
        {info && <p className="text-xs text-amber-300 mb-2">{info}</p>}
        {sel.size === 0 && isActive(bjob) && <p className="text-xs text-muted mb-2">{bjob!.message} {Math.round((bjob!.progress ?? 0) * 100)}%</p>}
        {sel.size > 0 && (
          <div className="mb-3 p-2 rounded-xl border border-violet-500/40 bg-violet-500/5 text-xs space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <b>{sel.size} selected</b>
              <button className={btn} onClick={() => setSel(new Set())}>Clear</button>
              <button className={btn} onClick={() => setSel(new Set(shown.map((s) => s.id)))}>Select all shown</button>
              <select className="bg-chip border border-line rounded h-8 px-1" onChange={async (e) => { const c = e.target.value; if (!c) return; for (const id of sel) await Audio.updateSound(id, { category: c }).catch(() => {}); load(); }} value="">
                <option value="">Move to category…</option>{data.categories.map((c) => <option key={c}>{c}</option>)}</select>
              <button className={btn} onClick={async () => { const t = prompt("Tag to add (one word)"); if (!t) return; for (const s of data.sounds.filter((x) => sel.has(x.id))) await Audio.updateSound(s.id, { tags: [...s.tags, t] }).catch(() => {}); load(); }}><Tag size={13} /> Add tag</button>
              <button className={btn} onClick={async () => { const f = prompt("Folder name (empty = none)"); if (f === null) return; for (const id of sel) await Audio.updateSound(id, { folder: f }).catch(() => {}); load(); }}><Folder size={13} /> Folder</button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <b className="text-muted">Batch processing →</b>
              <label>Format <select className="bg-chip border border-line rounded h-8 px-1" value={batch.format} onChange={(e) => setBatch({ ...batch, format: e.target.value })}>{["wav", "flac", "mp3", "aac", "m4a"].map((f) => <option key={f}>{f}</option>)}</select></label>
              <label>Sample rate <select className="bg-chip border border-line rounded h-8 px-1" value={batch.sample_rate} onChange={(e) => setBatch({ ...batch, sample_rate: e.target.value })}><option value="">Keep</option>{["44100", "48000", "96000"].map((f) => <option key={f}>{f}</option>)}</select></label>
              <label>Loudness <select className="bg-chip border border-line rounded h-8 px-1" value={batch.lufs} onChange={(e) => setBatch({ ...batch, lufs: e.target.value })}><option value="">Keep</option>{["-14", "-16", "-18", "-23"].map((f) => <option key={f} value={f}>{f} LUFS</option>)}</select></label>
              <label title="{name} = sound name, {n} = 001, 002…, {category}">Rename <input className="bg-chip border border-line rounded h-8 px-1 w-32" value={batch.rename} onChange={(e) => setBatch({ ...batch, rename: e.target.value })} /></label>
              <label>Artist tag <input className="bg-chip border border-line rounded h-8 px-1 w-24" value={batch.artist} onChange={(e) => setBatch({ ...batch, artist: e.target.value })} /></label>
              <label>Comment tag <input className="bg-chip border border-line rounded h-8 px-1 w-28" value={batch.comment} onChange={(e) => setBatch({ ...batch, comment: e.target.value })} /></label>
              <button className={`${btn} grad-accent text-white border-transparent`} disabled={isActive(bjob)} onClick={async () => {
                try {
                  setBjob(await Sfx.batch([...sel], { format: batch.format, sample_rate: batch.sample_rate ? +batch.sample_rate : null, lufs: batch.lufs ? +batch.lufs : null } as never,
                    batch.rename, { artist: batch.artist, comment: batch.comment }));
                } catch (e) { notify(errText(e), "error"); }
              }}><Wand2 size={13} /> Process {sel.size}</button>
              {isActive(bjob) && <><span className="text-muted">{bjob!.message} {Math.round((bjob!.progress ?? 0) * 100)}%</span><button className={btn} onClick={() => Engine.cancelJob(bjob!.id)}>Cancel</button></>}
            </div>
            <p className="text-faint">New files go to Exports ▸ Sound Effects ▸ Batch. The originals are never changed.</p>
          </div>
        )}
        <p className="text-[11px] text-faint mb-3">Only your own files, sounds SX Studio synthesises itself, and sounds you generate with AI — no copyrighted recordings are included. Your files are used where they are, never copied or changed.</p>
        {shown.length === 0 ? <p className="text-sm text-faint">No sounds here yet. Import your own sounds, generate one with AI, or add the SX sound pack.</p> : (
          <div className="space-y-1">
            {shown.map((s) => (
              <div key={s.id} className={`flex flex-wrap items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-chip text-sm ${s.missing ? "opacity-50" : ""} ${sel.has(s.id) ? "bg-violet-500/10" : ""}`}>
                <input type="checkbox" checked={sel.has(s.id)} onChange={() => toggle(s.id)} />
                <button className="text-violet-300" onClick={() => play(s)} disabled={s.missing}>{playing === s.id ? <Square size={14} /> : <Play size={14} />}</button>
                <button title="Favourite" onClick={() => patch(s, { favorite: !s.favorite })}><Heart size={14} className={s.favorite ? "fill-rose-400 text-rose-400" : "text-faint"} /></button>
                <div className="flex-1 min-w-40">
                  <div className="truncate" title={`${s.path}\n${s.licence}${s.source_info ? `\n${s.source_info}` : ""}`}>{s.name}{s.missing ? " (file missing)" : ""}</div>
                  <div className="text-[10px] text-faint truncate">{[s.format, s.sample_rate && `${s.sample_rate / 1000} kHz`, s.channels && (s.channels === 1 ? "mono" : "stereo"), fmtSize(s.size), s.folder && `📁 ${s.folder}`, ...s.tags.map((t) => `#${t}`)].filter(Boolean).join(" · ")}</div>
                </div>
                {s.peaks?.length ? <Wave peaks={s.peaks} height={24} className="w-28 hidden md:block" /> : null}
                <select value={s.category} onChange={(e) => patch(s, { category: e.target.value })} className="bg-chip border border-line rounded h-7 text-xs max-w-36">{data.categories.map((c) => <option key={c}>{c}</option>)}</select>
                <span className="text-xs text-faint w-12 text-right">{tcs(s.duration)}</span>
                <span className="text-[10px] px-1.5 rounded bg-chip text-muted" title={s.licence}>{SRC[s.source]}</span>
                {s.bpm ? <span className="text-xs text-emerald-300" title={`${s.beats?.length} beats found, confidence ${s.beat_confidence}`}>{s.bpm} BPM</span>
                  : s.duration > 3 && <button className={btn} title="Find tempo and beats" onClick={async () => { setBusy(`Finding the beat of ${s.name}…`); try { await Audio.soundBeats(s.id); load(); } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); } }}><Activity size={13} /> Beats</button>}
                <button className={btn} title="Tags (comma separated)" onClick={() => { const t = prompt("Tags, separated by commas", s.tags.join(", ")); if (t !== null) patch(s, { tags: t.split(",").map((x) => x.trim()).filter(Boolean) }); }}><Tag size={13} /></button>
                {onEdit && !s.missing && <button className={btn} onClick={async () => { Audio.updateSound(s.id, { used: true }).catch(() => {}); try { onEdit({ ...s, asset_id: await Audio.soundAsset(s.id) }); } catch (e) { notify(errText(e), "error"); } }} title="Trim, fade, pitch, speed, reverb, EQ… (makes a new file)"><Pencil size={13} /> Edit</button>}
                <button className={btn} disabled={s.missing || isActive(bjob)} onClick={() => exportSound(s)} title="Save a copy of this sound in a folder you choose"><Download size={13} /> Export</button>
                {!s.missing && <button className={btn} onClick={async () => { Audio.updateSound(s.id, { used: true }).catch(() => {}); try { onSendToMix(await Audio.soundAsset(s.id), s.beats); } catch (e) { notify(errText(e), "error"); } }} title={s.beats ? "Adds the sound and its beat markers to the open mix" : "Adds the sound to the open mix"}><Layers size={13} /> Mix</button>}
                {s.source !== "sx" && <button title="Remove from library (your file is kept)" className="text-faint hover:text-rose-400" onClick={async () => { try { await Audio.deleteSound(s.id); load(); } catch (e) { notify(errText(e), "error"); } }}><Trash2 size={13} /></button>}
              </div>
            ))}
          </div>
        )}
        <p className="text-[11px] text-faint mt-3">Ducking: put music on a track marked “Duck under voice” in Multitrack — it gets quieter while the voice speaks.</p>
      </Panel>
    </div>
  );
}
