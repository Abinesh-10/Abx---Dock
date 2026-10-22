package com.abxdock.app

import android.app.Activity
import android.widget.Toast
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * "Send clipboard" (the button on AbxDock's notification and the quick-settings tile): for a blink this window is in
 * front, which is when Android lets an app read the clipboard; the text goes to the PC and the window closes.
 */
class ClipSendActivity : Activity() {
    private var done = false

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus || done) return
        done = true
        val text = runCatching {
            val cm = getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager
            cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString() ?: ""
        }.getOrDefault("")
        if (text.isBlank()) { Toast.makeText(this, "Nothing copied yet", Toast.LENGTH_SHORT).show(); finish(); return }
        thread(name = "abx-clipsend") {
            val r = PcLink.call(this, "POST", "api/clipboard", JSONObject().put("text", text.take(40_000)))
            runOnUiThread {
                Toast.makeText(this, if (r?.first == 204 || r?.first == 200) "Sent to your PC" else "Couldn't reach your PC", Toast.LENGTH_SHORT).show()
                finish()
            }
        }
    }
}
