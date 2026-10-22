package com.abxdock.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After a restart (or an app update) the background link comes back by itself, without opening the app. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) { LinkService.start(c) }
}
