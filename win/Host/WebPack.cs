using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace AbxDock.Host;

/// <summary>
/// The phone app carries its own copy of the web UI, so it opens at once, even before the PC answers. This keeps that copy
/// in step with the PC: <see cref="Version"/> names the exact contents of the web folder, and <see cref="Zip"/> hands the
/// whole folder over when the phone's copy is different. The phone names its copy the same way (WebBundle.kt).
/// </summary>
public static class WebPack
{
    static readonly object gate = new();
    static string sig = "", ver = "", zipVer = "";
    static byte[] zip;

    static List<(string rel, string full)> Files() =>
        Directory.EnumerateFiles(Paths.Web, "*", SearchOption.AllDirectories)
            .Select(f => (rel: Path.GetRelativePath(Paths.Web, f).Replace('\\', '/'), full: f))
            .Where(x => !x.rel.StartsWith("island/") && !x.rel.StartsWith("hub/"))              // the notch is for the PC; the phone doesn't carry it
            .OrderBy(x => x.rel, StringComparer.Ordinal).ToList();

    /// <summary>SHA-256 over every file's path and bytes, in path order; the first 16 hex digits. Re-hashed only when a file changes.</summary>
    public static string Version
    {
        get
        {
            lock (gate)
            {
                try
                {
                    var files = Files();
                    var s = string.Join("|", files.Select(f => { var i = new FileInfo(f.full); return $"{f.rel}:{i.Length}:{i.LastWriteTimeUtc.Ticks}"; }));
                    if (s == sig) return ver;
                    using var h = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                    var zero = new byte[] { 0 };
                    foreach (var f in files)
                    {
                        h.AppendData(Encoding.UTF8.GetBytes(f.rel)); h.AppendData(zero);
                        h.AppendData(File.ReadAllBytes(f.full)); h.AppendData(zero);
                    }
                    ver = Convert.ToHexString(h.GetHashAndReset()).ToLowerInvariant()[..16];
                    sig = s;
                    return ver;
                }
                catch { return ver; }
            }
        }
    }

    /// <summary>The whole web folder as one zip (about 1 MB), built once per version.</summary>
    public static byte[] Zip(out string version)
    {
        lock (gate)
        {
            version = Version;
            if (zip != null && zipVer == version) return zip;
            using var ms = new MemoryStream();
            using (var z = new ZipArchive(ms, ZipArchiveMode.Create, true))
                foreach (var f in Files())
                {
                    using var o = z.CreateEntry(f.rel, CompressionLevel.Fastest).Open();
                    using var i = File.OpenRead(f.full);
                    i.CopyTo(o);
                }
            zip = ms.ToArray(); zipVer = version;
            return zip;
        }
    }
}
