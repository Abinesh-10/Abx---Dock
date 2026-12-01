# AbxDock

Phone-to-PC dock: a Windows host (tray app, Dynamic Island notch, AbxHub window), a shared web UI, and an Android app.

## Layout
| Path | What it is |
|---|---|
| `win/` | Main host. C#, .NET 9, WPF + WinForms, WebView2, Kestrel. `Host/` server and features, `Notch/` Dynamic Island, `Hub/` windows |
| `web/` | Plain JS/CSS UI. `js/` phone dock, `island/` notch, `hub/` AbxHub. Fonts and icons are vendored in `web/vendor/` |
| `android/` | Kotlin app (`com.abxdock.app`), framework APIs only, no AndroidX. minSdk 26, compile/target 36, JDK 17. `lite` and `full` flavors |
| `dev-host.mjs`, `helper.ps1` | Earlier Node host with a PowerShell helper (`npm start`) |
| `src/main.rs`, `Cargo.*` | Rust host, appears to be an early prototype. Confirm with the owner before changing or removing |

## How it connects
- HTTP 7878 (browser), HTTPS 7443 (Android app pins the self-signed certificate), UDP discovery 7877, WebSocket `/ws`
- Pairing uses a 6-digit PIN, then a token
- Routes: Wi-Fi, USB, Tailscale
- Local AI runs through Ollama on `127.0.0.1:11434`
- PC data lives in `%LOCALAPPDATA%\AbxDock`, outside the repo

## Build
Windows (office laptop):
- Android release APKs: `powershell -ExecutionPolicy Bypass -File android\build-apks.ps1`
- Build and install the PC app: `powershell -ExecutionPolicy Bypass -File win\tools\install.ps1`
- Build the APKs first: the PC build bundles whatever release APKs exist
- Refresh fonts and icons: `npm install`, then `npm run vendor`

macOS (home), not yet tested:
- Needs JDK 17 and Android SDK 36
- `cd android && sh gradlew assembleLiteDebug`
- A debug APK has a different signature from the release app, so the phone will not install it over the release one. Use an emulator or a spare device. Uninstalling the release app loses its data
- The Gradle build copies `web/` into the app (without `island/` and `hub/`)

## Platform rules
- `win/`, `helper.ps1` and the `.ps1` scripts depend on Windows. Do not try to run or verify them on macOS
- After editing `win/` on macOS, mark the change as "needs Windows test" under Handoff
- A change to the server API or WebSocket messages must be checked in `win/Host`, `web/` and `android/`

## Rules
- Never commit `android/keystore/`, `android/keystore.properties`, `*.jks`, `*.pfx` or `.env` files
- Release signing happens on the office laptop only
- App version is set in both `android/app/build.gradle` and `Server.AppVersion` in `win/Host/Server.cs`; keep them matched

## Direction (owner's goals; check the code for what already exists)
- One-tap send, phone to laptop and back
- Calls and messages from the phone on the PC, more accurate than Windows Phone Link

## Handoff
Update before every push.
- Done last:
- Next:
- Needs Windows test:
