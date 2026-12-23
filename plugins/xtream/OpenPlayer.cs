using System;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

internal static class OpenPlayer
{
    private const string Elm = "libelementary.so.1";
    private const string Evas = "libevas.so.1";
    private const string Ewk = "libchromium-ewk.so";
    private static string Origin = "";
    private static readonly KeyCallback Back = OnKey;
    private static readonly SmartCallback UrlChanged = OnUrlChanged;

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void SmartCallback(IntPtr data, IntPtr obj, IntPtr eventInfo);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void KeyCallback(IntPtr data, IntPtr canvas, IntPtr obj, IntPtr keyEvent);

    [DllImport(Elm)] private static extern int elm_init(int argc, IntPtr argv);
    [DllImport(Elm)] private static extern void elm_run();
    [DllImport(Elm)] private static extern void elm_exit();
    [DllImport(Elm)] private static extern int elm_shutdown();
    [DllImport(Elm)] private static extern IntPtr elm_win_add(IntPtr parent, string name, int type);
    [DllImport(Elm)] private static extern void elm_win_title_set(IntPtr window, string title);
    [DllImport(Elm)] private static extern void elm_win_screen_size_get(IntPtr window, out int x, out int y, out int w, out int h);
    [DllImport(Elm)] private static extern void elm_win_borderless_set(IntPtr window, byte borderless);
    [DllImport(Elm)] private static extern void elm_win_layer_set(IntPtr window, int layer);
    [DllImport(Elm)] private static extern int elm_win_aux_hint_add(IntPtr window, string key, string value);
    [DllImport("libcapi-ui-efl-util.so.0")]
    private static extern int efl_util_set_notification_window_level(IntPtr window, int level);
    [DllImport(Elm)] private static extern void elm_win_raise(IntPtr window);
    [DllImport(Elm)]
    [return: MarshalAs(UnmanagedType.U1)]
    private static extern bool elm_win_keygrab_set(IntPtr window, string key, ulong modifiers, ulong notModifiers, int priority, int mode);
    [DllImport(Elm)] private static extern void elm_win_activate(IntPtr window);
    [DllImport(Evas)] private static extern IntPtr evas_object_evas_get(IntPtr obj);
    [DllImport(Evas)] private static extern void evas_object_resize(IntPtr obj, int w, int h);
    [DllImport(Evas)] private static extern void evas_object_move(IntPtr obj, int x, int y);
    [DllImport(Evas)] private static extern void evas_object_show(IntPtr obj);
    [DllImport(Evas)] private static extern void evas_object_focus_set(IntPtr obj, byte focus);
    [DllImport(Evas)] private static extern void evas_object_event_callback_add(IntPtr obj, int type, KeyCallback callback, IntPtr data);
    [DllImport(Evas)] private static extern void evas_object_smart_callback_add(IntPtr obj, string eventName, SmartCallback callback, IntPtr data);
    [DllImport(Evas)] private static extern void evas_object_del(IntPtr obj);
    [DllImport(Ewk)] private static extern int ewk_init();
    [DllImport(Ewk)] private static extern int ewk_shutdown();
    [DllImport(Ewk)] private static extern IntPtr ewk_view_add(IntPtr canvas);
    [DllImport(Ewk)] private static extern byte ewk_view_url_set(IntPtr view, string url);

    private static void OnKey(IntPtr data, IntPtr canvas, IntPtr obj, IntPtr keyEvent)
    {
        string key = Marshal.PtrToStringAnsi(Marshal.ReadIntPtr(keyEvent));
        if (key == "XF86Back" || key == "Escape" || key == "XF86Exit")
            elm_exit();
    }

    private static void OnUrlChanged(IntPtr data, IntPtr obj, IntPtr eventInfo)
    {
        string url = Marshal.PtrToStringAnsi(eventInfo);
        if (url != null && url.StartsWith(Origin + "/watch", StringComparison.Ordinal) &&
            url.EndsWith("#fechar", StringComparison.Ordinal))
            elm_exit();
    }

    private const string Octet = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";

    // Accepts only http://<IPv4 or simple hostname>:<port 1-65535>, with nothing after the port.
    private static bool IsValidOrigin(string value)
    {
        Match m = Regex.Match(value, @"^http://([A-Za-z0-9.-]{1,253}):([0-9]{1,5})\z");
        if (!m.Success)
            return false;
        string host = m.Groups[1].Value;
        bool isIpv4 = Regex.IsMatch(host, "^(?:" + Octet + @"\.){3}" + Octet + @"\z");
        bool isHostname = Regex.IsMatch(host, @"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\z")
            && !Regex.IsMatch(host, @"^[0-9.]+\z");
        if (!isIpv4 && !isHostname)
            return false;
        int port = int.Parse(m.Groups[2].Value);
        return port >= 1 && port <= 65535;
    }

    // Usage: OpenPlayer <origin> [channel-id], for example: OpenPlayer http://bridge.lan:8080 123
    private static int Main(string[] args)
    {
        if (args.Length < 1 || args.Length > 2 || !IsValidOrigin(args[0]))
            return 2;
        if (args.Length == 2 && !Regex.IsMatch(args[1], @"^[0-9]{1,10}\z"))
            return 2;

        Origin = args[0];
        string url = Origin + "/watch" + (args.Length == 1 ? "" : "?id=" + args[1]);
        if (elm_init(0, IntPtr.Zero) <= 0)
            return 3;
        if (ewk_init() <= 0)
            return 4;

        IntPtr window = elm_win_add(IntPtr.Zero, "xtream", 12);
        if (window == IntPtr.Zero)
            return 5;
        elm_win_title_set(window, "Xtream");
        elm_win_screen_size_get(window, out _, out _, out int width, out int height);
        if (width == 0 || height == 0)
        {
            width = 1920;
            height = 1080;
        }

        IntPtr view = ewk_view_add(evas_object_evas_get(window));
        if (view == IntPtr.Zero)
            return 6;
        evas_object_resize(window, width, height);
        evas_object_move(view, 0, 0);
        evas_object_resize(view, width, height);
        evas_object_event_callback_add(view, 10, Back, IntPtr.Zero);
        evas_object_smart_callback_add(view, "url,changed", UrlChanged, IntPtr.Zero);
        elm_win_keygrab_set(window, "XF86Back", 0, 0, 0, 512);
        elm_win_keygrab_set(window, "XF86Exit", 0, 0, 0, 512);
        elm_win_borderless_set(window, 1);
        efl_util_set_notification_window_level(window, 40);
        elm_win_layer_set(window, 900);
        elm_win_aux_hint_add(window, "wm.policy.win.user.geometry", "1");
        elm_win_aux_hint_add(window, "wm.comp.win.effect.enable", "0");
        evas_object_move(window, 0, 0);
        evas_object_show(view);
        evas_object_show(window);
        elm_win_raise(window);
        elm_win_activate(window);
        evas_object_focus_set(view, 1);
        if (ewk_view_url_set(view, url) == 0)
            return 7;
        Console.WriteLine("xtream: player aberto");
        elm_run();
        evas_object_del(window);
        ewk_shutdown();
        elm_shutdown();
        return 0;
    }
}
