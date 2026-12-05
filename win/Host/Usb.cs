using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// USB docking: when an Android device with USB debugging is plugged in, forward its localhost:7878 to this PC
/// (adb reverse). The app then reaches the PC over the cable — no Wi-Fi needed, lowest latency.
/// Only runs if adb is installed (Android SDK platform-tools or on PATH).
/// </summary>
public static class Usb
{
    public static string Adb { get; private set; } = "";

    static string FindAdb()
    {
        var c = new List<string>();
        foreach (var v in new[] { "ANDROID_HOME", "ANDROID_SDK_ROOT" })
            if (Environment.GetEnvironmentVariable(v) is { Length: > 0 } sdk) c.Add(Path.Combine(sdk, "platform-tools", "adb.exe"));
        c.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Android", "Sdk", "platform-tools", "adb.exe"));
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) if (dir != "") c.Add(Path.Combine(dir, "adb.exe"));
        return c.FirstOrDefault(File.Exists) ?? "";
    }

    static async Task<string> Run(string args)
    {
        using var p = Process.Start(new ProcessStartInfo(Adb, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true });
        var output = await p.StandardOutput.ReadToEndAsync();
        await p.WaitForExitAsync();
        return output;
    }

    /// <summary>A phone is on a real cable. adb also runs over Wi-Fi (wireless debugging, "ip:port" or "adb-…" names), and the
    /// same tunnel then carries the link, so arriving through the tunnel alone doesn't mean a cable.</summary>
    public static bool Cable { get; private set; }

    public static void Start()
    {
        Adb = FindAdb();
        if (Adb == "") return;
        _ = Task.Run(async () =>
        {
            var linked = new HashSet<string>();
            while (true)
            {
                try
                {
                    var now = (await Run("devices")).Split('\n').Skip(1)
                        .Select(l => l.Trim().Split('\t')).Where(p => p.Length == 2 && p[1] == "device").Select(p => p[0]).ToHashSet();
                    foreach (var serial in now)
                    {
                        // asked every time: adb restarting on the phone forgets the forwarding while it stays "connected"
                        if (linked.Contains(serial) && (await Run($"-s {serial} reverse --list")).Contains($"tcp:{Server.HttpPort}")) continue;
                        await Run($"-s {serial} reverse tcp:{Server.HttpPort} tcp:{Server.HttpPort}");
                        if (linked.Add(serial) && !serial.Contains(':')) Activity.Raise("phone", "USB device ready");
                    }
                    linked.IntersectWith(now);
                    Cable = now.Any(s => !s.Contains(':') && !s.StartsWith("adb-"));
                }
                catch { }
                await Task.Delay(4000);
            }
        });
    }
}
