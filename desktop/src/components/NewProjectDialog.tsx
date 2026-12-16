import { useEffect, useState } from "react";
import { Engine, type ProjectType } from "../services/engine";
import { useApp } from "../stores/app";
import { Dialog, ErrorNote, GhostButton, PrimaryButton } from "./ui";

const TYPES: { id: ProjectType; label: string }[] = [
  { id: "video_editing", label: "Video Editing" },
  { id: "captions", label: "Caption Studio" },
  { id: "motion_graphics", label: "Motion Graphics" },
  { id: "auto_cut", label: "Auto Cut" },
  { id: "audio", label: "Audio Studio" },
];

export function NewProjectDialog() {
  const { newProjectOpen, setNewProjectOpen, refresh, notify } = useApp();
  const [name, setName] = useState("");
  const [type, setType] = useState<ProjectType>("video_editing");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!newProjectOpen) return;
    setName(""); setType("video_editing"); setError(null);
    // suggest the next free number: Project 1, Project 2, Project 3 …
    Engine.projects(500).then((ps) => {
      const used = ps.map((p) => /^Project (\d+)$/i.exec(p.name.trim())?.[1]).filter(Boolean).map(Number);
      const n = used.length ? Math.max(...used) + 1 : ps.length + 1;
      setName((cur) => cur || `Project ${n}`);
    }).catch(() => setName((cur) => cur || "Project 1"));
  }, [newProjectOpen]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await Engine.createProject(name, type);
      notify(`Project “${p.name}” created`, "success");
      refresh();
      setNewProjectOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={newProjectOpen} onClose={() => setNewProjectOpen(false)} title="Start New Project">
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) create(); }} className="space-y-4">
        <label className="block">
          <span className="text-sm text-muted">Project name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200}
            placeholder="যেমন: বাংলা ভ্লগ — পর্ব ১"
            className="mt-1 w-full rounded-xl bg-chip border border-line px-4 h-11 outline-none focus:border-violet-400" />
        </label>
        <div>
          <span className="text-sm text-muted">Project type</span>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {TYPES.map((t) => (
              <button type="button" key={t.id} onClick={() => setType(t.id)}
                className={`rounded-xl px-3 py-2 text-sm border text-left ${type === t.id ? "border-violet-400 bg-violet-500/15" : "border-line bg-chip"}`}>
                {t.label}
              </button>
            ))}
          </div>
        </div>
        {error && <ErrorNote message={error} />}
        <div className="flex justify-end gap-2 pt-2">
          <GhostButton type="button" onClick={() => setNewProjectOpen(false)}>Cancel</GhostButton>
          <PrimaryButton type="submit" disabled={!name.trim() || busy}>{busy ? "Creating…" : "Create Project"}</PrimaryButton>
        </div>
      </form>
    </Dialog>
  );
}
