'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const cec = require(path.join(__dirname, '../plugins/anynet/cec.js'));
const {internals} = require(path.join(__dirname, '../plugins/anynet/index.js'));

test('micom framing: TX writes, received frames, TX reports and the Shard\'s own sends', () => {
    const tx = cec.parseLine('09:03:53.876 TX 882 [5] 04:0F:86:31:30');
    assert.deepEqual([tx.dir, tx.from, tx.to, tx.name, tx.info, tx.hex], ['out', 0, 15, 'Set Stream Path', '3.1.3.0', '0F:86:31:30']);
    const rx = cec.parseLine('09:03:57.098 RX 885 [5] 84:8F:82:31:30');
    assert.deepEqual([rx.dir, rx.from, rx.to, rx.name, rx.info], ['in', 8, 15, 'Active Source', '3.1.3.0']);
    const report = cec.parseLine('09:03:54.077 RX 885 [4] E3:99:86:01');
    assert.deepEqual([report.dir, report.name, report.info], ['status', 'TX report', 'Set Stream Path: acked']);
    const queued = cec.parseLine('09:03:54.077 RX 885 [4] E3:99:8F:02');
    assert.equal(queued.info, 'Give Device Power Status: acked, 2 in the send queue', 'sent all the same: the number is the queue, not an error');
    const sent = cec.parseLine('09:04:51.000 SEND 0 [3] 02:08:8F');
    assert.deepEqual([sent.dir, sent.from, sent.to, sent.name], ['sent', 0, 8, 'Give Device Power Status']);
});

test('CEC parameters are decoded for the common messages', () => {
    const at = hex => cec.frame(hex.split(':').map(x => parseInt(x, 16)));
    assert.equal(at('40:47:50:6C:61:79:53:74:61:74:69:6F:6E:20:35').info, '"PlayStation 5"');
    assert.equal(at('80:90:00').info, 'on');
    assert.equal(at('08:44:72').info, 'F2 Red');
    assert.equal(at('5F:80:31:00:31:30').info, '3.1.0.0 -> 3.1.3.0');
    assert.equal(at('4F:84:31:20:04').info, '3.1.2.0, playback');
    assert.equal(at('80:00:90:00').info, 'Report Power Status: unrecognized opcode');
    assert.equal(at('50:7A:88').info, 'volume 8, muted');
    assert.equal(at('00').name, 'Poll');
});

test('lines that are not frames are skipped', () => {
    for (const line of ['# hdmicec-service pid 839, fd 32, 9 threads, at most 3600 s', '# detached', '[GC_INFO] GC_Start #1',
        '09:00:00.000 TX 1 [2] ZZ:00', '', 'garbage']) assert.equal(cec.parseLine(line), null, line);
    const odd = cec.parseLine('09:00:00.000 RX 885 [3] 12:34:56');
    assert.equal(odd.name, 'Raw');
});

test('busctl replies: strings with quotes and escapes, failed calls and port records', () => {
    assert.equal(internals.parseIs('is 0 "PlayStation 5"'), 'PlayStation 5');
    assert.equal(internals.parseIs('is 0 "My \\"TV\\" box"'), 'My "TV" box');
    assert.equal(internals.parseIs('is -1 "[Invalid UTF-8]"'), null);
    assert.equal(internals.parseIs('Call failed: Connection timed out'), null);
    assert.equal(internals.parseIi('ii 0 3'), 3);
    assert.equal(internals.parseIi('ii -1 0'), null);
    assert.deepEqual(internals.parseSiii('siii "Q-Series  Q990H" 5 240 1'), {name: 'Q-Series  Q990H', logical: 5});
});

test('the TV\'s list: devices, active device, ports, source cache and current input', () => {
    const cache = Buffer.from(JSON.stringify({HDMI1: {SourceType: 13, ConnectionState: true}, HDMI3: {SourceType: 15, ConnectionState: true, EditName: 'Soundbar'}})).toString('base64');
    const out = ['D\t0\tis 0 "PlayStation 5"\tis 0 "PLAYBACK_DEVICE1"\tii 0 3',
        'D\t1\tis 0 "SHIELD"\tis 0 "PLAYBACK_DEVICE2"\tii 0 3',
        'D\t2\tis -1 "[Invalid UTF-8]"\tis 0 ""\tii -1 0',
        'A\tis 0 "SHIELD"',
        'P\t1\tsiii "" 15 0 1', 'P\t2\tsiii "" 15 0 1', 'P\t3\tsiii "Q-Series  Q990H" 5 240 1', 'P\t4\tsiii "" 15 0 1',
        'S\t' + cache, 'C\tmemory/system/source_type, value = 15 (Int32)', ''].join('\n');
    const l = internals.parseList(out);
    assert.deepEqual(l.devices.map(d => [d.name, d.type, d.port]), [['PlayStation 5', 'PLAYBACK_DEVICE1', 3], ['SHIELD', 'PLAYBACK_DEVICE2', 3]]);
    assert.equal(l.active, 'SHIELD');
    assert.equal(l.current, 15);
    assert.equal(l.ports[3].logical, 5);
    // HDMI 3 has CEC devices, HDMI 1 has something plugged in and no CEC, HDMI 2 and 4 have nothing.
    assert.deepEqual(internals.directPorts(l, {3: true}, false).map(p => [p.port, p.name, p.connected]), [[1, 'HDMI 1', true]]);
    assert.deepEqual(internals.directPorts(l, {3: true}, true).map(p => p.port), [1, 2, 4]);
    assert.deepEqual(internals.directPorts(internals.parseList(''), {}, false), []);
});

test('a frame to send is 1 to 16 bytes of hex, header first', () => {
    assert.deepEqual(internals.parseFrame('08:8F'), [0x08, 0x8F]);
    assert.deepEqual(internals.parseFrame(' 08 44 72 '), [0x08, 0x44, 0x72]);
    assert.deepEqual(internals.parseFrame('0f86-3130'), [0x0F, 0x86, 0x31, 0x30]);
    for (const bad of ['', '8', '08:8', 'xyz', '00'.repeat(17), null]) assert.equal(internals.parseFrame(bad), null, String(bad));
});

test('a CEC sniffer address stays on the home network', () => {
    for (const ok of ['http://192.168.1.50', 'http://10.0.0.7:8080/', 'http://172.20.1.2', 'http://cec-sniffer.local', 'http://a.b.local:81'])
        assert.notEqual(internals.snifferAddress(ok), null, ok);
    assert.equal(internals.snifferAddress('http://192.168.1.50/'), 'http://192.168.1.50');
    assert.equal(internals.snifferAddress('  '), '');
    for (const bad of ['http://8.8.8.8', 'http://example.com', 'https://192.168.1.50', 'http://172.32.0.1', 'http://192.168.1.300',
        'http://user@192.168.1.5', 'http://192.168.1.5/api', 'http://local', 'http://127.0.0.1', 'http://192.168.1.5:70000', 'ftp://10.0.0.1'])
        assert.equal(internals.snifferAddress(bad), null, bad);
});

test('remembered devices: the one learned or changed longest ago goes first', () => {
    const map = {};
    for (let i = 0; i < 22; i++) map['cec:dev' + i] = {name: 'dev' + i, at: 1000 + i};
    const kept = internals.keepNewest(map, 20);
    assert.equal(Object.keys(kept).length, 20);
    assert.ok(!kept['cec:dev0'] && !kept['cec:dev1'] && kept['cec:dev21']);
    assert.equal(internals.keepNewest({a: {at: 1}}, 20).a.at, 1);
});

test('a physical address typed by hand: TV port first, zeros only at the end', () => {
    const {physAddr} = internals;
    assert.deepEqual(physAddr('3.1.1.0'), {text: '3.1.1.0', bytes: [0x31, 0x10], port: 3});
    assert.deepEqual(physAddr(' 3.1.1 '), {text: '3.1.1.0', bytes: [0x31, 0x10], port: 3});
    assert.deepEqual(physAddr('3110'), {text: '3.1.1.0', bytes: [0x31, 0x10], port: 3});
    assert.equal(physAddr('4').text, '4.0.0.0');
    assert.equal(physAddr('3.f.2.0').text, '3.F.2.0');
    for (const bad of ['', '0.1.0.0', '5.0.0.0', '3.0.1.0', '3.1.1.0.0', '3..1', 'a.b', '31100', null]) assert.equal(physAddr(bad), null, String(bad));
});

test('devices added by hand: named, one per address, at most eight', () => {
    const {manualList} = internals;
    assert.deepEqual(manualList([{name: ' PC ', addr: '3.1.1'}, {name: 'Again', addr: '3110'}, {name: '', addr: '2'}, {name: 'Bad', addr: '9'}, null]),
        [{name: 'PC', addr: '3.1.1.0'}]);
    const many = [];
    for (let i = 1; i <= 12; i++) many.push({name: 'D' + i, addr: '1.' + i.toString(16)});
    assert.equal(manualList(many).length, 8);
    assert.deepEqual(manualList('nope'), []);
});

// Runs the script of an OK by address on a real shell, with a vconftool and an input_keyevent that only take notes.
function runPathScript(addr, state) {
    const fs = require('fs'), os = require('os'), cp = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anynet-path-'));
    fs.writeFileSync(path.join(dir, 'source'), String(state.source));
    if (state.saved != null) fs.writeFileSync(path.join(dir, 'saved'), state.saved);
    fs.writeFileSync(path.join(dir, 'vconftool'), [
        '#!/bin/sh', 'd=' + dir,
        'if [ "$1" = get ]; then',
        '  case "$2" in',
        '    memory/system/source_type) echo "$2, value = $(cat $d/source) (Int32)";;',
        '    *) [ -f $d/saved ] && echo "$2, value = $(cat $d/saved) (String)";;',
        '  esac',
        'else',   // set -t string <key> <value> -f
        '  [ "$6" = "-f" ] || { echo "Key already exist. Use -f option to force update"; exit 1; }',
        '  printf %s "$5" > $d/saved',
        'fi'].join('\n'), {mode: 0o755});
    fs.writeFileSync(path.join(dir, 'input_keyevent'), '#!/bin/sh\necho "$1" >> ' + dir + '/keys\nexit ' + (state.keyFails ? 1 : 0) + '\n', {mode: 0o755});
    const script = internals.pathScript(internals.physAddr(addr)).replace('/usr/bin/input_keyevent', 'input_keyevent');
    const out = cp.execFileSync('sh', ['-c', script], {env: {PATH: dir + ':' + process.env.PATH}}).toString().trim().split('\n');
    const read = f => { try { return fs.readFileSync(path.join(dir, f), 'utf8').trim(); } catch (e) { return null; } };
    const r = {out, saved: read('saved'), keys: read('keys')};
    fs.rmSync(dir, {recursive: true, force: true});
    return r;
}

test('OK by address: the TV gets the address to call behind its soundbar, then the HDMI key unless it is on that port', () => {
    // on another input, the TV last showed the Shield (3.1.3.0 = "49 48"): it would call the Shield when it changes input
    assert.deepEqual(runPathScript('3.1.1.0', {source: 13, saved: '49 48'}), {out: ['saved', 'rc=0'], saved: '49 16', keys: 'XF86DiscretHDMI3'});
    // on HDMI 3 already: the address still goes in (the TV calls it when it wakes up or comes back from an app), no key
    assert.deepEqual(runPathScript('3.1.1.0', {source: 15, saved: '49 0'}), {out: ['saved', 'on'], saved: '49 16', keys: null});
    // the address the TV keeps is on another HDMI port (its eARC port): left alone
    assert.deepEqual(runPathScript('1.2.0.0', {source: 15, saved: '49 48'}), {out: ['rc=0'], saved: '49 48', keys: 'XF86DiscretHDMI1'});
    // a TV that keeps no such address gets none
    assert.deepEqual(runPathScript('3.1.1.0', {source: 0, saved: null}), {out: ['rc=0'], saved: null, keys: 'XF86DiscretHDMI3'});
    // the HDMI port itself is no address behind a soundbar
    assert.deepEqual(runPathScript('3.0.0.0', {source: 0, saved: '49 48'}), {out: ['rc=0'], saved: '49 48', keys: 'XF86DiscretHDMI3'});
    assert.deepEqual(runPathScript('3.1.1.0', {source: -1, saved: '49 48', keyFails: true}).out, ['saved', 'rc=1']);
});

test('another device took over: the address the TV saved since is neither the chosen one, a node above it nor under it', () => {
    const {tookOver} = internals;
    assert.equal(tookOver('3.1.1.0', '3.1.3.0'), true, 'the Shield said <Active Source>');
    assert.equal(tookOver('3.1.1.0', '3.2.0.0'), true, 'the soundbar went to its other HDMI input');
    assert.equal(tookOver('3.1.1.0', '3.1.1.0'), false);
    assert.equal(tookOver('3.1.1.0', '3.1.0.0'), false, 'the soundbar reported its input: a node above');
    assert.equal(tookOver('3.1.1.0', '3.0.0.0'), false);
    assert.equal(tookOver('3.1.0.0', '3.1.2.0'), false, 'a device under the chosen node');
    assert.equal(tookOver('1.2.0.0', '3.1.3.0'), false, 'another HDMI port: not about this device');
    assert.equal(tookOver('3.1.1.0', null), false);
});

test('remembered devices keep their address while the TV wakes up and lists them without a port', () => {
    const {remembered} = internals;
    const old = {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: 3, at: 5, addr: '3.1.3.0'};
    assert.equal(remembered(old, {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: -1}, 9), null, 'no port yet: nothing changes');
    assert.equal(remembered(old, {name: 'SHIELD', type: '', port: null}, 9), null);
    assert.equal(remembered(old, {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: 3}, 9), null, 'same as kept');
    assert.deepEqual(remembered(old, {name: 'SHIELD', type: 'PLAYBACK_DEVICE1', port: 3}, 9),
        {name: 'SHIELD', type: 'PLAYBACK_DEVICE1', port: 3, at: 9, addr: '3.1.3.0'}, 'a new type keeps the address');
    assert.deepEqual(remembered(old, {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: 4}, 9),
        {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: 4, at: 9}, 'moved to another HDMI port: the address is gone');
    assert.deepEqual(remembered(undefined, {name: 'New', type: 'TUNER1', port: -1}, 9), {name: 'New', type: 'TUNER1', port: -1, at: 9});
});

test('a device added by hand is a row of the card, with its HDMI port', async () => {
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    let config = {manual: [{name: 'PC', addr: '3.1.1.0'}], remember: false};
    const out = 'D\t0\tis 0 "PlayStation 5"\tis 0 "PLAYBACK_DEVICE1"\tii 0 3\nA\tis 0 ""\nC\tmemory/system/source_type, value = 15\n';
    const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
        execute: () => Promise.resolve({stdout: out})});
    shard.start();
    const card = await shard.card();
    assert.deepEqual(card.rows.map(r => [r.label, r.value]), [['PlayStation 5', 'HDMI 3'], ['PC', 'HDMI 3']]);
    assert.match(card.rows[1].id, /^man/);
    shard.stop();
});

test('micom framing: a 16-byte received frame (prefix 0x90) and the report of a frame nobody acknowledged', () => {
    const long = cec.parseLine('16:36:41.966 RX 816 [17] 90:50:89:91:01:04:01:CC:20:AC:82:4B:3A:03:00:1A:00');
    assert.deepEqual([long.dir, long.from, long.to, long.name], ['in', 5, 0, 'Vendor Command']);
    assert.equal(long.hex.split(':').length, 16);
    const nack = cec.parseLine('16:39:18.448 RX 816 [4] E3:9A:8F:01');
    assert.deepEqual([nack.dir, nack.name, nack.info], ['status', 'TX report', 'Give Device Power Status: not acknowledged']);
    assert.equal(cec.parseLine('16:39:18.448 RX 816 [4] E3:99:86:02').info, 'Set Stream Path: acked, 2 in the send queue');
    assert.equal(cec.parseLine('04:02:14.485 RX 816 [4] E3:9A:46:05').info, 'Give OSD Name: not acknowledged, 5 in the send queue');
    assert.equal(cec.parseLine('09:00:00.000 RX 885 [3] 90:34:56').name, 'Raw', 'a prefix that does not match the length stays raw');
});

test('a device added by hand is the one shown until the TV leaves its port or names another CEC device', () => {
    const {manualShown} = internals;
    const read = (asked, current, active) => ({asked, at: asked + 300, current, active});
    // nothing was active before: shown while the TV stays on HDMI 3
    let m = {key: 'man:3.1.1.0', port: 3, at: 1000, stale: undefined};
    assert.equal(manualShown(m, read(900, 15, null)), false, 'a read asked for before the OK does not count');
    assert.equal(manualShown(m, read(1000, 15, null)), true);
    assert.equal(manualShown(m, read(5000, 15, 'PlayStation 5')), false, 'a CEC device took over');
    assert.equal(m.key, null);
    // the PS5 was the active source before the OK: the TV goes on naming it
    m = {key: 'man:3.1.1.0', port: 3, at: 1000, stale: undefined};
    assert.equal(manualShown(m, read(1200, 15, 'PlayStation 5')), true);
    assert.equal(m.stale, 'PlayStation 5');
    assert.equal(manualShown(m, read(9000, 15, 'PlayStation 5')), true);
    assert.equal(manualShown(m, read(12000, 15, 'SHIELD')), false, 'another name is a takeover');
    // the stale device lets go, then comes back: that is a takeover too
    m = {key: 'man:3.1.1.0', port: 3, at: 1000, stale: undefined};
    assert.equal(manualShown(m, read(1200, 15, 'PlayStation 5')), true);
    assert.equal(manualShown(m, read(4000, 15, null)), true);
    assert.equal(manualShown(m, read(8000, 15, 'PlayStation 5')), false);
    // the TV on another input forgets it, also after coming back
    m = {key: 'man:3.1.1.0', port: 3, at: 1000, stale: undefined};
    assert.equal(manualShown(m, read(1200, 13, null)), false);
    assert.equal(manualShown(m, read(3000, 15, null)), false);
    assert.equal(manualShown({key: null, port: 0, at: 0, stale: undefined}, read(1, 15, null)), false);
    // the OK gave the TV this device's address: another device's address saved since is a takeover, same name or not
    const saved = (asked, name, addr) => ({asked, current: 15, active: name, saved: addr});
    m = {key: 'man:3.1.1.0', port: 3, addr: '3.1.1.0', wrote: true, at: 1000, stale: undefined};
    assert.equal(manualShown(m, saved(1200, 'SHIELD', '3.1.1.0')), true, 'the TV still names the Shield, shown before');
    assert.equal(manualShown(m, saved(4000, 'SHIELD', '3.1.0.0')), true, 'the soundbar reported its input');
    assert.equal(manualShown(m, saved(9000, 'SHIELD', '3.1.3.0')), false, 'the Shield woke up and said <Active Source>');
    assert.equal(m.key, null);
    m = {key: 'man:3.1.1.0', port: 3, addr: '3.1.1.0', wrote: false, at: 1000, stale: undefined};
    assert.equal(manualShown(m, saved(1200, null, '3.1.3.0')), true, 'the TV was not given the address: what it saved says nothing');
});

// A request as Vetro hands it to route(): emits the body, collects the answer.
function call(shard, method, sub, url, body) {
    const {EventEmitter} = require('events');
    return new Promise((resolve, reject) => {
        const req = new EventEmitter();
        Object.assign(req, {method, url: url || '/' + sub, headers: {}, setEncoding() {}, destroy() { reject(new Error('socket destroyed')); }});
        const res = {writeHead(code) { this.code = code; }, end(text) { resolve({code: this.code, body: JSON.parse(text)}); }};
        assert.equal(shard.route(req, res, sub), true);
        process.nextTick(() => { if (body != null) req.emit('data', body); req.emit('end'); });
    });
}

test('routes: a stray % in the query, an oversized body and Start log beginning at the end of the log', async () => {
    const fs = require('fs'), os = require('os');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anynet-routes-'));
    let config = {};
    const shard = factory({id: 'anynet', dir, config: {get: () => config, set: c => { config = c; }},
        execute: () => Promise.resolve({stdout: 'started\n'})});
    shard.start();
    const old = '# hdmicec-service pid 1\n09:03:57.098 RX 885 [5] 84:8F:82:31:30\n# detached\n';
    fs.writeFileSync(path.join(dir, 'cec.log'), old);
    const bad = await call(shard, 'GET', 'cec/log', '/cec/log?from=%E0%A4%A&tap=0');
    assert.equal(bad.code, 200, 'no throw inside route(): three errors in a row switch a Shard off');
    assert.equal(bad.body.entries.length, 1, 'read from the start, like no value');
    const big = await call(shard, 'POST', 'config', '/config', new Array(20001).join('x'));
    assert.deepEqual([big.code, big.body.error], [400, 'Body too large']);
    const started = await call(shard, 'POST', 'cec/start', '/cec/start', '{"tv":true}');
    assert.deepEqual([started.body.ok, started.body.from], [true, old.length], 'the page starts after the frames of earlier runs');
    const now = await call(shard, 'GET', 'cec/log', '/cec/log?from=' + started.body.from + '&tap=0');
    assert.deepEqual(now.body.entries, []);
    shard.stop();
});

test('a CEC device the TV already names as active: <Request Active Source> goes out instead of the HDMI key', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync}, written = [], commands = [];
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    try {
        let config = {remember: false};
        const list = 'D\t0\tis 0 "PlayStation 5"\tis 0 "PLAYBACK_DEVICE1"\tii 0 3\nA\tis 0 "PlayStation 5"\nC\tmemory/system/source_type, value = 15\n';
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: cmd => {
                const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                commands.push(script);
                return Promise.resolve({stdout: /ConnectToDevice/.test(script) ? 'i 0\n' : list});
            }});
        shard.start();
        const card = await shard.card();
        assert.deepEqual(await shard.cardSelect(card.rows[0].id), {ok: true});
        assert.deepEqual(written, [[2, 0x0F, 0x85]], 'length, then the frame');
        assert.ok(!commands.some(c => /input_keyevent/.test(c)), 'no HDMI key: the TV is on that input');
        shard.stop();
    } finally { Object.assign(fs, real); }
});

test('a CEC device\'s address is learned when the TV names it as the active device for the first time since the last read', () => {
    const {parseList, learnAddr} = internals;
    const l = parseList('A\tis 0 "SHIELD"\nV\tdb/hdmicec_service/second_depth_address, value = 49 48 (String)\nC\tmemory/system/source_type, value = 15 (Int32)\n');
    assert.deepEqual([l.active, l.saved], ['SHIELD', '3.1.3.0']);
    assert.equal(parseList('V\tError: no such key\n').saved, null);
    const fresh = () => ({'cec:SHIELD': {name: 'SHIELD', port: 3}, 'cec:PlayStation 5': {name: 'PlayStation 5', port: 3, addr: '3.1.3.0'}});
    let known = fresh();
    assert.equal(learnAddr(known, {active: 'PlayStation 5', saved: '3.1.2.0'}, l), true);
    assert.deepEqual(known, {'cec:SHIELD': {name: 'SHIELD', port: 3, addr: '3.1.3.0'}, 'cec:PlayStation 5': {name: 'PlayStation 5', port: 3}},
        'learned, and taken from the device that had it by mistake');
    const no = (prev, now, why) => { known = fresh(); assert.equal(learnAddr(known, prev, now), false, why); assert.equal(known['cec:SHIELD'].addr, undefined); };
    no(null, l, 'the first read has nothing to compare with');
    no({active: 'SHIELD', saved: '3.1.2.0'}, l, 'only the address changed: the TV called another device, which may not have answered');
    known = fresh();
    assert.equal(learnAddr(known, {active: 'PlayStation 5', saved: '3.1.3.0'}, l), true, 'the TV saved the address when it called the device, a read before it answered');
    assert.equal(known['cec:SHIELD'].addr, '3.1.3.0');
    no({active: 'PlayStation 5', saved: '3.1.2.0'}, {active: 'SHIELD', saved: '4.1.0.0'}, 'another HDMI port than the device\'s');
    no({active: 'PlayStation 5', saved: '3.1.2.0'}, {active: 'SHIELD', saved: '3.0.0.0'}, 'the port itself is no address worth keeping');
    no({active: 'PlayStation 5', saved: '3.1.2.0'}, {active: 'Other', saved: '3.1.3.0'}, 'a device the Shard does not remember');
    no({active: 'PlayStation 5', saved: '3.1.2.0'}, {active: null, saved: '3.1.0.0'}, 'nothing is active');
});

test('a CEC device with a learned address: <Set Stream Path> to it when the TV refuses or sends nothing', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync};
    let written = [], commands = [], answer = 'i -1\n';
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    try {
        // the Shield sleeps: the TV does not list it, the Shard remembers it with its address
        let config = {known: {'cec:SHIELD': {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: 3, at: 1, addr: '3.1.3.0'}}};
        const list = 'A\tis 0 ""\nC\tmemory/system/source_type, value = 15\n';
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: cmd => {
                const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                commands.push(script);
                return Promise.resolve({stdout: /ConnectToDevice/.test(script) ? answer : /XF86DiscretHDMI3/.test(script) ? 'saved\non\n' : list});
            }});
        shard.start();
        let card = await shard.card();
        assert.deepEqual(card.rows.map(r => [r.label, r.value]), [['SHIELD', 'not seen']]);
        assert.deepEqual(await shard.cardSelect(card.rows[0].id), {ok: true});
        assert.deepEqual(written, [[4, 0x0F, 0x86, 0x31, 0x30], [4, 0x0F, 0x86, 0x31, 0x30]], 'refused: <Set Stream Path> to its address, twice');
        assert.ok(commands.some(c => /second_depth_address/.test(c) && /"49 48"/.test(c)), 'the TV gets the address to call, in the same run as the HDMI key');
        // the TV says it is the active one already: the same frame instead of <Request Active Source>
        written = []; answer = 'i 0\n';
        card = await shard.card();
        assert.deepEqual(await shard.cardSelect(card.rows[0].id), {ok: true});
        assert.deepEqual(written, [[4, 0x0F, 0x86, 0x31, 0x30], [4, 0x0F, 0x86, 0x31, 0x30]]);
        shard.stop();
    } finally { Object.assign(fs, real); }
});

test('a node is not a device: the address the TV saves at wake-up or above other devices is not learned', () => {
    const {learnAddr, under} = internals;
    assert.equal(under('3.1.2.0', '3.1.0.0'), true);
    assert.equal(under('3.1.2.0', '3.0.0.0'), true);
    assert.equal(under('3.1.0.0', '3.1.0.0'), false);
    assert.equal(under('3.1.0.0', '3.1.2.0'), false);
    assert.equal(under('4.1.0.0', '3.0.0.0'), false);
    const fresh = () => ({'cec:SHIELD': {name: 'SHIELD', port: 3}, 'cec:PlayStation 5': {name: 'PlayStation 5', port: 3, addr: '3.1.2.0'}});
    // 2026-12-21 on the S93C: the TV woke up, saved 3.1.0.0 (the switch behind the soundbar), the Shield became active
    let known = fresh();
    assert.equal(learnAddr(known, {active: null, saved: '3.1.0.0'}, {active: 'SHIELD', saved: '3.1.0.0'}, {idle: '3.1.0.0', manual: ['3.1.1.0']}), false);
    assert.equal(known['cec:SHIELD'].addr, undefined, 'the address saved while nothing was active');
    assert.equal(learnAddr(known, {active: null, saved: '3.1.0.0'}, {active: 'SHIELD', saved: '3.1.0.0'}, {manual: ['3.1.1.0']}), false,
        'without the idle value too: the PS5 and the PC lie under 3.1.0.0');
    assert.equal(learnAddr(known, {active: 'SHIELD', saved: '3.1.0.0'}, {active: 'SHIELD', saved: '3.1.3.0'}, {idle: '3.1.0.0'}), true,
        'the same device stays active and the TV caught up with its address');
    assert.equal(known['cec:SHIELD'].addr, '3.1.3.0');
    known = fresh();
    assert.equal(learnAddr(known, {active: 'PlayStation 5', saved: '3.1.2.0'}, {active: 'SHIELD', saved: '3.1.1.0'}, {manual: ['3.1.1.0']}), false, 'a device added by hand has that address');
    known = fresh();
    assert.equal(learnAddr(known, {active: 'PlayStation 5', saved: '3.1.2.0'}, {active: 'PlayStation 5', saved: '3.1.3.0'}, {idle: '3.1.0.0'}), false,
        'the TV called another device while the PS5 stayed active');
});

test('a switch\'s address kept by an earlier build is not used: the device gets the HDMI key fallback instead', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync}, written = [], commands = [];
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    try {
        let config = {known: {'cec:SHIELD': {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: 3, at: 1, addr: '3.1.0.0'}}, manual: [{name: 'PC', addr: '3.1.1.0'}]};
        const list = 'A\tis 0 ""\nC\tmemory/system/source_type, value = 16\n';
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: cmd => {
                const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                commands.push(script);
                return Promise.resolve({stdout: /ConnectToDevice/.test(script) ? 'i -1\n' : /input_keyevent/.test(script) ? 'rc=0\n' : list});
            }});
        shard.start();
        const card = await shard.card();
        const row = card.rows.find(r => r.label === 'SHIELD');
        assert.deepEqual(await shard.cardSelect(row.id), {ok: true});
        assert.deepEqual(written, [], 'no <Set Stream Path> to the switch');
        assert.ok(commands.some(c => /XF86DiscretHDMI3/.test(c)), 'the HDMI 3 key, as without an address');
        shard.stop();
    } finally { Object.assign(fs, real); }
});

test('stop() ends a <Set Stream Path> under way, and a body far over the limit closes the connection', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync}, written = [];
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    try {
        let config = {manual: [{name: 'PC', addr: '3.1.1.0'}], remember: false};
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: () => Promise.resolve({stdout: 'C\tmemory/system/source_type, value = 15\nrc=0\n'})});
        shard.start();
        const card = await shard.card();
        const opening = shard.cardSelect(card.rows.find(r => r.label === 'PC').id);
        shard.stop();
        const r = await opening;
        assert.equal(r.ok, false);
        assert.match(r.note, /switched off/);
        assert.deepEqual(written, [], 'nothing sent after stop()');
    } finally { Object.assign(fs, real); }
    const {EventEmitter} = require('events');
    const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => ({}), set() {}}, execute: () => Promise.resolve({stdout: ''})});
    shard.start();
    let destroyed = false, answered = null;
    const req = Object.assign(new EventEmitter(), {method: 'POST', url: '/config', headers: {}, setEncoding() {}, destroy() { destroyed = true; }});
    const res = {writeHead(code) { answered = code; }, end() {}};
    shard.route(req, res, 'config');
    for (let i = 0; i < 80; i++) req.emit('data', new Array(16385).join('x'));
    await new Promise(r => setImmediate(r));
    assert.deepEqual([answered, destroyed], [400, true]);
    shard.stop();
});

test('behind a soundbar that plays the TV\'s sound, <System Audio Mode Request> follows <Set Stream Path>', async () => {
    const {receiverInUse} = internals;
    assert.equal(receiverInUse('i 1\ni 1\n'), true);
    assert.equal(receiverInUse('i 1\ni 0\n'), false, 'TV speakers');
    assert.equal(receiverInUse('i 0\ni 1'), false);
    assert.equal(receiverInUse('Call failed'), false);
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync};
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    try {
        for (const [answer, bar, expect] of [['i 1\ni 1\n', true, true], ['i 1\ni 0\n', true, false], ['i 1\ni 1\n', false, false]]) {
            const written = [];
            fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
            let config = {manual: [{name: 'PC', addr: '3.1.1.0'}], remember: false};
            const list = (bar ? 'D\t0\tis 0 "Q990H"\tis 0 "AUDIO_SYSTEM"\tii 0 3\n' : '') + 'A\tis 0 ""\nC\tmemory/system/source_type, value = 15\n';
            const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
                execute: cmd => {
                    const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                    return Promise.resolve({stdout: /IsReceiverAvailable/.test(script) ? answer : /XF86DiscretHDMI3/.test(script) ? 'on\n' : list});
                }});
            shard.start();
            const card = await shard.card();
            assert.deepEqual(await shard.cardSelect(card.rows.find(r => r.label === 'PC').id), {ok: true});
            const sam = written.filter(w => w[2] === 0x70);
            assert.deepEqual(sam, expect ? [[4, 0x05, 0x70, 0x31, 0x10]] : [], 'soundbar ' + bar + ', receiver answer ' + JSON.stringify(answer));
            assert.equal(written.filter(w => w[2] === 0x86).length, 2);
            shard.stop();
        }
    } finally { Object.assign(fs, real); }
});

test('after an OK by address a device that says <Active Source> late does not keep the switch: the address is called again', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync}, hold = internals.HOLD_MS.slice();
    let written = [];
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    internals.HOLD_MS.splice(0, hold.length, 30, 30, 30);
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    try {
        let config = {manual: [{name: 'PC', addr: '3.1.1.0'}], remember: false};
        // what the TV holds as the saved address: the Shard writes it, a late <Active Source> of the Shield overwrites it once
        let saved = '49 48', looks = 0, source = 15, writes = 0;
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: cmd => {
                const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                const v = 'db/hdmicec_service/second_depth_address, value = ' + saved + ' (String)', c = 'memory/system/source_type, value = ' + source + ' (Int32)';
                if (/vconftool set/.test(script)) { saved = '49 16'; writes++; return Promise.resolve({stdout: /XF86DiscretHDMI3/.test(script) ? 'saved\non\n' : 'saved\n'}); }
                if (/^printf "V/.test(script)) { if (++looks === 1) saved = '49 48'; return Promise.resolve({stdout: 'V\t' + 'db/hdmicec_service/second_depth_address, value = ' + saved + ' (String)\nC\t' + c + '\n'}); }
                return Promise.resolve({stdout: 'A\tis 0 ""\nC\t' + c + '\nV\t' + v + '\n'});
            }});
        shard.start();
        let card = await shard.card();
        assert.deepEqual(await shard.cardSelect(card.rows.find(r => r.label === 'PC').id), {ok: true});
        assert.equal(written.length, 2);
        await sleep(150);
        assert.deepEqual(written, [[4, 0x0F, 0x86, 0x31, 0x10], [4, 0x0F, 0x86, 0x31, 0x10], [4, 0x0F, 0x86, 0x31, 0x10]], 'called once more after the first look');
        assert.deepEqual([looks, writes], [3, 2], 'three looks, the address given to the TV again');
        assert.match(shard.status().lastOpen, /^ok: PC \(3\.1\.1\.0\), called again after 3\.1\.3\.0$/);
        card = await shard.card();
        assert.equal(card.rows.find(r => r.label === 'PC').value, 'active');
        // the TV on another input ends the watch; so does a newer OK
        written = []; looks = 0; saved = '49 16';
        card = await shard.card();
        await shard.cardSelect(card.rows.find(r => r.label === 'PC').id);
        source = 13;
        await sleep(150);
        assert.deepEqual([written.length, looks], [2, 1], 'one look, nothing more sent');
        shard.stop();
    } finally { Object.assign(fs, real); internals.HOLD_MS.splice(0, 3, ...hold); }
});

test('an address the Shard gave the TV is not learned for the device the TV happens to name', () => {
    const {learnAddr} = internals;
    const known = () => ({'cec:SHIELD': {name: 'SHIELD', type: 'PLAYBACK_DEVICE2', port: 3}, 'cec:PlayStation 5': {name: 'PlayStation 5', type: 'PLAYBACK_DEVICE1', port: 3, addr: '3.1.2.0'}});
    // the TV still names the Shield; OK on the sleeping PS5 wrote 3.1.2.0, which lies under the node saved before
    let k = known();
    assert.equal(learnAddr(k, {active: 'SHIELD', saved: '3.1.0.0'}, {active: 'SHIELD', saved: '3.1.2.0'}, {wrote: '3.1.2.0'}), false);
    assert.equal(k['cec:PlayStation 5'].addr, '3.1.2.0');
    k = known();
    assert.equal(learnAddr(k, {active: 'SHIELD', saved: '3.1.0.0'}, {active: 'SHIELD', saved: '3.1.3.0'}, {wrote: null}), true, 'the TV\'s own: learned');
});

test('a CEC device opened by its address is the marked row until a device says it is the one', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync}, hold = internals.HOLD_MS.slice();
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { return fd === 987654 ? data.length : real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    internals.HOLD_MS.splice(0, hold.length);   // no watch in this test
    try {
        // the Shield is shown and the TV names it; the PS5 sleeps, the TV does not list it, its address is known
        let config = {known: {'cec:PlayStation 5': {name: 'PlayStation 5', type: 'PLAYBACK_DEVICE1', port: 3, at: 1, addr: '3.1.2.0'}}};
        let active = 'SHIELD', saved = '49 48';
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: cmd => {
                const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                if (/ConnectToDevice/.test(script)) return Promise.resolve({stdout: 'i -1\n\nB\tx, value = ' + saved + ' (String)\nV\tx, value = ' + saved + ' (String)\n'});
                if (/XF86DiscretHDMI3/.test(script)) { saved = '49 32'; return Promise.resolve({stdout: 'saved\non\n'}); }
                return Promise.resolve({stdout: 'D\t0\tis 0 "SHIELD"\tis 0 "PLAYBACK_DEVICE2"\tii 0 3\nA\tis 0 "' + active + '"\nC\tmemory/system/source_type, value = 15 (Int32)\n' +
                    'V\tdb/hdmicec_service/second_depth_address, value = ' + saved + ' (String)\n'});
            }});
        shard.start();
        const rows = async () => (await shard.card()).rows.map(r => [r.label, r.value]);
        assert.deepEqual(await rows(), [['SHIELD', 'active'], ['PlayStation 5', 'not seen']]);
        assert.deepEqual(await shard.cardSelect((await shard.card()).rows[1].id), {ok: true});
        // the PS5 did not wake up (yet): the switch is on its input, the TV still names the Shield
        assert.deepEqual(await rows(), [['SHIELD', 'HDMI 3'], ['PlayStation 5', 'active']]);
        // the Shield says <Active Source> again (its remote): the TV saves its address, the mark goes back
        saved = '49 48';
        (await shard.card());   // within FRESH_MS the card is the cached one
        await new Promise(r => setTimeout(r, 30));
        const page = await call(shard, 'GET', 'devices');
        assert.deepEqual(page.body.items.filter(i => i.active).map(i => i.name), ['SHIELD']);
        shard.stop();
    } finally { Object.assign(fs, real); internals.HOLD_MS.splice(0, 0, ...hold); }
});

test('the device the TV names answers <Request Active Source>: its address is learned from what the TV saves then', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync}, written = [];
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    try {
        // the PC (added by hand) was shown, the TV went on naming the PS5; the address it holds is the one the Shard gave it
        let config = {manual: [{name: 'PC', addr: '3.1.1.0'}], known: {'cec:PlayStation 5': {name: 'PlayStation 5', type: 'PLAYBACK_DEVICE1', port: 3, at: 1}}};
        let saved = '49 16';
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: cmd => {
                const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                const v = 'V\tdb/hdmicec_service/second_depth_address, value = ' + saved + ' (String)\n';
                if (/ConnectToDevice/.test(script)) return Promise.resolve({stdout: 'i 0\n\n' + v.replace('V\t', 'B\t') + v});
                return Promise.resolve({stdout: 'D\t0\tis 0 "PlayStation 5"\tis 0 "PLAYBACK_DEVICE1"\tii 0 3\nA\tis 0 "PlayStation 5"\nC\tmemory/system/source_type, value = 15 (Int32)\n' + v});
            }});
        shard.start();
        const card = await shard.card();
        assert.deepEqual(await shard.cardSelect(card.rows.find(r => r.label === 'PlayStation 5').id), {ok: true});
        assert.deepEqual(written, [[2, 0x0F, 0x85]]);
        saved = '49 32';   // the PS5 answered: the TV saved 3.1.2.0
        await call(shard, 'GET', 'devices');
        assert.equal(config.known['cec:PlayStation 5'].addr, '3.1.2.0');
        shard.stop();
    } finally { Object.assign(fs, real); }
});

test('the log helper is looked for again while the page reads the log, and started when the TV ended it', async () => {
    const fs = require('fs'), os = require('os');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anynet-keep-'));
    let config = {}, alive = false, starts = 0;
    const shard = factory({id: 'anynet', dir, config: {get: () => config, set: c => { config = c; }},
        execute: () => { if (alive) return Promise.resolve({stdout: 'running\n'}); alive = true; starts++; return Promise.resolve({stdout: 'started\n'}); }});
    shard.start();
    const now = Date.now;
    try {
        const first = await call(shard, 'POST', 'cec/start', '/cec/start', '{"tv":true}');
        assert.equal(first.body.state, 'started');
        fs.appendFileSync(path.join(dir, 'cec.log'), '# hdmicec-service pid 1, fd 2, 3 threads, at most 3600 s\n');
        let log = await call(shard, 'GET', 'cec/log', '/cec/log?from=' + first.body.from + '&tap=0');
        assert.deepEqual([log.body.running, starts], [true, 1], 'a read right after the start asks for nothing');
        alive = false;                       // the TV woke up and ended the helper: no line in the log says so
        Date.now = () => now() + 9000;
        await call(shard, 'GET', 'cec/log', '/cec/log?from=' + log.body.next + '&tap=0');
        await new Promise(r => setImmediate(r));
        assert.equal(starts, 2, 'started again');
        log = await call(shard, 'GET', 'cec/log', '/cec/log?from=' + log.body.next + '&tap=0');
        assert.equal(log.body.running, false, 'not running until the new helper writes its first line');
        assert.equal(starts, 2, 'and not asked for again within the next seconds');
        shard.stop();
    } finally { Date.now = now; fs.rmSync(dir, {recursive: true, force: true}); }
});

test('a CEC device the TV calls itself: the address the TV saves for the call is kept at once', async () => {
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    let config = {};
    let saved = '49 0', scripts = [];
    const line = t => t + '\tdb/hdmicec_service/second_depth_address, value = ' + saved + ' (String)\n';
    const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
        execute: cmd => {
            const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
            scripts.push(script);
            if (/ConnectToDevice/.test(script)) { const b = line('B'); saved = '49 32'; return Promise.resolve({stdout: 'i 1\n\n' + b + line('V')}); }
            return Promise.resolve({stdout: 'D\t0\tis 0 "PlayStation 5"\tis 0 "PLAYBACK_DEVICE1"\tii 0 3\nA\tis 0 ""\nC\tmemory/system/source_type, value = 0 (Int32)\n' + line('V')});
        }});
    shard.start();
    const card = await shard.card();
    assert.deepEqual(await shard.cardSelect(card.rows[0].id), {ok: true});
    assert.equal(config.known['cec:PlayStation 5'].addr, '3.1.2.0', 'no second read needed');
    // the TV held that very address already (the PS5 was shown last): kept all the same
    await call(shard, 'POST', 'config', '/config', JSON.stringify({forget: 'cec:PlayStation 5'}));
    await call(shard, 'GET', 'devices');
    assert.equal(config.known['cec:PlayStation 5'].addr, undefined);
    assert.deepEqual(await shard.cardSelect((await shard.card()).rows[0].id), {ok: true});
    assert.equal(config.known['cec:PlayStation 5'].addr, '3.1.2.0');
    assert.match(scripts[scripts.length - 1], /^b="\$\(vconftool get db\/hdmicec_service\/second_depth_address/, 'the address before the call is read in the same run');
    shard.stop();
});

test('the TV counts a device as active while another one, opened by address, is shown: it is made to call the device itself', async () => {
    const fs = require('fs');
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    const real = {openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync}, hold = internals.HOLD_MS.slice();
    let written = [];
    fs.openSync = function (file) { return file === '/dev/micom-cec' ? 987654 : real.openSync.apply(fs, arguments); };
    fs.writeSync = function (fd, data) { if (fd === 987654) { written.push(Array.from(data)); return data.length; } return real.writeSync.apply(fs, arguments); };
    fs.closeSync = function (fd) { if (fd !== 987654) return real.closeSync.apply(fs, arguments); };
    internals.HOLD_MS.splice(0, hold.length);
    try {
        // the Shield was shown, the PC (added by hand) is opened: the TV goes on naming the Shield. Its address is not known.
        let config = {manual: [{name: 'PC', addr: '3.1.1.0'}]};
        let saved = '49 48', told = 0, calls = 0;
        const line = t => t + '\tdb/hdmicec_service/second_depth_address, value = ' + saved + ' (String)\n';
        const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
            execute: cmd => {
                const script = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                if (/ConnectToDevice/.test(script)) {
                    calls++;
                    const b = line('B');
                    if (!/SetActiveSource/.test(script)) return Promise.resolve({stdout: 'i 0\n\n' + b + line('V')});
                    told++; saved = '49 48';   // the TV is the active source now: it calls the Shield and saves its address
                    return Promise.resolve({stdout: 'i 1\n\n' + b + line('V')});
                }
                if (/XF86DiscretHDMI3/.test(script)) { saved = '49 16'; return Promise.resolve({stdout: 'saved\non\n'}); }
                return Promise.resolve({stdout: 'D\t0\tis 0 "SHIELD"\tis 0 "PLAYBACK_DEVICE2"\tii 0 3\nA\tis 0 "SHIELD"\nC\tmemory/system/source_type, value = 15 (Int32)\n' + line('V')});
            }});
        shard.start();
        let card = await shard.card();
        // OK on the Shield while it really is the one shown: nothing but <Request Active Source>
        assert.deepEqual(await shard.cardSelect(card.rows.find(r => r.label === 'SHIELD').id), {ok: true});
        assert.deepEqual([written, told], [[[2, 0x0F, 0x85]], 0]);
        written = [];
        card = await shard.card();
        assert.deepEqual(await shard.cardSelect(card.rows.find(r => r.label === 'PC').id), {ok: true});
        card = await shard.card();
        assert.deepEqual(card.rows.map(r => [r.label, r.value]), [['SHIELD', 'HDMI 3'], ['PC', 'active']]);
        written = [];
        assert.deepEqual(await shard.cardSelect(card.rows.find(r => r.label === 'SHIELD').id), {ok: true});
        assert.deepEqual([told, written], [1, []], 'SetActiveSource, then ConnectToDevice again: the TV sends <Set Stream Path> itself');
        assert.equal(config.known['cec:SHIELD'].addr, '3.1.3.0', 'and the address it saved is kept: next time <Set Stream Path> goes straight to it');
        shard.stop();
    } finally { Object.assign(fs, real); internals.HOLD_MS.splice(0, 0, ...hold); }
});

test('the address of the device shown last, held while the TV is on another input, is learned when the device comes back', async () => {
    const factory = require(path.join(__dirname, '../plugins/anynet/index.js'));
    let config = {};
    let active = '', saved = '49 48', source = 13;
    const shard = factory({id: 'anynet', dir: '/nonexistent', config: {get: () => config, set: c => { config = c; }},
        execute: () => Promise.resolve({stdout: 'D\t0\tis 0 "SHIELD"\tis 0 "PLAYBACK_DEVICE2"\tii 0 3\nA\tis 0 "' + active + '"\nC\tmemory/system/source_type, value = ' + source + ' (Int32)\n' +
            'V\tdb/hdmicec_service/second_depth_address, value = ' + saved + ' (String)\n'})});
    shard.start();
    await call(shard, 'GET', 'devices');        // HDMI 1 shown, nothing active, the TV holds the Shield's address
    active = 'SHIELD'; source = 15;             // the Shield's remote: it says <Active Source>
    await call(shard, 'GET', 'devices');
    assert.equal(config.known['cec:SHIELD'].addr, '3.1.3.0');
    // a soundbar input held while nothing is active stays what it is: a node, never a device's address
    await call(shard, 'POST', 'config', '/config', JSON.stringify({forget: 'cec:SHIELD'}));
    active = ''; saved = '49 0';
    await call(shard, 'GET', 'devices');
    active = 'SHIELD';
    await call(shard, 'GET', 'devices');
    assert.equal(config.known['cec:SHIELD'].addr, undefined);
    shard.stop();
});
