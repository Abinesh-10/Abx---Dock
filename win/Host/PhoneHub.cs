using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>A notification from a paired phone.</summary>
/// <remarks><c>beat</c>: the phone repeats a call's state every half minute while it lasts (0.9.12 on), so a call can be
/// dropped soon after the phone falls silent; an older phone says it only on change.</remarks>
public sealed record PhoneNotif(string key, string app, string title, string text, long at, bool reply, string icon, bool call = false, bool canAnswer = false, bool canDecline = false, string state = "", string pkg = "", bool beat = false);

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
    static readonly ConcurrentDictionary<string, (string token, string key)> Owner = new();   // the PC's id for a notification → whose, and its key there
    // a reply can still be sent after the banner is gone: the phone keeps the app's own reply button
    static readonly ConcurrentDictionary<string, (string token, string key)> Replyable = new();
    static readonly ConcurrentDictionary<string, string> Icons = new();               // package → icon (sent once)

    public static event Action<PhoneNotif> Posted;
    /// <summary>The phone's battery: (percent, charging).</summary>
    public static event Action<int, bool> Battery;
    /// <summary>The battery of the device in use, or null when it hasn't reported for 3 minutes (it repeats it every minute).</summary>
    public static (int level, bool charging)? PhoneBattery
    {
        get
        {
            var name = DeviceBook.Active?.name;
            var p = Phones.Values.Where(x => x.Name == name && x.Level >= 0 && DateTime.UtcNow - x.At < TimeSpan.FromMinutes(3)).OrderByDescending(x => x.At).FirstOrDefault();
            return p == null ? null : (p.Level, p.Charging);
        }
    }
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

    /// <summary>Sends an instruction to one device by its name (or token), or to all when none is given.</summary>
    public static void BroadcastTo(string name, object action)
    {
        foreach (var (token, p) in Phones) if (string.IsNullOrEmpty(name) || p.Name == name || token == name) { p.Actions.Enqueue(action); p.Ready.Release(); }
    }

    /// <summary>The newest vitals a phone reported in the last five minutes: its name, battery, charging and the raw numbers.</summary>
    public static (string name, int level, bool charging, JsonElement v, int ageSec)? Vitals()
    {
        var active = DeviceBook.Active?.name;
        var p = Phones.Values.Where(x => x.Vit.ValueKind == JsonValueKind.Object && DateTime.UtcNow - x.VitAt < TimeSpan.FromMinutes(5))
            .OrderByDescending(x => x.Name == active).ThenByDescending(x => x.VitAt).FirstOrDefault();
        return p == null ? null : (p.Name, p.Level, p.Charging, p.Vit, (int)(DateTime.UtcNow - p.VitAt).TotalSeconds);
    }

    public static void Status(string token, JsonElement b)
    {
        var me = Phones.GetOrAdd(token, _ => new Phone());
        if (b.TryGetProperty("dev", out var dv) && dv.ValueKind == JsonValueKind.String) me.Name = DeviceBook.Clean(dv.GetString());
        if (b.TryGetProperty("tablet", out var tb) && tb.ValueKind is JsonValueKind.True or JsonValueKind.False) me.Tablet = tb.GetBoolean();
        DeviceBook.Named(token, me.Name, me.Tablet);
        // earbuds connected to the phone: [{ name, level }]
        if (b.TryGetProperty("buds", out var bl) && bl.ValueKind == JsonValueKind.Array)
            Buds.FromPhone(me.Name != "" ? me.Name : token, bl.EnumerateArray()
                .Where(x => x.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String && x.TryGetProperty("level", out var l) && l.ValueKind == JsonValueKind.Number)
                .Select(x => new Bud(Trim(x.GetProperty("name").GetString(), 40), Math.Clamp(x.GetProperty("level").GetInt32(), 0, 100), "phone")).Take(4).ToList());
        if (b.TryGetProperty("vit", out var vt) && vt.ValueKind == JsonValueKind.Object) { me.Vit = vt.Clone(); me.VitAt = DateTime.UtcNow; }
        if (b.TryGetProperty("bat", out var l) && l.ValueKind == JsonValueKind.Number)
        {
            int level = Math.Clamp(l.GetInt32(), 0, 100); bool ch = b.TryGetProperty("charging", out var c) && c.ValueKind == JsonValueKind.True;
            me.Level = level; me.Charging = ch; me.At = DateTime.UtcNow;
            if (me.Name == DeviceBook.Active?.name) Battery?.Invoke(level, ch);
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
        bool isCall = b.TryGetProperty("call", out var cl) && cl.ValueKind == JsonValueKind.True;
        if (!isCall && Chatter.Is(S("app"), S("title"), S("text"))) { Gone(token, key); return !Icons.ContainsKey(pkg); }   // an app talking about itself
        var id = Id(token, key);
        Owner[id] = (token, key);
        Phones.GetOrAdd(token, _ => new Phone());
        var at = b.TryGetProperty("at", out var a) && a.ValueKind == JsonValueKind.Number ? a.GetInt64() : DateTimeOffset.Now.ToUnixTimeMilliseconds();
        var reply = b.TryGetProperty("reply", out var r) && r.ValueKind == JsonValueKind.True;
        bool Flag(string k) => b.TryGetProperty(k, out var f) && f.ValueKind == JsonValueKind.True;
        Posted?.Invoke(new PhoneNotif(id, Trim(S("app"), 40), Trim(S("title"), 120), Trim(S("text"), 400), at, reply, Icons.GetValueOrDefault(pkg, ""), Flag("call"), Flag("answer"), Flag("decline"), S("state"), pkg, Flag("beat")));
        if (reply) { Replyable[id] = (token, key); while (Replyable.Count > 200) Replyable.TryRemove(Replyable.Keys.First(), out _); }
        return !Icons.ContainsKey(pkg);
    }

    // the phone and the tablet can run the same app and give a notification the same key, so the PC adds whose it is
    static string Id(string token, string key) => (token.Length > 8 ? token[..8] : token) + "~" + key;
    public static void Gone(string token, string key) { var id = Id(token, key); if (Owner.TryRemove(id, out _)) Removed?.Invoke(id); }

    public static void Reply(string id, string text)
    {
        if (!Replyable.TryGetValue(id, out var o) && !Owner.TryGetValue(id, out o)) return;
        if (!Phones.TryGetValue(o.token, out var p)) return;
        p.Actions.Enqueue(new { a = "reply", key = o.key, text = Trim(text, 2000) });
        p.Ready.Release();
    }
    /// <summary>Open a notification on the phone itself (for apps this PC has nothing for).</summary>
    public static void Open(string id) => Queue(id, key => new { a = "open", key });
    public static void Dismiss(string id) => Queue(id, key => new { a = "dismiss", key });
    /// <summary>Stop a ringing call making noise, without declining it. (Its own action: an older app ignores it.)</summary>
    public static void Silence(string id) => Queue(id, key => new { a = "silence", key });
    /// <summary>Answer or decline a ringing call by pressing the dialer's own button on the phone.</summary>
    public static void Call(string id, string which) => Queue(id, key => new { a = "call", key, which = which == "answer" ? "answer" : "decline" });

    static void Queue(string id, Func<string, object> action)
    {
        if (!Owner.TryGetValue(id, out var o) || !Phones.TryGetValue(o.token, out var p)) return;
        p.Actions.Enqueue(action(o.key));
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
