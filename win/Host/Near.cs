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

    // ---- this PC's Bluetooth switch: while it is off nothing can be said or heard, and a calibration hears nothing ----
    static Windows.Devices.Radios.Radio radio;                    // kept, or its StateChanged stops arriving
    static Task radioTask;
    /// <summary>False while this PC's Bluetooth is switched off (or it has none), true when on, null until known.</summary>
    public static bool? RadioOn { get; private set; }
    /// <summary>This PC's Bluetooth was switched on or off.</summary>
    public static event Action RadioChanged;

    public static Task WatchRadio() => radioTask ??= FindRadio();
    static async Task FindRadio()
    {
        try
        {
            radio = (await Windows.Devices.Radios.Radio.GetRadiosAsync()).FirstOrDefault(r => r.Kind == Windows.Devices.Radios.RadioKind.Bluetooth);
            if (radio == null) { RadioOn = false; Server.Diag("near: this PC has no Bluetooth radio"); RadioChanged?.Invoke(); return; }
            radio.StateChanged += (_, _) => SawRadio();
            SawRadio();
        }
        catch (Exception e) { Server.Diag("near: Bluetooth radio, " + e.Message); }
    }
    static void SawRadio()
    {
        var on = radio?.State == Windows.Devices.Radios.RadioState.On;
        if (on == RadioOn) return;
        RadioOn = on;
        Server.Diag(on ? "near: Bluetooth on this PC is on" : "near: Bluetooth on this PC is off, so no phone can hear it");
        RadioChanged?.Invoke();
    }

    /// <summary>The Hub's "Turn on Bluetooth". Empty when done, else what to do instead.</summary>
    public static async Task<string> TurnRadioOn()
    {
        await WatchRadio();
        if (radio == null) return "This PC has no Bluetooth AbxDock can use";
        try
        {
            if (await Windows.Devices.Radios.Radio.RequestAccessAsync() == Windows.Devices.Radios.RadioAccessStatus.Allowed
                && await radio.SetStateAsync(Windows.Devices.Radios.RadioState.On) == Windows.Devices.Radios.RadioAccessStatus.Allowed)
            {
                for (var i = 0; i < 20 && radio.State != Windows.Devices.Radios.RadioState.On; i++) await Task.Delay(100);
                SawRadio();
                if (RadioOn == true) return "";
            }
        }
        catch (Exception e) { Server.Diag("near: turning Bluetooth on, " + e.Message); }
        return "Windows didn’t let AbxDock switch it on. Turn Bluetooth on in Quick Settings (Win + A)";
    }

    public static void Listen(bool on)
    {
        _ = WatchRadio();
        lock (Gate)
        {
            try
            {
                if (on && RadioOn == false) { if (watcher != null) { watcher.Stop(); watcher = null; } Status = "no-bluetooth"; }
                else if (on && watcher == null)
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
                else if (!on) Status = "off";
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
        if (RadioOn == false) return RadioOff;
        lock (Gate) { if (watcher == null) return "Turn on “Bring it close” on the phone and keep AbxDock open, then try again"; calibrating = new List<int>(); }
        await Task.Delay(8000);
        List<int> got;
        lock (Gate) { got = calibrating; calibrating = null; }
        Server.Diag($"near: calibrating heard {got?.Count ?? 0} hellos");
        var (line, msg) = Judge(got, Floor, "Couldn’t hear the phone. Keep AbxDock open on it with Bluetooth on, and try again");
        if (line is int l) Store.Update(d => d.pc.nearRssi = l);
        return msg;
    }
    public const string RadioOff = "Bluetooth is off on this PC, so the phone can’t hear it. Turn it on, then try again. Your calibration is kept";

    /// <summary>Eight seconds of readings taken up close become the line for "close", or a word on what went wrong.</summary>
    public static (int? line, string msg) Judge(List<int> got, int floor, string deaf)
    {
        if (got == null || got.Count < 3) return (null, deaf);
        var sorted = got.OrderBy(x => x).ToList();
        var typical = sorted[sorted.Count / 2];
        // "Close" can't be weaker than the floor, so a spot that reads near or under it could never cross the line again:
        // keep only a spot with a few dB to spare, and send the owner looking for where the Bluetooth really is.
        if (typical < floor + 3)
        {
            Server.Diag($"near: that spot reads {typical} dBm, too weak to use");
            return (null, $"That spot reads weak ({typical} dBm). Hold the top edge of the phone against the top of the screen, beside the camera, and calibrate again");
        }
        var threshold = Math.Clamp(typical - 5, floor, -20);
        Server.Diag($"near: calibrated, held close reads {typical} dBm, threshold {threshold}");
        return (threshold, "Set. Bring the phone to that spot to greet this PC");
    }

    // ---- the other way round: this PC says a hello and the phone listens ----
    // This PC's Bluetooth is busy with earbud audio and catches only a hello or two a second from a phone. The phone's is
    // free to listen nearly all the time and hears the PC many times a second, so a phone that may listen judges "close"
    // itself, against a line this PC keeps (it is set by the same calibration, with the phone doing the hearing).
    static BluetoothLEAdvertisementPublisher publisher;
    /// <summary>This PC's own hello number: four random bytes, made once.</summary>
    public static string PcId
    {
        get
        {
            var id = Store.D.pc.nearPc;
            if (id is { Length: 8 }) return id;
            id = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(4)).ToLowerInvariant();
            Store.Update(d => d.pc.nearPc = id);
            return id;
        }
    }
    // This PC's hello arrives at a phone some 15 dB stronger than the phone's at this PC (about -50 dBm from 40 cm away),
    // so "close" is held to a stronger floor, and before calibration only a really close reading counts.
    public const int HearFloor = -45;
    public static bool HearCalibrated => Store.D.pc.nearHear is < -15 and >= HearFloor;
    public static int HearThreshold => Store.D.pc.nearHear is var v and < -15 and >= HearFloor ? v : -38;
    /// <summary>"on", "off" or "no-bluetooth".</summary>
    public static string BeaconStatus { get; private set; } = "off";

    public static void Beacon(bool on)
    {
        _ = WatchRadio();
        lock (Gate)
        {
            try
            {
                if (on && RadioOn == false)                   // switched off: no use trying every few seconds (it said so once)
                {
                    if (publisher != null) { publisher.Stop(); publisher = null; }
                    BeaconStatus = "no-bluetooth";
                }
                else if (on && publisher == null)
                {
                    var w = new Windows.Storage.Streams.DataWriter();
                    w.WriteBytes("ABXP"u8.ToArray());
                    w.WriteBytes(Convert.FromHexString(PcId));
                    var p = new BluetoothLEAdvertisementPublisher();
                    p.Advertisement.ManufacturerData.Add(new BluetoothLEManufacturerData(Company, w.DetachBuffer()));
                    p.StatusChanged += (s, e) =>
                    {
                        if (e.Status != BluetoothLEAdvertisementPublisherStatus.Aborted) return;
                        lock (Gate) if (publisher == s) { publisher = null; BeaconStatus = "no-bluetooth"; }
                        Server.Diag("near: this PC's hello stopped, " + e.Error);
                    };
                    p.Start();
                    publisher = p;
                    BeaconStatus = "on";
                    Server.Diag("near: saying this PC's hello, for a phone to listen for");
                }
                else if (!on && publisher != null) { publisher.Stop(); publisher = null; BeaconStatus = "off"; Server.Diag("near: stopped this PC's hello"); }
                else if (!on) BeaconStatus = "off";
            }
            catch (Exception e) { publisher = null; BeaconStatus = "no-bluetooth"; Server.Diag("near: hello, " + e.Message); }
        }
    }
}
