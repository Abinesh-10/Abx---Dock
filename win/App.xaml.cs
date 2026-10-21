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
        if (!first) { Shutdown(); return; }

        try
        {
            await Apps.Load();
            await Media.Start();
            await Server.Start();
            Routines.Start();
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
        tray = new Tray();
        if (Store.D.island) ShowIsland(true);
        _ = Task.Run(Apps.Warm);

        // First run, or launched by hand: show how to connect. Started with Windows: stay quiet in the tray.
        if (!e.Args.Contains("--background") && (Store.D.tokens.Count == 0 || e.Args.Length == 0)) ConnectWindow.Open();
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
