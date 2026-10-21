using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>A saved routine: a set of apps (and websites) opened together, by tap or at a time of day.</summary>
public sealed class Routine
{
    public string id { get; set; } = "";
    public string name { get; set; } = "";
    public List<string> apps { get; set; } = new();     // app ids
    public List<string> urls { get; set; } = new();
    public string at { get; set; }                      // "21:00" for a daily automatic run, or null
    public string lastRun { get; set; }                 // date it last ran automatically
}

/// <summary>
/// Self-writing automations. Every app the user opens — from the phone or on the PC itself — is logged locally; when
/// the same few apps keep being opened together at about the same time on several days, that pattern is offered as
/// a routine to approve with one tap. The local AI can also write routines from plain words ("get my laptop ready
/// for a hackathon"). Nothing leaves the PC.
/// </summary>
public static class Routines
{
    static readonly string Log = Path.Combine(Paths.Data, "launches.jsonl");
    static HashSet<string> wasRunning;

    /// <summary>Starts watching for apps being opened on the PC (every 5 s, one cheap window scan) and for timed routines.</summary>
    public static void Start()
    {
        _ = Task.Run(async () =>
        {
            while (true)
            {
                await Task.Delay(5000);
                try
                {
                    var now = Wins.RunningApps().ToHashSet();
                    if (wasRunning != null)
                        foreach (var id in now.Except(wasRunning))
                            if (Apps.Find(id) is { } a && a.cat is "apps" or "games") Usage.Record(a);
                    wasRunning = now;
                    await Timed();
                }
                catch { }
            }
        });
    }

    // ---------------------------------------------------------------- learning
    record Launch(long at, string id);

    static List<Launch> Read(int days)
    {
        var since = DateTimeOffset.Now.AddDays(-days).ToUnixTimeSeconds();
        var outp = new List<Launch>();
        try
        {
            foreach (var line in File.ReadLines(Log))
            {
                try
                {
                    var j = JsonDocument.Parse(line).RootElement;
                    var at = j.GetProperty("at").GetInt64();
                    if (at >= since) outp.Add(new Launch(at, j.GetProperty("id").GetString()));
                }
                catch { }
            }
        }
        catch { }
        return outp;
    }

    /// <summary>Patterns worth offering: 2–5 apps opened within a few minutes of each other on at least 3 different days.</summary>
    public static List<object> Suggestions()
    {
        var launches = Read(30);
        var sessions = new List<(DateTime day, int minute, HashSet<string> apps)>();
        foreach (var day in launches.GroupBy(l => DateTimeOffset.FromUnixTimeSeconds(l.at).LocalDateTime.Date))
        {
            var list = day.OrderBy(l => l.at).ToList();
            var cur = new List<Launch>();
            foreach (var l in list)
            {
                if (cur.Count > 0 && l.at - cur[^1].at > 12 * 60) { Add(day.Key, cur); cur = new(); }
                cur.Add(l);
            }
            Add(day.Key, cur);
        }
        void Add(DateTime day, List<Launch> s)
        {
            var set = s.Select(x => x.id).Distinct().ToHashSet();
            if (set.Count >= 2) sessions.Add((day, (int)DateTimeOffset.FromUnixTimeSeconds(s[0].at).LocalDateTime.TimeOfDay.TotalMinutes, set));
        }

        // every 2..4-app combination that occurs in a session, counted by distinct days
        var seen = new Dictionary<string, (HashSet<DateTime> days, List<int> minutes, string[] apps)>();
        foreach (var (day, minute, apps) in sessions)
        {
            var arr = apps.OrderBy(x => x).Take(8).ToArray();
            foreach (var combo in Combos(arr, 2, Math.Min(4, arr.Length)))
            {
                var key = string.Join("+", combo);
                if (!seen.TryGetValue(key, out var e)) seen[key] = e = (new HashSet<DateTime>(), new List<int>(), combo);
                e.days.Add(day); e.minutes.Add(minute);
            }
        }
        var saved = Store.D.routines.Select(r => string.Join("+", r.apps.OrderBy(x => x))).ToHashSet();
        var good = seen.Values.Where(e => e.days.Count >= 3 && !saved.Contains(string.Join("+", e.apps))).ToList();
        // keep the biggest patterns (a 3-app habit hides its 2-app parts if they're about as frequent)
        good = good.Where(e => !good.Any(o => o.apps.Length > e.apps.Length && e.apps.All(o.apps.Contains) && o.days.Count >= e.days.Count - 1)).ToList();
        return good.OrderByDescending(e => e.days.Count).ThenByDescending(e => e.apps.Length).Take(3).Select(e =>
        {
            var mins = e.minutes.OrderBy(x => x).ToList();
            var median = mins[mins.Count / 2];
            var names = e.apps.Select(id => Apps.Find(id)?.name).Where(n => n != null).ToArray();
            var at = $"{median / 60:00}:{median % 60 / 15 * 15:00}";
            return (object)new { apps = e.apps, names, at, days = e.days.Count, name = $"{Part(median)} · {names.FirstOrDefault()}" };
        }).ToList();
    }

    static string Part(int minute) => minute < 5 * 60 ? "Late night" : minute < 12 * 60 ? "Morning" : minute < 17 * 60 ? "Afternoon" : minute < 21 * 60 ? "Evening" : "Night";

    static IEnumerable<string[]> Combos(string[] a, int min, int max)
    {
        for (int k = min; k <= max; k++)
            foreach (var c in Choose(a, k, 0)) yield return c;
    }
    static IEnumerable<string[]> Choose(string[] a, int k, int start)
    {
        if (k == 0) { yield return Array.Empty<string>(); yield break; }
        for (int i = start; i <= a.Length - k; i++)
            foreach (var rest in Choose(a, k - 1, i + 1)) yield return new[] { a[i] }.Concat(rest).ToArray();
    }

    // ---------------------------------------------------------------- saved routines
    public static Routine Save(string name, IEnumerable<string> apps, IEnumerable<string> urls, string at)
    {
        var r = new Routine
        {
            id = Guid.NewGuid().ToString("N")[..10],
            name = string.IsNullOrWhiteSpace(name) ? "Routine" : name.Trim()[..Math.Min(40, name.Trim().Length)],
            apps = apps.Where(id => Apps.Find(id) != null).Distinct().Take(8).ToList(),
            urls = urls.Where(u => Uri.TryCreate(u, UriKind.Absolute, out var x) && x.Scheme is "http" or "https").Distinct().Take(6).ToList(),
            at = at is { Length: 5 } && TimeSpan.TryParse(at, out _) ? at : null,
        };
        Store.Update(d => d.routines.Add(r));
        return r;
    }

    public static void Delete(string id) => Store.Update(d => d.routines.RemoveAll(r => r.id == id));

    /// <summary>Opens the routine's apps one after another (skipping any already open) and its websites.</summary>
    public static async Task<string> Run(string id)
    {
        var r = Store.D.routines.FirstOrDefault(x => x.id == id);
        if (r == null) return null;
        var running = Wins.RunningApps().ToHashSet();
        foreach (var appId in r.apps)
        {
            if (running.Contains(appId) || Apps.Find(appId) is not { } a) continue;
            Apps.Launch(a);
            await Task.Delay(700);
        }
        foreach (var u in r.urls) { try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(u) { UseShellExecute = true }); } catch { } await Task.Delay(300); }
        Activity.Raise("launch", $"{r.name} is ready");
        return r.name;
    }

    static async Task Timed()
    {
        var now = DateTime.Now;
        var hm = now.ToString("HH:mm");
        foreach (var r in Store.D.routines.Where(r => r.at == hm && r.lastRun != now.ToString("yyyy-MM-dd")).ToList())
        {
            Store.Update(_ => r.lastRun = now.ToString("yyyy-MM-dd"));
            await Run(r.id);
        }
    }

    /// <summary>App names (as a person or the AI says them) → installed app ids.</summary>
    public static List<string> Resolve(IEnumerable<string> names) => names.Select(n =>
        Apps.All.Where(a => a.cat is "apps" or "games").OrderBy(a => a.name.Length).FirstOrDefault(a => a.name.Equals(n, StringComparison.OrdinalIgnoreCase))
        ?? Apps.All.Where(a => a.cat is "apps" or "games").OrderBy(a => a.name.Length).FirstOrDefault(a => a.name.Contains(n, StringComparison.OrdinalIgnoreCase)))
        .Where(a => a != null).Select(a => a.id).Distinct().ToList();
}
