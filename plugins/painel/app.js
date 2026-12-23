(function () {
  "use strict";
  // Painel TV (servido pelo Shard painel): ecras Shards / Fila / Nao incomodar, navegacao por telecomando.
  // A pagina vem do Shard com CSP 'sandbox allow-scripts', logo tem origem opaca ('null'):
  // qualquer pedido directo ao hub a partir daqui levaria Origin 'null' e o Vetro responde 403.
  // Por isso nao ha pedidos directos ao hub: tudo passa pelo intermediario JSONP do proprio
  // Shard (GET /plugins/painel/api/px?...), que so aceita a lista branca de caminhos.
  var PX_BASE = "/plugins/painel/api/px";
  var NONCE = "";
  try { NONCE = window.__PAINEL_NONCE__ || ""; } catch (e) { NONCE = ""; }
  if (NONCE === "__PAINEL_NONCE_VALUE__") { NONCE = ""; }
  var L = window.CompanionLogic;
  if (!L) { return; }

  function $(id) { return document.getElementById(id); }
  function esc(s) { return L.escapeHtml(s); }
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function clockNow() { var d = new Date(); return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function clockUntil(ms) {
    try { var d = new Date(ms); return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
    catch (e) { return ""; }
  }

  var state = {
    screen: "menu",
    focusIndex: 0,
    focusables: [],
    plugins: [],
    queueData: null,
    queueUpdated: "",
    queueTimer: null,
    queueInFlight: false,
    dndState: null,
    busy: false,
    confirm: null,
    menuLoaded: false,
    shardId: "",
    subject: 0, section: 0, kind: 0, memory: {}, focusHint: null,
    news: null, options: {},
    // Estado do ecra Testes
    // Ultimo teste corrido nos separadores: o separador Especiais repete-o.
  };

  var msgTimer = null;
  function setMsg(el, text, kind) {
    try {
      el.textContent = text || "";
      el.className = "msg" + (kind === "err" ? " err" : kind === "ok" ? " ok" : "");
      if (msgTimer) { clearTimeout(msgTimer); msgTimer = null; }
      if (kind === "ok") { msgTimer = setTimeout(function () { setMsg(el, "", ""); }, 4000); }
      syncFooter();
    } catch (e) { /* sem elemento */ }
  }
  function syncFooter() {
    try {
      var f = document.getElementsByTagName("footer")[0], m = $(state.screen === "menu" ? "home-msg" : state.screen + "-msg");
      if (f) { f.style.visibility = m && m.textContent ? "hidden" : ""; }
    } catch (e) { /* so visual */ }
  }

  // ---------- Foco (setas) ----------
  function clearFocusMarks() {
    var els = document.querySelectorAll(".focused");
    for (var i = 0; i < els.length; i++) { els[i].className = els[i].className.replace(/ ?focused/g, ""); }
  }
  function ensureVisible(el) {
    // A lista tem scroll proprio: garante que o item focado fica visivel nesse contentor.
    try {
      if (!el) { return; }
      var grid = el.parentNode;
      if (grid && grid.id === "home-shards") {
        if (el.offsetTop - 34 < grid.scrollTop) { grid.scrollTop = el.offsetTop - 34; }
        else if (el.offsetTop + el.offsetHeight + 34 > grid.scrollTop + grid.clientHeight) { grid.scrollTop = el.offsetTop + el.offsetHeight + 34 - grid.clientHeight; }
        return;
      }
      var box = null;
      var node = el.parentNode;
      while (node && node !== document.body) {
        var cls = " " + String(node.className || "") + " ";
        if (cls.indexOf(" list ") >= 0) { box = node; break; }
        node = node.parentNode;
      }
      // Fora das listas o ecra e fixo: scrollIntoView arrastava a pagina inteira.
      if (!box) { return; }
      var er = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      var br = box.getBoundingClientRect ? box.getBoundingClientRect() : null;
      if (!er || !br || !er.height) {
        try { if (el.scrollIntoView) { el.scrollIntoView(false); } } catch (e3) { /* TV antiga */ }
        return;
      }
      // Os rects ja vem com o zoom da TV (0.65); o scrollTop e em px de layout.
      var scale = el.offsetHeight ? (er.height / el.offsetHeight) : 1;
      if (!(scale > 0) || !isFinite(scale)) { scale = 1; }
      var margin = 28 * scale;
      if (er.top < br.top + margin) {
        box.scrollTop -= (br.top + margin - er.top) / scale;
      } else if (er.bottom > br.bottom - margin) {
        box.scrollTop += (er.bottom - (br.bottom - margin)) / scale;
      }
    } catch (e) { /* foco e so visual */ }
  }
  // ---------- PT/EN ----------
  // O codigo escreve em portugues; em ingles os textos do ecra sao traduzidos depois de escritos.
  var EN = {
    "Início": "Home", "Fila": "Queue", "Silêncio": "Quiet", "Silêncio ligado": "Quiet on", "Sempre ligado": "Always on", "Ligado": "On",
    "Desligado": "Off", "Ligada": "On", "Desligada": "Off", "Ligado.": "On.", "Desligado.": "Off.", "Notícia": "News",
    "Tempo": "Weather", "Proteção civil": "Civil protection", "Golo": "Goal", "Próximo jogo": "Next match", "Programa": "Programme", "Notícias": "News",
    "Desporto": "Sport", "Guia TV": "TV Guide", "Central": "Hub", "Painel TV": "TV Panel", "Golos": "Goals", "Penálti": "Penalty",
    "Falhado": "Missed", "Lances": "Events", "Amarelo": "Yellow", "Vermelho": "Red", "Substituição": "Substitution", "Jogo": "Match",
    "Intervalo": "Half-time", "Fim": "Full-time", "Várias seguidas": "Several in a row", "Sons": "Sounds", "Som": "Sound", "Nenhum": "None",
    "Carrilhão": "Chime", "Suave": "Soft", "Prémio": "Reward", "Sucesso": "Success", "Alerta": "Alert", "Rotação": "Rotation",
    "Abrir": "Open", "Ligar": "Power on", "Cartões": "Cards", "Substituições": "Substitutions", "Golo anulado (VAR)": "Disallowed goal (VAR)", "Penáltis": "Penalties",
    "Penálti falhado": "Missed penalty", "Escolhe a liga": "Pick a league", "Escolhe o clube": "Pick a club", "Equipas indisponíveis": "Teams unavailable", "Deixar de seguir": "Stop following", "Fica pelo menos um clube.": "At least one club stays.",
    "Idioma": "Language", "Central de avisos": "Notification hub", "Ecrã inteiro": "Full screen", "Definições": "Settings", "Definições indisponíveis": "Settings unavailable", "Em baixo": "Bottom",
    "Duração": "Duration", "Juntar avisos": "Group notices", "A enviar…": "Sending…", "Espera uns segundos e tenta outra vez.": "Wait a few seconds and try again.", "Fontes: a carregar…": "Sources: loading…", "Fontes indisponíveis": "Sources unavailable",
    "Tentar de novo": "Try again", "Nao sei o estado deste Shard, por isso nao o posso ligar/desligar.": "Unknown Shard state, so it cannot be switched.", "A desligar…": "Switching off…", "A ligar…": "Switching on…", "A gravar…": "Saving…", "Guardado.": "Saved.",
    "Desligar Shard": "Switch off Shard", "Fila vazia": "Queue empty", "Nenhum aviso a mostrar nem à espera. Quando chegar um aviso, aparece aqui.": "No notice showing or waiting. New notices appear here.", "A carregar…": "Loading…", "Falta 1 min para terminar": "1 min left", "Ativo, sem hora de fim conhecida": "Active, no known end time",
    "Os avisos aparecem normalmente.": "Notices show as usual.", "A verificar…": "Checking…", "OK para desligar já": "OK to switch off now", "OK para ligar por 30 min": "OK to switch on for 30 min", "Ainda a verificar o estado…": "Still checking…", "A aplicar…": "Applying…",
    "Nao incomodar desligado.": "Do not disturb off.", "Desligar": "Turn off", "Ativo": "Active", "Ativo – termina agora": "Active, ending now", "Ativo – falta 1 min": "Active, 1 min left", "A mostrar": "Showing",
    "Em espera": "Waiting", "Na fila": "Queued", "(sem título)": "(no title)", "Estado desconhecido": "Unknown state", "Barra": "Bar", "Canto": "Corner",
    "Painel": "Panel", "Fica pelo menos uma fonte.": "At least one source stays.", "Fila de avisos": "Notice queue", "Não incomodar": "Do not disturb", "OK para ligar ou desligar": "OK to switch on or off", "Duração do silêncio": "Quiet for",
    "Sim": "Yes", "Não": "No", "mover": "move", "confirmar": "select", "voltar": "back", "Voltar": "Back",
    "domingo": "Sunday", "segunda": "Monday", "terça": "Tuesday", "quarta": "Wednesday", "quinta": "Thursday", "sexta": "Friday",
    "sábado": "Saturday", "Competições": "Competitions", "Alertas": "Alerts", "Aspeto": "Look", "Programas": "Programmes", "Meteorologia": "Weather",
    "Juntar clube": "Add club", "Clube": "Club", "Forma": "Shape", "Volume": "Volume", "Desenho": "Layout", "Aviso": "Notice",
    "Previsão": "Forecast", "Vai começar": "About to start", "Por fazer": "Not built yet", "Do Shard": "Shard default", "Temas": "Topics", "Ainda não chegaram temas": "No topics yet",
    "Nacionais": "Domestic", "Europa": "Europe", "Outras": "Others", "Competições indisponíveis": "Competitions unavailable", "Ticker cima": "Top ticker", "Ticker baixo": "Bottom ticker",
    "Precisa da Central 0.36.0": "Needs Hub 0.36.0", "Indisponível": "Unavailable", "Fontes": "Sources", "Samsung": "Samsung", "Estado atual": "Current conditions", "Próximas horas": "Next hours",
    "Previsão alargada": "Extended forecast", "Manhã": "Morning", "Resto do dia": "Rest of the day", "Noite": "Evening", "Hora da manhã": "Morning time", "Hora da noite": "Evening time",
    "Frequência": "Frequency", "Ticker": "Ticker", "Cima": "Top", "Baixo": "Bottom", "Cartão (lado direito)": "Card (right side)", "Cartão (lado esquerdo)": "Card (left side)",
    "Direita": "Right", "Em cima": "Top", "Liga o Shard para o configurar": "Switch the Shard on to set it up", "Este Shard ainda não tem ecrã no painel: por fazer": "This Shard has no screen here yet", "Igual para os três clubes": "Same for all three clubs", "janeiro": "January",
    "fevereiro": "February", "março": "March", "abril": "April", "maio": "May", "junho": "June", "julho": "July",
    "agosto": "August", "setembro": "September", "outubro": "October", "novembro": "November", "dezembro": "December", "Manchetes, meteorologia e alertas": "Headlines, weather and alerts",
    "Golos e jogos dos teus clubes": "Goals and matches of your clubs", "Programas prestes a começar": "Programmes about to start", "Mostra e ordena os avisos": "Shows and sorts notices", "Página desatualizada: sai do painel e volta a abrir": "Page out of date: leave the panel and open it again", "Não incomodar: de": "Do not disturb: from", "Não incomodar: até": "Do not disturb: until",
    "Deixa passar": "Let through", "Só alertas": "Alerts only", "Com avisos": "Warnings too", "Nada": "None", "Volume geral": "Overall volume", "Som único": "Single sound",
    "Forma por omissão": "Default shape", "Vidro": "Glass", "Ticker: posição": "Ticker: position", "Ticker: tamanho": "Ticker: size", "Barra: posição": "Bar: position", "Barra: opacidade": "Bar: opacity",
    "Barra: movimento": "Bar: motion", "Barra: duração": "Bar: duration", "Remetentes": "Senders", "com chave": "with key", "Central indisponível": "Hub unavailable", "Ambos": "Both",
    "Completo": "Full", "Lembretes": "Reminders", "Canais": "Channels", "Quando avisa": "When it warns", "Os teus lembretes": "Your reminders", "Sem lembretes": "No reminders",
    "Canal": "Channel", "Dia": "Day", "Mais canais": "More channels", "Hoje": "Today", "Amanhã": "Tomorrow", "Sem programas": "No programmes",
    "No guia": "In the guide", "Todos": "All", "Os marcados aparecem primeiro nos Lembretes": "Marked channels come first in Reminders", "Começar a avisar": "Start warning", "30 min antes": "30 min before", "15 min antes": "15 min before",
    "10 min antes": "10 min before", "5 min antes": "5 min before", "Quando começa": "When it starts", "Avisar até": "Warn until", "5 min depois": "5 min after", "10 min depois": "10 min after",
    "15 min depois": "15 min after", "Até ao fim": "Until the end", "Guia ainda não carregado": "Guide not loaded yet", "Instala e liga a Notification Center para ver avisos, fila e silêncio.": "Install and switch on Notification Center to see notices, queue and Do not disturb.", "Antes do jogo": "Before the match", "Avisar": "Notify",
    "Não avisar": "Do not notify", "Minutos antes": "Minutes before", "Fica pelo menos uma competição.": "At least one competition stays.", "No máximo 8 competições.": "At most 8 competitions.", "o Desporto segue entre 1 e 3 clubes": "Sport follows 1 to 3 clubs", "o Desporto recusou": "Sport refused",
    "Desporto indisponivel": "Sport unavailable", "Central indisponivel": "Hub unavailable", "a Central recusou": "the Hub refused", "o Guia TV recusou": "TV Guide refused", "Guia TV indisponivel": "TV Guide unavailable", "o Shard recusou": "the Shard refused",
    "programa nao encontrado": "programme not found", "maximo de favoritos atingido": "maximum favourites reached", "pedido recusado: abre pela app Painel TV": "request refused: open the TV Panel app", "competições indisponíveis": "competitions unavailable", "equipas indisponiveis": "teams unavailable", "hub indisponivel": "hub unavailable",
    "definicao recusada": "setting refused", "clube invalido": "invalid club", "pedido invalido": "invalid request"
  };
  var RULES = [
    [/^(domingo|segunda|terça|quarta|quinta|sexta|sábado), (\d+) de (\S+)$/, function (m) { return EN[m[1]] + ", " + m[2] + " " + EN[m[3]]; }],
    [/^Fila · (\d+)$/, "Queue · $1"], [/^Clube (\d): juntar$/, "Club $1: add"], [/^Clube (\d): (.*)$/, "Club $1: $2"], [/^Fontes · (.+) de (\d+)$/, "Sources · $1 of $2"],
    [/^Temas · escondidos: (\d+)$/, "Topics · hidden: $1"],
    [/^Teste enviado: (.+)\.$/, function (m) { return "Test sent: " + tr(m[1]) + "."; }],
    [/^Não enviou: (.*)$/, "Not sent: $1"], [/^Não gravou: (.*)$/, "Not saved: $1"], [/^Erro de rede: (.*)$/, "Network error: $1"],
    [/^Erro ao ligar: (.*)$/, "Could not switch on: $1"], [/^Erro ao desligar: (.*)$/, "Could not switch off: $1"], [/^Erro: (.*)$/, "Error: $1"],
    [/^«(.*)» fica desligado\.$/, function (m) { return "«" + tr(m[1]) + "» will be switched off."; }],
    [/^Atualizado às (.+?) · (\d+) avisos?(.*)$/, function (m) { return "Updated at " + m[1] + " · " + m[2] + " notices" + m[3].replace("em espera na fila", "waiting"); }],
    [/^Até às (.*)$/, "Until $1"], [/^Faltam (\d+) min para terminar$/, "$1 min left"], [/^Ativo – faltam (\d+) min$/, "Active, $1 min left"],
    [/^Nao incomodar por (\d+) min\.$/, "Do not disturb for $1 min."], [/^expira em (\d+) s$/, "expires in $1 s"],
    [/^No máximo (\d+) fontes\..*$/, "At most $1 sources. Untick one first."],
    [/^HTTP (\d+) – (.*)$/, function (m) { return "HTTP " + m[1] + " – " + tr(m[2]); }],
    [/^Não foi possível preparar a forma: (.*)\. Silêncio desligado\.$/, function (m) { return "Could not prepare the shape: " + tr(m[1]) + ". Quiet off."; }],
    [/^Não foi possível preparar a forma: (.*)$/, function (m) { return "Could not prepare the shape: " + tr(m[1]); }],
    [/^(\d+) de (\d+) Shards ligados$/, "$1 of $2 Shards on"], [/^(\d+) aviso na fila$/, "$1 notice in queue"], [/^(\d+) avisos na fila$/, "$1 notices in queue"]
  ];
  function tr(text) {
    var key = String(text).replace(/^\s+|\s+$/g, "");
    if (!key) { return text; }
    var out = EN.hasOwnProperty(key) ? EN[key] : null;
    for (var i = 0; out === null && i < RULES.length; i++) {
      var m = RULES[i][0].exec(key);
      if (m) { out = typeof RULES[i][1] === "function" ? RULES[i][1](m) : key.replace(RULES[i][0], RULES[i][1]); }
    }
    return out === null ? text : String(text).replace(key, function () { return out; });
  }
  // A primeira vez segue o idioma da TV ou do browser; a escolha do utilizador fica guardada.
  var lang = "en";
  try { if (/^pt/i.test(String((window.navigator && window.navigator.language) || ""))) { lang = "pt"; } } catch (eNav) { /* fica EN */ }
  try { var saved = window.localStorage.getItem("painel.lang"); if (saved === "en" || saved === "pt") { lang = saved; } } catch (e0) { /* fica o da TV */ }
  function translate(node) {
    if (node.nodeType === 3) {
      // __src guarda o portugues, para se poder voltar atras.
      if (node.__out === undefined || node.nodeValue !== node.__out) { node.__src = node.nodeValue; }
      var out = lang === "en" ? tr(node.__src) : node.__src;
      node.__out = out;
      if (node.nodeValue !== out) { node.nodeValue = out; }
      return;
    }
    if (node.nodeName === "STYLE" || node.nodeName === "SCRIPT") { return; }
    for (var ch = node.firstChild; ch; ch = ch.nextSibling) { translate(ch); }
  }
  function applyLang() { try { translate(document.body); } catch (e) { /* so texto */ } }
  function toggleLang() {
    lang = lang === "en" ? "pt" : "en";
    try { window.localStorage.setItem("painel.lang", lang); } catch (e) { /* vale ate fechar */ }
    applyLang();
  }
  try {
    new window.MutationObserver(applyLang).observe(document.body, { childList: true, subtree: true, characterData: true });
  } catch (e1) { /* sem observador fica PT */ }
  applyLang();

  // Fundo: fitas de linhas finas sobre preto (desenho proprio, sem ficheiros de imagem).
  function drawWallpaper() {
    try {
      var lines = "";
      for (var i = 0; i < 34; i++) {
        lines += '<path d="M' + (2060 - i * 6) + ' ' + (40 + i * 9) + 'C' + (1500 + i * 14) + ' ' + (60 + i * 30) + ' ' + (1620 - i * 24) + ' ' + (560 + i * 4) +
          ' ' + (1180 + i * 5) + ' ' + (640 + i * 6) + 'S' + (620 - i * 10) + ' ' + (1010 - i * 14) + ' ' + (-120 + i * 12) + ' ' + (760 + i * 11) + '"/>';
      }
      var d = document.createElement("div");
      d.id = "wall";
      d.innerHTML = '<svg width="1920" height="1080" viewBox="0 0 1920 1080" fill="none"><defs><linearGradient id="wg" x1="1" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#7c3aed"/><stop offset=".5" stop-color="#2563eb"/><stop offset="1" stop-color="#14b8a6"/></linearGradient></defs>' +
        '<g stroke="url(#wg)" stroke-width="1.6" opacity=".42">' + lines + '</g></svg>';
      var app = $("app");
      app.insertBefore(d, app.firstChild);
    } catch (e) { /* so visual */ }
  }
  drawWallpaper();

  function applyFocus() {
    try {
      clearFocusMarks();
      if (state.focusIndex < 0 || state.focusIndex >= state.focusables.length) { return; }
      var f = state.focusables[state.focusIndex];
      if (!f || !f.el) { return; }
      f.el.className += " focused";
      ensureVisible(f.el);
    } catch (e) { /* foco e so visual */ }
  }
  function hasCentral() {
    return state.plugins.some(function (p) { return p.id === "notification-center" && p.enabled !== false; });
  }
  // O menu da esquerda existe em todos os ecras: entra no fim da lista de foco.
  function sideMenu(list) {
    var nav = $("home-nav");
    nav.innerHTML = "";
    var q = L.formatQueue(state.queueData);
    var dnd = state.dndState && state.dndState.active === true;
    var side = function (id, label, screen, extra) {
      var sel = state.screen === screen || (screen === "menu" && state.screen === "shard");
      addItem(nav, list, "side" + (sel ? " sel" : "") + (extra || ""), icon(id, 44) + "<span>" + label + "</span>", "nav:" + screen, -1,
        function () { if (state.screen !== screen) { showScreen(screen); } });
      list[list.length - 1].rail = true;
    };
    side("home", "Início", "menu");
    // Fila e Silencio sao da Central: sem ela nao aparecem.
    if (hasCentral()) {
      side("queue", "Fila" + (q.total ? " · " + q.total : ""), "queue");
      side("moon", "Silêncio", "dnd", dnd ? " warn" : "");
    }
    side("gear", "Definições", "config");
    return list;
  }
  function setFocusables(list, preferredKey) {
    state.focusables = list || [];
    if (!state.confirm) { try { sideMenu(state.focusables); } catch (e) { /* sem menu */ } }
    state.focusIndex = -1;
    if (preferredKey) {
      for (var i = 0; i < state.focusables.length; i++) {
        if (state.focusables[i].key === preferredKey) { state.focusIndex = i; break; }
      }
    }
    if (state.focusIndex < 0 && preferredKey && state.screen === "shard" && !state.confirm) {
      for (var k = 0; k < state.focusables.length; k++) { if (state.focusables[k].key === "subject:" + state.subject) { state.focusIndex = k; break; } }
    }
    if (state.focusIndex < 0) {
      state.focusIndex = state.focusables.length ? 0 : -1;
    }
    applyFocus();
  }
  function focusedKey() {
    var f = state.focusables[state.focusIndex];
    return f ? f.key : null;
  }
  function moveFocusBy(delta) {
    if (!state.focusables.length) { return; }
    state.focusIndex = L.moveFocus(state.focusIndex < 0 ? 0 : state.focusIndex, state.focusables.length, delta);
    applyFocus();
  }
  function centerX(el) {
    try { var r = el.getBoundingClientRect(); return r.left + r.width / 2; } catch (e) { return 0; }
  }
  function isFirstOfRow(list, cur) {
    for (var i = 0; i < list.length; i++) { if (list[i].row === cur.row) { return list[i] === cur; } }
    return false;
  }
  function isOn(el) { return (" " + el.className + " ").indexOf(" on ") >= 0; }
  // Entrar numa linha: a opcao escolhida; se houver varias (ou nenhuma), a ultima visitada.
  function entryOfRow(list, row, fallback) {
    var on = [], last = -1, first = -1, i;
    for (i = 0; i < list.length; i++) {
      if (list[i].rail || list[i].row !== row) { continue; }
      if (first < 0) { first = i; }
      if (isOn(list[i].el)) { on.push(i); }
      if (list[i].key === state.memory[row]) { last = i; }
    }
    if (on.length === 1) { return on[0]; }
    return last >= 0 ? last : on.length ? on[0] : first >= 0 ? first : fallback;
  }
  function moveFocusAction(action) {
    // Ecras em filas: esquerda/direita anda na fila, cima/baixo vai para o mais proximo da fila ao lado.
    var list = state.focusables;
    if (!list.length) { return; }
    var cur = list[state.focusIndex];
    if (!cur || typeof cur.row !== "number") { moveFocusBy((action === "down" || action === "right") ? 1 : -1); return; }
    var i, target = -1;
    if (cur.rail) {
      // Menu lateral: cima/baixo no menu, direita volta ao conteudo de onde se veio.
      if (action === "right") {
        for (i = 0; i < list.length; i++) {
          if (!list[i].rail && (target < 0 || list[i].key === state.lastContent)) { target = i; }
        }
      } else if (action !== "left") {
        var next = state.focusIndex + (action === "down" ? 1 : -1);
        if (list[next] && list[next].rail) { target = next; }
      }
    } else if (action === "left" && !state.confirm && isFirstOfRow(list, cur)) {
      state.lastContent = cur.key;
      for (i = 0; i < list.length; i++) { if (list[i].rail && (target < 0 || list[i].el.className.indexOf(" sel") >= 0)) { target = i; } }
    } else if (action === "left" || action === "right") {
      var same = [];
      for (i = 0; i < list.length; i++) { if (list[i].row === cur.row) { same.push(i); } }
      var at = same.indexOf(state.focusIndex) + (action === "right" ? 1 : -1);
      if (at >= 0 && at < same.length) { target = same[at]; }
    } else {
      var dir = action === "down" ? 1 : -1, best = null, x = centerX(cur.el), dist = 0;
      for (i = 0; i < list.length; i++) {
        var d = (list[i].row - cur.row) * dir;
        if (list[i].rail || d <= 0) { continue; }
        var dx = Math.abs(centerX(list[i].el) - x);
        if (best === null || d < best || (d === best && dx < dist)) { best = d; dist = dx; target = i; }
      }
      if (target >= 0 && !state.confirm && (state.screen === "shard" || state.screen === "config")) {
        state.memory[cur.row] = cur.key;
        target = entryOfRow(list, list[target].row, target);
      }
    }
    if (target >= 0) { state.focusIndex = target; applyFocus(); }
  }
  function activateFocused() {
    var f = state.focusables[state.focusIndex];
    if (f && f.action) { try { f.action(); } catch (e) { /* a acao trata do seu erro */ } }
  }
  function bindClick(el, idx, action) {
    try {
      el.addEventListener("click", function () {
        try { state.focusIndex = idx; applyFocus(); action(); } catch (e) { /* ignora */ }
      });
    } catch (e) { /* sem rato */ }
  }

  // ---------- Rede (JSONP pelo Shard, sem excecoes) ----------
  // call(method, path, bodyObj, cb): cria uma tag <script> para api/px do Shard,
  // com uma funcao global de volta por pedido (nome unico), e limpa tudo ao fim.
  // O Shard responde cb({"status":N,"body":...}); aqui mantem-se a assinatura
  // antiga cb(err, status, data). Tempo limite de 8 s com erro legivel.
  var pxSeq = 0;
  function call(method, path, bodyObj, cb) {
    var done = false;
    var timer = null;
    var script = null;
    var cbName = "__painelCb" + (++pxSeq);
    function cleanup() {
      try { delete window[cbName]; } catch (e) { try { window[cbName] = undefined; } catch (e2) { /* ignora */ } }
      try {
        if (script && script.parentNode) { script.parentNode.removeChild(script); }
      } catch (e3) { /* tag ja saiu */ }
    }
    function finish(err, status, data) {
      if (done) { return; }
      done = true;
      if (timer) { try { clearTimeout(timer); } catch (e) { /* ignora */ } timer = null; }
      cleanup();
      try { cb(err, status, data); } catch (e) { /* o chamador nao pode rebentar o callback */ }
    }
    window[cbName] = function (env) {
      try {
        if (!env || typeof env !== "object") { finish("resposta invalida", 0, null); return; }
        var status = (typeof env.status === "number" && isFinite(env.status)) ? env.status : 0;
        var data = ("body" in env) ? env.body : null;
        if (status >= 200 && status < 300) {
          finish(null, status, data);
        } else {
          var msg = "HTTP " + status;
          if (data && typeof data === "object" && data.error && /nonce/.test(String(data.error))) { msg = "Página desatualizada: sai do painel e volta a abrir"; }
          else if (data && typeof data === "object" && data.error) { msg += " – " + data.error; }
          else if (typeof data === "string" && data) { msg += " – " + data; }
          finish(msg, status, data);
        }
      } catch (e) { finish("resposta invalida", 0, null); }
    };
    try {
      var src;
      if (L.buildPxUrl) {
        src = L.buildPxUrl(method, path, bodyObj, NONCE, cbName);
      } else {
        src = PX_BASE + "?p=" + encodeURIComponent(path) + "&m=" + encodeURIComponent(method);
        if (bodyObj !== null && typeof bodyObj !== "undefined") { src += "&b=" + encodeURIComponent(JSON.stringify(bodyObj)); }
        if (NONCE) { src += "&n=" + encodeURIComponent(NONCE); }
        src += "&cb=" + encodeURIComponent(cbName);
      }
      timer = setTimeout(function () { finish("tempo esgotado", 0, null); }, 8000);
      if (window.__PAINEL_XHR__) {
        // Na app da TV a tag <script> e recusada: o mesmo URL vai por XHR e a resposta cb({..}) e lida como texto.
        var xr = new XMLHttpRequest();
        xr.onreadystatechange = function () {
          if (xr.readyState !== 4) { return; }
          var m = /^[A-Za-z0-9_]+\(([\s\S]*)\);?\s*$/.exec(String(xr.responseText || ""));
          if (xr.status !== 200 || !m) { finish("erro de rede (HTTP " + xr.status + ")", 0, null); return; }
          try { var env = JSON.parse(m[1]); if (typeof window[cbName] === "function") { window[cbName](env); } } catch (e5) { finish("resposta invalida", 0, null); }
        };
        xr.open("GET", src, true);
        xr.setRequestHeader("X-Painel", "1");   // o Shard exige-o para alterar
        xr.send();
        return;
      }
      script = document.createElement("script");
      script.onerror = function () { finish("erro de rede", 0, null); };
      script.src = src;
      var head = document.getElementsByTagName("head")[0] || document.documentElement;
      head.appendChild(script);
    } catch (e) {
      finish("pedido bloqueado", 0, null);
    }
  }

  // ---------- Confirmacao (OK confirma) ----------
  function openConfirm(title, text, onYes) {
    try {
      state.savedKey = focusedKey();
      state.confirm = { onYes: onYes };
      $("confirm-title").textContent = title;
      $("confirm-text").textContent = text;
      $("confirm").hidden = false;
      // Por omissao o foco fica no "Nao": um OK acidental nao liga/desliga nada.
      setFocusables([
        { el: $("confirm-yes"), key: "confirm-yes", action: function () { var cb = state.confirm && state.confirm.onYes; closeConfirm(); if (cb) { cb(); } } },
        { el: $("confirm-no"), key: "confirm-no", action: function () { closeConfirm(); } }
      ], "confirm-no");
    } catch (e) { state.confirm = null; }
  }
  function closeConfirm() {
    try { $("confirm").hidden = true; } catch (e) { /* ignora */ }
    state.confirm = null;
    // Repoe o foco do ecra por tras da confirmacao.
    restoreScreenFocus();
    state.savedKey = null;
  }

  // Desenhos dos Shards: so SVG, sem imagens de logotipos.
  var ICONS = {
    "news-alerts": '<rect x="8" y="12" width="48" height="40" rx="5"/><path d="M16 22h18v12H16zM40 22h8M40 30h8M16 42h32"/>',
    "match-alerts": '<circle cx="32" cy="32" r="24"/><path d="M32 22l10 7-4 12H26l-4-12zM32 22V9M42 29l12-5M38 41l8 11M26 41l-8 11M22 29l-12-5"/>',
    "epg-alerts": '<rect x="8" y="14" width="48" height="38" rx="5"/><path d="M8 26h48M24 26v26M20 6v12M44 6v12M32 36h16M32 44h10"/>',
    "notification-center": '<circle cx="32" cy="32" r="7"/><path d="M19 45a18 18 0 0 1 0-26M45 19a18 18 0 0 1 0 26M11 53a30 30 0 0 1 0-42M53 11a30 30 0 0 1 0 42"/>',
    home: '<path d="M10 30L32 12l22 18v24H40V38H24v16H10z"/>',
    queue: '<path d="M22 18h32M22 32h32M22 46h32M10 18h.1M10 32h.1M10 46h.1"/>',
    moon: '<path d="M52 39A22 22 0 1 1 25 12a18 18 0 0 0 27 27z"/>',
    test: '<path d="M18 10l34 22-34 22z"/>',
    gear: '<circle cx="32" cy="32" r="9"/><path d="M32 6v9M32 49v9M6 32h9M49 32h9M14 14l6 6M44 44l6 6M14 50l6-6M44 20l6-6"/>',
    lang: '<circle cx="32" cy="32" r="24"/><path d="M8 32h48M32 8c14 14 14 34 0 48M32 8c-14 14-14 34 0 48"/>',
    other: '<rect x="10" y="10" width="18" height="18" rx="4"/><rect x="36" y="10" width="18" height="18" rx="4"/><rect x="10" y="36" width="18" height="18" rx="4"/><rect x="36" y="36" width="18" height="18" rx="4"/>'
  };
  function icon(id, size) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[id] || ICONS.other) + "</svg>";
  }
  var DAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
  var MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  function tickClock() {
    // No inicio o relogio e grande, com data e tempo (a primeira frase da linha do News).
    try {
      var d = new Date(), home = state.screen === "menu";
      var html = pad(d.getHours()) + ":" + pad(d.getMinutes());
      if (home) {
        html += "<small>" + DAYS[d.getDay()] + ", " + d.getDate() + " de " + MONTHS[d.getMonth()] + "</small>" +
          (state.weather ? "<small>" + esc(state.weather.replace(/\s*[(:].*$/, "")) + "</small>" : "");
      }
      $("clock").className = home ? "big" : "";
      $("clock").innerHTML = html;
      // Num Shard o canto e dos botoes Ligado/Testar.
      $("clock").style.display = state.screen === "shard" ? "none" : "";
    } catch (e) { /* so visual */ }
  }

  // ---------- Inicio: fila de Shards e testes ----------
  function isLocked(id) { return id === "painel" || id === "notification-center"; }
  // Testes que o painel sabe pedir a cada Shard.
  var TESTS = {
    "news-alerts": [["Notícias", [["Notícia", "test", { kind: "news" }], ["Proteção civil", "test", { kind: "civ" }], ["Várias seguidas", "test", { kind: "sequence" }]]],
      ["Tempo", [["Direita", "test", { kind: "weather", layout: "vertical" }], ["Em cima", "test", { kind: "weather", top: true }], ["Em baixo", "test", { kind: "weather", layout: "horizontal" }]]]],
    "match-alerts": [["Golos", [["Golo", "test", { kind: "goal" }], ["Penálti", "test", { kind: "penalty" }], ["Falhado", "test", { kind: "penMiss" }]]],
      ["Lances", [["Amarelo", "test", { kind: "cardY" }], ["Vermelho", "test", { kind: "cardR" }], ["Substituição", "test", { kind: "sub" }], ["VAR", "test", { kind: "var" }]]],
      ["Jogo", [["Próximo jogo", "test", { kind: "next" }], ["Início", "test", { kind: "start" }], ["Intervalo", "test", { kind: "half" }], ["Fim", "test", { kind: "end" }]]]],
    "epg-alerts": [["Guia TV", [["Programa", "test", { kind: "reminder" }]]]],
    "notification-center": [["Sons", [["Carrilhão", "play", { sound: "chime" }], ["Suave", "play", { sound: "soft" }], ["Prémio", "play", { sound: "reward" }], ["Sucesso", "play", { sound: "success" }]]], ["", [["Alerta", "play", { sound: "alert" }], ["Rotação", "play", { sound: "rotation" }], ["Abrir", "play", { sound: "open" }], ["Ligar", "play", { sound: "poweron" }]]]]
  };
  // ---------- Definicoes de cada Shard: uma linha de escolhas por definicao ----------
  var SOUND_CHOICES = L.SOUND_CHOICES;
  var SETTINGS = {
    "news-alerts": { read: "state", rows: [["Frequência", "news.interval", [["10 min", 10], ["15 min", 15], ["30 min", 30], ["1 h", 60], ["3 h", 180]]]] },
    "match-alerts": { read: "config", rows: [] },
    "epg-alerts": { read: "state", rows: [["Juntar avisos", "alert.group", [["Sim", true], ["Não", false]]]] }
  };
  function loadOptions(id) {
    var cfg = SETTINGS[id];
    if (!cfg) { return; }
    call("GET", "/plugins/" + id + "/api/" + cfg.read, null, function (err, status, data) {
      state.options[id] = (!err && data && data.options) || false;
      if (id === "match-alerts") { state.clubs = (!err && data && data.clubs) || null; }
      renderShard(null, "");
    });
    if (id === "match-alerts") { loadPainel(); }
  }
  // Descricao do Desporto (1.0.20 ou mais); um Shard antigo nao a tem e fica o ecra de sempre.
  function loadPainel() {
    call("GET", "/plugins/match-alerts/api/painel", null, function (err, status, data) {
      if (err || !data || !data.tipos) { return; }
      state.painel = data;
      renderShard(null, "");
    });
  }
  function savePre(field, value) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    var next = {};
    next[field] = value;
    call("POST", "/plugins/match-alerts/api/config", { football: { nextGame: next } }, function (err) {
      state.busy = false;
      if (state.screen !== "shard") { return; }
      if (err) { setMsg($("shard-msg"), "Não gravou: " + err, "err"); return; }
      if (state.painel && state.painel.pre) { state.painel.pre[field] = value; }
      renderShard("Guardado.", "ok");
    });
  }
  function preRow(box, focusables, label, field, choices, row) {
    var line = optLine(box, label);
    row++;
    choices.forEach(function (c) {
      addItem(line, focusables, "chip" + (state.painel.pre[field] === c[1] ? " on" : ""), c[0], "pre:" + field + ":" + c[1], row, function () { savePre(field, c[1]); });
    });
    return row;
  }
  function saveOption(id, path, value) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    var at = path.split("."), body = {};
    body[at[0]] = {};
    body[at[0]][at[1]] = value;
    call("POST", "/plugins/" + id + "/api/config", body, function (err) {
      state.busy = false;
      if (err) { if (state.screen === "shard") { setMsg($("shard-msg"), "Não gravou: " + err, "err"); } return; }
      if (state.options[id]) { state.options[id][path] = value; }
      renderShard("Guardado.", "ok");
      // Escolher um som toca-o, para se ouvir o que ficou escolhido.
      if (at[1] === "sound" && value) { call("POST", "/plugins/notification-center/api/play", { sound: value }, function () {}); }
    });
  }
  function soundName(value) {
    for (var i = 0; i < SOUND_CHOICES.length; i++) { if (SOUND_CHOICES[i][1] === value) { return SOUND_CHOICES[i][0]; } }
    return SOUND_CHOICES[0][0];
  }
  // ---------- Regras da Central: forma, duracao, volume e som de cada tipo de aviso ----------
  function loadRules() {
    call("GET", "/plugins/painel/api/rules", null, function (err, status, data) {
      state.rules = !err && data && data.supported === true ? data.rules : !err && data && data.supported === false ? "old" : false;
      renderShard(null, "");
    });
  }
  function saveRule(source, category, field, value) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    call("POST", "/plugins/painel/api/rules", { source: source, category: category, field: field, value: value }, function (err) {
      state.busy = false;
      if (state.screen !== "shard") { return; }
      if (err) { setMsg($("shard-msg"), "Não gravou: " + err, "err"); return; }
      state.rules[source][category][field] = value;
      if (field === "sound" && value && value !== "none") { call("POST", "/plugins/notification-center/api/play", { sound: value }, function () {}); }
      renderShard("Guardado.", "ok");
      if (field !== "look" || value === "off") { return; }
      // O cartao da Protecao civil precisa que o News nao o force a ticker.
      if (category === "civil" && value === "") { call("POST", "/plugins/news-alerts/api/config", { civ: { mode: "" } }, function () { testCurrent(); }); return; }
      if (category !== "weather") { testCurrent(); }
    });
  }
  // Escolher uma forma ou um tipo envia logo o teste do aviso escolhido.
  function testCurrent() {
    if (state.screen !== "shard") { return; }
    var list = subjectsOf(state.shardId), s = list[state.subject];
    var t = s && typesOf(state.shardId, s)[state.kind];
    if (t && t[1]) { sendTest(state.shardId, t, "shard-msg"); }
  }
  // O tempo so tem estas formas; o que mostra cada uma e do Shard News.
  var WX_FORMS = [["Samsung", "samsung"], ["Estado atual", "ticker"], ["Próximas horas", "lateral"], ["Previsão alargada", "rodape"]];
  var WX_ROWS = [
    ["Manhã", "weather.morning", WX_FORMS], ["Resto do dia", "weather.day", WX_FORMS], ["Noite", "weather.evening", WX_FORMS],
    ["Hora da manhã", "weather.bannerMorning", [["07:00", "07:00"], ["08:00", "08:00"], ["09:00", "09:00"]]],
    ["Hora da noite", "weather.bannerEvening", [["19:00", "19:00"], ["20:00", "20:00"], ["21:00", "21:00"], ["22:00", "22:00"]]],
    ["Frequência", "weather.interval", [["1 h", 60], ["1 h 30", 90], ["3 h", 200], ["6 h", 360]]]
  ];
  function weatherRows(box, focusables, row) {
    var opts = state.options["news-alerts"], rules = state.rules;
    if (!opts) { todoLine(box, "Forma", opts === false ? "Indisponível" : "A carregar…"); return row; }
    WX_ROWS.forEach(function (def) {
      if (opts[def[1]] === undefined) { return; }
      var line = optLine(box, def[0]);
      row++;
      def[2].forEach(function (c) {
        addItem(line, focusables, "chip" + (opts[def[1]] === c[1] ? " on" : ""), esc(c[0]), "wx:" + def[1] + ":" + c[1], row, function () { saveWeather(def[1], c[1]); });
      });
    });
    if (rules && rules !== "old") {
      var pos = rules["tv-info"].weather.position || "bottom", line = optLine(box, "Ticker");
      row++;
      [["Cima", "top"], ["Baixo", "bottom"]].forEach(function (c) {
        addItem(line, focusables, "chip" + (pos === c[1] ? " on" : ""), esc(c[0]), "wxpos:" + c[1], row, function () { saveTickerPos(c[1]); });
      });
    }
    return row;
  }
  function weatherTest(form) { sendTest("news-alerts", ["Tempo", "test", { kind: "weather", layout: form }], "shard-msg"); }
  function postSteps(steps, after) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    var next = function () {
      var s = steps.shift();
      if (!s) { state.busy = false; renderShard("Guardado.", "ok"); if (after && state.screen === "shard") { after(); } return; }
      call("POST", s[0], s[1], function (err) {
        if (err) { state.busy = false; if (state.screen === "shard") { setMsg($("shard-msg"), "Não gravou: " + err, "err"); } return; }
        s[2]();
        next();
      });
    };
    next();
  }
  function saveWeather(path, value) {
    var body = {}, field = path.split(".")[1];
    body[field] = value;
    var steps = [["/plugins/news-alerts/api/config", { weather: body }, function () { state.options["news-alerts"][path] = value; }]];
    var rules = state.rules, form = path === "weather.morning" || path === "weather.day" || path === "weather.evening";
    // Uma forma fixa gravada na Central taparia o desenho escolhido.
    if (form && rules && rules !== "old" && rules["tv-info"].weather.look) {
      steps.unshift(["/plugins/painel/api/rules", { source: "tv-info", category: "weather", field: "look", value: "" }, function () { rules["tv-info"].weather.look = ""; }]);
    }
    postSteps(steps, form ? function () { weatherTest(value); } : null);
  }
  function saveTickerPos(position) {
    postSteps([["/plugins/painel/api/rules", { source: "tv-info", category: "weather", field: "position", value: position }, function () { state.rules["tv-info"].weather.position = position; }]],
      function () { weatherTest("ticker"); });
  }
  // Na Protecao civil e nas Noticias so se mostra o que funciona.
  function lookChoices(source, category, choices) {
    if (source !== "tv-info") { return choices; }
    var keep = [[category === "civil" ? "Cartão (lado direito)" : "Do Shard", ""]];
    return keep.concat(choices.filter(function (c) { return c[1] === "banner" || c[1].indexOf("ticker") === 0 || c[1] === "off"; }));
  }
  // Desporto: a forma de cada aviso. Cartao e Em baixo sao desenhos do Shard; o resto e regra da Central.
  function sportForm(box, focusables, kind, row) {
    var notice = L.NOTICES["match-alerts"], category = notice.categories[kind] || (kind === "against" ? "goal" : null);
    var rules = state.rules, opts = state.options["match-alerts"];
    if (!category) { return row; }
    if (!rules || rules === "old" || !opts) { todoLine(box, "Forma", rules === "old" ? "Precisa da Central 0.36.0" : rules === false || opts === false ? "Indisponível" : "A carregar…"); return row; }
    var rule = rules[notice.source][category], drawable = kind !== "next";
    var layout = opts["football.layouts." + kind] || opts["football.goalLayout"];
    var current = rule.look || (drawable ? { corner: "card", bottom: "bottom" }[layout] : "") || "banner";
    var choices = [["Samsung", "banner"], ["Ticker cima", "ticker:top"], ["Ticker baixo", "ticker:bottom"], ["Desligado", "off"]];
    if (drawable) { choices = [["Cartão (lado esquerdo)", "card"], ["Em baixo", "bottom"]].concat(choices); }
    var line = optLine(box, "Forma");
    row++;
    choices.forEach(function (c) {
      addItem(line, focusables, "chip" + (current === c[1] ? " on" : ""), esc(c[0]), "sport:" + c[1], row, function () { saveSportForm(notice.source, category, kind, c[1]); });
    });
    return row;
  }
  function saveSportForm(source, category, kind, value) {
    var drawing = value === "card" ? "corner" : (value === "bottom" ? "bottom" : "");
    var look = drawing ? "" : value;
    var steps = [["/plugins/painel/api/rules", { source: source, category: category, field: "look", value: look }, function () { state.rules[source][category].look = look; }]];
    if (drawing) {
      var layouts = {};
      layouts[kind] = drawing;
      steps.push(["/plugins/match-alerts/api/config", { football: { layouts: layouts } }, function () { state.options["match-alerts"]["football.layouts." + kind] = drawing; }]);
    }
    postSteps(steps, value === "off" ? null : testCurrent);
  }
  function ruleRows(box, focusables, source, category, row) {
    var rules = state.rules;
    if (!rules || rules === "old") {
      todoLine(box, "Forma", rules === "old" ? "Precisa da Central 0.36.0" : rules === false ? "Indisponível" : "A carregar…");
      return row;
    }
    var rule = rules[source][category];
    L.RULE_ROWS.forEach(function (def) {
      var field = def[1], choices = def[2], line = optLine(box, def[0]);
      // No tempo a forma vem da linha "Posicao".
      if (field === "look" && source === "tv-info" && category === "weather") { line.parentNode.removeChild(line); return; }
      if (field === "look" && source === "tv-alerts") { line.parentNode.removeChild(line); return; }   // linha propria: sportForm
      if (field === "look") { choices = lookChoices(source, category, choices); }
      var add = function (into, choice, r) {
        addItem(into, focusables, "chip" + (rule[field] === choice[1] ? " on" : ""), esc(choice[0]), "rule:" + field + ":" + choice[1], r, function () {
          state.soundOpen = null;
          saveRule(source, category, field, choice[1]);
        });
      };
      row++;
      if (field !== "sound") { choices.forEach(function (c) { add(line, c, row); }); return; }
      // O som e uma linha com o escolhido, que abre a lista por baixo.
      var open = state.soundOpen === "rule";
      var name = choices.filter(function (c) { return c[1] === rule.sound; })[0] || choices[0];
      addItem(line, focusables, "chip", esc(name[0]) + (open ? " &#9652;" : " &#9662;"), "rule:sound:open", row, function () {
        state.soundOpen = open ? null : "rule";
        renderShard(null, "", open ? "rule:sound:open" : "rule:sound:" + rule.sound);
      });
      if (!open) { return; }
      var list = document.createElement("div");
      list.className = "sound-list";   // por cima do ecra, a direita: a pagina nao anda
      box.parentNode.appendChild(list);
      choices.forEach(function (c) { row++; add(list, c, row); });
    });
    return row;
  }
  function optLine(box, label) {
    var line = document.createElement("div");
    line.className = "opt-row";
    line.innerHTML = "<b>" + esc(label) + "</b>";
    box.appendChild(line);
    return line;
  }
  function todoLine(box, label, text) {
    var s = document.createElement("small");
    s.textContent = text || "Por fazer";
    optLine(box, label).appendChild(s);
  }
  // Linha "label" com a definicao path do Shard id; sem path (ou sem valor) fica marcada por fazer.
  function settingRow(box, focusables, id, label, path, row) {
    var cfg = SETTINGS[id], values = state.options[id], def = null;
    if (cfg && path) { def = cfg.rows.filter(function (r) { return r[1] === path; })[0] || null; }
    if (!def) { todoLine(box, label); return row; }
    if (values && values[path] === undefined) { return row; }
    if (!values) { todoLine(box, label, values === false ? "Indisponível" : "A carregar…"); return row; }
    var line = optLine(box, label);
    row++;
    def[2].forEach(function (choice) {
      addItem(line, focusables, "chip" + (values[path] === choice[1] ? " on" : ""), esc(choice[0]), "opt:" + path + ":" + choice[1], row, function () { saveOption(id, path, choice[1]); });
    });
    return row;
  }

  // ---------- Ecra: Definicoes do painel ----------
  // Abaixo do Idioma fica o bloco da Central: as linhas (e a opcao marcada) vem da
  // logica pura; cada OK nessa linha grava logo um campo. A lista tem o scroll
  // das outras: guarda-se o scrollTop e o foco (focusedKey) ao redesenhar.
  function renderConfig(msg, kind, preferredKey) {
    try {
      if (state.screen !== "config" || state.confirm) { return; }
      var prevKey = preferredKey || focusedKey();
      var box = $("config-list"), focusables = [], row = 0;
      var scroll = box.scrollTop;
      box.innerHTML = "";
      if (msg != null) { setMsg($("config-msg"), msg, kind); }
      var line = document.createElement("div");
      line.className = "opt-row";
      line.innerHTML = "<b>Idioma</b>";
      box.appendChild(line);
      [["Português", "pt"], ["English", "en"]].forEach(function (o) {
        addItem(line, focusables, "chip" + (lang === o[1] ? " on" : ""), o[0], "lang:" + o[1], 0, function () { if (lang !== o[1]) { toggleLang(); renderConfig(); } });
      });
      row++;
      var head = optLine(box, "Central de avisos");
      var central = hasCentral() || !state.plugins.length ? state.central : false;
      if (!central) {
        var note = document.createElement("small");
        note.textContent = central === false ? "Central indisponível" : "A carregar…";
        head.appendChild(note);
      } else {
        var rows = L.centralConfigRows ? L.centralConfigRows(central.settings, central.sounds) : [];
        var ri, oi, fline;
        for (ri = 0; ri < rows.length; ri++) {
          row++;
          if (rows[ri].unavailable) { todoLine(box, rows[ri].label, "Indisponível"); continue; }
          fline = optLine(box, rows[ri].label);
          for (oi = 0; oi < rows[ri].options.length; oi++) {
            (function (field, value, r) {
              addItem(fline, focusables, "chip" + (rows[ri].value === value ? " on" : ""), esc(rows[ri].options[oi].label), "central:" + field + ":" + value, r, function () { saveCentralField(field, value); });
            })(rows[ri].field, rows[ri].options[oi].value, row);
          }
        }
        row++;
        var remHead = optLine(box, "Remetentes");
        var senders = central.senders || [], si;
        if (!senders.length) {
          var remNote = document.createElement("small");
          remNote.textContent = "Indisponível";
          remHead.appendChild(remNote);
        }
        for (si = 0; si < senders.length; si++) {
          row++;
          (function (sender, r) {
            var sline = optLine(box, sender.id);
            addItem(sline, focusables, "chip" + (sender.enabled ? " on" : ""), "Ligado", "sender:" + sender.id + ":true", r, function () { saveCentralSender(sender.id, true); });
            addItem(sline, focusables, "chip" + (!sender.enabled ? " on" : ""), "Desligado", "sender:" + sender.id + ":false", r, function () { saveCentralSender(sender.id, false); });
            if (sender.hasKey) {
              var keyNote = document.createElement("small");
              keyNote.textContent = "com chave";
              sline.appendChild(keyNote);
            }
          })(senders[si], row);
        }
      }
      var d = document.createElement("div");
      d.className = "opt-row";
      d.innerHTML = "<b>Painel TV</b><small>Sempre ligado</small>";
      box.appendChild(d);
      box.scrollTop = scroll;
      setFocusables(focusables, prevKey || "lang:" + lang);
    } catch (e) { /* fica como estava */ }
  }
  function loadCentral() {
    state.central = null;
    renderConfig();
    call("GET", "/plugins/painel/api/central", null, function (err, status, data) {
      state.central = !err && data && data.settings ? data : false;
      if (state.screen === "config") { renderConfig(); }
    });
  }
  function saveCentralField(field, value) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("config-msg"), "A gravar…", "");
    call("POST", "/plugins/painel/api/central", { field: field, value: value }, function (err, status, data) {
      state.busy = false;
      if (state.screen !== "config") { return; }
      if (err) { setMsg($("config-msg"), "Não gravou: " + err, "err"); return; }
      if (state.central && state.central.settings) {
        var k;
        if (data && data.settings && typeof data.settings === "object") {
          for (k in data.settings) { if (Object.prototype.hasOwnProperty.call(data.settings, k)) { state.central.settings[k] = data.settings[k]; } }
        }
        state.central.settings[field] = value;
      }
      renderConfig("Guardado.", "ok");
    });
  }
  function saveCentralSender(id, enabled) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("config-msg"), "A gravar…", "");
    call("POST", "/plugins/painel/api/central", { sender: id, enabled: enabled }, function (err) {
      state.busy = false;
      if (state.screen !== "config") { return; }
      if (err) { setMsg($("config-msg"), "Não gravou: " + err, "err"); return; }
      if (state.central && state.central.senders) {
        for (var i = 0; i < state.central.senders.length; i++) {
          if (state.central.senders[i].id === id) { state.central.senders[i].enabled = enabled; }
        }
      }
      renderConfig("Guardado.", "ok");
    });
  }
  // ---------- Clubes seguidos pelo Desporto ----------
  var LEAGUES = [["Liga Portugal", "por.1"], ["Liga Portugal 2", "por.2"], ["La Liga", "esp.1"], ["Premier League", "eng.1"], ["Serie A", "ita.1"], ["Bundesliga", "ger.1"], ["Ligue 1", "fra.1"]];
  function changeClub(body) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    call("POST", "/plugins/painel/api/clubs", body, function (err) {
      state.busy = false;
      if (state.screen !== "shard") { return; }
      if (err) { setMsg($("shard-msg"), "Não gravou: " + err, "err"); return; }
      state.pick = null;
      state.section = 0;
      state.focusHint = "subject:" + state.subject;
      setMsg($("shard-msg"), "Guardado.", "ok");
      loadOptions("match-alerts");
    });
  }
  var ALERT_ROWS = [["Golos", [["Golo", "goal"]]], ["Penáltis", [["Penálti", "penalty"], ["Penálti falhado", "penMiss"]]], ["Cartões", [["Cartões", "card"]]],
    ["Lances", [["Substituições", "sub"], ["Golo anulado (VAR)", "varNo"]]], ["Jogo", [["Início", "start"], ["Intervalo", "half"], ["Fim", "end"]]]];
  function renderAlerts(box, focusables, club, row) {
    ALERT_ROWS.forEach(function (r) {
      var line = optLine(box, r[0]);
      row++;
      r[1].forEach(function (a) {
        var on = club.alerts && club.alerts[a[1]] === true;
        addItem(line, focusables, "chip" + (on ? " on" : ""), a[0], "alert:" + a[1], row, function () { setClubAlert(club, a[1], !on); });
      });
    });
    addItem(optLine(box, "Clube"), focusables, "chip", "Deixar de seguir", "club:remove", row + 1, function () {
      if (state.clubs.length > 1) { openConfirm("Deixar de seguir", "«" + club.name + "»", function () { changeClub({ remove: club.id }); }); }
      else { setMsg($("shard-msg"), "Fica pelo menos um clube.", "err"); }
    });
  }
  // Competicoes do pais do clube e europeias (mais as que ja estejam escolhidas de outro pais).
  function renderComps(box, focusables, title, club, row) {
    var all = state.comps;
    if (!all) { title.textContent = all === false ? "Competições indisponíveis" : "A carregar…"; return; }
    var has = function (c) { return club.comps.indexOf(c.id) >= 0; };
    var league = all.filter(function (c) { return c.id === club.league; })[0];
    var country = league ? league.country : "";
    [["Nacionais", function (c) { return c.country === country; }],
      ["Europa", function (c) { return c.country === "eu"; }],
      ["Outras", function (c) { return c.country !== country && c.country !== "eu" && has(c); }]].forEach(function (group) {
      var list = all.filter(group[1]);
      if (!list.length) { return; }
      var line = optLine(box, group[0]);
      row++;
      list.forEach(function (c) {
        addItem(line, focusables, "chip" + (has(c) ? " on" : ""), esc(c.name), "comp:" + c.id, row, function () { setClubComp(club, c.id, !has(c)); });
      });
    });
  }
  function setClubComp(club, comp, on) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    call("POST", "/plugins/painel/api/clubs", { id: club.id, comp: comp, on: on }, function (err, status, data) {
      state.busy = false;
      if (state.screen !== "shard") { return; }
      if (err) { setMsg($("shard-msg"), "Não gravou: " + ((data && data.error) || err), "err"); return; }
      club.comps = club.comps.filter(function (x) { return x !== comp; });
      if (on) { club.comps.push(comp); }
      renderShard("Guardado.", "ok");
    });
  }
  function loadComps() {
    call("GET", "/plugins/painel/api/comps", null, function (err, status, data) {
      state.comps = (!err && data && data.comps) || false;
      renderShard(null, "");
    });
  }
  function setClubAlert(club, alert, on) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    call("POST", "/plugins/painel/api/clubs", { id: club.id, alert: alert, on: on }, function (err) {
      state.busy = false;
      if (state.screen !== "shard") { return; }
      if (err) { setMsg($("shard-msg"), "Não gravou: " + err, "err"); return; }
      club.alerts[alert] = on;
      renderShard("Guardado.", "ok");
    });
  }
  // Chips que quebram em varias linhas: cada linha do ecra e uma linha do comando.
  function flowChips(box, focusables, items, row) {
    var top = null;
    items.forEach(function (it) {
      var d = addItem(box, focusables, it[0], it[1], it[2], row, it[3]);
      if (d.offsetTop !== top) { top = d.offsetTop; row++; }
      focusables[focusables.length - 1].row = row;
    });
    return row;
  }
  function renderPick(box, focusables, row) {
    var pick = state.pick;
    if (!pick.league) {
      flowChips(box, focusables, LEAGUES.map(function (l) {
        return ["chip", l[0], "league:" + l[1], function () {
          pick.league = l[1];
          renderShard("", "");
          call("GET", "/plugins/painel/api/teams/" + l[1], null, function (err, status, data) {
            pick.teams = (!err && data && data.teams) || false;
            if (state.pick !== pick) { return; }
            renderShard(null, "", pick.teams && pick.teams.length ? "team:" + pick.teams[0].id : null);
          });
        }];
      }), row);
    } else if (pick.teams) {
      flowChips(box, focusables, pick.teams.map(function (t) {
        return ["chip", esc(t.name), "team:" + t.id, function () { changeClub({ add: { id: t.id, name: t.name, league: pick.league } }); }];
      }), row);
    }
  }

  var COLORS = { "news-alerts": "#e8486a", "match-alerts": "#22b879", "epg-alerts": "#e5912d", "notification-center": "#7c5cf0" };
  var ORDER = ["news-alerts", "match-alerts", "epg-alerts", "notification-center"];
  function sortedPlugins() {
    var rank = function (p) { var i = ORDER.indexOf(p.id); return i < 0 ? ORDER.length : i; };
    return state.plugins.filter(function (p) { return !isLocked(p.id); }).sort(function (a, b) { return rank(a) - rank(b); });
  }
  function addItem(box, focusables, cls, html, key, row, action) {
    var d = document.createElement("div");
    d.className = cls;
    d.innerHTML = html;
    box.appendChild(d);
    bindClick(d, focusables.length, action);
    focusables.push({ el: d, key: key, row: row, action: action });
    return d;
  }
  function sendTest(id, test, msgId) {
    if (state.busy) { return; }
    state.busy = true;
    setMsg($(msgId), "A enviar…", "");
    call("POST", "/plugins/" + id + "/api/" + test[1], test[2], function (err, status) {
      state.busy = false;
      if (status === 429) { setMsg($(msgId), "Espera uns segundos e tenta outra vez.", "err"); }
      else if (err) { setMsg($(msgId), "Não enviou: " + err, "err"); }
      else { setMsg($(msgId), "Teste enviado: " + test[0] + ".", "ok"); }
    });
  }
  var CAPTIONS = { "news-alerts": "Manchetes, meteorologia e alertas", "match-alerts": "Golos e jogos dos teus clubes", "epg-alerts": "Programas prestes a começar", "notification-center": "Mostra e ordena os avisos" };
  // Estado de relance por cima dos cartoes: Shards ligados, silencio e fila.
  function renderStatus(list) {
    try {
      var on = 0;
      for (var i = 0; i < list.length; i++) { if (list[i].enabled === true) { on++; } }
      var dnd = state.dndState && state.dndState.active === true;
      var q = L.formatQueue(state.queueData);
      var items = [[on === list.length ? "ok" : "warn", on + " de " + list.length + " Shards ligados"]];
      if (hasCentral()) { items.push([q.total ? "warn" : "ok", q.total ? q.total + (q.total === 1 ? " aviso na fila" : " avisos na fila") : "Fila vazia"]); }
      // Com os avisos a passar nao se mostra nada: so o silencio ligado conta.
      if (dnd) { items.splice(1, 0, ["warn", "Silêncio ligado"]); }
      var html = "";
      for (var k = 0; k < items.length; k++) { html += '<span class="st ' + items[k][0] + '"><i class="dot"></i>' + esc(items[k][1]) + "</span>"; }
      $("home-status").innerHTML = html;
    } catch (e) { /* so visual */ }
  }
  function renderHome(preferredKey) {
    try {
      if (state.screen !== "menu" || state.confirm) { return; }
      var prevKey = preferredKey || focusedKey();
      // Antes de haver blocos o foco so podia estar no menu: nao conta como escolha.
      if (prevKey === "nav:menu" && !state.focusables.some(function (x) { return !x.rail; })) { prevKey = null; }
      var focusables = [];
      var grid = $("home-shards");
      var top = grid.scrollTop;
      grid.innerHTML = "";
      var list = sortedPlugins();
      // Mais de 4 Shards: cartoes mais baixos, para caberem duas filas.
      grid.className = list.length > 4 ? "dense" : "";
      for (var i = 0; i < list.length; i++) {
        (function (p) {
          var on = p.enabled === true;
          var d = addItem(grid, focusables, "tile" + (on ? "" : " off"), '<span class="disc">' + icon(p.id, 64) + "</span><b><span>" + esc(L.shardName(p)) + "</span></b>" +
            '<span class="cap">' + esc(CAPTIONS[p.id] || "") + '</span><small><i class="dot"></i>' +
            (isLocked(p.id) ? "Sempre ligado" : on ? "Ligado" : "Desligado") + "</small>", "plugin:" + p.id, 1 + Math.floor(i / 4), function () { openShard(p.id); });
          var name = d.getElementsByTagName("b")[0];
          if (name && name.firstChild && name.firstChild.offsetWidth > name.clientWidth) { name.className = "long"; }
          if (on && COLORS[p.id]) { d.style.background = "linear-gradient(160deg," + COLORS[p.id] + ",#151827 125%)"; }
        })(list[i]);
      }
      renderStatus(list);
      // PT | EN no Inicio (a opcao continua nas Definicoes).
      var lbox = $("home-lang");
      lbox.innerHTML = "";
      [["PT", "pt"], ["EN", "en"]].forEach(function (o) {
        addItem(lbox, focusables, "chip" + (lang === o[1] ? " on" : ""), o[0], "lang:" + o[1], 0, function () { if (lang !== o[1]) { toggleLang(); renderHome("lang:" + o[1]); } });
      });
      grid.scrollTop = top;
      setFocusables(focusables, prevKey || (list[0] ? "plugin:" + list[0].id : null));
    } catch (e) { /* fica como estava */ }
  }
  function loadHome(focusKey) {
    fetchPlugins(function (err) {
      if (state.screen !== "menu") { return; }
      if (err) { setMsg($("home-msg"), "Erro de rede: " + err, "err"); return; }
      renderHome(state.focusables.some(function (x) { return !x.rail; }) ? null : focusKey);
      setMsg($("home-msg"), hasCentral() ? "" : "Instala e liga a Notification Center para ver avisos, fila e silêncio.", "");
    });
    call("GET", "/plugins/notification-center/api/queue", null, function (err, status, data) {
      if (!err) { state.queueData = data; renderHome(null); }
    });
    call("GET", "/plugins/news-alerts/api/state", null, function (err, status, data) {
      if (!err && data) { state.weather = data.weather || ""; tickClock(); }
    });
    call("GET", "/plugins/notification-center/api/dnd", null, function (err, status, data) {
      if (!err) { state.dndState = data; renderHome(null); }
    });
  }

  function attachVersions(data) {
    // parsePlugins nao traz a versao; junta-se aqui a partir da resposta crua, se vier.
    try {
      var list = [];
      if (Array.isArray(data)) { list = data; }
      else if (data && typeof data === "object") {
        if (Array.isArray(data.plugins)) { list = data.plugins; }
        else if (Array.isArray(data.items)) { list = data.items; }
        else {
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
      for (var i = 0; i < state.plugins.length; i++) {
        for (var j = 0; j < list.length; j++) {
          var raw = list[j];
          if (raw && typeof raw === "object" && String(raw.id) === String(state.plugins[i].id)) {
            var v = raw.version != null ? raw.version : (raw.ver != null ? raw.ver : raw.v);
            if (v != null && String(v) !== "") { state.plugins[i].version = String(v); }
            break;
          }
        }
      }
    } catch (e) { /* versao e so um detalhe visual */ }
  }
  function fetchPlugins(cb) {
    call("GET", "/plugins", null, function (err, status, data) {
      if (!err) {
        state.plugins = L.parsePlugins(data);
        attachVersions(data);
      }
      cb(err);
    });
  }
  // ---------- Ecra: um Shard ----------
  function currentShard() {
    for (var i = 0; i < state.plugins.length; i++) {
      if (state.plugins[i].id === state.shardId) { return state.plugins[i]; }
    }
    return null;
  }
  function openShard(id) {
    state.shardId = id;
    state.subject = 0; state.section = 0; state.kind = 0; state.memory = {}; state.focusHint = null;
    state.soundOpen = null;
    state.news = null;
    state.guia = null;
    showScreen("shard");
  }
  // Assuntos de cada Shard: nome, sigla, cor e seccoes.
  function subjectsOf(id) {
    if (id === "match-alerts") {
      if (!state.clubs) { return []; }
      return [0, 1, 2].map(function (i) {
        var c = state.clubs[i];
        return c ? { name: "Clube " + (i + 1) + ": " + c.name, crest: c.name.substring(0, 3).toUpperCase(), color: "#31406e", club: c, sections: ["Competições", "Alertas", "Aspeto"] }
          : { name: "Clube " + (i + 1) + ": juntar", crest: "+", color: "#4b5275", sections: ["Juntar clube"] };
      });
    }
    var notice = L.NOTICES[id];
    var list = notice ? notice.subjects : [];
    // "Temas" so aparece quando o News os sabe ler.
    if (id === "news-alerts" && state.news && state.news.topics) {
      list = list.slice();
      list[0] = { name: list[0].name, crest: list[0].crest, color: list[0].color, types: list[0].types, sections: ["Fontes", "Temas", "Aspeto"] };
    }
    return list;
  }
  var MATCH_TYPES = [["Golos", "test", { kind: "goal" }], ["Penáltis", "test", { kind: "penalty" }], ["Cartões", "test", { kind: "cardR" }], ["Lances", "test", { kind: "sub" }], ["Jogo", "test", { kind: "next" }]];
  function typesOf(id, s) {
    // [texto, rota de teste, corpo, categoria na Central]
    if (id !== "match-alerts") { return (s.types || []).map(function (t) { return [t[0], t[2], t[3], t[1]]; }); }
    var list = state.painel && state.painel.tipos;
    return list && list.length ? list.map(function (t) { return [esc(t.nome), "test", { kind: t.kind }]; }) : MATCH_TYPES;
  }
  function renderLook(box, focusables, id, s, row) {
    var types = typesOf(id, s);
    if (state.kind >= types.length) { state.kind = 0; }
    var line = optLine(box, "Aviso");
    row++;
    types.forEach(function (t, i) {
      addItem(line, focusables, "chip" + (i === state.kind ? " on" : ""), t[0], "kind:" + i, row, function () { state.kind = i; renderShard(null, ""); testCurrent(); });
    });
    if (s.extra && s.extra[1] === "weather.layout") { row = weatherRows(box, focusables, row); }
    else if (s.extra) { row = settingRow(box, focusables, id, s.extra[0], s.extra[1], row); }
    var notice = L.NOTICES[id];
    if (notice) {
      var kind = types[state.kind][2] && types[state.kind][2].kind;
      // O golo do Desporto tem tres desenhos proprios do Shard (so valem com Forma "Do Shard").
      if (id === "match-alerts") { row = sportForm(box, focusables, kind, row); }
      row = ruleRows(box, focusables, notice.source, notice.categories ? notice.categories[kind] : types[state.kind][3], row);
      if (id === "epg-alerts") { settingRow(box, focusables, id, "Juntar avisos", "alert.group", row); }
      if (id === "match-alerts" && state.painel && state.painel.pre) {
        row = preRow(box, focusables, "Antes do jogo", "enabled", [["Avisar", true], ["Não avisar", false]], row);
        preRow(box, focusables, "Minutos antes", "minutes", [["15", 15], ["30", 30], ["60", 60]], row);
      }
    }
  }
  function renderSources(box, focusables, title) {
    var n = state.news;
    if (n === null) { title.textContent = "Fontes: a carregar…"; return; }
    if (n === false) {
      title.textContent = "Fontes indisponíveis";
      addItem(box, focusables, "chip", "Tentar de novo", "row:retry", 3, function () { state.news = null; renderShard("", ""); loadNews(); });
      return;
    }
    title.textContent = "Fontes · " + n.selected.length + " de " + n.max;
    var from = settingRow(box, focusables, "news-alerts", "Frequência", "news.interval", 2);
    flowChips(box, focusables, n.feeds.map(function (feed) {
      var sel = n.selected.indexOf(feed.id) >= 0;
      return ["chip" + (sel ? " on" : ""), esc(feed.name), "feed:" + feed.id, function () { switchFeed(feed.id); }];
    }), from);
  }
  // Azul = aparece; um toque esconde. Um tema novo aparece sempre ate ser escondido.
  function renderTopics(box, focusables, title) {
    var n = state.news;
    var all = n.topics.concat(n.hidden.filter(function (t) { return n.topics.indexOf(t) < 0; }));
    title.textContent = all.length ? "Temas · escondidos: " + n.hidden.length : "Ainda não chegaram temas";
    flowChips(box, focusables, all.map(function (t, i) {
      var hidden = n.hidden.indexOf(t) >= 0;
      return ["chip" + (hidden ? " off" : " on"), (hidden ? "&#10005; " : "") + esc(t), "topic:" + i, function () { toggleTopic(t); }];
    }), 2);
  }
  function toggleTopic(topic) {
    if (state.busy || !state.news) { return; }
    var next = state.news.hidden.filter(function (t) { return t !== topic; });
    if (next.length === state.news.hidden.length) { next.push(topic); }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    call("POST", "/plugins/news-alerts/api/config", { news: { hidden: next } }, function (err) {
      state.busy = false;
      if (state.screen !== "shard" || !state.news) { return; }
      if (err) { setMsg($("shard-msg"), "Não gravou: " + err, "err"); return; }
      state.news.hidden = next;
      renderShard("Guardado.", "ok");
    });
  }
  // ---------- Guia TV: Lembretes, Canais e Quando avisa (rota /plugins/painel/api/guia) ----------
  // A ordem dos canais (favoritos primeiro) calcula-se ao carregar o guia e nao muda a cada OK:
  // os POST de favorito so actualizam a lista de favoritos, nunca esta ordem guardada.
  function guiaChannelOf(g, id) {
    var channels = (g && g.data && g.data.channels) || [], i;
    for (i = 0; i < channels.length; i++) { if (channels[i] && channels[i].id === id) { return channels[i]; } }
    return null;
  }
  function guiaComputeOrder(g) {
    var data = g.data, channels = data.channels || [], favs = data.favorites || [], out = [], i;
    for (i = 0; i < channels.length; i++) { if (channels[i] && favs.indexOf(channels[i].id) >= 0) { out.push(channels[i].id); } }
    for (i = 0; i < channels.length; i++) { if (channels[i] && favs.indexOf(channels[i].id) < 0) { out.push(channels[i].id); } }
    g.order = out;
  }
  function guiaOrderedChannels(g) {
    var channels = (g.data && g.data.channels) || [], order = g.order || [], out = [], seen = {}, i, ch;
    for (i = 0; i < order.length; i++) {
      ch = guiaChannelOf(g, order[i]);
      if (ch && !seen[ch.id]) { seen[ch.id] = true; out.push(ch); }
    }
    for (i = 0; i < channels.length; i++) {
      ch = channels[i];
      if (ch && ch.id && !seen[ch.id]) { seen[ch.id] = true; out.push(ch); }
    }
    return out;
  }
  function guiaReminderChannelIds(g) {
    var channels = g.data.channels || [], favs = g.data.favorites || [], out = [], i, j;
    var defaults = ["RTP1.pt", "RTP2.pt", "SIC.pt", "TVI.pt"];
    for (i = 0; i < channels.length; i++) { if (channels[i] && favs.indexOf(channels[i].id) >= 0) { out.push(channels[i].id); } }
    if (out.length) { return out; }
    for (j = 0; j < defaults.length; j++) { if (guiaChannelOf(g, defaults[j])) { out.push(defaults[j]); } }
    return out;
  }
  function guiaSyncPrograms(g) {
    if (!g || !g.data) { return; }
    var reminders = g.data.reminders || [], programs = g.data.programs || [], i, j;
    for (i = 0; i < programs.length; i++) {
      programs[i].on = false;
      for (j = 0; j < reminders.length; j++) {
        if (reminders[j] && String(reminders[j].ch) === String(g.data.ch) && String(reminders[j].start) === String(programs[i].start)) { programs[i].on = true; break; }
      }
    }
  }
  function guiaApplyReminders(g, data, ch, start, on) {
    if (data && Array.isArray(data.reminders)) { g.data.reminders = data.reminders.slice(); }
    else {
      var list = (g.data.reminders || []).slice(), i, at = -1;
      for (i = 0; i < list.length; i++) { if (String(list[i].ch) === String(ch) && String(list[i].start) === String(start)) { at = i; } }
      if (on && at < 0) { list.push({ ch: ch, start: start }); }
      if (!on && at >= 0) { list.splice(at, 1); }
      g.data.reminders = list;
    }
    guiaSyncPrograms(g);
  }
  function guiaReminderKey(rem, idx) { return "guia:rem:" + idx + ":" + (rem.ch || "") + ":" + (rem.start == null ? "" : rem.start); }
  function guiaDateObj(s) {
    var p = String(s || "").split("-");
    if (p.length !== 3) { return null; }
    return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
  }
  function guiaFmtDate(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function guiaDayLabel(dateStr, todayStr) {
    if (dateStr === todayStr) { return "Hoje"; }
    var today = guiaDateObj(todayStr);
    if (today) {
      today.setDate(today.getDate() + 1);
      if (dateStr === guiaFmtDate(today)) { return "Amanhã"; }
    }
    var d = guiaDateObj(dateStr);
    return d ? DAYS[d.getDay()] : dateStr;
  }
  // Sem dados utilizaveis desenha a nota do estado (a carregar / nao carregado / erro) e devolve null.
  function guiaDataOrNote(box) {
    var g = state.guia;
    if (!g || (!g.data && g.loading)) { todoLine(box, "Guia TV", "A carregar…"); return null; }
    if (!g.data) { todoLine(box, "Guia TV", g.err ? ("Erro: " + g.err) : "A carregar…"); return null; }
    if (!g.data.channels || !g.data.channels.length) { todoLine(box, "Guia TV", "Guia ainda não carregado"); return null; }
    return g;
  }
  function loadGuia(body, freshOrder) {
    var g = state.guia;
    if (!g || freshOrder) {
      g = { data: null, err: "", loading: true, ch: null, date: null, order: null, showAll: false, req: 0 };
      state.guia = g;
    }
    if (body) {
      if (body.ch) { g.ch = body.ch; }
      if (body.date) { g.date = body.date; }
    }
    var seq = ++g.req;
    g.loading = true;
    g.err = "";
    call("GET", "/plugins/painel/api/guia", body || null, function (err, status, data) {
      // Resposta atrasada (de um canal/dia antigo, ou de uma abertura anterior do ecrã): ignora-se.
      if (state.guia !== g || seq !== g.req) { return; }
      g.loading = false;
      if (err || !data || typeof data !== "object") {
        g.err = err || "resposta invalida";
        if (g.data) { g.ch = g.data.ch || g.ch; g.date = g.data.date || g.date; }
        if (state.screen === "shard" && state.shardId === "epg-alerts") { renderShard("Erro: " + g.err, "err"); }
        return;
      }
      g.data = data;
      g.ch = data.ch || g.ch;
      g.date = data.date || g.date;
      if (!g.order || (!g.order.length && data.channels && data.channels.length)) { guiaComputeOrder(g); }
      if (state.screen === "shard" && state.shardId === "epg-alerts") { renderShard(null, ""); }
    });
  }
  function postGuia(body, apply, after) {
    if (state.busy || !state.guia || !state.guia.data) { return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    call("POST", "/plugins/painel/api/guia", body, function (err, status, data) {
      state.busy = false;
      if (state.screen !== "shard" || state.shardId !== "epg-alerts") { return; }
      var g = state.guia;
      if (!g || !g.data) { return; }
      if (err) { setMsg($("shard-msg"), "Não gravou: " + err, "err"); return; }
      var key = apply ? apply(g, data) : null;
      renderShard("Guardado.", "ok", key || null);
      if (after) { after(g); }
    });
  }
  function guiaSelectChannel(id) {
    var g = state.guia;
    if (!g || !g.data || g.ch === id) { return; }
    loadGuia({ ch: id, date: g.date || g.data.date || "" }, false);
    if (state.screen === "shard" && state.shardId === "epg-alerts") { renderShard("", "", "guia:ch:" + id); }
  }
  function guiaSelectDay(dateStr) {
    var g = state.guia;
    if (!g || !g.data || g.date === dateStr) { return; }
    loadGuia({ ch: g.ch || g.data.ch || "", date: dateStr }, false);
    if (state.screen === "shard" && state.shardId === "epg-alerts") { renderShard("", "", "guia:day:" + dateStr); }
  }
  function guiaToggleProgram(prog) {
    var g = state.guia;
    if (!g || !g.data || !prog) { return; }
    var ch = g.data.ch, start = prog.start, on = !prog.on;
    postGuia({ remind: { ch: ch, start: start, on: on } }, function (gg, data) { guiaApplyReminders(gg, data, ch, start, on); });
  }
  function guiaDeleteReminder(rem) {
    var g = state.guia;
    if (!g || !g.data || !rem) { return; }
    var oldIdx = (g.data.reminders || []).indexOf(rem), ch = rem.ch, start = rem.start;
    postGuia({ remind: { ch: ch, start: start, on: false } }, function (gg, data) {
      guiaApplyReminders(gg, data, ch, start, false);
      var list = gg.data.reminders || [];
      if (!list.length) { return "guia:ch:" + (gg.ch || gg.data.ch || ""); }
      var at = oldIdx >= 0 && oldIdx < list.length ? oldIdx : list.length - 1;
      return guiaReminderKey(list[at], at);
    });
  }
  function guiaToggleFav(id, on) {
    postGuia({ fav: { ch: id, on: on } }, function (g, data) {
      if (data && Array.isArray(data.favorites)) { g.data.favorites = data.favorites.slice(); }
      else {
        var list = (g.data.favorites || []).slice(), at = list.indexOf(id);
        if (on && at < 0) { list.push(id); }
        if (!on && at >= 0) { list.splice(at, 1); }
        g.data.favorites = list;
      }
    });
  }
  function guiaSetPack(pack) {
    var g = state.guia;
    if (!g || !g.data || g.data.pack === pack) { return; }
    postGuia({ pack: pack }, function (gg) { gg.data.pack = pack; return "guia:pack:" + pack; }, function (gg) {
      // A lista de canais muda com o pack: recarrega o guia com a ordem refeita.
      loadGuia({ ch: gg.ch || gg.data.ch || "", date: gg.date || gg.data.date || "" }, true);
    });
  }
  function guiaSetWindow(field, value) {
    var g = state.guia;
    if (!g || !g.data || !g.data.window || g.data.window[field] === value) { return; }
    var body = {};
    body[field] = value;
    postGuia(body, function (gg) { gg.data.window[field] = value; });
  }
  function renderGuiaReminders(box, focusables, row) {
    var g = guiaDataOrNote(box);
    if (!g) { return row; }
    var data = g.data, curCh = g.ch || data.ch, curDate = g.date || data.date;
    var switching = !!g.loading && !!(data) && ((g.ch && g.ch !== data.ch) || (g.date && g.date !== data.date));
    var rline = optLine(box, "Os teus lembretes");
    row++;
    var reminders = data.reminders || [];
    if (!reminders.length) {
      var note = document.createElement("small");
      note.textContent = "Sem lembretes";
      rline.appendChild(note);
    } else {
      reminders.forEach(function (rem, idx) {
        var txt = (rem.at || "") + " · " + (rem.chName || rem.ch || "") + " · " + (rem.title || "");
        addItem(rline, focusables, "chip", esc(txt), guiaReminderKey(rem, idx), row, function () { guiaDeleteReminder(rem); });
      });
    }
    var cline = optLine(box, "Canal");
    row++;
    var entries = [], i;
    if (g.showAll) { entries = guiaOrderedChannels(g); }
    else {
      var ids = guiaReminderChannelIds(g).slice();
      if (curCh && guiaChannelOf(g, curCh) && ids.indexOf(curCh) < 0) { ids.push(curCh); }
      for (i = 0; i < ids.length; i++) { var ch0 = guiaChannelOf(g, ids[i]); if (ch0) { entries.push(ch0); } }
    }
    entries.forEach(function (ch) {
      addItem(cline, focusables, "chip" + (ch.id === curCh ? " on" : ""), esc(ch.name || ch.id), "guia:ch:" + ch.id, row, function () { guiaSelectChannel(ch.id); });
    });
    if (!g.showAll) {
      addItem(cline, focusables, "chip", "Mais canais", "guia:more", row, function () {
        var gg = state.guia;
        if (!gg) { return; }
        gg.showAll = true;
        renderShard(null, "", gg.ch ? ("guia:ch:" + gg.ch) : null);
      });
    }
    var dline = optLine(box, "Dia");
    row++;
    (data.days || []).forEach(function (dateStr) {
      addItem(dline, focusables, "chip" + (dateStr === curDate ? " on" : ""), esc(guiaDayLabel(dateStr, data.today)), "guia:day:" + dateStr, row, function () { guiaSelectDay(dateStr); });
    });
    if (switching) { todoLine(box, "Programas", "A carregar…"); return row; }
    var progs = data.programs || [];
    if (!progs.length) { todoLine(box, "Programas", "Sem programas"); return row; }
    progs.forEach(function (prog) {
      row++;
      addItem(box, focusables, "chip prog" + (prog.on ? " on" : ""), esc(prog.at || "") + "  " + esc(prog.title || ""), "guia:prog:" + (prog.start == null ? "" : prog.start), row, function () { guiaToggleProgram(prog); });
    });
    return row;
  }
  function renderGuiaChannels(box, focusables, title, row) {
    title.textContent = "Os marcados aparecem primeiro nos Lembretes";
    var g = guiaDataOrNote(box);
    if (!g) { return row; }
    var data = g.data, favs = data.favorites || [];
    var pline = optLine(box, "No guia");
    row++;
    [["MEO", "meo"], ["Todos", "all"]].forEach(function (o) {
      addItem(pline, focusables, "chip" + (data.pack === o[1] ? " on" : ""), o[0], "guia:pack:" + o[1], row, function () { guiaSetPack(o[1]); });
    });
    flowChips(box, focusables, guiaOrderedChannels(g).map(function (ch) {
      var on = favs.indexOf(ch.id) >= 0;
      return ["chip" + (on ? " on" : ""), esc(ch.name || ch.id), "guia:fav:" + ch.id, function () { guiaToggleFav(ch.id, !on); }];
    }), row);
    return row;
  }
  function renderGuiaWindow(box, focusables, row) {
    var g = guiaDataOrNote(box);
    if (!g) { return row; }
    var win = g.data.window || {};
    var fline = optLine(box, "Começar a avisar");
    row++;
    [["30 min antes", -30], ["15 min antes", -15], ["10 min antes", -10], ["5 min antes", -5], ["Quando começa", 0]].forEach(function (o) {
      addItem(fline, focusables, "chip" + (win.fromMin === o[1] ? " on" : ""), esc(o[0]), "guia:from:" + o[1], row, function () { guiaSetWindow("fromMin", o[1]); });
    });
    var tline = optLine(box, "Avisar até");
    row++;
    [["5 min depois", 5], ["10 min depois", 10], ["15 min depois", 15], ["Até ao fim", 120]].forEach(function (o) {
      addItem(tline, focusables, "chip" + (win.toMin === o[1] ? " on" : ""), esc(o[0]), "guia:to:" + o[1], row, function () { guiaSetWindow("toMin", o[1]); });
    });
    return row;
  }
  // Sigla por baixo; o emblema (ligacao https) tapa-a quando carrega.
  function crestHtml(s) {
    var html = '<i class="crest" style="background:' + s.color + '">' + esc(s.crest);
    if (s.club && /^[0-9]+$/.test(s.club.id)) { html += '<img alt="" src="https://a.espncdn.com/i/teamlogos/soccer/500/' + s.club.id + '.png">'; }
    return html + "</i>";
  }
  function watchCrest(el) {
    var img = el.getElementsByTagName("img")[0];
    if (!img) { return; }
    img.onerror = function () { img.style.display = "none"; };
    img.onload = function () { img.parentNode.style.background = "#fff"; img.parentNode.style.color = "transparent"; };
  }
  function renderShard(msg, kind, preferredKey) {
    try {
      if (state.screen !== "shard" || state.confirm) { return; }
      var prevKey = preferredKey || state.focusHint || focusedKey();
      var p = currentShard();
      var focusables = [];
      var acts = $("shard-acts"), tabs = $("shard-subjects"), sections = $("shard-sections"), box = $("shard-chips"), title = $("shard-section");
      var scroll = box.scrollTop;
      acts.innerHTML = ""; tabs.innerHTML = ""; sections.innerHTML = ""; box.innerHTML = ""; title.textContent = "";
      removeSoundList();
      if (msg != null) { setMsg($("shard-msg"), msg, kind); }
      if (!p) { setFocusables(focusables, prevKey); return; }
      $("shard-title").innerHTML = '<span class="hdisc" id="hdisc">' + icon(p.id, 44) + "</span>" + esc(L.shardName(p));
      if (COLORS[p.id]) { $("hdisc").style.background = COLORS[p.id]; }
      var locked = isLocked(p.id);
      var on = p.enabled === true;
      addItem(acts, focusables, "pill", locked ? "Sempre ligado" : (on ? "Ligado" : "Desligado") + '<span class="sw' + (on ? " on" : "") + '"><i></i></span>',
        "row:power", 0, function () { if (!locked) { togglePlugin(p); } });
      var list = on ? subjectsOf(p.id) : [];
      if (state.subject >= list.length) { state.subject = 0; }
      var s = list[state.subject];
      if (!s) {
        title.textContent = locked ? "" : !on ? "Liga o Shard para o configurar" : p.id !== "match-alerts" ? "Este Shard ainda não tem ecrã no painel: por fazer" :
          state.options[p.id] === false ? "Definições indisponíveis" : "A carregar…";
        setFocusables(focusables, prevKey);
        return;
      }
      state.focusHint = null;
      if (state.section >= s.sections.length) { state.section = 0; }
      var name = s.sections[state.section];
      list.forEach(function (x, i) {
        var d = addItem(tabs, focusables, "subject" + (i === state.subject ? " on" : ""), crestHtml(x) + "<span>" + esc(x.name) + "</span>", "subject:" + i, 1, function () {
          state.subject = i; state.section = 0; state.kind = 0; state.memory = {}; state.pick = null; state.soundOpen = null; renderShard("", "");
        });
        watchCrest(d);
      });
      if (s.sections.length) {
        s.sections.forEach(function (n, i) {
          addItem(sections, focusables, "section" + (i === state.section ? " on" : ""), n, "section:" + i, 2, function () {
            state.section = i; state.kind = 0; state.memory = {}; state.soundOpen = null; renderShard("", "");
          });
        });
      }
      if (name === "Juntar clube") {
          if (!state.pick) { state.pick = {}; }
          title.textContent = !state.pick.league ? "Escolhe a liga" : state.pick.teams === false ? "Equipas indisponíveis" : state.pick.teams ? "Escolhe o clube" : "A carregar…";
          renderPick(box, focusables, 2);
        } else if (name === "Competições") {
          renderComps(box, focusables, title, s.club, 2);
        } else if (name === "Alertas") {
          renderAlerts(box, focusables, s.club, 2);
        } else if (name === "Temas") {
          renderTopics(box, focusables, title);
        } else if (name === "Fontes") {
          renderSources(box, focusables, title);
        } else if (p.id === "epg-alerts" && name === "Lembretes") {
          renderGuiaReminders(box, focusables, 2);
        } else if (p.id === "epg-alerts" && name === "Canais") {
          renderGuiaChannels(box, focusables, title, 2);
        } else if (p.id === "epg-alerts" && name === "Quando avisa") {
          renderGuiaWindow(box, focusables, 2);
        } else {
          if (p.id === "match-alerts") { title.textContent = "Igual para os três clubes"; }
          renderLook(box, focusables, p.id, s, 2);
        }
      box.scrollTop = scroll;
      setFocusables(focusables, prevKey);
    } catch (e) { /* fica como estava */ }
  }

  function removeSoundList() {
    var old = $("screen-shard").getElementsByClassName("sound-list");
    while (old.length) { old[0].parentNode.removeChild(old[0]); }
  }
  function loadShard() {
    fetchPlugins(function (err) {
      if (state.screen !== "shard") { return; }
      if (err) { renderShard("Erro de rede: " + err, "err"); return; }
      renderShard(null, "");
      loadNews();
    });
    state.options = {};
    state.clubs = null;
    state.painel = null;
    state.rules = null;
    state.pick = null;
    state.comps = null;
    state.guia = null;
    loadOptions(state.shardId);
    if (state.shardId === "match-alerts") { loadComps(); }
    if (L.NOTICES[state.shardId]) { loadRules(); }
    if (state.shardId === "epg-alerts") { var guiaPlugin = currentShard(); if (!guiaPlugin || guiaPlugin.enabled !== false) { loadGuia(null, true); } }
  }
  function togglePlugin(p) {
    var path = L.pluginTogglePath(p);
    if (!path) {
      setMsg($("shard-msg"), "Nao sei o estado deste Shard, por isso nao o posso ligar/desligar.", "err");
      return;
    }
    var run = function () {
      if (state.busy) { return; }
      state.busy = true;
      setMsg($("shard-msg"), p.enabled ? "A desligar…" : "A ligar…", "");
      call("POST", path, null, function (err) {
        state.busy = false;
        if (err) {
          if (state.screen === "shard") { setMsg($("shard-msg"), "Erro ao " + (p.enabled ? "desligar" : "ligar") + ": " + err, "err"); }
          return;
        }
        fetchPlugins(function () {
          state.news = null;
          renderShard(p.enabled ? "Desligado." : "Ligado.", "ok");
          loadNews();
          var cur = currentShard();
          if (cur && cur.id === "epg-alerts" && cur.enabled === true) { loadGuia(null, true); }
        });
      });
    };
    // So desligar pergunta.
    if (p.enabled) { openConfirm("Desligar Shard", "«" + L.shardName(p) + "» fica desligado.", run); }
    else { run(); }
  }

  // ---------- Fontes de noticias (News) ----------
  function loadNews() {
    var p = currentShard();
    if (!p || p.id !== "news-alerts" || p.enabled !== true) { return; }
    call("GET", "/plugins/news-alerts/api/state", null, function (err, status, data) {
      state.news = (!err && L.parseNewsFeeds(data)) || false;
      renderShard(null, "");
    });
  }
  function switchFeed(id) {
    if (state.busy || !state.news) { return; }
    var next = L.toggleFeed(state.news.selected, id, state.news.max);
    if (next.error) { setMsg($("shard-msg"), next.error, "err"); return; }
    state.busy = true;
    setMsg($("shard-msg"), "A gravar…", "");
    call("POST", "/plugins/news-alerts/api/config", { news: { feeds: next.list } }, function (err, status, data) {
      state.busy = false;
      var saved = !err && L.parseNewsFeeds(data);
      if (!saved) {
        if (state.screen === "shard") { setMsg($("shard-msg"), "Não gravou: " + (err || "resposta inesperada"), "err"); }
        return;
      }
      state.news = saved;
      renderShard("Guardado.", "ok");
    });
  }

  // ---------- Ecra: Fila ----------
  function renderQueue(preferredKey) {
    try {
      if (state.screen !== "queue") { return; }
      var box = $("queue-list");
      var prevKey = preferredKey || focusedKey();
      box.innerHTML = "";
      var q = L.formatQueue(state.queueData);
      $("queue-sub").textContent = state.queueUpdated
        ? ("Atualizado às " + state.queueUpdated + " · " + q.total + (q.total === 1 ? " aviso" : " avisos") +
           (q.waitingCount ? " · " + q.waitingCount + " em espera na fila" : ""))
        : "";
      if (!q.total) {
        box.innerHTML = '<div class="empty empty-box">' + icon("queue", 96) + '<div class="empty-title">Fila vazia</div><div class="empty-text">Nenhum aviso a mostrar nem à espera. Quando chegar um aviso, aparece aqui.</div></div>';
        setFocusables([], prevKey);
        return;
      }
      var focusables = [];
      for (var li = 0; li < q.lanes.length; li++) {
        (function (lane) {
          if (!lane.items.length) { return; }
          var laneCls = String(lane.id || "other").replace(/[^a-z0-9-]/gi, "") || "other";
          var h = document.createElement("div");
          h.className = "lane-title lane-" + laneCls;
          h.textContent = lane.label;
          box.appendChild(h);
          for (var ii = 0; ii < lane.items.length; ii++) {
            (function (it, itemIdx) {
              var d = document.createElement("div");
              d.className = "item queue-item lane-" + laneCls;
              var stLabel = it.status ? L.statusLabel(it.status) : "";
              var stCls = it.status === "showing" ? "showing" : (it.status === "waiting" || it.status === "queued") ? "waiting" : "";
              var secondary = it.secondary || "";
              if (stLabel && secondary) {
                var parts = secondary.split(" · ");
                var kept = [];
                for (var pi = 0; pi < parts.length; pi++) { if (parts[pi] !== stLabel) { kept.push(parts[pi]); } }
                secondary = kept.join(" · ");
              }
              var html = '<div class="q-top"><div class="item-main q-title">' + esc(it.primary) + "</div>" +
                (stLabel ? '<div class="q-chip ' + stCls + '">' + esc(stLabel) + "</div>" : "") + "</div>";
              if (secondary) { html += '<div class="item-meta">' + esc(secondary) + "</div>"; }
              d.innerHTML = html;
              box.appendChild(d);
              // Ecra so de leitura: as setas movem o foco, o OK nao faz nada.
              focusables.push({ el: d, row: focusables.length, key: "queue:" + lane.id + ":" + (it.id || it.primary) + ":" + itemIdx, action: function () {} });
            })(lane.items[ii], ii);
          }
        })(q.lanes[li]);
      }
      setFocusables(focusables, prevKey);
    } catch (e) { /* mantem o que esta no ecra */ }
  }
  function loadQueue() {
    if (state.queueInFlight) { return; }
    state.queueInFlight = true;
    call("GET", "/plugins/notification-center/api/queue", null, function (err, status, data) {
      state.queueInFlight = false;
      if (err) {
        setMsg($("queue-msg"), "Erro de rede: " + err + " (a tentar de novo…)", "err");
        return;
      }
      state.queueData = data;
      state.queueUpdated = clockNow();
      setMsg($("queue-msg"), "", "");
      renderQueue();
    });
  }
  function startQueuePoll() {
    stopQueuePoll();
    loadQueue();
    state.queueTimer = setInterval(function () { try { loadQueue(); } catch (e) { /* ignora */ } }, 3000);
  }
  function stopQueuePoll() {
    if (state.queueTimer) { try { clearInterval(state.queueTimer); } catch (e) { /* ignora */ } state.queueTimer = null; }
  }

  // ---------- Ecra: Nao incomodar ----------
  function renderDnd(msg, kind) {
    try {
      var active = !!(state.dndState && state.dndState.active === true);
      $("dnd-state").textContent = state.dndState ? L.formatDnd(state.dndState, new Date().getTime()) : "A carregar…";
      var detail = "";
      var remaining = "";
      if (active) {
        var mins = null;
        if (typeof state.dndState.minutesLeft === "number" && isFinite(state.dndState.minutesLeft)) {
          mins = state.dndState.minutesLeft;
        } else if (typeof state.dndState.until === "number") {
          mins = Math.ceil((state.dndState.until - new Date().getTime()) / 60000);
        }
        if (typeof state.dndState.until === "number") {
          detail = "Até às " + clockUntil(state.dndState.until);
        }
        if (mins !== null && isFinite(mins) && mins >= 0) {
          remaining = mins === 1 ? "Falta 1 min para terminar" : ("Faltam " + mins + " min para terminar");
        } else {
          remaining = "Ativo, sem hora de fim conhecida";
        }
      } else if (state.dndState) {
        detail = "Os avisos aparecem normalmente.";
      }
      $("dnd-detail").textContent = detail;
      var rem = $("dnd-remaining");
      if (rem) { rem.textContent = remaining; rem.className = "dnd-remaining" + (active ? "" : " off"); }
      var swEl = $("dnd-switch");
      if (swEl) {
        var wasFocused = String(swEl.className || "").indexOf("focused") >= 0;
        swEl.className = "dnd-switch" + (active ? " on" : " off") + (wasFocused ? " focused" : "");
      }
      var big = $("dnd-sw");
      if (big) { big.className = "sw sw-big" + (active ? " on" : ""); }
      var st = $("dnd-switch-state");
      if (st) { st.textContent = state.dndState ? (active ? "Ligado" : "Desligado") : "A verificar…"; }
      var hint = $("dnd-switch-hint");
      if (hint) { hint.textContent = state.dndState ? (active ? "OK para desligar já" : "OK para ligar por 30 min") : "A verificar…"; }
      if (msg != null) { setMsg($("dnd-msg"), msg, kind); }
    } catch (e) { /* ignora */ }
  }
  function toggleDndSwitch() {
    if (state.busy) { return; }
    if (!state.dndState) {
      setMsg($("dnd-msg"), "Ainda a verificar o estado…", "");
      return;
    }
    if (state.dndState.active === true) { setDnd(0); }
    else { setDnd(30); }
  }
  function loadDnd(afterMsg) {
    call("GET", "/plugins/notification-center/api/dnd", null, function (err, status, data) {
      if (err) {
        renderDnd("Erro de rede: " + err, "err");
        return;
      }
      state.dndState = data;
      renderDnd(afterMsg || "", afterMsg ? "ok" : "");
    });
  }
  function setDnd(minutes) {
    if (state.busy || !L.isValidDndMinutes(minutes)) { return; }
    state.busy = true;
    setMsg($("dnd-msg"), "A aplicar…", "");
    call("POST", "/plugins/notification-center/api/dnd", L.buildDndBody(minutes), function (err, status, data) {
      state.busy = false;
      if (err) {
        setMsg($("dnd-msg"), "Erro: " + err, "err");
        return;
      }
      var msg = minutes === 0 ? "Nao incomodar desligado." : "Nao incomodar por " + minutes + " min.";
      if (data && typeof data === "object" && "active" in data) {
        state.dndState = data;
        renderDnd(msg, "ok");
      } else {
        loadDnd(msg);
      }
    });
  }

  // ---------- Navegacao entre ecras ----------
  function screenEl(name) { return $("screen-" + name); }
  function showScreen(name, focusKey) {
    try {
      if (state.screen === "queue" && name !== "queue") { stopQueuePoll(); }
      if (state.confirm) { state.confirm = null; try { $("confirm").hidden = true; } catch (e) { /* ignora */ } }
      state.screen = name;
      state.focusIndex = 0;
      state.focusables = [];
      var names = ["menu", "shard", "queue", "dnd", "config"];
      for (var i = 0; i < names.length; i++) {
        try { screenEl(names[i]).hidden = names[i] !== name; } catch (e2) { /* ignora */ }
      }
      tickClock();
      syncFooter();
      if (name === "menu") { setMsg($("home-msg"), "", ""); renderHome(focusKey); loadHome(focusKey); }
      else if (name === "shard") { setMsg($("shard-msg"), "", ""); renderShard(null, "", focusKey || "row:power"); loadShard(); }
      else if (name === "queue") { startQueuePoll(); }
      else if (name === "dnd") { enterDnd(); }
      else if (name === "config") { loadCentral(); }
    } catch (e) { /* fica no ecra actual */ }
  }
  function restoreScreenFocus() {
    // Depois de fechar uma confirmacao, volta-se a montar o foco do ecra por tras.
    try {
      if (state.screen === "menu") { renderHome(state.savedKey); }
      else if (state.screen === "shard") { renderShard(null, "", state.savedKey); }
      else if (state.screen === "queue") { renderQueue(state.savedKey); }
      else if (state.screen === "dnd") { enterDnd(false); }
      else if (state.screen === "config") { renderConfig(null, "", state.savedKey); }
      else { setFocusables([], state.savedKey); }
    } catch (e) { /* ignora */ }
  }
  function focusKeyNow(key) {
    for (var i = 0; i < state.focusables.length; i++) {
      if (state.focusables[i].key === key) { state.focusIndex = i; applyFocus(); return true; }
    }
    return false;
  }
  function goBack() {
    var cur = state.focusables[state.focusIndex];
    if (state.screen === "shard" && state.soundOpen) { var soundKey = "opt:" + state.soundOpen + ":open"; state.soundOpen = null; renderShard(null, "", soundKey); return; }
    if (!cur || cur.rail) {
      if (state.screen === "menu") { exitApp(); }
      else { showScreen("menu", state.screen === "shard" ? "plugin:" + state.shardId : "nav:menu"); }
      return;
    }
    if (state.screen === "shard") {
      if (cur.row > 2 && state.pick && state.pick.league) { state.pick = {}; renderShard("", "", "league:" + LEAGUES[0][1]); return; }
      if (cur.row > 2 && focusKeyNow("section:" + state.section)) { return; }
      if (cur.row > 1 && focusKeyNow("subject:" + state.subject)) { return; }
    }
    state.lastContent = cur.key;
    for (var i = 0; i < state.focusables.length; i++) {
      var f = state.focusables[i];
      if (f.rail && f.el.className.indexOf(" sel") >= 0) { state.focusIndex = i; applyFocus(); return; }
    }
  }
  function enterDnd(resetIndex) {
    try {
      var btns = $("dnd-buttons").children;
      var focusables = [];
      var swEl = $("dnd-switch");
      if (swEl) {
        var swAct = function () { toggleDndSwitch(); };
        focusables.push({ el: swEl, row: 0, key: "dnd:switch", action: swAct });
        bindClick(swEl, 0, swAct);
      }
      var base = focusables.length;
      for (var i = 0; i < btns.length; i++) {
        (function (el, idx) {
          var minutes = parseInt(el.getAttribute("data-minutes"), 10);
          var act = function () { setDnd(minutes); };
          focusables.push({ el: el, row: 1, key: "dnd:" + minutes, action: act });
          bindClick(el, base + idx, act);
        })(btns[i], i);
      }
      if (resetIndex === false) { setFocusables(focusables, state.savedKey || focusedKey()); }
      else { setFocusables(focusables, swEl ? "dnd:switch" : "dnd:15"); }
      renderDnd(null, "");
      loadDnd(null);
    } catch (e) { /* ignora */ }
  }
  function exitApp() {
    try {
      if (window.tizen && tizen.application && tizen.application.getCurrentApplication) {
        tizen.application.getCurrentApplication().exit();
      }
    } catch (e) { /* fora da TV */ }
  }
  function handleConfirmKey(action) {
    if (action === "back") { closeConfirm(); return; }
    if (action === "up" || action === "left" || action === "down" || action === "right") { moveFocusAction(action); }
    else if (action === "ok") { activateFocused(); }
  }

  document.addEventListener("keydown", function (e) {
    try {
      var action = L.mapKey(e.keyCode);
      if (!action) { return; }
      if (e.preventDefault) { e.preventDefault(); }
      if (state.confirm) { handleConfirmKey(action); return; }
      if (action === "back") {
        goBack();
        return;
      }
      if (action === "up" || action === "left" || action === "down" || action === "right") { moveFocusAction(action); }
      else if (action === "ok") { activateFocused(); }
    } catch (err) { /* nunca rebentar com a tecla */ }
  });

  try {
    if (window.tizen && tizen.tvinputdevice && tizen.tvinputdevice.registerKey) {
      tizen.tvinputdevice.registerKey("RETURN");
    }
  } catch (e) { /* fora da TV ou tecla com outro nome */ }
  try { window.addEventListener("unload", stopQueuePoll); } catch (e2) { /* ignora */ }

  tickClock();
  setInterval(tickClock, 20000);
  showScreen("menu");
})();
