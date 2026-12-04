using System;
using System.Collections.Concurrent;
using System.Linq;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AbxDock.Host;

public static partial class Server
{
    // a phone's dock screen says which Bluetooth hello is its own; only those are answered
    static readonly ConcurrentDictionary<string, WebSocket> NearIds = new();
    /// <summary>A paired phone was brought close: its name.</summary>
    public static event Action<string> Dropped;
    static bool nearWired;

    static void NearId(WebSocket ws, string id)
    {
        foreach (var k in NearIds.Where(p => p.Value == ws).Select(p => p.Key).ToList()) NearIds.TryRemove(k, out _);
        if (Phones.ContainsKey(ws) && id != null && Regex.IsMatch(id, "^[0-9a-f]{8}$")) NearIds[id] = ws;
        if (!nearWired) { nearWired = true; Near.Close += NearClose; }
        Near.Listen(!NearIds.IsEmpty);
    }

    /// <summary>The Hub's "See it" button: the same greeting, with no phone involved.</summary>
    public static void TryDrop() => Dropped?.Invoke(DeviceBook.Active?.name ?? "Your phone");

    static void NearClose(string id)
    {
        if (!NearIds.TryGetValue(id, out var ws) || !Clients.TryGetValue(ws, out var gate)) return;
        var name = Names.TryGetValue(ws, out var n) && n != "" ? n : "Phone";
        Diag($"near: {name} brought close ({Near.Last} dBm, close is {Near.Threshold})");
        _ = SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "near", pc = Host }));
        Dropped?.Invoke(name);
    }
}
