import { Boxes, Brain, Check, Clapperboard, Loader2, MessageSquareText, Power, Send, Sparkles, Wand2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type ToolCall } from "../services/engine";
import { useApp } from "../stores/app";
import type { PageId } from "../modules/registry";

type Msg =
  | { from: "user"; text: string }
  | { from: "ai"; text: string; tool?: ToolCall | null; decided?: "done" | "declined" | "failed"; note?: string }
  | { from: "system"; text: string };

const QUICK: { label: string; icon: typeof Brain; page: PageId }[] = [
  { label: "Create Captions", icon: MessageSquareText, page: "caption-studio" },
  { label: "Suggest B-Roll", icon: Clapperboard, page: "b-roll" },
  { label: "Generate Motion Idea", icon: Sparkles, page: "motion-graphics" },
  { label: "Edit with AI", icon: Wand2, page: "ai-editing" },
];

const TOOL_LABEL: Record<string, (a: Record<string, unknown>) => string> = {
  create_project: (a) => `Create project “${a.name}”`,
  set_performance_mode: (a) => `Switch performance mode to ${a.mode}`,
};

/** A soft two-note chime (synthesised, no file) when the AI answers. */
let chimeCtx: AudioContext | null = null;
function playChime() {
  try {
    chimeCtx ??= new AudioContext();
    const ctx = chimeCtx, t0 = ctx.currentTime + 0.01;
    const out = ctx.createGain();
    out.gain.value = 0.18;
    out.connect(ctx.destination);
    ([[880, 0], [1318.5, 0.11]] as const).forEach(([f, d]) => {        // A5 → E6, bell-like
      for (const [mult, amp] of [[1, 1], [2.01, 0.25], [3.02, 0.08]] as const) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine"; o.frequency.value = f * mult;
        g.gain.setValueAtTime(0, t0 + d);
        g.gain.linearRampToValueAtTime(amp, t0 + d + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.9);
        o.connect(g).connect(out);
        o.start(t0 + d); o.stop(t0 + d + 0.95);
      }
    });
  } catch { /* no audio device */ }
}

export function AIPanel() {
  const { userName, go, notify, refresh } = useApp();
  const { data: ai, reload } = useEngineData(Engine.aiStatus, [], 4000);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [starting, setStarting] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const online = !!ai?.online;

  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, thinking]);

  const history = (list: Msg[]) =>
    list.filter((m) => m.from !== "system").slice(-12)
      .map((m) => ({ role: m.from === "user" ? "user" as const : "assistant" as const, content: m.text || "(action)" }));

  const send = async () => {
    const text = input.trim();
    if (!text || thinking) return;
    setInput("");
    const next: Msg[] = [...msgs, { from: "user", text }];
    setMsgs(next);
    if (!online) {
      // Nothing is running: say so instead of inventing an answer.
      setMsgs([...next, { from: "system", text: ai?.reason ?? "The AI assistant is not running." }]);
      return;
    }
    setThinking(true);
    try {
      const r = await Engine.chat(history(next));
      const nav = r.tool_call?.result?.ui_action as { navigate?: PageId } | undefined;
      if (nav?.navigate) go(nav.navigate);
      if (r.tool_call?.result && !nav) refresh();
      setMsgs((m) => [...m, { from: "ai", text: r.reply, tool: r.tool_call }]);
      playChime();
    } catch (e) {
      setMsgs((m) => [...m, { from: "system", text: `AI error: ${e instanceof Error ? e.message : e}` }]);
    } finally {
      setThinking(false);
    }
  };

  const decide = async (i: number, yes: boolean) => {
    const m = msgs[i];
    if (m.from !== "ai" || !m.tool) return;
    if (!yes) { setMsgs((l) => l.map((x, k) => (k === i ? { ...m, decided: "declined" } : x))); return; }
    try {
      await Engine.runTool(m.tool.name, m.tool.arguments);
      setMsgs((l) => l.map((x, k) => (k === i ? { ...m, decided: "done" } : x)));
      refresh();
      notify(`Done: ${TOOL_LABEL[m.tool.name]?.(m.tool.arguments) ?? m.tool.name}`, "success");
    } catch (e) {
      setMsgs((l) => l.map((x, k) => (k === i ? { ...m, decided: "failed", note: e instanceof Error ? e.message : String(e) } : x)));
    }
  };

  const startAi = async () => {
    setStarting(true);
    try { await Engine.llmStart(); } catch (e) { notify(`Could not start AI: ${e instanceof Error ? e.message : e}`, "error"); }
    finally { setStarting(false); reload(); }
  };

  const loading = ai?.state === "starting" || starting;
  const [stopping, setStopping] = useState(false);
  const toggleAi = async () => {
    if (loading || stopping || !ai) return;
    if (online) {
      setStopping(true);
      try { await Engine.llmStop(); } catch (e) { notify(e instanceof Error ? e.message : String(e), "error"); } finally { setStopping(false); reload(); }
    } else if (ai.can_start) startAi();
    else go("ai-models");
  };
  const on = online || loading;

  return (
    <aside className="glass h-full flex flex-col p-5 gap-4 min-h-0">
      <div className="flex items-center gap-3">
        <div className="grid place-items-center w-14 h-14 rounded-full border-2 border-fuchsia-400/60"
          style={{ background: "radial-gradient(circle, rgba(192,38,211,.45), rgba(124,58,237,.25))" }}>
          <Brain size={28} className="text-fuchsia-300" />
        </div>
        <div className="min-w-0">
          <div className="text-lg font-semibold">SX AI Assistant</div>
          <div className="flex items-center gap-2 text-sm text-muted">
            <span className={`w-2.5 h-2.5 rounded-full ${online ? "bg-ok" : loading ? "bg-amber-400 animate-pulse" : "bg-faint"}`} />
            <span className="truncate">{ai === null ? "Checking…" : stopping ? "Stopping…" : online ? "Online" : loading ? "Starting…" : "Offline"}</span>
          </div>
        </div>
        <button onClick={toggleAi} disabled={!ai || loading || stopping} role="switch" aria-checked={on}
          title={online ? "Turn the AI off (frees memory and the GPU)" : ai?.can_start ? "Turn the AI on" : "Install an AI model first"}
          className={`ml-auto shrink-0 relative w-[76px] h-9 rounded-full border transition-all duration-300 disabled:cursor-wait ${on
            ? "border-emerald-400/50 bg-gradient-to-r from-emerald-500/30 to-teal-400/20 shadow-[0_0_16px_rgba(52,211,153,.35)]"
            : "border-line bg-black/30 hover:border-violet-400/60"}`}>
          <span className={`absolute top-1/2 -translate-y-1/2 text-[11px] font-bold tracking-wider transition-all duration-300 ${on ? "left-3 text-emerald-300" : "right-3 text-faint"}`}>{on ? "ON" : "OFF"}</span>
          <span className={`absolute top-1 w-7 h-7 rounded-full grid place-items-center transition-all duration-300 shadow-md ${on ? "left-[44px] bg-emerald-400 text-black" : "left-1 bg-white/90 text-violet-600"}`}>
            {loading || stopping ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} strokeWidth={2.5} />}
          </span>
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto scroll-thin space-y-3 pr-1">
        <div className="rounded-2xl rounded-tl-md px-4 py-3 bg-chip border border-line max-w-[90%]">
          Hi {userName}! 👋<br />How can I help you today?
        </div>
        {!online && ai && !loading && (
          <div className="text-xs text-muted rounded-xl px-3 py-2 border border-dashed border-line space-y-2">
            <div>{ai.reason}</div>
            {ai.can_start
              ? <button onClick={startAi} className="flex items-center gap-2 px-4 h-9 rounded-full grad-accent text-white text-sm font-medium shadow-[0_0_18px_rgba(168,85,247,.45)] hover:brightness-110 transition"><Power size={15} /> Start AI</button>
              : <button onClick={() => go("ai-models")} className="flex items-center gap-1.5 text-violet-300 hover:text-violet-200"><Boxes size={13} /> Open AI Model Manager</button>}
          </div>
        )}
        {loading && <div className="text-xs text-muted flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading the AI model into memory…</div>}

        {msgs.length === 0 && (
          <div className="space-y-2.5 pt-1">
            {QUICK.map(({ label, icon: Icon, page }) => (
              <button key={label} onClick={() => go(page)}
                className="w-full flex items-center gap-4 rounded-2xl px-5 py-3.5 bg-chip border border-line text-left hover:brightness-125 transition">
                <Icon size={20} className="text-violet-400" /> <span className="font-medium">{label}</span>
              </button>
            ))}
          </div>
        )}

        {msgs.map((m, i) => m.from === "user" ? (
          <div key={i} className="ml-auto rounded-2xl px-4 py-2.5 text-sm max-w-[90%] grad-accent text-white whitespace-pre-wrap">{m.text}</div>
        ) : m.from === "system" ? (
          <div key={i} className="rounded-xl px-3 py-2 text-xs text-muted border border-dashed border-line">{m.text}</div>
        ) : (
          <div key={i} className="rounded-2xl rounded-tl-md px-4 py-2.5 text-sm max-w-[92%] bg-chip border border-line space-y-2">
            {m.text && <div className="whitespace-pre-wrap">{m.text}</div>}
            {m.tool && !m.tool.valid && <div className="text-xs text-amber-400">The AI suggested an action that SX Studio rejected: {m.tool.error}</div>}
            {m.tool?.valid && m.tool.needs_confirmation && (
              <div className="rounded-xl border border-violet-400/40 bg-violet-500/10 px-3 py-2">
                <div className="text-xs text-muted">Action</div>
                <div className="font-medium">{TOOL_LABEL[m.tool.name]?.(m.tool.arguments) ?? m.tool.name}</div>
                {!m.decided ? (
                  <div className="flex gap-2 mt-2">
                    <button onClick={() => decide(i, true)} className="flex items-center gap-1 px-3 py-1 rounded-full grad-accent text-white text-xs"><Check size={13} /> Confirm</button>
                    <button onClick={() => decide(i, false)} className="flex items-center gap-1 px-3 py-1 rounded-full bg-chip border border-line text-xs"><X size={13} /> Cancel</button>
                  </div>
                ) : (
                  <div className={`text-xs mt-1 ${m.decided === "done" ? "text-ok" : m.decided === "failed" ? "text-red-400" : "text-faint"}`}>
                    {m.decided === "done" ? "Done ✓" : m.decided === "failed" ? `Failed: ${m.note}` : "Cancelled"}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        {thinking && <div className="text-xs text-muted flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Thinking…</div>}
        <div ref={end} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); send(); }}
        className="flex items-center gap-2 rounded-full border border-line bg-chip pl-4 pr-1.5 h-14">
        <Sparkles size={18} className="text-muted" />
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={online ? "Ask anything… (বাংলাতেও লিখতে পারেন)" : "Ask anything…"}
          className="flex-1 bg-transparent outline-none focus-visible:outline-none! text-[15px] placeholder:text-faint" maxLength={4000} />
        <button type="submit" title="Send" disabled={!input.trim() || thinking}
          className="grid place-items-center w-11 h-11 rounded-full grad-accent text-white disabled:opacity-50">
          <Send size={18} />
        </button>
      </form>
    </aside>
  );
}
