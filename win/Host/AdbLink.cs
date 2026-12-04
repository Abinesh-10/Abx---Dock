using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// The phone over adb, wired once and then wireless. Plugging the phone in (USB debugging on, this PC allowed) does three
/// things by itself: it gives the AbxDock app the permissions Android only hands out over adb (so it can live in the
/// background, notice a copy from any app and read the notification list), it switches the phone's adb to Wi-Fi (port
/// 5555) and remembers where the phone is; after that the cable isn't needed, and phone apps open on the PC over Wi-Fi.
/// Wi-Fi adb lasts until the phone restarts; one cable plug-in brings it back.
/// </summary>
public static class AdbLink
{
    const string Package = "com.abxdock.app";
    static readonly HashSet<string> Done = new();            // USB devices already set up this run
    static string note = "";
    public static string Why => note;

    public static string Adb()
    {
        var sdk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Android", "Sdk", "platform-tools", "adb.exe");
        if (File.Exists(sdk)) return sdk;
        var scrcpy = Scrcpy.Find();
        return scrcpy == "" ? "" : Path.Combine(Path.GetDirectoryName(scrcpy)!, "adb.exe");
    }

    public static void Start() => Task.Run(async () =>
    {
        int n = 0;
        while (true)
        {
            try { await Watch(n++); } catch { }
            await Task.Delay(8000);
        }
    });

    static async Task Watch(int round)
    {
        var adb = Adb();
        if (adb == "" || !File.Exists(adb)) return;
        var devs = await Devices(adb);
        foreach (var (serial, state) in devs)
            if (state == "device" && !serial.Contains(':') && Done.Add(serial)) await SetUp(adb, serial);
        // phone out of the cable and on Wi-Fi: keep the wireless link alive (cheap when it already is)
        var ip = Store.D.pc.adbIp;
        if (ip != "" && Server.PhoneCount > 0 && round % 5 == 0 && !devs.Any(d => d.serial.StartsWith(ip + ":") && d.state == "device"))
            await Run(adb, $"connect {ip}:5555", 5000);
    }

    public static async Task SetUp(string adb, string serial, bool quiet = false)
    {
        string S(string args) => $"-s {serial} {args}";
        foreach (var cmd in new[]
        {
            $"shell pm grant {Package} android.permission.READ_LOGS",
            $"shell pm grant {Package} android.permission.POST_NOTIFICATIONS",
            $"shell pm grant {Package} android.permission.BLUETOOTH_CONNECT",
            $"shell pm grant {Package} android.permission.READ_MEDIA_IMAGES",
            $"shell pm grant {Package} android.permission.READ_EXTERNAL_STORAGE",
            $"shell appops set {Package} SYSTEM_ALERT_WINDOW allow",
            $"shell dumpsys deviceidle whitelist +{Package}",
            $"shell cmd notification allow_listener {Package}/{Package}.NotifService",
            $"shell pm grant {Package} android.permission.RECORD_AUDIO",
            $"shell appops set {Package} USE_FULL_SCREEN_INTENT allow",
        }) await Run(adb, S(cmd), 6000);
        // where is the phone on the network? then let adb listen on Wi-Fi too
        var phoneIp = await PhoneIp(adb, serial);
        if (phoneIp != "")
        {
            await Run(adb, S("tcpip 5555"), 8000);
            var who = await NameOfSerial(adb, serial);
            Store.Update(d => { d.pc.adbIp = phoneIp; if (who != "") { if (!d.pc.known.TryGetValue(who, out var k)) d.pc.known[who] = k = new KnownDevice(); k.adbIp = phoneIp; } });
            await Task.Delay(1500);
            await Run(adb, $"connect {phoneIp}:5555", 6000);
        }
        if (!quiet) Activity.Raise("phone", "Phone set up for the background");
    }

    /// <summary>Pairs with a phone through Android's Wireless debugging (no cable), connects, and sets it up like a plugged-in phone.</summary>
    public static async Task<string> Pair(string pair, string code, string connect)
    {
        var adb = Adb();
        if (adb == "" || !File.Exists(adb)) return "adb isn't on this PC yet. Install Android platform-tools or scrcpy.";
        pair = (pair ?? "").Trim(); code = (code ?? "").Trim(); connect = (connect ?? "").Trim();
        if (!Regex.IsMatch(pair, @"^\d+\.\d+\.\d+\.\d+:\d+$") || !Regex.IsMatch(code, @"^\d{6}$")) return "Enter the pairing address and the 6-digit code exactly as the phone shows them.";
        var o = await Run(adb, $"pair {pair} {code}", 20000);
        if (!o.Contains("Successfully")) return "Pairing didn't work: " + (o.Trim().Length > 0 ? o.Trim().Split('\n')[0] : "no answer from the phone") + ". The code changes each time you open the pairing screen.";
        var ip = pair.Split(':')[0];
        string target = Regex.IsMatch(connect, @"^\d+\.\d+\.\d+\.\d+:\d+$") ? connect : null;
        for (int i = 0; i < 6 && target == null; i++)
        {
            var m = Regex.Match(await Run(adb, "mdns services", 6000), @"_adb-tls-connect\._tcp\.?\s+(" + Regex.Escape(ip) + @":\d+)");
            if (m.Success) target = m.Groups[1].Value; else await Task.Delay(1000);
        }
        if (target == null) return "Paired. Now type the address shown at the top of the Wireless debugging screen (IP address & port) and press Connect again.";
        var c = await Run(adb, $"connect {target}", 12000);
        if (!c.Contains("connected")) return "Paired, but couldn't connect: " + c.Trim();
        Done.Add(target);
        await SetUp(adb, target);
        return "Phone connected over Wi-Fi and set up. You can unplug nothing, because there was no cable.";
    }

    /// <summary>
    /// The phone's address on the network the PC shares with it. Normally that is its Wi-Fi (wlan0), but when the phone is
    /// sharing its own hotspot with the PC its Wi-Fi has no address and the PC reaches it on the hotspot's — so every
    /// interface is read and the one the PC last heard the phone on wins.
    /// </summary>
    static async Task<string> PhoneIp(string adb, string serial)
    {
        var text = await Run(adb, $"-s {serial} shell ip -f inet addr show", 6000);
        var found = Regex.Matches(text, @"^\s*\d+: (\S+?)[:@].*$|inet (\d+\.\d+\.\d+\.\d+)/", RegexOptions.Multiline);
        string iface = "", heard = Presence.LastIp?.ToString() ?? "", wlan = "", other = "";
        foreach (Match m in found)
        {
            if (m.Groups[1].Success) { iface = m.Groups[1].Value; continue; }
            var ip = m.Groups[2].Value;
            if (ip.StartsWith("127.")) continue;
            if (ip == heard) return ip;
            if (iface == "wlan0") wlan = ip;
            else if (iface.StartsWith("ap") || iface.StartsWith("swlan") || iface.StartsWith("wlan")) other = other == "" ? ip : other;
        }
        return wlan != "" ? wlan : other != "" ? other : heard;
    }

    static (DateTime at, object value) statusCache;
    /// <summary>For AbxHub: is adb here, what is connected (cable or Wi-Fi), and where the phone's Wi-Fi adb is.</summary>
    public static async Task<object> Status()
    {
        if (DateTime.UtcNow - statusCache.at < TimeSpan.FromSeconds(4) && statusCache.value != null) return statusCache.value;
        var adb = Adb();
        var present = adb != "" && File.Exists(adb);
        var list = present ? await Devices(adb) : new List<(string serial, string state)>();
        object v = new
        {
            adb = present,
            usb = list.Any(d => d.state == "device" && !d.serial.Contains(':')),
            wifi = list.Any(d => d.state == "device" && d.serial.Contains(':')),
            unauthorized = list.Any(d => d.state == "unauthorized"),
            ip = Store.D.pc.adbIp,
        };
        statusCache = (DateTime.UtcNow, v);
        return v;
    }

    /// <summary>What the device behind an adb serial calls itself, read the way the app reads it.</summary>
    static async Task<string> NameOfSerial(string adb, string serial)
    {
        var name = (await Run(adb, $"-s {serial} shell settings get global device_name", 5000)).Trim();
        if (name is "" or "null") name = (await Run(adb, $"-s {serial} shell getprop ro.product.model", 5000)).Trim();
        return DeviceBook.Clean(name);
    }

    /// <summary>
    /// The device in use, as adb can talk to it: the cable first, then Wi-Fi (trying its remembered address). Never another
    /// device in its place. Null, with <see cref="Why"/>, if it can't be reached.
    /// </summary>
    public static async Task<string> Ready(string phoneIp, string device = null)
    {
        var adb = Adb();
        if (adb == "" || !File.Exists(adb)) { note = "adb isn't on this PC"; return null; }
        var devs = await Devices(adb);
        if (devs.Any(d => d.state == "unauthorized")) { note = "Tap Allow on your phone (tick “Always allow”), then try again"; return null; }
        var want = DeviceBook.Find(device) ?? DeviceBook.Active;
        async Task<string> Pick()
        {
            foreach (var d in devs.Where(d => d.state == "device").OrderBy(d => d.serial.Contains(':') ? 1 : 0))
                if (want is not { app: true } || await NameOfSerial(adb, d.serial) == want.name) return d.serial;
            return null;
        }
        var s = await Pick();
        if (s != null) return s;
        var own = want != null && Store.D.pc.known.TryGetValue(want.name, out var k) ? k.adbIp : "";
        foreach (var ip in new[] { own, want?.ip?.ToString(), Store.D.pc.adbIp, phoneIp }.Where(x => !string.IsNullOrEmpty(x)).Distinct())
        {
            await Run(adb, $"connect {ip}:5555", 6000);
            devs = await Devices(adb);
            if ((s = await Pick()) != null) return s;
        }
        note = $"Plug {want?.Label ?? "the phone"} in once (USB debugging on); after that it works over Wi-Fi";
        return null;
    }

    static async Task<List<(string serial, string state)>> Devices(string adb)
    {
        var o = await Run(adb, "devices", 6000);
        return o.Split('\n').Skip(1).Select(l => l.Trim().Split('\t')).Where(p => p.Length == 2).Select(p => (p[0], p[1])).ToList();
    }

    public static async Task<string> Run(string exe, string args, int timeoutMs)
    {
        try
        {
            var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true });
            var read = p.StandardOutput.ReadToEndAsync();
            if (!p.WaitForExit(timeoutMs)) { try { p.Kill(true); } catch { } return ""; }
            return await read;
        }
        catch { return ""; }
    }
}
