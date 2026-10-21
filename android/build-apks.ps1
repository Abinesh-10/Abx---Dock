# Builds both Android APKs and signs them with AbxDock's release key (v1 + v2 + v3, so every phone's installer
# accepts them). The Windows app bundles them on its next build:
#   lite  -> http://<pc>:7878/app       (what a phone downloads; installs past Play Protect)
#   full  -> http://<pc>:7878/app/full  (adds "Notifications on PC"; the app installs it as an update of itself)
# Run: powershell -ExecutionPolicy Bypass -File android\build-apks.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not $env:JAVA_HOME -or -not (Test-Path $env:JAVA_HOME)) {
  $env:JAVA_HOME = (Get-ChildItem 'C:\Program Files\Eclipse Adoptium' -Directory | Where-Object Name -like 'jdk-17*' | Select-Object -First 1).FullName
}
.\gradlew.bat assembleLiteRelease assembleFullRelease --offline --console=plain -q
if ($LASTEXITCODE -ne 0) { throw 'gradle build failed' }

$props = @{}
Get-Content keystore.properties | Where-Object { $_ -match '=' } | ForEach-Object { $k, $v = $_ -split '=', 2; $props[$k.Trim()] = $v.Trim() }
$bt = Get-ChildItem "$env:LOCALAPPDATA\Android\Sdk\build-tools" -Directory | Sort-Object Name -Descending | Select-Object -First 1
foreach ($f in 'lite', 'full') {
  $apk = "app\build\outputs\apk\$f\release\app-$f-release.apk"
  & "$($bt.FullName)\apksigner.bat" sign --ks $props.storeFile --ks-pass "pass:$($props.storePassword)" --key-pass "pass:$($props.keyPassword)" `
    --ks-key-alias $props.keyAlias --min-sdk-version 21 --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true $apk
  if ($LASTEXITCODE -ne 0) { throw "signing $f failed" }
  Write-Host "$f  $([math]::Round((Get-Item $apk).Length / 1KB)) KB"
}
