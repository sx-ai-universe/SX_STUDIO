# One-time developer setup for SX Studio on Windows.
# Needs: Python 3.11 and Node.js (winget install Python.Python.3.11 / OpenJS.NodeJS), FFmpeg (winget install Gyan.FFmpeg).
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

Write-Host "== SX Engine (Python) =="
Set-Location "$root\engine"
if (-not (Test-Path ".venv")) { py -3.11 -m venv .venv }
.\.venv\Scripts\python.exe -m pip install --disable-pip-version-check -r requirements.txt

Write-Host "== SX Studio Desktop (Node) =="
Set-Location "$root\desktop"
npm install --no-audit --no-fund

# Electron's own unzip step can fail on very new Node versions and leave an empty dist folder.
# If that happened, unzip the downloaded copy with Windows instead.
$exe = "$root\desktop\node_modules\electron\dist\electron.exe"
if (-not (Test-Path $exe)) {
    $ver = (Get-Content "$root\desktop\node_modules\electron\package.json" | ConvertFrom-Json).version
    node "$root\desktop\node_modules\electron\install.js"
    if (-not (Test-Path $exe)) {
        $zip = Get-ChildItem "$env:LOCALAPPDATA\electron\Cache" -Recurse -Filter "electron-v$ver-win32-x64.zip" | Select-Object -First 1
        Remove-Item -Recurse -Force "$root\desktop\node_modules\electron\dist" -ErrorAction SilentlyContinue
        Expand-Archive -Path $zip.FullName -DestinationPath "$root\desktop\node_modules\electron\dist" -Force
        Set-Content -NoNewline -Encoding ascii "$root\desktop\node_modules\electron\path.txt" "electron.exe"
    }
}
Write-Host "Done. Start the app with:  cd desktop; npm run dev"
