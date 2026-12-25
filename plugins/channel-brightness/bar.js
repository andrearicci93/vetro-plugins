'use strict';
// The bar on the TV: installs, starts and feeds brightness-bar.dll (source: helpers/channel-brightness in the vetro-plugins repository).
// It stays loaded and hidden, because starting .NET takes seconds. A bar that does not come up never affects the brightness itself.
var fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');

var SHA256 = '8666d8a8ffd9b1aa03f433e0c029abbe2eef8847afcc73fbd31befec5f126607';
var DIR = '/home/owner/share/tmp/vetro-brightness';
var UNIT = 'vetro-brightness-bar', PID = '/tmp/vetro-brightness.pid', PIPE = '/tmp/vetro-brightness.ctl', LOG = '/tmp/vetro-brightness.log';
var RUNTIME = JSON.stringify({ runtimeOptions: { tfm: 'netcoreapp3.1', rollForward: 'Major', framework: { name: 'Microsoft.NETCore.App', version: '3.1.0' },
    configProperties: { 'System.GC.Concurrent': false, 'System.Globalization.Invariant': true } } }) + '\n';
var RETRY_MS = 60000;       // after a failed start, presses do not try again before this
// The hosts Vetro itself uses, in its order (its dotnet.js): the TV's own, the one Vetro stages where that is missing, the old launcher.
var HOSTS = ['/usr/bin/dotnet', '/dev/shm/vetro-dotnet1720', '/opt/usr/media/vprobe/vetro-dotnet1720', '/opt/usr/home/owner/share/vetro-dotnet1720'];
var ALIVE = 'p=$(cat ' + PID + ' 2>/dev/null); [ -n "$p" ] && grep -q brightness-bar.dll /proc/$p/cmdline 2>/dev/null && [ -p ' + PIPE + ' ]';
// The bar runs in a unit of its own: whatever the root agent starts directly is killed with it at standby.
// --no-block and the wait are Vetro's own way (dock.js stopLines). "ba[r]" keeps the pattern from matching the shell that runs this line.
var STOP = 'systemctl stop --no-block ' + UNIT + '.service >/dev/null 2>&1; ' +
    'for d in /proc/[0-9]*; do case "$(cat $d/cmdline 2>/dev/null)" in *brightness-ba[r].dll--edge*) kill -9 "${d#/proc/}";; esac; done 2>/dev/null; ' +
    'i=0; while [ $i -lt 20 ]; do case "$(systemctl is-active ' + UNIT + '.service 2>/dev/null)" in active|deactivating) sleep 0.1; i=$((i+1));; *) break;; esac; done; ' +
    'systemctl reset-failed ' + UNIT + '.service >/dev/null 2>&1; rm -f ' + PID + ' ' + PIPE;

function startCommand(edge) {
    var env = 'HOME=/home/owner DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0', args = DIR + '/brightness-bar.dll --edge ' + edge;
    return STOP + '; rm -f ' + LOG + '; h=; for c in ' + HOSTS.join(' ') + '; do [ -x $c ] && { h=$c; break; }; done; ' +
        '[ -n "$h" ] || { [ -x /usr/bin/dotnet-launcher ] && h="/usr/bin/dotnet-launcher --standalone"; }; [ -n "$h" ] || { echo missing; exit 0; }; ' +
        'systemd-run --unit=' + UNIT + ' --collect -p KillSignal=SIGKILL -p StandardOutput=null -p StandardError=null /usr/bin/env ' + env + ' $h ' + args + ' >/dev/null 2>&1 || ' +
        '{ ' + env + ' setsid nohup $h ' + args + ' </dev/null >/dev/null 2>&1 & }; echo launched';
}

function put(file, data) {
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
}
// Unpacked anew before every start, so what runs as root is what this Shard carries.
function install(dir) {
    var dll = zlib.gunzipSync(new Buffer(fs.readFileSync(path.join(__dirname, 'brightness-bar.dll.gz.b64'), 'ascii'), 'base64'));
    if (crypto.createHash('sha256').update(dll).digest('hex') !== SHA256) throw new Error('The bar program in this Shard is damaged');
    try { fs.mkdirSync(path.dirname(dir)); } catch (e) { /* exists */ }
    try { fs.mkdirSync(dir); } catch (e) { /* exists */ }
    put(path.join(dir, 'brightness-bar.dll'), dll);
    put(path.join(dir, 'brightness-bar.runtimeconfig.json'), RUNTIME);
}

module.exports = function (execute, dir) {
    var edge = 'off', state = 'off', turn = 0, sending = false, level = null, levelAt = 0, failedAt = 0, timers = [];

    function run(cmd, ms) { return execute(cmd, ms).then(function (r) { return String(r && r.stdout || '').trim(); }); }
    function later(fn, ms) {
        var t = setTimeout(function () { timers.splice(timers.indexOf(t), 1); fn(); }, ms);
        if (t.unref) t.unref();
        timers.push(t);
    }
    function clear() { timers.forEach(clearTimeout); timers = []; }
    function fail(e) { state = 'failed: ' + String(e && e.message || e).slice(0, 200); failedAt = Date.now(); }

    // Starting takes seconds and the root agent runs one command at a time, so nothing waits inside a command: the bar is looked for once a second.
    function start() {
        var mine = ++turn, left = 20;
        state = 'starting';
        function look() {
            if (mine !== turn) return;
            run('if ' + ALIVE + '; then echo up; else tail -n 1 ' + LOG + ' 2>/dev/null; fi; true', 5000).then(function (out) {
                if (mine !== turn) return;
                if (out === 'up') { state = 'ready'; failedAt = 0; send(); return; }
                if (--left > 0) return later(look, 1000);
                fail(out || 'the bar did not start');
            }).then(null, function (e) { if (mine === turn) fail(e); });
        }
        Promise.resolve().then(function () { install(dir || DIR); return run(startCommand(edge), 10000); }).then(function (out) {
            if (mine !== turn) return;
            if (out !== 'launched') throw new Error(out === 'missing' ? 'this TV has no .NET runtime' : 'the bar could not be started');
            later(look, 1000);
        }).then(null, function (e) { if (mine === turn) fail(e); });
    }
    // Only the newest level is sent, and not one from before a slow start.
    function send() {
        if (sending || level === null || state === 'starting' || edge === 'off') return;
        var n = level, fresh = Date.now() - levelAt < 5000, mine = turn;
        level = null;
        if (!fresh) return;
        sending = true;
        run(ALIVE + ' && ( exec 3<>' + PIPE + ' && echo ' + n + ' >&3 ) && echo shown', 5000).then(function (out) {
            if (mine !== turn) return;
            if (out === 'shown') { state = 'ready'; return; }
            if (level === null) level = n;
            if (Date.now() - failedAt >= RETRY_MS) start(); else level = null;
        }).then(null, function () { /* the root agent is away: the next press tries again */ }).then(function () { sending = false; send(); });
    }
    return {
        // Loads the bar ahead of the first press. Right after boot the root agent or the screen may not be there yet: a few more tries.
        open: function (where) {
            var tries = 0;
            clear();
            turn++; edge = where; failedAt = 0; level = null; state = 'off';
            if (edge === 'off') return;
            start();
            (function again() {
                later(function () {
                    if (state === 'ready' || ++tries > 5) return;
                    if (state !== 'starting') start();
                    again();
                }, 30000);
            })();
        },
        show: function (n) { if (edge !== 'off') { level = n; levelAt = Date.now(); send(); } },
        close: function () {
            clear();
            turn++; edge = 'off'; state = 'off'; level = null;
            return run(STOP, 10000).then(null, function () { /* the agent is gone, and Vetro with it */ });
        },
        state: function () { return state; }
    };
};
