import { Clock } from "lucide-react";
import { Panel } from "../components/ui";
import type { ModuleDef } from "../modules/registry";

/** Honest placeholder: says what the module will do and when, instead of showing fake controls. */
export function ComingSoon({ m }: { m: ModuleDef }) {
  const Icon = m.icon;
  return (
    <Panel>
      <div className="flex items-start gap-5">
        <div className="grid place-items-center w-16 h-16 rounded-2xl grad-accent text-white shrink-0"><Icon size={30} /></div>
        <div className="flex-1">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold">{m.label}</h1>
            <span className="inline-flex items-center gap-1 text-xs rounded-full px-2.5 py-1 bg-amber-500/15 text-amber-400 border border-amber-500/30">
              <Clock size={12} /> Coming Soon · Phase {m.phase}
            </span>
          </div>
          <p className="text-muted mt-1">{m.description}</p>
          <h2 className="font-semibold mt-6 mb-2">What this module will do</h2>
          <ul className="space-y-1.5">
            {m.features.map((f) => <li key={f} className="flex gap-2 text-muted"><span className="text-violet-400">•</span>{f}</li>)}
          </ul>
          <p className="text-xs text-faint mt-6">This module is not built yet. Nothing here pretends to work — see docs/MODULE_STATUS.md for progress.</p>
        </div>
      </div>
    </Panel>
  );
}
