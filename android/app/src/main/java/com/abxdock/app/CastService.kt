package com.abxdock.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.Surface
import android.view.WindowManager
import org.json.JSONObject
import java.io.OutputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Mirrors this phone's screen to the paired PC over the network, no cable: Android's screen capture feeds a hardware
 * H.264 encoder, and the frames stream up to the PC (see Cast.cs there), which shows them in a window. Android asks
 * the person to allow it every time ("Start casting?"), and the status bar shows a cast icon for as long as it runs.
 * View only: it doesn't take control of the phone.
 */
class CastService : Service() {
    companion object {
        @Volatile var live: CastService? = null
        const val T_META = 0; const val T_CONFIG = 1; const val T_KEY = 2; const val T_DELTA = 3; const val T_PING = 4
    }

    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var codec: MediaCodec? = null
    private var input: Surface? = null
    private val q = LinkedBlockingQueue<ByteArray>(180)
    private val ui = Handler(Looper.getMainLooper())
    @Volatile private var running = false
    @Volatile private var dropToKey = false
    @Volatile private var gen = 0
    private var width = 0; private var height = 0; private var dpi = 0; private var rotation = -1

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(i: Intent?, flags: Int, startId: Int): Int {
        if (i?.action == "stop") { shutdown(); return START_NOT_STICKY }
        if (running) return START_NOT_STICKY
        val code = i?.getIntExtra("code", 0) ?: 0
        @Suppress("DEPRECATION") val data: Intent? = if (Build.VERSION.SDK_INT >= 33) i?.getParcelableExtra("data", Intent::class.java) else i?.getParcelableExtra("data")
        if (data == null) { stopSelf(); return START_NOT_STICKY }
        goForeground()
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val p = runCatching { mpm.getMediaProjection(code, data) }.getOrNull()
        if (p == null) { stopSelf(); return START_NOT_STICKY }
        projection = p
        running = true; live = this
        p.registerCallback(object : MediaProjection.Callback() { override fun onStop() { shutdown() } }, ui)       // Android 14 requires this before the display
        thread(name = "abx-cast-send", isDaemon = true) { sendLoop() }
        ui.post { start(); watchRotation() }
        return START_NOT_STICKY
    }

    override fun onDestroy() { shutdown(); super.onDestroy() }

    private fun goForeground() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("cast") == null)
            nm.createNotificationChannel(NotificationChannel("cast", "Mirroring to your PC", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        val stop = PendingIntent.getService(this, 3, Intent(this, CastService::class.java).setAction("stop"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "cast") else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle("Mirroring to your PC").setContentText("Your screen is showing on the PC")
            .setOngoing(true).setShowWhen(true).addAction(Notification.Action.Builder(null, "Stop", stop).build())
        val n = b.build()
        if (Build.VERSION.SDK_INT >= 29) startForeground(2, n, 0x20) else startForeground(2, n)        // FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
    }

    // ---- capture + encode ----
    private fun screen(): Triple<Int, Int, Int> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dm = android.util.DisplayMetrics()
        @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(dm)
        var w = dm.widthPixels; var h = dm.heightPixels
        val k = minOf(1f, 1920f / maxOf(w, h))                     // the long side at most 1920 px
        w = ((w * k).toInt() / 16) * 16; h = ((h * k).toInt() / 16) * 16
        return Triple(maxOf(w, 160), maxOf(h, 160), dm.densityDpi)
    }

    private fun currentRotation(): Int { @Suppress("DEPRECATION") return (getSystemService(Context.WINDOW_SERVICE) as WindowManager).defaultDisplay.rotation }

    private fun start() {
        val (w, h, d) = screen(); width = w; height = h; dpi = d; rotation = currentRotation()
        val (enc, surf) = encoder(w, h) ?: run { shutdown(); return }
        codec = enc; input = surf
        display = projection?.createVirtualDisplay("AbxCast", w, h, d, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surf, null, null)
        drain(enc, ++gen)
        sendMeta()
    }

    private fun encoder(w: Int, h: Int): Pair<MediaCodec, Surface>? = runCatching {
        val f = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, if (maxOf(w, h) > 1400) 10_000_000 else 6_000_000)
            setInteger(MediaFormat.KEY_FRAME_RATE, 60)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)
            setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 300_000L)       // a still screen keeps the picture alive
            setInteger(MediaFormat.KEY_PREPEND_HEADER_TO_SYNC_FRAMES, 1)
            if (Build.VERSION.SDK_INT >= 23) { setInteger(MediaFormat.KEY_PRIORITY, 0) }
            if (Build.VERSION.SDK_INT >= 30) { setInteger(MediaFormat.KEY_LOW_LATENCY, 1) }
        }
        val c = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        c.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val s = c.createInputSurface()
        c.start()
        c to s
    }.getOrNull()

    /** Reads the encoder's output and queues it as frames for the sender. Ends when this encoder's generation is replaced. */
    private fun drain(c: MediaCodec, my: Int) {
        thread(name = "abx-cast-drain", isDaemon = true) {
            val info = MediaCodec.BufferInfo()
            while (running && gen == my) {
                val idx = runCatching { c.dequeueOutputBuffer(info, 20_000) }.getOrDefault(-1)
                if (idx < 0) continue
                val buf = runCatching { c.getOutputBuffer(idx) }.getOrNull()
                if (buf != null && info.size > 0) {
                    buf.position(info.offset); buf.limit(info.offset + info.size)
                    val data = ByteArray(info.size); buf.get(data)
                    val type = when {
                        info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0 -> T_CONFIG
                        info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0 -> T_KEY
                        else -> T_DELTA
                    }
                    push(type, (info.presentationTimeUs / 1000).toInt(), data)
                }
                runCatching { c.releaseOutputBuffer(idx, false) }
            }
            runCatching { c.stop() }; runCatching { c.release() }
        }
    }

    private fun push(type: Int, ts: Int, data: ByteArray) {
        if (type == T_DELTA && dropToKey) return
        if (type == T_KEY || type == T_CONFIG) dropToKey = false
        val out = ByteArray(4 + 1 + 4 + data.size)
        val len = 1 + 4 + data.size
        out[0] = (len ushr 24).toByte(); out[1] = (len ushr 16).toByte(); out[2] = (len ushr 8).toByte(); out[3] = len.toByte()
        out[4] = type.toByte()
        out[5] = (ts ushr 24).toByte(); out[6] = (ts ushr 16).toByte(); out[7] = (ts ushr 8).toByte(); out[8] = ts.toByte()
        System.arraycopy(data, 0, out, 9, data.size)
        if (!q.offer(out)) {                                           // the network can't keep up: skip to the next key frame
            q.clear(); dropToKey = true; syncFrame()
            if (type != T_DELTA) q.offer(out)
        }
    }

    private fun sendMeta() {
        val name = (android.provider.Settings.Global.getString(contentResolver, android.provider.Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: Build.MODEL)
        push(T_META, 0, JSONObject().put("w", width).put("h", height).put("name", name).toString().toByteArray())
    }

    /** Asks the encoder for a key frame now (a viewer just joined, or frames were dropped). */
    fun syncFrame() { runCatching { codec?.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }) } }

    /** Turning the phone sideways changes the picture's shape: rebuild the encoder at the new size and carry on. */
    private fun watchRotation() {
        ui.postDelayed(object : Runnable {
            override fun run() {
                if (!running) return
                if (currentRotation() != rotation) runCatching { rebuild() }
                ui.postDelayed(this, 700)
            }
        }, 700)
    }

    private fun rebuild() {
        val (w, h, d) = screen(); rotation = currentRotation()
        if (w == width && h == height) return
        val (enc, surf) = encoder(w, h) ?: return
        val old = codec
        width = w; height = h; dpi = d
        display?.resize(w, h, d); display?.surface = surf
        input?.release()
        codec = enc; input = surf
        drain(enc, ++gen)                                              // the old encoder's reader ends and releases it
        q.clear(); dropToKey = false
        sendMeta()
        old?.let { /* released by its drain thread */ }
    }

    // ---- up to the PC ----
    private fun sendLoop() {
        var conn: java.net.HttpURLConnection? = null
        var out: OutputStream? = null
        try {
            val opened = PcLink.openStream(this, "api/cast/up") ?: run { ui.post { shutdown() }; return }
            conn = opened.first; out = opened.second
            while (running) {
                val frame = q.poll(1500, TimeUnit.MILLISECONDS) ?: byteArrayOf(0, 0, 0, 5, T_PING.toByte(), 0, 0, 0, 0)   // a heartbeat while the screen is still
                out.write(frame); out.flush()
            }
        } catch (_: Exception) {
        } finally {
            runCatching { out?.close() }; runCatching { conn?.disconnect() }
            ui.post { shutdown() }
        }
    }

    fun shutdown() {
        if (!running && live == null) { stopSelf(); return }
        running = false
        if (live === this) live = null
        gen++
        runCatching { display?.release() }; display = null
        runCatching { input?.release() }; input = null
        runCatching { projection?.stop() }; projection = null
        q.clear()
        stopForeground(true)
        stopSelf()
    }
}
