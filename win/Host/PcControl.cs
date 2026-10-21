using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace AbxDock.Host;

/// <summary>
/// Things the assistant can change on this PC by itself — the display's refresh rate and resolution, dark mode, power
/// mode, brightness — done through Windows' own APIs, no clicking through Settings. Each returns a short sentence the
/// model can repeat.
/// </summary>
public static class PcControl
{
    // ---------------------------------------------------------------- display
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DEVMODE
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
        public ushort dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
        public uint dmFields;
        public int dmPositionX, dmPositionY;
        public uint dmDisplayOrientation, dmDisplayFixedOutput;
        public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
        public ushort dmLogPixels;
        public uint dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency, dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
    }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string dev, ref DEVMODE dm, IntPtr hwnd, uint flags, IntPtr p);
    const int Current = -1; const uint DM_W = 0x80000, DM_H = 0x100000, DM_FREQ = 0x400000, CDS_UPDATE = 1, CDS_TEST = 2;

    static DEVMODE Mode() { var dm = new DEVMODE { dmSize = (ushort)Marshal.SizeOf<DEVMODE>() }; EnumDisplaySettings(null, Current, ref dm); return dm; }
    static IEnumerable<DEVMODE> Modes()
    {
        for (int i = 0; ; i++)
        {
            var dm = new DEVMODE { dmSize = (ushort)Marshal.SizeOf<DEVMODE>() };
            if (!EnumDisplaySettings(null, i, ref dm)) yield break;
            yield return dm;
        }
    }

    public static string DisplayInfo()
    {
        var c = Mode();
        var rates = Modes().Where(m => m.dmPelsWidth == c.dmPelsWidth && m.dmPelsHeight == c.dmPelsHeight && m.dmBitsPerPel == c.dmBitsPerPel)
            .Select(m => (int)m.dmDisplayFrequency).Where(f => f > 1).Distinct().OrderBy(f => f);
        return $"{c.dmPelsWidth}x{c.dmPelsHeight} at {c.dmDisplayFrequency} Hz; refresh rates available at this resolution: {string.Join(", ", rates)} Hz";
    }

    public static string SetRefreshRate(int hz)
    {
        var c = Mode();
        var ok = Modes().Where(m => m.dmPelsWidth == c.dmPelsWidth && m.dmPelsHeight == c.dmPelsHeight && m.dmBitsPerPel == c.dmBitsPerPel)
            .Select(m => (int)m.dmDisplayFrequency).Distinct().OrderBy(f => f).ToList();
        if (ok.Count == 0) return "Couldn't read the display's modes.";
        // the nearest rate the screen really supports (asked for 144 on a 165 Hz screen that also has 60: pick the closest)
        var pick = ok.OrderBy(f => Math.Abs(f - hz)).First();
        if ((int)c.dmDisplayFrequency == pick) return $"The display is already at {pick} Hz.";
        c.dmFields = DM_FREQ | DM_W | DM_H;
        c.dmDisplayFrequency = (uint)pick;
        if (ChangeDisplaySettingsEx(null, ref c, IntPtr.Zero, CDS_TEST, IntPtr.Zero) != 0) return $"Windows refused {pick} Hz. Available: {string.Join(", ", ok)} Hz.";
        var r = ChangeDisplaySettingsEx(null, ref c, IntPtr.Zero, CDS_UPDATE, IntPtr.Zero);
        return r == 0 ? (pick == hz ? $"Refresh rate is now {pick} Hz." : $"{hz} Hz isn't available, so I set the closest: {pick} Hz.") : $"Couldn't change the refresh rate (code {r}).";
    }

    public static string SetResolution(int w, int h)
    {
        var c = Mode();
        var match = Modes().Where(m => m.dmPelsWidth == w && m.dmPelsHeight == h && m.dmBitsPerPel == c.dmBitsPerPel)
            .OrderBy(m => Math.Abs((int)m.dmDisplayFrequency - (int)c.dmDisplayFrequency)).FirstOrDefault();
        if (match.dmPelsWidth == 0) return $"{w}x{h} isn't a mode this display supports.";
        match.dmFields = DM_FREQ | DM_W | DM_H;
        if (ChangeDisplaySettingsEx(null, ref match, IntPtr.Zero, CDS_TEST, IntPtr.Zero) != 0) return $"Windows refused {w}x{h}.";
        return ChangeDisplaySettingsEx(null, ref match, IntPtr.Zero, CDS_UPDATE, IntPtr.Zero) == 0 ? $"Resolution is now {w}x{h}." : "Couldn't change the resolution.";
    }

    // ---------------------------------------------------------------- look
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, string l, uint flags, uint timeout, out IntPtr res);

    public static string SetDarkMode(bool dark)
    {
        using var k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
        k.SetValue("AppsUseLightTheme", dark ? 0 : 1, RegistryValueKind.DWord);
        k.SetValue("SystemUsesLightTheme", dark ? 0 : 1, RegistryValueKind.DWord);
        SendMessageTimeout((IntPtr)0xFFFF, 0x1A, IntPtr.Zero, "ImmersiveColorSet", 2, 2000, out _);      // WM_SETTINGCHANGE: apps re-read the theme
        return dark ? "Dark mode is on." : "Light mode is on.";
    }

    // ---------------------------------------------------------------- power
    static readonly Dictionary<string, string> Plans = new()
    {
        ["balanced"] = "381b4222-f694-41f0-9685-ff5bb260df2e",
        ["power_saver"] = "a1841308-3541-4fab-bc81-f71556f20b4a",
        ["high_performance"] = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c",
    };
    public static async Task<string> SetPowerMode(string mode)
    {
        if (!Plans.TryGetValue(mode, out var guid)) return "Unknown power mode.";
        var p = Process.Start(new ProcessStartInfo("powercfg", $"/setactive {guid}") { CreateNoWindow = true, UseShellExecute = false });
        await p.WaitForExitAsync();
        return p.ExitCode == 0 ? $"Power mode is now {mode.Replace('_', ' ')}." : $"This PC doesn't have a {mode.Replace('_', ' ')} plan.";
    }

    // ---------------------------------------------------------------- status
    public static string SystemInfo()
    {
        var s = Stats.Sample();
        var t = s.GetType();
        object P(string n) => t.GetProperty(n)?.GetValue(s);
        var up = TimeSpan.FromSeconds(Convert.ToInt64(P("up")));
        var b = System.Windows.Forms.SystemInformation.PowerStatus;
        var batt = b.BatteryChargeStatus.HasFlag(System.Windows.Forms.BatteryChargeStatus.NoSystemBattery) ? "no battery" : $"battery {(int)(b.BatteryLifePercent * 100)}%{(b.PowerLineStatus == System.Windows.Forms.PowerLineStatus.Online ? " (charging)" : "")}";
        return $"CPU {P("cpu")}%, memory {P("mem")}% ({P("memGb")} of {P("memTotal")} GB), {batt}, up {(int)up.TotalHours}h {up.Minutes}m. Display: {DisplayInfo()}";
    }

    // ---------------------------------------------------------------- settings pages the assistant may open
    static readonly HashSet<string> Pages = new() { "display", "sound", "bluetooth", "network-wifi", "network", "batterysaver", "nightlight", "personalization", "apps-volume", "windowsupdate", "privacy", "storagesense", "about", "notifications" };
    public static string OpenSettings(string page)
    {
        page = page.Trim().ToLowerInvariant().Replace("wifi", "network-wifi").Replace("network-network-wifi", "network-wifi");
        if (!Pages.Contains(page)) return $"I can open: {string.Join(", ", Pages)}.";
        Process.Start(new ProcessStartInfo("ms-settings:" + page) { UseShellExecute = true });
        return $"Opened {page} settings.";
    }

    // ---------------------------------------------------------------- to-dos
    public static string AddTodo(string text, string when)
    {
        text = (text ?? "").Trim();
        if (text == "") return "What should the to-do say?";
        long due = 0;
        if (!string.IsNullOrWhiteSpace(when))
        {
            var now = DateTime.Now;
            if (when.StartsWith("in ", StringComparison.OrdinalIgnoreCase) && int.TryParse(new string(when.Skip(3).TakeWhile(char.IsDigit).ToArray()), out var n))
                due = new DateTimeOffset(now.AddMinutes(when.Contains("hour", StringComparison.OrdinalIgnoreCase) ? n * 60 : n)).ToUnixTimeMilliseconds();
            else if (DateTime.TryParse(when, out var d))
            {
                if (d.Date == DateTime.MinValue.Date || d.Year < 2000) d = now.Date + d.TimeOfDay;      // "18:30" → today
                if (d < now.AddMinutes(-1) && d.Date == now.Date) d = d.AddDays(1);
                due = new DateTimeOffset(d).ToUnixTimeMilliseconds();
            }
        }
        Store.Update(d => d.todos.Add(new Todo { id = Guid.NewGuid().ToString("N")[..8], text = text.Length > 200 ? text[..200] : text, at = DateTimeOffset.Now.ToUnixTimeMilliseconds(), due = due }));
        Store.RaiseTodos();
        return due > 0 ? $"Added '{text}' for {DateTimeOffset.FromUnixTimeMilliseconds(due).LocalDateTime:ddd h:mm tt}." : $"Added '{text}' to your to-do list.";
    }
}
