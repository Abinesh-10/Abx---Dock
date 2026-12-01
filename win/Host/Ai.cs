using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// Chat with a language model running on this PC through Ollama — private, offline, no API bill. The model can also
/// act on the PC through a small set of tools (open an app, control music and volume, open a website, list or close
/// windows, lock the PC). Replies stream to the phone as they're written.
/// </summary>
public static class Ai
{
    const string Ollama = "http://127.0.0.1:11434";
    static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };
    static readonly string[] Preferred = { "qwen3", "qwen2.5", "llama3.2", "llama3.1", "mistral", "gemma3", "phi4" };   // good at tools first

    /// <summary>Sizes (bytes) of the installed models, or empty when Ollama isn't running.</summary>
    public static async Task<List<long>> ModelSizes()
    {
        try
        {
            if (!(await Status()).up && !await AiRuntime.Ensure(CancellationToken.None)) return new();
            var j = JsonNode.Parse(await Http.GetStringAsync(Ollama + "/api/tags"));
            return j?["models"]?.AsArray().Select(m => m?["size"]?.GetValue<long>() ?? 0).Where(x => x > 0).ToList() ?? new();
        }
        catch { return new(); }
    }

    /// <summary>For a call, the quickest capable model that is installed (small ones answer in about a second).</summary>
    static async Task<string> PickFast(string[] models)
    {
        try
        {
            var j = JsonNode.Parse(await Http.GetStringAsync(Ollama + "/api/tags"));
            var small = j?["models"]?.AsArray().Select(m => (name: m?["name"]?.GetValue<string>(), size: m?["size"]?.GetValue<long>() ?? long.MaxValue))
                .Where(m => m.name != null && m.size < 3_000_000_000L && Preferred.Any(p => m.name.StartsWith(p, StringComparison.OrdinalIgnoreCase)))
                .OrderBy(m => Array.FindIndex(Preferred, p => m.name.StartsWith(p, StringComparison.OrdinalIgnoreCase))).FirstOrDefault();
            if (small is { name: not null }) return small.Value.name;
        }
        catch { }
        return null;
    }

    public static async Task<(bool up, string[] models)> Status()
    {
        try
        {
            using var cts = new CancellationTokenSource(1500);
            var j = JsonNode.Parse(await Http.GetStringAsync(Ollama + "/api/tags", cts.Token));
            var names = j?["models"]?.AsArray().Select(m => m?["name"]?.GetValue<string>()).Where(n => n != null).ToArray() ?? Array.Empty<string>();
            return (true, names);
        }
        catch { return (false, Array.Empty<string>()); }
    }

    /// <summary>Starts Ollama if needed and loads the model into memory, so the first spoken answer isn't a cold start (about 9 s versus 1.5 s).</summary>
    public static async Task Warm()
    {
        AiRuntime.Busy(true);
        try
        {
            var (up, models) = await Status();
            if (!up) { if (AiRuntime.Exe() == "" || !await AiRuntime.Ensure(CancellationToken.None)) return; (up, models) = await Status(); }
            var model = await PickFast(models) ?? Pick(models, null);
            if (model == null) return;
            using var req = new HttpRequestMessage(HttpMethod.Post, Ollama + "/api/generate") { Content = new StringContent(new JsonObject { ["model"] = model, ["keep_alive"] = "10m" }.ToJsonString(), Encoding.UTF8, "application/json") };
            using var res = await Http.SendAsync(req);
        }
        catch { }
        finally { AiRuntime.Busy(false); }
    }

    /// <summary>Downloads a model, reporting percent; returns an error text, or null on success.</summary>
    public static async Task<string> Pull(string name, Action<int> progress)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, Ollama + "/api/pull") { Content = new StringContent(new JsonObject { ["name"] = name, ["stream"] = true }.ToJsonString(), Encoding.UTF8, "application/json") };
            using var res = await Http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead);
            if (!res.IsSuccessStatusCode) return "The model download was refused (" + (int)res.StatusCode + ").";
            using var rd = new StreamReader(await res.Content.ReadAsStreamAsync());
            string line, last = null;
            while ((line = await rd.ReadLineAsync()) != null)
            {
                var j = JsonNode.Parse(line);
                if (j?["error"] != null) return j["error"].ToString();
                last = j?["status"]?.ToString();
                if (j?["total"] != null && j["completed"] != null) { var t = j["total"].GetValue<long>(); if (t > 0) progress((int)(j["completed"].GetValue<long>() * 100 / t)); }
            }
            return last == "success" ? null : "The model download stopped early. Press Set up to resume.";
        }
        catch { return "Couldn't download the model. Check the internet connection and press Set up again."; }
    }

    static string Pick(string[] models, string wanted)
    {
        if (!string.IsNullOrEmpty(wanted) && models.Contains(wanted)) return wanted;
        foreach (var p in Preferred) { var m = models.FirstOrDefault(x => x.StartsWith(p, StringComparison.OrdinalIgnoreCase)); if (m != null) return m; }
        return models.FirstOrDefault();
    }

    static readonly JsonArray Tools = JsonNode.Parse("""
    [
      {"type":"function","function":{"name":"set_refresh_rate","description":"Change the display's refresh rate in Hz (e.g. lower 165 to 60 to save battery, or raise it back). Picks the nearest rate the screen supports.","parameters":{"type":"object","properties":{"hz":{"type":"integer"}},"required":["hz"]}}},
      {"type":"function","function":{"name":"set_resolution","description":"Change the display resolution.","parameters":{"type":"object","properties":{"width":{"type":"integer"},"height":{"type":"integer"}},"required":["width","height"]}}},
      {"type":"function","function":{"name":"set_brightness","description":"Set the screen brightness, 0 to 100.","parameters":{"type":"object","properties":{"level":{"type":"integer"}},"required":["level"]}}},
      {"type":"function","function":{"name":"set_theme","description":"Switch Windows between dark and light mode.","parameters":{"type":"object","properties":{"mode":{"type":"string","enum":["dark","light"]}},"required":["mode"]}}},
      {"type":"function","function":{"name":"set_power_mode","description":"Switch the power plan: power_saver for battery life, balanced, or high_performance for speed.","parameters":{"type":"object","properties":{"mode":{"type":"string","enum":["power_saver","balanced","high_performance"]}},"required":["mode"]}}},
      {"type":"function","function":{"name":"mute","description":"Mute or unmute the PC's sound.","parameters":{"type":"object","properties":{"muted":{"type":"boolean"}},"required":["muted"]}}},
      {"type":"function","function":{"name":"system_info","description":"The PC's CPU, memory, battery, uptime and display settings right now.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"window_action","description":"Minimise, maximise (toggle), bring to front, or full-screen an open window whose title or app contains the given text.","parameters":{"type":"object","properties":{"match":{"type":"string"},"action":{"type":"string","enum":["minimise","maximise","focus","fullscreen"]}},"required":["match","action"]}}},
      {"type":"function","function":{"name":"show_desktop","description":"Minimise everything to show the desktop.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"take_screenshot","description":"Take a screenshot of the PC's screen and save it in Pictures.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"sleep_pc","description":"Put the PC to sleep.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"type_text","description":"Type text into whatever window is in front on the PC.","parameters":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}}},
      {"type":"function","function":{"name":"open_settings","description":"Open a Windows Settings page: display, sound, bluetooth, wifi, network, batterysaver, nightlight, personalization, windowsupdate, privacy, storagesense, about, notifications.","parameters":{"type":"object","properties":{"page":{"type":"string"}},"required":["page"]}}},
      {"type":"function","function":{"name":"add_todo","description":"Add a to-do to the notch's list, optionally with a time (it then pops up on the island shortly before it's due). 'when' can be a clock time like 18:30, or 'in 20 minutes'.","parameters":{"type":"object","properties":{"text":{"type":"string"},"when":{"type":"string"}},"required":["text"]}}},
      {"type":"function","function":{"name":"open_app","description":"Open an app installed on the PC, by its name (e.g. Spotify, VS Code, Chrome).","parameters":{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}}},
      {"type":"function","function":{"name":"media","description":"Control what's playing on the PC.","parameters":{"type":"object","properties":{"action":{"type":"string","enum":["play_pause","next","previous"]}},"required":["action"]}}},
      {"type":"function","function":{"name":"set_volume","description":"Set the PC's volume, 0 to 100.","parameters":{"type":"object","properties":{"level":{"type":"integer"}},"required":["level"]}}},
      {"type":"function","function":{"name":"open_website","description":"Open a web address in the PC's browser.","parameters":{"type":"object","properties":{"url":{"type":"string"}},"required":["url"]}}},
      {"type":"function","function":{"name":"list_windows","description":"List the windows open on the PC.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"close_window","description":"Close an open window whose title or app name contains the given text.","parameters":{"type":"object","properties":{"match":{"type":"string"}},"required":["match"]}}},
      {"type":"function","function":{"name":"find_phone","description":"Make the user's phone ring loudly so they can find it.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"call_me","description":"Call the user's phone and say a short message out loud.","parameters":{"type":"object","properties":{"message":{"type":"string"}},"required":["message"]}}},
      {"type":"function","function":{"name":"lock_pc","description":"Lock the PC.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"now_playing","description":"What song is playing on the PC.","parameters":{"type":"object","properties":{}}}},
      {"type":"function","function":{"name":"create_routine","description":"Save a routine: a set of apps (and optional websites) the user can open with one tap, optionally every day at a time. Use for requests like 'get my laptop ready for a hackathon' or 'every morning open mail and calendar'.","parameters":{"type":"object","properties":{"name":{"type":"string"},"apps":{"type":"array","items":{"type":"string"}},"websites":{"type":"array","items":{"type":"string"}},"time":{"type":"string","description":"HH:mm, 24-hour, only if the user wants it daily"},"run_now":{"type":"boolean"}},"required":["name","apps"]}}},
      {"type":"function","function":{"name":"run_routine","description":"Run one of the user's saved routines by name.","parameters":{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}}}
    ]
    """)!.AsArray();

    /// <summary>On a call the small fast model only gets the handful of tools people actually ask for by voice; a long list makes it grab the wrong one.</summary>
    static JsonArray VoiceTools()
    {
        var keep = new HashSet<string> { "set_volume", "media", "now_playing", "lock_pc", "find_phone", "add_todo", "open_app", "open_website", "run_routine", "sleep_pc" };
        var a = new JsonArray();
        foreach (var t in Tools) if (keep.Contains(t!["function"]!["name"]!.GetValue<string>())) a.Add(t.DeepClone());
        return a;
    }

    static string Prompt(bool voice = false) => $"""
        You are AbxDock, a helpful assistant running locally on the user's Windows PC ("{Environment.MachineName}"), chatting from their phone.
        Be brief and friendly. Today is {DateTime.Now:dddd d MMMM yyyy}, {DateTime.Now:h:mm tt}.
        When the user asks you to do something on the PC, use a tool; then say in a few words what you did. Never invent results.
        You really can change this PC's settings yourself (display refresh rate and resolution, brightness, dark mode, power mode, volume, windows, apps, to-dos) —
        never tell the user to do it by hand, and never say you can't. If a tool reports a problem, say what it said.
        Right now: {PcControl.SystemInfo()}
        {(voice ? "This is a live phone call: your words are read aloud. Answer in one or two short spoken sentences, plain words only, no lists, markdown, emoji or symbols. Questions about the time, the date or general knowledge: just answer from what you know, never call a tool for them." : "")}
        """;

    /// <summary>Streams NDJSON lines to the phone: {"t":"text","s":"…"} as words arrive, {"t":"act","s":"…"} for each PC action, {"t":"done"}.</summary>
    public static async Task Chat(JsonElement body, Stream outp, CancellationToken ct)
    {
        async Task Emit(object o) { var b = JsonSerializer.SerializeToUtf8Bytes(o); await outp.WriteAsync(b, ct); await outp.WriteAsync(new[] { (byte)'\n' }, ct); await outp.FlushAsync(ct); }

        AiRuntime.Busy(true);
        try { await ChatLocal(body, Emit, ct); }
        finally { AiRuntime.Busy(false); }
    }

    static async Task ChatLocal(JsonElement body, Func<object, Task> Emit, CancellationToken ct)
    {
        var (up, models) = await Status();
        if (!up)
        {
            if (AiRuntime.Exe() == "") { await Emit(new { t = "error", s = "The assistant isn't set up yet. Open AbxHub → Settings → Assistant and press Set up. It's one click, free, and needs no account or key." }); return; }
            await Emit(new { t = "note", s = "Starting the local model…" });
            if (!await AiRuntime.Ensure(ct)) { await Emit(new { t = "error", s = "Couldn't start Ollama on the PC." }); return; }
            (up, models) = await Status();
        }
        bool callMode = body.TryGetProperty("voice", out var cv) && cv.ValueKind == System.Text.Json.JsonValueKind.True;
        var model = (callMode ? await PickFast(models) : null) ?? Pick(models, body.TryGetProperty("model", out var mm) ? mm.GetString() : null);
        if (model == null) { await Emit(new { t = "error", s = "The assistant has no model yet. Open AbxHub → Settings → Assistant and press Set up." }); return; }
        await Emit(new { t = "model", s = model });

        bool voice = body.TryGetProperty("voice", out var vv) && vv.ValueKind == System.Text.Json.JsonValueKind.True;
        var messages = new JsonArray { new JsonObject { ["role"] = "system", ["content"] = Prompt(voice) } };
        if (body.TryGetProperty("messages", out var hist) && hist.ValueKind == JsonValueKind.Array)
            foreach (var m in hist.EnumerateArray().TakeLast(20))
            {
                var role = m.TryGetProperty("role", out var r) ? r.GetString() : "user";
                if (role is not ("user" or "assistant")) continue;
                messages.Add(new JsonObject { ["role"] = role, ["content"] = m.TryGetProperty("content", out var c) ? c.GetString() : "" });
            }

        for (int round = 0; round < 4; round++)                       // a few tool rounds, then a final answer
        {
            var req = new JsonObject { ["model"] = model, ["messages"] = messages.DeepClone(), ["tools"] = voice ? VoiceTools() : Tools.DeepClone(), ["stream"] = true, ["keep_alive"] = voice ? "10m" : "2m" };
            if (voice) req["options"] = new JsonObject { ["num_predict"] = 160 };                     // a spoken answer is short
            using var msg = new HttpRequestMessage(HttpMethod.Post, Ollama + "/api/chat") { Content = new StringContent(req.ToJsonString(), Encoding.UTF8, "application/json") };
            using var res = await Http.SendAsync(msg, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!res.IsSuccessStatusCode) { await Emit(new { t = "error", s = $"Ollama: {(int)res.StatusCode}" }); return; }
            using var rd = new StreamReader(await res.Content.ReadAsStreamAsync(ct));
            var text = new StringBuilder();
            var calls = new JsonArray();
            string line;
            while ((line = await rd.ReadLineAsync(ct)) != null)
            {
                if (line.Length == 0) continue;
                var j = JsonNode.Parse(line);
                var piece = j?["message"]?["content"]?.GetValue<string>();
                if (!string.IsNullOrEmpty(piece)) { text.Append(piece); await Emit(new { t = "text", s = piece }); }
                if (j?["message"]?["tool_calls"] is JsonArray tc) foreach (var c in tc) calls.Add(c!.DeepClone());
                if (j?["done"]?.GetValue<bool>() == true) break;
            }
            if (calls.Count == 0) { await Emit(new { t = "done" }); return; }

            messages.Add(new JsonObject { ["role"] = "assistant", ["content"] = text.ToString(), ["tool_calls"] = calls.DeepClone() });
            foreach (var c in calls)
            {
                var name = c?["function"]?["name"]?.GetValue<string>() ?? "";
                var args = c?["function"]?["arguments"] as JsonObject ?? new JsonObject();
                var (result, said) = await Run(name, args);
                if (said != null) await Emit(new { t = "act", s = said });
                messages.Add(new JsonObject { ["role"] = "tool", ["content"] = result, ["tool_name"] = name });
            }
        }
        await Emit(new { t = "done" });
    }

    // ---------------------------------------------------------------- the tools
    public static async Task<(string result, string said)> Run(string name, JsonObject a)
    {
        string S(string k) => a[k]?.ToString() ?? "";
        try
        {
            switch (name)
            {
                case "open_app":
                    {
                        var q = S("name");
                        var app = Apps.All.Where(x => x.cat is "apps" or "games").OrderBy(x => x.name.Length)
                            .FirstOrDefault(x => x.name.Equals(q, StringComparison.OrdinalIgnoreCase))
                            ?? Apps.All.Where(x => x.cat is "apps" or "games").OrderBy(x => x.name.Length).FirstOrDefault(x => x.name.Contains(q, StringComparison.OrdinalIgnoreCase));
                        if (app == null) return ($"No app called {q} is installed.", null);
                        Apps.Launch(app);
                        return ($"Opened {app.name}.", $"Opened {app.name}");
                    }
                case "media":
                    switch (S("action")) { case "next": await Media.Next(); break; case "previous": await Media.Prev(); break; default: await Media.Toggle(); break; }
                    return ("Done.", S("action") switch { "next" => "Next track", "previous" => "Previous track", _ => "Play / pause" });
                case "set_volume":
                    {
                        var lvl = Math.Clamp(int.TryParse(S("level"), out var l) ? l : 50, 0, 100);
                        new AbxDock.Notch.Volume().Set(lvl / 100f);
                        return ($"Volume is now {lvl}%.", $"Volume {lvl}%");
                    }
                case "open_website":
                    {
                        var u = S("url");
                        if (!u.StartsWith("http", StringComparison.OrdinalIgnoreCase)) u = "https://" + u;
                        if (!Uri.TryCreate(u, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) return ("That isn't a web address.", null);
                        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
                        return ($"Opened {uri.Host}.", $"Opened {uri.Host}");
                    }
                case "list_windows":
                    return (string.Join("\n", Wins.List().Select(w => $"- {w.title} ({w.exe}){(w.fg ? " [in front]" : "")}")), null);
                case "close_window":
                    {
                        var q = S("match");
                        var w = Wins.List().FirstOrDefault(x => x.title.Contains(q, StringComparison.OrdinalIgnoreCase) || x.exe.Contains(q, StringComparison.OrdinalIgnoreCase));
                        if (w == null) return ($"No open window matches {q}.", null);
                        Wins.Act(w.h, "close");
                        return ($"Closed {w.title}.", $"Closed {w.title}");
                    }
                case "set_refresh_rate": { var r = await Task.Run(() => PcControl.SetRefreshRate(int.TryParse(S("hz"), out var hz) ? hz : 60)); return (r, r); }
                case "set_resolution": { var r = await Task.Run(() => PcControl.SetResolution(int.TryParse(S("width"), out var w) ? w : 0, int.TryParse(S("height"), out var h) ? h : 0)); return (r, r); }
                case "set_brightness":
                    {
                        var lvl = Math.Clamp(int.TryParse(S("level"), out var l) ? l : 50, 0, 100);
                        var got = await Task.Run(() => Native.Brightness("=" + lvl));
                        return got < 0 ? ("This display has no software brightness control.", null) : ($"Brightness is now {got}%.", $"Brightness {got}%");
                    }
                case "set_theme": { var r = PcControl.SetDarkMode(S("mode") != "light"); return (r, r); }
                case "set_power_mode": { var r = await PcControl.SetPowerMode(S("mode")); return (r, r); }
                case "mute":
                    {
                        var (_, muted) = new AbxDock.Notch.Volume().Get(); var want = S("muted") != "false";
                        if (muted != want) Native.Key(0xAD, 2);
                        return (want ? "Muted." : "Unmuted.", want ? "Muted" : "Unmuted");
                    }
                case "system_info": return (PcControl.SystemInfo(), null);
                case "window_action":
                    {
                        var q = S("match");
                        var w = Wins.List().FirstOrDefault(x => x.title.Contains(q, StringComparison.OrdinalIgnoreCase) || x.exe.Contains(q, StringComparison.OrdinalIgnoreCase));
                        if (w == null) return ($"No open window matches {q}.", null);
                        var act = S("action") switch { "minimise" => "min", "maximise" => "max", "fullscreen" => "full", _ => "focus" };
                        Wins.Act(w.h, act);
                        return ($"Done: {S("action")} {w.title}.", $"{S("action")} · {w.title}");
                    }
                case "show_desktop": Native.Combo(new byte[] { 0x5B, 0x44 }); return ("Showing the desktop.", "Showing the desktop");
                case "take_screenshot":
                    {
                        var png = await Task.Run(Native.Screenshot);
                        await System.IO.File.WriteAllBytesAsync(System.IO.Path.Combine(Paths.Pictures, $"screenshot-{DateTimeOffset.Now.ToUnixTimeMilliseconds()}.png"), png);
                        return ("Saved in Pictures.", "Screenshot saved");
                    }
                case "sleep_pc": _ = Task.Delay(1500).ContinueWith(_ => Native.Sleep()); return ("Going to sleep in a moment.", "Sleeping the PC");
                case "type_text": Native.Text(S("text")); return ("Typed it.", "Typed text");
                case "open_settings": { var r = PcControl.OpenSettings(S("page")); return (r, r.StartsWith("Opened") ? r : null); }
                case "add_todo": { var r = PcControl.AddTodo(S("text"), S("when")); return (r, r); }
                case "find_phone": PhoneHub.Broadcast(new { a = "find" }); return ("Ringing the phone.", "Ringing your phone");
                case "call_me": _ = Warm(); PhoneHub.Broadcast(new { a = "call-me", text = S("message") }); return ("Calling the phone.", "Calling your phone");
                case "lock_pc":
                    Native.Lock();
                    return ("Locked.", "Locked the PC");
                case "create_routine":
                    {
                        List<string> L(string k) => (a[k] as JsonArray)?.Select(x => x?.ToString() ?? "").Where(x => x != "").ToList() ?? new();
                        var apps = Routines.Resolve(L("apps"));
                        var urls = L("websites").Select(u => u.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? u : "https://" + u).ToList();
                        if (apps.Count == 0 && urls.Count == 0) return ("None of those apps are installed.", null);
                        var r = Routines.Save(S("name"), apps, urls, S("time"));
                        if (a["run_now"]?.ToString() == "true") await Routines.Run(r.id);
                        var names = string.Join(", ", r.apps.Select(id => Apps.Find(id)?.name));
                        return ($"Saved routine '{r.name}': {names}{(r.urls.Count > 0 ? " + " + r.urls.Count + " websites" : "")}{(r.at != null ? $", daily at {r.at}" : "")}.", $"Routine '{r.name}' saved");
                    }
                case "run_routine":
                    {
                        var q = S("name");
                        var r = Store.D.routines.FirstOrDefault(x => x.name.Contains(q, StringComparison.OrdinalIgnoreCase));
                        if (r == null) return ($"No routine called {q}. Saved: {string.Join(", ", Store.D.routines.Select(x => x.name))}", null);
                        await Routines.Run(r.id);
                        return ($"Ran {r.name}.", $"Ran {r.name}");
                    }
                case "now_playing":
                    {
                        var n = Media.Current;
                        return (n.active ? $"{n.title} by {n.artist} ({(n.playing ? "playing" : "paused")})" : "Nothing is playing.", null);
                    }
            }
        }
        catch (Exception e) { return ($"That didn't work: {e.Message}", null); }
        return ("Unknown tool.", null);
    }
}
