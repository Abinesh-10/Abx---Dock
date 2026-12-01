using System;
using System.Text.Json;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>One line of the check-up. state: ok | warn | bad | info. fix: the id AbxHub sends back to repair it, or "".</summary>
public sealed record Check(string id, string group, string title, string state, string detail, string fix = "");
/// <summary>One tile of the phone's vitals: a label, the value, a line under it, and how it is doing (ok, warn, bad, info).</summary>
public sealed record Vital(string id, string label, string value, string sub, string state);

/// <summary>
/// "Check-up": tests every link in the chain (the PC's assistant, the network, the phone's permissions and voice) and says in
/// plain words what is wrong, with a button to fix what can be fixed from here. The phone's side is read over adb, so it needs
/// the phone to have been plugged in once (or paired wirelessly).
/// </summary>
public static class Health
{
    const string Pkg = "com.abxdock.app";

    /// <summary>How the phone is doing right now, from what it last reported (empty when it hasn't reported lately).</summary>
    public static (string name, int age, List<Vital> tiles) Vitals()
    {
        var tiles = new List<Vital>();
        if (PhoneHub.Vitals() is not { } r) return ("", 0, tiles);
        var v = r.v;
        double N(string k, double d = -1) => v.TryGetProperty(k, out var e) && e.ValueKind == JsonValueKind.Number ? e.GetDouble() : d;
        string S(string k) => v.TryGetProperty(k, out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";
        void T(string id, string label, string value, string sub, string state = "ok") => tiles.Add(new Vital(id, label, value, sub, state));

        // heat
        var t = N("temp");
        if (t > -50) T("temp", "Temperature", $"{t:0.#} °C", t >= 45 ? "Too hot: let it cool down" : t >= 40 ? "Warm" : t >= 33 ? "Normal" : "Cool", t >= 45 ? "bad" : t >= 40 ? "warn" : "ok");
        var th = (int)N("thermal");
        if (th >= 0) T("thermal", "Heat state", new[] { "Normal", "Light", "Moderate", "Severe", "Critical", "Emergency", "Shutdown" }[Math.Min(th, 6)], th == 0 ? "Running at full speed" : th <= 2 ? "Slowing down a little to stay cool" : "Throttled hard: stop heavy use", th == 0 ? "ok" : th <= 2 ? "warn" : "bad");

        // battery
        var plug = (int)N("plug"); var hl = (int)N("health", 2); var volt = N("volt");
        var via = (plug & 4) != 0 ? "wirelessly" : (plug & 1) != 0 ? "from the wall" : (plug & 2) != 0 ? "over USB" : "";
        var hlText = hl switch { 3 => "Overheating", 4 => "Battery is dead", 5 => "Over-voltage", 6 => "Battery fault", 7 => "Too cold", _ => "" };
        if (r.level >= 0) T("battery", "Battery", r.level + "%", (hlText != "" ? hlText : r.charging ? "Charging " + via : plug != 0 ? "Plugged in, full or holding" : "On battery") + (volt > 0 ? $" · {volt / 1000:0.00} V" : ""), hlText != "" ? "warn" : r.level <= 15 && !r.charging ? "warn" : "ok");

        // memory and storage
        double rt = N("ramTotal"), rf = N("ramFree");
        if (rt > 0) T("ram", "Memory", $"{rf / 1024:0.#} GB free", $"of {rt / 1024:0.#} GB", rf / rt < 0.1 ? "warn" : "ok");
        double dt = N("diskTotal"), df = N("diskFree");
        if (dt > 0) T("disk", "Storage", $"{df / 1024:0} GB free", $"of {dt / 1024:0} GB", df / dt < 0.05 ? "bad" : df / dt < 0.1 ? "warn" : "ok");

        // network
        var net = S("net");
        if (net != "")
        {
            var rssi = (int)N("rssi", -127); var link = (int)N("link"); var f = (int)N("freq");
            var band = f > 5900 ? "6 GHz" : f > 4900 ? "5 GHz" : f > 2300 ? "2.4 GHz" : "";
            if (net == "wifi") T("net", "Network", "Wi-Fi", string.Join(" · ", new[] { link > 0 ? link + " Mbps" : "", rssi > -127 ? rssi + " dBm" : "", band }.Where(x => x != "")), rssi > -127 && rssi < -80 ? "bad" : rssi > -127 && rssi < -67 ? "warn" : "ok");
            else T("net", "Network", net switch { "cell" => "Mobile data", "eth" => "Ethernet", "none" => "No connection", _ => "Connected" }, net == "none" ? "Not online" : "", net == "none" ? "bad" : "ok");
        }

        // how long it has been on, and what it is
        var up = (long)N("up");
        if (up > 0) T("up", "Uptime", up >= 1440 ? $"{up / 1440}d {up % 1440 / 60}h" : up >= 60 ? $"{up / 60}h {up % 60}m" : $"{up}m", "Since the last restart", "info");
        if (S("model") != "") T("dev", "Device", S("model"), "Android " + S("os"), "info");
        return (r.name, r.ageSec, tiles);
    }

    public static async Task<List<Check>> Run()
    {
        var list = new List<Check>();
        void Add(string id, string group, string title, string state, string detail, string fix = "") => list.Add(new Check(id, group, title, state, detail, fix));

        // ---- this PC ----
        var armedTask = Wol.Info().mac != "" ? Wol.Armed() : Task.FromResult(false);          // slow (PowerShell): runs while the rest is checked
        var installed = AiRuntime.Exe() != "";
        var hasModels = AiRuntime.HasModels();
        if (installed && hasModels) Add("ai", "Assistant", "The assistant is ready", "ok", "Runs on this PC only when you ask, and stops when idle.");
        else Add("ai", "Assistant", "The assistant isn’t set up", "bad", "One click installs it and downloads a small model. Free, no account or key.", "ai-setup");
        if (installed && hasModels)
        {
            var big = await OnlyBigModels();
            if (big) Add("ai-small", "Assistant", "Calls will be faster with a small model", "warn", "Your models are large, so spoken answers take a few seconds. A 2 GB model answers in about one.", "ai-small");
            else Add("ai-small", "Assistant", "Quick model for calls", "ok", "A small model is installed, so spoken answers start fast.");
        }
        Add("fw", "This PC", Server.Firewalled() ? "Phones on your network can reach this PC" : "Windows may be blocking phones", Server.Firewalled() ? "ok" : "warn",
            Server.Firewalled() ? "The firewall rule for AbxDock is in place." : "Allow AbxDock through the firewall so phones can connect.", Server.Firewalled() ? "" : "fw");
        if (Hotspot.PhoneIsRouter()) Add("hotspot", "This PC", "This PC is on your phone’s hotspot", "info",
            "Android won’t turn on Wireless debugging while it shares a hotspot. Plug the cable in once: AbxDock then switches the phone to wireless adb by itself, and it keeps working over the hotspot.");
        var ts = Server.TailnetAddresses();
        Add("ts", "This PC", ts.Count > 0 ? "Reachable from anywhere (Tailscale)" : "Only reachable on your Wi-Fi", ts.Count > 0 ? "ok" : "info",
            ts.Count > 0 ? "Your phone can reach this PC from any network." : "Install Tailscale on both devices to use AbxDock away from home.");
        var w = Wol.Info();
        var armed = await armedTask;
        if (w.mac != "") Add("wol", "This PC", armed ? "Wake-on-LAN is allowed" : "Wake-on-LAN is off", armed ? "ok" : "warn",
            armed ? "Your phone can wake this PC (it must also be on in the BIOS)." : "Allow it so the phone can wake this PC.", armed ? "" : "wol-arm");

        // ---- the link to the phone ----
        Add("link", "Phone", PhoneHub.Polling ? "The phone is linked in the background" : "The phone isn’t linked right now", PhoneHub.Polling ? "ok" : "warn",
            PhoneHub.Polling ? "Alarms, files, calls and the clipboard reach it with the app closed." : "Open AbxDock on the phone, or check that it’s on the same network.");
        var ver = Server.PhoneVersion();
        if (ver != "") Add("ver", "Phone", string.CompareOrdinal(ver, Server.AppVersion) < 0 ? "The phone app is out of date" : "The phone app is up to date", string.CompareOrdinal(ver, Server.AppVersion) < 0 ? "warn" : "ok",
            $"Phone {ver}, PC {Server.AppVersion}." + (string.CompareOrdinal(ver, Server.AppVersion) < 0 ? " On the phone: Setup, then Update." : ""));

        // ---- the phone's permissions and voice, read over adb ----
        var adb = AdbLink.Adb();
        var serial = adb != "" && System.IO.File.Exists(adb) ? await AdbLink.Ready(Presence.LastIp?.ToString() ?? "") : null;
        if (serial == null)
        {
            Add("adb", "Phone", "Can’t read the phone’s settings", "info", AdbLink.Why != "" ? AdbLink.Why : "Plug the phone in once, or use “Connect without a cable” on the Devices page.", "");
            return list;
        }
        async Task<string> Sh(string cmd) => await AdbLink.Run(adb, $"-s {serial} shell {cmd}", 8000);
        var tPk = Sh($"dumpsys package {Pkg}"); var tOv = Sh($"appops get {Pkg} SYSTEM_ALERT_WINDOW"); var tFs = Sh($"appops get {Pkg} USE_FULL_SCREEN_INTENT");
        var tLn = Sh("settings get secure enabled_notification_listeners"); var tIdle = Sh("dumpsys deviceidle whitelist"); var tTts = Sh("settings get secure tts_default_synth");
        await Task.WhenAll(tPk, tOv, tFs, tLn, tIdle, tTts);                                              // one trip each, all at once
        var pk = tPk.Result;
        bool Granted(string perm) => Regex.IsMatch(pk, Regex.Escape(perm) + @": granted=true");
        void Perm(string id, string perm, string title, string why) =>
            Add(id, "Phone", Granted(perm) ? title : title + " is off", Granted(perm) ? "ok" : "bad", Granted(perm) ? why : "Needed: " + why, Granted(perm) ? "" : "phone-grant");
        Perm("mic", "android.permission.RECORD_AUDIO", "Microphone", "so the assistant can hear you on a call.");
        Perm("notif", "android.permission.POST_NOTIFICATIONS", "Notifications", "for alarms, calls and received files.");
        Perm("logs", "android.permission.READ_LOGS", "Clipboard watcher", "notices a copy in any app and sends it to the PC.");
        Perm("photos", "android.permission.READ_MEDIA_IMAGES", "Screenshots to PC", "a screenshot appears on the PC’s clipboard.");
        var overlay = tOv.Result.Contains("allow");
        Add("overlay", "Phone", overlay ? "Display over other apps" : "Display over other apps is off", overlay ? "ok" : "bad", overlay ? "Lets the clipboard watcher read a copy from any app." : "Needed for copying from any app.", overlay ? "" : "phone-grant");
        var full = !tFs.Result.Contains("deny");
        Add("fsi", "Phone", full ? "Calls can ring over the lock screen" : "Calls can’t take over the screen", full ? "ok" : "warn", full ? "The assistant’s call appears like a real call." : "Allow “full-screen notifications” for AbxDock.", full ? "" : "phone-grant");
        var listeners = tLn.Result;
        var ln = listeners.Contains(Pkg);
        Add("listener", "Phone", ln ? "Phone notifications reach the PC" : "Phone notifications aren’t reaching the PC", ln ? "ok" : "warn", ln ? "They show in the island, with reply and call buttons." : "Allow notification access for AbxDock.", ln ? "" : "phone-grant");
        var idle = tIdle.Result.Contains(Pkg);
        Add("battery", "Phone", idle ? "Allowed to run in the background" : "Android may stop AbxDock in the background", idle ? "ok" : "warn", idle ? "Alarms and calls arrive even when idle." : "Exempt it from battery limits.", idle ? "" : "phone-grant");
        var tts = tTts.Result.Trim();
        Add("tts", "Phone", tts is "" or "null" ? "No speech voice on this phone" : "The phone has a speech voice", tts is "" or "null" ? "bad" : "ok",
            tts is "" or "null" ? "Install “Speech Services by Google” so the assistant can talk." : $"Speech engine: {tts}.");
        return list;
    }

    /// <summary>True when every installed model is large (about 5 GB or more) so spoken answers are slow.</summary>
    static async Task<bool> OnlyBigModels()
    {
        var sizes = await Ai.ModelSizes();
        return sizes.Count > 0 && !sizes.Any(s => s < 3_000_000_000L);
    }

    /// <summary>Repairs one finding; returns what was done.</summary>
    public static async Task<string> Fix(string id)
    {
        switch (id)
        {
            case "ai-setup": AiRuntime.StartSetup(); return "Setting up the assistant. Watch progress in Settings.";
            case "ai-small": AiRuntime.StartSetup(AiRuntime.FastModel); return "Downloading a small, fast model (about 2 GB).";
            case "fw": var ok = await Task.Run(Firewall.Allow); return ok ? "Firewall updated." : "Windows didn’t allow the change.";
            case "wol-arm": return await Wol.Arm();
            case "phone-grant":
                var adb = AdbLink.Adb();
                var s = await AdbLink.Ready(Presence.LastIp?.ToString() ?? "");
                if (s == null) return AdbLink.Why;
                await AdbLink.SetUp(adb, s, quiet: true);
                return "Permissions granted. Notification access may still need a tap on the phone.";
        }
        return "";
    }
}
