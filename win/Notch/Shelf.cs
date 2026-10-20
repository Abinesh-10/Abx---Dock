using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using AbxDock.Host;
using ComTypes = System.Runtime.InteropServices.ComTypes;

namespace AbxDock.Notch;

public sealed record ShelfItem(string id, string path, string name, long size, long added);

/// <summary>
/// The Tray: files dropped on the notch wait here. Drag them back out into any app, open them, or send them to the phone.
/// Only references are kept (nothing is copied); the list survives restarts.
/// </summary>
public static class Shelf
{
    static readonly string File_ = Path.Combine(Paths.Data, "tray.json");
    static List<ShelfItem> items = Load();
    public static IReadOnlyList<ShelfItem> Items => items;
    public static event Action Changed;

    static List<ShelfItem> Load()
    {
        try { return (JsonSerializer.Deserialize<List<ShelfItem>>(File.ReadAllText(File_)) ?? new()).Where(i => File.Exists(i.path)).ToList(); }
        catch { return new(); }
    }
    static void Save() { try { File.WriteAllText(File_, JsonSerializer.Serialize(items)); } catch { } Changed?.Invoke(); }

    public static List<ShelfItem> Add(IEnumerable<string> paths)
    {
        var added = new List<ShelfItem>();      // everything dropped, whether new or already on the shelf
        foreach (var p in paths)
        {
            if (!File.Exists(p)) continue;
            var have = items.FirstOrDefault(i => string.Equals(i.path, p, StringComparison.OrdinalIgnoreCase));
            if (have != null) { added.Add(have); continue; }
            var fi = new FileInfo(p);
            var it = new ShelfItem(Apps.Fnv(p.ToLowerInvariant() + fi.LastWriteTimeUtc.Ticks), p, fi.Name, fi.Length, DateTimeOffset.Now.ToUnixTimeMilliseconds());
            items.Insert(0, it); added.Add(it);
        }
        if (items.Count > 24) items = items.Take(24).ToList();
        Save();
        return added;
    }
    public static ShelfItem Find(string id) => items.FirstOrDefault(i => i.id == id);
    public static void Remove(string id) { items.RemoveAll(i => i.id == id); Save(); }
    public static void Clear() { items.Clear(); Save(); }
    public static void Open(string id) { if (Find(id) is { } i && File.Exists(i.path)) Process.Start(new ProcessStartInfo(i.path) { UseShellExecute = true }); }

    /// <summary>Shell thumbnail (real previews for images/videos/PDFs, the app icon otherwise) as a data URL, made off the UI thread.</summary>
    static readonly StaWorker Sta = new("abx-shelf");
    static readonly Dictionary<string, string> Thumbs = new();
    public static async System.Threading.Tasks.Task<string> Thumb(ShelfItem i)
    {
        lock (Thumbs) if (Thumbs.TryGetValue(i.id, out var t)) return t;
        var png = await Sta.Run(() => Native.Icon(i.path, 160, iconOnly: false) ?? Native.Icon(i.path, 160));
        var url = png == null ? "" : "data:image/png;base64," + Convert.ToBase64String(png);
        lock (Thumbs) Thumbs[i.id] = url;
        return url;
    }

    // ---- drag a shelf item out into Explorer, Mail, Discord... (OLE drag source) ----
    public static void DragOut(string id)
    {
        if (Find(id) is not { } i || !File.Exists(i.path)) return;
        var data = new System.Windows.Forms.DataObject(System.Windows.Forms.DataFormats.FileDrop, new[] { i.path });
        ReleaseCapture();
        DoDragDrop(data, new Source(), 1 | 2 | 4, out _);       // copy | move | link
    }

    [ComImport, Guid("00000121-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDropSource
    {
        [PreserveSig] int QueryContinueDrag([MarshalAs(UnmanagedType.Bool)] bool escape, int keyState);
        [PreserveSig] int GiveFeedback(int effect);
    }
    [ComVisible(true)]
    sealed class Source : IDropSource
    {
        public int QueryContinueDrag(bool escape, int keyState)
        {
            if (escape) return 0x00040101;                         // DRAGDROP_S_CANCEL
            if ((keyState & 1) == 0) return 0x00040100;            // left button up: DRAGDROP_S_DROP
            return 0;
        }
        public int GiveFeedback(int effect) => 0x00040102;          // DRAGDROP_S_USEDEFAULTCURSORS
    }
    [DllImport("ole32.dll")] static extern int DoDragDrop(ComTypes.IDataObject data, IDropSource source, int okEffects, out int effect);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
}
