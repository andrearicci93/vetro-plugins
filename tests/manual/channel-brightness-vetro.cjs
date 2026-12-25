'use strict';
// The packed bundle against Vetro's own service code (rules, sign-in, plugin host, key events); only the TV and its remote are fake.
//   node tests/manual/channel-brightness-vetro.cjs <vetro checkout> <bundle.vplugin>
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const app = path.join(path.resolve(process.argv[2]), 'app'), bundle = fs.readFileSync(process.argv[3], 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brightness-'));
process.env.VETRO_PLUGIN_DIR = dir;
fs.writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify({ enabled: {}, developer: true, trust: {} }));
const load = require(path.join(app, 'tests/service-harness.cjs')), mqtt = require(path.join(app, 'service/mqtt-bridge.js'));
let level = 20, disk = '', helper; const bars = [], commands = [], remote = { name: 'Smart Control', node: '/dev/input/event4', unique: true, selectable: true, bus: '0005' };
class Bridge {
    constructor(execute, onEvent) { this.onEvent = onEvent; this.current = { mode: 'off', connected: false }; }
    inventory() { return Promise.resolve([remote]); }
    status() { return { policy: this.current, events: [], error: null }; }
    stop() { this.current = { mode: 'off', connected: false }; } retire() { this.stop(); }
    async start(node, mode, tokens) { this.current = { mode, connected: true, node, device: remote.name, blocked: tokens }; helper = this; return this.status(); }
}
function FakeMqtt() { this.event = this.start = this.setTopics = this.configure = this.publishKey = () => {}; this.channelCommandTopic = () => 'x'; this.backlightCommandTopic = () => 'y'; this.status = () => ({}); }
const service = load(app, { dependencies: {
    fs: { readFileSync: p => p.endsWith('vetro-remap.json') ? disk : '', writeFileSync: (p, s) => { if (String(p).includes('vetro-remap')) disk = s; }, renameSync() {}, unlinkSync() {}, existsSync: () => false },
    './updater.js': Object.assign({}, require(path.join(app, 'service/updater.js')), { Updater: function () { return new Proxy(this, { get: () => () => ({}) }); } }),   // its folder check refuses Windows paths
    './physical-input.js': { Bridge }, './mqtt-bridge.js': Object.assign({}, mqtt, { MqttBridge: FakeMqtt }),
    './platform.js': { start() {}, status: () => ({ mode: 'root', agent: { connected: true } }), execute: async cmd => {
        const set = /SetBacklight ii (\d+) 0$/.exec(cmd);
        if (set) { level = +set[1]; return { exit_code: 0, stdout: 'i 0\n' }; }
        if (/GetBacklight i 0$/.test(cmd)) return { exit_code: 0, stdout: `ii ${level} 0\n` };
        const shown = /echo (\d+) >&3/.exec(cmd);
        if (shown) { bars.push(+shown[1]); return { exit_code: 0, stdout: 'shown\n' }; }
        if (/echo launched$/.test(cmd)) return { exit_code: 0, stdout: 'launched\n' };
        if (/^if p=.*vetro-brightness/.test(cmd)) return { exit_code: 0, stdout: 'up\n' };
        commands.push(cmd); return { exit_code: 0, stdout: '' };
    } }
}, setInterval: () => ({ unref() {} }) });
const wait = ms => new Promise(r => setTimeout(r, ms));
http.createServer((req, res) => service.router(req, res)).listen(0, '127.0.0.1', async function () {
    const base = 'http://127.0.0.1:' + this.address().port;
    const call = async (url, body, raw) => { const r = await new Promise((ok, no) => { const q = http.request(base + url, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' } }, res => { let t = ''; res.on('data', c => t += c); res.on('end', () => ok({ status: res.statusCode, text: t })); }); q.on('error', no); q.end(raw ? body : body && JSON.stringify(body)); }); console.log(url, r.status, r.text.slice(0, 160).trim()); return r; };
    const press = async code => { for (const action of ['down', 'up']) helper.onEvent({ type: 1, code, action, node: remote.node, device: remote.name, decision: helper.current.blocked.includes(String(code)) ? 'blocked' : 'passed', sequence: 1 }); await wait(60); };
    let code = 0;
    try {
        assert.equal((await call('/plugins/install', bundle, true)).status, 200);
        assert.equal((await call('/plugins/channel-brightness/enable', {})).status, 200);
        const api = '/plugins/channel-brightness/api/';
        assert.equal((await call(api + 'ui')).status, 200);
        assert.equal((await call(api + 'assign', { up: 88, down: 87 })).status, 200);
        assert.deepEqual([...helper.current.blocked].sort(), ['87', '88'], 'the remote interception holds both keys back');
        await press(88); assert.equal(level, 25, 'CH+ is one step brighter');
        await press(87); await press(87); assert.equal(level, 15, 'CH- twice is two steps darker');
        await wait(1200); await press(88); await press(87); assert.deepEqual(bars.slice(-2), [20, 15], 'the bar gets each new level');
        assert.ok(!commands.some(c => /vetro\.brightness/.test(c)), 'the made-up app ids are never opened while the Shard is on');
        const state = JSON.parse((await call(api + 'state')).text); assert.equal(state.assigned, true); assert.equal(state.brightness, 15);
        assert.equal((await call(api + 'release', {})).status, 200);
        assert.equal(JSON.parse((await call('/remap')).text).rules.length, 0);
        console.log('PASS');
    } catch (e) { console.error(e); code = 1; }
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(code);
});
