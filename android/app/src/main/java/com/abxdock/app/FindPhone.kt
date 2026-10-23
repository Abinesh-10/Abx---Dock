package com.abxdock.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator

/**
 * "Find my phone": the PC asks, the phone rings as loudly as it can for a few minutes (the alarm volume is raised for
 * the time, and put back), even on silent. It stops by itself, from the notification's Stop button, or the moment the
 * app is opened.
 */
object FindPhone {
    private val h = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var oldVolume = -1
    private var appCtx: Context? = null
    private val autoStop = Runnable { appCtx?.let { stop(it) } }

    val ringing get() = player != null

    fun start(ctx: Context) { h.post {
        if (player != null) return@post
        val c = ctx.applicationContext; appCtx = c
        val am = c.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        oldVolume = am.getStreamVolume(AudioManager.STREAM_ALARM)
        runCatching { am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0) }
        player = runCatching {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(c, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))
                isLooping = true
                prepare(); start()
            }
        }.getOrNull()
        runCatching {
            @Suppress("DEPRECATION") val v = c.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 700, 400), 0))
        }
        notify(c)
        h.postDelayed(autoStop, 3 * 60_000L)
    } }

    fun stop(ctx: Context) { h.post {
        h.removeCallbacks(autoStop)
        val c = ctx.applicationContext
        runCatching { player?.stop(); player?.release() }
        player = null
        if (oldVolume >= 0) runCatching { (c.getSystemService(Context.AUDIO_SERVICE) as AudioManager).setStreamVolume(AudioManager.STREAM_ALARM, oldVolume, 0) }
        oldVolume = -1
        runCatching { (c.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator).cancel() }
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(91)
    } }

    private fun notify(c: Context) {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("find") == null)
            nm.createNotificationChannel(NotificationChannel("find", "Find my phone", NotificationManager.IMPORTANCE_HIGH).apply { setSound(null, null); enableVibration(false) })
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val stopPi = PendingIntent.getBroadcast(c, 91, Intent(c, ActionReceiver::class.java).setAction("stop-find"), flags)
        val open = PendingIntent.getActivity(c, 91, Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(c, "find") else @Suppress("DEPRECATION") Notification.Builder(c)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle("Your PC is ringing this phone").setContentText("Tap Stop when you've found it")
            .setOngoing(true).setCategory(Notification.CATEGORY_ALARM).setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Stop", stopPi).build())
        nm.notify(91, b.build())
    }
}

/** The Stop button on "Find my phone" and Decline on an incoming assistant call. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        when (i.action) {
            "stop-find" -> FindPhone.stop(c)
            "decline-call" -> LinkService.live?.callHandled() ?: (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(90)
        }
    }
}
