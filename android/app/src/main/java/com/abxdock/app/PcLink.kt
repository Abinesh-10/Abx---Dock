package com.abxdock.app

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/**
 * Talks to the paired PC from outside the dock screen (background services). Same rules as the dock itself:
 * over the air only the exact certificate this phone paired with is accepted; over USB it's the cable.
 */
object PcLink {
    fun pc(ctx: Context): Pc? = ctx.getSharedPreferences("abxdock", Context.MODE_PRIVATE).getString("pc", null)
        ?.let { runCatching { Pc.fromJson(JSONObject(it)) }.getOrNull() }

    private fun token(ctx: Context, pc: Pc): String =
        ctx.getSharedPreferences("abxdock", Context.MODE_PRIVATE).getString("token:" + pc.fp, "") ?: ""

    /** Returns (status, body), or null when the PC can't be reached. */
    fun call(ctx: Context, method: String, path: String, body: JSONObject? = null, readTimeoutMs: Int = 10000): Pair<Int, String>? {
        val pc = pc(ctx) ?: return null
        val tok = token(ctx, pc)
        if (tok.isEmpty()) return null
        return runCatching {
            val c = URL(pc.url + path).openConnection() as HttpURLConnection
            if (c is HttpsURLConnection) {
                c.sslSocketFactory = Downloads.pinned(pc.fp).socketFactory
                c.setHostnameVerifier { _, _ -> true }          // identity is the pinned certificate, not a hostname
            }
            c.requestMethod = method
            c.connectTimeout = 6000; c.readTimeout = readTimeoutMs
            c.setRequestProperty("x-token", tok)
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
}
