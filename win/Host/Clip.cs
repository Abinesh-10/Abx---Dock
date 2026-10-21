using System;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// Clipboard bridge, text only. What is copied on the PC goes to the phone (the app puts it on the phone's clipboard);
/// what the phone sends is put on the PC's. Anything a password manager marks as private is never sent, and a text that
/// just arrived from the other side is not sent back.
/// </summary>
public static class Clip
{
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
                if (!Store.D.pc.clipboard || Server.PhoneCount == 0 && !PhoneHub.AnyPhone) { lastSeq = GetClipboardSequenceNumber(); continue; }
                var seq = GetClipboardSequenceNumber();
                if (seq == lastSeq) continue;
                lastSeq = seq;
                if (IsClipboardFormatAvailable(Private)) continue;
                var text = await Read();
                if (string.IsNullOrEmpty(text) || text == lastText || text.Length > MaxChars) continue;
                lastText = text;
                Server.ToPhones(new { t = "clip", text });
                PhoneHub.Broadcast(new { a = "clip", text });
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
        for (int i = 0; i < 4; i++)
        {
            try { await Ui.Run(() => System.Windows.Clipboard.SetText(text)); break; }
            catch { await Task.Delay(80); }
        }
        lastSeq = GetClipboardSequenceNumber();
        Activity.Raise("clip", "Copied from phone");
    }
}
