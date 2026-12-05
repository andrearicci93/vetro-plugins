(function () {
'use strict';

// ---------- icons (24 px grid, drawn with strokes) ----------
var P = {
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.3M12 19.2v2.3M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.3M19.2 12h2.3M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  cloud: '<path d="M7 18.5h10.2a4.3 4.3 0 0 0 .6-8.6A6 6 0 0 0 6.4 11 3.8 3.8 0 0 0 7 18.5z"/>',
  partly: '<path d="M8.5 4.2v1.4M3.4 9.2h1.4M4.9 5.6l1 1M12.1 5.6l-1 1"/><path d="M5.6 11.2a3.4 3.4 0 0 1 6.2-2.6"/><path d="M8.6 19.5h9a3.7 3.7 0 0 0 .5-7.4 5.1 5.1 0 0 0-9.8 1.3 3.1 3.1 0 0 0 .3 6.1z"/>',
  rain: '<path d="M7 15.5h10.2a4.3 4.3 0 0 0 .6-8.6A6 6 0 0 0 6.4 8 3.8 3.8 0 0 0 7 15.5z"/><path d="M8.5 18l-1 2.5M12.5 18l-1 2.5M16.5 18l-1 2.5"/>',
  snow: '<path d="M7 14.5h10.2a4.3 4.3 0 0 0 .6-8.6A6 6 0 0 0 6.4 7 3.8 3.8 0 0 0 7 14.5z"/><path d="M8 18h.01M12 19.5h.01M16 18h.01M10 21.5h.01M14 21.5h.01"/>',
  fog: '<path d="M4 9h16M3 13h18M5 17h14"/>',
  storm: '<path d="M7 15h10.2a4.3 4.3 0 0 0 .6-8.6A6 6 0 0 0 6.4 7.5 3.8 3.8 0 0 0 7 15z"/><path d="M12.5 14.5l-2 3.5h3l-2 3.5"/>',
  wind: '<path d="M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3M3 12h8"/>',
  bolt: '<path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11H12z"/>',
  battery: '<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M21.5 10.5v3M6 10.5v3M9.5 10.5v3M13 10.5v3"/>',
  wifi: '<path d="M2.5 9a14 14 0 0 1 19 0M5.8 12.5a9 9 0 0 1 12.4 0M9.2 16a4 4 0 0 1 5.6 0"/><path d="M12 19.5h.01"/>',
  thermo: '<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 16v-5"/>',
  home: '<path d="M3.5 11L12 4l8.5 7M6 9v11h12V9"/>',
  leaf: '<path d="M5 19c0-8 5-13 15-14-1 10-6 15-14 15"/><path d="M5 19l7-7"/>',
  power: '<path d="M12 3v8M7 6.3a7.5 7.5 0 1 0 10 0"/>',
  drop: '<path d="M12 3.5s6 6.6 6 10.5a6 6 0 0 1-12 0c0-3.9 6-10.5 6-10.5z"/>',
  car: '<path d="M4 16.5V12l2-5h12l2 5v4.5M4 16.5h16M6.5 19.5v-3M17.5 19.5v-3"/><path d="M7.5 13h.01M16.5 13h.01"/>',
  dot: '<circle cx="12" cy="12" r="3"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
  blinds: '<rect x="4" y="3.5" width="16" height="17" rx="1.5"/><path d="M4 8h16M4 12.5h16M12 12.5v4"/>',
  fan: '<circle cx="12" cy="12" r="1.6"/><path d="M12 10.4c-.6-3.8.4-6.4 3-6.4 2.5 0 2.9 3.3-1.4 6.6M13.6 12c3.8-.6 6.4.4 6.4 3 0 2.5-3.3 2.9-6.6-1.4M12 13.6c.6 3.8-.4 6.4-3 6.4-2.5 0-2.9-3.3 1.4-6.6M10.4 12c-3.8.6-6.4-.4-6.4-3 0-2.5 3.3-2.9 6.6 1.4"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>',
  tv: '<rect x="3" y="5" width="18" height="12" rx="1.6"/><path d="M8.5 20.5h7"/>',
  // inputs: thin line drawings, chosen from the device's CEC name
  antenna: '<rect x="3" y="6.5" width="18" height="11.5" rx="2"/><path d="M8.5 21h7M9 2.5l3 3.5 3-3.5"/>',
  hdmi: '<path d="M4.5 9h15v3l-2 3h-11l-2-3z"/><path d="M8 15v2.5h8V15"/>',
  console: '<path d="M7 8h10a4 4 0 0 1 4 4l.6 4.2a2.3 2.3 0 0 1-4 1.8L15.5 16h-7l-2.1 2a2.3 2.3 0 0 1-4-1.8L3 12a4 4 0 0 1 4-4z"/><path d="M7.5 10.5v3M6 12h3M15.5 11h.01M17.5 13h.01"/>',
  stream: '<rect x="4" y="13" width="16" height="6" rx="2"/><path d="M8.5 9.5a5 5 0 0 1 7 0M6 7a8.5 8.5 0 0 1 12 0"/>',
  audio: '<rect x="2" y="10" width="20" height="5" rx="2.5"/><path d="M6 12.5h.01M10 12.5h.01M14 12.5h.01M18 12.5h.01"/>',
  disc: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2"/>',
  pc: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M9 20h6M12 16v4"/>'
};
function devIcon(i) {
  if (i.family === 'tv') return 'antenna';
  var n = (i.name || '').toLowerCase();
  if (!n) return 'hdmi';
  if (/playstation|ps[345]|xbox|nintendo|switch|console|game/.test(n)) return 'console';
  if (/chromecast|fire|apple ?tv|shield|roku|google tv|android|onn|mi box|tim ?box|sky|decoder|stream|media ?player|box\b/.test(n)) return 'stream';
  if (/sonos|soundbar|bose|denon|yamaha|marantz|onkyo|audio|hw-|lg s\d/.test(n)) return 'audio';
  if (/blu-?ray|dvd|bd/.test(n)) return 'disc';
  if (/pc|computer|laptop|mac|steam/.test(n)) return 'pc';
  return 'hdmi';
}
function icon(name, extra) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"' + (extra || '') + '>' + (P[name] || P.dot) + '</svg>';
}
// Words: English, or the TV's language when there is a list for it.
var LANG = String(navigator.language || 'en').slice(0, 2).toLowerCase();
var T = {
  en: {
    days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    date: function (d, T) { return T.days[d.getDay()] + ', ' + T.months[d.getMonth()] + ' ' + d.getDate(); },
    wx: { 'clear-night': 'Clear', sunny: 'Sunny', partlycloudy: 'Partly cloudy', cloudy: 'Cloudy', rainy: 'Rain', pouring: 'Heavy rain', snowy: 'Snow', 'snowy-rainy': 'Sleet',
      hail: 'Hail', fog: 'Fog', lightning: 'Thunderstorm', 'lightning-rainy': 'Thunderstorm', windy: 'Windy', 'windy-variant': 'Windy', exceptional: 'Warning' },
    apps: 'Apps', all: 'All', allApps: 'All apps', visible: function (a, b) { return a + ' of ' + b + ' shown'; }, inputs: 'Inputs', on: 'Devices on HDMI ',
    live: 'Live TV', connected: 'Connected', nothing: 'Nothing connected', inUse: 'In use', home: 'Home', hold: 'Hold OK to adjust',
    adjust: 'left / right (or CH −/+) to adjust · OK or Back when done', setup: 'Set up in Vetro', cant: 'Cannot open it: ', weather: 'Weather: '
  },
  it: {
    days: ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'],
    months: ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'],
    date: function (d, T) { return T.days[d.getDay()] + ' ' + d.getDate() + ' ' + T.months[d.getMonth()]; },
    wx: { 'clear-night': 'Sereno', sunny: 'Soleggiato', partlycloudy: 'Poco nuvoloso', cloudy: 'Nuvoloso', rainy: 'Pioggia', pouring: 'Rovesci', snowy: 'Neve', 'snowy-rainy': 'Pioggia e neve',
      hail: 'Grandine', fog: 'Nebbia', lightning: 'Temporale', 'lightning-rainy': 'Temporale', windy: 'Vento', 'windy-variant': 'Vento', exceptional: 'Allerta' },
    apps: 'App', all: 'Tutte', allApps: 'Tutte le app', visible: function (a, b) { return a + ' di ' + b + ' visibili'; }, inputs: 'Ingressi', on: 'Dispositivi su HDMI ',
    live: 'TV in diretta', connected: 'Collegato', nothing: 'Niente collegato', inUse: 'In uso', home: 'Casa', hold: 'Tieni premuto OK per regolare',
    adjust: 'sinistra / destra (o CH −/+) per regolare · OK o Indietro per finire', setup: 'Da configurare in Vetro', cant: 'Non si apre: ', weather: 'Meteo: '
  }
};
var L = T[LANG] || T.en;
var WXI = { 'clear-night': 'moon', sunny: 'sun', partlycloudy: 'partly', cloudy: 'cloud', rainy: 'rain', pouring: 'rain', snowy: 'snow', 'snowy-rainy': 'snow', hail: 'snow',
  fog: 'fog', lightning: 'storm', 'lightning-rainy': 'storm', windy: 'wind', 'windy-variant': 'wind', exceptional: 'dot' };
var CARD_ICON = { light: 'bulb', cover: 'blinds', climate: 'thermo', switch: 'power', input_boolean: 'power', fan: 'fan', lock: 'lock', scene: 'play', script: 'play' };

function $(id) { return document.getElementById(id); }
// CSP on Tizen 9 refuses inline handlers and style attributes: widths and icon fallbacks are set from here.
function afterRender(root) {
  var bars = root.querySelectorAll('.bar i[data-w]');
  for (var i = 0; i < bars.length; i++) bars[i].style.width = bars[i].getAttribute('data-w') + '%';
  var imgs = root.querySelectorAll('.ic img');
  for (var j = 0; j < imgs.length; j++) if (!imgs[j].dataset.hooked) { imgs[j].dataset.hooked = '1'; imgs[j].addEventListener('error', function () { this.parentNode.innerHTML = icon('tv'); }); }
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
function api(path, body) {
  var o = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {};
  return fetch(path, o).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d; }); });
}

// ---------- scale the 1920x1080 stage to the window ----------
function fit() {
  var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  $('stage').style.transform = 'scale(' + s + ')';
}
window.addEventListener('resize', fit); fit();

// ---------- state ----------
var S = { state: null, ha: null, rows: [], focus: { row: 0, idx: [0, 0, 0] }, adjusting: false, all: null, allIdx: 0, idle: false, lastKey: Date.now(), slot: null };

// ---------- clock & date & weather ----------
function pad(n) { return (n < 10 ? '0' : '') + n; }
function tick() {
  var d = new Date();
  $('clock').textContent = pad(d.getHours()) + ':' + pad(d.getMinutes());
  $('date').textContent = L.date(d, L);
  wallTick(d);
  if (!S.idle && S.state && S.state.idleMinutes > 0 && Date.now() - S.lastKey > S.state.idleMinutes * 60000) setIdle(true);
}
function renderWeather() {
  var w = S.ha && S.ha.weather;
  if (!w || w.temp == null) { $('weather').className = ''; $('credit').textContent = ''; return; }
  var c = [WXI[w.condition] || 'dot', L.wx[w.condition] || w.condition];
  $('wxIcon').innerHTML = icon(c[0], ' stroke-width="1.4"');
  $('wxTemp').textContent = String(Math.round(w.temp)) + '°';
  $('wxLine').innerHTML = (w.city ? esc(w.city) + '<i>·</i>' : '') + esc(c[1]);
  $('weather').className = 'on';
  $('credit').textContent = w.credit ? L.weather + w.credit : '';
}
function renderInfo() {
  var lines = (S.ha && S.ha.info) || [];
  if (!lines.length) { $('info').className = ''; return; }
  $('info').innerHTML = lines.map(function (l) {
    return '<div class="il">' + icon(l.icon) + '<span class="l">' + esc(l.label) + '</span><span class="v">' + esc(l.value) + '</span></div>';
  }).join('');
  $('info').className = 'on';
}

// ---------- wallpaper ----------
var bgFront = 'bgA';
function slotOf(h) { return h >= 6 && h < 11 ? 'morning' : h >= 11 && h < 17 ? 'afternoon' : h >= 17 && h < 21 ? 'evening' : 'night'; }
function wallTick(d) {
  if (!S.state) return;
  var v = S.state.wallpaper.versions || {}, slot = slotOf(d.getHours());
  var key = v[slot] ? slot + '@' + v[slot] : 'none';
  if (key === S.slot) return;
  var first = S.slot === null;
  S.slot = key;
  if (key === 'none') { $('bgA').className = 'bg'; $('bgB').className = 'bg'; return; }
  var url = '/wall/' + slot + '?v=' + v[slot], img = new Image();
  img.onload = function () {
    var back = bgFront === 'bgA' ? 'bgB' : 'bgA', fade = S.state.wallpaper.crossfade && !first;
    $(back).style.backgroundImage = 'url("' + url + '")';
    $(back).className = 'bg on' + (fade ? '' : ' nofade');
    $(bgFront).className = 'bg' + (fade ? '' : ' nofade');
    bgFront = back;
  };
  img.src = url;
}
var drift = 0, driftDir = 1;
setInterval(function () {
  if (!S.state || !S.state.wallpaper.drift) return;
  drift += driftDir;
  if (drift >= 16 || drift <= 0) driftDir = -driftDir;
  $('bgA').style.transform = $('bgB').style.transform = 'translateX(' + drift + 'px)';
}, 3750);

// ---------- rows ----------
function buildRows() {
  var st = S.state, html = '', rows = [];
  if (st.rows.apps && st.apps.length) {
    var shown = st.apps.length, tot = st.appsTotal;
    html += '<div class="row" data-r="apps"><h2>' + L.apps + '<span>' + (tot > shown ? L.visible(shown, tot) : '') + '</span></h2><div class="strip"><div class="track">' +
      '<div class="tile app" data-all="1"><div class="ic all">' + icon('grid') + '</div><div class="nm">' + L.all + '</div></div>' +
      st.apps.map(function (a) {
        return '<div class="tile app" data-slug="' + esc(a.slug) + '"><div class="ic"><img src="/api/icon/' + encodeURIComponent(a.slug) + '"></div><div class="nm">' + esc(a.label) + '</div></div>';
      }).join('') +
      '</div></div></div>';
    rows.push('apps');
  }
  if (st.rows.inputs && st.inputs.length) {
    var ports = st.inputs.filter(function (i) { return i.family === 'hdmi' && i.connected; }).map(function (i) { return (i.label || '').replace(/^HDMI\s*/i, ''); });
    var note = ports.length ? L.on + ports.join(', ') : '';
    html += '<div class="row" data-r="inputs"><h2>' + L.inputs + '<span>' + esc(note) + '</span></h2><div class="strip"><div class="track">' +
      st.inputs.map(function (i) {
        var off = i.family === 'hdmi' && i.connected !== true, cur = st.currentSource === i.sourceType;
        var title = i.name || i.label, sub = i.name ? i.label : '';
        var state = i.family === 'tv' ? L.live : (i.connected ? L.connected : L.nothing);
        return '<div class="tile dev' + (off ? ' off' : '') + (cur ? ' cur' : '') + '" data-src="' + i.sourceType + '"><div class="dh"><div class="di">' + icon(devIcon(i), ' stroke-width="1.3"') + '</div>' +
          '<div class="dt"><div class="nm">' + esc(title) + '</div>' + (sub ? '<div class="path">' + esc(sub) + '</div>' : '') + '</div></div>' +
          '<div class="st"><em>' + (cur ? L.inUse : esc(state)) + '</em><span></span></div></div>';
      }).join('') + '</div></div></div>';
    rows.push('inputs');
  }
  if (st.haCards) {
    html += '<div class="row" data-r="ha"><h2>' + L.home + '<span id="hahint">' + L.hold + '</span></h2><div class="strip"><div class="track" id="hatrack"></div></div></div>';
    rows.push('ha');
  }
  $('rows').innerHTML = html;
  afterRender($('rows'));
  S.rows = rows;
  if (S.focus.row >= rows.length) S.focus.row = 0;
  renderCards();
  paintFocus();
}
function cardHtml(c, i) {
  var cls = 'card ' + (CARD_ICON[c.domain] ? c.domain : 'other') + (c.on ? ' on' : '') + (c.adjustable ? ' adj' : '') + (c.state === 'unavailable' ? ' na' : '');
  var bar = c.pct != null && c.adjustable ? '<div class="bar"><i data-w="' + Math.max(0, Math.min(100, c.pct)) + '"></i></div>' : '';
  return '<div class="tile ' + cls + '" data-card="' + i + '"><div class="ci">' + icon(CARD_ICON[c.domain] || 'dot') + '</div><div class="pm"><b>−</b><b>+</b></div>' +
    '<div class="cn">' + esc(c.name) + '</div><div class="cv">' + esc(c.value) + '</div>' + (c.sub ? '<div class="cs">' + esc(c.sub) + '</div>' : '') + bar + '</div>';
}
function renderCards() {
  var t = $('hatrack');
  if (!t) return;
  var cards = (S.ha && S.ha.cards) || [];
  if (S.ha && !S.ha.configured) { t.innerHTML = '<div class="tile card other"><div class="cn">Home Assistant</div><div class="cv">' + L.setup + '</div></div>'; paintFocus(); return; }
  t.innerHTML = cards.map(cardHtml).join('');
  afterRender(t);
  paintFocus();
}

function rowEl(r) { return document.querySelector('.row[data-r="' + S.rows[r] + '"]'); }
function items(r) { var el = rowEl(r); return el ? el.querySelectorAll('.track > *') : []; }
function paintFocus() {
  var old = document.querySelectorAll('.focus');
  for (var i = 0; i < old.length; i++) old[i].classList.remove('focus', 'adjusting');
  if (S.all) return;
  var rws = document.querySelectorAll('#rows .row');
  for (var q = 0; q < rws.length; q++) rws[q].classList.toggle('active', rws[q].getAttribute('data-r') === S.rows[S.focus.row]);
  var r = S.focus.row, list = items(r);
  if (!list.length) return;
  var idx = Math.min(S.focus.idx[r] || 0, list.length - 1);
  S.focus.idx[r] = idx;
  var el = list[idx];
  el.classList.add('focus');
  if (S.adjusting) el.classList.add('adjusting');
  // keep the focused tile in view: the track slides so the tile sits within the stage's margins
  var track = el.parentNode, x = el.offsetLeft, w = el.offsetWidth, cur = -(parseFloat(track.dataset.x) || 0);
  var left = 112, right = 1920 - 112, shift = cur;
  if (x - shift + w > right) shift = x + w - right;
  if (x - shift < left) shift = x - left;
  shift = Math.max(0, shift);
  track.dataset.x = -shift;
  track.style.transform = 'translateX(' + (-shift) + 'px)';
  var hint = '';
  var rn = S.rows[r];
  if (rn === 'ha') {
    var c = S.ha && S.ha.cards && S.ha.cards[idx];
    if (S.adjusting) hint = (c ? c.name + ': ' : '') + L.adjust;
  }
  $('hint').textContent = hint;
  $('hint').className = hint ? 'on' : '';
}
// moving between rows lands on the tile nearest to the same place on screen
function nearest(fromRow, toRow) {
  var a = items(fromRow)[S.focus.idx[fromRow] || 0], list = items(toRow);
  if (!a || !list.length) return 0;
  var ax = a.getBoundingClientRect().left + a.getBoundingClientRect().width / 2, best = 0, bd = 1e9;
  for (var i = 0; i < list.length; i++) { var b = list[i].getBoundingClientRect(), d = Math.abs(b.left + b.width / 2 - ax); if (d < bd) { bd = d; best = i; } }
  return best;
}

// ---------- actions ----------
var toastT = null;
function toast(msg) { $('toast').textContent = msg; $('toast').className = 'on'; clearTimeout(toastT); toastT = setTimeout(function () { $('toast').className = ''; }, 3200); }
function veil() { $('veil').className = 'on'; setTimeout(function () { $('veil').className = ''; }, 1600); }
function open(body) {
  veil();
  api('/api/open', body).catch(function (e) { $('veil').className = ''; toast(L.cant + e.message); });
}
function activate() {
  var r = S.rows[S.focus.row], el = items(S.focus.row)[S.focus.idx[S.focus.row]];
  if (!el) return;
  if (r === 'apps') { if (el.dataset.all) return openAll(); return open({ slug: el.dataset.slug }); }
  if (r === 'inputs') return open({ sourceType: parseInt(el.dataset.src, 10) });
  if (r === 'ha') {
    var c = S.ha && S.ha.cards && S.ha.cards[S.focus.idx[S.focus.row]];
    if (!c) return;
    if (!c.choosable) { if (c.adjustable) { S.adjusting = true; paintFocus(); } return; }
    act(c, 'toggle');
  }
}
var acting = false;
function act(c, op) {
  if (acting) return;
  acting = true;
  // show the change at once; the answer brings the real state
  if (op === 'toggle' && c.domain !== 'scene' && c.domain !== 'script') { c.on = !c.on; renderCards(); }
  api('/api/ha/act?lang=' + LANG, { entity: c.entity, op: op }).then(function (d) { S.ha = d; renderCards(); renderInfo(); })
    .catch(function (e) { toast(e.message); loadHa(); })
    .then(function () { acting = false; });
}
function adjust(dir) {
  var c = S.ha && S.ha.cards && S.ha.cards[S.focus.idx[S.focus.row]];
  if (c && c.adjustable) act(c, dir > 0 ? 'up' : 'down');
}

// ---------- all apps ----------
function openAll() {
  api('/api/allapps').then(function (d) {
    S.all = d.apps || [];
    S.allIdx = 0;
    $('allt').textContent = L.allApps;
    $('allc').textContent = S.all.length;
    $('grid').innerHTML = '<div id="gt">' + S.all.map(function (a) {
      return '<div class="tile app" data-slug="' + esc(a.slug) + '"><div class="ic"><img src="/api/icon/' + encodeURIComponent(a.slug) + '"></div><div class="nm">' + esc(a.label) + '</div></div>';
    }).join('') + '</div>';
    afterRender($('grid'));
    $('all').className = 'on';
    document.body.classList.add('allon');
    paintAll();
  }).catch(function (e) { toast(e.message); });
}
function closeAll() { S.all = null; $('all').className = ''; document.body.classList.remove('allon'); paintFocus(); }
var COLS = 8;
function paintAll() {
  var list = $('grid').querySelectorAll('.app');
  for (var i = 0; i < list.length; i++) list[i].classList.toggle('focus', i === S.allIdx);
  var rowN = Math.floor(S.allIdx / COLS), topRow = Math.max(0, rowN - 3);
  $('gt').style.transform = 'translateY(' + (-topRow * 196) + 'px)';
}

// ---------- keys ----------
var K = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, OK: 13, BACK: 10009, ESC: 27, BS: 8, CHUP: 427, CHDN: 428 };
var okDown = 0, okTimer = null, okLong = false;
function setIdle(on) {
  S.idle = on;
  document.body.classList.toggle('idle', on);
  $('shade').style.opacity = on ? 1 : (S.state ? S.state.darkening / 100 : 1);
}
document.addEventListener('keydown', function (e) {
  var k = e.keyCode;
  S.lastKey = Date.now();
  if (S.idle) { setIdle(false); e.preventDefault(); return; }
  if (S.all) {
    var n = S.all.length;
    if (k === K.RIGHT) S.allIdx = Math.min(n - 1, S.allIdx + 1);
    else if (k === K.LEFT) S.allIdx = Math.max(0, S.allIdx - 1);
    else if (k === K.DOWN) S.allIdx = Math.min(n - 1, S.allIdx + COLS);
    else if (k === K.UP) { if (S.allIdx < COLS) return closeAll(); S.allIdx -= COLS; }
    else if (k === K.OK) { var a = S.all[S.allIdx]; closeAll(); if (a) open({ slug: a.slug }); return; }
    else if (k === K.BACK || k === K.ESC || k === K.BS) return closeAll();
    else return;
    e.preventDefault(); paintAll(); return;
  }
  if (S.adjusting) {
    if (k === K.RIGHT || k === K.UP || k === K.CHUP) adjust(1);
    else if (k === K.LEFT || k === K.DOWN || k === K.CHDN) adjust(-1);
    else if (k === K.OK || k === K.BACK || k === K.ESC || k === K.BS) { if (k === K.OK) okLong = true; S.adjusting = false; paintFocus(); }
    e.preventDefault(); return;
  }
  var r = S.focus.row, n2 = items(r).length;
  if (k === K.OK) {
    e.preventDefault();
    if (e.repeat || okDown) return;
    okDown = Date.now(); okLong = false;
    if (S.rows[r] === 'ha') {
      okTimer = setTimeout(function () {
        var c = S.ha && S.ha.cards && S.ha.cards[S.focus.idx[S.focus.row]];
        okLong = true;                       // a long press never switches: it adjusts, or does nothing
        if (c && c.adjustable) { S.adjusting = true; paintFocus(); }
      }, 650);
    }
    return;
  }
  if ((k === K.CHUP || k === K.CHDN) && S.rows[r] === 'ha') { adjust(k === K.CHUP ? 1 : -1); e.preventDefault(); return; }
  if (k === K.RIGHT) S.focus.idx[r] = Math.min(n2 - 1, (S.focus.idx[r] || 0) + 1);
  else if (k === K.LEFT) S.focus.idx[r] = Math.max(0, (S.focus.idx[r] || 0) - 1);
  else if (k === K.DOWN && r < S.rows.length - 1) { S.focus.idx[r + 1] = nearest(r, r + 1); S.focus.row = r + 1; }
  else if (k === K.UP && r > 0) { S.focus.idx[r - 1] = nearest(r, r - 1); S.focus.row = r - 1; }
  else if (k === K.BACK || k === K.ESC) { e.preventDefault(); return; }   // Home stays: Back has nowhere to go
  else return;
  e.preventDefault();
  paintFocus();
});
document.addEventListener('keyup', function (e) {
  if (e.keyCode !== K.OK || !okDown) return;
  clearTimeout(okTimer);
  okDown = 0;
  if (okLong) { okLong = false; return; }
  activate();
});

// ---------- data ----------
function loadState() {
  return api('/api/state').then(function (d) {
    if (S.state && d.build && S.state.build && d.build !== S.state.build) { location.reload(); return; }
    var first = !S.state;
    var sig = JSON.stringify([d.apps, d.inputs, d.currentSource, d.rows, d.labels, d.haCards]);
    S.state = d;
    document.body.classList.toggle('nolabels', !d.labels);
    if (!S.idle) $('shade').style.opacity = d.darkening / 100;
    if (first || sig !== S.sig) { S.sig = sig; buildRows(); }
    tick();
  }).catch(function () { /* the server may be starting; the next round tries again */ });
}
function loadHa() {
  return api('/api/ha?lang=' + LANG).then(function (d) { S.ha = d; renderWeather(); renderInfo(); if (!S.adjusting && !acting) renderCards(); tick(); }).catch(function () {});
}
function refresh() { loadState().then(loadHa); }
refresh();
setInterval(tick, 1000);
setInterval(function () { if (!document.hidden) loadState(); }, 60000);
setInterval(function () { if (!document.hidden) loadHa(); }, 30000);
document.addEventListener('visibilitychange', function () {
  if (!document.hidden) { S.lastKey = Date.now(); setIdle(false); $('veil').className = ''; refresh(); }
});
})();
