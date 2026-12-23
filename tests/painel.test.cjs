'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), http = require('http');
const create = require('../plugins/painel/index.js');

// Calls a route and resolves with {code, text}. No network is needed for refused requests.
function route(shard, sub, headers) {
    return new Promise(resolve => {
        const res = { code: 0, writeHead(code) { this.code = code; }, end(text) { resolve({ code: this.code, text: String(text) }); } };
        shard.route({ method: 'GET', url: '/' + sub, headers: headers || {} }, res, sub);
    });
}
const px = (p, m, extra) => 'px?p=' + encodeURIComponent(p) + '&m=' + (m || 'GET') + '&cb=f' + (extra || '');
const body = reply => JSON.parse(reply.text.slice(2, -2));
const app = { 'x-painel': '1' };
const uiNonce = async shard => /__PAINEL_NONCE__ = "([0-9a-f]+)"/.exec((await route(shard, 'ui')).text)[1];

test('px refuses a script tag from another site, reads included', async () => {
    const shard = create({});
    const boot = (await route(shard, 'boot.js')).text;
    const nonce = /__PAINEL_NONCE__="([0-9a-f]+)"/.exec(boot)[1];
    for (const query of [px('/plugins'), px('/plugins', 'GET', '&n=' + nonce), px('/plugins/news-alerts/api/test', 'POST', '&n=' + nonce)]) {
        assert.equal(body(await route(shard, query)).status, 403);
    }
});

test('px keeps to its list of paths and Shards', async () => {
    const shard = create({});
    const nonce = await uiNonce(shard);
    for (const p of ['/plugins/ssh-server/enable', '/plugins/shell/enable', '/plugins/notification-center/disable', '/plugins/painel/disable']) {
        assert.equal(body(await route(shard, px(p, 'POST', '&n=' + nonce), app)).status, 400, p);
    }
    for (const p of ['/plugins/notification-center/api/settings', '/plugins/notification-center/api/notify', '/plugins/shell/api/run']) {
        assert.equal(body(await route(shard, px(p), app)).status, 400, p);
    }
    assert.equal(body(await route(shard, px('/plugins/news-alerts/api/test', 'POST'), app)).status, 400, 'no nonce');
});

test('the plugin list only carries the supported Shards and their public fields', async t => {
    const hub = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ plugins: [{ id: 'news-alerts', enabled: true, path: '/secret' }, { id: 'ssh-server', enabled: true }] }));
    });
    const listening = await new Promise(resolve => { hub.once('error', () => resolve(false)); hub.listen(8099, '127.0.0.1', () => resolve(true)); });
    if (!listening) { return t.skip('port 8099 is busy'); }
    try {
        const reply = body(await route(create({}), px('/plugins'), app));
        assert.deepEqual(reply.body, { plugins: [{ id: 'news-alerts', enabled: true }] });
    } finally { hub.close(); }
});

test('status gives nothing about who asked', async () => {
    const reply = await route(create({}), 'status');
    assert.deepEqual(JSON.parse(reply.text), { ok: true, id: 'painel', version: require('../plugins/painel/manifest.json').version, ui: '/plugins/painel/api/ui' });
});
