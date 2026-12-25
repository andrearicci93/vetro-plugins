'use strict';
var test = require('node:test');
var assert = require('node:assert/strict');
var http = require('node:http');
var fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
var barDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bar-')), 'bar');
test.after(function () { fs.rmSync(path.dirname(barDir), { recursive: true, force: true }); });
var create = require('../plugins/channel-brightness');
var UP = 'vetro.brightness.up', DOWN = 'vetro.brightness.down';

function tv(level, opts) {
    var t = { level: level, writes: [], config: {}, bar: false, shown: [], starts: [], commands: [] };
    t.shard = create({
        barDir: barDir,
        config: { get: function () { return t.config; }, set: function (v) { t.config = v; } },
        execute: async function (cmd) {
            await new Promise(function (r) { setTimeout(r, 5); });
            t.commands.push(cmd);
            if (/echo launched$/.test(cmd)) { if (opts && opts.noBar) return { exit_code: 0, stdout: 'missing\n' }; t.starts.push(/--edge (\w+)/.exec(cmd)[1]); t.bar = true; return { exit_code: 0, stdout: 'launched\n' }; }
            if (/^systemctl stop/.test(cmd)) { t.bar = false; return { exit_code: 0, stdout: '' }; }
            if (/^if p=/.test(cmd)) return { exit_code: 0, stdout: t.bar ? 'up\n' : '' };
            var shown = /echo (\d+) >&3/.exec(cmd);
            if (shown) { if (!t.bar) return { exit_code: 1, stdout: '' }; t.shown.push(+shown[1]); return { exit_code: 0, stdout: 'shown\n' }; }
            if (opts && opts.exit) return { exit_code: opts.exit, stdout: '' };
            if (/GetBacklight i 0$/.test(cmd)) return { exit_code: 0, stdout: 'ii ' + t.level + ' 0\n' };
            var m = /SetBacklight ii (\d+) 0$/.exec(cmd);
            assert.ok(m, 'unexpected command ' + cmd);
            t.writes.push(+m[1]);
            if (!(opts && opts.stuck)) t.level = +m[1];
            return { exit_code: 0, stdout: 'i 0\n' };
        }
    });
    t.shard.start();
    return t;
}
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms || 80); }); }

test('up and down move one step', async function () {
    var t = tv(20);
    assert.equal(await t.shard.launch(UP), true); await wait();
    assert.equal(t.level, 25);
    await t.shard.launch(DOWN); await wait();
    assert.equal(t.level, 20);
    assert.deepEqual(t.shard.status(), { brightness: 20, error: null, bar: 'starting' });
});
test('fast presses all count, in few commands', async function () {
    var t = tv(10);
    for (var i = 0; i < 6; i++) t.shard.launch(UP);
    await wait(150);
    assert.equal(t.level, 40);
    assert.ok(t.writes.length <= 2);
});
test('stays inside 0-50 and writes nothing at the end stop', async function () {
    var t = tv(48);
    t.shard.launch(UP); await wait(); assert.equal(t.level, 50);
    t.writes.length = 0; t.shard.launch(UP); await wait(); assert.deepEqual(t.writes, []);
    t = tv(3); t.shard.launch(DOWN); await wait(); assert.equal(t.level, 0);
});
test('a refused or ignored change is reported, and the launch itself still counts as handled', async function () {
    var t = tv(20, { exit: 127 });
    assert.equal(await t.shard.launch(UP), true); await wait();
    assert.match(t.shard.status().error, /exit 127/);
    t = tv(20, { stuck: true }); t.shard.launch(UP); await wait();
    assert.match(t.shard.status().error, /kept brightness 20 instead of 25/);
});
test('any other app id is declined', async function () { assert.equal(await tv(1).shard.launch('x'), false); });

async function server(t, rules) {
    var v = { rules: rules, modes: [] };
    v.server = http.createServer(function (req, res) {
        var sub = /^\/api\/(.*)$/.exec(req.url);
        if (sub) return t.shard.route(req, res, sub[1]);
        assert.equal(req.headers.origin, undefined);
        var raw = ''; req.on('data', function (c) { raw += c; }); req.on('end', function () {
            if (req.url === '/remap' && req.method === 'POST') v.rules = JSON.parse(raw).rules;
            if (req.url === '/input') v.modes.push(JSON.parse(raw).mode);
            res.end(JSON.stringify(req.url === '/remap' ? { rules: v.rules, persisted: true } : { ok: true }));
        });
    });
    await new Promise(function (r) { v.server.listen(0, '127.0.0.1', r); });
    v.call = async function (sub, body) {
        var r = await fetch('http://127.0.0.1:' + v.server.address().port + '/api/' + sub, body ? { method: 'POST', body: JSON.stringify(body) } : {});
        return { status: r.status, body: await r.json() };
    };
    return v;
}
var other = { id: 'physical_221', enabled: true, trigger: { type: 'physical', value: '221' }, actions: [{ type: 'key', key: 'KEY_HDMI1' }] };
var keys = { up: 88, down: 87 };

test('assign adds two shortcuts next to the others, twice is the same as once, release removes only them', async function () {
    var t = tv(20), v = await server(t, [other]);
    try {
        assert.equal((await v.call('settings', { step: 4, display: 'off' })).status, 200);
        assert.equal((await v.call('assign', keys)).status, 200);
        assert.equal((await v.call('assign', keys)).status, 200);
        assert.deepEqual(v.rules.map(function (r) { return r.trigger.value + ' ' + (r.actions[0].appId || ''); }), ['221 ', '88 ' + UP, '87 ' + DOWN]);
        assert.deepEqual(v.modes, ['filter', 'filter']);
        var s = (await v.call('state')).body;
        assert.equal(s.assigned, true); assert.equal(s.brightness, 20); assert.deepEqual(s.settings, { step: 4, up: 88, down: 87, display: 'off' });
        assert.deepEqual((await v.call('step', { direction: 1 })).body, { brightness: 24 });
        assert.equal((await v.call('release', {})).status, 200);
        assert.deepEqual(v.rules, [other]);
    } finally { v.server.close(); await t.shard.stop(); }
});
test('a key with a shortcut of its own is left alone, and bad input is refused', async function () {
    var t = tv(20), v = await server(t, [other]);
    try {
        var r = await v.call('assign', { up: 221, down: 87 });
        assert.equal(r.status, 400); assert.match(r.body.error, /already has a shortcut/);
        for (var bad of [{ up: 88, down: 88 }, { up: '88;x', down: 87 }]) assert.equal((await v.call('assign', bad)).status, 400);
        assert.deepEqual(v.rules, [other]);
    } finally { v.server.close(); await t.shard.stop(); }
});

test('the bar shows the new level, answers at the end stop, and comes back after it died', async function () {
    var t = tv(40); await wait(1200);
    assert.deepEqual(t.starts, ['right']); assert.equal(t.shard.status().bar, 'ready');
    t.shard.launch(UP); await wait(); t.shard.launch(UP); await wait(); t.shard.launch(UP); await wait();
    assert.deepEqual(t.shown, [45, 50, 50]);
    t.bar = false; t.shard.launch(DOWN); await wait(1300);
    assert.deepEqual(t.starts, ['right', 'right']);
    assert.deepEqual(t.shown, [45, 50, 50, 45], 'the press that found it dead is shown once it is up');
    await t.shard.stop(); assert.equal(t.bar, false);
});
test('without a bar the brightness still works, and presses do not start it over and over', async function () {
    var t = tv(20, { noBar: true }); await wait();
    t.shard.launch(UP); await wait(); t.shard.launch(UP); await wait();
    assert.equal(t.level, 30);
    assert.deepEqual(t.shard.status(), { brightness: 30, error: null, bar: 'failed: this TV has no .NET runtime' });
    assert.equal(t.commands.filter(function (c) { return /echo missing/.test(c); }).length, 1);
    await t.shard.stop();
});
test('moving the bar restarts it there, off stops it, and a bad place is refused', async function () {
    var t = tv(20), v = await server(t, []); await wait(1100);
    try {
        await v.call('settings', { step: 5, display: 'top' }); await wait();
        assert.deepEqual(t.starts, ['right', 'top']);
        await v.call('settings', { step: 5, display: 'off' }); await wait();
        assert.equal(t.bar, false); t.shard.launch(UP); await wait(); assert.deepEqual(t.shown, []);
        for (var bad of [{ step: 5, display: 'x; reboot' }, { step: 0, display: 'top' }]) assert.equal((await v.call('settings', bad)).status, 400);
    } finally { v.server.close(); await t.shard.stop(); }
});
test('the shell lines run to their end: valid syntax, and the clean-up does not kill its own shell', async function () {
    var t = tv(20); await wait(1100); t.shard.launch(UP); await wait(); await t.shard.stop();
    var lines = t.commands.filter(function (c) { return /vetro-brightness/.test(c); });
    assert.ok(lines.length >= 4);
    lines.forEach(function (c) { var r = cp.spawnSync('bash', ['-n', '-c', c], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); });
    // Off a TV there is none of the hosts, so the start line cleans up and says so.
    if (['/usr/bin/dotnet', '/usr/bin/dotnet-launcher'].some(function (f) { return fs.existsSync(f); })) return;
    var r = cp.spawnSync('bash', ['-c', lines[0]], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.stdout.trim(), 'missing', r.stderr);
});
