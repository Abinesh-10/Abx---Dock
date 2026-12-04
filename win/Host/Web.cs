using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// The HTTP client for outside services (lyrics, covers). A server often has several addresses and some may not answer
/// from this network (a broken IPv6 route is the usual one). .NET waits on the first until the whole request times out;
/// browsers move on quickly. So does this: IPv4 first, a short wait on each address.
/// </summary>
public static class Web
{
    public static HttpClient Client(int seconds) => new(new SocketsHttpHandler
    {
        ConnectCallback = Connect,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        AutomaticDecompression = DecompressionMethods.All,
    }) { Timeout = TimeSpan.FromSeconds(seconds) };

    static async ValueTask<Stream> Connect(SocketsHttpConnectionContext ctx, CancellationToken stop)
    {
        var all = await Dns.GetHostAddressesAsync(ctx.DnsEndPoint.Host, stop);
        // two of each kind at most, IPv4 ahead: a network with only IPv6 still gets through
        var order = all.Where(a => a.AddressFamily == AddressFamily.InterNetwork).Take(2)
            .Concat(all.Where(a => a.AddressFamily == AddressFamily.InterNetworkV6).Take(2));
        Exception last = null;
        foreach (var address in order)
        {
            var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
            using var wait = CancellationTokenSource.CreateLinkedTokenSource(stop);
            wait.CancelAfter(TimeSpan.FromSeconds(2));
            try { await socket.ConnectAsync(address, ctx.DnsEndPoint.Port, wait.Token); return new NetworkStream(socket, true); }
            catch (Exception ex) { socket.Dispose(); last = ex; stop.ThrowIfCancellationRequested(); }
        }
        throw new HttpRequestException($"Cannot reach {ctx.DnsEndPoint.Host}", last);
    }
}
