package com.abxdock.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.widget.Toast
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * "Send to PC" in Android's share sheet, from any app, whether or not AbxDock is open. Text lands on the PC's clipboard
 * (the same bridge the dock's clipboard sync uses); files and pictures are uploaded to the PC and appear in the notch's
 * Tray and in Downloads\AbxDock. No screen of its own: it sends, says so in a toast, and closes.
 */
open class ShareActivity : Activity() {
    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (this is QuickSendActivity) return                    // it finds its own things to send
        val i = intent
        i?.getIntExtra("note", 0)?.takeIf { it != 0 }?.let { (getSystemService(NOTIFICATION_SERVICE) as android.app.NotificationManager).cancel(it) }
        val uris = ArrayList<Uri>()
        val new = android.os.Build.VERSION.SDK_INT >= 33
        when (i?.action) {
            Intent.ACTION_SEND -> (if (new) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris += it }
            Intent.ACTION_SEND_MULTIPLE -> (if (new) i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris += it }
            else -> { finish(); return }
        }
        send(uris, i.getStringExtra(Intent.EXTRA_TEXT)?.take(40_000))
    }

    /** Uploads [uris] (or puts [text] on the PC's clipboard), says how it went, and closes. */
    protected fun send(uris: List<Uri>, text: String?) {
        if (uris.isEmpty() && text.isNullOrBlank()) { finish(); return }
        Toast.makeText(this, if (uris.isEmpty()) "Sending…" else "Sending to your PC…", Toast.LENGTH_SHORT).show()
        thread(name = "abx-share") {
            var ok = 0
            if (uris.isEmpty()) {
                val r = PcLink.call(this, "POST", "api/clipboard", JSONObject().put("text", text))
                if (r?.first == 204 || r?.first == 200) ok = 1
            } else for (u in uris) {
                val (name, size) = describe(u)
                val r = runCatching { PcLink.uploadResumable(this, "api/phone/file", name, { contentResolver.openInputStream(u) }, size) }.getOrNull()
                if (r == 200 || r == 204) ok++
            }
            val msg = when {
                ok == 0 -> "Couldn't reach your PC"
                uris.isEmpty() -> "Sent to your PC's clipboard"
                uris.size == 1 -> "Sent to your PC"
                else -> "Sent $ok of ${uris.size} to your PC"
            }
            runOnUiThread { Toast.makeText(this, msg, Toast.LENGTH_SHORT).show(); finish() }
        }
    }

    private fun describe(u: Uri): Pair<String, Long> {
        var name = u.lastPathSegment?.substringAfterLast('/') ?: "file"
        var size = -1L
        runCatching {
            contentResolver.query(u, null, null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = c.getString(it) ?: name }
                    c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 }?.let { size = c.getLong(it) }
                }
            }
        }
        return name to size
    }
}
