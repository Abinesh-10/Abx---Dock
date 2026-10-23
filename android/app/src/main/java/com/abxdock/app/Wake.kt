package com.abxdock.app

import android.content.Context
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

/**
 * Wake-on-LAN: the PC tells the phone its network card's address while it is awake (kept in the app), and the phone
 * can send the "magic packet" that wakes it later when it sleeps or is off. Works on the same network; the PC has to
 * allow it (AbxHub says whether it does).
 */
object Wake {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("abxdock", Context.MODE_PRIVATE)

    /** Learns the PC's hardware address while it's reachable. */
    fun refresh(ctx: Context) {
        val r = PcLink.call(ctx, "GET", "api/hello") ?: return
        if (r.first != 200) return
        runCatching {
            val j = JSONObject(r.second)
            val mac = j.optString("mac"); val b = j.optString("bcast")
            if (mac.length == 17) prefs(ctx).edit().putString("wol", JSONObject().put("mac", mac).put("bcast", b).toString()).apply()
        }
    }

    fun known(ctx: Context) = prefs(ctx).getString("wol", null) != null

    /** Sends the magic packet (6 × FF, then the address 16 times) to the network's broadcast address and to everyone. Returns whether it was sent. */
    fun send(ctx: Context): Boolean {
        val j = runCatching { JSONObject(prefs(ctx).getString("wol", null) ?: return false) }.getOrNull() ?: return false
        val mac = runCatching { j.getString("mac").split(":").map { it.toInt(16).toByte() }.toByteArray() }.getOrNull() ?: return false
        if (mac.size != 6) return false
        val packet = ByteArray(6 + 16 * 6) { if (it < 6) 0xFF.toByte() else mac[(it - 6) % 6] }
        var sent = false
        runCatching {
            DatagramSocket().use { s ->
                s.broadcast = true
                for (host in listOf(j.optString("bcast"), "255.255.255.255").filter { it.isNotBlank() }.distinct())
                    for (port in intArrayOf(9, 7)) runCatching { s.send(DatagramPacket(packet, packet.size, InetAddress.getByName(host), port)); sent = true }
            }
        }
        return sent
    }
}
