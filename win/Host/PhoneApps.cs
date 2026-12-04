using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AbxDock.Host;

/// <summary>
/// The apps installed on each paired device (name and picture), reported by the AbxDock app. The notch lists those of the
/// device in use and a tap opens one in its own window on the PC (see <see cref="Scrcpy.OpenApp"/>). Kept on disk, so
/// the list is there before a device has said anything this time.
/// </summary>
public static class PhoneApps
{
    public sealed record App(string p, string l);

    static readonly string Dir = Path.Combine(Paths.Data, "phoneapps");
    static readonly string File_ = Path.Combine(Dir, "devices.json");
    static readonly Regex Pkg = new(@"^[A-Za-z0-9_.]{3,200}$", RegexOptions.Compiled);
    static readonly object Gate = new();
    static readonly Dictionary<string, List<App>> lists = Load();      // by device name
    public static event Action Changed;

    static Dictionary<string, List<App>> Load()
    {
        try { return JsonSerializer.Deserialize<Dictionary<string, List<App>>>(File.ReadAllText(File_)) ?? new(); }
        catch { return new(); }
    }

    /// <summary>The apps of the device in use. Empty rather than another device's, when it hasn't sent its own yet.</summary>
    public static List<App> All
    {
        get { var name = DeviceBook.Active?.name ?? ""; lock (Gate) return lists.TryGetValue(name, out var l) ? l.ToList() : new(); }
    }
    public static string LabelOf(string pkg) => All.FirstOrDefault(a => a.p == pkg)?.l ?? pkg;

    /// <summary>A device's app list. Returns the apps whose picture we don't have yet, for it to send next.</summary>
    public static List<string> Set(string dev, JsonElement arr)
    {
        var next = new List<App>();
        foreach (var x in arr.EnumerateArray().Take(1500))
        {
            var p = x.TryGetProperty("p", out var pv) ? pv.GetString() ?? "" : "";
            var l = x.TryGetProperty("l", out var lv) ? lv.GetString() ?? "" : "";
            if (Pkg.IsMatch(p) && l != "") next.Add(new App(p, l.Length > 60 ? l[..60] : l));
        }
        lock (Gate)
        {
            lists[dev] = next;
            try { Directory.CreateDirectory(Dir); File.WriteAllText(File_, JsonSerializer.Serialize(lists)); } catch { }
        }
        Changed?.Invoke();
        return next.Where(a => !File.Exists(IconFile(a.p))).Select(a => a.p).ToList();
    }

    public static void SetIcons(JsonElement obj)
    {
        try
        {
            Directory.CreateDirectory(Dir);
            foreach (var kv in obj.EnumerateObject())
                if (Pkg.IsMatch(kv.Name) && kv.Value.ValueKind == JsonValueKind.String)
                    File.WriteAllBytes(IconFile(kv.Name), Convert.FromBase64String(kv.Value.GetString()));
        }
        catch { }
        Changed?.Invoke();
    }

    static string IconFile(string pkg) => Path.Combine(Dir, pkg + ".png");

    /// <summary>For the notch: every app with its picture as a data URL.</summary>
    public static object ForNotch() => All.Select(a =>
    {
        string icon = "";
        try { var f = IconFile(a.p); if (File.Exists(f)) icon = "data:image/png;base64," + Convert.ToBase64String(File.ReadAllBytes(f)); } catch { }
        return new { a.p, a.l, i = icon };
    }).ToList();
}
