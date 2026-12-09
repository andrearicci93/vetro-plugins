'use strict';
// Catalog-side contract checks for the News Shard (id news-alerts). The full mocked tests live in the
// Shard's own repository; these few run in the catalog CI so a bad update cannot be published unnoticed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const DIR = path.join(__dirname, '..', 'plugins', 'news-alerts');
const factory = require(path.join(DIR, 'index.js'));

function make(extra) {
  let store = Object.assign({ modules: { weather: false, news: false }, civ: { enabled: false } }, extra || {});
  return factory({ id: 'news-alerts', dir: DIR, config: { get: () => store, set: s => { store = s; } } });
}
function get(shard, sub) {
  return new Promise(resolve => {
    const res = { writeHead() {}, end(body) { resolve(JSON.parse(body)); } };
    shard.route({ method: 'GET', url: '/plugins/news-alerts/api/' + sub, on() {} }, res, sub);
  });
}

test('News starts, reports status and stops cleanly', () => {
  const shard = make();
  ['start', 'stop', 'card', 'cardSelect', 'status'].forEach(name => assert.equal(typeof shard[name], 'function', name));
  shard.start();
  assert.ok(shard.status());
  const card = shard.card();
  assert.ok(card.rows.length <= 7);
  assert.deepEqual(card.rows.map(row => row.id), ['check-weather', 'check-news', 'check-civ'],
    'every control-center row must be an action');
  shard.stop();
});

test('/api/last is public and never carries config or keys', async () => {
  const shard = make();
  shard.start();
  const last = await get(shard, 'last');
  assert.equal(last.version, require(path.join(DIR, 'manifest.json')).version);
  assert.equal(last.config, undefined);
  assert.equal(last.keys, undefined);
  assert.equal(last.hasKey, undefined);
  shard.stop();
});

test('News does not ask for exec and ships no football provider', () => {
  const manifest = require(path.join(DIR, 'manifest.json'));
  assert.deepEqual(manifest.permissions, []);
  assert.equal(require('fs').existsSync(path.join(DIR, 'providers')), false);
});
