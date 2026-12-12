'use strict';

const {version} = require('./manifest.json');

const keys = new Map([
    [0, 'XF86AudioRewind'], [1, 'XF86AudioForward'],
    [2, 'XF86AudioNext'], [3, 'XF86AudioPrev'],
    [4, 'Up'], [5, 'Down'], [6, 'Left'], [7, 'Right'],
    [8, 'Return'], [9, 'XF86Back'], [10, 'XF86Exit'],
    [11, 'XF86PlayBack'], [15, 'XF86Home']
]);
const remoteKey = 16;
const muteKey = 32;
const volumeSelector = 35;
const volumeKeys = new Map([[0, 'XF86AudioRaiseVolume'], [1, 'XF86AudioLowerVolume']]);

function characteristic(iid, type, format, perms, value, props = {}) {
    return {iid, type, format, perms: perms.split(' '), ...(value === undefined ? {} : {value}), ...props};
}

function television(info) {
    const name = info.displayName;
    const string = (iid, type, value, perms = 'pr') =>
        characteristic(iid, type, 'string', perms, value, {maxLen: 64});
    return {accessories: [{aid: 1, services: [
        {iid: 1, type: '3E', characteristics: [
            characteristic(2, '14', 'bool', 'pw'),
            string(3, '20', 'Vetro'),
            string(4, '21', info.model),
            string(5, '23', name),
            string(6, '30', info.username),
            string(7, '52', version)
        ]},
        {iid: 10, type: 'D8', primary: true, linked: [20, 30], characteristics: [
            string(11, '23', name),
            characteristic(12, 'B0', 'uint8', 'pr pw ev', 1, {minValue: 0, maxValue: 1, minStep: 1}),
            characteristic(13, 'E7', 'uint32', 'pr pw ev', 1),
            string(14, 'E3', name, 'pr ev'),
            characteristic(15, 'E8', 'uint8', 'pr ev', 0),
            characteristic(remoteKey, 'E1', 'uint8', 'pw', undefined, {'valid-values': [...keys.keys()]})
        ]},
        {iid: 20, type: 'D9', characteristics: [
            string(21, '23', 'Current source'),
            string(22, 'E3', 'Current source', 'pr ev'),
            characteristic(23, 'E6', 'uint32', 'pr', 1),
            characteristic(24, 'DB', 'uint8', 'pr ev', 0),
            characteristic(25, 'D6', 'uint8', 'pr ev', 1),
            characteristic(26, '135', 'uint8', 'pr ev', 0)
        ]},
        {iid: 30, type: '113', characteristics: [
            string(31, '23', 'TV audio'),
            characteristic(muteKey, '11A', 'bool', 'pr pw ev'),
            characteristic(33, 'B0', 'uint8', 'pr ev', 1),
            characteristic(34, 'E9', 'uint8', 'pr ev', 1, {minValue: 0, maxValue: 3, minStep: 1}),
            characteristic(volumeSelector, 'EA', 'uint8', 'pw', undefined, {'valid-values': [0, 1]})
        ]}
    ]}]};
}

module.exports = {keys, muteKey, remoteKey, television, volumeKeys, volumeSelector};
