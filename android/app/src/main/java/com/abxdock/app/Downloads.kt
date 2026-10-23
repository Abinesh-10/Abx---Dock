package com.abxdock.app

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/**
 * Saves a file from the PC into Downloads. Over the air it accepts exactly one certificate — the one this phone
 * paired with — so nobody else on the network can pose as the PC. Over USB (localhost) it's a plain cable.
 */
object Downloads {
    /**
     * Returns where it was saved (a content uri, and the file's type), or null if it couldn't be. A download that breaks off
     * (Wi-Fi hiccup, the phone changing network) keeps what it has and asks the PC for the rest, up to several times.
     * [again] gives the address to retry on if the PC moved.
     */
    fun save(ctx: Context, url: String, name: String, pinnedFp: String, again: (() -> String?)? = null): Pair<android.net.Uri, String>? = runCatching {
        val key = android.net.Uri.parse(url).path ?: name
        val part = File(ctx.cacheDir, "dl-" + (key + name).hashCode().toUInt() + ".part")
        var addr = url
        var done = false
        for (attempt in 0 until 8) {
            when (fetchPart(addr, pinnedFp, part)) {
                Part.DONE -> { done = true; break }
                Part.GONE -> { part.delete(); return null }
                Part.BROKEN -> { Thread.sleep(1500L * minOf(attempt + 1, 4)); addr = again?.invoke() ?: addr }
            }
        }
        if (!done) return null                                       // what arrived stays for the next try
        // the PC sends every file as octet-stream: the type comes from the name, so the phone knows what opens it
        val ext = name.substringAfterLast('.', "").lowercase()
        val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        val uri = part.inputStream().use { input -> write(ctx, safeName(name), mime, input) }
        part.delete()
        uri?.let { it to mime }
    }.getOrNull()

    private enum class Part { DONE, BROKEN, GONE }

    /** Downloads (or continues downloading) into [part]. */
    private fun fetchPart(url: String, pinnedFp: String, part: File): Part = runCatching {
        val have = if (part.isFile) part.length() else 0L
        val c = URL(url).openConnection() as HttpURLConnection
        if (c is HttpsURLConnection) {
            c.sslSocketFactory = pinned(pinnedFp).socketFactory
            c.setHostnameVerifier { _, _ -> true }          // identity is the pinned certificate, not a hostname
        }
        c.connectTimeout = 8000; c.readTimeout = 30000
        if (have > 0) c.setRequestProperty("Range", "bytes=$have-")
        try {
            val code = c.responseCode
            if (code == 416) { part.delete(); return@runCatching Part.BROKEN }              // our partial doesn't fit: start over
            if (code != 200 && code != 206) return@runCatching if (code == 404) Part.GONE else Part.BROKEN
            val resume = code == 206
            val want = c.contentLengthLong                                                    // what this response will carry
            var got = 0L
            java.io.FileOutputStream(part, resume).use { o ->
                c.inputStream.use { i ->
                    val b = ByteArray(64 * 1024)
                    while (true) { val n = i.read(b); if (n < 0) break; o.write(b, 0, n); got += n }
                }
            }
            if (want >= 0 && got < want) Part.BROKEN else Part.DONE
        } finally { c.disconnect() }
    }.getOrDefault(Part.BROKEN)

    /** Fetches a file from the PC into [to] (the full build of this app, for [Installer]). */
    fun fetch(url: String, pinnedFp: String, to: File): Boolean = runCatching {
        val c = URL(url).openConnection() as HttpURLConnection
        if (c is HttpsURLConnection) {
            c.sslSocketFactory = pinned(pinnedFp).socketFactory
            c.setHostnameVerifier { _, _ -> true }
        }
        c.connectTimeout = 8000; c.readTimeout = 30000
        try {
            if (c.responseCode != 200) return false
            c.inputStream.use { i -> to.outputStream().use { o -> copy(i, o) } }
            true
        } finally { c.disconnect() }
    }.getOrDefault(false)

    private fun safeName(n: String) = n.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(120).ifBlank { "file" }

    private fun write(ctx: Context, name: String, mime: String, input: InputStream): android.net.Uri? {
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val r = ctx.contentResolver
            val uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            r.openOutputStream(uri)?.use { copy(input, it) } ?: return null
            values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
            r.update(uri, values, null, null)
            return uri
        }
        // Android 8–9: the app's own Downloads folder (no storage permission needed; opening it needs Android 10+).
        val dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: return null
        File(dir, name).outputStream().use { copy(input, it) }
        return null
    }

    private fun copy(i: InputStream, o: OutputStream) { val b = ByteArray(64 * 1024); while (true) { val n = i.read(b); if (n < 0) break; o.write(b, 0, n) } }

    internal fun pinned(fp: String): SSLContext {
        val tm = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException()
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                val got = MessageDigest.getInstance("SHA-256").digest(chain[0].encoded).joinToString("") { "%02x".format(it) }
                if (fp.isEmpty() || got != fp) throw CertificateException("Not the paired PC")
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        return SSLContext.getInstance("TLS").apply { init(null, arrayOf(tm), null) }
    }
}
