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
 * every dock screen show it, lyrics included, and the controls work), how full the battery is, and it carries out
 * clipboard text and play/pause the PC sends back.
 */
class NotifService : NotificationListenerService() {
    private val shown = ConcurrentHashMap<String, StatusBarNotification>()   // what the PC is showing, by key
    private val iconSent = ConcurrentHashMap.newKeySet<String>()
    private val out = Executors.newSingleThreadExecutor()                       // posts in order, off the main thread
    @Volatile private var listening = false
    private var poller: Thread? = null

    override fun onListenerConnected() {
        listening = true
        poller = Thread({ pollLoop() }, "abx-notif-poll").apply { isDaemon = true; start() }
        mediaThread = Thread({ mediaLoop() }, "abx-media").apply { isDaemon = true; start() }
        runCatching { registerReceiver(batReceiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) }
        runCatching {
            registerReceiver(btReceiver, IntentFilter().apply {
                addAction("android.bluetooth.device.action.BATTERY_LEVEL_CHANGED")
                addAction(BluetoothDevice.ACTION_ACL_CONNECTED); addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
            })
        }
    }

    override fun onListenerDisconnected() {
        listening = false
        poller?.interrupt()
        mediaThread?.interrupt()
        runCatching { unregisterReceiver(batReceiver) }
        runCatching { unregisterReceiver(btReceiver) }
    }

    // ---- the phone's battery, for the PC's notch ----
    private var batPct = -1
    private var batCharging = false
    private var batSentAt = 0L
    private val batReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
            if (level < 0 || scale <= 0) return
            val pct = level * 100 / scale
            val charging = i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
            if (pct == batPct && charging == batCharging) return
            batPct = pct; batCharging = charging
            out.execute { sendBattery() }
        }
    }
    private fun sendBattery() {
        if (batPct < 0) return
        batSentAt = SystemClock.elapsedRealtime()
        PcLink.call(this, "POST", "api/phone/status", JSONObject().put("bat", batPct).put("charging", batCharging))
    }

    // ---- earbuds connected to this phone, and their charge (what Android hears from them over Bluetooth) ----
    private var budsSig = "?"
    private var budsAt = 0L
    private val btReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { out.execute { Thread.sleep(1500); sendBuds(true) } }   // a moment for the level to arrive
    }
    private fun sendBuds(force: Boolean = false) {
        if (android.os.Build.VERSION.SDK_INT >= 31 && checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) != android.content.pm.PackageManager.PERMISSION_GRANTED) return
        val adapter = (getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter ?: return
        val arr = JSONArray()
        runCatching {
            for (d in adapter.bondedDevices) {
                val connected = runCatching { d.javaClass.getMethod("isConnected").invoke(d) as Boolean }.getOrDefault(false)
                if (!connected || d.bluetoothClass?.majorDeviceClass != BluetoothClass.Device.Major.AUDIO_VIDEO) continue
                val level = runCatching { d.javaClass.getMethod("getBatteryLevel").invoke(d) as Int }.getOrDefault(-1)
                if (level !in 0..100) continue
                val name = runCatching { d.alias }.getOrNull() ?: d.name ?: "Earbuds"
                arr.put(JSONObject().put("name", name).put("level", level))
            }
        }
        val sig = arr.toString()
        val now = SystemClock.elapsedRealtime()
        if (!force && sig == budsSig && now - budsAt < 120_000) return
        budsSig = sig; budsAt = now
        PcLink.call(this, "POST", "api/phone/status", JSONObject().put("buds", arr))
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
            if (SystemClock.elapsedRealtime() - batSentAt > 120_000) out.execute { sendBattery() }      // the PC may have restarted
            if (SystemClock.elapsedRealtime() - budsAt > 60_000) out.execute { sendBuds() }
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

    /** Text copied on the PC. Android lets any app write the clipboard (only reading needs to be in front). */
    private fun copyText(text: String) {
        Handler(Looper.getMainLooper()).post {
            runCatching { (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("AbxDock", text)) }
        }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (!worthShowing(sbn)) return
        shown[sbn.key] = sbn
        out.execute { send(sbn) }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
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

    private fun send(sbn: StatusBarNotification) {
        val n = sbn.notification
        val pkg = sbn.packageName
        val app = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
        val j = JSONObject().put("key", sbn.key).put("pkg", pkg).put("app", app).put("title", title(n)).put("text", text(n))
            .put("at", sbn.postTime).put("reply", replyAction(n) != null)
        if (isIncomingCall(n)) {
            j.put("call", true).put("answer", callAction(n, true) != null).put("decline", callAction(n, false) != null)
            if (text(n).isEmpty()) j.put("text", "Incoming call")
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

    // ---- what the PC asks for: a long-held request that returns the moment there's something to do ----
    private fun pollLoop() {
        while (listening) {
            val r = PcLink.call(this, "GET", "api/phone/poll", readTimeoutMs = 35000)
            when {
                r == null -> sleep(5000)                       // PC unreachable (asleep, other network): try again shortly
                r.first == 401 -> sleep(30000)                 // not paired any more
                r.first == 200 -> runCatching {
                    val arr = JSONArray(r.second)
                    for (i in 0 until arr.length()) handle(arr.getJSONObject(i))
                }
                else -> sleep(3000)
            }
        }
    }

    private fun sleep(ms: Long) = try { Thread.sleep(ms) } catch (_: InterruptedException) { }

    // ---- a to-do's alarm: a loud, persistent notification with Done and Snooze (the PC stops it everywhere when answered) ----
    private fun showAlarm(a: JSONObject) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (android.os.Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("reminders") == null) {
            nm.createNotificationChannel(NotificationChannel("reminders", "Reminders", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "To-do reminders from your PC"
                enableVibration(true); vibrationPattern = longArrayOf(0, 300, 200, 300, 200, 600)
                setSound(android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_ALARM),
                    android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_ALARM).build())
            })
        }
        val id = a.optString("id"); val text = a.optString("text")
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        fun act(name: String, label: String, min: Int, code: Int) = Notification.Action.Builder(null, label,
            PendingIntent.getBroadcast(this, id.hashCode() + code, Intent(this, ReminderReceiver::class.java).putExtra("id", id).putExtra("act", name).putExtra("min", min), flags)).build()
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        val missed = a.optString("kind") == "missed"
        val b = if (android.os.Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "reminders") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle(if (missed) "Missed reminder" else "Reminder").setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text)).setCategory(Notification.CATEGORY_ALARM)
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(false).setPriority(Notification.PRIORITY_MAX)
            .addAction(act("done", "Done", 0, 1)).addAction(act("snooze", "Snooze 10 min", 10, 2))
        nm.notify(id.hashCode(), b.build())
    }
    private fun clearAlarm(id: String) = (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(id.hashCode())

    private fun handle(a: JSONObject) {
        when (a.optString("a")) {
            "alarm" -> { showAlarm(a); return }
            "alarm-off" -> { clearAlarm(a.optString("id")); return }
            "media" -> { mediaCommand(a); return }
            "clip" -> { copyText(a.optString("text")); return }
        }
        val key = a.optString("key")
        val sbn = shown[key] ?: runCatching { activeNotifications.firstOrNull { it.key == key } }.getOrNull() ?: return
        when (a.optString("a")) {
            "call" -> {
                val action = callAction(sbn.notification, a.optString("which") == "answer") ?: return
                runCatching { action.actionIntent.send() }
            }
            "dismiss" -> cancelNotification(key)
            "reply" -> {
                val action = replyAction(sbn.notification) ?: return
                val inputs = action.remoteInputs ?: return
                val results = Bundle().apply { inputs.forEach { putCharSequence(it.resultKey, a.optString("text")) } }
                val intent = Intent()
                RemoteInput.addResultsToIntent(inputs, intent, results)
                runCatching { action.actionIntent.send(this, 0, intent) }
            }
        }
    }
}
