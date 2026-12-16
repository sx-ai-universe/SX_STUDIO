import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PageId } from "../modules/registry";

export type Notice = { id: number; text: string; kind: "info" | "success" | "error"; at: number; read: boolean };

type AppState = {
  page: PageId;
  theme: "dark" | "light";
  sidebarCollapsed: boolean;
  aiPanelOpen: boolean;
  userName: string;
  autoFolded: boolean; // the sidebar/AI panel were folded because the screen is small
  lang: "en" | "bn";
  setLang: (l: "en" | "bn") => void;
  notices: Notice[];
  dataVersion: number; // bump to make panels reload engine data
  newProjectOpen: boolean;
  searchOpen: boolean;
  go: (p: PageId) => void;
  /** Pages visited before / after the current one (Back and Forward, like a web browser). */
  backStack: PageId[];
  fwdStack: PageId[];
  goBack: () => void;
  goForward: () => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  toggleAiPanel: () => void;
  setUserName: (n: string) => void;
  notify: (text: string, kind?: Notice["kind"]) => void;
  markNoticesRead: () => void;
  clearNotices: () => void;
  refresh: () => void;
  setNewProjectOpen: (v: boolean) => void;
  setSearchOpen: (v: boolean) => void;
  favoriteFonts: string[];
  toggleFavoriteFont: (id: string) => void;
};

export const useApp = create<AppState>()(
  persist(
    (set) => ({
      page: "dashboard",
      theme: "dark",
      sidebarCollapsed: false,
      aiPanelOpen: true,
      userName: "Sakib",
      lang: "en",
      autoFolded: false,
      setLang: (lang) => set({ lang }),
      notices: [],
      dataVersion: 0,
      newProjectOpen: false,
      searchOpen: false,
      backStack: [],
      fwdStack: [],
      go: (page) => set((s) => (page === s.page ? {} : { page, backStack: [...s.backStack, s.page].slice(-50), fwdStack: [] })),
      goBack: () => set((s) => {
        if (!s.backStack.length) return {};
        const page = s.backStack[s.backStack.length - 1];
        return { page, backStack: s.backStack.slice(0, -1), fwdStack: [s.page, ...s.fwdStack].slice(0, 50) };
      }),
      goForward: () => set((s) => {
        if (!s.fwdStack.length) return {};
        const [page, ...rest] = s.fwdStack;
        return { page, fwdStack: rest, backStack: [...s.backStack, s.page].slice(-50) };
      }),
      toggleTheme: () => set((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      toggleAiPanel: () => set((s) => ({ aiPanelOpen: !s.aiPanelOpen })),
      setUserName: (userName) => set({ userName }),
      notify: (text, kind = "info") =>
        set((s) => ({ notices: [{ id: Date.now() + Math.random(), text, kind, at: Date.now(), read: false }, ...s.notices].slice(0, 50) })),
      markNoticesRead: () => set((s) => ({ notices: s.notices.map((n) => ({ ...n, read: true })) })),
      clearNotices: () => set({ notices: [] }),
      refresh: () => set((s) => ({ dataVersion: s.dataVersion + 1 })),
      setNewProjectOpen: (newProjectOpen) => set({ newProjectOpen }),
      setSearchOpen: (searchOpen) => set({ searchOpen }),
      favoriteFonts: [],
      toggleFavoriteFont: (id) => set((s) => ({
        favoriteFonts: s.favoriteFonts.includes(id) ? s.favoriteFonts.filter((x) => x !== id) : [...s.favoriteFonts, id],
      })),
    }),
    {
      name: "sx-studio-ui",
      // Only preferences are remembered between sessions.
      partialize: (s) => ({ page: s.page, theme: s.theme, sidebarCollapsed: s.sidebarCollapsed, aiPanelOpen: s.aiPanelOpen, userName: s.userName, lang: s.lang, autoFolded: s.autoFolded, favoriteFonts: s.favoriteFonts }),
    },
  ),
);
