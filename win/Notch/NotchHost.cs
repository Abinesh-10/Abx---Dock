using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Numerics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Threading;
using AbxDock.Host;
using Microsoft.Web.WebView2.Core;
using Windows.UI.Composition;
using Windows.UI.Composition.Desktop;
using WinRT;

namespace AbxDock.Notch;

/// <summary>
/// The notch window. A borderless, always-on-top Win32 window whose content is a WebView2 rendered straight into
/// the DWM compositor (visual hosting) — GPU-drawn, per-pixel transparent, and animated at the display's real
/// refresh rate (165 Hz on a 165 Hz panel). The window is click-through except over the notch itself.
/// </summary>
public sealed class NotchHost : IDisposable
{
    // ---- window geometry (DIPs). The surface is larger than the biggest notch so shadows and springs never clip. ----
    const int SurfaceW = 860, SurfaceH = 420;

    IntPtr hwnd;
    WndProc proc;                     // kept alive: the native window calls back into it
    double scale = 1;                 // physical px per DIP
    int left, top, widthPx, heightPx;
    IntPtr dqController;
    Compositor compositor;
    DesktopWindowTarget target;
    ContainerVisual root;
    CoreWebView2CompositionController cc;
    CoreWebView2Controller ctl;
    CoreWebView2 web;
    bool ready, tracking, clickThrough = true, hiddenForFullscreen;
    System.Drawing.RectangleF hit;    // where the notch currently is (CSS px), reported by the page
    readonly DispatcherTimer poll;
    readonly Dispatcher ui = Dispatcher.CurrentDispatcher;
    public DropTarget Drops { get; }

    public event Action<JsonElement> Message;

    public NotchHost()
    {
        Drops = new DropTarget(this);
        CreateWindow();
        poll = new DispatcherTimer(DispatcherPriority.Input) { Interval = TimeSpan.FromMilliseconds(16) };
        int n = 0;
        poll.Tick += (_, _) => { UpdateClickThrough(); if (++n % 60 == 0) { FullscreenCheck(); KeepOnTop(); }
            if (n % 3750 == 0) _ = web?.ExecuteScriptAsync("window.__heal && window.__heal(true)"); };
        _ = InitAsync();
    }

    // ---------------------------------------------------------------- window
    void CreateWindow()
    {
        proc = WindowProc;
        var wc = new WNDCLASSEX
        {
            cbSize = Marshal.SizeOf<WNDCLASSEX>(),
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(proc),
            hInstance = GetModuleHandle(null),
            lpszClassName = "AbxDockNotch",
            hCursor = LoadCursor(IntPtr.Zero, 32512),
        };
        RegisterClassEx(ref wc);
        // Click-through (LAYERED + TRANSPARENT) until the pointer is over the notch; never activates, never in Alt+Tab.
        const int exStyle = WS_EX_NOREDIRECTIONBITMAP | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT;
        hwnd = CreateWindowEx(exStyle, "AbxDockNotch", "AbxDock Notch", WS_POPUP, 0, 0, 100, 100, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
        SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
        Place();
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        Microsoft.Win32.SystemEvents.DisplaySettingsChanged += (_, _) => ui.InvokeAsync(() => { Place(); Resize(); Heal(); });
        // after unlocking or waking, the GPU may have dropped the island's picture: put the window back and make the page repaint
        Microsoft.Win32.SystemEvents.SessionSwitch += (_, e) => { if (e.Reason is Microsoft.Win32.SessionSwitchReason.SessionUnlock or Microsoft.Win32.SessionSwitchReason.ConsoleConnect or Microsoft.Win32.SessionSwitchReason.RemoteConnect) ui.InvokeAsync(async () => { await System.Threading.Tasks.Task.Delay(800); Place(); Resize(); Heal(); }); };
        Microsoft.Win32.SystemEvents.PowerModeChanged += (_, e) => { if (e.Mode == Microsoft.Win32.PowerModes.Resume) ui.InvokeAsync(async () => { await System.Threading.Tasks.Task.Delay(1500); Place(); Resize(); Heal(); }); };
    }

    /// <summary>Top-centre of the primary monitor, flush with its top edge.</summary>
    void Place()
    {
        var mon = MonitorFromPoint(new POINT { x = 0, y = 0 }, 1);
        var mi = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
        GetMonitorInfo(mon, ref mi);
        GetDpiForMonitor(mon, 0, out var dpiX, out _);
        scale = dpiX / 96.0;
        widthPx = (int)Math.Round(SurfaceW * scale); heightPx = (int)Math.Round(SurfaceH * scale);
        left = mi.rcMonitor.L + (mi.rcMonitor.R - mi.rcMonitor.L - widthPx) / 2;
        top = mi.rcMonitor.T;
        SetWindowPos(hwnd, HWND_TOPMOST, left, top, widthPx, heightPx, SWP_NOACTIVATE);
    }

    /// <summary>Makes the page reset its scroll and repaint (and re-shows the surface), curing a blank or shifted island.</summary>
    void Heal()
    {
        if (ctl == null || web == null) return;
        try { ctl.IsVisible = false; ctl.IsVisible = true; _ = web.ExecuteScriptAsync("window.__heal && window.__heal()"); } catch { }
    }

    void Resize()
    {
        if (ctl == null) return;
        ctl.RasterizationScale = scale;
        ctl.Bounds = new System.Drawing.Rectangle(0, 0, widthPx, heightPx);
    }

    // ---------------------------------------------------------------- composition + WebView2
    async Task InitAsync()
    {
        // Windows.UI.Composition needs a DispatcherQueue on this (UI) thread.
        var opts = new DispatcherQueueOptions { dwSize = Marshal.SizeOf<DispatcherQueueOptions>(), threadType = 2, apartmentType = 2 };
        CreateDispatcherQueueController(opts, out dqController);
        compositor = new Compositor();
        var interop = (ICompositorDesktopInterop)Marshal.GetObjectForIUnknown(((IWinRTObject)compositor).NativeObject.ThisPtr);
        Marshal.ThrowExceptionForHR(interop.CreateDesktopWindowTarget(hwnd, true, out var rawTarget));
        target = DesktopWindowTarget.FromAbi(rawTarget);
        root = compositor.CreateContainerVisual();
        root.RelativeSizeAdjustment = Vector2.One;
        target.Root = root;

        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.Data, "webview2"),
            new CoreWebView2EnvironmentOptions("--disable-features=msSmartScreenProtection --autoplay-policy=no-user-gesture-required"));
        cc = await env.CreateCoreWebView2CompositionControllerAsync(hwnd);
        ctl = cc;
        ctl.DefaultBackgroundColor = System.Drawing.Color.Transparent;
        ctl.ShouldDetectMonitorScaleChanges = false;
        // WebView2 wants the classic COM view of the visual, not the CsWinRT projection.
        cc.RootVisualTarget = Marshal.GetObjectForIUnknown(((IWinRTObject)root).NativeObject.ThisPtr);
        Resize();
        ctl.IsVisible = true;
        cc.CursorChanged += (_, _) => { if (!clickThrough) SetCursor(cc.Cursor); };

        web = ctl.CoreWebView2;
        var s = web.Settings;
        s.AreDefaultContextMenusEnabled = false;
        s.AreDevToolsEnabled = Environment.GetEnvironmentVariable("ABXDOCK_DEVTOOLS") == "1";
        s.IsStatusBarEnabled = false;
        s.IsZoomControlEnabled = false;
        s.IsPinchZoomEnabled = false;
        s.AreBrowserAcceleratorKeysEnabled = false;
        s.IsSwipeNavigationEnabled = false;
        web.SetVirtualHostNameToFolderMapping("abx.local", Paths.Web, CoreWebView2HostResourceAccessKind.Allow);
        // Camera mirror: only this page, only the camera.
        web.PermissionRequested += (_, e) =>
        {
            if (e.Uri.StartsWith("https://abx.local/") && e.PermissionKind is CoreWebView2PermissionKind.Camera)
                e.State = CoreWebView2PermissionState.Allow;
            else e.State = CoreWebView2PermissionState.Deny;
        };
        web.WebMessageReceived += (_, e) =>
        {
            try
            {
                var m = JsonDocument.Parse(e.WebMessageAsJson).RootElement;
                var t = m.GetProperty("t").GetString();
                if (t == "ready") { ready = true; Ready?.Invoke(); }
                else if (t == "hit") hit = new System.Drawing.RectangleF((float)m.GetProperty("x").GetDouble(), (float)m.GetProperty("y").GetDouble(), (float)m.GetProperty("w").GetDouble(), (float)m.GetProperty("h").GetDouble());
                else Message?.Invoke(m);
            }
            catch { }
        };
        // if the browser process dies or the renderer hangs, the island comes back by itself
        web.ProcessFailed += (_, e) => ui.InvokeAsync(() => { try { web.Reload(); } catch { } });
        web.Navigate("https://abx.local/island/index.html");
        // Drag-and-drop needs OLE on this thread (not just COM); without it Windows refuses the drop target.
        OleInitialize(IntPtr.Zero);
        var hr = RegisterDragDrop(hwnd, Drops);
        if (hr != 0) Log($"RegisterDragDrop failed 0x{hr:X8}");
        poll.Start();
    }

    public event Action Ready;
    public bool IsReady => ready;
    internal static void Log(string s)
    {
        try
        {
            var f = Path.Combine(Paths.Data, "notch.log");
            if (File.Exists(f) && new FileInfo(f).Length > 300_000) File.Delete(f);        // never grows without end
            File.AppendAllText(f, $"{DateTime.Now:HH:mm:ss.fff} {s}\n");
        }
        catch { }
    }
    /// <summary>Hide while a game or video is fullscreen (a setting).</summary>
    public bool StepAside { get; set; } = true;
    /// <summary>On screen right now (not stepped aside for fullscreen).</summary>
    public bool Showing => !hiddenForFullscreen;

    public void Post(object o)
    {
        if (!ready) return;
        try { web.PostWebMessageAsJson(JsonSerializer.Serialize(o)); } catch { }
    }

    // ---------------------------------------------------------------- input
    /// <summary>Click-through everywhere except over the notch (and while a button is held there).</summary>
    void UpdateClickThrough()
    {
        if (hiddenForFullscreen) return;
        GetCursorPos(out var p);
        float x = (float)((p.x - left) / scale), y = (float)((p.y - top) / scale);
        bool over = hit.Width > 0 && x >= hit.X && x <= hit.Right && y >= hit.Y && y <= hit.Bottom;
        bool want = !over && GetCapture() != hwnd;
        if (want == clickThrough) return;
        clickThrough = want;
        var ex = GetWindowLong(hwnd, GWL_EXSTYLE);
        SetWindowLong(hwnd, GWL_EXSTYLE, want ? ex | WS_EX_TRANSPARENT : ex & ~WS_EX_TRANSPARENT);
        if (want) cc?.SendMouseInput(CoreWebView2MouseEventKind.Leave, CoreWebView2MouseEventVirtualKeys.None, 0, new System.Drawing.Point());
        // The pointer is already resting on the notch (flicked to the top edge and stopped): Windows won't send a
        // move until it moves again, so tell the page it's there now — otherwise hover would never open it.
        else cc?.SendMouseInput(CoreWebView2MouseEventKind.Move, CoreWebView2MouseEventVirtualKeys.None, 0, new System.Drawing.Point(p.x - left, p.y - top));
    }

    IntPtr WindowProc(IntPtr h, uint msg, IntPtr w, IntPtr l)
    {
        if (cc != null)
        {
            switch (msg)
            {
                case WM_MOUSEMOVE:
                    if (!tracking) { var t = new TRACKMOUSEEVENT { cbSize = Marshal.SizeOf<TRACKMOUSEEVENT>(), dwFlags = TME_LEAVE, hwndTrack = h }; TrackMouseEvent(ref t); tracking = true; }
                    Mouse(CoreWebView2MouseEventKind.Move, w, l, 0); return IntPtr.Zero;
                case WM_LBUTTONDOWN: SetCapture(h); Mouse(CoreWebView2MouseEventKind.LeftButtonDown, w, l, 0); return IntPtr.Zero;
                case WM_LBUTTONUP: ReleaseCapture(); Mouse(CoreWebView2MouseEventKind.LeftButtonUp, w, l, 0); return IntPtr.Zero;
                case WM_LBUTTONDBLCLK: Mouse(CoreWebView2MouseEventKind.LeftButtonDoubleClick, w, l, 0); return IntPtr.Zero;
                case WM_RBUTTONDOWN: Mouse(CoreWebView2MouseEventKind.RightButtonDown, w, l, 0); return IntPtr.Zero;
                case WM_RBUTTONUP: Mouse(CoreWebView2MouseEventKind.RightButtonUp, w, l, 0); return IntPtr.Zero;
                case WM_MBUTTONDOWN: Mouse(CoreWebView2MouseEventKind.MiddleButtonDown, w, l, 0); return IntPtr.Zero;
                case WM_MBUTTONUP: Mouse(CoreWebView2MouseEventKind.MiddleButtonUp, w, l, 0); return IntPtr.Zero;
                case WM_MOUSEWHEEL:
                case WM_MOUSEHWHEEL:
                    {
                        var pt = new POINT { x = (short)(l.ToInt64() & 0xFFFF), y = (short)((l.ToInt64() >> 16) & 0xFFFF) };
                        ScreenToClient(h, ref pt);
                        var delta = (uint)(short)((w.ToInt64() >> 16) & 0xFFFF);
                        cc.SendMouseInput(msg == WM_MOUSEWHEEL ? CoreWebView2MouseEventKind.Wheel : CoreWebView2MouseEventKind.HorizontalWheel,
                            (CoreWebView2MouseEventVirtualKeys)(w.ToInt64() & 0xFFFF), delta, new System.Drawing.Point(pt.x, pt.y));
                        return IntPtr.Zero;
                    }
                case WM_MOUSELEAVE:
                    tracking = false;
                    cc.SendMouseInput(CoreWebView2MouseEventKind.Leave, CoreWebView2MouseEventVirtualKeys.None, 0, new System.Drawing.Point());
                    return IntPtr.Zero;
                case WM_SETCURSOR:
                    if ((l.ToInt64() & 0xFFFF) == 1) { SetCursor(cc.Cursor); return new IntPtr(1); }   // HTCLIENT
                    break;
                case WM_MOUSEACTIVATE:
                    return new IntPtr(typing ? 1 : 3);                                                       // MA_ACTIVATE while typing, else MA_NOACTIVATE
            }
        }
        return DefWindowProc(h, msg, w, l);
    }

    void Mouse(CoreWebView2MouseEventKind kind, IntPtr w, IntPtr l, uint data)
    {
        var x = (short)(l.ToInt64() & 0xFFFF); var y = (short)((l.ToInt64() >> 16) & 0xFFFF);
        cc.SendMouseInput(kind, (CoreWebView2MouseEventVirtualKeys)(w.ToInt64() & 0xFFFF), data, new System.Drawing.Point(x, y));
    }

    // ---------------------------------------------------------------- typing (replies)
    IntPtr beforeKeyboard;
    /// <summary>
    /// The notch normally never takes focus. To type a reply it briefly becomes a normal window that can hold the
    /// keyboard; afterwards it steps back and returns focus to whatever was in front before.
    /// </summary>
    public void Keyboard(bool on)
    {
        var ex = GetWindowLong(hwnd, GWL_EXSTYLE);
        if (on)
        {
            if (typing) return;
            typing = true;
            beforeKeyboard = GetForegroundWindow();
            SetWindowLong(hwnd, GWL_EXSTYLE, ex & ~WS_EX_NOACTIVATE);
            SetForegroundWindow(hwnd);
            try { ctl?.MoveFocus(CoreWebView2MoveFocusReason.Programmatic); } catch { }
        }
        else
        {
            if (!typing) return;
            typing = false;
            SetWindowLong(hwnd, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE);
            if (GetForegroundWindow() == hwnd && beforeKeyboard != IntPtr.Zero && IsWindow(beforeKeyboard)) SetForegroundWindow(beforeKeyboard);
        }
    }
    bool typing;

    /// <summary>Screen pixel → page CSS pixel (for drag-and-drop feedback).</summary>
    internal (double x, double y) ToPage(int sx, int sy) => ((sx - left) / scale, (sy - top) / scale);
    internal bool OverNotch(int sx, int sy) { var (x, y) = ToPage(sx, sy); return hit.Contains((float)x, (float)y); }

    // ---------------------------------------------------------------- housekeeping
    void KeepOnTop() { if (!hiddenForFullscreen) SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }

    /// <summary>Steps aside while a game or video is fullscreen (not merely maximized) on this monitor.</summary>
    void FullscreenCheck()
    {
        var fg = GetForegroundWindow();
        bool full = false;
        if (StepAside && fg != IntPtr.Zero && fg != hwnd && !IsZoomed(fg) && GetWindowRect(fg, out var r))
        {
            var cls = new System.Text.StringBuilder(64);
            GetClassName(fg, cls, 64);
            if (cls.ToString() is not ("Progman" or "WorkerW" or "Shell_TrayWnd"))
            {
                var mi = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
                if (GetMonitorInfo(MonitorFromWindow(fg, 2), ref mi))
                    full = r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B;
            }
        }
        if (full == hiddenForFullscreen) return;
        hiddenForFullscreen = full;
        ShowWindow(hwnd, full ? SW_HIDE : SW_SHOWNOACTIVATE);
    }

    public void Dispose()
    {
        poll.Stop();
        try { RevokeDragDrop(hwnd); } catch { }
        try { ctl?.Close(); } catch { }
        if (hwnd != IntPtr.Zero) DestroyWindow(hwnd);
        hwnd = IntPtr.Zero;
    }

    // ---------------------------------------------------------------- interop
    [ComImport, Guid("29E691FA-4567-4DCA-B319-D0F207EB6807"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICompositorDesktopInterop
    {
        [PreserveSig] int CreateDesktopWindowTarget(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool isTopmost, out IntPtr target);
        [PreserveSig] int EnsureOnThread(uint threadId);
    }
    [StructLayout(LayoutKind.Sequential)] struct DispatcherQueueOptions { public int dwSize, threadType, apartmentType; }
    [DllImport("CoreMessaging.dll")] static extern int CreateDispatcherQueueController(DispatcherQueueOptions options, out IntPtr controller);

    delegate IntPtr WndProc(IntPtr h, uint m, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASSEX { public int cbSize; public uint style; public IntPtr lpfnWndProc; public int cbClsExtra, cbWndExtra; public IntPtr hInstance, hIcon, hCursor, hbrBackground; public string lpszMenuName, lpszClassName; public IntPtr hIconSm; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
    [StructLayout(LayoutKind.Sequential)] struct TRACKMOUSEEVENT { public int cbSize; public uint dwFlags; public IntPtr hwndTrack; public uint dwHoverTime; }

    const int WS_POPUP = unchecked((int)0x80000000);
    const int WS_EX_TOPMOST = 0x8, WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80, WS_EX_LAYERED = 0x80000, WS_EX_NOREDIRECTIONBITMAP = 0x200000, WS_EX_NOACTIVATE = 0x08000000;
    const int GWL_EXSTYLE = -20, SW_HIDE = 0, SW_SHOWNOACTIVATE = 4;
    const uint LWA_ALPHA = 2, TME_LEAVE = 2;
    const uint SWP_NOSIZE = 1, SWP_NOMOVE = 2, SWP_NOACTIVATE = 0x10;
    static readonly IntPtr HWND_TOPMOST = new(-1);
    const uint WM_SETCURSOR = 0x20, WM_MOUSEACTIVATE = 0x21, WM_MOUSEMOVE = 0x200, WM_LBUTTONDOWN = 0x201, WM_LBUTTONUP = 0x202, WM_LBUTTONDBLCLK = 0x203,
        WM_RBUTTONDOWN = 0x204, WM_RBUTTONUP = 0x205, WM_MBUTTONDOWN = 0x207, WM_MBUTTONUP = 0x208, WM_MOUSEWHEEL = 0x20A, WM_MOUSEHWHEEL = 0x20E, WM_MOUSELEAVE = 0x2A3;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassEx(ref WNDCLASSEX wc);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string name, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr DefWindowProc(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int i, int v);
    [DllImport("user32.dll")] static extern IntPtr LoadCursor(IntPtr inst, int id);
    [DllImport("user32.dll")] static extern IntPtr SetCursor(IntPtr c);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern IntPtr SetCapture(IntPtr h);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr GetCapture();
    [DllImport("user32.dll")] static extern bool TrackMouseEvent(ref TRACKMOUSEEVENT t);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT p, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr m, int type, out uint x, out uint y);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("ole32.dll")] static extern int OleInitialize(IntPtr reserved);
    [DllImport("ole32.dll")] static extern int RegisterDragDrop(IntPtr h, IOleDropTarget t);
    [DllImport("ole32.dll")] static extern int RevokeDragDrop(IntPtr h);
}
