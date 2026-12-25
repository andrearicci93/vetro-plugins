(function (global) {
  "use strict";
  // Logica pura do painel: sem DOM nem rede, para correr no browser da TV e em Node (testes).
  // Os servicos devolvem dados crus (GET /plugins, GET .../api/queue, GET .../api/dnd); aqui tratam-se.

  var KEY_ACTIONS = { 37: "left", 38: "up", 39: "right", 40: "down", 13: "ok", 10009: "back", 27: "back" };
  function mapKey(code) {
    if (typeof code !== "number" || !isFinite(code)) { return null; }
    return KEY_ACTIONS[code] || null;
  }
  function moveFocus(current, count, delta) {
    if (typeof count !== "number" || !isFinite(count) || count <= 0) { return -1; }
    var c = (typeof current === "number" && isFinite(current)) ? current : 0;
    var d = (typeof delta === "number" && isFinite(delta)) ? delta : 0;
    var start = ((Math.floor(c) % count) + count) % count;
    return (((start + Math.floor(d)) % count) + count) % count;
  }

  var DND_MINUTES = [0, 15, 30, 60, 120];
  function isValidDndMinutes(m) {
    if (typeof m !== "number" || !isFinite(m) || Math.floor(m) !== m) { return false; }
    for (var i = 0; i < DND_MINUTES.length; i++) { if (DND_MINUTES[i] === m) { return true; } }
    return false;
  }
  function buildDndBody(m) { return isValidDndMinutes(m) ? { minutes: m } : null; }
  function dndButtonLabel(m) {
    if (!isValidDndMinutes(m)) { return ""; }
    return m === 0 ? "Desligar" : (m + " min");
  }
  function formatDnd(state, nowMs) {
    if (!state || state.active !== true) { return "Desligado"; }
    var mins = null;
    if (typeof state.minutesLeft === "number" && isFinite(state.minutesLeft)) {
      mins = state.minutesLeft;
    } else if (typeof state.until === "number" && typeof nowMs === "number" && isFinite(nowMs)) {
      mins = Math.ceil((state.until - nowMs) / 60000);
    }
    if (mins === null || !isFinite(mins) || mins < 0) { return "Ativo"; }
    if (mins === 0) { return "Ativo – termina agora"; }
    if (mins === 1) { return "Ativo – falta 1 min"; }
    return "Ativo – faltam " + mins + " min";
  }

  var LANES = [
    { id: "bar", label: "Barra" },
    { id: "corner", label: "Canto" },
    { id: "panel", label: "Painel" }
  ];
  function laneLabel(id) {
    for (var i = 0; i < LANES.length; i++) { if (LANES[i].id === id) { return LANES[i].label; } }
    return String(id == null ? "" : id);
  }
  function statusLabel(status) {
    if (status === "showing") { return "A mostrar"; }
    if (status === "waiting") { return "Em espera"; }
    if (status === "queued") { return "Na fila"; }
    return status ? String(status) : "";
  }
  function asArray(v) {
    if (!v) { return []; }
    if (Array.isArray(v)) { return v.slice(); }
    if (typeof v === "object") { return [v]; }
    return [];
  }
  function formatQueueItem(item, laneId) {
    var it = (item && typeof item === "object") ? item : {};
    var primary = it.title || it.source || it.category || "(sem título)";
    var parts = [];
    if (it.source && it.title) { parts.push(String(it.source)); }
    if (it.category) { parts.push(String(it.category)); }
    var st = statusLabel(it.status);
    if (st) { parts.push(st); }
    if (typeof it.expiresInS === "number" && isFinite(it.expiresInS) && it.expiresInS >= 0) {
      parts.push("expira em " + it.expiresInS + " s");
    }
    return {
      id: it.id != null ? String(it.id) : "",
      lane: it.lane || laneId || "",
      primary: String(primary),
      secondary: parts.join(" · "),
      status: it.status || "",
      expiresInS: (typeof it.expiresInS === "number" && isFinite(it.expiresInS)) ? it.expiresInS : null
    };
  }
  // GET /plugins/notification-center/api/queue -> {lanes:{bar:{showing,waiting},...}, waiting:[...]}
  // "showing" pode vir como objeto unico, lista ou null: normaliza-se tudo.
  function formatQueue(data) {
    var out = { lanes: [], waitingCount: 0, total: 0 };
    if (!data || typeof data !== "object") { return out; }
    if (Array.isArray(data.waiting)) { out.waitingCount = data.waiting.length; }
    var lanes = (data.lanes && typeof data.lanes === "object") ? data.lanes : {};
    var seen = {};
    var i, def, laneObj, items, j;
    function addLane(id, label) {
      seen[id] = true;
      laneObj = (lanes[id] && typeof lanes[id] === "object") ? lanes[id] : {};
      items = [];
      var raw = asArray(laneObj.showing).concat(asArray(laneObj.waiting));
      for (j = 0; j < raw.length; j++) { items.push(formatQueueItem(raw[j], id)); }
      out.lanes.push({ id: id, label: label, items: items });
      out.total += items.length;
    }
    for (i = 0; i < LANES.length; i++) { addLane(LANES[i].id, LANES[i].label); }
    for (def in lanes) {
      if (Object.prototype.hasOwnProperty.call(lanes, def) && !seen[def]) { addLane(def, laneLabel(def)); }
    }
    return out;
  }

  function enabledFromWord(s) {
    var v = String(s).toLowerCase();
    if (v === "enabled" || v === "running" || v === "active" || v === "on" || v === "ligado" || v === "ligada") { return true; }
    if (v === "disabled" || v === "stopped" || v === "inactive" || v === "off" || v === "desligado" || v === "desligada") { return false; }
    return null;
  }
  function pluginEnabled(item) {
    if (!item || typeof item !== "object") { return null; }
    if (typeof item.enabled === "boolean") { return item.enabled; }
    if (typeof item.active === "boolean") { return item.active; }
    if (typeof item.status === "string") { var a = enabledFromWord(item.status); if (a !== null) { return a; } }
    if (typeof item.state === "string") { var b = enabledFromWord(item.state); if (b !== null) { return b; } }
    return null;
  }
  function formatPlugin(item) {
    var en = pluginEnabled(item);
    return {
      id: String(item.id),
      name: String(item.name || item.title || item.id),
      enabled: en,
      status: (typeof item.status === "string") ? item.status : "",
      stateLabel: en === true ? "Ligada" : en === false ? "Desligada" : "Estado desconhecido"
    };
  }
  // GET /plugins: a forma exacta nao esta documentada aqui, por isso aceita lista,
  // {plugins:[...]}, {items:[...]} ou mapa {id: {...}}. Itens sem id sao ignorados (nao ha o que ligar/desligar).
  function parsePlugins(data) {
    var list = [];
    if (Array.isArray(data)) {
      list = data;
    } else if (data && typeof data === "object") {
      if (Array.isArray(data.plugins)) {
        list = data.plugins;
      } else if (Array.isArray(data.items)) {
        list = data.items;
      } else {
        for (var k in data) {
          if (Object.prototype.hasOwnProperty.call(data, k) && data[k] && typeof data[k] === "object") {
            var copy = {};
            for (var f in data[k]) { if (Object.prototype.hasOwnProperty.call(data[k], f)) { copy[f] = data[k][f]; } }
            if (copy.id == null) { copy.id = k; }
            list.push(copy);
          }
        }
      }
    }
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (it && typeof it === "object" && it.id != null && String(it.id) !== "") { out.push(formatPlugin(it)); }
    }
    return out;
  }
  function pluginTogglePath(plugin) {
    if (!plugin || !plugin.id || plugin.enabled === null || plugin.enabled === undefined) { return null; }
    return "/plugins/" + encodeURIComponent(String(plugin.id)) + (plugin.enabled ? "/disable" : "/enable");
  }

  // Nomes para o ecra; os outros Shards ficam com o nome que o hub da.
  var SHARD_NAMES = { "news-alerts": "Notícias", "match-alerts": "Desporto", "epg-alerts": "Guia TV", "notification-center": "Central", painel: "Painel TV" };
  function shardName(p) { return (p && SHARD_NAMES[p.id]) || String((p && (p.name || p.id)) || ""); }

  // Resposta do Shard para as fontes do News: {feeds:[{id,name}], selected:[id], max}.
  function parseNewsFeeds(data) {
    if (!data || !Array.isArray(data.feeds) || !data.feeds.length || !Array.isArray(data.selected)) { return null; }
    var out = { feeds: data.feeds.slice(), selected: data.selected.slice(), max: data.max > 0 ? data.max : 12 };
    // So um News que leia os temas os manda: temas ja vistos e os escondidos.
    if (Array.isArray(data.topics)) { out.topics = data.topics.slice(); out.hidden = Array.isArray(data.hidden) ? data.hidden.slice() : []; }
    return out;
  }
  // Marca ou desmarca uma fonte: minimo 1, maximo max. Devolve {list} ou {error}.
  function toggleFeed(selected, id, max) {
    var list = (selected || []).slice();
    var at = list.indexOf(id);
    if (at >= 0) {
      if (list.length === 1) { return { error: "Fica pelo menos uma fonte." }; }
      list.splice(at, 1);
    } else {
      if (list.length >= max) { return { error: "No máximo " + max + " fontes. Desmarca uma primeiro." }; }
      list.push(id);
    }
    return { list: list };
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // URL do intermediario JSONP do Shard (api/px): a pagina nunca fala com o hub
  // directamente (origem opaca na TV, ver index.js); fala so com o proprio Shard
  // por <script>. Parametros: p=caminho no hub, m=GET|POST, b=corpo JSON (se
  // houver), n=nonce da pagina (se houver), cb=nome da funcao global de volta.
  function buildPxUrl(method, path, bodyObj, nonce, cbName) {
    var parts = [
      "p=" + encodeURIComponent(path == null ? "" : String(path)),
      "m=" + encodeURIComponent(method == null ? "" : String(method))
    ];
    if (bodyObj !== null && typeof bodyObj !== "undefined") {
      parts.push("b=" + encodeURIComponent(JSON.stringify(bodyObj)));
    }
    if (nonce) { parts.push("n=" + encodeURIComponent(String(nonce))); }
    parts.push("cb=" + encodeURIComponent(cbName == null ? "" : String(cbName)));
    return "/plugins/painel/api/px?" + parts.join("&");
  }

  // ---------- Avisos que o painel ajusta na Central ----------
  // Para mudar ou juntar alguma coisa nos ecras Aspeto basta mexer aqui: a pagina desenha a partir destas
  // tabelas e o Shard (index.js) so aceita gravar o que esta nelas.
  var SOUND_CHOICES = [["Nenhum", ""], ["Carrilhão", "chime"], ["Suave", "soft"], ["Prémio", "reward"], ["Sucesso", "success"], ["Alerta", "alert"], ["Rotação", "rotation"], ["Abrir", "open"], ["Ligar", "poweron"]];
  // Linhas do ecra: [nome, campo da regra, escolhas [texto, valor]]. "" ou 0 = fica o que o Shard pede.
  var RULE_ROWS = [
    ["Forma", "look", [["Do Shard", ""], ["Samsung", "banner"], ["Ticker cima", "ticker:top"], ["Ticker baixo", "ticker:bottom"], ["Barra", "overlay:bottom"], ["Ecrã inteiro", "panel"], ["Desligado", "off"]]],
    ["Duração", "duration", [["Do Shard", 0], ["8 s", 8], ["15 s", 15], ["30 s", 30]]],
    ["Volume", "volume", [["Do Shard", 0], ["30%", 30], ["60%", 60], ["100%", 100]]],
    ["Som", "sound", [["Do Shard", ""], ["Nenhum", "none"]].concat(SOUND_CHOICES.slice(1))]
  ];
  // Por Shard: "source" = o nome com que ele envia a Central; assuntos = os separadores do ecra.
  // Tipos: [texto, categoria na Central, rota de teste (null = sem botao), corpo do teste].
  var NOTICES = {
    // No Desporto os separadores sao os clubes seguidos: aqui fica so a categoria de cada tipo de aviso
    // (a Central usa a regra "goal" para "goal-<clube>", etc.).
    "match-alerts": { source: "tv-alerts", categories: { goal: "goal", penalty: "penalty", penMiss: "miss", cardY: "yellow", cardR: "red", sub: "sub", "var": "var", next: "reminder", start: "start", half: "half", end: "end" } },
    "news-alerts": { source: "tv-info", subjects: [
      { name: "Notícias", crest: "N", color: "#3d5afe", sections: ["Fontes", "Aspeto"], extra: ["Frequência", "news.interval"], types: [["Notícia", "news", "test", { kind: "news" }], ["Várias seguidas", "news", "test", { kind: "sequence" }]] },
      { name: "Meteorologia", crest: "M", color: "#0288d1", sections: ["Aspeto"], types: [["Previsão", "weather", "test", { kind: "weather" }]], extra: ["Desenho", "weather.layout"] },
      { name: "Proteção civil", crest: "PC", color: "#e65100", sections: ["Aspeto"], types: [["Aviso", "civil", "test", { kind: "civ" }]] }
    ] },
    "epg-alerts": { source: "epg-alerts", subjects: [
      { name: "Programas", crest: "TV", color: "#6a1b9a", sections: ["Lembretes", "Canais", "Quando avisa", "Aspeto"], types: [["Vai começar", "reminder", "test", null]] }
    ] }
  };

  // ---------- Definicoes da Central (ecra Definicoes do painel) ----------
  // Funcao pura: a partir das definicoes da Central produz as linhas do ecra
  // (etiqueta, opcoes e a marcada). Aceita o formato da Central (quiet aninhado)
  // e o do Shard painel (quiet.* plano, o mesmo campo do POST); campo em falta
  // ou fora dos limites fica unavailable (o ecra mostra "Indisponivel").
  // Valor real fora das opcoes predefinidas entra como opcao extra marcada,
  // nunca e escondido nem trocado pela mais proxima (ex.: volume 15, opacidade 78).
  var CENTRAL_TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  var CENTRAL_SOUND_RE = /^[a-z0-9_-]{1,40}$/;
  function centralSettingValue(settings, field) {
    if (!settings || typeof settings !== "object") { return undefined; }
    if (Object.prototype.hasOwnProperty.call(settings, field)) { return settings[field]; }
    if (field.indexOf("quiet.") === 0 && settings.quiet && typeof settings.quiet === "object") {
      return settings.quiet[field.slice(6)];
    }
    return undefined;
  }
  function centralIsInt(v, min, max) {
    return typeof v === "number" && isFinite(v) && Math.floor(v) === v && v >= min && v <= max;
  }
  function centralSoundLabel(name) {
    for (var i = 0; i < SOUND_CHOICES.length; i++) {
      if (SOUND_CHOICES[i][1] === name) { return SOUND_CHOICES[i][0]; }
    }
    return String(name);
  }
  function centralConfigRows(settings, sounds) {
    var names = [], i, v, pairs;
    if (Array.isArray(sounds)) {
      for (i = 0; i < sounds.length; i++) {
        if (typeof sounds[i] === "string" && CENTRAL_SOUND_RE.test(sounds[i]) && names.indexOf(sounds[i]) < 0) { names.push(sounds[i]); }
      }
    } else {
      for (i = 1; i < SOUND_CHOICES.length; i++) { names.push(SOUND_CHOICES[i][1]); }
    }
    var rows = [];
    function pairPresent(list, value) {
      for (var j = 0; j < list.length; j++) { if (list[j][1] === value) { return true; } }
      return false;
    }
    function addRow(field, label, value, list) {
      var options = [];
      for (var j = 0; j < list.length; j++) { options.push({ label: list[j][0], value: list[j][1] }); }
      rows.push({ field: field, label: label, value: value, options: options, unavailable: false });
    }
    function addUnavailable(field, label) {
      rows.push({ field: field, label: label, value: undefined, options: [], unavailable: true });
    }
    function boolRow(field, label) {
      var value = centralSettingValue(settings, field);
      if (typeof value === "boolean") { addRow(field, label, value, [["Ligado", true], ["Desligado", false]]); }
      else { addUnavailable(field, label); }
    }
    function timeRow(field, label, presets) {
      var value = centralSettingValue(settings, field), list = [], j;
      if (typeof value !== "string" || !CENTRAL_TIME_RE.test(value)) { addUnavailable(field, label); return; }
      for (j = 0; j < presets.length; j++) { list.push([presets[j], presets[j]]); }
      if (!pairPresent(list, value)) { list.push([value, value]); }
      addRow(field, label, value, list);
    }
    function enumRow(field, label, allowed, presets, extraLabel) {
      var value = centralSettingValue(settings, field), list = presets.slice();
      if (allowed.indexOf(value) < 0) { addUnavailable(field, label); return; }
      if (!pairPresent(list, value)) { list.push([extraLabel ? extraLabel(value) : String(value), value]); }
      addRow(field, label, value, list);
    }
    function numericRow(field, label, min, max, presets, extraLabel) {
      var value = centralSettingValue(settings, field), list = presets.slice();
      if (!centralIsInt(value, min, max)) { addUnavailable(field, label); return; }
      if (!pairPresent(list, value)) { list.push([extraLabel(value), value]); }
      addRow(field, label, value, list);
    }
    function groupLabel(value) {
      if (value < 60) { return value + " s"; }
      if (value % 60 === 0) { return (value / 60) + " min"; }
      return value + " s";
    }
    boolRow("quiet.enabled", "Não incomodar");
    timeRow("quiet.from", "Não incomodar: de", ["20:00", "21:00", "22:00", "23:00", "00:00"]);
    timeRow("quiet.to", "Não incomodar: até", ["06:00", "07:00", "08:00", "09:00"]);
    enumRow("quiet.allow", "Deixa passar", ["alert", "warn", "none"],
      [["Só alertas", "alert"], ["Com avisos", "warn"], ["Nada", "none"]], null);
    numericRow("soundVolume", "Volume geral", 10, 100,
      [["15%", 15], ["30%", 30], ["60%", 60], ["100%", 100]], function (x) { return x + "%"; });
    v = centralSettingValue(settings, "oneSound");
    if (typeof v === "string" && (v === "" || CENTRAL_SOUND_RE.test(v))) {
      pairs = [["Desligado", ""]];
      for (i = 0; i < names.length; i++) { pairs.push([centralSoundLabel(names[i]), names[i]]); }
      if (v !== "" && !pairPresent(pairs, v)) { pairs.push([centralSoundLabel(v), v]); }
      addRow("oneSound", "Som único", v, pairs);
    } else { addUnavailable("oneSound", "Som único"); }
    enumRow("defaultMode", "Forma por omissão", ["both", "banner", "full", "overlay", "glass", "panel", "ticker"],
      [["Ticker", "ticker"], ["Samsung", "banner"], ["Barra", "overlay"], ["Vidro", "glass"], ["Ecrã inteiro", "panel"]],
      function (x) { return x === "both" ? "Ambos" : x === "full" ? "Completo" : String(x); });
    enumRow("tickerPosition", "Ticker: posição", ["top", "bottom"], [["Cima", "top"], ["Baixo", "bottom"]], null);
    numericRow("tickerSize", "Ticker: tamanho", 24, 72,
      [["24", 24], ["30", 30], ["34", 34], ["36", 36], ["38", 38], ["42", 42], ["46", 46], ["56", 56], ["72", 72]], function (x) { return String(x); });
    enumRow("overlayPosition", "Barra: posição", ["top", "bottom"], [["Cima", "top"], ["Baixo", "bottom"]], null);
    numericRow("overlayOpacity", "Barra: opacidade", 20, 100,
      [["40%", 40], ["60%", 60], ["80%", 80], ["100%", 100]], function (x) { return x + "%"; });
    boolRow("overlayMotion", "Barra: movimento");
    numericRow("overlayDuration", "Barra: duração", 1, 60,
      [["5 s", 5], ["8 s", 8], ["15 s", 15], ["30 s", 30]], function (x) { return x + " s"; });
    numericRow("groupSeconds", "Juntar avisos", 0, 3600,
      [["Desligado", 0], ["30 s", 30], ["1 min", 60], ["5 min", 300]], groupLabel);
    return rows;
  }

  var api = {
    SOUND_CHOICES: SOUND_CHOICES,
    RULE_ROWS: RULE_ROWS,
    NOTICES: NOTICES,
    mapKey: mapKey,
    moveFocus: moveFocus,
    DND_MINUTES: DND_MINUTES.slice(),
    isValidDndMinutes: isValidDndMinutes,
    buildDndBody: buildDndBody,
    dndButtonLabel: dndButtonLabel,
    formatDnd: formatDnd,
    LANES: LANES,
    laneLabel: laneLabel,
    statusLabel: statusLabel,
    formatQueueItem: formatQueueItem,
    formatQueue: formatQueue,
    pluginEnabled: pluginEnabled,
    parsePlugins: parsePlugins,
    pluginTogglePath: pluginTogglePath,
    escapeHtml: escapeHtml,
    shardName: shardName,
    parseNewsFeeds: parseNewsFeeds,
    toggleFeed: toggleFeed,
    buildPxUrl: buildPxUrl,
    centralConfigRows: centralConfigRows
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.CompanionLogic = api;
})(typeof window !== "undefined" ? window : this);
