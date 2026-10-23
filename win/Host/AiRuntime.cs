using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// Keeps Ollama from running when nobody is using it. The assistant starts it the moment a chat needs it, lets the model
/// leave memory a minute or two after the last answer, and stops Ollama entirely (including its tray app) once it has been
/// idle for a few minutes, so it costs nothing while you game or render. No account and no API key: the model
/// lives on this PC.
/// </summary>
public static class AiRuntime
{
    static Process started;
    static DateTime lastUse = DateTime.MinValue;
    static int active;
    static bool watching;

    public static string Exe()
    {
        var onPath = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Select(d => d.Trim()).Where(d => d != "").Select(d => Path.Combine(d, "ollama.exe")).FirstOrDefault(File.Exists);
        if (onPath != null) return onPath;
        var local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Ollama", "ollama.exe");
        if (File.Exists(local)) return local;
        var pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Ollama", "ollama.exe");
        return File.Exists(pf) ? pf : "";
    }

    /// <summary>True when at least one model is downloaded (readable even while Ollama is stopped).</summary>
    public static bool HasModels()
    {
        try { var d = Path.Combine(Environment.GetEnvironmentVariable("OLLAMA_MODELS") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ollama", "models"), "manifests"); return Directory.Exists(d) && Directory.EnumerateFiles(d, "*", SearchOption.AllDirectories).Any(); }
        catch { return false; }
    }

    // ---- one-click setup: install Ollama (winget) and download a small model that can use tools ----
    const string DefaultModel = "qwen2.5:3b";
    public const string FastModel = DefaultModel;
    public static volatile bool SetupBusy;
    public static volatile string SetupStep = "";
    public static volatile int SetupPct;
    public static volatile string SetupError = "";

    public static void StartSetup(string model = null)
    {
        if (SetupBusy) return;
        SetupBusy = true; SetupError = ""; SetupPct = 0; SetupStep = "Getting ready";
        Task.Run(async () =>
        {
            Busy(true);
            try
            {
                if (Exe() == "")
                {
                    SetupStep = "Installing Ollama";
                    var psi = new ProcessStartInfo("winget", "install -e --id Ollama.Ollama --silent --accept-package-agreements --accept-source-agreements") { UseShellExecute = false, CreateNoWindow = true };
                    using var p = Process.Start(psi);
                    await p.WaitForExitAsync();
                    if (Exe() == "") { SetupError = "Couldn't install Ollama automatically. Install it from ollama.com, then press Set up again."; return; }
                }
                SetupStep = "Starting";
                if (!await Ensure(CancellationToken.None)) { SetupError = "Ollama didn't start."; return; }
                if (model != null || !(await Ai.Status()).models.Any())
                {
                    SetupStep = "Downloading the model";
                    var err = await Ai.Pull(model ?? DefaultModel, pct => SetupPct = pct);
                    if (err != null) { SetupError = err; return; }
                }
                SetupStep = "";
            }
            catch (Exception e) { SetupError = e.Message; }
            finally { SetupBusy = false; Busy(false); }
        });
    }

    public static bool Running => Process.GetProcessesByName("ollama").Length > 0;

    /// <summary>A chat begins (true) or ends (false): the idle clock only counts while none is going on.</summary>
    public static void Busy(bool on)
    {
        if (on) Interlocked.Increment(ref active); else Interlocked.Decrement(ref active);
        lastUse = DateTime.UtcNow;
        Watch();
    }

    /// <summary>Starts Ollama if it isn't running and waits (up to ~20 s) until it answers. Returns whether it is up.</summary>
    public static async Task<bool> Ensure(CancellationToken ct)
    {
        if ((await Ai.Status()).up) return true;
        var exe = Exe();
        if (exe == "") return false;
        try
        {
            var psi = new ProcessStartInfo(exe, "serve") { UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden };
            psi.Environment["OLLAMA_KEEP_ALIVE"] = "2m";               // the model leaves memory soon after the last answer
            started = Process.Start(psi);
        }
        catch { return false; }
        for (int i = 0; i < 40; i++)
        {
            await Task.Delay(500, ct);
            if ((await Ai.Status()).up) return true;
        }
        return false;
    }

    static void Watch()
    {
        if (watching) return;
        watching = true;
        Task.Run(async () =>
        {
            while (true)
            {
                await Task.Delay(20_000);
                try
                {
                    var p = Store.D.pc;
                    if (!p.aiStop || active > 0 || DateTime.UtcNow - lastUse < TimeSpan.FromMinutes(Math.Clamp(p.aiIdleMin, 1, 60))) continue;
                    Stop();
                }
                catch { }
            }
        });
    }

    /// <summary>Stops Ollama, its model runner and its tray app.</summary>
    public static void Stop()
    {
        foreach (var name in new[] { "ollama app", "ollama", "ollama_llama_server" })
            foreach (var pr in Process.GetProcessesByName(name))
                try { pr.Kill(true); } catch { }
        started = null;
    }
}
