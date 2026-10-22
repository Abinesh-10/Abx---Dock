using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AbxDock.Host;

/// <summary>
/// The apps installed on the paired phone (name and picture), reported by the AbxDock app. The notch lists them and a tap
/// opens one in its own window on the PC (see <see cref="Scrcpy.OpenApp"/>). Kept on disk, so the list is there before the
/// phone has said anything this time.
/// </summary>
public static class PhoneApps
{
    public sealed record App(string p, string l);

    static readonly string Dir = Path.Combine(Paths.Data, "phoneapps");
    static readonly string File_ = Path.Combine(Dir, "apps.json");
    static readonly Regex Pkg = new(@"^[A-Za-z0-9_.]{3,200}$", RegexOptions.Compiled);
    static readonly object Gate = new();
    static List<App> list = Load();
    public static event Action Changed;

    static List<App> Load()
    {
        try { return JsonSerializer.Deserialize<List<App>>(File.ReadAllText(File_)) ?? new(); }
        catch { return new(); }
    }

    public static List<App> All { get { lock (Gate) return list.ToList(); } }
    public static string LabelOf(string pkg) { lock (Gate) return list.FirstOrDefault(a => a.p == pkg)?.l ?? pkg; }

    /// <summary>The phone's app list. Returns the apps whose picture we don't have yet, for the phone to send next.</summary>
    public static List<string> Set(JsonElement arr)
    {
        var next = new List<App>();
        foreach (var x in arr.EnumerateArray().Take(1500))
        {
            var p = x.TryGetProperty("p", out var pv) ? pv.GetString() ?? "" : "";
            var l = x.TryGetProperty("l", out var lv) ? lv.GetString() ?? "" : "";
            if (Pkg.IsMatch(p) && l != "") next.Add(new App(p, l.Length > 60 ? l[..60] : l));
        }
        lock (Gate) list = next;
        try { Directory.CreateDirectory(Dir); File.WriteAllText(File_, JsonSerializer.Serialize(next)); } catch { }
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
