package com.abxdock.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Canvas
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.BatteryManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Mirrors this phone's notifications to the paired PC's Dynamic Island, and carries out what the PC sends back:
 * reply (through the app's own quick-reply, exactly like replying from the shade) or dismiss.
 * Android binds this service itself once the user allows "Notification access" for AbxDock.
 *
 * Since it is allowed to see media sessions too, it also tells the PC what this phone is playing (so the PC's notch and
 * every dock screen show it, lyrics included) and carries out play/pause from the PC. The link to the PC itself (alarms,
 * battery, clipboard) lives in [LinkService], which keeps running when this one isn't allowed.
 */
class NotifService : NotificationListenerService() {
    private val shown = ConcurrentHashMap<String, StatusBarNotification>()   // what the PC is showing, by key
    private val iconSent = ConcurrentHashMap.newKeySet<String>()
    private val out = Executors.newSingleThreadExecutor()                       // posts in order, off the main thread
    @Volatile private var listening = false
    companion object { @Volatile var live: NotifService? = null }

    override fun onListenerConnected() {
        listening = true
        live = this
        mediaThread = Thread({ mediaLoop() }, "abx-media").apply { isDaemon = true; start() }
        LinkService.start(this)                               // the background link (alarms, battery, clipboard) rides along
    }

    // The ringer silenced from the PC: Android lets a notification listener hush call sounds and vibration while it asks to,
    // without declining the call. It is given back the moment that call stops ringing (or after a minute, whatever happens).
    private var silenced: String? = null
    private val main = Handler(Looper.getMainLooper())
    private val unsilence = Runnable { quiet(null) }
    private fun quiet(key: String?) {
        silenced = key
        main.removeCallbacks(unsilence)
        runCatching { requestListenerHints(if (key == null) 0 else HINT_HOST_DISABLE_CALL_EFFECTS) }
        if (key != null) main.postDelayed(unsilence, 60_000)
    }

    override fun onListenerDisconnected() {
        silenced = null
        main.removeCallbacks(callWatch); callKey = null; callSbn = null; watchMode(false)
        listening = false
        if (live === this) live = null
        mediaThread?.interrupt()
    }

    // ---- what this phone is playing ----
    private var mediaThread: Thread? = null
    @Volatile private var controller: MediaController? = null
    private var lastSig = ""
    private var lastPostAt = 0L
    private var lastPos = 0L
    private var lastArtKey = ""
    private var lastArtAt = 0L

    private fun mediaLoop() {
        val msm = getSystemService(Context.MEDIA_SESSION_SERVICE) as MediaSessionManager
        val me = ComponentName(this, NotifService::class.java)
        while (listening) {
            runCatching { pollMedia(msm, me) }
            sleep(2000)
        }
    }

    private fun pollMedia(msm: MediaSessionManager, me: ComponentName) {
        val all = msm.getActiveSessions(me).filter { it.packageName != packageName }
        val c = all.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PLAYING }
            ?: all.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PAUSED && it.metadata != null }
        controller = c
        val md = c?.metadata
        val title = md?.getString(MediaMetadata.METADATA_KEY_TITLE)?.trim() ?: ""
        val artist = (md?.getString(MediaMetadata.METADATA_KEY_ARTIST) ?: md?.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST))?.trim() ?: ""
        if (c == null || (title.isEmpty() && artist.isEmpty())) {
            if (lastSig != "none") { lastSig = "none"; PcLink.call(this, "POST", "api/phone/media", JSONObject().put("active", false)) }
            return
        }
        val st = c.playbackState
        val playing = st?.state == PlaybackState.STATE_PLAYING
        val now = SystemClock.elapsedRealtime()
        val pos = (st?.position ?: 0L) + if (playing && st != null) ((now - st.lastPositionUpdateTime) * st.playbackSpeed).toLong() else 0L
        val dur = md?.getLong(MediaMetadata.METADATA_KEY_DURATION) ?: 0L
        val album = md?.getString(MediaMetadata.METADATA_KEY_ALBUM)?.trim() ?: ""
        val key = "$title|$artist|$album"
        val sig = "$key|$playing|$dur"
        val expected = lastPos + if (playing) now - lastPostAt else 0L
        val drift = kotlin.math.abs(pos - expected)
        if (sig == lastSig && drift < 1500 && now - lastPostAt < 5000) return           // nothing new; a steady beat every 5 s keeps the PC in step
        val app = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(c.packageName, 0)).toString() }.getOrDefault(c.packageName)
        val j = JSONObject().put("active", true).put("title", title).put("artist", artist).put("album", album).put("app", app)
            .put("playing", playing).put("pos", pos / 1000.0).put("dur", dur / 1000.0).put("artKey", key)
        if (key != lastArtKey || now - lastArtAt > 30_000) {
            cover(md)?.let { j.put("art", it); lastArtAt = now }
            lastArtKey = key
        }
        lastSig = sig; lastPostAt = now; lastPos = pos
        PcLink.call(this, "POST", "api/phone/media", j)
    }

    /** The cover as a small JPEG (base64), or null. */
    private fun cover(md: MediaMetadata?): String? = runCatching {
        val b = md?.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART) ?: md?.getBitmap(MediaMetadata.METADATA_KEY_ART)
            ?: md?.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON) ?: return@runCatching null
        val k = 360f / maxOf(b.width, b.height)
        val s = if (k < 1f) Bitmap.createScaledBitmap(b, (b.width * k).toInt(), (b.height * k).toInt(), true) else b
        val o = ByteArrayOutputStream(); s.compress(Bitmap.CompressFormat.JPEG, 82, o)
        Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP)
    }.getOrNull()

    private var snapArtKey = ""
    private var snapArt = ""

    /** What this phone is playing right now, for the dock's own Standby when no PC is connected. */
    fun snapshot(): JSONObject {
        val c = controller ?: return JSONObject().put("active", false)
        val md = c.metadata ?: return JSONObject().put("active", false)
        val title = md.getString(MediaMetadata.METADATA_KEY_TITLE)?.trim() ?: ""
        val artist = (md.getString(MediaMetadata.METADATA_KEY_ARTIST) ?: md.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST))?.trim() ?: ""
        if (title.isEmpty() && artist.isEmpty()) return JSONObject().put("active", false)
        val st = c.playbackState
        val playing = st?.state == PlaybackState.STATE_PLAYING
        val now = SystemClock.elapsedRealtime()
        val pos = (st?.position ?: 0L) + if (playing && st != null) ((now - st.lastPositionUpdateTime) * st.playbackSpeed).toLong() else 0L
        val album = md.getString(MediaMetadata.METADATA_KEY_ALBUM)?.trim() ?: ""
        val key = "$title|$artist|$album"
        if (key != snapArtKey) { snapArt = cover(md) ?: ""; snapArtKey = key }
        val app = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(c.packageName, 0)).toString() }.getOrDefault("")
        return JSONObject().put("active", true).put("title", title).put("artist", artist).put("album", album).put("app", app)
            .put("playing", playing).put("pos", pos / 1000.0).put("dur", (md.getLong(MediaMetadata.METADATA_KEY_DURATION)) / 1000.0).put("art", snapArt)
    }

    private fun mediaCommand(a: JSONObject) {
        val t = controller?.transportControls ?: return
        when (a.optString("cmd")) {
            "toggle" -> if (controller?.playbackState?.state == PlaybackState.STATE_PLAYING) t.pause() else t.play()
            "next" -> t.skipToNext()
            "prev" -> t.skipToPrevious()
            "seek" -> t.seekTo((a.optDouble("v", 0.0) * 1000).toLong())
        }
        lastSig = ""                                                              // tell the PC how it went right away
    }

    // ---- a call, followed from the first ring until the line is closed ----
    // The dialer redraws its notification many times (and swaps it when answered), so the notification alone can't say
    // when a call ends: that made it vanish from the PC after a second or two. The phone's audio mode says whether it is
    // ringing or being talked on, and the call is over only when both that and the notification agree.
    // Hanging up shows the moment the audio mode goes back to normal (Android 12+ says so as it happens), which also
    // catches a call ended and another dialled within a second: that used to run on as one call, its clock still going.
    // While talking, the PC hears "still on" every half minute, so a lost "it's over" can't leave a call up for hours.
    @Volatile private var callKey: String? = null
    @Volatile private var callSbn: StatusBarNotification? = null
    private var callState = ""
    private var quietFor = 0
    private var bare = 0
    private var saidAt = 0L
    private val callWatch = object : Runnable {
        override fun run() {
            val key = callKey ?: return
            val pkg = callSbn?.packageName ?: return endCall()
            val latest = runCatching { activeNotifications.firstOrNull { it.packageName == pkg && it.notification.category == Notification.CATEGORY_CALL } }.getOrNull()
            val mode = (getSystemService(Context.AUDIO_SERVICE) as AudioManager).mode
            val talking = mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION
            val state = when {
                talking -> "talking"
                mode == AudioManager.MODE_RINGTONE -> "ringing"
                latest != null -> if (isIncomingCall(latest.notification)) "ringing" else "talking"
                else -> ""
            }
            bare = if (latest == null) bare + 1 else 0
            val now = SystemClock.elapsedRealtime()
            if (state == "" || bare > 12) {                       // gone for about two seconds, or long without any notification
                if (++quietFor >= 3 || bare > 12) { endCall(); return }
            } else {
                quietFor = 0
                if (latest != null) callSbn = latest
                if (state != callState || (state == "talking" && now - saidAt > 30_000)) {
                    callState = state; saidAt = now
                    callSbn?.let { s -> out.execute { send(s, key, state) } }
                }
            }
            main.postDelayed(this, 700)
        }
    }

    private var modeListener: Any? = null                       // an AudioManager.OnModeChangedListener (Android 12+)
    private fun watchMode(on: Boolean) {
        if (android.os.Build.VERSION.SDK_INT < 31) return
        val am = getSystemService(AudioManager::class.java) ?: return
        if (on && modeListener == null) {
            val l = AudioManager.OnModeChangedListener { mode ->
                if (mode == AudioManager.MODE_NORMAL && callKey != null && callState == "talking") endCall()    // hung up
            }
            runCatching { am.addOnModeChangedListener(mainExecutor, l); modeListener = l }
        } else if (!on) {
            (modeListener as? AudioManager.OnModeChangedListener)?.let { runCatching { am.removeOnModeChangedListener(it) } }
            modeListener = null
        }
    }

    private fun endCall() {
        val key = callKey ?: return
        callKey = null; callSbn = null; callState = ""
        main.removeCallbacks(callWatch)
        watchMode(false)
        if (silenced == key) quiet(null)
        shown.remove(key)
        out.execute {                                             // the PC must hear this one, or the call stays on its notch
            for (i in 0 until 4) {
                if (PcLink.call(this, "POST", "api/phone/gone", JSONObject().put("key", key)) != null) break
                sleep(2000)
            }
        }
    }

    // ---- answering from the PC ----
    // Android 14+ won't let the dialer's own Answer button open its call screen when pressed from the background (it is
    // refused outright), so the phone's own dialer is answered through Android's call service, which needs "make and
    // manage phone calls" (asked once in the app). Decline and Hang up are plain buttons with no screen, so they work as they are.
    private fun telecom() = getSystemService(Context.TELECOM_SERVICE) as? android.telecom.TelecomManager
    private fun viaTelecom(pkg: String) = android.os.Build.VERSION.SDK_INT >= 26 &&
        checkSelfPermission(android.Manifest.permission.ANSWER_PHONE_CALLS) == android.content.pm.PackageManager.PERMISSION_GRANTED &&
        pkg == runCatching { telecom()?.defaultDialerPackage }.getOrNull()
    /** Whether the PC may offer Answer: only when it would really work. */
    private fun canAnswer(sbn: StatusBarNotification): Boolean {
        if (viaTelecom(sbn.packageName)) return true
        val a = callAction(sbn.notification, true) ?: return false
        return android.os.Build.VERSION.SDK_INT < 34 || !a.actionIntent.isActivity
    }
    @android.annotation.SuppressLint("MissingPermission")
    private fun answer(sbn: StatusBarNotification) {
        if (viaTelecom(sbn.packageName)) { runCatching { telecom()?.acceptRingingCall() }; return }
        callAction(sbn.notification, true)?.let { runCatching { press(it.actionIntent) } }
    }

    /** Presses another app's button. One that opens a screen also needs this app's say-so on Android 14+. */
    private fun press(p: PendingIntent, fill: Intent? = null) {
        if (android.os.Build.VERSION.SDK_INT >= 34) {
            val mode = if (android.os.Build.VERSION.SDK_INT >= 36) android.app.ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_ALWAYS
                else @Suppress("DEPRECATION") android.app.ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
            p.send(this, 0, fill, null, null, null, android.app.ActivityOptions.makeBasic().setPendingIntentBackgroundActivityStartMode(mode).toBundle())
        } else p.send(this, 0, fill)
    }

    // apps' own reply buttons stay usable after their notification is cleared (a reply typed on the PC a little later)
    private val replies = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, Notification.Action>() {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Notification.Action>?) = size > 60
    })

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val n = sbn.notification
        if (sbn.packageName != packageName && n.category == Notification.CATEGORY_CALL) {
            if (callKey == null) {
                if (!isIncomingCall(n)) return                    // a call placed from the phone: nothing to announce
                callKey = sbn.key; callSbn = sbn; callState = "ringing"; quietFor = 0; bare = 0; saidAt = SystemClock.elapsedRealtime()
                shown[sbn.key] = sbn
                out.execute { send(sbn, sbn.key, "ringing") }
                main.postDelayed(callWatch, 700)
                watchMode(true)
            } else if (sbn.packageName == callSbn?.packageName) callSbn = sbn
            return
        }
        if (!worthShowing(sbn)) return
        shown[sbn.key] = sbn
        replyAction(n)?.let { replies[sbn.key] = it }
        out.execute { send(sbn) }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        if (sbn.key == callKey || sbn.notification.category == Notification.CATEGORY_CALL) return    // the watch above decides
        if (sbn.key == silenced) quiet(null)
        if (shown.remove(sbn.key) == null) return
        out.execute { PcLink.call(this, "POST", "api/phone/gone", JSONObject().put("key", sbn.key)) }
    }

    /**
     * A phone ringing. The dialer posts it as an "ongoing" call notification, so it needs its own test (the general rule
     * below would drop it): a call-category notification that is incoming (Android 12+ says so outright; older phones
     * give themselves away with a full-screen intent or answer/decline buttons).
     */
    private fun isIncomingCall(n: Notification): Boolean {
        if (n.category != Notification.CATEGORY_CALL) return false
        if (android.os.Build.VERSION.SDK_INT >= 31) {
            val t = n.extras.getInt("android.callType", 0)
            if (t != 0) return t == 1
        }
        return n.fullScreenIntent != null || (n.actions?.size ?: 0) >= 2
    }

    private val answerWords = Regex("answer|accept|pick", RegexOption.IGNORE_CASE)
    private val declineWords = Regex("decline|reject|dismiss|hang|end", RegexOption.IGNORE_CASE)
    private fun callAction(n: Notification, answer: Boolean): Notification.Action? =
        n.actions?.firstOrNull { (if (answer) answerWords else declineWords).containsMatchIn(it.title ?: "") && it.actionIntent != null }

    /** Things a person would want on their PC: not our own, not ongoing (music, downloads, navigation), not group headers. */
    private fun worthShowing(sbn: StatusBarNotification): Boolean {
        val n = sbn.notification
        if (sbn.packageName == packageName) return false
        if (isIncomingCall(n)) return true
        if (sbn.isOngoing) return false
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return false
        if (n.category in setOf(Notification.CATEGORY_TRANSPORT, Notification.CATEGORY_SERVICE, Notification.CATEGORY_PROGRESS, Notification.CATEGORY_SYSTEM)) return false
        return title(n).isNotEmpty() || text(n).isNotEmpty()
    }

    private fun title(n: Notification): String =
        (n.extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) ?: n.extras.getCharSequence(Notification.EXTRA_TITLE))?.toString()?.trim() ?: ""

    private fun text(n: Notification): String =
        (n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: n.extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim()?.take(400) ?: ""

    /** The action that takes typed text (WhatsApp, Telegram, Messages, Slack, …). */
    private fun replyAction(n: Notification): Notification.Action? =
        n.actions?.firstOrNull { it.remoteInputs?.isNotEmpty() == true && android.os.Build.VERSION.SDK_INT >= 28 && it.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY }
            ?: n.actions?.firstOrNull { a -> a.remoteInputs?.any { it.allowFreeFormInput } == true }

    private fun send(sbn: StatusBarNotification, key: String = sbn.key, state: String = "") {
        val n = sbn.notification
        val pkg = sbn.packageName
        val app = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
        val j = JSONObject().put("key", key).put("pkg", pkg).put("app", app).put("title", title(n)).put("text", text(n))
            .put("at", sbn.postTime).put("reply", replyAction(n) != null)
        if (state != "") {
            j.put("call", true).put("state", state).put("reply", false).put("beat", true)      // beat: says "still on" while talking
                .put("answer", state == "ringing" && canAnswer(sbn)).put("decline", callAction(n, false) != null)
            if (text(n).isEmpty()) j.put("text", if (state == "talking") "On call" else "Incoming call")
        }
        if (pkg !in iconSent) icon(pkg)?.let { j.put("icon", it) }
        val r = PcLink.call(this, "POST", "api/phone/notif", j) ?: return
        if (r.first == 200) {
            if (j.has("icon")) iconSent.add(pkg)
            if (runCatching { JSONObject(r.second).optBoolean("needIcon") }.getOrDefault(false)) {   // the PC restarted: send it again
                iconSent.remove(pkg)
                icon(pkg)?.let { PcLink.call(this, "POST", "api/phone/notif", j.put("icon", it)); iconSent.add(pkg) }
            }
        }
    }

    private fun icon(pkg: String): String? = runCatching {
        val d = packageManager.getApplicationIcon(pkg)
        val b = Bitmap.createBitmap(144, 144, Bitmap.Config.ARGB_8888)
        d.setBounds(0, 0, 144, 144); d.draw(Canvas(b))
        val o = ByteArrayOutputStream(); b.compress(Bitmap.CompressFormat.PNG, 100, o)
        "data:image/png;base64," + Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP)
    }.getOrNull()

    private fun sleep(ms: Long) = try { Thread.sleep(ms) } catch (_: InterruptedException) { }

    /** What the PC asks of the listener (the link service passes it on): media controls, replying, dismissing, calls. */
    fun handle(a: JSONObject) {
        when (a.optString("a")) {
            "media" -> { mediaCommand(a); return }
        }
        val key = a.optString("key")
        val sbn = (if (key == callKey) callSbn else null) ?: shown[key] ?: runCatching { activeNotifications.firstOrNull { it.key == key } }.getOrNull()
        if (sbn == null) { if (a.optString("a") == "reply") replies[key]?.let { reply(it, a.optString("text")) }; return }
        when (a.optString("a")) {
            "open" -> runCatching { press(sbn.notification.contentIntent ?: return) }
            "call" -> {
                if (a.optString("which") == "answer") answer(sbn)
                else callAction(sbn.notification, false)?.let { runCatching { press(it.actionIntent) } }
            }
            "silence" -> quiet(key)
            "dismiss" -> cancelNotification(key)
            "reply" -> (replyAction(sbn.notification) ?: replies[key])?.let { reply(it, a.optString("text")) }
        }
    }

    private fun reply(action: Notification.Action, typed: String) {
        val inputs = action.remoteInputs ?: return
        val results = Bundle().apply { inputs.forEach { putCharSequence(it.resultKey, typed) } }
        val intent = Intent()
        RemoteInput.addResultsToIntent(inputs, intent, results)
        runCatching { action.actionIntent.send(this, 0, intent) }
    }
}
