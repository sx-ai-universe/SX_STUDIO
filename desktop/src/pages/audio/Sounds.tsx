import { Activity, FolderPlus, Heart, Layers, Music2, Play, Search, Sparkles, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Panel } from "../../components/ui";
import { Audio, Engine, mediaUrl, type Sound } from "../../services/engine";
import { useApp } from "../../stores/app";
import { btn, errText, tcs } from "./shared";

/** Music & sound design library: your own sounds + SX-made effects; preview, search, favourites, beats, send to the mix. */
export function Sounds({ onSendToMix }: { onSendToMix: (assetId: string, beats?: number[] | null) => void }) {
  const { notify } = useApp();
  const [data, setData] = useState<{ categories: string[]; sounds: Sound[] } | null>(null);
  const [cat, setCat] = useState<string>("All");
  const [q, setQ] = useState("");
  const [fav, setFav] = useState(false);
  const [importCat, setImportCat] = useState("Background Music");
  const [playing, setPlaying] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const load = () => Audio.sounds().then(setData).catch((e) => notify(errText(e), "error"));
  useEffect(() => { load(); }, []);
  if (!data) return null;

  const shown = data.sounds.filter((s) => (cat === "All" || s.category === cat) && (!fav || s.favorite) && s.name.toLowerCase().includes(q.toLowerCase()));
  const play = async (s: Sound) => {
    const a = audio.current!;
    if (playing === s.id) { a.pause(); setPlaying(null); return; }
    if (!s.asset_id) return;
    const asset = await Engine.asset(s.asset_id).catch(() => null);
    const u = asset && mediaUrl(asset.urls.original);
    if (!u) { notify("This file cannot be found any more", "error"); return; }
    a.src = u; a.play(); setPlaying(s.id);
  };
  const patch = async (s: Sound, p: Partial<Sound>) => { try { await Audio.updateSound(s.id, p); load(); } catch (e) { notify(errText(e), "error"); } };

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)]">
      <Panel title="Categories">
        <audio ref={audio} onEnded={() => setPlaying(null)} className="hidden" />
        {["All", ...data.categories].map((c) => {
          const n = c === "All" ? data.sounds.length : data.sounds.filter((s) => s.category === c).length;
          return <button key={c} onClick={() => setCat(c)} className={`w-full text-left px-2 h-8 rounded-lg text-sm flex items-center ${cat === c ? "bg-violet-500/20 text-white" : "text-muted hover:bg-chip"}`}>
            <span className="flex-1">{c}</span><span className="text-[11px] text-faint">{n || ""}</span></button>;
        })}
      </Panel>
      <Panel title={<span className="flex items-center gap-2"><Music2 size={16} className="text-violet-400" /> Music & sound design library</span>}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative flex-1 min-w-48"><Search size={14} className="absolute left-2.5 top-2.5 text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search sounds…" className="w-full bg-chip border border-line rounded-lg pl-8 h-9 text-sm outline-none" /></div>
          <button className={`${btn} ${fav ? "border-rose-400" : ""}`} onClick={() => setFav(!fav)}><Heart size={14} className={fav ? "fill-rose-400 text-rose-400" : ""} /> Favourites</button>
          <select value={importCat} onChange={(e) => setImportCat(e.target.value)} className="bg-chip border border-line rounded-lg h-8 px-1 text-xs">{data.categories.map((c) => <option key={c}>{c}</option>)}</select>
          <button className={btn} onClick={async () => {
            if (!window.sx) { notify("Choosing files works in the desktop app", "info"); return; }
            const f = await window.sx.pickFiles(); if (!f?.length) return;
            setBusy("Adding your sounds…");
            try { const r = await Audio.importSounds(f, importCat); notify(`${r.length} sound(s) added to ${importCat}`, "success"); load(); } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); }
          }}><FolderPlus size={14} /> Import your sounds</button>
          {!data.sounds.some((s) => s.source === "sx") && <button className={btn} onClick={async () => { setBusy("Making the SX sound pack…"); try { await Audio.makeSxPack(); load(); } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); } }}><Sparkles size={14} /> Add SX sound pack</button>}
        </div>
        {busy && <p className="text-xs text-muted mb-2">{busy}</p>}
        <p className="text-[11px] text-faint mb-3">Only your own files and sounds SX Studio synthesises itself (whoosh, impacts, risers, UI, room tone, rain) — no copyrighted recordings are included. Your files are used where they are, never copied or changed.</p>
        {shown.length === 0 ? <p className="text-sm text-faint">No sounds here yet. Import your own music / effects, or add the SX sound pack.</p> : (
          <div className="space-y-1">
            {shown.map((s) => (
              <div key={s.id} className={`flex flex-wrap items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-chip text-sm ${s.missing ? "opacity-50" : ""}`}>
                <button className="text-violet-300" onClick={() => play(s)} disabled={s.missing}>{playing === s.id ? <Square size={14} /> : <Play size={14} />}</button>
                <button title="Favourite" onClick={() => patch(s, { favorite: !s.favorite })}><Heart size={14} className={s.favorite ? "fill-rose-400 text-rose-400" : "text-faint"} /></button>
                <span className="flex-1 min-w-40 truncate" title={`${s.path}\n${s.licence}`}>{s.name}{s.missing ? " (file missing)" : ""}</span>
                <select value={s.category} onChange={(e) => patch(s, { category: e.target.value })} className="bg-chip border border-line rounded h-7 text-xs">{data.categories.map((c) => <option key={c}>{c}</option>)}</select>
                <span className="text-xs text-faint w-12 text-right">{tcs(s.duration)}</span>
                <span className="text-[10px] px-1.5 rounded bg-chip text-muted">{s.source === "sx" ? "SX-made" : "yours"}</span>
                {s.bpm ? <span className="text-xs text-emerald-300" title={`${s.beats?.length} beats found, confidence ${s.beat_confidence}`}>{s.bpm} BPM</span>
                  : s.duration > 3 && <button className={btn} title="Find tempo and beats" onClick={async () => { setBusy(`Finding the beat of ${s.name}…`); try { await Audio.soundBeats(s.id); load(); } catch (e) { notify(errText(e), "error"); } finally { setBusy(null); } }}><Activity size={13} /> Beats</button>}
                {s.asset_id && <button className={btn} onClick={() => onSendToMix(s.asset_id!, s.beats)} title={s.beats ? "Adds the sound and its beat markers to the open mix" : "Adds the sound to the open mix"}><Layers size={13} /> Mix</button>}
                <button title="Remove from library (your file is kept)" className="text-faint hover:text-rose-400" onClick={async () => { await Audio.deleteSound(s.id); load(); }}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
        )}
        <p className="text-[11px] text-faint mt-3">Ducking: put music on a track marked “Duck under voice” in Multitrack — it gets quieter while the voice speaks.</p>
      </Panel>
    </div>
  );
}
