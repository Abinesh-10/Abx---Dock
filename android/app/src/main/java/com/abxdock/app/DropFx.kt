package com.abxdock.app

import android.animation.ValueAnimator
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.content.Context
import android.view.View
import android.view.animation.LinearInterpolator

/**
 * The drop: a ripple of light pours in from the top edge (the edge brought to the PC) and bends the screen itself as it
 * passes, the way two iPhones greet each other. The screen's own pixels are redrawn by a small shader (Android 13+).
 */
object DropFx {
    private const val SECONDS = 1.9f
    private const val SHADER = """
        uniform shader content;
        uniform float2 size;
        uniform float t;

        half4 main(float2 p) {
            float h = size.y;
            float2 from = float2(size.x * 0.5, -h * 0.06);
            float2 d = (p - from) / h;
            float r = length(d);
            float2 dir = d / max(r, 0.001);

            float front = t * 1.25;                                   // how far the wave has travelled
            float x = r - front;
            float life = 1.0 - smoothstep(1.2, 1.9, t);
            float band = exp(-x * x / 0.006);
            float wake = sin(x * 38.0) * exp(-abs(x) * 7.0) * step(x, 0.0);
            float push = (band * 0.075 + wake * 0.022) * life;

            float2 q = p - dir * push * h;
            half4 c;
            c.r = content.eval(q - dir * band * 0.012 * h * life).r;   // colour splits a little at the crest
            c.g = content.eval(q).g;
            c.b = content.eval(q + dir * band * 0.012 * h * life).b;
            c.a = 1.0;

            // light: a bright crest, and a bloom where the two devices meet
            float a = atan(d.y, d.x);
            half3 tint = half3(0.72 + 0.28 * sin(a * 2.0 + t * 3.0), 0.82 + 0.18 * sin(a * 2.0 + t * 3.0 + 2.1), 1.0);
            c.rgb += tint * half(band * 0.55 * life);
            float bloom = exp(-r * r / (0.02 + t * 0.16)) * smoothstep(0.0, 0.16, t) * (1.0 - smoothstep(0.35, 1.25, t));
            c.rgb += half3(1.0, 0.98, 0.96) * half(bloom * 0.95);
            return c;
        }
    """

    fun play(view: View) {
        buzz(view.context)
        if (Build.VERSION.SDK_INT < 33 || view.width == 0) return
        val shader = runCatching { RuntimeShader(SHADER) }.getOrNull() ?: return
        shader.setFloatUniform("size", view.width.toFloat(), view.height.toFloat())
        ValueAnimator.ofFloat(0f, SECONDS).apply {
            duration = (SECONDS * 1000).toLong()
            interpolator = LinearInterpolator()
            addUpdateListener {
                shader.setFloatUniform("t", it.animatedValue as Float)
                view.setRenderEffect(RenderEffect.createRuntimeShaderEffect(shader, "content"))
                if (it.animatedFraction >= 1f) view.setRenderEffect(null)
            }
            start()
        }
    }

    // a swelling double thud, felt as the wave leaves the edge
    private fun buzz(c: Context) {
        @Suppress("DEPRECATION") val v = c.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
        if (Build.VERSION.SDK_INT < 26 || !v.hasVibrator()) return
        runCatching { v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 18, 40, 26, 30, 90), intArrayOf(0, 90, 0, 190, 0, 60), -1)) }
    }
}
