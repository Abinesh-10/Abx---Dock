using System.Linq;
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
    }

    void Drag(object s, MouseButtonEventArgs e) { if (e.ChangedButton == MouseButton.Left) DragMove(); }
    void CloseClick(object s, RoutedEventArgs e) => Close();
}
