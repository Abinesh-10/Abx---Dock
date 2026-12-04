using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Threading;
using Windows.Storage.Streams;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

namespace AbxDock.Notch;

public sealed record ToastInfo(uint id, string app, string title, string body, string icon, long at, string aumid = "");

/// <summary>
/// Windows notifications, read through the system's notification listener (the user can revoke it under
/// Settings → Privacy → Notifications). Windows only delivers change events to packaged apps, so this looks
/// for new ones every 1.5 s — a single cheap call.
/// </summary>
public sealed class Toasts : IDisposable
{
    readonly UserNotificationListener l;
    readonly DispatcherTimer timer;
    readonly HashSet<uint> seen = new();
    readonly Dictionary<string, string> icons = new();
    bool primed, busy;
    public event Action<ToastInfo> Arrived;
    public event Action<uint> Gone;
    public bool Allowed { get; private set; }

    public Toasts()
    {
        try { l = UserNotificationListener.Current; } catch { l = null; }
        timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1500) };
        timer.Tick += async (_, _) => await Poll();
    }

    public async void Start()
    {
        if (l == null) return;
        try { Allowed = await l.RequestAccessAsync() == UserNotificationListenerAccessStatus.Allowed; } catch { Allowed = false; }
        if (!Allowed) return;
        await Poll();
        timer.Start();
    }

    public void Stop() => timer.Stop();

    async Task Poll()
    {
        if (busy || l == null) return;
        busy = true;
        try
        {
            var list = await l.GetNotificationsAsync(NotificationKinds.Toast);
            var ids = new HashSet<uint>(list.Select(n => n.Id));
            foreach (var gone in seen.Where(id => !ids.Contains(id)).ToList()) { seen.Remove(gone); if (primed) Gone?.Invoke(gone); }
            foreach (var n in list.OrderBy(n => n.CreationTime))
            {
                if (!seen.Add(n.Id) || !primed) continue;               // what was already there at start-up isn't news
                var info = await Read(n);
                if (info != null) Arrived?.Invoke(info);
            }
            primed = true;
        }
        catch { }
        finally { busy = false; }
    }

    async Task<ToastInfo> Read(UserNotification n)
    {
        var app = n.AppInfo?.DisplayInfo?.DisplayName ?? "";
        if (app.Equals("AbxDock", StringComparison.OrdinalIgnoreCase)) return null;
        var b = n.Notification?.Visual?.GetBinding(KnownNotificationBindings.ToastGeneric);
        var texts = b?.GetTextElements().Select(t => t.Text?.Trim()).Where(t => !string.IsNullOrEmpty(t)).ToList() ?? new();
        if (texts.Count == 0) return null;
        string aumid = ""; try { aumid = n.AppInfo?.AppUserModelId ?? ""; } catch { }
        return new ToastInfo(n.Id, app, texts[0], string.Join(" · ", texts.Skip(1)), await Icon(n), n.CreationTime.ToUnixTimeMilliseconds(), aumid);
    }

    async Task<string> Icon(UserNotification n)
    {
        var key = n.AppInfo?.AppUserModelId ?? n.AppInfo?.DisplayInfo?.DisplayName ?? "";
        if (icons.TryGetValue(key, out var hit)) return hit;
        string url = "";
        try
        {
            var r = n.AppInfo.DisplayInfo.GetLogo(new Windows.Foundation.Size(256, 256));
            using var s = await r.OpenReadAsync();
            var buf = new byte[s.Size];
            using var dr = new DataReader(s.GetInputStreamAt(0));
            await dr.LoadAsync((uint)s.Size);
            dr.ReadBytes(buf);
            url = "data:image/png;base64," + Convert.ToBase64String(buf);
        }
        catch { }
        icons[key] = url;
        return url;
    }

    /// <summary>Removes it from Windows' notification centre too.</summary>
    public void Dismiss(uint id) { try { l?.RemoveNotification(id); } catch { } }

    public void Dispose() => timer.Stop();
}
