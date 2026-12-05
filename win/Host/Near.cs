using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Windows.Devices.Bluetooth.Advertisement;

namespace AbxDock.Host;

/// <summary>
/// "Bring it close": hears the short Bluetooth hello a paired phone says while AbxDock is on its screen, and notices when
/// it suddenly arrives very strong, which happens when the phone is held against this PC. Listening runs only while such
/// a phone is connected, and never connects to or pairs with anything.
/// </summary>
public static class Near
{
    const ushort Company = 0xFFFF;
    public static event Action<string> Close;                    // the phone's hello number
    static BluetoothLEAdvertisementWatcher watcher;
    static readonly object Gate = new();

    // Only distance counts, never a timer: a phone fires once as it arrives close, and can fire again only after it has
    // been seen clearly away. "Close" is judged on the middle of its last few readings, so one stray strong one does nothing.
    // The PC catches only a hello or two a second (its Bluetooth radio is shared with earbud audio), in bursts, so the
    // readings of the last three seconds are used, and two are enough.
    sealed class State { public readonly Queue<(long at, int rssi)> Recent = new(); public bool Armed; }
    const int Floor = -50;        // "close" can never mean weaker than this: at arm’s length a phone reads about -55 to -70
    const int Away = 10;          // this many dB under "close" counts as taken away
    static readonly Dictionary<string, State> Phones = new();
    static List<int> calibrating;

    /// <summary>How strong the hello must arrive to count as "against the PC" (dBm, closer to 0 is stronger).</summary>
    /// <summary>A calibration is kept only if it was taken up close; an old one made from across the room is ignored.</summary>
    public static bool Calibrated => Store.D.pc.nearRssi is < -15 and >= Floor;
    public static int Threshold => Store.D.pc.nearRssi is var v and < -15 and >= Floor ? v : -45;
    /// <summary>"listening", "off" (no phone asks for it) or "no-bluetooth".</summary>
    public static string Status { get; private set; } = "off";
    public static int Last { get; private set; }

    public static void Listen(bool on)
    {
        lock (Gate)
        {
            try
            {
                if (on && watcher == null)
                {
                    var w = new BluetoothLEAdvertisementWatcher { ScanningMode = BluetoothLEScanningMode.Passive };
                    w.SignalStrengthFilter.SamplingInterval = TimeSpan.Zero;      // every hello it catches, not one now and then
                    w.AdvertisementFilter.Advertisement.ManufacturerData.Add(new BluetoothLEManufacturerData { CompanyId = Company });
                    w.Received += (_, e) => Received(e);
                    w.Stopped += (_, e) => { if (e.Error != Windows.Devices.Bluetooth.BluetoothError.Success) { Status = "no-bluetooth"; lock (Gate) watcher = null; } };
                    w.Start();
                    watcher = w;
                    Status = "listening";
                    Server.Diag("near: listening for a phone brought close");
                }
                else if (!on && watcher != null) { watcher.Stop(); watcher = null; Status = "off"; Phones.Clear(); Server.Diag("near: stopped listening"); }
            }
            catch (Exception e) { watcher = null; Status = "no-bluetooth"; Server.Diag("near: " + e.Message); }
        }
    }

    static void Received(BluetoothLEAdvertisementReceivedEventArgs e)
    {
        var data = e.Advertisement.ManufacturerData.FirstOrDefault(m => m.CompanyId == Company);
        if (data == null || data.Data.Length != 8) return;
        var bytes = new byte[8];
        using (var r = Windows.Storage.Streams.DataReader.FromBuffer(data.Data)) r.ReadBytes(bytes);
        if (bytes[0] != 'A' || bytes[1] != 'B' || bytes[2] != 'X' || bytes[3] != '1') return;
        var id = Convert.ToHexString(bytes, 4, 4).ToLowerInvariant();
        var rssi = (int)e.RawSignalStrengthInDBm;
        if (rssi <= -100 || rssi >= 0) return;                         // not a real reading
        string hit = null;
        lock (Gate)
        {
            var now = Environment.TickCount64;
            if (!Phones.TryGetValue(id, out var p)) Phones[id] = p = new State();
            calibrating?.Add(rssi);
            p.Recent.Enqueue((now, rssi));
            while (p.Recent.Count > 9 || now - p.Recent.Peek().at > 3000) p.Recent.Dequeue();   // the last moment only
            if (p.Recent.Count < 2) return;
            var sorted = p.Recent.Select(r => r.rssi).OrderBy(x => x).ToList();
            var level = sorted[(sorted.Count - 1) / 2];                  // the middle one, or the weaker of two
            Last = level;
            if (level < Threshold - Away) p.Armed = true;               // clearly away: the next arrival counts
            else if (p.Armed && level >= Threshold) { p.Armed = false; hit = id; }
        }
        if (hit != null && calibrating == null) Close?.Invoke(hit);
    }

    /// <summary>Hold the phone where you will tap it: eight seconds of readings set what "close" means on this PC.</summary>
    public static async Task<string> Calibrate()
    {
        lock (Gate) { if (watcher == null) return "Turn on “Bring it close” on the phone and keep AbxDock open, then try again"; calibrating = new List<int>(); }
        await Task.Delay(8000);
        List<int> got;
        lock (Gate) { got = calibrating; calibrating = null; }
        Server.Diag($"near: calibrating heard {got?.Count ?? 0} hellos");
        if (got == null || got.Count < 3) return "Couldn’t hear the phone. Keep AbxDock open on it with Bluetooth on, and try again";
        var sorted = got.OrderBy(x => x).ToList();
        var typical = sorted[sorted.Count / 2];
        // "Close" can't be weaker than Floor, so a spot that reads near or under it could never cross the line again:
        // keep only a spot with a few dB to spare, and send the owner looking for where this PC's Bluetooth really is.
        if (typical < Floor + 3)
        {
            Server.Diag($"near: that spot reads {typical} dBm, too weak to use");
            return $"That spot reads weak ({typical} dBm), so this PC’s Bluetooth sits somewhere else. Hold the phone against another part, such as a top corner of the screen or beside the keyboard, and calibrate again";
        }
        var threshold = Math.Clamp(typical - 5, Floor, -20);
        Store.Update(d => d.pc.nearRssi = threshold);
        Server.Diag($"near: calibrated, held close reads {typical} dBm, threshold {threshold}");
        return "Set. Bring the phone to that spot to greet this PC";
    }
}
