// The brightness bar: a glass capsule on a screen edge that fills with the level and goes away by itself.
//
// The window, its geometry, colours and fade are those of the volume bar in Vetro's launcher (dock/src/Ui/VolumePill.cs,
// Core/VolumePlacement.cs, Native/Efl.cs): MIT License, Copyright (c) 2026 Vetro contributors. It is a notification window that never
// takes the focus and lets every event through.
//
//   brightness-bar.dll --edge left|right|top|bottom [--show N]    stay resident; levels (0-50, one per line) come in on the pipe
//   brightness-bar.dll --self-test | --layout EDGE                without a TV
using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal sealed class Layout
{
    public const int Max = 50, Pad = 4, Icon = 40;
    private const int Margin = 96, Thick = 88, Inset = 12;
    public bool Vertical;
    public int WinX, WinY, W, H;                       // the window; everything below is inside it
    public int TrackX, TrackY, TrackW, TrackH, IconX, IconY, NumX, NumY;   // NumX: centre when vertical, right end when horizontal

    public static Layout For(string edge, int sw, int sh)
    {
        var l = new Layout { Vertical = edge == "left" || edge == "right" };
        int bw = l.Vertical ? Thick : 640, bh = l.Vertical ? 480 : Thick;
        int bx = edge == "left" ? Margin : edge == "right" ? sw - Margin - bw : (sw - bw) / 2;
        int by = edge == "top" ? Margin : edge == "bottom" ? sh - Margin - bh : (sh - bh) / 2;
        l.WinX = bx - Pad; l.WinY = by - Pad; l.W = bw + 2 * Pad; l.H = bh + 2 * Pad;
        if (l.Vertical)
        {
            l.TrackX = Pad + Inset; l.TrackW = bw - 2 * Inset; l.TrackY = Pad + 56; l.TrackH = bh - 56 - 64 - Inset;
            l.IconX = Pad + (bw - Icon) / 2; l.IconY = Pad + bh - Inset - Icon - 6;
            l.NumX = Pad + bw / 2; l.NumY = Pad + 32;
        }
        else
        {
            l.IconX = Pad + 24; l.IconY = Pad + (bh - Icon) / 2;
            l.TrackX = Pad + 80; l.TrackW = bw - 80 - 100; l.TrackY = Pad + Inset; l.TrackH = bh - 2 * Inset;
            l.NumX = Pad + bw - 28; l.NumY = Pad + bh / 2;
        }
        return l;
    }

    public int Fill(int level)
    {
        int track = Vertical ? TrackH : TrackW;
        return level <= 0 ? 0 : Math.Max(1, (int)Math.Round(track * (double)Math.Min(level, Max) / Max));
    }

    public static bool IsEdge(string e) { return e == "left" || e == "right" || e == "top" || e == "bottom"; }
}

/// <summary>Lines from the pipe. The last valid level wins; anything else is dropped and nothing grows without end.</summary>
internal sealed class Levels
{
    private readonly StringBuilder _line = new StringBuilder();
    public int Feed(byte[] data, int count)
    {
        int last = -1;
        for (int i = 0; i < count; i++)
        {
            if (data[i] != '\n') { if (_line.Length < 16) _line.Append((char)data[i]); continue; }
            int n = Parse(_line.ToString());
            if (n >= 0) last = n;
            _line.Length = 0;
        }
        return last;
    }
    public static int Parse(string s)
    {
        int n;
        return int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out n) && n <= Layout.Max ? n : -1;
    }
}

internal static class Program
{
    private const string PidFile = "/tmp/vetro-brightness.pid", Pipe = "/tmp/vetro-brightness.ctl", LogFile = "/tmp/vetro-brightness.log";
    private const double Hold = 1.6, FadeIn = 0.12, FadeOut = 0.22;

    private static readonly Efl.TaskCb TickCb = Tick, HoldCb = HoldEnd;
    private static readonly Efl.FdCb PipeCb = OnPipe;      // static: the GC must not collect a callback in use
    private static readonly Levels Input = new Levels();
    private static readonly byte[] Buffer = new byte[256];
    private static Layout _l;
    private static IntPtr _win, _rim, _body, _track, _fill, _clip, _num, _icon, _animator, _hold;
    private static int _fd = -1, _length;
    private static bool _shown;
    private static double _shownAt, _until;
    private static string _res;

    private static int Main(string[] args)
    {
        if (Array.IndexOf(args, "--self-test") >= 0) return SelfTest();
        string edge = Arg(args, "--layout");
        if (edge != null)
        {
            var l = Layout.For(edge, 1920, 1080);
            Console.WriteLine(string.Join(" ", l.WinX, l.WinY, l.W, l.H, l.TrackX, l.TrackY, l.TrackW, l.TrackH, l.IconX, l.IconY, l.NumX, l.NumY, l.Fill(35)));
            return 0;
        }
        edge = Arg(args, "--edge");
        if (!Layout.IsEdge(edge)) { Console.Error.WriteLine("usage: brightness-bar --edge left|right|top|bottom [--show N]"); return 2; }
        try { File.WriteAllText(LogFile, ""); } catch (Exception) { }
        try { return Run(edge, Levels.Parse(Arg(args, "--show") ?? "")); }
        catch (Exception ex) { Log(ex.GetType().Name + ": " + ex.Message); return 1; }
    }

    private static int Run(string edge, int first)
    {
        _res = Unpack();
        SetupEnvironment();
        Efl.elm_init(0, IntPtr.Zero);
        _win = Efl.elm_win_add(IntPtr.Zero, "vetro-brightness", Efl.WinNotification);
        if (_win == IntPtr.Zero) { Log("the TV gave no window"); return 3; }
        int x, y, w, h;
        Efl.elm_win_screen_size_get(_win, out x, out y, out w, out h);
        if (w < 640 || h < 480) { w = 1920; h = 1080; }
        _l = Layout.For(edge, w, h);
        Build();
        // The pipe exists only once somebody reads it: the Shard takes it as the sign that the bar is up.
        Libc.unlink(Pipe);
        if (Libc.mkfifo(Pipe, 384u) != 0) { Log("mkfifo failed: " + Marshal.GetLastWin32Error()); return 4; }
        _fd = Libc.open(Pipe, Libc.O_RDWR | Libc.O_NONBLOCK);
        if (_fd < 0) { Log("open pipe failed: " + Marshal.GetLastWin32Error()); return 4; }
        Efl.ecore_main_fd_handler_add(_fd, 1, PipeCb, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        File.WriteAllText(PidFile, Libc.getpid().ToString(CultureInfo.InvariantCulture));
        Log("ready " + w + "x" + h + " " + edge);
        if (first >= 0) Show(first);
        Efl.elm_run();
        return 0;
    }

    private static void Build()
    {
        Efl.elm_win_title_set(_win, "vetro-brightness");
        Efl.elm_win_alpha_set(_win, 1);
        Efl.elm_win_borderless_set(_win, 1);
        Efl.elm_win_prop_focus_skip_set(_win, 1);
        Efl.efl_util_set_notification_window_level(_win, 40);
        Efl.elm_win_layer_set(_win, 900);
        Efl.elm_win_aux_hint_add(_win, "wm.policy.win.user.geometry", "1");
        Efl.elm_win_aux_hint_add(_win, "wm.comp.win.effect.enable", "0");
        Efl.evas_object_move(_win, _l.WinX, _l.WinY);
        Efl.evas_object_resize(_win, _l.W, _l.H);
        Efl.evas_object_pass_events_set(_win, 1);
        IntPtr evas = Efl.evas_object_evas_get(_win);
        int p = Layout.Pad, bw = _l.W - 2 * p, bh = _l.H - 2 * p, half = Math.Min(bw, bh) / 2;
        int trackHalf = Math.Min(_l.TrackW, _l.TrackH) / 2;
        _rim = Picture(evas, "vol_rim", half + 2, p - 2, p - 2, bw + 4, bh + 4);
        _body = Picture(evas, "vol_bg", half, p, p, bw, bh);
        _track = Picture(evas, "vol_cap", trackHalf, _l.TrackX, _l.TrackY, _l.TrackW, _l.TrackH);
        // The level is the whole track seen through a clip that grows, so its rounded end stays round.
        _fill = Picture(evas, "vol_cap", trackHalf, _l.TrackX, _l.TrackY, _l.TrackW, _l.TrackH);
        _clip = Efl.evas_object_rectangle_add(evas);
        Efl.evas_object_color_set(_clip, 255, 255, 255, 255);
        Efl.evas_object_resize(_clip, 1, 1);
        Efl.evas_object_clip_set(_fill, _clip);
        Efl.evas_object_show(_clip);
        _icon = Picture(evas, "sun", 0, _l.IconX, _l.IconY, Layout.Icon, Layout.Icon);
        _num = Efl.evas_object_text_add(evas);
        Efl.evas_object_text_font_set(_num, "SamsungOneUI 500", 32);
        Efl.evas_object_pass_events_set(_num, 1);
        Efl.evas_object_show(_num);
    }

    private static IntPtr Picture(IntPtr evas, string name, int border, int x, int y, int w, int h)
    {
        IntPtr img = Efl.evas_object_image_add(evas);
        Efl.evas_object_image_file_set(img, Path.Combine(_res, name + ".png"), null);
        if (Efl.evas_object_image_load_error_get(img) != 0) Log("picture missing: " + name);
        Efl.evas_object_image_filled_set(img, 1);
        if (border > 0) { Efl.evas_object_image_border_set(img, border, border, border, border); Efl.evas_object_image_border_center_fill_set(img, 1); }
        Efl.evas_object_image_smooth_scale_set(img, 1);
        Efl.evas_object_move(img, x, y);
        Efl.evas_object_resize(img, w, h);
        Efl.evas_object_pass_events_set(img, 1);
        Efl.evas_object_show(img);
        return img;
    }

    private static void Show(int level)
    {
        _length = _l.Fill(level);
        if (_length > 0)
        {
            Efl.evas_object_move(_clip, _l.TrackX, _l.Vertical ? _l.TrackY + _l.TrackH - _length : _l.TrackY);
            Efl.evas_object_resize(_clip, _l.Vertical ? _l.TrackW : _length, _l.Vertical ? _length : _l.TrackH);
        }
        Efl.evas_object_text_text_set(_num, level.ToString(CultureInfo.InvariantCulture));
        int nw = Efl.evas_object_text_horiz_advance_get(_num), nh = Efl.evas_object_text_vert_advance_get(_num);
        Efl.evas_object_move(_num, _l.Vertical ? _l.NumX - nw / 2 : _l.NumX - nw, _l.NumY - nh / 2);

        double now = Efl.ecore_time_get();
        if (!_shown) { _shown = true; _shownAt = now; Paint(0); Efl.evas_object_show(_win); }
        else if (now - _shownAt >= FadeIn) _shownAt = now - FadeIn;     // back from a fade-out: full again at once
        _until = now + Hold;
        Efl.elm_win_raise(_win);
        CancelHold();
        if (_animator == IntPtr.Zero) _animator = Efl.ecore_animator_add(TickCb, IntPtr.Zero);
    }

    private static void Paint(double a)
    {
        Tint(_rim, 0xFFFFFF, 0.22 * a);
        Tint(_body, 0x243448, 0.90 * a);
        Tint(_track, 0xFFFFFF, 0.16 * a);
        if (_length > 0) { Tint(_fill, 0xA5D8FF, a); Efl.evas_object_show(_fill); } else Efl.evas_object_hide(_fill);
        Tint(_num, 0xFFFFFF, 0.95 * a);
        Tint(_icon, 0xFFFFFF, 0.95 * a);
    }

    private static void Tint(IntPtr o, int rgb, double alpha)     // EFL colours are premultiplied
    {
        int a = (int)Math.Round(Math.Max(0, Math.Min(1, alpha)) * 255);
        Efl.evas_object_color_set(o, ((rgb >> 16) & 255) * a / 255, ((rgb >> 8) & 255) * a / 255, (rgb & 255) * a / 255, a);
    }

    private static void CancelHold() { if (_hold != IntPtr.Zero) { Efl.ecore_timer_del(_hold); _hold = IntPtr.Zero; } }

    private static byte Tick(IntPtr data)
    {
        try
        {
            double now = Efl.ecore_time_get(), a = Math.Min(1.0, (now - _shownAt) / FadeIn);
            if (now > _until) a = Math.Min(a, 1.0 - (now - _until) / FadeOut);
            if (now > _until && a <= 0) { Efl.evas_object_hide(_win); _shown = false; _animator = IntPtr.Zero; return 0; }
            Paint(a);
            if (a < 1.0 || now > _until) return 1;
            // Full and held: nothing changes until the fade-out, so the animator rests and nothing wakes up.
            _animator = IntPtr.Zero;
            CancelHold();
            _hold = Efl.ecore_timer_add(Math.Max(0.0, _until - now), HoldCb, IntPtr.Zero);
            return 0;
        }
        catch (Exception ex) { Log("tick: " + ex.Message); _animator = IntPtr.Zero; return 0; }
    }

    private static byte HoldEnd(IntPtr data)
    {
        _hold = IntPtr.Zero;      // returning 0 frees the timer
        if (_shown && _animator == IntPtr.Zero) _animator = Efl.ecore_animator_add(TickCb, IntPtr.Zero);
        return 0;
    }

    private static byte OnPipe(IntPtr data, IntPtr handler)
    {
        try
        {
            int last = -1;
            for (int i = 0; i < 8; i++)
            {
                long n = (long)Libc.read(_fd, Buffer, (UIntPtr)Buffer.Length);
                if (n <= 0) break;
                int level = Input.Feed(Buffer, (int)n);
                if (level >= 0) last = level;
            }
            if (last >= 0) Show(last);
        }
        catch (Exception ex) { Log("pipe: " + ex.Message); }
        return 1;
    }

    /// <summary>EFL loads pictures from files, so the embedded ones are written next to the program.</summary>
    private static string Unpack()
    {
        string dir = AppContext.BaseDirectory;
        var asm = typeof(Program).Assembly;
        foreach (string name in asm.GetManifestResourceNames())
            using (Stream from = asm.GetManifestResourceStream(name))
            using (Stream to = File.Create(Path.Combine(dir, name))) from.CopyTo(to);
        return dir;
    }

    /// <summary>Through libc: native getenv never sees what .NET sets.</summary>
    private static void SetupEnvironment()
    {
        bool egl = Directory.Exists("/dev/dri");
        Libc.setenv("ELM_ENGINE", "gl", 1);
        Libc.setenv("ECORE_EVAS_ENGINE", egl ? "wayland_egl" : "wayland_shm", 1);
        string runtime = "/run";
        foreach (string c in new[] { "/run/user/" + Libc.getuid(), "/run", "/run/user/5001" })
            if (File.Exists(c + "/wayland-0")) { runtime = c; break; }
        Libc.setenv("XDG_RUNTIME_DIR", runtime, 1);
        Libc.setenv("WAYLAND_DISPLAY", "wayland-0", 1);
        Libc.setenv("ELM_PROFILE", "tv", 0);
        Libc.setenv("ELM_DISPLAY", "wl", 0);
        Libc.setenv("EVAS_FONT_DPI", "72", 0);
        if (!egl) return;
        foreach (string s in new[] { "EVAS_GL_NO_BLACKLIST", "ECORE_EVAS_COMP_NOSYNC", "ECORE_VSYNC_DRM_ALL", "ECORE_EVAS_GL_SYNC_DRAW_DONE", "EVAS_GL_PARTIAL_DISABLE" }) Libc.setenv(s, "1", 0);
        Libc.setenv("ELM_ACCEL", "gl", 0);
    }

    private static string Arg(string[] a, string name) { int i = Array.IndexOf(a, name); return i >= 0 && i + 1 < a.Length ? a[i + 1] : null; }
    private static void Log(string s) { try { File.AppendAllText(LogFile, s + "\n"); } catch (Exception) { } }

    private static int SelfTest()
    {
        int bad = 0;
        Action<bool, string> check = (ok, what) => { if (!ok) { bad++; Console.WriteLine("FAIL " + what); } };
        var l = new Levels();
        Func<string, int> feed = s => { byte[] b = Encoding.ASCII.GetBytes(s); return l.Feed(b, b.Length); };
        check(feed("35\n") == 35, "one level"); check(feed("5\n10\n") == 10, "the last level wins");
        check(feed("4") == -1 && feed("0\n") == 40, "a split line");
        check(feed("51\n") == -1 && feed("-1\n") == -1 && feed("x\n") == -1 && feed("\n") == -1, "nonsense is dropped");
        check(feed(new string('9', 500) + "\n") == -1 && feed("7\n") == 7, "a long line does not spoil the next");
        foreach (string e in new[] { "left", "right", "top", "bottom" })
        {
            var p = Layout.For(e, 1920, 1080);
            check(p.WinX >= 90 && p.WinY >= 90 && p.WinX + p.W <= 1830 && p.WinY + p.H <= 990, e + " stays on screen");
            check(p.Fill(0) == 0 && p.Fill(1) > 0 && p.Fill(50) == (p.Vertical ? p.TrackH : p.TrackW), e + " fill");
        }
        string dir = Unpack();
        foreach (string f in new[] { "vol_rim", "vol_bg", "vol_cap", "sun" }) check(File.Exists(Path.Combine(dir, f + ".png")), f + " unpacked");
        Console.WriteLine(bad == 0 ? "PASS" : bad + " failed");
        return bad == 0 ? 0 : 1;
    }
}

internal static class Libc
{
    private const string C = "libc.so.6";
    public const int O_RDWR = 2, O_NONBLOCK = 0x800;
    [DllImport(C, SetLastError = true)] public static extern int setenv(string name, string value, int overwrite);
    [DllImport(C, SetLastError = true)] public static extern int mkfifo(string path, uint mode);
    [DllImport(C, SetLastError = true)] public static extern int open(string path, int flags);
    [DllImport(C, SetLastError = true)] public static extern IntPtr read(int fd, byte[] buf, UIntPtr count);
    [DllImport(C, SetLastError = true)] public static extern int unlink(string path);
    [DllImport(C)] public static extern uint getuid();
    [DllImport(C)] public static extern int getpid();
}

internal static class Efl       // Eina_Bool is an unsigned char: byte everywhere
{
    private const string Elm = "libelementary.so.1", Evas = "libevas.so.1", Ecore = "libecore.so.1";
    public const int WinNotification = 12;
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] public delegate byte TaskCb(IntPtr data);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] public delegate byte FdCb(IntPtr data, IntPtr handler);
    [DllImport(Elm)] public static extern int elm_init(int argc, IntPtr argv);
    [DllImport(Elm)] public static extern void elm_run();
    [DllImport(Elm)] public static extern IntPtr elm_win_add(IntPtr parent, string name, int type);
    [DllImport(Elm)] public static extern void elm_win_title_set(IntPtr win, string title);
    [DllImport(Elm)] public static extern void elm_win_alpha_set(IntPtr win, byte on);
    [DllImport(Elm)] public static extern void elm_win_borderless_set(IntPtr win, byte on);
    [DllImport(Elm)] public static extern void elm_win_prop_focus_skip_set(IntPtr win, byte on);
    [DllImport(Elm)] public static extern void elm_win_layer_set(IntPtr win, int layer);
    [DllImport(Elm)] public static extern int elm_win_aux_hint_add(IntPtr win, string hint, string val);
    [DllImport(Elm)] public static extern void elm_win_raise(IntPtr win);
    [DllImport(Elm)] public static extern void elm_win_screen_size_get(IntPtr win, out int x, out int y, out int w, out int h);
    [DllImport(Evas)] public static extern IntPtr evas_object_evas_get(IntPtr o);
    [DllImport(Evas)] public static extern void evas_object_move(IntPtr o, int x, int y);
    [DllImport(Evas)] public static extern void evas_object_resize(IntPtr o, int w, int h);
    [DllImport(Evas)] public static extern void evas_object_show(IntPtr o);
    [DllImport(Evas)] public static extern void evas_object_hide(IntPtr o);
    [DllImport(Evas)] public static extern void evas_object_color_set(IntPtr o, int r, int g, int b, int a);
    [DllImport(Evas)] public static extern void evas_object_clip_set(IntPtr o, IntPtr clip);
    [DllImport(Evas)] public static extern void evas_object_pass_events_set(IntPtr o, byte on);
    [DllImport(Evas)] public static extern IntPtr evas_object_rectangle_add(IntPtr evas);
    [DllImport(Evas)] public static extern IntPtr evas_object_image_add(IntPtr evas);
    [DllImport(Evas)] public static extern void evas_object_image_file_set(IntPtr img, string file, string key);
    [DllImport(Evas)] public static extern int evas_object_image_load_error_get(IntPtr img);
    [DllImport(Evas)] public static extern void evas_object_image_filled_set(IntPtr img, byte on);
    [DllImport(Evas)] public static extern void evas_object_image_border_set(IntPtr img, int l, int r, int t, int b);
    [DllImport(Evas)] public static extern void evas_object_image_border_center_fill_set(IntPtr img, int mode);
    [DllImport(Evas)] public static extern void evas_object_image_smooth_scale_set(IntPtr img, byte on);
    [DllImport(Evas)] public static extern IntPtr evas_object_text_add(IntPtr evas);
    [DllImport(Evas)] public static extern void evas_object_text_font_set(IntPtr t, string font, int size);
    [DllImport(Evas)] public static extern void evas_object_text_text_set(IntPtr t, string text);
    [DllImport(Evas)] public static extern int evas_object_text_horiz_advance_get(IntPtr t);
    [DllImport(Evas)] public static extern int evas_object_text_vert_advance_get(IntPtr t);
    [DllImport(Ecore)] public static extern double ecore_time_get();
    [DllImport(Ecore)] public static extern IntPtr ecore_animator_add(TaskCb f, IntPtr data);
    [DllImport(Ecore)] public static extern IntPtr ecore_timer_add(double s, TaskCb f, IntPtr data);
    [DllImport(Ecore)] public static extern IntPtr ecore_timer_del(IntPtr t);
    [DllImport(Ecore)] public static extern IntPtr ecore_main_fd_handler_add(int fd, int flags, FdCb f, IntPtr data, IntPtr bufFunc, IntPtr bufData);
    [DllImport("libcapi-ui-efl-util.so.0")] public static extern int efl_util_set_notification_window_level(IntPtr win, int level);
}
