using System;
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

/// <summary>The phone's screen in a window of its own (the stream comes from the phone over Wi-Fi; see Cast.cs).</summary>
public sealed class CastWindow : Window
{
    static CastWindow current;

    public static void Open()
    {
        if (current == null)
        {
            current = new CastWindow();
            current.Closed += (_, _) => current = null;
            current.Show();
        }
        if (current.WindowState == WindowState.Minimized) current.WindowState = WindowState.Normal;
        current.Activate();
    }

    readonly WebView2 web = new();

    CastWindow()
    {
        Title = "Phone · AbxDock";
        Width = 520; Height = 960; MinWidth = 320; MinHeight = 320;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Colors.Black);
        try { Icon = System.Windows.Media.Imaging.BitmapFrame.Create(new Uri("pack://application:,,,/abxdock.ico")); } catch { }
        web.DefaultBackgroundColor = System.Drawing.Color.Black;
        Content = web;
        SourceInitialized += (_, _) =>
        {
            var h = new WindowInteropHelper(this).Handle;
            int on = 1, black = 0, text = 0x00ece1f2;
            DwmSetWindowAttribute(h, 20, ref on, 4); DwmSetWindowAttribute(h, 35, ref black, 4); DwmSetWindowAttribute(h, 36, ref text, 4); DwmSetWindowAttribute(h, 34, ref black, 4);
        };
        Loaded += async (_, _) => await Init();
    }

    async Task Init()
    {
        try
        {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.Data, "webview2"),
                new CoreWebView2EnvironmentOptions("--disable-features=msSmartScreenProtection --autoplay-policy=no-user-gesture-required"));
            await web.EnsureCoreWebView2Async(env);
            var s = web.CoreWebView2.Settings;
            s.AreDevToolsEnabled = false; s.AreDefaultContextMenusEnabled = false; s.IsStatusBarEnabled = false; s.IsZoomControlEnabled = false; s.AreBrowserAcceleratorKeysEnabled = false;
            await web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync($"window.ABX = {{ token: '{Server.LocalToken}' }};");
            web.CoreWebView2.ContainsFullScreenElementChanged += (_, _) =>
            {
                bool full = web.CoreWebView2.ContainsFullScreenElement;
                WindowStyle = full ? WindowStyle.None : WindowStyle.SingleBorderWindow;
                WindowState = full ? WindowState.Maximized : WindowState.Normal;
            };
            web.Source = new Uri($"http://127.0.0.1:{Server.HttpPort}/hub/cast.html");
        }
        catch (Exception ex) { MessageBox.Show("The phone screen couldn't open.\n\n" + ex.Message, "AbxDock", MessageBoxButton.OK, MessageBoxImage.Warning); Close(); }
    }

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
