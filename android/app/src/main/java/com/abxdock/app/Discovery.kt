package com.abxdock.app

import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URL

/**
 * A PC running AbxDock. [ip] is the route in use right now; [addrs] is every address the PC said it has (Wi-Fi, Ethernet,
 * Tailscale), kept so the app can switch routes on its own. [usb] means it's reachable through the cable (adb reverse)
 * at 127.0.0.1. [webv] names the version of the PC's web UI.
 */
data class Pc(
    val host: String, val ip: String, val http: Int, val https: Int, val fp: String, val usb: Boolean = false,
    val addrs: List<String> = emptyList(), val webv: String = "", val ts: List<String> = emptyList(),
) {
    /** USB is a private cable, so plain HTTP is fine there; over the air it's always the pinned TLS port. */
    val url: String get() = if (usb) "http://127.0.0.1:$http/" else "https://$ip:$https/"

    /** How the phone is reaching the PC: "usb", "tailscale" or "wifi". */
    val route: String get() = when { usb -> "usb"; ip in ts -> "tailscale"; else -> "wifi" }

    fun toJson(): JSONObject = JSONObject().put("host", host).put("ip", ip).put("http", http).put("https", https).put("fp", fp)
        .put("usb", usb).put("addrs", JSONArray(addrs)).put("webv", webv).put("ts", JSONArray(ts)).put("route", route)

    companion object {
        fun fromJson(j: JSONObject) = Pc(j.getString("host"), j.getString("ip"), j.optInt("http", 7878), j.optInt("https", 7443), j.getString("fp"),
            j.optBoolean("usb"), list(j, "addrs"), j.optString("webv"), list(j, "ts"))

        /** A PC's own answer (UDP beacon or /api/hello), reached at [ip]. */
        fun fromHello(j: JSONObject, ip: String) = Pc(j.getString("host"), ip, j.optInt("http", 7878), j.optInt("https", 7443), j.getString("fp"),
            false, list(j, "addrs"), j.optString("webv"), list(j, "ts"))

        private fun list(j: JSONObject, key: String): List<String> =
            j.optJSONArray(key)?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotBlank() } } ?: emptyList()
    }
}

/**
 * Finds AbxDock PCs: asks the cable first (adb reverse), then shouts "ABXDOCK?" on every network the phone
 * is on — Wi-Fi, or its own hotspot — and collects the answers.
 */
object Discovery {
    private const val PORT = 7877

    fun find(timeoutMs: Long = 1600): List<Pc> {
        val found = LinkedHashMap<String, Pc>()
        hello("127.0.0.1", 7878, 450)?.let { found["usb"] = it.copy(usb = true) }
        shout(timeoutMs) { found[it.ip] = it; false }
        return found.values.toList()
    }

    /**
     * The paired PC, wherever it is now: shouts on the network and returns the moment the PC with certificate [fp]
     * answers. This is what survives the router handing the PC a new address.
     */
    fun seek(fp: String, timeoutMs: Long): Pc? {
        var mine: Pc? = null
        shout(timeoutMs) { if (it.fp == fp) mine = it; mine != null }
        return mine
    }

    /** Sends "ABXDOCK?" everywhere and hands each answer to [onAnswer] until it says stop or the time is up. */
    private fun shout(timeoutMs: Long, onAnswer: (Pc) -> Boolean) {
        runCatching {
            DatagramSocket().use { s ->
                s.broadcast = true
                s.soTimeout = 200
                val msg = "ABXDOCK?".toByteArray()
                val targets = broadcastTargets()
                fun shout() = targets.forEach { runCatching { s.send(DatagramPacket(msg, msg.size, it, PORT)) } }
                shout()
                val end = System.currentTimeMillis() + timeoutMs
                var resent = false
                val buf = ByteArray(4096)
                while (System.currentTimeMillis() < end) {
                    try {
                        val p = DatagramPacket(buf, buf.size)
                        s.receive(p)
                        val j = JSONObject(String(p.data, 0, p.length))
                        if (j.optString("app") != "abxdock") continue
                        val ip = p.address.hostAddress ?: continue
                        if (onAnswer(Pc.fromHello(j, ip))) return@use
                    } catch (_: SocketTimeoutException) {
                        if (!resent && System.currentTimeMillis() > end - timeoutMs / 2) { shout(); resent = true }   // one retry for lossy Wi-Fi
                    } catch (_: Exception) { }
                }
            }
        }
    }

    /** A typed-in address (a Wi-Fi IP, a Tailscale IP or name): ask that PC directly. */
    fun at(address: String): Pc? {
        val clean = address.trim().removePrefix("http://").removePrefix("https://").trimEnd('/')
        val host = clean.substringBefore(':')
        val port = clean.substringAfter(':', "7878").toIntOrNull() ?: 7878
        return hello(host, port, 4000)
    }

    /** Asks one address "who are you?". Only the PC's own answer counts; the caller checks it's the paired one. */
    fun hello(host: String, port: Int, timeout: Int): Pc? = runCatching {
        val c = URL("http://$host:$port/api/hello").openConnection() as HttpURLConnection
        c.connectTimeout = timeout; c.readTimeout = timeout
        c.useCaches = false
        try {
            if (c.responseCode != 200) return null
            val j = JSONObject(c.inputStream.bufferedReader().readText())
            if (j.optString("app") != "abxdock") return null
            Pc.fromHello(j, host)
        } finally { c.disconnect() }
    }.getOrNull()

    private fun broadcastTargets(): List<InetAddress> {
        val out = mutableListOf<InetAddress>(InetAddress.getByName("255.255.255.255"))
        runCatching {
            for (ni in NetworkInterface.getNetworkInterfaces()) {
                if (!ni.isUp || ni.isLoopback) continue
                for (a in ni.interfaceAddresses) if (a.address is Inet4Address) a.broadcast?.let { out += it }
            }
        }
        return out.distinct()
    }
}
