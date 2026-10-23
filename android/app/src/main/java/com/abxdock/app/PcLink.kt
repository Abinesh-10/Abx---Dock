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

    /** Where a picture the PC copied can be fetched. */
    fun clipImageUrl(ctx: Context, id: String): String? {
        val pc = pc(ctx) ?: return null
        return pc.url + "api/clipimg/" + java.net.URLEncoder.encode(id, "UTF-8") + "?t=" + token(ctx, pc)
    }

    /** Where a file the PC is offering can be fetched (the same address the dock page uses). */
    fun fileUrl(ctx: Context, id: String): String? {
        val pc = pc(ctx) ?: return null
        return pc.url + "api/file/" + java.net.URLEncoder.encode(id, "UTF-8") + "?t=" + token(ctx, pc)
    }

    /** A long-lived upload (the screen mirror's frames): returns the connection and its body stream. */
    fun openStream(ctx: Context, path: String): Pair<HttpURLConnection, java.io.OutputStream>? {
        val pc = pc(ctx) ?: return null
        if (token(ctx, pc).isEmpty()) return null
        return runCatching {
            val c = URL(pc.url + path).openConnection() as HttpURLConnection
            if (c is HttpsURLConnection) {
                c.sslSocketFactory = Downloads.pinned(pc.fp).socketFactory
                c.setHostnameVerifier { _, _ -> true }
            }
            c.requestMethod = "POST"
            c.connectTimeout = 6000; c.readTimeout = 0
            c.setRequestProperty("x-token", token(ctx, pc))
            c.setRequestProperty("content-type", "application/octet-stream")
            c.doOutput = true
            c.setChunkedStreamingMode(0)
            c to c.outputStream
        }.getOrNull()
    }

    /** Streams a file to the PC (raw body, name in the query). Returns the HTTP status, or null when the PC can't be reached. */
    fun upload(ctx: Context, path: String, name: String, data: java.io.InputStream, size: Long): Int? {
        val pc = pc(ctx) ?: return null
        if (token(ctx, pc).isEmpty()) return null
        return runCatching {
            val c = URL(pc.url + path + "?name=" + java.net.URLEncoder.encode(name, "UTF-8")).openConnection() as HttpURLConnection
            if (c is HttpsURLConnection) {
                c.sslSocketFactory = Downloads.pinned(pc.fp).socketFactory
                c.setHostnameVerifier { _, _ -> true }
            }
            c.requestMethod = "POST"
            c.connectTimeout = 6000; c.readTimeout = 120000
            c.setRequestProperty("x-token", token(ctx, pc))
            c.setRequestProperty("content-type", "application/octet-stream")
            c.doOutput = true
            if (size >= 0) c.setFixedLengthStreamingMode(size) else c.setChunkedStreamingMode(64 * 1024)
            try {
                c.outputStream.use { o -> data.copyTo(o, 64 * 1024) }
                c.responseCode
            } finally { c.disconnect() }
        }.getOrNull()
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
