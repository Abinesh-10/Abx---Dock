using System;
using System.IO;
using System.Threading.Tasks;

namespace AbxDock.Host;

/// <summary>A lyric card (a PNG made on the phone or in the notch): kept in Pictures\AbxDock and put on the clipboard.</summary>
public static class Card
{
    public static async Task<string> Save(byte[] png)
    {
        try
        {
            if (png.Length < 100 || png.Length > 12_000_000) return null;
            var file = Path.Combine(Paths.Pictures, $"lyric-{DateTimeOffset.Now.ToUnixTimeMilliseconds()}.png");
            await File.WriteAllBytesAsync(file, png);
            await Ui.Run(() => Native.ClipboardImage(file));
            Activity.Raise("card", "Lyric card saved · copied");
            return file;
        }
        catch { return null; }
    }
}
