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
/// idle for a few minutes, so it costs nothing while you game or render. Or the assistant can use a cloud model instead,
/// which needs nothing running here at all.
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

/// <summary>Keeps a secret (the cloud assistant's key) in config.json encrypted for this Windows user (DPAPI), never as plain text.</summary>
public static class Secret
{
    [StructLayout(LayoutKind.Sequential)] struct Blob { public int cb; public IntPtr pb; }
    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CryptProtectData(ref Blob i, string d, IntPtr e, IntPtr r, IntPtr p, int f, out Blob o);
    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CryptUnprotectData(ref Blob i, IntPtr d, IntPtr e, IntPtr r, IntPtr p, int f, out Blob o);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr h);

    static byte[] Run(byte[] data, bool protect)
    {
        var inp = new Blob { cb = data.Length, pb = Marshal.AllocHGlobal(data.Length) };
        try
        {
            Marshal.Copy(data, 0, inp.pb, data.Length);
            if (!(protect ? CryptProtectData(ref inp, "AbxDock", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, out var o) : CryptUnprotectData(ref inp, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, out o))) return null;
            var res = new byte[o.cb];
            Marshal.Copy(o.pb, res, 0, o.cb);
            LocalFree(o.pb);
            return res;
        }
        finally { Marshal.FreeHGlobal(inp.pb); }
    }

    public static string Lock(string plain) => string.IsNullOrEmpty(plain) ? "" : Convert.ToBase64String(Run(Encoding.UTF8.GetBytes(plain), true) ?? Array.Empty<byte>());
    public static string Open(string sealedText)
    {
        if (string.IsNullOrEmpty(sealedText)) return "";
        try { var b = Run(Convert.FromBase64String(sealedText), false); return b == null ? "" : Encoding.UTF8.GetString(b); } catch { return ""; }
    }
}
