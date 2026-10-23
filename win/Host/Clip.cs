using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Media.Imaging;

namespace AbxDock.Host;

/// <summary>kind: "text", or "image" (the picture itself is kept beside the list, see <see cref="Clip.Image"/>).</summary>
public sealed record ClipItem(string id, string text, long at, string from, bool pinned, string kind = "text");

/// <summary>
/// Clipboard bridge, text and pictures. What is copied on the PC goes to the phone (the app puts it on the phone's
/// clipboard); what the phone sends is put on the PC's: a screenshot taken on the phone can be pasted straight into a
/// document on the PC, and a picture copied here can be pasted on the phone. Anything a password manager marks as private
/// is never sent, and something that just arrived from the other side is not sent back.
/// </summary>
public static class Clip
{
    // The last things copied (here or on the phone), for AbxHub. In memory only, unless the user turns on "Keep history after
    // restart": then the text items (never pictures) are saved encrypted for this Windows account (DPAPI).
    static readonly List<ClipItem> history = new();
    static readonly Dictionary<string, byte[]> images = new();           // picture id -> PNG bytes
    static readonly List<string> imageOrder = new();
    public static List<ClipItem> History { get { lock (history) return history.ToList(); } }
    public static ClipItem Find(string id) { lock (history) return history.FirstOrDefault(c => c.id == id); }
    public static byte[] Image(string id) { lock (history) return images.TryGetValue(id, out var b) ? b : null; }

    static readonly string KeepFile = Path.Combine(Paths.Data, "clip.dat");
    static int saving;

    /// <summary>Reads back the kept history at start (only when the user opted in).</summary>
    public static void LoadKept()
    {
        if (!Store.D.pc.clipKeep) return;
        try
        {
            var raw = System.Security.Cryptography.ProtectedData.Unprotect(File.ReadAllBytes(KeepFile), null, System.Security.Cryptography.DataProtectionScope.CurrentUser);
            var items = JsonSerializer.Deserialize<List<ClipItem>>(raw) ?? new();
            lock (history) { history.Clear(); history.AddRange(items.Where(i => i.kind == "text").Take(200)); }
        }
        catch { }
    }

    /// <summary>Saves (a moment after the last change) or, when the option is off, removes the file.</summary>
    public static void Persist()
    {
        if (!Store.D.pc.clipKeep) { try { File.Delete(KeepFile); } catch { } return; }
        if (System.Threading.Interlocked.Exchange(ref saving, 1) == 1) return;
        _ = Task.Run(async () =>
        {
            await Task.Delay(1500);
            System.Threading.Interlocked.Exchange(ref saving, 0);
            try
            {
                List<ClipItem> items; lock (history) items = history.Where(i => i.kind == "text").ToList();
                var enc = System.Security.Cryptography.ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(items), null, System.Security.Cryptography.DataProtectionScope.CurrentUser);
                File.WriteAllBytes(KeepFile, enc);
            }
            catch { }
        });
    }

    static void Add(string text, string from)
    {
        if (!Store.D.pc.clipHistory) return;
        lock (history)
        {
            if (history.Count > 0 && history[0].text == text && history[0].kind == "text") return;
            history.RemoveAll(c => c.text == text && c.kind == "text" && !c.pinned);              // copying the same thing again moves it to the top
            history.Insert(0, new ClipItem(Guid.NewGuid().ToString("N")[..8], text, DateTimeOffset.Now.ToUnixTimeMilliseconds(), from, false));
            Trim();
        }
        Persist();
    }

    static string AddImage(byte[] png, string from, int w, int h)
    {
        var id = Convert.ToHexString(SHA1.HashData(png))[..10].ToLowerInvariant();
        lock (history)
        {
            if (!images.ContainsKey(id)) { images[id] = png; imageOrder.Add(id); }
            if (Store.D.pc.clipHistory)
            {
                history.RemoveAll(c => c.id == id && !c.pinned);
                history.Insert(0, new ClipItem(id, $"Image · {w}×{h}", DateTimeOffset.Now.ToUnixTimeMilliseconds(), from, false, "image"));
            }
            Trim();
        }
        return id;
    }

    static void Trim()
    {
        while (history.Count(c => !c.pinned) > 60) history.RemoveAt(history.FindLastIndex(c => !c.pinned));
        // keep the pictures that are still listed, and the last three (so one can still be sent when history is off)
        var keep = new HashSet<string>(history.Where(c => c.kind == "image").Select(c => c.id));
        foreach (var id in imageOrder.TakeLast(3)) keep.Add(id);
        foreach (var id in images.Keys.Where(k => !keep.Contains(k)).ToList()) { images.Remove(id); imageOrder.Remove(id); }
    }

    public static void Delete(string id) { lock (history) history.RemoveAll(c => c.id == id); Persist(); }
    public static void Clear() { lock (history) history.RemoveAll(c => !c.pinned); Persist(); }
    public static void Pin(string id)
    {
        lock (history)
        {
            var i = history.FindIndex(c => c.id == id);
            if (i >= 0) history[i] = history[i] with { pinned = !history[i].pinned };
        }
        Persist();
    }

    /// <summary>Puts a past copy back on the PC's clipboard (without it being sent anywhere).</summary>
    public static async Task CopyToPc(string text)
    {
        lastText = text;
        for (int i = 0; i < 4; i++)
        {
            try { await Ui.Run(() => System.Windows.Clipboard.SetText(text)); break; }
            catch { await Task.Delay(80); }
        }
        lastSeq = GetClipboardSequenceNumber();
    }

    public static async Task CopyImageToPc(string id)
    {
        var png = Image(id);
        if (png == null) return;
        lastImg = id;
        for (int i = 0; i < 4; i++)
        {
            try { await Ui.Run(() => System.Windows.Clipboard.SetImage(Decode(png))); break; }
            catch { await Task.Delay(80); }
        }
        lastSeq = GetClipboardSequenceNumber();
    }

    /// <summary>Sends a past copy to the phone's clipboard.</summary>
    public static void SendToPhones(string text)
    {
        Server.ToPhones(new { t = "clip", text });
        PhoneHub.Broadcast(new { a = "clip", text });
    }

    /// <summary>Sends a picture to the phone: its background service fetches it and puts it on the phone's clipboard.</summary>
    public static void SendImageToPhones(string id)
    {
        PhoneHub.Broadcast(new { a = "clipimg", id });
    }

    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);

    static readonly uint Private = RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
    static uint lastSeq; static string lastText = "", lastImg = "";
    static DateTime lastImgAt = DateTime.MinValue, phoneImgAt = DateTime.MinValue;   // phoneImgAt: when a picture last arrived from the phone
    const int MaxChars = 40_000;
    const int MaxImage = 14_000_000;

    public static void Start() => Task.Run(async () =>
    {
        lastSeq = GetClipboardSequenceNumber();
        while (true)
        {
            await Task.Delay(600);
            try
            {
                bool sync = Store.D.pc.clipboard && (Server.PhoneCount > 0 || PhoneHub.AnyPhone);
                if (!sync && !Store.D.pc.clipHistory) { lastSeq = GetClipboardSequenceNumber(); continue; }
                var seq = GetClipboardSequenceNumber();
                if (seq == lastSeq) continue;
                lastSeq = seq;
                if (IsClipboardFormatAvailable(Private)) continue;
                var text = await Read();
                if (!string.IsNullOrEmpty(text))
                {
                    if (text == lastText || text.Length > MaxChars) continue;
                    lastText = text;
                    Add(text, "pc");
                    if (sync) SendToPhones(text);
                    continue;
                }
                // no text: a picture (a screenshot, "Copy image" in a browser)
                if (DateTime.UtcNow - phoneImgAt < TimeSpan.FromSeconds(6)) continue;               // that is the picture we just put there
                var img = await ReadImage();
                if (img is not { } pic || pic.png.Length > MaxImage) continue;
                var id = AddImage(pic.png, "pc", pic.w, pic.h);
                if (id == lastImg && DateTime.UtcNow - lastImgAt < TimeSpan.FromSeconds(20)) continue;    // what we just received from the phone
                lastImg = id; lastImgAt = DateTime.UtcNow;
                if (sync) SendImageToPhones(id);
            }
            catch { }
        }
    });

    static async Task<string> Read()
    {
        for (int i = 0; i < 4; i++)
        {
            string s = null;
            try { await Ui.Run(() => { if (System.Windows.Clipboard.ContainsText()) s = System.Windows.Clipboard.GetText(); }); return s; }
            catch { await Task.Delay(80); }               // another program has the clipboard open for a moment
        }
        return null;
    }

    static async Task<(byte[] png, int w, int h)?> ReadImage()
    {
        for (int i = 0; i < 4; i++)
        {
            try
            {
                return await Ui.Run<(byte[], int, int)?>(() =>
                {
                    if (!System.Windows.Clipboard.ContainsImage()) return null;
                    var src = System.Windows.Clipboard.GetImage();
                    if (src == null) return null;
                    var enc = new PngBitmapEncoder();
                    enc.Frames.Add(BitmapFrame.Create(src));
                    using var ms = new MemoryStream();
                    enc.Save(ms);
                    return (ms.ToArray(), src.PixelWidth, src.PixelHeight);
                });
            }
            catch { await Task.Delay(80); }
        }
        return null;
    }

    static BitmapSource Decode(byte[] data)
    {
        var f = BitmapFrame.Create(new MemoryStream(data), BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
        f.Freeze();
        return f;
    }

    /// <summary>The phone copied something: put it on the PC's clipboard.</summary>
    public static async Task FromPhone(string text)
    {
        if (!Store.D.pc.clipboard || string.IsNullOrEmpty(text) || text.Length > MaxChars) return;
        lastText = text;
        Add(text, "phone");
        for (int i = 0; i < 4; i++)
        {
            try { await Ui.Run(() => System.Windows.Clipboard.SetText(text)); break; }
            catch { await Task.Delay(80); }
        }
        lastSeq = GetClipboardSequenceNumber();
        Activity.Raise("clip", "Copied from phone");
    }

    /// <summary>The phone copied or screenshotted a picture: it goes on the PC's clipboard, ready to paste.</summary>
    public static async Task<bool> FromPhoneImage(byte[] data)
    {
        if (!Store.D.pc.clipboard || data.Length == 0 || data.Length > MaxImage) return false;
        BitmapSource src;
        byte[] png;
        try
        {
            src = await Ui.Run(() => Decode(data));
            png = await Ui.Run(() => { var enc = new PngBitmapEncoder(); enc.Frames.Add(BitmapFrame.Create(src)); using var ms = new MemoryStream(); enc.Save(ms); return ms.ToArray(); });
        }
        catch { return false; }
        var id = Convert.ToHexString(SHA1.HashData(png))[..10].ToLowerInvariant();
        if (id == lastImg && DateTime.UtcNow - lastImgAt < TimeSpan.FromSeconds(20)) return true;             // the same picture, sent twice (clipboard and screenshot)
        lastImg = id; lastImgAt = DateTime.UtcNow; phoneImgAt = DateTime.UtcNow;
        AddImage(png, "phone", src.PixelWidth, src.PixelHeight);
        for (int i = 0; i < 4; i++)
        {
            try { await Ui.Run(() => System.Windows.Clipboard.SetImage(src)); break; }
            catch { await Task.Delay(80); }
        }
        lastSeq = GetClipboardSequenceNumber();
        Activity.Raise("clip", "Image copied from phone");
        return true;
    }
}
