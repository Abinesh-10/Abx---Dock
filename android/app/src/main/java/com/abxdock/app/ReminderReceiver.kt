package com.abxdock.app

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject
import kotlin.concurrent.thread

/** The Done and Snooze buttons on a reminder's notification: tell the PC, which stops the alarm everywhere. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val id = i.getStringExtra("id") ?: return
        val act = i.getStringExtra("act") ?: return
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(id.hashCode())
        val pending = goAsync()
        thread(name = "abx-reminder") {
            runCatching { PcLink.call(c, "POST", "api/todo/act", JSONObject().put("id", id).put("a", act).put("min", i.getIntExtra("min", 10))) }
            pending.finish()
        }
    }
}
