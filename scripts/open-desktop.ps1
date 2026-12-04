# Opens the ACOS desktop in a chromeless browser window once the kernel is up.
# -Mode app      : borderless app window, maximised (default)
# -Mode kiosk    : true full screen, like booting into an OS (exit with Alt+F4)
param([int]$Port = 7777, [string]$Mode = 'app')

$url = "http://localhost:$Port"
for ($i = 0; $i -lt 40; $i++) {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 "$url/api/health" | Out-Null; break } catch { Start-Sleep -Milliseconds 500 }
}

$candidates = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$browser = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if (-not $browser) { Start-Process $url; exit }

# A dedicated profile makes the window flags apply even if the browser is already open.
$profileDir = Join-Path $env:LOCALAPPDATA 'ACOS\browser-profile'
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

if ($Mode -eq 'kiosk') {
  $flags = @("--kiosk", $url, "--edge-kiosk-type=fullscreen", "--no-first-run", "--user-data-dir=`"$profileDir`"")
} else {
  $flags = @("--app=$url", "--start-maximized", "--no-first-run", "--user-data-dir=`"$profileDir`"")
}
Start-Process -FilePath $browser -ArgumentList $flags
