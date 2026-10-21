using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Windows.Devices.Bluetooth;
using Windows.Devices.Enumeration;

namespace AbxDock.Host;

/// <summary>Earbuds or headphones and their charge. via: "pc" (connected to this PC) or "phone" (connected to the phone).</summary>
public sealed record Bud(string name, int level, string via);

/// <summary>
/// Earbud battery. For buds connected to this PC, Windows keeps the level the buds report over the hands-free link
/// (a device property on their hands-free node); this reads it every 15 s for the Bluetooth audio devices that are
/// connected right now. Buds connected to the phone are reported by the phone app. Both are shown together.
/// </summary>
public static class Buds
{
    const string BatteryKey = "{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2";
    static List<Bud> pc = new(), phone = new();
    static DateTime phoneAt = DateTime.MinValue;
    static string sig = "";
    public static event Action<List<Bud>> Changed;

    public static List<Bud> All
    {
        get
        {
            var ph = DateTime.UtcNow - phoneAt < TimeSpan.FromMinutes(4) ? phone : new List<Bud>();
            return pc.Concat(ph.Where(p => !pc.Any(c => c.name == p.name))).ToList();
        }
    }

    public static void Start() => Task.Run(async () =>
    {
        while (true)
        {
            try { pc = await Read(); Publish(); } catch { }
            await Task.Delay(15000);
        }
    });

    public static void FromPhone(IEnumerable<Bud> list)
    {
        phone = list.Select(b => b with { via = "phone" }).ToList();
        phoneAt = DateTime.UtcNow;
        Publish();
    }

    static void Publish()
    {
        var all = All;
        var s = string.Join("|", all.Select(b => $"{b.name}:{b.level}:{b.via}"));
        if (s == sig) return;
        sig = s;
        Changed?.Invoke(all);
    }

    static async Task<List<Bud>> Read()
    {
        var list = new List<Bud>();
        var connected = await DeviceInformation.FindAllAsync(BluetoothDevice.GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus.Connected));
        if (connected.Count == 0) return list;
        // every hands-free node Windows knows, with the battery it last heard (the address is part of the instance id)
        var hf = await DeviceInformation.FindAllAsync("System.Devices.DeviceInstanceId:~~\"0000111E\"",
            new[] { BatteryKey, "System.Devices.DeviceInstanceId" }, DeviceInformationKind.Device);
        foreach (var d in connected)
        {
            using var bt = await BluetoothDevice.FromIdAsync(d.Id);
            if (bt == null || bt.ClassOfDevice.MajorClass != BluetoothMajorClass.AudioVideo) continue;   // not phones, keyboards, mice
            var addr = bt.BluetoothAddress.ToString("X12");
            var node = hf.FirstOrDefault(n => (n.Properties.TryGetValue("System.Devices.DeviceInstanceId", out var id) ? id as string ?? "" : "").ToUpperInvariant().Contains(addr));
            if (node == null || !node.Properties.TryGetValue(BatteryKey, out var v) || v == null) continue;
            int level = Convert.ToInt32(v);
            if (level is < 0 or > 100) continue;
            list.Add(new Bud(bt.Name.Trim(), level, "pc"));
        }
        return list;
    }
}
