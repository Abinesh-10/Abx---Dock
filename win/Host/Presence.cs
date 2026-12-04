using System;
using System.Net;
using System.Net.NetworkInformation;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// "Lock when I leave". The main device (see <see cref="DeviceBook"/>) counts as here while it is connected, polling, or
/// answers a ping; a tablet left on the desk doesn't keep the PC open. Once it has been
/// seen and then is gone for 90 s, the notch says the PC will lock in 30 s; if it is still gone, the PC locks. It
/// returning in time cancels it. Never while a game is running. Off unless switched on in the phone's Setup.
/// </summary>
public static class Presence
{
    public static IPAddress LastIp;                       // where the phone was last heard from (not the USB loopback)
    static DateTime? gone;
    static bool warned, seen;

    public static void Heard(IPAddress ip)
    {
        if (ip == null) return;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (!IPAddress.IsLoopback(ip)) LastIp = ip;
    }

    public static void Start() => Task.Run(async () =>
    {
        while (true)
        {
            await Task.Delay(5000);
            try { await Check(); } catch { }
        }
    });

    static async Task Check()
    {
        if (!Store.D.pc.lockAway) { gone = null; warned = false; return; }
        var main = DeviceBook.Main;
        bool here = main != null ? main.Online || await Answers(main.ip) : Server.PhoneCount > 0 || PhoneHub.Polling || await Answers(LastIp);
        if (here)
        {
            seen = true;
            if (warned) Activity.Raise("lock-off", "Phone is back · staying unlocked");
            gone = null; warned = false;
            return;
        }
        if (!seen) return;                                // never seen since the PC app started: nothing to leave
        gone ??= DateTime.UtcNow;
        var away = DateTime.UtcNow - gone.Value;
        if (away > TimeSpan.FromSeconds(90) && !warned) { warned = true; Activity.Raise("lock", "Phone out of reach · locking in 30 s"); }
        if (away > TimeSpan.FromSeconds(120))
        {
            gone = null; warned = false; seen = false;     // once per absence
            if (Game.Name == "") Native.Lock();
        }
    }

    static async Task<bool> Answers(IPAddress ip)
    {
        if (ip == null) return false;
        try { using var p = new Ping(); return (await p.SendPingAsync(ip, 1500)).Status == IPStatus.Success; }
        catch { return false; }
    }
}
