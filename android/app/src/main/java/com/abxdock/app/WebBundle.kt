package com.abxdock.app

import android.content.Context
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * The dock's web UI lives inside the app (assets/web, copied from the project's web folder at build time), so it opens at
 * once, before the PC answers or with no PC at all. The PC may carry a newer UI than this build: then its copy is fetched
 * once (a ~1 MB zip over the same pinned connection), checked against the PC's version, and kept in the app's own storage
 * until the PC changes again. Both sides name a version the same way (see WebPack.cs).
 */
object WebBundle {
    private const val ACTIVE = "webv.active"
    @Volatile private var dir: File? = null            // null = the copy inside the app
    @Volatile private var started = false

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("abxdock", Context.MODE_PRIVATE)

    fun init(ctx: Context) {
        if (started) return
        started = true
        val v = prefs(ctx).getString(ACTIVE, "") ?: ""
        dir = if (v.isNotEmpty() && v != "apk") File(ctx.filesDir, "web-$v").takeIf { File(it, "index.html").isFile } else null
    }

    /** The version being shown now. */
    fun active(ctx: Context): String = dir?.name?.removePrefix("web-") ?: apkVersion(ctx)

    /** A file of the UI ("/" is index.html), or null if this copy doesn't have it (the request then goes to the PC). */
    fun open(ctx: Context, path: String): InputStream? {
        val rel = path.trimStart('/').ifEmpty { "index.html" }
        if (rel.contains("..") || rel.contains('\\')) return null
        dir?.let { d -> return File(d, rel).takeIf { it.isFile }?.inputStream() }
        return runCatching { ctx.assets.open("web/$rel") }.getOrNull()
    }

    /** Version of the copy inside this build, worked out once per app version. */
    fun apkVersion(ctx: Context): String {
        val code = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).longVersionCode }.getOrDefault(0L)
        val key = "webv.apk.$code"
        prefs(ctx).getString(key, null)?.let { return it }
        val files = mutableListOf<String>()
        fun walk(path: String) {
            val kids = ctx.assets.list(path) ?: return
            if (kids.isEmpty()) files += path.removePrefix("web/") else kids.forEach { walk("$path/$it") }
        }
        walk("web")
        val v = if (files.isEmpty()) "none" else hash(files.sorted()) { rel -> ctx.assets.open("web/$rel").use { it.readBytes() } }
        prefs(ctx).edit().putString(key, v).apply()
        return v
    }

    /**
     * Makes the shown UI the PC's version ([pc].webv). Returns true when it changed (the page should reload).
     * Runs on a background thread.
     */
    @Synchronized fun sync(ctx: Context, pc: Pc): Boolean {
        val want = pc.webv
        if (want.isEmpty() || want == active(ctx)) return false
        if (want == apkVersion(ctx)) { use(ctx, null, "apk"); return true }
        File(ctx.filesDir, "web-$want").takeIf { File(it, "index.html").isFile }?.let { use(ctx, it, want); return true }
        val zip = File(ctx.cacheDir, "web.zip")
        val tmp = File(ctx.filesDir, "web-tmp")
        try {
            if (!Downloads.fetch(pc.url + "api/web.zip", pc.fp, zip)) return false
            tmp.deleteRecursively(); tmp.mkdirs()
            if (!unzip(zip, tmp)) return false
            if (versionOf(tmp) != want) return false                // the PC changed meanwhile, or the copy is damaged: next time
            val dest = File(ctx.filesDir, "web-$want")
            dest.deleteRecursively()
            if (!tmp.renameTo(dest)) return false
            use(ctx, dest, want)
            ctx.filesDir.listFiles()?.filter { it.name.startsWith("web-") && it.name != dest.name }?.forEach { it.deleteRecursively() }
            return true
        } finally {
            zip.delete(); tmp.deleteRecursively()
        }
    }

    private fun use(ctx: Context, d: File?, v: String) {
        dir = d
        prefs(ctx).edit().putString(ACTIVE, v).apply()
    }

    private fun versionOf(root: File): String {
        val files = root.walkTopDown().filter { it.isFile }.map { it.relativeTo(root).invariantSeparatorsPath }.toList()
        return hash(files.sorted()) { File(root, it).readBytes() }
    }

    /** SHA-256 over each file's path and bytes, in path order; the first 16 hex digits. Same as WebPack.Version on the PC. */
    private fun hash(sorted: List<String>, read: (String) -> ByteArray): String {
        val md = MessageDigest.getInstance("SHA-256")
        for (rel in sorted) {
            md.update(rel.toByteArray(Charsets.UTF_8)); md.update(0)
            md.update(read(rel)); md.update(0)
        }
        return md.digest().joinToString("") { "%02x".format(it) }.take(16)
    }

    /** Unpacks into [to], refusing any entry that would land outside it. */
    private fun unzip(zip: File, to: File): Boolean = runCatching {
        val root = to.canonicalPath + File.separator
        ZipInputStream(zip.inputStream().buffered()).use { z ->
            while (true) {
                val e = z.nextEntry ?: break
                val out = File(to, e.name)
                if (!out.canonicalPath.startsWith(root)) return false
                if (e.isDirectory) out.mkdirs()
                else { out.parentFile?.mkdirs(); out.outputStream().use { z.copyTo(it) } }
            }
        }
        true
    }.getOrDefault(false)
}
