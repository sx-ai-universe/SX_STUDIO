import { Panel } from "../components/ui";
import { useApp } from "../stores/app";

export function Help() {
  const { setNewProjectOpen, go } = useApp();
  return (
    <Panel title="Getting started with SX Studio">
      <p className="text-muted mb-4">Video tutorials will be added as the editing modules are finished. For now, this short guide covers what already works.</p>
      <ol className="space-y-3 list-decimal pl-5">
        <li><button className="text-violet-400 hover:underline" onClick={() => setNewProjectOpen(true)}>Start a new project</button> — give it a name and choose a type.</li>
        <li>Manage, rename, change status or delete projects in <button className="text-violet-400 hover:underline" onClick={() => go("projects")}>Projects</button>. Deleting never touches your media files.</li>
        <li>Preview any video on the Dashboard with <b>Choose a video to preview</b>.</li>
        <li>Press <kbd className="bg-chip rounded px-1.5">Ctrl</kbd> + <kbd className="bg-chip rounded px-1.5">K</kbd> to search modules and projects.</li>
        <li>See your PC's CPU, GPU, NVENC and FFmpeg status in <button className="text-violet-400 hover:underline" onClick={() => go("settings")}>Settings</button>.</li>
        <li>Switch dark/light theme with the moon button at the top right.</li>
      </ol>
    </Panel>
  );
}
