# Draws the AbxDock mark (same as web/icon.svg) at several sizes and packs them into abxdock.ico.
# Run: powershell -ExecutionPolicy Bypass -File tools\make-icon.ps1
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\abxdock.ico'

# the mark in its 1024-unit square, the same shapes as web/icon.svg
function Plate([float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc(0, 0, $d, $d, 180, 90); $p.AddArc(1024 - $d, 0, $d, $d, 270, 90)
  $p.AddArc(1024 - $d, 1024 - $d, $d, $d, 0, 90); $p.AddArc(0, 1024 - $d, $d, $d, 90, 90)
  $p.CloseFigure(); , $p
}
$A = New-Object System.Drawing.Drawing2D.GraphicsPath
$A.AddPolygon([System.Drawing.PointF[]]@((New-Object System.Drawing.PointF 156, 780), (New-Object System.Drawing.PointF 424, 244), (New-Object System.Drawing.PointF 494, 244), (New-Object System.Drawing.PointF 494, 780)))
$D = New-Object System.Drawing.Drawing2D.GraphicsPath
$D.AddLine(530, 244, 600, 244)
$D.AddBezier(600, 244, 617.1, 244, 633.8, 245.6, 650, 248.7)
$D.AddLine(650, 248.7, 650, 366)
$D.AddBezier(650, 366, 650, 412.4, 687.6, 450, 734, 450)
$D.AddLine(734, 450, 860.8, 450)
$D.AddBezier(860.8, 450, 865.5, 469.9, 868, 490.7, 868, 512)
$D.AddBezier(868, 512, 868, 660, 748, 780, 600, 780)
$D.AddLine(600, 780, 530, 780)
$D.CloseFigure()
$chip = New-Object System.Drawing.Drawing2D.GraphicsPath
$chip.AddArc(688, 226, 108, 108, 180, 90); $chip.AddArc(766, 226, 108, 108, 270, 90)
$chip.AddArc(766, 304, 108, 108, 0, 90); $chip.AddArc(688, 304, 108, 108, 90, 90)
$chip.CloseFigure()
function Brush($hex) { New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($hex)) }

$pngs = foreach ($size in 16, 24, 32, 48, 64, 256) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.PixelOffsetMode = 'HighQuality'; $g.Clear([System.Drawing.Color]::Transparent)
  $g.ScaleTransform($size / 1024.0, $size / 1024.0)
  $g.FillPath((Brush '#0D0D0F'), (Plate 235))
  $g.FillPath((Brush '#F2EEE4'), $A)
  $g.FillPath((Brush '#FF4F1F'), $D)
  $g.FillPath((Brush '#F2EEE4'), $chip)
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
