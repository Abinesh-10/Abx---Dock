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
- Done last (5 Dec 2026 evening, 0.9.12): calls from the PC fixed. Answer did nothing on Android 16: the dialer's own Answer button opens a screen, which Android refuses from the background (log: "Background activity launch blocked", the sender needs a visible window, and SAW alone no longer counts), so the phone's dialer is now answered through `TelecomManager.acceptRingingCall` with ANSWER_PHONE_CALLS (asked once on opening the app; without it the PC hides Answer). Decline and Hang up are broadcasts and work as they were. A call that ended and another dialled within a second ran on as one call with its clock going: the end is now taken the moment the audio mode goes back to normal (Android 12+ listener), the phone says "still on" every 30 s (`beat`) so the PC drops a call 100 s after the phone goes quiet, and "gone" is retried. "Bring it close" after a restart: the calibration was never lost (`nearHear` is saved); the PC's Bluetooth was switched off, which made every calibration hear nothing. The PC now watches its Bluetooth switch, says so in AbxHub (with a Turn on Bluetooth button) and on the phone, starts its hello again by itself when it comes back, and no longer retries every few seconds. Then fixed in AbxHub: the 2-second re-read of the bring-close status redrew the page and wiped what Calibrate said (the message is now kept in `view.nearMsg`, and the page redraws only on a change). And in the phone: a hit needed 3 hellos within one second, which fails when only about one a second gets through (calibration still said Set); with thin hellos the last two now have to agree (`NearBeacon.heard`). Re-arm gap cut from 10 to 5 dB (`AWAY`) so the phone's resting place on the desk (about -48, close -35) counts as taken away. Phone updated to 0.9.12 and seen detecting; tablet not yet. Answer permission now granted on the phone; answering and hang-up not yet checked on a real call
- Before that (5 Dec 2026, 0.9.11): "bring it close" turned round: the PC says a Bluetooth hello and the phone listens (Android 12+, about 8 hellos a second against 1 the other way, as the PC radio is busy with earbud audio), judging close itself against a line the PC keeps (`nearHear`, floor -45). Older Android keeps the old way (phone says, PC listens, `nearRssi`, floor -50). Calibration refuses a spot too weak to cross the line. Phone updated to 0.9.11; tablet not yet. Also: works with AbxDock in the background (the link service listens while the screen is on and pops a card with the newest photo: Send photo / Send clipboard); the greeting's buttons are now Send files + Newest photo (phone) and Send files + Phone screen (notch), and the notch greeting no longer opens the notch under the pointer; the PC has its own name (AbxHub, Rename; set to "Abx's ROG"); the Hub says Wi-Fi, not USB, when the link runs through wireless debugging
- Owner picked from previews and both are built (5 Dec): the phone's standing notification is now a "dock card" (`res/layout/notif_dock.xml`: PC name, route, round Send files and Newest photo buttons via `QuickSendActivity`; "Send clipboard" only where READ_LOGS is missing), and the notch's reply send button is "Dock-in" (the logo's orange piece lifts out as you type, docks with a tick when sent). Card seen posted on the phone with no errors, its two buttons not yet pressed; tablet not updated. Sending a picture selected inside WhatsApp by tapping can't be done: Android doesn't show other apps' selections (WhatsApp's own Share works)
- Before that (4 Dec 2026, 0.9.10): "Voice" lyric screen and poster removed at the owner's request (do not bring back); earbud turn much faster; "bring it close" effect one second shorter; call ringtone has no switch and follows the PC's volume; AbxHub Devices page redone (QR code to install, two copyable addresses) and Check-up fixes. Phone updated to 0.9.10; tablet not yet
- Earlier the same day (0.9.9): lyric line glow fixed; calls stay on the notch until they end; click a banner to open its app or tab; WhatsApp Web reply through the phone; "bring it close"; Spacedesk shortcut; battery and storage fixes
- Next: check on the real devices: a phone call end to end, a WhatsApp reply, bring-it-close with the phone listening (tune `HearFloor` from the diag.log and `adb logcat -s AbxNear`), tablet battery. Logo chosen: J "Dock-in" (A and D with a piece docking in), applied to the Android icon and status icon, the PC icon (`win/tools/make-icon.ps1`), `web/icon.svg`, both page marks and the lyric cards; the three-tile loading animations were left as they were. The "Big clock" screen stays
- Needs Windows test: none (built and tested on Windows). The Android APKs need Gradle's aapt2 and lint jars, which were not in the offline cache here: build with `-Pandroid.aapt2FromMavenOverride=<SDK build-tools>/aapt2.exe` and skip the `lintVital*` tasks, or run once online
- `web/media/airpods.webm` (a film rendered from Apple's own 3D model) is ignored by git on purpose: personal use only; without it the notch draws the buds itself
