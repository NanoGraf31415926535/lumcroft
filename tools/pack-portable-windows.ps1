# Pack the built Lumcroft Windows app as a portable zip with no installer.
# It reads the Tauri build output, copies the app .exe as Lumcroft.exe and
# checks that the zip holds a non-empty Lumcroft.exe.

$ErrorActionPreference = "Stop"

$release = Join-Path $PWD "apps/desktop/src-tauri/target/release"
$all = @(Get-ChildItem $release -File -Filter *.exe)
Write-Host "Executables in $release`:"
$all | ForEach-Object { Write-Host "  $($_.Name) $($_.Length) bytes" }

$app = @($all | Where-Object { $_.Name -ine "lumcroft.exe" -and $_.Name -ine "uninstall.exe" })
if ($app.Count -gt 1) {
  $app = @($app | Where-Object { $_.Name -ieq "lumcroft-desktop.exe" -or $_.Name -ieq "Lumcroft.exe" })
}
if ($app.Count -ne 1) {
  Write-Host "::error title=Missing Windows app binary::Expected one Lumcroft app .exe in $release, found $($app.Count)."
  exit 1
}

$exe = $app[0]
if ($exe.Length -lt 1MB) {
  Write-Host "::error title=Small Windows app binary::The built app $($exe.Name) is too small ($($exe.Length) bytes)."
  exit 1
}

$stage = Join-Path $env:RUNNER_TEMP "lumcroft-portable"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage | Out-Null
$portable = Join-Path $stage "Lumcroft.exe"
Copy-Item $exe.FullName $portable

$zipPath = Join-Path $PWD "release-assets/Lumcroft-Windows-X64-portable.zip"
try {
  Compress-Archive -Path $portable -DestinationPath $zipPath -Force
} catch {
  Write-Host "::error title=Portable zip failed::$($_.Exception.Message)"
  exit 1
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  $entry = @($zip.Entries | Where-Object { $_.FullName -replace '\\', '/' -eq "Lumcroft.exe" })
  if ($entry.Count -ne 1 -or $entry[0].Length -le 0) {
    Write-Host "::error title=Broken portable zip::The portable zip does not contain a non-empty Lumcroft.exe."
    Write-Host ("Zip entries: " + (($zip.Entries | ForEach-Object { $_.FullName }) -join ", "))
    exit 1
  }
  Write-Host "Packed $($exe.Name) as Lumcroft.exe in Lumcroft-Windows-X64-portable.zip ($($entry[0].Length) bytes)."
} finally {
  $zip.Dispose()
}
