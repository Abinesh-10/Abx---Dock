# Builds AbxDock (Release) and installs it for the current user — no admin needed.
#   %LOCALAPPDATA%\Programs\AbxDock   the app
#   Start menu > AbxDock              shortcut
# Then starts it. Auto-start with Windows is switched on by the app itself (tray menu to turn it off).
# Run: powershell -ExecutionPolicy Bypass -File tools\install.ps1
$ErrorActionPreference = 'Stop'
$proj = Split-Path $PSScriptRoot -Parent
$dest = Join-Path $env:LOCALAPPDATA 'Programs\AbxDock'
$stage = Join-Path $env:TEMP 'abxdock-publish'

Write-Host 'Building...'
dotnet publish "$proj\AbxDock.csproj" -c Release -o $stage --nologo -v q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'build failed' }

Get-Process AbxDock -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 600
New-Item -ItemType Directory -Force $dest | Out-Null
robocopy $stage $dest /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
Remove-Item $stage -Recurse -Force

$sh = New-Object -ComObject WScript.Shell
$lnk = $sh.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'AbxDock.lnk'))
$lnk.TargetPath = Join-Path $dest 'AbxDock.exe'
$lnk.WorkingDirectory = $dest
$lnk.Description = 'Your phone as a desk dock, plus the Dynamic Island'
$lnk.Save()

# Point auto-start at the installed copy if it was on.
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (Get-ItemProperty $run -Name AbxDock -ErrorAction SilentlyContinue) {
  Set-ItemProperty $run -Name AbxDock -Value "`"$(Join-Path $dest 'AbxDock.exe')`" --background"
}

Start-Process (Join-Path $dest 'AbxDock.exe')
Write-Host "Installed to $dest"
