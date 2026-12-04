using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using AbxDock.Host;

namespace AbxDock.Notch;

/// <summary>
/// "Take me there": a click on a banner goes to where it came from. Web apps (WhatsApp Web, Gmail …) go to their open
/// browser tab, or open one; desktop apps come to the front, or start; and what only exists on the phone is opened there.
/// </summary>
public static class Jump
{
    /// <summary>Where a banner came from. PhoneId is set for phone notifications.</summary>
    public sealed record Source(string app, string site, string pkg, string aumid, string phoneId);

    // site → (a word its tab title carries, the address to open)
    static readonly Dictionary<string, (string word, string url)> Sites = new(StringComparer.OrdinalIgnoreCase)
    {
        ["web.whatsapp.com"] = ("WhatsApp", "https://web.whatsapp.com"),
        ["mail.google.com"] = ("Gmail", "https://mail.google.com"),
        ["web.telegram.org"] = ("Telegram", "https://web.telegram.org"),
        ["instagram.com"] = ("Instagram", "https://www.instagram.com/direct/inbox/"),
        ["calendar.google.com"] = ("Google Calendar", "https://calendar.google.com"),
        ["meet.google.com"] = ("Meet", "https://meet.google.com"),
        ["youtube.com"] = ("YouTube", "https://www.youtube.com"),
        ["linkedin.com"] = ("LinkedIn", "https://www.linkedin.com"),
        ["outlook.office.com"] = ("Outlook", "https://outlook.office.com/mail/"),
        ["outlook.live.com"] = ("Outlook", "https://outlook.live.com/mail/"),
        ["teams.microsoft.com"] = ("Teams", "https://teams.microsoft.com"),
        ["app.slack.com"] = ("Slack", "https://app.slack.com"),
        ["discord.com"] = ("Discord", "https://discord.com/app"),
    };

    // phone apps whose messages are read on this PC in a browser
    static readonly Dictionary<string, string> Packages = new(StringComparer.OrdinalIgnoreCase)
    {
        ["com.whatsapp"] = "web.whatsapp.com", ["com.whatsapp.w4b"] = "web.whatsapp.com",
        ["com.google.android.gm"] = "mail.google.com", ["org.telegram.messenger"] = "web.telegram.org",
        ["com.instagram.android"] = "instagram.com", ["com.linkedin.android"] = "linkedin.com",
        ["com.google.android.calendar"] = "calendar.google.com",
    };

    static readonly Regex BrowserName = new(@"\b(chrome|edge|brave|firefox|opera|vivaldi|comet|arc|thorium)\b", RegexOption);
    const RegexOptions RegexOption = RegexOptions.IgnoreCase | RegexOptions.Compiled;
    // only a part that is nothing but an address (the browser's own attribution line), not a message that mentions one
    static readonly Regex Domain = new(@"(?:^|·)\s*(?:https?://)?((?:[a-z0-9-]+\.)+(?:com|org|net|io|app|in|co))/?\s*(?=$|·)", RegexOption);

    public static bool IsBrowser(string app) => BrowserName.IsMatch(app ?? "");
    public static bool IsWhatsApp(string site, string pkg) => site == "web.whatsapp.com" || (pkg ?? "").StartsWith("com.whatsapp", StringComparison.OrdinalIgnoreCase);
    public static string NameOf(string site) => Sites.TryGetValue(site ?? "", out var s) ? s.word : "";

    /// <summary>A web page's notification names its site in the text; this takes it out of the text and returns it.</summary>
    public static string SiteIn(string app, ref string body)
    {
        if (!IsBrowser(app)) return "";
        var m = Domain.Match(body ?? "");
        if (!m.Success) return "";
        var site = m.Groups[1].Value.ToLowerInvariant();
        if (site.StartsWith("www.")) site = site[4..];
        body = body.Remove(m.Index, m.Length).Trim(' ', '·', '|', '•');
        return site;
    }

    public static async Task<string> To(Source s)
    {
        var site = s.site != "" ? s.site : Packages.GetValueOrDefault(s.pkg ?? "", "");
        if (site != "")
        {
            var (word, url) = Sites.TryGetValue(site, out var known) ? known : (site.Split('.')[0], "https://" + site);
            if (await Tab(word)) return "tab";
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            return "opened " + site;
        }
        if (IsBrowser(s.app)) return Window(s.app) ? "window" : "nothing";
        if (Window(s.app)) return "window";
        var app = Apps.All.FirstOrDefault(a => s.aumid != "" && a.appid.Equals(s.aumid, StringComparison.OrdinalIgnoreCase))
               ?? Apps.All.FirstOrDefault(a => a.name.Equals(s.app, StringComparison.OrdinalIgnoreCase));
        if (app != null) { Apps.Launch(app); return "launched " + app.name; }
        if (s.phoneId != "") { PhoneHub.Open(s.phoneId); return "opened on the phone"; }
        return "nothing";
    }

    // the browser tab whose title carries the word, in whichever browser window has it
    static async Task<bool> Tab(string word)
    {
        bool Has(string t) => t != null && t.Contains(word, StringComparison.OrdinalIgnoreCase);
        var browsers = Wins.List().Where(w => w.browser).ToList();
        foreach (var w in browsers.Where(w => Has(w.title))) { Wins.Act(w.h, "focus"); return true; }       // already the front tab
        foreach (var w in browsers)
        {
            var tabs = await Wins.Tabs(w.h);
            var t = tabs.FirstOrDefault(x => Has(x.title));
            if (t != null) return await Wins.TabAct(w.h, t.i, "select");
        }
        return false;
    }

    static bool Window(string app)
    {
        if (string.IsNullOrWhiteSpace(app)) return false;
        var key = app.Replace(" ", "");
        var w = Wins.List().FirstOrDefault(x => x.exe.Equals(key, StringComparison.OrdinalIgnoreCase)
            || x.title.EndsWith(app, StringComparison.OrdinalIgnoreCase) || x.title.Equals(app, StringComparison.OrdinalIgnoreCase)
            || (x.app != null && Apps.Find(x.app)?.name.Equals(app, StringComparison.OrdinalIgnoreCase) == true));
        return w != null && Wins.Act(w.h, "focus");
    }
}
