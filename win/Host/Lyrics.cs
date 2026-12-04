using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>One sung word (or syllable): its text, when it starts and how long it is held, in seconds of the song.</summary>
public sealed class LyricWord
{
    public string s { get; set; } = "";
    public double t { get; set; }
    public double d { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public bool sp { get; set; }      // a space follows
}
public sealed class LyricLine
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public double? t { get; set; }
    public string l { get; set; } = "";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public double? e { get; set; }        // when the line's last word ends
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public List<LyricWord> w { get; set; }
}
public sealed class LyricResult
{
    public string mode { get; set; } = "none";              // synced | plain | instrumental | none
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public List<LyricLine> lines { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string track { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string artist { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string src { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public bool retry { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public bool words { get; set; }     // lines carry per-word timing
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public double off { get; set; }     // the listener's nudge for this song, seconds
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public double cdur { get; set; }    // length of the cut these timings belong to
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] public bool pending { get; set; }   // a quick first answer: ask again soon for word timing
}

/// <summary>
/// Finds lyrics for the playing song: lrclib.net first, NetEase as a fallback (both free, no key).
/// Only the title, artist, album and length are sent. Lyrics are shown in English letters, Tamil script and Arabic (for the
/// Arabic lines some songs have); a copy that is mostly in another script is a translation or a dub, and is never shown.
/// </summary>
public static class Lyrics
{
    const string Lrclib = "https://lrclib.net/api", Netease = "https://music.163.com/api";
    static readonly HttpClient Http = Web.Client(6);
    static readonly ConcurrentDictionary<string, (LyricResult r, DateTime at)> Cache = new();
    static readonly JsonSerializerOptions Json = new();

    sealed record Cand(string src, string track, string artist, string album, double dur, string synced, string plain, bool instrumental, List<LyricLine> krc = null);
    sealed record Query(string t, string a, bool hint);

    // ---- HTTP with retries (LRCLIB answers 503 "server busy" now and then) ----
    static async Task<(JsonElement? json, bool busy)> GetJson(string url, bool netease = false)
    {
        for (int i = 0; i < 3; i++)
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                if (url.Contains("kugou.com")) req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0");
                else if (netease) { req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0"); req.Headers.Referrer = new Uri("https://music.163.com"); }
                else req.Headers.TryAddWithoutValidation("User-Agent", "AbxDock/0.4 (local desk dock)");
                using var res = await Http.SendAsync(req);
                if (res.IsSuccessStatusCode) return (JsonDocument.Parse(await res.Content.ReadAsStringAsync()).RootElement.Clone(), false);
                if ((int)res.StatusCode == 404) return (null, false);
            }
            catch { }
            await Task.Delay(600 * (i + 1));
        }
        return (null, true);
    }
    static string Str(JsonElement e, string k) => e.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : "";
    static double Num(JsonElement e, string k) => e.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0;
    static bool Bool(JsonElement e, string k) => e.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.True;

    // ---- title cleaning ----
    static readonly RegexOptions I = RegexOptions.IgnoreCase;
    // "Verappa Extended - Lyric Video | Suriya's Karuppu | RJ Balaji" -> "Verappa"
    public static string CleanTitle(string t)
    {
        var s = Regex.Split(t ?? "", @"\s[|｜]\s")[0];
        s = Regex.Replace(s, @"[(\[][^)\]]*\b(official|lyric|lyrics|video|audio|visuali[sz]er|remaster(ed)?|hd|4k|m/?v|full song|extended)\b[^)\]]*[)\]]", "", I);
        s = Regex.Replace(s, @"\s[-–—]\s*(official|lyric|lyrics|lyrical|video|audio|full|extended)\b.*$", "", I);
        s = Regex.Replace(s, @"\b(official (music )?video|lyric(al)? video|lyrics?|full video song|video song|audio song|extended( version)?)\b", "", I);
        return Regex.Replace(Regex.Replace(s, @"\s{2,}", " "), @"[-–—\s]+$", "").Trim();
    }
    static string BaseName(string t)
    {
        var s = CleanTitle(t).ToLowerInvariant();
        s = Regex.Replace(s, @"\s*[(\[{].*?[)\]}]", "");
        s = Regex.Replace(s, @"\s[-–—]\s.*$", "");
        s = Regex.Replace(s, @"\b(feat|ft)\.?\s.*$", "");
        return Regex.Replace(s, @"[^\p{L}\p{N}]+", " ").Trim();
    }
    // Channel names that sit in the artist field when a song plays from YouTube in a browser.
    static string CleanArtist(string a)
    {
        a = Regex.Replace(a ?? "", @"\s*-\s*topic$", "", I);
        a = Regex.Replace(a, "vevo$", "", I);
        return Regex.Replace(a, @"\b(official|music|records|entertainment|tv|channel)\b", "", I).Trim();
    }
    static IEnumerable<string> Words(string s) => Regex.Split((s ?? "").ToLowerInvariant(), @"[^\p{L}\p{N}]+").Where(w => w.Length > 2);

    static readonly string[] Langs = { "tamil", "telugu", "hindi", "malayalam", "kannada", "bengali", "marathi", "punjabi" };
    static readonly Dictionary<string, (int lo, int hi)> Script = new() {
        ["tamil"] = (0x0B80, 0x0BFF), ["telugu"] = (0x0C00, 0x0C7F), ["hindi"] = (0x0900, 0x097F), ["marathi"] = (0x0900, 0x097F),
        ["malayalam"] = (0x0D00, 0x0D7F), ["kannada"] = (0x0C80, 0x0CFF), ["bengali"] = (0x0980, 0x09FF), ["punjabi"] = (0x0A00, 0x0A7F) };
    static bool HasScript(string s, (int lo, int hi) r) => s.Any(c => c >= r.lo && c <= r.hi);

    // ---- the scripts that are shown: English letters, Tamil, Arabic ----
    static bool IsArabic(char c) => (c >= 0x0600 && c <= 0x06FF) || (c >= 0x0750 && c <= 0x077F) || (c >= 0xFB50 && c <= 0xFDFF) || (c >= 0xFE70 && c <= 0xFEFF);
    static bool IsTamil(char c) => c >= 0x0B80 && c <= 0x0BFF;
    static bool OkLetter(char c) => c <= 0x024F || (c >= 0x1E00 && c <= 0x1EFF) || IsTamil(c) || IsArabic(c);
    static double Share(string text, Func<char, bool> of)
    {
        int all = 0, hit = 0;
        foreach (var c in text ?? "") if (char.IsLetter(c)) { all++; if (of(c)) hit++; }
        return all == 0 ? 0 : (double)hit / all;
    }
    static string Untimed(string lrc) => Regex.Replace(lrc ?? "", @"\[[^\]]*\]", "");
    static bool InTamil(string text) => Share(Untimed(text), IsTamil) > 0.5;
    static bool InEnglishLetters(string text) => Share(Untimed(text), c => c <= 0x024F) > 0.9;
    static double ForeignShare(string text)
    {
        int all = 0, ok = 0;
        foreach (var c in text) if (char.IsLetter(c)) { all++; if (OkLetter(c)) ok++; }
        return all == 0 ? 0 : 1 - (double)ok / all;
    }
    static bool KeepLine(string l) => string.IsNullOrEmpty(l) || ForeignShare(l) < 0.35;          // drop lines mostly in another script
    static readonly Regex ForeignRun = new(@"(?=\p{L})[^\u0000-\u024F\u1E00-\u1EFF\u0B80-\u0BFF\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]+");
    static string TidyLine(string l)                                                               // strip stray foreign words from kept lines
    {
        l = ForeignRun.Replace(l, "");
        l = Regex.Replace(l, @"\s{2,}", " ");
        return Regex.Replace(l, @"^[\s,、。]+|[\s,、。]+$", "");
    }

    static List<LyricLine> ParseLrc(string text)
    {
        var outp = new List<LyricLine>();
        foreach (var row in (text ?? "").Split('\n'))
        {
            var tags = Regex.Matches(row, @"\[(\d+):(\d+(?:\.\d+)?)\]");
            if (tags.Count == 0) continue;
            var line = Regex.Replace(row, @"\[[^\]]*\]", "").Trim();
            foreach (Match m in tags) outp.Add(new LyricLine { t = int.Parse(m.Groups[1].Value) * 60 + double.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture), l = line });
        }
        return outp.OrderBy(x => x.t).ToList();
    }

    static string Flat(string s) => new string((s ?? "").ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray());
    static string Bare(string s) => Regex.Replace(s ?? "", @"\s*[(\[].*?[)\]]", "").Trim();
    static string WithoutSong(string s) => s != null && s.EndsWith(" song", StringComparison.OrdinalIgnoreCase) && s.Length > 7 ? s[..^5] : null;
    static bool Upload(string title, string artist) => Titles.IsUpload(title, artist) || Titles.Parts(title).Count > 1;

    // Search strings, best first. A clean song name (Spotify and the like) is searched as given; an upload headline is
    // searched part by part, since the song can be any of the first few.
    static List<Query> Queries(string title, string artist)
    {
        var outp = new List<Query>();
        void Add(string t, string a, bool hint = false)
        {
            t = (t ?? "").Trim(); a = (a ?? "").Trim();
            if (t.Length > 1 && !outp.Any(q => q.t == t && q.a == a)) outp.Add(new Query(t, a, hint));
        }
        var art = CleanArtist(artist);
        if (!Upload(title, artist))
        {
            var raw = CleanTitle(title);
            Add(raw, art); Add(Bare(raw), art); Add(Bare(raw), "");
        }
        else
        {
            if (Titles.IsLabel(artist)) art = "";                                   // "Sony Music South" sings nothing
            var parts = Titles.Parts(title).Select(Bare).Where(x => x.Length > 1 && Flat(x) != Flat(art)).Take(4).ToList();
            if (parts.Count == 0) parts.Add(Bare(CleanTitle(title)));
            // "Munbe Vaa Song" is usually "Munbe Vaa"; a "Love Song" really is one, so both are kept, the shorter first
            if (WithoutSong(parts[0]) is { } shorter) parts.Insert(0, shorter);
            if (art != "") Add(parts[0], art);
            foreach (var p in parts.Take(3)) Add(p, "");
            // two parts together ("Naa Ready LEO") narrow a common name down to the right one
            if (parts.Count > 1) Add($"{parts[0]} {parts[1]}", "", true);
            if (parts.Count > 2) { Add($"{parts[1]} {parts[2]}", "", true); Add($"{parts[0]} {parts[2]}", "", true); }
        }
        return outp.Take(7).ToList();
    }

    /// <summary>The names the playing song could go by. Parts that are plainly people (singers, composers) are left out.</summary>
    static List<string> Wants(string title, string artist, HashSet<string> people)
    {
        var all = Queries(title, artist).Where(q => !q.hint).Select(q => q.t)
            .Concat(Titles.Parts(title).Take(4)).Append(CleanTitle(title)).Select(BaseName)
            .Where(x => x != "" && !(Titles.IsLabel(artist) && Flat(x) == Flat(artist))).Distinct().ToList();
        all.AddRange(all.Select(WithoutSong).Where(x => x != null && !all.Contains(x)).ToList());
        if (people == null) return all;
        var songs = all.Where(x => !people.Contains(Flat(x))).ToList();
        return songs.Count > 0 ? songs : all;
    }

    // A source's own entry is sometimes a headline too ("Imagine Dragons - Whatever It Takes"): the song is the other half.
    static string NameOf(Cand c)
    {
        var m = Regex.Match(c.track ?? "", @"^(.+?)\s[-–—]\s(.+)$");
        var who = Flat(c.artist);
        if (m.Success && who != "" && Flat(m.Groups[1].Value) is var left && left != "" && (who.StartsWith(left) || left.StartsWith(who))) return BaseName(m.Groups[2].Value);
        return BaseName(c.track);
    }

    // ---- sources ----
    static async Task<(bool busy, List<Cand> cands)> FromLrclib(Query q, string album, double dur)
    {
        var list = new List<JsonElement>();
        bool busy = false;
        if (q.a != "")
        {
            var u = $"{Lrclib}/get?track_name={Uri.EscapeDataString(q.t)}&artist_name={Uri.EscapeDataString(q.a)}";
            if (album != "") u += $"&album_name={Uri.EscapeDataString(album)}";
            if (dur > 0) u += $"&duration={Math.Round(dur)}";
            var (hit, b) = await GetJson(u);
            busy |= b;
            if (hit is { ValueKind: JsonValueKind.Object } h) list.Add(h);
        }
        var su = q.a != "" ? $"{Lrclib}/search?track_name={Uri.EscapeDataString(q.t)}&artist_name={Uri.EscapeDataString(q.a)}" : $"{Lrclib}/search?q={Uri.EscapeDataString(q.t)}";
        var (res, b2) = await GetJson(su);
        busy |= b2;
        if (res is { ValueKind: JsonValueKind.Array } arr) list.AddRange(arr.EnumerateArray());
        return (busy, list.Select(h => new Cand("lrclib", Str(h, "trackName"), Str(h, "artistName"), Str(h, "albumName"), Num(h, "duration"),
            Str(h, "syncedLyrics"), Str(h, "plainLyrics"), Bool(h, "instrumental"))).ToList());
    }

    // ---- Kugou: karaoke-grade lyrics (every word timed), one entry per cut of the song (studio, live, acoustic...) ----
    static readonly byte[] KrcKey = { 64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105 };
    static readonly Regex KrcLine = new(@"^\[(\d+),(\d+)\](.*)$", RegexOptions.Compiled);
    static readonly Regex KrcWord = new(@"<(\d+),(\d+),\d+>([^<]*)", RegexOptions.Compiled);
    static readonly Regex Credit = new(@"^(lyrics?|words?|music|composed|written|produced|arranged|composer|lyricist|作词|作曲|编曲|制作人?)\b.{0,40}[:：]|^\s*(\w+\s)?(by)\s*[:：]", I);

    static readonly Regex NameTag = new(@"^[\p{L}.'’&\s]{1,40}[:：]\s*$", RegexOptions.Compiled);          // "Dan Reynolds：" — who sings next, not a lyric

    static List<LyricLine> ParseKrc(string txt, string title, string artist)
    {
        var lines = new List<LyricLine>();
        foreach (var row in txt.Split('\n'))
        {
            var m = KrcLine.Match(row.TrimEnd('\r'));
            if (!m.Success) continue;
            double start = double.Parse(m.Groups[1].Value);
            var words = new List<LyricWord>();
            foreach (Match x in KrcWord.Matches(m.Groups[3].Value))
            {
                var text = x.Groups[3].Value;
                if (text.Length == 0) continue;
                var core = text.Trim();
                bool space = text.EndsWith(' ') || text.StartsWith(' ') && core.Length == 0;
                if (core.Length == 0) { if (words.Count > 0) words[^1].sp = true; continue; }
                words.Add(new LyricWord { s = core, t = (start + double.Parse(x.Groups[1].Value)) / 1000, d = double.Parse(x.Groups[2].Value) / 1000, sp = text.EndsWith(' ') });
            }
            if (words.Count == 0) continue;
            var line = string.Join("", words.Select(w => w.s + (w.sp ? " " : ""))).Trim();
            lines.Add(new LyricLine { t = start / 1000, l = line, w = words, e = words[^1].t + words[^1].d });
        }
        // header lines: "Song - Artist" and the credits ("Lyrics by: ...")
        var nt = BaseName(title); var na = Regex.Replace((artist ?? "").ToLowerInvariant(), @"[^\p{L}\p{N}]+", " ").Trim();
        int skip = 0;
        while (skip < Math.Min(5, lines.Count))
        {
            var l = lines[skip].l;
            var nl = Regex.Replace(l.ToLowerInvariant(), @"[^\p{L}\p{N}]+", " ").Trim();
            bool header = Credit.IsMatch(l) || (skip == 0 && nt != "" && nl.Contains(nt) && (na == "" || nl.Contains(na) || nl.Length <= nt.Length + 4) && l.Contains(" - "));
            if (!header) break;
            skip++;
        }
        lines = lines.Skip(skip).Where(x => KeepLine(x.l) && !NameTag.IsMatch(x.l)).ToList();
        return lines;
    }

    static string ToLrc(List<LyricLine> lines) => string.Join("\n", lines.Select(x => $"[{(int)(x.t / 60):00}:{x.t % 60:00.00}]{x.l}"));

    static async Task<(bool busy, List<Cand> cands)> FromKugou(Query q, double dur)
    {
        var cands = new List<Cand>();
        var kw = $"{q.a} {q.t}".Trim();
        var (res, busy) = await GetJson($"http://mobilecdn.kugou.com/api/v3/search/song?format=json&page=1&pagesize=12&keyword={Uri.EscapeDataString(kw)}");
        if (res is not { } r || !r.TryGetProperty("data", out var data) || !data.TryGetProperty("info", out var info) || info.ValueKind != JsonValueKind.Array) { Dbg($"kugou search failed '{kw}' busy={busy}"); return (busy, cands); }
        var want = BaseName(q.t);
        Dbg($"kugou search '{kw}' want='{want}'");
        var songs = info.EnumerateArray()
            .Select(s => (name: Str(s, "songname"), singer: Str(s, "singername"), d: Num(s, "duration"), hash: Str(s, "hash"), album: Str(s, "album_name")))
            .Where(s => s.hash != "" && want != "" && BaseName(s.name) is var b && (b == want || b.Contains(want) || want.Contains(b)))
            .OrderBy(s => dur > 0 && s.d > 0 ? Math.Abs(s.d - dur) : 0).Take(3).ToList();      // the cut that is the same length as what's playing
        Dbg($"kugou songs={songs.Count}");
        // each version's lyrics are two more requests: fetch them side by side, not one after another
        var got = await Task.WhenAll(songs.Select(async s =>
        {
            var (ls, b1) = await GetJson($"http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword={Uri.EscapeDataString(kw)}&duration={(long)(s.d * 1000)}&hash={s.hash}");
            if (ls is not { } l || !l.TryGetProperty("candidates", out var cs) || cs.ValueKind != JsonValueKind.Array || cs.GetArrayLength() == 0) return (b1, (Cand)null);
            var c = cs[0];
            var (dl, b2) = await GetJson($"http://lyrics.kugou.com/download?ver=1&client=pc&id={(c.TryGetProperty("id", out var cid) ? cid.ToString() : "")}&accesskey={Str(c, "accesskey")}&fmt=krc&charset=utf8");
            if (dl is not { } d || Str(d, "content") is not { Length: > 8 } content) return (b1 | b2, (Cand)null);
            try
            {
                var raw = Convert.FromBase64String(content);
                var body = new byte[raw.Length - 4];
                for (int i = 0; i < body.Length; i++) body[i] = (byte)(raw[i + 4] ^ KrcKey[i % 16]);
                using var z = new System.IO.Compression.ZLibStream(new MemoryStream(body), System.IO.Compression.CompressionMode.Decompress);
                using var sr = new StreamReader(z, Encoding.UTF8);
                var lines = ParseKrc(sr.ReadToEnd(), s.name, s.singer);
                Dbg($"kugou {s.name} d={s.d} lines={lines.Count}");
                return (b1 | b2, lines.Count >= 4 ? new Cand("kugou", s.name, s.singer, s.album, s.d, ToLrc(lines), "", false, lines) : null);
            }
            catch (Exception ex) { Dbg("kugou parse: " + ex.Message); return (b1 | b2, (Cand)null); }
        }));
        foreach (var (b, c) in got) { busy |= b; if (c != null) cands.Add(c); }
        return (busy, cands);
    }
    static readonly bool Debug = Environment.GetEnvironmentVariable("ABXDOCK_DEBUG") == "1";
    static void Dbg(string m) { if (!Debug) return; try { File.AppendAllText(Path.Combine(Paths.Data, "lyrics-debug.log"), $"{DateTime.Now:T} {m}" + Environment.NewLine); } catch { } }

    static readonly Regex NeCredit = new(@"^\[[^\]]*\]\s*(作词|作曲|编曲|制作|混音|母带|和声|吉他|监制|出品|OP|SP)\s*[:：]");
    static async Task<(bool busy, List<Cand> cands)> FromNetease(Query q)
    {
        var (res, busy) = await GetJson($"{Netease}/search/get?s={Uri.EscapeDataString($"{q.t} {q.a}".Trim())}&type=1&limit=6", true);
        if (busy) return (true, new());
        var cands = new List<Cand>();
        if (res is not { } r || !r.TryGetProperty("result", out var rr) || !rr.TryGetProperty("songs", out var songs) || songs.ValueKind != JsonValueKind.Array) return (false, cands);
        foreach (var s in songs.EnumerateArray().Take(3))
        {
            var (ly, b) = await GetJson($"{Netease}/song/lyric?id={s.GetProperty("id").GetInt64()}&lv=1", true);
            if (b || ly is not { } l || !l.TryGetProperty("lrc", out var lrc)) continue;
            var text = Str(lrc, "lyric");
            if (text == "") continue;
            bool inst = Regex.IsMatch(text, "纯音乐|instrumental", I) && text.Split('\n').Length < 6;
            var clean = string.Join("\n", text.Split('\n').Where(x => !NeCredit.IsMatch(x)));   // drop the credit lines at the top
            bool timed = Regex.IsMatch(clean, @"\[\d+:\d+");
            var artists = s.TryGetProperty("artists", out var ar) && ar.ValueKind == JsonValueKind.Array ? string.Join(", ", ar.EnumerateArray().Select(x => Str(x, "name"))) : "";
            var alb = s.TryGetProperty("album", out var al) && al.ValueKind == JsonValueKind.Object ? Str(al, "name") : "";
            cands.Add(new Cand("netease", Str(s, "name"), artists, alb, Num(s, "duration") / 1000, timed ? clean : "", timed ? "" : clean, inst));
        }
        return (false, cands);
    }

    // ---- scoring: lower is better, +∞ means "a different song" ----
    static readonly Regex Version = new(@"\b(unplugged|remix|live|acoustic|reprise|slowed|sped up|reverb|lofi|lo-fi|cover|karaoke|instrumental|8d|extended|mashup)\b", I);
    static readonly HashSet<string> Filler = new() { "from", "original", "motion", "picture", "soundtrack", "single", "version" };
    static bool Within(string a, string b) => $" {a} ".Contains($" {b} ");                       // whole words only
    static double Score(Cand c, string title, string artist, string album, double dur, HashSet<string> people = null)
    {
        if (c.synced == "" && c.plain == "" && !c.instrumental) return double.PositiveInfinity;
        var body = Untimed(c.synced != "" ? c.synced : c.plain);
        var foreign = ForeignShare(body);
        if (foreign > 0.3) return double.PositiveInfinity;                            // mostly another language/script: never show it
        if (Share(body, IsArabic) > 0.45 && Share(title, IsArabic) == 0) return double.PositiveInfinity;   // an Arabic translation
        var wants = Wants(title, artist, people);
        var got = NameOf(c);
        if (got == "") return double.PositiveInfinity;
        double s = 0;
        if (wants.Contains(got)) s += 0;
        else if (wants.Any(w => Within(w, got) || Within(got, w))) s += 12;
        else return double.PositiveInfinity;
        // Only part of the name matches ("Superstar" inside "Superstar Rajinikanth"): in a headline, that needs the singer too.
        bool partial = s > 0;
        // Something besides the name must vouch for it: its artist, or its movie or album, named by the player.
        var meta = $"{title} {artist} {album}".ToLowerInvariant();
        var own = new HashSet<string>(got.Split(' '));
        bool artistOk = Words(c.artist).Any(w => !own.Contains(w) && meta.Contains(w));
        bool albumOk = Words($"{c.album} {c.track}").Any(w => !own.Contains(w) && !Langs.Contains(w) && !Filler.Contains(w) && meta.Contains(w));
        bool exactCut = dur > 0 && c.dur > 0 && Math.Abs(c.dur - dur) <= 3;
        if (!artistOk && c.synced == "") return double.PositiveInfinity;            // someone else's song, nothing to vouch for it
        // an upload headline holds many names: with nothing to vouch and another length, it is some other song
        if (Upload(title, artist) && !artistOk && !albumOk && !exactCut) return double.PositiveInfinity;
        if (partial && !artistOk && Upload(title, artist)) return double.PositiveInfinity;
        if (!artistOk) s += albumOk ? 15 : 40;
        if (foreign > 0) s += 15;
        var ver = Version.Match(c.track);                                              // a remix/live cut has different timing
        bool sameLength = dur > 0 && c.dur > 0 && Math.Abs(c.dur - dur) <= 2;                   // a live cut that is exactly as long as what's playing is that cut
        if (ver.Success && !sameLength && !meta.Contains(ver.Groups[1].Value.ToLowerInvariant())) s += 25;
        if (albumOk) s -= 10;                                                                  // movie named in the title
        if (dur > 0 && c.dur > 0) { var d = Math.Abs(c.dur - dur); s += d <= 2 ? 0 : Math.Min(40, d * 2.5); }   // timing only fits the same cut
        if (c.synced == "") s += 18;
        else
        {
            // A duet whose lyrics only hold one singer leaves holes: prefer the version that covers the song.
            var ts = Regex.Matches(c.synced, @"\[(\d+):(\d+(?:\.\d+)?)\]").Select(m => int.Parse(m.Groups[1].Value) * 60 + double.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture)).OrderBy(x => x).ToList();
            double len = c.dur > 0 ? c.dur : dur;
            if (ts.Count > 3 && len > 30)
            {
                double cover = 0;
                for (int i = 0; i + 1 < ts.Count; i++) cover += Math.Min(ts[i + 1] - ts[i], 8);
                s += Math.Max(0, 0.9 - cover / len) * 80;
            }
        }
        var lang = Langs.FirstOrDefault(l => $"{title} {album}".ToLowerInvariant().Contains(l));      // not the channel ("7clouds Hindi")
        if (lang != null)
        {
            var text = c.track + " " + (c.synced != "" ? c.synced : c.plain)[..Math.Min(1500, (c.synced != "" ? c.synced : c.plain).Length)];
            if (Langs.Any(l => l != lang && (c.track.ToLowerInvariant().Contains(l) || (Script[l] != Script[lang] && HasScript(text, Script[l]))))) s += 60;
            if (c.track.ToLowerInvariant().Contains(lang)) s -= 5;
        }
        if (c.src == "netease") s += 4;
        if (c.src == "kugou") s -= 20;                                                  // every word timed
        return s;
    }

    // ---- lookup ----
    static string FileFor(string key) => Path.Combine(Paths.Lyrics, Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(key)))[..20].ToLowerInvariant() + ".json");

    // ---- the listener's per-song nudge (some uploads start a beat early or late) ----
    static readonly string OffFile = Path.Combine(Paths.Data, "lyric-offsets.json");
    static Dictionary<string, double> offsets;
    static Dictionary<string, double> Offsets()
    {
        if (offsets != null) return offsets;
        try { offsets = JsonSerializer.Deserialize<Dictionary<string, double>>(File.ReadAllText(OffFile)) ?? new(); } catch { offsets = new(); }
        return offsets;
    }
    static string OffKey(string title, string artist) => $"{title}|{artist}".ToLowerInvariant();
    public static double OffsetOf(string title, string artist) => Offsets().TryGetValue(OffKey(title, artist), out var v) ? v : 0;
    public static void SetOffset(string title, string artist, double v)
    {
        v = Math.Round(Math.Clamp(v, -10, 10), 2);
        lock (Offsets()) { if (v == 0) Offsets().Remove(OffKey(title, artist)); else Offsets()[OffKey(title, artist)] = v; try { File.WriteAllText(OffFile, JsonSerializer.Serialize(Offsets())); } catch { } }
    }

    /// <summary>
    /// Kugou masks swear words ("piece of ****", "d**n"), so the screen would not say what the singer says. The same line from a
    /// line-timed source (lrclib keeps the real words) fills the masked words back in, keeping Kugou's word timing.
    /// </summary>
    static void Unmask(List<LyricLine> krc, List<LyricLine> real)
    {
        if (real.Count == 0) return;
        var allText = string.Join(" ", real.Select(x => x.l));
        foreach (var ln in krc)
        {
            if (ln.l.IndexOf('*') < 0 || ln.t == null) continue;
            var r = real.OrderBy(x => Math.Abs((x.t ?? 0) - ln.t.Value)).First();
            var rt = Math.Abs((r.t ?? 0) - ln.t.Value) > 3 ? Array.Empty<string>()
                : r.l.Split(new[] { ' ', '-' }, StringSplitOptions.RemoveEmptyEntries).Select(x => Regex.Replace(x, @"[^\p{L}\p{N}'’*]", "")).Where(x => x != "").ToArray();
            var kt = ln.l.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if ((ln.w?.Sum(w => w.s.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length) ?? kt.Length) != kt.Length) continue;
            // walk both lines together: words that agree are anchors, a masked word takes the real word standing in its place
            int pos = 0;
            for (int i = 0; i < kt.Length; i++)
            {
                if (!kt[i].Contains('*'))
                {
                    for (int j = pos; j < Math.Min(rt.Length, pos + 4); j++) if (string.Equals(rt[j], kt[i].Trim(',', '.', '!', '?'), StringComparison.OrdinalIgnoreCase)) { pos = j + 1; break; }
                    continue;
                }
                if (pos >= rt.Length) break;
                bool allStars = kt[i].All(c => c == '*' || !char.IsLetterOrDigit(c));
                bool fits = allStars ? rt[pos].Length == kt[i].Count(c => c == '*') : Regex.IsMatch(rt[pos], "^" + Regex.Escape(kt[i]).Replace(@"\*", ".") + "$", RegexOptions.IgnoreCase);
                if (fits && !rt[pos].Contains('*')) kt[i] = rt[pos];
                pos++;
            }
            if (kt.Any(x => x.Contains('*')))
            {
                // an ad-lib the other source keeps inside brackets ("(shut the fuck up!)"): find the same words anywhere in its text
                var pat = string.Join(@"[^\p{L}\p{N}'’*]+", kt.Select(x => x.Contains('*')
                    ? (x.All(c => c == '*' || !char.IsLetterOrDigit(c)) ? @"[\p{L}'’]{" + x.Count(c => c == '*') + "}" : Regex.Escape(x).Replace(@"\*", @"\p{L}"))
                    : Regex.Escape(x.Trim(',', '.', '!', '?'))));
                var m = Regex.Match(allText, pat, RegexOptions.IgnoreCase);
                if (m.Success)
                {
                    var found = Regex.Split(m.Value, @"[^\p{L}\p{N}'’*]+").Where(x => x != "").ToArray();
                    if (found.Length == kt.Length) for (int i = 0; i < kt.Length; i++) if (kt[i].Contains('*') && !found[i].Contains('*')) kt[i] = found[i];
                }
            }
            int idx = 0;
            foreach (var w in ln.w ?? new List<LyricWord>())
            {
                var ps = w.s.Split(' ');
                for (int j = 0; j < ps.Length; j++) if (ps[j] != "") ps[j] = kt[idx++];
                w.s = string.Join(' ', ps);
            }
            ln.l = string.Join(' ', kt);
        }
    }

    static string[] Toks(string s) => Regex.Replace((s ?? "").ToLowerInvariant(), @"[^\p{L}\p{N}\s]", "").Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);

    /// <summary>
    /// How well word-timed lyrics fit a reference timing: each reference line's first words are looked up in the word stream
    /// (so lines split or merged differently still match), giving how early or late they are sung there. Returns the share
    /// of reference lines sung at the same moment after one constant shift, and that shift (seconds, word-timed minus reference).
    /// </summary>
    static (double agree, double shift) Agreement(List<LyricLine> krc, List<LyricLine> refLines)
    {
        var flat = new List<(string w, double t)>();
        foreach (var ln in krc)
            if (ln.w != null) { foreach (var w in ln.w) foreach (var tok in Toks(w.s)) flat.Add((tok, w.t)); }
            else foreach (var tok in Toks(ln.l)) flat.Add((tok, ln.t ?? 0));
        var keys = refLines.Where(r => r.t != null).Select(r => (t: r.t.Value, k: Toks(r.l))).Where(x => x.k.Length >= 2).ToList();
        if (keys.Count < 4) return (0, 0);
        double center = 0;
        List<double> deltas = null;
        for (int pass = 0; pass < 2; pass++)                       // first guess around no shift, then around the shift that most lines agree on
        {
            deltas = new List<double>();
            foreach (var (t, k) in keys)
            {
                int n = Math.Min(3, k.Length);
                double bestD = double.NaN;
                for (int i = 0; i + n <= flat.Count; i++)
                {
                    bool ok = true;
                    for (int j = 0; j < n && ok; j++) ok = flat[i + j].w == k[j];
                    if (!ok) continue;
                    var d = flat[i].t - t;
                    if (Math.Abs(d) <= 30 && (double.IsNaN(bestD) || Math.Abs(d - center) < Math.Abs(bestD - center))) bestD = d;
                }
                if (!double.IsNaN(bestD)) deltas.Add(bestD);
            }
            if (deltas.Count == 0) return (0, 0);
            var sorted = deltas.OrderBy(x => x).ToList();
            center = sorted[sorted.Count / 2];
        }
        return (deltas.Count(x => Math.Abs(x - center) <= 1.0) / (double)keys.Count, center);
    }

    static void Shift(List<LyricLine> lines, double by)
    {
        foreach (var l in lines)
        {
            if (l.t != null) l.t += by;
            if (l.e != null) l.e += by;
            if (l.w != null) foreach (var w in l.w) w.t += by;
        }
    }

    static readonly Regex NotSung = new(@"[^\p{L}\p{M}\p{N}]+", RegexOptions.Compiled);
    static string Squash(string s) => NotSung.Replace((s ?? "").ToLowerInvariant(), "");            // \p{M} keeps Tamil vowel signs

    /// <summary>
    /// Real word timing for line-timed lyrics, borrowed line by line. A word-timed copy that doesn't fit the whole cut
    /// (another edit, a missing verse) still has the singer's pace inside each line: where it holds exactly the same words,
    /// that pace (a held "youuu" included) is laid onto our line's own, trusted start time. Lines with no match stay as
    /// they are and are lit whole: better than guessing words.
    /// </summary>
    static void Borrow(List<LyricLine> lines, IEnumerable<List<LyricLine>> sources)
    {
        foreach (var src in sources)
        {
            var flat = new List<LyricWord>();
            var endsLine = new HashSet<LyricWord>();
            foreach (var l in src) if (l.w is { Count: > 0 }) { flat.AddRange(l.w); endsLine.Add(l.w[^1]); }
            var keys = flat.Select(w => Squash(w.s)).ToList();
            for (int i = 0; i < lines.Count; i++)
            {
                var line = lines[i];
                if (line.w != null || line.t == null) continue;
                var want = Squash(line.l);
                if (want.Length < 2) continue;
                int from = -1, to = 0; double off = double.MaxValue;
                for (int a = 0; a < flat.Count; a++)
                {
                    if (keys[a].Length == 0 || !want.StartsWith(keys[a], StringComparison.Ordinal)) continue;
                    var got = ""; int b = a;
                    while (b < flat.Count && got.Length < want.Length && want.StartsWith(got + keys[b], StringComparison.Ordinal)) got += keys[b++];
                    // a chorus comes round several times: take the singing of it that sits nearest to ours
                    if (got == want && Math.Abs(flat[a].t - line.t.Value) < Math.Abs(off)) { from = a; to = b; off = flat[a].t - line.t.Value; }
                }
                if (from < 0 || Math.Abs(off) > 30) continue;
                var run = flat.GetRange(from, to - from);
                var next = lines.Skip(i + 1).FirstOrDefault(x => x.t > line.t)?.t ?? line.t.Value + 12;
                var length = run[^1].t + run[^1].d - run[0].t;
                var room = next - line.t.Value + 0.4;
                if (length <= 0 || length > room * 1.35) continue;                 // sung much slower than ours: another performance
                var squeeze = Math.Min(1, room / length);
                var own = line.l.Split(' ', StringSplitOptions.RemoveEmptyEntries);   // keep our spelling when the words pair up one to one
                bool pairs = own.Length == run.Count && own.Select(Squash).SequenceEqual(run.Select(w => Squash(w.s)));
                line.w = run.Select((w, k) => new LyricWord
                {
                    s = pairs ? own[k] : w.s,
                    t = Math.Round(line.t.Value + (w.t - run[0].t) * squeeze, 3),
                    d = Math.Round(w.d * squeeze, 3),
                    sp = k < run.Count - 1 && (pairs || w.sp || endsLine.Contains(w)),
                }).ToList();
                line.e = line.w[^1].t + line.w[^1].d;
            }
        }
    }

    /// <summary>
    /// The words can't be compared across scripts, but a line that starts at the same instant and has the same number of
    /// words as one in an English-letters copy is the same line sung: its word times carry over.
    /// </summary>
    static void BorrowByPlace(List<LyricLine> lines, IEnumerable<List<LyricLine>> sources)
    {
        foreach (var src in sources)
            for (int i = 0; i < lines.Count; i++)
            {
                var line = lines[i];
                if (line.w != null || line.t == null || Share(line.l, IsTamil) < 0.5) continue;
                var other = src.Where(x => x.w is { Count: > 0 } && x.t != null && Math.Abs(x.t.Value - line.t.Value) <= 0.7).OrderBy(x => Math.Abs(x.t.Value - line.t.Value)).FirstOrDefault();
                if (other == null || Share(other.l, IsTamil) > 0) continue;
                var spoken = new List<(double t, double end)>();
                bool open = false;
                foreach (var w in other.w)
                {
                    if (open) spoken[^1] = (spoken[^1].t, w.t + w.d); else spoken.Add((w.t, w.t + w.d));
                    open = !w.sp;
                }
                var own = line.l.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                if (own.Length < 2 || own.Length != spoken.Count) continue;
                var next = lines.Skip(i + 1).FirstOrDefault(x => x.t > line.t)?.t ?? line.t.Value + 12;
                if (spoken[^1].end - spoken[0].t > next - line.t.Value + 0.6) continue;
                line.w = own.Select((s, k) => new LyricWord { s = s, t = Math.Round(line.t.Value + spoken[k].t - spoken[0].t, 3), d = Math.Round(spoken[k].end - spoken[k].t, 3), sp = k < own.Length - 1 }).ToList();
                line.e = line.w[^1].t + line.w[^1].d;
            }
    }

    // What is shown on screen is a tidied title; the search wants the whole headline the player sent.
    static readonly ConcurrentDictionary<string, (string t, string a)> Raw = new();
    public static void Remember(string title, string artist, string rawTitle, string rawArtist) =>
        Raw[$"{title}|{artist}".ToLowerInvariant()] = (rawTitle ?? "", rawArtist ?? "");
    static (string t, string a) RawOf(string title, string artist) =>
        Raw.TryGetValue($"{title}|{artist}".ToLowerInvariant(), out var r) && r.t != "" ? r : (title, artist);

    // One search per song at a time, shared by the island and the phone; its quick first answer, if it has one.
    static readonly ConcurrentDictionary<string, (Task<LyricResult> full, TaskCompletionSource<LyricResult> early)> Running = new();

    /// <summary>
    /// Lyrics for the playing song. The full search (every source, word timing checked against the cut) takes a few
    /// seconds the first time; as soon as crowd-synced line timing for this exact cut is in, that comes back at once with
    /// <c>pending</c> set, and asking again a little later gets the finished result (from the cache once it's done).
    /// </summary>
    public static async Task<LyricResult> Find(string title, string artist, string album, double dur)
    {
        var (head, channel) = RawOf(title, artist);
        var key = $"{head}|{channel}".ToLowerInvariant();
        var run = Running.GetOrAdd(key, k =>
        {
            var early = new TaskCompletionSource<LyricResult>(TaskCreationOptions.RunContinuationsAsynchronously);
            var full = Task.Run(() => FindBase(head, channel, album, dur, early));
            full.ContinueWith(t => Running.TryRemove(k, out var gone), TaskScheduler.Default);
            return (full, early);
        });
        var first = await Task.WhenAny(run.full, run.early.Task);
        if (first != run.full && await Task.WhenAny(run.full, Task.Delay(300)) != run.full)
            return WithOffset(run.early.Task.Result, title, artist, pending: true);
        return WithOffset(await run.full, title, artist);
    }

    static LyricResult WithOffset(LyricResult r, string title, string artist, bool pending = false)
    {
        if (r.mode == "none" || r.retry) return r;
        return new LyricResult { mode = r.mode, lines = r.lines, track = r.track, artist = r.artist, src = r.src, words = r.words,
            off = OffsetOf(title, artist), cdur = r.cdur, pending = pending };
    }

    /// <summary>Line-timed lyrics from one lrclib candidate, tidied the way the final result is.</summary>
    static List<LyricLine> LinesOf(string synced)
    {
        var lines = ParseLrc(synced).Where(x => KeepLine(x.l)).Select(x => new LyricLine { t = x.t, l = TidyLine(x.l) }).ToList();
        return lines.Where((x, i) => x.l != "" || (i > 0 && lines[i - 1].l != "")).ToList();      // collapse runs of blank lines
    }

    static async Task<LyricResult> FindBase(string title, string artist, string album, double dur, TaskCompletionSource<LyricResult> early = null)
    {
        var key = $"{title}|{artist}".ToLowerInvariant();
        // A remembered result is only good for the same cut: the timings of a 3:10 version are wrong against a 2:16 video.
        bool sameCut(LyricResult r) => r.mode != "synced" || r.cdur <= 0 || dur <= 0 || Math.Abs(r.cdur - dur) <= 6;
        if (Cache.TryGetValue(key, out var hit) && (hit.r.mode != "none" || DateTime.UtcNow - hit.at < TimeSpan.FromMinutes(10)) && sameCut(hit.r)) return hit.r;
        try
        {
            var disk = JsonSerializer.Deserialize<LyricResult>(File.ReadAllText(FileFor(key)));
            if (disk != null && sameCut(disk)) { Cache[key] = (disk, DateTime.UtcNow); return disk; }
        }
        catch { }

        Cand best = null; double bestScore = double.PositiveInfinity; bool busy = false;
        string refSynced = null; double refScore = double.PositiveInfinity;           // best line-timed lrclib text, kept to un-mask Kugou's swear words
        Cand refCut = null; double refCutScore = double.PositiveInfinity;              // best lrclib timing for exactly the cut that's playing
        var all = new List<(Cand c, double s)>();
        var gate = new object();
        bool upload = Upload(title, artist);
        double slack = upload ? 8 : 4;                       // a video often ends a few seconds after the song does
        void Consider(List<Cand> cands)
        {
            lock (gate) foreach (var c in cands)
            {
                var s = Score(c, title, artist, album, dur); Dbg($"cand {c.src} '{c.track}' {c.artist} d={c.dur} (want {dur}) score={s}");
                all.Add((c, s));
                if (s < bestScore) { best = c; bestScore = s; }
                if (c.src == "lrclib" && !string.IsNullOrEmpty(c.synced) && s < refScore) { refSynced = c.synced; refScore = s; }
                if (c.src == "lrclib" && !string.IsNullOrEmpty(c.synced) && s < 70 && (dur <= 0 || c.dur <= 0 || Math.Abs(c.dur - dur) <= 3) && s < refCutScore)
                {
                    refCut = c; refCutScore = s;
                    // A confident match for this exact cut: show it now (line by line) while word timing is looked for.
                    if (early != null && !early.Task.IsCompleted && s <= 20 && !c.instrumental)
                    {
                        var quick = LinesOf(c.synced);
                        if (quick.Count >= 4) early.TrySetResult(new LyricResult { mode = "synced", lines = quick, track = c.track, artist = c.artist, src = c.src, cdur = c.dur });
                    }
                }
            }
        }
        // Run lookups side by side; stop at the first sure match (same name, artist, length, synced) or when time runs out.
        async Task Race(IEnumerable<Task<(bool busy, List<Cand> cands)>> jobs, int ms)
        {
            var pending = jobs.ToList();
            using var cts = new CancellationTokenSource(ms);
            var timeout = Task.Delay(Timeout.Infinite, cts.Token).ContinueWith(_ => { });
            while (pending.Count > 0)
            {
                var done = await Task.WhenAny(pending.Cast<Task>().Append(timeout));
                if (done == timeout) return;
                var job = (Task<(bool busy, List<Cand> cands)>)done;
                pending.Remove(job);
                var (b, cands) = job.Result;
                busy |= b; Consider(cands);
                if (bestScore <= 0 && best?.krc != null) return;          // only a word-timed match ends the search early; line-timed ones wait for Kugou
            }
        }
        var qs = Queries(title, artist);
        var plain = qs.Where(q => !q.hint).Take(3).ToList();
        await Race(qs.Select(q => FromLrclib(q, album, dur)).Concat(plain.Select(q => FromKugou(q, dur))), 10000);
        if (bestScore > 20 || best?.synced is null or "") await Race(qs.Take(3).Select(FromNetease), 7000);

        // With every result in, the names that turn out to be singers are no longer taken for song names: score again.
        void Rank()
        {
            var people = all.SelectMany(x => Regex.Split(x.c.artist ?? "", @"[,&、/;•·]| and | et ").Select(Flat).Where(n => n.Length > 2).Distinct())
                .GroupBy(n => n).Where(g => g.Count() >= 3).Select(g => g.Key).ToHashSet();
            all = all.Select(x => (x.c, s: Score(x.c, title, artist, album, dur, people))).ToList();
            best = null; bestScore = double.PositiveInfinity; refSynced = null; refScore = double.PositiveInfinity; refCut = null; refCutScore = double.PositiveInfinity;
            foreach (var (c, s) in all)
            {
                if (s < bestScore) { best = c; bestScore = s; }
                if (c.src != "lrclib" || string.IsNullOrEmpty(c.synced)) continue;
                if (s < refScore) { refSynced = c.synced; refScore = s; }
                if (s < 70 && (dur <= 0 || c.dur <= 0 || Math.Abs(c.dur - dur) <= 3) && s < refCutScore) { refCut = c; refCutScore = s; }
            }
        }
        Rank();

        // Word-timed lyrics are only used when they are sung at the same moments as the cut that is playing. Kugou sometimes
        // files another edit under the same name (a verse missing, a longer intro), which drifts out of step mid-song; the
        // crowd-synced lrclib copy of this exact length is the yardstick. A constant offset (a video's longer intro) is fixed.
        bool verified = false;
        if (refCut == null && all.Any(x => x.c.krc != null))
            try { var (_, cs) = await FromLrclib(qs[0], album, dur).WaitAsync(TimeSpan.FromSeconds(4)); Consider(cs); Rank(); } catch { }
        if (refCut != null)
        {
            var refLines = ParseLrc(refCut.synced);
            Cand pick = null; double shift = 0;
            foreach (var (c, _) in all.Where(x => x.c.krc != null && x.s < 70).OrderBy(x => x.s).ToList())
            {
                var (agree, sh) = Agreement(c.krc, refLines);
                Dbg($"check kugou '{c.track}' d={c.dur} agree={agree:0.00} shift={sh:0.00}");
                if (agree >= 0.72) { pick = c; shift = sh; break; }
            }
            if (pick != null)
            {
                if (Math.Abs(shift) > 0.2) Shift(pick.krc, -shift);
                best = pick; verified = true;
            }
            else if (best?.krc != null) best = refCut;               // no word-timed version fits: the line-timed one that does
        }

        // A Tamil song reads in Tamil. Where a Tamil-script copy of this song exists, it is shown instead of one spelled out
        // in English letters (English words inside Tamil lines are fine).
        if (best is { instrumental: false } && InEnglishLetters(best.synced != "" ? best.synced : best.plain))
        {
            var tamil = all.Where(x => x.s < 70 && x.c.synced != "" && InTamil(x.c.synced) && (dur <= 0 || x.c.dur <= 0 || Math.Abs(x.c.dur - dur) <= slack))
                .OrderBy(x => x.s).Select(x => x.c).FirstOrDefault();
            if (tamil != null) { best = tamil; bestScore = Math.Min(bestScore, 60); verified = false; }
        }

        var result = new LyricResult();
        if (best != null && bestScore < 70)
        {
            var synced = LinesOf(best.synced);
            bool close = verified || dur <= 0 || best.dur <= 0 || Math.Abs(best.dur - dur) <= slack;     // timings only fit the same cut
            if (best.instrumental) result.mode = "instrumental";
            else if (best.krc != null && close)
            {
                result.mode = "synced"; result.words = true; result.lines = best.krc;
                if (best.krc.Any(l => l.l.IndexOf('*') >= 0))
                {
                    var ref0 = refSynced;
                    if (ref0 == null) try { var (_, cs) = await FromLrclib(qs[0], album, dur).WaitAsync(TimeSpan.FromSeconds(4)); ref0 = cs.OrderBy(c => Score(c, title, artist, album, dur)).FirstOrDefault(c => !string.IsNullOrEmpty(c.synced))?.synced; } catch { }
                    if (ref0 != null) Unmask(best.krc, ParseLrc(ref0));
                }
            }
            else if (synced.Count > 0 && close) { result.mode = "synced"; result.lines = synced; }
            else if (best.plain != "" || synced.Count > 0)
            {
                var text = best.plain != "" ? best.plain : string.Join("\n", synced.Select(x => x.l));
                result.mode = "plain";
                result.lines = text.Split('\n').Select(l => Regex.Replace(l, @"^\[[^\]]*\]", "").Trim()).Where(KeepLine).Select(l => new LyricLine { l = TidyLine(l) }).ToList();
            }
            result.track = best.track; result.artist = best.artist; result.src = best.src;
            if (result.mode == "synced" && !result.words)
            {
                var timedCopies = all.Where(x => x.c.krc != null && x.s < 70).OrderBy(x => x.s).Select(x => x.c.krc).ToList();
                Borrow(result.lines, timedCopies);
                BorrowByPlace(result.lines, timedCopies);
                result.words = result.lines.Any(l => l.w != null);
            }
            if (result.mode == "synced") result.cdur = (verified || upload) && dur > 0 ? dur : best.dur;
        }
        if (result.mode == "none" && busy) return new LyricResult { retry = true };      // try again soon, don't remember the miss
        Cache[key] = (result, DateTime.UtcNow);
        if (result.mode != "none") { try { File.WriteAllText(FileFor(key), JsonSerializer.Serialize(result, Json)); } catch { } }
        return result;
    }
}
