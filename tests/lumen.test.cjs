'use strict';
// The pure parts of the Lumen Shard: settings cleaning, the uninstall rule, and who may call the Home.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
// plugins/lumen in the Vetro Shards catalog, shard/lumen in the project's own repository
const dir = ['../plugins/lumen', '../shard/lumen'].map(d => path.join(__dirname, d)).find(d => fs.existsSync(d));
const lumen = require(path.join(dir, 'index.js'));

test('cleanConfig keeps only known keys, each checked', () => {
    const c = lumen.cleanConfig({
        ha: {url: 'http://ha.local:8123///', token: '  abc  '},
        weather: {source: 'internet', city: 'x'.repeat(100), unit: 'k', lat: '45.12345', lon: '12.5'},
        info: [{entity: 'sensor.power', label: 'Power', icon: 'bolt'}, {entity: 'bad entity'}, {entity: 'sensor.a'},
            {entity: 'sensor.b'}, {entity: 'sensor.c'}],
        hidden: ['ok.slug', 'rm -rf /', 'a;b'],
        order: ['a', 'b', 'a'],
        wallpaper: {set: 'https://elsewhere.example/'},
        darkening: 500, idleMinutes: 'x',
        selfAppId: 'x; reboot',
        evil: true
    }, {});
    assert.equal(c.consentKeys, true);
    assert.equal(lumen.cleanConfig({consentKeys: false}, c).consentKeys, false);
    assert.equal(lumen.cleanConfig({consentKeys: 'no'}, c).consentKeys, true);
    assert.equal(c.ha.url, 'http://ha.local:8123');
    assert.equal(c.ha.token, 'abc');
    assert.equal(c.weather.source, 'internet');
    assert.equal(c.weather.city.length, 40);
    assert.equal(c.weather.unit, lumen.DEFAULTS.weather.unit);
    assert.equal(c.weather.lat, 45.1235);
    assert.equal(c.info.length, 4);
    assert.equal(c.info[0].icon, 'bolt');
    assert.equal(c.info[1].icon, 'dot');
    assert.deepEqual(c.hidden, ['ok.slug']);
    assert.deepEqual(c.order, ['a', 'b']);
    assert.equal(c.wallpaper.set, lumen.DEFAULTS.wallpaper.set);
    assert.equal(c.darkening, 100);
    assert.equal(c.idleMinutes, lumen.DEFAULTS.idleMinutes);
    assert.equal(c.selfAppId, lumen.DEFAULTS.selfAppId);
    assert.equal(c.evil, undefined);
});

test('cleanConfig keeps the token when left blank and clears it only when asked', () => {
    const old = {ha: {url: 'http://ha:8123', token: 'secret'}};
    assert.equal(lumen.cleanConfig({ha: {token: '   '}}, old).ha.token, 'secret');
    assert.equal(lumen.cleanConfig({ha: {clearToken: true}}, old).ha.token, '');
    assert.equal(lumen.cleanConfig({ha: {url: 'javascript:alert(1)'}}, old).ha.url, 'http://ha:8123');
    assert.equal(lumen.cleanConfig(null, old).ha.token, 'secret');
});

test('removableIn follows Vetro\'s rule: user package, removable, nothing protected, never Vetro or Lumen', () => {
    const inv = [
        {appId: 'AbCdEfGhIj.App', packageId: 'AbCdEfGhIj', system: false, removable: true},
        {appId: 'com.samsung.tv.store', packageId: 'store', system: true, removable: true},
        {appId: 'KlMnOpQrSt.App', packageId: 'KlMnOpQrSt', system: false, removable: false},
        {appId: 'UvWxYz0123.Main', packageId: 'UvWxYz0123', system: false, removable: true},
        {appId: 'UvWxYz0123.Service', packageId: 'UvWxYz0123', system: false, removable: true, protected: true},
        {appId: 'vetrotvapp.Vetro', packageId: 'vetrotvapp', system: false, removable: true},
        {appId: 'LumenTV001.Lumen', packageId: 'LumenTV001', system: false, removable: true}
    ];
    assert.equal(lumen.removableIn(inv, 'AbCdEfGhIj.App', 'LumenTV001.Lumen'), true);
    assert.equal(lumen.removableIn(inv, 'com.samsung.tv.store', 'LumenTV001.Lumen'), false);
    assert.equal(lumen.removableIn(inv, 'KlMnOpQrSt.App', 'LumenTV001.Lumen'), false);
    assert.equal(lumen.removableIn(inv, 'UvWxYz0123.Main', 'LumenTV001.Lumen'), false, 'a protected app in the package');
    assert.equal(lumen.removableIn(inv, 'vetrotvapp.Vetro', 'LumenTV001.Lumen'), false);
    assert.equal(lumen.removableIn(inv, 'LumenTV001.Lumen', 'LumenTV001.Lumen'), false);
    assert.equal(lumen.removableIn(inv, 'Missing000.App', 'LumenTV001.Lumen'), false);
});

test('only the TV itself may call the Home', () => {
    const own = ['127.0.0.1', '::1', '192.168.1.20'];
    assert.equal(lumen.isOwnAddress('::ffff:192.168.1.20', own), true);
    assert.equal(lumen.isOwnAddress('127.0.0.1', own), true);
    assert.equal(lumen.isOwnAddress('192.168.1.21', own), false);
    assert.equal(lumen.isOwnAddress(undefined, own), false);
});

test('a page from another origin is refused', () => {
    const own = ['127.0.0.1', '::1', '192.168.1.20'];
    for (const ok of [undefined, '', 'null', 'file://', 'http://192.168.1.20:8131', 'http://localhost:8131', 'http://[::1]:8131']) {
        assert.equal(lumen.originAllowed(ok, own), true, String(ok));
    }
    for (const bad of ['http://192.168.1.21:8131', 'https://192.168.1.20', 'http://evil.example', 'http://192.168.1.20.evil.example',
        'http://192.168.1.20:8131/path', 'chrome-extension://x']) {
        assert.equal(lumen.originAllowed(bad, own), false, bad);
    }
});

test('every wallpaper set names four files with a fixed SHA-256 on raw.githubusercontent.com', () => {
    for (const [name, set] of Object.entries(lumen.WALL_SETS)) {
        assert.match(set.base, /^https:\/\/raw\.githubusercontent\.com\/(rorygallagher2024\/glasshouse-wallpapers\/v2|itsjustdeepred\/lumen\/main\/wallpapers\/hearth)\/$/, name);
        assert.deepEqual(Object.keys(set.files).sort(), ['afternoon', 'evening', 'morning', 'night'], name);
        for (const [file, sha] of Object.values(set.files)) {
            assert.match(file, /^[a-z/]+\.jpg$/, name);
            assert.match(sha, /^[0-9a-f]{64}$/, name);
        }
    }
});

test('a consent banner gets the remote, a page at rest does not', () => {
    assert.equal(lumen.wantsRemote(31, 'In Rai abbiamo a cuore la tua privacy | Acconsento | Continua senza accettare'), true);
    assert.equal(lumen.wantsRemote(31, 'Premi il | tasto su | per aprire'), false);          // navigation keys kept at rest
    assert.equal(lumen.wantsRemote(15, 'Cookie'), false);                                    // colour keys only: nothing to choose
    assert.equal(lumen.wantsRemote(-1, 'Cookie'), false);
    assert.equal(lumen.wantsRemote(0x10, 'WIR BRAUCHEN IHRE ZUSTIMMUNG'), true);
    assert.equal(lumen.wantsRemote(0x10, 'Αποδοχή όλων'), true);
    assert.equal(lumen.wantsRemote(0x10, 'Wyrażam zgodę'), true);
    assert.equal(lumen.wantsRemote(0x10, ''), false);
});

test('the tuner log says whether it is on screen and who has the keys', () => {
    assert.deepEqual(lumen.tunerState('+1ms shown\n+2ms front: Own pid 20043 (tuner shown)\n+3ms command hide\n+4ms hidden\n' +
        '+5ms takeover: org.tizen.tv-viewer status 2 -> 3 (tuner hidden)\n+6ms front: Other org.tizen.hbbtv (tuner hidden)\n'), {shown: false, front: 'org.tizen.hbbtv'});
    assert.deepEqual(lumen.tunerState('+6ms front: Tv org.tizen.tv-viewer (tuner hidden)\n+7ms shown\n+9ms key 88 from event17\n'), {shown: true, front: 'Tv'});
    assert.deepEqual(lumen.tunerState(''), {shown: null, front: null});
});

test('WebSocket frames: a masked text frame out, text frames in', () => {
    const unmask = f => {
        const long = (f[1] & 0x7f) === 126, n = long ? f.readUInt16BE(2) : f[1] & 0x7f, at = long ? 4 : 2;
        assert.equal(f[0], 0x81); assert.ok(f[1] & 0x80);
        return Buffer.from(Array.from(f.slice(at + 4, at + 4 + n), (b, i) => b ^ f[at + i % 4])).toString('utf8');
    };
    assert.equal(unmask(lumen.wsFrame('héllo')), 'héllo');
    const big = 'x'.repeat(1400);
    assert.equal(unmask(lumen.wsFrame(big)), big);
    const server = Buffer.concat([Buffer.from([0x81, 5]), Buffer.from('hello'), Buffer.from([0x89, 0]), Buffer.from([0x81, 126, 0, 200]), Buffer.from('y'.repeat(200)), Buffer.from([0x81, 9, 0x61])]);
    const [texts, used] = lumen.wsFrames(server);
    assert.deepEqual(texts, ['hello', 'y'.repeat(200)]);
    assert.equal(used, 7 + 2 + 204);                                                         // the last frame is not whole yet
});

test('the tuner steps aside for a consent banner and is called back until it stays', async () => {
    const os = require('os'), http = require('http'), crypto = require('crypto');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-consent-'));
    const log = path.join(tmp, 'tuner.log');
    fs.writeFileSync(log, '+1ms shown\n+2ms front: Own pid 1 (tuner shown)\n');
    // a stand-in for the HbbTV app's DevTools port: one page, which answers Runtime.evaluate with what the test sets
    let page = {k: 31, t: 'Premi il | tasto su | per aprire'};
    const server = http.createServer((req, res) => res.end(JSON.stringify([{type: 'page', id: 'ABC123', url: 'https://example.test/'}])));
    server.on('upgrade', (req, sock) => {
        const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
        sock.on('error', () => {});
        sock.on('data', f => {
            const long = (f[1] & 0x7f) === 126, n = long ? f.readUInt16BE(2) : f[1] & 0x7f, at = long ? 4 : 2;
            const msg = JSON.parse(Buffer.from(Array.from(f.slice(at + 4, at + 4 + n), (b, i) => b ^ f[at + i % 4])).toString('utf8'));
            const out = Buffer.from(JSON.stringify({id: msg.id, result: {result: {type: 'string', value: JSON.stringify(page)}}}));
            sock.write(Buffer.concat([Buffer.from([0x81, 126, out.length >> 8, out.length & 0xff]), out]));
        });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    Object.assign(process.env, {LUMEN_HBBTV_PORT: String(server.address().port), LUMEN_TUNER_LOG: log, LUMEN_TUNER_CTL: path.join(tmp, 'ctl'), LUMEN_SHARE: tmp});
    const file = path.join(dir, 'index.js');
    delete require.cache[require.resolve(file)];
    const told = [];
    let refuse = 1;                                    // the tuner undoes the first "show", as Vetro 0.7.4 may
    const shard = require(file)({
        config: {get: () => ({port: 18131}), set: () => {}},
        execute: cmd => {
            const word = /^echo (\w+) > /.exec(cmd)[1];
            told.push(word);
            if (word === 'hide') fs.appendFileSync(log, '+3ms hidden\n+4ms front: Other org.tizen.hbbtv (tuner hidden)\n');
            else if (refuse-- > 0) fs.appendFileSync(log, '+5ms shown\n+6ms takeover: org.tizen.tv-viewer status 3, another app has the keys, hiding the tuner\n+7ms hidden\n');
            else fs.appendFileSync(log, '+8ms shown\n+9ms front: Own pid 1 (tuner shown)\n');
            return Promise.resolve({stdout: ''});
        }
    });
    const until = async (what, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (what()) return true; await new Promise(r => setTimeout(r, 100)); } return what(); };
    shard.start();
    try {
        await new Promise(r => setTimeout(r, 3000));
        assert.deepEqual(told, [], 'a page at rest leaves the tuner alone');
        page = {k: 31, t: 'We care about your privacy | Accept | Continue without accepting'};
        assert.ok(await until(() => told.length === 1, 4000));
        assert.deepEqual(told, ['hide']);
        assert.equal(shard.status().consent.steppedAside, true);
        await new Promise(r => setTimeout(r, 2600));
        assert.deepEqual(told, ['hide'], 'nothing more while the banner asks');
        page = {k: 31, t: ''};
        assert.ok(await until(() => shard.status().consent.steppedAside === false, 8000));
        assert.deepEqual(told, ['hide', 'show', 'show']);
    } finally {
        shard.stop(); server.close();
        for (const k of ['LUMEN_HBBTV_PORT', 'LUMEN_TUNER_LOG', 'LUMEN_TUNER_CTL', 'LUMEN_SHARE']) delete process.env[k];
        fs.rmSync(tmp, {recursive: true, force: true});
    }
});

test('the app row stays right when Vetro answers with its old list instead of the installed apps', async () => {
    const os = require('os'), http = require('http');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-apps-'));
    const app = (appId, name) => ({appId, name, packageId: appId.split('.')[0], show: true, disabled: false, system: false, removable: true});
    const old = (appId, name) => ({appId, name, packageId: appId.split('.')[0], show: true});
    fs.writeFileSync(path.join(tmp, 'vetro-dock-apps.tsv'), 'video\tVideo\tVideoApp01.Video\ngone\tGone\tGoneApp001.Gone\n');
    fs.writeFileSync(path.join(tmp, 'vetro-dock-allapps.tsv'), 'video\tVideo\tVideoApp01.Video\ngone\tGone\tGoneApp001.Gone\n');
    const live = {source: 'package registry + public probe', apps: [app('VideoApp01.Video', 'Video'), app('NewApp0001.New', 'New')]};
    const stale = {source: 'public probe', registryError: 'agent not connected', apps: [old('VideoApp01.Video', 'Video'), old('GoneApp001.Gone', 'Gone')]};
    let status = 200, answer = live;
    const vetro = http.createServer((req, res) => { res.statusCode = req.url === '/apps' ? status : 404; res.end(JSON.stringify(req.url === '/apps' ? answer : {})); });
    await new Promise(r => vetro.listen(0, '127.0.0.1', r));
    process.env.LUMEN_SHARE = tmp;
    const file = path.join(dir, 'index.js'), PORT = 18132, now = Date.now;
    const start = async () => {
        delete require.cache[require.resolve(file)];
        const shard = require(file)({
            config: {get: () => ({port: PORT, bind: '127.0.0.1', vetroPort: vetro.address().port, consentKeys: false, weather: {source: 'off'}, rows: {apps: true, inputs: false}, added: ['app-NewApp0001.New']}), set: () => {}},
            execute: () => Promise.resolve({exit_code: 0, stdout: ''})
        });
        shard.start();
        await new Promise(r => setTimeout(r, 200));
        return shard;
    };
    const get = url => new Promise((ok, no) => http.get({host: '127.0.0.1', port: PORT, path: url, agent: false}, res => { let b = ''; res.on('data', c => b += c); res.on('end', () => ok(JSON.parse(b))); }).on('error', no));
    const row = async () => { const d = await get('/api/state'); return {apps: d.apps.filter(a => !a.special).map(a => a.label), partial: d.partial}; };
    const good = {apps: ['Video', 'New'], partial: false}, kept = {apps: ['Video', 'New'], partial: true};
    let shard = await start(), ahead = 0;
    Date.now = () => now() + ahead;
    try {
        assert.deepEqual(await row(), good);
        for (const [s, a] of [[200, stale], [500, {error: 'busy'}], [200, {apps: stale.apps}], [200, {apps: []}]]) {
            status = s; answer = a; ahead += 31000;     // past the half minute an answer is kept
            assert.deepEqual(await row(), kept, JSON.stringify(a));
            const all = (await get('/api/allapps')).apps.map(x => x.label);
            assert.ok(all.includes('New') && !all.includes('Gone'), all.join());
        }
        // the TV switched off and on: only what is on disk, and Vetro still on its old list
        shard.stop(); status = 200; answer = stale; shard = await start();
        assert.deepEqual(await row(), kept);
        // Vetro reads the registry again: the app installed or removed meanwhile follows
        answer = {source: live.source, apps: [live.apps[1]]};
        assert.deepEqual(await row(), {apps: ['New'], partial: false});
    } finally {
        Date.now = now; shard.stop(); vetro.close(); delete process.env.LUMEN_SHARE;
        fs.rmSync(tmp, {recursive: true, force: true});
    }
});

// A Shard with its own port and made-up neighbours; what the tests below share.
function startShard(config, env = {}, execute = () => Promise.resolve({exit_code: 0, stdout: ''})) {
    const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lumen-shard-')), file = path.join(dir, 'index.js');
    Object.assign(env, {LUMEN_SHARE: tmp});
    Object.assign(process.env, env);
    delete require.cache[require.resolve(file)];
    const mod = require(file), PORT = 18133;
    let cfg = Object.assign({port: PORT, consentKeys: false, weather: {source: 'off'}}, config);
    const shard = mod({config: {get: () => cfg, set: c => { cfg = c; }}, execute});
    shard.start();
    const call = (method, url, body, headers = {'content-type': 'application/json'}) => new Promise((ok, no) => {
        const req = require('http').request({host: '127.0.0.1', port: PORT, path: url, method, headers, agent: false}, res => {
            let b = ''; res.on('data', c => b += c); res.on('end', () => ok({status: res.statusCode, body: b ? JSON.parse(b) : null}));
        });
        req.on('error', no); req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
    });
    const stop = () => { shard.stop(); for (const k of Object.keys(env)) delete process.env[k]; fs.rmSync(tmp, {recursive: true, force: true}); };
    return new Promise(r => setTimeout(() => r({mod, shard, call, stop, tmp, config: () => cfg}), 150));
}

test('a body that is JSON but not an object is an empty request, not a crash', async () => {
    const s = await startShard({});
    try {
        for (const body of ['null', '5', '"x"']) assert.equal((await s.call('POST', '/api/open', body)).status, 409, body);
        assert.equal((await s.call('POST', '/api/ha/act', 'null')).status, 409);
    } finally { s.stop(); }
});

// a made-up Home Assistant with one lamp; toggling it takes `slow` ms, as some lamps do
async function lampHa(slow) {
    const http = require('http'), ha = {on: false};
    ha.server = http.createServer((req, res) => {
        if (req.url.startsWith('/api/services/')) return setTimeout(() => { ha.on = !ha.on; res.end('[]'); }, slow);
        res.end(JSON.stringify({entity_id: 'light.lamp', state: ha.on ? 'on' : 'off', attributes: {friendly_name: 'Lamp', supported_color_modes: ['onoff']}}));
    });
    await new Promise(r => ha.server.listen(0, '127.0.0.1', r));
    ha.config = {ha: {url: 'http://127.0.0.1:' + ha.server.address().port, token: 't'}, cards: [{entity: 'light.lamp', name: ''}], rows: {apps: false, inputs: false, ha: true}};
    return ha;
}

test('a card read while it is being switched does not come back as it was', async () => {
    const ha = await lampHa(400), s = await startShard(ha.config);
    try {
        const act = s.call('POST', '/api/ha/act', {entity: 'light.lamp', op: 'toggle'});
        await new Promise(r => setTimeout(r, 150));
        assert.equal((await s.call('GET', '/api/ha')).body.cards[0].on, false);              // the page's own poll, meanwhile
        assert.equal((await act).body.cards[0].on, true);
        assert.equal((await s.call('GET', '/api/ha')).body.cards[0].on, true);
    } finally { s.stop(); ha.server.close(); }
});

test('with the internet down, switching a card does not wait for the weather each time', async () => {
    const http = require('http'), ha = await lampHa(0);
    let asked = 0;
    const meteo = http.createServer((req, res) => { asked++; res.statusCode = 503; res.end('{}'); });
    await new Promise(r => meteo.listen(0, '127.0.0.1', r));
    const s = await startShard(Object.assign({}, ha.config, {weather: {source: 'internet', city: 'X', lat: 1, lon: 2, unit: 'c'}}), {LUMEN_METEO: 'http://127.0.0.1:' + meteo.address().port});
    try {
        assert.equal((await s.call('GET', '/api/ha')).body.weather, null);
        await s.call('POST', '/api/ha/act', {entity: 'light.lamp', op: 'toggle'});
        await s.call('POST', '/api/ha/act', {entity: 'light.lamp', op: 'toggle'});
        assert.equal(asked, 1);
        await s.call('POST', '/api/settings', {weather: {unit: 'f'}});                         // a change of settings asks again at once
        await s.call('GET', '/api/ha');
        assert.equal(asked, 2);
    } finally { s.stop(); ha.server.close(); meteo.close(); }
});

test('a wallpaper set chosen while another downloads is downloaded too', async () => {
    const http = require('http'), crypto = require('crypto');
    const pics = http.createServer((req, res) => setTimeout(() => res.end('picture ' + req.url), 60));
    await new Promise(r => pics.listen(0, '127.0.0.1', r));
    const s = await startShard({wallpaper: {set: 'none'}});
    for (const name of ['landscape', 'abstract']) {
        const set = s.mod.WALL_SETS[name];
        set.base = 'http://127.0.0.1:' + pics.address().port + '/' + name + '/';
        for (const slot of Object.keys(set.files)) set.files[slot] = [slot + '.jpg', crypto.createHash('sha256').update('picture /' + name + '/' + slot + '.jpg').digest('hex')];
    }
    try {
        const first = s.call('POST', '/api/settings', {wallpaper: {set: 'landscape'}});
        await new Promise(r => setTimeout(r, 30));
        const second = s.call('POST', '/api/settings', {wallpaper: {set: 'abstract'}});
        assert.equal((await first).status, 200);
        assert.equal((await second).body.wallpaper.set, 'abstract');
        const kept = fs.readdirSync(path.join(s.tmp, 'lumen', 'walls'));
        assert.equal(kept.filter(f => f.startsWith('landscape-')).length, 4);
        assert.equal(kept.filter(f => f.startsWith('abstract-')).length, 4);
    } finally { s.stop(); pics.close(); }
});

test('a change must be sent as JSON, which another site cannot do without asking first', async () => {
    const ran = [], s = await startShard({}, {}, cmd => { ran.push(cmd); return Promise.resolve({stdout: ''}); });
    fs.writeFileSync(path.join(s.tmp, 'vetro-dock-apps.tsv'), 'video\tVideo\tVideoApp01.Video\n');
    try {
        // what a form in a sandboxed frame sends: the origin "null" and no JSON type
        for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined]) {
            const headers = Object.assign({origin: 'null'}, type && {'content-type': type});
            assert.equal((await s.call('POST', '/api/open', {slug: 'video'}, headers)).status, 415, String(type));
            assert.equal((await s.call('POST', '/api/uninstall', {slug: 'video'}, headers)).status, 415, String(type));
        }
        assert.equal((await s.call('OPTIONS', '/api/open', undefined, {origin: 'null'})).status, 404);
        assert.deepEqual(ran, []);
        assert.equal((await s.call('POST', '/api/open', {slug: 'video'})).status, 200);
        assert.deepEqual(ran, ['app_launcher -s VideoApp01.Video']);
    } finally { s.stop(); }
});

const helperScript = path.join(__dirname, '../scripts/build-lumen-helper.cjs');
if (fs.existsSync(helperScript)) test('helper verification compares the DLL, its declared hash and its runtimeconfig', () => {
    const {verifyHelper} = require(helperScript);
    const crypto = require('crypto');
    const dll = Buffer.from('managed helper fixture'), rc = Buffer.from('{"runtimeOptions":{}}');
    const sha = crypto.createHash('sha256').update(dll).digest('hex');
    const file = (d, s, r) => JSON.stringify({sha256: s, dll: d.toString('base64'), runtimeconfig: r.toString('base64')});
    assert.equal(verifyHelper(dll, rc, file(dll, sha, rc)).rebuilt, sha);
    assert.throws(() => verifyHelper(dll, rc, file(Buffer.from('other DLL'), sha, rc)), /SHA-256 mismatch/);
    assert.throws(() => verifyHelper(dll, rc, file(dll, '0'.repeat(64), rc)), /declares/);
    assert.throws(() => verifyHelper(dll, rc, file(dll, sha, Buffer.from('{}'))), /runtimeconfig/);
});

test('radio presets are limited, checked and survive unrelated edits', () => {
    const radio = {enabled: true, stations: [{name:' Test ',url:'https://example.org/live',logo:'javascript:void(0)'}, ...Array(6).fill({url:'file:///tmp/x'})]};
    const cfg = lumen.cleanConfig({radio});
    assert.equal(cfg.radio.stations.length,6);
    assert.equal(lumen.cleanConfig({radio:{stations:cfg.radio.stations.slice(0,5)}}).radio.stations.length,5);
    assert.deepEqual(cfg.radio.stations[0],{name:'Test',url:'https://example.org/live',logo:''});
    assert.equal(cfg.radio.stations[1].url,'');
    assert.deepEqual(lumen.cleanConfig({idleMinutes:1},cfg).radio,cfg.radio);
});

test('radio buffer defaults to ten seconds and respects explicit zero, limits and partial updates', () => {
    const clean = n => lumen.cleanConfig({radio:{bufferSeconds:n}});
    assert.equal(lumen.cleanConfig({radio:{enabled:true}}).radio.bufferSeconds,10);
    assert.equal(clean(0).radio.bufferSeconds,0);
    assert.equal(clean(61).radio.bufferSeconds,60);
    assert.equal(clean(-5).radio.bufferSeconds,0);
    assert.equal(lumen.cleanConfig({radio:{enabled:false}},clean(17)).radio.bufferSeconds,17);
});

test('30 seconds survives settings saves and stays distinct from never and 30 minutes', () => {
    for (const v of [0, 0.5, '0.5', 1, 2, 5, 10, 15, 30, 60]) {
        const c = lumen.cleanConfig({idleMinutes:v});
        assert.equal(c.idleMinutes, Number(v));
        assert.equal(lumen.cleanConfig({labels:true}, c).idleMinutes, Number(v));
    }
});

test('fixed idle row, power preferences and optional strict buffering', () => {
    const d = lumen.cleanConfig({});
    assert.equal(d.idlePosition, 'top');
    assert.equal(d.idleBrightness,80);
    assert.equal(d.startup.station,0);
    const cfg = lumen.cleanConfig({startup:{open:true,delay:45,station:6,radio:false},idlePosition:'bottom',idleBrightness:74,radio:{strictBuffer:true}});
    assert.deepEqual(cfg.startup,{open:true,delay:30,station:6,radio:false});
    assert.equal(cfg.idleBrightness,75);
    assert.equal(cfg.radio.strictBuffer,true);
    assert.equal(lumen.cleanConfig({idlePosition:'rotate'},cfg).idlePosition,'bottom');
});
test('only configured streams can become last station, and the URL follows a moved preset', async () => {
    const a={name:'A',url:'https://example.org/a'}, b={name:'B',url:'https://example.org/b'};
    const opts={radio:{stations:[a,b]},rows:{inputs:false,apps:false}};
    const s=await startShard(opts);
    let key;
    try {
        assert.equal((await s.call('POST','/api/radio/played',{slot:2,url:a.url})).status,400);
        assert.equal((await s.call('POST','/api/radio/played',{slot:2,url:b.url})).status,200);
        assert.equal((await s.call('GET','/api/state')).body.lastSlot,2);
        key=s.config().lastRadioKey;
    } finally {s.stop();}
    const next=await startShard({...opts,lastRadioKey:key,radio:{stations:[b,a]}});
    try {assert.equal((await next.call('GET','/api/state')).body.lastSlot,1);} finally {next.stop();}
});

test('radio and startup are opt-in, with no bundled stations', () => {
    const d = lumen.cleanConfig({});
    assert.equal(d.radio.enabled, false);
    assert.deepEqual(d.radio.stations, []);
    assert.equal(d.startup.open, false);
    assert.equal(d.startup.radio, false);
    assert.equal(d.idleCustom, false);
    for (const pos of ['top', 'bottom']) {
        for (const gray of [0, 50, 100]) {
            const c = lumen.cleanConfig({idleCustom:true, idlePosition:pos, idleBrightness:gray});
            assert.equal(c.idleCustom,true);
            assert.equal(c.idleBrightness,gray);
            assert.equal(lumen.cleanConfig({idlePosition:'center'},c).idlePosition,pos);
        }
    }
});

test('simulated boot requests Lumen once, respects other apps, screen off and opt-out', async () => {
    const os = require('os'), uptime = os.uptime;
    os.uptime = () => 10;
    try {
        for (const [open, pm, front, expected] of [
            [true, 1, 'org.tizen.tv-viewer', true],
            [true, 1, 'other.app', false],
            [true, 3, 'org.tizen.tv-viewer', false],
            [false, 1, 'org.tizen.tv-viewer', false]
        ]) {
            const launches = [];
            const s = await startShard({startup:{open}}, {}, async cmd => {
                if (cmd.startsWith('app_launcher')) launches.push(cmd);
                return {stdout:[pm, front, 'False'].map(v => 'LUMEN:value = ' + v + ' (T)').join('\n')};
            });
            try {
                await new Promise(resolve => setTimeout(resolve, 1650));
                assert.equal(launches.length, Number(expected));
                assert.equal((await s.call('POST','/api/wake',{})).body.wake,expected);
                assert.equal((await s.call('POST','/api/wake',{})).body.wake,false);
            } finally { s.stop(); }
        }
    } finally { os.uptime = uptime; }
});
