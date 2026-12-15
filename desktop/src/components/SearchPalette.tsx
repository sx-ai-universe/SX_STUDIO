import { Folder, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Engine, type Project } from "../services/engine";
import { MODULES } from "../modules/registry";
import { useApp } from "../stores/app";

type Hit = { key: string; label: string; sub: string; icon: React.ReactNode; run: () => void };

export function SearchPalette() {
  const { searchOpen, setSearchOpen, go } = useApp();
  const [q, setQ] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [sel, setSel] = useState(0);

  // Ctrl+K opens search from anywhere.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [setSearchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    setQ(""); setSel(0);
    Engine.projects().then(setProjects).catch(() => setProjects([]));
  }, [searchOpen]);

  const hits = useMemo<Hit[]>(() => {
    const t = q.trim().toLowerCase();
    const close = () => setSearchOpen(false);
    const mods: Hit[] = MODULES.filter((m) => !t || m.label.toLowerCase().includes(t) || m.description.toLowerCase().includes(t))
      .map((m) => { const I = m.icon; return { key: m.id, label: m.label, sub: m.status === "ready" ? "Module" : `Module · coming in Phase ${m.phase}`, icon: <I size={18} />, run: () => { go(m.id); close(); } }; });
    const projs: Hit[] = projects.filter((p) => t && p.name.toLowerCase().includes(t))
      .map((p) => ({ key: p.id, label: p.name, sub: `Project · ${p.type_label}`, icon: <Folder size={18} />, run: () => { go("projects"); close(); } }));
    return [...projs, ...mods].slice(0, 12);
  }, [q, projects, go, setSearchOpen]);

  if (!searchOpen) return null;
  return (
    <div className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex justify-center pt-[12vh]" onMouseDown={() => setSearchOpen(false)}>
      <div className="glass !bg-panel-strong w-[600px] max-w-[92vw] h-fit overflow-hidden" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 px-5 h-14 border-b border-line">
          <Search size={19} className="text-muted" />
          <input autoFocus value={q} placeholder="Search modules and projects…"
            onChange={(e) => { setQ(e.target.value); setSel(0); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearchOpen(false);
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, hits.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              if (e.key === "Enter") hits[sel]?.run();
            }}
            className="flex-1 bg-transparent outline-none text-[16px]" />
          <kbd className="text-xs rounded-md px-2 py-1 bg-chip text-muted">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto scroll-thin p-2">
          {hits.length === 0 && <li className="text-sm text-muted text-center py-6">No results for “{q}”.</li>}
          {hits.map((h, i) => (
            <li key={h.key}>
              <button onMouseEnter={() => setSel(i)} onClick={h.run}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left ${i === sel ? "bg-chip" : ""}`}>
                <span className="text-violet-400">{h.icon}</span>
                <span className="flex-1">{h.label}</span>
                <span className="text-xs text-faint">{h.sub}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
