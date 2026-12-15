import { Check, FolderOpen, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Dialog, EmptyState, ErrorNote, GhostButton, Panel, PrimaryButton, timeAgo } from "../components/ui";
import { useEngineData } from "../hooks/useEngineData";
import { Engine, type Project } from "../services/engine";
import { useApp } from "../stores/app";

export function Projects() {
  const { setNewProjectOpen, refresh, notify } = useApp();
  const { data, error, loading } = useEngineData(() => Engine.projects());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [toDelete, setToDelete] = useState<Project | null>(null);
  const [opError, setOpError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setOpError(null);
    try { await fn(); notify(ok, "success"); refresh(); }
    catch (e) { setOpError(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <Panel title="Projects" action={<PrimaryButton onClick={() => setNewProjectOpen(true)}><Plus size={16} /> New Project</PrimaryButton>}>
      {opError && <div className="mb-3"><ErrorNote message={opError} /></div>}
      {error ? <ErrorNote message={error} /> : loading ? <p className="text-muted text-sm">Loading…</p> : !data?.length ? (
        <EmptyState icon={<FolderOpen size={40} />} title="No projects yet" text="Create your first project to get started." />
      ) : (
        <table className="w-full text-left">
          <thead className="text-sm text-muted">
            <tr><th className="py-2 font-medium">Name</th><th className="font-medium">Type</th><th className="font-medium">Status</th><th className="font-medium">Last modified</th><th /></tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td className="py-3 pr-4">
                  {editing === p.id ? (
                    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) run(() => Engine.updateProject(p.id, { name: draft }), "Project renamed").then(() => setEditing(null)); }}>
                      <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={200}
                        className="flex-1 rounded-lg bg-chip border border-line px-3 h-9 outline-none" />
                      <button type="submit" title="Save" className="p-2 rounded-lg hover:bg-chip"><Check size={16} /></button>
                      <button type="button" title="Cancel" onClick={() => setEditing(null)} className="p-2 rounded-lg hover:bg-chip"><X size={16} /></button>
                    </form>
                  ) : <span className="font-medium">{p.name}</span>}
                </td>
                <td className="text-muted">{p.type_label}</td>
                <td>
                  <select value={p.status} onChange={(e) => run(() => Engine.updateProject(p.id, { status: e.target.value as Project["status"] }), "Status updated")}
                    className="bg-chip border border-line rounded-lg px-2 py-1 text-sm outline-none">
                    <option value="draft">Draft</option><option value="completed">Completed</option><option value="archived">Archived</option>
                  </select>
                </td>
                <td className="text-muted text-sm" title={new Date(p.updated_at).toLocaleString()}>{timeAgo(p.updated_at)}</td>
                <td className="text-right whitespace-nowrap">
                  <button title="Rename" onClick={() => { setEditing(p.id); setDraft(p.name); }} className="p-2 rounded-lg hover:bg-chip"><Pencil size={16} /></button>
                  <button title="Delete" onClick={() => setToDelete(p)} className="p-2 rounded-lg hover:bg-chip text-red-400"><Trash2 size={16} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-xs text-faint mt-4">Opening a project into an editing workspace arrives with the editing modules (Phase 7).</p>

      <Dialog open={!!toDelete} onClose={() => setToDelete(null)} title="Delete project?">
        <p className="text-muted">“{toDelete?.name}” will be removed from SX Studio. Your media files on disk are not touched.</p>
        <div className="flex justify-end gap-2 mt-6">
          <GhostButton onClick={() => setToDelete(null)}>Cancel</GhostButton>
          <PrimaryButton onClick={() => { const p = toDelete!; setToDelete(null); run(() => Engine.deleteProject(p.id), `Deleted “${p.name}”`); }}>Delete</PrimaryButton>
        </div>
      </Dialog>
    </Panel>
  );
}
