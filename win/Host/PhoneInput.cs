using System;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// Using the phone from the PC while it is mirrored: clicks become taps, drags become swipes, the wheel scrolls, and Back / Home /
/// Recents work. It rides on adb (the same link that set the phone up), through one long-lived shell so each gesture is a single
/// line. Coordinates arrive as fractions of the picture, so it works however the viewer is sized and in either orientation.
/// </summary>
public static class PhoneInput
{
    static Process sh;
    static string serial = "";
    static int shortSide, longSide;
    static readonly object Gate = new();

    static async Task<bool> Ensure()
    {
        lock (Gate) if (sh is { HasExited: false }) return true;
        var adb = AdbLink.Adb();
        var s = await AdbLink.Ready(Presence.LastIp?.ToString() ?? "", Cast.From);
        if (s == null) return false;
        var wm = await AdbLink.Run(adb, $"-s {s} shell wm size", 6000);
        var m = Regex.Matches(wm, @"(\d+)x(\d+)").Cast<Match>().LastOrDefault();       // "Override size" (if any) comes after "Physical size"
        if (m == null) return false;
        int a = int.Parse(m.Groups[1].Value), b = int.Parse(m.Groups[2].Value);
        shortSide = Math.Min(a, b); longSide = Math.Max(a, b);
        try
        {
            var p = Process.Start(new ProcessStartInfo(adb, $"-s {s} shell") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true });
            p.OutputDataReceived += (_, _) => { }; p.ErrorDataReceived += (_, _) => { };
            p.BeginOutputReadLine(); p.BeginErrorReadLine();
            lock (Gate) { sh = p; serial = s; }
            return true;
        }
        catch { return false; }
    }

    static void Line(string cmd) { lock (Gate) { try { sh?.StandardInput.WriteLine(cmd); sh?.StandardInput.Flush(); } catch { } } }
    static int Px(double v, int max) => Math.Clamp((int)Math.Round(v * max), 0, max - 1);

    /// <summary>One gesture from the viewer: {k:"tap"|"swipe"|"key", x,y,x2,y2 (0..1), ms, land (picture is wider than tall), code}.</summary>
    public static async Task<bool> Handle(JsonElement b)
    {
        if (!await Ensure()) return false;
        double N(string k) => b.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0;
        bool land = b.TryGetProperty("land", out var l) && l.ValueKind == JsonValueKind.True;
        int W = land ? longSide : shortSide, H = land ? shortSide : longSide;
        switch (b.TryGetProperty("k", out var kk) ? kk.GetString() : "")
        {
            case "tap": Line($"input tap {Px(N("x"), W)} {Px(N("y"), H)}"); break;
            case "swipe": Line($"input swipe {Px(N("x"), W)} {Px(N("y"), H)} {Px(N("x2"), W)} {Px(N("y2"), H)} {Math.Clamp((int)N("ms"), 60, 1500)}"); break;
            case "key":
                var code = (int)N("code");
                if (code is 3 or 4 or 187 or 24 or 25) Line($"input keyevent {code}");                    // home, back, recents, volume
                break;
            default: return false;
        }
        return true;
    }

    public static void Stop() { lock (Gate) { try { sh?.Kill(true); } catch { } sh = null; } }
}
