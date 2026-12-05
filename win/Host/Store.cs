using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;

namespace AbxDock.Host;

public static class Paths
{
    public static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AbxDock");
    public static readonly string Icons = Path.Combine(Data, "icons-v4");      // v4: bottom-up shell bitmaps flipped upright
    public static readonly string Lyrics = Path.Combine(Data, "lyrics-v6");    // v5: line-timed songs borrow word timing line by line
    public static readonly string Pictures = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyPictures), "AbxDock");
    public static readonly string Config = Path.Combine(Data, "config.json");
    public static readonly string Web = Path.Combine(AppContext.BaseDirectory, "web");

    // Caches from earlier versions: replaced by the folders above, so nothing reads them any more.
    static readonly string[] Retired = { "icons", "icons-v3", "icons256", "lyrics-v2", "lyrics-v3", "lyrics-v4", "lyrics-v5" };

    static Paths()
    {
        foreach (var d in new[] { Data, Icons, Lyrics, Pictures }) Directory.CreateDirectory(d);
        System.Threading.Tasks.Task.Run(() =>
        {
            foreach (var name in Retired)
                try { var dir = Path.Combine(Data, name); if (Directory.Exists(dir)) Directory.Delete(dir, true); } catch { }
        });
    }
}

/// <summary>Everything that survives a restart. Same file and shape as the old Node host, so pairings carry over.</summary>
public sealed class StoreData
{
    public List<string> tokens { get; set; } = new();
    public List<string> layout { get; set; } = new();
    public int per_page { get; set; } = 8;
    public Dictionary<string, int> usage { get; set; } = new();
    public string pin { get; set; } = "";
    public bool island { get; set; } = true;
    public NotchPrefs notch { get; set; } = new();
    public PcPrefs pc { get; set; } = new();
    public List<Routine> routines { get; set; } = new();
    public List<Todo> todos { get; set; } = new();
    public List<Automation> automations { get; set; } = new();
}

/// <summary>A to-do written in the notch.</summary>
public sealed class Todo
{
    public string id { get; set; } = "";
    public string text { get; set; } = "";
    public bool done { get; set; }
    public long at { get; set; }
    public long due { get; set; }                       // when it's due (ms since 1970), 0 = no time
    public long snooze { get; set; }                    // snoozed until (ms), 0 = not snoozed
    public int fired { get; set; }                      // which reminders already rang for this due time (bit 4 = the alarm itself)
    public string repeat { get; set; } = "";            // "", "daily" or "weekdays"
    public long armed { get; set; }                     // when this due time was set: the heads-ups are spread over the time from then to due
}

/// <summary>Settings the phone's Setup changes but that the PC acts on.</summary>
public sealed class PcPrefs
{
    public bool lockAway { get; set; }               // lock the PC when the phone has been out of reach for two minutes
    public int nearRssi { get; set; }                // "bring it close": signal strength that means close (0 = not calibrated)
    public int nearHear { get; set; }                // ... the same, as a phone hears this PC's hello (0 = not calibrated)
    public string nearPc { get; set; } = "";         // this PC's hello number, for phones that listen for it
    public bool clipboard { get; set; } = true;      // text copied on one side is copied on the other
    public bool clipKeep { get; set; }               // keep the (text) history across restarts, encrypted
    public bool clipHistory { get; set; } = true;    // AbxHub keeps the last things copied on this PC (in memory only)
    public bool aiStop { get; set; } = true;         // stop Ollama after it has been idle
    public int aiIdleMin { get; set; } = 3;          // ... for this many minutes
    public string name { get; set; } = "";           // what this PC is called on the phone and in AbxHub; "" = its Windows name
    public Dictionary<string, string> nicks { get; set; } = new();   // the name the user gave a device, by the name it calls itself
    public bool callOnAlarm { get; set; }            // call the phone when a reminder rings and nobody has answered it
    public string adbIp { get; set; } = "";           // where the phone's Wi-Fi adb is (learned when it is plugged in)
    public string mainDevice { get; set; } = "";     // the device chosen as main in AbxHub; "" = a phone before a tablet
    public Dictionary<string, KnownDevice> known { get; set; } = new();   // devices that have introduced themselves, by name
}

public sealed class KnownDevice
{
    public bool tablet { get; set; }
    public string adbIp { get; set; } = "";           // its own Wi-Fi adb address
}

/// <summary>The notch's own settings (right-click the notch → Settings).</summary>
public sealed class NotchPrefs
{
    public bool music { get; set; } = true;
    public bool calendar { get; set; } = true;
    public bool mirror { get; set; } = true;
    public bool stats { get; set; } = true;
    public string color { get; set; } = "auto";       // auto = taken from the album art
    public string size { get; set; } = "m";           // s | m | l
    public bool hud { get; set; } = true;             // replace the Windows volume pop-up
    public bool notify { get; set; } = true;          // show Windows notifications in the notch
    public bool fullscreen { get; set; } = true;      // step aside for fullscreen games and video
    public bool todo { get; set; } = true;            // a to-do that's coming up shows on the closed notch
    public int todoLead { get; set; } = 15;           // ... this many minutes before it's due (5, 15 or 30)
    public List<string> calendars { get; set; } = new();
}

public static class Store
{
    static readonly object Gate = new();
    static readonly JsonSerializerOptions Json = new() { WriteIndented = true };
    public static StoreData D { get; private set; } = Load();

    static StoreData Load()
    {
        StoreData d;
        try { d = JsonSerializer.Deserialize<StoreData>(File.ReadAllText(Paths.Config)) ?? new(); }
        catch { d = new(); }
        d.usage ??= new(); d.tokens ??= new(); d.layout ??= new(); d.notch ??= new(); d.pc ??= new(); d.notch.calendars ??= new(); d.routines ??= new(); d.todos ??= new(); d.automations ??= new(); d.pc.nicks ??= new(); d.pc.known ??= new(); d.pc.mainDevice ??= "";
        // The pairing PIN stays the same across restarts; "New PIN" in the tray makes a fresh one.
        if (string.IsNullOrEmpty(d.pin)) { d.pin = NewPin(); Save(d); }
        return d;
    }

    public static string NewPin() => RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6");

    public static void Save() => Save(D);
    static void Save(StoreData d)
    {
        lock (Gate)
        {
            var tmp = Paths.Config + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(d, Json));
            File.Move(tmp, Paths.Config, true);
        }
    }

    /// <summary>Raised when the to-do list is changed from outside the notch (the assistant added one).</summary>
    public static event Action TodosChanged;
    public static void RaiseTodos() => TodosChanged?.Invoke();

    public static void Update(Action<StoreData> change) { lock (Gate) change(D); Save(); }
}
