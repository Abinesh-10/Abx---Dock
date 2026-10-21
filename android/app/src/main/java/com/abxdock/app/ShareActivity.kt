package com.abxdock.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * "Send to PC" in Android's share sheet: text shared from any app lands on the PC's clipboard (the same bridge the dock's
 * clipboard sync uses). No screen of its own: it sends, says so in a toast, and closes.
 */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val text = intent?.takeIf { it.action == Intent.ACTION_SEND }?.getStringExtra(Intent.EXTRA_TEXT)?.take(40_000)
        if (text.isNullOrBlank()) { finish(); return }
        thread(name = "abx-share") {
            val r = PcLink.call(this, "POST", "api/clipboard", JSONObject().put("text", text))
            runOnUiThread {
                Toast.makeText(this, if (r?.first == 204 || r?.first == 200) "Sent to your PC's clipboard" else "Couldn't reach your PC", Toast.LENGTH_SHORT).show()
                finish()
            }
        }
    }
}
