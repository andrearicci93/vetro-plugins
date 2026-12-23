'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'plugins', 'purificador');
const factory = require(path.join(DIR, 'index.js'));
const coap = require(path.join(DIR, 'coap.js'));
const alerts = require(path.join(DIR, 'alerts.js'));
const scenes = require('../plugins/notification-center/scene.js');

const STATE = { D03102: 1, D0310C: 0, D0310D: 1, D03221: 60, D03120: 7, D03125: 45, D03224: 215,
  D05207: 720, D0520D: 700, D05408: 4800, D0540E: 400 };

function encrypt(text) {
  const key = '00000001';
  const kv = crypto.createHash('md5').update('JiangPan' + key).digest('hex').toUpperCase();
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(kv.slice(0, 16)), Buffer.from(kv.slice(16)));
  const body = Buffer.concat([c.update(text), c.final()]).toString('hex').toUpperCase();
  return key + body + crypto.createHash('sha256').update(key + body).digest('hex').toUpperCase();
}

// A purifier that answers the sync and the status request, and records the CoAP codes it received.
function fakePurifier(payload) {
  const sock = dgram.createSocket('udp4');
  const codes = [];
  sock.on('message', (m, from) => {
    const token = m.slice(4, 4 + (m[0] & 0x0f));
    codes.push(m[1]);
    const reply = m[1] === 2 ? '0000ABCD' : payload;
    sock.send(Buffer.concat([Buffer.from([0x54, 0x45, m[2], m[3]]), token, Buffer.from([0xff]), Buffer.from(reply)]),
      from.port, from.address);
  });
  return new Promise(resolve => sock.bind(0, '127.0.0.1', () => resolve({ port: sock.address().port, codes, close: () => sock.close() })));
}

function call(shard, method, sub, body, type) {
  return new Promise(resolve => {
    const handlers = {};
    const req = { method, headers: type ? { 'content-type': type } : {}, on: (name, fn) => { handlers[name] = fn; } };
    let status;
    const res = { writeHead(code) { status = code; }, end(data) { resolve({ status, body: JSON.parse(data) }); } };
    assert.equal(shard.route(req, res, sub), true);
    if (body !== undefined) { handlers.data(body); handlers.end(); }
  });
}

test('asks for no permissions and is not configured on a fresh install', async () => {
  assert.deepEqual(require(path.join(DIR, 'manifest.json')).permissions, []);
  const shard = factory({ id: 'purificador', dir: DIR, config: { get: () => ({}), set: () => {} } });
  shard.start();
  assert.equal(shard.status().configured, false);
  assert.equal((await call(shard, 'GET', 'card')).body.ok, false);
  shard.stop();
});

test('accepts only a private address, sent as JSON', async () => {
  let store = {};
  const shard = factory({ id: 'purificador', dir: DIR, config: { get: () => store, set: s => { store = s; } } });
  shard.stop();
  const post = (host, type) => call(shard, 'POST', 'config', JSON.stringify({ host }), type === undefined ? 'application/json' : type);
  for (const host of ['8.8.8.8', 'example.com', '127.0.0.1', '192.168.1.999']) assert.equal((await post(host)).status, 400, host);
  const text = await call(shard, 'POST', 'config', undefined, 'text/plain');
  assert.equal(text.status, 415);
  assert.equal(store.host, undefined);
  assert.equal((await post('192.168.0.50')).status, 200);
  assert.equal(store.host, '192.168.0.50');
});

test('reads the encrypted state with a sync and a GET, never a write', async () => {
  const device = await fakePurifier(encrypt(JSON.stringify({ state: { reported: STATE } })));
  try {
    const state = await new Promise((resolve, reject) => coap.read('127.0.0.1', { port: device.port, timeout: 3000 },
      (e, s) => e ? reject(e) : resolve(s)));
    assert.deepEqual(state, STATE);
    assert.deepEqual(device.codes, [2, 1]);   // POST /sys/dev/sync, then GET /sys/dev/status
  } finally { device.close(); }
});

test('a tampered answer is refused', async () => {
  const good = encrypt(JSON.stringify({ state: { reported: STATE } }));
  const device = await fakePurifier(good.slice(0, -1) + (good.slice(-1) === '0' ? '1' : '0'));
  try {
    await assert.rejects(new Promise((resolve, reject) => coap.read('127.0.0.1', { port: device.port, timeout: 3000 },
      (e, s) => e ? reject(e) : resolve(s))), /SHA-256/);
  } finally { device.close(); }
});

test('the catalog Notification Center accepts the scene of every notice', () => {
  const kinds = [];
  for (const pm of [5, 45, 90]) {
    let memory = pm < 12 ? { level: 2 } : {};
    for (let i = 0; i < 2; i++) {
      const result = alerts.step(Object.assign({}, STATE, { D03221: pm, D0520D: 40 }), memory, 1e9 + i * 60000);
      memory = result.memory;
      result.notices.forEach(n => {
        kinds.push(n.kind);
        const checked = scenes.validate(alerts.scene(n.notice, STATE), 'corner');
        assert.equal(checked.ok, true, n.kind + ' ' + pm + ': ' + checked.error);
      });
    }
  }
  for (const kind of ['air', 'pre', 'hepa']) assert.ok(kinds.includes(kind), kind);
});

test('the page never injects appliance text as HTML', () => {
  const page = fs.readFileSync(path.join(DIR, 'ui.html'), 'utf8');
  assert.doesNotMatch(page, /innerHTML|insertAdjacentHTML|document\.write/);
});
