'use strict';
// Vetro Shard: the TV's inputs as a Control center card, plus an HDMI-CEC log and sender.
//  - HDMI-CEC devices from Samsung's own Anynet+ list (hdmicec-service over D-Bus, org.tizen.tv.HdmiCec), including
//    devices behind a soundbar or an HDMI switch. OK calls ConnectToDevice(name): the TV sends <Set Stream Path>,
//    the device wakes up, a CEC-aware switch on the way follows, and the TV changes to that input.
//  - HDMI ports with something plugged in but no CEC device on them (from Samsung's source cache). OK presses the
//    port's own source key, as Vetro does for TV inputs.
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
    var r = { devices: [], active: null, ports: {}, cache: null, current: null };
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
        }
    });
    return r;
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

// "08:8F", "08 8f", "088f" -> [0x08, 0x8F]; null when it is not 1-16 bytes of hex.
function parseFrame(text) {
    var t = String(text || '').replace(/[\s:,-]/g, '');
    if (!/^([0-9a-fA-F]{2}){1,16}$/.test(t)) return null;
    var bytes = [];
    for (var i = 0; i < t.length; i += 2) bytes.push(parseInt(t.substr(i, 2), 16));
    return bytes;
}

module.exports = function (ctx) {
    var VALUE_MODES = ['port', 'active', 'none'];
    var cfg = { audio: false, hide: [], labels: {}, bus: DEFAULT_BUS, order: [], value: 'port', tvRow: false, unplugged: false, remember: true, fallback: true, known: {} };
    var cache = null;          // last parsed read, with .at
    var reading = null;        // shared in-flight read
    var rowAction = {};        // row id -> { kind: 'cec', name } | { kind: 'hdmi', port }
    var last = { at: 0, ok: null, note: '' };

    var TOOL_DIR = ctx.dir + '/tool', DLL = TOOL_DIR + '/cecspy.dll';
    var LOG = ctx.dir + '/cec.log', KEEP = ctx.dir + '/cec.keepalive';
    var sniff = { wanted: false, running: false, error: null, startedAt: 0 };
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
            known: c.known && typeof c.known === 'object' ? c.known : {}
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
            var k = 'cec:' + d.name, old = known[k];
            if (!old || old.type !== d.type || old.port !== d.port) { known[k] = { name: d.name, type: d.type, port: d.port, at: now }; changed = true; }
        });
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
        reading = exec(listScript(), 15000).then(function (out) {
            var l = parseList(out);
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
        l.devices.forEach(function (d) {
            if (/^TV\b/.test(d.type)) return;
            if (d.port) cecPorts[d.port] = true;
            if (!cfg.audio && /AUDIO_SYSTEM/.test(d.type)) return;
            seen['cec:' + d.name] = true;
            list.push({ key: 'cec:' + d.name, kind: 'cec', name: d.name, type: d.type, port: d.port, active: d.name === l.active, present: true });
        });
        if (cfg.remember) Object.keys(cfg.known).forEach(function (k) {
            var d = cfg.known[k];
            if (!d || seen[k] || typeof d.name !== 'string') return;
            if (d.port) cecPorts[d.port] = true;
            if (!cfg.audio && /AUDIO_SYSTEM/.test(d.type)) return;
            list.push({ key: k, kind: 'cec', name: d.name, type: d.type || '', port: d.port || null, active: false, present: false });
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
            var id = it.kind === 'hdmi' ? 'hdmi' + it.port : it.kind === 'tv' ? 'tv' : 'dev' + Object.keys(rowAction).length;
            rowAction[id] = it.kind === 'cec' ? { kind: 'cec', name: it.name, label: it.label, port: it.port } : { kind: it.kind, port: it.port, name: it.label };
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

    // ConnectToDevice; when the TV refuses (it does not know the device now) and fallback is on, the device's HDMI port.
    function connect(name, label, port) {
        return exec(BUSCTL + ' ConnectToDevice s ' + shq(name) + ' 2>&1', 10000).then(function (out) {
            var o = out.trim();
            if (/^i 1$/.test(o) || !cfg.fallback || !(port >= 1 && port <= 4)) return done(/^i 1$/.test(o), label || name, o.slice(0, 40));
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

    function run(a) { return a.kind === 'hdmi' ? openPort(a.port, a.name) : a.kind === 'tv' ? openTv() : connect(a.name, a.label, a.port); }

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
        sniff.startedAt = Date.now();
        return exec(script, 10000).then(function (out) { return { ok: true, state: out.trim() }; });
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
    var PAGE = '<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">' +
        '<style>body{font:15px system-ui,sans-serif;margin:20px;max-width:980px}' +
        'table{border-collapse:collapse;width:100%;margin:8px 0}td,th{padding:5px 6px;border-bottom:1px solid #8884;text-align:left;vertical-align:top}' +
        'input[type=text]{width:100%;box-sizing:border-box;padding:4px}' +
        'button,select{padding:6px 12px;margin:4px 4px 4px 0}label{display:block;margin:8px 0}.muted{opacity:.7}.err{color:#d33}.ok{color:#2a2}' +
        '.mono{font-family:ui-monospace,Menlo,monospace;font-size:13px}#log{max-height:480px;overflow:auto;border:1px solid #8884}' +
        '#log td{white-space:nowrap}#log td.i{white-space:normal}.in{color:#3a7}.out{color:#38c}.sent{color:#c70}.status{opacity:.6}.bus{color:#a5c}' +
        '.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.row input[type=text]{flex:1;min-width:180px;width:auto}</style></head><body>' +
        '<h2>Inputs</h2>' +
        '<p class="muted">HDMI-CEC devices from the TV\'s Anynet+ list, then HDMI ports without CEC. Arrows set the order, the box puts a row on the card. The Control center card "Inputs" shows the ticked rows; switch the card on in Vetro UI &rarr; Launcher &rarr; Control center.</p>' +
        '<table id="tb"><tr><td class="muted">Reading the TV&hellip;</td></tr></table>' +
        '<h3>Card options</h3>' +
        '<label>Right side of a row <select id="val"><option value="port">HDMI port, or active</option><option value="active">only "active"</option><option value="none">nothing</option></select></label>' +
        '<label><input type="checkbox" id="audio"> Show audio systems (soundbar, receiver)</label>' +
        '<label><input type="checkbox" id="tvr"> A "TV" row (the TV tuner)</label>' +
        '<label><input type="checkbox" id="unp"> Show HDMI ports with nothing plugged in</label>' +
        '<label><input type="checkbox" id="rem"> Remember CEC devices the TV saw once (keeps a sleeping device\'s row)</label>' +
        '<label><input type="checkbox" id="fb"> When the TV refuses a CEC device, switch to its HDMI port</label>' +
        '<p><button id="save">Save</button> <button id="re">Read again</button> <span id="msg"></span></p>' +
        '<h2>HDMI-CEC</h2>' +
        '<p class="muted">The TV\'s own view (frames for the TV and broadcasts, read from its CEC service) and, from a CEC sniffer, the whole bus including frames between other devices. The log runs while this page is open.</p>' +
        '<h3>Send a frame</h3>' +
        '<div class="row"><select id="pre"><option value="">Examples&hellip;</option></select>' +
        '<input type="text" id="frm" class="mono" placeholder="Header and data, e.g. 08:8F (TV asks Playback 2 for its power status)">' +
        '<button id="snd">Send</button></div><p id="smsg" class="muted"></p>' +
        '<h3>Log</h3>' +
        '<div class="row"><select id="mode"><option value="both">TV and whole bus</option><option value="bus">Whole bus (CEC sniffer)</option><option value="tv">TV only</option></select>' +
        '<label style="margin:0"><input type="checkbox" id="np" checked> Hide polls</label>' +
        '<button id="cap">Start log</button><button id="clr">Clear view</button><span id="cst" class="muted"></span></div>' +
        '<div class="row"><span class="muted">CEC sniffer</span><input type="text" id="tap" class="mono" placeholder="http://address-of-the-sniffer (empty: none)"><button id="tsave">Save</button></div>' +
        '<p class="muted">A device on the CEC line that hears every frame and serves <span class="mono">GET /api/cec/log</span> (read only). Project: ' +
        '<a href="https://github.com/sSpeaker/ugreen-switch-cec" target="_blank" rel="noopener">github.com/sSpeaker/ugreen-switch-cec</a></p>' +
        '<div id="log"><table class="mono" id="lt"><tr><th>Time</th><th></th><th>From</th><th>To</th><th>Message</th><th>Details</th><th>Bytes</th></tr></table></div>' +
        '<script>' +
        'var C={hide:[],labels:{}},L=[],N={},off=0,boff=0,cap=false,timer=null;function $(i){return document.getElementById(i)}' +
        'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}' +
        'function j(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json()}' +
        'function post(p,b){return fetch(p,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b||{})}).then(j)}' +
        'var LA=["TV","Recorder 1","Recorder 2","Tuner 1","Playback 1","Audio system","Tuner 2","Tuner 3","Playback 2","Recorder 3","Tuner 4","Playback 3","Backup 1","Backup 2","Specific","Broadcast"];' +
        'function who(a){return a==null?"":(N[a]||LA[a])+" ("+a.toString(16).toUpperCase()+")"}' +
        // inputs
        'function collect(){[].forEach.call(document.querySelectorAll("input[data-k]"),function(b){var k=L[+b.getAttribute("data-k")].key,i=C.hide.indexOf(k);if(!b.checked&&i<0)C.hide.push(k);if(b.checked&&i>=0)C.hide.splice(i,1)});' +
        '[].forEach.call(document.querySelectorAll("input[data-l]"),function(b){var k=L[+b.getAttribute("data-l")].key,v=b.value.trim();if(v)C.labels[k]=v;else delete C.labels[k]})}' +
        'function state(x){if(x.active)return "active";if(!x.present)return x.kind==="hdmi"?"unplugged":"not seen (remembered)";return ""}' +
        'function where(x){return x.kind==="tv"?"TV tuner":(x.kind==="hdmi"?"direct":"CEC")+(x.port?", HDMI "+x.port:"")}' +
        'function render(){var h="<tr><th>Card</th><th>Order</th><th>Input</th><th>Name on the card</th><th>Where</th><th></th></tr>";' +
        'L.forEach(function(x,k){var hid=C.hide.indexOf(x.key)>=0||C.hide.indexOf(x.name)>=0;h+="<tr><td><input type=checkbox data-k="+k+(hid?"":" checked")+"></td>"+' +
        '"<td><button data-u="+k+(k?"":" disabled")+">\\u2191</button><button data-d="+k+(k<L.length-1?"":" disabled")+">\\u2193</button></td>"+' +
        '"<td>"+esc(x.name)+(state(x)?" <span class=muted>("+esc(state(x))+")</span>":"")+"</td>"+' +
        '"<td><input type=text data-l="+k+" placeholder=\\""+esc(x.name)+"\\" value=\\""+esc(C.labels[x.key]||"")+"\\"></td><td class=muted>"+where(x)+"</td>"+' +
        '"<td><button data-o="+k+">Open</button>"+(x.kind==="cec"&&!x.present?"<button data-f="+k+">Forget</button>":"")+"</td></tr>"});' +
        'if(!L.length)h="<tr><td class=muted>No inputs</td></tr>";$("tb").innerHTML=h}' +
        'function list(){$("msg").textContent="";fetch("devices").then(j).then(function(d){' +
        'if(d.error){$("tb").innerHTML="<tr><td class=err>"+esc(d.error)+"</td></tr>";return}L=d.items;N=d.names||N;fillPresets();render()})["catch"](function(e){$("tb").innerHTML="<tr><td class=err>"+esc(e.message)+"</td></tr>"})}' +
        'function move(k,by){collect();var t=L[k];L[k]=L[k+by];L[k+by]=t;render();$("msg").textContent="Order changed: Save to keep it"}' +
        'document.addEventListener("click",function(e){var a=e.target.getAttribute.bind(e.target);' +
        'if(a("data-u")!==null){move(+a("data-u"),-1);return}if(a("data-d")!==null){move(+a("data-d"),1);return}' +
        'if(a("data-f")!==null){post("config",{forget:L[+a("data-f")].key}).then(function(c){C=c;list()});return}' +
        'var k=a("data-o");if(k===null)return;$("msg").textContent="Switching\\u2026";' +
        'post("open",{key:L[+k].key}).then(function(r){$("msg").innerHTML=r.ok?"<span class=ok>Done</span>":"<span class=err>"+esc(r.note||"Failed")+"</span>";setTimeout(list,2000)})});' +
        '$("re").onclick=list;' +
        '$("save").onclick=function(){collect();' +
        'post("config",{audio:$("audio").checked,hide:C.hide,labels:C.labels,order:L.map(function(x){return x.key}),value:$("val").value,' +
        'tvRow:$("tvr").checked,unplugged:$("unp").checked,remember:$("rem").checked,fallback:$("fb").checked}).then(function(c){C=c;$("msg").innerHTML="<span class=ok>Saved</span>";list()})["catch"](function(e){$("msg").innerHTML="<span class=err>"+esc(e.message)+"</span>"})};' +
        // cec log
        'var ARROW={"in":"\\u2190 in","out":"\\u2192 out","sent":"\\u2192 sent","status":"\\u2713","bus":"\\u2194 sniffer"};' +
        'function mode(){return $("mode").value}' +
        'function addRows(es){var t=$("lt"),box=$("log"),atEnd=box.scrollTop+box.clientHeight>=box.scrollHeight-8,m=mode();es.forEach(function(e){' +
        'if(m==="tv"&&e.dir==="bus")return;if(m==="bus"&&e.dir!=="bus"&&e.dir!=="sent")return;if($("np").checked&&e.name==="Poll")return;var r=t.insertRow(-1);r.className=e.dir;' +
        'r.innerHTML="<td>"+esc(e.time)+"</td><td>"+(ARROW[e.dir]||"")+"</td><td>"+esc(who(e.from))+"</td><td>"+esc(who(e.to))+"</td><td>"+esc(e.name)+"</td><td class=i>"+esc(e.info)+"</td><td>"+esc(e.hex||e.raw)+"</td>"});' +
        'while(t.rows.length>1501)t.deleteRow(1);if(atEnd)box.scrollTop=box.scrollHeight}' +
        'function poll(){fetch("cec/log?from="+off+"&bus="+boff+"&tap="+(mode()==="tv"?0:1)).then(j).then(function(d){if(d.reset)clearRows();off=d.next;boff=d.busNext||boff;N=d.names||N;addRows(d.entries);' +
        'var st=[];if(mode()!=="bus")st.push(d.error?"<span class=err>TV: "+esc(d.error)+"</span>":(d.running?"<span class=ok>TV: logging</span>":(cap?"TV: starting\\u2026":"TV: stopped")));' +
        'if(mode()!=="tv")st.push(d.busError?"<span class=err>"+esc(d.busError)+"</span>":(cap?"<span class=ok>sniffer: logging</span>":"sniffer: stopped"));$("cst").innerHTML=st.join(" \\u00b7 ")})["catch"](function(e){$("cst").innerHTML="<span class=err>"+esc(e.message)+"</span>"})}' +
        'function clearRows(){var t=$("lt");while(t.rows.length>1)t.deleteRow(1)}' +
        'function setCap(on){cap=on;$("cap").textContent=on?"Stop log":"Start log";if(timer){clearInterval(timer);timer=null}if(on){timer=setInterval(poll,1000);poll()}}' +
        '$("cap").onclick=function(){if(cap){post("cec/stop").then(function(){setCap(false);poll()})}else{post("cec/start",{tv:mode()!=="bus"}).then(function(r){if(!r.ok)throw new Error(r.note||"failed");setCap(true)})["catch"](function(e){$("cst").innerHTML="<span class=err>"+esc(e.message)+"</span>"})}};' +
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
            var s = '';
            req.setEncoding('utf8');
            req.on('data', function (d) { s += d; if (s.length > 16384) { reject(new Error('Body too large')); req.destroy(); } });
            req.on('end', function () { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(new Error('Invalid JSON')); } });
            req.on('error', reject);
        });
    }

    function query(req, name) {
        var m = new RegExp('[?&]' + name + '=([^&]*)').exec(req.url || '');
        return m ? decodeURIComponent(m[1]) : null;
    }

    return {
        start: function () {
            load();
            try { installTool(); } catch (e) { sniff.error = 'Could not write cecspy: ' + e.message; }
        },
        stop: function () { cache = null; stopSniffer(); },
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
                    json(res, { items: items(l).map(function (it) { return { key: it.key, kind: it.kind, name: it.name, port: it.port, active: it.active, present: it.present }; }),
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
                    var m = /^hdmi([1-4])$/.exec(key);
                    if (m) return openPort(+m[1], cfg.labels[key]);
                    if (key === 'tv') return openTv();
                    if (key.indexOf('cec:') === 0 && key.length > 4 && key.length <= 48) {
                        var kd = cfg.known[key], cd = cache && cache.devices.filter(function (d) { return 'cec:' + d.name === key; })[0];
                        return connect(key.slice(4), cfg.labels[key], (cd && cd.port) || (kd && kd.port));
                    }
                    return { ok: false, note: 'Unknown input' };
                }).then(function (r) { json(res, r); }, function (e) { json(res, { ok: false, note: e.message }, 400); });
                return true;
            }
            if (sub === 'cec/start' && req.method === 'POST') {
                readJson(req).then(function (b) {
                    if (b.tv === false) { stopSniffer(); sniff.wanted = false; return { ok: true, state: 'bus only' }; }
                    return startSniffer();
                }).then(function (r) { json(res, r); }, function (e) { sniff.error = e.message; json(res, { ok: false, note: e.message }); });
                return true;
            }
            if (sub === 'cec/stop' && req.method === 'POST') { stopSniffer(); json(res, { ok: true }); return true; }
            if (sub === 'cec/log' && req.method === 'GET') {
                if (sniff.wanted) keepAlive();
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
                });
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
    parseFrame: parseFrame, snifferAddress: snifferAddress, keepNewest: keepNewest };
