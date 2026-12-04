using System;

namespace AbxDock.Host;

/// <summary>
/// Is this music "heavy": led by its low end AND driven by quick, hard kicks? The Quake visual shakes the screen only
/// while it is, so a melody with a soft bass line leaves the screen still. Fed the sound sample by sample; judged over
/// the last few seconds, with some slack either way so it doesn't flicker between verses.
/// </summary>
public sealed class Groove
{
    public const float ShareFrom = 0.46f, ShareTo = 0.60f;        // how much of the sound is low bass (0..1)
    public const float RateFrom = 1.35f, RateTo = 1.85f;          // hard kicks per second (110 a minute is 1.8)

    readonly int sampleRate, hop;
    readonly float a;                                              // two low-pass stages at 150 Hz: kick, sub, 808
    float z1, z2;
    double low, full;                                              // energy in the current 1/60 s
    int n;
    float longLow, longFull, slow, fast, score, quiet;
    double clock, lastKick = -1;
    readonly System.Collections.Generic.Queue<double> kicks = new();

    public bool Heavy { get; private set; }
    public float Share { get; private set; }
    public float Rate { get; private set; }

    public Groove(int sampleRate)
    {
        this.sampleRate = sampleRate;
        hop = Math.Max(1, sampleRate / 60);
        a = 1f - (float)Math.Exp(-2 * Math.PI * 150 / sampleRate);
    }

    public void Add(float x)
    {
        z1 += a * (x - z1); z2 += a * (z1 - z2);
        low += z2 * z2; full += x * x;
        if (++n >= hop) Step();
    }

    void Step()
    {
        float lowRms = (float)Math.Sqrt(low / n), fullRms = (float)Math.Sqrt(full / n), dt = (float)n / sampleRate;
        low = full = 0; n = 0;
        clock += dt;

        quiet = fullRms < 0.003f ? quiet + dt : 0;
        if (quiet > 1.5f)                                          // between songs: forget the last one
        {
            longLow = longFull = slow = fast = score = 0; kicks.Clear(); Heavy = false; Share = Rate = 0;
            return;
        }
        if (quiet > 0) return;

        float w = 1 - (float)Math.Exp(-dt / 3f);                   // the last few seconds
        longLow += (lowRms * lowRms - longLow) * w;
        longFull += (fullRms * fullRms - longFull) * w;
        Share = longFull > 1e-7f ? (float)Math.Sqrt(longLow / longFull) : 0;

        // a kick: the low end leaps well above where it has been, and is a real part of the sound when it does
        float before = fast;
        fast = Math.Max(lowRms, fast * (float)Math.Exp(-dt / 0.07f));
        bool hit = fast > before && fast > slow * 1.55f && fast > 0.55f * (float)Math.Sqrt(longFull) && clock - lastKick > 0.22;
        slow += (lowRms - slow) * (1 - (float)Math.Exp(-dt / 0.35f));
        if (hit) { lastKick = clock; kicks.Enqueue(clock); }
        while (kicks.Count > 0 && clock - kicks.Peek() > 5) kicks.Dequeue();
        Rate = kicks.Count / (float)Math.Clamp(clock, 2.5, 5);

        float now = Math.Min(Math.Clamp((Share - ShareFrom) / (ShareTo - ShareFrom), 0, 1), Math.Clamp((Rate - RateFrom) / (RateTo - RateFrom), 0, 1));
        score += (now - score) * (1 - (float)Math.Exp(-dt / (now > score ? 0.9f : 2.5f)));
        if (!Heavy && score > 0.5f) Heavy = true;
        else if (Heavy && score < 0.2f) Heavy = false;
    }
}
