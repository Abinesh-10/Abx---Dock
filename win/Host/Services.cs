using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace AbxDock.Host;

/// <summary>CPU and memory for the phone's meters.</summary>
public static class Stats
{
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    [StructLayout(LayoutKind.Sequential)]
    struct MEMORYSTATUSEX { public uint len, load; public ulong total, avail, totalPage, availPage, totalVirt, availVirt, availExt; }
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);

    static long lastIdle, lastTotal;
    public static object Sample()
    {
        GetSystemTimes(out var idle, out var kernel, out var user);       // kernel time includes idle
        long total = kernel + user, dIdle = idle - lastIdle, dTotal = total - lastTotal;
        lastIdle = idle; lastTotal = total;
        var m = new MEMORYSTATUSEX { len = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        GlobalMemoryStatusEx(ref m);
        double used = m.total - m.avail;
        return new
        {
            t = "stats",
            cpu = dTotal > 0 ? (int)Math.Round(100 * (1 - (double)dIdle / dTotal)) : 0,
            mem = (int)Math.Round(100 * used / m.total),
            memGb = Math.Round(used / (1L << 30), 1),
            memTotal = (int)Math.Round(m.total / (double)(1L << 30)),
            up = Environment.TickCount64 / 1000,
        };
    }

    /// <summary>A CPU reader with its own baseline, so two readers at different rates don't disturb each other.</summary>
    public sealed class Cpu
    {
        long li, lt;
        public int Read()
        {
            GetSystemTimes(out var idle, out var kernel, out var user);
            long total = kernel + user, dI = idle - li, dT = total - lt;
            li = idle; lt = total;
            return dT > 0 ? Math.Clamp((int)Math.Round(100 * (1 - (double)dI / dT)), 0, 100) : 0;
        }
    }

    public static (int pct, double usedGb, int totalGb) Memory()
    {
        var m = new MEMORYSTATUSEX { len = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        GlobalMemoryStatusEx(ref m);
        double used = m.total - m.avail;
        return ((int)Math.Round(100 * used / m.total), Math.Round(used / (1L << 30), 1), (int)Math.Round(m.total / (double)(1L << 30)));
    }
}

/// <summary>Screen recording through ffmpeg (found on PATH or where winget puts it).</summary>
public static class Recorder
{
    static Process proc;
    static string file = "";
    public static bool Recording => proc is { HasExited: false };
    public static DateTime Started { get; private set; }
    public static event Action<bool> Changed;

    public static string FindFfmpeg()
    {
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var c = new System.Collections.Generic.List<string> {
            Path.Combine(local, "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
            @"C:\ffmpeg\bin\ffmpeg.exe",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ffmpeg", "bin", "ffmpeg.exe"),
        };
        try
        {
            var pk = Path.Combine(local, "Microsoft", "WinGet", "Packages");
            foreach (var d in Directory.GetDirectories(pk, "Gyan.FFmpeg*"))
                foreach (var sub in Directory.GetDirectories(d)) c.Add(Path.Combine(sub, "bin", "ffmpeg.exe"));
        }
        catch { }
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) if (dir != "") c.Add(Path.Combine(dir, "ffmpeg.exe"));
        return c.FirstOrDefault(File.Exists) ?? "";
    }

    public static bool Start()
    {
        if (Recording) return false;
        var ff = FindFfmpeg();
        if (ff == "") return false;
        file = Path.Combine(Paths.Pictures, $"recording-{DateTimeOffset.Now.ToUnixTimeMilliseconds()}.mp4");
        proc = Process.Start(new ProcessStartInfo(ff, $"-y -f gdigrab -framerate 30 -i desktop -c:v libx264 -preset ultrafast -pix_fmt yuv420p \"{file}\"")
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardError = false, RedirectStandardOutput = false });
        proc.EnableRaisingEvents = true;
        proc.Exited += (_, _) => Changed?.Invoke(false);
        Started = DateTime.Now;
        Changed?.Invoke(true);
        return true;
    }
    public static string Stop()
    {
        if (Recording) { proc.StandardInput.Write('q'); proc.StandardInput.Flush(); }
        return file;
    }
}

/// <summary>
/// A private, on-PC log of launches (what, when). It feeds the self-writing automations later:
/// "you open VS Code, Terminal, then Spotify around 9 PM — make it one tap?"
/// </summary>
public static class Usage
{
    static readonly string LogFile = Path.Combine(Paths.Data, "launches.jsonl");
    static readonly object Gate = new();
    static readonly System.Collections.Generic.Dictionary<string, DateTime> Last = new();
    public static void Record(AppEntry a)
    {
        lock (Gate)
        {
            // one launch, counted once (a tap on the phone is also seen a moment later as the window appearing)
            if (Last.TryGetValue(a.id, out var t) && DateTime.Now - t < TimeSpan.FromSeconds(90)) return;
            Last[a.id] = DateTime.Now;
        }
        try
        {
            var line = JsonSerializer.Serialize(new { at = DateTimeOffset.Now.ToUnixTimeSeconds(), id = a.id, name = a.name });
            lock (Gate) File.AppendAllText(LogFile, line + "\n");
        }
        catch { }
    }
}
