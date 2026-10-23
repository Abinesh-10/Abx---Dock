using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using AbxDock.Notch;

namespace AbxDock.Host;

/// <summary>"When this happens, do that": one rule in AbxHub → Automations.</summary>
public sealed class Automation
{
    public string id { get; set; } = "";
    public string name { get; set; } = "";
    public bool on { get; set; } = true;
    public string when { get; set; } = "";          // phone-in | phone-out | charge-on | charge-off | phone-low | pc-low | game-on | game-off | time
    public string whenValue { get; set; } = "";     // a percent for the *-low triggers, "HH:mm" for time
    public string days { get; set; } = "daily";     // for time: daily | weekdays
    public string act { get; set; } = "";           // lock | dark | light | volume | notify | call | ring | routine | app | pause | power
    public string actValue { get; set; } = "";      // volume 0-100, the message, a routine/app id, a power mode
    public long last { get; set; }                  // when it last ran (ms), for the cooldown and the list
}

/// <summary>
/// Watches what the PC and the phone are doing and runs the rules the user wrote. Everything is edge-triggered (the
/// moment the phone connects, the moment it starts charging, the moment its battery crosses a level), a rule can't run
/// more than once every 30 s, and nothing leaves the PC.
/// </summary>
public static class Automations
{
    static bool? phone, charging, game, phoneLow, pcLow;
    static DateTime phoneGoneAt = DateTime.MinValue;
    static string lastMinute = "";

    public static readonly (string id, string label, string value)[] Triggers =
    {
        ("phone-in", "My phone connects", ""), ("phone-out", "My phone goes out of reach", ""),
        ("charge-on", "My phone starts charging", ""), ("charge-off", "My phone is unplugged", ""),
        ("phone-low", "My phone battery drops to", "percent"), ("pc-low", "This PC’s battery drops to", "percent"),
        ("game-on", "A game starts", ""), ("game-off", "A game closes", ""), ("time", "It’s a certain time", "time"),
    };
    public static readonly (string id, string label, string value)[] Actions =
    {
        ("notify", "Send my phone a notification", "text"), ("call", "Call my phone and say", "text"), ("ring", "Ring my phone loudly", ""),
        ("lock", "Lock this PC", ""), ("dark", "Switch to dark mode", ""), ("light", "Switch to light mode", ""),
        ("volume", "Set the volume to", "percent"), ("pause", "Pause the music", ""), ("power", "Set the power mode to", "power"),
        ("routine", "Run a routine", "routine"), ("app", "Open an app", "app"),
    };

    public static void Start() => Task.Run(async () =>
    {
        while (true)
        {
            await Task.Delay(2000);
            try { await Tick(); } catch { }
        }
    });

    static async Task Tick()
    {
        var list = Store.D.automations;
        if (list.Count == 0 || !list.Any(a => a.on)) { Seed(); return; }

        bool here = Server.PhoneCount > 0 || PhoneHub.Polling;
        if (here) phoneGoneAt = DateTime.MinValue; else if (phoneGoneAt == DateTime.MinValue) phoneGoneAt = DateTime.UtcNow;
        bool away = !here && DateTime.UtcNow - phoneGoneAt > TimeSpan.FromSeconds(60);       // out of reach for a minute, not a blip
        if (phone == null) phone = here;
        else if (here && phone == false) { phone = true; await Fire("phone-in"); }
        else if (away && phone == true) { phone = false; await Fire("phone-out"); }

        var pb = PhoneHub.PhoneBattery;
        if (pb is { } b)
        {
            if (charging == null) charging = b.charging;
            else if (b.charging != charging) { charging = b.charging; await Fire(b.charging ? "charge-on" : "charge-off"); }
            bool low = !b.charging;
            var lowNow = low ? b.level : 101;
            await Cross("phone-low", lowNow);
        }
        var (present, level, plugged) = Battery.Read();
        if (present) await Cross("pc-low", plugged ? 101 : level);

        bool gaming = Game.Name != "";
        if (game == null) game = gaming;
        else if (gaming != game) { game = gaming; await Fire(gaming ? "game-on" : "game-off"); }

        var now = DateTime.Now; var hm = now.ToString("HH:mm") + now.ToString("yyyyMMdd");
        if (hm != lastMinute)
        {
            lastMinute = hm;
            bool weekday = now.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday);
            await Fire("time", a => a.whenValue == now.ToString("HH:mm") && (a.days != "weekdays" || weekday));
        }
    }

    static readonly Dictionary<string, int> LastLevel = new();
    /// <summary>A "drops to N%" trigger fires once as the level goes from above N to N or below; it re-arms when the level rises again.</summary>
    static async Task Cross(string kind, int level)
    {
        foreach (var a in Store.D.automations.Where(x => x.on && x.when == kind).ToList())
        {
            if (!int.TryParse(a.whenValue, out var n)) continue;
            var key = a.id;
            var was = LastLevel.TryGetValue(key, out var w) ? w : level;
            LastLevel[key] = level;
            if (was > n && level <= n) await Run(a, kind);
        }
    }

    static async Task Fire(string kind, Func<Automation, bool> also = null)
    {
        foreach (var a in Store.D.automations.Where(x => x.on && x.when == kind && (also == null || also(x))).ToList()) await Run(a, kind);
    }

    public static async Task<string> Run(Automation a, string why)
    {
        var now = DateTimeOffset.Now.ToUnixTimeMilliseconds();
        if (why != "test" && now - a.last < 30_000) return "";
        Store.Update(_ => a.last = now);
        string msg;
        try
        {
            var v = a.actValue ?? "";
            switch (a.act)
            {
                case "notify": PhoneHub.Broadcast(new { a = "say", title = string.IsNullOrWhiteSpace(a.name) ? "AbxDock" : a.name, text = v == "" ? a.name : v }); msg = "Sent to your phone"; break;
                case "call": _ = Ai.Warm(); PhoneHub.Broadcast(new { a = "call-me", text = v == "" ? a.name : v }); msg = "Calling your phone"; break;
                case "ring": PhoneHub.Broadcast(new { a = "find" }); msg = "Ringing your phone"; break;
                case "lock": Native.Lock(); msg = "Locked"; break;
                case "dark": msg = PcControl.SetDarkMode(true); break;
                case "light": msg = PcControl.SetDarkMode(false); break;
                case "volume": msg = (await Ai.Run("set_volume", new JsonObject { ["level"] = int.TryParse(v, out var lv) ? lv : 30 })).Item1; break;
                case "pause": await Media.Toggle(); msg = "Toggled the music"; break;
                case "power": msg = await PcControl.SetPowerMode(v); break;
                case "routine": msg = await Routines.Run(v) is { } rn ? rn + " is ready" : "Routine not found"; break;
                case "app": if (Apps.Find(v) is { } ap) { Apps.Launch(ap); msg = "Opened " + ap.name; } else msg = "App not found"; break;
                default: return "";
            }
        }
        catch (Exception e) { msg = e.Message; }
        if (why != "test") Activity.Raise("launch", (string.IsNullOrWhiteSpace(a.name) ? "Automation" : a.name) + " · " + msg);
        return msg;
    }

    // ---- editing (AbxHub) ----
    public static Automation Save(string id, string name, string when, string whenValue, string days, string act, string actValue)
    {
        if (!Triggers.Any(t => t.id == when) || !Actions.Any(x => x.id == act)) return null;
        Automation r = null;
        Store.Update(d =>
        {
            r = d.automations.FirstOrDefault(x => x.id == id);
            if (r == null) { r = new Automation { id = Guid.NewGuid().ToString("N")[..8] }; d.automations.Add(r); }
            r.name = (name ?? "").Trim(); r.when = when; r.whenValue = (whenValue ?? "").Trim(); r.days = days == "weekdays" ? "weekdays" : "daily"; r.act = act; r.actValue = (actValue ?? "").Trim(); r.on = true;
            if (r.name == "") r.name = Label(Triggers, when) + " → " + Label(Actions, act);
        });
        LastLevel.Remove(r.id);
        return r;
    }
    public static void Toggle(string id, bool on) => Store.Update(d => { var a = d.automations.FirstOrDefault(x => x.id == id); if (a != null) { a.on = on; LastLevel.Remove(id); } });
    public static void Delete(string id) => Store.Update(d => d.automations.RemoveAll(x => x.id == id));
    static string Label((string id, string label, string value)[] set, string id) => set.FirstOrDefault(x => x.id == id).label ?? id;

    public static object Snapshot() => new
    {
        list = Store.D.automations.Select(a => new { a.id, a.name, a.on, a.when, a.whenValue, a.days, a.act, a.actValue, a.last }).ToList(),
        triggers = Triggers.Select(t => new { t.id, t.label, t.value }).ToList(),
        actions = Actions.Select(t => new { t.id, t.label, t.value }).ToList(),
        templates = new object[]
        {
            new { name = "Lock when I walk away", when = "phone-out", whenValue = "", days = "daily", act = "lock", actValue = "" },
            new { name = "Pause music when I leave", when = "phone-out", whenValue = "", days = "daily", act = "pause", actValue = "" },
            new { name = "Phone battery heads-up", when = "phone-low", whenValue = "20", days = "daily", act = "notify", actValue = "Your phone is at 20 percent" },
            new { name = "Call me if the PC battery is low", when = "pc-low", whenValue = "15", days = "daily", act = "call", actValue = "Your PC battery is at fifteen percent. Plug it in." },
            new { name = "Dark mode at night", when = "time", whenValue = "20:00", days = "daily", act = "dark", actValue = "" },
            new { name = "Full speed when a game starts", when = "game-on", whenValue = "", days = "daily", act = "power", actValue = "high_performance" },
            new { name = "Back to balanced after a game", when = "game-off", whenValue = "", days = "daily", act = "power", actValue = "balanced" },
            new { name = "Ring my phone when I need it", when = "phone-out", whenValue = "", days = "daily", act = "ring", actValue = "" },
        },
        routines = Store.D.routines.Select(r => new { r.id, r.name }).ToList(),
        apps = Apps.All.Where(a => a.cat is "apps" or "games").OrderBy(a => a.name).Take(300).Select(a => new { a.id, a.name }).ToList(),
    };

    static void Seed() { }
}

/// <summary>Is this PC using the phone's own hotspot? (its default gateway is the phone)</summary>
public static class Hotspot
{
    public static bool PhoneIsRouter()
    {
        var phone = Presence.LastIp?.ToString();
        if (string.IsNullOrEmpty(phone)) return false;
        try
        {
            return NetworkInterface.GetAllNetworkInterfaces().Where(n => n.OperationalStatus == OperationalStatus.Up)
                .SelectMany(n => n.GetIPProperties().GatewayAddresses).Any(g => g.Address.ToString() == phone);
        }
        catch { return false; }
    }
}

/// <summary>Wake-on-LAN: this PC's hardware address for the phone to wake it with, and whether Windows lets the network card wake it.</summary>
public static class Wol
{
    /// <summary>The MAC of the adapter the phone reaches this PC on (a Wi-Fi/Ethernet adapter that is up), and the subnet's broadcast address.</summary>
    public static (string mac, string bcast, bool wifi) Info()
    {
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces()
                     .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType is NetworkInterfaceType.Ethernet or NetworkInterfaceType.Wireless80211
                                 && !System.Text.RegularExpressions.Regex.IsMatch(n.Name + n.Description, "vmware|virtualbox|vethernet|wsl|hyper-v|loopback|tailscale|zerotier", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
                     .OrderBy(n => n.NetworkInterfaceType == NetworkInterfaceType.Ethernet ? 0 : 1))
        {
            var ua = n.GetIPProperties().UnicastAddresses.FirstOrDefault(u => u.Address.AddressFamily == AddressFamily.InterNetwork);
            if (ua == null) continue;
            var ip = ua.Address.GetAddressBytes(); var mask = ua.IPv4Mask.GetAddressBytes();
            var b = ip.Select((x, i) => (byte)(x | ~mask[i])).ToArray();
            var mac = string.Join(":", n.GetPhysicalAddress().GetAddressBytes().Select(x => x.ToString("X2")));
            if (mac.Length == 17) return (mac, string.Join(".", b), n.NetworkInterfaceType == NetworkInterfaceType.Wireless80211);
        }
        return ("", "", false);
    }

    /// <summary>Does the network card allow being woken by a magic packet? (Windows setting; the BIOS has its own switch.)</summary>
    public static async Task<bool> Armed()
    {
        var o = await AdbLink.Run("powershell", "-NoProfile -Command \"(Get-NetAdapterPowerManagement | Where-Object { $_.WakeOnMagicPacket -eq 'Enabled' } | Measure-Object).Count\"", 8000);
        return int.TryParse(o.Trim(), out var n) && n > 0;
    }

    /// <summary>Asks Windows to let the card wake the PC (needs administrator; says so if it can't).</summary>
    public static async Task<string> Arm()
    {
        var o = await AdbLink.Run("powershell", "-NoProfile -Command \"Get-NetAdapter -Physical | Where-Object Status -eq 'Up' | ForEach-Object { Set-NetAdapterPowerManagement -Name $_.Name -WakeOnMagicPacket Enabled -ErrorAction Stop }; 'ok'\"", 15000);
        if (o.Contains("ok")) return "Windows will now let the network card wake this PC.";
        // elevated retry: one Windows prompt
        await AdbLink.Run("powershell", "-NoProfile -Command \"Start-Process powershell -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','Get-NetAdapter -Physical | ForEach-Object { Set-NetAdapterPowerManagement -Name $_.Name -WakeOnMagicPacket Enabled }'\"", 30000);
        return await Armed() ? "Windows will now let the network card wake this PC." : "Couldn’t change it. Open Device Manager → your network adapter → Power Management → allow it to wake the computer.";
    }
}
