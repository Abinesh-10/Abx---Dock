using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace AbxDock.Host;

public static partial class Server
{
    // a phone's dock screen says which Bluetooth hello is its own; only those are answered
    static readonly ConcurrentDictionary<string, WebSocket> NearIds = new();
    // phones that listen for this PC's hello themselves and say when they arrive close
    static readonly ConcurrentDictionary<WebSocket, bool> Hearers = new();
    /// <summary>A paired phone was brought close: its name.</summary>
    public static event Action<string> Dropped;
    static bool nearWired;
    static int hearLast;
    static TaskCompletionSource<List<int>> hearCal;
    static WebSocket hearCalFrom;

    // phones listening with AbxDock in the background (their background link says so every half minute), by token
    static readonly ConcurrentDictionary<string, DateTime> AwayHearers = new();
    static System.Threading.Timer awayTimer;

    static void BeaconUpdate()
    {
        if (!radioWired) { radioWired = true; Near.RadioChanged += OnRadio; }
        Near.Beacon(!Hearers.IsEmpty || AwayHearers.Values.Any(t => DateTime.UtcNow - t < TimeSpan.FromSeconds(75)));
    }
    static bool radioWired;
    // Bluetooth switched back on: the hello starts again by itself, nothing to calibrate. Phones on the dock screen hear
    // either way, so they can say "Bluetooth is off on the PC" instead of quietly never firing.
    static void OnRadio()
    {
        BeaconUpdate();
        Near.Listen(!NearIds.IsEmpty);
        foreach (var h in Hearers.Keys) NearCfg(h);
    }

    /// <summary>A phone's background link: it listens away from the dock ("hear"), or was brought close there ("hit").</summary>
    public static object NearAway(string tok, JsonElement b)
    {
        switch (S(b, "a"))
        {
            case "hear":
                if (b.TryGetProperty("on", out var on) && on.ValueKind == JsonValueKind.True) AwayHearers[tok] = DateTime.UtcNow;
                else AwayHearers.TryRemove(tok, out _);
                break;
            case "hit" when AwayHearers.ContainsKey(tok):
                var name = DeviceBook.NameOf(tok) ?? "Phone";
                Diag($"near: {name} brought close from another app (it hears this PC at {Int(b, "rssi", 127)} dBm, close is {Near.HearThreshold})");
                Dropped?.Invoke(name);
                break;
        }
        awayTimer ??= new System.Threading.Timer(_ => BeaconUpdate(), null, 30_000, 30_000);
        BeaconUpdate();
        return new { pc = Near.PcId, close = Near.HearThreshold };
    }

    static void NearId(WebSocket ws, string id, bool hear = false)
    {
        foreach (var k in NearIds.Where(p => p.Value == ws).Select(p => p.Key).ToList()) NearIds.TryRemove(k, out _);
        Hearers.TryRemove(ws, out _);
        if (Phones.ContainsKey(ws))
        {
            if (hear) Hearers[ws] = true;
            else if (id != null && Regex.IsMatch(id, "^[0-9a-f]{8}$")) NearIds[id] = ws;
        }
        if (!nearWired) { nearWired = true; Near.Close += NearClose; }
        Near.Listen(!NearIds.IsEmpty);
        BeaconUpdate();
        if (Hearers.ContainsKey(ws)) NearCfg(ws);
    }

    // which hello is this PC's, and how strong it must arrive to count as close
    static void NearCfg(WebSocket ws)
    {
        if (Clients.TryGetValue(ws, out var gate))
            _ = SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "near-cfg", pc = Near.PcId, close = Near.HearThreshold, pcOff = Near.RadioOn == false }));
    }

    /// <summary>The Hub's "See it" button: the same greeting, with no phone involved.</summary>
    public static void TryDrop() => Dropped?.Invoke(DeviceBook.Active?.name ?? "Your phone");

    static void NearClose(string id)
    {
        if (NearIds.TryGetValue(id, out var ws)) Greet(ws, $"{Near.Last} dBm, close is {Near.Threshold}");
    }

    // a listening phone heard this PC's hello arrive close
    static void NearHit(WebSocket ws, int rssi)
    {
        if (!Hearers.ContainsKey(ws)) return;
        hearLast = rssi;
        Greet(ws, $"it hears this PC at {rssi} dBm, close is {Near.HearThreshold}");
    }

    static void Greet(WebSocket ws, string why)
    {
        if (!Clients.TryGetValue(ws, out var gate)) return;
        var name = Names.TryGetValue(ws, out var n) && n != "" ? n : "Phone";
        Diag($"near: {name} brought close ({why})");
        _ = SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "near", pc = Host }));
        Dropped?.Invoke(name);
    }

    // the readings a listening phone took while calibrating
    static void NearCalHeard(WebSocket ws, JsonElement m)
    {
        if (ws != hearCalFrom || !m.TryGetProperty("v", out var v) || v.ValueKind != JsonValueKind.Array) return;
        hearCal?.TrySetResult(v.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.Number)
            .Select(x => (int)Math.Truncate(x.GetDouble())).Where(r => r > -100 && r < 0).ToList());
    }

    /// <summary>"Bring it close" as the Hub shows it, for whichever way it works now.</summary>
    public static object NearInfo(string msg)
    {
        // a phone that listens (any lately, even from the background) is judged by this PC's hello, an older one by this PC's ears
        var hear = !Hearers.IsEmpty || !AwayHearers.IsEmpty || (Near.Status == "off" && Near.HearCalibrated);
        var status = Near.RadioOn == false ? "no-bluetooth"
            : hear ? (Near.BeaconStatus == "no-bluetooth" ? "no-bluetooth" : Near.BeaconStatus == "on" ? "listening" : "off") : Near.Status;
        return new { status, threshold = hear ? Near.HearThreshold : Near.Threshold, calibrated = hear ? Near.HearCalibrated : Near.Calibrated, last = hear ? hearLast : Near.Last, msg };
    }

    /// <summary>The Hub's Calibrate: a phone that listens takes the readings itself, otherwise this PC listens for the phone.</summary>
    public static async Task<string> NearCalibrate()
    {
        await Near.WatchRadio();
        if (Near.RadioOn == false) return Near.RadioOff;
        if (hearCal is { Task.IsCompleted: false }) return "Already calibrating: keep the phone held there";
        var active = DeviceBook.Active?.name;
        var ws = Hearers.Keys.FirstOrDefault(w => DevOf.TryGetValue(w, out var d) && d == active) ?? Hearers.Keys.FirstOrDefault();
        if (ws == null || !Clients.TryGetValue(ws, out var gate)) return await Near.Calibrate();
        var tcs = new TaskCompletionSource<List<int>>(TaskCreationOptions.RunContinuationsAsynchronously);
        hearCal = tcs; hearCalFrom = ws;
        await SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "near-cal" }));
        var got = await Task.WhenAny(tcs.Task, Task.Delay(12000)) == tcs.Task ? tcs.Task.Result : null;
        if (hearCal == tcs) { hearCal = null; hearCalFrom = null; }
        Diag($"near: the phone heard this PC {got?.Count ?? 0} times while calibrating");
        var (line, msg) = Near.Judge(got, Near.HearFloor, "The phone couldn’t hear this PC. Keep AbxDock open on the phone, with Bluetooth on on both, and try again");
        if (line is int l) { Store.Update(d => d.pc.nearHear = l); foreach (var h in Hearers.Keys) NearCfg(h); }
        return msg;
    }
}
