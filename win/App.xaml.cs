using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using AbxDock.Host;

namespace AbxDock;

public partial class App : Application
{
    static Mutex single;
    Tray tray;
    public static Notch.NotchHost Notch { get; private set; }
    static Notch.NotchController notchCtl;

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        single = new Mutex(true, "AbxDock.Singleton", out var first);
        if (!first)
        {
            // Started again by hand: the running one shows AbxHub (a start with Windows, "--background", stays quiet).
            if (!e.Args.Contains("--background")) try { EventWaitHandle.OpenExisting("AbxDock.ShowHub").Set(); } catch { }
            Shutdown();
            return;
        }
        var show = new EventWaitHandle(false, EventResetMode.AutoReset, "AbxDock.ShowHub");
        new Thread(() => { while (show.WaitOne()) Dispatcher.InvokeAsync(() => Hub.HubWindow.Open()); }) { IsBackground = true, Name = "abx-showhub" }.Start();

        try
        {
            await Apps.Load();
            Apps.Watch();
            await Media.Start();
            await Server.Start();
            Routines.Start();
            Automations.Start();
            Clip.LoadKept();
        }
        catch (Exception ex)
        {
            var busy = ex.ToString().Contains("address already in use", StringComparison.OrdinalIgnoreCase) || ex is System.IO.IOException;
            MessageBox.Show(busy ? $"AbxDock can't start: port {Server.HttpPort} is already in use.\n\nClose the old AbxDock host (node dev-host.mjs) and try again."
                                 : $"AbxDock couldn't start.\n\n{ex.Message}", "AbxDock", MessageBoxButton.OK, MessageBoxImage.Warning);
            Shutdown();
            return;
        }

        Usb.Start();
        Cast.LiveChanged += on => { if (on) Ui.Run(() => Hub.CastWindow.Open()); };            // the phone started mirroring: show it
        tray = new Tray();
        if (Store.D.island) ShowIsland(true);
        _ = Task.Run(Apps.Warm);

        // First run, or launched by hand: show how to connect. Started with Windows: stay quiet in the tray.
        if (!e.Args.Contains("--background"))
        {
            if (Store.D.tokens.Count == 0) ConnectWindow.Open();            // first run: how to connect
            else Hub.HubWindow.Open();                                      // launched by hand: AbxHub
        }
    }

    public static void CalendarChanged() { try { notchCtl?.CalendarChanged(); } catch { } }

    /// <summary>A setting changed from AbxHub. Returns false for a name or value that isn't a setting.</summary>
    public static bool SetPref(string k, System.Text.Json.JsonElement v)
    {
        try
        {
            bool B() => v.GetBoolean();
            switch (k)
            {
                case "island": ShowIsland(B()); return true;
                case "autostart": Tray.SetAutoStartOn(B()); return true;
                case "lockAway": Store.Update(d => d.pc.lockAway = B()); return true;
                case "clipKeep": Store.Update(d => d.pc.clipKeep = B()); Clip.Persist(); return true;
                case "callOnAlarm": Store.Update(d => d.pc.callOnAlarm = B()); return true;
                case "clipboard": Store.Update(d => d.pc.clipboard = B()); return true;
                case "clipHistory": Store.Update(d => d.pc.clipHistory = B()); if (!B()) Clip.Clear(); return true;
                case "music": case "calendar": case "mirror": case "stats": case "hud": case "notify": case "ring": case "fullscreen": case "todo": case "size":
                    if (notchCtl != null) notchCtl.SetPref(k, v); else AbxDock.Notch.NotchController.WritePref(k, v);
                    return true;
            }
        }
        catch { }
        return false;
    }

    public static void ShowIsland(bool on)
    {
        Store.Update(d => d.island = on);
        if (on && Notch == null)
        {
            Notch = new Notch.NotchHost();
            notchCtl = new Notch.NotchController(Notch);
        }
        else if (!on) { notchCtl?.Dispose(); notchCtl = null; Notch?.Dispose(); Notch = null; }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        tray?.Dispose();
        base.OnExit(e);
    }
}
