using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// A sharp copy of the playing song's cover. Windows hands out a small one (often 256 px), soft when drawn large on a
/// phone. Apple's public search (no key; only the song and artist names are sent) usually has the same artwork at
/// 1200 px. It replaces Windows' picture only when the two look alike, so a wrong match can never put another cover up.
/// </summary>
public static class HdArt
{
    static readonly HttpClient Http = Web.Client(8);
    static readonly ConcurrentDictionary<string, byte[]> Found = new();       // null = looked, nothing better
    static readonly ConcurrentQueue<string> Order = new();
    static readonly ConcurrentDictionary<string, int> Tries = new();

    /// <summary>The sharp cover for this song, or null (not looked up yet, or none).</summary>
    public static byte[] Get(string key) => Found.TryGetValue(key, out var v) ? v : null;

    public static void Request(string key, string title, string artist, byte[] thumb)
    {
        if (thumb == null || title == "" || !Found.TryAdd(key, null)) return;
        Order.Enqueue(key);
        while (Order.Count > 24 && Order.TryDequeue(out var old)) { Found.TryRemove(old, out _); Tries.TryRemove(old, out _); }   // a few MB at most
        _ = Task.Run(async () =>
        {
            try { if (await Find(title, artist, thumb) is { } hd) Found[key] = hd; }
            catch                                                              // offline, or a slow or busy server
            {
                var n = Tries.AddOrUpdate(key, 1, (_, v) => v + 1);
                if (n < 4) { await Task.Delay(TimeSpan.FromSeconds(8 * n)); Found.TryRemove(key, out _); }   // asked again at the next look
            }
        });
    }

    static async Task<byte[]> Find(string title, string artist, byte[] thumb)
    {
        using var have = new Bitmap(new MemoryStream(thumb));
        if (have.Width >= 700) return null;                                    // already sharp
        var mine = Sample(have);
        var name = Lyrics.CleanTitle(title);
        var first = artist.Split(',', '&')[0].Trim();
        var tried = new HashSet<string>();
        foreach (var term in new[] { $"{name} {first}".Trim(), name })
        {
            var json = await Http.GetStringAsync($"https://itunes.apple.com/search?media=music&entity=song&limit=12&country=IN&term={Uri.EscapeDataString(term)}");
            using var doc = JsonDocument.Parse(json);
            foreach (var r in doc.RootElement.GetProperty("results").EnumerateArray())
            {
                if (!r.TryGetProperty("artworkUrl100", out var u) || u.GetString() is not { } small || !tried.Add(small)) continue;
                if (tried.Count > 10) return null;
                using var pic = new Bitmap(new MemoryStream(await Http.GetByteArrayAsync(small)));
                if (Difference(mine, Sample(pic)) < 20) return await Http.GetByteArrayAsync(small.Replace("100x100bb", "1200x1200bb"));
            }
        }
        return null;
    }

    // Each picture shrunk to 16x16: enough to tell the same artwork from another one.
    static Color[] Sample(Image img)
    {
        using var small = new Bitmap(16, 16);
        using (var g = Graphics.FromImage(small))
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(img, new Rectangle(0, 0, 16, 16));
        }
        return Enumerable.Range(0, 256).Select(i => small.GetPixel(i % 16, i / 16)).ToArray();
    }

    static double Difference(Color[] a, Color[] b) =>
        a.Zip(b, (x, y) => (Math.Abs(x.R - y.R) + Math.Abs(x.G - y.G) + Math.Abs(x.B - y.B)) / 3.0).Average();
}
