using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>A reminder that is going off (or was missed). kind: due | missed | still.</summary>
public sealed record AlarmInfo(string id, string text, long due, string kind);

/// <summary>A heads-up before the alarm. kind: soon (banner only) | near (banner and one mild tone). left = ms until due.</summary>
public sealed record HeadsUp(string id, string text, long due, string kind, long left);

/// <summary>
/// To-do reminders that actually ring. The PC (not a page) watches the clock: a few minutes before, at the time itself,
/// and, if the PC was off, asleep or locked, as soon as it is back ("Missed"). At the time it is an alarm: a chime that
/// repeats, a banner on the island that stays until you answer it, an alert on the phone (the dock and the phone's own
/// notification, with Done and Snooze). Done or Snooze anywhere stops it everywhere. Repeating to-dos come back by themselves.
/// Everything that must survive a restart is kept with the to-do (what already rang, and any snooze).
/// </summary>
public static class Reminders
{
    const int DueBit = 4;                                     // stage bits start higher (32, 64, …) so earlier saved states stay valid
    static readonly object Gate = new();
    static readonly Dictionary<string, (AlarmInfo info, DateTime started, DateTime lastRing, int rings)> Active = new();
    public static event Action<AlarmInfo> Raised;
    public static event Action<string> Cleared;
    public static event Action<HeadsUp> Heads;
    public static event Action Changed;                       // the list itself changed (done, snoozed, repeated)
    public static void RaiseChanged() => Changed?.Invoke();

    public static List<AlarmInfo> Current { get { lock (Gate) return Active.Values.Select(v => v.info).ToList(); } }

    public static void Start() => Task.Run(async () =>
    {
        while (true)
        {
            try { Tick(); } catch { }
            await Task.Delay(1000);
        }
    });

    static long Now => DateTimeOffset.Now.ToUnixTimeMilliseconds();

    static void Tick()
    {
        var now = Now;
        foreach (var t in Store.D.todos.ToList())
        {
            if (t.done || t.due <= 0) continue;
            bool snoozed = t.snooze > 0;
            long at = snoozed ? t.snooze : t.due;
            lock (Gate) if (Active.ContainsKey(t.id)) continue;
            if (!snoozed) Prelude(t, now);
            if (now < at) continue;
            if (!snoozed && (t.fired & DueBit) != 0) continue;
            var late = now - at;
            if (late > 36L * 3600_000) { Mark(t.id, silent: true); continue; }            // a day and a half old: not worth ringing for
            Fire(t, late > 120_000 ? "missed" : snoozed ? "still" : "due");
        }
        Ring(now);
    }

    /// <summary>
    /// How the time before a reminder is used: the span from setting it to its time is cut so that 50%, 30%, 20% and 10% of it are left, so a
    /// to-do 10 minutes away gets a heads-up with 5, 3 and 2 minutes left, a single mild tone at 1 minute, and then the
    /// alarm. Longer spans are counted from 12 hours before; very short ones get only the mild tone. Nothing is spread
    /// thinner than a minute apart. Returns how long before the time each one comes, in ms; the last is the mild tone.
    /// </summary>
    public static List<long> Stages(long spanMs)
    {
        const long M = 60_000;
        spanMs = Math.Min(spanMs, 12L * 60 * M);
        if (spanMs < 45_000) return new();
        if (spanMs < 4 * M) return new() { Math.Max(15_000, (spanMs / 2) / 5000 * 5000) };
        var res = new List<long>();
        foreach (var f in new[] { .5, .3, .2, .1 })
        {
            double mins = spanMs * f / M;
            double step = mins >= 90 ? 15 : mins >= 20 ? 5 : 1;
            long left = (long)(Math.Max(1, Math.Round(mins / step, MidpointRounding.AwayFromZero) * step) * M);
            if (res.Count == 0 || res[^1] - left >= M) res.Add(left);
        }
        return res;
    }

    static void Prelude(Todo t, long now)
    {
        var armed = t.armed > 0 ? t.armed : t.at > 0 && t.at < t.due ? t.at : t.due - 15 * 60_000;
        var stages = Stages(t.due - armed);
        int mask = 0, pick = -1;
        for (int i = 0; i < stages.Count; i++)
        {
            int bit = 32 << i;
            if ((t.fired & bit) != 0 || now < t.due - stages[i]) continue;
            mask |= bit;
            if (now - (t.due - stages[i]) < 90_000) pick = i;                  // one that passed while the PC was off isn't replayed
        }
        if (mask == 0) return;
        Store.Update(d => { var x = d.todos.FirstOrDefault(y => y.id == t.id); if (x != null) x.fired |= mask; });
        if (pick < 0 || now >= t.due) return;
        var h = new HeadsUp(t.id, t.text, t.due, pick == stages.Count - 1 ? "near" : "soon", t.due - now);
        Heads?.Invoke(h);
        Server.Diag($"reminder heads-up {h.kind}, {h.left / 1000}s left: {h.text}");
        if (h.kind == "near" && Game.Name == "") Chime.Soft();
        var msg = new { t = "soon", id = h.id, text = h.text, due = h.due, kind = h.kind, left = h.left };
        Server.ToPhones(msg);
        PhoneHub.Broadcast(new { a = "soon", id = h.id, text = h.text, due = h.due, kind = h.kind });
    }

    static void Mark(string id, bool silent)
    {
        Store.Update(d => { var x = d.todos.FirstOrDefault(y => y.id == id); if (x == null) return; x.fired |= DueBit; x.snooze = 0; if (silent && x.repeat != "") Advance(x); });
    }

    static void Fire(Todo t, string kind)
    {
        var info = new AlarmInfo(t.id, t.text, t.due, kind);
        lock (Gate) Active[t.id] = (info, DateTime.UtcNow, DateTime.MinValue, 0);
        Mark(t.id, silent: false);
        Raised?.Invoke(info);
        var msg = new { t = "alarm", id = info.id, text = info.text, due = info.due, kind };
        Server.ToPhones(msg);
        PhoneHub.Broadcast(new { a = "alarm", id = info.id, text = info.text, due = info.due, kind });
    }

    // The chime repeats every 7 s for 90 s, then the alarm stays on screen quietly. During a game it rings once.
    static void Ring(long now)
    {
        lock (Gate)
        {
            foreach (var (id, v) in Active.ToList())
            {
                var age = DateTime.UtcNow - v.started;
                bool again = DateTime.UtcNow - v.lastRing > TimeSpan.FromSeconds(7) && age < TimeSpan.FromSeconds(90) && Game.Name == "";
                if (v.rings == 0 || again) { Chime.Play(); Active[id] = (v.info, v.started, DateTime.UtcNow, v.rings + 1); }
                if (Store.D.pc.callOnAlarm && age > TimeSpan.FromSeconds(45) && Called.Add(id))
                { _ = Ai.Warm(); PhoneHub.Broadcast(new { a = "call-me", text = "Reminder: " + v.info.text, id }); }
            }
        }
    }

    // ---- what the user does about it (from the island, the phone dock, or the phone's notification) ----
    public static void Done(string id)
    {
        Store.Update(d =>
        {
            var x = d.todos.FirstOrDefault(y => y.id == id);
            if (x == null) return;
            if (x.repeat != "") Advance(x); else d.todos.Remove(x);
        });
        Clear(id);
    }

    public static void Snooze(string id, int minutes)
    {
        minutes = Math.Clamp(minutes, 1, 24 * 60);
        Store.Update(d => { var x = d.todos.FirstOrDefault(y => y.id == id); if (x != null) { x.snooze = Now + minutes * 60_000L; x.fired |= DueBit; } });
        Clear(id);
    }

    public static void Delete(string id)
    {
        Store.Update(d => d.todos.RemoveAll(y => y.id == id));
        Clear(id);
    }

    /// <summary>A repeating to-do rolls forward to its next day and is armed again.</summary>
    static void Advance(Todo x)
    {
        var d = DateTimeOffset.FromUnixTimeMilliseconds(x.due).LocalDateTime;
        do { d = d.AddDays(1); if (x.repeat == "weekdays") while (d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) d = d.AddDays(1); }
        while (d < DateTime.Now);
        x.due = new DateTimeOffset(d).ToUnixTimeMilliseconds(); x.fired = 0; x.snooze = 0; x.armed = x.due - 30 * 60_000;
    }

    static readonly HashSet<string> Called = new();

    static void Clear(string id)
    {
        Called.Remove(id);
        bool was;
        lock (Gate) was = Active.Remove(id);
        if (was)
        {
            Cleared?.Invoke(id);
            Server.ToPhones(new { t = "alarm-off", id });
            PhoneHub.Broadcast(new { a = "alarm-off", id });
        }
        Store.RaiseTodos();
        Changed?.Invoke();
    }

    public static object List() => Store.D.todos.OrderBy(t => t.due == 0 ? long.MaxValue : t.due).ThenBy(t => t.at)
        .Select(t => new { t.id, t.text, t.due, t.repeat, snoozed = t.snooze > Now, ringing = Current.Any(a => a.id == t.id) }).ToList();

    public static string Add(string text, long due, string repeat)
    {
        text = (text ?? "").Trim();
        if (text == "") return "";
        var id = Guid.NewGuid().ToString("N")[..8];
        repeat = repeat is "daily" or "weekdays" ? repeat : "";
        Store.Update(d => d.todos.Add(new Todo { id = id, text = text.Length > 200 ? text[..200] : text, at = Now, due = due, repeat = repeat, armed = due > 0 ? Now : 0 }));
        Store.RaiseTodos(); Changed?.Invoke();
        return id;
    }
}

/// <summary>The alarm sound: a soft three-note chime made in memory (no sound file to ship), played without blocking.</summary>
static class Chime
{
    static byte[] wav, soft;
    static System.Media.SoundPlayer player;

    public static void Play()
    {
        try
        {
            wav ??= Make();
            player?.Dispose();
            player = new System.Media.SoundPlayer(new MemoryStream(wav));
            player.Play();
        }
        catch { }
    }

    /// <summary>The mild tone before the alarm: one quiet, rounded note.</summary>
    public static void Soft()
    {
        try
        {
            soft ??= Make(new[] { 880.0 }, new[] { 0.0 }, 1.1, 0.16, 3.4);
            player?.Dispose();
            player = new System.Media.SoundPlayer(new MemoryStream(soft));
            player.Play();
        }
        catch { }
    }

    static byte[] Make() => Make(new[] { 659.25, 783.99, 1046.50, 783.99, 1046.50 }, new[] { 0.00, 0.20, 0.40, 0.95, 1.15 }, 2.1, 0.34, 5.2);

    static byte[] Make(double[] notes, double[] starts, double seconds, double gain, double decay)
    {
        const int rate = 44100;
        int n = (int)(rate * seconds);
        var mix = new double[n];
        for (int k = 0; k < notes.Length; k++)
        {
            int s0 = (int)(starts[k] * rate), len = (int)(0.7 * rate);
            for (int i = 0; i < len && s0 + i < n; i++)
            {
                double t = (double)i / rate, env = Math.Min(1, t / 0.008) * Math.Exp(-t * decay);
                mix[s0 + i] += env * (Math.Sin(2 * Math.PI * notes[k] * t) + 0.28 * Math.Sin(2 * Math.PI * notes[k] * 2 * t) + 0.08 * Math.Sin(2 * Math.PI * notes[k] * 3 * t));
            }
        }
        var ms = new MemoryStream();
        var w = new BinaryWriter(ms);
        w.Write("RIFF"u8); w.Write(36 + n * 2); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
        w.Write("data"u8); w.Write(n * 2);
        foreach (var v in mix) w.Write((short)(Math.Clamp(v * gain, -1, 1) * 32767));
        return ms.ToArray();
    }
}
