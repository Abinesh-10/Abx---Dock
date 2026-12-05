using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace AbxDock.Host;

/// <summary>Things worth a moment in the Dynamic Island.</summary>
public static class Activity
{
    public static event Action<string, string> Raised;            // (kind, text) — kind: phone, shot, rec, bright, launch, sign
    public static void Raise(string kind, string text) { try { Raised?.Invoke(kind, text); } catch { } }
}

/// <summary>
/// The phone connection: HTTP on 7878 (browser), HTTPS on 7443 (the Android app pins the certificate),
/// a WebSocket for input and live updates, and a UDP beacon on 7877 so the app finds the PC by itself.
/// </summary>
public static partial class Server
{
    public const int HttpPort = 7878, HttpsPort = 7443, DiscoveryPort = 7877;
    /// <summary>The version of the Android app bundled with this build (the phone offers an update when it is older).</summary>
    public const string AppVersion = "0.9.12";
    static readonly ConcurrentDictionary<WebSocket, SemaphoreSlim> Clients = new();
    public static int ClientCount => Clients.Count;
    // What each phone calls itself ("CMF Phone 1"), from the app's user agent; shown on the notch's Send tile.
    static readonly ConcurrentDictionary<WebSocket, string> Names = new();
    /// <summary>What the device in use is called ("" when none is reachable). See <see cref="DeviceBook"/>.</summary>
    public static string PhoneName => DeviceBook.Active is { Online: true } d ? d.Label : "";
    static readonly ConcurrentDictionary<WebSocket, string> DevOf = new();     // a phone's dock screen → its device
    // Which connections are phones (the app, or a phone browser) rather than a dock tab open on a computer:
    // only they count as "a phone" and get files sent to the phone.
    static readonly ConcurrentDictionary<WebSocket, bool> Phones = new();
    static readonly ConcurrentDictionary<string, DateTime> Fetched = new();     // a file id -> when a phone last started downloading it
    public static bool FetchedSince(string id, DateTime since) => Fetched.TryGetValue(id, out var t) && t >= since;
    public static int PhoneCount => Phones.Count;
    static bool IsPhone(string ua) => ua.Contains("AbxDock/") || ua.Contains("Android") || ua.Contains("iPhone") || ua.Contains("iPad");
    /// <summary>A Tray file going to a phone: (shelf id, bytes sent, total). Fires about 30 times a second and once at the end.</summary>
    public static event Action<string, long, long> FileProgress;

    static string DeviceName(string ua)
    {
        // The app adds "AbxDock/<ver> (<device name>)"; a plain browser only has the model code ("A015 Build/…").
        var m = System.Text.RegularExpressions.Regex.Match(ua, @"AbxDock/[\d.]+ \(([^)]{1,40})\)");
        if (m.Success) return m.Groups[1].Value.Trim();
        m = System.Text.RegularExpressions.Regex.Match(ua, @"Android [\d.]+; ([^;)]{1,30}?)(?: Build/[^;)]*)?[;)]");
        return m.Success && m.Groups[1].Value != "K" ? m.Groups[1].Value.Trim() : "";
    }
    public static event Action<int> ClientsChanged;
    static int bad; static DateTime lockUntil;
    static readonly JsonSerializerOptions Json = new();
    static readonly Dictionary<string, byte> MediaKeys = new() { ["playpause"] = 0xB3, ["next"] = 0xB0, ["prev"] = 0xB1, ["mute"] = 0xAD, ["voldown"] = 0xAE, ["volup"] = 0xAF };
    static readonly Dictionary<string, string> Mime = new() {
        [".html"] = "text/html; charset=utf-8", [".css"] = "text/css; charset=utf-8", [".js"] = "text/javascript; charset=utf-8", [".png"] = "image/png",
        [".svg"] = "image/svg+xml", [".webmanifest"] = "application/manifest+json", [".woff2"] = "font/woff2", [".json"] = "application/json", [".webm"] = "video/webm" };

    /// <summary>This PC's name as the owner sees it (a phone tells PCs apart by their certificate, never by name).</summary>
    public static string Host => Store.D.pc.name is { Length: > 0 } n ? n : Environment.MachineName;

    /// <summary>LAN IPv4 addresses a phone can reach (no VPN / VM / WSL adapters).</summary>
    public static List<string> Addresses() =>
        NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback
                        && !System.Text.RegularExpressions.Regex.IsMatch(n.Name + n.Description, "vmware|virtualbox|vethernet|wsl|hyper-v|loopback|tailscale|zerotier", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
            .SelectMany(n => n.GetIPProperties().UnicastAddresses)
            .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && !a.Address.ToString().StartsWith("169.254.") && !a.Address.ToString().StartsWith("192.168.56."))
            .Select(a => a.Address.ToString()).Distinct().ToList();

    /// <summary>
    /// This PC's Tailscale address (100.64.0.0/10): how a phone on the same tailnet reaches it from any network. Only the
    /// Tailscale adapter counts: mobile carriers hand out addresses from the same range, and those reach nothing.
    /// </summary>
    public static List<string> TailnetAddresses() =>
        NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up
                        && System.Text.RegularExpressions.Regex.IsMatch(n.Name + " " + n.Description, "tailscale", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
            .SelectMany(n => n.GetIPProperties().UnicastAddresses)
            .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && IsTailnet(a.Address))
            .Select(a => a.Address.ToString()).Distinct().ToList();
    static bool IsTailnet(IPAddress ip) { var b = ip.GetAddressBytes(); return b[0] == 100 && b[1] >= 64 && b[1] <= 127; }

    /// <summary>
    /// Who this PC is, for the UDP beacon, /api/hello and the phone's route finder: every address it can be reached at
    /// (Wi-Fi/Ethernet first, then Tailscale) and the version of its web UI.
    /// </summary>
    static object Hello() => new { app = "abxdock", host = Host, http = HttpPort, https = HttpsPort, fp = Tls.Fingerprint,
        addrs = Addresses().Concat(TailnetAddresses()).Distinct().ToList(), ts = TailnetAddresses(), webv = WebPack.Version, appv = AppVersion, mac = Wol.Info().mac, bcast = Wol.Info().bcast };

    public static async Task Start()
    {
        var b = WebApplication.CreateSlimBuilder();
        b.Logging.ClearProviders();
        b.WebHost.ConfigureKestrel(o =>
        {
            o.ListenAnyIP(HttpPort);
            o.ListenAnyIP(HttpsPort, l => l.UseHttps(Tls.Certificate));
            o.Limits.MaxRequestBodySize = 25_000_000;
        });
        var app = b.Build();
        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(20) });
        app.Run(Handle);
        await app.StartAsync();

        Media.Changed += n => Broadcast(new { t = "now", n.active, n.title, n.artist, n.album, n.app, n.status, n.playing, n.pos, n.dur, n.art });
        _ = Task.Run(async () => { while (true) { await Task.Delay(2000); var s = Stats.Sample(); if (!Clients.IsEmpty) Broadcast(s); } });
        // Which dock apps are open on the PC (the green dot on their tiles): sent whenever that set changes.
        _ = Task.Run(async () =>
        {
            while (true)
            {
                await Task.Delay(1500);
                if (Clients.IsEmpty) continue;
                try
                {
                    var ids = Wins.RunningApps(); Array.Sort(ids);
                    var sig = string.Join(",", ids);
                    if (sig != runningSig) { runningSig = sig; Broadcast(new { t = "running", ids }); }
                }
                catch { }
            }
        });
        _ = Task.Run(Beacon);
        Clip.Start(); DeviceBook.Start(); Presence.Start(); Game.Start(); Buds.Start(); Reminders.Start(); AdbLink.Start(); _ = Task.Run(VitalsLoop);
        Reminders.Changed += () => ToPhones(new { t = "todolist", items = Reminders.List() });
        Store.TodosChanged += () => ToPhones(new { t = "todolist", items = Reminders.List() });
        Buds.Changed += list => Broadcast(new { t = "buds", list });
        Buds.Greet += b => Broadcast(new { t = "buds", list = Buds.All, hello = b.name });
        Apps.Changed += () => Broadcast(new { t = "apps" });
        Game.Changed += name =>
        {
            Broadcast(new { t = "game", on = name != "", name });
            if (!VitalSubs.IsEmpty) Fps.Watch(Game.Exe);
        };
    }

    // ---- the phone's Game screen asks for the PC's vitals (CPU, GPU, memory, fps), once a second, only while it is showing ----
    static readonly ConcurrentDictionary<WebSocket, bool> VitalSubs = new();
    static void VitalsSub(WebSocket ws, bool on)
    {
        if (on) VitalSubs[ws] = true; else VitalSubs.TryRemove(ws, out _);
        Fps.Watch(VitalSubs.IsEmpty ? null : Game.Exe);
    }
    static async Task VitalsLoop()
    {
        while (true)
        {
            await Task.Delay(1000);
            if (VitalSubs.IsEmpty) continue;
            try
            {
                var bytes = JsonSerializer.SerializeToUtf8Bytes(Vitals.Sample(), Json);
                foreach (var ws in VitalSubs.Keys)
                    if (Clients.TryGetValue(ws, out var gate) && gate.CurrentCount > 0) _ = SendRaw(ws, gate, bytes);
            }
            catch { }
        }
    }

    // ---- discovery: the Android app broadcasts "ABXDOCK?" and every AbxDock PC on the network answers ----
    static async Task Beacon()
    {
        try
        {
            using var udp = new UdpClient(new IPEndPoint(IPAddress.Any, DiscoveryPort)) { EnableBroadcast = true };
            while (true)
            {
                var r = await udp.ReceiveAsync();
                if (Encoding.ASCII.GetString(r.Buffer) != "ABXDOCK?") continue;
                var reply = JsonSerializer.SerializeToUtf8Bytes(Hello());
                await udp.SendAsync(reply, reply.Length, r.RemoteEndPoint);
            }
        }
        catch { }
    }

    // ---- websocket ----
    public static void Broadcast(object o)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(o, Json);
        foreach (var (ws, gate) in Clients) _ = SendRaw(ws, gate, bytes);
    }
    public static void ToPhones(object o)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(o, Json);
        foreach (var (ws, gate) in Clients) if (Phones.ContainsKey(ws)) _ = SendRaw(ws, gate, bytes);
    }
    public static void ToDevice(string name, object o)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(o, Json);
        foreach (var (ws, gate) in Clients) if (DevOf.TryGetValue(ws, out var d) && d == name) _ = SendRaw(ws, gate, bytes);
    }
    static async Task SendRaw(WebSocket ws, SemaphoreSlim gate, byte[] bytes)
    {
        await gate.WaitAsync();
        try { if (ws.State == WebSocketState.Open) await ws.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None); }
        catch { }
        finally { gate.Release(); }
    }

    static int Int(JsonElement m, string k, int lim) =>
        m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number ? Math.Clamp((int)Math.Truncate(v.GetDouble()), -lim, lim) : 0;
    static string S(JsonElement m, string k) => m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    // Keys a phone is holding down (the trackpad's Alt+Tab switcher). Released if that phone drops off mid-gesture,
    // so the PC is never left with a stuck Alt.
    static readonly ConcurrentDictionary<WebSocket, HashSet<byte>> Held = new();

    // The phone's lyric screen can ask for the bass level of what the PC is playing (the edge glow). Only while it is showing.
    static readonly ConcurrentDictionary<WebSocket, bool> BassSubs = new();
    static void Bass(WebSocket ws, bool on)
    {
        if (on)
        {
            if (!BassSubs.TryAdd(ws, true)) return;
            if (BassSubs.Count == 1) AudioBands.Frame += OnBass;
            AudioBands.Subscribe();
        }
        else if (BassSubs.TryRemove(ws, out _))
        {
            AudioBands.Unsubscribe();
            if (BassSubs.IsEmpty) AudioBands.Frame -= OnBass;
        }
    }
    static void OnBass(float b, float k, byte[] bands)
    {
        var bytes = System.Text.Encoding.UTF8.GetBytes(string.Create(System.Globalization.CultureInfo.InvariantCulture, $"{{\"t\":\"bass\",\"b\":{b:0.###},\"k\":{k:0.###},\"h\":{(AudioBands.Heavy ? 1 : 0)},\"s\":[{string.Join(',', bands)}]}}"));
        foreach (var ws in BassSubs.Keys)
            if (Clients.TryGetValue(ws, out var gate) && gate.CurrentCount > 0) _ = SendRaw(ws, gate, bytes);      // never queue behind a slow phone
    }

    static void OnMessage(JsonElement m, WebSocket from)
    {
        switch (S(m, "t"))
        {
            case "vitals": VitalsSub(from, m.TryGetProperty("on", out var vo) && vo.ValueKind == JsonValueKind.True); break;
            case "bass": Bass(from, m.TryGetProperty("on", out var bo) && bo.ValueKind == JsonValueKind.True); break;
            case "near-id": NearId(from, S(m, "id"), m.TryGetProperty("hear", out var nh) && nh.ValueKind == JsonValueKind.True); break;
            case "near-hit": NearHit(from, Int(m, "rssi", 127)); break;
            case "near-cal": NearCalHeard(from, m); break;
            case "media": MediaCommand(m, from); break;
            case "key": if (S(m, "k") is { } k && MediaKeys.TryGetValue(k, out var mk)) Native.Key(mk, 2); break;
            case "vk":
                var st = Int(m, "s", 2);
                var vk = (byte)Math.Clamp(Int(m, "k", 255), 0, 255);
                var state = m.TryGetProperty("s", out _) && st is 0 or 1 ? st : 2;
                var held = Held.GetOrAdd(from, _ => new HashSet<byte>());
                lock (held) { if (state == 0) held.Add(vk); else if (state == 1) held.Remove(vk); }
                Native.Key(vk, state); break;
            case "combo":
                if (m.TryGetProperty("k", out var arr) && arr.ValueKind == JsonValueKind.Array && arr.GetArrayLength() <= 6)
                    Native.Combo(arr.EnumerateArray().Select(x => (byte)Math.Clamp(x.ValueKind == JsonValueKind.Number ? (int)x.GetDouble() : 0, 0, 255)).ToArray());
                break;
            case "mv": Native.Move(Int(m, "dx", 500), Int(m, "dy", 500)); break;
            case "btn":
                var bb = S(m, "b"); var a = S(m, "a");
                if (bb is "l" or "r" or "m" && a is "d" or "u" or "c") Native.Button(bb[0], a[0]); break;
            case "wheel": Native.Wheel(Int(m, "d", 2400)); break;
            case "zoom": Native.Zoom(Int(m, "d", 2400)); break;
            case "text": if (S(m, "s") is { Length: > 0 and <= 500 } s) Native.Text(s); break;
        }
    }

    static string runningSig = "";

    static async Task Socket(HttpContext ctx)
    {
        if (!Store.D.tokens.Contains(ctx.Request.Query["t"].ToString())) { ctx.Response.StatusCode = 401; return; }
        using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
        var gate = new SemaphoreSlim(1, 1);
        Clients[ws] = gate;
        var ua = ctx.Request.Headers.UserAgent.ToString();
        Names[ws] = DeviceName(ua);
        Remember(ws, ctx, ua, Names[ws]);
        if (IsPhone(ua)) { Phones[ws] = true; DevOf[ws] = DeviceBook.PageOpened(ctx.Request.Query["t"].ToString(), Names[ws], ua.Contains("AbxDock/"), ctx.Connection.RemoteIpAddress); Presence.Heard(ctx.Connection.RemoteIpAddress); Diag($"phone connected: {System.Text.RegularExpressions.Regex.Match(ua, @"AbxDock/[\d.]+").Value} {Names[ws]}"); }
        ClientsChanged?.Invoke(Clients.Count);
        if (Clients.Count == 1) Activity.Raise("phone", "Phone connected");
        var n = Media.Live;
        await SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "hello", host = Host, rec = Recorder.Recording, webv = WebPack.Version }));
        await SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "now", n.active, n.title, n.artist, n.album, n.app, n.status, n.playing, n.pos, n.dur, n.art }));
        try { await SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "running", ids = Wins.RunningApps() })); } catch { }
        await SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "game", on = Game.Name != "", name = Game.Name }));
        await SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "buds", list = Buds.All }));
        foreach (var a in Reminders.Current) await SendRaw(ws, gate, JsonSerializer.SerializeToUtf8Bytes(new { t = "alarm", a.id, a.text, a.due, a.kind }));
        var buf = new byte[8192];
        var msg = new MemoryStream();
        try
        {
            while (ws.State == WebSocketState.Open)
            {
                var r = await ws.ReceiveAsync(buf, CancellationToken.None);
                if (r.MessageType == WebSocketMessageType.Close) break;
                msg.Write(buf, 0, r.Count);
                if (!r.EndOfMessage) { if (msg.Length > 65536) break; continue; }
                try { OnMessage(JsonDocument.Parse(msg.ToArray()).RootElement, ws); } catch { }
                msg.SetLength(0);
            }
        }
        catch { }
        finally
        {
            Clients.TryRemove(ws, out _);
            Names.TryRemove(ws, out _);
            Links.TryRemove(ws, out _);
            Phones.TryRemove(ws, out _);
            if (DevOf.TryRemove(ws, out var left)) DeviceBook.PageClosed(left);
            Bass(ws, false); VitalsSub(ws, false); NearId(ws, null);
            if (Held.TryRemove(ws, out var stuck)) lock (stuck) foreach (var k in stuck) Native.Key(k, 1);
            ClientsChanged?.Invoke(Clients.Count);
            if (Clients.IsEmpty) Activity.Raise("phone-off", "Phone disconnected");
            try { if (ws.State == WebSocketState.Open) await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None); } catch { }
        }
    }

    // ---- http ----
    static async Task<JsonElement> Body(HttpContext ctx)
    {
        try { return (await JsonDocument.ParseAsync(ctx.Request.Body)).RootElement; }
        catch { return JsonDocument.Parse("{}").RootElement; }
    }
    static Task Reply(HttpContext ctx, int code, object data = null, string type = "application/json; charset=utf-8", string cache = "no-store")
    {
        ctx.Response.StatusCode = code;
        ctx.Response.Headers.CacheControl = cache;
        if (data == null) return Task.CompletedTask;
        ctx.Response.ContentType = type;
        return data switch
        {
            byte[] bytes => ctx.Response.Body.WriteAsync(bytes).AsTask(),
            string s => ctx.Response.WriteAsync(s),
            _ => ctx.Response.Body.WriteAsync(JsonSerializer.SerializeToUtf8Bytes(data, Json)).AsTask(),
        };
    }

    /// <summary>One line in diag.log (what the PC did, or what a phone reported).</summary>
    public static void Diag(string line)
    {
        try
        {
            var f = Path.Combine(Paths.Data, "diag.log");
            if (File.Exists(f) && new FileInfo(f).Length > 300_000) File.Delete(f);
            File.AppendAllText(f, $"{DateTime.Now:HH:mm:ss} pc {line}\n");
        }
        catch { }
    }

    static async Task Handle(HttpContext ctx)
    {
        var p = ctx.Request.Path.Value ?? "/";
        var post = HttpMethods.IsPost(ctx.Request.Method) || HttpMethods.IsPut(ctx.Request.Method);

        if (p == "/ws" && ctx.WebSockets.IsWebSocketRequest) { await Socket(ctx); return; }
        // The phone's screen on this PC: viewer windows only (loopback, with the app's own key).
        if (p == "/ws/cast" && ctx.WebSockets.IsWebSocketRequest)
        {
            var ct = ctx.Request.Query["t"].ToString();
            if (!(IsLocal(ctx) && (ct == LocalToken || Store.D.tokens.Contains(ct)))) { ctx.Response.StatusCode = 401; return; }
            await Cast.Watch(ctx);
            return;
        }
        // The PC's screen, live, with touch control (paired phones only).
        if (p == "/ws/screen" && ctx.WebSockets.IsWebSocketRequest)
        {
            if (!Store.D.tokens.Contains(ctx.Request.Query["t"].ToString())) { ctx.Response.StatusCode = 401; return; }
            using var sws = await ctx.WebSockets.AcceptWebSocketAsync();
            await ScreenCast.Serve(sws, ctx.Request.Query["q"].ToString());
            return;
        }

        // The Android app, so a phone can install it straight from the PC: http://<pc>:7878/app
        // /app/full is the build with "Notifications on PC"; the app fetches it to update itself (see Installer.kt).
        if (p is "/app" or "/AbxDock.apk" or "/app/full")
        {
            var name = p == "/app/full" ? "AbxDock-full.apk" : "AbxDock.apk";
            var apk = Path.Combine(AppContext.BaseDirectory, name);
            if (!File.Exists(apk)) { await Reply(ctx, 404, "The Android app isn't bundled with this build.", "text/plain"); return; }
            ctx.Response.Headers.ContentDisposition = $"attachment; filename=\"{name}\"";
            await Reply(ctx, 200, await File.ReadAllBytesAsync(apk), "application/vnd.android.package-archive");
            return;
        }

        if (!p.StartsWith("/api/"))
        {
            var rel = p == "/" ? "index.html" : Uri.UnescapeDataString(p[1..]);
            var file = Path.GetFullPath(Path.Combine(Paths.Web, rel));
            if (!file.StartsWith(Paths.Web, StringComparison.OrdinalIgnoreCase) || !File.Exists(file)) { await Reply(ctx, 404, "not found", "text/plain"); return; }
            Mime.TryGetValue(Path.GetExtension(file).ToLowerInvariant(), out var mt);
            await Reply(ctx, 200, await File.ReadAllBytesAsync(file), mt ?? "application/octet-stream", rel.StartsWith("vendor/") ? "max-age=31536000, immutable" : "no-store");
            return;
        }

        // Who am I — the same details as the UDP beacon, for USB (adb reverse) and typed-in addresses.
        if (p == "/api/hello") { await Reply(ctx, 200, Hello()); return; }

        // The web UI as one zip, for the copy inside the phone app (public, like the pages themselves).
        if (p == "/api/web.zip")
        {
            var bytes = WebPack.Zip(out var v);
            ctx.Response.Headers["x-webv"] = v;
            await Reply(ctx, 200, bytes, "application/zip");
            return;
        }

        if (p == "/api/pair" && post)
        {
            if (DateTime.UtcNow < lockUntil) { await Reply(ctx, 429, new { error = "Too many attempts. Wait a minute." }); return; }
            var body = await Body(ctx);
            if (S(body, "pin") != Store.D.pin) { if (++bad >= 5) { bad = 0; lockUntil = DateTime.UtcNow.AddMinutes(1); } await Reply(ctx, 403, new { }); return; }
            bad = 0;
            var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
            Store.Update(d => d.tokens.Add(token));
            Activity.Raise("phone", "New device paired");
            await Reply(ctx, 200, new { token, host = Host, fp = Tls.Fingerprint, https = HttpsPort });
            return;
        }

        var tok = ctx.Request.Headers["x-token"].ToString();
        if (tok == "") tok = ctx.Request.Query["t"].ToString();
        if (!Store.D.tokens.Contains(tok) && !(tok == LocalToken && IsLocal(ctx))) { await Reply(ctx, 401, new { }); return; }

        if (p.StartsWith("/api/hub/")) { await HubApi(ctx, p, post); return; }
        if (p.StartsWith("/api/phone/")) DeviceBook.Heard(tok, ctx.Connection.RemoteIpAddress);

        switch (p)
        {
            case "/api/apps":
                if (ctx.Request.Query.ContainsKey("fresh")) _ = Apps.Refresh(TimeSpan.FromSeconds(20));   // the Library was opened
                await Reply(ctx, 200, Apps.All.Select(a => new { a.id, a.name, a.cat, uses = Store.D.usage.TryGetValue(a.id, out var u) ? u : 0 }));
                return;
            case "/api/caps":
                await Reply(ctx, 200, new { host = Host, ffmpeg = Recorder.FindFfmpeg() != "", recording = Recorder.Recording, scrcpy = Scrcpy.Find() != "" });
                return;
            case "/api/layout":
                if (!post)
                {
                    var layout = Store.D.layout.Where(id => Apps.Find(id) != null).ToList();
                    await Reply(ctx, 200, new { layout = layout.Count > 0 ? layout : Apps.Suggested(Store.D.per_page), per_page = Store.D.per_page });
                    return;
                }
                {
                    var body = await Body(ctx);
                    var list = body.TryGetProperty("layout", out var l) && l.ValueKind == JsonValueKind.Array
                        ? l.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()).ToList() : new List<string>();
                    var per = Int(body, "per_page", 100);
                    Store.Update(d => { d.layout = list; d.per_page = per is 4 or 6 or 8 or 12 ? per : 8; });
                    Broadcast(new { t = "layout" });                    // the other screens show the same dock
                    await Reply(ctx, 204);
                }
                return;
            case "/api/launch" when post:
                {
                    var a = Apps.Find(S(await Body(ctx), "id") ?? "");
                    if (a == null) { await Reply(ctx, 404, new { }); return; }
                    Apps.Launch(a);
                    await Reply(ctx, 204);
                }
                return;
            // ---- open windows and browser tabs ----
            case "/api/windows":
                await Reply(ctx, 200, Wins.List());
                return;
            case "/api/window" when post:
                {
                    var b = await Body(ctx);
                    await Reply(ctx, Wins.Act(S(b, "h"), S(b, "a")) ? 200 : 404, new { });
                    return;
                }
            case "/api/tabs":
                await Reply(ctx, 200, await Wins.Tabs(ctx.Request.Query["h"].ToString()));
                return;
            case "/api/tab" when post:
                {
                    var b = await Body(ctx);
                    var ok = await Wins.TabAct(S(b, "h"), b.TryGetProperty("i", out var iv) && iv.ValueKind == JsonValueKind.Number ? iv.GetInt32() : -1, S(b, "a"));
                    await Reply(ctx, ok ? 200 : 404, new { });
                    return;
                }
            case "/api/winicon":
                {
                    var exe = Wins.ExeOf(ctx.Request.Query["h"].ToString());
                    var png = exe is { Length: > 0 } ? await Apps.FileIcon(exe) : null;
                    if (png == null) { await Reply(ctx, 404); return; }
                    await Reply(ctx, 200, png, "image/png", "max-age=600");
                    return;
                }
            // ---- routines (self-writing automations) ----
            case "/api/routines" when !post:
                await Reply(ctx, 200, new
                {
                    routines = Store.D.routines.Select(r => new { r.id, r.name, r.at, apps = r.apps.Select(id => new { id, name = Apps.Find(id)?.name }).Where(x => x.name != null), r.urls }),
                    suggestions = Routines.Suggestions(),
                });
                return;
            case "/api/routines" when post:
                {
                    var b = await Body(ctx);
                    string[] Arr(string k) => b.TryGetProperty(k, out var x) && x.ValueKind == JsonValueKind.Array ? x.EnumerateArray().Select(e => e.GetString() ?? "").ToArray() : Array.Empty<string>();
                    var r = Routines.Save(S(b, "name"), Arr("apps"), Arr("urls"), S(b, "at"));
                    await Reply(ctx, 200, new { r.id, r.name });
                    return;
                }
            case "/api/routines/run" when post:
                {
                    var name = await Routines.Run(S(await Body(ctx), "id") ?? "");
                    await Reply(ctx, name == null ? 404 : 200, new { name });
                    return;
                }
            case "/api/routines/delete" when post:
                Routines.Delete(S(await Body(ctx), "id") ?? "");
                await Reply(ctx, 200, new { });
                return;

            // ---- local AI (Ollama on this PC) ----
            case "/api/ai":
                {
                    var (up, models) = await Ai.Status();
                    await Reply(ctx, 200, new { up, models, installed = AiRuntime.Exe() != "", ready = AiRuntime.Exe() != "" && AiRuntime.HasModels(), setup = AiRuntime.SetupBusy });
                    return;
                }
            case "/api/ai/warm" when post:
                _ = Ai.Warm();
                await Reply(ctx, 204);
                return;
            case "/api/ai/chat" when post:
                {
                    var body = await Body(ctx);
                    ctx.Response.StatusCode = 200;
                    ctx.Response.ContentType = "application/x-ndjson; charset=utf-8";
                    ctx.Response.Headers.CacheControl = "no-store";
                    try { await Ai.Chat(body, ctx.Response.Body, ctx.RequestAborted); } catch { }
                    return;
                }

            // ---- phone notifications in the Dynamic Island ----
            case "/api/phone/notif" when post:
                await Reply(ctx, 200, new { needIcon = PhoneHub.Post(tok, await Body(ctx)) });
                return;
            case "/api/phone/gone" when post:
                PhoneHub.Gone(tok, S(await Body(ctx), "key") ?? "");
                await Reply(ctx, 200, new { });
                return;
            // the phone's apps (names first, then pictures in batches), to be opened on the PC
            // the phone's screen, streamed up as H.264 frames (see Cast.cs)
            case "/api/cast/up" when post:
                Presence.Heard(ctx.Connection.RemoteIpAddress);
                await Cast.Ingest(ctx);
                return;
            case "/api/phone/apps" when post:
                {
                    Presence.Heard(ctx.Connection.RemoteIpAddress);
                    var b = await Body(ctx);
                    if (b.TryGetProperty("icons", out var ic) && ic.ValueKind == JsonValueKind.Object) { PhoneApps.SetIcons(ic); await Reply(ctx, 200, new { }); return; }
                    if (DeviceBook.NameOf(tok) is not { } owner) { await Reply(ctx, 503, new { }); return; }    // it tries again once it has said who it is
                    var need = b.TryGetProperty("apps", out var ap) && ap.ValueKind == JsonValueKind.Array ? PhoneApps.Set(owner, ap) : new List<string>();
                    await Reply(ctx, 200, new { need });
                    return;
                }
            // a file sent from the phone's share sheet: saved in Downloads\AbxDock and put on the notch's Tray
            case "/api/phone/file/status":
                await Reply(ctx, 200, new { have = PartLength(ctx.Request.Query["id"].ToString()) });
                return;
            case "/api/phone/file" when post:
                {
                    Presence.Heard(ctx.Connection.RemoteIpAddress);
                    var path = await SaveUpload(ctx);
                    if (path == null) { await Reply(ctx, ctx.Response.StatusCode); return; }          // a resumable upload that isn't finished yet
                    Activity.Raise("phone", "Received " + Path.GetFileName(path));
                    await Reply(ctx, 204);
                    return;
                }
            case "/api/phone/mirror" when post:                  // this phone's screen on the PC (scrcpy)
                {
                    var ip = ctx.Connection.RemoteIpAddress;
                    var phoneIp = ip == null || System.Net.IPAddress.IsLoopback(ip) ? "" : (ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip).ToString();
                    var msg = await Scrcpy.Show(phoneIp);
                    Activity.Raise("phone", msg);
                    await Reply(ctx, 200, new { msg });
                    return;
                }
            // What the phone's screen view sees, appended to a log on the PC (so a problem can be read without a cable).
            case "/api/diag" when post:
                try
                {
                    var f = Path.Combine(Paths.Data, "diag.log");
                    if (File.Exists(f) && new FileInfo(f).Length > 300_000) File.Delete(f);
                    var line = $"{DateTime.Now:HH:mm:ss} {ctx.Connection.RemoteIpAddress} {(await Body(ctx)).GetRawText()}";
                    File.AppendAllText(f, line + "\n");
                }
                catch { }
                await Reply(ctx, 204);
                return;
            // "bring it close" with AbxDock in the background on the phone
            case "/api/phone/near" when post:
                Presence.Heard(ctx.Connection.RemoteIpAddress);
                await Reply(ctx, 200, NearAway(tok, await Body(ctx)));
                return;
            case "/api/phone/poll":
                Presence.Heard(ctx.Connection.RemoteIpAddress);
                await Reply(ctx, 200, await PhoneHub.Poll(tok, ctx.RequestAborted));
                return;
            // music playing on this phone (shown on the PC's notch and on every dock screen, lyrics included) and its battery
            case "/api/phone/media" when post:
                Presence.Heard(ctx.Connection.RemoteIpAddress);
                Media.FromPhone(DeviceBook.NameOf(tok) ?? tok, await Body(ctx));
                await Reply(ctx, 204);
                return;
            case "/api/phone/status" when post:
                Presence.Heard(ctx.Connection.RemoteIpAddress);
                PhoneHub.Status(tok, await Body(ctx));
                await Reply(ctx, 204);
                return;
            // settings the PC acts on (lock when the phone leaves, clipboard bridge)
            case "/api/pcprefs":
                if (post)
                {
                    var b = await Body(ctx);
                    Store.Update(d =>
                    {
                        if (b.TryGetProperty("lockAway", out var la) && la.ValueKind is JsonValueKind.True or JsonValueKind.False) d.pc.lockAway = la.GetBoolean();
                        if (b.TryGetProperty("clipboard", out var cb) && cb.ValueKind is JsonValueKind.True or JsonValueKind.False) d.pc.clipboard = cb.GetBoolean();
                    });
                }
                await Reply(ctx, 200, Store.D.pc);
                return;
            // a picture the phone copied or screenshotted: raw bytes in, onto the PC's clipboard
            case "/api/clipboard/image" when post:
                {
                    Presence.Heard(ctx.Connection.RemoteIpAddress);
                    ctx.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>()!.MaxRequestBodySize = 30_000_000;
                    using var ms = new MemoryStream();
                    await ctx.Request.Body.CopyToAsync(ms);
                    await Reply(ctx, await Clip.FromPhoneImage(ms.ToArray()) ? 204 : 400);
                    return;
                }
            case "/api/clipboard" when post:
                Presence.Heard(ctx.Connection.RemoteIpAddress);
                await Clip.FromPhone(S(await Body(ctx), "text"));
                await Reply(ctx, 204);
                return;
            // a lyric card made on the phone: saved in Pictures\AbxDock and copied to the clipboard
            case "/api/card" when post:
                {
                    var png = System.Text.RegularExpressions.Regex.Match(S(await Body(ctx), "png") ?? "", "^data:image/png;base64,(.+)$");
                    if (!png.Success) { await Reply(ctx, 400, new { }); return; }
                    var file = await Card.Save(Convert.FromBase64String(png.Groups[1].Value));
                    await Reply(ctx, 200, new { ok = file != null });
                    return;
                }
            // frames per second need Windows' permission (once); this asks for it, on the PC
            // to-dos and their reminders, for the phone's Reminders panel and the phone's notification buttons
            case "/api/todos":
                if (post)
                {
                    var b = await Body(ctx);
                    long due = b.TryGetProperty("due", out var dv) && dv.ValueKind == JsonValueKind.Number ? dv.GetInt64() : 0;
                    var id = Reminders.Add(S(b, "text"), due, S(b, "repeat") ?? "");
                    if (id == "") { await Reply(ctx, 400, new { }); return; }
                }
                await Reply(ctx, 200, Reminders.List());
                return;
            case "/api/todo/act" when post:
                {
                    var b = await Body(ctx);
                    var id = S(b, "id") ?? "";
                    switch (S(b, "a"))
                    {
                        case "done": Reminders.Done(id); break;
                        case "snooze": Reminders.Snooze(id, Int(b, "min", 1440)); break;
                        case "delete": Reminders.Delete(id); break;
                        default: await Reply(ctx, 400, new { }); return;
                    }
                    await Reply(ctx, 204);
                    return;
                }
            case "/api/buds":
                await Reply(ctx, 200, Buds.All);
                return;
            case "/api/fps":
                await Reply(ctx, 200, new { status = Fps.Status, tool = Fps.Tool() != "" });
                return;
            case "/api/fps/allow" when post:
                await Reply(ctx, 200, new { ok = await Task.Run(Fps.Allow) });
                return;

            // Upcoming events (the same calendars the notch shows), for Standby's "Up next".
            case "/api/cal":
                {
                    var (evs, source) = await AbxDock.Notch.Calendar.Load(DateTime.Today, DateTime.Today.AddDays(2));
                    static long Ms(DateTime d) => new DateTimeOffset(d).ToUnixTimeMilliseconds();
                    await Reply(ctx, 200, new { source, linked = Store.D.notch.calendars.Count, events = evs.Select(e => new { e.title, start = Ms(e.start), end = Ms(e.end), e.allDay, e.where }) });
                    return;
                }
            case "/api/lyrics":
                {
                    var q = ctx.Request.Query;
                    double.TryParse(q["dur"], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var dur);
                    await Reply(ctx, 200, await Lyrics.Find(q["title"].ToString(), q["artist"].ToString(), q["album"].ToString(), dur));
                }
                return;
            case "/api/art":
                var named = Media.CoverNamed(ctx.Request.Query["k"], out var picture, out var pictureType);
                if (picture == null) { await Reply(ctx, 404, new { }); return; }
                await Reply(ctx, 200, picture, pictureType, named ? "max-age=86400" : "no-store");
                return;
            case "/api/key" when post:          // REST fallback when the socket is down
                {
                    var k = S(await Body(ctx), "key");
                    if (k == null || !MediaKeys.TryGetValue(k, out var vk)) { await Reply(ctx, 400, new { }); return; }
                    Native.Key(vk, 2);
                    await Reply(ctx, 204);
                }
                return;
            case "/api/shot" when post:
                {
                    var png = Native.Screenshot();
                    var file = Path.Combine(Paths.Pictures, $"screenshot-{DateTimeOffset.Now.ToUnixTimeMilliseconds()}.png");
                    await File.WriteAllBytesAsync(file, png);
                    ctx.Response.Headers["x-saved"] = Uri.EscapeDataString(file);
                    Activity.Raise("shot", "Screenshot saved");
                    await Reply(ctx, 200, png, "image/png");
                }
                return;
            case "/api/clip" when post:
                {
                    var f = Path.Combine(Paths.Pictures, Path.GetFileName(S(await Body(ctx), "file") ?? ""));
                    if (!File.Exists(f)) { await Reply(ctx, 404, new { }); return; }
                    await Ui.Run(() => Native.ClipboardImage(f));
                    await Reply(ctx, 204);
                }
                return;
            case "/api/sign" when post:
                {
                    var body = await Body(ctx);
                    var m = System.Text.RegularExpressions.Regex.Match(S(body, "png") ?? "", "^data:image/png;base64,(.+)$");
                    if (!m.Success) { await Reply(ctx, 400, new { }); return; }
                    var outp = Path.Combine(Paths.Pictures, $"signature-{DateTimeOffset.Now.ToUnixTimeMilliseconds()}.png");
                    await File.WriteAllBytesAsync(outp, Convert.FromBase64String(m.Groups[1].Value));
                    var action = S(body, "action");
                    if (action is "copy" or "paste")
                    {
                        await Ui.Run(() => Native.ClipboardImage(outp));
                        if (action == "paste") _ = Task.Delay(120).ContinueWith(_ => Native.Combo(new byte[] { 17, 86 }));
                    }
                    Activity.Raise("sign", action == "paste" ? "Signature pasted" : "Signature saved");
                    await Reply(ctx, 200, new { saved = outp });
                }
                return;
            case "/api/rec" when post:
                {
                    var on = (await Body(ctx)).TryGetProperty("on", out var o) && o.ValueKind == JsonValueKind.True;
                    if (on)
                    {
                        if (!Recorder.Start()) { await Reply(ctx, 409, new { error = Recorder.Recording ? "Already recording" : "Recording needs ffmpeg installed on the PC" }); return; }
                        await Reply(ctx, 200, new { recording = true });
                    }
                    else await Reply(ctx, 200, new { recording = false, saved = Recorder.Stop() });
                }
                return;
            case "/api/bright":
                {
                    var d = post ? S(await Body(ctx), "d") ?? "" : "";
                    if (d != "" && !System.Text.RegularExpressions.Regex.IsMatch(d, @"^[+=-]?\d{1,3}$")) { await Reply(ctx, 400, new { }); return; }
                    var lvl = await Task.Run(() => Native.Brightness(d));
                    if (lvl < 0) { await Reply(ctx, 501, new { error = "This display has no software brightness control" }); return; }
                    if (d != "") Activity.Raise("bright", lvl.ToString());
                    await Reply(ctx, 200, new { level = lvl });
                }
                return;
            case "/api/sys" when post:
                {
                    var a = S(await Body(ctx), "a");
                    if (a == "lock") Native.Lock();
                    else if (a == "sleep") _ = Task.Delay(300).ContinueWith(_ => Diag($"sleep via {Native.Sleep()}"));
                    else { await Reply(ctx, 400, new { }); return; }
                    await Reply(ctx, 204);
                }
                return;
        }
        // A file sent from the notch's Tray to this phone.
        if (p.StartsWith("/api/file/"))
        {
            var it = AbxDock.Notch.Shelf.Find(p.Split('/').Last());
            if (it == null || !File.Exists(it.path)) { await Reply(ctx, 404, new { }); return; }
            Fetched[it.id] = DateTime.UtcNow;
            ctx.Response.Headers.ContentDisposition = $"attachment; filename*=UTF-8''{Uri.EscapeDataString(it.name)}";
            ctx.Response.ContentType = "application/octet-stream";
            ctx.Response.Headers.AcceptRanges = "bytes";
            await using var fs = File.OpenRead(it.path);
            // a download that broke off resumes from where it got to ("Range: bytes=N-")
            long start = 0;
            var rg = System.Text.RegularExpressions.Regex.Match(ctx.Request.Headers.Range.ToString(), @"^bytes=(\d+)-");
            if (rg.Success && long.TryParse(rg.Groups[1].Value, out var from) && from > 0 && from < fs.Length)
            {
                start = from; fs.Seek(start, SeekOrigin.Begin);
                ctx.Response.StatusCode = 206;
                ctx.Response.Headers.ContentRange = $"bytes {start}-{fs.Length - 1}/{fs.Length}";
            }
            else ctx.Response.StatusCode = 200;
            ctx.Response.ContentLength = fs.Length - start;
            long total = fs.Length, sent = start, lastTick = 0;
            var chunk = new byte[256 * 1024];
            try
            {
                int n;
                while ((n = await fs.ReadAsync(chunk)) > 0)
                {
                    await ctx.Response.Body.WriteAsync(chunk.AsMemory(0, n));
                    sent += n;
                    if (Environment.TickCount64 - lastTick > 33) { lastTick = Environment.TickCount64; FileProgress?.Invoke(it.id, sent, total); }
                }
            }
            finally { FileProgress?.Invoke(it.id, sent, total); }
            return;
        }

        // a clipboard picture, for the phone to fetch and for AbxHub's list
        if (p.StartsWith("/api/clipimg/"))
        {
            var png = Clip.Image(p.Split('/').Last());
            if (png == null) { await Reply(ctx, 404, new { }); return; }
            await Reply(ctx, 200, png, "image/png", "max-age=3600");
            return;
        }

        if (p.StartsWith("/api/icon/"))
        {
            var a = Apps.Find(p.Split('/').Last());
            if (a == null || !await Apps.EnsureIcon(a)) { await Reply(ctx, 404, new { }, cache: "max-age=86400"); return; }
            await Reply(ctx, 200, Apps.IconBytes(a.id), "image/png", "max-age=604800, immutable");
            return;
        }
        await Reply(ctx, 404, new { });
    }
}
