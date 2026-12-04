using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Windows.Devices.Bluetooth;
using Windows.Devices.Enumeration;
using Windows.Media.Devices;

namespace AbxDock.Host;

/// <summary>Earbuds or headphones and their charge. via: "pc" (connected to this PC) or "phone" (connected to the phone).</summary>
public sealed record Bud(string name, int level, string via, string dev = "");

/// <summary>
/// Earbud battery. For buds connected to this PC, Windows keeps the level the buds report over the hands-free link
/// (a device property on their hands-free node); this reads it every 15 s for the Bluetooth audio devices that are
/// connected right now. Buds connected to the phone are reported by the phone app. Both are shown together.
/// </summary>
public static class Buds
{
    const string BatteryKey = "{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2";
    static List<Bud> pc = new();
    static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (List<Bud> list, DateTime at)> phones = new();   // each device's own
    static string sig = "";
    public static event Action<List<Bud>> Changed;
    public static event Action<Bud> Greet;                     // the PC's sound has just moved to these buds
    static string playingTo;

    public static List<Bud> All
    {
        get
        {
            var ph = phones.Values.Where(v => DateTime.UtcNow - v.at < TimeSpan.FromMinutes(4)).OrderByDescending(v => v.at).SelectMany(v => v.list).GroupBy(b => b.name).Select(g => g.First()).ToList();
            return pc.Concat(ph.Where(p => !pc.Any(c => c.name == p.name))).ToList();
        }
    }

    static DeviceWatcher watcher;
    static readonly System.Threading.SemaphoreSlim reading = new(1, 1);

    public static void Start() => Task.Run(async () =>
    {
        Watch();
        WatchOutput();
        while (true)
        {
            await Look();
            await Task.Delay(15000);                                   // the charge, as it runs down
        }
    });

    static async Task Look()
    {
        await reading.WaitAsync();
        try { pc = await Read(); Publish(); }
        catch { }
        finally { reading.Release(); }
    }

    // Windows says the moment a Bluetooth device connects or goes. Looking only every 15 s missed a quick reconnect
    // altogether, and the hello with it. The charge can arrive a few seconds after the link, so it looks a few times.
    static void Watch()
    {
        try
        {
            watcher = DeviceInformation.CreateWatcher(BluetoothDevice.GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus.Connected));
            watcher.Added += (_, _) => Soon();
            watcher.Removed += (_, _) => Soon();
            watcher.Updated += (_, _) => { };
            watcher.Start();
        }
        catch { }
    }

    static void Soon() => Task.Run(async () =>
    {
        foreach (var wait in new[] { 400, 1500, 3500, 6000 }) { await Task.Delay(wait); await Look(); }
    });

    // the owner's own name for their earbuds; Windows and the phone keep calling them by the maker's
    static string Shown(string name) => name.Trim().Equals("moto buds bass", StringComparison.OrdinalIgnoreCase) ? "Abx's Moto Bass" : name.Trim();

    // Earbuds can hand the sound to the laptop and back while staying connected, so the link alone says nothing. Where
    // Windows sends the sound does: each time it moves onto earbuds, they say hello.
    static void WatchOutput()
    {
        try
        {
            MediaDevice.DefaultAudioRenderDeviceChanged += (_, e) => { if (e.Role == AudioDeviceRole.Default) _ = Task.Run(() => OutputMoved(e.Id, true)); };
            _ = Task.Run(() => OutputMoved(MediaDevice.GetDefaultAudioRenderId(AudioDeviceRole.Default), false));
        }
        catch { }
    }

    static async Task OutputMoved(string id, bool greet)
    {
        try
        {
            var name = (await DeviceInformation.CreateFromIdAsync(id))?.Name ?? "";            // "Headphones (moto buds bass)"
            int open = name.IndexOf('(');
            var target = Shown((open >= 0 && name.EndsWith(")") ? name[(open + 1)..^1] : name).Replace(" Hands-Free", "").Replace(" Stereo", ""));
            var was = playingTo;
            playingTo = target;
            Server.Diag("sound goes to: " + name);
            if (!greet || target == was) return;
            for (int i = 0; i < 6 && playingTo == target; i++)                                 // their charge may take a moment
            {
                if (pc.FirstOrDefault(b => b.name == target) is { } bud) { Greet?.Invoke(bud); return; }
                if (i == 0 && !name.StartsWith("Head")) return;                                // speakers, a monitor: not earbuds
                await Task.Delay(700);
                await Look();
            }
        }
        catch { }
    }

    public static void FromPhone(string dev, IEnumerable<Bud> list)
    {
        phones[dev] = (list.Select(b => b with { name = Shown(b.name), via = "phone", dev = dev }).ToList(), DateTime.UtcNow);
        Publish();
    }

    static void Publish()
    {
        var all = All;
        var s = string.Join("|", all.Select(b => $"{b.name}:{b.level}:{b.via}:{b.dev}"));
        if (s == sig) return;
        sig = s;
        Server.Diag("earbuds: " + (all.Count == 0 ? "none" : string.Join(", ", all.Select(b => $"{b.name} {b.level}% on {b.via}"))));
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
            list.Add(new Bud(Shown(bt.Name), level, "pc"));
        }
        return list;
    }
}
