using System;
using System.Collections.Concurrent;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>A single STA thread for shell COM work (app list, icons). Keeps it off the input path entirely.</summary>
public sealed class StaWorker
{
    readonly BlockingCollection<Action> queue = new();
    public StaWorker(string name)
    {
        var t = new Thread(() => { foreach (var a in queue.GetConsumingEnumerable()) { try { a(); } catch { } } }) { IsBackground = true, Name = name };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
    }
    public Task<T> Run<T>(Func<T> f)
    {
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        queue.Add(() => { try { tcs.SetResult(f()); } catch (Exception e) { tcs.SetException(e); } });
        return tcs.Task;
    }
}

/// <summary>Win32 input, capture, icons and power. Input calls are cheap and run inline on the socket thread.</summary>
public static class Native
{
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool LockWorkStation();
    [DllImport("powrprof.dll")] static extern bool SetSuspendState(bool hibernate, bool forceCritical, bool disableWakeEvent);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
    [DllImport("gdi32.dll", EntryPoint = "GetObject")] static extern int GetObjectBm(IntPtr h, int count, out BITMAP bm);
    [DllImport("gdi32.dll", EntryPoint = "GetObject")] static extern int GetObjectDib(IntPtr h, int count, out DIBSECTION ds);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItemImageFactory f);

    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAP { public int type, width, height, widthBytes; public ushort planes, bitsPixel; public IntPtr bits; }
    [StructLayout(LayoutKind.Sequential)] struct BIH { public int size, width, height; public ushort planes, bitCount; public int compression, sizeImage, xppm, yppm, clrUsed, clrImportant; }
    [StructLayout(LayoutKind.Sequential)] struct DIBSECTION { public BITMAP bm; public BIH bmih; public uint bf0, bf1, bf2; public IntPtr section; public uint offset; }
    [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct MI { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KI ki; [FieldOffset(8)] public MI mi; }

    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr hbm); }

    // ---- keyboard & mouse ----
    public static void Key(byte vk, int state)        // 0 down, 1 up, 2 tap
    {
        if (state != 1) keybd_event(vk, 0, 0, UIntPtr.Zero);
        if (state != 0) keybd_event(vk, 0, 2, UIntPtr.Zero);
    }
    public static void Combo(byte[] keys)
    {
        foreach (var k in keys) keybd_event(k, 0, 0, UIntPtr.Zero);
        for (int i = keys.Length - 1; i >= 0; i--) keybd_event(keys[i], 0, 2, UIntPtr.Zero);
    }
    public static void Move(int dx, int dy) => mouse_event(0x0001, dx, dy, 0, UIntPtr.Zero);
    public static void Button(char b, char s)          // b: l|r|m   s: d|u|c
    {
        uint down = b == 'l' ? 0x0002u : b == 'r' ? 0x0008u : 0x0020u, up = down << 1;
        if (s != 'u') mouse_event(down, 0, 0, 0, UIntPtr.Zero);
        if (s != 'd') mouse_event(up, 0, 0, 0, UIntPtr.Zero);
    }
    public static void Wheel(int delta) => mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero);
    public static void HWheel(int delta) => mouse_event(0x1000, 0, 0, delta, UIntPtr.Zero);
    /// <summary>Puts the pointer at an exact screen pixel (the phone's screen view taps where the finger is).</summary>
    public static void MoveTo(int x, int y) => SetCursorPos(x, y);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    public static void Zoom(int delta)
    {
        keybd_event(0x11, 0, 0, UIntPtr.Zero);
        mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero);
        keybd_event(0x11, 0, 2, UIntPtr.Zero);
    }
    public static void Text(string s)
    {
        var arr = new INPUT[s.Length * 2];
        for (int i = 0; i < s.Length; i++)
        {
            arr[i * 2].type = 1; arr[i * 2].ki.scan = s[i]; arr[i * 2].ki.flags = 0x0004;                     // KEYEVENTF_UNICODE
            arr[i * 2 + 1].type = 1; arr[i * 2 + 1].ki.scan = s[i]; arr[i * 2 + 1].ki.flags = 0x0004 | 0x0002;
        }
        SendInput((uint)arr.Length, arr, Marshal.SizeOf<INPUT>());
    }

    // ---- power ----
    public static void Lock() => LockWorkStation();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    /// <summary>
    /// Sleep now. Asks Windows to suspend at once, then checks the system log: a real sleep writes "entering Modern Standby"
    /// (or the PC simply stops, and this call only returns after it wakes). Some Windows builds accept the request and do
    /// nothing; then the screen goes dark and the PC locks, so the button always does something, and the PC drops into
    /// low-power sleep by itself after its normal sleep timeout. Returns what happened, for the log.
    /// </summary>
    public static string Sleep()
    {
        var t0 = DateTime.Now.AddSeconds(-1);
        var started = Environment.TickCount64;
        try { SetSuspendState(false, true, false); } catch { }
        bool took = Environment.TickCount64 - started > 8000 || SleptSince(t0);          // blocked until wake, or the log says so
        if (took) return "suspend";
        LockWorkStation();
        SendMessage(new IntPtr(0xffff), 0x0112, new IntPtr(0xF170), new IntPtr(2));    // WM_SYSCOMMAND, SC_MONITORPOWER, off
        return "ignored-by-windows: locked and screen off";
    }

    static bool SleptSince(DateTime since)
    {
        try
        {
            System.Threading.Thread.Sleep(2500);
            var q = new System.Diagnostics.Eventing.Reader.EventLogQuery("System", System.Diagnostics.Eventing.Reader.PathType.LogName,
                $"*[System[Provider[@Name='Microsoft-Windows-Kernel-Power'] and (EventID=506 or EventID=42) and TimeCreated[@SystemTime>='{since.ToUniversalTime():o}']]]");
            using var r = new System.Diagnostics.Eventing.Reader.EventLogReader(q);
            return r.ReadEvent() != null;
        }
        catch { return false; }
    }

    // ---- icons ----
    /// <summary>High-resolution icon as PNG bytes (alpha kept, no shortcut arrow), or null.</summary>
    public static byte[] Icon(string path, int size, bool iconOnly = true)
    {
        var g = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
        if (SHCreateItemFromParsingName(path, IntPtr.Zero, ref g, out var f) != 0) return null;
        try
        {
            // BIGGERSIZEOK, plus ICONONLY for app icons; without it the shell gives real thumbnails (photos, videos, PDFs).
            if (f.GetImage(new SIZE { cx = size, cy = size }, iconOnly ? 0x1 | 0x4 : 0x1, out var h) != 0) return null;
            try
            {
                // Shell hands back DIB sections that are sometimes bottom-up (positive height); those get flipped.
                bool isDib = GetObjectDib(h, Marshal.SizeOf<DIBSECTION>(), out var ds) == Marshal.SizeOf<DIBSECTION>();
                var bm = ds.bm;
                if (!isDib) GetObjectBm(h, Marshal.SizeOf<BITMAP>(), out bm);
                using var src = new Bitmap(bm.width, bm.height, bm.widthBytes, PixelFormat.Format32bppPArgb, bm.bits);
                using var dst = new Bitmap(bm.width, bm.height, PixelFormat.Format32bppArgb);
                using (var gr = Graphics.FromImage(dst)) { gr.Clear(Color.Transparent); gr.DrawImage(src, 0, 0, bm.width, bm.height); }
                if (isDib && ds.bmih.height > 0) dst.RotateFlip(RotateFlipType.RotateNoneFlipY);
                using var ms = new MemoryStream();
                dst.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
            finally { DeleteObject(h); }
        }
        finally { Marshal.ReleaseComObject(f); }
    }

    /// <summary>For .lnk files: the .ico or target exe it points at gives a cleaner icon than the shortcut itself.</summary>
    public static string ResolveIconSource(string p)
    {
        if (!p.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase)) return p;
        try
        {
            dynamic sh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic s = sh.CreateShortcut(p);
            string il = ((string)s.IconLocation ?? "").Split(',')[0].Trim();
            if (il.EndsWith(".ico", StringComparison.OrdinalIgnoreCase) && File.Exists(il)) return il;
            string t = s.TargetPath;
            if (!string.IsNullOrEmpty(t) && File.Exists(t)) return t;
        }
        catch { }
        return p;
    }

    // ---- capture ----
    public static byte[] Screenshot()
    {
        var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
        using var bmp = new Bitmap(b.Width, b.Height);
        using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
        using var ms = new MemoryStream();
        bmp.Save(ms, ImageFormat.Png);
        return ms.ToArray();
    }

    /// <summary>Puts a PNG on the clipboard as both PNG (keeps transparency) and bitmap. Must run on the UI thread.</summary>
    public static void ClipboardImage(string file)
    {
        using var img = Image.FromFile(file);
        var ms = new MemoryStream();
        img.Save(ms, ImageFormat.Png);
        var d = new System.Windows.Forms.DataObject();
        d.SetData("PNG", ms);
        d.SetImage(img);
        System.Windows.Forms.Clipboard.SetDataObject(d, true);
    }

    // ---- built-in display brightness (WMI) ----
    static readonly object BrightGate = new();
    static readonly System.Management.ManagementScope Wmi = new(@"\\.\root\wmi");
    /// <summary>"+10" / "-10" steps, "=60" sets, "" reads. Returns the level, or -1 when the display has no software control.</summary>
    public static int Brightness(string change)
    {
        lock (BrightGate)
        {
            try
            {
                int cur = -1;
                using (var q = new System.Management.ManagementObjectSearcher(Wmi, new System.Management.ObjectQuery("SELECT CurrentBrightness FROM WmiMonitorBrightness")))
                    foreach (var o in q.Get()) { cur = Convert.ToInt32(o["CurrentBrightness"]); break; }
                if (cur < 0) return -1;
                if (string.IsNullOrEmpty(change)) return cur;
                int n = Math.Clamp(change[0] == '=' ? int.Parse(change[1..]) : cur + int.Parse(change), 0, 100);
                using (var q = new System.Management.ManagementObjectSearcher(Wmi, new System.Management.ObjectQuery("SELECT * FROM WmiMonitorBrightnessMethods")))
                    foreach (System.Management.ManagementObject m in q.Get()) { m.InvokeMethod("WmiSetBrightness", new object[] { (uint)1, (byte)n }); break; }
                return n;
            }
            catch { return -1; }
        }
    }
}
