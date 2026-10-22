using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// The phone's screen on the PC, with full mouse and keyboard control, through scrcpy (open source, over adb).
/// Plugged in by USB it mirrors straight over the cable; without one it uses Wi-Fi adb if that was switched on earlier.
/// USB debugging has to be on in the phone's Developer options, and this PC allowed once ("Always allow from this computer").
/// </summary>
public static class Scrcpy
{
    static Process running;

    public static string Find()
    {
        var onPath = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Select(d => Path.Combine(d.Trim(), "scrcpy.exe")).FirstOrDefault(File.Exists);
        if (onPath != null) return onPath;
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var links = Path.Combine(local, "Microsoft", "WinGet", "Links", "scrcpy.exe");
        if (File.Exists(links)) return links;
        var pkgs = Path.Combine(local, "Microsoft", "WinGet", "Packages");
        try { return Directory.EnumerateDirectories(pkgs, "Genymobile.scrcpy*").SelectMany(d => Directory.EnumerateFiles(d, "scrcpy.exe", SearchOption.AllDirectories)).FirstOrDefault() ?? ""; }
        catch { return ""; }
    }

    /// <summary>Opens the phone's screen. Returns a short status for the phone / notch to show.</summary>
    public static async Task<string> Show(string phoneIp)
    {
        if (running != null && !running.HasExited) return "Already showing";
        var exe = Find();
        if (exe == "") return "scrcpy isn't installed on this PC";
        var dir = Path.GetDirectoryName(exe);
        // One adb for everything: two different adb versions keep restarting each other's server, and every restart
        // makes the phone ask "Allow USB debugging?" again. Prefer the Android SDK's copy if this PC has one.
        var sdkAdb = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Android", "Sdk", "platform-tools", "adb.exe");
        var adb = File.Exists(sdkAdb) ? sdkAdb : Path.Combine(dir, "adb.exe");
        var devices = File.Exists(adb) ? await Run(adb, "devices") : "";
        bool usb = devices.Split('\n').Skip(1).Any(l => l.Contains("\tdevice") && !l.Contains(':'));
        if (!usb && devices.Contains("\tunauthorized")) return "Tap Allow on your phone (tick “Always allow”), then try again";
        var title = "--window-title=\"Phone · AbxDock\" --stay-awake --turn-screen-off";
        // USB: straight over the cable. (Switching to Wi-Fi adb restarts adb on the phone, which then asks again.)
        // No cable: Wi-Fi adb, if it was turned on earlier.
        var args = usb ? $"--select-usb {title}" : phoneIp is { Length: > 0 } ? $"--tcpip={phoneIp}:5555 {title}" : null;
        if (args == null) return "Connect the phone by USB (USB debugging on)";
        try
        {
            var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = dir, RedirectStandardError = true };
            psi.Environment["ADB"] = adb;
            running = Process.Start(psi);
            var err = new System.Text.StringBuilder();
            running.ErrorDataReceived += (_, e) => { if (e.Data != null && err.Length < 2000) err.AppendLine(e.Data); };
            running.BeginErrorReadLine();
            await Task.Delay(2500);
            if (running.HasExited)
            {
                // say what scrcpy really said; only blame the phone's permission when that is what it was
                var text = err.ToString();
                if (text.Contains("unauthorized", StringComparison.OrdinalIgnoreCase)) return "Tap Allow on your phone (tick “Always allow”), then try again";
                var line = text.Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.StartsWith("ERROR", StringComparison.OrdinalIgnoreCase))
                    ?? text.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0) ?? "scrcpy stopped";
                return "Couldn't start: " + line;
            }
            return "Showing your phone on the PC";
        }
        catch { return "Couldn't start scrcpy"; }
    }

    // ---- one phone app in its own window (like Phone Link's apps, over adb): a virtual display on the phone, so the phone stays usable ----
    static readonly System.Collections.Generic.Dictionary<string, Process> Open = new();

    public static async Task<string> OpenApp(string pkg, string phoneIp)
    {
        var exe = Find();
        if (exe == "") return "scrcpy isn't installed on this PC";
        lock (Open) if (Open.TryGetValue(pkg, out var cur) && !cur.HasExited) return "Already open";
        var serial = await AdbLink.Ready(phoneIp);
        if (serial == null) return AdbLink.Why;
        var dir = Path.GetDirectoryName(exe);
        var label = PhoneApps.LabelOf(pkg).Replace("\"", "");
        var args = $"-s {serial} --new-display=1080x2340/420 --start-app={pkg} --no-audio --no-vd-system-decorations --video-bit-rate=10M --max-fps=60 --window-title=\"{label}\"";
        try
        {
            var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = dir, RedirectStandardError = true };
            psi.Environment["ADB"] = AdbLink.Adb();
            var p = Process.Start(psi);
            var err = new System.Text.StringBuilder();
            p.ErrorDataReceived += (_, e) => { if (e.Data != null && err.Length < 2000) err.AppendLine(e.Data); };
            p.BeginErrorReadLine();
            lock (Open) Open[pkg] = p;
            await Task.Delay(3500);
            if (p.HasExited)
            {
                var text = err.ToString();
                var line = text.Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.StartsWith("ERROR", StringComparison.OrdinalIgnoreCase)) ?? "scrcpy stopped";
                if (text.Contains("new-display", StringComparison.OrdinalIgnoreCase) && text.Contains("Android", StringComparison.OrdinalIgnoreCase)) return "This needs Android 11 or newer";
                return "Couldn't open it: " + line;
            }
            return "Opened " + label;
        }
        catch { return "Couldn't start scrcpy"; }
    }

    static async Task<string> Run(string exe, string args)
    {
        try
        {
            var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true });
            var s = await p.StandardOutput.ReadToEndAsync();
            await p.WaitForExitAsync();
            return s;
        }
        catch { return ""; }
    }
}
