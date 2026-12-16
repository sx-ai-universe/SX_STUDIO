# Runs SX Engine on 127.0.0.1:8765 for browser-based UI development.
# The token comes from engine/.dev-token (created locally, never committed).
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$env:SX_ENGINE_PORT = "8765"
$env:SX_ENGINE_TOKEN = (Get-Content "$root\engine\.dev-token" -Raw).Trim()
$env:PYTHONUTF8 = "1"
# Use the same data folder as the installed app (projects, fonts, AI models), if one was chosen
$pointer = Join-Path $env:APPDATA "SX Studio\sx-storage.json"
if (-not $env:SX_DATA_DIR -and (Test-Path $pointer)) {
  $d = (Get-Content $pointer -Raw | ConvertFrom-Json).data_dir
  if ($d -and (Test-Path $d)) { $env:SX_DATA_DIR = $d }
}
Set-Location "$root\engine"
& "$root\engine\.venv\Scripts\python.exe" -m sx_engine
