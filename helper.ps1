# AbxDock native helper: one long-lived process that executes input/capture/icon commands.
# Protocol (stdin, one per line):  CMD|id|arg|arg...   id "-" means fire-and-forget.
# Replies (stdout): OK|id[|data]  or  ERR|id|message
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class N {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
  [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int count, out BITMAP bm);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItemImageFactory f);

  [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAP { public int type, width, height, widthBytes; public ushort planes, bitsPixel; public IntPtr bits; }
  [StructLayout(LayoutKind.Sequential)] struct BIH { public int size, width, height; public ushort planes, bitCount; public int compression, sizeImage, xppm, yppm, clrUsed, clrImportant; }
  [StructLayout(LayoutKind.Sequential)] struct DIBSECTION { public BITMAP bm; public BIH bmih; public uint bf0, bf1, bf2; public IntPtr section; public uint offset; }
  [DllImport("gdi32.dll", EntryPoint = "GetObject")] static extern int GetObjectDib(IntPtr h, int count, out DIBSECTION ds);
  [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MI { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUT {
    [FieldOffset(0)] public uint type;
    [FieldOffset(8)] public KI ki;
    [FieldOffset(8)] public MI mi;
  }

  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr hbm); }

  public static void Key(byte vk, int state) {          // 0 down, 1 up, 2 tap
    if (state != 1) keybd_event(vk, 0, 0, UIntPtr.Zero);
    if (state != 0) keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
  public static void Combo(byte[] keys) {
    foreach (var k in keys) keybd_event(k, 0, 0, UIntPtr.Zero);
    for (int i = keys.Length - 1; i >= 0; i--) keybd_event(keys[i], 0, 2, UIntPtr.Zero);
  }
  public static void Move(int dx, int dy) { mouse_event(0x0001, dx, dy, 0, UIntPtr.Zero); }
  public static void Button(char b, char s) {            // b: l|r|m   s: d|u|c
    uint down = b == 'l' ? 0x0002u : b == 'r' ? 0x0008u : 0x0020u;
    uint up = down << 1;
    if (s != 'u') mouse_event(down, 0, 0, 0, UIntPtr.Zero);
    if (s != 'd') mouse_event(up, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Wheel(int delta) { mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero); }
  public static void Zoom(int delta) {
    keybd_event(0x11, 0, 0, UIntPtr.Zero);
    mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero);
    keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
  public static void Text(string s) {
    var arr = new INPUT[s.Length * 2];
    for (int i = 0; i < s.Length; i++) {
      arr[i * 2].type = 1;     arr[i * 2].ki.scan = s[i];     arr[i * 2].ki.flags = 0x0004;
      arr[i * 2 + 1].type = 1; arr[i * 2 + 1].ki.scan = s[i]; arr[i * 2 + 1].ki.flags = 0x0004 | 0x0002;
    }
    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
  }

  // High-resolution app icon (alpha preserved, no shortcut overlay when given the target file).
  public static bool Icon(string path, string outPath, int size) {
    Guid g = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
    IShellItemImageFactory f;
    if (SHCreateItemFromParsingName(path, IntPtr.Zero, ref g, out f) != 0) return false;
    SIZE s; s.cx = size; s.cy = size;
    IntPtr h;
    if (f.GetImage(s, 0x1 | 0x4, out h) != 0) return false;   // BIGGERSIZEOK | ICONONLY
    try {
      // Shell hands back DIB sections that are sometimes bottom-up (positive height); those must be flipped.
      DIBSECTION ds;
      bool isDib = GetObjectDib(h, Marshal.SizeOf(typeof(DIBSECTION)), out ds) == Marshal.SizeOf(typeof(DIBSECTION));
      BITMAP bm = ds.bm;
      if (!isDib) GetObject(h, Marshal.SizeOf(typeof(BITMAP)), out bm);
      bool bottomUp = isDib && ds.bmih.height > 0;
      using (var src = new Bitmap(bm.width, bm.height, bm.widthBytes, PixelFormat.Format32bppPArgb, bm.bits))
      using (var dst = new Bitmap(bm.width, bm.height, PixelFormat.Format32bppArgb)) {
        using (var gr = Graphics.FromImage(dst)) {
          gr.Clear(Color.Transparent);
          gr.DrawImage(src, 0, 0, bm.width, bm.height);
        }
        if (bottomUp) dst.RotateFlip(RotateFlipType.RotateNoneFlipY);
        dst.Save(outPath, ImageFormat.Png);
      }
      return true;
    } finally { DeleteObject(h); }
  }
}
'@
[void][N]::SetProcessDPIAware()
$shell = New-Object -ComObject WScript.Shell

function Resolve-IconSource([string]$p) {
  if ($p -match '\.lnk$') {
    try {
      $s = $shell.CreateShortcut($p)
      $il = ($s.IconLocation -split ',')[0].Trim()
      if ($il -and $il -match '\.ico$' -and (Test-Path -LiteralPath $il -PathType Leaf)) { return $il }
      $t = $s.TargetPath
      if ($t -and (Test-Path -LiteralPath $t -PathType Leaf)) { return $t }
    } catch {}
  }
  return $p
}

# ---- now playing (Windows media session: Spotify, browsers, media playersâ€¦) ----
$script:media = $null
$script:artKey = $null
function Initialize-Media {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  # Called through reflection so the CLR does the interface cast PowerShell can't.
  $script:asStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream]))
  $script:media = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
}
function Await($op, [Type]$t) { $task = $script:asTask.MakeGenericMethod($t).Invoke($null, @($op)); [void]$task.Wait(3000); $task.Result }
function Get-NowPlaying([string]$artPath) {
  if (-not $script:media) { Initialize-Media }
  $s = $script:media.GetCurrentSession()
  if (-not $s) { return @{ active = $false } }
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $pb = $s.GetPlaybackInfo(); $tl = $s.GetTimelineProperties()
  $key = "$($p.Title)|$($p.Artist)|$($p.AlbumTitle)|$($s.SourceAppUserModelId)"
  if ($p.Thumbnail -and $key -ne $script:artKey) {
    try {
      $st = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
      $ns = $script:asStream.Invoke($null, @($st))
      $fs = [IO.File]::Create($artPath); $ns.CopyTo($fs); $fs.Close(); $ns.Dispose()
      $script:artKey = $key
    } catch {}
  }
  return @{
    active = $true; app = [string]$s.SourceAppUserModelId; status = [string]$pb.PlaybackStatus
    title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle
    pos = $tl.Position.TotalSeconds; dur = $tl.EndTime.TotalSeconds; upd = $tl.LastUpdatedTime.ToUnixTimeMilliseconds()
    art = [bool]($p.Thumbnail -and $script:artKey -eq $key); key = $key
  }
}

$stdin = [Console]::In
while ($null -ne ($line = $stdin.ReadLine())) {
  $a = $line.Split('|')
  $cmd = $a[0]; $id = $a[1]; $out = ''
  try {
    switch ($cmd) {
      'APPS'  {
        $j = Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress
        $out = '|' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j))
      }
      'NOW'   {
        $j = Get-NowPlaying $a[2] | ConvertTo-Json -Compress
        $out = '|' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j))
      }
      'BRIGHT' {
        # Built-in display brightness: "+10" / "-10" steps, "=60" sets, empty just reads. Replies with the new level.
        $cur = (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1).CurrentBrightness
        $v = $a[2]
        if ($v) {
          $n = if ($v.StartsWith('=')) { [int]$v.Substring(1) } else { $cur + [int]$v }
          $n = [Math]::Max(0, [Math]::Min(100, $n))
          Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1 |
            Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$n } | Out-Null
          $cur = $n
        }
        $out = '|' + $cur
      }
      'VK'    { [N]::Key([byte][int]$a[2], [int]$a[3]) }
      'COMBO' { [N]::Combo([byte[]]($a[2].Split(',') | ForEach-Object { [byte][int]$_ })) }
      'MV'    { [N]::Move([int]$a[2], [int]$a[3]) }
      'BTN'   { [N]::Button($a[2][0], $a[3][0]) }
      'WHEEL' { [N]::Wheel([int]$a[2]) }
      'ZOOM'  { [N]::Zoom([int]$a[2]) }
      'TEXT'  { [N]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($a[2]))) }
      'ICON'  {
        if (Test-Path -LiteralPath $a[3]) { Remove-Item -LiteralPath $a[3] -Force }
        $src = Resolve-IconSource $a[2]
        $ok = [N]::Icon($src, $a[3], [int]$a[4])
        if (-not $ok -and $src -ne $a[2]) { $ok = [N]::Icon($a[2], $a[3], [int]$a[4]) }
        if (-not $ok) { throw 'no icon' }
      }
      'SHOT'  {
        $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
        $bmp.Save($a[2], [System.Drawing.Imaging.ImageFormat]::Png)
        $g.Dispose(); $bmp.Dispose()
      }
      'CLIP'  {
        $img = [System.Drawing.Image]::FromFile($a[2])
        $ms = New-Object System.IO.MemoryStream
        $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $d = New-Object System.Windows.Forms.DataObject
        $d.SetData('PNG', $ms)
        $d.SetImage($img)
        [System.Windows.Forms.Clipboard]::SetDataObject($d, $true)
        $img.Dispose()
      }
      default { throw "unknown command $cmd" }
    }
    if ($id -ne '-') { [Console]::Out.WriteLine("OK|$id$out"); [Console]::Out.Flush() }
  } catch {
    if ($id -ne '-') { [Console]::Out.WriteLine("ERR|$id|" + ($_.Exception.Message -replace '[\r\n|]', ' ')); [Console]::Out.Flush() }
  }
}
