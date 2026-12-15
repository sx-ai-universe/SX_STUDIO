# Runs SX Engine on 127.0.0.1:8765 for browser-based UI development.
# The token comes from engine/.dev-token (created locally, never committed).
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$env:SX_ENGINE_PORT = "8765"
$env:SX_ENGINE_TOKEN = (Get-Content "$root\engine\.dev-token" -Raw).Trim()
$env:PYTHONUTF8 = "1"
Set-Location "$root\engine"
& "$root\engine\.venv\Scripts\python.exe" -m sx_engine
