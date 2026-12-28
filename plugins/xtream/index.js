'use strict';
// Xtream: live-channel catalog and player for a LAN IPTV bridge that the user runs. Plain ES5.
// The bridge address (bridgeHost, bridgePort) lives in ctx.config; nothing else is contacted.

var fs = require('fs');
var http = require('http');
var path = require('path');

var MAX_CATALOG = 4 * 1024 * 1024;
var CATALOG_TTL = 15 * 60 * 1000;
var APP_ID = 'local.xtream.catalog';
var UNIT = 'vetro-xtream-player.service';
var NOT_CONFIGURED = 'Ponte não configurada. Informe o endereço e a porta da ponte na aba Xtream.';

var OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
var IPV4 = new RegExp('^(?:' + OCTET + '\\.){3}' + OCTET + '$');
var HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

// IPv4 (strict, four octets) or a simple hostname; a name made only of digits and dots must be a real IPv4.
function validHost(value) {
    if (typeof value !== 'string' || value.length > 253) return false;
    return IPV4.test(value) || (HOSTNAME.test(value) && !/^[0-9.]+$/.test(value));
}

// Returns the port as a number (1-65535), or 0 when the value is not valid.
function validPort(value) {
    var n = typeof value === 'number' ? value : (typeof value === 'string' && /^[0-9]{1,5}$/.test(value) ? parseInt(value, 10) : 0);
    return (n >= 1 && n <= 65535 && Math.floor(n) === n) ? n : 0;
}

function sendJson(res, code, data) {
    res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(data));
}

function shellQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function readBody(req, callback) {
    var parts = [];
    var size = 0;
    var done = false;
    function finish(error, body) {
        if (done) return;
        done = true;
        callback(error, body);
    }
    req.on('data', function (part) {
        size += part.length;
        if (size > 2048) finish(new Error('Pedido grande demais'));
        else parts.push(part);
    });
    req.on('end', function () { finish(null, Buffer.concat(parts).toString('utf8')); });
    req.on('error', function (error) { finish(error); });
}

module.exports = function (ctx) {
    var pending = null;
    var catalog = null;
    var loaded = 0;
    var active = [];    // requests to the bridge that are in flight; stop() destroys them

    function bridge() {
        var cfg;
        try { cfg = ctx.config.get() || {}; } catch (e) { return null; }
        var port = validPort(cfg.bridgePort);
        if (!validHost(cfg.bridgeHost) || !port) return null;
        return {host: cfg.bridgeHost, port: port, origin: 'http://' + cfg.bridgeHost + ':' + port};
    }

    function killRequest(req) {
        try {
            if (typeof req.destroy === 'function') req.destroy();
            else req.abort();
        } catch (e) { /* already closed */ }
    }

    function untrack(req) {
        var at = active.indexOf(req);
        if (at >= 0) active.splice(at, 1);
    }

    // callback(error, upstream) runs once, when the bridge answers 200 or the attempt fails.
    function requestBridge(cfg, resource, callback) {
        var answered = false;
        function answer(error, upstream) {
            if (answered) return;
            answered = true;
            callback(error, upstream);
        }
        var req = http.get({hostname: cfg.host, port: cfg.port, path: resource}, function (upstream) {
            if (upstream.statusCode !== 200) {
                upstream.resume();
                answer(new Error('Ponte indisponível'));
            } else {
                upstream.on('end', function () { untrack(req); });
                answer(null, upstream);
            }
        });
        active.push(req);
        req.on('close', function () { untrack(req); });
        req.setTimeout(18000, function () { killRequest(req); });
        req.on('error', function (error) { untrack(req); answer(error); });
        return req;
    }

    function getCatalog(cfg) {
        if (catalog && catalog.origin === cfg.origin && Date.now() - loaded < CATALOG_TTL) return Promise.resolve(catalog);
        if (pending && pending.origin === cfg.origin) return pending.promise;
        var entry = {origin: cfg.origin};
        entry.promise = new Promise(function (resolve, reject) {
            requestBridge(cfg, '/catalog.json', function (error, upstream) {
                if (error) return reject(error);
                var parts = [];
                var size = 0;
                upstream.on('data', function (part) {
                    size += part.length;
                    if (size > MAX_CATALOG) {
                        upstream.destroy();
                        reject(new Error('Catálogo excede o limite'));
                    } else {
                        parts.push(part);
                    }
                });
                upstream.on('error', reject);
                upstream.on('aborted', function () { reject(new Error('Ponte desconectada')); });
                upstream.on('end', function () {
                    try {
                        var rows = JSON.parse(Buffer.concat(parts).toString('utf8'));
                        if (!Array.isArray(rows) || !rows.length) throw new Error('Catálogo vazio');
                        var channels = Object.create(null);
                        rows.forEach(function (row, index) {
                            if (!row || !/^[0-9]{1,10}$/.test(row.id) || typeof row.name !== 'string')
                                throw new Error('Canal inválido');
                            row.number = 3000 + index;
                            channels[row.id] = true;
                        });
                        catalog = {origin: cfg.origin, rows: rows, channels: channels};
                        loaded = Date.now();
                        resolve(catalog);
                    } catch (parseError) {
                        reject(parseError);
                    }
                });
            });
        }).then(function (data) {
            if (pending === entry) pending = null;
            return data;
        }, function (error) {
            if (pending === entry) pending = null;
            throw error;
        });
        pending = entry;
        return entry.promise;
    }

    // Opens the Tizen player window on the configured bridge, for one channel (digits) or the catalog page (empty id).
    function launch(id) {
        var cfg = bridge();
        if (!cfg) return Promise.reject(new Error(NOT_CONFIGURED));
        var executable = path.join(ctx.dir, 'OpenPlayer.dll');
        var encoded = path.join(ctx.dir, 'OpenPlayer.dll.gz.b64');
        var lock = path.join(ctx.dir, 'player.lock');
        var command = 'set -eu; exec 9>' + shellQuote(lock) + '; /usr/bin/flock -n 9; '
            + 'systemctl kill -s KILL ' + UNIT + ' 2>/dev/null || true; systemctl stop --no-block ' + UNIT + ' 2>/dev/null || true; i=0; while [ $i -lt 28 ]; do s=$(systemctl show -p ActiveState --value ' + UNIT + '); [ "$s" = inactive ] && break; [ "$s" = failed ] && systemctl reset-failed ' + UNIT + ' 2>/dev/null; sleep 0.25; i=$((i+1)); done; '
            + 'umask 077; base64 -d < ' + shellQuote(encoded) + ' | gzip -d > ' + shellQuote(executable + '.new')
            + '; mv ' + shellQuote(executable + '.new') + ' ' + shellQuote(executable)
            + '; systemd-run --quiet --collect --unit=vetro-xtream-player --property=TimeoutStopSec=4s '
            + '--setenv=HOME=/home/owner --setenv=XDG_RUNTIME_DIR=/run --setenv=WAYLAND_DISPLAY=wayland-0 '
            + '--setenv=DOTNET_EnableDiagnostics=0 --setenv=COMPlus_EnableDiagnostics=0 '
            + '/usr/bin/dotnet ' + shellQuote(executable) + ' ' + shellQuote(cfg.origin);
        if (id) command += ' ' + id;
        return new Promise(function (resolve) { resolve(ctx.execute(command, 9000)); }).then(function (result) {
            if (result.exit_code !== 0) throw new Error('A TV não aceitou a abertura do player (rc=' + result.exit_code + ': ' + String(result.stderr || result.output || '').slice(-160) + ')');
            return {ok: true};
        });
    }

    function logo(res, cfg, id) {
        var req = requestBridge(cfg, '/logo/' + id, function (error, upstream) {
            if (error) {
                if (!res.headersSent) res.writeHead(404);
                return res.end();
            }
            var mime = upstream.headers['content-type'] || '';
            if (!/^image\/(png|jpeg|webp|gif|avif)$/i.test(mime)) {
                upstream.resume();
                res.writeHead(415);
                return res.end();
            }
            res.writeHead(200, {'Content-Type': mime, 'Cache-Control': 'private, max-age=3600'});
            upstream.on('error', function () { res.end(); });
            upstream.pipe(res);
        });
        res.on('close', function () { killRequest(req); });
    }

    function close() {
        return new Promise(function (resolve) {
            resolve(ctx.execute('systemctl stop --no-block ' + UNIT + ' 2>/dev/null || true', 5000));
        });
    }

    function saveConfig(req, res) {
        readBody(req, function (error, body) {
            var input;
            try { input = JSON.parse(body); } catch (e) { input = null; }
            if (error || !input || typeof input !== 'object') return sendJson(res, 400, {ok: false, error: 'Pedido inválido'});
            var port = validPort(input.bridgePort);
            if (!validHost(input.bridgeHost)) return sendJson(res, 400, {ok: false, error: 'Endereço inválido: use um IPv4 ou um nome de host simples'});
            if (!port) return sendJson(res, 400, {ok: false, error: 'Porta inválida: use de 1 a 65535'});
            try {
                ctx.config.set({bridgeHost: input.bridgeHost, bridgePort: port});
            } catch (e) { return sendJson(res, 500, {ok: false, error: 'Não foi possível salvar a configuração'}); }
            catalog = null;
            loaded = 0;
            sendJson(res, 200, {ok: true, configured: true, host: input.bridgeHost, port: port});
        });
    }

    function readUi() {
        var dirs = [ctx.dir];
        if (typeof __dirname === 'string') dirs.push(__dirname);
        var failure = null;
        for (var i = 0; i < dirs.length; i++) {
            try { return fs.readFileSync(path.join(dirs[i], 'ui.html')); } catch (e) { failure = e; }
        }
        throw failure;
    }

    return {
        // The launcher tile "Xtream" (manifest intercepts) opens the channel catalog player.
        launch: function (appId) {
            if (appId !== APP_ID) return Promise.resolve(false);
            if (!bridge()) return Promise.resolve(false);
            return launch('').then(function () { return true; });
        },
        stop: function () {
            active.slice().forEach(killRequest);
            active = [];
            pending = null;
            return close().then(function () {}, function () {});
        },
        status: function () { return {configured: !!bridge(), channels: catalog ? catalog.rows.length : null}; },
        // Control center card: read-only; OK on the row opens the player.
        card: function () {
            var rows = [{id: 'open', label: 'Abrir catálogo de canais'}];
            return bridge() ? {rows: rows} : {rows: rows, note: 'Ponte não configurada'};
        },
        cardSelect: function (rowId) {
            if (rowId !== 'open') return {ok: false, note: 'Linha desconhecida'};
            if (!bridge()) return {ok: false, note: 'Ponte não configurada'};
            return launch('').then(function () { return {ok: true, note: 'Catálogo aberto na TV'}; });
        },
        route: function (req, res, sub) {
            if (req.method === 'GET' && sub === 'ui') {
                var html;
                try { html = readUi(); } catch (e) { sendJson(res, 500, {ok: false, error: 'Página indisponível'}); return true; }
                res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
                res.end(html);
                return true;
            }
            if (sub === 'config') {
                if (req.method === 'GET') {
                    var current = bridge();
                    sendJson(res, 200, current ? {configured: true, host: current.host, port: current.port} : {configured: false});
                    return true;
                }
                if (req.method === 'POST') {
                    saveConfig(req, res);
                    return true;
                }
                return false;
            }
            if (req.method === 'POST' && sub === 'close') {
                close().then(function () { sendJson(res, 200, {ok: true}); },
                    function () { sendJson(res, 502, {ok: false, error: 'A TV não respondeu'}); });
                return true;
            }
            var logoPath = /^logo\/([0-9]{1,10})$/.exec(sub);
            var play = /^play\/([0-9]{1,10})$/.exec(sub);
            var isCatalog = req.method === 'GET' && (sub === 'catalog.json' || sub === 'health');
            if (!isCatalog && !(req.method === 'GET' && logoPath) && !(req.method === 'POST' && (play || sub === 'open'))) return false;

            var cfg = bridge();
            if (!cfg) {
                sendJson(res, 503, {ok: false, error: NOT_CONFIGURED});
                return true;
            }
            if (isCatalog) {
                getCatalog(cfg).then(function (data) {
                    sendJson(res, 200, sub === 'health' ? {ok: true, channels: data.rows.length} : data.rows);
                }, function () { sendJson(res, 503, {ok: false, error: 'Catálogo indisponível'}); });
                return true;
            }
            if (logoPath) {
                logo(res, cfg, logoPath[1]);
                return true;
            }
            var result = play ? getCatalog(cfg).then(function (data) {
                if (!data.channels[play[1]]) throw new Error('Canal desconhecido');
                return launch(play[1]);
            }) : launch('');
            result.then(function (out) { sendJson(res, 200, out); },
                function (error) { sendJson(res, 502, {ok: false, error: error.message}); });
            return true;
        }
    };
};
