'use strict';

var assert = require('assert');
var compatibility = require('./compatibility');
var pairing = require('./pairing');
var loaded = 0;
function loadRuntime() {
    loaded++;
    return {};
}

['v4.4.7', 'v12.4.0', 'v20.18.0', 'v20.18.1-rc.1', null].forEach(function (version) {
    assert.strictEqual(compatibility.selectRuntime(version, true, loadRuntime).state, 'unsupported-runtime');
});
assert.strictEqual(compatibility.selectRuntime('v20.18.1', false, loadRuntime).state, 'host-update-required');
assert.strictEqual(loaded, 0);
assert.strictEqual(compatibility.selectRuntime('v20.18.1', true, loadRuntime).state, 'ready');
assert.strictEqual(compatibility.selectRuntime('v22.15.0', true, loadRuntime).state, 'ready');
assert.strictEqual(loaded, 2);

var samples = [4294967295, 0, 12345678, 23456789];
function nextRandom(length) {
    assert.strictEqual(length, 4);
    var bytes = Buffer.alloc ? Buffer.alloc(length) : new Buffer(length);
    bytes.writeUInt32BE(samples.shift(), 0);
    return bytes;
}
assert.strictEqual(pairing.setupPin(undefined, nextRandom), '234-56-789');
assert.strictEqual(pairing.setupPin('234-56-789', function () { throw new Error('PIN regenerated'); }), '234-56-789');
var generated = pairing.setupPin();
assert(/^\d{3}-\d{2}-\d{3}$/.test(generated));

var rendered = 0;
function render() {
    rendered++;
    return '<svg/>';
}
var ready = {advertising: true, paired: false};
var signedIn = {authenticatedDashboard: true};
assert.strictEqual(pairing.pairingQr(undefined, ready, render).status, 403);
assert.strictEqual(pairing.pairingQr({authenticatedDashboard: false}, ready, render).status, 403);
assert.strictEqual(pairing.pairingQr({authenticatedDashboard: 'true'}, ready, render).status, 403);
assert.strictEqual(pairing.pairingQr(signedIn, {advertising: false, paired: false}, render).status, 409);
assert.strictEqual(pairing.pairingQr(signedIn, {advertising: true, paired: true}, render).status, 409);
assert.strictEqual(rendered, 0);
assert.deepEqual(pairing.pairingQr(signedIn, ready, render), {status: 200, cacheControl: 'no-store', image: '<svg/>'});
assert.strictEqual(rendered, 1);

console.log('Passed on ' + process.version + ': runtime gate, per-install PIN generation and QR policy.');
