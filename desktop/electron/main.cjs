// SX Studio — Electron main process.
// Creates the window and owns the SX Engine child process.
const { app, BrowserWindow, shell, ipcMain, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const net = require("node:net");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const isDev = !app.isPackaged;
// Started from the SX Studio shortcut (not `npm run dev`): use the built UI in dist/, no Vite server needed.
const useDevServer = isDev && !process.argv.includes("--sx-app");
const APP_ID = "com.sxstudio.desktop";
const ICON = path.join(__dirname, "..", "resources", "icon.ico");
app.setAppUserModelId(APP_ID); // groups the window with the pinned / Start menu shortcut
const ROOT = path.resolve(__dirname, "..", "..");
let engineProc = null;
let engine = { url: null, token: null, port: null, status: "starting", error: null };
let mainWindow = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function findPython() {
  // Dev: the engine's own virtual environment.
  const venv = path.join(ROOT, "engine", ".venv", "Scripts", "python.exe");
  if (fs.existsSync(venv)) return { cmd: venv, args: ["-m", "sx_engine"], cwd: path.join(ROOT, "engine") };
  return null;
}

function findEngineCommand() {
  if (!isDev) {
    // Packaged (Phase 12): PyInstaller build in resources/engine/SXEngine.exe
    const exe = path.join(process.resourcesPath, "engine", "SXEngine.exe");
    if (fs.existsSync(exe)) return { cmd: exe, args: [], cwd: path.dirname(exe) };
  }
  return findPython();
}

async function startEngine() {
  const command = findEngineCommand();
  if (!command) {
    engine.status = "error";
    engine.error = "SX Engine not found. Run scripts/setup-dev.ps1 once to create engine/.venv.";
    return;
  }
  const port = await freePort();
  const token = crypto.randomBytes(32).toString("hex");
  engine = { url: `http://127.0.0.1:${port}`, token, port, status: "starting", error: null };

  engineProc = spawn(command.cmd, command.args, {
    cwd: command.cwd,
    env: { ...process.env, SX_ENGINE_PORT: String(port), SX_ENGINE_TOKEN: token, PYTHONUTF8: "1" },
    windowsHide: true,
  });
  engineProc.stdout.on("data", (d) => process.stdout.write(`[engine] ${d}`));
  engineProc.stderr.on("data", (d) => process.stderr.write(`[engine] ${d}`));
  engineProc.on("exit", (code) => {
    if (engine.status !== "stopping") {
      engine.status = "error";
      engine.error = `SX Engine stopped (exit code ${code}).`;
      mainWindow?.webContents.send("sx:engine-status", engine.status);
    }
    engineProc = null;
  });

  // Wait until /health answers (max ~20 s).
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${engine.url}/health`);
      if (res.ok) {
        engine.status = "ready";
        mainWindow?.webContents.send("sx:engine-status", engine.status);
        return;
      }
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  engine.status = "error";
  engine.error = "SX Engine did not start within 20 seconds.";
}

function stopEngine() {
  if (!engineProc) return;
  engine.status = "stopping";
  try { engineProc.kill(); } catch { /* already gone */ }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 940,
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: "#0b0b1e",
    title: "SX Studio",
    autoHideMenuBar: true,
    icon: fs.existsSync(ICON) ? ICON : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());

  // Links open in the user's browser, never inside the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("http://127.0.0.1:5173") && !url.startsWith("file://")) e.preventDefault();
  });

  if (useDevServer) mainWindow.loadURL("http://127.0.0.1:5173");
  else mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

// ---- IPC: the only things the renderer may ask for ----
ipcMain.handle("sx:get-engine", () => ({ ...engine }));
ipcMain.handle("sx:app-version", () => app.getVersion());
ipcMain.handle("sx:pick-media", async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile"],
    filters: [{ name: "Video & audio", extensions: ["mp4", "mov", "mkv", "avi", "webm", "mp3", "wav", "m4a", "aac", "flac"] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

const MEDIA_EXT = ["mp4", "mov", "mkv", "avi", "webm", "m4v", "mts", "m2ts", "mxf", "wmv", "flv", "3gp", "ts",
  "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "wma", "aif", "aiff", "jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff"];

ipcMain.handle("sx:pick-files", async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Video, audio & images", extensions: MEDIA_EXT }, { name: "All files", extensions: ["*"] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle("sx:pick-folder", async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});

// Highlights an exported file in Explorer. Only reveals; never opens or runs the file.
ipcMain.handle("sx:show-in-folder", async (_e, p) => {
  if (typeof p !== "string" || !path.isAbsolute(p) || !fs.existsSync(p)) return false;
  shell.showItemInFolder(p);
  return true;
});

// Opens the user's own font folder (fixed path, the page cannot choose another one).
ipcMain.handle("sx:open-user-fonts", async () => {
  const dir = path.join(app.getPath("appData"), "SX Studio", "fonts");
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on("second-instance", () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
  app.whenReady().then(async () => {
    createWindow();
    await startEngine();
  });
  app.on("window-all-closed", () => { stopEngine(); app.quit(); });
  app.on("before-quit", stopEngine);
}
