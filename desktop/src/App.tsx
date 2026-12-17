import { motion } from "framer-motion";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { AIPanel } from "./components/AIPanel";
import { NewProjectDialog } from "./components/NewProjectDialog";
import { SearchPalette } from "./components/SearchPalette";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { moduleById } from "./modules/registry";
import { ComingSoon } from "./pages/ComingSoon";
import { AIModels } from "./pages/AIModels";
import { DownloadLibrary } from "./pages/DownloadLibrary";
import { Assets } from "./pages/Assets";
import { CaptionStudio } from "./pages/CaptionStudio";
import { SilenceCut } from "./pages/SilenceCut";
import { AudioStudio } from "./pages/AudioStudio";
import { SoundEffects } from "./pages/SoundEffects";
import { VoiceStudio } from "./pages/VoiceStudio";
import { AutoCut } from "./pages/AutoCut";
import { TextAnimation } from "./pages/TextAnimation";
import { MotionGraphics } from "./pages/MotionGraphics";
import { Templates } from "./pages/Templates";
import { Dashboard } from "./pages/Dashboard";
import { FontManager } from "./pages/FontManager";
import { Typography } from "./pages/Typography";
import { Help } from "./pages/Help";
import { Projects } from "./pages/Projects";
import { Settings } from "./pages/Settings";
import { connect } from "./services/engine";
import { clearFieldHistory, installFieldHistory } from "./lib/fieldHistory";
import { installWorkClock } from "./lib/workClock";
import { PageGuard } from "./components/PageGuard";
import { useApp } from "./stores/app";

function Page() {
  const page = useApp((s) => s.page);
  if (page === "dashboard") return <Dashboard />;
  if (page === "projects") return <Projects />;
  if (page === "settings") return <Settings />;
  if (page === "help") return <Help />;
  if (page === "typography") return <Typography />;
  if (page === "font-manager") return <FontManager />;
  if (page === "ai-models") return <AIModels />;
  if (page === "download-library") return <DownloadLibrary />;
  if (page === "assets") return <Assets />;
  if (page === "caption-studio") return <CaptionStudio key="captions" mode="captions" />;
  if (page === "silence-cut") return <SilenceCut />;
  if (page === "audio-studio") return <AudioStudio />;
  if (page === "voice-studio") return <VoiceStudio />;
  if (page === "sound-effects") return <SoundEffects />;
  if (page === "auto-cut") return <AutoCut />;
  if (page === "text-animation") return <TextAnimation />;
  if (page === "motion-graphics") return <MotionGraphics />;
  if (page === "templates") return <Templates />;
  if (page === "srt-editor") return <CaptionStudio key="srt" mode="srt" />;
  const m = moduleById(page);
  return m ? <ComingSoon m={m} /> : <Dashboard />;
}

export default function App() {
  const { theme, page, aiPanelOpen, toggleAiPanel, setNewProjectOpen, notify, go } = useApp();
  const [engineError, setEngineError] = useState<string | null>(null);

  useEffect(() => { document.documentElement.classList.toggle("dark", theme === "dark"); }, [theme]);

  useEffect(() => {
    connect().catch((e) => { setEngineError(e.message); notify(`SX Engine: ${e.message}`, "error"); });
  }, [notify]);

  // Small screens (laptops): give the page room by folding the sidebar and hiding the AI panel.
  // Wide screens get both back. Runs on start and whenever the window/monitor size changes.
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1599px)");
    // Only undo what this did itself, so the user's own choices on a wide screen stay as they set them.
    const apply = () => {
      if (mq.matches) useApp.setState({ sidebarCollapsed: true, aiPanelOpen: false, autoFolded: true });
      else if (useApp.getState().autoFolded) useApp.setState({ sidebarCollapsed: false, aiPanelOpen: true, autoFolded: false });
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // Undo / Redo of field changes in every tool; a tool's history ends when it is left
  useEffect(() => { installFieldHistory(); installWorkClock(); }, []);
  useEffect(() => { clearFieldHistory(); }, [page]);

  // Ctrl+N: new project
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.ctrlKey && e.key.toLowerCase() === "n") { e.preventDefault(); setNewProjectOpen(true); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [setNewProjectOpen]);

  // Editors that need the whole window: they fill the height and the AI panel steps aside.
  const full = page === "caption-studio" || page === "srt-editor" || page === "motion-graphics";
  return (
    <div className="h-full flex">
      <Sidebar />
      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar />
        {engineError && (
          <div className="mx-6 mb-2 text-sm rounded-xl px-4 py-2 bg-red-500/10 text-red-400 border border-red-500/20">
            SX Engine is not connected: {engineError}
          </div>
        )}
        <div className={`flex-1 min-h-0 flex gap-5 pb-5 pt-2 ${full ? "px-4" : "px-6"}`}>
          <main className={`flex-1 min-w-0 scroll-thin ${full ? "overflow-y-auto xl:overflow-hidden" : "overflow-y-auto pr-1"}`}>
            {/* fade in only: an exit animation kept the old page alive while the new one was built inside it too,
                so every switch built the next page twice and a quick second click could land on the wrong page */}
            <motion.div key={page} className={full ? "xl:h-full" : page === "dashboard" ? "min-h-full flex flex-col fit:h-full" : undefined} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.15 }}>
              <PageGuard key={page} onHome={() => go("dashboard")}><Page /></PageGuard>
            </motion.div>
          </main>
          {aiPanelOpen && !full && <div className="w-[340px] shrink-0 hidden lg:block"><AIPanel /></div>}
        </div>
      </div>
      {!full && <button onClick={toggleAiPanel} title={aiPanelOpen ? "Hide AI panel" : "Show AI panel"}
        className="fixed right-2 bottom-2 p-1.5 rounded-lg text-faint hover:text-fg hover:bg-chip hidden lg:block">
        {aiPanelOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
      </button>}
      <NewProjectDialog />
      <SearchPalette />
    </div>
  );
}
