package com.abxdock.app

import android.content.Context
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Finds the way to the paired PC that works right now: the USB cable, any of its Wi-Fi/Ethernet addresses, an address it
 * has only just been given (found by asking the network), or its Tailscale address (when both devices are on the same tailnet, that one works from any network: office Wi-Fi, mobile
 * data). All are asked at once and only an answer carrying the paired certificate counts, so a stranger at an old
 * address is never taken for the PC.
 */
object Reach {
    /**
     * The working route to [pc], or null if none answers. A local route (cable, same network) beats Tailscale when both
     * answer: it's faster and stays in the room. So a Tailscale answer waits a moment for a local one before it's taken.
     */
    fun find(pc: Pc, timeoutMs: Int = 2500): Pc? {
        val routes = (listOf("127.0.0.1", pc.ip) + pc.addrs).filter { it.isNotBlank() }.distinct()
        val pool = Executors.newFixedThreadPool(routes.size + 1)
        val done = ExecutorCompletionService<Pc?>(pool)
        for (ip in routes) done.submit {
            val local = ip == "127.0.0.1"
            Discovery.hello(ip, pc.http, if (local) 700 else timeoutMs)?.takeIf { it.fp == pc.fp }?.let { if (local) it.copy(usb = true) else it }
        }
        // Every address above may be stale: routers hand out new ones. So the network is asked too, at the same time.
        done.submit { Discovery.seek(pc.fp, timeoutMs.toLong()) }
        try {
            var tail: Pc? = null
            var deadline = System.currentTimeMillis() + timeoutMs + 300
            for (n in 0..routes.size) {
                val left = deadline - System.currentTimeMillis()
                if (left <= 0) break
                val got = runCatching { done.poll(left, TimeUnit.MILLISECONDS)?.get() }.getOrNull() ?: continue
                if (got.usb || got.ip !in got.ts) return merge(pc, got)
                if (tail == null) { tail = got; deadline = minOf(deadline, System.currentTimeMillis() + 400) }
            }
            return tail?.let { merge(pc, it) }
        } finally { pool.shutdownNow() }
    }

    /** The fresh answer, still remembering addresses the PC listed before (its home and office Wi-Fi, say). */
    private fun merge(old: Pc, got: Pc): Pc = got.copy(
        addrs = (got.addrs + old.addrs).filter { it != "127.0.0.1" }.distinct().take(12),
        ts = (got.ts + old.ts).distinct().take(4))

    // ---- for background work (notifications, calls) when the dock screen isn't open ----
    @Volatile private var lastTry = 0L

    /** Finds a working route for the saved PC and remembers it. At most once every 10 s. */
    fun refresh(ctx: Context): Pc? {
        val now = System.currentTimeMillis()
        if (now - lastTry < 10_000) return null
        lastTry = now
        val pc = PcLink.pc(ctx) ?: return null
        val found = find(pc) ?: return null
        PcLink.save(ctx, found)
        return found
    }
}
