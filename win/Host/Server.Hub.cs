using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.Tasks;
using AbxDock.Notch;
using Microsoft.AspNetCore.Http;

namespace AbxDock.Host;

/// <summary>
/// What AbxHub (the window inside AbxDock) reads and does. The page runs on this PC and reaches the server over the
/// loopback address with a key that exists only in this process's memory, so nothing outside the PC can use these calls.
/// </summary>
public static partial class Server
{
    /// <summary>Changes every run; handed only to the Hub window.</summary>
    public static readonly string LocalToken = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
    static bool IsLocal(HttpContext ctx) => ctx.Connection.RemoteIpAddress is { } ip && IPAddress.IsLoopback(ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip) && !ctx.Request.Headers.ContainsKey("Forwarded");

    // ---- who is connected, for the Devices page ----
    sealed record Link(string name, string ver, string ip, bool phone, DateTime since);
    static readonly ConcurrentDictionary<WebSocket, Link> Links = new();

    static void Remember(WebSocket ws, HttpContext ctx, string ua, string name)
    {
        var ver = System.Text.RegularExpressions.Regex.Match(ua, @"AbxDock/([\d.]+)").Groups[1].Value;
        var ip = ctx.Connection.RemoteIpAddress;
        var s = ip == null ? "" : (ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip).ToString();
        Links[ws] = new Link(name == "" ? (IsPhone(ua) ? "Phone" : "Browser") : name, ver, s, IsPhone(ua), DateTime.UtcNow);
    }

    static string RouteOf(string ip) =>
        ip is "127.0.0.1" or "::1" ? (Usb.Cable ? "usb" : "wifi") : TailnetAddresses().Count > 0 && System.Net.IPAddress.TryParse(ip, out var a) && IsTailnet(a) ? "tailscale" : "wifi";

    static bool fwOk = true; static DateTime fwAt = DateTime.MinValue;
    public static string PhoneVersion() { var name = DeviceBook.Active?.name; return Links.Values.Where(l => l.phone && l.ver != "").OrderByDescending(l => l.name == name).Select(l => l.ver).FirstOrDefault() ?? ""; }
    public static bool Firewalled()
    {
        if (DateTime.UtcNow - fwAt > TimeSpan.FromSeconds(90)) { fwAt = DateTime.UtcNow; _ = Task.Run(() => { try { fwOk = Firewall.Ready(); } catch { } }); }
        return fwOk;
    }

    // ---- files into the Tray / to the phone ----
    /// <summary>
    /// Sends Tray files to the device in use (the one the Send tile names). With the dock page open the page downloads them; with the app closed, its background
    /// service does (through its poll), right away if no page is connected, otherwise if the page hasn't started in a moment.
    /// Returns false when no phone is reachable at all.
    /// </summary>
    public static bool SendFiles(List<ShelfItem> items)
    {
        if (items.Count == 0) return true;
        if (DeviceBook.Active is not { Online: true } to) return false;
        var sentAt = DateTime.UtcNow;
        var open = to.pages > 0;
        foreach (var i in items) ToDevice(to.name, new { t = "file", i.id, i.name, i.size });
        _ = Task.Run(async () =>
        {
            if (open) await Task.Delay(3500);
            foreach (var i in items)
                if (!FetchedSince(i.id, sentAt)) PhoneHub.BroadcastTo(to.name, new { a = "file", id = i.id, name = i.name, size = i.size });
        });
        return true;
    }

    /// <summary>Saves an uploaded body into Downloads\AbxDock under a safe, unused name and puts it on the Tray.</summary>
    static string PartPath(string id) => Path.Combine(Paths.Data, "parts", new string(id.Where(char.IsLetterOrDigit).Take(40).ToArray()) + ".part");
    /// <summary>How many bytes of a resumable upload have arrived (0 when none).</summary>
    static long PartLength(string id) { try { var f = PartPath(id); return File.Exists(f) ? new FileInfo(f).Length : 0; } catch { return 0; } }

    /// <summary>
    /// A file from the phone. With an upload id it is resumable: the bytes land in a part file, "offset" says where this
    /// request continues from, and the file is finished only when "total" bytes are there. A break in the connection keeps
    /// what arrived, and the phone asks how much that was and carries on.
    /// </summary>
    static async Task<string> SaveUpload(HttpContext ctx)
    {
        ctx.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>()!.MaxRequestBodySize = null;
        var uid = ctx.Request.Query["id"].ToString();
        if (uid != "" && long.TryParse(ctx.Request.Query["total"], out var want) && long.TryParse(ctx.Request.Query["offset"], out var off))
        {
            Directory.CreateDirectory(Path.Combine(Paths.Data, "parts"));
            var part = PartPath(uid);
            var have = PartLength(uid);
            if (off != have) { ctx.Response.StatusCode = 409; ctx.Response.Headers["x-have"] = have.ToString(); return null; }
            try { await using var fs = new FileStream(part, FileMode.Append, FileAccess.Write, FileShare.Read); await ctx.Request.Body.CopyToAsync(fs); }
            catch { }
            if (PartLength(uid) < want) { ctx.Response.StatusCode = 202; ctx.Response.Headers["x-have"] = PartLength(uid).ToString(); return null; }
            var fin = UniquePath(ctx.Request.Query["name"].ToString());
            File.Move(part, fin, true);
            Shelf.Add(new[] { fin });
            return fin;
        }
        var q = ctx.Request.Query["name"].ToString();
        var path = UniquePath(q);
        await using (var fs = File.Create(path)) await ctx.Request.Body.CopyToAsync(fs);
        Shelf.Add(new[] { path });
        return path;
    }

    static string UniquePath(string q)
    {
        var name = new string((q.Length > 0 ? q : "file").Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c).ToArray()).Trim().TrimStart('.');
        if (name == "") name = "file";
        var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "AbxDock");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, name);
        for (int n = 2; File.Exists(path); n++) path = Path.Combine(dir, Path.GetFileNameWithoutExtension(name) + $" ({n})" + Path.GetExtension(name));
        return path;
    }

    // ---- /api/hub/* ----
    static async Task HubApi(HttpContext ctx, string p, bool post)
    {
        switch (p)
        {
            case "/api/hub/state":
                await Reply(ctx, 200, await HubState());
                return;

            case "/api/hub/prefs" when post:
                {
                    var b = await Body(ctx);
                    var k = S(b, "k") ?? "";
                    if (!b.TryGetProperty("v", out var v)) { await Reply(ctx, 400, new { }); return; }
                    var ok = await Ui.Run(() => AbxDock.App.SetPref(k, v));
                    await Reply(ctx, ok ? 200 : 400, await HubPrefs());
                    return;
                }

            case "/api/hub/clip":
                if (post)
                {
                    var b = await Body(ctx);
                    var id = S(b, "id") ?? "";
                    switch (S(b, "a"))
                    {
                        case "copy": if (Clip.Find(id) is { } c1) { if (c1.kind == "image") await Clip.CopyImageToPc(c1.id); else await Clip.CopyToPc(c1.text); } break;
                        case "send": if (Clip.Find(id) is { } c2) { if (c2.kind == "image") Clip.SendImageToPhones(c2.id); else Clip.SendToPhones(c2.text); } break;
                        case "delete": Clip.Delete(id); break;
                        case "clear": Clip.Clear(); break;
                        case "pin": Clip.Pin(id); break;
                    }
                }
                await Reply(ctx, 200, Clip.History.Select(c => new { c.id, c.text, c.at, c.from, c.pinned, c.kind }));
                return;

            case "/api/hub/files":
                if (post)
                {
                    var b = await Body(ctx);
                    var id = S(b, "id") ?? "";
                    var it = Shelf.Find(id);
                    string msg = "";
                    switch (S(b, "a"))
                    {
                        case "open": if (it != null) Shelf.Open(id); break;
                        case "reveal": if (it != null && File.Exists(it.path)) Process.Start("explorer.exe", $"/select,\"{it.path}\""); break;
                        case "remove": Shelf.Remove(id); break;
                        case "clear": Shelf.Clear(); break;
                        case "send": msg = it != null && SendFiles(new List<ShelfItem> { it }) ? "Sending to your phone" : "No phone is connected"; break;
                        case "sendall": msg = SendFiles(Shelf.Items.ToList()) ? "Sending to your phone" : "No phone is connected"; break;
                    }
                    await Reply(ctx, 200, new { msg });
                    return;
                }
                await Reply(ctx, 200, Shelf.Items.Select(i => new { i.id, i.name, i.size, i.added, ext = Path.GetExtension(i.name).TrimStart('.').ToLowerInvariant() }));
                return;

            case "/api/hub/thumb":
                {
                    var it = Shelf.Find(ctx.Request.Query["id"].ToString());
                    if (it == null) { await Reply(ctx, 404); return; }
                    var url = await Shelf.Thumb(it);
                    var m = System.Text.RegularExpressions.Regex.Match(url ?? "", "^data:image/png;base64,(.+)$");
                    if (!m.Success) { await Reply(ctx, 404); return; }
                    await Reply(ctx, 200, Convert.FromBase64String(m.Groups[1].Value), "image/png", "max-age=600");
                    return;
                }

            case "/api/hub/upload" when post:
                {
                    var path = await SaveUpload(ctx);
                    await Reply(ctx, 200, new { name = Path.GetFileName(path) });
                    return;
                }

            case "/api/hub/phone":
                if (post)
                {
                    var b = await Body(ctx);
                    var ip = Presence.LastIp?.ToString() ?? "";
                    string msg = S(b, "a") switch
                    {
                        "open" => await Scrcpy.OpenApp(S(b, "p") ?? "", ip),
                        "mirror" => await Scrcpy.Show(ip),
                        _ => "",
                    };
                    if (msg != "") Activity.Raise("phone", msg);
                    await Reply(ctx, 200, new { msg });
                    return;
                }
                await Reply(ctx, 200, new { apps = PhoneApps.ForNotch(), adb = await AdbLink.Status(), scrcpy = Scrcpy.Find() != "" });
                return;

            case "/api/hub/calendars":
                {
                    string msg = "";
                    if (post)
                    {
                        var b = await Body(ctx);
                        if (S(b, "a") == "add")
                        {
                            var url = (S(b, "url") ?? "").Trim();
                            if (!(url.StartsWith("https://") || url.StartsWith("webcal://")) || url.Contains(' ')) { await Reply(ctx, 400, new { msg = "Paste your calendar’s iCal link (it starts with https:// or webcal://)" }); return; }
                            if (Store.D.notch.calendars.Contains(url)) { await Reply(ctx, 400, new { msg = "That calendar is already linked" }); return; }
                            try { var name = await AbxDock.Notch.Calendar.Probe(url); Store.Update(d => d.notch.calendars.Add(url)); msg = $"Linked {name}"; }
                            catch { await Reply(ctx, 400, new { msg = "That link isn’t a calendar" }); return; }
                        }
                        else if (S(b, "a") == "remove")
                        {
                            var i = Int(b, "i", 1000);
                            Store.Update(d => { if (i >= 0 && i < d.notch.calendars.Count) d.notch.calendars.RemoveAt(i); });
                            msg = "Calendar removed";
                        }
                        AbxDock.App.CalendarChanged();
                    }
                    string Host(string u) { try { return new Uri(u.Replace("webcal://", "https://")).Host; } catch { return "calendar"; } }
                    await Reply(ctx, 200, new { msg, list = Store.D.notch.calendars.Select((u, i) => new { i, host = Host(u) }).ToList() });
                    return;
                }

            case "/api/hub/ai":
                if (post)
                {
                    var b = await Body(ctx);
                    Store.Update(d =>
                    {
                        if (b.TryGetProperty("stop", out var sv) && sv.ValueKind is JsonValueKind.True or JsonValueKind.False) d.pc.aiStop = sv.GetBoolean();
                        if (b.TryGetProperty("idle", out var iv) && iv.ValueKind == JsonValueKind.Number) d.pc.aiIdleMin = Math.Clamp(iv.GetInt32(), 1, 60);
                    });
                    if (b.TryGetProperty("setup", out var su) && su.ValueKind == JsonValueKind.True) AiRuntime.StartSetup();
                    if (b.TryGetProperty("stopNow", out var sn) && sn.ValueKind == JsonValueKind.True) AiRuntime.Stop();
                }
                {
                    var pc = Store.D.pc;
                    var (up, models) = await Ai.Status();
                    await Reply(ctx, 200, new { ready = AiRuntime.Exe() != "" && AiRuntime.HasModels(), setup = AiRuntime.SetupBusy, step = AiRuntime.SetupStep, pct = AiRuntime.SetupPct, error = AiRuntime.SetupError, stop = pc.aiStop, idle = pc.aiIdleMin, installed = AiRuntime.Exe() != "", running = up || AiRuntime.Running, models });
                }
                return;

            // ring a phone (or every phone) so it can be found; name = which device
            case "/api/hub/find" when post:
                {
                    var b = await Body(ctx);
                    var dev = S(b, "dev") ?? "";
                    PhoneHub.BroadcastTo(dev, S(b, "a") == "stop" ? new { a = "find-stop" } : new { a = "find" });
                    await Reply(ctx, 200, new { });
                    return;
                }
            case "/api/hub/callme" when post:
                {
                    var b = await Body(ctx);
                    _ = Ai.Warm();
                    PhoneHub.BroadcastTo(S(b, "dev") ?? "", new { a = "call-me", text = string.IsNullOrWhiteSpace(S(b, "text")) ? "Hi, this is your AbxDock assistant. Just checking that calls work." : S(b, "text") });
                    await Reply(ctx, 200, new { });
                    return;
                }
            case "/api/hub/main" when post:
                DeviceBook.Choose(S(await Body(ctx), "dev") ?? "");
                await Reply(ctx, 200, new { });
                return;
            case "/api/hub/nick" when post:
                {
                    var b = await Body(ctx);
                    var dev = S(b, "dev") ?? ""; var nick = (S(b, "name") ?? "").Trim();
                    if (nick.Length > 30) nick = nick[..30];
                    if (dev == "@pc") Store.Update(d => d.pc.name = nick == Environment.MachineName ? "" : nick);      // this PC itself
                    else if (dev != "") Store.Update(d => { if (nick == "" || nick == dev) d.pc.nicks.Remove(dev); else d.pc.nicks[dev] = nick.Length > 30 ? nick[..30] : nick; });
                    await Reply(ctx, 200, new { });
                    return;
                }
            case "/api/hub/automations":
                if (post)
                {
                    var b = await Body(ctx);
                    var id = S(b, "id") ?? "";
                    switch (S(b, "a"))
                    {
                        case "save": Automations.Save(id, S(b, "name"), S(b, "when"), S(b, "whenValue"), S(b, "days"), S(b, "act"), S(b, "actValue")); break;
                        case "toggle": Automations.Toggle(id, b.TryGetProperty("on", out var on) && on.ValueKind == JsonValueKind.True); break;
                        case "delete": Automations.Delete(id); break;
                        case "test": { var a = Store.D.automations.FirstOrDefault(x => x.id == id); if (a != null) { await Reply(ctx, 200, new { msg = await Automations.Run(a, "test") }); return; } break; }
                    }
                }
                await Reply(ctx, 200, Automations.Snapshot());
                return;
            case "/api/hub/wol":
                {
                    if (post) { var msg = await Wol.Arm(); var w = Wol.Info(); await Reply(ctx, 200, new { w.mac, armed = await Wol.Armed(), msg }); return; }
                    var i = Wol.Info();
                    await Reply(ctx, 200, new { i.mac, i.bcast, i.wifi, armed = await Wol.Armed() });
                    return;
                }
            case "/api/hub/adbpair" when post:
                {
                    var b = await Body(ctx);
                    await Reply(ctx, 200, new { msg = await AdbLink.Pair(S(b, "pair"), S(b, "code"), S(b, "connect")) });
                    return;
                }

            // a click, drag or key from the mirror window, performed on the phone
            case "/api/hub/phoneinput" when post:
                await Reply(ctx, await PhoneInput.Handle(await Body(ctx)) ? 204 : 409);
                return;
            case "/api/hub/cast":
                if (post)
                {
                    var cb = await Body(ctx);
                    switch (S(cb, "a"))
                    {
                        case "start": Cast.AskStart(S(cb, "dev")); await Ui.Run(() => AbxDock.Hub.CastWindow.Open()); break;
                        case "stop": Cast.Stop(); PhoneInput.Stop(); break;
                        case "open": await Ui.Run(() => AbxDock.Hub.CastWindow.Open()); break;
                    }
                }
                await Reply(ctx, 200, Cast.State());
                return;

            case "/api/hub/connect":
                await Reply(ctx, 200, new { pin = Store.D.pin, addrs = Addresses().Select(a => $"http://{a}:{HttpPort}").ToList(), tailnet = TailnetAddresses(), port = HttpPort, firewall = Firewalled(), hotspot = Hotspot.PhoneIsRouter() });
                return;

            case "/api/hub/newpin" when post:
                Store.Update(d => d.pin = Store.NewPin());
                ConnectWindow_Refresh();
                await Reply(ctx, 200, new { pin = Store.D.pin });
                return;

            // the check-up: runs every test (a few seconds, the phone's side is read over adb) / repairs one finding
            case "/api/hub/health":
                {
                    var checks = await Health.Run();
                    var vit = Health.Vitals();
                    await Reply(ctx, 200, new { at = DateTimeOffset.Now.ToUnixTimeMilliseconds(), checks, vitals = new { name = vit.name, age = vit.age, tiles = vit.tiles } });
                    return;
                }
            // just the phone's vitals (cheap), for the Check-up page to keep them fresh
            case "/api/hub/vitals":
                {
                    var vit = Health.Vitals();
                    await Reply(ctx, 200, new { name = vit.name, age = vit.age, tiles = vit.tiles });
                    return;
                }
            // "bring it close": how it is doing, setting what close means, and seeing the effect without a phone
            case "/api/hub/near":
                {
                    string msg = "";
                    await Near.WatchRadio();
                    if (post)
                    {
                        var what = S(await Body(ctx), "a");
                        if (what == "calibrate") msg = await NearCalibrate();
                        else if (what == "try") { await Task.Delay(300); TryDrop(); }
                        else if (what == "bt-on") msg = await Near.TurnRadioOn();
                    }
                    await Reply(ctx, 200, NearInfo(msg));
                    return;
                }
            case "/api/hub/healthfix" when post:
                await Reply(ctx, 200, new { msg = await Health.Fix(S(await Body(ctx), "id") ?? "") });
                return;
            case "/api/hub/firewall" when post:
                {
                    var ok = await Task.Run(Firewall.Allow);
                    fwOk = ok; fwAt = DateTime.UtcNow;
                    await Reply(ctx, 200, new { ok });
                    return;
                }
        }
        await Reply(ctx, 404, new { });
    }

    static void ConnectWindow_Refresh() { try { AbxDock.ConnectWindow.RefreshIfOpen(); } catch { } }

    static async Task<object> HubPrefs()
    {
        var n = Store.D.notch; var pc = Store.D.pc;
        return new
        {
            music = n.music, calendar = n.calendar, mirror = n.mirror, stats = n.stats, hud = n.hud, notify = n.notify, fullscreen = n.fullscreen, todo = n.todo, size = n.size,
            island = Store.D.island, lockAway = pc.lockAway, callOnAlarm = pc.callOnAlarm, clipKeep = pc.clipKeep, clipboard = pc.clipboard, clipHistory = pc.clipHistory,
            autostart = AbxDock.Tray.AutoStartOn, calendars = n.calendars.Count,
        };
    }

    static async Task<object> HubState()
    {
        var (present, level, plugged) = Battery.Read();
        var pb = PhoneHub.PhoneBattery;
        var devs = PhoneHub.Devices();
        var active = DeviceBook.Active;
        var phones = DeviceBook.Listed().Select(d =>
        {
            var l = Links.Values.Where(x => x.phone && x.name == d.name).OrderByDescending(x => x.since).FirstOrDefault();
            var dv = devs.Where(x => x.name == d.name && x.level >= 0).FirstOrDefault();
            var ver = l?.ver ?? "";
            return new
            {
                name = d.Label, dev = d.name, d.tablet, online = d.Online, main = Store.D.pc.mainDevice == d.name, active = d.Online && d.name == active?.name,
                battery = dv != null ? new { dv.level, dv.charging } : null,
                ver, route = l != null ? RouteOf(l.ip) : "", ip = l?.ip ?? d.ip?.ToString() ?? "",
                since = l != null ? new DateTimeOffset(l.since).ToUnixTimeMilliseconds() : 0, outdated = ver != "" && string.CompareOrdinal(ver, AppVersion) < 0,
            };
        }).ToList();
        return new
        {
            host = Host, version = AppVersion, os = Environment.OSVersion.VersionString,
            pc = new { name = Host, present, level, plugged },
            phones,
            linked = PhoneHub.Polling,                         // the phone's background service is reaching us even if no dock page is open
            battery = pb is { } b ? new { b.level, b.charging } : null,
            buds = Buds.All,
            prefs = await HubPrefs(),
            counts = new { clip = Clip.History.Count, files = Shelf.Items.Count, todos = Store.D.todos.Count(t => !t.done), apps = PhoneApps.All.Count },
            game = Game.Name,
            cast = Cast.State(),
            ringing = Reminders.Current.Count,
        };
    }
}
