"use strict";
// Painel TV - Vetro Shard (ES5, Node 4.4): serve a UI e faz de intermediario JSONP para o hub.
// A pagina em /plugins/painel/api/ui vem com 'Content-Security-Policy: sandbox allow-scripts',
// logo tem origem opaca ('null') e qualquer XHR/fetch dela ao hub recebe 403 do Vetro.
// Por isso a UI so fala com este Shard por tags <script> (GET api/px?...): o Shard pede ao
// hub em 127.0.0.1:8099 pelo modulo http do Node (sem cabecalho Origin de browser) e
// responde cb({"status":N,"body":...}). A seguranca do Vetro fica como esta: nao se
// mexe no Vetro, usam-se apenas caminhos de uma lista branca estrita (ver isAllowedPath).
var crypto = require("crypto");
var fs = require("fs");
var http = require("http");
var path = require("path");
var tables = require("./logic.js");

var VERSION = "0.33.0";
var HUB_HOST = "127.0.0.1";
var HUB_PORT = 8099;
var NONCE_PLACEHOLDER = "__PAINEL_NONCE_VALUE__";
var CB_RE = /^[A-Za-z0-9_]{1,40}$/;
// So os Shards que o painel sabe mostrar; mais nenhum se liga ou desliga a partir daqui.
var SHOWN = ["news-alerts", "match-alerts", "epg-alerts", "notification-center"];
var TOGGLE_RE = /^\/plugins\/(news-alerts|match-alerts|epg-alerts)\/(enable|disable)$/;
// Fontes do News: o painel so le o catalogo e a escolha, e so grava a escolha.
var NEWS_STATE = "/plugins/news-alerts/api/state";
var NEWS_CONFIG = "/plugins/news-alerts/api/config";
var FEED_RE = /^[a-z0-9_-]{1,30}$/;
var MAX_FEEDS = 12;
// Botoes de teste: rota de cada Shard e os "kind" aceites (null = sem corpo).
var TESTS = {
    "/plugins/news-alerts/api/test": ["news", "weather", "civ", "sequence"],
    "/plugins/match-alerts/api/test": ["goal", "penalty", "penMiss", "cardY", "cardR", "sub", "var", "next", "start", "half", "end"],
    "/plugins/epg-alerts/api/test": null
};
// Guia TV no painel: rota virtual do painel sobre o Shard EPG.
// O servidor le estado, canais e guia do EPG e so grava listas ja refeitas aqui;
// os favoritos nao vao para o EPG, guardam-se no config do painel.
var GUIA = "/plugins/painel/api/guia";
var EPG_STATE = "/plugins/epg-alerts/api/state";
var EPG_CHANNELS = "/plugins/epg-alerts/api/channels";
var EPG_GUIDE = "/plugins/epg-alerts/api/guide";
var EPG_CONFIG = "/plugins/epg-alerts/api/config";
var GUIA_FROM_MIN = [-30, -15, -10, -5, 0];
var GUIA_TO_MIN = [5, 10, 15, 120];
var MAX_FAVORITES = 60;
function guiaPad(n) { return (n < 10 ? "0" : "") + n; }
// Europe/Lisbon: UTC+0 no inverno, UTC+1 entre o ultimo domingo de marco
// e o ultimo de outubro (a partir das 01:00 UTC), como no Shard EPG.
function guiaLisbonOffset(ms) {
    var y = new Date(ms).getUTCFullYear();
    function lastSunday(month) {
        var last = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
        var dow = new Date(Date.UTC(y, month, last)).getUTCDay();
        return Date.UTC(y, month, last - dow, 1, 0, 0);
    }
    return (ms >= lastSunday(2) && ms < lastSunday(9)) ? 3600000 : 0;
}
function guiaLisbonParts(ms) {
    var d = new Date(ms + guiaLisbonOffset(ms));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}
function guiaDateKey(ms) {
    var p = guiaLisbonParts(ms);
    return p.year + "-" + guiaPad(p.month) + "-" + guiaPad(p.day);
}
function guiaClock(ms) {
    var p = guiaLisbonParts(ms);
    return guiaPad(p.hour) + ":" + guiaPad(p.minute);
}
function guiaDayClock(ms) {
    var p = guiaLisbonParts(ms);
    return guiaPad(p.day) + "/" + guiaPad(p.month) + " " + guiaPad(p.hour) + ":" + guiaPad(p.minute);
}
function guiaNumber(v) {
    if (typeof v === "number" && isFinite(v)) { return v; }
    if (typeof v === "string" && /^-?[0-9]+(\.[0-9]+)?$/.test(v)) { return Number(v); }
    return NaN;
}
function isGuiaDate(s) {
    if (typeof s !== "string") { return false; }
    var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(s);
    if (!m) { return false; }
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1) { return false; }
    return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}
// Nome do canal como a pagina o ve: sem o ".pt" final, quando la vem assim.
function cleanGuiaName(name, id) {
    var n = typeof name === "string" && name !== "" ? name : String(id == null ? "" : id);
    if (n.length >= 3 && n.slice(n.length - 3) === ".pt") { n = n.slice(0, n.length - 3); }
    return n;
}
function cleanGuiaChannels(list) {
    var out = [], seen = {}, i, c, id;
    if (!Array.isArray(list)) { return out; }
    for (i = 0; i < list.length; i++) {
        c = list[i];
        if (!c || typeof c !== "object") { continue; }
        id = typeof c.id === "string" ? c.id : (c.id == null ? "" : String(c.id));
        if (!id || seen["c:" + id]) { continue; }
        seen["c:" + id] = true;
        out.push({ id: id, name: cleanGuiaName(c.name, id) });
    }
    return out;
}
function guiaChannelIn(list, id) {
    var i;
    for (i = 0; i < list.length; i++) { if (list[i].id === id) { return true; } }
    return false;
}
// Canal pedido; se faltar ou nao existir: primeiro favorito que exista,
// senao RTP1.pt, senao o primeiro canal da lista.
function pickGuiaChannel(list, wanted, favorites) {
    var i;
    if (list.length) {
        if (wanted && guiaChannelIn(list, wanted)) { return wanted; }
        for (i = 0; i < favorites.length; i++) { if (guiaChannelIn(list, favorites[i])) { return favorites[i]; } }
        if (guiaChannelIn(list, "RTP1.pt")) { return "RTP1.pt"; }
        return list[0].id;
    }
    if (wanted) { return wanted; }
    if (favorites.length) { return favorites[0]; }
    return "RTP1.pt";
}
function cleanGuiaFavorites(list) {
    var out = [], seen = {}, i, v;
    if (!Array.isArray(list)) { return out; }
    for (i = 0; i < list.length && out.length < MAX_FAVORITES; i++) {
        v = list[i];
        if (typeof v !== "string" || !v || v.length > 200 || seen["f:" + v]) { continue; }
        seen["f:" + v] = true;
        out.push(v);
    }
    return out;
}
function guiaHintKey(ch) { return "c:" + ch; }
function guiaAddChannelHints(hints, list) {
    var i;
    for (i = 0; i < list.length; i++) { hints[guiaHintKey(list[i].id)] = list[i].name; }
}
function guiaCopyHints(dst, src) {
    var k;
    for (k in src) { if (Object.prototype.hasOwnProperty.call(src, k)) { dst[k] = src[k]; } }
}
// Lembrete do estado do EPG -> so {key,ch,title,start,stop,image}, sem repetir
// chave nem canal+inicio. Um chName que venha no estado fica guardado em hints.
function cleanGuiaReminders(list, hints) {
    var out = [], seenKey = {}, seenAt = {}, i, r, ch, title, start, stop, key, at;
    if (!Array.isArray(list)) { return out; }
    for (i = 0; i < list.length; i++) {
        r = list[i];
        if (!r || typeof r !== "object") { continue; }
        ch = typeof r.ch === "string" ? r.ch : "";
        title = typeof r.title === "string" ? r.title : "";
        start = guiaNumber(r.start);
        if (!ch || ch.length > 200 || !isFinite(start) || Math.floor(start) !== start || start <= 0) { continue; }
        stop = guiaNumber(r.stop);
        if (!isFinite(stop) || stop < 0) { stop = 0; }
        key = typeof r.key === "string" && r.key !== "" ? r.key : ch + "|" + start + "|" + title;
        at = ch + "|" + start;
        if (seenKey["k:" + key] || seenAt["a:" + at]) { continue; }
        seenKey["k:" + key] = true;
        seenAt["a:" + at] = true;
        if (hints && typeof r.chName === "string" && r.chName !== "") { hints[guiaHintKey(ch)] = cleanGuiaName(r.chName, ch); }
        out.push({ key: key, ch: ch, title: title, start: start, stop: stop, image: typeof r.image === "string" ? r.image : "" });
    }
    return out;
}
// Lembretes como a pagina os ve: {ch,chName,title,start,at}, por ordem do inicio.
function guiaRemindersView(list, hints) {
    var copy = (list || []).slice(), out = [], i, r;
    copy.sort(function (a, b) {
        if (a.start !== b.start) { return a.start - b.start; }
        if (a.ch !== b.ch) { return a.ch < b.ch ? -1 : 1; }
        return a.title < b.title ? -1 : (a.title > b.title ? 1 : 0);
    });
    for (i = 0; i < copy.length; i++) {
        r = copy[i];
        out.push({ ch: r.ch, chName: (hints && hints[guiaHintKey(r.ch)]) || cleanGuiaName(null, r.ch), title: r.title, start: r.start, at: guiaDayClock(r.start) });
    }
    return out;
}
function guiaSameKeys(obj, keys) {
    var i;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) { return false; }
    if (Object.keys(obj).length !== keys.length) { return false; }
    for (i = 0; i < keys.length; i++) { if (!Object.prototype.hasOwnProperty.call(obj, keys[i])) { return false; } }
    return true;
}
function guiaValidCh(v) { return typeof v === "string" && v.length >= 1 && v.length <= 60; }

// Corpo aceite para gravar: exactamente {news:{feeds:[1..12 ids]}}. Devolve uma copia limpa ou null.
function cleanFeedsBody(body) {
    if (!body || typeof body !== "object" || Object.keys(body).join() !== "news") { return null; }
    var news = body.news;
    if (!news || typeof news !== "object" || Object.keys(news).join() !== "feeds") { return null; }
    var feeds = news.feeds;
    if (!Array.isArray(feeds) || !feeds.length || feeds.length > MAX_FEEDS) { return null; }
    for (var i = 0; i < feeds.length; i++) {
        if (typeof feeds[i] !== "string" || !FEED_RE.test(feeds[i])) { return null; }
    }
    return { news: { feeds: feeds.slice() } };
}
// Do estado do News so passa isto para o painel (nada de registos, locais ou outras definicoes).
// Definicoes que o painel muda: um campo de cada vez, so com os valores desta tabela.
var SOUNDS = tables.SOUND_CHOICES.map(function (c) { return c[1]; }).filter(function (v) { return v; });
var PLAY = "/plugins/notification-center/api/play";
// Rotas virtuais do painel: lista de equipas de uma liga e juntar/tirar um clube seguido.
var TEAMS_RE = /^\/plugins\/painel\/api\/teams\/([a-z0-9.]{3,20})$/;
var CLUBS = "/plugins/painel/api/clubs";
var COMPS = "/plugins/painel/api/comps";   // nomes das competicoes, tal como o Desporto as conhece
var COMP_RE = /^[a-z0-9._]{3,30}$/;
var MAX_COMPS = 8;   // o limite do Desporto
var MATCH_CONFIG = "/plugins/match-alerts/api/config";
var MATCH_PAINEL = "/plugins/match-alerts/api/painel";
// Forma, duracao, volume e som por tipo de aviso: ficam numa regra fixa da Central (0.36.0 ou mais).
var RULES = "/plugins/painel/api/rules";
var NC_API = "/plugins/notification-center/api/api";   // a rota "api" da Central: diz o que ela sabe fazer
var PROFILES = "/plugins/notification-center/api/profiles";
// Definicoes da Central (0.37.0) no ecra Definicoes: rota virtual do painel apenas.
// O proxy nunca deixa passar /settings, /sounds nem /profiles da Central directamente.
var CENTRAL = "/plugins/painel/api/central";
var NC_SETTINGS = "/plugins/notification-center/api/settings";
var NC_SOUNDS = "/plugins/notification-center/api/sounds";
// Remetentes, categorias e valores aceites saem das tabelas de logic.js.
var RULE_KINDS = {}, RULE_VALUES = {};
Object.keys(tables.NOTICES).forEach(function (id) {
    var n = tables.NOTICES[id], kinds = RULE_KINDS[n.source] = [];
    Object.keys(n.categories || {}).forEach(function (k) { if (kinds.indexOf(n.categories[k]) < 0) { kinds.push(n.categories[k]); } });
    (n.subjects || []).forEach(function (s) { (s.types || []).forEach(function (t) { if (kinds.indexOf(t[1]) < 0) { kinds.push(t[1]); } }); });
});
tables.RULE_ROWS.forEach(function (r) { RULE_VALUES[r[1]] = r[2].map(function (c) { return c[1]; }); });
RULE_VALUES.position = ["top", "bottom"];   // posicao do ticker, sem fixar a forma
// Regra gravada na Central -> o que o painel mostra (um valor por linha; vazio ou 0 = o que o Shard pede).
function ruleView(c) {
    c = c || {};
    var look = c.mode || "";
    if (look === "ticker" || look === "overlay") { look += ":" + (c.position || "bottom"); }
    return { look: look, position: c.position || "", duration: c.duration || 0, volume: c.volume || 0, sound: c.sound || "" };
}
function rulesView(profiles) {
    var out = {};
    Object.keys(RULE_KINDS).forEach(function (source) {
        var p = profiles && profiles[source], cats = (p && p.categories) || {};
        out[source] = {};
        RULE_KINDS[source].forEach(function (k) { out[source][k] = ruleView(cats[k]); });
    });
    return out;
}
// Muda um so campo de uma categoria e devolve todas as categorias do remetente (a Central substitui o conjunto).
function changeRuleIn(categories, category, field, value) {
    var out = {}, rule = {}, k;
    for (k in categories) { out[k] = categories[k]; }
    for (k in (categories[category] || {})) { rule[k] = categories[category][k]; }
    delete rule.force;
    if (field === "look") {
        delete rule.mode; delete rule.position;
        if (value) { rule.mode = value.split(":")[0]; if (value.indexOf(":") > 0) { rule.position = value.split(":")[1]; } }
    } else if (value) { rule[field] = value; }
    else { delete rule[field]; }
    if (Object.keys(rule).length) { rule.force = true; out[category] = rule; }
    else { delete out[category]; }
    return out;
}
// Definicoes da Central que o painel pode ler/mudar: tabela de valores permitidos.
// strict, bannerAsOverlay, bannerImageAsBar e soundDelayMs ficam fora de proposito.
var CENTRAL_TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
var SENDER_RE = /^[a-z0-9-]{1,40}$/;
var SOUND_NAME_RE = /^[a-z0-9_-]{1,40}$/;
var CENTRAL_FIELDS = {
    "quiet.enabled": true, "quiet.from": true, "quiet.to": true, "quiet.allow": true,
    "groupSeconds": true, "soundVolume": true, "oneSound": true, "defaultMode": true,
    "tickerPosition": true, "tickerSize": true, "overlayPosition": true,
    "overlayOpacity": true, "overlayMotion": true, "overlayDuration": true
};
function isCentralInt(v, min, max) {
    return typeof v === "number" && isFinite(v) && Math.floor(v) === v && v >= min && v <= max;
}
function validCentralValue(field, value) {
    if (field === "quiet.enabled" || field === "overlayMotion") { return typeof value === "boolean"; }
    if (field === "quiet.from" || field === "quiet.to") { return typeof value === "string" && CENTRAL_TIME_RE.test(value); }
    if (field === "quiet.allow") { return ["alert", "warn", "none"].indexOf(value) >= 0; }
    if (field === "groupSeconds") { return isCentralInt(value, 0, 3600); }
    if (field === "soundVolume") { return isCentralInt(value, 10, 100); }
    if (field === "oneSound") { return typeof value === "string" && (value === "" || SOUND_NAME_RE.test(value)); }
    if (field === "defaultMode") { return ["both", "banner", "full", "overlay", "glass", "panel", "ticker"].indexOf(value) >= 0; }
    if (field === "tickerPosition" || field === "overlayPosition") { return ["top", "bottom"].indexOf(value) >= 0; }
    if (field === "tickerSize") { return isCentralInt(value, 24, 72); }
    if (field === "overlayOpacity") { return isCentralInt(value, 20, 100); }
    if (field === "overlayDuration") { return isCentralInt(value, 1, 60); }
    return false;
}
function centralFieldKnown(field) {
    return typeof field === "string" && Object.prototype.hasOwnProperty.call(CENTRAL_FIELDS, field);
}
// GET sounds da Central: so nomes validos, sem repetir (sounds + custom).
function centralSoundNames(data) {
    var out = [], seen = {}, lists = [data && data.sounds, data && data.custom], i, j, name;
    for (i = 0; i < lists.length; i++) {
        if (!Array.isArray(lists[i])) { continue; }
        for (j = 0; j < lists[i].length; j++) {
            name = lists[i][j];
            if (typeof name === "string" && SOUND_NAME_RE.test(name) && !seen[name]) { seen[name] = true; out.push(name); }
        }
    }
    return out;
}
// Definicoes da Central -> so os 14 campos do painel, validados e planos
// (quiet.* como no POST). O que vier em falta ou fora dos limites e omitido.
function centralSettingsView(settings) {
    var out = {}, s = settings && typeof settings === "object" ? settings : {};
    var q = s.quiet && typeof s.quiet === "object" ? s.quiet : {};
    if (typeof q.enabled === "boolean") { out["quiet.enabled"] = q.enabled; }
    if (typeof q.from === "string" && CENTRAL_TIME_RE.test(q.from)) { out["quiet.from"] = q.from; }
    if (typeof q.to === "string" && CENTRAL_TIME_RE.test(q.to)) { out["quiet.to"] = q.to; }
    if (["alert", "warn", "none"].indexOf(q.allow) >= 0) { out["quiet.allow"] = q.allow; }
    if (isCentralInt(s.groupSeconds, 0, 3600)) { out.groupSeconds = s.groupSeconds; }
    if (isCentralInt(s.soundVolume, 10, 100)) { out.soundVolume = s.soundVolume; }
    if (typeof s.oneSound === "string" && (s.oneSound === "" || SOUND_NAME_RE.test(s.oneSound))) { out.oneSound = s.oneSound; }
    if (["both", "banner", "full", "overlay", "glass", "panel", "ticker"].indexOf(s.defaultMode) >= 0) { out.defaultMode = s.defaultMode; }
    if (["top", "bottom"].indexOf(s.tickerPosition) >= 0) { out.tickerPosition = s.tickerPosition; }
    if (isCentralInt(s.tickerSize, 24, 72)) { out.tickerSize = s.tickerSize; }
    if (["top", "bottom"].indexOf(s.overlayPosition) >= 0) { out.overlayPosition = s.overlayPosition; }
    if (isCentralInt(s.overlayOpacity, 20, 100)) { out.overlayOpacity = s.overlayOpacity; }
    if (typeof s.overlayMotion === "boolean") { out.overlayMotion = s.overlayMotion; }
    if (isCentralInt(s.overlayDuration, 1, 60)) { out.overlayDuration = s.overlayDuration; }
    return out;
}
// Objeto quiet completo actual (valores por omissao so se a Central vier incompleta).
function centralQuietView(settings) {
    var q = settings && settings.quiet && typeof settings.quiet === "object" ? settings.quiet : {};
    return {
        enabled: typeof q.enabled === "boolean" ? q.enabled : false,
        from: typeof q.from === "string" && CENTRAL_TIME_RE.test(q.from) ? q.from : "22:00",
        to: typeof q.to === "string" && CENTRAL_TIME_RE.test(q.to) ? q.to : "07:00",
        allow: ["alert", "warn", "none"].indexOf(q.allow) >= 0 ? q.allow : "alert"
    };
}
var CLUB_ALERTS = ["goal", "card", "sub", "varNo", "penalty", "penMiss", "start", "half", "end"];
var WX = ["samsung", "ticker", "lateral", "rodape"];
var DRAW = ["corner", "bottom"];
var OPTIONS = {
    "news-alerts": { read: "state", fields: { "news.interval": [10, 15, 30, 60, 180], "weather.morning": WX, "weather.day": WX, "weather.evening": WX, "weather.bannerMorning": ["07:00", "08:00", "09:00"], "weather.bannerEvening": ["19:00", "20:00", "21:00", "22:00"], "weather.interval": [60, 90, 200, 360], "civ.mode": [""] } },
    "match-alerts": { read: "config", fields: { "football.goalLayout": ["bar", "corner", "bottom"], "football.layouts.goal": DRAW, "football.layouts.against": DRAW, "football.layouts.cardY": DRAW, "football.layouts.cardR": DRAW, "football.layouts.sub": DRAW, "football.layouts.var": DRAW, "football.layouts.penalty": DRAW, "football.layouts.penMiss": DRAW, "football.layouts.start": DRAW, "football.layouts.half": DRAW, "football.layouts.end": DRAW, "football.goalSeconds": [8, 15, 30], "football.volume": [0, 30, 60, 100], "football.sound": [""].concat(SOUNDS), "football.nextGame.enabled": [true, false], "football.nextGame.minutes": [15, 30, 60] } },
    "epg-alerts": { read: "state", fields: { "alert.duration": [8, 15, 30], "alert.volume": [0, 30, 60, 100], "alert.group": [true, false], "alert.sound": [""].concat(SOUNDS) } }
};
var OPTION_RE = /^\/plugins\/(news-alerts|match-alerts|epg-alerts)\/api\/(state|config)$/;
function pickOptions(id, data) {
    var out = {}, fields = OPTIONS[id].fields, key, at;
    for (key in fields) {
        at = key.split(".");
        var v = data && data.config;
        for (var i = 0; i < at.length; i++) { v = v && typeof v === "object" ? v[at[i]] : undefined; }
        if (v !== undefined) { out[key] = v; }
    }
    return out;
}
// Corpo com exactamente uma seccao e um campo da tabela; senao null.
function cleanOptionBody(id, body) {
    var sections = body && typeof body === "object" ? Object.keys(body) : [];
    if (sections.length !== 1 || !body[sections[0]] || typeof body[sections[0]] !== "object") { return null; }
    var names = Object.keys(body[sections[0]]);
    if (names.length !== 1) { return null; }
    var key = sections[0] + "." + names[0], value = body[sections[0]][names[0]];
    // Um nivel a mais (football.nextGame.enabled): tambem um so campo.
    if (value && typeof value === "object") {
        var inner = Object.keys(value);
        if (inner.length !== 1) { return null; }
        key += "." + inner[0];
        value = value[inner[0]];
    }
    if (!Object.prototype.hasOwnProperty.call(OPTIONS[id].fields, key) || OPTIONS[id].fields[key].indexOf(value) < 0) { return null; }
    var at = key.split("."), out = {}, node = out;
    for (var i = 0; i < at.length - 1; i++) { node[at[i]] = {}; node = node[at[i]]; }
    node[at[at.length - 1]] = value;
    return out;
}
// Da descricao do Desporto (GET api/painel) so passam os tipos de aviso que o painel sabe testar e o aviso antes do jogo.
function cleanPainel(data) {
    var out = { tipos: [] }, seen = {}, kinds = TESTS["/plugins/match-alerts/api/test"];
    var subjects = data && Array.isArray(data.assuntos) ? data.assuntos : [];
    subjects.forEach(function (s) {
        (s && Array.isArray(s.tipos) ? s.tipos : []).forEach(function (t) {
            var kind = t && String(t.teste);
            if (kinds.indexOf(kind) < 0 || seen[kind]) { return; }
            seen[kind] = true;
            out.tipos.push({ kind: kind, nome: String(t.nome || kind).slice(0, 30) });
        });
    });
    var defs = {};
    (data && Array.isArray(data.definicoes) ? data.definicoes : []).forEach(function (d) { if (d && d.id) { defs[d.id] = d.valor; } });
    var enabled = defs["football.nextGame.enabled"], minutes = defs["football.nextGame.minutes"];
    if (typeof enabled === "boolean" && typeof minutes === "number") { out.pre = { enabled: enabled, minutes: minutes }; }
    return out;
}
// Temas escondidos das noticias: exactamente {news:{hidden:[textos curtos]}}.
var MAX_TOPICS = 40;
function cleanHiddenBody(body) {
    var news = body && typeof body === "object" && Object.keys(body).join() === "news" ? body.news : null;
    if (!news || typeof news !== "object" || Object.keys(news).join() !== "hidden" || !Array.isArray(news.hidden) || news.hidden.length > MAX_TOPICS) { return null; }
    for (var i = 0; i < news.hidden.length; i++) {
        if (typeof news.hidden[i] !== "string" || !news.hidden[i] || news.hidden[i].length > 40) { return null; }
    }
    return { news: { hidden: news.hidden.slice() } };
}
// Da lista de Shards do Vetro so passam os que o painel mostra, e so estes campos.
function shownPlugins(data) {
    var list = Array.isArray(data) ? data : data && Array.isArray(data.plugins) ? data.plugins : data && Array.isArray(data.items) ? data.items : null;
    if (!list && data && typeof data === "object") {
        list = Object.keys(data).map(function (id) {
            var item = data[id] && typeof data[id] === "object" ? data[id] : {}, copy = {}, k;
            for (k in item) { copy[k] = item[k]; }
            if (copy.id === undefined || copy.id === null) { copy.id = id; }
            return copy;
        });
    }
    return { plugins: (list || []).filter(function (x) { return x && SHOWN.indexOf(x.id) >= 0; }).map(function (x) {
        var out = {};
        ["id", "name", "version", "enabled", "active", "status", "state"].forEach(function (k) { if (x[k] !== undefined) { out[k] = x[k]; } });
        return out;
    }) };
}
function projectNews(data) {
    if (data && typeof data === "object" && data.error) { return { error: String(data.error) }; }
    var c = (data && data.config) || {};
    var list = Array.isArray(c.feeds) ? c.feeds : [];
    var chosen = c.news && Array.isArray(c.news.feeds) ? c.news.feeds : [];
    var out = { feeds: [], selected: [], max: MAX_FEEDS };
    if (Array.isArray(c.topics)) {
        out.topics = c.topics.slice(0, MAX_TOPICS).map(String);
        out.hidden = c.news && Array.isArray(c.news.hidden) ? c.news.hidden.map(String) : [];
    }
    var wx = data && data.status && data.status.weather && data.status.weather.line;
    if (wx) { out.weather = String(wx).split(". ")[0].slice(0, 60); }
    var opts = pickOptions("news-alerts", data);
    if (Object.keys(opts).length) { out.options = opts; }
    var i;
    for (i = 0; i < list.length; i++) {
        if (list[i] && list[i].id) { out.feeds.push({ id: String(list[i].id), name: String(list[i].name || list[i].id) }); }
    }
    for (i = 0; i < chosen.length; i++) { out.selected.push(String(chosen[i])); }
    return out;
}

module.exports = function (ctx) {
    // ctx.config serve so para os favoritos do Guia TV (com memoria de recurso se faltar);
    // ctx.dir nao e usado: os ficheiros leem-se por __dirname, porque ctx.dir pode vir
    // vazio no harness de testes.
    // Nonces das paginas servidas: so em memoria, ultimos 20 (sem armazenamento).
    var nonces = [];
    var uiNonces = [];   // so da pagina /ui: um site de fora nao a consegue ler

    function makeNonce() {
        var nonce = crypto.randomBytes(16).toString("hex");
        nonces.push(nonce);
        if (nonces.length > 20) { nonces = nonces.slice(nonces.length - 20); }
        return nonce;
    }
    function nonceValid(nonce) {
        return typeof nonce === "string" && nonce !== "" && (nonces.indexOf(nonce) >= 0 || uiNonces.indexOf(nonce) >= 0);
    }

    function send(res, code, type, body) {
        res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
        res.end(body);
    }
    function sendJson(res, code, obj) {
        send(res, code, "application/json; charset=utf-8", JSON.stringify(obj));
    }
    function serveFile(res, file, type) {
        fs.readFile(path.join(__dirname, file), "utf8", function (err, text) {
            if (err) { sendJson(res, 500, { error: file + " em falta" }); return; }
            send(res, 200, type, text);
        });
    }
    function serveUi(res) {
        fs.readFile(path.join(__dirname, "ui.html"), "utf8", function (err, text) {
            if (err) { sendJson(res, 500, { error: "ui.html em falta" }); return; }
            // Um nonce novo por carga da pagina, injectado no window.__PAINEL_NONCE__ da pagina.
            var pageNonceUi = makeNonce();
            uiNonces.push(pageNonceUi);
            if (uiNonces.length > 20) { uiNonces = uiNonces.slice(uiNonces.length - 20); }
            text = text.split(NONCE_PLACEHOLDER).join(pageNonceUi);
            send(res, 200, "text/html; charset=utf-8", text);
        });
    }

    // boot.js: o carregador da app (widget) pede este script por <script src>, que nao leva Origin.
    // O script monta a UI (CSS + HTML + logica) dentro da pagina da app e fala com o Shard por <script>.
    function serveBoot(req, res) {
        fs.readFile(path.join(__dirname, "ui.html"), "utf8", function (e1, ui) {
            if (e1) { send(res, 500, "application/javascript", "/* ui.html em falta */"); return; }
            fs.readFile(path.join(__dirname, "logic.js"), "utf8", function (e2, logic) {
                if (e2) { send(res, 500, "application/javascript", "/* logic.js em falta */"); return; }
                fs.readFile(path.join(__dirname, "app.js"), "utf8", function (e3, app) {
                    if (e3) { send(res, 500, "application/javascript", "/* app.js em falta */"); return; }
                    var hostH = String((req && req.headers && req.headers.host) || "");
                    var BASE = /^(127\.0\.0\.1|localhost|[0-9]{1,3}(\.[0-9]{1,3}){3}):[0-9]{2,5}$/.test(hostH) ? "http://" + hostH : "http://127.0.0.1:8099";
                    var css = (/<style>([\s\S]*?)<\/style>/.exec(ui) || ["", ""])[1];
                    var body = (/<body[^>]*>([\s\S]*)<\/body>/.exec(ui) || ["", ""])[1].replace(/<script[\s\S]*?<\/script>/g, "");
                    var q = function (s) { return JSON.stringify(s).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029"); };
                    logic = logic.split("\"/plugins/painel/api/px?\"").join("\"" + BASE + "/plugins/painel/api/px?\"");
                    app = app.split("\"/plugins/painel/api/px\"").join("\"" + BASE + "/plugins/painel/api/px\"");
                    var js = "(function(){window.__PAINEL_NONCE__=" + q(makeNonce()) + ";" +
                        "var s=document.createElement(\"style\");s.textContent=" + q(css) + ";(document.head||document.documentElement).appendChild(s);" +
                        "var d=document.createElement(\"div\");d.innerHTML=" + q(body) + ";var w=document.querySelector(\".wrap\");if(w&&w.parentNode){w.parentNode.removeChild(w);}while(d.firstChild){document.body.appendChild(d.firstChild);}" +
                        "var ids=[\"painel-loading\",\"loading\",\"erro\",\"hd\",\"log\"];for(var i=0;i<ids.length;i++){var l=document.getElementById(ids[i]);if(l&&l.parentNode){l.parentNode.removeChild(l);}}" +
                        "})();\n" + logic + "\n" + app + "\n";
                    send(res, 200, "application/javascript; charset=utf-8", js);
                });
            });
        });
    }
    function decodePart(s) {
        try { return decodeURIComponent(String(s).replace(/\+/g, " ")); }
        catch (e) { return String(s); }
    }
    function parseQuery(qs) {
        var out = {};
        if (!qs) { return out; }
        var parts = String(qs).split("&");
        for (var i = 0; i < parts.length; i++) {
            if (!parts[i]) { continue; }
            var eqAt = parts[i].indexOf("=");
            if (eqAt < 0) { out[decodePart(parts[i])] = ""; }
            else { out[decodePart(parts[i].slice(0, eqAt))] = decodePart(parts[i].slice(eqAt + 1)); }
        }
        return out;
    }
    function queryOf(req, rawSub) {
        // O Vetro pode entregar a query em req.url, no sub ou ja parseada em req.query.
        var out = {};
        var parsed, k;
        if (req && req.query && typeof req.query === "object") {
            for (k in req.query) {
                if (Object.prototype.hasOwnProperty.call(req.query, k)) {
                    var v = req.query[k];
                    out[k] = Array.isArray(v) ? String(v.length ? v[0] : "") : String(v == null ? "" : v);
                }
            }
        }
        var urlStr = (req && req.url) ? String(req.url) : "";
        var from = urlStr.indexOf("?");
        if (from >= 0) { parsed = parseQuery(urlStr.slice(from + 1).split("#")[0]); }
        else {
            from = String(rawSub || "").indexOf("?");
            parsed = from >= 0 ? parseQuery(String(rawSub).slice(from + 1).split("#")[0]) : {};
        }
        for (k in parsed) {
            if (Object.prototype.hasOwnProperty.call(parsed, k)) { out[k] = parsed[k]; }
        }
        return out;
    }

    // Lista branca estrita do proxy. POST (dnd e enable/disable) exige nonce valido;
    // os GET de leitura nao exigem. enable/disable nunca para 'painel' nem 'notification-center'.
    function isAllowedPath(method, p) {
        if (method === "GET" && p === "/plugins") { return { ok: true, needsNonce: false }; }
        if (method === "GET" && p === "/plugins/notification-center/api/queue") { return { ok: true, needsNonce: false }; }
        if (p === "/plugins/notification-center/api/dnd" && (method === "GET" || method === "POST")) {
            return { ok: true, needsNonce: method === "POST" };
        }
        if (method === "GET" && p === NEWS_STATE) { return { ok: true, needsNonce: false }; }
        if (method === "POST" && Object.prototype.hasOwnProperty.call(TESTS, p)) { return { ok: true, needsNonce: true }; }
        if (method === "POST" && p === NEWS_CONFIG) { return { ok: true, needsNonce: true }; }
        if (method === "GET" && p === COMPS) { return { ok: true, needsNonce: false }; }
        if (method === "GET" && TEAMS_RE.test(p)) { return { ok: true, needsNonce: false }; }
        if (method === "POST" && (p === PLAY || p === CLUBS)) { return { ok: true, needsNonce: true }; }
        if (p === RULES && (method === "GET" || method === "POST")) { return { ok: true, needsNonce: method === "POST" }; }
        if (p === CENTRAL && (method === "GET" || method === "POST")) { return { ok: true, needsNonce: method === "POST" }; }
        if (p === GUIA && (method === "GET" || method === "POST")) { return { ok: true, needsNonce: method === "POST" }; }
        if (method === "GET" && p === MATCH_PAINEL) { return { ok: true, needsNonce: false }; }
        var o = OPTION_RE.exec(p);
        if (o && method === "GET" && OPTIONS[o[1]].read === o[2]) { return { ok: true, needsNonce: false }; }
        if (o && method === "POST" && o[2] === "config") { return { ok: true, needsNonce: true }; }
        if (method === "POST") {
            var m = TOGGLE_RE.exec(p);
            if (m) { return { ok: true, needsNonce: true }; }
        }
        return { ok: false, needsNonce: false };
    }

    function hubJson(method, path, body, done) {
        var finished = false;
        function end(status, data) { if (!finished) { finished = true; done(status, data); } }
        var headers = { "Accept": "application/json" };
        if (body !== null) { headers["Content-Type"] = "application/json"; headers["Content-Length"] = Buffer.byteLength(body, "utf8"); }
        var r = http.request({ hostname: HUB_HOST, port: HUB_PORT, path: path, method: method, headers: headers }, function (res) {
            var chunks = [];
            res.on("data", function (chunk) { chunks.push(chunk); });
            res.on("end", function () {
                var data = null;
                try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) { /* sem JSON */ }
                end(res.statusCode, data);
            });
            res.on("error", function () { end(502, null); });
        });
        r.on("error", function () { end(502, null); });
        if (r.setTimeout) { r.setTimeout(7000, function () { try { r.abort(); } catch (e) { /* ignora */ } end(502, null); }); }
        if (body !== null) { r.write(body); }
        r.end();
    }
    // O painel so diz que clube juntar ou tirar; a lista completa (com alertas) e refeita aqui.
    function changeClubs(body, reply) {
        var add = body && body.add, remove = body && body.remove;
        var okAdd = add && /^\d{1,8}$/.test(String(add.id)) && typeof add.name === "string" && add.name.length > 0 && add.name.length <= 60 && /^[a-z0-9.]{3,20}$/.test(String(add.league));
        var okRemove = typeof remove === "string" && /^\d{1,8}$/.test(remove);
        var okAlert = body && /^\d{1,8}$/.test(String(body.id)) && CLUB_ALERTS.indexOf(body.alert) >= 0 && typeof body.on === "boolean";
        var okComp = body && /^\d{1,8}$/.test(String(body.id)) && COMP_RE.test(String(body.comp)) && typeof body.on === "boolean";
        if (!okAdd && !okRemove && !okAlert && !okComp) { reply(400, { error: "clube invalido" }); return; }
        hubJson("GET", MATCH_CONFIG, null, function (status, data) {
            var list = data && data.config && data.config.football && data.config.football.clubs;
            if (status !== 200 || !Array.isArray(list)) { reply(502, { error: "Desporto indisponivel" }); return; }
            var clubs = okAlert || okComp ? list.slice() : list.filter(function (x) { return String(x.id) !== String(okAdd ? add.id : remove); });
            if (okAlert) {
                var found = clubs.filter(function (x) { return String(x.id) === String(body.id); })[0];
                if (!found) { reply(400, { error: "clube invalido" }); return; }
                found.alerts = found.alerts || {};
                found.alerts[body.alert] = body.on;
            }
            if (okComp) {
                var club = clubs.filter(function (x) { return String(x.id) === String(body.id); })[0];
                if (!club || !Array.isArray(club.comps)) { reply(400, { error: "clube invalido" }); return; }
                var comps = club.comps.filter(function (x) { return x !== body.comp; });
                if (body.on) { comps.push(body.comp); }
                if (!comps.length) { reply(400, { error: "Fica pelo menos uma competi\u00e7\u00e3o." }); return; }
                if (comps.length > MAX_COMPS) { reply(400, { error: "No m\u00e1ximo " + MAX_COMPS + " competi\u00e7\u00f5es." }); return; }
                club.comps = comps;
            }
            if (okAdd) { clubs.push({ id: String(add.id), name: add.name, league: add.league }); }
            if (!clubs.length || clubs.length > 3) { reply(400, { error: "o Desporto segue entre 1 e 3 clubes" }); return; }
            hubJson("POST", MATCH_CONFIG, JSON.stringify({ football: { clubs: clubs } }), function (saved) {
                reply(saved === 200 ? 200 : 502, saved === 200 ? { ok: true } : { error: "o Desporto recusou" });
            });
        });
    }
    // Le as regras da Central; com body, muda primeiro um campo. Uma Central antiga ignorava a regra em silencio.
    function rules(body, reply) {
        if (body) {
            var kinds = Object.prototype.hasOwnProperty.call(RULE_KINDS, body.source) ? RULE_KINDS[body.source] : null;
            var values = Object.prototype.hasOwnProperty.call(RULE_VALUES, body.field) ? RULE_VALUES[body.field] : null;
            if (!kinds || kinds.indexOf(body.category) < 0 || !values || values.indexOf(body.value) < 0) { reply(400, { error: "definicao recusada" }); return; }
        }
        hubJson("GET", NC_API, null, function (status, api) {
            if (status !== 200 || !api) { reply(502, { error: "Central indisponivel" }); return; }
            if (!Array.isArray(api.features) || api.features.indexOf("rules") < 0) { reply(200, { supported: false }); return; }
            hubJson("GET", PROFILES, null, function (st, data) {
                var profiles = data && data.profiles;
                if (st !== 200 || !profiles) { reply(502, { error: "Central indisponivel" }); return; }
                if (!body) { reply(200, { supported: true, rules: rulesView(profiles) }); return; }
                var cats = changeRuleIn((profiles[body.source] && profiles[body.source].categories) || {}, body.category, body.field, body.value);
                hubJson("POST", PROFILES, JSON.stringify({ source: body.source, categories: cats }), function (saved) {
                    reply(saved === 200 ? 200 : 502, saved === 200 ? { ok: true } : { error: "a Central recusou" });
                });
            });
        });
    }
    // Definicoes da Central para o ecra Definicoes: so os 14 campos validados,
    // os nomes dos sons e os remetentes (id, enabled, hasKey). Sem categorias,
    // icones nem chaves; a Central parada devolve 502.
    function centralGet(reply) {
        hubJson("GET", NC_SETTINGS, null, function (status, data) {
            if (status !== 200 || !data || !data.settings || typeof data.settings !== "object") { reply(502, { error: "Central indisponivel" }); return; }
            hubJson("GET", NC_SOUNDS, null, function (stSounds, soundsData) {
                if (stSounds !== 200 || !soundsData) { reply(502, { error: "Central indisponivel" }); return; }
                hubJson("GET", PROFILES, null, function (stProfiles, profilesData) {
                    var profiles = profilesData && profilesData.profiles;
                    if (stProfiles !== 200 || !profiles || typeof profiles !== "object") { reply(502, { error: "Central indisponivel" }); return; }
                    var senders = [];
                    Object.keys(profiles).forEach(function (id) {
                        if (senders.length >= 20 || !SENDER_RE.test(id)) { return; }
                        var p = profiles[id] && typeof profiles[id] === "object" ? profiles[id] : {};
                        senders.push({ id: id, enabled: p.enabled === true, hasKey: p.hasKey === true });
                    });
                    reply(200, { ok: true, settings: centralSettingsView(data.settings), sounds: centralSoundNames(soundsData), senders: senders });
                });
            });
        });
    }
    function centralSaved(status, data, reply) {
        if (status !== 200) { reply(502, { error: "a Central recusou" }); return; }
        var out = { ok: true };
        if (data && typeof data === "object" && data.settings && typeof data.settings === "object") { out.settings = centralSettingsView(data.settings); }
        reply(200, out);
    }
    // Um campo de cada vez ({field, value}) ou um remetente ({sender, enabled}).
    // Qualquer outro campo, valor ou chave extra e recusado antes de escrever na Central;
    // quiet.* vai com o objeto quiet completo e oneSound/sender so com o que a Central tem agora.
    function centralPost(body, reply) {
        if (!body || typeof body !== "object" || Array.isArray(body)) { reply(400, { error: "definicao recusada" }); return; }
        var keys = Object.keys(body);
        function sameKeys(list) {
            var i;
            if (keys.length !== list.length) { return false; }
            for (i = 0; i < list.length; i++) { if (keys.indexOf(list[i]) < 0) { return false; } }
            return true;
        }
        if (sameKeys(["field", "value"])) {
            var field = body.field, value = body.value, single;
            if (!centralFieldKnown(field) || !validCentralValue(field, value)) { reply(400, { error: "definicao recusada" }); return; }
            if (field.indexOf("quiet.") === 0) {
                hubJson("GET", NC_SETTINGS, null, function (status, data) {
                    if (status !== 200 || !data || !data.settings || typeof data.settings !== "object") { reply(502, { error: "Central indisponivel" }); return; }
                    var quiet = centralQuietView(data.settings);
                    quiet[field.slice(6)] = value;
                    hubJson("POST", NC_SETTINGS, JSON.stringify({ quiet: quiet }), function (saved, savedData) { centralSaved(saved, savedData, reply); });
                });
                return;
            }
            if (field === "oneSound" && value !== "") {
                hubJson("GET", NC_SOUNDS, null, function (status, data) {
                    if (status !== 200 || !data) { reply(502, { error: "Central indisponivel" }); return; }
                    if (centralSoundNames(data).indexOf(value) < 0) { reply(400, { error: "definicao recusada" }); return; }
                    single = {}; single[field] = value;
                    hubJson("POST", NC_SETTINGS, JSON.stringify(single), function (saved, savedData) { centralSaved(saved, savedData, reply); });
                });
                return;
            }
            single = {}; single[field] = value;
            hubJson("POST", NC_SETTINGS, JSON.stringify(single), function (saved, savedData) { centralSaved(saved, savedData, reply); });
            return;
        }
        if (sameKeys(["sender", "enabled"])) {
            if (typeof body.sender !== "string" || !SENDER_RE.test(body.sender) || typeof body.enabled !== "boolean") { reply(400, { error: "definicao recusada" }); return; }
            hubJson("GET", PROFILES, null, function (status, data) {
                var profiles = data && data.profiles;
                if (status !== 200 || !profiles || typeof profiles !== "object") { reply(502, { error: "Central indisponivel" }); return; }
                if (!Object.prototype.hasOwnProperty.call(profiles, body.sender)) { reply(400, { error: "definicao recusada" }); return; }
                hubJson("POST", PROFILES, JSON.stringify({ source: body.sender, enabled: body.enabled }), function (saved) {
                    reply(saved === 200 ? 200 : 502, saved === 200 ? { ok: true } : { error: "a Central recusou" });
                });
            });
            return;
        }
        reply(400, { error: "definicao recusada" });
    }
    // Favoritos do Guia TV: so no painel, nunca no Shard EPG (ver guiaPost e loadGuiaFavorites).
    // Com ctx.config guardam-se no config do painel; sem ele, ficam em memoria nesta instancia.
    var memFavorites = null;
    function loadGuiaFavorites() {
        var list = [], stored = null, raw = null;
        if (memFavorites !== null) { return memFavorites.slice(); }
        try {
            if (ctx && ctx.config && typeof ctx.config.get === "function") {
                stored = ctx.config.get();
                if (Array.isArray(stored)) { raw = stored; }
                else if (stored && typeof stored === "object") {
                    if (Array.isArray(stored.guiaFavorites)) { raw = stored.guiaFavorites; }
                    else if (Array.isArray(stored.favorites)) { raw = stored.favorites; }
                }
            }
        } catch (e) { /* sem config valida: fica em memoria */ }
        if (raw) { list = cleanGuiaFavorites(raw); }
        memFavorites = list.slice();
        return list.slice();
    }
    function saveGuiaFavorites(list) {
        var base = {}, stored = null, k;
        memFavorites = list.slice();
        try {
            if (ctx && ctx.config && typeof ctx.config.set === "function") {
                try { stored = typeof ctx.config.get === "function" ? ctx.config.get() : null; } catch (e1) { stored = null; }
                if (stored && typeof stored === "object" && !Array.isArray(stored)) {
                    for (k in stored) { if (Object.prototype.hasOwnProperty.call(stored, k)) { base[k] = stored[k]; } }
                }
                base.guiaFavorites = list.slice();
                base.favorites = list.slice();
                ctx.config.set(base);
            }
        } catch (e) { /* a memoria continua a valer nesta instancia */ }
    }
    function guiaSaveConfig(payload, reply, doneBody) {
        hubJson("POST", EPG_CONFIG, JSON.stringify(payload), function (status) {
            if (status !== 200) { reply(502, { error: "o Guia TV recusou" }); return; }
            reply(200, doneBody);
        });
    }
    // GET /plugins/painel/api/guia (b opcional: {ch, date}): estado + canais + guia do EPG
    // montam a resposta da pagina. Guia ainda nao carregado: channels e programs vazios.
    function guiaGet(query, reply) {
        var params = {}, b = query && typeof query.b === "string" ? query.b : "";
        if (b !== "") {
            var parsed = null;
            try { parsed = JSON.parse(b); } catch (e) { reply(400, { error: "corpo JSON invalido" }); return; }
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { params = parsed; }
        }
        var favorites = loadGuiaFavorites();
        var wantedCh = typeof params.ch === "string" && params.ch !== "" ? params.ch : null;
        var todayKey = guiaDateKey(Date.now());
        var wantedDate = isGuiaDate(params.date) ? params.date : null;
        var requestDate = wantedDate && wantedDate >= todayKey ? wantedDate : todayKey;
        hubJson("GET", EPG_STATE, null, function (stateStatus, stateData) {
            if (stateStatus !== 200) { reply(502, { error: "Guia TV indisponivel" }); return; }
            var cfg = stateData && stateData.config && typeof stateData.config === "object" ? stateData.config : {};
            var alertCfg = cfg.alert && typeof cfg.alert === "object" ? cfg.alert : {};
            var stateHints = {};
            var reminders = cleanGuiaReminders(cfg.reminders, stateHints);
            hubJson("GET", EPG_CHANNELS, null, function (chStatus, chData) {
                var channelList = chStatus === 200 && chData && typeof chData === "object" ? cleanGuiaChannels(chData.channels) : [];
                var pack = "meo";
                if (cfg.channelPack === "all" || cfg.channelPack === "meo") { pack = cfg.channelPack; }
                else if (chData && typeof chData === "object" && (chData.pack === "all" || chData.pack === "meo")) { pack = chData.pack; }
                function fetchGuide(forCh, isRetry) {
                    hubJson("GET", EPG_GUIDE + "?ch=" + encodeURIComponent(forCh) + "&date=" + encodeURIComponent(requestDate), null, function (gStatus, gData) {
                        onGuide(forCh, gStatus, gData, isRetry);
                    });
                }
                function onGuide(usedCh, gStatus, gData, isRetry) {
                    if (gStatus !== 200 || !gData || typeof gData !== "object" || Array.isArray(gData)) { reply(502, { error: "Guia TV indisponivel" }); return; }
                    var guideChannels = cleanGuiaChannels(gData.channels);
                    var notLoaded = !!gData.error;
                    // Sem lista de canais do endpoint, o canal inicial foi um palpite: se o
                    // guia mostrar outro, volta a pedir o guia para o canal certo (so uma vez).
                    if (!notLoaded && !isRetry && !channelList.length && guideChannels.length && !guiaChannelIn(guideChannels, usedCh)) {
                        var retryCh = pickGuiaChannel(guideChannels, wantedCh, favorites);
                        if (retryCh !== usedCh) { fetchGuide(retryCh, true); return; }
                    }
                    var respToday = isGuiaDate(gData.today) ? gData.today : todayKey;
                    var respDate = isGuiaDate(gData.date) && gData.date >= respToday ? gData.date : (requestDate >= respToday ? requestDate : respToday);
                    var days = [], seenDay = {}, programs = [], nowMs = Date.now(), i, dStr, prog, start, stop, atText, mt, j, onRem;
                    if (!notLoaded && Array.isArray(gData.days)) {
                        for (i = 0; i < gData.days.length; i++) {
                            dStr = gData.days[i];
                            if (isGuiaDate(dStr) && dStr >= respToday && !seenDay["d:" + dStr]) { seenDay["d:" + dStr] = true; days.push(dStr); }
                        }
                    }
                    var nameHints = {};
                    guiaCopyHints(nameHints, stateHints);
                    if (!notLoaded && Array.isArray(gData.programs)) {
                        for (i = 0; i < gData.programs.length; i++) {
                            prog = gData.programs[i];
                            if (prog && typeof prog === "object" && typeof prog.ch === "string" && prog.ch !== "" && typeof prog.chName === "string" && prog.chName !== "") {
                                nameHints[guiaHintKey(prog.ch)] = cleanGuiaName(prog.chName, prog.ch);
                            }
                        }
                    }
                    guiaAddChannelHints(nameHints, guideChannels);
                    guiaAddChannelHints(nameHints, channelList);
                    if (!notLoaded && Array.isArray(gData.programs)) {
                        for (i = 0; i < gData.programs.length; i++) {
                            prog = gData.programs[i];
                            if (!prog || typeof prog !== "object") { continue; }
                            if (typeof prog.ch === "string" && prog.ch !== usedCh) { continue; }
                            start = guiaNumber(prog.start);
                            if (!isFinite(start) || Math.floor(start) !== start) { continue; }
                            stop = guiaNumber(prog.stop);
                            if (isFinite(stop) && stop <= nowMs) { continue; }
                            atText = guiaClock(start);
                            if (typeof prog.at === "string") {
                                mt = /((?:[01][0-9]|2[0-3]):[0-5][0-9])$/.exec(prog.at);
                                if (mt) { atText = mt[1]; }
                            }
                            onRem = false;
                            for (j = 0; j < reminders.length; j++) {
                                if (reminders[j].start === start && ((prog.key && reminders[j].key === prog.key) || reminders[j].ch === usedCh || (typeof prog.ch === "string" && reminders[j].ch === prog.ch))) { onRem = true; break; }
                            }
                            programs.push({ start: start, at: atText, title: typeof prog.title === "string" ? prog.title : "", on: onRem });
                        }
                    }
                    reply(200, {
                        pack: pack,
                        channels: notLoaded ? [] : (channelList.length ? channelList : guideChannels),
                        favorites: favorites.slice(),
                        ch: usedCh,
                        date: respDate,
                        today: respToday,
                        days: days,
                        programs: programs,
                        reminders: guiaRemindersView(reminders, nameHints),
                        window: { fromMin: GUIA_FROM_MIN.indexOf(alertCfg.fromMin) >= 0 ? alertCfg.fromMin : -30, toMin: GUIA_TO_MIN.indexOf(alertCfg.toMin) >= 0 ? alertCfg.toMin : 5 }
                    });
                }
                fetchGuide(pickGuiaChannel(channelList, wantedCh, favorites), false);
            });
        });
    }
    // Lembrete: com on=true o programa vem do guia do EPG (ch + dia do start em Europe/Lisbon)
    // e e o servidor que monta {key,ch,title,start,stop,image}; nunca do browser.
    // Com on=false tira-se o lembrete com o mesmo ch+start da lista atual do EPG.
    function guiaRemind(ch, start, on, reply) {
        function saveReminders(list, hints) {
            guiaSaveConfig({ reminders: list }, reply, { ok: true, reminders: guiaRemindersView(list, hints) });
        }
        function withoutCurrent(list) {
            var out = [], i;
            for (i = 0; i < list.length; i++) { if (!(list[i].ch === ch && list[i].start === start)) { out.push(list[i]); } }
            return out;
        }
        if (!on) {
            hubJson("GET", EPG_STATE, null, function (stateStatus, stateData) {
                if (stateStatus !== 200) { reply(502, { error: "Guia TV indisponivel" }); return; }
                var cfgOff = stateData && stateData.config && typeof stateData.config === "object" ? stateData.config : {};
                var hintsOff = {};
                saveReminders(withoutCurrent(cleanGuiaReminders(cfgOff.reminders, hintsOff)), hintsOff);
            });
            return;
        }
        hubJson("GET", EPG_GUIDE + "?ch=" + encodeURIComponent(ch) + "&date=" + encodeURIComponent(guiaDateKey(start)), null, function (gStatus, gData) {
            if (gStatus !== 200 || !gData || typeof gData !== "object" || Array.isArray(gData) || gData.error) { reply(502, { error: "Guia TV indisponivel" }); return; }
            var progs = Array.isArray(gData.programs) ? gData.programs : [], prog = null, i, pStart, title, stop, newReminder;
            for (i = 0; i < progs.length; i++) {
                if (!progs[i] || typeof progs[i] !== "object") { continue; }
                if (typeof progs[i].ch === "string" && progs[i].ch !== ch) { continue; }
                pStart = guiaNumber(progs[i].start);
                if (pStart === start) { prog = progs[i]; break; }
            }
            if (!prog) { reply(400, { error: "programa nao encontrado" }); return; }
            title = typeof prog.title === "string" ? prog.title : "";
            stop = guiaNumber(prog.stop);
            if (!isFinite(stop) || stop < 0) { stop = 0; }
            newReminder = {
                key: typeof prog.key === "string" && prog.key !== "" ? prog.key : ch + "|" + start + "|" + title,
                ch: ch,
                title: title,
                start: start,
                stop: stop,
                image: typeof prog.image === "string" ? prog.image : ""
            };
            var guideHints = {};
            if (typeof prog.chName === "string" && prog.chName !== "") { guideHints[guiaHintKey(ch)] = cleanGuiaName(prog.chName, ch); }
            guiaAddChannelHints(guideHints, cleanGuiaChannels(gData.channels));
            hubJson("GET", EPG_STATE, null, function (stateStatus, stateData) {
                if (stateStatus !== 200) { reply(502, { error: "Guia TV indisponivel" }); return; }
                var cfgOn = stateData && stateData.config && typeof stateData.config === "object" ? stateData.config : {};
                var stateHintsOn = {};
                var cleaned = withoutCurrent(cleanGuiaReminders(cfgOn.reminders, stateHintsOn));
                var hintsOn = {};
                guiaCopyHints(hintsOn, stateHintsOn);
                guiaCopyHints(hintsOn, guideHints);
                cleaned.push(newReminder);
                saveReminders(cleaned, hintsOn);
            });
        });
    }
    // POST /plugins/painel/api/guia: exactamente uma chave, com a forma exacta de cada uma.
    function guiaPost(body, reply) {
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1) { reply(400, { error: "pedido invalido" }); return; }
        var key = Object.keys(body)[0], payload;
        if (key === "remind") {
            var r = body.remind;
            if (!guiaSameKeys(r, ["ch", "start", "on"]) || !guiaValidCh(r.ch) || typeof r.start !== "number" || !isFinite(r.start) || Math.floor(r.start) !== r.start || r.start <= 0 || typeof r.on !== "boolean") { reply(400, { error: "lembrete invalido" }); return; }
            guiaRemind(r.ch, r.start, r.on, reply);
            return;
        }
        if (key === "fav") {
            var f = body.fav;
            if (!guiaSameKeys(f, ["ch", "on"]) || !guiaValidCh(f.ch) || typeof f.on !== "boolean") { reply(400, { error: "favorito invalido" }); return; }
            var favs = loadGuiaFavorites(), at = favs.indexOf(f.ch);
            if (f.on) {
                if (at < 0) {
                    if (favs.length >= MAX_FAVORITES) { reply(400, { error: "maximo de favoritos atingido" }); return; }
                    favs.push(f.ch);
                }
            } else if (at >= 0) { favs.splice(at, 1); }
            saveGuiaFavorites(favs);
            reply(200, { ok: true, favorites: favs.slice() });
            return;
        }
        if (key === "pack") {
            if (body.pack !== "meo" && body.pack !== "all") { reply(400, { error: "pack invalido" }); return; }
            guiaSaveConfig({ channelPack: body.pack }, reply, { ok: true });
            return;
        }
        if (key === "fromMin") {
            if (GUIA_FROM_MIN.indexOf(body.fromMin) < 0) { reply(400, { error: "janela invalida" }); return; }
            payload = { alert: { fromMin: body.fromMin } };
            guiaSaveConfig(payload, reply, { ok: true });
            return;
        }
        if (key === "toMin") {
            if (GUIA_TO_MIN.indexOf(body.toMin) < 0) { reply(400, { error: "janela invalida" }); return; }
            payload = { alert: { toMin: body.toMin } };
            guiaSaveConfig(payload, reply, { ok: true });
            return;
        }
        reply(400, { error: "pedido invalido" });
    }
    function handlePx(req, res, query) {
        var cbName = query.cb || "";
        if (!CB_RE.test(cbName)) {
            // Sem nome de callback valido nao ha JSONP possivel: 400 sem reflectir o nome.
            send(res, 400, "application/javascript; charset=utf-8", "// cb invalido\n");
            return;
        }
        var replied = false;
        function reply(status, body) {
            if (replied) { return; }
            replied = true;
            var text = JSON.stringify({ status: status, body: body });
            // Seguro para executar como script: '<' nao pode abrir </script> nem tags, e
            // U+2028/U+2029 nao podem partir strings em motores antigos.
            text = text.split("<").join("\\u003c").split("\u2028").join("\\u2028").split("\u2029").join("\\u2029");
            send(res, 200, "application/javascript; charset=utf-8", cbName + "(" + text + ");");
        }

        // Qualquer pagina aberta num browser de casa pode tentar carregar api/px por <script>. So se responde
        // a pagina /ui (nonce escrito no HTML, que outra origem nao le) e a app da TV (XHR com X-Painel,
        // que uma tag <script> nao manda e um XHR de outra origem nao consegue enviar).
        var fromUi = uiNonces.indexOf(query.n) >= 0;
        var fromApp = String((req && req.headers && req.headers["x-painel"]) || "") === "1";
        if (!fromUi && !fromApp) { reply(403, { error: "pedido recusado: abre pela app Painel TV" }); return; }

        var method = query.m || "";
        var p = query.p || "";
        if (method !== "GET" && method !== "POST") { reply(400, { error: "metodo nao permitido" }); return; }
        var allowed = isAllowedPath(method, p);
        if (!allowed.ok) { reply(400, { error: "caminho nao permitido" }); return; }
        if (allowed.needsNonce && !nonceValid(query.n || "")) {
            // Nas definicoes da Central, sem nonce e recusa de acesso (403), como sem o cabecalho.
            reply(p === CENTRAL && method === "POST" ? 403 : 400, { error: "nonce invalido ou em falta" });
            return;
        }
        var bodyText = null;
        if (method === "POST" && typeof query.b === "string" && query.b !== "") {
            try { JSON.parse(query.b); }
            catch (e) { reply(400, { error: "corpo JSON invalido" }); return; }
            bodyText = query.b;
        }
        if (Object.prototype.hasOwnProperty.call(TESTS, p)) {
            var kinds = TESTS[p];
            var kind = bodyText === null ? null : (JSON.parse(bodyText) || {}).kind;
            if (kinds && kinds.indexOf(kind) < 0) { reply(400, { error: "teste desconhecido" }); return; }
            var layout = kind === "weather" ? (JSON.parse(bodyText) || {}).layout : undefined;
            if (layout !== undefined && ["samsung", "ticker", "lateral", "rodape"].indexOf(layout) < 0) { reply(400, { error: "teste desconhecido" }); return; }
            bodyText = kinds ? JSON.stringify({ kind: kind, layout: layout }) : null;
        }
        if (p === PLAY) {
            var sound = bodyText === null ? null : (JSON.parse(bodyText) || {}).sound;
            if (SOUNDS.indexOf(sound) < 0) { reply(400, { error: "som desconhecido" }); return; }
            bodyText = JSON.stringify({ sound: sound });
        }
        if (p === COMPS) {
            hubJson("GET", "/plugins/match-alerts/api/state", null, function (status, data) {
                var list = data && data.config && data.config.comps;
                if (status !== 200 || !Array.isArray(list)) { reply(502, { error: "competi\u00e7\u00f5es indispon\u00edveis" }); return; }
                reply(200, { comps: list.map(function (c) { return { id: String(c.id), name: String(c.name), country: String(c.country) }; }) });
            });
            return;
        }
        var teams = TEAMS_RE.exec(p);
        if (teams) {
            hubJson("GET", "/plugins/match-alerts/api/teams?sport=soccer&league=" + teams[1], null, function (status, data) {
                if (status !== 200 || !data || !Array.isArray(data.teams)) { reply(502, { error: "equipas indisponiveis" }); return; }
                reply(200, { teams: data.teams.map(function (t) { return { id: String(t.id), name: String(t.name) }; }) });
            });
            return;
        }
        if (p === RULES) { rules(method === "GET" || bodyText === null ? (method === "GET" ? null : {}) : JSON.parse(bodyText), reply); return; }
        if (p === CENTRAL) {
            if (method === "GET") { centralGet(reply); }
            else { centralPost(bodyText === null ? {} : JSON.parse(bodyText), reply); }
            return;
        }
        if (p === GUIA) {
            if (method === "GET") { guiaGet(query, reply); }
            else { guiaPost(bodyText === null ? null : JSON.parse(bodyText), reply); }
            return;
        }
        if (p === CLUBS) { changeClubs(bodyText === null ? null : JSON.parse(bodyText), reply); return; }
        var option = OPTION_RE.exec(p);
        if (option && method === "POST") {
            var parsed = bodyText === null ? null : JSON.parse(bodyText);
            var clean = cleanOptionBody(option[1], parsed) || (p === NEWS_CONFIG ? cleanFeedsBody(parsed) || cleanHiddenBody(parsed) : null);
            if (!clean) { reply(400, { error: "definicao recusada" }); return; }
            bodyText = JSON.stringify(clean);
        }

        try {
            var headers = { "Accept": "application/json" };
            if (bodyText !== null) {
                headers["Content-Type"] = "application/json";
                headers["Content-Length"] = Buffer.byteLength(bodyText, "utf8");
            }
            // Sem cabecalho Origin de proposito: o pedido sai do processo do Shard, nao do browser.
            var hubReq = http.request({
                hostname: HUB_HOST,
                port: HUB_PORT,
                path: p,
                method: method,
                headers: headers
            }, function (hubRes) {
                var chunks = [];
                hubRes.on("data", function (chunk) { chunks.push(chunk); });
                hubRes.on("end", function () {
                    var text = Buffer.concat(chunks).toString("utf8");
                    var body = text;
                    if (text !== "") {
                        try { body = JSON.parse(text); } catch (e) { body = text; }
                    }
                    if (p === NEWS_STATE || p === NEWS_CONFIG) { body = projectNews(body); }
                    else if (p === "/plugins") { body = hubRes.statusCode === 200 ? shownPlugins(body) : { error: "hub indisponivel" }; }
                    else if (p === MATCH_PAINEL) { body = hubRes.statusCode === 200 ? cleanPainel(body) : { error: "o Shard recusou" }; }
                    else if (option) {
                        var body_in = body;
                        var good = hubRes.statusCode === 200 && body && typeof body === "object";
                        body = !good ? { error: "o Shard recusou" } : method === "GET" ? { options: pickOptions(option[1], body) } : { ok: true };
                        if (good && method === "GET" && option[1] === "match-alerts") {
                            var f = (body_in.config && body_in.config.football) || {};
                            if (Array.isArray(f.clubs)) { body.clubs = f.clubs.filter(function (x) { return x && x.id; }).map(function (x) { return { id: String(x.id), name: String(x.name), alerts: x.alerts || {}, league: String(x.league || ""), comps: Array.isArray(x.comps) ? x.comps.map(String) : [] }; }); }
                        }
                    }
                    reply(hubRes.statusCode || 502, body);
                });
                hubRes.on("error", function () { reply(502, { error: "hub indisponivel" }); });
            });
            hubReq.on("error", function () { reply(502, { error: "hub indisponivel" }); });
            if (hubReq.setTimeout) {
                hubReq.setTimeout(7000, function () {
                    try { hubReq.abort(); } catch (e) { /* o erro de abort trata do resto */ }
                    reply(502, { error: "hub indisponivel" });
                });
            }
            if (bodyText !== null) { hubReq.write(bodyText); }
            hubReq.end();
        } catch (e) {
            reply(502, { error: "hub indisponivel" });
        }
    }

    return {
        start: function () {},
        stop: function () {},
        status: function () {
            return { id: "painel", version: VERSION, ui: "/plugins/painel/api/ui" };
        },
        route: function (req, res, sub) {
            var rawSub = String(sub || "");
            sub = rawSub.split("?")[0].replace(/^\/+|\/+$/g, "");
            var method = (req && req.method) ? req.method : "";
            try {
                if (method === "GET" && sub === "ui") {
                    serveUi(res);
                    return true;
                }
                if (method === "GET" && sub === "boot.js") {
                    serveBoot(req, res);
                    return true;
                }
                if (method === "GET" && sub === "logic.js") {
                    serveFile(res, "logic.js", "application/javascript; charset=utf-8");
                    return true;
                }
                if (method === "GET" && sub === "app.js") {
                    serveFile(res, "app.js", "application/javascript; charset=utf-8");
                    return true;
                }
                if (method === "GET" && sub === "px") {
                    handlePx(req, res, queryOf(req, rawSub));
                    return true;
                }
                if (method === "GET" && sub === "status") {
                    sendJson(res, 200, { ok: true, id: "painel", version: VERSION, ui: "/plugins/painel/api/ui" });
                    return true;
                }
            } catch (e) {
                try { sendJson(res, 500, { error: "erro interno" }); } catch (e2) { /* resposta ja comecou */ }
                return true;
            }
            sendJson(res, 404, { error: "rota desconhecida", route: sub });
            return true;
        }
    };
};
