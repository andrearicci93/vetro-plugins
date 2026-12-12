'use strict';

const {randomBytes, randomInt, createHash} = require('crypto');
const {HAPServer, HAPStatus, TLVErrorCode} = require('hap-nodejs/dist/lib/HAPServer');
const {AccessoryInfo} = require('hap-nodejs/dist/lib/model/AccessoryInfo');
const {HAPStorage} = require('hap-nodejs/dist/lib/model/HAPStorage');
const {getResponder} = require('@homebridge/ciao');
const {keys, muteKey, remoteKey, television, volumeKeys, volumeSelector} = require('./television');
const {createMuteControl} = require('./mute-control');
const {setupCode, qrUnlock} = require('./setup');
const {page, serveQr} = require('./pairing-qr');

const invalidRequest = {httpCode: 400, status: HAPStatus.INVALID_VALUE_IN_REQUEST};
const unauthorized = {httpCode: 470, status: HAPStatus.INSUFFICIENT_PRIVILEGES};

function pairingIdValid(id) {
    return typeof id === 'string' && /^[a-zA-Z0-9:-]{1,64}$/.test(id);
}

module.exports = function (ctx, {listenHost = '0.0.0.0', advertise = true,
    vetroPort = Number(process.env.VETRO_PORT) || 8099} = {}) {
    let info, server, responder, service;
    let state = 'stopped', error = null, port = null;
    let running = false, sending = false, closing, muteTimer;
    const volume = {up: 0, down: 0, failed: 0};
    const muteSubscribers = new Set();
    const mute = createMuteControl(ctx.execute, sendVetroKey, value => {
        if (running && server) server.sendEventNotifications(1, muteKey, value);
    });

    async function sendVetroKey(key) {
        const remote = await fetch('http://127.0.0.1:' + vetroPort + '/control', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({key}), signal: AbortSignal.timeout(3000), redirect: 'error'
        });
        if (!remote.ok || (await remote.json()).ok !== true) throw new Error('Key dispatch failed');
    }

    function refreshMute() {
        if (running && !sending) mute.read().catch(() => {});
    }

    function muteSubscription(connection, subscribed) {
        if (subscribed) muteSubscribers.add(connection);
        else muteSubscribers.delete(connection);
        if (muteSubscribers.size && !muteTimer) {
            muteTimer = setInterval(refreshMute, 2000);
            refreshMute();
        } else if (!muteSubscribers.size && muteTimer) {
            clearInterval(muteTimer);
            muteTimer = null;
        }
    }

    function txt() {
        const hash = createHash('sha512').update(info.setupID + info.username).digest();
        return {'c#': info.getConfigVersion(), ff: 0, id: info.username, md: info.model, pv: '1.1',
            's#': 1, sf: info.paired() ? 0 : 1, ci: 31, sh: hash.subarray(0, 4).toString('base64')};
    }

    function stop() {
        running = false;
        clearInterval(muteTimer);
        muteTimer = null;
        muteSubscribers.clear();
        if (server) {
            server.destroy();
            server = null;
        }
        if (responder) {
            closing = responder.shutdown().catch(() => {});
            responder = null;
            service = null;
        }
        port = null;
        if (state !== 'error') state = 'stopped';
        return closing;
    }

    function fail(failure) {
        error = failure.code || 'HomeKit startup or storage failed';
        state = 'error';
        stop();
    }

    function authenticated(connection) {
        return running && connection.isAuthenticated() && info.isPaired(connection.username);
    }

    function installPairingHandlers() {
        function persist(callback, initial = false) {
            try {
                info.save();
            } catch (failure) {
                fail(failure);
                return callback(initial ? failure : TLVErrorCode.UNAVAILABLE);
            }
            if (service) service.updateTxt(txt());
            return initial ? callback() : callback(0);
        }

        server.on('identify', callback => callback());
        server.on('pair', (id, publicKey, callback) => {
            if (!running || info.paired() || !pairingIdValid(id) || publicKey.length !== 32) {
                return callback(new Error('Pairing unavailable'));
            }
            info.addPairedClient(id, publicKey, 1);
            persist(callback, true);
        });
        server.on('add-pairing', (connection, id, publicKey, permission, callback) => {
            if (!authenticated(connection) || !info.hasAdminPermissions(connection.username)) {
                return callback(TLVErrorCode.AUTHENTICATION);
            }
            if (!pairingIdValid(id) || publicKey.length !== 32 || ![0, 1].includes(permission)) {
                return callback(TLVErrorCode.UNKNOWN);
            }
            const existing = info.getClientPublicKey(id);
            if (existing && (!existing.equals(publicKey) || (permission === 0 &&
                info.hasAdminPermissions(id) && info.pairedAdminClients === 1))) {
                return callback(TLVErrorCode.UNKNOWN);
            }
            if (existing) info.updatePermission(id, permission);
            else info.addPairedClient(id, publicKey, permission);
            persist(callback);
        });
        server.on('remove-pairing', (connection, id, callback) => {
            if (!authenticated(connection) || !info.hasAdminPermissions(connection.username)) {
                return callback(TLVErrorCode.AUTHENTICATION);
            }
            if (!pairingIdValid(id)) return callback(TLVErrorCode.UNKNOWN);
            info.removePairedClient(connection, id);
            persist(callback);
        });
        server.on('list-pairings', (connection, callback) => {
            if (!authenticated(connection) || !info.hasAdminPermissions(connection.username)) {
                return callback(TLVErrorCode.AUTHENTICATION);
            }
            callback(0, info.listPairings());
        });
    }

    function installAccessoryHandlers(database) {
        const characteristics = new Map(database.accessories[0].services
            .flatMap(service => service.characteristics.map(item => [item.iid, item])));

        server.on('connection-closed', connection => muteSubscription(connection, false));
        server.on('accessories', (connection, callback) => {
            if (!authenticated(connection)) return callback(unauthorized);
            const muteCharacteristic = characteristics.get(muteKey);
            mute.read().then(value => { muteCharacteristic.value = value; }, () => { delete muteCharacteristic.value; })
                .then(() => callback(undefined, database));
        });
        server.on('get-characteristics', (connection, request, callback) => {
            if (!authenticated(connection)) return callback(unauthorized);
            if (request.ids.length > 32) return callback(invalidRequest);
            const reads = request.ids.map(async ({aid, iid}) => {
                const item = aid === 1 && characteristics.get(iid);
                const response = {aid, iid};
                if (!item) return {...response, status: HAPStatus.RESOURCE_DOES_NOT_EXIST};
                if (!item.perms.includes('pr')) return {...response, status: HAPStatus.WRITE_ONLY_CHARACTERISTIC};
                try {
                    response.value = iid === muteKey ? await mute.read() : item.value;
                } catch {
                    return {...response, status: HAPStatus.SERVICE_COMMUNICATION_FAILURE};
                }
                if (request.includeType) response.type = item.type;
                if (request.includePerms) response.perms = item.perms;
                if (request.includeEvent) response.ev = connection.hasEventNotifications(aid, iid);
                if (request.includeMeta) {
                    for (const key of ['format', 'minValue', 'maxValue', 'minStep', 'maxLen', 'valid-values']) {
                        if (key in item) response[key] = item[key];
                    }
                }
                return response;
            });
            Promise.all(reads).then(results => callback(undefined, {characteristics: results}), () => callback(invalidRequest));
        });
        server.on('set-characteristics', (connection, request, callback) => {
            if (!authenticated(connection)) return callback(unauthorized);
            const writes = request && request.characteristics;
            if (!Array.isArray(writes) || !writes.length || writes.length > 32 ||
                writes.some(write => !write || !Number.isInteger(write.aid) || !Number.isInteger(write.iid))) {
                return callback(invalidRequest);
            }
            const seen = new Set(writes.map(({aid, iid}) => aid + '.' + iid));
            if (seen.size !== writes.length) return callback(invalidRequest);
            Promise.all(writes.map(async ({aid, iid, ev, value, r}) => {
                const response = {aid, iid, status: HAPStatus.SUCCESS};
                const item = aid === 1 && characteristics.get(iid);
                if (!item) return {...response, status: HAPStatus.RESOURCE_DOES_NOT_EXIST};
                if (ev !== undefined && (typeof ev !== 'boolean' || !item.perms.includes('ev'))) {
                    return {...response, status: HAPStatus.NOTIFICATION_NOT_SUPPORTED};
                }
                if (value !== undefined) {
                    if (!item.perms.includes('pw')) return {...response, status: HAPStatus.READ_ONLY_CHARACTERISTIC};
                    if (iid === 2 && value === true) return response;
                    if ((iid === 12 || iid === 13) && value === 1) return response;
                    const isVolume = iid === volumeSelector;
                    const isMute = iid === muteKey;
                    if (iid !== remoteKey && !isVolume && !isMute) {
                        return {...response, status: HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE};
                    }
                    const key = isMute ? null : (isVolume ? volumeKeys : keys).get(value);
                    if (isMute ? ![true, false, 0, 1].includes(value) : !key) {
                        return {...response, status: HAPStatus.INVALID_VALUE_IN_REQUEST};
                    }
                    if (sending) return {...response, status: HAPStatus.RESOURCE_BUSY};
                    sending = true;
                    try {
                        if (isMute) {
                            await mute.set(Boolean(value), () => authenticated(connection));
                        } else if (isVolume || key === 'XF86Home') {
                            await sendVetroKey(key);
                            if (isVolume) volume[value === 0 ? 'up' : 'down']++;
                        } else {
                            const result = await ctx.execute('/usr/bin/input_keyevent ' + key, 3000);
                            if (!result || result.exit_code !== 0 || result.timed_out) throw new Error('Key dispatch failed');
                        }
                    } catch {
                        if (isVolume) volume.failed++;
                        return {...response, status: HAPStatus.SERVICE_COMMUNICATION_FAILURE};
                    } finally {
                        sending = false;
                    }
                    if (r === true) response.value = isMute ? Boolean(value) : value;
                }
                if (ev === true) connection.enableEventNotifications(aid, iid);
                if (ev === false) connection.disableEventNotifications(aid, iid);
                if (iid === muteKey && ev !== undefined) muteSubscription(connection, ev);
                return response;
            })).then(results => callback(undefined, {characteristics: results}), () => callback(invalidRequest));
        });
        server.on('request-resource', (_request, callback) =>
            callback({httpCode: 404, status: HAPStatus.RESOURCE_DOES_NOT_EXIST}));
    }

    function start() {
        state = 'starting';
        HAPStorage.storage = () => ({
            getItem: key => ctx.config.get()[key],
            setItemSync: (key, value) => ctx.config.set({...ctx.config.get(), [key]: value})
        });
        let username = ctx.config.get().username;
        if (!username) {
            const identifier = randomBytes(6);
            identifier[0] = (identifier[0] & 0xfc) | 2;
            username = identifier.toString('hex').match(/../g).join(':').toUpperCase();
            ctx.config.set({...ctx.config.get(), username});
        }
        info = AccessoryInfo.load(username) || AccessoryInfo.create(username);
        info.pairedClients = Object.assign(Object.create(null), info.pairedClients);
        info.displayName = 'Samsung TV';
        info.model = 'Vetro Samsung TV Remote';
        info.category = 31;
        if (!info.setupID) info.setupID = randomInt(36 ** 4).toString(36).toUpperCase().padStart(4, '0');
        info.pincode = setupCode;
        const database = television(info);
        info.checkForCurrentConfigurationNumberIncrement(database.accessories, false);
        info.save();

        server = new HAPServer(info);
        server.httpServer.tcpServer.on('error', fail);
        installPairingHandlers();
        installAccessoryHandlers(database);
        server.on('listening', listeningPort => {
            port = listeningPort;
            running = true;
            refreshMute();
            if (!advertise) {
                state = 'listening';
                return;
            }
            try {
                responder = getResponder({disableIpv6: true});
                service = responder.createService({name: info.displayName, type: 'hap', port,
                    txt: txt(), disabledIpv6: true});
                service.advertise().then(() => {
                    if (running) state = 'advertising';
                }, failure => { if (running) fail(failure); });
            } catch (failure) {
                fail(failure);
            }
        });
        server.listen(0, listenHost);
    }

    function status() {
        return {state, port, error, name: info?.displayName, paired: Boolean(info?.paired()), volume: {...volume}, muted: mute.value()};
    }

    function route(req, res, sub) {
        if (req.method === 'POST' && sub === 'qr') {
            serveQr(req, res, qrUnlock, () => running && !info.paired() &&
                (state === 'advertising' || !advertise) ? info : null);
            return true;
        }
        if (req.method !== 'GET' || !['ui', 'status'].includes(sub)) return false;
        const html = sub === 'ui';
        res.writeHead(200, {'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json',
            'Cache-Control': 'no-store'});
        res.end(html ? page : JSON.stringify(status()));
        return true;
    }

    return {start, stop, status, route};
};
