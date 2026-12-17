import { useApp } from "./stores/app";

/** Bangla names for the menu and the main labels. English is the text already in the code. */
const BN: Record<string, string> = {
  dashboard: "ড্যাশবোর্ড", "caption-studio": "ক্যাপশন স্টুডিও", "srt-editor": "SRT এডিটর", "silence-cut": "নীরবতা ও কাট",
  "auto-cut": "অটো কাট", "text-animation": "টেক্সট অ্যানিমেশন", "motion-graphics": "মোশন গ্রাফিক্স", "audio-studio": "অডিও স্টুডিও",
  "voice-studio": "ভয়েস স্টুডিও", "sound-effects": "সাউন্ড ইফেক্ট", "b-roll": "বি-রোল সহকারী", "cut-detection": "কাট শনাক্তকরণ",
  "carousel-3d": "3D ক্যারোসেল", typography: "ফন্ট ও টাইপোগ্রাফি", "ai-engineering": "AI ইঞ্জিনিয়ারিং সহকারী",
  "ai-editing": "AI এডিটিং সহকারী", "sx-ai": "SX AI সহকারী", "ai-models": "AI মডেল ম্যানেজার", "download-library": "ডাউনলোড লাইব্রেরি", "font-manager": "ফন্ট ম্যানেজার",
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

/* ---------- every screen: the visible English text is shown in Bangla when Bangla is chosen ---------- */
import { BN_PATTERNS, BN_UI } from "./i18n-bn";
const ALL: Record<string, string> = { ...BN_UI, ...Object.fromEntries(Object.entries(BN).filter(([k]) => /[A-Z ]/.test(k))) };
const ATTRS = ["placeholder", "title", "aria-label"];
const textOrig = new WeakMap<Text, { en: string; bn: string }>();
const attrOrig = new WeakMap<Element, Record<string, { en: string; bn: string }>>();
const skip = (el: Element | null) => !!el?.closest("textarea, input, [contenteditable='true'], [data-no-translate], script, style");

function doText(n: Text, bn: boolean) {
  const v = n.nodeValue ?? "";
  const seen = textOrig.get(n);
  if (!bn) { if (seen && v === seen.bn) n.nodeValue = seen.en; return; }
  if (seen && v === seen.bn) return;
  const key = v.trim();
  let tr = key && ALL[key];
  if (key && !tr) for (const [re, bnText] of BN_PATTERNS) if (re.test(key)) { tr = key.replace(re, bnText); break; }
  if (key && !tr && key.includes(", ")) { const parts = key.split(", "); if (parts.every((x) => ALL[x])) tr = parts.map((x) => ALL[x]).join(", "); }
  if (!tr || skip(n.parentElement)) return;
  // an <option> without a value uses its text as the value: keep the English value so the tool still gets it
  const opt = n.parentElement;
  if (opt?.tagName === "OPTION" && !opt.hasAttribute("value")) opt.setAttribute("value", v);
  const out = v.replace(key, tr);
  textOrig.set(n, { en: v, bn: out });
  n.nodeValue = out;
}
function doAttrs(el: Element, bn: boolean) {
  const rec = attrOrig.get(el) ?? {};
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v == null) continue;
    const seen = rec[a];
    if (!bn) { if (seen && v === seen.bn) el.setAttribute(a, seen.en); continue; }
    if (seen && v === seen.bn) continue;
    const tr = ALL[v.trim()];
    if (tr) { rec[a] = { en: v, bn: tr }; el.setAttribute(a, tr); attrOrig.set(el, rec); }
  }
}
function walk(root: Node, bn: boolean) {
  if (root.nodeType === 3) { doText(root as Text, bn); return; }
  if (root.nodeType !== 1 || skip(root as Element)) return;
  doAttrs(root as Element, bn);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeType === 3 ? doText(n as Text, bn) : doAttrs(n as Element, bn);
}

/** Call once at start-up. Follows the language switch in the top bar. */
export function startPageTranslation() {
  let bn = useApp.getState().lang === "bn";
  const obs = new MutationObserver((ms) => {
    if (!bn) return;
    for (const m of ms) {
      if (m.type === "characterData") doText(m.target as Text, true);
      else if (m.type === "attributes") doAttrs(m.target as Element, true);
      else m.addedNodes.forEach((n) => walk(n, true));
    }
  });
  obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  walk(document.body, bn);
  useApp.subscribe((s) => { const now = s.lang === "bn"; if (now !== bn) { bn = now; walk(document.body, bn); } });
}
