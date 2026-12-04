using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Http;

namespace AbxDock.Host;

/// <summary>
/// Wireless screen mirroring, phone to PC, no cable and no adb. The phone's app captures its own screen (Android's own
/// "start casting" prompt), encodes it as H.264 and streams the frames up to <see cref="Ingest"/>; every viewer window on
/// this PC (see web/hub/cast.html) receives them over a WebSocket and decodes them with the browser's hardware decoder.
///
/// Frames from the phone: [length u32][type u8][time-ms u32][data]; type 0 = meta (JSON size/name), 1 = codec config
/// (SPS/PPS), 2 = key frame, 3 = delta frame, 4 = heartbeat. A viewer gets each as one binary message: [type][time][data].
/// </summary>
public static class Cast
{
    sealed class Viewer
    {
        public readonly Queue<byte[]> Q = new();
        public readonly SemaphoreSlim Signal = new(0);
        public bool NeedKey = true;
    }

    static readonly ConcurrentDictionary<WebSocket, Viewer> Viewers = new();
    static byte[] meta, config;
    static volatile bool live;
    static DateTime liveSince;
    public static bool Live => live;
    public static event Action<bool> LiveChanged;
    /// <summary>The device whose screen is being (or was last) mirrored: clicks in the window go to it.</summary>
    public static string From { get; private set; } = "";

    public static object State() => new { live, since = live ? new DateTimeOffset(liveSince).ToUnixTimeMilliseconds() : 0, viewers = Viewers.Count };

    /// <summary>The phone's upstream: reads frames until it stops, fans them out to viewers.</summary>
    public static async Task Ingest(HttpContext ctx)
    {
        ctx.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>()!.MaxRequestBodySize = null;
        ctx.Features.Get<Microsoft.AspNetCore.Server.Kestrel.Core.Features.IHttpMinRequestBodyDataRateFeature>()!.MinDataRate = null;     // a still screen sends little
        var from = DeviceBook.NameOf(ctx.Request.Headers["x-token"].ToString()) ?? "";
        if (from != From) { From = from; PhoneInput.Stop(); }
        live = true; liveSince = DateTime.UtcNow; meta = config = null;
        LiveChanged?.Invoke(true);
        var s = ctx.Request.Body;
        var head = new byte[4];
        try
        {
            while (!ctx.RequestAborted.IsCancellationRequested)
            {
                if (!await ReadFull(s, head, 4, ctx.RequestAborted)) break;
                int len = (head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3];
                if (len < 5 || len > 8_000_000) break;
                var frame = new byte[len];
                if (!await ReadFull(s, frame, len, ctx.RequestAborted)) break;
                switch (frame[0])
                {
                    case 0: meta = frame; Fan(frame, key: true, always: true); break;
                    case 1: config = frame; Fan(frame, key: true, always: true); break;
                    case 2: Fan(frame, key: true, always: false); break;
                    case 3: Fan(frame, key: false, always: false); break;
                }
            }
        }
        catch { }
        finally
        {
            live = false; meta = config = null;
            foreach (var (ws, v) in Viewers) { lock (v.Q) v.Q.Enqueue(null); v.Signal.Release(); }          // null = "the phone stopped"
            LiveChanged?.Invoke(false);
        }
        ctx.Response.StatusCode = 204;
    }

    static async Task<bool> ReadFull(Stream s, byte[] buf, int n, CancellationToken ct)
    {
        int got = 0;
        while (got < n)
        {
            int r = await s.ReadAsync(buf.AsMemory(got, n - got), ct);
            if (r <= 0) return false;
            got += r;
        }
        return true;
    }

    /// <summary>Queues a frame for every viewer. A viewer that falls behind skips ahead to the next key frame instead of lagging.</summary>
    static void Fan(byte[] frame, bool key, bool always)
    {
        bool needSync = false;
        foreach (var (ws, v) in Viewers)
        {
            lock (v.Q)
            {
                if (!always)
                {
                    if (v.Q.Count > 45) { v.Q.Clear(); if (config != null) v.Q.Enqueue(config); v.NeedKey = true; needSync = true; }
                    if (v.NeedKey && !key) continue;
                    if (key) v.NeedKey = false;
                }
                v.Q.Enqueue(frame);
            }
            v.Signal.Release();
        }
        if (needSync) PhoneHub.Broadcast(new { a = "cast-key" });
    }

    /// <summary>A viewer window (loopback only): gets the size, the codec config, then live frames from the next key frame.</summary>
    public static async Task Watch(HttpContext ctx)
    {
        using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
        var v = new Viewer();
        if (meta != null) v.Q.Enqueue(meta);
        if (config != null) v.Q.Enqueue(config);
        Viewers[ws] = v;
        if (live) PhoneHub.Broadcast(new { a = "cast-key" });                // ask for a fresh key frame so it starts within a moment
        var closer = Task.Run(async () =>
        {
            var b = new byte[256];
            try { while (ws.State == WebSocketState.Open) { var r = await ws.ReceiveAsync(b, CancellationToken.None); if (r.MessageType == WebSocketMessageType.Close) break; } } catch { }
            v.Signal.Release();
        });
        try
        {
            while (ws.State == WebSocketState.Open)
            {
                await v.Signal.WaitAsync(TimeSpan.FromSeconds(10));
                byte[] item = null; bool any;
                lock (v.Q) { any = v.Q.Count > 0; if (any) item = v.Q.Dequeue(); }
                if (!any) { if (closer.IsCompleted) break; continue; }
                if (item == null) { await ws.SendAsync(Encoding.UTF8.GetBytes("{\"end\":true}"), WebSocketMessageType.Text, true, CancellationToken.None); continue; }
                await ws.SendAsync(item, WebSocketMessageType.Binary, true, CancellationToken.None);
            }
        }
        catch { }
        finally
        {
            Viewers.TryRemove(ws, out _);
            try { if (ws.State == WebSocketState.Open) await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None); } catch { }
        }
    }

    /// <summary>Ask the phone to start (it shows a notification: Android needs a tap on the phone) or stop.</summary>
    public static void AskStart(string device = null) => PhoneHub.BroadcastTo(string.IsNullOrEmpty(device) ? DeviceBook.Active?.name : device, new { a = "cast-start" });
    public static void Stop() => PhoneHub.Broadcast(new { a = "cast-stop" });
}
