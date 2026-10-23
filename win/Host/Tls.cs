using System;
using System.IO;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>
/// A self-signed certificate made once per PC. The Android app learns its fingerprint when it pairs
/// (the PIN proves it's your PC) and from then on talks only to this exact certificate — so the link is
/// encrypted and can't be impersonated, without needing any certificate authority.
/// </summary>
public static class Tls
{
    static readonly string File_ = Path.Combine(Paths.Data, "abxdock-tls.pfx");
    static X509Certificate2 cert;
    public static X509Certificate2 Certificate => cert ??= LoadOrCreate();
    public static string Fingerprint => Convert.ToHexString(SHA256.HashData(Certificate.RawData)).ToLowerInvariant();

    static X509Certificate2 LoadOrCreate()
    {
        try { if (File.Exists(File_)) return X509CertificateLoader.LoadPkcs12FromFile(File_, null, X509KeyStorageFlags.UserKeySet); }
        catch { }
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var req = new CertificateRequest($"CN=AbxDock {Environment.MachineName}", key, HashAlgorithmName.SHA256);
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
        req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new Oid("1.3.6.1.5.5.7.3.1") }, false));   // server auth
        var san = new SubjectAlternativeNameBuilder();
        san.AddDnsName(Environment.MachineName); san.AddDnsName("localhost");
        req.CertificateExtensions.Add(san.Build());
        using var made = req.CreateSelfSigned(DateTimeOffset.Now.AddDays(-1), DateTimeOffset.Now.AddYears(20));
        // Round-trip through PFX so Windows' TLS stack gets a persisted (not ephemeral) key.
        var pfx = made.Export(X509ContentType.Pfx);
        File.WriteAllBytes(File_, pfx);
        return X509CertificateLoader.LoadPkcs12(pfx, null, X509KeyStorageFlags.UserKeySet);
    }
}

/// <summary>Runs work on the WPF UI thread (clipboard needs an STA thread).</summary>
public static class Ui
{
    public static Task Run(Action a) => System.Windows.Application.Current.Dispatcher.InvokeAsync(a).Task;
    public static Task<T> Run<T>(Func<T> f) => System.Windows.Application.Current.Dispatcher.InvokeAsync(f).Task;
}
