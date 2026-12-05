package com.abxdock.app

import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log

/**
 * "Bring it close", while AbxDock is on screen. Where Android lets the app listen (Android 12 and later), the PC says a
 * short Bluetooth hello and the phone listens: it hears the PC many times a second and notices when the hello suddenly
 * arrives very strong, which happens when the phone is held against the PC. Otherwise it goes the other way: the phone
 * says the hello and the PC listens (the PC's Bluetooth, busy with earbud audio, catches only a hello or two a second).
 * A hello carries a random number and nothing else, nothing pairs or connects, and it all stops when the app leaves
 * the screen.
 */
object NearBeacon {
    private var callback: AdvertiseCallback? = null
    private const val COMPANY = 0xFFFF                          // the number reserved for tests and private use

    private fun prefs(c: Context) = c.getSharedPreferences("abxdock", Context.MODE_PRIVATE)
    fun wanted(c: Context) = prefs(c).getBoolean("near", false)
    fun want(c: Context, on: Boolean) { prefs(c).edit().putBoolean("near", on).apply(); if (!on) stop(c) }

    /** Four random bytes, made once, so the PC knows which of its phones this is. */
    fun id(c: Context): String {
        prefs(c).getString("nearId", null)?.let { return it }
        val b = ByteArray(4).also { java.security.SecureRandom().nextBytes(it) }
        val s = b.joinToString("") { "%02x".format(it) }
        prefs(c).edit().putString("nearId", s).apply()
        return s
    }

    fun allowed(c: Context) = Build.VERSION.SDK_INT < 31 ||
        c.checkSelfPermission(android.Manifest.permission.BLUETOOTH_ADVERTISE) == PackageManager.PERMISSION_GRANTED
    /** May listen for the PC's hello (Android 12 and later; before that Android ties listening to location). */
    fun canHear(c: Context) = Build.VERSION.SDK_INT >= 31 &&
        c.checkSelfPermission(android.Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
    private fun adapter(c: Context) = (c.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter

    /** "hear" (the phone listens for the PC) or "say" (the PC listens for the phone). */
    fun mode(c: Context) = if (canHear(c) && adapter(c)?.bluetoothLeScanner != null) "hear" else "say"

    /** "off", "ask" (needs the permission), "bluetooth" (switched off), "unsupported" or "on". */
    fun state(c: Context): String {
        if (!wanted(c)) return "off"
        if (!allowed(c) && !canHear(c)) return "ask"
        val a = adapter(c) ?: return "unsupported"
        if (!a.isEnabled) return "bluetooth"
        return if (mode(c) == "hear" || (allowed(c) && a.bluetoothLeAdvertiser != null)) "on" else "unsupported"
    }

    fun start(c: Context) {
        if (state(c) != "on") return
        if (mode(c) == "hear") listen(c) else say(c)
    }

    @SuppressLint("MissingPermission")
    private fun say(c: Context) {
        if (callback != null) return
        val advertiser = adapter(c)?.bluetoothLeAdvertiser ?: return
        val id = id(c).chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
            .setConnectable(false).setTimeout(0).build()
        val data = AdvertiseData.Builder().setIncludeDeviceName(false).setIncludeTxPowerLevel(false)
            .addManufacturerData(COMPANY, "ABX1".toByteArray() + id).build()
        val cb = object : AdvertiseCallback() { override fun onStartFailure(errorCode: Int) { callback = null } }
        callback = cb
        runCatching { advertiser.startAdvertising(settings, data, cb) }.onFailure { callback = null }
    }

    @SuppressLint("MissingPermission")
    fun stop(c: Context) {
        scanCb?.let { cb -> scanCb = null; runCatching { adapter(c)?.bluetoothLeScanner?.stopScan(cb) } }
        val cb = callback ?: return
        callback = null
        runCatching { adapter(c)?.bluetoothLeAdvertiser?.stopAdvertising(cb) }
    }

    // ---- listening for the PC ----
    // Only distance counts, never a timer: it fires once as the phone arrives close, and again only after it has been
    // seen clearly away. "Close" is judged on the middle of the last few readings, so one stray strong one does nothing.
    @Volatile var pc: String? = null                    // the PC's hello number, once the dock link says it
    @Volatile var close = -38                           // how strong the hello must arrive, set by the PC's calibration
    private const val AWAY = 5                          // this many dB under "close" counts as taken away: back on the table beside the PC is enough
    var onHit: ((Int) -> Unit)? = null                 // the dock is on screen: its page greets the PC
    var onAway: ((Int) -> Unit)? = null                // AbxDock is in the background: its link offers what to send
    @Volatile var front = false                         // the dock is on screen
    private var scanCb: ScanCallback? = null
    private val recent = ArrayDeque<Pair<Long, Int>>()
    private var armed = false
    private var calibrating: MutableList<Int>? = null
    private val heardNow = mutableListOf<Int>()        // for the log: what it heard in the last ten seconds
    private var since = 0L
    private var scanFrom = 0L

    @SuppressLint("MissingPermission")
    private fun listen(c: Context) {
        if (scanCb != null) return
        val scanner = adapter(c)?.bluetoothLeScanner ?: return
        val filter = ScanFilter.Builder().setManufacturerData(COMPANY, "ABXP".toByteArray(), byteArrayOf(-1, -1, -1, -1)).build()
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES).setReportDelay(0).build()
        val cb = object : ScanCallback() {                // Android calls these on the main thread
            override fun onScanResult(type: Int, r: ScanResult) = heard(r)
            override fun onScanFailed(errorCode: Int) { Log.w("AbxNear", "can't listen: $errorCode"); scanCb = null }
        }
        recent.clear(); armed = false; heardNow.clear(); since = SystemClock.elapsedRealtime(); scanFrom = since
        scanCb = cb
        runCatching { scanner.startScan(listOf(filter), settings, cb) }.onFailure { scanCb = null }
    }

    private fun heard(r: ScanResult) {
        val d = r.scanRecord?.getManufacturerSpecificData(COMPANY) ?: return
        if (d.size != 8 || String(d, 0, 4) != "ABXP") return
        val from = d.copyOfRange(4, 8).joinToString("") { "%02x".format(it) }
        if (pc != null && from != pc) return               // another PC's
        val rssi = r.rssi
        if (rssi <= -100 || rssi >= 0) return
        val now = SystemClock.elapsedRealtime()
        heardNow.add(rssi)
        if (now - since >= 10_000) {
            val h = heardNow.sorted()
            Log.i("AbxNear", "heard the PC ${h.size} times in ${(now - since) / 1000} s: ${h.first()} to ${h.last()}, middle ${h[h.size / 2]} dBm, close is $close, ${if (armed) "ready" else "waiting to see it away"}")
            heardNow.clear(); since = now
        }
        calibrating?.let { it.add(rssi); return }
        recent.addLast(now to rssi)
        while (recent.size > 8 || now - recent.first().first > 3000) recent.removeFirst()
        // Hellos come thick or thin: a PC radio busy with earbud audio may get only one a second through. Thick, the
        // last second's are judged by their middle; thin, the last two must agree (both strong to count as close,
        // both weak to count as away), so a single stray reading still does nothing
        val fresh = recent.filter { now - it.first <= 1000 }
        val judged = if (fresh.size >= 3) fresh else recent.toList().takeLast(2)
        if (judged.size < 2) return
        val sorted = judged.map { it.second }.sorted()
        val level = sorted[(sorted.size - 1) / 2]          // the middle one, or the weaker of two
        if (armed && rssi >= close) Log.i("AbxNear", "a close hello: $rssi dBm, ${judged.size} judged, level $level")
        if (sorted[sorted.size / 2] < close - AWAY) armed = true   // clearly away: the next arrival counts
        else if (armed && level >= close) {
            armed = false
            Log.i("AbxNear", "brought close: $level dBm${if (front) "" else ", from another app"}")
            if (front) onHit?.invoke(level) else onAway?.invoke(level)
        }
    }

    /** Android quietly slows a scan that has run for half an hour; a fresh start every twenty minutes keeps it quick. */
    fun freshen(c: Context) {
        if (scanCb != null && SystemClock.elapsedRealtime() - scanFrom > 20 * 60_000L) { stop(c); start(c) }
    }

    /** Eight seconds of readings with the phone held where it will be tapped, for the PC to set "close" from. */
    fun calibrate(done: (List<Int>) -> Unit) {
        if (scanCb == null) { done(emptyList()); return }
        val got = mutableListOf<Int>()
        calibrating = got; recent.clear(); armed = false
        Handler(Looper.getMainLooper()).postDelayed({ if (calibrating === got) calibrating = null; Log.i("AbxNear", "calibrating heard ${got.size}"); done(got) }, 8000)
    }
}
