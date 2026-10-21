using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using AbxDock.Host;

namespace AbxDock;

public partial class ConnectWindow : Window
{
    static ConnectWindow open;

    public static void Open()
    {
        if (open == null) { open = new ConnectWindow(); open.Closed += (_, _) => open = null; open.Show(); }
        open.Fill();
        open.Activate();
    }
    public static void RefreshIfOpen() => Ui.Run(() => open?.Fill());

    ConnectWindow() { InitializeComponent(); }

    void Fill()
    {
        var ips = Server.Addresses();
        Addresses.ItemsSource = (ips.Count > 0 ? ips : new() { "localhost" }).Select(ip => $"http://{ip}:{Server.HttpPort}").ToList();
        Pin.Text = $"{Store.D.pin[..3]} {Store.D.pin[3..]}";
        AppLink.Text = $"Install it from  http://{(ips.Count > 0 ? ips[0] : "localhost")}:{Server.HttpPort}/app";
        var ts = Server.TailnetAddresses();
        Tailnet.Text = ts.Count > 0 ? ts[0] : "Not set up on this PC";
        TailnetHint.Text = ts.Count > 0
            ? "Your phone reaches this PC on any network (office Wi-Fi, mobile data) while Tailscale is on in both. Nothing to type: the app picks this route by itself."
            : "Install Tailscale on this PC and on your phone, and sign in to the same account on both. The app then finds this PC from any network by itself.";
        // The firewall check runs netsh, so it stays off the UI thread.
        Task.Run(Firewall.Ready).ContinueWith(t => Ui.Run(() =>
        {
            FwRow.Visibility = t.Result ? Visibility.Collapsed : Visibility.Visible;
            FwNote.Text = "Windows only lets phones in on some network types. Fixes it for office networks and Tailscale.";
        }));
    }

    void AllowClick(object s, RoutedEventArgs e)
    {
        FwBtn.IsEnabled = false;
        FwNote.Text = "Approve the Windows prompt…";
        Task.Run(Firewall.Allow).ContinueWith(t => Ui.Run(() =>
        {
            FwBtn.IsEnabled = true;
            if (t.Result) FwRow.Visibility = Visibility.Collapsed;
            else FwNote.Text = "Not changed. Try again and choose Yes on the Windows prompt.";
        }));
    }

    void Drag(object s, MouseButtonEventArgs e) { if (e.ChangedButton == MouseButton.Left) DragMove(); }
    void CloseClick(object s, RoutedEventArgs e) => Close();
}
