using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using AbxDock.Host;
using Windows.ApplicationModel.Appointments;

namespace AbxDock.Notch;

/// <summary>One meeting or event, in local time.</summary>
public sealed record CalEvent(string title, DateTime start, DateTime end, bool allDay, string where, string url);

/// <summary>
/// Upcoming events from the calendars Windows already knows (accounts added in Windows settings), plus any
/// calendar subscription links the user pasted (Google's "secret address in iCal format", Outlook's ICS link).
/// Everything is read locally; links are fetched straight from the calendar provider.
/// </summary>
public static class Calendar
{
    static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(15) };
    static readonly Dictionary<string, (DateTime at, string body)> Cache = new();

    public static async Task<(List<CalEvent> events, string source)> Load(DateTime from, DateTime to)
    {
        var all = new List<CalEvent>();
        var sources = new List<string>();
        try
        {
            var w = await FromWindows(from, to);
            if (w.Count > 0) { all.AddRange(w); sources.Add("Windows"); }
        }
        catch { }
        foreach (var url in Store.D.notch.calendars.ToList())
        {
            try
            {
                var body = await Fetch(url);
                all.AddRange(Ics.Parse(body, from, to));
                sources.Add(Ics.Name(body) ?? "Calendar");
            }
            catch { }
        }
        var list = all.GroupBy(e => (e.title, e.start)).Select(g => g.First()).OrderBy(e => e.start).ToList();
        return (list, string.Join(", ", sources.Distinct()));
    }

    static async Task<List<CalEvent>> FromWindows(DateTime from, DateTime to)
    {
        var store = await AppointmentManager.RequestStoreAsync(AppointmentStoreAccessType.AllCalendarsReadOnly);
        var opt = new FindAppointmentsOptions { MaxCount = 200 };
        foreach (var p in new[] { AppointmentProperties.Subject, AppointmentProperties.StartTime, AppointmentProperties.Duration,
                                  AppointmentProperties.Location, AppointmentProperties.AllDay, AppointmentProperties.OnlineMeetingLink })
            opt.FetchProperties.Add(p);
        var found = await store.FindAppointmentsAsync(from, to - from, opt);
        return found.Select(a =>
        {
            var s = a.StartTime.LocalDateTime;
            var link = a.OnlineMeetingLink ?? "";
            return new CalEvent(a.Subject ?? "Event", s, s + a.Duration, a.AllDay, Where(a.Location, link), MeetingUrl(a.Location + " " + link));
        }).ToList();
    }

    static async Task<string> Fetch(string url)
    {
        if (url.StartsWith("webcal://", StringComparison.OrdinalIgnoreCase)) url = "https://" + url[9..];
        lock (Cache) if (Cache.TryGetValue(url, out var c) && DateTime.Now - c.at < TimeSpan.FromMinutes(10)) return c.body;
        var body = await Http.GetStringAsync(url);
        if (!body.Contains("BEGIN:VCALENDAR")) throw new FormatException("Not a calendar");
        lock (Cache) Cache[url] = (DateTime.Now, body);
        return body;
    }

    /// <summary>Checks a pasted link really is a calendar, returning its name.</summary>
    public static async Task<string> Probe(string url)
    {
        lock (Cache) Cache.Remove(url);
        var body = await Fetch(url);
        return Ics.Name(body) ?? "Calendar";
    }

    // "10:00 AM · Zoom": the meeting service if there is one, else the place.
    internal static string Where(string location, string extra = "")
    {
        var s = (location ?? "") + " " + (extra ?? "");
        if (s.Contains("meet.google.com", StringComparison.OrdinalIgnoreCase)) return "Meet";
        if (s.Contains("zoom.us", StringComparison.OrdinalIgnoreCase)) return "Zoom";
        if (s.Contains("teams.microsoft", StringComparison.OrdinalIgnoreCase) || s.Contains("teams.live", StringComparison.OrdinalIgnoreCase)) return "Teams";
        if (s.Contains("webex.com", StringComparison.OrdinalIgnoreCase)) return "Webex";
        var loc = (location ?? "").Trim();
        if (loc.StartsWith("http", StringComparison.OrdinalIgnoreCase)) return "";
        var cut = loc.IndexOf(',');
        return (cut > 0 ? loc[..cut] : loc).Trim();
    }

    static readonly Regex Join = new(@"https://(?:meet\.google\.com/[a-z\-]+|[\w.-]*zoom\.us/[jw]/\S+|teams\.(?:microsoft|live)\.com/\S+|[\w.-]*webex\.com/\S+)", RegexOptions.IgnoreCase);
    internal static string MeetingUrl(string text)
    {
        var m = Join.Match(text ?? "");
        return m.Success ? m.Value.TrimEnd('>', ')', '.', ',', '"', '\\') : "";
    }
}

/// <summary>A small, forgiving iCalendar reader: single and recurring events, exceptions, time zones.</summary>
static class Ics
{
    sealed class Prop { public string Name, Value; public Dictionary<string, string> P = new(StringComparer.OrdinalIgnoreCase); }

    public static string Name(string body)
    {
        var m = Regex.Match(body, @"^X-WR-CALNAME:(.+)$", RegexOptions.Multiline);
        return m.Success ? Unescape(m.Groups[1].Value.Trim()) : null;
    }

    public static List<CalEvent> Parse(string body, DateTime from, DateTime to)
    {
        var lines = Unfold(body);
        var events = new List<List<Prop>>();
        List<Prop> cur = null;
        int depth = 0;
        foreach (var raw in lines)
        {
            if (raw == "BEGIN:VEVENT") { cur = new(); depth = 0; continue; }
            if (raw == "END:VEVENT") { if (cur != null) events.Add(cur); cur = null; continue; }
            if (cur == null) continue;
            if (raw.StartsWith("BEGIN:")) { depth++; continue; }             // VALARM inside an event
            if (raw.StartsWith("END:")) { depth--; continue; }
            if (depth > 0) continue;
            var p = ParseLine(raw);
            if (p != null) cur.Add(p);
        }

        // Moved or edited single occurrences of a recurring event replace the original slot.
        var overrides = new HashSet<(string uid, DateTime at)>();
        foreach (var e in events)
        {
            var rid = e.FirstOrDefault(p => p.Name == "RECURRENCE-ID");
            var uid = e.FirstOrDefault(p => p.Name == "UID")?.Value ?? "";
            if (rid != null && Time(rid) is { } r) overrides.Add((uid, r.at));
        }

        var outp = new List<CalEvent>();
        foreach (var e in events)
        {
            string Get(string n) => e.FirstOrDefault(p => p.Name == n)?.Value;
            if (string.Equals(Get("STATUS"), "CANCELLED", StringComparison.OrdinalIgnoreCase)) continue;
            var ds = e.FirstOrDefault(p => p.Name == "DTSTART");
            if (ds == null || Time(ds) is not { } start) continue;
            DateTime end;
            var de = e.FirstOrDefault(p => p.Name == "DTEND");
            if (de != null && Time(de) is { } en) end = en.at;
            else if (Get("DURATION") is { } dur) end = start.at + Duration(dur);
            else end = start.allDay ? start.at.AddDays(1) : start.at;
            var length = end - start.at;

            var title = Unescape(Get("SUMMARY") ?? "Busy");
            var loc = Unescape(Get("LOCATION") ?? "");
            var conf = (Get("X-GOOGLE-CONFERENCE") ?? "") + " " + Unescape(Get("DESCRIPTION") ?? "");
            var where = Calendar.Where(loc, Get("X-GOOGLE-CONFERENCE") ?? "");
            if (where == "" && Calendar.MeetingUrl(conf) != "") where = Calendar.Where(Calendar.MeetingUrl(conf));
            var url = Calendar.MeetingUrl(loc + " " + conf);
            var uid = Get("UID") ?? "";
            bool isOverride = e.Any(p => p.Name == "RECURRENCE-ID");

            var rrule = Get("RRULE");
            var starts = rrule != null && !isOverride ? Expand(start, rrule, e.Where(p => p.Name == "EXDATE"), to) : new List<(DateTime local, DateTime wall)> { (start.at, start.wall) };
            foreach (var (s, wall) in starts)
            {
                if (rrule != null && !isOverride && overrides.Contains((uid, s))) continue;
                var en2 = s + length;
                if (en2 <= from || s >= to) continue;
                outp.Add(new CalEvent(title, s, en2, start.allDay, where, url));
            }
        }
        return outp;
    }

    // ---- recurrence ----
    static List<(DateTime local, DateTime wall)> Expand((DateTime at, DateTime wall, bool allDay, TimeZoneInfo tz) start, string rule, IEnumerable<Prop> exdates, DateTime to)
    {
        var r = rule.Split(';').Select(x => x.Split('=', 2)).Where(x => x.Length == 2).ToDictionary(x => x[0].ToUpperInvariant(), x => x[1], StringComparer.OrdinalIgnoreCase);
        string freq = r.GetValueOrDefault("FREQ", "DAILY").ToUpperInvariant();
        int interval = int.TryParse(r.GetValueOrDefault("INTERVAL"), out var iv) && iv > 0 ? iv : 1;
        int count = int.TryParse(r.GetValueOrDefault("COUNT"), out var c) ? c : int.MaxValue;
        DateTime until = DateTime.MaxValue;
        if (r.TryGetValue("UNTIL", out var u) && Time(new Prop { Name = "UNTIL", Value = u }) is { } ut) until = ut.at;
        var byDay = r.TryGetValue("BYDAY", out var bd) ? bd.Split(',').Select(ParseByDay).Where(x => x.day.HasValue).ToList() : new();
        var byMonthDay = r.TryGetValue("BYMONTHDAY", out var bmd) ? bmd.Split(',').Select(x => int.TryParse(x, out var n) ? n : 0).Where(n => n != 0).ToList() : new();

        var ex = new HashSet<DateTime>();
        foreach (var p in exdates)
            foreach (var v in p.Value.Split(','))
                if (Time(new Prop { Name = "EXDATE", Value = v, P = p.P }) is { } t) ex.Add(t.at);

        var outp = new List<(DateTime, DateTime)>();
        var w0 = start.wall;
        int made = 0;
        var horizon = to.AddDays(1);

        void Emit(DateTime wall)
        {
            if (wall < w0 || made >= count) return;
            var local = ToLocal(wall, start.tz, start.allDay);
            if (local > until) { made = int.MaxValue; return; }
            made++;
            if (!ex.Contains(local)) outp.Add((local, wall));
        }

        for (int step = 0; step < 3000 && made < count; step++)
        {
            DateTime period;
            switch (freq)
            {
                case "WEEKLY":
                    period = w0.Date.AddDays(-(((int)w0.DayOfWeek + 6) % 7)).AddDays(7 * interval * step);   // Monday of that week
                    if (period > horizon) return outp;
                    var days = byDay.Count > 0 ? byDay.Select(b => b.day.Value).Distinct().OrderBy(d => ((int)d + 6) % 7) : new[] { w0.DayOfWeek }.AsEnumerable();
                    foreach (var d in days) Emit(period.AddDays(((int)d + 6) % 7) + w0.TimeOfDay);
                    break;
                case "MONTHLY":
                    period = new DateTime(w0.Year, w0.Month, 1).AddMonths(interval * step);
                    if (period > horizon) return outp;
                    if (byDay.Count > 0)
                        foreach (var b in byDay) { if (NthWeekday(period, b.day.Value, b.n == 0 ? 1 : b.n) is { } dd) Emit(dd + w0.TimeOfDay); }
                    else
                        foreach (var md in byMonthDay.Count > 0 ? byMonthDay : new List<int> { w0.Day })
                        {
                            int dim = DateTime.DaysInMonth(period.Year, period.Month);
                            int day = md > 0 ? md : dim + md + 1;
                            if (day >= 1 && day <= dim) Emit(period.AddDays(day - 1) + w0.TimeOfDay);
                        }
                    break;
                case "YEARLY":
                    period = w0.AddYears(interval * step);
                    if (period > horizon) return outp;
                    Emit(period);
                    break;
                default: // DAILY (and anything finer, treated as daily)
                    period = w0.AddDays(interval * step);
                    if (period > horizon) return outp;
                    if (byDay.Count == 0 || byDay.Any(b => b.day == period.DayOfWeek)) Emit(period);
                    break;
            }
            if (made == int.MaxValue) break;
        }
        return outp;
    }

    static (int n, DayOfWeek? day) ParseByDay(string s)
    {
        s = s.Trim().ToUpperInvariant();
        if (s.Length < 2) return (0, null);
        var code = s[^2..];
        int.TryParse(s[..^2], out var n);
        DayOfWeek? d = code switch { "MO" => DayOfWeek.Monday, "TU" => DayOfWeek.Tuesday, "WE" => DayOfWeek.Wednesday, "TH" => DayOfWeek.Thursday, "FR" => DayOfWeek.Friday, "SA" => DayOfWeek.Saturday, "SU" => DayOfWeek.Sunday, _ => null };
        return (n, d);
    }

    static DateTime? NthWeekday(DateTime monthStart, DayOfWeek d, int n)
    {
        if (n > 0)
        {
            var first = monthStart.AddDays(((int)d - (int)monthStart.DayOfWeek + 7) % 7);
            var x = first.AddDays(7 * (n - 1));
            return x.Month == monthStart.Month ? x : null;
        }
        var last = monthStart.AddMonths(1).AddDays(-1);
        var l = last.AddDays(-(((int)last.DayOfWeek - (int)d + 7) % 7));
        var y = l.AddDays(7 * (n + 1));
        return y.Month == monthStart.Month ? y : null;
    }

    // ---- values ----
    /// <summary>(local time, wall time in the event's zone, all-day?, zone)</summary>
    static (DateTime at, DateTime wall, bool allDay, TimeZoneInfo tz)? Time(Prop p)
    {
        var v = p.Value.Trim();
        if (v.Length == 8 && DateTime.TryParseExact(v, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d))
            return (d, d, true, null);
        bool utc = v.EndsWith('Z');
        if (!DateTime.TryParseExact(v.TrimEnd('Z'), "yyyyMMdd'T'HHmmss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var t)) return null;
        TimeZoneInfo tz = utc ? TimeZoneInfo.Utc : p.P.TryGetValue("TZID", out var id) ? Zone(id) : null;
        return (ToLocal(t, tz, false), t, false, tz);
    }

    static DateTime ToLocal(DateTime wall, TimeZoneInfo tz, bool allDay)
    {
        if (allDay || tz == null) return wall;
        try { return TimeZoneInfo.ConvertTime(DateTime.SpecifyKind(wall, DateTimeKind.Unspecified), tz, TimeZoneInfo.Local); }
        catch { return wall; }
    }

    static TimeZoneInfo Zone(string id)
    {
        id = id.Trim('"');
        try { return TimeZoneInfo.FindSystemTimeZoneById(id); } catch { }
        try { if (TimeZoneInfo.TryConvertIanaIdToWindowsId(id, out var w)) return TimeZoneInfo.FindSystemTimeZoneById(w); } catch { }
        return null;
    }

    static TimeSpan Duration(string s)
    {
        var m = Regex.Match(s, @"P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?");
        int G(int i) => m.Groups[i].Success ? int.Parse(m.Groups[i].Value) : 0;
        return m.Success ? new TimeSpan(G(1) * 7 + G(2), G(3), G(4), G(5)) : TimeSpan.Zero;
    }

    static List<string> Unfold(string body)
    {
        var outp = new List<string>();
        var sb = new StringBuilder();
        foreach (var line in body.Replace("\r\n", "\n").Split('\n'))
        {
            if (line.Length > 0 && (line[0] == ' ' || line[0] == '\t')) { sb.Append(line, 1, line.Length - 1); continue; }
            if (sb.Length > 0) outp.Add(sb.ToString());
            sb.Clear().Append(line);
        }
        if (sb.Length > 0) outp.Add(sb.ToString());
        return outp;
    }

    static Prop ParseLine(string line)
    {
        int colon = -1; bool q = false;
        for (int i = 0; i < line.Length; i++) { if (line[i] == '"') q = !q; else if (line[i] == ':' && !q) { colon = i; break; } }
        if (colon < 0) return null;
        var head = line[..colon].Split(';');
        var p = new Prop { Name = head[0].ToUpperInvariant(), Value = line[(colon + 1)..] };
        foreach (var kv in head.Skip(1)) { var x = kv.Split('=', 2); if (x.Length == 2) p.P[x[0]] = x[1]; }
        return p;
    }

    static string Unescape(string s) => s.Replace("\\n", " ").Replace("\\N", " ").Replace("\\,", ",").Replace("\\;", ";").Replace("\\\\", "\\").Trim();
}
