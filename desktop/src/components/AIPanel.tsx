import { Brain, Clapperboard, MessageSquareText, Send, Sparkles, Wand2 } from "lucide-react";
import { useState } from "react";
import { useEngineData } from "../hooks/useEngineData";
import { Engine } from "../services/engine";
import { useApp } from "../stores/app";
import type { PageId } from "../modules/registry";

type Msg = { from: "user" | "system"; text: string };

const QUICK: { label: string; icon: typeof Brain; page: PageId }[] = [
  { label: "Create Captions", icon: MessageSquareText, page: "caption-studio" },
  { label: "Suggest B-Roll", icon: Clapperboard, page: "b-roll" },
  { label: "Generate Motion Idea", icon: Sparkles, page: "motion-graphics" },
  { label: "Edit with AI", icon: Wand2, page: "ai-editing" },
];

export function AIPanel() {
  const { userName, go } = useApp();
  const { data: ai } = useEngineData(Engine.aiStatus, [], 15000);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const online = !!ai?.online;

  const send = () => {
    const text = input.trim();
    if (!text) return;
    setInput("");
    // No AI model is connected yet: say so plainly instead of inventing an answer.
    setMsgs((m) => [...m, { from: "user", text },
      { from: "system", text: online
          ? "A local model is running, but SX command handling arrives in Phase 9. Your message was not processed."
          : ai?.reason ?? "The AI assistant is not connected yet." }]);
  };

  return (
    <aside className="glass h-full flex flex-col p-5 gap-4 min-h-0">
      <div className="flex items-center gap-3">
        <div className="grid place-items-center w-14 h-14 rounded-full border-2 border-fuchsia-400/60"
          style={{ background: "radial-gradient(circle, rgba(192,38,211,.45), rgba(124,58,237,.25))" }}>
          <Brain size={28} className="text-fuchsia-300" />
        </div>
        <div>
          <div className="text-lg font-semibold">SX AI Assistant</div>
          <div className="flex items-center gap-2 text-sm text-muted">
            <span className={`w-2.5 h-2.5 rounded-full ${online ? "bg-ok" : "bg-faint"}`} />
            {ai === null ? "Checking…" : online ? `Online · ${ai.models[0]}` : "Offline"}
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto scroll-thin space-y-3 pr-1">
        <div className="rounded-2xl rounded-tl-md px-4 py-3 bg-chip border border-line max-w-[90%]">
          Hi {userName}! 👋<br />How can I help you today?
        </div>
        {!online && ai && (
          <div className="text-xs text-muted rounded-xl px-3 py-2 border border-dashed border-line">{ai.reason}</div>
        )}

        <div className="space-y-2.5 pt-1">
          {QUICK.map(({ label, icon: Icon, page }) => (
            <button key={label} onClick={() => go(page)}
              className="w-full flex items-center gap-4 rounded-2xl px-5 py-3.5 bg-chip border border-line text-left hover:brightness-125 transition">
              <Icon size={20} className="text-violet-400" /> <span className="font-medium">{label}</span>
            </button>
          ))}
        </div>

        {msgs.map((m, i) => (
          <div key={i} className={`rounded-2xl px-4 py-2.5 text-sm max-w-[90%] ${m.from === "user" ? "ml-auto grad-accent text-white" : "bg-chip border border-line text-muted"}`}>
            {m.text}
          </div>
        ))}
      </div>

      <form onSubmit={(e) => { e.preventDefault(); send(); }}
        className="flex items-center gap-2 rounded-full border border-line bg-chip pl-4 pr-1.5 h-14">
        <Sparkles size={18} className="text-muted" />
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask anything…"
          className="flex-1 bg-transparent outline-none text-[15px] placeholder:text-faint" />
        <button type="submit" title="Send" disabled={!input.trim()}
          className="grid place-items-center w-11 h-11 rounded-full grad-accent text-white disabled:opacity-50">
          <Send size={18} />
        </button>
      </form>
    </aside>
  );
}
