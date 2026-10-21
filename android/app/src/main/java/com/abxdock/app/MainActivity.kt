package com.abxdock.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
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
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * AbxDock for Android: a full-screen, always-awake home for the dock UI that the PC serves.
 * Finds the PC by itself (Wi-Fi, hotspot or USB), and over the air only talks to the exact
 * certificate it saw when it paired — so the link is encrypted and can't be impersonated.
 */
class MainActivity : Activity() {
    lateinit var web: WebView
    companion object { @Volatile var live: MainActivity? = null }
    private val prefs by lazy { getSharedPreferences("abxdock", Context.MODE_PRIVATE) }
    private var current: Pc? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        live = this
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)       // a dock never sleeps while it's open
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
        val saved = savedPc()
        if (saved != null) open(saved) else showFinder()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) immersive()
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
    fun showFinder(message: String = "") {
        current = null
        web.loadUrl("file:///android_asset/connect.html#" + android.net.Uri.encode(message))
    }

    fun open(pc: Pc) {
        current = pc
        prefs.edit().putString("pc", pc.toJson().toString()).apply()
        web.loadUrl(pc.url)
    }

    private fun savedPc(): Pc? = prefs.getString("pc", null)?.let { runCatching { Pc.fromJson(JSONObject(it)) }.getOrNull() }
    fun savedFp(): String = savedPc()?.fp ?: ""
    fun pinnedFp(): String = current?.fp ?: ""
    fun forget() { prefs.edit().remove("pc").apply(); runOnUiThread { showFinder() } }

    /** One pairing per PC, shared by its Wi-Fi and USB routes. */
    fun token(): String = current?.let { prefs.getString("token:" + it.fp, "") } ?: ""
    fun setToken(t: String) { current?.let { prefs.edit().putString("token:" + it.fp, t).apply() } }

    // ---- web client: certificate pinning and "PC went away" ----
    private inner class Client : WebViewClient() {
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
            override fun onError(error: Int) { speech(JSONObject().put("error", "Didn't catch that")) }
            override fun onReadyForSpeech(p: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(v: Float) {}
            override fun onBufferReceived(b: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(t: Int, p: Bundle?) {}
        })
        r.startListening(android.content.Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(android.speech.RecognizerIntent.EXTRA_PARTIAL_RESULTS, true))
    }

    override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, perms, results)
        if (code != 7 || !listenAfterGrant) return
        listenAfterGrant = false
        if (results.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) listen()
        else speech(JSONObject().put("error", "Microphone permission is needed for voice"))
    }

    override fun onDestroy() { recognizer?.destroy(); if (live === this) live = null; super.onDestroy() }

    private fun appVersion(): String = runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrNull() ?: "0"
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

    /** Looks for PCs and calls window.onPcs([...]) when done. */
    @JavascriptInterface fun discover() {
        thread(name = "abx-discover") {
            val list = Discovery.find()
            val arr = JSONArray().apply { list.forEach { put(it.toJson()) } }
            a.js("window.onPcs && window.onPcs($arr)")
        }
    }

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

    /** The PC we used last time, by certificate — the finder reconnects to it on its own, even at a new IP. */
    @JavascriptInterface fun savedFp(): String = a.savedFp()
}
