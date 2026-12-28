'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm'), http = require('http'), zlib = require('zlib');
const {EventEmitter} = require('events');
const dir = path.join(__dirname, '../plugins/xtream');
const source = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
const {verifyPayload} = require('../scripts/build-xtream-helper.cjs');

// A fake bridge on 127.0.0.1: serves a catalog, a logo and one non-image "logo"; `hang` never answers.
function startBridge(catalog) {
    const seen = [], sockets = new Set();
    const server = http.createServer((req, res) => {
        seen.push(req.url);
        if (req.url === '/catalog.json') { res.writeHead(200, {'Content-Type': 'application/json'}); return res.end(JSON.stringify(catalog)); }
        if (req.url === '/logo/1') { res.writeHead(200, {'Content-Type': 'image/png'}); return res.end('PNG'); }
        if (req.url === '/logo/2') { res.writeHead(200, {'Content-Type': 'text/html'}); return res.end('<html>'); }
        if (req.url === '/hang') return;   // never answers
        res.writeHead(404); res.end();
    });
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
        server, seen, sockets, port: server.address().port,
        close: () => new Promise(done => { sockets.forEach(s => s.destroy()); server.close(done); })
    })));
}

// Loads index.js (ES5) in a fresh context with a fake ctx. `config` is the initial config.json content.
function fixture(config, options = {}) {
    const calls = [];
    let stored = config;
    const context = {
        module: {exports: {}}, Buffer, Promise, Date, __dirname: dir,
        require(name) {
            if (name === 'fs') return fs;
            if (name === 'path') return path;
            if (name === 'http') return http;
            throw Error('Unexpected module ' + name);
        }
    };
    vm.runInNewContext(source, context);
    const plugin = context.module.exports({
        id: 'xtream', dir: options.dir || "/shard dir/o'wner",
        config: {get() { return JSON.parse(JSON.stringify(stored)); }, set(value) { stored = JSON.parse(JSON.stringify(value)); }},
        execute(command, timeout) {
            calls.push({command, timeout});
            return options.execute ? options.execute(command) : Promise.resolve({exit_code: 0, stdout: '', stderr: ''});
        }
    });
    return {plugin, calls, config: () => stored};
}

// Calls plugin.route() with a fake request/response and resolves with what the route answered (or {handled: false}).
function call(plugin, method, sub, body) {
    return new Promise((resolve, reject) => {
        const req = new EventEmitter(), res = new EventEmitter(), chunks = [];
        req.method = method; req.url = '/' + sub; req.headers = {};
        Object.assign(res, {
            statusCode: 200, headersSent: false,
            writeHead(code, headers) { this.statusCode = code; this.headers = headers || {}; this.headersSent = true; return this; },
            write(data) { chunks.push(Buffer.from(data)); return true; },
            end(data) {
                if (data != null) this.write(data);
                resolve({handled: true, status: this.statusCode, headers: this.headers || {}, body: Buffer.concat(chunks).toString('utf8')});
            }
        });
        let handled;
        try { handled = plugin.route(req, res, sub); } catch (error) { return reject(error); }
        if (handled === false) return resolve({handled: false});
        if (body != null) process.nextTick(() => { req.emit('data', Buffer.from(body)); req.emit('end'); });
        else process.nextTick(() => req.emit('end'));
    });
}
// Objects made inside the vm context have another Object prototype; compare them as plain JSON.
const plain = v => JSON.parse(JSON.stringify(v));
const json = r => JSON.parse(r.body);

test('helper verification compares the SHA-256 of the decoded DLL and rejects changed code', () => {
    const rebuilt = Buffer.from('managed helper fixture');
    for (const level of [1, 9]) {
        const hashes = verifyPayload(rebuilt, zlib.gzipSync(rebuilt, {level}).toString('base64'));
        assert.equal(hashes.rebuiltSha256, hashes.embeddedSha256);
        assert.match(hashes.rebuiltSha256, /^[a-f0-9]{64}$/);
    }
    assert.throws(() => verifyPayload(rebuilt, zlib.gzipSync(Buffer.from('different DLL')).toString('base64')), /SHA-256 mismatch/);
});

test('the committed payload decodes to a managed DLL and the Shard carries no personal address', () => {
    const dll = zlib.gunzipSync(Buffer.from(fs.readFileSync(path.join(dir, 'OpenPlayer.dll.gz.b64'), 'utf8').trim(), 'base64'));
    assert.equal(dll.slice(0, 2).toString(), 'MZ');
    for (const file of ['index.js', 'ui.html', 'OpenPlayer.cs', 'README.md', 'manifest.json']) {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        const ips = (text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || []).filter(ip => ip !== '127.0.0.1');
        assert.deepEqual(ips, [], file + ' mentions an IP address');
        assert.doesNotMatch(text, /\/home\/(?!owner)/, file + ' mentions a user home');
    }
    assert.doesNotMatch(dll.toString('latin1'), /\b\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}\b/);
});

test('without a configuration nothing throws and every route that needs the bridge answers a readable error', async () => {
    const f = fixture({});
    for (const [method, sub] of [['GET', 'catalog.json'], ['GET', 'health'], ['GET', 'logo/1'], ['POST', 'play/1'], ['POST', 'open']]) {
        const r = await call(f.plugin, method, sub);
        assert.equal(r.status, 503, method + ' ' + sub);
        assert.match(json(r).error, /não configurada/);
    }
    const config = await call(f.plugin, 'GET', 'config');
    assert.deepEqual(json(config), {configured: false});
    const ui = await call(f.plugin, 'GET', 'ui');
    assert.equal(ui.status, 200);
    assert.match(ui.body, /Ponte não configurada/);
    assert.deepEqual(plain(f.plugin.status()), {configured: false, channels: null});
    assert.equal((await call(f.plugin, 'GET', 'nope')).handled, false);
    assert.equal(f.calls.length, 0, 'nothing was executed');
});

test('card, cardSelect and launch answer without a configuration and run nothing', async () => {
    const f = fixture({});
    const card = f.plugin.card();
    assert.deepEqual(Array.from(card.rows, r => r.id), ['open']);
    assert.match(card.note, /não configurada/);
    assert.deepEqual(plain(await f.plugin.cardSelect('open')), {ok: false, note: 'Ponte não configurada'});
    assert.equal((await f.plugin.cardSelect('other')).ok, false);
    assert.equal(await f.plugin.launch('local.xtream.catalog'), false);
    assert.equal(f.calls.length, 0);
});

test('an invalid stored config counts as not configured', async () => {
    for (const bad of [
        {bridgeHost: "x'; rm -rf /; '", bridgePort: 80}, {bridgeHost: '999.1.1.1', bridgePort: 80}, {bridgeHost: '10.1', bridgePort: 80},
        {bridgeHost: 'bridge.lan', bridgePort: 0}, {bridgeHost: 'bridge.lan', bridgePort: 65536}, {bridgeHost: 'bridge.lan', bridgePort: '80x'},
        {bridgeHost: 'bridge.lan/x', bridgePort: 80}, {bridgeHost: '-bad.lan', bridgePort: 80}, {bridgeHost: 'bridge.lan'}, {bridgePort: 80}, {bridgeHost: 5, bridgePort: 80}
    ]) {
        const f = fixture(bad);
        assert.equal(f.plugin.status().configured, false, JSON.stringify(bad));
        assert.equal((await call(f.plugin, 'POST', 'open')).status, 503);
    }
    assert.equal(fixture({bridgeHost: 'bridge', bridgePort: '8080'}).plugin.status().configured, true);
    assert.equal(fixture({bridgeHost: '192.0.2.7', bridgePort: 65535}).plugin.status().configured, true);
});

test('saving the configuration validates host and port and keeps nothing on a rejection', async () => {
    const f = fixture({});
    for (const body of ['{', '[]', 'null', JSON.stringify({bridgeHost: 'a b', bridgePort: 80}), JSON.stringify({bridgeHost: '1.2.3.256', bridgePort: 80}),
        JSON.stringify({bridgeHost: 'bridge.lan', bridgePort: 70000}), JSON.stringify({bridgeHost: 'bridge.lan', bridgePort: 'abc'}), JSON.stringify({bridgeHost: 'bridge.lan'})]) {
        const r = await call(f.plugin, 'POST', 'config', body);
        assert.equal(r.status, 400, body);
        assert.equal(json(r).ok, false);
    }
    assert.deepEqual(f.config(), {});
    assert.equal((await call(f.plugin, 'POST', 'config', 'x'.repeat(5000))).status, 400);
    const ok = await call(f.plugin, 'POST', 'config', JSON.stringify({bridgeHost: 'bridge.lan', bridgePort: '8080'}));
    assert.equal(ok.status, 200);
    assert.deepEqual(f.config(), {bridgeHost: 'bridge.lan', bridgePort: 8080});
    assert.deepEqual(json(await call(f.plugin, 'GET', 'config')), {configured: true, host: 'bridge.lan', port: 8080});
});

test('the catalog, the logos and play come from the configured bridge', async () => {
    const bridge = await startBridge([{id: '1', name: 'One', genre: 'News', logo: '/logo/1'}, {id: '2', name: 'Two'}]);
    try {
        const f = fixture({bridgeHost: '127.0.0.1', bridgePort: bridge.port});
        const catalog = await call(f.plugin, 'GET', 'catalog.json');
        assert.equal(catalog.status, 200);
        assert.deepEqual(json(catalog).map(r => [r.id, r.name, r.number]), [['1', 'One', 3000], ['2', 'Two', 3001]]);
        assert.deepEqual(json(await call(f.plugin, 'GET', 'health')), {ok: true, channels: 2});
        assert.equal(bridge.seen.filter(u => u === '/catalog.json').length, 1, 'the catalog is cached');
        assert.deepEqual(plain(f.plugin.status()), {configured: true, channels: 2});

        const png = await call(f.plugin, 'GET', 'logo/1');
        assert.equal(png.status, 200);
        assert.equal(png.headers['Content-Type'], 'image/png');
        assert.equal((await call(f.plugin, 'GET', 'logo/2')).status, 415);
        assert.equal((await call(f.plugin, 'GET', 'logo/3')).status, 404);
        assert.equal((await call(f.plugin, 'GET', 'logo/1/../x')).handled, false);

        assert.equal(json(await call(f.plugin, 'POST', 'play/9')).error, 'Canal desconhecido');
        assert.equal(f.calls.length, 0);
        const play = await call(f.plugin, 'POST', 'play/2');
        assert.deepEqual(json(play), {ok: true});
        assert.equal(f.calls.length, 1);
        assert.match(f.calls[0].command, /\/usr\/bin\/dotnet '\/shard dir\/o'\\''wner\/OpenPlayer\.dll' 'http:\/\/127\.0\.0\.1:\d+' 2$/);
        assert.equal(f.calls[0].timeout, 9000);
    } finally { await bridge.close(); }
});

test('a bad catalog is refused and an unreachable bridge gives a readable error', async () => {
    for (const catalog of [[], {id: '1'}, [{id: 'x', name: 'Bad id'}], [{id: '1'}], [null]]) {
        const bridge = await startBridge(catalog);
        try {
            const f = fixture({bridgeHost: '127.0.0.1', bridgePort: bridge.port});
            const r = await call(f.plugin, 'GET', 'catalog.json');
            assert.equal(r.status, 503, JSON.stringify(catalog));
            assert.equal(json(r).error, 'Catálogo indisponível');
        } finally { await bridge.close(); }
    }
    const closed = await startBridge([]);
    const port = closed.port;
    await closed.close();
    const f = fixture({bridgeHost: '127.0.0.1', bridgePort: port});
    assert.equal((await call(f.plugin, 'GET', 'catalog.json')).status, 503);
    assert.equal((await call(f.plugin, 'POST', 'play/1')).status, 502);
    assert.equal(f.calls.length, 0);
});

test('launch passes the validated origin, handles the lock and the stale unit, and reports a failure', async () => {
    const f = fixture({bridgeHost: 'bridge.lan', bridgePort: 8080}, {dir: '/data/xtream'});
    assert.equal(await f.plugin.launch('com.other.app'), false);
    assert.equal(await f.plugin.launch('local.xtream.catalog'), true);
    const command = f.calls[0].command;
    assert.match(command, /^set -eu; exec 9>'\/data\/xtream\/player\.lock'; \/usr\/bin\/flock -n 9; /);
    assert.match(command, /systemctl kill -s KILL vetro-xtream-player\.service/);
    assert.match(command, /reset-failed vetro-xtream-player\.service/);
    assert.match(command, /base64 -d < '\/data\/xtream\/OpenPlayer\.dll\.gz\.b64' \| gzip -d > '\/data\/xtream\/OpenPlayer\.dll\.new'/);
    assert.match(command, /\/usr\/bin\/dotnet '\/data\/xtream\/OpenPlayer\.dll' 'http:\/\/bridge\.lan:8080'$/);
    assert.deepEqual(plain(await f.plugin.cardSelect('open')), {ok: true, note: 'Catálogo aberto na TV'});
    assert.equal(json(await call(f.plugin, 'POST', 'open')).ok, true);
    assert.equal(f.calls.length, 3);

    const failing = fixture({bridgeHost: 'bridge.lan', bridgePort: 8080}, {execute: () => Promise.resolve({exit_code: 1, stderr: 'busy'})});
    const r = await call(failing.plugin, 'POST', 'open');
    assert.equal(r.status, 502);
    assert.match(json(r).error, /rc=1: busy/);
    await assert.rejects(failing.plugin.launch('local.xtream.catalog'), /rc=1/);
    await assert.rejects(failing.plugin.cardSelect('open'), /rc=1/);
});

test('stop closes the player, destroys requests in flight and never rejects', async () => {
    const hang = http.createServer(() => {});
    await new Promise(resolve => hang.listen(0, '127.0.0.1', resolve));
    const sockets = new Set();
    hang.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    try {
        const f = fixture({bridgeHost: '127.0.0.1', bridgePort: hang.address().port});
        const pending = call(f.plugin, 'GET', 'catalog.json');
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(sockets.size, 1, 'the request reached the bridge');
        await f.plugin.stop();
        assert.equal((await pending).status, 503);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(sockets.size, 0, 'stop() closed the socket');
        assert.equal(f.calls.length, 1);
        assert.equal(f.calls[0].command, 'systemctl stop --no-block vetro-xtream-player.service 2>/dev/null || true');
    } finally { sockets.forEach(s => s.destroy()); await new Promise(resolve => hang.close(resolve)); }

    const broken = fixture({}, {execute: () => Promise.reject(new Error('no exec'))});
    await broken.plugin.stop();
    const closed = await call(broken.plugin, 'POST', 'close');
    assert.equal(closed.status, 502);
});
