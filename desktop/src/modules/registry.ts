// One list of every SX Studio module. The sidebar, search and Coming Soon pages all read from it,
// so a module's status is written down in exactly one place.
import {
  AudioLines, Baseline, Box, Boxes, Brain, CaseSensitive, Clapperboard, Cpu, Download, Folder, Home, Images,
  LayoutTemplate, MessageSquareText, Mic, PenTool, ScanLine, Scissors, Settings, Sparkles,
  Subtitles, Type, Upload, Volume2, Workflow, type LucideIcon,
} from "lucide-react";

export type ModuleStatus = "ready" | "planned";

export type ModuleDef = {
  id: string;
  label: string;
  icon: LucideIcon;
  description: string;
  status: ModuleStatus;
  phase: number;
  features: string[];
};

export const MODULES = [
  { id: "dashboard", label: "Dashboard", icon: Home, status: "ready", phase: 2, description: "Overview of your projects and system", features: [] },
  { id: "caption-studio", label: "Caption Studio", icon: MessageSquareText, status: "ready", phase: 7, description: "AI Bangla & English subtitles burned into your video",
    features: ["Bangla / English transcription (Faster-Whisper)", "Word-timed caption lines", "Caption editor with split, merge, undo", "Style presets with your own Bangla fonts", "SRT / VTT export and burn-in (NVENC)"] },
  { id: "srt-editor", label: "Video to SRT & JSON", icon: Subtitles, status: "ready", phase: 7, description: "Video to SRT, JSON and every main subtitle / audio format",
    features: ["Bangla / English transcription from a video", "Export SRT, VTT, JSON, TXT, ASS, CSV, MP3, WAV", "Choose where each file is saved", "Edit, retime, split, merge, search & replace"] },
  { id: "silence-cut", label: "Silence & Cut", icon: Scissors, status: "ready", phase: 7, description: "Find and remove silent parts",
    features: ["Waveform view", "Threshold, padding and minimum-length controls", "Review every cut before applying", "Never changes the original file"] },
  { id: "auto-cut", label: "Auto Cut System", icon: Workflow, status: "ready", phase: 7, description: "Smart editing of pauses, retakes and fillers",
    features: ["Pauses, retakes (phrase said again) and filler sounds from the transcript", "Every cut reviewable with reason and words", "New video or Premiere Pro XML"] },
  { id: "text-animation", label: "Text Animation", icon: Type, status: "ready", phase: 7, description: "Animated Bangla and English captions",
    features: ["Highlight the spoken word (karaoke)", "Word-by-word reveal, pop-in, fade", "Follows Whisper word timings", "Drawn by the Bangla renderer, burned with NVENC"] },
  { id: "motion-graphics", label: "Motion Graphics", icon: PenTool, status: "ready", phase: 7, description: "Lower thirds, titles and social callouts",
    features: ["Animated lower third, title and callout with Bangla text", "Eased in / hold / out keyframes", "Transparent ProRes 4444 or WebM export", "Place on a video as a new file"] },
  { id: "audio-studio", label: "Audio Studio", icon: AudioLines, status: "ready", phase: 7, description: "Clean, mix, master, record and analyse audio",
    features: ["Noise reduction, EQ, de-esser, compressor", "Two-pass loudness (LUFS) normalization", "Original / cleaned A-B preview", "YouTube, podcast, interview, studio presets"] },
  { id: "voice-studio", label: "Voice Studio", icon: Mic, status: "ready", phase: 8, description: "Text-to-speech in Bangla and English",
    features: ["Local and API voice providers", "Speed, pitch and style controls", "Consent-gated custom voices"] },
  { id: "sound-effects", label: "Sound Effects", icon: Volume2, status: "ready", phase: 8, description: "Find, generate, edit and place sound effects",
    features: ["Library with categories, folders, tags and batch processing", "AI sound generator and sound design assistant", "Layer sounds under a video, export stems for Premiere Pro"] },
  { id: "b-roll", label: "B-Roll Assistant", icon: Clapperboard, status: "planned", phase: 8, description: "Transcript-based B-roll suggestions",
    features: ["Keyword and context detection", "Search your own media library", "Every suggestion explains why"] },
  { id: "cut-detection", label: "Cut Detection", icon: ScanLine, status: "planned", phase: 8, description: "Scene and shot boundary detection",
    features: ["Scene change, black and freeze frames", "Scene timeline with thumbnails", "Export markers"] },
  { id: "carousel-3d", label: "3D Carousel", icon: Box, status: "planned", phase: 8, description: "3D image and video carousels",
    features: ["Rotating gallery with depth", "Camera movement and lighting", "Render to video"] },
  { id: "typography", label: "Font & Typography", icon: CaseSensitive, status: "ready", phase: 4, description: "Bangla-safe typography workspace",
    features: ["HarfBuzz shaping for যুক্তাক্ষর, কার, ফলা, রেফ", "Bangla font test panel", "Typography presets"] },
  { id: "ai-engineering", label: "AI Engineering Assistant", icon: Cpu, status: "planned", phase: 9, description: "Diagnostics and troubleshooting",
    features: ["Log and error analysis", "Dependency and GPU checks", "No unrestricted command execution"] },
  { id: "ai-editing", label: "AI Editing Assistant", icon: Sparkles, status: "planned", phase: 9, description: "Editing recommendations",
    features: ["Scene structure and pacing advice", "Caption and B-roll suggestions", "Social format recommendations"] },
  { id: "sx-ai", label: "SX AI Assistant", icon: Brain, status: "planned", phase: 9, description: "Natural-language command center",
    features: ["Bangla and English commands", "Plan → confirm → run → undo", "Validated tool calls only"] },
  { id: "ai-models", label: "AI Model Manager", icon: Boxes, status: "ready", phase: 5, description: "Download, verify and run local AI models",
    features: ["Whisper speech-to-text", "Local language models", "SHA-256 verified downloads"] },
  { id: "download-library", label: "Download Library", icon: Download, status: "ready", phase: 5, description: "Get every AI model and caption font back on a new PC",
    features: ["Recommended AI models", "English caption fonts", "Bangla caption fonts from your GitHub backup"] },
  { id: "font-manager", label: "Font Manager", icon: Baseline, status: "ready", phase: 4, description: "Internal fonts without installing them in Windows",
    features: ["Scans assets/fonts", "Preview, search, favourites", "Glyph coverage validation"] },
  { id: "render-export", label: "Render & Export", icon: Upload, status: "planned", phase: 11, description: "Render queue with NVENC",
    features: ["YouTube / Shorts / Reels / TikTok presets", "NVENC with automatic CPU fallback", "Real progress, cancel and retry"] },
  { id: "projects", label: "Projects", icon: Folder, status: "ready", phase: 2, description: "Create, rename and manage projects", features: [] },
  { id: "templates", label: "Templates", icon: LayoutTemplate, status: "ready", phase: 7, description: "Caption and motion templates",
    features: ["Built-in caption styles and motion graphics (original, free to use)", "Save your own templates", "One click to use in Caption Studio or Motion Graphics"] },
  { id: "assets", label: "Assets", icon: Images, status: "ready", phase: 6, description: "Media library",
    features: ["Import video, audio, images", "FFprobe metadata and thumbnails", "Missing-media relink", "Originals are never moved or changed"] },
  { id: "settings", label: "Settings", icon: Settings, status: "ready", phase: 2, description: "Theme, profile and system information", features: [] },
] as const satisfies readonly ModuleDef[];

export type PageId = (typeof MODULES)[number]["id"] | "help";

export const moduleById = (id: string): ModuleDef | undefined => MODULES.find((m) => m.id === id);
