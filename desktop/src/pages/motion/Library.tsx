import { Clock, Copy, FileJson, FolderOpen, PenLine, Plus, Search, Star, Trash2, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { GhostButton, PrimaryButton } from "../../components/ui";
import { useEngineData } from "../../hooks/useEngineData";
import { useJob } from "../../hooks/useJob";
import { Engine, type MgComp, type MgPreset } from "../../services/engine";
import { useApp } from "../../stores/app";
import { Preview } from "./Preview";

const FAV = "sx-mg-fav", RECENT = "sx-mg-recent";
const readList = (k: string): string[] => { try { return JSON.parse(localStorage.getItem(k) ?? "[]"); } catch { return []; } };
export function markRecent(id: string) {
  localStorage.setItem(RECENT, JSON.stringify([id, ...readList(RECENT).filter((x) => x !== id)].slice(0, 16)));
}

const BLANK: MgComp = { version: 1, name: "New graphic", width: 1920, height: 1080, fps: 30, duration: 5, background: null, layers: [] };

type View = { kind: "cat"; id: string } | { kind: "fav" } | { kind: "recent" } | { kind: "custom" } | { kind: "comps" };

export function Library({ onOpen }: { onOpen: (comp: MgComp, id: string | null, from?: string) => void }) {
  const { notify } = useApp();
  const { data: cat, reload } = useEngineData(Engine.mgCatalog, []);
  const { data: comps, reload: reloadComps } = useEngineData(Engine.mgComps, []);
  const [view, setView] = useState<View>({ kind: "cat", id: "titles" });
  const [q, setQ] = useState("");
  const [fav, setFav] = useState(() => readList(FAV));
  const [filling, setFilling] = useState<MgPreset | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [, setJob] = useJob((j) => {
    if (j.status === "done") { const out = (j.result as { output: string }).output; notify(`Saved: ${out}`, "success"); window.sx?.showInFolder(out); }
    else if (j.status === "failed") notify(`Failed: ${j.error}`, "error");
  });

  const presets = cat?.presets ?? [];
  const shown = useMemo(() => {
    let list: MgPreset[];
    if (view.kind === "cat") list = presets.filter((p) => p.category === view.id);
    else if (view.kind === "fav") list = presets.filter((p) => fav.includes(p.id));
    else if (view.kind === "recent") { const r = readList(RECENT); list = r.map((id) => presets.find((p) => p.id === id)).filter(Boolean) as MgPreset[]; }
    else list = presets.filter((p) => !p.builtin);
    if (q.trim()) {
      const s = q.trim().toLowerCase();
      list = presets.filter((p) => `${p.name} ${p.category} ${p.comp.layers.map((l) => l.text?.text ?? l.name).join(" ")}`.toLowerCase().includes(s));
    }
    return list;
  }, [presets, view, fav, q]);

  const toggleFav = (id: string) => {
    const next = fav.includes(id) ? fav.filter((x) => x !== id) : [...fav, id];
    setFav(next); localStorage.setItem(FAV, JSON.stringify(next));
  };
  const err = (e: unknown) => notify(e instanceof Error ? e.message : String(e), "error");
  const duplicate = async (p: MgPreset) => {
    try { await Engine.mgSavePreset(`${p.name} (copy)`, p.category, p.comp, p.fields); reload(); notify("Copied to My presets", "success"); } catch (e) { err(e); }
  };
  const importJson = async (f: File) => {
    try {
      const d = JSON.parse(await f.text());
      const comp = await Engine.mgClean(d);
      await Engine.mgSavePreset(d.name ?? comp.name, d.category ?? "custom", comp);
      reload(); setView({ kind: "custom" }); notify(`Imported “${comp.name}”`, "success");
    } catch (e) { err(e instanceof SyntaxError ? new Error("This is not a JSON file") : e); }
  };

  const phase = cat?.categories.find((c) => view.kind === "cat" && c.id === view.id)?.phase ?? 1;
  const navBtn = (v: View, label: string, extra?: React.ReactNode) => {
    const on = JSON.stringify(v) === JSON.stringify(view) && !q;
    return (
      <button key={label} onClick={() => { setView(v); setQ(""); }}
        className={`w-full flex items-center gap-2 text-left text-sm rounded-xl px-3 py-2 ${on ? "grad-accent text-white" : "hover:bg-chip text-fg/90"}`}>
        <span className="flex-1 truncate">{label}</span>{extra}
      </button>
    );
  };

  return (
    <div className="glass p-4 h-full flex gap-4 min-h-0">
      <aside className="w-56 shrink-0 flex flex-col gap-1 overflow-y-auto scroll-thin pr-1">
        <div className="text-xs uppercase tracking-wide text-faint px-3 pt-1 pb-1">Library</div>
        {navBtn({ kind: "fav" }, "Favorites", <Star size={14} />)}
        {navBtn({ kind: "recent" }, "Recently used", <Clock size={14} />)}
        {navBtn({ kind: "custom" }, "My presets", <span className="text-xs opacity-70">{presets.filter((p) => !p.builtin).length}</span>)}
        {navBtn({ kind: "comps" }, "My compositions", <span className="text-xs opacity-70">{comps?.length ?? 0}</span>)}
        <div className="text-xs uppercase tracking-wide text-faint px-3 pt-3 pb-1">Categories</div>
        {(cat?.categories ?? []).map((c) => navBtn({ kind: "cat", id: c.id }, c.name,
          c.phase > 1 ? <span className="text-[10px] rounded-full px-1.5 py-0.5 bg-black/30 text-faint">Soon</span>
            : <span className="text-xs opacity-70">{presets.filter((p) => p.category === c.id).length}</span>))}
      </aside>

      <section className="flex-1 min-w-0 flex flex-col min-h-0">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="flex-1 min-w-[220px] flex items-center gap-2 bg-chip border border-line rounded-full px-4 h-11">
            <Search size={16} className="text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search presets…" className="flex-1 bg-transparent outline-none text-sm" />
          </div>
          <GhostButton onClick={() => file.current?.click()}><Upload size={15} /> Import JSON</GhostButton>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) importJson(f); e.target.value = ""; }} />
          <PrimaryButton onClick={() => onOpen({ ...BLANK }, null)}><Plus size={16} /> New blank</PrimaryButton>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto scroll-thin pr-1">
          {view.kind === "comps" && !q ? (
            !comps?.length ? <p className="text-sm text-muted p-6 text-center">No saved compositions yet. Open a preset, change it and press Save.</p> : (
              <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(260px,1fr))]">
                {comps.map((c) => (
                  <div key={c.id} className="rounded-2xl bg-chip border border-line p-3 flex items-center gap-3">
                    <button className="flex-1 min-w-0 text-left" onClick={async () => { try { const r = await Engine.mgComp(c.id); onOpen(r.comp, r.id); } catch (e) { err(e); } }}>
                      <div className="font-medium truncate">{c.name}</div>
                      <div className="text-xs text-faint">{c.width}×{c.height} · {c.duration}s · {c.layers} layers · {c.updated_at.replace("T", " ")}</div>
                    </button>
                    <button title="Delete" className="text-red-300 hover:text-red-200" onClick={async () => { try { await Engine.mgDeleteComp(c.id); reloadComps(); } catch (e) { err(e); } }}><Trash2 size={15} /></button>
                  </div>
                ))}
              </div>
            )
          ) : phase > 1 && !q ? (
            <div className="rounded-2xl border border-line bg-chip p-8 text-center text-sm text-muted">
              This category comes in <b className="text-fg">Phase {phase}</b> of the Motion Graphics Studio. Until then, build it yourself
              in the editor with text, shape and image layers and keyframes.
            </div>
          ) : !shown.length ? (
            <p className="text-sm text-muted p-6 text-center">{q ? "Nothing matches your search." : view.kind === "fav" ? "Star a preset to keep it here." : "Nothing here yet."}</p>
          ) : (
            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">
              {shown.map((p) => (
                <div key={p.id} className="group rounded-2xl bg-chip border border-line overflow-hidden hover:border-violet-400/70 transition-colors">
                  <button className="block w-full" onClick={() => { markRecent(p.id); onOpen(p.comp, null, p.id); }} title="Open in the editor">
                    <Preview comp={p.comp} />
                  </button>
                  <div className="flex items-center gap-1 px-3 py-2">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{p.name}</div>
                      <div className="text-[11px] text-faint">{p.comp.width}×{p.comp.height} · {p.comp.duration}s · {p.comp.layers.length} layers{p.builtin ? "" : " · yours"}</div>
                    </div>
                    <button title={fav.includes(p.id) ? "Remove from favorites" : "Add to favorites"} onClick={() => toggleFav(p.id)}
                      className={`p-1.5 rounded-lg hover:bg-black/20 ${fav.includes(p.id) ? "text-amber-400" : "text-muted"}`}><Star size={15} fill={fav.includes(p.id) ? "currentColor" : "none"} /></button>
                    {!!p.fields?.length && <button title="Fill in the text (quick form)" onClick={() => setFilling(p)} className="p-1.5 rounded-lg hover:bg-black/20 text-muted"><PenLine size={15} /></button>}
                    <button title="Duplicate into My presets" onClick={() => duplicate(p)} className="p-1.5 rounded-lg hover:bg-black/20 text-muted"><Copy size={15} /></button>
                    <button title="Export as a JSON file" onClick={async () => { try { setJob(await Engine.mgExport({ ...p.comp, name: p.name }, "json")); } catch (e) { err(e); } }}
                      className="p-1.5 rounded-lg hover:bg-black/20 text-muted"><FileJson size={15} /></button>
                    {!p.builtin && <button title="Delete this preset" onClick={async () => { try { await Engine.mgDeletePreset(p.id); reload(); } catch (e) { err(e); } }}
                      className="p-1.5 rounded-lg hover:bg-black/20 text-red-300"><Trash2 size={15} /></button>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <p className="text-[11px] text-faint mt-2 flex items-center gap-1"><FolderOpen size={12} /> Hover a card to play it. Every preset opens as editable layers and keyframes.</p>
      </section>
      {filling && <FillIn p={filling} onClose={() => setFilling(null)} onOpen={(c) => { markRecent(filling.id); onOpen(c, null, filling.id); }} />}
    </div>
  );
}

/** "Fill in": the preset's own questions (its fields), a live preview, then the editor with the answers in place. */
function FillIn({ p, onClose, onOpen }: { p: MgPreset; onClose: () => void; onOpen: (c: MgComp) => void }) {
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries((p.fields ?? []).map((f) => [f.layer_id, p.comp.layers.find((l) => l.id === f.layer_id)?.text?.text ?? ""])));
  const build = (v: Record<string, string>): MgComp => ({ ...p.comp, layers: p.comp.layers.map((l) => (l.id in v && l.text ? { ...l, text: { ...l.text, text: v[l.id] } } : l)) });
  const [shown, setShown] = useState(() => build(vals));
  useEffect(() => { const h = setTimeout(() => setShown(build(vals)), 350); return () => clearTimeout(h); }, [vals]);  // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="fixed inset-0 z-40 bg-black/60 grid place-items-center p-6" onClick={onClose}>
      <div className="glass !bg-panel-strong w-full max-w-3xl p-5 space-y-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center"><span className="text-lg font-semibold flex-1">Fill in “{p.name}”</span>
          <button onClick={onClose} className="p-1 rounded-full hover:bg-chip"><X size={18} /></button></div>
        <div className="grid grid-cols-[1fr_260px] gap-4">
          <Preview comp={shown} play className="rounded-xl" />
          <div className="space-y-2">
            {(p.fields ?? []).map((f) => (
              <label key={f.layer_id} className="block"><span className="text-xs text-muted">{f.label}</span>
                <textarea rows={2} value={vals[f.layer_id] ?? ""} onChange={(e) => setVals({ ...vals, [f.layer_id]: e.target.value })}
                  className="w-full bg-black/25 border border-line rounded-lg p-2 outline-none text-[15px]" /></label>
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <GhostButton onClick={onClose}>Cancel</GhostButton>
          <PrimaryButton onClick={() => onOpen(build(vals))}>Open in the editor</PrimaryButton>
        </div>
      </div>
    </div>
  );
}
