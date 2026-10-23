package com.abxdock.app

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** A quick-settings tile: pull down the shade, tap "Mirror to PC". Tap again to stop. */
class CastTile : TileService() {
    override fun onStartListening() { qsTile?.apply { state = if (CastService.live != null) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE; updateTile() } }

    @Suppress("DEPRECATION")
    override fun onClick() {
        val i = Intent(this, CastActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 1, i, PendingIntent.FLAG_IMMUTABLE))
        else startActivityAndCollapse(i)
    }
}
