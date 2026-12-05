package com.abxdock.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.http.SslCertificate
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * AbxDock for Android: a full-screen, always-awake dock. The UI ships inside the app (see [WebBundle]) and opens at once;
 * the PC is reached on whichever route works — USB cable, the same Wi-Fi/hotspot, or Tailscale from any network — and
 * the app moves between them by itself. Over the air it only talks to the exact certificate it saw when it paired, so
 * the link is encrypted and can't be impersonated.
 */
class MainActivity : Activity() {
    lateinit var web: WebView
    companion object { @Volatile var live: MainActivity? = null }
    private val prefs by lazy { getSharedPreferences("abxdock", Context.MODE_PRIVATE) }
    @Volatile private var current: Pc? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        live = this
        applyScreen()
        web = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.setSupportZoom(false)
            settings.builtInZoomControls = false
            settings.textZoom = 100
            // "AbxDock/<version> (<this phone's name>)": the PC shows the name, e.g. on the notch's Send tile
            settings.userAgentString = settings.userAgentString + " AbxDock/" + appVersion() + " (" + deviceName() + ")"
            addJavascriptInterface(Bridge(this@MainActivity), "AbxNative")
            webChromeClient = WebChromeClient()
            webViewClient = Client()
        }
        setContentView(web)
        immersive()
        watchKeyboard()
        WebBundle.init(this)
        watchNetwork()
        val saved = savedPc()
        if (saved != null) { launch(saved); LinkService.start(this) } else showFinder()
    }

    // A full-screen window isn't resized for the keyboard, so the page is told how tall it is (in CSS pixels) and moves
    // what matters out from under it: the trackpad's text box, the address field.
    private var keyboard = 0
    private fun watchKeyboard() {
        if (Build.VERSION.SDK_INT < 30) return
        web.setOnApplyWindowInsetsListener { v, insets ->
            val height = Math.round(insets.getInsets(WindowInsets.Type.ime()).bottom / resources.displayMetrics.density)
            if (height != keyboard) { keyboard = height; js("window.onKeyboard && window.onKeyboard($height)") }
            v.onApplyWindowInsets(insets)
        }
    }

    // ---- the assistant's call: answering it from the ringing screen or the notification lands here with the message ----
    @Volatile var pendingCall: String? = null
    @Volatile var inCall = false
    private fun takeCallFrom(i: android.content.Intent?) {
        if (i?.action != "com.abxdock.CALL") return
        pendingCall = i.getStringExtra("callText") ?: ""
        i.action = null
        if (android.os.Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
        js("window.onCall && window.onCall()")
    }
    override fun onNewIntent(intent: android.content.Intent?) { super.onNewIntent(intent); setIntent(intent); takeCallFrom(intent) }

    // ---- battery ----
    // "always": the screen stays lit while the dock is open. "charging": only while on power; otherwise Android's own
    // screen timeout applies.
    private val power = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: android.content.Context, i: android.content.Intent) = applyScreen()
    }
    fun screenMode(): String = prefs.getString("screenOn", "always") ?: "always"
    fun applyScreen() {
        val b = registerReceiver(null, android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED))
        val plugged = (b?.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        if (screenMode() == "always" || plugged) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
    fun setScreenMode(mode: String) { prefs.edit().putString("screenOn", if (mode == "charging") "charging" else "always").apply(); applyScreen() }

    // Bluetooth turned on or off while the dock is on screen: the hello follows at once, and the page updates its switch
    private val bluetooth = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: android.content.Context, i: android.content.Intent) {
            when (i.getIntExtra(android.bluetooth.BluetoothAdapter.EXTRA_STATE, -1)) {
                android.bluetooth.BluetoothAdapter.STATE_ON -> NearBeacon.start(this@MainActivity)
                android.bluetooth.BluetoothAdapter.STATE_TURNING_OFF, android.bluetooth.BluetoothAdapter.STATE_OFF -> NearBeacon.stop(this@MainActivity)
                else -> return
            }
            js("window.onNearAllowed && window.onNearAllowed()")
        }
    }

    // Behind another app (a second-screen viewer, say) the page stops entirely: no timers, no animation.
    override fun onStart() {
        super.onStart()
        web.resumeTimers(); web.onResume()
        registerReceiver(power, android.content.IntentFilter().apply {
            addAction(android.content.Intent.ACTION_POWER_CONNECTED); addAction(android.content.Intent.ACTION_POWER_DISCONNECTED)
        })
        applyScreen()
        registerReceiver(bluetooth, android.content.IntentFilter(android.bluetooth.BluetoothAdapter.ACTION_STATE_CHANGED))
        NearBeacon.onHit = { level -> js("window.onNearHit && window.onNearHit($level)") }
        NearBeacon.front = true
        // Listening for the PC came later than the hello: a phone already allowed "Nearby devices" gets it with no
        // question asked (Android grants it at once), asked only once so a refusal is never asked again.
        if (android.os.Build.VERSION.SDK_INT >= 31 && NearBeacon.wanted(this) && NearBeacon.allowed(this) && !NearBeacon.canHear(this)
            && !prefs.getBoolean("nearHearAsked", false)) {
            prefs.edit().putBoolean("nearHearAsked", true).apply()
            requestPermissions(arrayOf(android.Manifest.permission.BLUETOOTH_SCAN), 41)
        } else if (NotifService.live != null && checkSelfPermission(android.Manifest.permission.ANSWER_PHONE_CALLS) != android.content.pm.PackageManager.PERMISSION_GRANTED
            && !prefs.getBoolean("answerAsked", false)) {
            // calls already show on the PC: its Answer button needs "make and manage phone calls" (asked once, never again)
            prefs.edit().putBoolean("answerAsked", true).apply()
            requestPermissions(arrayOf(android.Manifest.permission.ANSWER_PHONE_CALLS), 42)
        }
        NearBeacon.start(this)
    }
    override fun onStop() {
        super.onStop()
        NearBeacon.front = false
        if (LinkService.live?.nearAway() != true) NearBeacon.stop(this)      // or it keeps listening from the background
        runCatching { unregisterReceiver(power) }
        runCatching { unregisterReceiver(bluetooth) }
        if (!inCall) { web.onPause(); web.pauseTimers() }
    }

    override fun onResume() {
        super.onResume()
        FindPhone.stop(this)                                    // opening the app is "found it"
        takeCallFrom(intent)
        if (current != null) reroute()          // back from elsewhere: maybe on another network, maybe the PC's UI changed
    }

    /**
     * Opening the dock: every route to the PC is asked at once. The UI is shown as soon as the best one answers, or
     * after a moment regardless (it then says it's reconnecting and keeps trying), so the screen is never just black.
     */
    private fun launch(pc: Pc) {
        val shown = AtomicBoolean(false)
        web.postDelayed({ if (shown.compareAndSet(false, true)) open(pc) }, 900)
        thread(name = "abx-route") {
            val found = Reach.find(pc) ?: return@thread
            val changed = WebBundle.sync(this, found)
            runOnUiThread {
                if (inCall) { shown.set(true); adopt(found) }                        // never reload the page under a call
                else if (shown.compareAndSet(false, true) || changed || moved(found)) open(found)
                else adopt(found)
            }
        }
    }

    /** Finds the working route again (the page asks when its link drops; also on network changes and on resume). */
    @Volatile private var routing = false
    fun reroute() {
        val pc = current ?: return
        if (routing) return
        routing = true
        thread(name = "abx-reroute") {
            val found = Reach.find(pc)
            val changed = found != null && WebBundle.sync(this, found)
            runOnUiThread {
                routing = false
                when {
                    current == null -> {}                       // the finder is showing: it does its own looking
                    found == null -> js("window.onRoute && window.onRoute(false)")
                    inCall -> adopt(found)
                    changed || moved(found) -> open(found)
                    else -> { adopt(found); js("window.onRoute && window.onRoute(true)") }
                }
            }
        }
    }

    private fun moved(found: Pc) = found.ip != current?.ip || found.usb != current?.usb

    /** Same route as now, but keep what the PC just said about itself (its addresses, its UI version). */
    private fun adopt(found: Pc) { current = found; PcLink.save(this, found) }

    /** Wi-Fi joined or lost, mobile data took over, a VPN (Tailscale) came up: look for the route again once it settles. */
    private fun watchNetwork() {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
        var first = true
        runCatching {
            cm.registerDefaultNetworkCallback(object : android.net.ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: android.net.Network) {
                    if (first) { first = false; return }          // the network the app started on: launch() handles that
                    web.postDelayed({ reroute() }, 1500)
                }
                override fun onLost(network: android.net.Network) { web.postDelayed({ reroute() }, 1500) }
            })
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            immersive()
            // in front, so the clipboard is readable now: the page sends whatever was copied since last time to the PC
            web.postDelayed({ js("window.onAppFocus && window.onAppFocus()") }, 250)
        }
    }

    @Suppress("DEPRECATION")
    private fun immersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)
        }
    }

    @Deprecated("Back closes what's open in the page first (a panel, full screen), then goes home rather than closing the dock")
    override fun onBackPressed() {
        if (web.url?.startsWith("file:") == true) { super.onBackPressed(); return }
        web.evaluateJavascript("window.onBack ? window.onBack() : false") { handled -> if (handled != "true") moveTaskToBack(true) }
    }

    // ---- where we are ----
    /** [manual]: the person asked for this screen, so it must not jump straight back to the PC by itself. */
    fun showFinder(message: String = "", manual: Boolean = false) {
        current = null
        web.loadUrl("file:///android_asset/connect.html#" + android.net.Uri.encode(if (manual) "manual:$message" else message))
    }

    fun open(pc: Pc) {
        current = pc
        PcLink.save(this, pc)
        LinkService.start(this)                     // paired: the link keeps going when the app isn't in front
        web.loadUrl(pc.url)
    }

    fun savedPc(): Pc? = PcLink.pc(this)
    fun route(): String = current?.route ?: ""
    fun savedFp(): String = savedPc()?.fp ?: ""
    fun pinnedFp(): String = current?.fp ?: ""
    fun forget() { prefs.edit().remove("pc").apply(); runOnUiThread { showFinder() } }

    /** One pairing per PC, shared by its Wi-Fi and USB routes. */
    fun token(): String = current?.let { prefs.getString("token:" + it.fp, "") } ?: ""
    fun setToken(t: String) { current?.let { prefs.edit().putString("token:" + it.fp, t).apply() } }

    // ---- web client: the UI from inside the app, certificate pinning, and "PC went away" ----
    private inner class Client : WebViewClient() {
        /** Pages, scripts, styles and fonts come from the app's own copy; only /api, /ws and /app go to the PC. */
        override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
            val pc = current ?: return null
            val u = req.url
            if (req.method != "GET" || u.host != (if (pc.usb) "127.0.0.1" else pc.ip) || u.port != (if (pc.usb) pc.http else pc.https)) return null
            val path = u.path ?: "/"
            if (path.startsWith("/api/") || path.startsWith("/ws") || path == "/app" || path.startsWith("/app/") || path.endsWith(".apk")) return null
            val body = WebBundle.open(this@MainActivity, path) ?: return null
            val name = if (path == "/" || path.isEmpty()) "index.html" else path
            return WebResourceResponse(mimeOf(name), if (isText(name)) "utf-8" else null, body).apply {
                responseHeaders = mapOf("Cache-Control" to "no-store")
            }
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            val pc = current
            if (pc != null && fingerprint(error.certificate) == pc.fp) handler.proceed()
            else { handler.cancel(); showFinder("Security check failed — this isn't the PC you paired with.") }
        }

        override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
            if (!req.isForMainFrame || view.url?.startsWith("file:") == true) return
            val name = current?.host ?: "your PC"
            showFinder("Can't reach $name. Looking for it…")
        }
    }

    private fun mimeOf(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html"; "js", "mjs" -> "text/javascript"; "css" -> "text/css"; "svg" -> "image/svg+xml"; "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"; "webp" -> "image/webp"; "woff2" -> "font/woff2"; "woff" -> "font/woff"; "ttf" -> "font/ttf"
        "json" -> "application/json"; "webmanifest" -> "application/manifest+json"; "ico" -> "image/x-icon"
        else -> "application/octet-stream"
    }
    private fun isText(name: String) = mimeOf(name).let { it.startsWith("text/") || it.contains("json") || it.contains("svg") }

    private fun fingerprint(cert: SslCertificate): String? = runCatching {
        val der: ByteArray = if (Build.VERSION.SDK_INT >= 29) cert.x509Certificate!!.encoded
        else SslCertificate.saveState(cert).getByteArray("x509-certificate")!!
        MessageDigest.getInstance("SHA-256").digest(der).joinToString("") { "%02x".format(it) }
    }.getOrNull()

    // ---- haptics ----
    fun vibrate(ms: Long) {
        val v: Vibrator = if (Build.VERSION.SDK_INT >= 31) (getSystemService(VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        else @Suppress("DEPRECATION") (getSystemService(VIBRATOR_SERVICE) as Vibrator)
        if (Build.VERSION.SDK_INT >= 29 && ms <= 12) v.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK))
        else v.vibrate(VibrationEffect.createOneShot(ms.coerceIn(1, 200), VibrationEffect.DEFAULT_AMPLITUDE))
    }

    fun js(code: String) = runOnUiThread { web.evaluateJavascript(code, null) }

    // ---- voice for the AI view: Android's own speech recogniser (on-device where the phone supports it) ----
    private var recognizer: android.speech.SpeechRecognizer? = null
    private var listenAfterGrant = false
    private fun speech(j: JSONObject) = js("window.onSpeech && window.onSpeech($j)")

    fun listen() {
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            listenAfterGrant = true
            requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), 7)
            return
        }
        if (!android.speech.SpeechRecognizer.isRecognitionAvailable(this)) { speech(JSONObject().put("error", "No speech recognition on this phone")); return }
        val r = recognizer ?: android.speech.SpeechRecognizer.createSpeechRecognizer(this).also { recognizer = it }
        r.setRecognitionListener(object : android.speech.RecognitionListener {
            override fun onPartialResults(b: Bundle) {
                b.getStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { speech(JSONObject().put("partial", it)) }
            }
            override fun onResults(b: Bundle) {
                speech(JSONObject().put("text", b.getStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: ""))
            }
            override fun onError(error: Int) { speech(JSONObject().put("error", if (error == 9) "Microphone permission is needed for voice" else "Didn't catch that").put("code", error)) }
            override fun onReadyForSpeech(p: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(v: Float) {}
            override fun onBufferReceived(b: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(t: Int, p: Bundle?) {}
        })
        r.startListening(android.content.Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(android.speech.RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(android.speech.RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)            // answer soon after you stop talking
            .putExtra(android.speech.RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 700L))
    }

    // ---- sending files from the phone to the PC, from inside the app ----
    private var sending = false
    fun pickToSend() {
        if (sending) { js("window.onSend&&window.onSend({state:'busy'})"); return }
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply { addCategory(Intent.CATEGORY_OPENABLE); type = "*/*"; putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true) }
        runCatching { startActivityForResult(i, 7301) }
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(req: Int, res: Int, data: Intent?) {
        super.onActivityResult(req, res, data)
        if (req != 7301 || res != RESULT_OK || data == null) return
        val uris = ArrayList<android.net.Uri>()
        data.clipData?.let { c -> for (k in 0 until c.itemCount) uris += c.getItemAt(k).uri }
        if (uris.isEmpty()) data.data?.let { uris += it }
        if (uris.isEmpty() || sending) return
        sending = true
        val count = uris.size
        kotlin.concurrent.thread(name = "abx-send") {
            var ok = 0
            fun say(o: org.json.JSONObject) = js("window.onSend&&window.onSend(" + o + ")")
            say(org.json.JSONObject().put("state", "start").put("count", count))
            uris.forEachIndexed { idx, u ->
                val (name, size) = PcLink.describe(this, u)
                val base = org.json.JSONObject().put("count", count).put("i", idx + 1).put("name", name).put("total", size)
                say(org.json.JSONObject(base.toString()).put("state", "prog").put("done", 0))
                val r = runCatching { PcLink.uploadResumable(this, "api/phone/file", name, { contentResolver.openInputStream(u) }, size) { d -> say(org.json.JSONObject(base.toString()).put("state", "prog").put("done", d)) } }.getOrNull()
                if (r == 200 || r == 204) ok++
            }
            sending = false
            say(org.json.JSONObject().put("state", "done").put("ok", ok).put("count", count))
        }
    }

    override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, perms, results)
        if (code == 41) { NearBeacon.start(this); js("window.onNearAllowed && window.onNearAllowed()") }
        if (code != 7 || !listenAfterGrant) return
        listenAfterGrant = false
        if (results.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) listen()
        else speech(JSONObject().put("error", "Microphone permission is needed for voice"))
    }

    // ---- the assistant's voice (for calls): Android's own speech, sentence by sentence; tells the page when it has finished ----
    private var tts: android.speech.tts.TextToSpeech? = null
    private var ttsReady = false
    private val ttsWait = ArrayList<String>()
    private var spoken = 0
    private fun say(t: String) { spoken++; tts?.speak(t, android.speech.tts.TextToSpeech.QUEUE_ADD, null, "u" + System.nanoTime()) }
    fun speak(text: String) = runOnUiThread {
        if (tts == null) {
            tts = android.speech.tts.TextToSpeech(this) { st ->
                ttsReady = st == android.speech.tts.TextToSpeech.SUCCESS
                if (ttsReady) {
                    val t = tts!!
                    var r = t.setLanguage(java.util.Locale.getDefault())
                    if (r == android.speech.tts.TextToSpeech.LANG_MISSING_DATA || r == android.speech.tts.TextToSpeech.LANG_NOT_SUPPORTED) r = t.setLanguage(java.util.Locale.US)
                    if (r == android.speech.tts.TextToSpeech.LANG_MISSING_DATA || r == android.speech.tts.TextToSpeech.LANG_NOT_SUPPORTED) ttsReady = false
                    t.setAudioAttributes(android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_ASSISTANT).setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build())
                }
                if (!ttsReady) { tts = null; js("window.onVoiceError && window.onVoiceError('This phone has no speech voice. Install or enable Speech Services by Google in Settings, then try again.')"); return@TextToSpeech }
                tts?.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                    private fun one() = runOnUiThread { if (spoken > 0 && --spoken == 0) js("window.onSpokenDone && window.onSpokenDone()") }
                    override fun onStart(id: String?) {}
                    override fun onDone(id: String?) = one()
                    @Deprecated("Deprecated in Java") override fun onError(id: String?) = one()
                })
                val w = ArrayList(ttsWait); ttsWait.clear(); w.forEach { say(it) }
            }
        }
        if (ttsReady) say(text) else ttsWait.add(text)
    }
    /** A call you can't hear is worse than none: make sure the media volume is at least half. */
    fun audible() {
        val am = getSystemService(AUDIO_SERVICE) as android.media.AudioManager
        val max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC)
        runCatching { am.adjustStreamVolume(android.media.AudioManager.STREAM_MUSIC, android.media.AudioManager.ADJUST_UNMUTE, 0) }
        if (am.getStreamVolume(android.media.AudioManager.STREAM_MUSIC) < max / 2) runCatching { am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, max / 2, 0) }
    }
    fun stopSpeak() = runOnUiThread { ttsWait.clear(); spoken = 0; tts?.stop() }

    override fun onDestroy() { recognizer?.destroy(); tts?.shutdown(); if (live === this) live = null; super.onDestroy() }

    fun appVersion(): String = runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrNull() ?: "0"
    private fun deviceName(): String =
        (android.provider.Settings.Global.getString(contentResolver, android.provider.Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: Build.MODEL)
            .replace(Regex("[()\r\n]"), "").take(40)

    /** True in the build that can read notifications (see [Installer]). */
    fun hasNotifModule(): Boolean = runCatching {
        packageManager.getServiceInfo(android.content.ComponentName(this, NotifService::class.java), 0); true
    }.getOrDefault(false)

    fun installFull() { current?.let { Installer.installFull(this, it) } }

    /** Android 13+: received files show a notification only if the user allows it (asked once, the first time). */
    fun askNotifications() {
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED) return
        if (prefs.getBoolean("askedNotif", false)) return
        prefs.edit().putBoolean("askedNotif", true).apply()
        runOnUiThread { requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 8) }
    }
}

/** What the web pages can ask the app for. Runs on a background thread; UI work hops to the main thread. */
class Bridge(private val a: MainActivity) {
    @JavascriptInterface fun isApp() = true
    @JavascriptInterface fun getToken(): String = a.token()
    @JavascriptInterface fun setToken(t: String) = a.setToken(t)
    @JavascriptInterface fun vibrate(ms: Int) = a.vibrate(ms.toLong())
    @JavascriptInterface fun forget() = a.forget()

    /** Looks for PCs (this network, the cable, and the paired PC on any route incl. Tailscale); calls window.onPcs([...]). */
    @JavascriptInterface fun discover() {
        thread(name = "abx-discover") {
            val far = a.savedPc()?.let { pc -> java.util.concurrent.FutureTask { Reach.find(pc) }.also { thread(name = "abx-reach") { it.run() } } }
            val list = Discovery.find().toMutableList()
            far?.let { f -> runCatching { f.get() }.getOrNull()?.let { p -> if (list.none { it.fp == p.fp && it.ip == p.ip && it.usb == p.usb }) list += p } }
            val arr = JSONArray().apply { list.forEach { put(it.toJson()) } }
            a.js("window.onPcs && window.onPcs($arr)")
        }
    }

    /** The dock page lost the PC: look for it on every route (calls window.onRoute(ok), or reopens on the new route). */
    @JavascriptInterface fun reroute() = a.runOnUiThread { a.reroute() }
    /** "usb", "wifi" or "tailscale". */
    @JavascriptInterface fun route(): String = a.route()
    /** For Setup's About line: this app's version, the UI version in use, and the route. */
    @JavascriptInterface fun about(): String =
        JSONObject().put("app", a.appVersion()).put("ui", WebBundle.active(a)).put("route", a.route()).toString()
    /** Back to the PC finder without forgetting the pairing. */
    @JavascriptInterface fun findPc() = a.runOnUiThread { a.showFinder(manual = true) }

    // The page's settings live in the app, not in the browser storage of one address: Wi-Fi, USB and Tailscale are
    // different addresses, and the settings must follow the dock across them.
    private val store get() = a.getSharedPreferences("abxweb", android.content.Context.MODE_PRIVATE)
    @JavascriptInterface fun getItem(k: String): String? = store.getString(k, null)
    @JavascriptInterface fun setItem(k: String, v: String) { store.edit().putString(k, v).apply() }
    @JavascriptInterface fun removeItem(k: String) { store.edit().remove(k).apply() }

    /** A typed-in address. Calls window.onPcs([pc]) or window.onPcs([]) if nothing answered. */
    @JavascriptInterface fun lookup(address: String) {
        thread(name = "abx-lookup") {
            val pc = Discovery.at(address)
            val arr = JSONArray().apply { pc?.let { put(it.toJson()) } }
            a.js("window.onPcs && window.onPcs($arr, true)")
        }
    }

    @JavascriptInterface fun connect(json: String) {
        val pc = Pc.fromJson(JSONObject(json))
        a.runOnUiThread { a.open(pc) }
    }

    /** A file sent from the PC: downloaded natively over the same pinned connection, saved to Downloads. */
    @JavascriptInterface fun download(url: String, name: String) {
        a.askNotifications()
        thread(name = "abx-download") {
            val saved = Downloads.save(a, url, name, a.pinnedFp())
            val id = saved?.let { Received.add(a, it.first, it.second, name) } ?: 0
            a.js("window.onSaved && window.onSaved(${JSONObject.quote(name)}, ${saved != null}, $id)")
        }
    }

    /** Opens a received file in whatever app handles it (Word, a PDF reader, Photos, …). */
    @JavascriptInterface fun openFile(id: Int) {
        a.runOnUiThread { if (!Received.open(a, id)) android.widget.Toast.makeText(a, "No app on this phone opens that file", android.widget.Toast.LENGTH_SHORT).show() }
    }

    /** The assistant's voice: speak(text) queues it; window.onSpokenDone() when everything queued has been said. */
    @JavascriptInterface fun speak(text: String) { a.audible(); a.speak(text) }
    @JavascriptInterface fun stopSpeak() = a.stopSpeak()
    /** The message of a call the assistant just made to this phone (answered from the ringing screen), once; null when there is none. */
    @JavascriptInterface fun takeCall(): String? = a.pendingCall
    /** The page began a call (clears the pending message, and stops the page being reloaded under it) / the call ended. */
    @JavascriptInterface fun callAccepted() { a.pendingCall = null; a.inCall = true }
    @JavascriptInterface fun callEnded() { a.inCall = false }
    /** Wake-on-LAN: whether the PC's address is known, and sending the wake-up packet. */
    @JavascriptInterface fun wolKnown(): Boolean = Wake.known(a)
    @JavascriptInterface fun wakePc(): Boolean = Wake.send(a)
    /** Opens Android's file picker; the chosen files go to the PC and window.onSend({state, ...}) reports how it is going. */
    @JavascriptInterface fun sendToPc() = a.runOnUiThread { a.pickToSend() }

    /** Voice for the AI view; results come back through window.onSpeech({partial} | {text} | {error}). */
    @JavascriptInterface fun listen() = a.runOnUiThread { a.listen() }

    /** Phone notifications on the PC: is Notification access granted, and the screen where the user grants it. */
    @JavascriptInterface fun notifAllowed(): Boolean {
        val list = android.provider.Settings.Secure.getString(a.contentResolver, "enabled_notification_listeners") ?: return false
        return list.contains(android.content.ComponentName(a, NotifService::class.java).flattenToString())
    }
    @JavascriptInterface fun openNotifAccess() {
        a.runOnUiThread { runCatching { a.startActivity(android.content.Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) } }
    }

    /** "Notifications on PC" needs the full build; the one from the browser doesn't have it. */
    @JavascriptInterface fun hasNotifModule(): Boolean = a.hasNotifModule()
    @JavascriptInterface fun installFull() = a.installFull()
    @JavascriptInterface fun canInstall(): Boolean = a.packageManager.canRequestPackageInstalls()

    /** A lyric card (PNG, base64): saved to Pictures/AbxDock, where the gallery finds it. Returns whether it worked. */
    @JavascriptInterface fun saveImage(b64: String, name: String): Boolean = saveCard(b64, name) != null

    /** Saves the card, then opens the share sheet for it. */
    @JavascriptInterface fun shareImage(b64: String, name: String) {
        val uri = saveCard(b64, name) ?: return
        a.runOnUiThread {
            runCatching {
                val send = android.content.Intent(android.content.Intent.ACTION_SEND).setType("image/png")
                    .putExtra(android.content.Intent.EXTRA_STREAM, uri).addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
                a.startActivity(android.content.Intent.createChooser(send, "Share lyric card"))
            }
        }
    }

    private fun saveCard(b64: String, name: String): android.net.Uri? = runCatching {
        val bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT)
        val v = android.content.ContentValues().apply {
            put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, name)
            put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/AbxDock")
        }
        val uri = a.contentResolver.insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v) ?: return null
        a.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
        uri
    }.getOrNull()

    /** Earbuds' charge needs Android's "Nearby devices" permission (Android 12+). */
    @JavascriptInterface fun budsAllowed(): Boolean = android.os.Build.VERSION.SDK_INT < 31 ||
        a.checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) == android.content.pm.PackageManager.PERMISSION_GRANTED
    @JavascriptInterface fun askBuds() {
        if (android.os.Build.VERSION.SDK_INT >= 31) a.runOnUiThread { a.requestPermissions(arrayOf(android.Manifest.permission.BLUETOOTH_CONNECT), 9) }
    }

    /** The clipboard text, for the PC bridge. Android only lets the app in front read it. */
    @JavascriptInterface fun getClip(): String {
        var out = ""
        val latch = java.util.concurrent.CountDownLatch(1)
        a.runOnUiThread {
            out = runCatching {
                val cm = a.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(a)?.toString() ?: ""
            }.getOrDefault("")
            latch.countDown()
        }
        latch.await(800, java.util.concurrent.TimeUnit.MILLISECONDS)
        return out
    }
    @JavascriptInterface fun setClip(text: String) {
        a.runOnUiThread { runCatching { (a.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager).setPrimaryClip(android.content.ClipData.newPlainText("AbxDock", text)) } }
    }

    /** What the background link needs, for Setup: is it running, and which permissions are in place. */
    @JavascriptInterface fun background(): String {
        val pm = a.getSystemService(android.content.Context.POWER_SERVICE) as android.os.PowerManager
        return JSONObject()
            .put("running", LinkService.live != null)
            .put("battery", pm.isIgnoringBatteryOptimizations(a.packageName))
            .put("overlay", android.provider.Settings.canDrawOverlays(a))
            .put("logs", a.checkSelfPermission("android.permission.READ_LOGS") == android.content.pm.PackageManager.PERMISSION_GRANTED)
            .put("photos", photosAllowed())
            .put("notif", android.os.Build.VERSION.SDK_INT < 33 || a.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED)
            .toString()
    }
    @JavascriptInterface fun photosAllowed(): Boolean = a.checkSelfPermission(if (android.os.Build.VERSION.SDK_INT >= 33) android.Manifest.permission.READ_MEDIA_IMAGES else android.Manifest.permission.READ_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED
    @JavascriptInterface fun askPhotos() { a.runOnUiThread { a.requestPermissions(arrayOf(if (android.os.Build.VERSION.SDK_INT >= 33) android.Manifest.permission.READ_MEDIA_IMAGES else android.Manifest.permission.READ_EXTERNAL_STORAGE), 10) } }

    /** Walks through the two switches Android wants a person to flip: no battery limits, and "display over other apps". */
    @JavascriptInterface fun allowBackground(which: String) {
        a.runOnUiThread {
            runCatching {
                val pkg = android.net.Uri.parse("package:" + a.packageName)
                when (which) {
                    "battery" -> a.startActivity(android.content.Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkg))
                    "overlay" -> a.startActivity(android.content.Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, pkg))
                    "notif" -> a.askNotifications()
                }
            }
        }
    }

    // ---- bring it close ----
    @JavascriptInterface fun nearState(): String = NearBeacon.state(a)
    @JavascriptInterface fun nearId(): String = NearBeacon.id(a)
    @JavascriptInterface fun nearMode(): String = NearBeacon.mode(a)
    /** The greeting's "Newest photo": the latest picture on the phone (a WhatsApp one just opened, say) goes to the PC. */
    @JavascriptInterface fun sendNewestPhoto(): Boolean {
        val media = android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val id = runCatching { a.contentResolver.query(media, arrayOf("_id"), null, null, "date_added DESC")?.use { if (it.moveToFirst()) it.getLong(0) else null } }.getOrNull() ?: return false
        a.runOnUiThread {
            a.startActivity(android.content.Intent(a, ShareActivity::class.java).setAction(android.content.Intent.ACTION_SEND).setType("image/*")
                .putExtra(android.content.Intent.EXTRA_STREAM, android.content.ContentUris.withAppendedId(media, id)))
        }
        return true
    }
    @JavascriptInterface fun nearConfig(pc: String, close: Int) {
        NearBeacon.pc = pc.takeIf { Regex("^[0-9a-f]{8}$").matches(it) }
        NearBeacon.close = close.coerceIn(-90, -15)
    }
    @JavascriptInterface fun nearCalibrate() = a.runOnUiThread {
        NearBeacon.calibrate { v -> a.js("window.onNearCal && window.onNearCal(${org.json.JSONArray(v)})") }
    }
    @JavascriptInterface fun setNear(on: Boolean) = a.runOnUiThread {
        NearBeacon.want(a, on)
        if (on && android.os.Build.VERSION.SDK_INT >= 31 && (!NearBeacon.allowed(a) || !NearBeacon.canHear(a)))
            a.requestPermissions(arrayOf(android.Manifest.permission.BLUETOOTH_SCAN, android.Manifest.permission.BLUETOOTH_ADVERTISE), 41)
        else if (on) NearBeacon.start(a)
    }
    @JavascriptInterface fun dropFx() = a.runOnUiThread { DropFx.play(a.web) }

    // ---- battery ----
    @JavascriptInterface fun screenMode(): String = a.screenMode()
    @JavascriptInterface fun setScreenMode(mode: String) = a.runOnUiThread { a.setScreenMode(mode) }

    // ---- the PC as a second screen (Spacedesk's own viewer does the picture) ----
    private val spacedesk = "ph.spacedesk.beta"
    @JavascriptInterface fun hasSpacedesk(): Boolean = a.packageManager.getLaunchIntentForPackage(spacedesk) != null
    @JavascriptInterface fun openSpacedesk(): Boolean {
        val i = a.packageManager.getLaunchIntentForPackage(spacedesk) ?: return false
        a.runOnUiThread { a.startActivity(i) }
        return true
    }

    /** Mirror this screen to the PC (Android asks to allow it). */
    @JavascriptInterface fun startCast() = a.runOnUiThread { a.startActivity(android.content.Intent(a, CastActivity::class.java)) }
    @JavascriptInterface fun casting(): Boolean = CastService.live != null

    /** What this phone is playing (needs Notification access), for Standby when no PC is connected. */
    @JavascriptInterface fun nowPlaying(): String = (NotifService.live?.snapshot() ?: JSONObject().put("active", false)).toString()

    /** The battery: level and whether it is really taking charge. */
    @JavascriptInterface fun battery(): String {
        val i = a.registerReceiver(null, android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED))
        val level = i?.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = i?.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, 100) ?: 100
        val charging = i?.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, -1) == android.os.BatteryManager.BATTERY_STATUS_CHARGING
        return JSONObject().put("level", if (level < 0 || scale <= 0) -1 else Math.round(level * 100f / scale)).put("charging", charging).toString()
    }

    /** A plain HTTPS GET for the lyrics lookup (lrclib only). The answer comes back through window.onHttp(id, status, body). */
    @JavascriptInterface fun httpGet(id: Int, url: String) {
        if (!url.startsWith("https://lrclib.net/")) { a.js("window.onHttp && window.onHttp($id, 0, '')"); return }
        thread(name = "abx-http") {
            val r = runCatching {
                val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                c.connectTimeout = 6000; c.readTimeout = 9000
                c.setRequestProperty("User-Agent", "AbxDock/" + a.appVersion())
                try {
                    val code = c.responseCode
                    code to ((if (code in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: "")
                } finally { c.disconnect() }
            }.getOrNull()
            a.js("window.onHttp && window.onHttp($id, ${r?.first ?: 0}, ${JSONObject.quote(r?.second ?: "")})")
        }
    }

    /** The PC we used last time, by certificate — the finder reconnects to it on its own, even at a new IP. */
    @JavascriptInterface fun savedFp(): String = a.savedFp()
}
