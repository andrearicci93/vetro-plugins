// Shard do purificador: do aparelho SO LE (nenhum comando). Manda avisos de ar e filtros a Central.
// GET api/ui (pagina), api/state (tudo), api/card (resumo para um painel); POST api/config {host}.
var fs = require('fs'), path = require('path'), coap = require('./coap');
var http = require('http'), alerts = require('./alerts');

var POLL = 60000;    // os avisos sao avaliados no maximo uma vez por minuto
var SILENCE = 120000; // sem nada do aparelho: volta a subscrever
var RETRY = 5000;
var STALE = 180000;  // leitura velha demais para o cartao a dar como boa
var NOTIFY = '/plugins/notification-center/api/notify';

function privateIp(h) {
  // sem zeros a esquerda: ha quem leia 010 como octal
  var m = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(String(h || ''));
  if (!m || m.slice(1).some(function (n) { return +n > 255; })) return false;
  return +m[1] === 10 || (+m[1] === 192 && +m[2] === 168) || (+m[1] === 172 && +m[2] >= 16 && +m[2] < 32);
}

module.exports = function (ctx) {
  var state = null, at = 0, error = null, stopped = false, sub = null, again = null, evaluated = 0;
  var memory = null, sending = false, noticeError = null, noticeAt = 0;
  var request = null, run = 0; // o pedido a Central em curso; run muda quando deve ser abandonado

  function stored() {
    try { return ctx.config.get() || {}; } catch (e) { return {}; }
  }

  function remember(m) {
    memory = m;
    var all = stored();
    if (JSON.stringify(all.alerts) === JSON.stringify(m)) return;
    all.alerts = m;
    try { ctx.config.set(all); } catch (e) { noticeError = 'nao gravou'; }
  }

  // a Central decide se mostra (silencio, Nao incomodar, fonte desligada)
  function send(kind, notice, cb) {
    var body = new Buffer(JSON.stringify({
      title: notice.title, message: notice.message, level: notice.level, scene: alerts.scene(notice, state),
      source: 'purificador', category: kind === 'air' ? 'air' : 'filter', lane: 'corner', replace: 'purificador-' + kind, ttl: 900
    }));
    var finished = false, started = run;
    function done(ok, why) { if (finished || started !== run) return; finished = true; noticeError = ok ? null : why; cb(ok); }
    var r = http.request({ host: '127.0.0.1', port: ctx.hubPort || 8099, method: 'POST', path: NOTIFY,
      headers: { 'content-type': 'application/json', 'content-length': body.length } }, function (res) {
      res.resume();
      res.on('end', function () { done(res.statusCode < 300, 'Central: HTTP ' + res.statusCode); });
    });
    request = r;
    r.on('error', function () { done(false, 'Central nao responde'); });
    r.setTimeout(5000, function () { r.abort(); done(false, 'Central nao responde'); });
    r.end(body);
  }

  function watch() {
    // dois estados seguidos confirmam um nivel: que estejam separados no tempo
    if (sending || Date.now() - evaluated < (ctx.poll || POLL)) return;
    evaluated = Date.now();
      var mine = run, result = alerts.step(state, memory || stored().alerts || {}, Date.now()), queue = result.notices.slice();
      remember(result.memory);
      sending = true;
      (function next() {
        if (stopped || mine !== run) return;
        var item = queue.shift();
        if (!item) { sending = false; return; }
        send(item.kind, item.notice, function (ok) {
          if (stopped || mine !== run) return;
          if (ok) {
            var m = {}, k;
            for (k in memory) m[k] = memory[k];
            for (k in item.memory) m[k] = item.memory[k];
            noticeAt = Date.now();
            remember(m);
          }
          next();
        });
      })();
  }

  function abandon() {
    run++;
    sending = false;
    if (request) request.abort();
    request = null;
  }

  function host() {
    try { return (ctx.config.get() || {}).host || ''; } catch (e) { return ''; }
  }

  function unsubscribe() {
    clearTimeout(again);
    again = null;
    if (sub && sub.stop) sub.stop();
    sub = null;
  }

  function subscribe() {
    unsubscribe();
    var h = host();
    if (stopped || !h) return;
    sub = coap.read(h, { port: ctx.port, keep: true, timeout: SILENCE }, function (e, s) {
      if (stopped) return;
      if (e) {
        error = e.message;
        sub = null;
        again = setTimeout(subscribe, RETRY);
        return;
      }
      error = null; state = s; at = Date.now();
      watch();
    });
  }

  function json(res, code, body) {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  function percent(left, total) {
    return total > 0 && left >= 0 ? Math.round(Math.min(100, left * 100 / total)) : null;
  }

  function card() {
    var s = state || {}, num = function (k) { return typeof s[k] === 'number' ? s[k] : null; };
    return {
      ok: !!state && Date.now() - at < STALE, at: at, error: error,
      on: state ? s.D03102 === 1 : null, mode: num('D0310C'), speed: num('D0310D'),
      pm25: num('D03221'), allergen: num('D03120'), humidity: num('D03125'),
      temperature: num('D03224') === null ? null : s.D03224 / 10,
      prefilterPercent: percent(s.D0520D, s.D05207), hepaPercent: percent(s.D0540E, s.D05408)
    };
  }

  function configure(req, res) {
    // application/json obriga um pedido de outro site a passar por preflight, que nao respondemos
    if (!/^application\/json\b/.test((req.headers || {})['content-type'] || '')) return json(res, 415, { ok: false, error: 'json only' });
    var body = '';
    req.on('data', function (d) { if (body.length <= 1000) body += d; });
    req.on('end', function () {
      var h;
      try { h = String(JSON.parse(body).host || '').trim(); } catch (e) { return json(res, 400, { ok: false, error: 'bad json' }); }
      if (!privateIp(h)) return json(res, 400, { ok: false, error: 'IP local invalido' });
      var all = stored(), other = !!all.host && all.host !== h;
      // outro aparelho: a memoria dos avisos do anterior nao serve
      if (other) delete all.alerts;
      try { all.host = h; ctx.config.set(all); } catch (e) { return json(res, 500, { ok: false, error: 'nao gravou' }); }
      if (other) { abandon(); memory = null; noticeError = null; }
      state = null; at = 0; error = null; evaluated = 0;
      subscribe();
      json(res, 200, { ok: true });
    });
  }

  return {
    start: function () {
      stopped = false;
      subscribe();
    },
    stop: function () {
      stopped = true;
      abandon();
      unsubscribe();
    },
    status: function () { return { state: stopped ? 'stopped' : 'running', configured: !!host(), lastRead: at, error: error, lastNotice: noticeAt, noticeError: noticeError }; },
    route: function (req, res, page) {
      if (req.method === 'POST' && page === 'config') { configure(req, res); return true; }
      if (req.method !== 'GET') return false;
      if (page === 'ui') {
        fs.readFile(path.join(__dirname, 'ui.html'), function (e, data) {
          if (e) return json(res, 500, { ok: false, error: 'ui missing' });
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(data);
        });
        return true;
      }
      if (page === 'state') {
        json(res, 200, { ok: true, host: host(), at: at, now: Date.now(), error: error, state: state });
        return true;
      }
      if (page === 'card') { json(res, 200, card()); return true; }
      return false;
    }
  };
};
