import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect } from "react";

export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const initials = name.trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
  return (
    <div className="grid place-items-center rounded-full font-semibold text-white shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.38, background: "linear-gradient(135deg,#6366f1,#c026d3)" }}>
      {initials}
    </div>
  );
}

export function Panel({ title, action, children, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`glass p-5 short:p-4 tiny:p-3 ${className}`}>
      {(title || action) && (
        <div className="flex items-center justify-between mb-3 short:mb-2">
          {title && <h2 className="text-[19px] font-semibold">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-black/50 backdrop-blur-sm" onMouseDown={onClose}>
      <div role="dialog" aria-modal aria-label={title} className="glass !bg-panel-strong w-[480px] max-w-[92vw] p-6" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-semibold">{title}</h2>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-chip" title="Close"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function PrimaryButton({ children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...p}
      className={`grad-accent text-white font-semibold rounded-full px-6 h-11 inline-flex items-center gap-2 shadow-lg shadow-fuchsia-500/20 hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed ${p.className ?? ""}`}>
      {children}
    </button>
  );
}

export function GhostButton({ children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...p}
      className={`border border-line bg-chip rounded-full px-6 h-11 inline-flex items-center gap-2 font-medium whitespace-nowrap shrink-0 hover:brightness-125 disabled:opacity-50 ${p.className ?? ""}`}>
      {children}
    </button>
  );
}

export function EmptyState({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-8 px-4 gap-2">
      <div className="text-faint">{icon}</div>
      <div className="font-semibold">{title}</div>
      <p className="text-sm text-muted max-w-xs">{text}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorNote({ message }: { message: string }) {
  return <div className="text-sm rounded-xl px-3 py-2 bg-red-500/10 text-red-400 border border-red-500/20">{message}</div>;
}

export function timeAgo(iso: string): string {
  // The engine stores UTC; SQLite drops the zone, so a bare timestamp must be read as UTC, not local time.
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 172800) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
