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

    /** What this phone calls itself (the PC lists it under this name, and a nickname is kept against it). */
    fun device(ctx: Context): String =
        (android.provider.Settings.Global.getString(ctx.contentResolver, android.provider.Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: android.os.Build.MODEL)
            .replace(Regex("[()\r\n]"), "").take(40)
    fun isTablet(ctx: Context): Boolean = ctx.resources.configuration.smallestScreenWidthDp >= 600
    /** The identity added to every status message, so the PC can tell several devices apart. */
    fun who(ctx: Context): JSONObject = JSONObject().put("dev", device(ctx)).put("tablet", isTablet(ctx))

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

    /** The display name and size (-1 when unknown) of a file the user picked. */
    fun describe(ctx: Context, u: android.net.Uri): Pair<String, Long> {
        var name = u.lastPathSegment?.substringAfterLast('/') ?: "file"
        var size = -1L
        runCatching {
            ctx.contentResolver.query(u, null, null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = c.getString(it) ?: name }
                    c.getColumnIndex(android.provider.OpenableColumns.SIZE).takeIf { it >= 0 }?.let { size = c.getLong(it) }
                }
            }
        }
        return name to size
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

    /**
     * Sends a file so that a dropped connection doesn't mean starting over: the PC keeps what arrived, and after a break
     * the phone asks how much that was and carries on from there. Returns the HTTP status, or null if it never finished.
     */
    fun uploadResumable(ctx: Context, path: String, name: String, open: () -> java.io.InputStream?, size: Long, progress: ((Long) -> Unit)? = null): Int? {
        if (size <= 0) return open()?.use { upload(ctx, path, name, it, size) }
        val id = java.util.UUID.randomUUID().toString().replace("-", "")
        var offset = 0L
        for (attempt in 0 until 12) {
            val r = chunk(ctx, path, name, id, size, offset, open, progress)
            when {
                r == null -> {                                          // the connection broke: wait, find out how far it got
                    runCatching { Thread.sleep(1500L * minOf(attempt + 1, 5)) }
                    call(ctx, "GET", "$path/status?id=$id")?.let { s -> if (s.first == 200) runCatching { offset = JSONObject(s.second).optLong("have", offset) } }
                }
                r.first == 200 || r.first == 204 -> return r.first
                r.first == 202 || r.first == 409 -> offset = r.second   // the PC says how much it has
                else -> return r.first
            }
        }
        return null
    }

    /** One try at sending from [offset]: (status, bytes the PC says it has) or null when the connection failed. */
    private fun chunk(ctx: Context, path: String, name: String, id: String, total: Long, offset: Long, open: () -> java.io.InputStream?, progress: ((Long) -> Unit)? = null): Pair<Int, Long>? {
        val pc = pc(ctx) ?: return null
        if (token(ctx, pc).isEmpty()) return null
        return runCatching {
            val q = "?name=" + java.net.URLEncoder.encode(name, "UTF-8") + "&id=" + id + "&total=" + total + "&offset=" + offset
            val c = URL(pc.url + path + q).openConnection() as HttpURLConnection
            if (c is HttpsURLConnection) {
                c.sslSocketFactory = Downloads.pinned(pc.fp).socketFactory
                c.setHostnameVerifier { _, _ -> true }
            }
            c.requestMethod = "POST"
            c.connectTimeout = 6000; c.readTimeout = 120000
            c.setRequestProperty("x-token", token(ctx, pc))
            c.setRequestProperty("content-type", "application/octet-stream")
            c.doOutput = true
            c.setFixedLengthStreamingMode(total - offset)
            try {
                (open() ?: return@runCatching null).use { input ->
                    var skip = offset
                    while (skip > 0) { val n = input.skip(skip); if (n <= 0) break; skip -= n }
                    c.outputStream.use { o ->
                        val buf = ByteArray(64 * 1024); var sent = offset; var told = 0L
                        while (true) {
                            val n = input.read(buf); if (n < 0) break
                            o.write(buf, 0, n); sent += n
                            val now = System.currentTimeMillis()
                            if (progress != null && now - told > 120) { told = now; progress(sent) }
                        }
                        progress?.invoke(sent)
                    }
                }
                c.responseCode to (c.getHeaderField("x-have")?.toLongOrNull() ?: 0L)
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
