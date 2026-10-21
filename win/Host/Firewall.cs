using System;
using System.ComponentModel;
using System.Diagnostics;

namespace AbxDock.Host;

/// <summary>
/// Lets the phone reach AbxDock on every kind of network (home, office, hotspot) and over Tailscale, without opening it to
/// the internet: inbound rules for the app's own ports only, limited to the local subnet and Tailscale's address range.
/// Windows' own "allow this app" prompt only covers the network type it was answered on (often just Public).
/// Adding the rules needs administrator rights, so Windows asks the person first; nothing is changed without that yes.
/// </summary>
public static class Firewall
{
    const string Name = "AbxDock phone link";

    static (int code, string text) Netsh(string args)
    {
        try
        {
            var p = Process.Start(new ProcessStartInfo("netsh", args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true });
            var text = p.StandardOutput.ReadToEnd();
            p.WaitForExit(5000);
            return (p.ExitCode, text);
        }
        catch { return (-1, ""); }
    }

    /// <summary>True when the rules are in place (reading them needs no special rights).</summary>
    public static bool Ready()
    {
        var (code, text) = Netsh($"advfirewall firewall show rule name=\"{Name}\" verbose");
        return code == 0 && text.Contains("7878") && text.Contains("7443") && text.Contains("100.64.");
    }

    /// <summary>Asks Windows (with its administrator prompt) to add the rules. False if the person said no or it failed.</summary>
    public static bool Allow()
    {
        var rules =
            $"netsh advfirewall firewall delete rule name=\"{Name}\" & " +
            $"netsh advfirewall firewall add rule name=\"{Name}\" dir=in action=allow protocol=TCP localport=7878,7443 remoteip=LocalSubnet,100.64.0.0/10 profile=any & " +
            $"netsh advfirewall firewall add rule name=\"{Name}\" dir=in action=allow protocol=UDP localport=7877 remoteip=LocalSubnet profile=any";
        try
        {
            using var p = Process.Start(new ProcessStartInfo("cmd.exe", "/c " + rules) { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden });
            p?.WaitForExit(15000);
        }
        catch (Win32Exception) { return false; }          // the person chose No
        catch { return false; }
        return Ready();
    }
}
