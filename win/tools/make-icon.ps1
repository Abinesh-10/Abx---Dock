# Draws the AbxDock mark (same as web/icon.svg) at several sizes and packs them into abxdock.ico.
# Run: powershell -ExecutionPolicy Bypass -File tools\make-icon.ps1
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\abxdock.ico'

function RoundRect([System.Drawing.Graphics]$g, $brush, $pen, [float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  if ($brush) { $g.FillPath($brush, $p) }
  if ($pen) { $g.DrawPath($pen, $p) }
  $p.Dispose()
}

$pngs = foreach ($size in 16, 24, 32, 48, 64, 256) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.Clear([System.Drawing.Color]::Transparent)
  $k = $size / 96.0
  $ink = [System.Drawing.ColorTranslator]::FromHtml('#ecebe6')
  RoundRect $g (New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#0d0d0c'))) $null 0 0 ($size - 0.5) ($size - 0.5) (22 * $k)
  RoundRect $g $null (New-Object System.Drawing.Pen $ink, ([Math]::Max(1.2, 4 * $k))) (18 * $k) (18 * $k) (60 * $k) (60 * $k) (15 * $k)
  $i = 0
  foreach ($x in 28, 42.5, 57) {
    $c = if ($i -eq 1) { [System.Drawing.ColorTranslator]::FromHtml('#ff5b1f') } else { $ink }
    RoundRect $g (New-Object System.Drawing.SolidBrush $c) $null ($x * $k) (50 * $k) (11 * $k) (11 * $k) (2.6 * $k)
    $i++
  }
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  , @($size, $ms.ToArray())
}

# ICO container: header, one directory entry per size, then the PNG payloads.
$fs = [System.IO.File]::Create($out)
$w = New-Object System.IO.BinaryWriter $fs
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$pngs.Count)
$offset = 6 + 16 * $pngs.Count
foreach ($p in $pngs) {
  $s = if ($p[0] -ge 256) { 0 } else { $p[0] }
  $w.Write([byte]$s); $w.Write([byte]$s); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$p[1].Length); $w.Write([uint32]$offset)
  $offset += $p[1].Length
}
foreach ($p in $pngs) { $w.Write($p[1]) }
$w.Close()
"wrote $out"
