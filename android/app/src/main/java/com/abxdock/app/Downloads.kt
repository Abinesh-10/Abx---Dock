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
    /** Returns where it was saved (a content uri, and the file's type), or null if it couldn't be. */
    fun save(ctx: Context, url: String, name: String, pinnedFp: String): Pair<android.net.Uri, String>? = runCatching {
        val c = URL(url).openConnection() as HttpURLConnection
        if (c is HttpsURLConnection) {
            c.sslSocketFactory = pinned(pinnedFp).socketFactory
            c.setHostnameVerifier { _, _ -> true }          // identity is the pinned certificate, not a hostname
        }
        c.connectTimeout = 8000; c.readTimeout = 30000
        try {
            if (c.responseCode != 200) return null
            // the PC sends every file as octet-stream: the type comes from the name, so the phone knows what opens it
            val ext = name.substringAfterLast('.', "").lowercase()
            val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
            c.inputStream.use { input -> write(ctx, safeName(name), mime, input) }?.let { it to mime }
        } finally { c.disconnect() }
    }.getOrNull()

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
