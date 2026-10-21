using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// The PC's screen, live on the phone, with touch control. The desktop is captured on the GPU (Desktop Duplication)
/// and encoded on the GPU (NVENC / Quick Sync / Media Foundation, whichever this PC has) by ffmpeg into low-latency
/// H.264; the phone decodes it with its own video hardware. Nothing runs unless a phone is watching.
/// If the Wi-Fi can't keep up, frames are skipped until the next keyframe rather than queuing up (latency stays low).
/// Opening is quick: the encoder stays warm for a while after the last viewer leaves, and a phone that joins is sent the
/// current picture straight away (the last keyframe and the frames after it) instead of waiting for the next keyframe.
/// </summary>
public static class ScreenCast
{
    // Each viewer has its own queue and sender, so frames always arrive in order (the join replay included).
    sealed class Viewer
    {
        public WebSocket Ws;
        public bool NeedKey = true;
        public readonly System.Threading.Channels.Channel<(byte[] data, WebSocketMessageType type)> Out =
            System.Threading.Channels.Channel.CreateUnbounded<(byte[], WebSocketMessageType)>(new() { SingleReader = true });
        public int Queued;
        public int BehindCount;
        public DateTime BehindAt;
    }
    static readonly ConcurrentDictionary<WebSocket, Viewer> Viewers = new();
    static readonly object Gate = new();
    static Process ff;
    static CancellationTokenSource stopLater;
    static string encoder;                   // the first one that worked on this PC
    static readonly System.Collections.Generic.List<byte[]> Gop = new();   // packed frames since the last keyframe
    static int gopBytes;
    const int MaxQueued = 6;                 // more than this waiting for one phone = it's behind
    const int WarmSeconds = 45;              // encoder keeps running this long after the last viewer leaves

    // Quality steps, best first: frame rate and bitrate. A phone on the cable starts at the top, one on Wi-Fi a step down,
    // one far away (Tailscale, mobile data) at the bottom. If a viewer keeps falling behind, everyone moves one step down
    // (the encoder restarts at the lower setting) instead of the picture stuttering; it goes back up when someone joins fresh.
    static readonly (int fps, int mbps)[] Levels = { (60, 16), (60, 9), (45, 6), (30, 3) };
    static int level = 1;
    static DateTime levelAt = DateTime.MinValue;
    public static int Fps => Levels[level].fps;
    public static int Mbps => Levels[level].mbps;
    static int StartLevel(string q) => q switch { "usb" => 0, "remote" or "tailscale" => 3, _ => 1 };

    static (int w, int h, int x, int y) Screen()
    {
        var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;     // physical pixels (the app is per-monitor DPI aware)
        return (b.Width, b.Height, b.X, b.Y);
    }

    public static async Task Serve(WebSocket ws, string q = "")
    {
        var v = new Viewer { Ws = ws };
        stopLater?.Cancel();
        // The first viewer (or one joining a stopped encoder) sets the starting step from how it is connected.
        bool idle = Viewers.IsEmpty;
        if (idle) { var want = StartLevel(q); if (want != level) { level = want; Stop(); } levelAt = DateTime.UtcNow; }
        var (w, h, _, _) = Screen();
        _ = Sender(v);
        Enqueue(v, JsonSerializer.SerializeToUtf8Bytes(new { t = "screen", w, h, fps = Fps, mbps = Mbps, level }), WebSocketMessageType.Text);
        lock (Gop)
        {
            // the picture as it is right now: the last keyframe and everything since
            foreach (var f in Gop) Enqueue(v, f, WebSocketMessageType.Binary);
            if (Gop.Count > 0) v.NeedKey = false;
            Viewers[ws] = v;
        }
        _ = Task.Run(Ensure);
        var buf = new byte[4096];
        try
        {
            while (ws.State == WebSocketState.Open)
            {
                var r = await ws.ReceiveAsync(buf, CancellationToken.None);
                if (r.MessageType == WebSocketMessageType.Close) break;
                if (r.MessageType == WebSocketMessageType.Text && r.EndOfMessage)
                    try { Input(JsonDocument.Parse(buf.AsMemory(0, r.Count)).RootElement); } catch { }
            }
        }
        catch { }
        finally
        {
            Viewers.TryRemove(ws, out _);
            v.Out.Writer.TryComplete();
            if (Viewers.IsEmpty)
            {
                // Keep the encoder warm for a while, so going back to the Screen view is instant.
                var cts = stopLater = new CancellationTokenSource();
                _ = Task.Delay(WarmSeconds * 1000, cts.Token).ContinueWith(t => { if (!t.IsCanceled && Viewers.IsEmpty) Stop(); });
            }
        }
    }

    // ---------------------------------------------------------------- touch → mouse
    static void Input(JsonElement m)
    {
        double D(string k) => m.TryGetProperty(k, out var x) && x.ValueKind == JsonValueKind.Number ? x.GetDouble() : 0;
        var (w, h, ox, oy) = Screen();
        void At() => Native.MoveTo(ox + (int)Math.Round(Math.Clamp(D("x"), 0, 1) * (w - 1)), oy + (int)Math.Round(Math.Clamp(D("y"), 0, 1) * (h - 1)));
        switch (m.TryGetProperty("a", out var a) ? a.GetString() : "")
        {
            case "move": At(); break;
            case "down": At(); Native.Button('l', 'd'); break;
            case "up": At(); Native.Button('l', 'u'); break;
            case "click": At(); Native.Button('l', 'c'); break;
            case "right": At(); Native.Button('r', 'c'); break;
            case "wheel": Native.Wheel((int)Math.Clamp(D("d"), -2400, 2400)); break;
            case "hwheel": Native.HWheel((int)Math.Clamp(D("d"), -2400, 2400)); break;
        }
    }

    // ---------------------------------------------------------------- the encoder
    static void Ensure()
    {
        lock (Gate)
        {
            if (ff != null && !ff.HasExited) return;               // already streaming: the viewer got the current picture on joining
            var exe = Recorder.FindFfmpeg();
            if (exe == "") { Notice("ffmpeg isn't installed"); return; }
            lock (Gop) { Gop.Clear(); gopBytes = 0; }
            if (encoder != null)
            {
                // Known to work on this PC: start pumping at once instead of waiting to see that it runs.
                var known = Launch(exe, encoder);
                if (known != null) { ff = known; _ = Task.Run(() => Pump(known)); return; }
            }
            foreach (var enc in encoder != null ? new[] { encoder } : new[] { "h264_nvenc", "h264_qsv", "h264_amf", "h264_mf" })
            {
                var p = Launch(exe, enc);
                if (p == null) continue;
                // A working encoder produces its first frame within a second or so.
                if (!p.WaitForExit(1200)) { encoder = enc; ff = p; _ = Task.Run(() => Pump(p)); return; }   // still running: it works
            }
            Notice("No hardware video encoder found");
        }
    }

    static Process Launch(string exe, string enc)
    {
        // Low latency, no B-frames, a keyframe every second (with SPS/PPS repeated): what a joining phone is replayed.
        int m = Mbps;
        var codec = enc switch
        {
            "h264_nvenc" => $"-c:v h264_nvenc -preset p1 -tune ull -zerolatency 1 -delay 0 -rc cbr -b:v {m}M -bufsize {Math.Max(1, m / 6.0):0.#}M",
            "h264_qsv" => $"-c:v h264_qsv -preset veryfast -low_delay_brc 1 -b:v {m}M",
            "h264_amf" => $"-c:v h264_amf -usage ultralowlatency -quality speed -rc cbr -b:v {m}M",
            _ => $"-c:v h264_mf -hw_encoding 1 -scenario display_remoting -b:v {m}M",
        };
        var args = $"-hide_banner -loglevel error -filter_complex ddagrab=0:framerate={Fps}:draw_mouse=1 {codec} -bf 0 -g {Fps} " +
                   "-bsf:v h264_metadata=aud=insert,dump_extra=freq=keyframe -f h264 pipe:1";
        try
        {
            var p = Process.Start(new ProcessStartInfo(exe, args)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true,
            });
            p.ErrorDataReceived += (_, _) => { };              // drained, so a chatty encoder can never stall on a full pipe
            p.BeginErrorReadLine();
            return p;
        }
        catch { return null; }
    }

    /// <summary>Splits ffmpeg's H.264 stream into frames (at each access-unit delimiter) and fans them out.</summary>
    static async Task Pump(Process p)
    {
        var s = p.StandardOutput.BaseStream;
        var buf = new byte[1 << 20];
        var acc = new MemoryStream(1 << 20);
        try
        {
            while (true)
            {
                int n = await s.ReadAsync(buf);
                if (n <= 0) break;
                acc.Write(buf, 0, n);
                var data = acc.GetBuffer(); int len = (int)acc.Length;
                int start = 0;
                // each frame begins with 00 00 00 01 09 (AUD); emit everything before the next one
                for (int i = 4; i + 4 < len; i++)
                {
                    if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 0 && data[i + 3] == 1 && (data[i + 4] & 0x1F) == 9 && i > start)
                    {
                        Emit(data, start, i - start);
                        start = i;
                    }
                }
                if (start > 0)
                {
                    var rest = len - start;
                    Buffer.BlockCopy(data, start, data, 0, rest);
                    acc.SetLength(rest);
                }
                if (acc.Length > 8 << 20) acc.SetLength(0);          // never let a broken stream grow without bound
            }
        }
        catch { }
        lock (Gate) if (ff == p) ff = null;
    }

    static void Emit(byte[] data, int off, int len)
    {
        bool key = false;
        for (int i = off; i + 4 < off + len; i++)
            if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 && (data[i + 3] & 0x1F) is 5 or 7) { key = true; break; }
        var frame = Pack(data, off, len, key);
        lock (Gop)
        {
            if (key) { Gop.Clear(); gopBytes = 0; }
            if (gopBytes < 6 << 20) { Gop.Add(frame); gopBytes += frame.Length; }
            foreach (var v in Viewers.Values)
            {
                if (v.NeedKey && !key) continue;
                if (!key && Volatile.Read(ref v.Queued) > MaxQueued) { v.NeedKey = true; Behind(v); continue; }   // this phone is behind: skip to the next keyframe
                v.NeedKey = false;
                Enqueue(v, frame, WebSocketMessageType.Binary);
            }
        }
    }

    // A viewer that falls behind four times within eight seconds can't take this quality: step everyone down one level.
    static void Behind(Viewer v)
    {
        var now = DateTime.UtcNow;
        if (now - v.BehindAt > TimeSpan.FromSeconds(8)) v.BehindCount = 0;
        v.BehindAt = now;
        if (++v.BehindCount < 4 || level >= Levels.Length - 1 || now - levelAt < TimeSpan.FromSeconds(6)) return;
        v.BehindCount = 0; level++; levelAt = now;
        Notice($"Screen: slower link, now {Fps} fps at {Mbps} Mbps");
        _ = Task.Run(() =>
        {
            Stop();
            var hdr = JsonSerializer.SerializeToUtf8Bytes(new { t = "screen", w = Screen().w, h = Screen().h, fps = Fps, mbps = Mbps, level });
            foreach (var vw in Viewers.Values) { vw.NeedKey = true; Enqueue(vw, hdr, WebSocketMessageType.Text); }
            Ensure();
        });
    }

    static void Enqueue(Viewer v, byte[] bytes, WebSocketMessageType type)
    {
        if (v.Out.Writer.TryWrite((bytes, type))) Interlocked.Increment(ref v.Queued);
    }

    static async Task Sender(Viewer v)
    {
        try
        {
            await foreach (var (bytes, type) in v.Out.Reader.ReadAllAsync())
            {
                Interlocked.Decrement(ref v.Queued);
                if (v.Ws.State != WebSocketState.Open) continue;
                await v.Ws.SendAsync(bytes, type, true, CancellationToken.None);
            }
        }
        catch { }
    }

    static byte[] Pack(byte[] data, int off, int len, bool key)
    {
        var f = new byte[len + 1];
        f[0] = (byte)(key ? 1 : 0);
        Buffer.BlockCopy(data, off, f, 1, len);
        return f;
    }

    static void Stop()
    {
        lock (Gate)
        {
            try { if (ff != null && !ff.HasExited) ff.Kill(); } catch { }
            ff = null;
        }
    }

    static void Notice(string text) => Activity.Raise("screen", text);
    public static bool Active => ff != null && !ff.HasExited;
}
