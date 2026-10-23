using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace AbxDock.Host;

public sealed record ClipItem(string id, string text, long at, string from, bool pinned);

/// <summary>
/// Clipboard bridge, text only. What is copied on the PC goes to the phone (the app puts it on the phone's clipboard);
/// what the phone sends is put on the PC's. Anything a password manager marks as private is never sent, and a text that
/// just arrived from the other side is not sent back.
/// </summary>

public static class Clip
{
    // The last things copied (here or on the phone), for AbxHub. Kept in memory only: nothing about them is written to disk.
    static readonly List<ClipItem> history = new();
    public static List<ClipItem> History { get { lock (history) return history.ToList(); } }
    public static ClipItem Find(string id) { lock (history) return history.FirstOrDefault(c => c.id == id); }
    static void Add(string text, string from)
    {
        if (!Store.D.pc.clipHistory) return;
        lock (history)
        {
            if (history.Count > 0 && history[0].text == text) return;
            history.RemoveAll(c => c.text == text && !c.pinned);              // copying the same thing again moves it to the top
            history.Insert(0, new ClipItem(Guid.NewGuid().ToString("N")[..8], text, DateTimeOffset.Now.ToUnixTimeMilliseconds(), from, false));
            while (history.Count(c => !c.pinned) > 60) history.RemoveAt(history.FindLastIndex(c => !c.pinned));
        }
    }
    public static void Delete(string id) { lock (history) history.RemoveAll(c => c.id == id); }
    public static void Clear() { lock (history) history.RemoveAll(c => !c.pinned); }
    public static void Pin(string id)
    {
        lock (history)
        {
            var i = history.FindIndex(c => c.id == id);
            if (i >= 0) history[i] = history[i] with { pinned = !history[i].pinned };
        }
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

    /// <summary>Sends a past copy to the phone's clipboard.</summary>
    public static void SendToPhones(string text)
    {
        Server.ToPhones(new { t = "clip", text });
        PhoneHub.Broadcast(new { a = "clip", text });
    }

    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);

    static readonly uint Private = RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
    static uint lastSeq; static string lastText = "";
    const int MaxChars = 40_000;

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
                if (string.IsNullOrEmpty(text) || text == lastText || text.Length > MaxChars) continue;
                lastText = text;
                Add(text, "pc");
                if (sync) SendToPhones(text);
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
}
