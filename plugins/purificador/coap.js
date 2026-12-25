// CoAP cifrado Philips (UDP 5683), SO LEITURA: sync + estado. ES5 (Node 4.4).
// Protocol as documented by kongo09/aioairctrl (MIT, (c) 2020 betaboon, 2026 kongo09): see LICENSE.
// "JiangPan" is the fixed secret of the Philips protocol, the same in every appliance; it is not a user key.
// Nao existe aqui nenhuma funcao que escreva no aparelho.
var dgram = require('dgram'), crypto = require('crypto');

function buf(a) { return new Buffer(a); }

function decrypt(text) {
  var key = text.slice(0, 8), body = text.slice(8, -64);
  var sum = crypto.createHash('sha256').update(key + body).digest('hex').toUpperCase();
  if (sum !== text.slice(-64)) throw new Error('SHA-256 nao confere');
  var kv = crypto.createHash('md5').update('JiangPan' + key).digest('hex').toUpperCase();
  var dec = crypto.createDecipheriv('aes-128-cbc', buf(kv.slice(0, 16)), buf(kv.slice(16)));
  return Buffer.concat([dec.update(new Buffer(body, 'hex')), dec.final()]).toString('utf8');
}

// cb(erro, estado). O aparelho so responde quando tem algo novo (segundos a quase um minuto).
// Com opts.keep fica subscrito e chama cb a cada estado; um erro (ou silencio) termina a subscricao.
// Devolve { stop: fn }.
exports.read = function (host, opts, cb) {
  var port = (opts && opts.port) || 5683, limit = (opts && opts.timeout) || 60000, keep = !!(opts && opts.keep);
  var watched = '';
  var sock = dgram.createSocket('udp4'), id = crypto.randomBytes(2).readUInt16BE(0);
  var token = null, done = false, chunks = [], stage = 'sync';
  var timer = null;
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(function () { end(new Error('sem resposta (' + stage + ')')); }, limit);
  }
  arm();

  function close() {
    done = true;
    clearTimeout(timer);
    try { sock.close(); } catch (e) { /* ja fechado */ }
  }

  function end(err, state) {
    if (done) return;
    close();
    cb(err, state);
  }

  function send(code, path, payload, observe, block) {
    var last = 0, parts = [];
    id = (id + 1) & 0xffff;
    token = crypto.randomBytes(4);
    parts.push(buf([0x54, code, id >> 8, id & 0xff]), token);
    function opt(num, val) {
      var d = num - last; last = num;
      if (d < 13) parts.push(buf([(d << 4) | val.length]), val);
      else parts.push(buf([0xd0 | val.length, d - 13]), val);
    }
    if (observe) { watched = token.toString('hex'); opt(6, buf([])); }
    path.forEach(function (s) { opt(11, buf(s)); });
    if (block) opt(23, buf([(block.num << 4) | block.szx]));
    if (payload) parts.push(buf([0xff]), buf(payload));
    var msg = Buffer.concat(parts);
    sock.send(msg, 0, msg.length, port, host, function (e) { if (e) end(e); });
  }

  function parse(m) {
    var i = 4 + (m[0] & 0x0f), num = 0, block2 = null;
    function ext(n) {
      if (n === 13) return m[i++] + 13;
      if (n === 14) { i += 2; return m.readUInt16BE(i - 2) + 269; }
      return n;
    }
    while (i < m.length && m[i] !== 0xff) {
      var b = m[i++], d = ext(b >> 4), len = ext(b & 0x0f);
      num += d;
      if (num === 23) {
        block2 = 0;
        for (var k = 0; k < len; k++) block2 = block2 * 256 + m[i + k];
      }
      i += len;
    }
    return { body: m.slice(i + 1), block2: block2 };
  }

  sock.on('error', end);
  sock.on('message', function (m) {
    if (done || m.length < 4) return;
    var got = m.slice(4, 4 + (m[0] & 0x0f)).toString('hex');
    if (got !== token.toString('hex') && got !== watched) return;
    try {
      // notificacao que pede confirmacao (CON): responder ACK vazio
      if ((m[0] & 0x30) === 0) sock.send(buf([0x60, 0, m[2], m[3]]), 0, 4, port, host);
      var r = parse(m);
      if (stage === 'sync') {
        if (!/^[0-9A-F]{8}$/i.test(r.body.toString())) return end(new Error('resposta ao sync inesperada'));
        stage = 'status';
        return send(1, ['sys', 'dev', 'status'], null, true, null);
      }
      if (got === watched) chunks = [];
      chunks.push(r.body);
      if (r.block2 !== null && (r.block2 & 8)) {
        if (chunks.length > 64) return end(new Error('resposta demasiado grande'));
        return send(1, ['sys', 'dev', 'status'], null, false, { num: (r.block2 >> 4) + 1, szx: r.block2 & 7 });
      }
      var state = JSON.parse(decrypt(Buffer.concat(chunks).toString())).state.reported;
      if (!keep) return end(null, state);
      chunks = [];
      arm();
      cb(null, state);
    } catch (e) { end(e); }
  });
  send(2, ['sys', 'dev', 'sync'], crypto.randomBytes(4).toString('hex').toUpperCase(), false, null);
  return { stop: close };
};
