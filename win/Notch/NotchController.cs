using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Threading;
using AbxDock.Host;

namespace AbxDock.Notch;

/// <summary>Feeds the notch page live state and carries out what the user does in it.</summary>
public sealed class NotchController : IDisposable
{
    readonly NotchHost h;
    readonly Dispatcher ui = Dispatcher.CurrentDispatcher;
    readonly Volume vol = new();
    readonly DispatcherTimer volSync;
    readonly VolumeKeys keys;
    readonly BrightnessWatch bright = new();
    readonly Toasts toasts = new();
    readonly Stats.Cpu cpu = new();
    readonly DispatcherTimer tick, level, stats;
    string artKey = "", trackKey = "", appKey = "";
    (bool present, int level, bool plugged) battery;
    DateTime brightFromUsUntil = DateTime.MinValue, calAt = DateTime.MinValue;
    List<CalEvent> events = new();
    readonly HashSet<string> reminded = new();
    float lastLvl = -1;
    bool pbatShown;

    static NotchPrefs P => Store.D.notch;

    public NotchController(NotchHost host)
    {
        h = host;
        keys = new VolumeKeys(vol);
        h.Ready += PushAll;
        h.Message += OnMessage;
        h.Drops.Dropped += (files, x, y) => ui.InvokeAsync(() => OnDrop(files, x));
        Media.Changed += OnMedia;
        Activity.Raised += OnActivity;
        Recorder.Changed += OnRec;
        Server.ClientsChanged += OnClients;
        Server.FileProgress += OnFileProgress;
        Store.TodosChanged += OnTodos;
        Shelf.Changed += OnShelf;
        PhoneApps.Changed += () => ui.InvokeAsync(() => h.Post(new { t = "papps-changed" }));
        DeviceBook.Changed += () => ui.InvokeAsync(() => { PushPhone(); h.Post(new { t = "papps-changed" }); });
        vol.Changed += (l, m, ours) => ui.InvokeAsync(() => h.Post(new { t = "vol", level = l, muted = m, hud = !ours }));
        bright.Changed += lvl => ui.InvokeAsync(() => h.Post(new { t = "bright", level = lvl, hud = DateTime.Now > brightFromUsUntil }));
        toasts.Arrived += OnToast;
        toasts.Gone += id => h.Post(new { t = "toast-gone", id });
        PhoneHub.Posted += OnPhoneNotif;
        Server.Dropped += name => ui.InvokeAsync(async () => await Greet(name));
        PhoneHub.Removed += OnPhoneGone;
        Reminders.Raised += a => ui.InvokeAsync(() => h.Post(new { t = "alarm", a.id, a.text, a.due, a.kind }));
        Reminders.Heads += x => ui.InvokeAsync(() => h.Post(new { t = "soon", x.id, x.text, x.due, x.kind }));
        Reminders.Cleared += id => ui.InvokeAsync(() => h.Post(new { t = "alarm-off", id }));
        Buds.Changed += list => ui.InvokeAsync(() => h.Post(new { t = "buds", list }));
        Buds.Greet += b => ui.InvokeAsync(() => h.Post(new { t = "buds", list = Buds.All, hello = b.name }));
        PhoneHub.Battery += (lv, ch) => ui.InvokeAsync(() => h.Post(new { t = "pbat", level = lv, charging = ch, name = Server.PhoneName }));
        battery = Battery.Read();

        // Every 3 s: battery, upcoming meetings, and whether the visualiser should be running.
        tick = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        tick.Tick += (_, _) =>
        {
            var b = Battery.Read();
            if (b != battery)
            {
                bool plugChanged = b.plugged != battery.plugged;
                battery = b;
                h.Post(new { t = "battery", b.present, b.level, b.plugged, plugChanged });
            }
            var pb = PhoneHub.PhoneBattery;
            if (pb == null && pbatShown) { pbatShown = false; h.Post(new { t = "pbat", level = -1, charging = false, name = "" }); }
            if (pb != null) pbatShown = true;
            Remind();
            if (DateTime.Now - calAt > TimeSpan.FromMinutes(10)) _ = PushCalendar();
            SyncLevel();
        };
        // ~30 times a second while music plays: how loud it is, so the bars move with the song.
        level = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(33) };
        level.Tick += (_, _) =>
        {
            var p = vol.Peak();
            if (Math.Abs(p - lastLvl) < 0.01) return;
            lastLvl = p;
            h.Post(new { t = "lvl", v = Math.Round(p, 3) });
        };
        // The volume, kept in step with Windows a few times a second (device switches, other apps, the mixer).
        volSync = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        volSync.Tick += (_, _) => vol.Poll();
        volSync.Start();
        // CPU / memory while the notch is open.
        stats = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1.5) };
        stats.Tick += (_, _) => PushStats();

        Apply();
        tick.Start();
    }

    /// <summary>Settings that live on the PC side.</summary>
    void Apply()
    {
        keys.On = P.hud;
        h.StepAside = P.fullscreen;
        if (P.notify) toasts.Start(); else toasts.Stop();
    }

    void OnMedia(NowPlaying n) => ui.InvokeAsync(() => { PushNow(n); SyncLevel(); });
    void OnActivity(string k, string t) => ui.InvokeAsync(() => { if (k != "bright") h.Post(new { t = "notice", kind = k, text = t }); });
    void OnRec(bool on) => ui.InvokeAsync(() => h.Post(new { t = "rec", on, started = new DateTimeOffset(Recorder.Started).ToUnixTimeMilliseconds() }));
    void OnClients(int n) => ui.InvokeAsync(PushPhone);

    // the device in use: its name and battery, for the Send tile and the status corner
    void PushPhone()
    {
        h.Post(new { t = "phone", count = DeviceBook.OnlineCount, name = Server.PhoneName });
        var b = PhoneHub.PhoneBattery;
        h.Post(new { t = "pbat", level = b?.level ?? -1, charging = b?.charging ?? false, name = Server.PhoneName });
    }
    void OnTodos() => ui.InvokeAsync(() => h.Post(new { t = "todos", items = Store.D.todos }));
    void OnFileProgress(string id, long sent, long size) => ui.InvokeAsync(() => h.Post(new { t = "send-progress", id, sent, size }));
    void OnShelf() => ui.InvokeAsync(async () => await PushShelf());

    void SyncLevel()
    {
        bool want = Media.Current.playing && h.Showing && P.music;
        if (want == level.IsEnabled) return;
        level.IsEnabled = want;
        if (!want) { lastLvl = -1; h.Post(new { t = "lvl", v = 0 }); }
    }

    /// <summary>A phone was brought close: the wave over the screen, then its card in the notch. Never over a game.</summary>
    public async Task Greet(string name)
    {
        if (!h.Showing || Game.Name != "") return;
        var fx = DropFx.Play();
        await Task.Delay(550);
        var pb = PhoneHub.PhoneBattery;
        h.Post(new { t = "near", name, level = pb?.level ?? -1 });
        await fx;
    }

    void SendFromPc(string what)
    {
        if (what == "screen")
        {
            _ = System.Threading.Tasks.Task.Run(async () => h.Post(new { t = "notice", kind = "sent", text = await Scrcpy.Show(DeviceBook.Active?.ip?.ToString() ?? "") }));
            return;
        }
        if (what == "clip")
        {
            string text = ""; try { text = System.Windows.Clipboard.GetText(); } catch { }
            if (text.Trim() == "") { h.Post(new { t = "notice", kind = "clip", text = "The clipboard is empty" }); return; }
            Clip.SendToPhones(text);
            h.Post(new { t = "notice", kind = "sent", text = "Clipboard sent to your phone" });
            return;
        }
        using var pick = new System.Windows.Forms.OpenFileDialog { Multiselect = true, Title = "Send to your phone" };
        if (pick.ShowDialog() != System.Windows.Forms.DialogResult.OK) return;
        var ok = Server.SendFiles(Shelf.Add(pick.FileNames));
        h.Post(new { t = "notice", kind = "sent", text = ok ? "Sending to your phone" : "The phone isn't reachable" });
    }

    // where each banner came from, so a click can go there
    readonly Dictionary<string, Jump.Source> sources = new();
    readonly Queue<string> sourceOrder = new();
    void Remember(string id, Jump.Source s)
    {
        if (!sources.ContainsKey(id)) sourceOrder.Enqueue(id);
        sources[id] = s;
        while (sourceOrder.Count > 80) sources.Remove(sourceOrder.Dequeue());
    }
    // WhatsApp chats the phone can reply to (by chat name), and what was shown lately, so one message isn't shown twice
    readonly Dictionary<string, string> chats = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, (DateTime at, object id, bool phone)> lately = new(StringComparer.OrdinalIgnoreCase);

    async void OnToast(ToastInfo n)
    {
        if (!P.notify || Chatter.Is(n.app, n.title, n.body)) return;
        var body = n.body;
        var site = Jump.SiteIn(n.app, ref body);
        if (site == "" && Jump.IsBrowser(n.app) && chats.ContainsKey(n.title)) site = "web.whatsapp.com";
        var whats = Jump.IsWhatsApp(site, "");
        if (whats && lately.TryGetValue(n.title, out var seen) && seen.phone && DateTime.Now - seen.at < TimeSpan.FromSeconds(25)) return;   // the phone's copy is up already
        if (whats) lately[n.title] = (DateTime.Now, n.id, false);
        var rid = whats && chats.TryGetValue(n.title, out var chat) ? chat : "";
        var icon = n.icon;
        var app = Jump.NameOf(site) is { Length: > 0 } named ? named : n.app;
        if (icon == "")                                // some apps give Windows no logo: use the one from the Start menu
        {
            var a = Apps.All.FirstOrDefault(x => x.name.Equals(n.app, StringComparison.OrdinalIgnoreCase));
            if (a != null && await Apps.EnsureIcon(a)) icon = "data:image/png;base64," + Convert.ToBase64String(Apps.IconBytes(a.id));
        }
        Remember(n.id.ToString(), new(n.app, site, "", n.aumid, ""));
        // During a fullscreen game or film nothing pops up: it waits in the notch's inbox (the bell) instead.
        h.Post(new { t = "toast", n.id, app, n.title, body, icon, n.at, reply = rid != "", rid, quiet = !h.Showing });
    }

    // Phone notifications arrive on a server thread; they show like Windows ones, but can be replied to.
    void OnPhoneNotif(PhoneNotif n) => ui.InvokeAsync(() =>
    {
        if (!P.notify) return;
        var id = "p:" + n.key;
        Remember(id, new(n.app, "", n.pkg, "", n.key));
        if (Jump.IsWhatsApp("", n.pkg) && !n.call)
        {
            if (n.reply) chats[n.title] = id;
            if (lately.TryGetValue(n.title, out var seen) && !seen.phone && DateTime.Now - seen.at < TimeSpan.FromSeconds(25))
                h.Post(new { t = "toast-gone", id = seen.id });               // the browser's copy gives way to the one that can be answered
            lately[n.title] = (DateTime.Now, id, true);
        }
        h.Post(new { t = "toast", id, src = "phone", n.app, n.title, body = n.text, n.icon, n.at, n.reply, n.call, n.canAnswer, n.canDecline, n.state, n.beat, quiet = !n.call && !h.Showing });
    });
    void OnPhoneGone(string key) => ui.InvokeAsync(() => h.Post(new { t = "toast-gone", id = "p:" + key }));

    // ---- state out ----
    async void PushAll()
    {
        artKey = trackKey = appKey = "";
        PushPrefs();
        h.Post(new { t = "todos", items = Store.D.todos });
        foreach (var a in Reminders.Current) h.Post(new { t = "alarm", a.id, a.text, a.due, a.kind });
        PushNow(Media.Live);
        battery = Battery.Read();
        h.Post(new { t = "battery", battery.present, battery.level, battery.plugged, plugChanged = false });
        var (lv, mu) = vol.Get();
        h.Post(new { t = "vol", level = lv, muted = mu, hud = false });
        PushPhone();
        h.Post(new { t = "buds", list = Buds.All, quiet = true });
        if (Recorder.Recording) OnRec(true);
        await PushShelf();
        var br = await Task.Run(() => Native.Brightness(""));
        h.Post(new { t = "bright", level = br, hud = false });
        await PushCalendar();
        SyncLevel();
        if (Environment.GetEnvironmentVariable("ABXDOCK_DEMO") == "1") _ = DemoTour();
    }

    void PushPrefs() => h.Post(new
    {
        t = "prefs", P.music, P.calendar, P.mirror, P.stats, P.color, P.size, P.hud, P.notify, P.fullscreen, P.todo, P.todoLead,
        linked = P.calendars.Count, notifyOk = toasts.Allowed || !P.notify,
    });

    void PushStats()
    {
        var (mem, used, total) = Stats.Memory();
        h.Post(new { t = "stats", cpu = cpu.Read(), mem, used, total });
    }

    async Task PushCalendar()
    {
        calAt = DateTime.Now;
        var from = DateTime.Today.AddDays(-3);
        var (list, source) = await Calendar.Load(from, DateTime.Today.AddDays(4));
        events = list;
        static long Ms(DateTime d) => new DateTimeOffset(d).ToUnixTimeMilliseconds();
        h.Post(new
        {
            t = "cal", source, linked = P.calendars.Count,
            events = list.Select(e => new { e.title, start = Ms(e.start), end = Ms(e.end), e.allDay, e.where, e.url }).ToArray(),
        });
    }

    /// <summary>"Never miss a meeting": a nudge five minutes before, and again when it starts.</summary>
    void Remind()
    {
        if (!P.calendar) return;
        var now = DateTime.Now;
        foreach (var e in events)
        {
            if (e.allDay) continue;
            var until = e.start - now;
            string stage = until > TimeSpan.Zero && until <= TimeSpan.FromMinutes(5) ? "soon" : until <= TimeSpan.Zero && until > TimeSpan.FromMinutes(-1) ? "now" : null;
            if (stage == null || !reminded.Add($"{e.title}|{e.start:o}|{stage}")) continue;
            var mins = Math.Max(1, (int)Math.Ceiling(until.TotalMinutes));
            h.Post(new { t = "notice", kind = "meet", text = e.title, right = stage == "now" ? "Now" : $"in {mins} min", url = e.url, ms = 9000 });
        }
    }

    /// <summary>Developer preview only: walks through the notch's states so they can be checked without a mouse.</summary>
    async Task DemoTour()
    {
        long At(int h0, int m0) => new DateTimeOffset(DateTime.Today.AddHours(h0).AddMinutes(m0)).ToUnixTimeMilliseconds();
        h.Post(new { t = "cal", source = "Demo", linked = 1, events = new object[] {
            new { title = "Team Sync", start = At(10, 0), end = At(10, 30), allDay = false, where = "Zoom", url = "https://zoom.us/j/1" },
            new { title = "Design Review", start = At(13, 30), end = At(14, 30), allDay = false, where = "Meet", url = "https://meet.google.com/abc-defg-hij" },
            new { title = "Gym", start = At(19, 0), end = At(20, 0), allDay = false, where = "", url = "" } } });
        await Task.Delay(4000); h.Post(new { t = "demo", open = true, tab = "nook" });
        await Task.Delay(5000); h.Post(new { t = "demo", open = true, tab = "tray" });
        await Task.Delay(4000); h.Post(new { t = "demo", open = true, tab = "inbox" });
        await Task.Delay(4000); h.Post(new { t = "demo", open = true, tab = "settings" });
        await Task.Delay(5000); h.Post(new { t = "demo", open = false });
        await Task.Delay(2500); h.Post(new { t = "vol", level = 0.62, muted = false, hud = true });
        await Task.Delay(2500); h.Post(new { t = "toast", id = 1u, app = "Slack", title = "Priya Raman", body = "Can you push the build before the 4 pm review?", icon = "", at = DateTimeOffset.Now.ToUnixTimeMilliseconds() });
        await Task.Delay(6500); h.Post(new { t = "notice", kind = "meet", text = "Design Review", right = "in 5 min", url = "", ms = 4000 });
        await Task.Delay(4500); h.Post(new { t = "battery", present = true, level = 79, plugged = true, plugChanged = true });
    }

    async void PushNow(NowPlaying n)
    {
        string art = null, badge = null;
        if (n.art != artKey) { artKey = n.art; art = n.art != "" && Media.Art != null ? $"data:{Media.ArtType};base64,{Convert.ToBase64String(Media.Art)}" : ""; }
        if (n.app != appKey)
        {
            appKey = n.app;
            badge = "";
            var a = Apps.All.FirstOrDefault(x => x.name == n.app);
            if (a != null && await Apps.EnsureIcon(a)) badge = "data:image/png;base64," + Convert.ToBase64String(Apps.IconBytes(a.id));
        }
        h.Post(new { t = "now", n.active, n.title, n.artist, n.album, n.app, n.playing, n.pos, n.dur, art, badge });
        var key = $"{n.title}|{n.artist}";
        if (n.active && key != trackKey)
        {
            trackKey = key;
            h.Post(new { t = "lyrics", key, lines = (object)null });
            var r = await Task.Run(() => Lyrics.Find(n.title, n.artist, n.album, n.dur));
            if (key == trackKey && r.mode == "synced") h.Post(new { t = "lyrics", key, lines = r.lines, words = r.words, off = r.off });
            // A quick line-by-line answer comes first; the word-timed one replaces it once the full search is done.
            for (int i = 0; r.pending && i < 10 && key == trackKey; i++)
            {
                await Task.Delay(1200);
                var done = await Task.Run(() => Lyrics.Find(n.title, n.artist, n.album, n.dur));
                if (key != trackKey) break;
                if (!done.pending && done.mode == "synced" && (done.words || done.src != r.src)) h.Post(new { t = "lyrics", key, lines = done.lines, words = done.words, off = done.off });
                r = done;
            }
        }
    }

    async Task PushShelf()
    {
        var items = Shelf.Items.ToList();
        var list = new object[items.Count];
        for (int i = 0; i < items.Count; i++)
            list[i] = new { items[i].id, items[i].name, items[i].size, ext = System.IO.Path.GetExtension(items[i].name).TrimStart('.').ToLowerInvariant(), thumb = await Shelf.Thumb(items[i]) };
        h.Post(new { t = "tray", items = list });
    }

    // ---- actions in ----
    async void OnMessage(JsonElement m)
    {
        string S(string k) => m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : "";
        double D(string k) => m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0;
        try
        {
            switch (S("t"))
            {
                case "media":
                    switch (S("a"))
                    {
                        case "toggle": await Media.Toggle(); break;
                        case "next": await Media.Next(); break;
                        case "prev": await Media.Prev(); break;
                        case "seek": await Media.Seek(D("v")); break;
                    }
                    break;
                case "card":
                    {
                        var m64 = System.Text.RegularExpressions.Regex.Match(S("png"), "^data:image/png;base64,(.+)$");
                        if (m64.Success) await Card.Save(Convert.FromBase64String(m64.Groups[1].Value));
                    }
                    break;
                case "lyric-offset":
                    {
                        var n = Media.Current;
                        Lyrics.SetOffset(n.title, n.artist, D("v"));
                        h.Post(new { t = "lyrics-off", off = Lyrics.OffsetOf(n.title, n.artist) });
                        break;
                    }
                case "vol": vol.Set((float)D("v")); break;
                case "bright":
                    brightFromUsUntil = DateTime.Now.AddSeconds(1.5);
                    var lvl = (int)Math.Round(D("v") * 100);
                    await Task.Run(() => Native.Brightness("=" + lvl));
                    break;
                case "open":
                    bool on = m.TryGetProperty("on", out var o) && o.ValueKind == JsonValueKind.True;
                    stats.IsEnabled = on && P.stats;
                    if (on && P.stats) PushStats();
                    if (on && DateTime.Now - calAt > TimeSpan.FromMinutes(2)) await PushCalendar();
                    break;
                case "pref": SetPref(S("k"), m.GetProperty("v")); break;
                case "cal-paste": await LinkCalendar(); break;
                case "cal-clear":
                    Store.Update(d => d.notch.calendars.Clear());
                    PushPrefs(); await PushCalendar();
                    break;
                case "open-url":
                    var url = S("url");
                    if (Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == "https" || u.Scheme == "http"))
                        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true });
                    break;
                case "toast-dismiss":
                    if (S("id").StartsWith("p:")) PhoneHub.Dismiss(S("id")[2..]); else toasts.Dismiss((uint)D("id"));
                    break;
                case "buds-shown": Server.Diag("notch showed the earbud hello: " + S("name")); break;
                case "phone-call":
                    if (!S("id").StartsWith("p:")) break;
                    if (S("a") == "silence") PhoneHub.Silence(S("id")[2..]); else PhoneHub.Call(S("id")[2..], S("a"));
                    break;
                case "near-send": SendFromPc(S("what")); break;
                case "notif-open":
                    if (sources.TryGetValue(S("id"), out var from))
                        _ = System.Threading.Tasks.Task.Run(async () => Server.Diag($"banner clicked: {from.app} -> {await Jump.To(from)}"));
                    break;
                case "phone-reply":
                    if (S("id").StartsWith("p:") && S("text").Trim() != "") PhoneHub.Reply(S("id")[2..], S("text").Trim());
                    break;
                case "kbd": h.Keyboard(m.TryGetProperty("on", out var kb) && kb.ValueKind == JsonValueKind.True); break;
                case "notif-settings": System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("ms-settings:privacy-notifications") { UseShellExecute = true }); break;
                case "hub": AbxDock.Hub.HubWindow.Open(); break;
                case "phone-apps": h.Post(new { t = "papps", items = PhoneApps.ForNotch(), from = DeviceBook.Active?.Label ?? "" }); break;
                case "phone-mirror":
                    {
                        var ip = Presence.LastIp?.ToString() ?? "";
                        Activity.Raise("launch", "Opening your phone screen…");
                        _ = Task.Run(async () => Activity.Raise("phone", await Scrcpy.Show(ip)));
                        break;
                    }
                case "phone-app":
                    {
                        var pkg = S("p");
                        Activity.Raise("launch", "Opening " + PhoneApps.LabelOf(pkg) + "…");
                        var phoneIp = Presence.LastIp?.ToString() ?? "";
                        _ = Task.Run(async () => Activity.Raise("phone", await Scrcpy.OpenApp(pkg, phoneIp)));
                        break;
                    }
                case "tray-open": Shelf.Open(S("id")); break;
                case "tray-remove": Shelf.Remove(S("id")); break;
                case "tray-clear": Shelf.Clear(); break;
                case "tray-drag": Shelf.DragOut(S("id")); break;
                case "send": SendToPhone(m.TryGetProperty("ids", out var ids) ? ids.EnumerateArray().Select(x => x.GetString()).ToArray() : new[] { S("id") }); break;
                case "open-captures": System.Diagnostics.Process.Start("explorer.exe", Paths.Pictures); break;
                case "pair": ConnectWindow.Open(); break;
                case "todos": SaveTodos(m); break;
                case "todo-act":
                    switch (S("a"))
                    {
                        case "done": Reminders.Done(S("id")); break;
                        case "snooze": Reminders.Snooze(S("id"), (int)D("min")); break;
                    }
                    break;
            }
        }
        catch { }
    }

    public static void WritePref(string k, JsonElement v)
    {
        Store.Update(d =>
        {
            var p = d.notch;
            switch (k)
            {
                case "music": p.music = v.GetBoolean(); break;
                case "calendar": p.calendar = v.GetBoolean(); break;
                case "mirror": p.mirror = v.GetBoolean(); break;
                case "stats": p.stats = v.GetBoolean(); break;
                case "hud": p.hud = v.GetBoolean(); break;
                case "notify": p.notify = v.GetBoolean(); break;
                case "fullscreen": p.fullscreen = v.GetBoolean(); break;
                case "todo": p.todo = v.GetBoolean(); break;
                case "todoLead": p.todoLead = v.ValueKind == JsonValueKind.Number && v.GetInt32() is 5 or 15 or 30 ? v.GetInt32() : 15; break;
                case "color": p.color = v.GetString() is "auto" or "white" or "blue" or "purple" or "pink" or "orange" or "green" ? v.GetString() : "auto"; break;
                case "size": p.size = "m"; break;                                       // the island has one size now
            }
        });
    }

    public void SetPref(string k, JsonElement v)
    {
        WritePref(k, v);
        Apply();
        SyncLevel();
        if (k == "stats") stats.IsEnabled = P.stats && stats.IsEnabled;
        PushPrefs();
    }

    /// <summary>
    /// The notch never takes the keyboard, so a calendar link is added by copying it and pressing "Paste link".
    /// Google: Calendar settings → your calendar → "Secret address in iCal format". Outlook: Publish calendar → ICS.
    /// </summary>
    async Task LinkCalendar()
    {
        string text = "";
        try { text = System.Windows.Clipboard.GetText().Trim(); } catch { }
        if (!(text.StartsWith("https://") || text.StartsWith("webcal://")) || text.Contains(' '))
        {
            h.Post(new { t = "notice", kind = "cal-bad", text = "Copy your calendar's iCal link first" });
            return;
        }
        if (P.calendars.Contains(text)) { h.Post(new { t = "notice", kind = "cal", text = "That calendar is already linked" }); return; }
        try
        {
            var name = await Calendar.Probe(text);
            Store.Update(d => d.notch.calendars.Add(text));
            h.Post(new { t = "notice", kind = "cal", text = $"Linked {name}" });
            PushPrefs();
            await PushCalendar();
        }
        catch { h.Post(new { t = "notice", kind = "cal-bad", text = "That link isn't a calendar" }); }
    }

    void OnDrop(List<string> files, double x)
    {
        if (files.Count == 0) return;
        var added = Shelf.Add(files);
        // The page knows which zone the drop landed on; if it was "Send to phone" it sends these ids straight back.
        h.Post(new { t = "dropped", ids = added.Select(i => i.id).ToArray(), x });
    }

    // The notch sends its whole list after each change (it's a handful of short lines).
    void SaveTodos(JsonElement m)
    {
        if (!m.TryGetProperty("items", out var arr) || arr.ValueKind != JsonValueKind.Array) return;
        string Str(JsonElement x, string k) => x.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString().Trim() : "";
        var list = arr.EnumerateArray().Take(200).Select(x => new Todo
        {
            id = Str(x, "id"),
            text = Str(x, "text") is var s && s.Length > 200 ? s[..200] : Str(x, "text"),
            done = x.TryGetProperty("done", out var d) && d.ValueKind == JsonValueKind.True,
            at = x.TryGetProperty("at", out var a) && a.ValueKind == JsonValueKind.Number ? a.GetInt64() : 0,
            due = x.TryGetProperty("due", out var u) && u.ValueKind == JsonValueKind.Number ? u.GetInt64() : 0,
            repeat = Str(x, "repeat") is "daily" or "weekdays" ? Str(x, "repeat") : "",
        }).Where(x => x.id != "" && x.text != "").ToList();
        // the island doesn't know what already rang or is snoozed: carry that over (unless the time itself changed)
        var old = Store.D.todos.ToDictionary(t => t.id, t => t);
        foreach (var t in list)
        {
            if (old.TryGetValue(t.id, out var o) && o.due == t.due) { t.fired = o.fired; t.snooze = o.snooze; t.armed = o.armed; }
            else if (t.due > 0) t.armed = DateTimeOffset.Now.ToUnixTimeMilliseconds();
        }
        Store.Update(d => d.todos = list);
        Reminders.RaiseChanged();
    }

    /// <summary>The linked calendars changed from AbxHub: refresh what the island shows.</summary>
    public void CalendarChanged() { PushPrefs(); _ = PushCalendar(); }

    public void SendToPhone(string[] ids)
    {
        var items = ids.Select(Shelf.Find).Where(i => i != null).ToList();
        if (items.Count == 0) return;
        if (!Server.SendFiles(items)) { h.Post(new { t = "notice", kind = "phone-off", text = "No phone connected" }); return; }
        // The Send tile shows the transfer itself (bytes as the phone pulls them); this just tells it what's in flight.
        h.Post(new { t = "sending", files = items.Select(i => new { i.id, i.name, i.size }).ToArray() });
    }

    public void Dispose()
    {
        tick.Stop(); level.Stop(); stats.Stop();
        PhoneHub.Posted -= OnPhoneNotif; PhoneHub.Removed -= OnPhoneGone;
        Media.Changed -= OnMedia; Activity.Raised -= OnActivity; Recorder.Changed -= OnRec; Server.ClientsChanged -= OnClients; Server.FileProgress -= OnFileProgress; Store.TodosChanged -= OnTodos; volSync.Stop(); volSync.Stop(); Shelf.Changed -= OnShelf;
        keys.Dispose(); toasts.Dispose(); vol.Dispose(); bright.Dispose();
    }
}
