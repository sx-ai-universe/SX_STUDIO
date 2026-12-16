# Copies every font from the font zips in this folder into SX Studio's own font folder
# (the folder Font Manager reads). Existing identical files are left alone. Writes a log next to this script.
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$dst = Join-Path $env:APPDATA 'SX Studio\fonts'
$log = Join-Path $src 'install-log.txt'
New-Item -ItemType Directory -Force -Path $dst | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
$lines = @("Target: $dst")
foreach ($zip in Get-ChildItem -Path $src -Filter *.zip) {
    $z = [System.IO.Compression.ZipFile]::OpenRead($zip.FullName)
    try {
        foreach ($e in $z.Entries) {
            if ($e.FullName -like '*__MACOSX*') { continue }
            if ($e.Name -notmatch '\.(ttf|otf)$') { continue }
            $out = Join-Path $dst $e.Name
            if ((Test-Path $out) -and ((Get-Item $out).Length -eq $e.Length)) { $lines += "already there: $($e.Name)"; continue }
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $out, $true)
            $lines += "added: $($e.Name)"
        }
    } finally { $z.Dispose() }
}
$lines += '--- now in the folder ---'
$lines += (Get-ChildItem -Path $dst -Recurse -File | ForEach-Object { "$($_.Name)  $($_.Length)" })
$lines | Set-Content -Encoding utf8 -Path $log
Write-Host "Done. See $log"
