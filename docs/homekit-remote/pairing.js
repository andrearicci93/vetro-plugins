'use strict';

var crypto = require('crypto');
var PIN_SPACE = 100000000;
var RANDOM_BOUND = Math.floor(0x100000000 / PIN_SPACE) * PIN_SPACE;
var PIN_FORMAT = /^\d{3}-\d{2}-\d{3}$/;

function usablePin(digits) {
    return !/^(\d)\1{7}$/.test(digits) && digits !== '12345678' && digits !== '87654321';
}

function setupPin(existing, randomBytes) {
    if (typeof existing === 'string' && PIN_FORMAT.test(existing) && usablePin(existing.replace(/-/g, ''))) {
        return existing;
    }
    var entropy = randomBytes || crypto.randomBytes;
    var digits;
    do {
        var sample = entropy(4).readUInt32BE(0);
        if (sample >= RANDOM_BOUND) continue;
        digits = ('00000000' + String(sample % PIN_SPACE)).slice(-8);
    } while (!digits || !usablePin(digits));
    return digits.slice(0, 3) + '-' + digits.slice(3, 5) + '-' + digits.slice(5);
}

function pairingQr(hostAccess, accessory, render) {
    if (!hostAccess || hostAccess.authenticatedDashboard !== true) {
        return {status: 403, message: 'Sign in to the Vetro dashboard to show the pairing QR.'};
    }
    if (!accessory || accessory.advertising !== true || accessory.paired !== false) {
        return {status: 409, message: 'The pairing QR is only available when the accessory is ready and unpaired.'};
    }
    return {status: 200, cacheControl: 'no-store', image: render(accessory)};
}

module.exports = {setupPin: setupPin, pairingQr: pairingQr};
