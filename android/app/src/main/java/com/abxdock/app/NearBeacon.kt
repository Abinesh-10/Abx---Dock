package com.abxdock.app

import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/**
 * "Bring it close": while AbxDock is on screen the phone says a short Bluetooth hello. The PC reads how strong it
 * arrives, which jumps when the phone is held against it. The hello carries a random number and nothing else, and it
 * stops the moment the app leaves the screen.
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

    /** "off", "ask" (needs the permission), "bluetooth" (switched off), "unsupported" or "on". */
    fun state(c: Context): String {
        if (!wanted(c)) return "off"
        if (!allowed(c)) return "ask"
        val a = (c.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter ?: return "unsupported"
        if (!a.isEnabled) return "bluetooth"
        return if (a.bluetoothLeAdvertiser == null) "unsupported" else "on"
    }

    @SuppressLint("MissingPermission")
    fun start(c: Context) {
        if (callback != null || state(c) != "on") return
        val advertiser = (c.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter.bluetoothLeAdvertiser ?: return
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
        val cb = callback ?: return
        callback = null
        runCatching { (c.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter?.bluetoothLeAdvertiser?.stopAdvertising(cb) }
    }
}
