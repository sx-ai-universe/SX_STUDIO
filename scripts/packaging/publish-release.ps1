# Publishes the installer that build-exe.ps1 made to GitHub Releases, so installed copies of SX Studio update
# themselves. Run build-exe.ps1 first (after raising the version in desktop/package.json), then:
#   powershell -ExecutionPolicy Bypass -File scripts\packaging\publish-release.ps1
# Uses the GitHub login Git already has on this computer; the token is never printed or saved.
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$desktop = Join-Path $root "desktop"
$version = (Get-Content (Join-Path $desktop "package.json") -Raw | ConvertFrom-Json).version
$unpacked = Join-Path $root "release\win-unpacked"
if (-not (Test-Path (Join-Path $unpacked "SX Studio.exe"))) { throw "Run build-exe.ps1 first: release\win-unpacked is missing" }

$cred = "protocol=https`nhost=github.com`n`n" | git credential fill
$token = ($cred | Where-Object { $_ -like "password=*" }) -replace "^password=", ""
if (-not $token) { throw "No GitHub login found in Git. Push once with Git so it remembers the login, then retry." }

Write-Host "Publishing SX Studio $version to GitHub Releases (tag v$version)..."
$env:GH_TOKEN = $token
Push-Location $desktop
try {
  npx electron-builder --win nsis --prepackaged $unpacked --publish always
  if ($LASTEXITCODE -ne 0) { throw "publish failed" }
} finally {
  Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
  Pop-Location
}
# Installers go to the PUBLIC repo SX_STUDIO-releases (no code there): a private repo cannot serve updates.
Write-Host "Done: https://github.com/sx-ai-universe/SX_STUDIO-releases/releases/tag/v$version"
