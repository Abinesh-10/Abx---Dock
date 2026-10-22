package com.abxdock.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * AbxDock in the background. A quiet foreground service that holds the link to the PC while the app isn't on screen, so
 * everything keeps working from another app: the PC's to-do alarms (and the heads-ups before them), the phone's battery
 * and earbuds, text copied on the PC arriving on the phone, and text copied on the phone arriving on the PC.
 *
 * Android only lets the app in front read the clipboard. With "READ_LOGS" granted once over USB (the PC does it when the
 * phone is plugged in) this service notices a copy anywhere — Android logs that it refused to tell it — and for a moment
 * takes the focus with a 1-pixel window, which is all Android asks for before handing over the text. Without it, the
 * notification's "Send clipboard" button, the quick-settings tile and the share sheet do the same in one tap.
 */
class LinkService : Service() {
    companion object {
        @Volatile var live: LinkService? = null

        fun start(ctx: Context) {
            if (PcLink.pc(ctx) == null) return
            runCatching {
                val i = Intent(ctx, LinkService::class.java)
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
            }
        }
    }

    private val out = Executors.newSingleThreadExecutor()
    private val ui = Handler(Looper.getMainLooper())
    @Volatile private var running = false

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(i: Intent?, flags: Int, startId: Int): Int {
        if (running) return START_STICKY
        running = true
        live = this
        goForeground()
        thread(name = "abx-poll", isDaemon = true) { pollLoop() }
        thread(name = "abx-status", isDaemon = true) { statusLoop() }
        thread(name = "abx-apps", isDaemon = true) { appsLoop() }
        runCatching { registerReceiver(batReceiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) }
        runCatching {
            registerReceiver(btReceiver, IntentFilter().apply {
                addAction("android.bluetooth.device.action.BATTERY_LEVEL_CHANGED")
                addAction(BluetoothDevice.ACTION_ACL_CONNECTED); addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
            })
        }
        watchClipboard()
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        if (live === this) live = null
        runCatching { unregisterReceiver(batReceiver) }
        runCatching { unregisterReceiver(btReceiver) }
        logcat?.destroy()
        super.onDestroy()
    }

    /** The user swiped the app away: keep going. */
    override fun onTaskRemoved(rootIntent: Intent?) { start(this) }

    // ---- the one small notification Android requires of a service like this ----
    private fun goForeground() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("link") == null) {
            nm.createNotificationChannel(NotificationChannel("link", "AbxDock is linked", NotificationManager.IMPORTANCE_MIN).apply {
                description = "Keeps your PC connected in the background"
                setShowBadge(false); enableVibration(false); setSound(null, null)
            })
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        val send = PendingIntent.getActivity(this, 1, Intent(this, ClipSendActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val host = PcLink.pc(this)?.host ?: "your PC"
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "link") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle("AbxDock").setContentText("Linked to $host")
            .setContentIntent(open).setOngoing(true).setShowWhen(false).setCategory(Notification.CATEGORY_SERVICE)
            .addAction(Notification.Action.Builder(null, "Send clipboard", send).build())
        val n = b.build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, 0x40000000)           // FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        else startForeground(1, n)
    }

    // ---- what the PC asks for: a long-held request that returns the moment there's something to do ----
    private fun pollLoop() {
        while (running) {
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

    private fun handle(a: JSONObject) {
        when (a.optString("a")) {
            "alarm" -> showAlarm(a)
            "soon" -> showSoon(a)
            "alarm-off" -> clearAlarm(a.optString("id"))
            "clip" -> copyText(a.optString("text"))
            "file" -> thread(name = "abx-file") { receiveFile(a.optString("id"), a.optString("name")) }
            else -> NotifService.live?.handle(a)               // media controls and notification replies need the listener
        }
    }

    private fun sleep(ms: Long) = try { Thread.sleep(ms) } catch (_: InterruptedException) { }

    // ---- a file sent from the PC while no dock page is open: fetched here and saved to Downloads ----
    private fun receiveFile(id: String, name: String) {
        val pc = PcLink.pc(this) ?: return
        val url = PcLink.fileUrl(this, id) ?: return
        val saved = Downloads.save(this, url, name, pc.fp) ?: return
        Received.add(this, saved.first, saved.second, name)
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
            val pct = Math.round(level * 100f / scale)
            // charging means the battery is actually taking charge: a phone on a cable that is holding at its limit isn't
            val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            val charging = status == BatteryManager.BATTERY_STATUS_CHARGING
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
        if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) return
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

    private fun statusLoop() {
        while (running) {
            if (SystemClock.elapsedRealtime() - batSentAt > 60_000) out.execute { sendBattery() }       // a heartbeat: the PC shows it only while it keeps arriving
            if (SystemClock.elapsedRealtime() - budsAt > 60_000) out.execute { sendBuds() }
            sleep(5000)
        }
    }

    // ---- the phone's apps, for opening them on the PC (names now, pictures in small batches) ----
    private var appsSig = ""
    private fun appsLoop() {
        sleep(4000)
        while (running) {
            runCatching { reportApps() }
            sleep(10 * 60_000L)
        }
    }

    private fun reportApps() {
        val pm = packageManager
        val list = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .filter { it.activityInfo.packageName != packageName }
            .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
            .distinctBy { it.first }.sortedBy { it.second.lowercase() }
        val sig = list.joinToString("|") { it.first }.hashCode().toString() + list.size
        if (sig == appsSig) return
        val r = PcLink.call(this, "POST", "api/phone/apps", JSONObject().put("apps", JSONArray().apply { list.forEach { put(JSONObject().put("p", it.first).put("l", it.second)) } })) ?: return
        if (r.first != 200) return
        val need = runCatching { JSONArray(JSONObject(r.second).optJSONArray("need")?.toString() ?: "[]") }.getOrNull() ?: JSONArray()
        var i = 0
        while (i < need.length()) {
            val batch = JSONObject()
            for (k in 0 until 12) {
                if (i >= need.length()) break
                val pkg = need.getString(i++)
                icon(pkg)?.let { batch.put(pkg, it) }
            }
            PcLink.call(this, "POST", "api/phone/apps", JSONObject().put("icons", batch))
        }
        appsSig = sig
    }

    private fun icon(pkg: String): String? = runCatching {
        val d = packageManager.getApplicationIcon(pkg)
        val b = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
        d.setBounds(0, 0, 128, 128); d.draw(Canvas(b))
        val o = ByteArrayOutputStream(); b.compress(Bitmap.CompressFormat.PNG, 100, o)
        Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP)
    }.getOrNull()

    // ---- text copied on the PC lands on the phone's clipboard (writing is always allowed) ----
    @Volatile private var lastSet = ""
    @Volatile private var lastSent = ""
    private fun copyText(text: String) {
        lastSet = text
        ui.post { runCatching { (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("AbxDock", text)) } }
    }

    // ---- text copied on the phone, noticed from anywhere ----
    private var logcat: Process? = null

    private fun watchClipboard() {
        if (checkSelfPermission("android.permission.READ_LOGS") != PackageManager.PERMISSION_GRANTED) return
        // a registered listener is what makes Android log "Denying clipboard access to <us>" at every copy
        ui.post { runCatching { (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).addPrimaryClipChangedListener { } } }
        thread(name = "abx-clipwatch", isDaemon = true) {
            while (running) {
                runCatching {
                    val p = Runtime.getRuntime().exec(arrayOf("logcat", "-T", "1", "-v", "brief", "ClipboardService:E", "*:S"))
                    logcat = p
                    p.inputStream.bufferedReader().forEachLine { line ->
                        if (line.contains("Denying clipboard access to $packageName")) grabClipboard()
                    }
                }
                sleep(3000)
            }
        }
    }

    private var grabbing = false
    /** Takes the focus for an instant with a 1-pixel window; Android then lets us read what was copied. */
    private fun grabClipboard() {
        if (grabbing) return
        grabbing = true
        ui.post {
            val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val v = View(this)
            val added = Build.VERSION.SDK_INT >= 26 && android.provider.Settings.canDrawOverlays(this) && runCatching {
                wm.addView(v, WindowManager.LayoutParams(1, 1, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT).apply { gravity = Gravity.START or Gravity.TOP })
            }.isSuccess
            ui.postDelayed({
                if (added) runCatching { wm.removeView(v) }
                val text = readClip()
                grabbing = false
                if (text.isNotBlank()) sendClip(text)
            }, if (added) 160 else 0)
        }
    }

    private fun readClip(): String = runCatching {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = cm.primaryClip ?: return@runCatching ""
        if (Build.VERSION.SDK_INT >= 33 && clip.description.extras?.getBoolean("android.content.extra.IS_SENSITIVE") == true) return@runCatching ""   // passwords
        clip.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString() ?: ""
    }.getOrDefault("")

    fun sendClip(text: String) {
        if (text == lastSet || text == lastSent) return                       // what the PC just sent us, or what we already sent
        lastSent = text
        out.execute { PcLink.call(this, "POST", "api/clipboard", JSONObject().put("text", text.take(40_000))) }
    }

    // ---- a to-do's alarm: a loud, persistent notification with Done and Snooze (the PC stops it everywhere when answered) ----
    private fun showAlarm(a: JSONObject) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("reminders") == null) {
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
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "reminders") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle(if (missed) "Missed reminder" else "Reminder").setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text)).setCategory(Notification.CATEGORY_ALARM)
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(false).setPriority(Notification.PRIORITY_MAX)
            .addAction(act("done", "Done", 0, 1)).addAction(act("snooze", "Snooze 10 min", 10, 2))
        nm.cancel(id.hashCode() + 7)                                                    // the heads-up gives way to the alarm
        nm.notify(id.hashCode(), b.build())
    }

    // a heads-up before the time: silent while there is time, one mild tone for the last one before the alarm
    private fun showSoon(a: JSONObject) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val near = a.optString("kind") == "near"
        val ch = if (near) "reminders-near" else "reminders-soon"
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(ch) == null) {
            nm.createNotificationChannel(NotificationChannel(ch, if (near) "Reminder — one minute to go" else "Reminder — coming up",
                if (near) NotificationManager.IMPORTANCE_DEFAULT else NotificationManager.IMPORTANCE_LOW).apply {
                description = "A heads-up before a to-do's time"
                if (!near) { setSound(null, null); enableVibration(false) }
            })
        }
        val id = a.optString("id"); val due = a.optLong("due")
        val left = maxOf(1, ((due - System.currentTimeMillis()) / 60000).toInt())
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, ch) else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle(if (left >= 60) "In ${left / 60} h ${left % 60} min" else "In $left min").setContentText(a.optString("text"))
            .setCategory(Notification.CATEGORY_REMINDER).setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true)
            .setTimeoutAfter(maxOf(60_000L, due - System.currentTimeMillis()))            // goes away when the alarm takes over
        nm.notify(id.hashCode() + 7, b.build())
    }

    private fun clearAlarm(id: String) = (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).run { cancel(id.hashCode()); cancel(id.hashCode() + 7) }
}
