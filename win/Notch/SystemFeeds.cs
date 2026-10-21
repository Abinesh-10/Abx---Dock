using System;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace AbxDock.Notch;

/// <summary>
/// Master volume through Core Audio: read, set, and a callback on every change (keyboard keys, mixer, other apps),
/// which is what lets the notch replace the Windows volume pop-up with its own HUD.
/// </summary>
public sealed class Volume : IDisposable
{
    public static readonly Guid Ours = Guid.NewGuid();       // marks changes we made ourselves (no HUD for those)
    IAudioEndpointVolume ep;
    Callback cb;
    string devId = "";
    float lastLevel = -1; bool lastMuted;
    public event Action<float, bool, bool> Changed;        // (level 0..1, muted, fromUs)

    public Volume() => Attach();

    void Attach()
    {
        try
        {
            var en = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
            Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out var dev));          // eRender, eMultimedia
            var iid = typeof(IAudioEndpointVolume).GUID;
            Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out var o));        // CLSCTX_ALL
            ep = (IAudioEndpointVolume)o;
            dev.GetId(out devId);
            cb = new Callback(this);
            ep.RegisterControlChangeNotify(cb);
        }
        catch { ep = null; }
    }

    public (float level, bool muted) Get()
    {
        if (ep == null) Attach();
        if (ep == null) return (0, false);
        try { ep.GetMasterVolumeLevelScalar(out var v); ep.GetMute(out var m); return (v, m); }
        catch { ep = null; return (0, false); }
    }

    public void Set(float level)
    {
        if (ep == null) Attach();
        try { var g = Ours; ep?.SetMasterVolumeLevelScalar(Math.Clamp(level, 0, 1), ref g); if (level > 0) ep?.SetMute(false, ref g); }
        catch { ep = null; }
    }

    /// <summary>The volume keys: 2% a press, like Windows. Reported as an outside change so the HUD shows.</summary>
    public void Step(int dir)
    {
        if (ep == null) Attach();
        try
        {
            var g = Guid.Empty;
            ep.GetMasterVolumeLevelScalar(out var v);
            var next = Math.Clamp(MathF.Round(v * 50 + dir) / 50, 0, 1);
            ep.SetMasterVolumeLevelScalar(next, ref g);
            ep.SetMute(false, ref g);
        }
        catch { ep = null; }
    }

    public void ToggleMute()
    {
        if (ep == null) Attach();
        try { var g = Guid.Empty; ep.GetMute(out var m); ep.SetMute(!m, ref g); } catch { ep = null; }
    }

    /// <summary>
    /// Keeps the notch exactly in step with Windows: Windows' change callback is the fast path, but it goes quiet when the
    /// output device changes (headphones, Bluetooth, a monitor's speakers) and can miss changes made by other apps. This
    /// runs a few times a second: it follows the current default device and reports any level or mute that differs from
    /// what was last reported.
    /// </summary>
    public void Poll()
    {
        try
        {
            var en = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
            string id = "";
            if (en.GetDefaultAudioEndpoint(0, 1, out var dev) == 0) dev.GetId(out id);
            if (id != devId) { Reattach(); }
            var (l, m) = Get();
            if (lastLevel < 0) { lastLevel = l; lastMuted = m; return; }
            if (Math.Abs(l - lastLevel) > 0.004f || m != lastMuted) { lastLevel = l; lastMuted = m; Changed?.Invoke(l, m, false); }
        }
        catch { }
    }
    void Note(float level, bool muted) { lastLevel = level; lastMuted = muted; }

    /// <summary>How loud the PC is playing right now (0..1), for a visualiser that moves with the music.</summary>
    public float Peak()
    {
        try
        {
            if (meter == null)
            {
                var en = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
                Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out var dev));
                var iid = typeof(IAudioMeterInformation).GUID;
                Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out var o));
                meter = (IAudioMeterInformation)o;
            }
            meter.GetPeakValue(out var p);
            return p;
        }
        catch { meter = null; return 0; }
    }
    IAudioMeterInformation meter;

    /// <summary>The default speakers changed (headphones in, etc.): reattach to the new ones.</summary>
    public void Reattach() { Dispose(); ep = null; meter = null; Attach(); }

    public void Dispose() { try { if (ep != null && cb != null) ep.UnregisterControlChangeNotify(cb); } catch { } }

    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioMeterInformation { void GetPeakValue(out float peak); }

    [ComVisible(true)]
    sealed class Callback : IAudioEndpointVolumeCallback
    {
        readonly Volume v;
        public Callback(Volume v) { this.v = v; }
        public int OnNotify(IntPtr data)
        {
            // AUDIO_VOLUME_NOTIFICATION_DATA: GUID context, BOOL muted, float master, ...
            var ctx = Marshal.PtrToStructure<Guid>(data);
            bool muted = Marshal.ReadInt32(data, 16) != 0;
            float level = BitConverter.Int32BitsToSingle(Marshal.ReadInt32(data, 20));
            v.Note(level, muted);
            v.Changed?.Invoke(level, muted, ctx == Ours);
            return 0;
        }
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object o);
        [PreserveSig] int OpenPropertyStore(int access, out IntPtr props);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }
    [ComImport, Guid("657804FA-D6AD-4496-8A60-352752AF4F89"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioEndpointVolumeCallback { [PreserveSig] int OnNotify(IntPtr data); }
    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioEndpointVolume
    {
        void RegisterControlChangeNotify(IAudioEndpointVolumeCallback cb);
        void UnregisterControlChangeNotify(IAudioEndpointVolumeCallback cb);
        void GetChannelCount(out uint n);
        void SetMasterVolumeLevel(float db, ref Guid ctx);
        void SetMasterVolumeLevelScalar(float level, ref Guid ctx);
        void GetMasterVolumeLevel(out float db);
        void GetMasterVolumeLevelScalar(out float level);
        void SetChannelVolumeLevel(uint ch, float db, ref Guid ctx);
        void SetChannelVolumeLevelScalar(uint ch, float level, ref Guid ctx);
        void GetChannelVolumeLevel(uint ch, out float db);
        void GetChannelVolumeLevelScalar(uint ch, out float level);
        void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
        void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
}

/// <summary>
/// Takes over the keyboard's volume keys so Windows' own volume pop-up never appears — the notch's HUD shows
/// instead. Only those three keys are touched; everything else passes straight through.
/// </summary>
public sealed class VolumeKeys : IDisposable
{
    const int WH_KEYBOARD_LL = 13, WM_KEYDOWN = 0x100, WM_SYSKEYDOWN = 0x104;
    const int VK_MUTE = 0xAD, VK_DOWN = 0xAE, VK_UP = 0xAF;
    delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);

    readonly Volume vol;
    readonly HookProc proc;           // kept alive while hooked
    IntPtr hook;

    public VolumeKeys(Volume v) { vol = v; proc = OnKey; }

    public bool On
    {
        get => hook != IntPtr.Zero;
        set
        {
            if (value == On) return;
            if (value) hook = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
            else { UnhookWindowsHookEx(hook); hook = IntPtr.Zero; }
        }
    }

    IntPtr OnKey(int code, IntPtr w, IntPtr l)
    {
        if (code >= 0)
        {
            int vk = Marshal.ReadInt32(l);
            if (vk is VK_MUTE or VK_DOWN or VK_UP)
            {
                int msg = (int)w;
                if (msg is WM_KEYDOWN or WM_SYSKEYDOWN)
                {
                    if (vk == VK_MUTE) vol.ToggleMute(); else vol.Step(vk == VK_UP ? 1 : -1);
                }
                return new IntPtr(1);                 // swallowed: Windows never sees it, so no system pop-up
            }
        }
        return CallNextHookEx(hook, code, w, l);
    }

    public void Dispose() => On = false;
}

/// <summary>Laptop battery: level and whether it's charging, polled cheaply, with an event when the charger goes in or out.</summary>
public static class Battery
{
    [StructLayout(LayoutKind.Sequential)] struct SYSTEM_POWER_STATUS { public byte ACLineStatus, BatteryFlag, BatteryLifePercent, SystemStatusFlag; public int BatteryLifeTime, BatteryFullLifeTime; }
    [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS s);

    public static (bool present, int level, bool plugged) Read()
    {
        GetSystemPowerStatus(out var s);
        bool present = s.BatteryFlag != 128 && s.BatteryFlag != 255;
        return (present, s.BatteryLifePercent == 255 ? 100 : s.BatteryLifePercent, s.ACLineStatus == 1);
    }
}

/// <summary>Brightness changes from the display driver (Fn keys, Action Center slider), so the HUD shows them too.</summary>
public sealed class BrightnessWatch : IDisposable
{
    System.Management.ManagementEventWatcher w;
    public event Action<int> Changed;
    public BrightnessWatch()
    {
        try
        {
            w = new System.Management.ManagementEventWatcher(new System.Management.ManagementScope(@"\\.\root\wmi"),
                new System.Management.EventQuery("SELECT * FROM WmiMonitorBrightnessEvent"));
            w.EventArrived += (_, e) => { try { Changed?.Invoke(Convert.ToInt32(e.NewEvent["Brightness"])); } catch { } };
            w.Start();
        }
        catch { w = null; }
    }
    public void Dispose() { try { w?.Stop(); w?.Dispose(); } catch { } }
}
