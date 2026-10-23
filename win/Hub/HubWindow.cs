using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using AbxDock.Host;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace AbxDock.Hub;

/// <summary>
/// AbxHub: the one window where everything beyond a glance lives — devices, clipboard history, files, phone apps,
/// reminders and all settings. It is a page (web/hub) shown in WebView2, inside this same app: no separate program.
/// The page talks to this PC's own server over loopback with a key that only this process knows.
/// </summary>
public sealed class HubWindow : Window
{
    static HubWindow current;

    /// <summary>Shows AbxHub (or brings it forward). <paramref name="page"/> picks a section: devices, clipboard, files, phone, reminders, settings.</summary>
    public static void Open(string page = null)
    {
        if (current == null)
        {
            current = new HubWindow();
            current.Closed += (_, _) => current = null;
            current.Show();
        }
        if (current.WindowState == WindowState.Minimized) current.WindowState = WindowState.Normal;
        current.Activate();
        if (page != null) current.Go(page);
    }

    readonly WebView2 web = new();
    static readonly Color Ink = Color.FromRgb(0x0b, 0x0b, 0x0a);

    HubWindow()
    {
        Title = "AbxHub";
        Width = 1220; Height = 800; MinWidth = 1000; MinHeight = 660;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Ink);
        UseLayoutRounding = true;
        try { Icon = System.Windows.Media.Imaging.BitmapFrame.Create(new Uri("pack://application:,,,/abxdock.ico")); } catch { }
        web.DefaultBackgroundColor = System.Drawing.Color.FromArgb(0x0b, 0x0b, 0x0a);
        Content = web;
        SourceInitialized += (_, _) => Chrome();
        Loaded += async (_, _) => await Init();
    }

    /// <summary>Dark title bar in the page's own colour, so the window reads as one surface (Windows 11; harmless elsewhere).</summary>
    void Chrome()
    {
        var h = new WindowInteropHelper(this).Handle;
        int on = 1, caption = 0x000a0b0b, text = 0x00ece1f2, border = 0x000a0b0b;
        DwmSetWindowAttribute(h, 20, ref on, 4);              // immersive dark mode
        DwmSetWindowAttribute(h, 35, ref caption, 4);         // title bar colour (BGR)
        DwmSetWindowAttribute(h, 36, ref text, 4);            // title text colour
        DwmSetWindowAttribute(h, 34, ref border, 4);          // border colour
    }

    string pending;
    async Task Init()
    {
        try
        {
            // The same WebView2 profile folder and options as the notch, so both share one browser process.
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.Data, "webview2"),
                new CoreWebView2EnvironmentOptions("--disable-features=msSmartScreenProtection --autoplay-policy=no-user-gesture-required"));
            await web.EnsureCoreWebView2Async(env);
            var s = web.CoreWebView2.Settings;
            s.AreDevToolsEnabled = false; s.AreDefaultContextMenusEnabled = false; s.IsStatusBarEnabled = false;
            s.IsZoomControlEnabled = false; s.AreBrowserAcceleratorKeysEnabled = false; s.IsPasswordAutosaveEnabled = false; s.IsGeneralAutofillEnabled = false;
            await web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync($"window.ABX = {{ token: '{Server.LocalToken}' }};");
            // Links in the page open in the normal browser; the window itself never leaves the Hub.
            web.CoreWebView2.NavigationStarting += (_, e) =>
            {
                if (e.Uri.StartsWith($"http://127.0.0.1:{Server.HttpPort}/hub/", StringComparison.OrdinalIgnoreCase)) return;
                e.Cancel = true;
                if (e.Uri.StartsWith("http", StringComparison.OrdinalIgnoreCase)) External(e.Uri);
            };
            web.CoreWebView2.NewWindowRequested += (_, e) => { e.Handled = true; External(e.Uri); };
            web.CoreWebView2.WebMessageReceived += (_, e) => OnMessage(e.TryGetWebMessageAsString());
            web.CoreWebView2.NavigationCompleted += (_, e) => Server.Diag($"hub page: {(e.IsSuccess ? "loaded" : "failed " + e.WebErrorStatus)}");
            web.CoreWebView2.ProcessFailed += (_, _) => Ui.Run(() => { try { web.Reload(); } catch { } });
            web.Source = new Uri($"http://127.0.0.1:{Server.HttpPort}/hub/index.html" + (pending != null ? "#" + pending : ""));
        }
        catch (Exception ex)
        {
            MessageBox.Show("AbxHub couldn't open its window.\n\n" + ex.Message + "\n\nThe WebView2 runtime is needed (it comes with Windows 11).", "AbxHub", MessageBoxButton.OK, MessageBoxImage.Warning);
            Close();
        }
    }

    static void External(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
    }

    void Go(string page)
    {
        pending = page;
        try { if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsString("go:" + page); } catch { }
    }

    /// <summary>Things the page asks the app itself to do.</summary>
    void OnMessage(string m)
    {
        switch (m)
        {
            case "connect": ConnectWindow.Open(); break;
            case "captures": Process.Start("explorer.exe", Paths.Pictures); break;
            case "downloads": { var d = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "AbxDock"); Directory.CreateDirectory(d); Process.Start("explorer.exe", d); break; }
        }
    }

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
