'use strict';

var MINIMUM_NODE = [20, 18, 1];
var VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

function supportedNode(version) {
    var match = typeof version === 'string' && VERSION.exec(version);
    if (!match) return false;
    for (var index = 0; index < MINIMUM_NODE.length; index++) {
        var segment = Number(match[index + 1]);
        if (segment !== MINIMUM_NODE[index]) return segment > MINIMUM_NODE[index];
    }
    return true;
}

function selectRuntime(version, hasAuthenticatedUi, load) {
    if (!supportedNode(version)) {
        return {state: 'unsupported-runtime', message: 'HomeKit Remote needs a TV runtime with Node.js 20.18.1 or newer.'};
    }
    if (hasAuthenticatedUi !== true) {
        return {state: 'host-update-required', message: 'This Vetro build cannot securely show a HomeKit pairing code.'};
    }
    return {state: 'ready', runtime: load()};
}

module.exports = {supportedNode: supportedNode, selectRuntime: selectRuntime};
