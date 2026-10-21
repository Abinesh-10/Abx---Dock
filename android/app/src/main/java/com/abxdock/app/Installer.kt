package com.abxdock.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread

/**
 * Turns this app into the build with "Notifications on PC".
 *
 * Why two builds: Google Play Protect blocks any app that can read notifications when it's installed from a browser,
 * a chat app or a file manager (its fraud protection does this for every such app, harmful or not). So the APK a
 * phone downloads from the PC can't read notifications; when the user turns the feature on, AbxDock fetches the full
 * build from the paired PC — over the same pinned connection — and installs it as an update of itself through
 * Android's own installer, which Play Protect doesn't treat as a sideload from the web.
 */
object Installer {
    private const val ACTION = "com.abxdock.app.INSTALL_STATUS"

    /** States reported to the page through window.onInstall(state). */
    private fun report(a: MainActivity, state: String) = a.js("window.onInstall && window.onInstall(${JSONObject.quote(state)})")

    fun installFull(a: MainActivity, pc: Pc) {
        if (!a.packageManager.canRequestPackageInstalls()) {
            // One-time: let AbxDock install its own update. Android shows a single switch.
            report(a, "permission")
            a.runOnUiThread {
                runCatching { a.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.packageName))) }
            }
            return
        }
        thread(name = "abx-install") {
            report(a, "downloading")
            val apk = File(a.cacheDir, "abxdock-full.apk")
            if (!Downloads.fetch(pc.url + "app/full", pc.fp, apk)) { report(a, "failed"); return@thread }
            runCatching {
                val pi = a.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(a.packageName)
                    if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
                val id = pi.createSession(params)
                pi.openSession(id).use { s ->
                    s.openWrite("base.apk", 0, apk.length()).use { out -> apk.inputStream().use { it.copyTo(out) }; s.fsync(out) }
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                    // addressed to the receiver by class: a manifest receiver without an intent-filter gets nothing else
                    val done = PendingIntent.getBroadcast(a, id, Intent(a, Status::class.java).setAction(ACTION), flags)
                    s.commit(done.intentSender)
                }
                report(a, "confirm")
            }.onFailure { report(a, "failed") }
            apk.deleteOnExit()
        }
    }

    /** Android's answer: usually "ask the user first", which shows the system's Update dialog. */
    class Status : BroadcastReceiver() {
        override fun onReceive(ctx: Context, i: Intent) {
            when (i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    @Suppress("DEPRECATION")
                    val confirm = (if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) else i.getParcelableExtra(Intent.EXTRA_INTENT)) ?: return
                    ctx.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                PackageInstaller.STATUS_SUCCESS -> Unit         // this process is replaced; the user reopens the new build
                PackageInstaller.STATUS_FAILURE_ABORTED -> MainActivity.live?.let { report(it, "cancelled") }
                else -> MainActivity.live?.let { report(it, "failed") }
            }
        }
    }
}
