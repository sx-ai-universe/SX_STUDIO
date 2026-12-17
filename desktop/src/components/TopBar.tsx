import { canToolBack, canToolForward, onToolSteps, toolBack, toolForward } from "../lib/toolSteps";
import { canRedo, canUndo, onHistory, sendUndoKey } from "../lib/fieldHistory";
import { ArrowLeft, ArrowRight, Bell, Redo2, Undo2, ChevronDown, Home, Moon, RotateCw, Search, Sun } from "lucide-react";
import profilePhoto from "../assets/profile.png";
import { useT } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../stores/app";

function useClickAway(onAway: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onAway(); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [onAway]);
  return ref;
}

export function TopBar() {
  const t = useT();
  const { lang, setLang } = useApp();
  const { page, go, theme, toggleTheme, userName, notices, markNoticesRead, clearNotices, setSearchOpen } = useApp();
  const { backStack, fwdStack, goBack: goBackTool, goForward: goForwardTool } = useApp();
  // inside a tool first (open file → choose a file …), then to the previous / next tool
  const goBack = useCallback(() => { if (!toolBack()) goBackTool(); }, [goBackTool]);
  const goForward = useCallback(() => { if (!toolForward()) goForwardTool(); }, [goForwardTool]);
  // Alt+Left / Alt+Right and the mouse's side buttons move Back / Forward, like a web browser.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.shiftKey) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); goBack(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); goForward(); }
    };
    const mouse = (e: MouseEvent) => {
      if (e.button === 3) { e.preventDefault(); goBack(); }
      else if (e.button === 4) { e.preventDefault(); goForward(); }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mouseup", mouse);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("mouseup", mouse); };
  }, [goBack, goForward]);
  const [, bump] = useState(0);
  useEffect(() => onHistory(() => bump((n) => n + 1)), []);
  useEffect(() => onToolSteps(() => bump((n) => n + 1)), []);
  const ownHistory = page === "caption-studio" || page === "srt-editor" || page === "motion-graphics";   // editors with their own undo
  const [bellOpen, setBellOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const bellRef = useClickAway(() => setBellOpen(false));
  const profileRef = useClickAway(() => setProfileOpen(false));
  const unread = notices.filter((n) => !n.read).length;

  const tab = (id: "projects" | "templates" | "assets", label: string) => (
    <button onClick={() => go(id)}
      className={`px-5 py-2 rounded-full text-[16px] font-medium transition-colors ${page === id ? "bg-chip text-fg" : "text-fg/90 hover:bg-chip"}`}>
      {label}
    </button>
  );

  return (
    <header className="flex items-center gap-4 px-6 pt-3 pb-2">
      <button onClick={() => go("dashboard")} title="Dashboard"
        className="grid place-items-center w-12 h-12 rounded-full text-white shadow-lg"
        style={{ background: "linear-gradient(135deg,#3b82f6,#6366f1)" }}>
        <Home size={20} />
      </button>
      <div className="glass !rounded-full flex items-center p-1">
        <button onClick={goBack} disabled={!backStack.length && !canToolBack()} title="Back: the previous screen in this tool, then the previous tool (Alt+←)"
          className="w-10 h-10 rounded-full grid place-items-center hover:bg-chip disabled:opacity-30 disabled:hover:bg-transparent"><ArrowLeft size={19} /></button>
        <button onClick={goForward} disabled={!fwdStack.length && !canToolForward()} title="Forward again (Alt+→)"
          className="w-10 h-10 rounded-full grid place-items-center hover:bg-chip disabled:opacity-30 disabled:hover:bg-transparent"><ArrowRight size={19} /></button>
        <span className="w-px h-6 bg-line mx-1" />
        <button onMouseDown={(e) => e.preventDefault()} onClick={() => sendUndoKey(false)} disabled={!ownHistory && !canUndo()} title="Undo the last change in this tool (Ctrl+Z)"
          className="w-10 h-10 rounded-full grid place-items-center hover:bg-chip disabled:opacity-30 disabled:hover:bg-transparent"><Undo2 size={18} /></button>
        <button onMouseDown={(e) => e.preventDefault()} onClick={() => sendUndoKey(true)} disabled={!ownHistory && !canRedo()} title="Redo (Ctrl+Shift+Z)"
          className="w-10 h-10 rounded-full grid place-items-center hover:bg-chip disabled:opacity-30 disabled:hover:bg-transparent"><Redo2 size={18} /></button>
      </div>
      <nav className="glass !rounded-full flex items-center p-1">
        {tab("projects", t("Projects"))}
        {tab("templates", t("Templates"))}
        {tab("assets", t("Assets"))}
      </nav>

      <button onClick={() => setSearchOpen(true)}
        className="glass !rounded-full flex-1 max-w-[470px] mx-auto flex items-center gap-3 px-5 h-12 text-muted text-[15px] text-left">
        <Search size={19} />
        <span className="flex-1">{t("Search tools, templates, assets...")}</span>
        <kbd className="text-xs rounded-md px-2 py-1 bg-chip text-fg/80">Ctrl</kbd>
        <kbd className="text-xs rounded-md px-2 py-1 bg-chip text-fg/80">K</kbd>
      </button>

      <div className="flex items-center gap-3 ml-auto">
        <div ref={bellRef} className="relative">
          <button onClick={() => { setBellOpen((v) => !v); markNoticesRead(); }} title="Notifications"
            className="glass !rounded-full grid place-items-center w-12 h-12 relative">
            <Bell size={20} />
            {unread > 0 && <span className="absolute top-2.5 right-3 w-2.5 h-2.5 rounded-full bg-pink-500" />}
          </button>
          {bellOpen && (
            <div className="absolute right-0 mt-2 w-80 glass !bg-panel-strong p-3 z-50">
              <div className="flex items-center justify-between mb-2">
                <span className="font-semibold">Notifications</span>
                {notices.length > 0 && <button onClick={clearNotices} className="text-xs text-muted hover:text-fg">Clear all</button>}
              </div>
              {notices.length === 0 ? (
                <p className="text-sm text-muted py-4 text-center">No notifications yet.</p>
              ) : (
                <ul className="max-h-72 overflow-y-auto scroll-thin space-y-1">
                  {notices.map((n) => (
                    <li key={n.id} className="text-sm rounded-lg px-2 py-1.5 bg-chip">
                      <span className={n.kind === "error" ? "text-red-400" : n.kind === "success" ? "text-ok" : ""}>{n.text}</span>
                      <div className="text-[11px] text-faint">{new Date(n.at).toLocaleTimeString()}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="glass !rounded-full flex items-center p-1 h-12" title="Language / ভাষা">
          {([["en", "EN"], ["bn", "বাংলা"]] as const).map(([l, label]) => (
            <button key={l} onClick={() => setLang(l)}
              className={`h-10 px-3.5 rounded-full text-sm font-semibold ${lang === l ? "grad-accent text-white" : "text-muted hover:text-fg"}`}>{label}</button>
          ))}
        </div>

        <button onClick={() => location.reload()} title={t("Refresh")}
          className="glass !rounded-full grid place-items-center w-12 h-12 hover:brightness-125">
          <RotateCw size={19} />
        </button>

        <button onClick={toggleTheme} title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          className="glass !rounded-full grid place-items-center w-12 h-12">
          {theme === "dark" ? <Moon size={20} /> : <Sun size={20} />}
        </button>

        <div ref={profileRef} className="relative">
          <button onClick={() => setProfileOpen((v) => !v)} className="sx-avatar-btn flex items-center gap-3 pl-1 pr-2 h-12 rounded-full hover:bg-chip">
            {/* the ring and the stars turn around the picture; the picture itself stays still */}
            <span className="sx-avatar shrink-0">
              <span className="sx-avatar-glow" aria-hidden />
              <span className="sx-avatar-ring" aria-hidden />
              <span className="sx-avatar-stars" aria-hidden>
                {[0, 45, 90, 135, 180, 225, 270, 315].map((a, k) => (
                  <i key={a} style={{ transform: `rotate(${a}deg) translateY(-30px)`, animationDelay: `${(k * 0.37) % 2}s`, ["--s" as string]: k % 3 === 0 ? "5px" : k % 2 ? "3px" : "4px" }} />
                ))}
              </span>
              <img src={profilePhoto} alt={userName} draggable={false} className="relative block w-11 h-11 rounded-full object-cover object-center" />
            </span>
            <span className="font-semibold text-[16px] uppercase tracking-wide">{userName}</span>
            <ChevronDown size={18} />
          </button>
          {profileOpen && (
            <div className="absolute right-0 mt-2 w-52 glass !bg-panel-strong p-1.5 z-50">
              {([["settings", "Settings & profile"], ["projects", "My projects"], ["help", "Getting started"]] as const).map(([id, label]) => (
                <button key={id} onClick={() => { go(id); setProfileOpen(false); }}
                  className="w-full text-left text-sm rounded-lg px-3 py-2 hover:bg-chip">{label}</button>
              ))}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
