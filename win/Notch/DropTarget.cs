using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using ComTypes = System.Runtime.InteropServices.ComTypes;

namespace AbxDock.Notch;

[ComImport, Guid("00000122-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IOleDropTarget
{
    [PreserveSig] int DragEnter([In, MarshalAs(UnmanagedType.Interface)] ComTypes.IDataObject data, int keyState, POINTL pt, ref int effect);
    [PreserveSig] int DragOver(int keyState, POINTL pt, ref int effect);
    [PreserveSig] int DragLeave();
    [PreserveSig] int Drop([In, MarshalAs(UnmanagedType.Interface)] ComTypes.IDataObject data, int keyState, POINTL pt, ref int effect);
}
[StructLayout(LayoutKind.Sequential)] public struct POINTL { public int x, y; }

/// <summary>Files dragged from Explorer onto the notch. The page shows the drop zones; the files land in the Tray.</summary>
[ComVisible(true)]
public sealed class DropTarget : IOleDropTarget
{
    readonly NotchHost host;
    List<string> files = new();
    public DropTarget(NotchHost h) { host = h; }

    public int DragEnter(ComTypes.IDataObject data, int keyState, POINTL pt, ref int effect)
    {
        files = Read(data);
        effect = files.Count > 0 ? 1 : 0;                  // DROPEFFECT_COPY
        var (x, y) = host.ToPage(pt.x, pt.y);
        host.Post(new { t = "drag", state = "enter", x, y, count = files.Count });
        return 0;
    }
    public int DragOver(int keyState, POINTL pt, ref int effect)
    {
        effect = files.Count > 0 ? 1 : 0;
        var (x, y) = host.ToPage(pt.x, pt.y);
        host.Post(new { t = "drag", state = "over", x, y });
        return 0;
    }
    public int DragLeave() { host.Post(new { t = "drag", state = "leave" }); return 0; }
    public int Drop(ComTypes.IDataObject data, int keyState, POINTL pt, ref int effect)
    {
        var list = Read(data);
        var (x, y) = host.ToPage(pt.x, pt.y);
        Dropped?.Invoke(list, x, y);
        effect = list.Count > 0 ? 1 : 0;
        return 0;
    }
    public event Action<List<string>, double, double> Dropped;

    static List<string> Read(ComTypes.IDataObject data)
    {
        var outp = new List<string>();
        var fmt = new ComTypes.FORMATETC { cfFormat = 15, dwAspect = ComTypes.DVASPECT.DVASPECT_CONTENT, lindex = -1, tymed = ComTypes.TYMED.TYMED_HGLOBAL };   // CF_HDROP
        try
        {
            if (data.QueryGetData(ref fmt) != 0) return outp;
            data.GetData(ref fmt, out var med);
            try
            {
                uint n = DragQueryFile(med.unionmember, 0xFFFFFFFF, null, 0);
                for (uint i = 0; i < n; i++)
                {
                    var len = DragQueryFile(med.unionmember, i, null, 0) + 1;
                    var sb = new System.Text.StringBuilder((int)len);
                    DragQueryFile(med.unionmember, i, sb, len);
                    if (File.Exists(sb.ToString())) outp.Add(sb.ToString());
                }
            }
            finally { ReleaseStgMedium(ref med); }
        }
        catch { }
        return outp;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern uint DragQueryFile(IntPtr hDrop, uint i, System.Text.StringBuilder file, uint len);
    [DllImport("ole32.dll")] static extern void ReleaseStgMedium(ref ComTypes.STGMEDIUM m);
}
