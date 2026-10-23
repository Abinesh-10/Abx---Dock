package com.abxdock.app

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.widget.Toast

/**
 * Starts mirroring this phone to the PC. Android itself asks "Start casting?" (every time, by design); on Allow the
 * [CastService] takes over and this window closes. Reached from the quick-settings tile, the app, or the PC's request.
 */
class CastActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (PcLink.pc(this) == null) { Toast.makeText(this, "Pair with your PC first", Toast.LENGTH_SHORT).show(); finish(); return }
        if (CastService.live != null) { CastService.live?.shutdown(); Toast.makeText(this, "Stopped mirroring", Toast.LENGTH_SHORT).show(); finish(); return }
        val mpm = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        // Android 14+ would otherwise default to "share one app"; a mirror of the whole screen is what the PC shows
        val ask = if (android.os.Build.VERSION.SDK_INT >= 34) mpm.createScreenCaptureIntent(android.media.projection.MediaProjectionConfig.createConfigForDefaultDisplay()) else mpm.createScreenCaptureIntent()
        @Suppress("DEPRECATION") startActivityForResult(ask, 77)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 77 && resultCode == RESULT_OK && data != null) {
            val i = Intent(this, CastService::class.java).putExtra("code", resultCode).putExtra("data", data)
            if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(i) else startService(i)
        }
        finish()
    }
}
