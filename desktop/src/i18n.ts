import { useApp } from "./stores/app";

/** Bangla names for the menu and the main labels. English is the text already in the code. */
const BN: Record<string, string> = {
  dashboard: "ড্যাশবোর্ড", "caption-studio": "ক্যাপশন স্টুডিও", "srt-editor": "SRT এডিটর", "silence-cut": "নীরবতা ও কাট",
  "auto-cut": "অটো কাট", "text-animation": "টেক্সট অ্যানিমেশন", "motion-graphics": "মোশন গ্রাফিক্স", "audio-studio": "অডিও স্টুডিও",
  "voice-studio": "ভয়েস স্টুডিও", "sound-effects": "সাউন্ড ইফেক্ট", "b-roll": "বি-রোল সহকারী", "cut-detection": "কাট শনাক্তকরণ",
  "carousel-3d": "3D ক্যারোসেল", typography: "ফন্ট ও টাইপোগ্রাফি", "ai-engineering": "AI ইঞ্জিনিয়ারিং সহকারী",
  "ai-editing": "AI এডিটিং সহকারী", "sx-ai": "SX AI সহকারী", "ai-models": "AI মডেল ম্যানেজার", "font-manager": "ফন্ট ম্যানেজার",
  "render-export": "রেন্ডার ও এক্সপোর্ট", projects: "প্রজেক্ট", templates: "টেমপ্লেট", assets: "অ্যাসেট", settings: "সেটিংস",
  "AI Creative Studio": "AI ক্রিয়েটিভ স্টুডিও", Soon: "শীঘ্রই", Collapse: "ছোট করুন", Projects: "প্রজেক্ট", Templates: "টেমপ্লেট",
  Assets: "অ্যাসেট", "Search tools, templates, assets...": "টুল, টেমপ্লেট, অ্যাসেট খুঁজুন...", Refresh: "রিফ্রেশ",
  "Welcome back,": "আবার স্বাগতম,", "Your Creative World. Powered by AI.": "আপনার ক্রিয়েটিভ জগৎ, AI-চালিত।",
  "Start New Project": "নতুন প্রজেক্ট", "Watch Tutorial": "টিউটোরিয়াল দেখুন", "Creative Growth": "ক্রিয়েটিভ অগ্রগতি",
  "Creative Modules": "ক্রিয়েটিভ মডিউল", Statistics: "পরিসংখ্যান", "Recent Projects": "সাম্প্রতিক প্রজেক্ট",
  "System Pulse": "সিস্টেম পালস", "Studio Cube": "স্টুডিও কিউব", "View All": "সব দেখুন",
};

export function useT() {
  const lang = useApp((s) => s.lang);
  return (en: string, key?: string) => (lang === "bn" ? BN[key ?? en] ?? en : en);
}
