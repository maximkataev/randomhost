/* Общий код «Айфилю» для пульта (ifeel.html) и доски (ifeel-board.html):
   транспорт до сервера, часы сервера, звуки, очередь действий с id, мелкие помощники.
   Транспорт и часы перенесены из crowd-shared.js (а туда — из wave, fibs, bomb, roulette, auction): там подробная история решений. */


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
    // карточка встала на место: короткий «щелчок» с высотой по месту (1-е — выше)
    place(k) { tone(880 - 90 * (k || 0), 760 - 90 * (k || 0), 0, 0.06, "triangle", 0.12); },
    unplace() { tone(400, 260, 0, 0.08, "triangle", 0.08); },
    // «Готово» / ответ ушёл
    lock() { tone(180, 90, 0, 0.09, "square", 0.16); hiss(0, 0.05, 0.3, "highpass", 4000, 0.7, 0.001); },
    // барабанная дробь раскрытия: dur секунд
    drum(dur) { const n = Math.round((dur || 1) * 18); for (let i = 0; i < n; i++) hiss(i / 18, 0.04, 0.08 + 0.12 * (i / n), "bandpass", 1800, 1.4, 0.002); },
    // карточка раскрыта: k — место (0 — первое)
    flip(k) { tone(520 + 60 * (4 - (k || 0)), 420, 0, 0.12, "sine", 0.18); hiss(0, 0.06, 0.12, "highpass", 3000, 0.7, 0.002); },
    hit() { [659, 988].forEach((f, i) => tone(f, f, i * 0.07, 0.16, "triangle", 0.16)); },
    miss() { tone(260, 200, 0, 0.22, "sawtooth", 0.08); },
    whoosh() { hiss(0, 0.35, 0.16, "bandpass", 900, 0.8, 0.08); },
    thud() { tone(120, 50, 0, 0.3, "sine", 0.45); hiss(0, 0.12, 0.2, "lowpass", 500, 0.7, 0.002); },
    win() { [523, 659, 784, 1046].forEach((f, i) => tone(f, f, i * 0.07, 0.2, "triangle", 0.16)); },
    womp() { tone(330, 300, 0, 0.2, "sawtooth", 0.1); tone(250, 170, 0.22, 0.45, "sawtooth", 0.12); },
    fanfare() { [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, f, i * 0.1, 0.18, "triangle", 0.16)); },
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
      fetch("/ifeel/api/msg", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sid, msg }) })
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
      const res = await timedFetch(`/ifeel/api/session?r=${encodeURIComponent(code)}`, 15000);
      if (res.status === 404 && onGone) { closed = true; stopBeat(); polling = false; onGone(); return; }
      if (!res.ok) throw new Error("session " + res.status);
      const data = await res.json();
      if (closed) return;
      sid = data.sid; opened = true; startBeat(); if (onOpen) onOpen();
      for (const m of data.messages) deliver(m);
      while (!closed && sid) {
        const r = await timedFetch(`/ifeel/api/poll?sid=${sid}`, BM_POLL_FETCH_MS);
        if (r.status === 410) throw new Error("session gone");
        if (!r.ok) { await new Promise((z) => setTimeout(z, 1500)); continue; }
        const body = await r.json();
        for (const m of body.messages) deliver(m);
      }
    } catch (e) { if (!closed) { sid = null; polling = false; fireClose(); } }
  }
  if (wvWsBroken || typeof WebSocket !== "function") { startPolling(); return api; }
  try {
    ws = new WebSocket(`${proto}://${location.host}/ifeel/ws?r=${encodeURIComponent(code)}`);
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

// Потолок возраста действия в очереди (MP.sendQueue): 90 с, ответ на вопрос — 20 с (вопрос дольше не живёт).
// Актуальность решает keep(m) страницы (фаза, ход, вопрос), а потолок только страхует от залежавшегося.
const WV_QUEUE_CEILING_MS = { "*": 90000, answer: 20000 };
// Действия, которые нельзя терять тихо: если сокет «открыт», но от сервера > 8 с ни слова — это ложная связь
const WV_SENSITIVE = { pick: 1, cards: 1, rank: 1, veto: 1, answer: 1 };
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
    replace: ["pick", "avatar"], // последнее значение заменяет прежнее, а не копится рядом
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
// победители: все с наибольшим счётом (ничья — победу делят, §7)
function wvWinners(list) {
  if (!list.length) return [];
  const top = Math.max.apply(null, list.map((x) => x.score));
  return list.filter((x) => x.score === top);
}

// шаблон с HTML-вставками: текст словаря экранируется, а значения vars вставляются как есть (их экранирует вызывающий)
function wvTplHtml(key, vars) {
  return String(wvT(key)).split(/(\{\w+\})/).map((part) => {
    const m = part.match(/^\{(\w+)\}$/);
    return m && vars && m[1] in vars ? String(vars[m[1]]) : escapeHtml(part);
  }).join("");
}

// ---------- вопросы хода (§5, решение владельца 18.10) ----------
// В1 — пара соседних мест мишени, В2 — «что на N-м месте» (N из 1..5), В3 — тройка. "first"/"last" — вопросы до 18.10.
const wvPlaceOf = (q) => (!q ? null : q.kind === "place" ? q.n : q.kind === "first" ? 1 : q.kind === "last" ? 5 : null);
// порядковое числительное места: form "nom" (3-е место / 3rd / 3η), "gen" (вместо 3-го), "loc" (на 3-м месте)
function wvOrd(n, form) {
  const l = wvLang();
  if (l === "en") return n + (n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th");
  if (l === "el") return n + "η";
  return n + (form === "gen" ? "-го" : form === "loc" ? "-м" : "-е");
}
// чип места в вопросе: полоса тепловизора этого места, чтобы «на 3-е место» бросалось в глаза
const wvPlaceChip = (n) => `<span class="qplace hb${n}">${escapeHtml(wvOrd(n, "nom"))}</span>`;
// текст вопроса HTML: карточки в вопросе пишутся текстом, номер места — чипом
function wvQuestionHtml(q, set, tname) {
  const card = (i) => `<span class="qc">${escapeHtml(set.items[i].t)}</span>`;
  const name = escapeHtml(tname);
  if (q.kind === "pair") return wvTplHtml("q1", { name, a: card(q.a), b: card(q.b) });
  const n = wvPlaceOf(q);
  if (n != null) return wvTplHtml("q2", { name, place: wvPlaceChip(n) });
  return wvTplHtml("q3", { name });
}
// короткая подпись вопроса в списке (HTML)
function wvQuestionShort(q) {
  const n = wvPlaceOf(q);
  if (q.kind === "pair") return escapeHtml(wvT("q1s"));
  if (n != null) return wvTplHtml("q2s", { place: escapeHtml(wvOrd(n, "nom")) });
  return escapeHtml(wvT("q3s"));
}
// пояснение очков за вопрос: «рядом: 3-е место вместо 2-го, +100», «одна пара не та, +200». Ключи ex_* — в словаре страницы
function wvExplain(q, v, order, pts) {
  if (v == null) return wvTpl("ex_none", {});
  const pos = (x) => order.indexOf(x) + 1;
  if (q.kind === "pair") return wvTpl(pts > 0 ? "ex_pair_ok" : "ex_pair_no", { pts });
  const want = wvPlaceOf(q);
  if (want != null) {
    const got = pos(v), d = Math.abs(got - want);
    return wvTpl(d === 0 ? "ex_exact" : d === 1 ? "ex_near" : "ex_far", { pts, got: wvOrd(got, "nom"), want: wvOrd(want, "gen") });
  }
  let k = 0;
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) if (pos(v[i]) > pos(v[j])) k++;
  return wvTpl("ex_tri" + k, { pts });
}

// ---------- тепловизор: место → полоса и «температура» ----------
// 1-е место раскалено, 5-е холодное; 36,6° посередине — нормальная температура тела.
const WV_DEGS = [41.2, 38.7, 36.6, 33.1, 28.4];
const wvHeat = (place) => "hb" + Math.max(1, Math.min(5, place | 0));
const wvDeg = (place) => {
  const d = WV_DEGS[Math.max(1, Math.min(5, place | 0)) - 1].toFixed(1);
  return (wvLang() === "en" ? d : d.replace(".", ",")) + "°";
};
const wvDegUnknown = () => (wvLang() === "en" ? "??.?°" : "??,?°");

/*
 * Действия с id (потерянные тапы на телефоне, память «phone-button-lost-taps»): каждое действие получает aid,
 * кнопка горит «ушло», пока сервер не ответит ack/rejected с тем же aid. Нет ответа за WV_ACK_MS — ожидание снимается
 * (onTimeout: страница перерисовывает кнопки и просит нажать ещё раз). Сервер идемпотентен по aid: повтор того же действия
 * после переподключения применится один раз.
 */
const WV_ACK_MS = 7000;
function wvActions({ send, onSettle, onTimeout }) {
  let n = 0;
  const pending = new Map(); // aid → {msg, at}
  const settle = (aid, ok, m) => {
    const p = pending.get(aid);
    if (!p) return;
    pending.delete(aid);
    if (onSettle) onSettle(p.msg, ok, m);
  };
  setInterval(() => {
    const t = Date.now();
    for (const [aid, p] of pending) if (t - p.at > WV_ACK_MS) { pending.delete(aid); if (onTimeout) onTimeout(p.msg); }
  }, 1000);
  return {
    // отправить действие; вернёт aid
    act(msg) {
      const aid = Date.now().toString(36) + "-" + (++n).toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36);
      msg.aid = aid;
      pending.set(aid, { msg, at: Date.now() });
      send(msg);
      return aid;
    },
    // ответ сервера: ack / rejected с aid
    handle(m) {
      if (!m || !m.aid) return false;
      if (m.type === "ack") { settle(m.aid, true, m); return false; }
      if (m.type === "rejected") { settle(m.aid, false, m); return false; }
      return false;
    },
    // действие не дошло (очередь выбросила): ожидание снимаем сразу
    drop(msg) { if (msg && msg.aid) settle(msg.aid, false, { reason: "dropped" }); },
    // ждёт ли подтверждения действие этого типа (и, если дан, с этим признаком)
    waiting(type, pred) { for (const p of pending.values()) if (p.msg.type === type && (!pred || pred(p.msg))) return true; return false; },
    clear() { pending.clear(); },
  };
}
