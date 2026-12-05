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
import android.widget.RemoteViews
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
        runCatching { registerReceiver(screen, IntentFilter().apply { addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_SCREEN_OFF) }) }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        if (live === this) live = null
        runCatching { unregisterReceiver(batReceiver) }
        runCatching { unregisterReceiver(btReceiver) }
        runCatching { unregisterReceiver(screen) }
        if (!NearBeacon.front) NearBeacon.stop(this)
        logcat?.destroy()
        shotObserver?.let { runCatching { contentResolver.unregisterContentObserver(it) } }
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
        val n = linkNotice()
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, 0x40000000)           // FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        else startForeground(1, n)
    }

    // The dock card: the PC's name, how it is reached right now, and two round buttons (send files, newest photo).
    @Volatile private var linked = true
    @Volatile private var cabled = false
    private var shown = ""

    private fun routeText(): String = if (!linked) "Can’t reach it" else when (PcLink.pc(this)?.route) {
        "usb" -> if (cabled) "USB" else "Wi-Fi"                  // wireless debugging carries the same route as the cable
        "tailscale" -> "Tailscale"
        else -> "Wi-Fi"
    }

    private fun linkNotice(): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        fun quick(request: Int, what: String) = PendingIntent.getActivity(this, request,
            Intent(this, QuickSendActivity::class.java).setAction(what).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val host = PcLink.pc(this)?.host ?: "your PC"
        val route = routeText()
        shown = "$host · $route"
        val card = RemoteViews(packageName, R.layout.notif_dock).apply {
            setTextViewText(R.id.dock_name, host)
            setTextViewText(R.id.dock_route, route)
            setImageViewResource(R.id.dock_dot, if (linked) R.drawable.dock_dot_on else R.drawable.dock_dot_off)
            setOnClickPendingIntent(R.id.dock_files, quick(2, QuickSendActivity.FILES))
            setOnClickPendingIntent(R.id.dock_photo, quick(3, QuickSendActivity.PHOTO))
        }
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "link") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle(host).setContentText(route)
            .setStyle(Notification.DecoratedCustomViewStyle()).setCustomContentView(card).setCustomBigContentView(card)
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).setCategory(Notification.CATEGORY_SERVICE)
        // copied text goes across by itself with READ_LOGS; without it, this is the one-tap way
        if (checkSelfPermission("android.permission.READ_LOGS") != PackageManager.PERMISSION_GRANTED) {
            val send = PendingIntent.getActivity(this, 1, Intent(this, ClipSendActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
            b.addAction(Notification.Action.Builder(null, "Send clipboard", send).build())
        }
        return b.build()
    }

    /** Redraws the card, only when what it says has changed. */
    @Synchronized private fun paintLink() {
        if (!running || shown == "${PcLink.pc(this)?.host ?: "your PC"} · ${routeText()}") return
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(1, linkNotice())
    }

    // ---- what the PC asks for: a long-held request that returns the moment there's something to do ----
    private fun pollLoop() {
        var misses = 0
        while (running) {
            val r = PcLink.call(this, "GET", "api/phone/poll", readTimeoutMs = 35000)
            misses = if (r == null) misses + 1 else 0
            if (misses == 0 || misses >= 2) { linked = misses == 0; paintLink() }       // one miss is a network blink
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
            "clipimg" -> thread(name = "abx-clipimg") { receiveClipImage(a.optString("id")) }
            "file" -> thread(name = "abx-file") { receiveFile(a.optString("id"), a.optString("name")) }
            "find" -> FindPhone.start(this)
            "find-stop" -> FindPhone.stop(this)
            "say" -> showSay(a)
            "call-me" -> showCall(a.optString("text"))
            "cast-start" -> askCast()
            "cast-stop" -> ui.post { CastService.live?.shutdown() }
            "cast-key" -> CastService.live?.syncFrame()
            else -> NotifService.live?.handle(a)               // media controls and notification replies need the listener
        }
    }

    private fun sleep(ms: Long) = try { Thread.sleep(ms) } catch (_: InterruptedException) { }

    // ---- a file sent from the PC while no dock page is open: fetched here and saved to Downloads ----
    private fun receiveFile(id: String, name: String) {
        val pc = PcLink.pc(this) ?: return
        val url = PcLink.fileUrl(this, id) ?: return
        val saved = Downloads.save(this, url, name, pc.fp) { Reach.refresh(this); PcLink.fileUrl(this, id) } ?: return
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
            cabled = i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) == BatteryManager.BATTERY_PLUGGED_USB
            paintLink()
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
        val r = PcLink.call(this, "POST", "api/phone/status", PcLink.who(this).put("bat", batPct).put("charging", batCharging).put("vit", vitals()))
        if (r != null) { linked = true; paintLink() }
    }

    /** How the phone is doing, for AbxHub's Check-up: heat, battery, memory, storage, network, uptime. Nothing here is personal. */
    @Suppress("DEPRECATION")
    private fun vitals(): JSONObject {
        val o = JSONObject()
        runCatching {
            registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))?.let { b ->
                o.put("temp", b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1) / 10.0)
                o.put("volt", b.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1))
                o.put("health", b.getIntExtra(BatteryManager.EXTRA_HEALTH, 1))
                o.put("plug", b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0))
            }
        }
        runCatching { if (Build.VERSION.SDK_INT >= 29) o.put("thermal", (getSystemService(Context.POWER_SERVICE) as android.os.PowerManager).currentThermalStatus) }
        runCatching {
            val mi = android.app.ActivityManager.MemoryInfo()
            (getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager).getMemoryInfo(mi)
            o.put("ramFree", mi.availMem / 1048576L).put("ramTotal", mi.totalMem / 1048576L)
        }
        runCatching {
            val sf = android.os.StatFs(android.os.Environment.getDataDirectory().path)
            o.put("diskFree", sf.availableBytes / 1048576L).put("diskTotal", sf.totalBytes / 1048576L)
        }
        runCatching {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
            val caps = cm.getNetworkCapabilities(cm.activeNetwork)
            val kind = when {
                caps == null -> "none"
                caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR) -> "cell"
                caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET) -> "eth"
                else -> "other"
            }
            o.put("net", kind)
            if (kind == "wifi") (applicationContext.getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager).connectionInfo?.let { w ->
                o.put("rssi", w.rssi).put("link", w.linkSpeed).put("freq", w.frequency)
            }
        }
        o.put("up", SystemClock.elapsedRealtime() / 60000L)            // minutes since the phone started
        o.put("model", Build.MODEL).put("os", Build.VERSION.RELEASE)
        return o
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
        PcLink.call(this, "POST", "api/phone/status", PcLink.who(this).put("buds", arr))
    }

    private var wakeAt = 0L
    private fun statusLoop() {
        while (running) {
            if (SystemClock.elapsedRealtime() - wakeAt > 3_600_000L || !Wake.known(this)) { wakeAt = SystemClock.elapsedRealtime(); out.execute { Wake.refresh(this) } }
            ui.post { watchScreenshots(); nearAway() }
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
    @Volatile private var ignoreClipUntil = 0L
    private fun grabClipboard() {
        if (grabbing || System.currentTimeMillis() < ignoreClipUntil) return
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
                val img = readClipImage()
                val text = if (img == null) readClip() else ""
                grabbing = false
                if (img != null) sendClipImage(img) else if (text.isNotBlank()) sendClip(text)
            }, if (added) 160 else 0)
        }
    }

    private fun readClip(): String = runCatching {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = cm.primaryClip ?: return@runCatching ""
        if (Build.VERSION.SDK_INT >= 33 && clip.description.extras?.getBoolean("android.content.extra.IS_SENSITIVE") == true) return@runCatching ""   // passwords
        clip.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString() ?: ""
    }.getOrDefault("")

    /** A picture on the clipboard (a screenshot, "Copy image"): its content address, or null when it is something else. */
    private fun readClipImage(): android.net.Uri? = runCatching {
        val clip = (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip ?: return@runCatching null
        if (clip.itemCount == 0) return@runCatching null
        val d = clip.description
        val isImage = (0 until d.mimeTypeCount).any { d.getMimeType(it).startsWith("image/") }
        if (!isImage) null else clip.getItemAt(0).uri
    }.getOrNull()

    private var lastImage = ""
    /** Sends a picture to the PC, where it lands on the clipboard ready to paste. */
    fun sendClipImage(uri: android.net.Uri) {
        if (uri.authority == "com.abxdock.app.clipimg") return                  // what the PC just gave us
        val key = uri.toString()
        if (key == lastImage) return
        lastImage = key
        out.execute {
            runCatching {
                var size = -1L
                contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.SIZE), null, null, null)?.use { if (it.moveToFirst()) size = it.getLong(0) }
                contentResolver.openInputStream(uri)?.use { PcLink.upload(this, "api/clipboard/image", "clip", it, size) }
            }
        }
    }

    // ---- a screenshot is on its way to the PC as soon as it is taken (needs access to photos, which the PC grants over USB or the app asks for) ----
    private var shotObserver: android.database.ContentObserver? = null
    private var lastShotId = -1L

    private fun canReadImages(): Boolean = if (Build.VERSION.SDK_INT >= 33) checkSelfPermission(android.Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED
        else checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED

    private fun watchScreenshots() {
        if (shotObserver != null || !canReadImages()) return
        lastShotId = latestImageId()
        val o = object : android.database.ContentObserver(ui) { override fun onChange(selfChange: Boolean) { out.execute { sendLatestScreenshot() } } }
        shotObserver = o
        runCatching { contentResolver.registerContentObserver(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, o) }
    }

    private fun latestImageId(): Long = runCatching {
        contentResolver.query(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, arrayOf(android.provider.MediaStore.Images.Media._ID), null, null, "date_added DESC")?.use { if (it.moveToFirst()) it.getLong(0) else -1L } ?: -1L
    }.getOrDefault(-1L)

    private fun sendLatestScreenshot() {
        runCatching {
            val cols = if (Build.VERSION.SDK_INT >= 29) arrayOf("_id", "_display_name", "date_added", "relative_path") else arrayOf("_id", "_display_name", "date_added")
            contentResolver.query(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cols, null, null, "date_added DESC")?.use { c ->
                if (!c.moveToFirst()) return
                val id = c.getLong(0)
                if (id == lastShotId) return
                val name = c.getString(1) ?: ""
                val added = c.getLong(2)
                val path = if (cols.size > 3) c.getString(3) ?: "" else ""
                if (!name.contains("screenshot", true) && !path.contains("screenshot", true)) { lastShotId = id; return }
                if (System.currentTimeMillis() / 1000 - added > 30) { lastShotId = id; return }
                lastShotId = id
                sendClipImage(android.content.ContentUris.withAppendedId(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id))
            }
        }
    }

    // ---- "bring it close" away from AbxDock: listening goes on here while the screen is on, and holding the phone against
    // the PC brings up a card with the newest photo (say, the WhatsApp picture just opened), to send with one tap ----
    private var nearOn = false
    private var nearSaid = 0L
    private val screen = object : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) { nearAway() } }

    /** Listens for the PC while the dock isn't on screen. False when it shouldn't (screen off, turned off, older Android). */
    fun nearAway(): Boolean {
        val lit = (getSystemService(Context.POWER_SERVICE) as android.os.PowerManager).isInteractive
        val want = !NearBeacon.front && lit && NearBeacon.state(this) == "on" && NearBeacon.mode(this) == "hear"
        if (want) { NearBeacon.onAway = { level -> nearHit(level) }; NearBeacon.start(this); NearBeacon.freshen(this) }
        else if (!NearBeacon.front) NearBeacon.stop(this)
        val now = SystemClock.elapsedRealtime()
        if (want != nearOn || (want && now - nearSaid > 30_000)) {            // the PC says its hello only while someone listens
            nearOn = want; nearSaid = now
            out.execute {
                val r = PcLink.call(this, "POST", "api/phone/near", JSONObject().put("a", "hear").put("on", want)) ?: return@execute
                if (r.first != 200) return@execute
                runCatching { JSONObject(r.second) }.getOrNull()?.let { j ->
                    j.optString("pc").takeIf { Regex("^[0-9a-f]{8}$").matches(it) }?.let { NearBeacon.pc = it }
                    if (j.has("close")) NearBeacon.close = j.optInt("close", NearBeacon.close).coerceIn(-90, -15)
                }
            }
        }
        return want
    }

    private fun nearHit(level: Int) {
        out.execute { PcLink.call(this, "POST", "api/phone/near", JSONObject().put("a", "hit").put("rssi", level)) }   // the PC's own greeting
        out.execute { runCatching { showNearCard() } }
    }

    private data class Photo(val uri: android.net.Uri, val from: String, val added: Long)
    private fun newestPhoto(): Photo? = runCatching {
        val media = android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        contentResolver.query(media, arrayOf("_id", "bucket_display_name", "date_added"), null, null, "date_added DESC")?.use { c ->
            if (!c.moveToFirst()) null
            else Photo(android.content.ContentUris.withAppendedId(media, c.getLong(0)), c.getString(1) ?: "", c.getLong(2))
        }
    }.getOrNull()

    private fun ago(sec: Long): String {
        val s = System.currentTimeMillis() / 1000 - sec
        return when {
            s < 60 -> "just now"
            s < 3600 -> "${s / 60} min ago"
            s < 86_400 -> "${s / 3600} h ago"
            else -> "${s / 86_400} d ago"
        }
    }

    private fun showNearCard() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("near") == null) {
            nm.createNotificationChannel(NotificationChannel("near", "Bring it close", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "What to send when you hold the phone against your PC from another app"
                setShowBadge(false); setSound(null, null); enableVibration(true); vibrationPattern = longArrayOf(0, 16, 70, 26)
            })
        }
        val host = PcLink.pc(this)?.host ?: "your PC"
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val photo = if (canReadImages()) newestPhoto() else null
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "near") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle("Send to $host").setAutoCancel(true).setTimeoutAfter(30_000)
            .setContentIntent(PendingIntent.getActivity(this, 62, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags))
        if (photo != null) {
            val from = if (photo.from.contains("whatsapp", true)) "WhatsApp" else photo.from.ifBlank { "Photos" }
            val send = Intent(this, ShareActivity::class.java).setAction(Intent.ACTION_SEND).setType("image/*")
                .putExtra(Intent.EXTRA_STREAM, photo.uri).putExtra("note", 89).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val thumb = if (Build.VERSION.SDK_INT >= 29) runCatching { contentResolver.loadThumbnail(photo.uri, android.util.Size(720, 720), null) }.getOrNull() else null
            b.setContentText("Newest photo · $from · ${ago(photo.added)}")
            if (thumb != null) b.setLargeIcon(thumb).setStyle(Notification.BigPictureStyle().bigPicture(thumb).bigLargeIcon(null as android.graphics.drawable.Icon?))
            b.addAction(Notification.Action.Builder(null, "Send photo", PendingIntent.getActivity(this, 60, send, flags)).build())
        } else b.setContentText(if (canReadImages()) "No photos yet. Send what you copied?" else "Send what you copied?")
        val clip = Intent(this, ClipSendActivity::class.java).putExtra("note", 89).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        b.addAction(Notification.Action.Builder(null, "Send clipboard", PendingIntent.getActivity(this, 61, clip, flags)).build())
        nm.notify(89, b.build())
    }

    // ---- a picture copied on the PC lands on the phone's clipboard (through our own little content provider) ----
    private fun receiveClipImage(id: String) {
        val pc = PcLink.pc(this) ?: return
        val url = PcLink.clipImageUrl(this, id) ?: return
        val dir = java.io.File(cacheDir, "clipimg").apply { mkdirs() }
        dir.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > 3_600_000) it.delete() }
        val f = java.io.File(dir, "$id.png")
        if (!f.isFile && !Downloads.fetch(url, pc.fp, f)) return
        ignoreClipUntil = System.currentTimeMillis() + 4000
        ui.post { runCatching { (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newUri(contentResolver, "AbxDock picture", android.net.Uri.parse("content://com.abxdock.app.clipimg/$id.png"))) } }
    }

    fun sendClip(text: String) {
        if (text == lastSet || text == lastSent) return                       // what the PC just sent us, or what we already sent
        lastSent = text
        out.execute { PcLink.call(this, "POST", "api/clipboard", JSONObject().put("text", text.take(40_000))) }
    }

    // ---- the PC asks to see this phone's screen: Android needs a tap here, so a notification carries it ----
    private fun askCast() {
        if (CastService.live != null) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("cast-ask") == null)
            nm.createNotificationChannel(NotificationChannel("cast-ask", "Mirror requests", NotificationManager.IMPORTANCE_HIGH).apply { setShowBadge(false) })
        val go = PendingIntent.getActivity(this, 4, Intent(this, CastActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "cast-ask") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle("Mirror to your PC").setContentText("Tap to show this screen on the PC")
            .setContentIntent(go).setAutoCancel(true).setTimeoutAfter(60_000).setCategory(Notification.CATEGORY_CALL)
            .setFullScreenIntent(go, false)
        nm.notify(88, b.build())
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

    // ---- the PC says something: a plain notification ----
    private fun showSay(a: JSONObject) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("pc-says") == null)
            nm.createNotificationChannel(NotificationChannel("pc-says", "From your PC", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "pc-says") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle(a.optString("title").ifBlank { "AbxDock" }).setContentText(a.optString("text"))
            .setStyle(Notification.BigTextStyle().bigText(a.optString("text"))).setContentIntent(open).setAutoCancel(true)
        nm.notify(("say" + a.optString("text")).hashCode(), b.build())
    }

    // ---- the assistant calls: rings like an incoming call; answering opens the call screen, which speaks the message ----
    @Volatile private var callText: String? = null
    fun callHandled() {
        callText = null
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(90)
    }

    private fun showCall(text: String) {
        callText = text
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("calls") == null)
            nm.createNotificationChannel(NotificationChannel("calls", "Assistant calls", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Your assistant calling to tell you something"
                enableVibration(true); vibrationPattern = longArrayOf(0, 800, 600, 800, 600)
                setSound(android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_RINGTONE),
                    android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
            })
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val screen = PendingIntent.getActivity(this, 90, Intent(this, IncomingCallActivity::class.java).putExtra("text", text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        val answer = PendingIntent.getActivity(this, 92, Intent(this, MainActivity::class.java).setAction("com.abxdock.CALL").putExtra("callText", text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        val decline = PendingIntent.getBroadcast(this, 93, Intent(this, ActionReceiver::class.java).setAction("decline-call"), flags)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "calls") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle("Your assistant is calling").setContentText("AbxDock").setCategory(Notification.CATEGORY_CALL)
            .setOngoing(true).setContentIntent(screen).setFullScreenIntent(screen, true).setTimeoutAfter(45_000)
            .addAction(Notification.Action.Builder(null, "Decline", decline).build()).addAction(Notification.Action.Builder(null, "Answer", answer).build())
        val n = b.build(); n.flags = n.flags or Notification.FLAG_INSISTENT
        nm.notify(90, n)
        ui.postDelayed({
            if (callText == text) {                                                  // nobody picked up: leave the message where it can be read
                callText = null
                if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("pc-says") == null) nm.createNotificationChannel(NotificationChannel("pc-says", "From your PC", NotificationManager.IMPORTANCE_DEFAULT))
                val miss = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "pc-says") else @Suppress("DEPRECATION") Notification.Builder(this)
                miss.setSmallIcon(R.drawable.ic_stat).setContentTitle("Missed call from your assistant").setContentText(text).setStyle(Notification.BigTextStyle().bigText(text)).setAutoCancel(true).setContentIntent(answer)
                nm.notify(94, miss.build())
            }
        }, 46_000)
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
