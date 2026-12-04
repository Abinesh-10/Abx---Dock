using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Automation;

namespace AbxDock.Host;

/// <summary>One window as the phone sees it.</summary>
public sealed record WinInfo(string h, string title, string app, string exe, bool min, bool max, bool fg, bool browser);

/// <summary>
/// The PC's open windows — the same set Alt+Tab shows — matched to the apps in the dock, with the controls the phone
/// needs: switch to, minimise, maximise, full screen, close. Chromium browsers (Chrome, Edge, Brave, Comet, …) also
/// expose their tabs, read from the browser's own tab strip through UI Automation, so single tabs can be switched or closed.
/// </summary>
public static class Wins
{
    static readonly HashSet<string> Browsers = new(StringComparer.OrdinalIgnoreCase) { "chrome", "msedge", "brave", "comet", "opera", "vivaldi", "arc", "chromium", "thorium" };
    static Dictionary<string, string> exeToApp = new(StringComparer.OrdinalIgnoreCase), aumidToApp = new(StringComparer.OrdinalIgnoreCase), nameToApp = new(StringComparer.OrdinalIgnoreCase);
    static readonly int Me = Environment.ProcessId;

    /// <summary>Rebuilt after the app list loads: program path, app id and name → dock app.</summary>
    public static void Index(IEnumerable<(AppEntry app, string target)> apps)
    {
        var e = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var a = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var n = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (app, target) in apps)
        {
            if (app.cat is "other" or "system") continue;
            a.TryAdd(app.appid, app.id);
            n.TryAdd(app.name, app.id);
            if (!string.IsNullOrEmpty(target) && target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) e.TryAdd(target, app.id);
        }
        exeToApp = e; aumidToApp = a; nameToApp = n;
    }

    // ---------------------------------------------------------------- listing
    public static List<WinInfo> List()
    {
        var outp = new List<WinInfo>();
        var fg = GetForegroundWindow();
        EnumWindows((h, _) =>
        {
            if (!IsAppWindow(h)) return true;
            GetWindowThreadProcessId(h, out var pid);
            if (pid == Me) return true;
            var title = Title(h);
            if (title.Length == 0) return true;
            var exe = ExePath(pid);
            var name = Path.GetFileNameWithoutExtension(exe);
            if (name.Equals("explorer", StringComparison.OrdinalIgnoreCase) && Class(h) != "CabinetWClass") return true;
            var app = Match(h, exe, title);
            var style = GetWindowLong(h, GWL_STYLE);
            outp.Add(new WinInfo(h.ToInt64().ToString(), title, app, name, IsIconic(h), (style & WS_MAXIMIZE) != 0, h == fg, Browsers.Contains(name)));
            return true;
        }, IntPtr.Zero);
        return outp;
    }

    /// <summary>The program behind a window (for its icon when it isn't a dock app).</summary>
    public static string ExeOf(string handle)
    {
        if (!long.TryParse(handle, out var v) || !IsWindow(new IntPtr(v))) return null;
        GetWindowThreadProcessId(new IntPtr(v), out var pid);
        return ExePath(pid);
    }

    /// <summary>The dock apps that have a window open right now (the green dot).</summary>
    public static string[] RunningApps() => List().Select(w => w.app).Where(a => a != null).Distinct().ToArray();

    static string Match(IntPtr h, string exe, string title)
    {
        var aumid = Aumid(h);
        if (aumid != null && aumidToApp.TryGetValue(aumid, out var id)) return id;
        if (aumid != null && aumid.Contains('.') && aumidToApp.TryGetValue(aumid.Split('.')[0], out id)) return id;  // "Chrome.Profile1"
        if (exe != "" && exeToApp.TryGetValue(exe, out id)) return id;
        if (Path.GetFileNameWithoutExtension(exe).Equals("explorer", StringComparison.OrdinalIgnoreCase) && aumidToApp.TryGetValue("Microsoft.Windows.Explorer", out id)) return id;
        // Games and odd launchers: the window carries the game's own name.
        if (nameToApp.TryGetValue(title, out id)) return id;
        var d = descriptions.GetOrAdd(exe, Describe);                       // read from the file once, not every five seconds
        if (d != "" && nameToApp.TryGetValue(d, out id)) return id;
        return null;
    }

    static readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> descriptions = new(StringComparer.OrdinalIgnoreCase);
    static string Describe(string exe) { try { return FileVersionInfo.GetVersionInfo(exe).FileDescription ?? ""; } catch { return ""; } }

    /// <summary>Alt+Tab rules: visible, not owned, not a tool window, not cloaked (other desktops, suspended apps).</summary>
    static bool IsAppWindow(IntPtr h)
    {
        if (!IsWindowVisible(h) || GetWindow(h, GW_OWNER) != IntPtr.Zero) return false;
        var ex = GetWindowLong(h, GWL_EXSTYLE);
        if ((ex & WS_EX_TOOLWINDOW) != 0 && (ex & WS_EX_APPWINDOW) == 0) return false;
        if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out int cloaked, 4) == 0 && cloaked != 0) return false;
        return true;
    }

    // ---------------------------------------------------------------- window actions
    public static bool Act(string handle, string action)
    {
        if (!long.TryParse(handle, out var v)) return false;
        var h = new IntPtr(v);
        if (!IsWindow(h) || !IsAppWindow(h)) return false;
        switch (action)
        {
            case "focus": Focus(h); return true;
            case "min": ShowWindow(h, SW_MINIMIZE); return true;
            case "max": Focus(h); ShowWindow(h, (GetWindowLong(h, GWL_STYLE) & WS_MAXIMIZE) != 0 ? SW_RESTORE : SW_MAXIMIZE); return true;
            case "full":                                                                                       // F11: the app's own full screen
                Focus(h);
                for (int i = 0; i < 10 && GetForegroundWindow() != h; i++) System.Threading.Thread.Sleep(30);
                if (GetForegroundWindow() != h) return false;                                                 // never press F11 in the wrong app
                Native.Key(0x7A, 2);
                return true;
            case "close": PostMessage(h, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); return true;                   // the app can still ask to save
        }
        return false;
    }

    /// <summary>Brings a window forward even though AbxDock isn't the foreground app (Windows normally refuses that).</summary>
    static void Focus(IntPtr h)
    {
        if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
        SwitchToThisWindow(h, true);                        // the Alt+Tab path: allowed even when AbxDock isn't in front
        SetForegroundWindow(h);
    }

    // ---------------------------------------------------------------- browser tabs
    public sealed record TabInfo(int i, string title, bool sel);

    public static Task<List<TabInfo>> Tabs(string handle) => Task.Run(() =>
    {
        var list = new List<TabInfo>();
        var items = TabItems(handle);
        for (int i = 0; i < items.Count; i++)
        {
            bool sel = false;
            try { sel = items[i].TryGetCurrentPattern(SelectionItemPattern.Pattern, out var p) && ((SelectionItemPattern)p).Current.IsSelected; } catch { }
            list.Add(new TabInfo(i, Clean(items[i].Current.Name), sel));
        }
        return list;
    });

    public static Task<bool> TabAct(string handle, int index, string action) => Task.Run(() =>
    {
        var items = TabItems(handle);
        if (index < 0 || index >= items.Count) return false;
        var tab = items[index];
        if (action == "close")
        {
            // Chrome and Edge give each tab its own close button: pressing it closes exactly that tab, in the background.
            var close = tab.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            if (close != null && close.TryGetCurrentPattern(InvokePattern.Pattern, out var ip)) { ((InvokePattern)ip).Invoke(); return true; }
            return CloseByKeyboard(handle, items, tab);
        }
        if (action == "select")
        {
            if (long.TryParse(handle, out var v)) Focus(new IntPtr(v));
            if (tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var sp)) { ((SelectionItemPattern)sp).Select(); return true; }
            if (tab.TryGetCurrentPattern(InvokePattern.Pattern, out var ip)) { ((InvokePattern)ip).Invoke(); return true; }
        }
        return false;
    });

    /// <summary>
    /// Browsers without per-tab close buttons (Comet): bring the window forward, select the tab, Ctrl+W — then put back
    /// the tab and the window that were in front before. The keystroke is only sent once that browser really is the
    /// foreground window, so it can never land in another app.
    /// </summary>
    static bool CloseByKeyboard(string handle, List<AutomationElement> items, AutomationElement tab)
    {
        if (!long.TryParse(handle, out var v)) return false;
        var h = new IntPtr(v);
        var before = GetForegroundWindow();
        string keep = null;
        foreach (var t in items)
            try { if (t.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var p) && ((SelectionItemPattern)p).Current.IsSelected && !Equals(t, tab)) keep = t.Current.Name; } catch { }

        Focus(h);
        for (int i = 0; i < 10 && GetForegroundWindow() != h; i++) System.Threading.Thread.Sleep(30);
        if (GetForegroundWindow() != h) return false;
        try { if (tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var sp)) ((SelectionItemPattern)sp).Select(); else return false; } catch { return false; }
        System.Threading.Thread.Sleep(140);
        if (GetForegroundWindow() != h) return false;
        Native.Combo(new byte[] { 0x11, 0x57 });            // Ctrl+W
        System.Threading.Thread.Sleep(180);

        if (keep != null)
            foreach (var t in TabItems(handle))
                try { if (t.Current.Name == keep && t.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var p)) { ((SelectionItemPattern)p).Select(); break; } } catch { }
        if (before != h && before != IntPtr.Zero && IsWindow(before)) { SwitchToThisWindow(before, true); SetForegroundWindow(before); }
        return true;
    }

    /// <summary>The tab strip's tabs, found by walking the browser's window chrome (never the web page, which can be huge).</summary>
    static List<AutomationElement> TabItems(string handle)
    {
        var outp = new List<AutomationElement>();
        if (!long.TryParse(handle, out var v)) return outp;
        AutomationElement root;
        try { root = AutomationElement.FromHandle(new IntPtr(v)); } catch { return outp; }
        var walker = TreeWalker.ControlViewWalker;
        var queue = new Queue<(AutomationElement el, int depth)>();
        queue.Enqueue((root, 0));
        int visited = 0;
        while (queue.Count > 0 && visited < 4000)
        {
            var (el, depth) = queue.Dequeue();
            visited++;
            ControlType ct;
            try { ct = el.Current.ControlType; } catch { continue; }
            if (ct == ControlType.Document) continue;                                   // page content: skip entirely
            if (ct == ControlType.Tab)
            {
                var tabs = el.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem));
                if (tabs.Count > 0) { foreach (AutomationElement t in tabs) outp.Add(t); return outp; }
            }
            if (depth >= 14) continue;
            try
            {
                for (var c = walker.GetFirstChild(el); c != null; c = walker.GetNextSibling(c)) queue.Enqueue((c, depth + 1));
            }
            catch { }
        }
        return outp;
    }

    // "(156) WhatsApp - Audio playing" → "(156) WhatsApp"
    static string Clean(string s) => System.Text.RegularExpressions.Regex.Replace(s ?? "", @" - Memory usage - [\d.,]+ [KMG]B$", "").Replace(" - Audio playing", "").Replace(" - Audio muted", "").Replace(" - Network error", "").Trim();

    // ---------------------------------------------------------------- native bits
    static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString().Trim(); }
    static string Class(IntPtr h) { var sb = new StringBuilder(128); GetClassName(h, sb, 128); return sb.ToString(); }

    static readonly Dictionary<uint, string> ExeCache = new();
    static string ExePath(uint pid)
    {
        lock (ExeCache) if (ExeCache.TryGetValue(pid, out var c)) return c;
        string path = "";
        var p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (p != IntPtr.Zero)
        {
            var sb = new StringBuilder(1024); int n = sb.Capacity;
            if (QueryFullProcessImageName(p, 0, sb, ref n)) path = sb.ToString();
            CloseHandle(p);
        }
        lock (ExeCache) { if (ExeCache.Count > 512) ExeCache.Clear(); ExeCache[pid] = path; }
        return path;
    }

    /// <summary>The window's AppUserModelID (store apps, and desktop apps that set one, like Chrome).</summary>
    static string Aumid(IntPtr h)
    {
        var iid = typeof(IPropertyStore).GUID;
        if (SHGetPropertyStoreForWindow(h, ref iid, out var store) != 0 || store == null) return null;
        try
        {
            var key = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
            var pv = new PROPVARIANT();
            if (store.GetValue(ref key, out pv) != 0) return null;
            try { return pv.vt == 31 ? Marshal.PtrToStringUni(pv.p) : null; }
            finally { PropVariantClear(ref pv); }
        }
        finally { Marshal.ReleaseComObject(store); }
    }

    [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public uint pid; }
    [StructLayout(LayoutKind.Sequential)] struct PROPVARIANT { public ushort vt, r1, r2, r3; public IntPtr p; public IntPtr p2; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint n);
        [PreserveSig] int GetAt(uint i, out PROPERTYKEY k);
        [PreserveSig] int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
    }

    delegate bool EnumProc(IntPtr h, IntPtr l);
    const int GWL_STYLE = -16, GWL_EXSTYLE = -20, WS_MAXIMIZE = 0x01000000, WS_EX_TOOLWINDOW = 0x80, WS_EX_APPWINDOW = 0x40000;
    const uint GW_OWNER = 4, DWMWA_CLOAKED = 14, WM_CLOSE = 0x10, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const int SW_MAXIMIZE = 3, SW_MINIMIZE = 6, SW_RESTORE = 9;
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc fn, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool altTab);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, uint attr, out int v, int size);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, int flags, StringBuilder s, ref int n);
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT v);
}
