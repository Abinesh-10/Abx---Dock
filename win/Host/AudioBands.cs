using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace AbxDock.Host;

/// <summary>
/// Listens to what the PC is playing (WASAPI loopback on the default speakers) and reports how strong the bass is, about
/// 60 times a second, with 24 loudness levels from low to high. Only these levels leave this class: the audio itself is
/// never stored or sent anywhere.
/// It runs only while something (the phone's lyric screen) is subscribed.
/// </summary>
public static class AudioBands
{
    public static event Action<float, float, byte[]> Frame;      // (bass 0..1, kick 0..1, 24 bands low to high, 0..99)
    /// <summary>True while what is playing is fast and led by its bass: the only time the Quake visual shakes.</summary>
    public static bool Heavy { get; private set; }
    static bool wasHeavy;
    static long saidAt;
    static Thread worker;
    static volatile bool run;
    static int users;
    static readonly object gate = new();

    public static void Subscribe()
    {
        lock (gate)
        {
            if (++users != 1) return;
            run = true;
            worker = new Thread(Loop) { IsBackground = true, Name = "abx-bass" };
            worker.Start();
        }
    }
    public static void Unsubscribe()
    {
        lock (gate) { if (users > 0 && --users == 0) run = false; }
    }

    static void Loop()
    {
        while (run)
        {
            try { Capture(); }
            catch { }
            if (run) Thread.Sleep(1500);                           // no audio device yet, or it changed: try again
        }
    }

    static void Capture()
    {
        var en = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
        Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out var dev));
        dev.GetId(out var devId);
        var iid = typeof(IAudioClient).GUID;
        Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out var o));
        var client = (IAudioClient)o;
        Marshal.ThrowExceptionForHR(client.GetMixFormat(out var fmt));
        int tag = Marshal.ReadInt16(fmt, 0), ch = Math.Max(1, (int)Marshal.ReadInt16(fmt, 2)), sr = Marshal.ReadInt32(fmt, 4), bits = Marshal.ReadInt16(fmt, 14);
        bool isFloat = tag == 3 || (tag == unchecked((short)0xFFFE) && Marshal.ReadInt32(fmt, 24) == 3);
        Marshal.ThrowExceptionForHR(client.Initialize(0, 0x00020000, 1_000_000, 0, fmt, IntPtr.Zero));       // shared, loopback, 100 ms
        var giid = typeof(IAudioCaptureClient).GUID;
        Marshal.ThrowExceptionForHR(client.GetService(ref giid, out var co));
        var cap = (IAudioCaptureClient)co;
        Marshal.ThrowExceptionForHR(client.Start());

        // four one-pole low-pass stages at 85 Hz (24 dB per octave): the kick and the sub bass only. Voices, guitars and
        // snares sit well above this and are cut away, so what is left is the beat.
        float a = 1f - (float)Math.Exp(-2 * Math.PI * 85 / sr);
        float y1 = 0, y2 = 0, y3 = 0, y4 = 0, env = 0.05f, slow = 0, prev = 0;
        double acc = 0; int n = 0, hop = Math.Max(1, sr / 60);
        long lastCheck = Environment.TickCount64;
        var spectrum = new Spectrum(sr);
        var groove = new Groove(sr);

        while (run)
        {
            Thread.Sleep(6);
            cap.GetNextPacketSize(out var frames);
            while (frames > 0)
            {
                if (cap.GetBuffer(out var data, out var got, out var flags, out _, out _) != 0) break;
                bool silent = (flags & 2) != 0;
                for (int i = 0; i < got; i++)
                {
                    float x = 0;
                    if (!silent)
                    {
                        for (int c = 0; c < ch; c++)
                        {
                            int idx = (i * ch + c);
                            x += isFloat ? BitConverter.Int32BitsToSingle(Marshal.ReadInt32(data, idx * 4))
                                : bits == 16 ? Marshal.ReadInt16(data, idx * 2) / 32768f : Marshal.ReadInt32(data, idx * 4) / 2147483648f;
                        }
                        x /= ch;
                    }
                    spectrum.Add(x);
                    groove.Add(x);
                    y1 += a * (x - y1); y2 += a * (y1 - y2); y3 += a * (y2 - y3); y4 += a * (y3 - y4);
                    acc += y4 * y4;
                    if (++n >= hop)
                    {
                        float raw = (float)Math.Sqrt(acc / n);
                        acc = 0; n = 0;
                        env = Math.Max(raw, env * 0.9965f);                          // slow automatic gain: quiet songs still move
                        env = Math.Max(env, 0.015f);
                        float b = raw < 0.0012f ? 0 : Math.Min(1, raw / env);
                        b *= b;                                                         // only the strong low hits count, held sub-hum is pushed down
                        slow += (b - slow) * 0.05f;
                        float kick = Math.Clamp((b - Math.Max(prev, slow)) * 3.0f, 0, 1);   // sudden rise = a hit
                        prev = b;
                        Judge(groove);
                        Frame?.Invoke(b, kick, spectrum.Read());
                    }
                }
                cap.ReleaseBuffer(got);
                cap.GetNextPacketSize(out frames);
            }
            if (Environment.TickCount64 - lastCheck > 2000)             // the default speakers changed: start over on the new ones
            {
                lastCheck = Environment.TickCount64;
                if (en.GetDefaultAudioEndpoint(0, 1, out var now) == 0) { now.GetId(out var id); if (id != devId) break; }
            }
        }
        try { client.Stop(); } catch { }
        Marshal.FreeCoTaskMem(fmt);
        Heavy = false;
        Frame?.Invoke(0, 0, new byte[Spectrum.Bands]);
    }

    // noted in the log now and then, so the thresholds can be tuned against songs that were really played
    static void Judge(Groove g)
    {
        Heavy = g.Heavy;
        var t = Environment.TickCount64;
        if (g.Share == 0 || (Heavy == wasHeavy && t - saidAt < 20_000)) return;
        wasHeavy = Heavy; saidAt = t;
        Server.Diag(string.Create(System.Globalization.CultureInfo.InvariantCulture,
            $"quake: {(Heavy ? "shaking" : "calm")}, bass share {g.Share:0.00}, kicks {g.Rate:0.0}/s, \"{Media.Current.title}\""));
    }

    /// <summary>The last 2048 samples as 24 loudness levels, spaced the way we hear pitch.</summary>
    sealed class Spectrum
    {
        public const int Bands = 24, N = 2048;
        readonly float[] ring = new float[N], re = new float[N], im = new float[N], window = new float[N];
        readonly int[] edge = new int[Bands + 1];
        int at;
        float loudest = -30;                                          // follows the song, so quiet ones still move

        public Spectrum(int sampleRate)
        {
            for (int i = 0; i < N; i++) window[i] = 0.5f - 0.5f * (float)Math.Cos(2 * Math.PI * i / (N - 1));
            for (int b = 0; b <= Bands; b++)
                edge[b] = Math.Clamp((int)(45 * Math.Pow(11000.0 / 45, (double)b / Bands) * N / sampleRate), 1, N / 2 - 1);
        }

        public void Add(float x) { ring[at] = x; at = (at + 1) % N; }

        public byte[] Read()
        {
            for (int i = 0; i < N; i++) { re[i] = ring[(at + i) % N] * window[i]; im[i] = 0; }
            Fft(re, im);
            var db = new float[Bands];
            float top = -120;
            for (int b = 0; b < Bands; b++)
            {
                float power = 0;
                for (int i = edge[b]; i <= Math.Max(edge[b], edge[b + 1] - 1); i++) power = Math.Max(power, re[i] * re[i] + im[i] * im[i]);
                // music has far less energy up high: lift it a little per step so the whole row can dance
                db[b] = 10 * (float)Math.Log10(power / (N * N / 16f) + 1e-12f) + b * 0.9f;
                top = Math.Max(top, db[b]);
            }
            loudest = Math.Max(Math.Max(top, loudest - 0.08f), -42);
            var levels = new byte[Bands];
            for (int b = 0; b < Bands; b++) levels[b] = (byte)(99 * Math.Clamp((db[b] - (loudest - 34)) / 34, 0, 1));
            return levels;
        }

        static void Fft(float[] re, float[] im)
        {
            for (int i = 1, j = 0; i < N; i++)
            {
                int bit = N >> 1;
                for (; (j & bit) != 0; bit >>= 1) j ^= bit;
                j ^= bit;
                if (i < j) { (re[i], re[j]) = (re[j], re[i]); (im[i], im[j]) = (im[j], im[i]); }
            }
            for (int len = 2; len <= N; len <<= 1)
            {
                double step = -2 * Math.PI / len;
                float wr = (float)Math.Cos(step), wi = (float)Math.Sin(step);
                for (int i = 0; i < N; i += len)
                {
                    float cr = 1, ci = 0;
                    for (int k = 0; k < len / 2; k++)
                    {
                        int u = i + k, v = u + len / 2;
                        float tr = re[v] * cr - im[v] * ci, ti = re[v] * ci + im[v] * cr;
                        re[v] = re[u] - tr; im[v] = im[u] - ti;
                        re[u] += tr; im[u] += ti;
                        (cr, ci) = (cr * wr - ci * wi, cr * wi + ci * wr);
                    }
                }
            }
        }
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object o);
        [PreserveSig] int OpenPropertyStore(int access, out IntPtr props);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int mode, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }
    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }
}
