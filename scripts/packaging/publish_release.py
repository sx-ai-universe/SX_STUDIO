"""Upload the already-built installer to GitHub Releases (no rebuild, so no CPU load).

Uploads release/SX-Studio-Setup-<v>.exe, its .blockmap and latest.yml to tag v<v>.
Uses the GitHub login Git already has; the token is never printed or saved.
"""
import json, subprocess, sys
from pathlib import Path
import httpx

ROOT = Path(__file__).resolve().parents[2]
OWNER, REPO = "sx-ai-universe", "SX_STUDIO"
version = json.loads((ROOT / "desktop/package.json").read_text(encoding="utf-8"))["version"]
rel = ROOT / "release"
files = [rel / f"SX-Studio-Setup-{version}.exe", rel / f"SX-Studio-Setup-{version}.exe.blockmap", rel / "latest.yml"]
for f in files:
    if not f.exists():
        sys.exit(f"missing {f.name}: run build-exe.ps1 first")
if f"version: {version}" not in files[2].read_text(encoding="utf-8"):
    sys.exit("latest.yml is for another version: run build-exe.ps1 again")

out = subprocess.run(["git", "credential", "fill"], input="protocol=https\nhost=github.com\n\n",
                     capture_output=True, text=True, check=True).stdout
token = next((l.split("=", 1)[1] for l in out.splitlines() if l.startswith("password=")), None)
if not token:
    sys.exit("no GitHub login in Git")
h = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
api = f"https://api.github.com/repos/{OWNER}/{REPO}"
with httpx.Client(headers=h, timeout=60) as c:
    r = c.get(f"{api}/releases/tags/v{version}")
    if r.status_code == 200:
        release = r.json()
    else:
        notes = ROOT.joinpath("CHANGELOG.md").read_text(encoding="utf-8").split(f"## {version}", 1)[-1].split("\n## ", 1)[0].strip()
        r = c.post(f"{api}/releases", json={"tag_name": f"v{version}", "target_commitish": "main", "name": f"SX Studio {version}",
                                            "body": notes + "\n\nDownload **SX-Studio-Setup-" + version + ".exe** and run it.", "draft": False})
        r.raise_for_status(); release = r.json()
    have = {a["name"] for a in release.get("assets", [])}
    upload = release["upload_url"].split("{")[0]
    for f in files:
        if f.name in have:
            print("already there:", f.name); continue
        size = f.stat().st_size
        print(f"uploading {f.name} ({size // 1048576} MB)...", flush=True)
        def chunks(p=f):
            with open(p, "rb") as fh:
                while b := fh.read(8 << 20):
                    yield b
        r = c.post(upload, params={"name": f.name}, content=chunks(), timeout=httpx.Timeout(60, write=None, read=600),
                   headers={"Content-Type": "application/octet-stream", "Content-Length": str(size)})
        r.raise_for_status()
    print("DONE", release["html_url"])
