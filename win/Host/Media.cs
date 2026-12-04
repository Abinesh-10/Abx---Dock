using System;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Windows.Media.Control;
using Windows.Storage.Streams;

namespace AbxDock.Host;

public sealed record NowPlaying(bool active, string title = "", string artist = "", string album = "", string app = "",
    string status = "", bool playing = false, double pos = 0, double dur = 0, string art = "");

/// <summary>Whatever Windows' media controls show (Spotify, browsers, players), read once a second in-process.</summary>
public static class Media
{
    static GlobalSystemMediaTransportControlsSessionManager manager;
    public static NowPlaying Current { get; private set; } = new(false);
    static DateTime sampledAt;
    /// <summary>
    /// <see cref="Current"/> with the position moved on to this instant. Whoever joins between two looks (a phone opening
    /// the dock) must not get a position up to a second old: the lyrics would run that far behind until the next resync.
    /// </summary>
    public static NowPlaying Live => Current is { active: true, playing: true } c
        ? c with { pos = c.dur > 0 ? Math.Min(c.dur, c.pos + (DateTime.UtcNow - sampledAt).TotalSeconds) : c.pos + (DateTime.UtcNow - sampledAt).TotalSeconds }
        : Current;
    public static byte[] Art { get; private set; }
    public static string ArtType { get; private set; } = "image/jpeg";
    static string artKey = "", sig = "";
    static DateTime thumbAt;
    static string thumbId = "";
    static byte[] thumb; static string thumbType = "image/jpeg";     // the cover as Windows hands it out
    static double lastPos; static DateTime lastAt; static bool lastPlaying; static int jump;
    public static event Action<NowPlaying> Changed;      // fires on any change, and every ~5 s while playing to resync clocks

    // ---- music playing on the paired phone (its media session, read by the app's notification service) ----
    sealed record PhoneTrack(bool active, string title, string artist, string album, string app, bool playing, double pos, double dur, DateTime at, string artKey);
    static PhoneTrack phone;
    static byte[] phoneArt; static string phoneArtType = "image/jpeg";
    // what each device is playing; the one shown (and controlled) is picked from these
    sealed class Heard { public PhoneTrack track; public byte[] art; public string type = "image/jpeg"; }
    static readonly System.Collections.Generic.Dictionary<string, Heard> devices = new();
    /// <summary>The device whose song is shown when <see cref="Source"/> is "phone".</summary>
    public static string PhoneDevice { get; private set; } = "";
    /// <summary>"pc" or "phone": where the song now shown is actually playing (controls go there).</summary>
    public static string Source { get; private set; } = "pc";

    public static void FromPhone(string dev, System.Text.Json.JsonElement b)
    {
        lock (devices)
        {
            if (!devices.TryGetValue(dev, out var d)) devices[dev] = d = new Heard();
            Take(d, b);
            var main = DeviceBook.Active?.name;
            // a device that is playing, then the one in use, then the one already shown
            var best = devices.Where(x => x.Value.track != null && DateTime.UtcNow - x.Value.track.at < TimeSpan.FromSeconds(25))
                .OrderByDescending(x => x.Value.track.playing).ThenByDescending(x => x.Key == main).ThenByDescending(x => x.Key == PhoneDevice).FirstOrDefault();
            phone = best.Value?.track;
            if (best.Value != null) { PhoneDevice = best.Key; phoneArt = best.Value.art; phoneArtType = best.Value.type; }
        }
    }

    static void Take(Heard d, System.Text.Json.JsonElement b)
    {
        string S(string k) => b.TryGetProperty(k, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.String ? v.GetString() ?? "" : "";
        double D(string k) => b.TryGetProperty(k, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.Number ? v.GetDouble() : 0;
        bool Flag(string k) => b.TryGetProperty(k, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.True;
        if (!Flag("active")) { d.track = null; return; }
        var artKey = S("artKey");
        var art = S("art");
        if (art.Length > 0 && art.Length < 600_000) { try { d.art = Convert.FromBase64String(art); d.type = d.art.Length > 0 && d.art[0] == 0x89 ? "image/png" : "image/jpeg"; } catch { } }
        else if (artKey == "") d.art = null;
        var (title, artist) = Tidy(S("title"), S("artist"));
        Lyrics.Remember(title, artist, S("title"), S("artist"));
        d.track = new PhoneTrack(true, title, artist, S("album"), S("app"), Flag("playing"), D("pos"), D("dur"), DateTime.UtcNow, artKey);
    }

    static bool PhoneIsTheSource(NowPlaying pc) =>
        phone is { active: true } p && DateTime.UtcNow - p.at < TimeSpan.FromSeconds(25) && !pc.playing && (p.playing || !pc.active);

    public static async Task Start()
    {
        if (Environment.GetEnvironmentVariable("ABXDOCK_DEMO") == "1") { Demo(); return; }
        try { manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync(); } catch { }
        _ = Task.Run(async () =>
        {
            while (true)
            {
                try { await Poll(); } catch { }
                await Task.Delay(1000);
            }
        });
    }

    static string AppLabel(string aumid)
    {
        var a = Apps.All.FirstOrDefault(x => string.Equals(x.appid, aumid, StringComparison.OrdinalIgnoreCase));
        if (a != null) return a.name;
        var s = aumid.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? aumid[..^4] : aumid;
        return s.Split('\\', '!', '_').LastOrDefault() ?? aumid;
    }

    // Words that mark a bracket or trailing segment as upload clutter rather than part of the song's name.
    static readonly Regex Noise = new(@"\b(official|videos?|audio|lyrics?|live|performance|visuali[sz]er|hd|hq|4k|1080p|remaster(ed)?|mv|music video|full song|songline|sessions?|explicit|clean|version|mono|stereo|from|sped up|slowed|topic|vevo)\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);
    static readonly Regex Brackets = new(@"\s*[\(\[\{【（][^\)\]\}】）]*[\)\]\}】）]", RegexOptions.Compiled);
    static readonly Regex Dash = new(@"\s[-–—‒―]\s", RegexOptions.Compiled);

    static string Norm(string s) => new string(s.Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();

    static string TitleCase(string s)
    {
        var letters = s.Where(char.IsLetter).ToArray();
        if (letters.Length < 5 || letters.Any(char.IsLower)) return s;      // only shouty all-caps titles; "SOS" and mixed case stay
        return CultureInfo.CurrentCulture.TextInfo.ToTitleCase(s.ToLowerInvariant());
    }

    /// <summary>
    /// "Billie Eilish – WILDFLOWER (Live Performance from Amazon Music's Songline)" -> ("Wildflower", "Billie Eilish").
    /// Streaming apps already send clean names; this is for uploads (YouTube and friends) that put the whole headline in the title.
    /// </summary>
    public static (string title, string artist) Tidy(string title, string artist)
    {
        title = title.Trim(); artist = artist.Trim();
        // channel names: "Billie Eilish - Topic", "BillieEilishVEVO"
        artist = Regex.Replace(artist, @"\s*-\s*Topic$|\s*VEVO$", "", RegexOptions.IgnoreCase).Trim();
        if (!artist.Contains(' ') && Regex.IsMatch(artist, "[a-z][A-Z]")) artist = Regex.Replace(artist, "([a-z])([A-Z])", "$1 $2");

        // everything after | or // is the uploader's tagline
        title = Regex.Split(title, @"\s[|‖]\s|\s//\s")[0].Trim();
        // clutter in brackets: (Official Video) [4K] (Live Performance from ...)
        title = Brackets.Replace(title, m => Noise.IsMatch(m.Value) ? "" : m.Value).Trim();
        // clutter after a dash: "Song - Remastered 2011", "Song - Live"
        var parts = Dash.Split(title);
        if (parts.Length > 1)
        {
            // "Naa Ready Song Video" loses its upload words and stays; "Remastered 2011" or "Live" goes altogether
            string Keep(string x)
            {
                if (!Noise.IsMatch(x)) return x;
                var s = Titles.StripJunk(x);
                return s != x.Trim() && s.Length > 1 && !Noise.IsMatch(s) && !Regex.IsMatch(s, @"^\d+$") ? s : "";
            }
            var kept = parts.Select((x, i) => i == 0 ? x : Keep(x)).Where(x => x != "").ToList();
            title = string.Join(" - ", kept);
            parts = kept.ToArray();
        }
        // "Artist - Song": the left part is the artist when it matches the channel (or there is no artist)
        if (parts.Length >= 2)
        {
            string left = parts[0].Trim(), right = string.Join(" - ", parts.Skip(1)).Trim();
            string nl = Norm(left), na = Norm(artist);
            if (right.Length > 0 && (na.Length == 0 || nl.Contains(na) || na.Contains(nl)))
            { artist = left.Length >= artist.Length ? left : artist; title = right; }
        }
        title = Regex.Replace(title, @"\s{2,}", " ").Trim(' ', '-', '–', '—');
        if (Titles.StripJunk(title) is { Length: > 1 } clean) title = clean;
        return (TitleCase(title), TitleCase(artist));
    }

    // The last few covers by name. A screen asks for the one it was told about, which may no longer be the newest; handing
    // it the newest instead would be remembered under the wrong name for a day.
    static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (byte[] data, string type)> Covers = new();
    static readonly System.Collections.Concurrent.ConcurrentQueue<string> CoverOrder = new();
    static void Keep(string name, byte[] data, string type)
    {
        if (!Covers.TryAdd(name, (data, type))) return;
        CoverOrder.Enqueue(name);
        while (CoverOrder.Count > 8 && CoverOrder.TryDequeue(out var old)) Covers.TryRemove(old, out _);
    }
    public static bool CoverNamed(string name, out byte[] data, out string type)
    {
        var found = Covers.TryGetValue(name ?? "", out var c);
        (data, type) = found ? c : (Art, ArtType);
        return found;
    }

    static async Task Poll()
    {
        var s = manager?.GetCurrentSession();
        NowPlaying n;
        if (s == null) n = new(false);
        else
        {
            var p = await s.TryGetMediaPropertiesAsync();
            var pb = s.GetPlaybackInfo();
            var tl = s.GetTimelineProperties();
            var key = $"{p.Title}|{p.Artist}|{p.AlbumTitle}|{s.SourceAppUserModelId}";
            // Windows announces a song's title before its picture, sometimes by many seconds, and until then hands out the
            // last song's. So the picture is not read once: it is looked at again for as long as the song plays.
            if (p.Thumbnail != null && (key != artKey || DateTime.UtcNow - thumbAt > TimeSpan.FromSeconds(2)))
            {
                try
                {
                    using var st = await p.Thumbnail.OpenReadAsync();
                    using var r = new DataReader(st);
                    await r.LoadAsync((uint)st.Size);
                    var buf = new byte[st.Size];
                    r.ReadBytes(buf);
                    thumbAt = DateTime.UtcNow;
                    if (key != artKey || thumb == null || !buf.AsSpan().SequenceEqual(thumb))
                    {
                        thumb = buf; thumbType = buf.Length > 0 && buf[0] == 0x89 ? "image/png" : "image/jpeg";
                        thumbId = Convert.ToHexString(System.Security.Cryptography.SHA1.HashData(buf))[..12];
                        Art = thumb; ArtType = thumbType;
                        artKey = key;
                    }
                }
                catch { }
            }
            bool playing = pb.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            // The timeline is "as of" its last update; extrapolate while playing.
            double pos = tl.Position.TotalSeconds + (playing ? (DateTimeOffset.Now - tl.LastUpdatedTime).TotalSeconds : 0);
            double dur = tl.EndTime.TotalSeconds;
            if (dur > 0) pos = Math.Min(pos, dur);
            // A seek (or the player correcting its clock) breaks the steady tick: tell everyone at once, not at the next 5 s resync.
            var now = DateTime.UtcNow;
            if (lastAt != default && playing == lastPlaying && Math.Abs(pos - (lastPos + (playing ? (now - lastAt).TotalSeconds : 0))) > 1.0) jump++;
            lastPos = pos; lastAt = now; lastPlaying = playing;
            var (title, artist) = Tidy(p.Title ?? "", p.Artist ?? "");
            Lyrics.Remember(title, artist, p.Title, p.Artist);
            // Windows' small cover shows at once; a sharp copy of the same picture takes its place when one is found.
            var cover = "";
            if (p.Thumbnail != null && artKey == key)
            {
                var picture = $"{key}|{thumbId}";                            // named by its content: a new picture, a new address
                HdArt.Request(picture, title, artist, thumb);
                var hd = HdArt.Get(picture);
                Art = hd ?? thumb; ArtType = hd != null ? "image/jpeg" : thumbType;
                cover = Apps.Fnv(hd != null ? picture + "|hd" : picture);
                Keep(cover, Art, ArtType);
            }
            n = new(true, title, artist, p.AlbumTitle ?? "", AppLabel(s.SourceAppUserModelId ?? ""),
                pb.PlaybackStatus.ToString(), playing, Math.Max(0, pos), Math.Max(0, dur), cover);
        }
        Source = "pc";
        if (PhoneIsTheSource(n))
        {
            var ph = phone;
            double ppos = ph.pos + (ph.playing ? (DateTime.UtcNow - ph.at).TotalSeconds : 0);
            if (ph.dur > 0) ppos = Math.Min(ppos, ph.dur);
            var pkey = $"phone|{ph.title}|{ph.artist}|{ph.album}|{ph.artKey}";
            if (phoneArt != null) { Art = phoneArt; ArtType = phoneArtType; artKey = pkey; Keep(Apps.Fnv(pkey), Art, ArtType); }
            var nowPos = Math.Max(0, ppos);
            if (lastAt != default && ph.playing == lastPlaying && Math.Abs(nowPos - (lastPos + (ph.playing ? (DateTime.UtcNow - lastAt).TotalSeconds : 0))) > 1.0) jump++;
            lastPos = nowPos; lastAt = DateTime.UtcNow; lastPlaying = ph.playing;
            n = new(true, ph.title, ph.artist, ph.album, ph.app, ph.playing ? "Playing" : "Paused", ph.playing, nowPos, Math.Max(0, ph.dur), phoneArt != null ? Apps.Fnv(pkey) : "");
            Source = "phone";
        }
        Current = n;
        sampledAt = DateTime.UtcNow;
        var newSig = $"{n.active}|{n.title}|{n.artist}|{n.album}|{n.app}|{n.status}|{n.dur}|{n.art}|{Math.Round(n.pos / 5)}|{jump}";
        if (newSig != sig) { sig = newSig; Changed?.Invoke(n); }
    }

    /// <summary>Developer preview only (ABXDOCK_DEMO=1): a pretend song, so the Island can be designed without playing audio.</summary>
    static void Demo()
    {
        var start = DateTime.Now.AddSeconds(-52);
        _ = Task.Run(async () =>
        {
            while (true)
            {
                var pos = (DateTime.Now - start).TotalSeconds % 200;
                Current = new(true, "Blinding Lights", "The Weeknd", "After Hours", "Spotify", "Playing", true, pos, 200, "");
                Changed?.Invoke(Current);
                await Task.Delay(5000);
            }
        });
    }

    // ---- control from the Island ----
    public static async Task Toggle() { if (Source == "phone") { PhoneHub.BroadcastTo(PhoneDevice, new { a = "media", cmd = "toggle" }); return; } var s = manager?.GetCurrentSession(); if (s != null) await s.TryTogglePlayPauseAsync(); }
    public static async Task Next() { if (Source == "phone") { PhoneHub.BroadcastTo(PhoneDevice, new { a = "media", cmd = "next" }); return; } var s = manager?.GetCurrentSession(); if (s != null) await s.TrySkipNextAsync(); }
    public static async Task Prev() { if (Source == "phone") { PhoneHub.BroadcastTo(PhoneDevice, new { a = "media", cmd = "prev" }); return; } var s = manager?.GetCurrentSession(); if (s != null) await s.TrySkipPreviousAsync(); }
    public static async Task Seek(double seconds)
    {
        if (Source == "phone") { PhoneHub.BroadcastTo(PhoneDevice, new { a = "media", cmd = "seek", v = seconds }); return; }
        var s = manager?.GetCurrentSession();
        if (s != null) await s.TryChangePlaybackPositionAsync(TimeSpan.FromSeconds(Math.Max(0, seconds)).Ticks);
    }
}
