package com.abxdock.app

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/**
 * Talks to the paired PC from outside the dock screen (background services). Same rules as the dock itself:
 * over the air only the exact certificate this phone paired with is accepted; over USB it's the cable.
 * If the PC isn't where it was (the phone moved from Wi-Fi to mobile data, say), the other routes are tried.
 */
object PcLink {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("abxdock", Context.MODE_PRIVATE)

    fun pc(ctx: Context): Pc? = prefs(ctx).getString("pc", null)?.let { runCatching { Pc.fromJson(JSONObject(it)) }.getOrNull() }

    fun save(ctx: Context, pc: Pc) { prefs(ctx).edit().putString("pc", pc.toJson().toString()).apply() }

    private fun token(ctx: Context, pc: Pc): String = prefs(ctx).getString("token:" + pc.fp, "") ?: ""

    /** Returns (status, body), or null when the PC can't be reached on any route. */
    fun call(ctx: Context, method: String, path: String, body: JSONObject? = null, readTimeoutMs: Int = 10000): Pair<Int, String>? {
        val pc = pc(ctx) ?: return null
        if (token(ctx, pc).isEmpty()) return null
        attempt(ctx, pc, method, path, body, readTimeoutMs)?.let { return it }
        val moved = Reach.refresh(ctx) ?: return null
        if (moved.ip == pc.ip && moved.usb == pc.usb) return null
        return attempt(ctx, moved, method, path, body, readTimeoutMs)
    }

    private fun attempt(ctx: Context, pc: Pc, method: String, path: String, body: JSONObject?, readTimeoutMs: Int): Pair<Int, String>? = runCatching {
        val c = URL(pc.url + path).openConnection() as HttpURLConnection
        if (c is HttpsURLConnection) {
            c.sslSocketFactory = Downloads.pinned(pc.fp).socketFactory
            c.setHostnameVerifier { _, _ -> true }          // identity is the pinned certificate, not a hostname
        }
        c.requestMethod = method
        c.connectTimeout = 6000; c.readTimeout = readTimeoutMs
        c.setRequestProperty("x-token", token(ctx, pc))
        if (body != null) {
            c.doOutput = true
            c.setRequestProperty("content-type", "application/json")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        try {
            val code = c.responseCode
            val text = (if (code in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: ""
            code to text
        } finally { c.disconnect() }
    }.getOrNull()
}
