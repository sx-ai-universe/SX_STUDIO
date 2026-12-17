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
// ---------------- Where SX Studio keeps its files ----------------
// The user picks ONE folder (any drive). Everything goes there: database, fonts, cache, AI models, exports,
// temp files and Electron's own files. The choice is stored next to the app (not on C:) in sx-storage.json.
// Stored next to the app AND as a few bytes in AppData: uninstalling deletes the app folder, but the AppData copy
// stays, so a reinstalled SX Studio finds your files again by itself.
const APP_DIR = isDev ? ROOT : path.dirname(process.execPath);
const POINTER = path.join(APP_DIR, "sx-storage.json");
const POINTER_KEEP = path.join(app.getPath("appData"), "SX Studio", "sx-storage.json");
function writePointer(dir) {
  const json = JSON.stringify({ data_dir: dir }, null, 2);
  for (const p of isDev ? [POINTER] : [POINTER, POINTER_KEEP]) {
    try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, json); } catch { /* the other copy is enough */ }
  }
}
const inside = (child, parent) => { const r = path.relative(parent, child); return !r.startsWith("..") && !path.isAbsolute(r); };
const OLD_ROAMING = path.join(app.getPath("appData"), "SX Studio");
const OLD_LOCAL = path.join(process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData", "Local"), "SX Studio");
function readDataDir() {
  for (const p of isDev ? [POINTER] : [POINTER, POINTER_KEEP]) {
    try {
      const d = JSON.parse(fs.readFileSync(p, "utf8")).data_dir;
      if (typeof d === "string" && path.isAbsolute(d) && (isDev || !inside(d, APP_DIR))) {
        fs.mkdirSync(d, { recursive: true });
        if (p !== POINTER) writePointer(d); // reinstalled: remember it next to the app again
        return d;
      }
    } catch { /* not chosen yet */ }
  }
  return null;
}
const DATA_DIR = readDataDir();
if (DATA_DIR) {
  // must happen before the app is ready, so Chromium's cache and storage are created there too
  app.setPath("userData", path.join(DATA_DIR, "app"));
  app.setPath("crashDumps", path.join(DATA_DIR, "app", "crashes"));
}
const onC = (p) => /^c:/i.test(p || "");

async function moveItem(src, dst) {
  // never overwrite: if the target already has this item (e.g. you picked your existing SX Studio folder), keep it
  if (!fs.existsSync(src) || fs.existsSync(dst)) return;
  await fs.promises.mkdir(path.dirname(dst), { recursive: true });
  try { await fs.promises.rename(src, dst); return; } catch { /* other drive: copy, then delete */ }
  await fs.promises.cp(src, dst, { recursive: true, force: false, errorOnExist: false });
  // copied safely; if a file on the old drive is still in use, leave the old copy rather than fail the whole move
  try { await fs.promises.rm(src, { recursive: true, force: true }); } catch (e) { console.warn("left old copy", src, e.message); }
}

/** Ask for a folder, move the existing SX Studio data there, remember it and restart. */
async function chooseDataFolder(parent) {
  const r = await dialog.showOpenDialog(parent, {
    title: "Choose where SX Studio keeps ALL its files (pick a drive other than C:)",
    properties: ["openDirectory", "createDirectory"],
  });
  if (r.canceled || !r.filePaths[0]) return { changed: false };
  // Your files get their own "SX Studio Data" folder, never the app's install folder (an uninstall deletes that one)
  const picked = r.filePaths[0];
  let target = path.basename(picked).toLowerCase() === "sx studio data" ? picked : path.join(picked, "SX Studio Data");
  if (!isDev && (inside(target, APP_DIR) || inside(APP_DIR, target))) target = path.join(path.dirname(APP_DIR), "SX Studio Data");
  if (DATA_DIR && path.resolve(target) === path.resolve(DATA_DIR)) return { changed: false };
  if (onC(target)) {
    const c = await dialog.showMessageBox(parent, { type: "warning", buttons: ["Choose another drive", "Use C: anyway"], defaultId: 0, cancelId: 0,
      message: "This folder is on the C: drive.", detail: `${target}\n\nSX Studio data (AI models alone are several GB) would fill C:.` });
    if (c.response === 0) return chooseDataFolder(parent);
  }
  const fromData = DATA_DIR || OLD_ROAMING;
  const items = ["sx_studio.db", "sx_studio.db-wal", "sx_studio.db-shm", "settings.json", "spelling_fixes.json", "fonts", "logs", "cache", "exports"];
  const progress = new BrowserWindow({ width: 460, height: 160, frame: false, resizable: false, parent, modal: !!parent, backgroundColor: "#140f2e" });
  progress.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
    `<body style="font:16px Segoe UI;color:#fff;background:#140f2e;display:grid;place-items:center;height:90vh;margin:0">
     <div style="text-align:center"><b>Moving your SX Studio files…</b><br><small style="color:#a5a3c9">${target.replace(/[<>&]/g, "")}<br>AI models can take a few minutes. Please wait.</small></div></body>`));
  try {
    stopEngine();
    await new Promise((res) => setTimeout(res, 1500)); // let the engine release the database
    await fs.promises.mkdir(target, { recursive: true });
    for (const it of items) await moveItem(path.join(fromData, it), path.join(target, it));
    const oldModels = DATA_DIR ? path.join(DATA_DIR, "models") : path.join(OLD_LOCAL, "models");
    await moveItem(oldModels, path.join(target, "models"));
    // UI preferences (language, theme, last page) live in Chromium's Local Storage
    await moveItem(path.join(app.getPath("userData"), "Local Storage"), path.join(target, "app", "Local Storage"));
    writePointer(target);
  } catch (e) {
    progress.destroy();
    await dialog.showMessageBox(parent, { type: "error", message: "Could not move the files.", detail: String(e && e.message || e) });
    app.relaunch(); app.exit(0);
    return { changed: false };
  }
  progress.destroy();
  app.relaunch(); app.exit(0);
  return { changed: true };
}

/** Removes Chromium caches SX Studio left in the old C: folders (they are rebuilt automatically). */
function cleanOldCaches() {
  if (!DATA_DIR) return;
  for (const base of [OLD_ROAMING, path.join(app.getPath("appData"), "Electron")]) {
    for (const d of ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "Shared Dictionary", "blob_storage", "Session Storage", "Network", "VideoDecodeStats", "shared_proto_db", "SharedStorage", "SharedStorage-wal"]) {
      try { fs.rmSync(path.join(base, d), { recursive: true, force: true }); } catch { /* in use or gone */ }
    }
  }
}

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
    // Packaged: PyInstaller build in resources/engine/SXEngine.exe
    const exe = path.join(process.resourcesPath, "engine", "SXEngine", "SXEngine.exe");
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
    env: {
      ...process.env, SX_ENGINE_PORT: String(port), SX_ENGINE_TOKEN: token, PYTHONUTF8: "1",
      // packaged app: fonts/presets and FFmpeg ship inside the app's resources folder
      ...(isDev ? {} : { SX_ASSETS_DIR: path.join(process.resourcesPath, "assets"), SX_FFMPEG_DIR: path.join(process.resourcesPath, "ffmpeg") }),
      // everything (and every temp file) in the folder the user chose
      ...(DATA_DIR ? { SX_DATA_DIR: DATA_DIR, TEMP: path.join(DATA_DIR, "tmp"), TMP: path.join(DATA_DIR, "tmp") } : {}),
    },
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

  // Wait until /health answers. The first start on a new PC is slow: Windows Defender checks every file once.
  for (let i = 0; i < 480; i++) {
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
  engine.error = "SX Engine did not start within 2 minutes.";
}

// ---------------- Auto-update (installed app only) ----------------
// New versions are published on GitHub Releases (scripts/packaging/publish-release.ps1). The app checks at start
// and every 6 hours, asks before downloading, downloads only the changed parts, then asks to restart.
let updateBusy = false;
function setupAutoUpdate() {
  if (isDev) return;
  let autoUpdater;
  try { ({ autoUpdater } = require("electron-updater")); } catch (e) { console.warn("updater missing", e.message); return; }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-available", async (info) => {
    if (updateBusy) return;
    updateBusy = true;
    const a = await dialog.showMessageBox(mainWindow, { type: "info", buttons: ["Download update", "Later"], defaultId: 0, cancelId: 1,
      title: "SX Studio update", message: `SX Studio ${info.version} is available`,
      detail: `You have ${app.getVersion()}. Your projects, fonts and AI models stay as they are.` });
    if (a.response === 0) autoUpdater.downloadUpdate().catch((e) => { updateBusy = false; console.warn("update download failed", e.message); });
    else updateBusy = false;
  });
  autoUpdater.on("download-progress", (p) => { if (mainWindow) mainWindow.setProgressBar(p.percent / 100); });
  autoUpdater.on("update-downloaded", async (info) => {
    if (mainWindow) mainWindow.setProgressBar(-1);
    const a = await dialog.showMessageBox(mainWindow, { type: "info", buttons: ["Restart now", "When I close SX Studio"], defaultId: 0, cancelId: 1,
      title: "SX Studio update", message: `SX Studio ${info.version} is ready to install`,
      detail: "Restart now to finish, or it installs by itself the next time you close SX Studio." });
    if (a.response === 0) { stopEngine(); setTimeout(() => autoUpdater.quitAndInstall(false, true), 1500); }
  });
  autoUpdater.on("error", (e) => { updateBusy = false; if (mainWindow) mainWindow.setProgressBar(-1); console.warn("update check failed", e && e.message); });
  const check = () => { if (!updateBusy) autoUpdater.checkForUpdates().catch(() => { /* offline: try again later */ }); };
  setTimeout(check, 15000);
  setInterval(check, 6 * 60 * 60 * 1000);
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
  // always open full screen size (maximized) on whatever monitor this is
  mainWindow.once("ready-to-show", () => { mainWindow.maximize(); mainWindow.show(); });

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
  const dir = path.join(DATA_DIR || OLD_ROAMING, "fonts");
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});

ipcMain.handle("sx:data-location", () => ({ data_dir: DATA_DIR, on_c: !DATA_DIR || onC(DATA_DIR), old_roaming: OLD_ROAMING, old_local: OLD_LOCAL }));
ipcMain.handle("sx:change-data-location", () => chooseDataFolder(mainWindow));
// Settings ▸ Clean up: the window's own caches (web cache, compiled code, GPU shaders). Sign-ins and saved
// settings (localStorage) are kept.
ipcMain.handle("sx:clear-app-cache", async () => {
  const s = require("electron").session.defaultSession;
  const before = await s.getCacheSize();
  await s.clearCache();
  await s.clearCodeCaches({});
  await s.clearStorageData({ storages: ["shadercache", "cachestorage", "serviceworkers"] });
  return { freed: before };
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on("second-instance", () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
  app.whenReady().then(async () => {
    if (DATA_DIR) fs.mkdirSync(path.join(DATA_DIR, "tmp"), { recursive: true });
    cleanOldCaches();
    createWindow();
    if (!DATA_DIR) {
      // First start on this PC: the window is shown first and the question sits on top of it. A question with no
      // window behind it could open behind other windows: the app looked dead and a second double-click did nothing.
      await new Promise((res) => mainWindow.once("ready-to-show", res));
      const a = await dialog.showMessageBox(mainWindow, { type: "question", buttons: ["Choose folder…", "Later"], defaultId: 0, cancelId: 1,
        title: "SX Studio", message: "Where should SX Studio keep its files?",
        detail: "Database, fonts, cache, AI models, exports and temp files will all go to the folder you choose (a drive other than C: is best: AI models take several GB).\nYou can change it later in Settings ▸ Storage." });
      if (a.response === 0) { const r = await chooseDataFolder(mainWindow); if (r.changed) return; }
    }
    await startEngine();
    setupAutoUpdate();
  });
  app.on("window-all-closed", () => { stopEngine(); app.quit(); });
  app.on("before-quit", stopEngine);
}
