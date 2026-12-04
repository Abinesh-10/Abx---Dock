using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>Which game (if any) is running on this PC. Read-only: it only looks at the list of running programs.</summary>
public static class Game
{
    // process name → what to call it
    static readonly Dictionary<string, string> Known = new(StringComparer.OrdinalIgnoreCase)
    {
        ["cs2"] = "Counter-Strike 2", ["valorant-win64-shipping"] = "Valorant", ["fortniteclient-win64-shipping"] = "Fortnite",
        ["dota2"] = "Dota 2", ["gta5"] = "Grand Theft Auto V", ["gta5_enhanced"] = "Grand Theft Auto V", ["eldenring"] = "Elden Ring",
        ["cyberpunk2077"] = "Cyberpunk 2077", ["overwatch"] = "Overwatch 2", ["r5apex"] = "Apex Legends", ["r5apex_dx12"] = "Apex Legends",
        ["leagueoflegends"] = "League of Legends", ["rocketleague"] = "Rocket League", ["witcher3"] = "The Witcher 3", ["rdr2"] = "Red Dead Redemption 2",
        ["bg3"] = "Baldur's Gate 3", ["bg3_dx11"] = "Baldur's Gate 3", ["helldivers2"] = "Helldivers 2", ["destiny2"] = "Destiny 2",
        ["tslgame"] = "PUBG", ["rainbowsix"] = "Rainbow Six Siege", ["rainbowsix_vulkan"] = "Rainbow Six Siege", ["warframe.x64"] = "Warframe",
        ["hogwartslegacy"] = "Hogwarts Legacy", ["starfield"] = "Starfield", ["forzahorizon5"] = "Forza Horizon 5", ["escapefromtarkov"] = "Escape from Tarkov",
        ["marvelrivals_launcher"] = "Marvel Rivals", ["cod"] = "Call of Duty", ["blackops6"] = "Call of Duty", ["fc25"] = "EA Sports FC 25", ["fc26"] = "EA Sports FC 26",
    };

    public static string Name { get; private set; } = "";
    public static string Exe { get; private set; } = "";
    public static event Action<string> Changed;

    public static void Start() => Task.Run(async () =>
    {
        while (true)
        {
            try { Scan(); } catch { }
            await Task.Delay(3000);
        }
    });

    static void Scan()
    {
        // the process list is read once and every game looked up in it (it used to be read once per game, 29 times a scan)
        var running = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in Process.GetProcesses()) { running.Add(p.ProcessName); p.Dispose(); }
        string name = "", exe = "";
        foreach (var (proc, label) in Known)
            if (running.Contains(proc)) { name = label; exe = proc + ".exe"; break; }
        if (name == Name) return;
        Name = name; Exe = exe;
        Changed?.Invoke(name);
    }
}

/// <summary>
/// Frames per second of the running game, from PresentMon (NVIDIA's FrameView ships one; so does Intel's PresentMon).
/// Windows only lets programs listen to frame events when they are administrators or in the "Performance Log Users" group,
/// so until that is set up this reports "needs-access" and the phone shows a dash.
/// </summary>
public static class Fps
{
    public static double Value { get; private set; }
    public static double Low { get; private set; }
    public static string Status { get; private set; } = "off";      // off | starting | ok | needs-access | no-tool
    static Process p; static string target = "";
    static readonly Queue<(long at, double ms)> Frames = new();
    static readonly object Gate = new();
    static DateTime started;

    public static string Tool()
    {
        var c = new List<string>
        {
            Path.Combine(AppContext.BaseDirectory, "tools", "PresentMon.exe"),
            @"C:\Program Files\NVIDIA Corporation\FrameViewSDK\bin\PresentMon_x64.exe",
            @"C:\Program Files\PresentMon\PresentMon.exe",
        };
        try { c.AddRange(Directory.EnumerateFiles(@"D:\Tools", "PresentMon*.exe", SearchOption.AllDirectories)); } catch { }
        return c.FirstOrDefault(File.Exists) ?? "";
    }

    /// <summary>Start measuring this program (or stop with null).</summary>
    public static void Watch(string exe)
    {
        lock (Gate)
        {
            exe ??= "";
            if (exe == target && (exe == "" || p is { HasExited: false })) return;
            Stop();
            target = exe;
            if (exe == "") { Status = "off"; return; }
            var tool = Tool();
            if (tool == "") { Status = "no-tool"; return; }
            Status = "starting"; started = DateTime.UtcNow;
            try
            {
                p = Process.Start(new ProcessStartInfo(tool, $"--process_name {exe} --output_stdout --no_console_stats --stop_existing_session")
                { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true });
                var mine = p;
                p.ErrorDataReceived += (_, _) => { };
                p.BeginErrorReadLine();
                _ = Task.Run(() => Read(mine));
            }
            catch { Status = "no-tool"; }
        }
    }

    static void Stop()
    {
        try { if (p is { HasExited: false }) p.Kill(); } catch { }
        p = null; Value = Low = 0; Frames.Clear();
    }

    static void Read(Process mine)
    {
        try
        {
            int col = -1;
            string line;
            while ((line = mine.StandardOutput.ReadLine()) != null)
            {
                var f = line.Split(',');
                if (col < 0)
                {
                    col = Array.FindIndex(f, x => x is "MsBetweenPresents" or "FrameTime");
                    continue;
                }
                if (col >= f.Length || !double.TryParse(f[col], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var ms) || ms <= 0) continue;
                var now = Environment.TickCount64;
                lock (Gate)
                {
                    if (p != mine) return;
                    Frames.Enqueue((now, ms));
                    while (Frames.Count > 0 && now - Frames.Peek().at > 5000) Frames.Dequeue();
                    var recent = Frames.Where(x => now - x.at <= 1000).ToList();
                    if (recent.Count > 0) { Value = 1000.0 * recent.Count / Math.Max(1, recent.Sum(x => x.ms)); Status = "ok"; }
                    var sorted = Frames.Select(x => x.ms).OrderBy(x => x).ToList();
                    if (sorted.Count >= 20) Low = 1000.0 / sorted[(int)(sorted.Count * 0.99)];
                }
            }
        }
        catch { }
        lock (Gate)
        {
            if (p != mine) return;
            // ended on its own: nearly always because Windows refused the frame-event session
            if (Status != "ok") Status = DateTime.UtcNow - started < TimeSpan.FromSeconds(8) ? "needs-access" : "off";
            Value = Low = 0;
        }
    }

    /// <summary>One-time, at the user's request: allow this account to read frame events (Windows asks for approval).</summary>
    public static bool Allow()
    {
        try
        {
            var user = $"{Environment.UserDomainName}\\{Environment.UserName}";
            var ps = Process.Start(new ProcessStartInfo("net.exe", $"localgroup \"Performance Log Users\" \"{user}\" /add")
            { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden });
            ps?.WaitForExit(30000);
            return ps is { ExitCode: 0 or 2 };               // 2 = already a member
        }
        catch { return false; }
    }
}

/// <summary>The numbers for the phone's Game screen: CPU, GPU, memory, temperature, power, frames per second.</summary>
public static class Vitals
{
    [DllImport("nvml.dll", EntryPoint = "nvmlInit_v2")] static extern int NvInit();
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetHandleByIndex_v2")] static extern int NvHandle(uint i, out IntPtr dev);
    [StructLayout(LayoutKind.Sequential)] struct NvUtil { public uint gpu, mem; }
    [StructLayout(LayoutKind.Sequential)] struct NvMem { public ulong total, free, used; }
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetUtilizationRates")] static extern int NvUtilRates(IntPtr d, out NvUtil u);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetTemperature")] static extern int NvTemp(IntPtr d, uint sensor, out uint t);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetMemoryInfo")] static extern int NvMemInfo(IntPtr d, out NvMem m);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetPowerUsage")] static extern int NvPower(IntPtr d, out uint mw);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetClockInfo")] static extern int NvClock(IntPtr d, uint type, out uint mhz);
    [DllImport("nvml.dll", EntryPoint = "nvmlDeviceGetName")] static extern int NvName(IntPtr d, StringBuilder name, uint len);

    static IntPtr dev; static bool tried, ok;
    static readonly Stats.Cpu cpu = new();
    public static string GpuName { get; private set; } = "";
    public static string CpuName { get; } = ReadCpuName();

    static string ReadCpuName()
    {
        try { return (Microsoft.Win32.Registry.GetValue(@"HKEY_LOCAL_MACHINE\HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString", "") as string ?? "").Replace("(R)", "").Replace("(TM)", "").Replace("  ", " ").Trim(); }
        catch { return ""; }
    }

    static void Init()
    {
        if (tried) return;
        tried = true;
        try
        {
            if (NvInit() != 0 || NvHandle(0, out dev) != 0) return;
            var sb = new StringBuilder(96);
            if (NvName(dev, sb, 96) == 0) GpuName = sb.ToString().Replace("NVIDIA ", "").Replace("GeForce ", "").Trim();
            ok = true;
        }
        catch { }
    }

    public static object Sample()
    {
        Init();
        var (memPct, usedGb, totalGb) = Stats.Memory();
        int gpu = -1, gpuT = -1, vramPct = -1; double vramGb = 0, vramTotal = 0, watts = 0; uint clk = 0;
        if (ok)
        {
            try
            {
                if (NvUtilRates(dev, out var u) == 0) gpu = (int)u.gpu;
                if (NvTemp(dev, 0, out var t) == 0) gpuT = (int)t;
                if (NvMemInfo(dev, out var m) == 0) { vramGb = Math.Round(m.used / 1073741824.0, 1); vramTotal = Math.Round(m.total / 1073741824.0, 1); vramPct = (int)Math.Round(100.0 * m.used / Math.Max(1, m.total)); }
                if (NvPower(dev, out var mw) == 0) watts = Math.Round(mw / 1000.0);
                NvClock(dev, 0, out clk);
            }
            catch { ok = false; }
        }
        return new
        {
            t = "vitals", cpu = cpu.Read(), mem = memPct, memGb = usedGb, memTotal = totalGb,
            gpu, gpuT, vram = vramPct, vramGb, vramTotal, watts, clk,
            fps = Math.Round(Fps.Value), low = Math.Round(Fps.Low), fpsStatus = Fps.Status,
            game = Game.Name, gpuName = GpuName, cpuName = CpuName,
        };
    }
}
