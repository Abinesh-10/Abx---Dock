using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>A notification from a paired phone.</summary>
public sealed record PhoneNotif(string key, string app, string title, string text, long at, bool reply, string icon, bool call = false, bool canAnswer = false, bool canDecline = false);

/// <summary>
/// Phone notifications, both ways. The phone posts what appears in its shade; the PC queues what the user does with
/// them (reply, dismiss) and hands it back on the phone's long-held poll — so actions reach the phone instantly,
/// with no open port on the phone and nothing running on it except Android's own notification listener.
/// </summary>
public static class PhoneHub
{
    sealed class Phone
    {
        public readonly ConcurrentQueue<object> Actions = new();
        public readonly SemaphoreSlim Ready = new(0);
        public string Name = "";
        public bool Tablet;
        public int Level = -1;
        public bool Charging;
        public DateTime At = DateTime.MinValue;
        public JsonElement Vit;                 // the phone's vitals (heat, memory, storage, network…), last report
        public DateTime VitAt = DateTime.MinValue;
    }
    static readonly ConcurrentDictionary<string, Phone> Phones = new();               // by pairing token
    static readonly ConcurrentDictionary<string, string> Owner = new();               // notification key → token
    static readonly ConcurrentDictionary<string, string> Icons = new();               // package → icon (sent once)

    public static event Action<PhoneNotif> Posted;
    /// <summary>The phone's battery: (percent, charging).</summary>
    public static event Action<int, bool> Battery;
    static (int level, bool charging, DateTime at)? battery;
    /// <summary>The phone's last reported battery, or null when it hasn't reported for 3 minutes (the phone repeats it every minute).</summary>
    public static (int level, bool charging)? PhoneBattery => battery is { } b && DateTime.UtcNow - b.at < TimeSpan.FromMinutes(3) ? (b.level, b.charging) : null;
    static DateTime lastPoll = DateTime.MinValue;
    /// <summary>True while a phone's long-held poll is alive (the background service is running and reachable).</summary>
    public static bool Polling => DateTime.UtcNow - lastPoll < TimeSpan.FromSeconds(75);
    public static bool AnyPhone => !Phones.IsEmpty;

    /// <summary>Sends an instruction (copy this text, press play) to every paired phone's background service.</summary>
    public static void Broadcast(object action)
    {
        foreach (var p in Phones.Values) { p.Actions.Enqueue(action); p.Ready.Release(); }
    }

    /// <summary>What the PC knows about one linked device: its name, kind and last battery (null level = not reported lately).</summary>
    public sealed record Dev(string name, bool tablet, int level, bool charging);
    public static List<Dev> Devices() => Phones.Values.Where(p => p.Name != "")
        .Select(p => new Dev(p.Name, p.Tablet, DateTime.UtcNow - p.At < TimeSpan.FromMinutes(3) ? p.Level : -1, p.Charging)).ToList();

    /// <summary>Sends an instruction to one device by its name, or to all when no name is given.</summary>
    public static void BroadcastTo(string name, object action)
    {
        foreach (var p in Phones.Values.Where(p => string.IsNullOrEmpty(name) || p.Name == name)) { p.Actions.Enqueue(action); p.Ready.Release(); }
    }

    /// <summary>The newest vitals a phone reported in the last five minutes: its name, battery, charging and the raw numbers.</summary>
    public static (string name, int level, bool charging, JsonElement v, int ageSec)? Vitals()
    {
        var p = Phones.Values.Where(x => x.Vit.ValueKind == JsonValueKind.Object && DateTime.UtcNow - x.VitAt < TimeSpan.FromMinutes(5)).OrderByDescending(x => x.VitAt).FirstOrDefault();
        return p == null ? null : (p.Name, p.Level, p.Charging, p.Vit, (int)(DateTime.UtcNow - p.VitAt).TotalSeconds);
    }

    public static void Status(string token, JsonElement b)
    {
        var me = Phones.GetOrAdd(token, _ => new Phone());
        if (b.TryGetProperty("dev", out var dv) && dv.ValueKind == JsonValueKind.String) me.Name = Trim(dv.GetString(), 40);
        if (b.TryGetProperty("tablet", out var tb) && tb.ValueKind is JsonValueKind.True or JsonValueKind.False) me.Tablet = tb.GetBoolean();
        // earbuds connected to the phone: [{ name, level }]
        if (b.TryGetProperty("buds", out var bl) && bl.ValueKind == JsonValueKind.Array)
            Buds.FromPhone(bl.EnumerateArray()
                .Where(x => x.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String && x.TryGetProperty("level", out var l) && l.ValueKind == JsonValueKind.Number)
                .Select(x => new Bud(Trim(x.GetProperty("name").GetString(), 40), Math.Clamp(x.GetProperty("level").GetInt32(), 0, 100), "phone")).Take(4).ToList());
        if (b.TryGetProperty("vit", out var vt) && vt.ValueKind == JsonValueKind.Object) { me.Vit = vt.Clone(); me.VitAt = DateTime.UtcNow; }
        if (b.TryGetProperty("bat", out var l) && l.ValueKind == JsonValueKind.Number)
        {
            int level = Math.Clamp(l.GetInt32(), 0, 100); bool ch = b.TryGetProperty("charging", out var c) && c.ValueKind == JsonValueKind.True;
            battery = (level, ch, DateTime.UtcNow);
            me.Level = level; me.Charging = ch; me.At = DateTime.UtcNow;
            Battery?.Invoke(level, ch);
        }
    }
    public static event Action<string> Removed;

    /// <summary>Returns whether the PC still needs this app's icon (after a PC restart).</summary>
    public static bool Post(string token, JsonElement b)
    {
        string S(string k) => b.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : "";
        var key = S("key"); var pkg = S("pkg");
        if (key == "") return false;
        var icon = S("icon");
        if (icon.StartsWith("data:image/png;base64,") && icon.Length < 200_000) Icons[pkg] = icon;
        Owner[key] = token;
        Phones.GetOrAdd(token, _ => new Phone());
        var at = b.TryGetProperty("at", out var a) && a.ValueKind == JsonValueKind.Number ? a.GetInt64() : DateTimeOffset.Now.ToUnixTimeMilliseconds();
        var reply = b.TryGetProperty("reply", out var r) && r.ValueKind == JsonValueKind.True;
        bool Flag(string k) => b.TryGetProperty(k, out var f) && f.ValueKind == JsonValueKind.True;
        Posted?.Invoke(new PhoneNotif(key, Trim(S("app"), 40), Trim(S("title"), 120), Trim(S("text"), 400), at, reply, Icons.GetValueOrDefault(pkg, ""), Flag("call"), Flag("answer"), Flag("decline")));
        return !Icons.ContainsKey(pkg);
    }

    public static void Gone(string key) { if (Owner.TryRemove(key, out _)) Removed?.Invoke(key); }

    public static void Reply(string key, string text) => Queue(key, new { a = "reply", key, text = Trim(text, 2000) });
    public static void Dismiss(string key) => Queue(key, new { a = "dismiss", key });
    /// <summary>Answer or decline a ringing call by pressing the dialer's own button on the phone.</summary>
    public static void Call(string key, string which) => Queue(key, new { a = "call", key, which = which == "answer" ? "answer" : "decline" });

    static void Queue(string key, object action)
    {
        if (!Owner.TryGetValue(key, out var token) || !Phones.TryGetValue(token, out var p)) return;
        p.Actions.Enqueue(action);
        p.Ready.Release();
    }

    /// <summary>The phone's poll: answers as soon as there's something to do, or empty after ~25 s.</summary>
    public static async Task<object[]> Poll(string token, CancellationToken ct)
    {
        var p = Phones.GetOrAdd(token, _ => new Phone());
        lastPoll = DateTime.UtcNow;
        try { await p.Ready.WaitAsync(TimeSpan.FromSeconds(25), ct); } catch (OperationCanceledException) { return Array.Empty<object>(); }
        var list = new List<object>();
        while (p.Actions.TryDequeue(out var a)) list.Add(a);
        while (p.Ready.CurrentCount > 0) p.Ready.Wait(0);                             // drained: reset the signal
        lastPoll = DateTime.UtcNow;
        return list.ToArray();
    }

    static string Trim(string s, int n) => s.Length <= n ? s : s[..n];
}
