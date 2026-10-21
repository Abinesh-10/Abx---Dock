package com.abxdock.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Files the PC sent: each one gets a normal notification ("Received report.docx · Tap to open") that stays in the
 * shade until the user clears it, and the dock page can open it straight away (its Open button).
 */
object Received {
    private const val CHANNEL = "files"
    private val ids = AtomicInteger(100)
    private val files = ConcurrentHashMap<Int, Pair<Uri, String>>()    // id -> (content uri, mime)

    /** Remembers a saved file, posts its notification, and returns the id the page uses to open it. */
    fun add(ctx: Context, uri: Uri, mime: String, name: String): Int {
        val id = ids.incrementAndGet()
        files[id] = uri to mime
        notify(ctx, id, uri, mime, name)
        return id
    }

    fun open(ctx: Context, id: Int): Boolean {
        val (uri, mime) = files[id] ?: return false
        return runCatching { ctx.startActivity(view(uri, mime)); true }.getOrDefault(false)
    }

    private fun view(uri: Uri, mime: String) = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun notify(ctx: Context, id: Int, uri: Uri, mime: String, name: String) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Files from your PC", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "A file arrived from the AbxDock on your PC"
        })
        val open = PendingIntent.getActivity(ctx, id, view(uri, mime), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(0xFFFF5B1F.toInt())
            .setContentTitle(name)
            .setContentText("From your PC · Tap to open")
            .setContentIntent(open)
            .setAutoCancel(false)                       // stays until the user clears it
            .setCategory(Notification.CATEGORY_STATUS)
            .build()
        nm.notify(id, n)
    }
}
