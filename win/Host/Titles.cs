using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace AbxDock.Host;

/// <summary>
/// Reads upload headlines ("LEO - Naa Ready Song Video | Thalapathy Vijay | Anirudh", channel "Sony Music South").
/// The song's name can sit in any of the first few parts, so this keeps them all and drops only the upload clutter.
/// </summary>
public static class Titles
{
    const RegexOptions I = RegexOptions.IgnoreCase;
    // words that only ever describe an upload...
    static readonly Regex Strong = new(@"^(official|lyric|lyrics|lyrical|video|videos|audio|visuali[sz]er|remaster|remastered|hd|uhd|4k|8k|60fps|1080p|mv|full|promo|teaser|trailer)$", I);
    // ...and words that do so only beside one of those ("Naa Ready Song Video", but not "Love Song")
    static readonly Regex Weak = new(@"^(song|songs|single|first|extended|version|music|movie|film|tamil|telugu|hindi|malayalam|kannada|with|new|latest|and)$", I);
    static readonly Regex Bracketed = new(@"[(\[【][^)\]】]*\b(official|lyric|lyrics|lyrical|video|audio|visuali[sz]er|remaster|remastered|hd|4k|8k|m/?v|full song|extended)\b[^)\]】]*[)\]】]", I);
    static readonly Regex Split = new(@"\s*(?:\|{1,2}|‖)\s*|\s+[-–—]\s*|\s*[-–—]\s+|:\s+|\s+//\s+|\s+(?:ft|feat)\.?\s+", I);
    // channels that publish other people's songs: the channel name is not the singer
    static readonly Regex Label = new(@"music|records?\b|\btv\b|films?\b|pictures?|lyric|series|saregama|studios?|entertainment|\bhits?\b|movies?|cinema|vevo|clouds|official|media|channel|south|productions?|vibes|beats|\bhub\b", I);

    public static bool IsLabel(string channel) => Label.IsMatch(channel ?? "");

    /// <summary>Upload words off both ends of one part; empty when the part was nothing else.</summary>
    public static string StripJunk(string part)
    {
        var words = (part ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries).ToList();
        static string Core(string w) => w.Trim('(', ')', '[', ']', '.', ',', '!', '"', '\'', '“', '”', '♪');
        static bool Junk(string w) => Core(w) is var c && (c == "" || c == "/" || Strong.IsMatch(c) || Weak.IsMatch(c) || c.Split('/').All(x => Strong.IsMatch(x)));
        static bool Sure(string w) => Core(w).Split('/').Any(x => Strong.IsMatch(x));
        int end = words.Count;
        while (end > 0 && Junk(words[end - 1])) end--;
        if (words.Skip(end).Any(Sure)) words.RemoveRange(end, words.Count - end);
        int start = 0;
        while (start < words.Count && Junk(words[start])) start++;
        if (words.Take(start).Any(Sure)) words.RemoveRange(0, start);
        return string.Join(' ', words).Trim(' ', '-', '–', '—', ',', '"', '\'', '“', '”', '♪');
    }

    static string Plain(string t)
    {
        var s = WebUtility.HtmlDecode(t ?? "").Normalize(NormalizationForm.FormKC);    // "𝐍𝐚𝐚 𝐑𝐞𝐚𝐝𝐲" reads as letters
        return Regex.Replace(s.Replace('_', ' '), @"[#@“”""]+(?=\w)|(?<=\w)[“”]+", "");
    }

    /// <summary>The parts of a headline that could name the song, the movie or the singers, in order.</summary>
    public static List<string> Parts(string title)
    {
        // what sits in brackets is a note about the song (From "O.M: Operation Mole"), not another part of the headline
        var s = Regex.Replace(Bracketed.Replace(Plain(title), " "), @"[(\[【][^)\]】]*[)\]】]", " ");
        return Split.Split(s).Select(StripJunk).Select(x => Regex.Replace(x, @"\s{2,}", " ").Trim()).Where(x => x.Length > 1).Distinct(StringComparer.OrdinalIgnoreCase).Take(6).ToList();
    }

    /// <summary>A headline rather than a clean song name, as Spotify and the like give one.</summary>
    public static bool IsUpload(string title, string channel)
    {
        var s = Plain(title);
        return IsLabel(channel) || Bracketed.IsMatch(s) || Regex.IsMatch(s, @"\||‖|\b(lyric|lyrics|lyrical|video song|song video|official|music video|full song|full video)\b", I);
    }
}
