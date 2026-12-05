using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using AbxDock.Host;
using Microsoft.Win32;

namespace AbxDock;

/// <summary>The tray icon: connect a device, PIN, Island and auto-start switches, quit.</summary>
public sealed class Tray : IDisposable
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    readonly NotifyIcon icon;
    readonly ToolStripMenuItem title, pinItem, islandItem, startItem, phonesItem;

    public Tray()
    {
        var menu = new ContextMenuStrip { Renderer = new DarkRenderer(), ShowImageMargin = false, Font = new Font("Segoe UI Variable Text", 9.75f), Padding = new Padding(4) };
        title = new ToolStripMenuItem($"AbxDock  ·  {Server.Host}") { Enabled = false, Font = new Font("Segoe UI Variable Text", 9.75f, FontStyle.Bold) };
        phonesItem = new ToolStripMenuItem("No device connected") { Enabled = false };
        var hub = new ToolStripMenuItem("Open AbxHub", null, (_, _) => Ui.Run(() => Hub.HubWindow.Open())) { Font = new Font("Segoe UI Variable Text", 9.75f, FontStyle.Bold) };
        var connect = new ToolStripMenuItem("Connect a device…", null, (_, _) => Ui.Run(ConnectWindow.Open));
        pinItem = new ToolStripMenuItem("", null, (_, _) => { Clipboard.SetText(Store.D.pin); });
        var newPin = new ToolStripMenuItem("New PIN", null, (_, _) => { Store.Update(d => d.pin = Store.NewPin()); Refresh(); ConnectWindow.RefreshIfOpen(); });
        islandItem = new ToolStripMenuItem("Dynamic Island", null, (_, _) => { App.ShowIsland(!Store.D.island); Refresh(); });
        startItem = new ToolStripMenuItem("Start with Windows", null, (_, _) => { SetAutoStart(!AutoStart); Refresh(); });
        var folder = new ToolStripMenuItem("Open captures folder", null, (_, _) => Process.Start("explorer.exe", Paths.Pictures));
        var quit = new ToolStripMenuItem("Quit AbxDock", null, (_, _) => System.Windows.Application.Current.Shutdown());
        menu.Items.AddRange(new ToolStripItem[] { title, phonesItem, new ToolStripSeparator(), hub, connect, pinItem, newPin, new ToolStripSeparator(),
            islandItem, startItem, folder, new ToolStripSeparator(), quit });
        menu.Opening += (_, _) => Refresh();

        icon = new NotifyIcon
        {
            Icon = new Icon(System.Windows.Application.GetResourceStream(new Uri("pack://application:,,,/abxdock.ico")).Stream),
            Text = "AbxDock",
            ContextMenuStrip = menu,
            Visible = true,
        };
        icon.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) Ui.Run(() => Hub.HubWindow.Open()); };
        Server.ClientsChanged += _ => Ui.Run(Refresh);

        // First run: start with Windows by default (it can be switched off from this menu).
        if (Registry.CurrentUser.OpenSubKey(@"Software\AbxDock") == null)
        {
            Registry.CurrentUser.CreateSubKey(@"Software\AbxDock").SetValue("installed", 1);
            SetAutoStart(true);
        }
        Refresh();
    }

    void Refresh()
    {
        title.Text = $"AbxDock  ·  {Server.Host}";
        pinItem.Text = $"PIN  {Store.D.pin[..3]} {Store.D.pin[3..]}   (click to copy)";
        islandItem.Text = $"Dynamic Island:  {(Store.D.island ? "On" : "Off")}";
        startItem.Text = $"Start with Windows:  {(AutoStart ? "On" : "Off")}";
        var n = Server.ClientCount;
        phonesItem.Text = n == 0 ? "No device connected" : n == 1 ? "1 device connected" : $"{n} devices connected";
        icon.Text = $"AbxDock — {phonesItem.Text}";
    }

    static string ExePath => Environment.ProcessPath;
    public static bool AutoStartOn => AutoStart;
    public static void SetAutoStartOn(bool on) => SetAutoStart(on);
    static bool AutoStart => (Registry.CurrentUser.OpenSubKey(RunKey)?.GetValue("AbxDock") as string)?.Contains(ExePath, StringComparison.OrdinalIgnoreCase) == true;
    static void SetAutoStart(bool on)
    {
        using var k = Registry.CurrentUser.CreateSubKey(RunKey);
        if (on) k.SetValue("AbxDock", $"\"{ExePath}\" --background");
        else k.DeleteValue("AbxDock", false);
    }

    public void Dispose() { icon.Visible = false; icon.Dispose(); }

    /// <summary>Graphite menu that matches the Island instead of the default light Windows menu.</summary>
    sealed class DarkRenderer : ToolStripProfessionalRenderer
    {
        static readonly Color Bg = Color.FromArgb(28, 28, 26), Hover = Color.FromArgb(48, 48, 45), Ink = Color.FromArgb(242, 241, 236), Dim = Color.FromArgb(140, 139, 134), Line = Color.FromArgb(52, 52, 49);
        public DarkRenderer() : base(new Colors()) { RoundedEdges = true; }
        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) { e.TextColor = e.Item.Enabled ? Ink : Dim; base.OnRenderItemText(e); }
        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            var r = new Rectangle(2, 0, e.Item.Width - 4, e.Item.Height);
            using var b = new SolidBrush(e.Item.Selected && e.Item.Enabled ? Hover : Bg);
            e.Graphics.FillRectangle(b, r);
        }
        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e) { }
        protected override void OnRenderItemImage(ToolStripItemImageRenderEventArgs e) { }
        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) { using var p = new Pen(Line); e.Graphics.DrawRectangle(p, 0, 0, e.AffectedBounds.Width - 1, e.AffectedBounds.Height - 1); }
        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e) { using var p = new Pen(Line); e.Graphics.DrawLine(p, 8, e.Item.Height / 2, e.Item.Width - 8, e.Item.Height / 2); }
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) { using var b = new SolidBrush(Bg); e.Graphics.FillRectangle(b, e.AffectedBounds); }

        sealed class Colors : ProfessionalColorTable
        {
            public override Color ToolStripDropDownBackground => Bg;
            public override Color MenuBorder => Line;
            public override Color MenuItemBorder => Hover;
            public override Color MenuItemSelected => Hover;
            public override Color SeparatorDark => Line;
            public override Color SeparatorLight => Line;
            public override Color ImageMarginGradientBegin => Bg;
            public override Color ImageMarginGradientMiddle => Bg;
            public override Color ImageMarginGradientEnd => Bg;
        }
    }
}
