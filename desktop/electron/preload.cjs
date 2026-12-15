// Exposes a tiny, fixed API to the UI. No Node.js access reaches the page.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sx", {
  isDesktop: true,
  getEngine: () => ipcRenderer.invoke("sx:get-engine"),
  appVersion: () => ipcRenderer.invoke("sx:app-version"),
  pickMedia: () => ipcRenderer.invoke("sx:pick-media"),
  openUserFontsFolder: () => ipcRenderer.invoke("sx:open-user-fonts"),
  onEngineStatus: (cb) => {
    const handler = (_e, status) => cb(status);
    ipcRenderer.on("sx:engine-status", handler);
    return () => ipcRenderer.removeListener("sx:engine-status", handler);
  },
});
