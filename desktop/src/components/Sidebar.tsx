import { useT } from "../i18n";
import { ArrowRight, BadgeCheck, Code2, Crown, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { MODULES } from "../modules/registry";
import { useApp } from "../stores/app";
import { SxMark } from "./SxLogo";

export function Sidebar() {
  const t = useT();
  const { page, go, sidebarCollapsed: collapsed, toggleSidebar } = useApp();

  return (
    <aside
      className="h-full flex flex-col border-r border-line transition-[width] duration-200"
      style={{ width: collapsed ? 76 : 272, background: "var(--sidebar)" }}
    >
      <div className={`flex items-center gap-3 px-4 pt-4 pb-3 ${collapsed ? "justify-center" : ""}`}>
        <SxMark />
        {!collapsed && (
          <div className="leading-tight min-w-0">
            <div className="text-[22px] font-bold tracking-wide">SX STUDIO</div>
            <div className="text-sm text-muted">{t("AI Creative Studio")}</div>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto scroll-thin px-3 py-1 space-y-0.5" aria-label="Modules">
        {MODULES.map((m) => {
          const active = page === m.id;
          const Icon = m.icon;
          return (
            <button
              key={m.id}
              onClick={() => go(m.id)}
              title={collapsed ? t(m.label, m.id) : undefined}
              className={`w-full flex items-center gap-3 rounded-xl px-3 py-[7px] text-[15px] text-left transition-colors
                ${collapsed ? "justify-center" : ""}
                ${active ? "grad-accent text-white shadow-md" : "text-fg/90 hover:bg-chip"}`}
            >
              <Icon size={19} strokeWidth={1.8} className="shrink-0" />
              {!collapsed && <span className="truncate flex-1">{t(m.label, m.id)}</span>}
              {!collapsed && m.status === "planned" && !active && (
                <span className="text-[10px] uppercase tracking-wide text-faint">{t("Soon")}</span>
              )}
            </button>
          );
        })}
      </nav>

      {!collapsed && (
        <div className="m-3 rounded-2xl p-4 border border-line"
          style={{ background: "linear-gradient(135deg, rgba(124,58,237,.35), rgba(192,38,211,.25))" }}>
          <div className="flex items-center gap-2 text-lg font-semibold">
            <Crown size={20} className="text-amber-400" /> SX Pro
          </div>
          <p className="text-sm text-muted mt-1">Licensing and cloud sync are planned for after version 1.0.</p>
          <button disabled title="Not available yet"
            className="mt-3 w-full flex items-center justify-between rounded-full px-4 py-2 text-sm font-medium bg-white/80 text-violet-700 opacity-60 cursor-not-allowed">
            Upgrade to Pro <ArrowRight size={16} />
          </button>
        </div>
      )}

      {!collapsed && (
        <div className="mx-3 mb-2 flex items-center gap-3 px-2 py-1">
          <Code2 size={30} strokeWidth={2.2} className="text-fg/90 shrink-0" />
          <div className="min-w-0 leading-tight">
            <div className="text-xs text-muted">Created by</div>
            <div className="flex items-center gap-1.5 font-bold tracking-wide text-[15px]">
              NAJMUS SAKIB <BadgeCheck size={16} className="text-violet-400 shrink-0" />
            </div>
          </div>
        </div>
      )}

      <button onClick={toggleSidebar}
        className="mx-3 mb-3 flex items-center justify-center gap-2 rounded-xl py-2 text-sm text-muted hover:bg-chip"
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
        {collapsed ? <PanelLeftOpen size={18} /> : <><PanelLeftClose size={18} /> Collapse</>}
      </button>
    </aside>
  );
}
