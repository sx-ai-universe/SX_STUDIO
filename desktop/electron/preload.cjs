// Exposes a tiny, fixed API to the UI. No Node.js access reaches the page.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("sx", {
  isDesktop: true,
  getEngine: () => ipcRenderer.invoke("sx:get-engine"),
  appVersion: () => ipcRenderer.invoke("sx:app-version"),
  pickMedia: () => ipcRenderer.invoke("sx:pick-media"),
  openUserFontsFolder: () => ipcRenderer.invoke("sx:open-user-fonts"),
  pickFiles: () => ipcRenderer.invoke("sx:pick-files"),
  pickFolder: () => ipcRenderer.invoke("sx:pick-folder"),
  // Real path of a file dropped onto the window (drag & drop import).
  pathForFile: (file) => webUtils.getPathForFile(file),
  showInFolder: (p) => ipcRenderer.invoke("sx:show-in-folder", p),
  onEngineStatus: (cb) => {
    const handler = (_e, status) => cb(status);
    ipcRenderer.on("sx:engine-status", handler);
    return () => ipcRenderer.removeListener("sx:engine-status", handler);
  },
});
