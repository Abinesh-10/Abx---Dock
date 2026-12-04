using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using AbxDock.Host;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AbxDock.Notch;

/// <summary>
/// The drop on the PC: a picture of the screen is taken, shown over it, and bent by a wave of light rising from the
/// bottom edge (where the phone was brought). The window never takes focus, ignores the mouse, and is gone in two seconds.
/// The picture stays in memory and is thrown away.
/// </summary>
public static class DropFx
{
    sealed class Overlay : Form
    {
        protected override bool ShowWithoutActivation => true;
        protected override CreateParams CreateParams
        {
            get
            {
                var p = base.CreateParams;
                p.ExStyle |= 0x08000000 | 0x00000080 | 0x00000020 | 0x00080000;      // no focus, no Alt+Tab, clicks pass through
                return p;
            }
        }
        protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); SetLayeredWindowAttributes(Handle, 0, 255, 2); }
        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
    }

    static Overlay form;
    static WebView2 view;
    static bool busy;
    static TaskCompletionSource<bool> ready, done;

    static async Task Prepare()
    {
        if (view?.CoreWebView2 != null) return;
        form = new Overlay { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false, StartPosition = FormStartPosition.Manual, TopMost = true, BackColor = Color.Black, Location = new Point(-32000, -32000), Size = new Size(400, 300) };
        view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Black };
        form.Controls.Add(view);
        form.Show();
        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.Data, "webview2"),
            new CoreWebView2EnvironmentOptions("--disable-features=msSmartScreenProtection --autoplay-policy=no-user-gesture-required"));
        await view.EnsureCoreWebView2Async(env);
        var web = view.CoreWebView2;
        web.Settings.AreDefaultContextMenusEnabled = false;
        web.Settings.AreDevToolsEnabled = false;
        web.SetVirtualHostNameToFolderMapping("abx.local", Paths.Web, CoreWebView2HostResourceAccessKind.Allow);
        web.WebMessageReceived += (_, e) =>
        {
            var m = e.TryGetWebMessageAsString();
            if (m == "ready") ready?.TrySetResult(true);
            if (m == "done") done?.TrySetResult(true);
        };
        var loaded = new TaskCompletionSource<bool>();
        web.NavigationCompleted += (_, _) => loaded.TrySetResult(true);
        web.Navigate("https://abx.local/island/drop.html");
        await Task.WhenAny(loaded.Task, Task.Delay(5000));
        form.Hide();
    }

    public static async Task Play()
    {
        if (busy) return;
        busy = true;
        try
        {
            await Prepare();
            var screen = Screen.PrimaryScreen.Bounds;
            string url;
            using (var shot = new Bitmap(screen.Width, screen.Height, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(screen.Location, Point.Empty, screen.Size);
                using var s = new MemoryStream();
                var jpeg = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
                using var quality = new EncoderParameters(1) { Param = { [0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 92L) } };
                shot.Save(s, jpeg, quality);
                url = "data:image/jpeg;base64," + Convert.ToBase64String(s.ToArray());
            }
            ready = new(); done = new();
            // shown off the screen first, so the picture is painted before it covers anything: no flash
            form.Bounds = new Rectangle(-32000, -32000, screen.Width, screen.Height);
            form.Show();
            await view.CoreWebView2.ExecuteScriptAsync($"load({JsonSerializer.Serialize(url)})");
            if (await Task.WhenAny(ready.Task, Task.Delay(1500)) != ready.Task) return;
            form.Bounds = screen;
            await view.CoreWebView2.ExecuteScriptAsync("play()");
            await Task.WhenAny(done.Task, Task.Delay(3500));
        }
        catch (Exception e) { Server.Diag("near: effect failed, " + e.Message); }
        finally
        {
            try { if (form != null) { form.Bounds = new Rectangle(-32000, -32000, 400, 300); form.Hide(); } view?.CoreWebView2?.ExecuteScriptAsync("clear()"); } catch { }
            busy = false;
        }
    }
}
