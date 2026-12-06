/* Общий код «Ближе всех» для телефона (closest.html) и доски (closest-board.html):
   транспорт до сервера, часы сервера, звуки, разбор и запись чисел, шкала-трость с леденцами (CS.Tape).
   Транспорт и часы — копия crowd-shared.js (а туда — из fibs-shared.js, bomb, roulette, auction): там подробная история решений. */


// iOS 12–13 не знает replaceChildren
(function () {
  function replaceChildren() {
    while (this.lastChild) this.removeChild(this.lastChild);
    if (arguments.length) this.append.apply(this, arguments);
  }
  [window.Element, window.Document, window.DocumentFragment].forEach(function (C) {
    if (C && C.prototype && !C.prototype.replaceChildren) C.prototype.replaceChildren = replaceChildren;
  });
})();

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Доля от диаметра леденца-ответа (--ans) для шрифта числа: белый центр — 74% диаметра,
// по хорде с запасом влезает ~60%. Меряем настоящим шрифтом страницы; потолок 0.3 — как было.
let ansCanvas = null;
function ansFontK(text, el) {
  const s = String(text || "");
  if (!s) return 0.3;
  try {
    ansCanvas = ansCanvas || document.createElement("canvas");
    const ctx = ansCanvas.getContext("2d");
    const cs = getComputedStyle(el);
    ctx.font = `${cs.fontWeight || 900} 100px ${cs.fontFamily}`;
    const w = ctx.measureText(s).width * 0.98; // letter-spacing −.02em
    if (w > 0) return Math.max(0.08, Math.min(0.3, 60 / w));
  } catch (e) { /* нет canvas — по числу знаков */ }
  return Math.min(0.3, 1.0 / Math.max(3, s.length));
}

// ---------- подписи, общие для доски и пульта ----------
// Страница кладёт свой словарь в I18N_DICT, эти ключи домешиваются туда до загрузки i18n.js.

// Если i18n.js не доехал (блокировщик) — работаем по-русски, а не белым экраном
function wvT(key) {
  if (window.I18N && window.I18N.t) return window.I18N.t(key);
  const d = (window.I18N_DICT || {}).ru || {};
  return key in d ? d[key] : key;
}
const wvTpl = (key, vars) => String(wvT(key)).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
const wvLang = () => (window.I18N && window.I18N.lang) || "ru";
const wvSec = (ms) => String(Math.round(Math.max(0, ms) / 100) / 10).replace(".", wvLang() === "en" ? "." : ",");
// имена через запятую — именительный падеж, не склоняем
const wvNames = (ids, player) => ids.map((id) => (player(id) || {}).name || "?").join(", ");

/*PLURAL-BEGIN*/
// Склонение подписи по числу (crowd-021): ключ base + "_two" для 2 («twice»), затем base + "_" + категория
// Intl.PluralRules(lang) (one / few / many / other), иначе сам base. RU: 1 раз, 2 раза, 5 раз, 21 раз.
function wvPluralKey(base, n, lang, has) {
  const k = [];
  if (n === 2) k.push(base + "_two");
  let cat = "other";
  try { cat = new Intl.PluralRules(lang).select(n); } catch (e) {}
  k.push(base + "_" + cat);
  for (let i = 0; i < k.length; i++) if (has(k[i])) return k[i];
  return base;
}
/*PLURAL-END*/
// «есть ли такая форма» — по словарю ТЕКУЩЕГО языка: wvT() для чужих ключей отдаёт английский фоллбэк, это не форма
const wvHasForm = (k) => { const d = (window.I18N_DICT || {})[wvLang()]; return !!(d && k in d); };
const wvPluralTpl = (base, n, vars) => wvTpl(wvPluralKey(base, n, wvLang(), wvHasForm), vars);


// ---------- звуки: короткий синтез без файлов ----------
// Всё идёт в ctx.destination — sound-toggle.js перехватывает это подключение и глушит общий выключатель.
const wvSfx = (function () {
  let ctx = null, noise = null;
  function ac() {
    if (ctx) { if (ctx.state === "suspended") ctx.resume().catch(() => {}); return ctx; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (e) { return null; }
    noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2), ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return ctx;
  }
  ["pointerdown", "keydown"].forEach((t) => window.addEventListener(t, () => ac(), { passive: true, capture: true }));
  function env(g, t, a, d, v) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  function tone(f0, f1, at, dur, type, vol) {
    const c = ac(); if (!c || c.state !== "running") return;
    const t = c.currentTime + at;
    const o = c.createOscillator(); o.type = type || "sine";
    o.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = c.createGain(); o.connect(g); g.connect(c.destination); env(g, t, 0.004, dur, vol);
    o.start(t); o.stop(t + dur + 0.05);
  }
  function hiss(at, dur, vol, type, f, q, attack) {
    const c = ac(); if (!c || c.state !== "running" || !noise) return;
    const t = c.currentTime + at;
    const s = c.createBufferSource(); s.buffer = noise;
    const fl = c.createBiquadFilter(); fl.type = type || "bandpass"; fl.frequency.value = f || 2500; fl.Q.value = q || 1.2;
    const g = c.createGain(); s.connect(fl); fl.connect(g); g.connect(c.destination); env(g, t, attack || 0.002, dur, vol);
    s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05);
  }
  return {
    // тиканье последних секунд
    tick(hot) { tone(hot ? 1500 : 1200, hot ? 1400 : 1100, 0, 0.03, "square", hot ? 0.06 : 0.035); },
    tap() { tone(700, 900, 0, 0.03, "triangle", 0.08); },
    // «Готово»: булавка входит в пробку
    lock() { tone(220, 110, 0, 0.07, "square", 0.12); hiss(0, 0.04, 0.25, "highpass", 4500, 0.7, 0.001); },
    // рулетка разматывается: трещотка щелчков, n — сколько
    tape(n) { const k = n || 14; for (let i = 0; i < k; i++) { const at = i * (0.028 + i * 0.0012); tone(2600 - i * 30, 2200, at, 0.012, "square", 0.035); hiss(at, 0.012, 0.08, "highpass", 6000, 0.8, 0.001); } },
    // рулетка схлопнулась обратно: быстрый шелест и удар корпуса
    snap() { hiss(0, 0.18, 0.12, "bandpass", 3000, 1.5, 0.01); tone(160, 90, 0.18, 0.08, "square", 0.14); },
    // стук булавки о стол
    pin(i) { const f = 900 + ((i || 0) % 5) * 70; tone(f, f * 0.7, 0, 0.035, "triangle", 0.11); hiss(0, 0.02, 0.15, "highpass", 5000, 0.8, 0.001); },
    // флажок переезжает: короткий скользящий звук
    slide() { hiss(0, 0.22, 0.08, "bandpass", 1800, 2, 0.03); tone(500, 760, 0, 0.18, "triangle", 0.04); },
    // Блеф раскрыт: «попался»
    gotcha() { tone(620, 620, 0, 0.09, "square", 0.08); tone(415, 415, 0.11, 0.2, "square", 0.08); },
    // отвес: свист падения и удар латуни о стол
    plumb() { hiss(0, 0.45, 0.07, "bandpass", 2400, 3, 0.35); tone(1400, 300, 0, 0.45, "sine", 0.03); tone(130, 55, 0.47, 0.4, "sine", 0.5); hiss(0.47, 0.12, 0.25, "lowpass", 700, 0.7, 0.002); tone(1900, 1850, 0.48, 0.6, "sine", 0.03); },
    // Заморозка: ледяной хруст
    freeze() { hiss(0, 0.35, 0.16, "highpass", 6500, 0.9, 0.005); tone(1800, 2600, 0, 0.25, "sine", 0.05); },
    // Последнее слово: два удара молотка
    gavel() { tone(240, 120, 0, 0.08, "square", 0.14); tone(240, 120, 0.16, 0.1, "square", 0.16); },
    // плашка с очками приклеилась
    stick() { hiss(0, 0.09, 0.12, "bandpass", 1200, 1.4, 0.004); tone(320, 260, 0, 0.06, "triangle", 0.06); },
    win() { [523, 659, 784, 1046].forEach((f, i) => tone(f, f, i * 0.07, 0.2, "triangle", 0.16)); },
    womp() { tone(330, 300, 0, 0.2, "sawtooth", 0.1); tone(250, 170, 0.22, 0.45, "sawtooth", 0.12); },
    fanfare() { [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, f, i * 0.1, 0.18, "triangle", 0.16)); },
    chord() { [392, 494, 587, 784].forEach((f, i) => tone(f, f, i * 0.04, 0.5, "triangle", 0.12)); },
    buzz() { tone(140, 120, 0, 0.22, "sawtooth", 0.12); },
  };
})();

// ---------- место под переключатель языка ----------
// i18n.js ставит его fixed в правый верхний угол, а ширина у него своя на каждом экране и языке.
// Меряем: --lsw — отступ от правого края до его левой кромки, --lsc/--lsh — его центр и высота.
(function reserveLangSwitch() {
  let seen = null;
  const measure = () => {
    const sw = document.querySelector(".lang-switch");
    if (!sw) return false;
    const r = sw.getBoundingClientRect();
    if (r.width) {
      const root = document.documentElement.style;
      root.setProperty("--lsw", Math.ceil(window.innerWidth - r.left + 10) + "px");
      root.setProperty("--lsc", Math.round(r.top + r.height / 2) + "px");
      root.setProperty("--lsh", Math.round(r.height) + "px");
    }
    if (sw !== seen && window.ResizeObserver) { seen = sw; new ResizeObserver(measure).observe(sw); }
    return true;
  };
  const poll = (n) => { if (!measure() && n < 200) requestAnimationFrame(() => poll(n + 1)); };
  poll(0);
  window.addEventListener("resize", measure);
  window.addEventListener("langchange", () => requestAnimationFrame(measure));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
})();

// ---------- вибрация: не везде есть, а где есть — может бросить исключение ----------
// вибро только после жеста (иначе Chrome пишет «Blocked call to navigator.vibrate»): через MP.vibrate; без него — свой флаг
function wvVibrate(p) {
  if (window.MP && typeof MP.vibrate === "function") { MP.vibrate(p); return; }
  if (!navigator.vibrate) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  try { navigator.vibrate(p); } catch (e) {}
}

// ---------- часы сервера ----------
// Смещение «сервер − устройство» по самому быстрому ping/pong (RTT/2); пока замера нет —
// по state (у него задержка только прибавляется, поэтому берём наибольший из недавних).
const wvClock = { offset: null, rtt: Infinity, at: 0, states: [] };
function wvClockSample(serverT, sentAt) {
  const t = Date.now(), rtt = t - sentAt;
  if (!(rtt >= 0) || typeof serverT !== "number") return;
  if (rtt <= wvClock.rtt || t - wvClock.at > 60000) {
    wvClock.rtt = rtt;
    wvClock.offset = serverT + rtt / 2 - t;
    wvClock.at = t;
  }
}
function wvStateSample(serverNow) {
  if (typeof serverNow !== "number") return;
  wvClock.states.push(serverNow - Date.now());
  if (wvClock.states.length > 12) wvClock.states.shift();
}
function wvOffset() {
  const byState = wvClock.states.length ? Math.max.apply(null, wvClock.states) : 0;
  return wvClock.offset != null ? Math.max(wvClock.offset, byState) : byState;
}
const wvNow = () => Date.now() + wvOffset();

// ---------- транспорт: WebSocket, а если прокси его не пропускает — long-polling ----------

let wvWsBroken = false;
const BM_WS_HANDSHAKE_MS = 5000;
const BM_POLL_FETCH_MS = 28000;
const BM_PROBE_MS = 3000;

function wvOpenTransport({ code, onMessage, onHeard, onClose, onOpen, onSendFail, onGone, onQuiet }) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  let closed = false, opened = false, sid = null, ws = null, polling = false, pollAbort = null;
  let lastSeen = 0, beat = null, notified = false, probeTimer = null;
  // MP.conn (mp-common.js, T-W2-41): пинг 5 с в игре / 10 с в лобби, баннер «нет связи» после 10 с тишины,
  // закрытие и переподключение после 22 с. Без mp-common.js (или при MP.off) — прежний цикл ниже (20 с / 45 с).
  let mpConn = null, inGame = false;
  const stopBeat = () => { if (beat) { clearInterval(beat); beat = null; } if (mpConn) { mpConn.stop(); mpConn = null; } clearTimeout(probeTimer); probeTimer = null; };
  const fireClose = () => {
    if (closed || notified) return;
    notified = true;
    stopBeat();
    closed = true;
    try { if (ws) ws.close(); } catch (e) {}
    try { if (pollAbort) pollAbort.abort(); } catch (e) {}
    sid = null;
    if (onClose) onClose();
  };
  const ping = () => api.send({ type: "ping", c: Date.now() });
  const deliver = (m) => {
    if (closed) return;
    lastSeen = Date.now();
    // сервер выключил каркас (MP_OFF=1): возвращаемся к прежнему циклу пингов
    if (m && m.type === "hello" && window.MP && MP.applyHello && !MP.applyHello(m) && mpConn) { startBeat(); }
    if (mpConn) mpConn.seen(lastSeen);
    // любой ответ сервера, и pong тоже, — признак живого сокета: удержанные «в тишине» действия должны уйти сразу
    if (onHeard) onHeard();
    if (m && m.type === "pong") { if (typeof m.c === "number") wvClockSample(m.t, m.c); return; }
    if (m && (m.type === "state" || m.type === "hello") && m.state) {
      wvStateSample(m.state.serverNow);
      inGame = !!m.state.phase && m.state.phase !== "lobby" && m.state.phase !== "finished";
    }
    onMessage(m);
  };
  const startBeat = () => {
    stopBeat();
    lastSeen = Date.now();
    ping(); setTimeout(ping, 400); setTimeout(ping, 1500);
    if (window.MP && typeof MP.conn === "function" && !MP.off) {
      mpConn = MP.conn({
        ping: () => { if (!closed) ping(); },
        inGame: () => inGame,
        onOffline: () => { if (onQuiet) onQuiet(true); },
        onOnline: () => { if (onQuiet) onQuiet(false); },
        onDead: () => fireClose(),
      });
      mpConn.start();
      return;
    }
    beat = setInterval(() => {
      if (closed) return stopBeat();
      if (Date.now() - lastSeen > 45000) { fireClose(); return; }
      ping();
    }, 20000);
  };
  const api = {
    send(msg, attempt) {
      if (closed) { if (onSendFail && msg && msg.type !== "ping") onSendFail(msg); return; }
      if (ws && ws.readyState === 1) return ws.send(JSON.stringify(msg));
      if (!sid) { if (onSendFail && msg && msg.type !== "ping") onSendFail(msg); return; }
      const tries = attempt || 0;
      fetch("/closest/api/msg", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sid, msg }) })
        .then((r) => {
          if (r.ok || r.status === 410) return;
          if (tries < 2) setTimeout(() => api.send(msg, tries + 1), 400 * (tries + 1));
          else if (onSendFail) onSendFail(msg);
        })
        .catch(() => {
          if (tries < 2) setTimeout(() => api.send(msg, tries + 1), 400 * (tries + 1));
          else if (onSendFail) onSendFail(msg);
        });
    },
    close() { closed = true; stopBeat(); try { if (ws) ws.close(); } catch (e) {} try { if (pollAbort) pollAbort.abort(); } catch (e) {} sid = null; },
    // вкладка снова видна: тишину, пока вкладка была скрыта, MP.conn не считает
    visible() { if (mpConn) mpConn.visible(Date.now()); },
    probe(ms) {
      if (closed || !opened) return;
      clearTimeout(probeTimer);
      const asked = Date.now();
      ping();
      probeTimer = setTimeout(() => { if (!closed && lastSeen < asked) fireClose(); }, ms || BM_PROBE_MS);
    },
    get mode() {
      if (closed) return "none";
      if (ws && ws.readyState === 1) return "ws";
      if (ws && ws.readyState === 0) return "connecting";
      if (sid) return "poll";
      if (polling) return "connecting";
      return "none";
    },
  };
  const timedFetch = (url, ms) => {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    pollAbort = ctl;
    const t = ctl ? setTimeout(() => ctl.abort(), ms) : null;
    return fetch(url, ctl ? { signal: ctl.signal } : undefined).finally(() => clearTimeout(t));
  };
  async function startPolling() {
    if (closed || polling) return;
    polling = true;
    try {
      const res = await timedFetch(`/closest/api/session?r=${encodeURIComponent(code)}`, 15000);
      if (res.status === 404 && onGone) { closed = true; stopBeat(); polling = false; onGone(); return; }
      if (!res.ok) throw new Error("session " + res.status);
      const data = await res.json();
      if (closed) return;
      sid = data.sid; opened = true; startBeat(); if (onOpen) onOpen();
      for (const m of data.messages) deliver(m);
      while (!closed && sid) {
        const r = await timedFetch(`/closest/api/poll?sid=${sid}`, BM_POLL_FETCH_MS);
        if (r.status === 410) throw new Error("session gone");
        if (!r.ok) { await new Promise((z) => setTimeout(z, 1500)); continue; }
        const body = await r.json();
        for (const m of body.messages) deliver(m);
      }
    } catch (e) { if (!closed) { sid = null; polling = false; fireClose(); } }
  }
  if (wvWsBroken || typeof WebSocket !== "function") { startPolling(); return api; }
  try {
    ws = new WebSocket(`${proto}://${location.host}/closest/ws?r=${encodeURIComponent(code)}`);
    const handshake = setTimeout(() => {
      if (closed || opened || !ws || ws.readyState !== 0) return;
      wvWsBroken = true;
      const dead = ws; ws = null;
      dead.onclose = dead.onmessage = dead.onopen = null;
      try { dead.close(); } catch (e) {}
      startPolling();
    }, BM_WS_HANDSHAKE_MS);
    ws.onopen = () => { clearTimeout(handshake); opened = true; startBeat(); if (onOpen) onOpen(); };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (err) { return; } deliver(m); };
    ws.onclose = (e) => {
      clearTimeout(handshake);
      if (closed) return;
      // комнаты нет (404 на рукопожатии не видно из браузера) — это выяснит опрос сессии
      if (!opened) { ws = null; startPolling(); }
      else fireClose();
    };
    ws.onerror = () => {};
  } catch (e) { startPolling(); }
  return api;
}

// Потолок возраста действия в очереди (MP.sendQueue): 90 с. Фазы по 10–20 с, так что актуальность решает
// keep(m) страницы (фаза, раунд, уже решено ли), а потолок только страхует от залежавшегося.
const WV_QUEUE_CEILING_MS = { "*": 90000 };
// Действия, которые нельзя терять тихо: если сокет «открыт», но от сервера > 8 с ни слова — это ложная связь
const WV_SENSITIVE = { guess: 1, revise: 1, card: 1 };
const WV_SILENT_MS = 8000;

// Переподключение с нарастающей паузой: сеть моргнула — вернуться сразу, сервер лежит — не долбить.
// keep(m) — актуально ли действие (по умолчанию для flush/pump); onDrop(m, reason, at) — действие не дошло (reason:
// expired | unwanted | overflow | off): страница снимает «ушло» с кнопки и просит нажать ещё раз.
function wvConnect({ code, onMessage, onOpen, onGone, onState, onSendFail, onQuiet, keep, onDrop }) {
  let t = null, delay = 500, stopped = false;
  let lastHeard = Date.now(), awaitProbe = false, browserOffline = false;
  // Действие, нажатое между обрывом и возвращением связи, раньше терялось молча (а кнопка уже горела «ушло»).
  // Теперь оно ждёт в очереди MP.sendQueue и уходит после входа по токену: сокет без игрока действие бы отбросил.
  // Если общего каркаса нет (аварийный выключатель mp-off) — очереди нет: действие без связи сразу «не дошло».
  const queue = window.MP && MP.sendQueue ? MP.sendQueue({
    send: (m) => { if (holder.api) holder.api.send(m); },
    keep,
    onDrop: (m, why, at) => { if (onDrop) onDrop(m, why, at); },
    ceilingMs: WV_QUEUE_CEILING_MS,
    replace: ["avatar"], // последнее значение заменяет прежнее, а не копится рядом (игровые команды разовые)
    max: 8,
    minGapMs: 250,
    probe: (ms) => { if (holder.api) holder.api.probe(ms); },
  }) : null;
  const enqueue = (m) => {
    if (queue) return queue.push(m);
    if (onDrop) onDrop(m, "off", Date.now());
    return false;
  };
  const holder = {
    api: null,
    queue,
    gated: false, // страница держит действия до входа по токену и сама снимает флаг через flush
    send(m) {
      const a = holder.api;
      const action = m && m.type !== "ping" && m.type !== "join" && m.type !== "host";
      // пока очередь разгребается (шаг 4/с), новое действие встаёт за ней: порядок не нарушаем
      if (action && (holder.gated || !a || a.mode === "none" || a.mode === "connecting" || (queue && queue.isFlushing()))) {
        enqueue(m);
        return;
      }
      // сокет «открыт», но сервер молчит > 8 с: действие не шлём в пустоту, а держим и проверяем сокет за 1,5 с.
      // Ответит — очередь уходит сразу; нет — сокет закроется, и действие уйдёт после повторного входа.
      if (action && queue && WV_SENSITIVE[m.type] && a && Date.now() - lastHeard > WV_SILENT_MS) {
        awaitProbe = true;
        enqueue(m);
        a.probe(1500);
        return;
      }
      if (a) a.send(m);
    },
    // сколько действий ждёт отправки (для подписи «Отправляем…»)
    pending() { return queue ? queue.size() : 0; },
    // keep(m) — нужно ли это действие ещё; ненужные и залежавшиеся отбрасываются через onDrop
    flush(keepFn, dropFn) {
      holder.gated = false;
      awaitProbe = false;
      if (queue) queue.flush(keepFn || keep, dropFn);
    },
    // «тишина»: проверить, жив ли сокет (страница зовёт, когда кнопка отпущена без ответа)
    probe(ms) { if (holder.api && holder.api.mode !== "none") holder.api.probe(ms); },
    stop() { stopped = true; clearTimeout(t); if (queue) queue.clear(); if (holder.api) holder.api.close(); },
  };
  const heard = () => {
    lastHeard = Date.now();
    if (queue) queue.heard();
    if (browserOffline && navigator.onLine !== false) { browserOffline = false; if (onQuiet) onQuiet(false); }
    // сокет ответил на проверку: удержанные из-за тишины действия уходят сразу
    if (awaitProbe && queue && queue.size() && !holder.gated && holder.api && holder.api.mode !== "none" && holder.api.mode !== "connecting") {
      awaitProbe = false;
      queue.flush(keep, null);
    }
  };
  const open = () => {
    if (stopped) return;
    if (onState) onState("connecting");
    holder.api = wvOpenTransport({
      code,
      onHeard: heard,
      onMessage,
      onQuiet,
      // отправка не удалась после повторов (long-polling): не теряем, а ставим в очередь до входа по токену
      onSendFail: (m) => { if (stopped || !m || m.type === "join" || m.type === "host") return; enqueue(m); if (onSendFail) onSendFail(m); },
      onOpen: () => { delay = 500; lastHeard = Date.now(); if (onState) onState("open"); if (onOpen) onOpen(); },
      onClose: () => { if (stopped) return; if (onState) onState("lost"); t = setTimeout(open, delay); delay = Math.min(delay * 2, 8000); },
      onGone: () => { stopped = true; if (onGone) onGone(); },
    });
  };
  open();
  // вернулись в вкладку или сеть появилась — проверяем, жив ли сокет, не дожидаясь тишины
  const wake = () => { if (holder.api && holder.api.mode !== "none") holder.api.probe(); };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { if (holder.api && holder.api.visible) holder.api.visible(); wake(); } });
  window.addEventListener("online", wake);
  // браузер сам знает, что сети нет: баннер сразу, не дожидаясь 10 с тишины
  window.addEventListener("offline", () => { browserOffline = true; if (onQuiet) onQuiet(true); });
  return holder;
}

// место в таблице: равные очки — равное место (1, 2, 2, 4)
const wvRank = (list, p) => 1 + list.filter((x) => x.score > p.score).length;

// =====================================================================================================
// «Ближе всех»: числа по-человечески, шкала lin/log, рулетка с флажками (общая для доски и телефона)
// =====================================================================================================
const CS = (function () {
  const SUF = { ru: ["тыс", "млн", "млрд", "трлн"], en: ["k", "M", "B", "T"], el: ["χιλ.", "εκ.", "δισ.", "τρισ."] };
  const L = () => (SUF[wvLang()] ? wvLang() : "ru");
  const decSep = (lang) => (lang === "en" ? "." : ",");
  const grpSep = (lang) => (lang === "en" ? "," : lang === "el" ? "." : " ");
  const group = (i, lang) => i.replace(/\B(?=(\d{3})+(?!\d))/g, grpSep(lang));
  // «большие» вопросы: лог-шкала или числа от сотни тысяч — тогда тыс/млн/млрд и кнопки-множители
  const isBig = (q) => !!q && (q.scale === "log" || Math.max(Math.abs(q.lo || 0), Math.abs(q.hi || 0)) >= 1e5);

  // число без суффикса: целую часть не режем (1889 — это 1889), дробь — до sig значащих; группы — с 10 000
  function plain(v, sig, lang) {
    lang = lang || L();
    const neg = v < 0;
    v = Math.abs(v);
    let s;
    if (v === 0) s = "0";
    else if (v >= 1) {
      const digits = Math.floor(Math.log10(v)) + 1;
      s = v.toFixed(Math.min(6, Math.max(0, (sig || 4) - digits)));
    } else {
      const lead = -Math.floor(Math.log10(v));
      s = v.toFixed(Math.min(12, lead + (sig || 4) - 1));
    }
    if (s.indexOf(".") >= 0) s = s.replace(/0+$/, "").replace(/\.$/, "");
    let [i, f] = s.split(".");
    if (i.length > 4) i = group(i, lang);
    return (neg ? "−" : "") + i + (f ? decSep(lang) + f : "");
  }
  // коротко: 37,4 млн · 1,2 тыс · 330 · 1889. big=false — «тыс» не используем (годы, метры)
  function short(v, q, sig) {
    if (v == null || !Number.isFinite(v)) return "—";
    const lang = L();
    const a = Math.abs(v), sfx = SUF[lang], sp = lang === "en" ? "" : " ";
    const big = q ? isBig(q) : true;
    const k = a >= 1e12 ? 3 : a >= 1e9 ? 2 : a >= 1e6 ? 1 : big && a >= (q && q.scale === "log" ? 1e3 : 1e4) ? 0 : -1;
    if (k < 0) return plain(v, sig || 4, lang);
    const d = Math.pow(1000, k + 1);
    return plain(Number((v / d).toPrecision(sig || 3)), sig || 3, lang) + sp + sfx[k];
  }
  // с единицей: «330 м», «37,4 млн чел.»
  const withUnit = (v, q, sig) => short(v, q, sig) + (q && q.unit ? " " + q.unit : "");
  // полностью: 37 000 000 (для расшифровки под полем)
  function full(v) {
    if (v == null || !Number.isFinite(v)) return "";
    const lang = L();
    if (Math.abs(v) >= 1e4) {
      const neg = v < 0, a = Math.abs(v);
      const r = Number(a.toPrecision(15));
      let [i, f] = String(r >= 1e21 ? r.toFixed(0) : r).split(".");
      if (/e/.test(i)) i = BigInt(Math.round(r)).toString();
      return (neg ? "−" : "") + group(i, lang) + (f ? decSep(lang) + f.slice(0, 4) : "");
    }
    return plain(v, 8, lang);
  }
  // разбор ввода: пробелы игнорируем; RU/EL — запятая дробная, EN — точка (запятая там — разряды)
  function parse(str, lang) {
    lang = lang || L();
    let s = String(str == null ? "" : str).replace(/[\s  '’_]/g, "").replace(/[−–—]/g, "-");
    if (!s) return null;
    if (lang === "en") s = s.replace(/,/g, "");
    else {
      const dots = (s.match(/\./g) || []).length, commas = (s.match(/,/g) || []).length;
      if (dots && commas) {
        if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(",", ".");
        else s = s.replace(/,/g, "");
      } else if (dots > 1) s = s.replace(/\./g, "");
      else if (commas > 1) s = s.replace(/,/g, "");
      else s = s.replace(",", ".");
    }
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
    const v = Number(s);
    return Number.isFinite(v) ? v : null;
  }
  const MULTS = [[1e3, 0], [1e6, 1], [1e9, 2]];
  const multLabel = (i) => SUF[L()][i];
  // «трлн» — только там, где ответы уходят за тысячи миллиардов, иначе три кнопки
  const multsFor = (q) => (q && Math.max(Math.abs(q.hi), Math.abs(q.lo)) >= 1e13 ? MULTS.concat([[1e12, 3]]) : MULTS);

  // позиция на шкале: 0 — левый край ленты, 1 — правый; лог — по логарифмам
  function tOf(v, q) {
    if (v == null || !Number.isFinite(v)) return NaN;
    if (q.scale === "log") {
      const lo = q.lo > 0 ? q.lo : Math.max(1e-9, q.hi / 1e6);
      if (!(v > 0)) return -1;
      return (Math.log(v) - Math.log(lo)) / ((Math.log(q.hi) - Math.log(lo)) || 1);
    }
    return (v - q.lo) / ((q.hi - q.lo) || 1);
  }
  function niceStep(x) {
    const p = Math.pow(10, Math.floor(Math.log10(x)));
    const f = x / p;
    return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
  }
  // деления: major (с подписью), mid (средние риски), minor (мелкие); red — «круглые» подписи красным, как на настоящей рулетке
  function ticks(q, dense) {
    const out = [];
    const push = (v, kind, label, red) => { const t = tOf(v, q); if (t >= -1e-9 && t <= 1 + 1e-9) out.push({ v, t, kind, label, red: !!red }); };
    if (q.scale === "log") {
      const lo = q.lo > 0 ? q.lo : Math.max(1e-9, q.hi / 1e6), hi = q.hi;
      const k0 = Math.floor(Math.log10(lo) + 1e-9), k1 = Math.ceil(Math.log10(hi) - 1e-9);
      const dec = Math.max(1, Math.log10(hi / lo));
      const every = dec > (dense ? 7 : 11) ? 2 : 1;
      for (let k = k0; k <= k1; k++) {
        const p = Math.pow(10, k);
        push(p, "major", (k - k0) % every === 0, true);
        for (let m = 2; m <= 9; m++) {
          const v = m * p;
          if (dec <= 2.5 && (m === 2 || m === 5)) push(v, "major", true, false);
          else if (dec <= 8 && m === 5) push(v, "mid", false);
          else if (dec <= 5) push(v, "minor", false);
        }
      }
    } else {
      const span = (q.hi - q.lo) || 1;
      const step = niceStep(span / (dense ? 5 : 8));
      const sub = step / (String(step / Math.pow(10, Math.floor(Math.log10(step)))) === "2" ? 4 : 5);
      const big = Math.pow(10, Math.ceil(Math.log10(step * 2.5)));
      for (let v = Math.ceil(q.lo / sub) * sub, g = 0; v <= q.hi + sub * 1e-6 && g < 400; v += sub, g++) {
        const r = Number(v.toPrecision(12));
        const isMaj = Math.abs(r / step - Math.round(r / step)) < 1e-6;
        const isMid = !isMaj && Math.abs((2 * r) / step - Math.round((2 * r) / step)) < 1e-6;
        push(r, isMaj ? "major" : isMid ? "mid" : "minor", isMaj, isMaj && Math.abs(r / big - Math.round(r / big)) < 1e-6);
      }
    }
    return out;
  }

  // «этажи»: леденцы, чьи ярлыки или головы налезают, встают выше. items {x, w, dir} или {l, r} → floor
  function floors(items, gap) {
    const span = (it) => (it.l != null ? [it.l, it.r] : it.dir > 0 ? [it.x - 4, it.x + it.w] : [it.x - it.w, it.x + 4]);
    const s = items.slice().sort((a, b) => span(a)[0] - span(b)[0] || (a.order || 0) - (b.order || 0));
    const right = [];
    for (const it of s) {
      const [l, r] = span(it);
      let f = 0;
      while (f < right.length && right[f] > l - gap) f++;
      right[f] = r;
      it.floor = f;
    }
    return right.length;
  }

  /*
   * План раскрытия (доска рисует по нему, телефон по нему же решает, когда показать свои очки — не раньше отвеса).
   * entries — round.entries, res — round.result, len — длина фазы reveal (мс).
   */
  function revealPlan(entries, res, len) {
    const bluffs = entries.filter((e) => e.bluff != null && e.first != null);
    const moves = entries.filter((e) => e.final != null && e.first != null && e.final !== e.first);
    const fresh = entries.filter((e) => e.first == null && e.final != null);
    const plan = { color: 500, bluff: bluffs.length ? 1500 : null, moves: [], plaques: [] };
    let t = bluffs.length ? 2700 : 1600;
    const step = moves.length ? Math.min(750, 2800 / moves.length) : 0;
    for (const e of moves) { plan.moves.push({ pid: e.pid, at: t }); t += step; }
    for (const e of fresh) plan.moves.push({ pid: e.pid, at: t, fresh: true });
    if (fresh.length) t += 400;
    plan.plumb = t + 500;
    const rows = res.rows || {};
    const P = [];
    const fw = (res.firstWin || []).filter((id) => rows[id] && rows[id].first);
    if (fw.length) P.push({ kind: "first", ids: fw, pts: rows[fw[0]].first });
    const finW = (res.finalWin || []).filter((id) => rows[id] && rows[id].final);
    const held = finW.filter((id) => rows[id].held), moved = finW.filter((id) => !rows[id].held);
    if (held.length) P.push({ kind: "held", ids: held, pts: rows[held[0]].final });
    if (moved.length) P.push({ kind: "final", ids: moved, pts: rows[moved[0]].final });
    // по игроку — одна плашка: пересмотр (±30 / Страховка) и Ва-банк вместе
    for (const id of res.order || Object.keys(rows)) {
      const r = rows[id];
      if (!r) continue;
      const parts = [];
      if (r.move > 0) parts.push({ k: "better", pts: r.move });
      else if (r.move < 0) parts.push({ k: "worse", pts: r.move });
      else if (r.insured) parts.push({ k: "insured", pts: 0 });
      if (r.allin) parts.push({ k: "allin", pts: r.total });
      if (parts.length) P.push({ kind: "player", ids: [id], parts, tone: r.move < 0 ? "bad" : r.move > 0 ? "ok" : r.allin ? (r.total < 0 ? "bad" : "ok") : "" });
    }
    const p0 = plan.plumb + 1300;
    const room = Math.max(2000, (len || 12000) - 900 - p0);
    const pstep = P.length ? Math.min(700, room / P.length) : 0;
    P.forEach((p, i) => { p.at = p0 + i * pstep; plan.plaques.push(p); });
    plan.fact = p0 + P.length * pstep + 200;
    plan.end = plan.fact + 300;
    return plan;
  }

  /*
   * Карамельная трость: шкала в красно-белую полоску, подписи под ней; над ней леденцы на «этажах»
   * (голова-спираль цвета игрока, в центре аватар, над головой ярлык с числом); сверху падает радужный
   * леденец-ответ. Всё движение — transform/opacity, размеры берутся из корневого блока и CSS-переменных.
   * opts: { compact } — телефонная версия (мельче, меньше подписей).
   * --tp-up на корне — на сколько пикселей выше корня висит голова ответа (доска ставит её в строку героя).
   */
  class Tape {
    constructor(root, opts) {
      this.root = root;
      this.o = Object.assign({ compact: false }, opts || {});
      this.pins = new Map();
      this.trails = new Map();
      this.q = null;
      this.qKey = "";
      root.classList.add("tp");
      if (this.o.compact) root.classList.add("tp-c");
      root.innerHTML = `<div class="tp-sticks"></div><div class="tp-pins"></div><div class="tp-trails"></div>
        <div class="tp-blade"><div class="tp-ticks"></div></div>
        <div class="tp-plumb" aria-hidden="true"><i class="str"></i><b class="bob"><span class="tag"></span></b></div>`;
      this.$ = (s) => root.querySelector(s);
      this.layer = this.$(".tp-pins");
      // палочки — отдельным слоем под всеми головами и ярлыками (ярлык второго ряда лежит прямо на палочках):
      // у каждого леденца двойник с одной палочкой, классы и стиль копируются с оригинала
      this.slayer = this.$(".tp-sticks");
      this.sticks = new Map();
      this.mo = window.MutationObserver ? new MutationObserver((ms) => { for (const m of ms) this.syncStick(m.target); }) : null;
      this.tlayer = this.$(".tp-trails");
      this.blade = this.$(".tp-blade");
      this.measure();
      // экран мог быть скрыт при создании (размер 0) или поменял размер — пересчитать всё на месте
      if (window.ResizeObserver) new ResizeObserver(() => this.refit()).observe(root);
    }
    refit() {
      const was = this.sig;
      this.measure();
      if (this.sig === was || !this.W || !this.H) return;
      // смена размера — всё встаёт на место сразу, без пружин (иначе палочки на миг отрываются от трости)
      const r = this.root;
      r.classList.add("tp-noanim");
      clearTimeout(this.noanimT);
      this.noanimT = setTimeout(() => r.classList.remove("tp-noanim"), 80);
      if (this.q) this.setQ(this.q, true);
      if (this.lastPins) this.setPins(this.lastPins, { instant: true, keepNames: !!this.lastKeepNames });
      if (this.lastPlumb) this.plumb(this.lastPlumb[0], this.lastPlumb[1], true, this.lastPlumb[2]);
    }
    measure() {
      const r = this.root;
      const cs = getComputedStyle(r);
      const num = (k, d) => { const v = parseFloat(cs.getPropertyValue(k)); return Number.isFinite(v) ? v : d; };
      this.W = r.clientWidth;
      this.H = r.clientHeight;
      this.padL = num("--tp-padl", 40);
      this.padR = num("--tp-padr", 40);
      this.bh = num("--tp-bh", 40);
      this.bottom = num("--tp-bottom", 40);
      this.base = num("--tp-needle", 16);
      this.fh = num("--tp-floor", 92);
      this.headH = num("--tp-headh", 56);
      this.labH = num("--tp-labh", 30);
      this.bladeTop = this.H - this.bh - this.bottom;
      this.tagR = num("--tp-tagr", 0);
      this.ans = num("--ans", 60);
      this.lg = this.o.compact ? 10 : 14; // зазор ярлык—голова: место под наклонную ниточку
      r.style.setProperty("--tp-lg", this.lg + "px"); // место сверху под голову ответа, если она внутри корня
      this.maxFloors = Math.max(1, Math.floor((this.bladeTop - this.base - this.headH - this.labH - 6 - this.tagR) / this.fh) + 1);
      r.style.setProperty("--tp-top", this.bladeTop + "px");
      this.sig = [this.W, this.H].join("x");
    }
    x(t) { return this.padL + Math.max(0, Math.min(1, t)) * (this.W - this.padL - this.padR); }
    setQ(q, force) {
      if (q && (!this.W || !this.H)) this.measure();
      const key = q ? [q.id, q.lo, q.hi, q.scale, wvLang(), this.sig].join("|") : "";
      if (!force && key === this.qKey) return;
      this.qKey = key;
      this.q = q;
      const box = this.$(".tp-ticks");
      if (!q) { box.innerHTML = ""; return; }
      // подписей всего три: минимум слева, максимум справа и одна посередине (у лог-шкалы — середина по логарифму)
      const span = this.W - this.padL - this.padR;
      const mid = q.scale === "log" && q.lo > 0 ? Math.sqrt(q.lo * q.hi) : (q.lo + q.hi) / 2;
      let html = "";
      [[q.lo, 0, "l"], [mid, 0.5, "m"], [q.hi, 1, "r"]].forEach(([v, t, c]) => {
        html += `<b class="tl ${c}" style="left:${(this.padL + t * span).toFixed(1)}px">${escapeHtml(short(v, q, 3))}</b>`;
      });
      box.innerHTML = html;
      // длинные подписи (огромные числа на узкой шкале) налезают — тогда без середины
      const [l, m, r] = box.children;
      if (l && m && r) { const lb = l.getBoundingClientRect(), mb = m.getBoundingClientRect(), rb = r.getBoundingClientRect(); if (mb.width && (mb.left < lb.right + 6 || mb.right > rb.left - 6)) m.remove(); }
    }
    open(on, instant) {
      this.root.classList.toggle("tp-instant", !!instant);
      this.root.classList.toggle("tp-open", !!on);
      if (instant) { void this.root.offsetWidth; this.root.classList.remove("tp-instant"); }
    }
    /*
     * Леденцы: [{key, v, color, avatar, name, text, cls, badge, mine, drop, order, z}] — по key диффом: новые падают сверху,
     * старые переезжают transform'ом. color нет — серый леденец с «?» без имени.
     */
    setPins(list, opts) {
      const o = opts || {};
      const q = this.q;
      if (!q) return;
      if (!this.W || !this.H) this.measure();
      this.lastPins = list;
      this.lastKeepNames = !!o.keepNames; // перерисовка по ResizeObserver не должна прятать имена «Подглядеть»
      const gap = this.o.compact ? 3 : 6;
      // Все леденцы на одном уровне, соседи перекрывают друг друга (этажей больше нет — владелец 05.12).
      // Одинаковые числа — всегда один леденец «×N». Ярлык с числом — у своего всегда, у остальных — пока
      // не налезает на уже поставленные (приоритет: свой, победитель, самая большая толпа, слева направо).
      const byText = new Map();
      list.forEach((p, i) => {
        const k = [p.cls || "", p.badge || "", p.text != null ? p.text : short(p.v, q)].join("|");
        if (byText.has(k)) byText.get(k).members.push(p);
        else byText.set(k, { p, i, members: [p] });
      });
      const groups = [...byText.values()];
      const has = (it, c) => it.el.classList.contains(c);
      let items, cnt;
      // ярлыки не прячем: не влез в ряд — поднимается в следующий, ниточка ведёт к своему леденцу
      // ярлыки не прячем и не громоздим: соседние раздвигаются в стороны в один ряд (наклонная ниточка ведёт
      // к своему леденцу); второй ряд — только если в ширину шкалы не влезают
      const LO = 2, HI = this.W - 2;
      // ответ на шкале — препятствие: ярлыки расходятся по обе стороны от его палочки (а если голова ответа
      // опускается до ярлыков — то и от головы), чтобы ответ не читался чьим-то числом
      const ob = this.lastPlumb && Number.isFinite(tOf(this.lastPlumb[0], q)) ? this.x(tOf(this.lastPlumb[0], q)) : null;
      const ohw = this.plumbWide ? this.ans / 2 + 6 : 6;
      const spread = (row0) => {
        if (ob == null) return spread1(row0, LO, HI);
        let L = row0.filter((it) => it.x < ob), R = row0.filter((it) => it.x >= ob);
        const wsum = (g) => g.reduce((t, it) => t + it.lw + gap, -gap);
        // у края шкалы по одну сторону от ответа может не быть места — тогда все ярлыки по другую
        if (R.length && wsum(R) > HI - ob - ohw && wsum(L) + gap + wsum(R) <= ob - ohw - LO) { L = L.concat(R); R = []; }
        if (L.length && wsum(L) > ob - ohw - LO && wsum(L) + gap + wsum(R) <= HI - ob - ohw) { R = L.concat(R); L = []; }
        const a = spread1(L, LO, ob - ohw);
        const b = spread1(R, ob + ohw, HI);
        return a && b;
      };
      const spread1 = (row, lo, hi) => {
        const blocks = [];
        const place = (b) => {
          let off = 0, sum = 0;
          for (const it of b.its) { sum += it.x - it.lw / 2 - off; off += it.lw + gap; }
          b.start = Math.max(lo, Math.min(hi - b.w, sum / b.its.length));
        };
        for (const it of row) {
          blocks.push({ its: [it], w: it.lw });
          for (;;) {
            const b = blocks[blocks.length - 1];
            place(b);
            const pb = blocks[blocks.length - 2];
            if (!pb || pb.start + pb.w + gap <= b.start) break;
            pb.its = pb.its.concat(b.its); pb.w += gap + b.w; blocks.pop();
          }
        }
        for (const b of blocks) { let off = 0; for (const it of b.its) { it.lx = b.start + off - it.x; off += it.lw + gap; } }
        return !row.length || row.reduce((s, it) => s + it.lw + gap, -gap) <= hi - lo;
      };
      const fits = (n) => this.bladeTop - this.headH - this.labH - this.lg - 2 - this.tagR - (n >= 2 ? this.lg + this.labH + 6 : this.base) >= Math.max(0, n - 2) * (this.labH + (this.o.compact ? 3 : 5));
      const layout = () => {
        items = this.buildPins(groups, q);
        const its = items;
        cnt = (it) => groups[its.indexOf(it)].members.length;
        const byX = items.slice().sort((x, y) => x.x - y.x);
        const mi = Math.max(0, byX.findIndex((it) => has(it, "mine")));
        let n = 1;
        for (; n <= 4; n++) {
          const rows = Array.from({ length: n }, () => []);
          byX.forEach((it, i) => { it.lrow = (((i - mi) % n) + n) % n; rows[it.lrow].push(it); });
          const ok = rows.map(spread).every(Boolean);
          // доска: ярлык, уехавший от своего леденца дальше ~2 своих ширин, — лучше во второй ряд, чем далеко вбок
          const far = !this.o.compact && n < 3 && items.some((it) => Math.abs(it.lx + it.lw / 2) > 2 * it.lw + 24) && fits(n + 1);
          if ((ok && !far) || n === 4) break;
        }
        for (const it of items) { it.floor = 0; it.el.classList.remove("nolab"); }
        return n;
      };
      let nrow = layout();
      // рядов не хватает высоты (iPhone SE, «Передумать») — леденцы и ярлыки мельче, до конца вопроса
      if (!fits(nrow) && !this.dense) { this.dense = true; this.root.classList.add("tp-dense"); this.measure(); nrow = layout(); }
      if (!fits(nrow) && !this.tiny) { this.tiny = true; this.root.classList.add("tp-tiny"); this.measure(); nrow = layout(); }
      // порядок наложения: свой сверху, потом с ярлыком, потом толпы
      for (const it of items) it.zs = (has(it, "mine") ? 40 : 0) + (has(it, "win") ? 20 : 0) + (has(it, "nolab") ? 0 : 10) + Math.min(9, cnt(it));
      this.placePins(items, o);
    }
    syncStick(el) {
      const st = this.sticks && this.sticks.get(el);
      if (!st) return;
      const c = el.className + " stk";
      if (st.className !== c) st.className = c;
      if (st.style.cssText !== el.style.cssText) st.style.cssText = el.style.cssText;
    }
    dropStick(el) { const st = this.sticks.get(el); if (st) { st.remove(); this.sticks.delete(el); } }
    // положение группы на шкале: одиночка — своё число, слитые соседи — середина
    tOfGroup(g, q) {
      if (g.members.length === 1 || !g.range) return tOf(g.p.v, q);
      const ts = g.members.map((m) => tOf(m.v, q)).filter(Number.isFinite);
      return (Math.min(...ts) + Math.max(...ts)) / 2;
    }
    // группа → один леденец: свой (или цветной) главный, у ярлыка «×N», имена через запятую, у слитых соседей «от–до»
    groupPin(g, q) {
      const ms = g.members;
      if (ms.length === 1) return g.p;
      const rep = ms.find((m) => m.mine) || ms.find((m) => m.color) || g.p;
      const names = ms.filter((m) => m.name).map((m) => m.name);
      const pin = Object.assign({}, rep, {
        name: names.length ? names.join(", ") : "",
        avs: ms.filter((m) => m.name).map((m) => m.avatar || "").join(""),
        count: ms.length,
        z: Math.max(...ms.map((m) => m.z || 0)),
        drop: ms.some((m) => m.drop !== false) ? rep.drop : false,
      });
      if (g.range) {
        const vs = ms.map((m) => m.v).filter((v) => Number.isFinite(tOf(v, q))).sort((a, b) => tOf(a, q) - tOf(b, q));
        const lo = short(vs[0], q), hi = short(vs[vs.length - 1], q);
        // с минусами «−113–−111» читается как одно число — тогда через «…»
        pin.text = lo === hi ? lo : /^[−-]/.test(hi) ? lo + "…" + hi : lo + "–" + hi;
        pin.t = this.tOfGroup(g, q);
      }
      return pin;
    }
    // создать/обновить элементы под группы, лишние убрать; вернуть items с размерами для этажей
    buildPins(groups, q) {
      const keep = new Set();
      const items = [];
      groups.forEach((g) => {
        const p = this.groupPin(g, q);
        const i = g.i;
        keep.add(p.key);
        let el = this.pins.get(p.key);
        let fresh = false;
        if (!el) {
          el = document.createElement("div");
          el.className = "pin";
          el.innerHTML = `<span class="pw"><i class="nd"></i><b class="hd"><i class="hv"></i></b><span class="fl"><em class="nm"></em><span class="vl"></span><i class="bd"></i><i class="ct"></i></span></span>`;
          this.layer.appendChild(el);
          this.pins.set(p.key, el);
          const st = document.createElement("div");
          st.innerHTML = `<span class="pw"><i class="nd"></i></span>`;
          this.slayer.appendChild(st);
          this.sticks.set(el, st);
          if (this.mo) this.mo.observe(el, { attributes: true, attributeFilter: ["class", "style"] });
          fresh = true;
        }
        // на телефоне вместо имён — аватарки (имя «Константин…» съедало всю ширину шкалы); своё — без подписи
        const avs = this.o.compact && p.name ? (p.mine ? "" : p.avs || p.avatar || "") : null;
        const avN = avs ? (typeof Intl !== "undefined" && Intl.Segmenter ? [...new Intl.Segmenter().segment(avs)].map((x) => x.segment) : [...avs]) : [];
        const ct = el.querySelector(".ct");
        const ctxt = p.count > 1 && !(avN.length && p.count <= 3) ? "×" + p.count : "";
        if (ct && ct.textContent !== ctxt) ct.textContent = ctxt;
        const t = p.t != null ? p.t : tOf(p.v, q);
        const over = t < 0 ? -1 : t > 1 ? 1 : 0;
        const x = this.x(Number.isFinite(t) ? t : 0);
        const txt = (over < 0 ? "◀ " : "") + (p.text != null ? p.text : short(p.v, q)) + (over > 0 ? " ▶" : "");
        const vl = el.querySelector(".vl");
        if (vl.textContent !== txt) vl.textContent = txt;
        const nm = el.querySelector(".nm");
        const name = avs != null ? avN.slice(0, 3).join("") : p.name || "";
        if (nm.textContent !== name) nm.textContent = name;
        const hv = el.querySelector(".hv");
        const face = p.avatar || (p.color ? "" : "?");
        if (hv.textContent !== face) hv.textContent = face;
        const bd = el.querySelector(".bd");
        if (bd.textContent !== (p.badge || "")) bd.textContent = p.badge || "";
        el.className = "pin" + (p.color ? " col" : " grey") + (p.cls ? " " + p.cls : "") + (p.mine ? " mine" : "") + (name ? " named" : "") + (over ? " over" : "") + (el.classList.contains("in") ? " in" : "");
        if (p.color) el.style.setProperty("--pc", p.color); else el.style.removeProperty("--pc");
        items.push({ el, x, order: p.order != null ? p.order : i, fresh: fresh && p.drop !== false, key: p.key, z: p.z || 0 });
      });
      for (const [k, el] of this.pins) if (!keep.has(k)) { el.remove(); this.pins.delete(k); this.dropStick(el); }
      for (const el of this.pins.values()) this.syncStick(el);
      // ярлык по центру над головой, но не за краями шкалы; занятый отрезок — голова ∪ ярлык
      for (const it of items) {
        const w = it.el.querySelector(".fl").offsetWidth || 40;
        const lx = Math.max(2 - it.x, Math.min(this.W - 2 - it.x - w, -w / 2));
        it.lx = lx;
        it.lw = w;
        const hw = this.headH / 2;
        it.l = it.x + Math.min(lx, -hw);
        it.r = it.x + Math.max(lx + w, hw);
      }
      return items;
    }
    placePins(items, o) {
      let dropI = 0;
      // одна высота палочки на всех: примерно половина свободного места над шкалой (леденцы, а не пеньки).
      // Ряды ярлыков: 0 — над головами, 1 — ПОД головами, поверх палочек (палочку видеть незачем),
      // 2 и дальше — снова над, выше нулевого. Палочка не короче, чем нужно нижнему ряду.
      const step = this.labH + (this.o.compact ? 3 : 5);
      const above = (k) => (k === 0 ? 0 : k === 1 ? -1 : k - 1);
      const n = items.reduce((m, it) => Math.max(m, (it.lrow || 0) + 1), 1);
      let nAbove = n >= 2 ? n - 1 : 1;
      const needNh = n >= 2 ? this.lg + this.labH + 6 : this.base;
      const free = this.bladeTop - this.headH - this.labH - this.lg - 2 - this.tagR;
      const nh = Math.max(needNh, Math.min(free * 0.7, this.base + this.fh * 2, free - (nAbove - 1) * step));
      // совсем не влезает (крошечная шкала) — верхним рядам нет места: прячем их ярлыки, кроме своего
      const maxRow = Math.max(0, Math.floor((free - nh) / step));
      for (const it of items) if (above(it.lrow || 0) > maxRow && !it.el.classList.contains("mine")) it.el.classList.add("nolab");
      nAbove = Math.min(nAbove, maxRow + 1);
      // ответ-леденец висит не под потолком, а чуть выше ярлыков леденцов (палочка короче)
      const r = this.root, cs = getComputedStyle(r), px = (nm, d) => { const v = parseFloat(cs.getPropertyValue(nm)); return Number.isFinite(v) ? v : d; };
      const up = px("--tp-up", 0), ans = px("--ans", 60);
      const want = this.bladeTop - nh - this.headH - this.labH - this.lg - (nAbove - 1) * step - ans - 12;
      const pd = Math.max(0, want + up);
      r.style.setProperty("--tp-pd", pd.toFixed(1) + "px");
      // голове ответа не хватило места над ярлыками — ярлыки обходят и голову (один раз, без качелей)
      const labTop = this.bladeTop - nh - this.headH - this.lg - (nAbove - 1) * step - this.labH;
      if (this.lastPlumb && !this.plumbWide && pd - up + ans > labTop - 4) {
        this.plumbWide = true;
        return this.setPins(this.lastPins, Object.assign({}, o, { instant: true }));
      }
      for (const it of items) {
        it.el.style.setProperty("--nh", nh + "px");
        it.el.style.setProperty("--lx", it.lx.toFixed(1) + "px");
        const k = above(it.lrow || 0), below = k < 0;
        const lf = below ? 0 : Math.min(k, maxRow) * step;
        it.el.style.setProperty("--lf", lf + "px");
        it.el.classList.toggle("below", below);
        // ниточка: от края ярлыка, ближнего к голове, к макушке (сверху) или к низу головы (снизу)
        const ax = Math.max(6, Math.min(it.lw - 6, -it.lx)), dx = -it.lx - ax, g = this.lg + lf;
        it.el.style.setProperty("--tx", ax.toFixed(1) + "px");
        it.el.style.setProperty("--tl", Math.hypot(dx, g).toFixed(1) + "px");
        it.el.style.setProperty("--ta", ((below ? 1 : -1) * Math.atan2(dx, g) * 180 / Math.PI).toFixed(1) + "deg");
        it.el.style.zIndex = String(10 + (it.zs || 0) + Math.min(3, it.z || 0));
        it.el.style.transform = `translate3d(${it.x.toFixed(1)}px,0,0)`;
        if (it.fresh) {
          it.el.classList.remove("in");
          const delay = o.stagger ? dropI++ * o.stagger : 0;
          it.el.style.setProperty("--dd", delay + "ms");
          if (o.instant) it.el.classList.add("in");
          else requestAnimationFrame(() => requestAnimationFrame(() => it.el.classList.add("in")));
          if (o.onDrop && !o.instant) o.onDrop(delay);
        } else it.el.classList.add("in");
        this.syncStick(it.el);
      }
    }
    // след передумавшего больше не рисуется (лишний шум на раскрытии); API оставлен
    setTrails(list) { this.lastTrails = list; }
    clear() {
      for (const el of this.pins.values()) { el.remove(); this.dropStick(el); }
      this.pins.clear();
      this.lastPins = null;
      if (this.dense) { this.dense = false; this.root.classList.remove("tp-dense"); this.measure(); }
      if (this.noNames) { this.noNames = false; this.root.classList.remove("tp-nonames"); }
      if (this.tiny) { this.tiny = false; this.root.classList.remove("tp-tiny"); this.measure(); }
      this.setTrails([]);
      this.plumb(null);
    }
    // ответ: v = null — убрать; label — число, unit — подпись под ним; instant — без падения
    plumb(v, label, instant, unit) {
      const pl = this.$(".tp-plumb");
      const prevV = this.lastPlumb ? this.lastPlumb[0] : null;
      this.lastPlumb = v == null ? null : [v, label, unit];
      if (v == null) this.plumbWide = false;
      if (v !== prevV && this.lastPins) this.setPins(this.lastPins, { instant: true, keepNames: !!this.lastKeepNames });
      if (v == null || !this.q) { pl.classList.remove("on", "drop"); return; }
      const t = tOf(v, this.q);
      pl.style.transform = `translate3d(${this.x(t).toFixed(1)}px,0,0)`;
      const tag = pl.querySelector(".tag");
      // «31,722 тыс» + «км²» → крупно число, а словесный хвост уходит в мелкую строку к единице
      let big = String(label || ""), sub = unit || "";
      const m = big.match(/^(.*\d)\s+(\p{L}[\p{L}.]*)$/u);
      if (m) { big = m[1]; sub = m[2] + (sub ? " " + sub : ""); }
      const html = `<span>${escapeHtml(big)}</span>${sub ? `<small>${escapeHtml(sub)}</small>` : ""}`;
      if (tag.innerHTML !== html) {
        tag.innerHTML = html;
        // «млн шт.» в кружок не влезает («мл…») — оставляем множитель, единица и так есть в вопросе
        const sm = tag.querySelector("small");
        if (m && unit && sm && sm.scrollWidth > sm.clientWidth + 1) sm.textContent = m[2];
        // число вписывается в белый центр по реальной ширине (у этого шрифта цифры широкие: «4400» по счёту букв вылезало)
        tag.firstChild.style.fontSize = `calc(var(--ans) * ${ansFontK(big, tag).toFixed(3)})`;
      }
      if (instant) { pl.classList.add("on", "drop", "instant"); void pl.offsetWidth; pl.classList.remove("instant"); return; }
      if (pl.classList.contains("drop")) return;
      pl.classList.add("on");
      requestAnimationFrame(() => requestAnimationFrame(() => pl.classList.add("drop")));
    }
  }

  return { isBig, plain, short, withUnit, full, parse, MULTS, multsFor, multLabel, tOf, ticks, floors, revealPlan, Tape };
})();
