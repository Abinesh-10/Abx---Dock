package com.abxdock.app

import android.Manifest
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.widget.Toast

/**
 * The two round buttons on AbxDock's standing notification: pick files to send, or send the newest photo. Sends the same
 * way as the share sheet, without opening the dock. Not exported: only AbxDock's own notification can start it.
 */
class QuickSendActivity : ShareActivity() {
    companion object {
        const val FILES = "com.abxdock.app.SEND_FILES"
        const val PHOTO = "com.abxdock.app.SEND_NEWEST_PHOTO"
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return                    // the picker is already up
        when (intent?.action) {
            FILES -> runCatching {
                startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), 1)
            }.onFailure { finish() }
            PHOTO -> sendNewest()
            else -> finish()
        }
    }

    private fun sendNewest() {
        val need = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_IMAGES else Manifest.permission.READ_EXTERNAL_STORAGE
        if (checkSelfPermission(need) != PackageManager.PERMISSION_GRANTED) return say("Allow AbxDock to see photos first")
        val media = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val id = runCatching { contentResolver.query(media, arrayOf("_id"), null, null, "date_added DESC")?.use { if (it.moveToFirst()) it.getLong(0) else null } }.getOrNull()
            ?: return say("No photos to send yet")
        send(listOf(ContentUris.withAppendedId(media, id)), null)
    }

    private fun say(text: String) { Toast.makeText(this, text, Toast.LENGTH_SHORT).show(); finish() }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val uris = ArrayList<Uri>()
        if (resultCode == RESULT_OK) {
            data?.clipData?.let { c -> for (n in 0 until c.itemCount) uris += c.getItemAt(n).uri }
            if (uris.isEmpty()) data?.data?.let { uris += it }
        }
        send(uris, null)                                          // nothing picked: it just closes
    }
}
