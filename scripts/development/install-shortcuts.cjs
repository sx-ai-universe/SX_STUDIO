// Creates "SX Studio" shortcuts (Start menu + Desktop) for the development build, and repairs a taskbar pin
// that points at bare electron.exe (that pin opens Electron's default welcome screen instead of SX Studio).
// Run:  desktop\node_modules\electron\dist\electron.exe scripts\development\install-shortcuts.cjs
// The installer in Phase 12 replaces this.
const { app, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

const APP_ID = "com.sxstudio.desktop"; // must match electron/main.cjs
const desktopDir = path.resolve(__dirname, "..", "..", "desktop");
const exe = process.execPath;
const opts = {
  target: exe,
  args: `"${desktopDir}" --sx-app`,
  cwd: desktopDir,
  icon: path.join(desktopDir, "resources", "icon.ico"),
  iconIndex: 0,
  appUserModelId: APP_ID,
  description: "SX Studio — AI video editing",
};

app.whenReady().then(() => {
  const log = [];
  const make = (lnk) => {
    fs.mkdirSync(path.dirname(lnk), { recursive: true });
    const ok = shell.writeShortcutLink(lnk, "create", opts);
    log.push(`${ok ? "created" : "FAILED "}  ${lnk}`);
  };
  make(path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "SX Studio (Dev).lnk"));
  make(path.join(app.getPath("desktop"), "SX Studio (Dev).lnk"));

  const pins = path.join(app.getPath("appData"), "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar");
  if (fs.existsSync(pins)) {
    for (const f of fs.readdirSync(pins).filter((n) => n.toLowerCase().endsWith(".lnk"))) {
      const p = path.join(pins, f);
      try {
        const l = shell.readShortcutLink(p);
        if (path.resolve(l.target).toLowerCase() === exe.toLowerCase() && !(l.args || "").includes("--sx-app")) {
          const ok = shell.writeShortcutLink(p, "replace", opts);
          log.push(`${ok ? "repaired" : "FAILED  "} taskbar pin ${p}`);
        }
      } catch { /* not a readable shortcut: leave it */ }
    }
  }
  const out = log.join("\n");
  console.log(out);
  fs.writeFileSync(path.join(app.getPath("temp"), "sx-install-shortcuts.log"), out + "\n", "utf8");
  app.quit();
});
