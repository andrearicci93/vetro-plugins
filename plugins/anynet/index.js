'use strict';
// Vetro Shard: the TV's inputs as a Control center card, plus an HDMI-CEC log and sender.
//  - HDMI-CEC devices from Samsung's own Anynet+ list (hdmicec-service over D-Bus, org.tizen.tv.HdmiCec), including
//    devices behind a soundbar or an HDMI switch. OK calls ConnectToDevice(name): the TV sends <Set Stream Path>,
//    the device wakes up, a CEC-aware switch on the way follows, and the TV changes to that input.
//  - HDMI ports with something plugged in but no CEC device on them (from Samsung's source cache). OK presses the
//    port's own source key, as Vetro does for TV inputs.
//  - Devices added by hand with their physical address, for a source without CEC behind a CEC switch (a PC). OK
//    switches the TV to the address's HDMI port, then sends <Set Stream Path> to the address so the switch follows.
//  - CEC log: cecspy (CecSpy.cs, shipped built as cecspy.dll.gz.b64, SHA-256 pinned below) follows hdmicec-service
//    with ptrace and prints what it reads from and writes to /dev/micom-cec. It runs only while the dashboard tab keeps
//    a keepalive file fresh.
//  - CEC send: a frame is written to /dev/micom-cec as [length][frame]; the TV's micom puts it on the bus.
//  - Whole bus: the TV's micom only passes on frames for the TV and broadcasts, so the log can also show a CEC sniffer
//    that hears everything (e.g. github.com/sSpeaker/ugreen-switch-cec, GET /api/cec/log), read only.
// Plain ES5: Vetro's host runs on Node 4.4 on older TVs.

var fs = require('fs');
var http = require('http');
var crypto = require('crypto');
var cec = require('./cec.js');
var path = require('path');
var zlib = require('zlib');

var BUSCTL = 'busctl --timeout=2 call org.tizen.tv.hdmicec /org/tizen/tv/hdmicec org.tizen.tv.HdmiCec';
var CACHE = '/opt/usr/home/owner/apps_rw/com.samsung.tv.csfs/data/.sourceCache';
var CACHE_ALT = '/opt/usr/home/owner/apps_rw/com.samsung.tv.home.media/data/.sourceCache';
var MICOM_CEC = '/dev/micom-cec';
// Samsung's CEC service keeps here the physical address (two bytes, in decimal) of the device behind a soundbar or
// receiver that became the active source last. Its API gives names and ports only, so this is where addresses come from.
var SAVED_ADDR = 'db/hdmicec_service/second_depth_address';
var MAX_DEVICES = 10;
var MAX_KNOWN = 20;          // remembered CEC devices; the one learned or changed longest ago goes first
var CARD_BUDGET_MS = 2500;   // Vetro gives card() 3 s
var FRESH_MS = 4000;
var NO_DEVICE = 15;          // CEC logical address "unregistered": nothing CEC on that port
var MAX_LOG = 2 * 1024 * 1024;
var MAX_READ = 256 * 1024;
var DEFAULT_BUS = '';        // a whole-bus CEC sniffer is optional: none unless the user enters one
// SHA-256 of cecspy.dll as CecSpy.cs builds to (scripts/build-anynet-helper.cjs --check compares it with the rebuild).
var CECSPY_SHA256 = '2c46f0f8bd08f920c88698297d0ef2a5d8f09da0d96d2ceded202077527ecfb7';
var MAX_BUS = 2000;
var MAX_MANUAL = 8;           // devices added by hand
var SETTLE_MS = 2000;        // after an HDMI key: the TV's own CEC traffic for the new input goes first
var RESEND_MS = 1500;        // <Set Stream Path> goes out twice, in case a device on the way was still busy
// After an OK by address the Shard looks again this long after the one before (4, 9, 15, 23 and 33 s after the OK):
// a device the TV woke a moment earlier says <Active Source> that late and takes a CEC switch with it.
var HOLD_MS = [4000, 5000, 6000, 8000, 10000];
var SNIFF_CHECK_MS = 8000;   // how often the log helper is looked for while the page reads the log
// Samsung's device type names (GetDeviceType) -> CEC logical address, to name addresses in the log.
var TYPE_LA = { TV: 0, RECORDING_DEVICE1: 1, RECORDING_DEVICE2: 2, TUNER1: 3, PLAYBACK_DEVICE1: 4, AUDIO_SYSTEM: 5, TUNER2: 6,
    TUNER3: 7, PLAYBACK_DEVICE2: 8, RECORDING_DEVICE3: 9, TUNER4: 10, PLAYBACK_DEVICE3: 11 };

function buf(s, enc) {
    return (typeof Buffer.from === 'function' && Buffer.from !== Uint8Array.from) ? Buffer.from(s, enc) : new Buffer(s, enc);
}
function b64(s) { return buf(s, 'utf8').toString('base64'); }
function unb64(s) { return buf(s, 'base64').toString('utf8'); }
function wrap(script) { return 'echo ' + b64(script) + ' | base64 -d | sh'; }
function shq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
function pad(n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; }
function clockAt(ms) { var d = new Date(ms); return pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2) + '.' + pad(d.getMilliseconds(), 3); }
function clock() { var d = new Date(); return pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2) + '.' + pad(d.getMilliseconds(), 3); }

// One run reads everything the card needs:
//   D <tab> index <tab> name reply <tab> type reply <tab> port reply     (Anynet+ devices)
//   A <tab> active device reply
//   P <tab> port <tab> GetDeviceInfoByHdmiPort reply                     (HDMI 1-4)
//   S <tab> base64 of Samsung's source cache
//   C <tab> current source type
//   V <tab> the address the TV saved for the device behind a soundbar or receiver it showed last
function listScript() {
    return [
        'B="' + BUSCTL + '"',
        'set -- $($B GetDeviceCount b true 2>/dev/null)',
        'n=${3:-0}; [ "$n" -gt ' + MAX_DEVICES + ' ] && n=' + MAX_DEVICES,
        'i=0',
        'while [ "$i" -lt "$n" ]; do',
        '  printf "D\\t%s\\t%s\\t%s\\t%s\\n" "$i" "$($B GetDeviceName i $i 2>/dev/null)" "$($B GetDeviceType i $i 2>/dev/null)" "$($B GetDevicePortNum i $i 2>/dev/null)"',
        '  i=$((i+1))',
        'done',
        'printf "A\\t%s\\n" "$($B GetActiveDeviceName 2>/dev/null)"',
        'for p in 1 2 3 4; do printf "P\\t%s\\t%s\\n" "$p" "$($B GetDeviceInfoByHdmiPort sii anynet 0 $p 2>/dev/null)"; done',
        'f=' + shq(CACHE) + '; [ -r "$f" ] || f=' + shq(CACHE_ALT),
        '[ -r "$f" ] && printf "S\\t%s\\n" "$(head -c 262144 "$f" | base64 | tr -d \'\\n\')"',
        'printf "C\\t%s\\n" "$(vconftool get memory/system/source_type 2>/dev/null)"',
        'printf "V\\t%s\\n" "$(vconftool get ' + SAVED_ADDR + ' 2>/dev/null)"',
        'true'
    ].join('\n');
}

// busctl replies:  is 0 "PlayStation 5"   ii 0 3   siii "" 15 0 1
function parseIs(s) {
    var m = /^is (-?\d+) "((?:[^"\\]|\\.)*)"\s*$/.exec(String(s || '').trim());
    if (!m || m[1] !== '0') return null;
    return m[2].replace(/\\(.)/g, '$1');
}
function parseIi(s) {
    var m = /^ii (-?\d+) (-?\d+)\s*$/.exec(String(s || '').trim());
    return m && m[1] === '0' ? +m[2] : null;
}
function parseSiii(s) {
    var m = /^siii "((?:[^"\\]|\\.)*)" (-?\d+) (-?\d+) (-?\d+)\s*$/.exec(String(s || '').trim());
    return m ? { name: m[1].replace(/\\(.)/g, '$1'), logical: +m[2] } : null;
}

function parseList(out) {
    var r = { devices: [], active: null, ports: {}, cache: null, current: null, saved: null };
    String(out || '').split('\n').forEach(function (line) {
        var f = line.split('\t');
        if (f[0] === 'D' && f.length >= 5) {
            var name = parseIs(f[2]);
            if (name) r.devices.push({ index: +f[1], name: name, type: parseIs(f[3]) || '', port: parseIi(f[4]) });
        } else if (f[0] === 'A') {
            r.active = parseIs(f[1]) || null;
        } else if (f[0] === 'P' && f.length >= 3) {
            var info = parseSiii(f[2]);
            if (info) r.ports[+f[1]] = info;
        } else if (f[0] === 'S' && f[1]) {
            try { r.cache = JSON.parse(unb64(f[1])); } catch (e) { r.cache = null; }
        } else if (f[0] === 'C') {
            var m = /value = (-?\d+)/.exec(f[1] || '');
            r.current = m ? +m[1] : null;
        } else if (f[0] === 'V') {
            r.saved = savedAddr(f[1]);
        }
    });
    return r;
}

// vconftool's line for SAVED_ADDR, two bytes in decimal ("value = 49 48 (String)") -> '3.1.3.0', or null.
function savedAddr(text) {
    var v = /value = (\d{1,3}) (\d{1,3}) /.exec(text || '');
    return v && +v[1] < 256 && +v[2] < 256 ? (+v[1] >> 4) + '.' + (+v[1] & 15) + '.' + (+v[2] >> 4) + '.' + (+v[2] & 15) : null;
}

// HDMI ports with a device plugged in and no CEC device on the port.
// HDMI ports with no CEC device on them: plugged in, or every such port with showAll. cecPorts: ports CEC devices use.
function directPorts(l, cecPorts, showAll) {
    var out = [];
    var cache = l.cache && typeof l.cache === 'object' ? l.cache : {};
    for (var p = 1; p <= 4; p++) {
        if (cecPorts[p]) continue;
        var info = l.ports[p];
        if (info && info.logical !== NO_DEVICE) continue;
        var meta = cache['HDMI' + p] || {};
        var connected = meta.ConnectionState === true;
        if (!connected && !showAll) continue;
        var named = meta.EditName || meta.DetectedName;
        out.push({ port: p, name: typeof named === 'string' && named.trim() ? named.trim().slice(0, 40) : 'HDMI ' + p, sourceType: 12 + p, connected: connected });
    }
    return out;
}

// A CEC sniffer address: http:// with a private IPv4 address (10/8, 172.16/12, 192.168/16) or a .local name, and an
// optional port. Returns the address without a trailing slash, '' for none, or null when it is not allowed: the TV only
// ever polls a device on the home network.
function snifferAddress(text) {
    var u = String(text == null ? '' : text).trim().replace(/\/+$/, '');
    if (!u) return '';
    var m = /^http:\/\/([A-Za-z0-9.\-]+)(?::(\d{1,5}))?$/.exec(u);
    if (!m || (m[2] && (+m[2] < 1 || +m[2] > 65535))) return null;
    var host = m[1].toLowerCase(), ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ip) {
        var a = ip.slice(1).map(Number);
        if (a.some(function (x) { return x > 255; })) return null;
        if (a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168)) return u;
        return null;
    }
    return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+local$/.test(host) ? u : null;
}

// The max newest entries of a { key: { at } } map (at = when it was learned or last changed).
function keepNewest(map, max) {
    var keys = Object.keys(map);
    if (keys.length <= max) return map;
    keys.sort(function (a, b) { return (map[b].at || 0) - (map[a].at || 0); });
    var out = {};
    keys.slice(0, max).forEach(function (k) { out[k] = map[k]; });
    return out;
}

// A CEC physical address typed by hand: "3.1.1.0", "3.1.1" or "3110" -> { text: '3.1.1.0', bytes: [0x31, 0x10], port: 3 }.
// The first digit is the TV's HDMI port (1-4); after the first 0 every digit is 0, as in any CEC address. null otherwise.
function physAddr(text) {
    var t = String(text == null ? '' : text).trim();
    var d = /^[0-9a-fA-F](\.[0-9a-fA-F]){0,3}$/.test(t) ? t.split('.') : /^[0-9a-fA-F]{1,4}$/.test(t) ? t.split('') : null;
    if (!d) return null;
    while (d.length < 4) d.push('0');
    var n = d.map(function (x) { return parseInt(x, 16); });
    if (n[0] < 1 || n[0] > 4) return null;
    for (var i = 1; i < 4; i++) if (n[i - 1] === 0 && n[i] !== 0) return null;
    return { text: n.map(function (x) { return x.toString(16).toUpperCase(); }).join('.'), bytes: [n[0] * 16 + n[1], n[2] * 16 + n[3]], port: n[0] };
}

// Devices added by hand, cleaned: [{ name, addr }], at most MAX_MANUAL, one per address.
function manualList(list) {
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).forEach(function (m) {
        if (!m || typeof m.name !== 'string' || !m.name.trim() || out.length >= MAX_MANUAL) return;
        var pa = physAddr(m.addr);
        if (!pa || seen[pa.text]) return;
        seen[pa.text] = true;
        out.push({ name: m.name.trim().slice(0, 40), addr: pa.text });
    });
    return out;
}

// "08:8F", "08 8f", "088f" -> [0x08, 0x8F]; null when it is not 1-16 bytes of hex.
function parseFrame(text) {
    var t = String(text || '').replace(/[\s:,-]/g, '');
    if (!/^([0-9a-fA-F]{2}){1,16}$/.test(t)) return null;
    var bytes = [];
    for (var i = 0; i < t.length; i += 2) bytes.push(parseInt(t.substr(i, 2), 16));
    return bytes;
}

// IsReceiverAvailable and IsVolumeControlEnable, one reply per line: the TV's sound goes to the audio system.
function receiverInUse(out) {
    var l = String(out || '').trim().split('\n');
    return l.length === 2 && /^i 1$/.test(l[0].trim()) && /^i 1$/.test(l[1].trim());
}

// Whether address a lies under address b: 3.1.2.0 under 3.1.0.0 and under 3.0.0.0, not under itself.
function under(a, b) {
    var x = a.split('.'), y = b.split('.'), i = 0;
    while (i < 4 && y[i] !== '0') { if (x[i] !== y[i]) return false; i++; }
    return i < 4 && x[i] !== '0';
}

// Learns a CEC device's physical address from two reads in a row. The TV saves an address (SAVED_ADDR) when it calls a
// device (ConnectToDevice, at once), when a device says <Active Source>, and when it wakes up or nothing is active: then
// it is the address of the soundbar's input or a switch behind it (3.1.0.0), not of a device. So an address is learned
// for the device the TV names as active when that name changed since the read before, or when the same device stays
// active and the address went from such a node to one under it (the TV caught up). Never learned: the address the TV
// saved while nothing was active (o.idle), one the Shard itself gave the TV to save and the TV still holds (o.wrote:
// the TV may name another device then), one that another known device or a device added by hand lies under (a
// switch), one of a device added by hand (o.manual), one on another HDMI port or equal to the port itself.
// An address belongs to one device. Returns whether known changed.
function learnAddr(known, prev, l, o) {
    o = o || {};
    if (!prev || !l.active || !l.saved) return false;
    if (prev.active === l.active && !(prev.saved && l.saved !== prev.saved && (prev.saved === o.idle || under(l.saved, prev.saved)))) return false;
    var pa = physAddr(l.saved);
    if (!pa || pa.text === o.idle || pa.text === o.wrote) return false;
    if ((o.manual || []).some(function (a) { return a === pa.text || under(a, pa.text); })) return false;
    if (Object.keys(known).some(function (k) { return known[k] && known[k].addr && under(known[k].addr, pa.text); })) return false;
    return keepAddr(known, 'cec:' + l.active, pa.text);
}

// Keeps a physical address with a remembered device: on the device's HDMI port, deeper than the port itself, and one
// device per address. Returns whether known changed.
function keepAddr(known, key, addr) {
    var d = known[key], pa = physAddr(addr);
    if (!d || !pa || pa.port !== d.port || !pa.bytes[1] && !(pa.bytes[0] & 15) || d.addr === pa.text) return false;
    Object.keys(known).forEach(function (k) { if (known[k] && known[k].addr === pa.text) delete known[k].addr; });
    d.addr = pa.text;
    return true;
}

// Whether the address the TV saved (SAVED_ADDR) says another device took over from the one at addr. The TV saves the
// address of a device that says <Active Source>, and the soundbar's input when the soundbar changes it. So: an address
// on the same HDMI port that is not addr, not a node above it (3.1.0.0 above 3.1.1.0) and not a device under it.
function tookOver(addr, saved) {
    var a = physAddr(addr), s = physAddr(saved);
    return !!a && !!s && s.port === a.port && s.text !== a.text && !under(a.text, s.text) && !under(s.text, a.text);
}

// What to keep of a CEC device the TV lists: d = { name, type, port } now, old = what is kept (or nothing). Returns
// the record to keep, or null for no change. A TV that wakes up lists a device before it knows its port (-1): that
// changes nothing. A new type or port keeps the address learned for the device while it is still on that HDMI port.
function remembered(old, d, now) {
    var valid = d.port >= 1 && d.port <= 4;
    if (old && (!valid || old.type === d.type && old.port === d.port)) return null;
    var r = { name: d.name, type: d.type, port: d.port, at: now };
    var pa = old && old.addr ? physAddr(old.addr) : null;
    if (pa && pa.port === d.port) r.addr = pa.text;
    return r;
}

// What OK by address runs on the TV, in one go. First the address goes to the TV as the one to call behind its
// soundbar (SAVED_ADDR): when the TV changes input it sends <Set Stream Path> there itself, and again every 5 s until
// a device answers. Left alone it calls the CEC device it showed last instead, which wakes up, says <Active
// Source> and takes a CEC switch back from the device just chosen. Only a TV that keeps such an address, and only
// for the HDMI port that address is on (its eARC port), and for an address behind that port. Then the HDMI key,
// unless the TV is on that port now. Prints "saved", then "on" or "rc=<the key's exit code>".
function pathScript(pa) {
    var lines = ['K=' + SAVED_ADDR];
    if (pa.bytes[0] & 15) lines.push(saveLine(pa));
    return lines.concat([
        'case "$(vconftool get memory/system/source_type 2>/dev/null)" in',
        '  *"value = ' + (12 + pa.port) + ' "*) echo on;;',
        '  *) /usr/bin/input_keyevent XF86DiscretHDMI' + pa.port + ' 2>&1; echo "rc=$?";;',
        'esac'
    ]).join('\n');
}
function saveLine(pa) {
    return 'set -- $(vconftool get $K 2>/dev/null | sed -n \'s/.*value = \\([0-9]*\\) \\([0-9]*\\) (String).*/\\1 \\2/p\'); ' +
        '[ -n "$1" ] && [ "$(($1 >> 4))" -eq ' + pa.port + ' ] && vconftool set -t string $K "' + pa.bytes[0] + ' ' + pa.bytes[1] + '" -f >/dev/null 2>&1 && echo saved';
}

// A device added by hand has no CEC: the TV never names it as the active device, and it goes on naming the CEC device
// that was active before, because nobody tells it. The same goes for a CEC device opened by its address that does not
// wake up. m is the device OK opened by address last: { key, port, addr, wrote, at, stale } (key null: none). Only a
// read asked for after that OK counts. The TV on another input forgets m. With wrote (the OK gave the TV m's address
// to save) an address of another device saved since means that device took over, also when the TV names the same
// device as before. The name the TV gives on the first such read is the stale one; while it stays (or goes away) m's
// device is the one shown, and a different name means a CEC device says it is the one (m's own device too, once it
// is awake). Returns whether m's device is shown: its row is the active one then, and no other.
function manualShown(m, l) {
    if (!m.key || !l || !(l.asked >= m.at)) return false;
    if (l.current !== 12 + m.port) { m.key = null; return false; }
    if (m.wrote && tookOver(m.addr, l.saved)) { m.key = null; return false; }
    var name = l.active || '';
    if (m.stale === undefined) m.stale = name;
    else if (name !== m.stale) {
        if (name) { m.key = null; return false; }
        m.stale = '';
    }
    return true;
}

module.exports = function (ctx) {
    var VALUE_MODES = ['port', 'active', 'none'];
    var cfg = { audio: false, hide: [], labels: {}, bus: DEFAULT_BUS, order: [], value: 'port', tvRow: false, unplugged: false, remember: true, fallback: true, known: {}, manual: [] };
    var cache = null;          // last parsed read, with .at
    var pair = null;           // { active, saved } of the read before, for learnAddr
    var idleAddr = null;       // the soundbar input the TV saved while nothing was active (a node, not a device)
    var runs = 0;              // counts stop(): a <Set Stream Path> under way sends nothing more after it
    var picks = 0;             // counts OKs: a newer one ends the watch of the one before (holdPath)
    var wrote = null;          // the address the Shard gave the TV to save last (not one the TV saved while idle)
    var reading = null;        // shared in-flight read
    var rowAction = {};        // row id -> { kind: 'cec', name } | { kind: 'hdmi', port }
    var last = { at: 0, ok: null, note: '' };
    var man = { key: null, port: 0, addr: null, wrote: false, at: 0, stale: undefined };   // the device OK opened by address last (manualShown)
    var expect = null;         // { name, saved, until }: <Request Active Source> went out for the device the TV names

    var TOOL_DIR = ctx.dir + '/tool', DLL = TOOL_DIR + '/cecspy.dll';
    var LOG = ctx.dir + '/cec.log', KEEP = ctx.dir + '/cec.keepalive';
    var sniff = { wanted: false, running: false, error: null, startedAt: 0, checkedAt: 0 };
    // CEC sniffer: entries kept in memory with a sequence number; offset turns the sniffer's uptime (ms) into wall-clock time.
    var bus = { entries: [], seq: 0, lastT: -1, offset: null, error: null, fetching: null };

    function load() {
        var c = ctx.config.get() || {};
        var labels = {};
        if (c.labels && typeof c.labels === 'object') {
            Object.keys(c.labels).forEach(function (k) {
                if (typeof c.labels[k] === 'string' && c.labels[k].trim()) labels[k] = c.labels[k].trim().slice(0, 40);
            });
        }
        cfg = {
            audio: c.audio === true,
            hide: Array.isArray(c.hide) ? c.hide.filter(function (s) { return typeof s === 'string'; }) : [],
            labels: labels,
            bus: typeof c.bus === 'string' ? c.bus : DEFAULT_BUS,
            order: Array.isArray(c.order) ? c.order.filter(function (s) { return typeof s === 'string'; }) : [],
            value: VALUE_MODES.indexOf(c.value) >= 0 ? c.value : 'port',
            tvRow: c.tvRow === true,
            unplugged: c.unplugged === true,
            remember: c.remember !== false,
            fallback: c.fallback !== false,
            known: c.known && typeof c.known === 'object' ? c.known : {},
            manual: manualList(c.manual)
        };
    }

    // CEC devices the TV listed at least once: name, type and port, kept so a sleeping device keeps its row.
    function rememberDevices(l) {
        if (!cfg.remember) return;
        var known = {}, changed = false;
        Object.keys(cfg.known).forEach(function (k) { known[k] = cfg.known[k]; });
        var now = Date.now();
        l.devices.forEach(function (d) {
            if (/^TV\b/.test(d.type)) return;
            var k = 'cec:' + d.name, old = known[k], r = remembered(old, d, now);
            if (r) { known[k] = r; changed = true; }
            else if (old.addr) known[k] = { name: old.name, type: old.type, port: old.port, at: old.at, addr: old.addr };   // a copy: learnAddr writes to it
        });
        // The node the TV saves by itself is a soundbar input (3.1.0.0). A deeper address held while nothing is active is
        // the one of the device shown last, and is learned when that device comes back.
        var held = !l.active && l.saved && l.saved !== wrote ? physAddr(l.saved) : null;
        if (held && !held.bytes[1]) idleAddr = held.text;
        if (wrote && l.saved !== wrote) wrote = null;   // the TV saved another address since: the next one is its own
        // The device the TV names answered <Request Active Source> and the TV saved its address: learned like a new name.
        var prev = pair;
        if (expect && (now > expect.until || l.active !== expect.name)) expect = null;
        if (expect && l.saved && l.saved !== expect.saved) { prev = { active: null, saved: expect.saved }; expect = null; }
        if (learnAddr(known, prev, l, { idle: idleAddr, wrote: wrote, manual: cfg.manual.map(function (m) { return m.addr; }) })) changed = true;
        pair = { active: l.active, saved: l.saved };
        if (!changed) return;
        known = keepNewest(known, MAX_KNOWN);
        var c = ctx.config.get() || {};
        c.known = known;
        ctx.config.set(c);
        cfg.known = known;
    }

    function exec(script, ms) {
        return ctx.execute(wrap(script), ms).then(function (r) { return String((r && r.stdout) || ''); });
    }

    function read() {
        if (reading) return reading;
        var asked = Date.now();
        reading = exec(listScript(), 15000).then(function (out) {
            var l = parseList(out);
            l.asked = asked;
            l.at = Date.now();
            cache = l;
            try { rememberDevices(l); } catch (e) { /* config not writable: rows still show */ }
            reading = null;
            return l;
        }, function (e) { reading = null; throw e; });
        return reading;
    }

    // Every input the card may show, in order: CEC devices, then direct HDMI ports. key is stable (hide list, labels).
    function items(l) {
        var list = [], seen = {}, cecPorts = {};
        var shown = manualShown(man, l);
        l.devices.forEach(function (d) {
            if (/^TV\b/.test(d.type)) return;
            if (d.port) cecPorts[d.port] = true;
            if (!cfg.audio && /AUDIO_SYSTEM/.test(d.type)) return;
            seen['cec:' + d.name] = true;
            list.push({ key: 'cec:' + d.name, kind: 'cec', name: d.name, type: d.type, port: d.port, addr: (cfg.known['cec:' + d.name] || {}).addr || null, active: shown ? man.key === 'cec:' + d.name : d.name === l.active, present: true });
        });
        if (cfg.remember) Object.keys(cfg.known).forEach(function (k) {
            var d = cfg.known[k];
            if (!d || seen[k] || typeof d.name !== 'string') return;
            if (d.port) cecPorts[d.port] = true;
            if (!cfg.audio && /AUDIO_SYSTEM/.test(d.type)) return;
            list.push({ key: k, kind: 'cec', name: d.name, type: d.type || '', port: d.port || null, addr: d.addr || null, active: shown && man.key === k, present: false });
        });
        cfg.manual.forEach(function (m) {
            var port = physAddr(m.addr).port, key = 'man:' + m.addr;
            list.push({ key: key, kind: 'manual', name: m.name, type: 'Manual', port: port, addr: m.addr, active: shown && man.key === key, present: true });
        });
        directPorts(l, cecPorts, cfg.unplugged).forEach(function (p) {
            list.push({ key: 'hdmi' + p.port, kind: 'hdmi', name: p.name, type: 'HDMI', port: p.port, active: l.current === p.sourceType, present: p.connected });
        });
        if (cfg.tvRow) list.push({ key: 'tv', kind: 'tv', name: 'TV', type: 'TV', port: null, active: l.current === 0, present: true });
        list.forEach(function (it, i) { it.label = cfg.labels[it.key] || it.name; it.rank = i; });
        // The user's order first, then the rest as the TV lists them.
        list.sort(function (a, b) {
            var x = cfg.order.indexOf(a.key), y = cfg.order.indexOf(b.key);
            if (x < 0) x = 1000 + a.rank;
            if (y < 0) y = 1000 + b.rank;
            return x - y;
        });
        return list;
    }

    function rowValue(it) {
        if (cfg.value === 'none') return '';
        if (it.active) return 'active';
        if (!it.present) return it.kind === 'hdmi' ? 'unplugged' : 'not seen';
        if (cfg.value === 'active') return '';
        return it.port && it.label !== 'HDMI ' + it.port ? 'HDMI ' + it.port : '';
    }

    function hidden(it) { return cfg.hide.indexOf(it.key) >= 0 || cfg.hide.indexOf(it.name) >= 0; }

    function toCard(l, stale) {
        rowAction = {};
        var rows = items(l).filter(function (it) { return !hidden(it); }).map(function (it) {
            var id = it.kind === 'hdmi' ? 'hdmi' + it.port : it.kind === 'tv' ? 'tv' : (it.kind === 'manual' ? 'man' : 'dev') + Object.keys(rowAction).length;
            rowAction[id] = it.kind === 'cec' ? { kind: 'cec', name: it.name, label: it.label, port: it.port } :
                it.kind === 'manual' ? { kind: 'manual', addr: it.addr, name: it.label } : { kind: it.kind, port: it.port, name: it.label };
            return { id: id, label: it.label, value: rowValue(it) };
        });
        return {
            rows: rows,
            note: rows.length ? (stale ? 'Last list (TV is slow to answer)' : '') : 'No inputs with a device',
            choosable: true
        };
    }

    function card() {
        if (cache && Date.now() - cache.at < FRESH_MS) return toCard(cache, false);
        var fresh = read().then(function (l) { return toCard(l, false); });
        if (!cache) return fresh;
        var timer;
        var fallback = new Promise(function (resolve) { timer = setTimeout(function () { resolve(toCard(cache, true)); }, CARD_BUDGET_MS); });
        return Promise.race([fresh.then(function (c) { clearTimeout(timer); return c; }), fallback]);
    }

    function done(ok, label, detail) {
        last = { at: Date.now(), ok: ok, note: label + (ok ? '' : ': ' + detail) };
        if (cache) cache.at = 0;   // read again next time, keep the list for status()
        return ok ? { ok: true } : { ok: false, note: 'The TV refused ' + label + ' (' + detail + ')' };
    }

    // Keeps the address the TV saved for a CEC device it just called itself: ConnectToDevice saves the address of a
    // device behind the TV's soundbar before it sends <Set Stream Path>, so what the TV holds right after the call is
    // that device's address (one on another HDMI port is not the device's, and is not kept). The Shard can then reach
    // the device when the TV cannot.
    function learnNow(name, addr) {
        if (!cfg.remember || !addr) return;
        var known = {}, k = 'cec:' + name;
        Object.keys(cfg.known).forEach(function (x) { var d = cfg.known[x]; known[x] = d && typeof d === 'object' ? JSON.parse(JSON.stringify(d)) : d; });
        if (!keepAddr(known, k, addr)) return;
        try {
            var c = ctx.config.get() || {};
            c.known = known;
            ctx.config.set(c);
            cfg.known = known;
        } catch (e) { /* config not writable: learned another time */ }
    }

    // One ConnectToDevice, with the address the TV holds before and after it. first: a command to run before the call.
    function callDevice(name, first) {
        var get = '"$(vconftool get ' + SAVED_ADDR + ' 2>/dev/null)"';
        return exec('b=' + get + '\n' + (first ? first + ' >/dev/null 2>&1\n' : '') + BUSCTL + ' ConnectToDevice s ' + shq(name) + ' 2>&1\nprintf "\\nB\\t%s\\nV\\t%s\\n" "$b" ' + get, 10000).then(function (out) {
            var parts = out.split('\nB\t'), tail = (parts[1] || '').split('\nV\t');
            return { reply: parts[0].trim(), before: savedAddr(tail[0]), after: savedAddr(tail[1]) };
        });
    }

    // ConnectToDevice: i 1 = the TV sent <Set Stream Path> (and saved the device's address first: kept), i 0 = it
    // already names the device as active and sent nothing, anything else = refused (it does not know the device now):
    // then <Set Stream Path> to the address learned for the device, or without one, with fallback on, the device's
    // HDMI port. away: another device, opened by address, is the one shown now.
    function connect(name, label, port, away) {
        var run = runs;
        return callDevice(name).then(function (r) {
            var o = r.reply;
            var kd = cfg.known['cec:' + name], addr = kd && kd.addr && physAddr(kd.addr) && physAddr(kd.addr).port === port ? kd.addr : null;
            // An address another known device or a device added by hand lies under is a switch's, kept by an earlier build.
            if (addr && (cfg.manual.some(function (m) { return under(m.addr, addr); }) ||
                Object.keys(cfg.known).some(function (k) { return cfg.known[k] && cfg.known[k].addr && under(cfg.known[k].addr, addr); }))) addr = null;
            if (/^i 1$/.test(o)) {
                learnNow(name, r.after);
                return done(true, label || name);
            }
            if (/^i 0$/.test(o)) {
                // The TV names this device as the active one already and sends nothing. After a device opened by address
                // that is stale: the switch is on the other input. With the device's address, <Set Stream Path> to it.
                if (addr) return streamPath(addr, label || name, 'cec:' + name);
                // Without one, and with that other device shown: the TV is told that it is the active source itself
                // (SetActiveSource, what it does for its own apps), and then calls the device after all. It saves the
                // address on the way, so this happens once per device. The soundbar goes to the TV's sound and back.
                var again = away ? callDevice(name, BUSCTL + ' SetActiveSource') : Promise.resolve({ reply: '' });
                return again.then(function (r2) {
                    if (/^i 1$/.test(r2.reply)) {
                        learnNow(name, r2.after);
                        return done(true, label || name);
                    }
                    // Otherwise <Request Active Source>: a device that still counts itself as the active one says <Active
                    // Source> again and a CEC switch follows. Harmless when the device really is the one shown. When it
                    // answers, the TV saves its address: a read a moment later learns it (expect).
                    try { sendFrame([0x0F, 0x85]); } catch (e) { return done(false, label || name, String(e.message || e).slice(0, 40)); }
                    if (!r.before) return done(true, label || name);
                    expect = { name: name, saved: r.before, until: Date.now() + 6000 };
                    waitIdle(2500).then(function () {
                        if (run !== runs || !expect || expect.name !== name) return;
                        if (cache) cache.at = 0;
                        return read();
                    }).catch(function () { /* the TV did not answer: learned another time */ });
                    return done(true, label || name);
                });
            }
            // Refused: the TV does not know the device now (it slept through the TV's start). Its address still reaches it.
            if (addr) return streamPath(addr, label || name, 'cec:' + name);
            if (!cfg.fallback || !(port >= 1 && port <= 4)) return done(false, label || name, o.slice(0, 40));
            return openPort(port, (label || name) + ' (HDMI ' + port + ', the TV does not see it now)');
        });
    }

    function openTv() {
        return exec('/usr/bin/input_keyevent XF86DiscretSourceTV 2>&1; echo "rc=$?"', 10000).then(function (out) {
            var m = /rc=(\d+)\s*$/.exec(out.trim());
            return done(!!m && m[1] === '0', 'TV', out.trim().slice(0, 40));
        });
    }

    function openPort(port, label) {
        if (!(port >= 1 && port <= 4)) return Promise.resolve({ ok: false, note: 'Bad port' });
        return exec('/usr/bin/input_keyevent XF86DiscretHDMI' + port + ' 2>&1; echo "rc=$?"', 10000).then(function (out) {
            var m = /rc=(\d+)\s*$/.exec(out.trim());
            return done(!!m && m[1] === '0', label || 'HDMI ' + port, out.trim().slice(0, 40));
        });
    }

    function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
    // The same for the watch after an OK: it does not keep the process alive.
    function waitIdle(ms) { return new Promise(function (resolve) { var t = setTimeout(resolve, ms); if (t && t.unref) t.unref(); }); }

    // A device added by hand: the TV to its HDMI port (unless it is there already), then <Set Stream Path> from the TV
    // to the device's address, twice, so a CEC switch (or soundbar) on the way selects that input.
    function openManual(addr, label) { return streamPath(addr, label, 'man:' + (physAddr(addr) || {}).text); }

    // A soundbar or receiver on the way ignores <Set Stream Path> while it plays the TV's own sound (eARC): the TV makes
    // it select its HDMI input with <System Audio Mode Request> for the new address, which it sends only when it
    // changes input itself. So the Shard sends that too, when an audio system sits on that HDMI port and the TV's sound
    // goes to it (IsReceiverAvailable and IsVolumeControlEnable answer 1). Never fails the OK.
    function audioFollow(pa) {
        var bar = (cache ? cache.devices : []).concat(Object.keys(cfg.known).map(function (k) { return cfg.known[k]; }))
            .some(function (d) { return d && /AUDIO_SYSTEM/.test(d.type || '') && d.port === pa.port; });
        if (!bar) return Promise.resolve();
        return exec(BUSCTL + ' IsReceiverAvailable 2>&1; ' + BUSCTL + ' IsVolumeControlEnable 2>&1', 6000).then(function (out) {
            if (receiverInUse(out)) sendFrame([0x05, 0x70].concat(pa.bytes));
        }, function () { /* the TV did not answer: leave the soundbar as it is */ });
    }

    // The watch after an OK by address (HOLD_MS): when the TV saved another device's address since, that device said
    // <Active Source> late (the TV or a CEC switch woke it a moment before the OK) and a CEC switch followed it. The
    // chosen address is called once more. Ends with a newer OK, the TV on another input, stop() or the last look.
    function holdPath(pa, label, key, run, pick, n) {
        if (n >= HOLD_MS.length) return;
        waitIdle(HOLD_MS[n]).then(function () {
            if (run !== runs || pick !== picks) return null;
            return exec('printf "V\\t%s\\nC\\t%s\\n" "$(vconftool get ' + SAVED_ADDR + ' 2>/dev/null)" "$(vconftool get memory/system/source_type 2>/dev/null)"', 6000);
        }).then(function (out) {
            if (out === null || run !== runs || pick !== picks) return;
            var l = parseList(out);
            if (l.current !== 12 + pa.port) return;
            if (!tookOver(pa.text, l.saved)) return holdPath(pa, label, key, run, pick, n + 1);
            return exec('K=' + SAVED_ADDR + '\n' + saveLine(pa), 6000).then(function () {
                if (run !== runs || pick !== picks) return;
                sendFrame([0x0F, 0x86].concat(pa.bytes));
                man = { key: key, port: pa.port, addr: pa.text, wrote: true, at: Date.now(), stale: undefined };
                last = { at: Date.now(), ok: true, note: label + ' (' + pa.text + '), called again after ' + l.saved };
                if (cache) cache.at = 0;
                holdPath(pa, label, key, run, pick, n + 1);
            });
        }).catch(function () { /* the TV did not answer: the watch ends */ });
    }

    // OK by address: a device added by hand (key man:<address>), or a CEC device the TV does not answer for, by the
    // address learned earlier (key cec:<name>; it wakes up on <Set Stream Path> and says who it is). Until then, and
    // for a device added by hand always, the card marks the row by key (manualShown).
    function streamPath(addr, label, key) {
        var pa = physAddr(addr);
        if (!pa) return Promise.resolve({ ok: false, note: 'Bad address' });
        var frame = [0x0F, 0x86].concat(pa.bytes), run = runs, pick = picks;
        return exec(pathScript(pa), 10000).then(function (out) {
            var lines = out.trim().split('\n'), state = lines[lines.length - 1].trim();
            var saved = lines.indexOf('saved') >= 0, onPort = state === 'on';
            if (saved) wrote = pa.text;
            if (!onPort && state !== 'rc=0') return done(false, label, state.slice(0, 40));
            return wait(onPort ? 0 : SETTLE_MS).then(function () {
                if (run !== runs) return done(false, label, 'the Shard was switched off');
                sendFrame(frame);
                return wait(RESEND_MS).then(function () {
                    if (run !== runs) return done(false, label, 'the Shard was switched off');
                    sendFrame(frame);
                    man = { key: key, port: pa.port, addr: pa.text, wrote: saved, at: Date.now(), stale: undefined };
                    return audioFollow(pa).then(function () {
                        if (saved && pick === picks) holdPath(pa, label, key, run, pick, 0);
                        return done(true, label + ' (' + pa.text + ')');
                    });
                });
            });
        }).catch(function (e) { return done(false, label, String(e.message || e).slice(0, 40)); });
    }

    // Whether a device opened by address, other than the one with this key, is the one shown (by the last read).
    function shownOther(key) { return !!cache && manualShown(man, cache) && man.key !== key; }

    function run(a) {
        picks++;
        var away = a.kind === 'cec' && shownOther('cec:' + a.name);
        if (a.kind !== 'manual') man.key = null;
        if (a.kind === 'hdmi') return openPort(a.port, a.name);
        if (a.kind === 'tv') return openTv();
        if (a.kind === 'manual') return openManual(a.addr, a.name);
        return connect(a.name, a.label, a.port, away);
    }

    function cardSelect(rowId) {
        var a = rowAction[String(rowId)];
        if (!a) return Promise.resolve({ ok: false, note: 'List changed, open the card again' });
        return run(a);
    }

    // ---- HDMI-CEC log and sender ----

    function sha256(data) { return crypto.createHash('sha256').update(data).digest('hex'); }

    // Writes cecspy.dll to the Shard's folder from the bundled payload, refusing anything but the pinned build.
    function installTool() {
        try { fs.mkdirSync(TOOL_DIR); } catch (e) { /* exists */ }
        var current = null;
        try { current = sha256(fs.readFileSync(DLL)); } catch (e) { /* missing */ }
        if (current === CECSPY_SHA256) return;
        var dll = zlib.gunzipSync(buf(fs.readFileSync(path.join(__dirname, 'cecspy.dll.gz.b64'), 'utf8').trim(), 'base64'));
        if (sha256(dll) !== CECSPY_SHA256) throw new Error('cecspy.dll does not match its pinned SHA-256');
        fs.writeFileSync(DLL + '.new', dll);
        fs.renameSync(DLL + '.new', DLL);
        fs.writeFileSync(TOOL_DIR + '/cecspy.runtimeconfig.json', fs.readFileSync(path.join(__dirname, 'cecspy.runtimeconfig.json')));
    }

    function logSize() { try { return fs.statSync(LOG).size; } catch (e) { return 0; } }

    function keepAlive() { try { fs.writeFileSync(KEEP, String(Date.now())); } catch (e) { /* folder gone */ } }

    function appendLog(line) {
        try { fs.appendFileSync(LOG, line + '\n'); } catch (e) { /* log not there yet */ }
    }

    // Starts cecspy in the background (root, detached) unless one is already following hdmicec-service.
    function startSniffer() {
        installTool();
        keepAlive();
        var size = -1;
        try { size = fs.statSync(LOG).size; } catch (e) { /* none */ }
        if (size < 0 || size > MAX_LOG) fs.writeFileSync(LOG, '');   // created by us, so the Shard can truncate it later
        var inner = 'cd ' + shq(TOOL_DIR) + ' || exit 1\n' +
            'if ! /usr/bin/dotnet cecspy.dll --check-platform >/dev/null 2>&1; then echo "# cecspy: unsupported platform" >> ' + shq(LOG) + '; exit 1; fi\n' +
            'HOME=/home/owner exec /usr/bin/dotnet cecspy.dll spy 3600 ' + shq(KEEP) + ' >> ' + shq(LOG) + ' 2>/dev/null';
        var script = 'if ps -eo args | grep -q "[c]ecspy.dll spy"; then echo running; else ' +
            'setsid sh -c "$(echo ' + b64(inner) + ' | base64 -d)" >/dev/null 2>&1 </dev/null & echo started; fi';
        sniff.wanted = true;
        sniff.error = null;
        sniff.startedAt = sniff.checkedAt = Date.now();
        // from: where the log ends now. The page reads from there, so frames of earlier runs (times without a date) do not
        // show as new. A helper found running wrote its first line before that point.
        var from = logSize();
        return exec(script, 10000).then(function (out) {
            if (out.trim() === 'running') sniff.running = true;
            return { ok: true, state: out.trim(), from: from };
        });
    }

    // The TV ends the helper without a word when it wakes from standby (and whenever it clears background processes).
    // While the page reads the log the helper is looked for every few seconds and started again when it is gone, or
    // when it stopped by itself (its hour was over, or nobody read the log for a while). Not after an error: that
    // takes Start log.
    function keepSniffer() {
        if (!sniff.wanted || sniff.error || Date.now() - sniff.checkedAt < SNIFF_CHECK_MS) return;
        startSniffer().then(function (r) { if (r.state === 'started') sniff.running = false; }, function (e) { sniff.error = String(e.message || e).slice(0, 120); });
    }

    function stopSniffer() {
        sniff.wanted = false;
        try { fs.unlinkSync(KEEP); } catch (e) { /* already gone */ }   // cecspy detaches within a second
    }

    // Reads the log from a byte offset: complete lines only. Returns entries and the offset to ask for next.
    function readLog(from) {
        var out = { entries: [], next: from, reset: false };
        var fd;
        try { fd = fs.openSync(LOG, 'r'); } catch (e) { out.next = 0; return out; }
        try {
            var size = fs.fstatSync(fd).size;
            if (from > size) { from = 0; out.reset = true; }
            var len = Math.min(size - from, MAX_READ);
            if (len <= 0) { out.next = from; return out; }
            var b = buf(new Array(len + 1).join(' '), 'utf8');
            var n = fs.readSync(fd, b, 0, len, from);
            var text = b.toString('utf8', 0, n);
            var end = text.lastIndexOf('\n');
            if (end < 0) { out.next = from; return out; }
            out.next = from + buf(text.slice(0, end + 1), 'utf8').length;
            text.slice(0, end).split('\n').forEach(function (line) {
                if (line.indexOf('# hdmicec-service pid') === 0) { sniff.running = true; sniff.error = null; return; }
                if (line.indexOf('# detached') === 0) { sniff.running = false; return; }
                if (line.indexOf('# ') === 0) { sniff.running = false; sniff.error = line.slice(2, 122); return; }
                var e = cec.parseLine(line);
                if (e) out.entries.push(e);
            });
        } finally { fs.closeSync(fd); }
        return out;
    }

    // Logical address -> the device's name, from the Anynet+ list.
    function addressNames() {
        var names = {};
        if (cache) cache.devices.forEach(function (d) {
            var la = TYPE_LA[d.type];
            if (la !== undefined) names[la] = cfg.labels['cec:' + d.name] || d.name;
        });
        names[0] = names[0] || 'TV';
        return names;
    }

    // Writes one frame to the micom: [length][frame]. The Vetro service may open /dev/micom-cec (mode 0666, Smack *).
    function sendFrame(bytes) {
        var data = [bytes.length].concat(bytes);
        var fd = fs.openSync(MICOM_CEC, 1 /* O_WRONLY */);
        try { fs.writeSync(fd, buf(data), 0, data.length); } finally { fs.closeSync(fd); }
        appendLog(clock() + ' SEND 0 [' + data.length + '] ' + cec.hexOf(data));
        return { ok: true, frame: cec.hexOf(bytes) };
    }

    // Reads the CEC sniffer's recent frames once; new ones go to bus.entries. Resolves when done, never rejects.
    function fetchBus() {
        if (!cfg.bus || snifferAddress(cfg.bus) === null) return Promise.resolve();
        if (bus.fetching) return bus.fetching;
        bus.fetching = new Promise(function (resolve) {
            var finished = false;
            function end(err) { if (finished) return; finished = true; bus.error = err || null; bus.fetching = null; resolve(); }
            var req;
            try {
                req = http.get(cfg.bus.replace(/\/+$/, '') + '/api/cec/log?n=60', function (res) {
                    var body = '';
                    res.setEncoding('utf8');
                    res.on('data', function (d) { if (body.length < 200000) body += d; });
                    res.on('end', function () {
                        var now = Date.now(), list;
                        try { list = JSON.parse(body); } catch (e) { return end('CEC sniffer sent no JSON'); }
                        if (!Array.isArray(list)) return end('CEC sniffer sent no list');
                        var maxT = -1;
                        list.forEach(function (e) { if (e && typeof e.t === 'number' && e.t > maxT) maxT = e.t; });
                        if (maxT < 0) return end();
                        if (maxT < bus.lastT - 10000) { bus.lastT = -1; bus.offset = null; }   // the sniffer restarted
                        // The newest frame happened at or before now: the smallest (now - t) seen is the closest offset.
                        var est = now - maxT;
                        bus.offset = bus.offset === null ? est : Math.min(bus.offset, est);
                        list.forEach(function (e) {
                            if (!e || e.type !== 'cec' || typeof e.t !== 'number' || e.t <= bus.lastT || typeof e.hex !== 'string') return;
                            bus.entries.push({ seq: ++bus.seq, t: e.t, hex: e.hex, ack: e.ack || '', tap: !!e.tx });
                        });
                        bus.lastT = Math.max(bus.lastT, maxT);
                        if (bus.entries.length > MAX_BUS) bus.entries.splice(0, bus.entries.length - MAX_BUS);
                        end();
                    });
                });
                req.on('error', function (e) { end('CEC sniffer unreachable: ' + e.message); });
                req.setTimeout(900, function () { req.abort(); end('CEC sniffer did not answer'); });
            } catch (e) { end('CEC sniffer: ' + e.message); }
        });
        return bus.fetching;
    }

    // Bus entries after a sequence number, decoded like the TV's.
    function busSince(after) {
        var out = [];
        bus.entries.forEach(function (b) {
            if (b.seq <= after) return;
            var bytes = b.hex.split(':').map(function (x) { return parseInt(x, 16); });
            if (bytes.some(isNaN)) return;
            var e = cec.frame(bytes);
            e.dir = 'bus';
            e.time = clockAt(bus.offset + b.t);
            e.ack = b.ack;
            if (b.ack === 'nack') e.info = (e.info ? e.info + ', ' : '') + 'not acknowledged';
            if (b.tap) e.info = (e.info ? e.info + ', ' : '') + 'sent by the sniffer';
            out.push(e);
        });
        return out;
    }

    // ---- dashboard page ----
    var PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<meta name="color-scheme" content="light dark"><title>Anynet+</title><style>' +
        ':root{--bg:#080f23;--surface:#101c35;--raised:#192943;--border:#344360;--text:#f5f8ff;--muted:#aab8d1;--accent:#8fbaff;--action:#123bb5;--ok:#7fcba0;--danger:#ef8a80;--sent:#f0c27a;--bus:#c9a7ff}' +
        '@media (prefers-color-scheme:light){:root{--bg:#f5f8ff;--surface:#fff;--raised:#eef2fb;--border:#c9d3e6;--text:#0b1430;--muted:#4a5878;--accent:#123bb5;--ok:#1e7a4a;--danger:#b3261e;--sent:#8a5a00;--bus:#6b3fb5}}' +
        '*{box-sizing:border-box}body{margin:0;padding:16px;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}' +
        '.panel{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:16px;margin:0 0 16px;max-width:980px}' +
        'h2{margin:0 0 8px;font-size:16px}h3{margin:20px 0 0;font-size:14px}p{margin:0 0 8px}a{color:var(--accent)}.note{color:var(--muted);font-size:12px}' +
        'select{max-width:100%}select,input[type=text],button{height:36px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--raised);color:inherit;font:inherit}' +
        'button{cursor:pointer}button.primary{background:var(--action);border-color:var(--action);color:#f5f8ff;font-weight:600}button.small{height:30px;padding:0 10px}button:disabled{opacity:.5;cursor:default}' +
        'input[role=switch]{-webkit-appearance:none;appearance:none;width:40px;height:24px;margin:0;border:1px solid var(--border);border-radius:99px;background:var(--raised);position:relative;flex-shrink:0;cursor:pointer;vertical-align:middle}' +
        'input[role=switch]:before{content:"";position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:var(--muted);transition:transform .12s}' +
        'input[role=switch]:checked{background:var(--action);border-color:var(--accent)}input[role=switch]:checked:before{transform:translateX(16px);background:#f5f8ff}' +
        'input:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}@media (prefers-reduced-motion:reduce){input[role=switch]:before{transition:none}}' +
        '.switch{display:flex;align-items:center;gap:12px;margin:12px 0 0;cursor:pointer;width:max-content;max-width:100%}' +
        '.field{display:flex;flex-direction:column;gap:4px;margin:12px 0 0;max-width:360px}.field span{color:var(--muted);font-size:12px}' +
        '.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0 0}.row input[type=text]{flex:1;min-width:180px}.row .switch{margin:0}' +
        '.wide{overflow-x:auto;margin-top:12px}table{border-collapse:collapse;width:100%}td,th{padding:6px;border-top:1px solid var(--border);text-align:left;vertical-align:middle}' +
        'th{color:var(--muted);font-size:12px;font-weight:600;border-top:0}#tb input[type=text]{width:100%;min-width:140px}#tb td:nth-child(2),#tb td:nth-child(5),#tb td:last-child{white-space:nowrap}' +
        '.muted{color:var(--muted)}.err{color:var(--danger)}.ok{color:var(--ok)}.msg{min-height:1.5em;margin:12px 0 0;font-size:12px}' +
        '.mono{font-family:ui-monospace,Menlo,monospace;font-size:12px}#log{max-height:480px;overflow:auto;border:1px solid var(--border);border-radius:8px;margin-top:12px}' +
        '#log td,#log th{white-space:nowrap;padding:4px 8px}#log td.i{white-space:normal;min-width:200px}#lt th{position:sticky;top:0;z-index:1;background:var(--surface)}' +
        '.in{color:var(--ok)}.out{color:var(--accent)}.sent{color:var(--sent)}.status{opacity:.6}.bus{color:var(--bus)}</style></head><body>' +
        '<div class="panel"><h2>Inputs</h2>' +
        '<p class="note">HDMI-CEC devices from the TV\'s Anynet+ list, then HDMI ports without CEC. The switch puts a row on the Control center card "Inputs", the arrows set the order. Turn the card on in Vetro UI &rarr; Launcher &rarr; Control center.</p>' +
        '<div class="wide"><table id="tb"><tr><td class="muted">Reading the TV&hellip;</td></tr></table></div>' +
        '<h3>Devices without CEC</h3>' +
        '<p class="note">For a source that does not speak CEC behind a CEC switch or soundbar, such as a PC. OK on its row switches the TV to the address\'s HDMI port and sends &lt;Set Stream Path&gt; to the address, so the switch selects that input. ' +
        'The address is the TV\'s HDMI port, then the input on each device on the way (3.1.1.0). A CEC device on the same switch shows its own address in the log (Report Physical Address): only the switch\'s digit differs.</p>' +
        '<div class="row"><input type="text" id="mname" aria-label="Name" placeholder="Name, e.g. PC" maxlength="40" style="flex:1 1 140px;min-width:120px">' +
        '<input type="text" id="maddr" class="mono" aria-label="Physical address" placeholder="e.g. 3.1.1.0" maxlength="7" style="flex:0 1 150px;min-width:110px"><button id="madd">Add</button></div>' +
        '<h3>Card options</h3>' +
        '<label class="field"><span>Right side of a row</span><select id="val"><option value="port">HDMI port, or active</option><option value="active">only "active"</option><option value="none">nothing</option></select></label>' +
        '<label class="switch"><input type="checkbox" role="switch" id="audio"><span>Show audio systems (soundbar, receiver)</span></label>' +
        '<label class="switch"><input type="checkbox" role="switch" id="tvr"><span>A "TV" row (the TV tuner)</span></label>' +
        '<label class="switch"><input type="checkbox" role="switch" id="unp"><span>Show HDMI ports with nothing plugged in</span></label>' +
        '<label class="switch"><input type="checkbox" role="switch" id="rem"><span>Remember CEC devices the TV saw once (keeps a sleeping device\'s row)</span></label>' +
        '<label class="switch"><input type="checkbox" role="switch" id="fb"><span>When the TV refuses a CEC device, switch to its HDMI port</span></label>' +
        '<div class="row"><button id="save" class="primary">Save</button><button id="re">Read again</button></div><p id="msg" class="msg" aria-live="polite"></p></div>' +
        '<div class="panel"><h2>Send a frame</h2>' +
        '<p class="note">Goes on the HDMI-CEC bus as typed, source address included.</p>' +
        '<div class="row"><select id="pre" aria-label="Examples"><option value="">Examples&hellip;</option></select>' +
        '<input type="text" id="frm" class="mono" aria-label="Frame" placeholder="Header and data, e.g. 08:8F (TV asks Playback 2 for its power status)">' +
        '<button id="snd" class="primary">Send</button></div><p id="smsg" class="msg" aria-live="polite"></p></div>' +
        '<div class="panel"><h2>HDMI-CEC log</h2>' +
        '<p class="note">The TV\'s own view (frames for the TV and broadcasts, read from its CEC service) and, from a CEC sniffer, the whole bus including frames between other devices. The log runs while this page is open.</p>' +
        '<div class="row"><select id="mode" aria-label="Source"><option value="both">TV and whole bus</option><option value="bus">Whole bus (CEC sniffer)</option><option value="tv">TV only</option></select>' +
        '<label class="switch"><input type="checkbox" role="switch" id="np" checked><span>Hide polls</span></label>' +
        '<button id="cap" class="primary">Start log</button><button id="clr">Clear view</button></div><p id="cst" class="msg muted" aria-live="polite"></p>' +
        '<div class="row"><span class="muted">CEC sniffer</span><input type="text" id="tap" class="mono" aria-label="CEC sniffer address" placeholder="http://address-of-the-sniffer (empty: none)"><button id="tsave">Save</button></div>' +
        '<p class="note" style="margin-top:8px">A device on the CEC line that hears every frame and serves <span class="mono">GET /api/cec/log</span> (read only). Project: ' +
        '<a href="https://github.com/sSpeaker/ugreen-switch-cec" target="_blank" rel="noopener">github.com/sSpeaker/ugreen-switch-cec</a></p>' +
        '<div id="log"><table class="mono" id="lt"><tr><th>Time</th><th></th><th>From</th><th>To</th><th>Message</th><th>Details</th><th>Bytes</th></tr></table></div></div>' +
        '<script>' +
        'var C={hide:[],labels:{}},L=[],N={},off=0,boff=0,cap=false,timer=null;function $(i){return document.getElementById(i)}' +
        'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}' +
        'function j(r){if(!r.ok)return r.json().then(function(d){throw new Error(d.error||d.note||"HTTP "+r.status)},function(){throw new Error("HTTP "+r.status)});return r.json()}' +
        'function post(p,b){return fetch(p,{method:"POST",headers:{"Content-Type":"text/plain"},body:JSON.stringify(b||{})}).then(j)}' +
        'var LA=["TV","Recorder 1","Recorder 2","Tuner 1","Playback 1","Audio system","Tuner 2","Tuner 3","Playback 2","Recorder 3","Tuner 4","Playback 3","Backup 1","Backup 2","Specific","Broadcast"];' +
        'function who(a){return a==null?"":(N[a]||LA[a])+" ("+a.toString(16).toUpperCase()+")"}' +
        // inputs
        'function collect(){[].forEach.call(document.querySelectorAll("input[data-k]"),function(b){var k=L[+b.getAttribute("data-k")].key,i=C.hide.indexOf(k);if(!b.checked&&i<0)C.hide.push(k);if(b.checked&&i>=0)C.hide.splice(i,1)});' +
        '[].forEach.call(document.querySelectorAll("input[data-l]"),function(b){var k=L[+b.getAttribute("data-l")].key,v=b.value.trim();if(v)C.labels[k]=v;else delete C.labels[k]})}' +
        'function state(x){if(x.active)return "active";if(!x.present)return x.kind==="hdmi"?"unplugged":"not seen (remembered)";return ""}' +
        'function where(x){if(x.kind==="manual")return "by hand, "+x.addr;return x.kind==="tv"?"TV tuner":(x.kind==="hdmi"?"direct":"CEC")+(x.port?", HDMI "+x.port:"")+(x.kind==="cec"&&x.addr?", "+x.addr:"")}' +
        'function render(){var h="<tr><th>On card</th><th>Order</th><th>Input</th><th>Name on the card</th><th>Where</th><th></th></tr>";' +
        'L.forEach(function(x,k){var hid=C.hide.indexOf(x.key)>=0||C.hide.indexOf(x.name)>=0;h+="<tr><td><input type=checkbox role=switch aria-label=\\"On the card\\" data-k="+k+(hid?"":" checked")+"></td>"+' +
        '"<td><button class=small aria-label=Up data-u="+k+(k?"":" disabled")+">\\u2191</button> <button class=small aria-label=Down data-d="+k+(k<L.length-1?"":" disabled")+">\\u2193</button></td>"+' +
        '"<td>"+esc(x.name)+(state(x)?" <span class=muted>("+esc(state(x))+")</span>":"")+"</td>"+' +
        '"<td><input type=text data-l="+k+" placeholder=\\""+esc(x.name)+"\\" value=\\""+esc(C.labels[x.key]||"")+"\\"></td><td class=muted>"+where(x)+"</td>"+' +
        '"<td><button class=small data-o="+k+">Open</button>"+(x.kind==="cec"&&!x.present?" <button class=small data-f="+k+">Forget</button>":"")+(x.kind==="manual"?" <button class=small data-x="+k+">Remove</button>":"")+"</td></tr>"});' +
        'if(!L.length)h="<tr><td class=muted>No inputs</td></tr>";$("tb").innerHTML=h}' +
        'function list(){$("msg").textContent="";fetch("devices").then(j).then(function(d){' +
        'if(d.error){$("tb").innerHTML="<tr><td class=err>"+esc(d.error)+"</td></tr>";return}L=d.items;N=d.names||N;fillPresets();render()})["catch"](function(e){$("tb").innerHTML="<tr><td class=err>"+esc(e.message)+"</td></tr>"})}' +
        'function move(k,by){collect();var t=L[k];L[k]=L[k+by];L[k+by]=t;render();$("msg").textContent="Order changed: Save to keep it"}' +
        'document.addEventListener("click",function(e){var a=e.target.getAttribute.bind(e.target);' +
        'if(a("data-u")!==null){move(+a("data-u"),-1);return}if(a("data-d")!==null){move(+a("data-d"),1);return}' +
        'if(a("data-f")!==null){post("config",{forget:L[+a("data-f")].key}).then(function(c){C=c;list()});return}' +
        'if(a("data-x")!==null){post("config",{removeManual:L[+a("data-x")].key}).then(function(c){C=c;list()});return}' +
        'var k=a("data-o");if(k===null)return;$("msg").textContent="Switching\\u2026";' +
        'post("open",{key:L[+k].key}).then(function(r){$("msg").innerHTML=r.ok?"<span class=ok>Done</span>":"<span class=err>"+esc(r.note||"Failed")+"</span>";setTimeout(list,2000)})});' +
        '$("re").onclick=list;' +
        '$("madd").onclick=function(){post("config",{addManual:{name:$("mname").value,addr:$("maddr").value}}).then(function(c){C=c;$("mname").value="";$("maddr").value="";list();$("msg").innerHTML="<span class=ok>Added</span>"})["catch"](function(e){$("msg").innerHTML="<span class=err>"+esc(e.message)+"</span>"})};' +
        '$("save").onclick=function(){collect();' +
        'post("config",{audio:$("audio").checked,hide:C.hide,labels:C.labels,order:L.map(function(x){return x.key}),value:$("val").value,' +
        'tvRow:$("tvr").checked,unplugged:$("unp").checked,remember:$("rem").checked,fallback:$("fb").checked}).then(function(c){C=c;list();$("msg").innerHTML="<span class=ok>Saved</span>"})["catch"](function(e){$("msg").innerHTML="<span class=err>"+esc(e.message)+"</span>"})};' +
        // cec log
        'var ARROW={"in":"\\u2190 in","out":"\\u2192 out","sent":"\\u2192 sent","status":"\\u2713","bus":"\\u2194 sniffer"};' +
        'function mode(){return $("mode").value}' +
        'function addRows(es){var t=$("lt"),box=$("log"),atEnd=box.scrollTop+box.clientHeight>=box.scrollHeight-8,m=mode();es.forEach(function(e){' +
        'if(m==="tv"&&e.dir==="bus")return;if(m==="bus"&&e.dir!=="bus"&&e.dir!=="sent")return;if($("np").checked&&e.name==="Poll")return;var r=t.insertRow(-1);r.className=e.dir;' +
        'r.innerHTML="<td>"+esc(e.time)+"</td><td>"+(ARROW[e.dir]||"")+"</td><td>"+esc(who(e.from))+"</td><td>"+esc(who(e.to))+"</td><td>"+esc(e.name)+"</td><td class=i>"+esc(e.info)+"</td><td>"+esc(e.hex||e.raw)+"</td>"});' +
        'while(t.rows.length>1501)t.deleteRow(1);if(atEnd)box.scrollTop=box.scrollHeight}' +
        'var polling=false;function poll(){if(polling)return;polling=true;fetch("cec/log?from="+off+"&bus="+boff+"&tap="+(mode()==="tv"?0:1)).then(j).then(function(d){if(d.reset)clearRows();off=d.next;boff=d.busNext||boff;N=d.names||N;addRows(d.entries);' +
        'var st=[];if(mode()!=="bus")st.push(d.error?"<span class=err>TV: "+esc(d.error)+"</span>":(d.running?"<span class=ok>TV: logging</span>":(cap?"TV: starting\\u2026":"TV: stopped")));' +
        'if(mode()!=="tv")st.push(d.busError?"<span class=err>"+esc(d.busError)+"</span>":(cap?"<span class=ok>sniffer: logging</span>":"sniffer: stopped"));$("cst").innerHTML=st.join(" \\u00b7 ");polling=false})["catch"](function(e){polling=false;$("cst").innerHTML="<span class=err>"+esc(e.message)+"</span>"})}' +
        'function clearRows(){var t=$("lt");while(t.rows.length>1)t.deleteRow(1)}' +
        'function setCap(on){cap=on;$("cap").textContent=on?"Stop log":"Start log";if(timer){clearInterval(timer);timer=null}if(on){timer=setInterval(poll,1000);poll()}}' +
        '$("cap").onclick=function(){if(cap){post("cec/stop").then(function(){setCap(false);poll()})}else{post("cec/start",{tv:mode()!=="bus"}).then(function(r){if(!r.ok)throw new Error(r.note||"failed");if(typeof r.from==="number")off=r.from;setCap(true)})["catch"](function(e){$("cst").innerHTML="<span class=err>"+esc(e.message)+"</span>"})}};' +
        '$("clr").onclick=clearRows;' +
        '$("mode").onchange=function(){if(cap){post("cec/start",{tv:mode()!=="bus"})}};' +
        '$("tsave").onclick=function(){post("config",{bus:$("tap").value}).then(function(c){if(c.error)throw new Error(c.error);C=c;$("cst").innerHTML="<span class=ok>CEC sniffer saved</span>"})["catch"](function(e){$("cst").innerHTML="<span class=err>"+esc(e.message)+"</span>"})};' +
        // sender
        'function fillPresets(){var p=[["0F:85","Request Active Source (broadcast)"]];Object.keys(N).forEach(function(a){a=+a;if(a===0||a>14)return;var h="0"+a.toString(16).toUpperCase(),n=N[a];' +
        'p.push([h+":8F",n+": give power status"],[h+":46",n+": give OSD name"],[h+":83",n+": give physical address"],[h+":44:72;"+h+":45",n+": press red (F2), release"],[h+":44:09;"+h+":45",n+": press Root Menu, release"])});' +
        'var s=$("pre");s.innerHTML="<option value=\\"\\">Examples\\u2026</option>"+p.map(function(x){return "<option value=\\""+x[0]+"\\">"+esc(x[1])+" \\u2014 "+x[0]+"</option>"}).join("")}' +
        '$("pre").onchange=function(){if(this.value)$("frm").value=this.value};' +
        '$("snd").onclick=function(){var fs=$("frm").value.split(";").map(function(s){return s.trim()}).filter(Boolean);if(!fs.length)return;$("smsg").textContent="Sending\\u2026";' +
        'var i=0;(function next(){if(i>=fs.length){$("smsg").innerHTML="<span class=ok>Sent "+fs.length+" frame"+(fs.length>1?"s":"")+"</span>";if(cap)poll();return}' +
        'post("cec/send",{frame:fs[i++]}).then(function(r){if(!r.ok)throw new Error(r.note||"failed");setTimeout(next,150)})["catch"](function(e){$("smsg").innerHTML="<span class=err>"+esc(e.message)+"</span>"})})()};' +
        'fetch("config").then(j).then(function(c){C=c;$("audio").checked=c.audio;$("tap").value=c.bus||"";$("val").value=c.value||"port";' +
        '$("tvr").checked=!!c.tvRow;$("unp").checked=!!c.unplugged;$("rem").checked=c.remember!==false;$("fb").checked=c.fallback!==false;list()});' +
        'window.addEventListener("pagehide",function(){if(cap)navigator.sendBeacon&&navigator.sendBeacon("cec/stop")});' +
        '</script></body></html>';

    function json(res, body, code) {
        res.writeHead(code || 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
    }

    function readJson(req) {
        return new Promise(function (resolve, reject) {
            var s = '', over = 0;
            req.setEncoding('utf8');
            // Too large: the rest is read and dropped, so the 400 still reaches the browser (a destroyed socket gave it no
            // answer), up to 1 MB more; past that the connection is closed.
            req.on('data', function (d) {
                if (over) { over += d.length; if (over > 1048576) req.destroy(); return; }
                s += d;
                if (s.length > 16384) { over = s.length; s = ''; reject(new Error('Body too large')); }
            });
            req.on('end', function () { if (over) return; try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(new Error('Invalid JSON')); } });
            req.on('error', reject);
        });
    }

    function query(req, name) {
        var m = new RegExp('[?&]' + name + '=([^&]*)').exec(req.url || '');
        try { return m ? decodeURIComponent(m[1]) : null; } catch (e) { return null; }   // a stray % is no value
    }

    return {
        start: function () {
            load();
            try { installTool(); } catch (e) { sniff.error = 'Could not write cecspy: ' + e.message; }
        },
        stop: function () { cache = null; runs++; stopSniffer(); },
        status: function () {
            return {
                inputs: cache ? items(cache).map(function (it) { return it.label; }).join(', ') : 'not read yet',
                lastOpen: last.at ? (last.ok ? 'ok: ' : 'failed: ') + last.note : 'none',
                cecLog: sniff.wanted ? (sniff.running ? 'running' : 'starting') : 'off'
            };
        },
        card: card,
        cardSelect: cardSelect,
        route: function (req, res, sub) {
            if (sub === 'ui' && req.method === 'GET') {
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
                res.end(PAGE);
                return true;
            }
            if (sub === 'devices' && req.method === 'GET') {
                if (cache) cache.at = 0;
                read().then(function (l) {
                    // the dashboard lists every input, audio systems only when switched on
                    json(res, { items: items(l).map(function (it) { return { key: it.key, kind: it.kind, name: it.name, port: it.port, addr: it.addr || null, active: it.active, present: it.present }; }),
                        names: addressNames() });
                }, function (e) { json(res, { error: e.message }); });
                return true;
            }
            if (sub === 'config' && req.method === 'GET') { json(res, cfg); return true; }
            if (sub === 'config' && req.method === 'POST') {
                readJson(req).then(function (b) {
                    var c = ctx.config.get() || {};
                    if (typeof b.audio === 'boolean') c.audio = b.audio;
                    ['tvRow', 'unplugged', 'remember', 'fallback'].forEach(function (k) { if (typeof b[k] === 'boolean') c[k] = b[k]; });
                    if (VALUE_MODES.indexOf(b.value) >= 0) c.value = b.value;
                    if (Array.isArray(b.order)) c.order = b.order.filter(function (s) { return typeof s === 'string' && s.length <= 48; }).slice(0, 30);
                    if (typeof b.forget === 'string' && c.known && c.known[b.forget]) delete c.known[b.forget];
                    if (b.remember === false) c.known = {};
                    if (b.addManual && typeof b.addManual === 'object') {
                        var name = typeof b.addManual.name === 'string' ? b.addManual.name.trim() : '', pa = physAddr(b.addManual.addr);
                        var manual = manualList(c.manual);
                        if (!name) throw new Error('Give the device a name');
                        if (!pa) throw new Error('Physical address: the TV\'s HDMI port (1-4), then the input on each device on the way, e.g. 3.1.1.0');
                        if (manual.some(function (m) { return m.addr === pa.text; })) throw new Error(pa.text + ' is already on the list');
                        if (manual.length >= MAX_MANUAL) throw new Error('At most ' + MAX_MANUAL + ' devices added by hand');
                        manual.push({ name: name.slice(0, 40), addr: pa.text });
                        c.manual = manual;
                    }
                    if (typeof b.removeManual === 'string') {
                        c.manual = manualList(c.manual).filter(function (m) { return 'man:' + m.addr !== b.removeManual; });
                    }
                    if (typeof b.bus === 'string') {
                        var u = snifferAddress(b.bus);
                        if (u === null) throw new Error('CEC sniffer: http:// with a private address (10.x, 172.16-31.x, 192.168.x) or a .local name, and an optional port');
                        c.bus = u;
                    }
                    if (Array.isArray(b.hide)) c.hide = b.hide.filter(function (s) { return typeof s === 'string' && s.length <= 48; }).slice(0, 30);
                    if (b.labels && typeof b.labels === 'object') {
                        var labels = {};
                        Object.keys(b.labels).slice(0, 30).forEach(function (k) {
                            if (k.length <= 48 && typeof b.labels[k] === 'string' && b.labels[k].trim()) labels[k] = b.labels[k].trim().slice(0, 40);
                        });
                        c.labels = labels;
                    }
                    ctx.config.set(c);
                    load();
                    json(res, cfg);
                }).catch(function (e) { json(res, { error: e.message }, 400); });
                return true;
            }
            if (sub === 'open' && req.method === 'POST') {
                readJson(req).then(function (b) {
                    var key = typeof b.key === 'string' ? b.key : '';
                    picks++;
                    var away = key.indexOf('cec:') === 0 && shownOther(key);
                    if (key.indexOf('man:') !== 0) man.key = null;
                    var m = /^hdmi([1-4])$/.exec(key);
                    if (m) return openPort(+m[1], cfg.labels[key]);
                    if (key === 'tv') return openTv();
                    if (key.indexOf('man:') === 0) {
                        var md = cfg.manual.filter(function (m) { return 'man:' + m.addr === key; })[0];
                        return md ? openManual(md.addr, cfg.labels[key] || md.name) : { ok: false, note: 'Unknown input' };
                    }
                    if (key.indexOf('cec:') === 0 && key.length > 4 && key.length <= 48) {
                        var kd = cfg.known[key], cd = cache && cache.devices.filter(function (d) { return 'cec:' + d.name === key; })[0];
                        return connect(key.slice(4), cfg.labels[key], (cd && cd.port) || (kd && kd.port), away);
                    }
                    return { ok: false, note: 'Unknown input' };
                }).then(function (r) { json(res, r); }, function (e) { json(res, { ok: false, note: e.message }, 400); });
                return true;
            }
            if (sub === 'cec/start' && req.method === 'POST') {
                readJson(req).then(function (b) {
                    if (b.tv === false) { stopSniffer(); sniff.wanted = false; return { ok: true, state: 'bus only', from: logSize() }; }
                    return startSniffer();
                }).then(function (r) { json(res, r); }, function (e) { sniff.error = e.message; json(res, { ok: false, note: e.message }); });
                return true;
            }
            if (sub === 'cec/stop' && req.method === 'POST') { stopSniffer(); json(res, { ok: true }); return true; }
            if (sub === 'cec/log' && req.method === 'GET') {
                if (sniff.wanted) keepAlive();
                try { keepSniffer(); } catch (e) { sniff.error = 'Could not write cecspy: ' + e.message; }
                var from = parseInt(query(req, 'from') || '0', 10);
                var bfrom = parseInt(query(req, 'bus') || '0', 10);
                var withBus = query(req, 'tap') !== '0';
                (withBus ? fetchBus() : Promise.resolve()).then(function () {
                    var r = readLog(from >= 0 ? from : 0);
                    if (withBus && bus.offset !== null) {
                        if (bfrom > bus.seq) bfrom = 0;   // the Shard restarted
                        r.entries = r.entries.concat(busSince(bfrom >= 0 ? bfrom : 0));
                        r.entries.sort(function (a, b) { return a.time < b.time ? -1 : a.time > b.time ? 1 : 0; });
                    }
                    r.busNext = bus.seq;
                    r.busError = withBus ? bus.error : null;
                    r.running = sniff.running && sniff.wanted;
                    r.error = sniff.error;
                    r.names = addressNames();
                    json(res, r);
                }).catch(function (e) { json(res, { error: e.message }, 500); });
                return true;
            }
            if (sub === 'cec/send' && req.method === 'POST') {
                readJson(req).then(function (b) {
                    var bytes = parseFrame(b.frame);
                    if (!bytes) return { ok: false, note: 'A frame is 1 to 16 bytes of hex, header first (e.g. 08:8F)' };
                    return sendFrame(bytes);
                }).then(function (r) { json(res, r); }, function (e) { json(res, { ok: false, note: e.message }); });
                return true;
            }
            return false;
        }
    };
};

// Pure helpers, for tests/anynet.test.cjs.
module.exports.internals = { parseIs: parseIs, parseIi: parseIi, parseSiii: parseSiii, parseList: parseList, directPorts: directPorts,
    parseFrame: parseFrame, snifferAddress: snifferAddress, manualShown: manualShown, learnAddr: learnAddr, under: under, receiverInUse: receiverInUse, keepNewest: keepNewest, physAddr: physAddr, manualList: manualList,
    tookOver: tookOver, remembered: remembered, pathScript: pathScript, HOLD_MS: HOLD_MS };
