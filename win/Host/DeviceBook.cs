using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// Which of the user's devices is which, and which one the PC acts on. A device is known by the name it calls itself
/// (pairing tokens change every time it is paired again).
///
/// The main device is the one chosen in AbxHub; with nothing chosen, a phone before a tablet. The device in use is the
/// main one while it is reachable, and otherwise whichever other one is, until the main one returns. The notch's Tray,
/// phone apps, battery, mirroring and files all follow the device in use; "lock when I leave" follows the main one.
/// </summary>
public static class DeviceBook
{
    public sealed class Device
    {
        public string name = "";
        public bool tablet;
        public bool app;                    // runs the AbxDock app (not just a browser)
        public int pages;                   // dock screens it has open now
        public DateTime seen;               // last word from it since the PC app started
        public IPAddress ip;                // its network address (not the USB loopback)
        public bool Online => pages > 0 || DateTime.UtcNow - seen < Quiet;
        public string Label => Nick(name);
    }

    static readonly TimeSpan Quiet = TimeSpan.FromSeconds(75);
    static readonly object Gate = new();
    static readonly Dictionary<string, Device> Book = new();
    static readonly Dictionary<string, string> Tokens = new();      // pairing token → device name
    static bool loaded;
    static string sig = "";
    /// <summary>The device in use, or who is reachable, changed.</summary>
    public static event Action Changed;

    public static string Clean(string name) => Regex.Replace(name ?? "", @"[()\r\n]", "").Trim() is var s && s.Length > 40 ? s[..40].Trim() : s;
    public static string Nick(string name) => Store.D.pc.nicks.TryGetValue(name ?? "", out var v) && v != "" ? v : name ?? "";

    static void Load()
    {
        if (loaded) return;
        loaded = true;
        foreach (var (name, k) in Store.D.pc.known) Book[name] = new Device { name = name, tablet = k.tablet, app = true };
    }

    static Device Get(string name)
    {
        Load();
        if (!Book.TryGetValue(name, out var d)) Book[name] = d = new Device { name = name };
        return d;
    }

    public static void Start() => Task.Run(async () =>
    {
        while (true) { await Task.Delay(3000); try { Check(); } catch { } }
    });

    static void Check()
    {
        string now;
        lock (Gate) { Load(); now = ActiveLocked()?.name + "|" + string.Join(",", Book.Values.Where(d => d.Online).Select(d => d.name).OrderBy(n => n)) + "|" + Store.D.pc.mainDevice; }
        if (now == sig) return;
        sig = now;
        Changed?.Invoke();
    }

    public static string NameOf(string token) { lock (Gate) return Tokens.TryGetValue(token, out var n) ? n : null; }

    /// <summary>A request from a device's background link (or the app) that carries only its token.</summary>
    public static void Heard(string token, IPAddress ip)
    {
        lock (Gate)
        {
            if (!Tokens.TryGetValue(token, out var name)) return;
            var d = Get(name);
            d.seen = DateTime.UtcNow;
            Address(d, ip);
        }
    }

    /// <summary>The device says who it is.</summary>
    public static void Named(string token, string name, bool tablet)
    {
        name = Clean(name);
        if (name == "") return;
        lock (Gate)
        {
            Tokens[token] = name;
            var d = Get(name);
            d.tablet = tablet; d.app = true; d.seen = DateTime.UtcNow;
            if (!Store.D.pc.known.TryGetValue(name, out var k) || k.tablet != tablet)
                Store.Update(s => { if (!s.pc.known.TryGetValue(name, out var e)) s.pc.known[name] = e = new KnownDevice(); e.tablet = tablet; });
        }
        Check();
    }

    /// <summary>A dock screen opened on a phone or tablet. Returns the name it is filed under.</summary>
    public static string PageOpened(string token, string uaName, bool app, IPAddress ip)
    {
        string name;
        lock (Gate)
        {
            name = Tokens.TryGetValue(token, out var known) ? known : Clean(uaName);
            if (name == "") name = "Phone browser";
            if (app) Tokens[token] = name;
            var d = Get(name);
            d.pages++; d.seen = DateTime.UtcNow; d.app |= app;
            Address(d, ip);
        }
        Check();
        return name;
    }

    public static void PageClosed(string name)
    {
        lock (Gate) if (Book.TryGetValue(name, out var d)) { d.pages = Math.Max(0, d.pages - 1); d.seen = DateTime.UtcNow; }
        Check();
    }

    static void Address(Device d, IPAddress ip)
    {
        if (ip == null) return;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (!IPAddress.IsLoopback(ip)) d.ip = ip;
    }

    // the app before a bare browser, a phone before a tablet, then by name: the same answer every time
    static IEnumerable<Device> Ordered() => Book.Values.OrderByDescending(d => d.app).ThenBy(d => d.tablet).ThenBy(d => d.name, StringComparer.OrdinalIgnoreCase);

    static Device ActiveLocked()
    {
        var chosen = Book.GetValueOrDefault(Store.D.pc.mainDevice);
        if (chosen is { Online: true }) return chosen;
        return Ordered().FirstOrDefault(d => d.Online) ?? chosen ?? Ordered().FirstOrDefault(d => d.seen != default) ?? Ordered().FirstOrDefault();
    }

    /// <summary>The device the PC acts on right now (null before any has ever connected).</summary>
    public static Device Active { get { lock (Gate) { Load(); return ActiveLocked(); } } }

    /// <summary>The device the user carries: the chosen one, else a phone seen since the PC app started.</summary>
    public static Device Main
    {
        get
        {
            lock (Gate)
            {
                Load();
                return Book.GetValueOrDefault(Store.D.pc.mainDevice) ?? Ordered().FirstOrDefault(d => d.seen != default) ?? Ordered().FirstOrDefault();
            }
        }
    }

    public static Device Find(string name) { lock (Gate) { Load(); return Book.GetValueOrDefault(name ?? ""); } }

    public static int OnlineCount { get { lock (Gate) { Load(); return Book.Values.Count(d => d.Online); } } }

    /// <summary>For AbxHub: every device reachable now, and the chosen one even while it is away; the one in use first.</summary>
    public static List<Device> Listed()
    {
        lock (Gate)
        {
            Load();
            var active = ActiveLocked();
            return Ordered().Where(d => d.Online || d.name == Store.D.pc.mainDevice).OrderBy(d => d == active ? 0 : 1).ToList();
        }
    }

    /// <summary>Makes a device the main one; "" goes back to choosing by itself.</summary>
    public static void Choose(string name)
    {
        Store.Update(s => s.pc.mainDevice = name ?? "");
        Check();
    }
}
