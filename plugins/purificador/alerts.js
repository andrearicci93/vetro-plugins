// Decide que avisos mandar a Central. Sem rede nem relogio proprio: recebe o estado e a hora. ES5.
// PM2.5: >35 fraca, >55 ma, <12 normal; entre 12 e 35 fica como estava.
var REPEAT = 2 * 3600 * 1000; // a leitura atual continua acima de 35: repetir
var AGAIN = 5 * 60 * 1000;    // o mesmo nivel nao volta a avisar antes disto
var CONFIRM = 2;              // leituras seguidas para mudar de nivel (um pico solto nao conta)

var COLOR = { ok: '5fd0a0', warn: 'f0b44c', alert: 'e5554e' };

// quadro pequeno no canto superior direito: um gauge de cada vez, a rodar
// texto de cada nivel: qualidade e particulas
var QUALITY = { ok: ['boa', 'normal'], warn: ['fraca', 'elevado'], alert: ['m\u00e1', 'muito elevado'] };
var NAMES = { 'PM2.5': 'PART\u00cdCULAS PM2.5', 'Alerg\u00e9nios': 'ALERG\u00c9NIOS' };
var SIZE = 1.15;
var STEP = 6;  // segundos por gauge
var DOTS = 9;  // a Central aceita 12 elementos animados: 9 pontos, valor e legenda
function airZone(n) { return n > 55 ? 'alert' : n > 35 ? 'warn' : 'ok'; }
function allergenZone(n) { return n > 6 ? 'alert' : n > 3 ? 'warn' : 'ok'; }

// { value, label, n, full, zone(v), level }
function gauges(notice, state) {
  var s = state || {}, n = parseInt(notice.value, 10) || 0, list = [];
  function flat(level) { return function () { return level; }; }
  // o aviso de um filtro mostra so esse filtro
  if (notice.unit !== 'PM2.5') return [{ value: notice.value, label: 'restante', n: n, full: 100, zone: flat(notice.level), level: notice.level }];
  list.push({ value: notice.value, label: 'PM2.5', n: n, full: 75, zone: airZone, level: airZone(n) });
  if (typeof s.D03120 === 'number') list.push({ value: String(s.D03120), label: 'Alerg\u00e9nios', n: s.D03120, full: 12, zone: allergenZone, level: allergenZone(s.D03120) });
  return list;
}

exports.scene = function (notice, state) {
  var list = gauges(notice, state), els = [{ t: 'box', x: 0, y: 0, w: 200, h: 156, c: '14181c', r: 20 },
    { t: 'text', x: 8, y: 8, w: 184, h: 24, v: notice.heading.toUpperCase(), c: 'ffffff', s: 18, b: 1, al: 'c' }];
  // no aviso do ar, o quadro diz a qualidade e o nivel de particulas
  var h = 156, q = notice.unit === 'PM2.5' && QUALITY[notice.level];
  if (q) {
    h = 204;
    els[0].h = h;
    els.push({ t: 'text', x: 4, y: 176, w: 192, h: 22, v: 'Qualidade ' + q[0], c: COLOR[notice.level], s: 18, b: 1, al: 'c' });
  }
  // arco apagado, partilhado pelos gauges; por cima, os pontos acesos enchem um a um ate ao valor
  var pos = [], k;
  for (k = 0; k < DOTS; k++) {
    var angle = Math.PI * k / (DOTS - 1);
    pos.push({ x: Math.round(92 - 72 * Math.cos(angle)), y: Math.round(110 - 72 * Math.sin(angle)) });
    els.push({ t: 'box', x: pos[k].x, y: pos[k].y, w: 16, h: 16, c: '2c343c', r: 8 });
  }
  var lits = list.map(function (g) { return Math.min(DOTS, Math.max(1, Math.round(g.n / g.full * DOTS))); });
  // a Central so anima 12: os do 2.o gauge (mais valor e legenda) tem prioridade; no 1.o, os que sobram ja vem acesos
  // textos animados primeiro (valor de cada medida, e rotulos das seguintes); o resto vai para os pontos, do ultimo para o primeiro
  var free = 12 - (1 + (list.length - 1) * (q ? 3 : 2)), still = [];
  for (k = lits.length - 1; k >= 0; k--) { var moving = Math.max(0, Math.min(lits[k], free)); still[k] = lits[k] - moving; free -= moving; }
  list.forEach(function (g, i) {
    var last = i === list.length - 1, start = i * STEP, j;
    function put(e, anim) { if (!last) e.until = start + STEP; if (anim) e.anim = anim; els.push(e); }
    for (j = 0; j < lits[i]; j++) {
      var zone = g.zone((j + 0.5) / DOTS * g.full);
      put({ t: 'box', x: pos[j].x, y: pos[j].y, w: 16, h: 16, c: COLOR[zone], r: 8 },
        j < still[i] ? null : { t: 'pop', at: start + 0.4 + j * 0.28, d: 0.6 });
    }
    var enter = i ? { t: 'slide', at: start, d: 0.9, from: 'r', dist: 90 } : null;
    put({ t: 'text', x: 45, y: 68, w: 110, h: 48, v: g.value, c: COLOR[g.level] || 'ffffff', s: 40, b: 1, al: 'c' }, { t: 'slide', at: start + 0.4 + lits[i] * 0.28, d: 0.7, from: 'b', dist: 80 });
    put({ t: 'text', x: 10, y: 128, w: 180, h: 24, v: NAMES[g.label] || g.label, c: 'ffffff', s: 17, b: 1, al: 'c' }, enter && { t: 'slide', at: start, d: 0.9, from: 'r', dist: 90 });
    if (q) {
      var z = g.zone(g.n);
      put({ t: 'text', x: 4, y: 151, w: 192, h: 22, v: 'N\u00cdVEL ' + QUALITY[z][1].toUpperCase(), c: COLOR[z], s: 17, b: 1, al: 'c' }, enter && { t: 'slide', at: start, d: 0.9, from: 'r', dist: 90 });
    }
  });
  els.forEach(function (e) { ['x', 'y', 'w', 'h', 'r', 's'].forEach(function (p) { if (e[p]) e[p] = Math.round(e[p] * SIZE); }); });
  return { v: 1, area: { w: Math.round(200 * SIZE), h: Math.round(h * SIZE), anchor: 'tr', margin: 40 }, opacity: 90, hold: list.length * STEP, els: els };
};

function levelFor(pm, current) {
  if (pm > 55) return 2;
  if (pm > 35) return 1;
  if (pm < 12) return 0;
  return current;
}

function copy(o) {
  var r = {}, k;
  for (k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k];
  return r;
}

function air(level, pm) {
  var name = ['ok', 'warn', 'alert'][level], q = QUALITY[name];
  return {
    heading: 'Qualidade do ar', value: String(pm), unit: 'PM2.5',
    title: 'Purificador',
    message: 'Qualidade do ar ' + q[0] + ' \u2014 part\u00edculas em n\u00edvel ' + q[1] + ' (PM2.5 ' + pm + ' \u00b5g/m\u00b3)',
    level: name
  };
}

function percent(left, total) {
  return typeof left === 'number' && total > 0 && left >= 0 ? left * 100 / total : null;
}

// Devolve { memory, notices }. `memory` guarda-se logo; a memory de cada aviso so se a Central o aceitar.
exports.step = function (state, memory, now) {
  var m = copy(memory || {}), out = [];
  var pm = state.D03221, level = m.level || 0;
  // desligado, o sensor pode dar 0 por momentos: nao e ar limpo
  if (typeof pm === 'number' && pm >= 0 && !(pm === 0 && state.D03102 !== 1)) {
    var wanted = levelFor(pm, level);
    if (wanted === level) {
      m.pending = null; m.count = 0;
      // entre 12 e 35 o nivel mantem-se, mas nao se repete um aviso que a leitura ja nao confirma
      if (level > 0 && pm > 35 && now - (m.sentAt || 0) >= REPEAT) {
        out.push({ kind: 'air', notice: air(level, pm), memory: { sentAt: now } });
      }
    } else {
      // com limite: se a Central recusar o aviso, a memoria nao muda (e nao se grava) a cada avaliacao
      m.count = m.pending === wanted ? Math.min(CONFIRM, (m.count || 0) + 1) : 1;
      m.pending = wanted;
      if (m.count >= CONFIRM) {
        var seen = copy(m.seen || {}), notice = null;
        if (!(now - (seen[wanted] || 0) < AGAIN)) notice = air(wanted, pm);
        var change = { level: wanted, pending: null, count: 0 };
        if (notice) {
          seen[wanted] = now;
          change.seen = seen; change.sentAt = now;
          out.push({ kind: 'air', notice: notice, memory: change });
        } else {
          var k;
          for (k in change) m[k] = change[k];
        }
      }
    }
  }
  [['pre', percent(state.D0520D, state.D05207), 'Limpar o pr\u00e9-filtro'], ['hepa', percent(state.D0540E, state.D05408), 'Filtro HEPA a acabar']].forEach(function (f) {
    var key = f[0], p = f[1], patch = {};
    if (p === null) return;
    if (p > 20) { m[key] = false; return; }
    if (p <= 10 && !m[key]) {
      patch[key] = true;
      out.push({ kind: key, notice: { heading: key === 'pre' ? 'Pr\u00e9-filtro' : 'Filtro HEPA', value: Math.round(p) + '%', unit: 'restante', title: 'Purificador', message: f[2] + ' (' + Math.round(p) + '%)', level: 'warn' }, memory: patch });
    }
  });
  return { memory: m, notices: out };
};
