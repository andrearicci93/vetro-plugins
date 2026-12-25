'use strict';
// CH+ / CH- change the panel brightness.
//
// A Shard gets no key events, but a Remapper shortcut "open app X" is handed to the Shard that intercepts X. So this Shard claims two
// app ids that belong to no app, and two shortcuts (CH+ -> up, CH- -> down) "open" them. The Remapper holds the keys back, so the
// channel does not change. ES5 only: older TVs run Node 4.4.
var http = require('http');
var fs = require('fs');
var path = require('path');

var UP = 'vetro.brightness.up', DOWN = 'vetro.brightness.down';
var MIN = 0, MAX = 50;              // the range of the TV's own Backlight setting
var FRESH_MS = 3000;                // within a burst of presses the last value is trusted; after it the TV is read again
var makeBar = require('./bar.js');
var PLACES = ['right', 'left', 'top', 'bottom', 'off'];     // where the bar appears on the TV
var DEFAULTS = { step: 5, up: 88, down: 87, display: 'right' };   // CH+ / CH- of the Q80A's Smart Control
var CALL = 'busctl --system call org.tizen.tv.avoc /org/tizen/tv/avoc org.tizen.tv.avoc.AvOutputControl ';

function whole(v, min, max) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= min && v <= max; }
function text(e) { return String(e && e.message || e); }
function ours(rule) {
    return !!rule && (rule.actions || []).some(function (a) { return a.type === 'launch' && (a.appId === UP || a.appId === DOWN); });
}

module.exports = function (ctx) {
    var running = false, busy = null, pending = 0, value = null, readAt = 0, lastError = null, assigning = false;
    var bar = makeBar(ctx.execute, ctx.barDir);     // barDir: tests only

    function settings() {
        var c = ctx.config.get() || {};
        return {
            step: whole(c.step, 1, 25) ? c.step : DEFAULTS.step,
            up: whole(c.up, 1, 767) ? c.up : DEFAULTS.up,
            down: whole(c.down, 1, 767) ? c.down : DEFAULTS.down,
            display: PLACES.indexOf(c.display) >= 0 ? c.display : DEFAULTS.display
        };
    }

    // --- The TV's Backlight setting ---
    function run(args) {
        return ctx.execute(CALL + args, 5000).then(function (r) {
            if (r.timed_out) throw new Error('The TV did not answer in time');
            if (r.exit_code) throw new Error('This TV refused the brightness command (exit ' + r.exit_code + ')');
            return String(r.stdout || '');
        });
    }
    function read() {
        return run('GetBacklight i 0').then(function (out) {
            var m = /^[iyu]{2}\s+(-?\d+)\s+(-?\d+)\s*$/.exec(out);
            if (!m || +m[2] !== 0) throw new Error('This TV does not report its panel brightness');
            value = +m[1];
            readAt = Date.now();
            return value;
        });
    }
    function write(n) {
        return run('SetBacklight ii ' + n + ' 0').then(function (out) {
            if (!/^i 0\s*$/.test(out)) throw new Error('The TV rejected the change');
            value = n;
            readAt = Date.now();
        });
    }
    // Presses that arrive while a command runs are added up and go out as one change, so a fast series never queues up.
    function drain(target) {
        if (!running || !pending) {
            if (target === null) return Promise.resolve();
            return read().then(function (now) {
                if (running && pending) return drain(null);
                if (now !== target) throw new Error('The TV kept brightness ' + now + ' instead of ' + target);
            });
        }
        return (value !== null && Date.now() - readAt < FRESH_MS ? Promise.resolve(value) : read()).then(function (now) {
            var next = Math.max(MIN, Math.min(MAX, now + pending * settings().step));
            pending = 0;
            // At 0 and 50 nothing is written, but the bar still answers the press.
            if (next === now) { bar.show(now); return drain(target); }
            return write(next).then(function () { bar.show(next); return drain(next); });
        });
    }
    function change(direction) {
        pending += direction;
        if (busy) return busy;
        busy = drain(null).then(function () { lastError = null; }, function (e) {
            pending = 0;
            value = null;
            lastError = text(e);
        }).then(function () { busy = null; });
        return busy;
    }

    // --- The two Remapper shortcuts, through Vetro's own API on this TV ---
    // The page's request says where Vetro listens. A request from the TV itself, without an Origin, needs no sign-in key.
    function vetro(req, url, body) {
        return new Promise(function (resolve, reject) {
            var data = body === undefined ? null : JSON.stringify(body);
            var address = String(req.socket.localAddress).replace(/^::ffff:/i, ''), port = req.socket.localPort;
            var headers = { host: (address.indexOf(':') >= 0 ? '[' + address + ']' : address) + ':' + port };
            if (data !== null) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(data); }
            var call = http.request({ host: address, port: port, path: url, method: data === null ? 'GET' : 'POST', headers: headers, agent: false }, function (res) {
                var out = '';
                res.setEncoding('utf8');
                res.on('data', function (c) { out += c; });
                res.on('end', function () {
                    var d;
                    try { d = JSON.parse(out); } catch (e) { return reject(new Error('Vetro gave no usable answer (' + res.statusCode + ')')); }
                    if (res.statusCode >= 400 || d.ok === false) return reject(new Error(d.error || 'Vetro answered ' + res.statusCode));
                    resolve(d);
                });
            });
            call.setTimeout(45000, function () { call.abort(); });
            call.on('error', reject);
            call.end(data === null ? undefined : data);
        });
    }
    function rulesOf(d) {
        if (!Array.isArray(d.rules)) throw new Error('The shortcut list could not be read. Nothing was changed.');
        return d.rules;
    }
    function rule(id, code, appId) {
        return { id: id, enabled: true, trigger: { type: 'physical', value: String(code) }, actions: [{ type: 'launch', appId: appId }] };
    }
    function assign(req, s) {
        return vetro(req, '/remap').then(function (d) {
            var others = rulesOf(d).filter(function (r) { return !ours(r); });
            [s.up, s.down].forEach(function (code) {
                if (others.some(function (r) { return r.trigger.type === 'physical' && r.trigger.value === String(code); })) {
                    throw new Error('Key ' + code + ' already has a shortcut in the Remapper. Delete it there first.');
                }
            });
            return vetro(req, '/remap', { rules: others.concat([rule('channel-brightness-up', s.up, UP), rule('channel-brightness-down', s.down, DOWN)]) });
        }).then(function (d) {
            if (d.persisted === false) throw new Error('The shortcuts work now but could not be saved: they are lost when the TV restarts.');
            return vetro(req, '/input', { mode: 'filter' }).catch(function (e) {
                throw new Error('The shortcuts are saved, but the remote could not be held: ' + text(e) + '. Turn on interception in the Remapper.');
            });
        });
    }
    // Interception stays as it is: other shortcuts may need it.
    function release(req) {
        return vetro(req, '/remap').then(function (d) {
            var all = rulesOf(d), others = all.filter(function (r) { return !ours(r); });
            return others.length === all.length ? null : vetro(req, '/remap', { rules: others });
        });
    }
    function assigned(req) {
        return vetro(req, '/remap').then(function (d) {
            var mine = rulesOf(d).filter(function (r) { return r.enabled && ours(r); });
            return { assigned: mine.length === 2, tuner: !!(d.tuner && d.tuner.enabled) };
        });
    }

    // --- The page ---
    function json(res, body, code) {
        res.writeHead(code || 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
    }
    function readBody(req) {
        return new Promise(function (resolve, reject) {
            var raw = '';
            req.on('data', function (c) { raw += c; if (raw.length > 2000) { reject(new Error('Request too large')); req.destroy(); } });
            req.on('error', reject);
            req.on('end', function () { try { resolve(JSON.parse(raw || '{}') || {}); } catch (e) { reject(new Error('Invalid request')); } });
        });
    }
    function exclusive(res, work) {
        if (assigning) return json(res, { error: 'Still working on the last request' }, 409);
        assigning = true;
        work().then(function () { assigning = false; json(res, { ok: true }); }, function (e) { assigning = false; json(res, { error: text(e) }, 400); });
    }

    return {
        start: function () { running = true; pending = 0; value = null; lastError = null; bar.open(settings().display); },
        stop: function () { running = false; pending = 0; return bar.close(); },
        status: function () { return { brightness: value, error: lastError, bar: bar.state() }; },
        // Answers at once: Vetro folds presses of a key whose launch is still under way into one.
        launch: function (appId) {
            if (appId !== UP && appId !== DOWN) return Promise.resolve(false);
            change(appId === UP ? 1 : -1);
            return Promise.resolve(true);
        },
        route: function (req, res, sub) {
            if (sub === 'ui' && req.method === 'GET') {
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
                res.end(fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8'));
                return true;
            }
            if (sub === 'state' && req.method === 'GET') {
                var out = { settings: settings(), brightness: null, error: lastError, assigned: null, tuner: false, bar: bar.state() };
                (busy || Promise.resolve()).then(read).then(function (n) { out.brightness = n; }, function (e) { out.error = text(e); }).then(function () {
                    return assigned(req);
                }).then(function (a) { out.assigned = a.assigned; out.tuner = a.tuner; }, function (e) { out.error = out.error || text(e); }).then(function () { json(res, out); });
                return true;
            }
            if (sub === 'bar' && req.method === 'GET') { json(res, { bar: bar.state() }); return true; }
            if (sub === 'step' && req.method === 'POST') {
                readBody(req).then(function (b) {
                    if (b.direction !== 1 && b.direction !== -1) throw new Error('Invalid direction');
                    return change(b.direction);
                }).then(function () { json(res, lastError ? { error: lastError } : { brightness: value }, lastError ? 502 : 200); }, function (e) { json(res, { error: text(e) }, 400); });
                return true;
            }
            if (sub === 'settings' && req.method === 'POST') {
                exclusive(res, function () {
                    return readBody(req).then(function (b) {
                        if (!whole(b.step, 1, 25)) throw new Error('The step is a whole number from 1 to 25');
                        if (PLACES.indexOf(b.display) < 0) throw new Error('Unknown place for the bar');
                        var s = settings(), moved = s.display !== b.display;
                        s.step = b.step; s.display = b.display;
                        ctx.config.set(s);
                        if (!moved) return;
                        return bar.close().then(function () { if (running) bar.open(s.display); });
                    });
                });
                return true;
            }
            if (sub === 'assign' && req.method === 'POST') {
                exclusive(res, function () {
                    return readBody(req).then(function (b) {
                        if (!whole(b.up, 1, 767) || !whole(b.down, 1, 767)) throw new Error('A key code is a whole number from 1 to 767');
                        if (b.up === b.down) throw new Error('The two keys need different codes');
                        var s = settings();
                        s.up = b.up; s.down = b.down;
                        ctx.config.set(s);
                        return assign(req, s);
                    });
                });
                return true;
            }
            if (sub === 'release' && req.method === 'POST') {
                exclusive(res, function () { return release(req); });
                return true;
            }
            return false;
        }
    };
};
