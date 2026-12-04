using System.Net.WebSockets;
using System.Text.Json;

namespace AbxDock.Host;

public static partial class Server
{
    /// <summary>
    /// The phone's player screen: transport and seeking go to wherever the song is playing (this PC or the phone).
    /// </summary>
    static void MediaCommand(JsonElement m, WebSocket from)
    {
        var v = m.TryGetProperty("v", out var p) && p.ValueKind == JsonValueKind.Number ? p.GetDouble() : double.NaN;
        switch (S(m, "cmd"))
        {
            case "toggle": _ = Media.Toggle(); break;
            case "next": _ = Media.Next(); break;
            case "prev": _ = Media.Prev(); break;
            case "seek": if (double.IsFinite(v)) _ = Media.Seek(v); break;
        }
    }
}
