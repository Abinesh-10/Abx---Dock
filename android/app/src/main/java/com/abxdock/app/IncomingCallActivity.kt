package com.abxdock.app

import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The assistant calling: shown over the lock screen like an incoming call. Answer opens the dock's call screen, where the
 * assistant says its message out loud and listens for a reply; Decline just closes it. The ringing itself comes from the
 * notification (see LinkService.showCall), so this screen is only the face of it.
 */
class IncomingCallActivity : Activity() {
    private val h = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (android.os.Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
        else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.statusBarColor = Color.BLACK; window.navigationBarColor = Color.BLACK
        val text = intent.getStringExtra("text") ?: ""
        val d = resources.displayMetrics.density
        fun px(v: Int) = (v * d).toInt()

        fun label(t: String, sp: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
            this.text = t; textSize = sp; setTextColor(color); gravity = Gravity.CENTER
            typeface = if (bold) Typeface.create("sans-serif-medium", Typeface.NORMAL) else Typeface.create("sans-serif", Typeface.NORMAL)
        }
        fun round(color: Int, icon: Int, onTap: () -> Unit, caption: String) = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER
            addView(FrameLayout(this@IncomingCallActivity).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color) }
                addView(android.widget.ImageView(this@IncomingCallActivity).apply { setImageResource(icon); setColorFilter(Color.WHITE); setPadding(px(22), px(22), px(22), px(22)) }, FrameLayout.LayoutParams(-1, -1))
                setOnClickListener { onTap() }
                contentDescription = caption
            }, LinearLayout.LayoutParams(px(72), px(72)))
            addView(label(caption, 13f, Color.argb(160, 255, 255, 255)).apply { setPadding(0, px(10), 0, 0) })
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setBackgroundColor(Color.BLACK)
            setPadding(px(32), px(96), px(32), px(72))
        }
        root.addView(label("AbxDock · assistant", 14f, Color.argb(150, 255, 255, 255)))
        root.addView(label("Your assistant", 34f, Color.WHITE, true).apply { setPadding(0, px(14), 0, 0) })
        root.addView(label(if (text.isBlank()) "Wants to talk" else "Has something to tell you", 16f, Color.argb(170, 255, 255, 255)).apply { setPadding(0, px(8), 0, 0) })
        root.addView(View(this), LinearLayout.LayoutParams(0, 0, 1f))
        root.addView(LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER
            addView(round(Color.rgb(255, 69, 58), android.R.drawable.ic_menu_close_clear_cancel, { decline() }, "Decline"), LinearLayout.LayoutParams(0, -2, 1f))
            addView(round(Color.rgb(48, 209, 88), android.R.drawable.ic_menu_call, { answer(text) }, "Answer"), LinearLayout.LayoutParams(0, -2, 1f))
        }, LinearLayout.LayoutParams(-1, -2))
        setContentView(root)
        h.postDelayed({ finish() }, 45_000)
    }

    private fun answer(text: String) {
        LinkService.live?.callHandled() ?: (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).cancel(90)
        startActivity(Intent(this, MainActivity::class.java).setAction("com.abxdock.CALL").putExtra("callText", text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        finish()
    }

    private fun decline() {
        LinkService.live?.callHandled() ?: (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).cancel(90)
        finish()
    }

    override fun onDestroy() { h.removeCallbacksAndMessages(null); super.onDestroy() }
}
