import { Clock, Copy, FileJson, FolderOpen, Loader2, PenLine, Play, Plus, Search, Sparkles, Star, Trash2, Upload, X } from "lucide-react";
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
  const [generating, setGenerating] = useState(false);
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
          <GhostButton onClick={() => setGenerating(true)}><Sparkles size={15} /> Generate with AI</GhostButton>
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
      {generating && <Generate onClose={() => setGenerating(false)} onOpen={(c, pid) => { markRecent(pid); onOpen(c, null, pid); }} />}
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

/** Ready ideas for "Generate with AI", by topic: [what the button says, what the AI is asked, the style to use].
 *  One click makes it: the style is fixed, the AI writes the texts, colour and length. */
const IDEA_GROUPS: [string, [string, string, string][]][] = [
  ["YouTube", [
    ["সাবস্ক্রাইব বাটন", "ইউটিউব সাবস্ক্রাইব বাটন অ্যানিমেশন, লাল রঙে", "so-follow"],
    ["লাইক ও বেল আইকন", "Like, Subscribe and press the bell, red YouTube style", "so-follow"],
    ["চ্যানেল ইন্ট্রো", "আমার ইউটিউব চ্যানেলের লোগো ইন্ট্রো, নাম 'SX Studio', বেগুনি রঙে", "logo-shine"],
    ["ভিডিওর টাইটেল", "ইউটিউব ভিডিওর শুরুর বড় টাইটেল, লেখা 'আজকের ভিডিও'", "title-cinematic"],
    ["পর্ব / চ্যাপ্টার", "চ্যাপ্টার টাইটেল: 'পর্ব ১ — শুরু', মিনিমাল সাদা", "title-minimal"],
    ["কমেন্টে জানান", "কলআউট: 'কমেন্টে আপনার মতামত জানান', হলুদ তীর দিয়ে", "co-draw-arrow"],
    ["শেষ পর্যন্ত দেখুন", "রিল হুক: 'শেষ পর্যন্ত দেখুন', বড় হলুদ লেখা", "so-reel-hook"],
    ["নতুন ভিডিও প্রতি শুক্রবার", "লেখা উঠে আসবে: 'নতুন ভিডিও', 'প্রতি শুক্রবার রাত ৮টায়'", "tx-rise"],
    ["ধন্যবাদ দেখার জন্য", "লেখা: 'দেখার জন্য ধন্যবাদ', নরম সোনালি ঝিকিমিকি", "pt-sparkle"],
    ["সাবস্ক্রাইবার উদযাপন", "কনফেটি দিয়ে উদযাপন, লেখা থাকবে '১ লাখ সাবস্ক্রাইবার'", "pt-confetti"],
  ]],
  ["ভ্রমণ / Travel", [
    ["ট্রাভেল ভ্লগ টাইটেল", "আমার ট্রাভেল ভ্লগের জন্য 3D টাইটেল, নাম 'পাহাড়ের ডাক', নীল রঙে", "3d-flip-title"],
    ["সাজেক ভ্যালি", "সিনেমাটিক টাইটেল: 'সাজেক ভ্যালি', নিচে 'মেঘের রাজ্যে', সবুজ রঙে", "title-cinematic"],
    ["কক্সবাজার", "অক্ষরে অক্ষরে টাইটেল: 'কক্সবাজার', কমলা সূর্যাস্তের রঙে", "tx-letter-rise"],
    ["রুট ম্যাপ: ঢাকা → সিলেট", "ম্যাপে রুট দেখাও, ঢাকা থেকে সিলেট, সায়ান রঙে", "sh-route"],
    ["রুট ম্যাপ: ঢাকা → কক্সবাজার", "Route on a map from ঢাকা to কক্সবাজার", "sh-route"],
    ["জায়গার নাম (লোয়ার থার্ড)", "লোয়ার থার্ড: 'রাঙামাটি', 'পার্বত্য চট্টগ্রাম', সবুজ", "3d-tilt-lower"],
    ["দিন ১ / দিন ২", "বড় টাইটেল: 'দিন ১', নিচে 'যাত্রা শুরু'", "title-split"],
    ["তুষারপাত", "তুষারপাতের ব্যাকগ্রাউন্ড, শীতের ভ্রমণ", "pt-snow"],
    ["Travel vlog (English)", "Cinematic 3D title for my travel vlog called Wanderlust, warm gold", "3d-flip-title"],
  ]],
  ["সোশ্যাল / Reels", [
    ["রিল হুক", "রিল হুক: '৩টা ভুল', 'যা সবাই করে', হলুদ", "so-reel-hook"],
    ["ফেসবুক ফলো", "Follow us on Facebook button, blue", "so-follow"],
    ["উক্তি / কোট", "বাণী: 'পরিশ্রম সৌভাগ্যের প্রসূতি', বেগুনি ব্যাকগ্রাউন্ড", "so-quote"],
    ["পার্ট ২", "বড় পপ টাইটেল: 'পার্ট ২', উজ্জ্বল গোলাপি", "tx-letter-pop"],
    ["গিভঅ্যাওয়ে", "গিভঅ্যাওয়ে ঘোষণা, কনফেটি সহ, লেখা 'গিভঅ্যাওয়ে চলছে!'", "pt-confetti"],
    ["ফলোয়ার কাউন্টার", "সংখ্যা গুনে উঠবে ১০০০০ পর্যন্ত, লেখা 'নতুন ফলোয়ার'", "ig-stat"],
    ["শব্দে শব্দে লেখা", "শব্দে শব্দে ঝাপসা থেকে ফুটে ওঠা লেখা: 'স্বপ্ন দেখো, তারপর শুরু করো'", "tx-blur-words"],
    ["Coming soon", "Title 'Coming Soon' with golden sparkles", "pt-sparkle"],
  ]],
  ["উৎসব ও দিবস", [
    ["ঈদ মোবারক", "লেখা: 'ঈদ মোবারক', সোনালি ঝিকিমিকি", "pt-sparkle"],
    ["রমজান মোবারক", "টাইটেল: 'রমজান মোবারক', নিচে 'রহমতের মাস', সোনালি", "title-cinematic"],
    ["জুম্মা মোবারক", "অক্ষরে অক্ষরে লেখা: 'জুম্মা মোবারক', নরম সোনালি", "tx-letter-rise"],
    ["শুভ নববর্ষ ১৪৩৩", "লেখা: 'শুভ নববর্ষ ১৪৩৩', লাল আর সাদা কনফেটি", "pt-confetti"],
    ["২১ ফেব্রুয়ারি", "মিনিমাল টাইটেল: 'অমর একুশে ফেব্রুয়ারি', সাদা", "title-minimal"],
    ["২৬ মার্চ স্বাধীনতা দিবস", "লেখা: 'মহান স্বাধীনতা দিবস', সবুজ, আতশবাজি", "pt-fireworks-title"],
    ["১৬ ডিসেম্বর বিজয় দিবস", "লেখা: 'মহান বিজয় দিবস', সবুজ, আতশবাজি", "pt-fireworks-title"],
    ["শারদীয় শুভেচ্ছা", "লেখা: 'শুভ শারদীয়া', লাল আর সোনালি ঝিকিমিকি", "pt-sparkle"],
    ["Happy New Year", "Title 'Happy New Year 2027' with fireworks", "pt-fireworks-title"],
    ["জন্মদিন", "Birthday confetti saying Happy Birthday Rafi", "pt-confetti"],
    ["শুভ বিবাহ", "লেখা: 'শুভ বিবাহ', সোনালি ঝিকিমিকি", "pt-sparkle"],
  ]],
  ["খবর / News", [
    ["ব্রেকিং নিউজ", "ব্রেকিং নিউজ লোয়ার থার্ড, লাল, 'ঢাকা থেকে সরাসরি'", "lt-news"],
    ["রিপোর্টারের নাম", "লোয়ার থার্ড: রিপোর্টারের নাম 'নাজমুস সাকিব', 'নিজস্ব প্রতিবেদক'", "lt-clean"],
    ["আজকের শিরোনাম", "দুই লাইন: 'আজকের প্রধান খবর', 'রাত ৯টার বুলেটিন', লাল", "title-split"],
    ["সরাসরি / LIVE", "নিউজ লোয়ার থার্ড: 'সরাসরি', 'LIVE · ঢাকা', লাল", "lt-news"],
    ["পরিসংখ্যান", "ইনফোগ্রাফিক: মাসিক ভিউ বার চার্ট", "ig-bars"],
  ]],
  ["ব্যবসা / অফার", [
    ["৫০% ছাড়", "ধামাকা অফার: '৫০% ছাড়', হলুদ লেখা কালো ব্যাকগ্রাউন্ডে", "tx-letter-pop"],
    ["ফ্ল্যাশ সেল", "Pop title 'FLASH SALE', red and yellow", "title-pop"],
    ["নতুন প্রোডাক্ট", "নতুন প্রোডাক্ট লঞ্চ, 3D কার্ড ঘুরে আসবে, 'নতুন এসেছে'", "3d-card-spin"],
    ["দাম দেখাও", "বড় পপ লেখা: 'মাত্র ৳৯৯৯', হলুদ", "tx-letter-pop"],
    ["এখনই অর্ডার করুন", "কলআউট: 'এখনই অর্ডার করুন', সবুজ, তীর সহ", "co-arrow"],
    ["লোগো রিভিল", "লোগো রিভিল, ঝকঝকে আলো, 'আপনার ব্র্যান্ড'", "logo-shine"],
    ["দোকান উদ্বোধন", "লেখা: 'শুভ উদ্বোধন', কনফেটি", "pt-confetti"],
  ]],
  ["শিক্ষা / টিউটোরিয়াল", [
    ["অধ্যায় শুরু", "ক্লাসের টাইটেল: 'অধ্যায় ১ — ভগ্নাংশ', নীল", "title-split"],
    ["গুরুত্বপূর্ণ (বৃত্ত)", "লাল বৃত্ত দিয়ে চিহ্নিত করো, লেখা 'গুরুত্বপূর্ণ!'", "co-circle-mark"],
    ["নিচে দাগ", "মূল কথার নিচে সবুজ swoosh দাগ: 'সবচেয়ে সহজ উপায়'", "co-underline"],
    ["এখানে খেয়াল করুন", "হাতে আঁকা তীর: 'এখানে খেয়াল করুন', হলুদ", "co-draw-arrow"],
    ["এখানে ক্লিক করুন", "কলআউট পয়েন্টার: 'এখানে ক্লিক করুন'", "co-pointer"],
    ["অগ্রগতি রিং", "প্রগ্রেস রিং ৭৫%, লেখা 'কোর্স সম্পন্ন'", "ig-ring"],
    ["ধাপে ধাপে", "লেখা উঠে আসবে: 'ধাপ ১', 'সফটওয়্যার ইনস্টল করুন'", "tx-rise"],
  ]],
  ["রান্না / লাইফস্টাইল", [
    ["রান্নার টাইটেল", "আমার রান্নার ভিডিওর জন্য একটা টাইটেল, নাম 'মায়ের হাতের রান্না', কমলা রঙে", "title-cinematic"],
    ["রেসিপির নাম", "লোয়ার থার্ড: 'কাচ্চি বিরিয়ানি', 'ঘরোয়া রেসিপি', কমলা", "lt-pill"],
    ["উষ্ণ আলো", "উষ্ণ ভেসে ওঠা আগুনের কণা, আরামদায়ক ব্যাকগ্রাউন্ড", "pt-embers"],
    ["ডেইলি ভ্লগ", "মিনিমাল টাইটেল: 'আমার একটা দিন', নরম সাদা", "title-minimal"],
  ]],
  ["খেলা / গেমিং", [
    ["ছক্কা!", "বড় পপ লেখা: 'ছক্কা!', হলুদ, কনফেটি", "tx-letter-pop"],
    ["স্কোর", "বড় পপ লেখা: '১৮৫ রান', সবুজ", "tx-letter-pop"],
    ["খেলোয়াড়ের নাম", "3D লোয়ার থার্ড: 'সাকিব আল হাসান', 'অলরাউন্ডার', সবুজ", "3d-tilt-lower"],
    ["ম্যাচ ডে", "দোল খাওয়া লেখা: 'ম্যাচ ডে', সবুজ", "3d-swing"],
    ["গোল!", "Title 'GOAL!' with fireworks", "pt-fireworks-title"],
    ["গেমিং ইন্ট্রো", "Gaming channel intro, neon pink glow, letter spin", "tx-letter-spin"],
  ]],
  ["ট্রানজিশন / ব্যাকগ্রাউন্ড", [
    ["স্লাইড ট্রানজিশন", "রঙিন ওয়াইপ ট্রানজিশন, বেগুনি", "tr-wipe"],
    ["বৃত্ত ট্রানজিশন", "Circle transition, cyan", "tr-circle"],
    ["গ্লো ব্যাকগ্রাউন্ড", "নরম গ্লো ব্যাকগ্রাউন্ড, বেগুনি আর নীল", "bg-glow"],
    ["বোকেহ ব্যাকগ্রাউন্ড", "বোকেহ আলোর ব্যাকগ্রাউন্ড", "bg-bokeh"],
    ["দ্রুত চলে যাওয়া লেখা", "মোশন ব্লার সহ দ্রুত উড়ে আসা লেখা: 'দ্রুত গতিতে'", "sh-fly-through"],
  ]],
];

/** "Generate with AI": a sentence -> the local AI picks a preset, writes its texts and colour -> preview -> editor. */
function Generate({ onClose, onOpen }: { onClose: () => void; onOpen: (c: MgComp, presetId: string) => void }) {
  const { notify } = useApp();
  const { data: ai, reload } = useEngineData(Engine.aiStatus, [], 4000);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false), [starting, setStarting] = useState(false);
  const [res, setRes] = useState<Awaited<ReturnType<typeof Engine.mgGenerate>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const online = !!ai?.online;
  const [group, setGroup] = useState(0);
  const [style, setStyle] = useState<string | undefined>();   // the style of the idea clicked (until the text is changed)
  const go = async (text = prompt, preset = style) => {
    if (!text.trim() || busy) return;
    setBusy(true); setError(null);
    try { setRes(await Engine.mgGenerate(text.trim(), preset)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const start = async () => {
    setStarting(true);
    try { await Engine.llmStart(); } catch (e) { notify(`Could not start AI: ${e instanceof Error ? e.message : e}`, "error"); }
    finally { setStarting(false); reload(); }
  };
  return (
    <div className="fixed inset-0 z-40 bg-black/60 grid place-items-center p-6" onClick={onClose}>
      <div className="glass !bg-panel-strong w-full max-w-3xl p-5 space-y-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center"><span className="text-lg font-semibold flex-1 flex items-center gap-2"><Sparkles size={18} className="text-violet-400" /> Generate with AI</span>
          <button onClick={onClose} className="p-1 rounded-full hover:bg-chip"><X size={18} /></button></div>
        <p className="text-xs text-muted">Describe the graphic in Bangla or English. The AI on this PC picks the best style, writes the texts and picks a colour; you get normal layers and keyframes you can edit.</p>
        <textarea rows={3} value={prompt} onChange={(e) => { setPrompt(e.target.value); setStyle(undefined); }} placeholder="যেমন: আমার রান্নার ভিডিওর জন্য একটা টাইটেল, নাম 'মায়ের হাতের রান্না', কমলা রঙে"
          onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) go(); }}
          className="w-full bg-black/25 border border-line rounded-lg p-2 outline-none text-[15px]" maxLength={2000} />
        <div className="space-y-2">
          <div className="text-xs text-muted">Ideas: click one and it is made at once{online ? "" : " (start the AI first; for now the click only fills the box)"}</div>
          <div className="flex flex-wrap gap-1">{IDEA_GROUPS.map(([g], i) => (
            <button key={g} onClick={() => setGroup(i)} className={`text-xs px-2.5 h-7 rounded-lg ${group === i ? "grad-accent text-white" : "bg-chip hover:brightness-125"}`}>{g}</button>))}</div>
          <div className={`flex flex-wrap gap-1.5 overflow-y-auto scroll-thin ${res ? "max-h-20" : "max-h-48"}`}>{IDEA_GROUPS[group][1].map(([label, text, preset]) => (
            <button key={label} title={text} disabled={busy} onClick={() => { setPrompt(text); setStyle(preset); if (online) go(text, preset); }}
              className={`text-xs px-2.5 py-1 rounded-full border hover:brightness-125 disabled:opacity-50 ${prompt === text ? "bg-violet-500/30 border-violet-400" : "bg-chip border-line"}`}>{label}</button>))}</div>
        </div>
        {ai && !online && (
          <div className="text-xs rounded-lg border border-dashed border-line px-3 py-2 flex items-center gap-3">
            <span className="flex-1 text-muted">{ai.reason}</span>
            {ai.can_start && <button onClick={start} disabled={starting} className="flex items-center gap-1.5 text-violet-300 hover:text-violet-200 disabled:opacity-60">
              {starting ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} {starting ? "Starting…" : "Start AI"}</button>}
          </div>)}
        {error && <div className="text-xs text-red-300">{error}</div>}
        {res && (
          <div className="space-y-2">
            <Preview comp={res.comp} play className="rounded-xl" />
            <div className="text-xs text-muted">Style: <b className="text-white">{res.preset_name}</b>{res.why ? ` — ${res.why}` : ""}</div>
          </div>)}
        <div className="flex justify-end gap-2">
          <GhostButton onClick={onClose}>Cancel</GhostButton>
          <GhostButton onClick={() => go()} disabled={!online || busy || !prompt.trim()}>
            {busy ? <><Loader2 size={15} className="animate-spin" /> Generating…</> : <><Sparkles size={15} /> {res ? "Try again" : "Generate"}</>}</GhostButton>
          {res && <PrimaryButton onClick={() => onOpen(res.comp, res.preset)}>Open in the editor</PrimaryButton>}
        </div>
      </div>
    </div>
  );
}
