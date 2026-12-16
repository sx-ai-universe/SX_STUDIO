import { AlertTriangle, ArchiveRestore, CheckCircle2, CloudUpload, Download, ExternalLink, FilePlus2, FolderOpen, RefreshCw, Search, Star, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, ErrorNote, GhostButton, Panel, PrimaryButton } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { useRenderedText } from "../hooks/useRenderedText";
import { FontSampleImage } from "../components/FontSampleImage";
import { Engine, loadFontFace, tooBigForWindow, type FontInfo } from "../services/engine";
import { useApp } from "../stores/app";

const CATS = ["all", "favorites", "bengali", "english", "display", "user"] as const;

export function FontManager() {
  const { favoriteFonts, toggleFavoriteFont, notify, theme } = useApp();
  const { data, error, reload } = useEngineData(Engine.fonts);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<(typeof CATS)[number]>("all");
  const [sample, setSample] = useState("আমার সোনার বাংলা — ক্ষ জ্ঞ কর্ম প্রীতি");
  const [selected, setSelected] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const list = useMemo(() => (data?.fonts ?? []).filter((f) => {
    if (cat === "favorites" && !favoriteFonts.includes(f.id)) return false;
    if (cat === "user" && f.source !== "user") return false;
    if (!["all", "favorites", "user"].includes(cat) && f.category !== cat) return false;
    return !q || `${f.family} ${f.style} ${f.file}`.toLowerCase().includes(q.toLowerCase());
  }), [data, cat, q, favoriteFonts]);

  const current = list.find((f) => f.id === selected) ?? list[0];

  const refresh = async () => {
    setRefreshing(true);
    try { await Engine.refreshFonts(); await reload(); notify("Font list refreshed", "success"); }
    catch (e) { notify(`Font refresh failed: ${e instanceof Error ? e.message : e}`, "error"); }
    finally { setRefreshing(false); }
  };

  const userFolder = data?.folders.find((f) => f.source === "user")?.path;

  return (
    <div className="space-y-5">
    <MyFonts fonts={data?.fonts ?? []} onRefresh={refresh} refreshing={refreshing} onChanged={reload} />
    <FontStore onChanged={reload} />
    <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Panel title="Font Manager" action={
        <div className="flex gap-2">
          {window.sx && <GhostButton onClick={() => window.sx!.openUserFontsFolder()} title={userFolder}><FolderOpen size={16} /> <span className="whitespace-nowrap">Add fonts</span></GhostButton>}
          <GhostButton onClick={refresh} disabled={refreshing}><RefreshCw size={16} className={refreshing ? "animate-spin" : ""} /> Refresh</GhostButton>
        </div>}>
        <p className="text-sm text-muted mb-3">
          Fonts are loaded from SX Studio's own folders — no Windows installation needed.
          {userFolder && <> To add your own, copy .ttf / .otf files into <code className="text-xs bg-chip px-1 rounded">{userFolder}</code> and press Refresh.</>}
        </p>
        <div className="flex items-center gap-2 rounded-xl bg-chip border border-line px-3 h-10 mb-3">
          <Search size={16} className="text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search fonts…" className="flex-1 bg-transparent outline-none text-sm" />
        </div>
        <div className="flex flex-wrap gap-1.5 mb-3">
          {CATS.map((c) => (
            <button key={c} onClick={() => setCat(c)}
              className={`px-3 py-1 rounded-full text-sm capitalize ${cat === c ? "grad-accent text-white" : "bg-chip text-muted hover:text-fg"}`}>{c}</button>
          ))}
        </div>
        {error && <ErrorNote message={error} />}
        {!error && data && list.length === 0 && <EmptyState icon={<Search size={28} />} title="No fonts" text="No fonts match this filter." />}
        <ul className="space-y-1.5 max-h-[60vh] overflow-y-auto scroll-thin pr-1">
          {list.map((f) => (
            <li key={f.id}>
              <button onClick={() => setSelected(f.id)}
                className={`w-full text-left rounded-xl px-3 py-2.5 border flex items-center gap-3 ${current?.id === f.id ? "border-violet-400 bg-violet-500/10" : "border-transparent bg-chip hover:brightness-125"}`}>
                <span role="button" tabIndex={0} title={favoriteFonts.includes(f.id) ? "Remove favourite" : "Add favourite"}
                  onClick={(e) => { e.stopPropagation(); toggleFavoriteFont(f.id); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); toggleFavoriteFont(f.id); } }}>
                  <Star size={16} className={favoriteFonts.includes(f.id) ? "fill-amber-400 text-amber-400" : "text-faint"} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">{f.family} <span className="text-muted font-normal">{f.style}</span></div>
                  <div className="text-xs text-faint truncate">{f.file} · {f.category} · {f.size_kb} KB{f.is_variable ? " · variable" : ""}</div>
                </div>
                <FontBadge f={f} />
              </button>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={current ? `${current.family} ${current.style}` : "Preview"}>
        {current ? <FontDetail f={current} sample={sample} setSample={setSample} dark={theme === "dark"} /> :
          <p className="text-sm text-muted">Select a font.</p>}
      </Panel>
    </div>
    </div>
  );
}

/** Free fonts to download (open licence), your own font files, and where to get paid foundry fonts. */
function FontStore({ onChanged }: { onChanged: () => void }) {
  const { notify } = useApp();
  const { data, reload } = useEngineData(Engine.fontCatalog, []);
  const [busy, setBusy] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const act = async (id: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(id);
    try { await fn(); reload(); onChanged(); notify(ok, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); }
    finally { setBusy(null); }
  };
  const addFiles = async (files: File[]) => {
    for (const f of files) {
      setBusy("upload");
      try {
        const r = await Engine.uploadFont(f);
        notify(r.bangla ? `“${r.family}” added — it is in Caption Studio's fonts now` : `“${r.family}” added (it has no Bangla letters, so it shows under English fonts)`, r.bangla ? "success" : "info");
      } catch (e) { notify(`${f.name}: ${e instanceof Error ? e.message : e}`, "error"); }
    }
    setBusy(null); onChanged();
  };
  const groups: ["stylish" | "normal", string][] = [["stylish", "Stylish Bangla fonts"], ["normal", "Clean everyday fonts"]];
  return (
    <Panel title="Get fonts" action={
      <PrimaryButton disabled={busy === "upload"} onClick={() => file.current?.click()}><FilePlus2 size={15} /> Add font file or .zip…</PrimaryButton>}>
      <input ref={file} type="file" multiple accept=".ttf,.otf,.ttc,.zip" className="hidden" onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ""; if (fs.length) addFiles(fs); }} />
      <p className="text-sm text-muted mb-4">Download free fonts with one click, or add font files you own — a single .ttf/.otf or a whole .zip (for example your font backup). Every font you add appears in Caption Studio's fonts and styles right away.</p>
      {groups.map(([k, title]) => (
        <div key={k} className="mb-4">
          <div className="text-[11px] uppercase tracking-wider text-faint mb-2">{title}</div>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 min-[2400px]:grid-cols-6">
            {(data?.fonts ?? []).filter((f) => f.kind === k).map((f) => (
              <div key={f.id} className="rounded-2xl bg-chip p-3 flex flex-col gap-2">
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0"><div className="font-medium truncate">{f.family}</div><div className="text-xs text-muted">{f.note}</div></div>
                  {f.installed && <CheckCircle2 size={16} className="text-ok shrink-0" />}
                </div>
                <div className="text-[11px] text-faint">{f.files} file{f.files > 1 ? "s" : ""} · {f.size_kb >= 1000 ? `${(f.size_kb / 1024).toFixed(1)} MB` : `${f.size_kb} KB`} · free ({f.license_name})</div>
                {f.installed ? (
                  <GhostButton disabled={busy === f.id} onClick={() => act(f.id, () => Engine.removeCatalogFont(f.id), `${f.family} removed`)}><Trash2 size={14} /> Remove</GhostButton>
                ) : (
                  <PrimaryButton disabled={busy === f.id} onClick={() => act(f.id, () => Engine.installFont(f.id), `${f.family} downloaded — ready in Caption Studio`)}>
                    <Download size={14} /> {busy === f.id ? "Downloading…" : "Download"}</PrimaryButton>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="text-[11px] uppercase tracking-wider text-faint mb-2">Paid foundry fonts</div>
      <div className="grid gap-2 sm:grid-cols-2">
        {(data?.foundries ?? []).map((f) => (
          <a key={f.name} href={f.url} target="_blank" rel="noreferrer" className="rounded-2xl bg-chip p-3 flex gap-3 items-start hover:brightness-125">
            <ExternalLink size={16} className="text-violet-300 mt-0.5 shrink-0" />
            <span><b className="text-sm font-medium block">{f.name}</b><span className="text-xs text-muted">{f.note}</span></span>
          </a>
        ))}
      </div>
    </Panel>
  );
}

function FontBadge({ f }: { f: FontInfo }) {
  if (!f.valid || f.problems.length) return <span className="flex items-center gap-1 text-xs text-amber-400"><AlertTriangle size={14} /> Check</span>;
  if (f.duplicate_of) return <span className="text-xs text-faint">Duplicate</span>;
  if (f.supports_bengali) return <span className="flex items-center gap-1 text-xs text-ok"><CheckCircle2 size={14} /> বাংলা</span>;
  return <span className="text-xs text-faint">Latin</span>;
}

function FontDetail({ f, sample, setSample, dark }: { f: FontInfo; sample: string; setSample: (s: string) => void; dark: boolean }) {
  const [size, setSize] = useState(48);
  const wAxis = f.axes.wght;
  const [weight, setWeight] = useState<number | null>(null);
  const { url, stats, error, busy } = useRenderedText(sample, f.id, {
    size, weight: wAxis ? (weight ?? wAxis[1]) : null, color: dark ? "#FFFFFF" : "#17153A", align: "left", max_width: 900,
  });

  const row = (k: string, v: React.ReactNode) => <div className="flex justify-between gap-3 py-1.5 border-b border-line text-sm"><span className="text-muted">{k}</span><span className="text-right">{v}</span></div>;

  return (
    <div>
      <textarea value={sample} onChange={(e) => setSample(e.target.value)} rows={2} maxLength={500}
        className="w-full rounded-xl bg-chip border border-line px-3 py-2 outline-none text-[15px]" />
      <div className="flex items-center gap-4 mt-2 text-sm">
        <label className="flex items-center gap-2">Size <input type="range" min={16} max={120} value={size} onChange={(e) => setSize(+e.target.value)} className="accent-violet-500" /> {size}px</label>
        {wAxis && <label className="flex items-center gap-2">Weight <input type="range" min={wAxis[0]} max={wAxis[2]} step={50} value={weight ?? wAxis[1]} onChange={(e) => setWeight(+e.target.value)} className="accent-violet-500" /> {weight ?? wAxis[1]}</label>}
      </div>
      <div className="mt-3 rounded-xl border border-line bg-black/20 min-h-[120px] p-3 overflow-auto relative">
        {error ? <ErrorNote message={error} /> : url ? <img src={url} alt={sample} className="max-w-full h-auto" /> : <span className="text-sm text-muted">Rendering…</span>}
        {busy && <span className="absolute top-2 right-3 text-xs text-faint">rendering…</span>}
      </div>
      <p className="text-xs text-faint mt-1">Drawn by SX Engine (HarfBuzz + FreeType) — the same renderer used for captions and export.
        {stats && <> {stats.notdef === 0 ? "No missing glyphs." : `${stats.notdef} missing glyph(s)!`}{stats.fonts_used.length > 1 ? ` Fallback used: ${stats.fonts_used.join(", ")}.` : ""}</>}</p>

      <div className="mt-4">
        {row("File", f.file)}
        {row("Source", f.source === "bundled" ? "Bundled with SX Studio" : "Your fonts folder")}
        {row("Weight", f.is_variable && wAxis ? `${wAxis[0]}–${wAxis[2]} (variable)` : f.weight)}
        {row("Glyphs", f.glyph_count)}
        {row("Bangla characters", `${Math.round(f.bengali_coverage * 100)}%${f.bengali_missing.length ? ` · missing ${f.bengali_missing.slice(0, 12).join(" ")}` : ""}`)}
        {row("Bangla shaping rules", f.bengali_shaping ? "Yes" : "No")}
        {row("Latin (English) letters", `${Math.round(f.latin_coverage * 100)}%`)}
        {f.duplicate_of && row("Duplicate of", f.duplicate_of)}
      </div>
      {f.problems.map((p) => <div key={p} className="mt-2"><ErrorNote message={p} /></div>)}
    </div>
  );
}

/** The fonts the user added (bought or downloaded), each shown in its own lettering. */
function MyFonts({ fonts, onRefresh, refreshing, onChanged }: { fonts: FontInfo[]; onRefresh: () => void; refreshing: boolean; onChanged: () => void }) {
  const { notify } = useApp();
  const { data: backup, reload: reloadBackup } = useEngineData(Engine.fontBackup, []);
  const [busy, setBusy] = useState<"restore" | "backup" | null>(null);
  const restore = async () => {
    setBusy("restore");
    try { const r = await Engine.restoreFonts(); onChanged(); reloadBackup(); notify(`${r.added.length} font(s) restored — they are in Caption Studio now`, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } finally { setBusy(null); }
  };
  const makeBackup = async () => {
    setBusy("backup");
    try { const r = await Engine.backupFonts(); reloadBackup(); notify(`${r.fonts} font(s) backed up${r.onedrive ? " to OneDrive" : ""}: ${r.path}`, "success"); }
    catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } finally { setBusy(null); }
  };
  const mine = fonts.filter((f) => f.source === "user" && f.valid && !f.duplicate_of)
    .sort((a, b) => Number(b.supports_bengali) - Number(a.supports_bengali) || a.family.localeCompare(b.family));
  const ok = mine.filter((f) => f.supports_bengali).length;
  return (
    <Panel title={`Your fonts (${mine.length})`} action={<GhostButton onClick={onRefresh} disabled={refreshing}><RefreshCw size={15} className={refreshing ? "animate-spin" : ""} /> Refresh</GhostButton>}>
      <div className={`rounded-2xl px-4 py-3 mb-3 flex flex-wrap items-center gap-3 ${backup?.found && backup.missing > 0 ? "bg-violet-500/15 ring-1 ring-violet-400/50" : "bg-chip"}`}>
        <ArchiveRestore size={20} className="text-violet-300 shrink-0" />
        <div className="flex-1 min-w-[240px] text-sm">
          {backup?.found ? (backup.missing > 0
            ? <><b className="font-medium">Font backup found — {backup.missing} font(s) not installed yet.</b><div className="text-xs text-muted break-all">{backup.path}</div></>
            : <><b className="font-medium">All {backup.fonts} fonts from your backup are installed.</b><div className="text-xs text-muted break-all">{backup.path}</div></>)
            : <><b className="font-medium">No font backup yet.</b><div className="text-xs text-muted">Back up your fonts to OneDrive so a new computer gets them back with one click.</div></>}
        </div>
        {backup?.found && <PrimaryButton disabled={busy !== null || backup.missing === 0} onClick={restore}><ArchiveRestore size={15} /> {busy === "restore" ? "Restoring…" : "Restore my fonts"}</PrimaryButton>}
        <GhostButton disabled={busy !== null || mine.length === 0} onClick={makeBackup}><CloudUpload size={15} /> {busy === "backup" ? "Backing up…" : backup?.found ? "Update backup" : "Back up my fonts"}</GhostButton>
      </div>
      <p className="text-sm text-muted mb-3">{ok} of them write Unicode Bangla and are in Caption Studio's fonts. Older ANSI fonts (for Bijoy typing) can't show Unicode text, so they are listed but not used for captions.</p>
      {mine.length === 0 ? <p className="text-sm text-faint">No fonts of your own yet — add some below.</p> : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 min-[2400px]:grid-cols-6">
          {mine.map((f) => <MyFontCard key={f.id} f={f} />)}
        </div>
      )}
    </Panel>
  );
}
function MyFontCard({ f }: { f: FontInfo }) {
  const [fam, setFam] = useState<string | null>(null);
  useEffect(() => { let on = true; loadFontFace(f).then((x) => on && setFam(x)).catch(() => {}); return () => { on = false; }; }, [f.id]);
  return (
    <div className={`rounded-2xl p-3 flex flex-col gap-2 ${f.supports_bengali ? "bg-gradient-to-br from-zinc-800/80 to-black/70" : "bg-chip opacity-70"}`}>
      <div className="h-12 flex items-center overflow-hidden text-[26px] leading-tight whitespace-nowrap" lang="bn" style={{ fontFamily: fam ? `"${fam}"` : undefined }}>
        {tooBigForWindow(f) ? <FontSampleImage fontId={f.id} text={f.supports_bengali ? "আমার সোনার বাংলা" : f.family} px={26} /> : f.supports_bengali ? "আমার সোনার বাংলা" : f.family}
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className="truncate flex-1">{f.family} <span className="text-faint">{f.style}</span></span>
        {f.supports_bengali ? <span className="text-ok flex items-center gap-1 shrink-0"><CheckCircle2 size={13} /> Captions</span> : <span className="text-faint shrink-0">ANSI</span>}
      </div>
    </div>
  );
}
