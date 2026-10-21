package com.abxdock.app

import android.app.Notification
import android.app.RemoteInput
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Mirrors this phone's notifications to the paired PC's Dynamic Island, and carries out what the PC sends back:
 * reply (through the app's own quick-reply, exactly like replying from the shade) or dismiss.
 * Android binds this service itself once the user allows "Notification access" for AbxDock.
 */
class NotifService : NotificationListenerService() {
    private val shown = ConcurrentHashMap<String, StatusBarNotification>()   // what the PC is showing, by key
    private val iconSent = ConcurrentHashMap.newKeySet<String>()
    private val out = Executors.newSingleThreadExecutor()                       // posts in order, off the main thread
    @Volatile private var listening = false
    private var poller: Thread? = null

    override fun onListenerConnected() {
        listening = true
        poller = Thread({ pollLoop() }, "abx-notif-poll").apply { isDaemon = true; start() }
    }

    override fun onListenerDisconnected() {
        listening = false
        poller?.interrupt()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (!worthShowing(sbn)) return
        shown[sbn.key] = sbn
        out.execute { send(sbn) }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        if (shown.remove(sbn.key) == null) return
        out.execute { PcLink.call(this, "POST", "api/phone/gone", JSONObject().put("key", sbn.key)) }
    }

    /**
     * A phone ringing. The dialer posts it as an "ongoing" call notification, so it needs its own test (the general rule
     * below would drop it): a call-category notification that is incoming (Android 12+ says so outright; older phones
     * give themselves away with a full-screen intent or answer/decline buttons).
     */
    private fun isIncomingCall(n: Notification): Boolean {
        if (n.category != Notification.CATEGORY_CALL) return false
        if (android.os.Build.VERSION.SDK_INT >= 31) {
            val t = n.extras.getInt("android.callType", 0)
            if (t != 0) return t == 1
        }
        return n.fullScreenIntent != null || (n.actions?.size ?: 0) >= 2
    }

    private val answerWords = Regex("answer|accept|pick", RegexOption.IGNORE_CASE)
    private val declineWords = Regex("decline|reject|dismiss|hang|end", RegexOption.IGNORE_CASE)
    private fun callAction(n: Notification, answer: Boolean): Notification.Action? =
        n.actions?.firstOrNull { (if (answer) answerWords else declineWords).containsMatchIn(it.title ?: "") && it.actionIntent != null }

    /** Things a person would want on their PC: not our own, not ongoing (music, downloads, navigation), not group headers. */
    private fun worthShowing(sbn: StatusBarNotification): Boolean {
        val n = sbn.notification
        if (sbn.packageName == packageName) return false
        if (isIncomingCall(n)) return true
        if (sbn.isOngoing) return false
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return false
        if (n.category in setOf(Notification.CATEGORY_TRANSPORT, Notification.CATEGORY_SERVICE, Notification.CATEGORY_PROGRESS, Notification.CATEGORY_SYSTEM)) return false
        return title(n).isNotEmpty() || text(n).isNotEmpty()
    }

    private fun title(n: Notification): String =
        (n.extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) ?: n.extras.getCharSequence(Notification.EXTRA_TITLE))?.toString()?.trim() ?: ""

    private fun text(n: Notification): String =
        (n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: n.extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim()?.take(400) ?: ""

    /** The action that takes typed text (WhatsApp, Telegram, Messages, Slack, …). */
    private fun replyAction(n: Notification): Notification.Action? =
        n.actions?.firstOrNull { it.remoteInputs?.isNotEmpty() == true && android.os.Build.VERSION.SDK_INT >= 28 && it.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY }
            ?: n.actions?.firstOrNull { a -> a.remoteInputs?.any { it.allowFreeFormInput } == true }

    private fun send(sbn: StatusBarNotification) {
        val n = sbn.notification
        val pkg = sbn.packageName
        val app = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
        val j = JSONObject().put("key", sbn.key).put("pkg", pkg).put("app", app).put("title", title(n)).put("text", text(n))
            .put("at", sbn.postTime).put("reply", replyAction(n) != null)
        if (isIncomingCall(n)) {
            j.put("call", true).put("answer", callAction(n, true) != null).put("decline", callAction(n, false) != null)
            if (text(n).isEmpty()) j.put("text", "Incoming call")
        }
        if (pkg !in iconSent) icon(pkg)?.let { j.put("icon", it) }
        val r = PcLink.call(this, "POST", "api/phone/notif", j) ?: return
        if (r.first == 200) {
            if (j.has("icon")) iconSent.add(pkg)
            if (runCatching { JSONObject(r.second).optBoolean("needIcon") }.getOrDefault(false)) {   // the PC restarted: send it again
                iconSent.remove(pkg)
                icon(pkg)?.let { PcLink.call(this, "POST", "api/phone/notif", j.put("icon", it)); iconSent.add(pkg) }
            }
        }
    }

    private fun icon(pkg: String): String? = runCatching {
        val d = packageManager.getApplicationIcon(pkg)
        val b = Bitmap.createBitmap(144, 144, Bitmap.Config.ARGB_8888)
        d.setBounds(0, 0, 144, 144); d.draw(Canvas(b))
        val o = ByteArrayOutputStream(); b.compress(Bitmap.CompressFormat.PNG, 100, o)
        "data:image/png;base64," + Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP)
    }.getOrNull()

    // ---- what the PC asks for: a long-held request that returns the moment there's something to do ----
    private fun pollLoop() {
        while (listening) {
            val r = PcLink.call(this, "GET", "api/phone/poll", readTimeoutMs = 35000)
            when {
                r == null -> sleep(5000)                       // PC unreachable (asleep, other network): try again shortly
                r.first == 401 -> sleep(30000)                 // not paired any more
                r.first == 200 -> runCatching {
                    val arr = JSONArray(r.second)
                    for (i in 0 until arr.length()) handle(arr.getJSONObject(i))
                }
                else -> sleep(3000)
            }
        }
    }

    private fun sleep(ms: Long) = try { Thread.sleep(ms) } catch (_: InterruptedException) { }

    private fun handle(a: JSONObject) {
        val key = a.optString("key")
        val sbn = shown[key] ?: runCatching { activeNotifications.firstOrNull { it.key == key } }.getOrNull() ?: return
        when (a.optString("a")) {
            "call" -> {
                val action = callAction(sbn.notification, a.optString("which") == "answer") ?: return
                runCatching { action.actionIntent.send() }
            }
            "dismiss" -> cancelNotification(key)
            "reply" -> {
                val action = replyAction(sbn.notification) ?: return
                val inputs = action.remoteInputs ?: return
                val results = Bundle().apply { inputs.forEach { putCharSequence(it.resultKey, a.optString("text")) } }
                val intent = Intent()
                RemoteInput.addResultsToIntent(inputs, intent, results)
                runCatching { action.actionIntent.send(this, 0, intent) }
            }
        }
    }
}
