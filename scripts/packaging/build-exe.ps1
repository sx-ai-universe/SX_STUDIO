# Builds the SX Studio installer: release\SX-Studio-Setup-<version>.exe
#   1. SX Engine -> one folder with SXEngine.exe (PyInstaller). The NVIDIA CUDA DLLs (2 GB) are NOT included:
#      NVIDIA PCs download them in the app ("GPU speed-up for captions", AI Model Manager / Download Library).
#   2. FFmpeg (ffmpeg.exe + ffprobe.exe) from this computer
#   3. The desktop app + both of the above -> NSIS installer (electron-builder)
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File scripts\packaging\build-exe.ps1
param([switch]$InstallerOnly)  # -InstallerOnly: reuse the engine and FFmpeg already in build\
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$py = Join-Path $root "engine\.venv\Scripts\python.exe"
$site = Join-Path $root "engine\.venv\Lib\site-packages"
$build = Join-Path $root "build"
New-Item -ItemType Directory -Force $build | Out-Null

if (-not $InstallerOnly) {
Write-Host "== 1/3 SX Engine (PyInstaller)"
Push-Location (Join-Path $root "engine")
& $py -m PyInstaller --noconfirm --clean --onedir --console --name SXEngine `
  --distpath (Join-Path $build "engine-dist") --workpath (Join-Path $build "engine-work") --specpath $build `
  --paths . `
  --collect-data sx_engine `
  --collect-submodules sx_engine --collect-submodules uvicorn `
  --collect-all faster_whisper --collect-all ctranslate2 --collect-all onnxruntime `
  --collect-all uharfbuzz --collect-all freetype --collect-all av --collect-all tokenizers `
  --hidden-import pynvml `
  --exclude-module pytest --exclude-module tkinter `
  packaging\sxengine_entry.py
if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed" }
Pop-Location

Write-Host "== 2/3 FFmpeg"
$ff = Join-Path $build "ffmpeg"
New-Item -ItemType Directory -Force $ff | Out-Null
foreach ($n in "ffmpeg", "ffprobe") {
  $src = (Get-Command "$n.exe" -ErrorAction Stop).Source
  Copy-Item $src (Join-Path $ff "$n.exe") -Force
}
& (Join-Path $ff "ffmpeg.exe") -hide_banner -L | Out-File (Join-Path $ff "FFMPEG-LICENSE.txt") -Encoding utf8

}

# The 24 SX sound effects ship inside the app (assets\sounds\sx). Make them if they are not there yet.
$sfx = Join-Path $root "assets\sounds\sx"
if ((Get-ChildItem $sfx -Filter *.wav -ErrorAction SilentlyContinue).Count -lt 24) {
  & $py (Join-Path $root "scripts\development\make_sx_sounds.py")
  if ($LASTEXITCODE -ne 0) { throw "could not make the SX sounds" }
}

Write-Host "== 3/3 Installer (electron-builder)"
# keep electron-builder's downloads in build\ (not on C:)
$env:ELECTRON_BUILDER_CACHE = Join-Path $build "eb-cache"
$env:ELECTRON_CACHE = Join-Path $build "electron-cache"
# Windows blocks the macOS symlinks inside winCodeSign-2.6.0.7z without admin rights, so electron-builder's
# own unpack fails. Unpack it ourselves once and skip those two macOS-only links (not needed on Windows).
$wcs = Join-Path $env:ELECTRON_BUILDER_CACHE "winCodeSign\winCodeSign-2.6.0"
if (-not (Test-Path (Join-Path $wcs "rcedit-x64.exe"))) {
  New-Item -ItemType Directory -Force $wcs | Out-Null
  $arc = Join-Path $build "winCodeSign-2.6.0.7z"
  Invoke-WebRequest "https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-2.6.0/winCodeSign-2.6.0.7z" -OutFile $arc
  & (Join-Path $root "desktop\node_modules\7zip-bin\win\x64\7za.exe") x -y -bd $arc "-o$wcs" -xr!darwin | Out-Null
  if (-not (Test-Path (Join-Path $wcs "rcedit-x64.exe"))) { throw "could not unpack winCodeSign" }
}
Push-Location (Join-Path $root "desktop")
npm run dist
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }
Pop-Location
Get-ChildItem (Join-Path $root "release") -Filter "*.exe" | Select-Object Name, @{n = "MB"; e = { [int]($_.Length / 1MB) } }
