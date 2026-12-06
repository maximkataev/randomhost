"use strict";

/*
 * Сервер «Айфилю»: HTTP (создание комнаты, health, long-poll) + WebSocket (игра). docs/ifeel-spec.md §10.
 * Скелет перенесён из crowd/server.js (а туда — из wave, fibs, quip, bomb, roulette и auction): комнаты, токены, грация офлайна,
 * лимиты, дамп, poll-транспорт работают так же и по тем же причинам (подробности — в комментариях там).
 * Тайна сервера — порядок мишени до раскрытия хода: он живёт только в состоянии комнаты
 * и в дампе на диске; снимки для клиентов собирает game.snapshot, который его не отдаёт.
 * Действия игрока несут aid (id действия): повтор с тем же aid после переподключения — «ack» без второго применения.
 *
 * Запуск:  node server.js            (порт PORT, по умолчанию 4100)
 * Разработка: NODE_ENV=development STATIC=.. node server.js — статика сайта с того же origin.
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const { WebSocketServer } = require("ws");
const { roomCode } = require("../lib/codes");
const { clientIp, rateOk: netRateOk, send } = require("../lib/net");
const { Game, clampSettings, cleanName, nameKey, NAME_MAX } = require("./game");
const names = require("../lib/names");
const seats = require("../lib/seats");
const CONTENT = require("./content");

const PORT = Number(process.env.PORT || 4100);
const STATIC = process.env.STATIC ? path.resolve(process.env.STATIC) : null;
const DEV = process.env.NODE_ENV === "development";
const DUMP = process.env.DUMP_FILE || path.join(__dirname, "state", "rooms.json");
const ROOM_TTL = Number(process.env.ROOM_TTL_MS || 30 * 60 * 1000);
const SWEEP = Math.min(25000, Math.max(1000, Math.floor(ROOM_TTL / 4)));
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 200);
const MAX_ROOMS_PER_IP = Number(process.env.MAX_ROOMS_PER_IP || 20);
const MAX_SOCKETS_PER_ROOM = Number(process.env.MAX_SOCKETS_PER_ROOM || 100);
const MAX_TOTAL_SOCKETS = Number(process.env.MAX_TOTAL_SOCKETS || 3000);
// с одного адреса — не больше этого во всех комнатах: доска в своей комнате (по hostToken) не анонимна и не истекает,
// и один адрес сотней «досок» в двадцати своих комнатах занимал весь MAX_TOTAL_SOCKETS — сервер вставал для всех
const MAX_SOCKETS_PER_IP = Number(process.env.MAX_SOCKETS_PER_IP || 300);
const EVICT_GRACE_MS = Number(process.env.EVICT_GRACE_MS || 10000);
const OFFLINE_GRACE_MS = Number(process.env.OFFLINE_GRACE_MS || 8000);
const PONG_MISSES = Number(process.env.PONG_MISSES || 3);
// Быстрый пинг только для комнат «в игре» (T-W2-41, crowd-036): общий цикл SWEEP — 25 с × 3 промаха, тихий обрыв
// виден через 25–100 с. Свой цикл: PING_MS (8 с), GAME_PONG_MISSES промахов подряд И не меньше GAME_DEAD_MS тишины
// (≥ 20 с: ложный офлайн по тишине стоил бы игроку раунда). Лобби и итоги этот цикл не трогает.
const PING_MS = Math.max(1000, Number(process.env.PING_MS || 8000));
const GAME_PONG_MISSES = Math.max(1, Number(process.env.GAME_PONG_MISSES || 2));
const GAME_DEAD_MS = Math.max(20000, Number(process.env.GAME_DEAD_MS || 20000));
const SEND_BUFFER_LIMIT = Number(process.env.SEND_BUFFER_LIMIT || 1048576);
const MSG_RATE = Number(process.env.MSG_RATE || 40);
// игровые команды (выбор категории, ответ, вето) — отдельный, более строгий лимит: каждая успешная рассылает снимки всем
const CMD_RATE = Number(process.env.CMD_RATE || 5);
const MAX_ANON_PER_ROOM = Number(process.env.MAX_ANON_PER_ROOM || 30);
// телефон открывает сокет до ввода имени, а вся компания обычно за одним NAT: 10 (как в wave) не хватало на 11–12 игроков
const MAX_ANON_PER_IP = Number(process.env.MAX_ANON_PER_IP || 30);
const ANON_TTL_MS = Number(process.env.ANON_TTL_MS || 30000);
// ожидание подтверждения «Это ты?»: сокет с name_claim живёт CLAIM_WAIT_MS (lib/seats, env CLAIM_WAIT_MS), а не ANON_TTL_MS
const CLAIM_WAIT_MS = seats.CLAIM_WAIT_MS;
// сколько сокет места должен быть закрыт, чтобы по имени место считалось свободным; раньше — «повторите через…»
const CLAIM_GRACE_MS = Number(process.env.CLAIM_GRACE_MS || seats.CLAIM_GRACE_MS);
// фазы с секретами: подхват по имени запрещён всегда (чужой набор, расстановка и ответы не должны достаться тому, кто назвал имя)
const SECRET_PHASES = ["pick", "write", "rank", "tintro", "ask"];
// U-01, класс B: подхват места по имени посреди партии (в несекретных фазах) — только при RULE_U01_CLAIM_IN_GAME=1
const RULE_U01_CLAIM_IN_GAME = process.env.RULE_U01_CLAIM_IN_GAME === "1";
const CLAIMABLE_PHASES = RULE_U01_CLAIM_IN_GAME ? ["lobby", "reveal", "scores", "pause", "finished"] : ["lobby", "finished"];
// аварийный выключатель общего клиента (mp-common.js): hello.mp === false — клиент работает по старому протоколу
const MP_OFF = process.env.MP_OFF === "1";
const POLL_GAP_MS = Number(process.env.POLL_GAP_MS || 12000);
const MAX_MSG_BYTES = 8192;
const LOG = "[ifeel]";

// случайность — криптографическая: наборы, пары и тройки вопросов не должны предсказываться
const rnd = (n) => crypto.randomInt(n);

// ---------- комнаты ----------

const rooms = new Map(); // code → room

// Код комнаты — слово с двумя цифрами: читается вслух и не перебирается (см. guessBlocked)

const newCode = () => roomCode((c) => rooms.has(c));

/*
 * Перебор кодов. Считаем РАЗНЫЕ неверные коды с адреса: один и тот же устаревший код (закрытая вкладка, переподключение
 * по протухшей ссылке) счётчик не раздувает, а за «все запросы подряд» никого не блокируем. Адрес, перебравший
 * GUESS_LIMIT разных кодов за окно, до конца окна не получает комнаты, кроме тех, где его адрес уже был участником
 * (общий NAT: до блокировки в комнату вошёл кто-то с этого адреса — остальным телефонам она открыта).
 * Свой лимитёр, а не lib/net.js: общий считает любые промахи, без различения кодов.
 */
const GUESS_LIMIT = Number(process.env.GUESS_LIMIT || 60);
const GUESS_WINDOW = 10 * 60 * 1000;
const guesses = new Map(); // ip → {since, codes:Set}
function guessBlocked(ip) {
  const g = guesses.get(ip);
  if (!g) return false;
  if (Date.now() - g.since > GUESS_WINDOW) { guesses.delete(ip); return false; }
  return g.codes.size >= GUESS_LIMIT;
}
function guessMissed(ip, code) {
  let g = guesses.get(ip);
  if (!g || Date.now() - g.since > GUESS_WINDOW) { g = { since: Date.now(), codes: new Set() }; guesses.set(ip, g); }
  if (g.codes.size < GUESS_LIMIT + 5) g.codes.add(String(code).slice(0, 24));
  if (guesses.size > 10000) for (const [k, v] of guesses) if (Date.now() - v.since > GUESS_WINDOW) guesses.delete(k);
  if (guesses.size > 50000) for (const k of guesses.keys()) { guesses.delete(k); if (guesses.size <= 40000) break; }
}
function roomFor(req, url) {
  const ip = clientIp(req);
  const code = (url.searchParams.get("r") || "").toUpperCase();
  const room = rooms.get(code);
  if (room) return !guessBlocked(ip) || room.knownIps.has(ip) ? room : null;
  if (!guessBlocked(ip)) guessMissed(ip, code);
  return null;
}

function socketsFrom(ip) {
  let n = 0;
  for (const r of rooms.values()) for (const c of r.sockets) if (c.ip === ip) n++;
  return n;
}

function totalSockets() {
  let n = 0;
  for (const r of rooms.values()) n += r.sockets.size;
  return n;
}

function destroyRoom(room) {
  clearTimeout(room.timer);
  for (const t of room.offlineTimers.values()) clearTimeout(t);
  room.offlineTimers.clear();
  for (const c of room.sockets) {
    try {
      if (c.poll || c.ws.readyState !== 1) { send(c.ws, { type: "error", error: "room_expired" }); c.ws.terminate(); continue; }
      const ws = c.ws;
      const kill = setTimeout(() => { try { ws.terminate(); } catch {} }, 1000);
      ws.send(JSON.stringify({ type: "error", error: "room_expired" }), () => { clearTimeout(kill); try { ws.close(4000, "room_expired"); } catch {} setTimeout(() => { try { ws.terminate(); } catch {} }, 1000).unref(); });
    } catch {}
  }
  for (const [sid, c] of pollClients) if (c.room === room) pollClients.delete(sid);
  rooms.delete(room.code);
}

function evictOldestEmpty(ip) {
  let victim = null;
  const cutoff = now() - EVICT_GRACE_MS;
  for (const r of rooms.values()) {
    if (ip && r.ip !== ip) continue;
    if (![...r.sockets].some((c) => !isAnon(c)) && r.touched < cutoff && (r.game.s.phase === "lobby" || r.game.s.phase === "finished")) {
      if (!victim || r.touched < victim.touched) victim = r;
    }
  }
  if (!victim) return false;
  destroyRoom(victim);
  return true;
}

function revokeOtherTokens(room, playerId, keep) {
  for (const [t, id] of Object.entries(room.tokens)) if (id === playerId && t !== keep) delete room.tokens[t];
}

function pruneTokens(room) {
  const ids = new Set(room.game.s.players.map((p) => p.id));
  for (const [t, id] of Object.entries(room.tokens)) if (!ids.has(id)) delete room.tokens[t];
  // и счётчики обрывов ушедших: иначе цикл join/leave в лобби копил их без конца
  for (const id of room.dropCounts.keys()) if (!ids.has(id)) room.dropCounts.delete(id);
  for (const id of room.aids.keys()) if (!ids.has(id)) room.aids.delete(id);
}

function newRoom({ code, ip = "", hostToken, game, tokens = {}, touched = Date.now(), speed = 1, bans = null }) {
  return {
    code, ip, hostToken, game, tokens,
    // выкинутые ведущим: по ключу имени и токену — до конца жизни комнаты (иначе «кик» не стоил бы ничего)
    bans: { keys: (bans && bans.keys) || [], tokens: (bans && bans.tokens) || [] },
    knownIps: new Set(ip ? [ip] : []),
    sockets: new Set(), // {ws, playerId?, host?}
    offlineTimers: new Map(),
    dropCounts: new Map(),
    aids: new Map(), // playerId → недавние id действий (идемпотентность повторов из очереди телефона)
    closedAt: new Map(), // playerId → когда закрылся последний сокет места (для graceMs подхвата по имени)
    timer: null,
    touched,
    speed,
    skew: 0,
    // speed < 1 (агенты-игроки в разработке): часы комнаты идут медленнее настоящих, иначе первое же действие
    // после реального срока закрывало фазу через tick — таймер ждал, а часы в handle шли по-настоящему
    vBase: Date.now(),
    rBase: Date.now(),
  };
}

function createRoom({ settings = {}, speed = 1, ip = "" } = {}) {
  if (ip) {
    let mine = 0;
    for (const r of rooms.values()) if (r.ip === ip) mine++;
    if (mine >= MAX_ROOMS_PER_IP && !evictOldestEmpty(ip)) throw new Error("too many rooms from this address");
  }
  if (rooms.size >= MAX_ROOMS && !evictOldestEmpty()) throw new Error("too many rooms");
  const code = newCode();
  const room = newRoom({
    code,
    ip,
    hostToken: crypto.randomBytes(12).toString("base64url"),
    game: Game.create({ settings, code, rnd, content: CONTENT }),
    speed: DEV ? Math.max(0.05, Math.min(20, Number(speed) || 1)) : 1, // <1 — замедление для агентов-игроков, только в разработке
  });
  rooms.set(room.code, room);
  return room;
}

// отказ по частоте — не молчком: клиент снимает «ожидание» и показывает прежнее состояние. Не чаще раза в 700 мс на клиента
function notifyRate(client, action, aid) {
  const t = now();
  // с aid — всегда: телефон по нему снимает «ожидание» с конкретной кнопки
  if (!aid && client.rn && t - client.rn < 700) return;
  client.rn = t;
  send(client.ws, { type: "rejected", action, reason: "rate", aid: aid || undefined });
}

function cmdOk(client) {
  const t = now();
  if (!client.cl || t - client.cl.ts >= 1000) client.cl = { ts: t, n: 0 };
  return ++client.cl.n <= CMD_RATE;
}

const rateOk = (client) => netRateOk(client, MSG_RATE);

const now = () => Date.now();
// Часы комнаты: при speed > 1 (только разработка) таймер просыпается раньше и комната «догоняет» дедлайн,
// при speed < 1 — идут медленнее настоящих (см. newRoom)
const clock = (room) => (room.speed < 1 ? room.vBase + (now() - room.rBase) * room.speed : now() + (room.skew || 0));

function schedule(room) {
  clearTimeout(room.timer);
  const at = room.game.nextDeadline();
  if (at == null) return;
  const wait = Math.max(0, (at - clock(room)) / room.speed);
  room.timer = setTimeout(() => {
    try {
      if (room.speed > 1) room.skew += Math.max(0, at - clock(room));
      afterChange(room, room.game.tick(clock(room)));
    } catch (err) {
      console.error(`${LOG} шаг таймера упал:`, err);
    }
  }, wait);
}

let statBlips = 0, statBack = 0, statDrops = 0;

function scheduleOffline(room, playerId, grace = OFFLINE_GRACE_MS) {
  if (!playerId) return;
  if ([...room.sockets].some((c) => c.playerId === playerId)) return;
  if (room.offlineTimers.has(playerId)) return;
  const name = room.game.player(playerId)?.name || playerId;
  const nth = (room.dropCounts.get(playerId) || 0) + 1;
  room.dropCounts.set(playerId, nth);
  statBlips++;
  console.log(`${LOG} ${room.code}: ${name} потерял связь (обрыв №${nth} за партию), ждём ${OFFLINE_GRACE_MS} мс`);
  const t = setTimeout(() => {
    room.offlineTimers.delete(playerId);
    if (!rooms.has(room.code)) return;
    if ([...room.sockets].some((c) => c.playerId === playerId)) return;
    statDrops++;
    console.log(`${LOG} ${room.code}: ${name} не вернулся — offline`);
    // исключение в таймере непойманное — уронило бы процесс со всеми комнатами
    try {
      afterChange(room, [{ type: "offline", playerId }, ...room.game.setOnline(playerId, false, clock(room))]);
    } catch (err) {
      console.error(`${LOG} офлайн-таймер упал:`, err);
    }
  }, grace);
  if (t.unref) t.unref();
  room.offlineTimers.set(playerId, t);
}

function cancelOffline(room, playerId) {
  const t = room.offlineTimers.get(playerId);
  if (!t) return;
  clearTimeout(t);
  room.offlineTimers.delete(playerId);
  statBack++;
}

function afterChange(room, events = []) {
  room.touched = now();
  broadcastState(room);
  for (const e of events) {
    broadcastEvent(room, e);
  }
  schedule(room);
}

/*
 * Снимки: доске — общий вид, телефону — ещё и свой набор, выбор и роль в ходе. Собираем по одному разу на вид, а не на каждый сокет.
 */
function stateFor(room, c, cache) {
  const t = clock(room);
  if (c.host || c.wasHost) return cache.board || (cache.board = JSON.stringify({ type: "state", state: room.game.snapshot(t, "board") }));
  const key = c.playerId || "";
  if (!cache[key]) cache[key] = JSON.stringify({ type: "state", state: room.game.snapshot(t, c.playerId || null) });
  return cache[key];
}

function broadcastState(room) {
  const cache = {};
  for (const c of room.sockets) {
    if (c.ws.readyState !== 1) continue;
    if (!c.poll && c.ws.bufferedAmount > SEND_BUFFER_LIMIT) {
      console.log(`${LOG} ${room.code}: сокет не читает, буфер ${Math.round(c.ws.bufferedAmount / 1024)} КБ — рвём`);
      c.ws.terminate();
      continue;
    }
    c.ws.send(stateFor(room, c, cache));
  }
}

function broadcastEvent(room, e) {
  const data = JSON.stringify({ type: "event", event: e });
  for (const c of room.sockets) if (c.ws.readyState === 1) c.ws.send(data);
}

function sendHello(room, c) {
  const hello = { type: "hello", code: room.code, state: room.game.snapshot(clock(room), c.host ? "board" : c.playerId || null), limits: { name: NAME_MAX } };
  if (MP_OFF) hello.mp = false;
  send(c.ws, hello);
}


// ---------- HTTP ----------

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".woff2": "font/woff2" };

function serveStatic(req, res) {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400); return res.end(); }
  const file = path.join(STATIC, urlPath === "/" ? "index.html" : urlPath);
  // с разделителем: иначе «/../randomhost-old/x» проходил проверку префикса как соседний каталог
  if (!file.startsWith(STATIC + path.sep) || path.basename(file).startsWith(".")) { res.writeHead(404); return res.end(); }
  // дамп комнат (расстановки, токены) и токены play.js лежат в ifeel/state — статикой не отдаём, даже в разработке
  const hidden = [path.join(__dirname, "state"), path.dirname(path.resolve(DUMP))];
  if (hidden.some((d) => file === d || file.startsWith(d + path.sep))) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    const type = MIME[path.extname(file)] || "application/octet-stream";
    if (/text|javascript|json|svg/.test(type) && /\bgzip\b/.test(req.headers["accept-encoding"] || "") && data.length > 1024) {
      return zlib.gzip(data, (e, gz) => {
        if (e) { res.writeHead(200, { "Content-Type": type }); return res.end(data); }
        res.writeHead(200, { "Content-Type": type, "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
        res.end(gz);
      });
    }
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  });
}

function readJson(req) {
  return new Promise((resolve) => {
    let body = "", done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    req.on("data", (c) => { body += c; if (body.length > 10000) { finish({}); req.destroy(); } });
    // Только объект: тело `null` превращало `body.sid` в TypeError в async-обработчике —
    // unhandledRejection и падение процесса со всеми комнатами от одного запроса.
    req.on("end", () => { try { const v = JSON.parse(body || "{}"); finish(v && typeof v === "object" && !Array.isArray(v) ? v : {}); } catch { finish({}); } });
    req.on("error", () => finish({}));
  });
}




// ---------- запасной транспорт: long-polling ----------

const pollClients = new Map(); // sid → client

function openPoll(room, opts = {}) {
  const sid = crypto.randomBytes(12).toString("base64url");
  const shim = {
    readyState: 1,
    queue: [],
    waiter: null,
    bufferedAmount: 0,
    send: (data) => { shim.queue.push(data); if (shim.waiter) { const w = shim.waiter; shim.waiter = null; w(); } },
    ping: () => {},
    terminate: () => closePoll(sid),
  };
  const client = { ws: shim, playerId: null, host: false, poll: true, room, sid, lastSeen: now(), opened: now(), inflight: false, ip: opts.ip || "" };
  room.sockets.add(client);
  pollClients.set(sid, client);
  sendHello(room, client);
  return client;
}

function closePoll(sid) {
  const client = pollClients.get(sid);
  if (!client) return;
  const room = client.room;
  client.ws.readyState = 3;
  room.sockets.delete(client);
  pollClients.delete(sid);
  if (client.ws.waiter) { const w = client.ws.waiter; client.ws.waiter = null; w(); }
  noteClosed(room, client);
  scheduleOffline(room, client.playerId);
}

// последний сокет места закрылся — запоминаем когда: подхват по имени ждёт CLAIM_GRACE_MS
function noteClosed(room, client) {
  const id = client.playerId;
  if (!id) return;
  if ([...room.sockets].some((c) => c !== client && c.playerId === id)) return;
  room.closedAt.set(id, now());
}

const isAnon = (c) => !c.playerId && !c.host && !c.wasHost;
// ждущий подтверждения «Это ты?» — не «пустой» аноним: его не вытесняют и не считают в MAX_ANON (у него свои потолки в lib/seats)
const isFreeAnon = (c) => isAnon(c) && !seats.isPending(c);
// аноним просрочен: обычный — по ANON_TTL_MS с открытия, ждущий подтверждения — по CLAIM_WAIT_MS с name_claim
function anonExpired(c, t) {
  if (!isAnon(c)) return false;
  if (seats.isPending(c)) return t - c.pendingClaimAt > CLAIM_WAIT_MS;
  return !!c.opened && t - c.opened > ANON_TTL_MS;
}
function anonCount(room, ip) {
  let n = 0;
  for (const c of room.sockets) if (isFreeAnon(c) && (ip === undefined || c.ip === ip)) n++;
  return n;
}
// Место анониму освобождаем, вытесняя самого давнего анонимного сокета: 30 «пустых» соединений с одного адреса
// не запирают комнату от доски и вернувшихся игроков (они проходят первыми), а общее число анонимов по-прежнему ограничено.
function evictAnon(room, ip) {
  let victim = null;
  for (const c of room.sockets) if (isFreeAnon(c) && (ip === undefined || c.ip === ip) && (!victim || (c.opened || 0) < (victim.opened || 0))) victim = c;
  if (!victim) return false;
  room.sockets.delete(victim);
  if (victim.poll) closePoll(victim.sid);
  else { try { victim.ws.terminate(); } catch {} }
  return true;
}
// токен хозяина (h) или игрока (t) в адресе: такое соединение не анонимно и лимит анонимов его не касается
function authedQuery(room, url) {
  const h = url.searchParams.get("h"), t = url.searchParams.get("t");
  return !!((h && h === room.hostToken) || (t && room.tokens[t]));
}
function roomHasSpace(room, ip, authed = false) {
  if (room.sockets.size >= MAX_SOCKETS_PER_ROOM || totalSockets() >= MAX_TOTAL_SOCKETS) return false;
  if (ip && socketsFrom(ip) >= MAX_SOCKETS_PER_IP) return false;
  if (authed) return true;
  if (anonCount(room) >= MAX_ANON_PER_ROOM && !(ip && evictAnon(room, ip)) && !evictAnon(room)) return false;
  if (ip && anonCount(room, ip) >= MAX_ANON_PER_IP && !evictAnon(room, ip)) return false;
  return true;
}
function noteKnown(room, ip) {
  if (ip && room.knownIps.size < 64) room.knownIps.add(ip);
}

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (url.pathname === "/ifeel/api/session") {
    const room = roomFor(req, url);
    if (!room) return json(404, { error: "no such room" });
    const ip = clientIp(req);
    if (!roomHasSpace(room, ip, authedQuery(room, url))) return json(503, { error: "busy" });
    noteKnown(room, ip);
    const client = openPoll(room, { ip });
    const first = client.ws.queue.splice(0);
    return json(200, { sid: client.sid, messages: first.map((d) => JSON.parse(d)) });
  }
  if (url.pathname === "/ifeel/api/poll") {
    const client = pollClients.get(String(url.searchParams.get("sid") || ""));
    if (!client) return json(410, { error: "session gone" });
    if (!rateOk(client)) return json(429, { error: "slow down" });
    client.lastSeen = now();
    // один висящий запрос на сессию: новый закрывает прежний (иначе 300 запросов на один sid держали 300 таймеров)
    if (client.ws.waiter) client.ws.waiter();
    const flush = () => { client.inflight = false; client.lastSeen = now(); json(200, { messages: client.ws.queue.splice(0).map((d) => JSON.parse(d)) }); };
    if (client.ws.queue.length) return flush();
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(t); client.ws.waiter = null; flush(); };
    const t = setTimeout(finish, 20000);
    client.ws.waiter = finish;
    client.inflight = true;
    res.on("close", () => {
      if (done) return;
      done = true; clearTimeout(t); client.inflight = false; client.lastSeen = now();
      if (client.ws.waiter === finish) client.ws.waiter = null;
    });
    return;
  }
  if (url.pathname === "/ifeel/api/msg" && req.method === "POST") {
    const body = await readJson(req);
    const client = pollClients.get(String(body.sid || ""));
    if (!client) return json(410, { error: "session gone" });
    if (!rateOk(client)) return json(429, { error: "slow down" });
    try { handle(client.room, client, body.msg || {}); } catch (err) { send(client.ws, { type: "error", error: err.message }); }
    return json(200, { ok: true });
  }
  if (url.pathname === "/ifeel/api/health") return json(200, { ok: true, rooms: rooms.size });
  if (url.pathname === "/ifeel/api/rooms" && req.method === "POST") {
    const body = await readJson(req);
    try {
      const room = createRoom({ settings: body.settings, speed: body.speed, ip: clientIp(req) });
      return json(200, { code: room.code, hostToken: room.hostToken });
    } catch (err) {
      // внутренние тексты ошибок клиенту не отдаём: только известные причины отказа
      if (/^too many rooms/.test(err.message)) return json(400, { error: err.message });
      console.error(`${LOG} создание комнаты не удалось:`, err);
      return json(400, { error: "bad request" });
    }
  }
  if (STATIC && req.method === "GET") return serveStatic(req, res);
  res.writeHead(404);
  res.end();
}

// Любая ошибка в обработке запроса — 500 этому запросу, а не падение процесса со всеми комнатами
const server = http.createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch (err) {
    console.error(`${LOG} запрос ${req.method} ${String(req.url).slice(0, 80)} упал:`, err);
    try { if (!res.headersSent) res.writeHead(500); res.end(); } catch {}
  }
});

// ---------- WebSocket ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG_BYTES, perMessageDeflate: false });

server.on("upgrade", (req, socket, head) => {
  let url;
  // кривой адрес («//%5B/../ifeel/ws» nginx нормализует и пропускает как есть) — new URL бросает,
  // а исключение в обработчике upgrade непойманное и роняет процесс со всеми комнатами
  try { url = new URL(req.url, "http://x"); } catch { return socket.destroy(); }
  if (url.pathname !== "/ifeel/ws") return socket.destroy();
  const room = roomFor(req, url);
  if (!room) { socket.write("HTTP/1.1 404 Not Found\r\n\r\n"); return socket.destroy(); }
  const ip = clientIp(req);
  if (!roomHasSpace(room, ip, authedQuery(room, url))) {
    socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    return socket.destroy();
  }
  noteKnown(room, ip);
  wss.handleUpgrade(req, socket, head, (ws) => onConnection(room, ws, { ip }));
});

function onConnection(room, ws, opts = {}) {
  const client = { ws, playerId: null, host: false, misses: 0, gameMisses: 0, alive: now(), ip: opts.ip || "", opened: now() };
  room.sockets.add(client);
  ws.on("pong", () => { client.misses = 0; client.gameMisses = 0; client.alive = now(); });
  sendHello(room, client);
  ws.on("message", (raw) => {
    client.alive = now(); // любое сообщение — признак жизни (приложение шлёт свой ping раз в 5 с)
    client.gameMisses = 0;
    if (!rateOk(client)) return notifyRate(client, "flood");
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    try { handle(room, client, msg); } catch (err) { send(ws, { type: "error", error: err.message }); }
  });
  // Без обработчика ошибка сокета (например, сообщение больше maxPayload) становится непойманной
  // и роняет процесс со всеми комнатами. Рвём только этот сокет — close ниже уберёт его из комнаты.
  ws.on("error", (err) => {
    console.log(`${LOG} ${room.code}: ошибка сокета (${err.message}) — рвём`);
    try { ws.terminate(); } catch {}
  });
  ws.on("close", () => {
    room.sockets.delete(client);
    noteClosed(room, client);
    scheduleOffline(room, client.playerId);
  });
}

function handle(room, client, msg) {
  const g = room.game;
  const t = clock(room);
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "ping") return send(client.ws, { type: "pong", t, c: typeof msg.c === "number" ? msg.c : undefined });
  room.touched = now();
  const reply = (obj) => send(client.ws, obj);
  // команда ведущего без токена ведущего — явный отказ только этому сокету (T-W4-15, crowd-043); состояние не меняется, рассылки нет
  const notHost = (action) => reply({ type: "rejected", action, reason: "not_host" });
  const me = client.playerId;
  // Срок наступил, а таймер ещё не проснулся: сначала закрываем фазу, потом действие.
  // Иначе ответ или расстановка, пришедшие после звонка, успели бы проскочить.
  const due = g.tick(t);
  if (due.length) afterChange(room, due);
  // ответ на действие игрока: отказ — только ему (с aid: телефон снимает «ожидание» с кнопки), успех — ack ему и снимки всем
  const aid = aidOf(msg);
  const act = (action, r) => {
    if (!r.ok) return reply({ type: "rejected", action, reason: r.reason, aid: aid || undefined, idx: r.idx });
    if (me) aidNote(room, me, aid);
    if (aid) reply({ type: "ack", action, aid });
    // повторное нажатие той же кнопки ничего не меняет: снимки всем не гоним
    if (r.noop) return undefined;
    return afterChange(room, r.events || []);
  };

  switch (msg.type) {
    case "host": {
      if (msg.token !== room.hostToken) return reply({ type: "error", error: "bad host token" });
      // одна доска на комнату: прежняя становится зрителем и узнаёт об этом
      for (const c of room.sockets) if (c.host && c !== client) { c.host = false; c.wasHost = true; send(c.ws, { type: "host_lost" }); }
      client.host = true;
      client.wasHost = true;
      reply({ type: "host_ok" });
      return sendHello(room, client);
    }
    case "join": {
      if (me && g.player(me) && !g.player(me).left) return reply({ type: "joined", playerId: me, token: client.token, name: g.player(me).name, resumed: true });
      // выкинутый ведущим не возвращается ни по токену, ни под тем же именем
      if ((msg.token && room.bans.tokens.includes(msg.token)) || (msg.name != null && room.bans.keys.includes(nameKey(cleanName(msg.name))))) {
        return reply({ type: "kicked" });
      }
      let playerId = msg.token && room.tokens[msg.token];
      if (playerId && !g.player(playerId)) {
        delete room.tokens[msg.token];
        if (!String(msg.name || "").trim()) return reply({ type: "error", error: "token_gone" });
        playerId = null;
      }
      if (msg.token && !playerId && !String(msg.name || "").trim()) return reply({ type: "error", error: "token_gone" });
      if (playerId && g.player(playerId)?.left) playerId = null;
      let joinName = null, renamed = false, resumed = !!playerId;
      // Вход по имени (токена нет или он не найден). Решение — lib/seats.decideJoin; ключ имени — игровой (кириллица/латиница-двойники).
      if (!playerId) {
        const cleaned = cleanName(msg.name);
        if (!cleaned) return reply({ type: "error", error: "bad_name" });
        const phase = g.s.phase;
        const inGame = phase !== "lobby" && phase !== "finished";
        const key = nameKey(cleaned);
        const live = (id) => [...room.sockets].some((c) => c.playerId === id && c.ws.readyState === 1);
        const takenNow = new Set(g.s.players.filter((p) => !p.left).map((p) => nameKey(p.name)));
        const leftSame = inGame ? g.findLeft(cleaned) : null;
        const tkReply = (d) => reply({ type: "error", error: "name_taken", reason: d.reason, retry: !!d.retry, online: !!d.online });
        let decision = null;
        if (leftSame && !takenNow.has(key)) {
          // вернувшийся ушедший (нажал «Выйти») получает свою запись; в секретных фазах — только с того же сокета:
          // иначе назвавший имя увидел бы чужой набор в своём снимке
          // токен этого места — доказательство владения: набор не утечёт чужому (T-W2-35: вернувшийся призрак)
          const ownToken = !!msg.token && room.tokens[msg.token] === leftSame.id;
          if (SECRET_PHASES.includes(phase) && client.leftId !== leftSame.id && !ownToken) return tkReply({ reason: "secret", retry: true });
          decision = { action: "create", kind: "left" };
        } else {
          decision = seats.decideJoin({
            // classifyJoin сравнивает имена своим ключом; подмена имени игровым ключом сохраняет проверку двойников
            players: g.s.players.map((p) => ({ id: p.id, name: nameKey(p.name), left: p.left })),
            name: key,
            token: null,
            phase,
            claimablePhases: CLAIMABLE_PHASES,
            secretPhases: SECRET_PHASES,
            graceMs: CLAIM_GRACE_MS,
            now: now(),
            hasLiveSocket: live,
            isStale: (id) => { const cs = [...room.sockets].filter((c) => c.playerId === id); return cs.length > 0 && cs.every((c) => (c.misses || 0) >= 2); },
            closedAt: (id) => (room.closedAt.has(id) ? room.closedAt.get(id) : null),
            caps: Array.isArray(msg.caps) ? msg.caps.filter((x) => typeof x === "string").slice(0, 8) : [],
            claim: msg.claim === true,
            fresh: msg.fresh === true,
            max: NAME_MAX,
          });
        }
        if (decision.action === "deny") return reply({ type: "error", error: "bad_name" });
        const place = decision.player ? g.player(decision.player.id) : null;
        if (decision.action === "taken") {
          // лобби/итоги: тёзка получает «Имя (2)»; посреди партии — как раньше «имя занято» (секретные фазы: retry:true — позже пройдёт)
          if (inGame) return tkReply(decision);
          decision = { action: "create", kind: decision.kind };
        }
        if (decision.action === "prompt" || decision.action === "retry") {
          const mp = seats.markPending(client, { sockets: room.sockets, now: now(), ip: client.ip });
          if (!mp.ok) return tkReply({ reason: mp.reason, retry: false });
          if (decision.action === "retry") {
            return reply({ type: "error", error: "name_claim", name: place ? place.name : cleaned, retry: true, retryInMs: decision.retryInMs });
          }
          return reply({ type: "error", error: "name_claim", name: place.name, summary: seats.claimSummary(place, ["score", "avatar", "color"]) });
        }
        if (decision.action === "claim" && place) {
          playerId = place.id;
          resumed = true;
          joinName = place.name;
          const claimToken = crypto.randomBytes(12).toString("base64url");
          room.tokens[claimToken] = playerId;
          msg.token = claimToken;
          revokeOtherTokens(room, playerId, claimToken);
        }
      }
      if (!playerId) {
        // имена уникальны: тёзке дописываем «(N)» (lib/names, U-05), иначе подхват по имени перепутал бы игроков
        const inGame = g.s.phase !== "lobby" && g.s.phase !== "finished";
        const base = cleanName(msg.name);
        const takenKeys = new Set(g.s.players.filter((p) => !p.left).map((p) => nameKey(p.name)));
        const leftBack = inGame && g.findLeft(base) && !takenKeys.has(nameKey(base));
        let name = base;
        if (!leftBack) name = names.nextFreeName(base, (k) => takenKeys.has(nameKey(k)), NAME_MAX) || base;
        // посреди партии тёзку («Я другой») заводим только под правилом U-01; без него — «имя занято», как было
        if (inGame && nameKey(name) !== nameKey(base) && !RULE_U01_CLAIM_IN_GAME) return reply({ type: "error", error: "name_taken", reason: "phase", retry: false, online: false });
        renamed = nameKey(name) !== nameKey(base);
        if (room.bans.keys.includes(nameKey(name))) return reply({ type: "kicked" });
        // вернувшийся ушедший (то же имя посреди партии) получает свою запись, а не новую: записей не прибавляется, лимит не нужен
        const returning = inGame && g.findLeft(name);
        // новый игрок с одного сокета — не чаще раза в 3 с; отказ (идёт раунд) попытку не тратит
        if (!returning && client.newPlayerAt && now() - client.newPlayerAt < 3000) return reply({ type: "rejected", action: "join", reason: "rate" });
        const r = g.addPlayer({ id: "u_" + crypto.randomBytes(5).toString("hex"), name, now: t });
        if (!r.ok) return reply({ type: "error", error: r.reason });
        playerId = r.player.id;
        resumed = !!r.restored;
        if (!r.restored) client.newPlayerAt = now();
        revokeOtherTokens(room, playerId, null);
        const token = crypto.randomBytes(12).toString("base64url");
        room.tokens[token] = playerId;
        client.token = token;
        reply({ type: "joined", playerId, token, name: r.player.name, renamed, resumed });
      } else {
        client.token = msg.token;
        // у игрока один действующий токен: вернулся по своему — выданные за него подхватом по имени больше не работают
        revokeOtherTokens(room, playerId, msg.token);
        reply({ type: "joined", playerId, token: msg.token, name: joinName || g.player(playerId).name, renamed: false, resumed });
      }
      seats.clearPending(client);
      room.closedAt.delete(playerId);
      for (const c of room.sockets) if (c !== client && c.playerId === playerId) { c.playerId = null; send(c.ws, { type: "replaced" }); }
      client.playerId = playerId;
      cancelOffline(room, playerId);
      return afterChange(room, [{ type: "online", playerId }, ...g.setOnline(playerId, true, t)]);
    }
    case "leave": {
      if (!me) return;
      client.leftId = me;
      const events = g.removePlayer(me, t);
      client.playerId = null;
      pruneTokens(room);
      return afterChange(room, events);
    }
    // ---- игрок ----
    case "avatar": return me ? act("avatar", g.setAvatar(me, String(msg.avatar || ""))) : undefined;
    case "pick":
    case "cards":
    case "rank":
    case "veto":
    case "answer": {
      if (!me) return reply({ type: "rejected", action: msg.type, reason: "not_player", aid: aid || undefined });
      // повтор из очереди телефона: уже применено — только подтверждение
      if (aidSeen(room, me, aid)) return reply({ type: "ack", action: msg.type, aid, dup: true });
      // «Готово» расстановки и отправка карточек лимитом команд не режутся: после частых тапов они обязаны дойти
      if ((msg.type === "pick" || msg.type === "answer" || msg.type === "veto") && !cmdOk(client)) return notifyRate(client, msg.type, aid);
      if (msg.type === "pick") return act("pick", g.choose(me, msg.idx, t));
      if (msg.type === "cards") return act("cards", g.writeCards(me, msg.cards, t));
      if (msg.type === "rank") return act("rank", g.rank(me, msg.order, t));
      if (msg.type === "veto") return act("veto", g.veto(me, msg.idx, aid, t));
      return act("answer", g.answer(me, msg.qi, msg.v, t));
    }
    // ---- ведущий (только доска) ----
    case "settings": {
      if (!client.host) return notHost(msg.type);
      if (g.s.phase !== "lobby" && g.s.phase !== "finished") return reply({ type: "error", error: "game_started" });
      g.s.settings = clampSettings({ ...g.s.settings, ...(msg.settings || {}) });
      return afterChange(room, []);
    }
    case "start": {
      if (!client.host) return notHost(msg.type);
      const r = g.start(t);
      if (!r.ok) return reply({ type: "rejected", action: "start", reason: r.reason });
      return afterChange(room, r.events);
    }
    case "kick": {
      if (!client.host) return notHost(msg.type);
      const kid = String(msg.playerId || "");
      // U-06 (класс A): кик — не бан. Имя по-прежнему занимается заново («Сесть снова»): бан по имени обходится
      // переименованием, а общий Wi-Fi вечеринки по IP не отделить. Старые баны из дампа (room.bans) не пополняются.
      const events = g.removePlayer(kid, t);
      pruneTokens(room);
      for (const c of room.sockets) if (c.playerId === msg.playerId) { c.playerId = null; send(c.ws, { type: "kicked" }); }
      return afterChange(room, events);
    }
    case "end": return client.host ? afterChange(room, g.abort(t)) : notHost("end");
    case "skip": {
      if (!client.host) return notHost("skip");
      const r = g.skip(t);
      if (!r.ok) return reply({ type: "rejected", action: "skip", reason: r.reason });
      return afterChange(room, r.events);
    }
    case "lobby": {
      if (!client.host) return notHost(msg.type);
      const events = g.toLobby(t);
      for (const p of g.s.players) p.online = [...room.sockets].some((c) => c.playerId === p.id);
      pruneTokens(room);
      return afterChange(room, events);
    }
    default:
      return reply({ type: "error", error: "unknown message" });
  }
}

// id действия: строка до 40 знаков из безопасного алфавита; остальное — «без id» (действие всё равно идемпотентно по смыслу)
const aidOf = (msg) => (typeof msg.aid === "string" && /^[\w-]{1,40}$/.test(msg.aid) ? msg.aid : null);
function aidSeen(room, playerId, aid) {
  const set = room.aids.get(playerId);
  return !!(aid && set && set.includes(aid));
}
function aidNote(room, playerId, aid) {
  if (!aid) return;
  let set = room.aids.get(playerId);
  if (!set) room.aids.set(playerId, (set = []));
  set.push(aid);
  if (set.length > 40) set.splice(0, set.length - 40);
}

// ---------- обслуживание: ping, TTL, дамп ----------

setInterval(() => {
  for (const room of rooms.values()) {
    for (const c of room.sockets) {
      if (c.poll) continue;
      if (c.misses >= PONG_MISSES) { c.ws.terminate(); continue; }
      c.misses = (c.misses || 0) + 1;
      c.ws.ping();
    }
    const ph = room.game.s.phase;
    if (room.sockets.size && ph !== "lobby" && ph !== "finished") room.touched = now();
    if (now() - room.touched > ROOM_TTL) destroyRoom(room);
  }
  const rssMb = Math.round(process.memoryUsage().rss / 1048576);
  if (rooms.size) {
    const drops = statBlips ? `, обрывов ${statBlips} (вернулись ${statBack}, выпали ${statDrops})` : "";
    console.log(`${LOG} комнат ${rooms.size}, соединений ${totalSockets()}, RSS ${rssMb} МБ${drops}`);
  }
  statBlips = statBack = statDrops = 0;
  if (rssMb > 100) console.warn(`${LOG} ВНИМАНИЕ: RSS ${rssMb} МБ при лимите контейнера 128 МБ, комнат ${rooms.size}`);
}, SWEEP);

// Быстрый пинг комнат «в игре». SWEEP (TTL комнат, RSS-лог, медленный пинг) не трогаем.
setInterval(() => {
  const t = now();
  for (const room of rooms.values()) {
    const ph = room.game.s.phase;
    if (ph === "lobby" || ph === "finished" || !room.sockets.size) continue;
    for (const c of room.sockets) {
      if (c.poll || !c.ws || c.ws.readyState !== 1) continue;
      if (c.gameMisses >= GAME_PONG_MISSES && t - (c.alive || t) >= GAME_DEAD_MS) {
        console.log(`${LOG} ${room.code}: сокет молчит ${Math.round((t - c.alive) / 1000)} с — закрываем`);
        c.ws.terminate();
        continue;
      }
      c.gameMisses = (c.gameMisses || 0) + 1;
      try { c.ws.ping(); } catch {}
    }
  }
}, PING_MS).unref();

setInterval(() => {
  const t = now();
  for (const c of pollClients.values()) {
    const idle = !c.inflight && t - c.lastSeen > POLL_GAP_MS;
    const anon = anonExpired(c, t);
    if (idle || anon || t - c.lastSeen > 40000) closePoll(c.sid);
  }
  // анонимный WebSocket (не вошёл и не доска) тоже не держит место в комнате дольше ANON_TTL_MS:
  // 30 таких сокетов запирали комнату для доски и вернувшихся игроков
  for (const room of rooms.values()) for (const c of room.sockets) if (!c.poll && anonExpired(c, t)) { try { c.ws.terminate(); } catch {} }
}, 2000).unref();

let dumpWasEmpty = false;
function dump() {
  try {
    // расстановки пишем: без них после рестарта не раскрыть ход. Файл — только на сервере (режим 0600).
    const data = [...rooms.values()].map((r) => ({ dumpedAt: now(), code: r.code, ip: r.ip, hostToken: r.hostToken, tokens: r.tokens, bans: r.bans, touched: r.touched, state: r.game.s }));
    if (!data.length && dumpWasEmpty) return;
    dumpWasEmpty = !data.length;
    fs.mkdirSync(path.dirname(DUMP), { recursive: true });
    fs.writeFileSync(DUMP + ".tmp", JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(DUMP + ".tmp", DUMP);
  } catch (err) {
    console.warn(`${LOG} дамп не удался:`, err.message);
  }
}

/*
 * После перезапуска сроки фазы сдвигаются на время простоя (dumpedAt), на выбор, сочинение, расстановку, вопрос и паузу —
 * не меньше 20 с: иначе рестарт в конце фазы закрывал её раньше, чем телефоны успевали переподключиться.
 */
function restore() {
  try {
    if (!fs.existsSync(DUMP)) return;
    for (const r of JSON.parse(fs.readFileSync(DUMP, "utf8"))) {
      if (now() - r.touched > ROOM_TTL) continue;
      const room = newRoom({ code: r.code, ip: r.ip || "", hostToken: r.hostToken, game: Game.from(r.state, rnd, CONTENT), tokens: r.tokens || {}, touched: r.touched, bans: r.bans });
      // простой сервера не съедает время фазы: сроки сдвигаем, а на действия игроков и паузу оставляем хотя бы 20 с
      const s = room.game.s;
      if (s.phaseEnd != null && r.dumpedAt) {
        const down = Math.max(0, now() - r.dumpedAt);
        s.phaseEnd += down;
        if (s.phaseStart != null) s.phaseStart += down;
        if (["pick", "write", "rank", "ask", "pause"].includes(s.phase)) s.phaseEnd = Math.max(s.phaseEnd, now() + 20000);
      }
      // рестарт — это обрыв у всех: даём 20 с вернуться, иначе первое же действие закрыло бы фазу без остальных
      pruneTokens(room);
      for (const p of room.game.s.players) if (!p.left && p.online) scheduleOffline(room, p.id, 20000);
      pruneTokens(room);
      rooms.set(room.code, room);
      schedule(room);
    }
    console.log(`${LOG} восстановлено комнат: ${rooms.size}`);
  } catch (err) {
    console.warn(`${LOG} восстановление не удалось:`, err.message);
  }
}

restore();
setInterval(dump, 5000);
function fatal(what, err) {
  try { console.error(`${LOG} ${what}:`, (err && err.stack) || err); } catch {}
  try { dump(); } catch {}
  process.exit(1);
}
process.on("uncaughtException", (err) => fatal("непойманное исключение", err));
process.on("unhandledRejection", (err) => fatal("непойманный отказ промиса", err));

process.on("SIGTERM", () => {
  dump();
  try { server.close(); } catch {}
  for (const room of rooms.values()) {
    for (const c of room.sockets) { try { if (!c.poll) c.ws.close(1012, "restart"); } catch {} }
  }
  setTimeout(() => process.exit(0), 500);
});

server.listen(PORT, () => console.log(`${LOG} порт ${PORT}${STATIC ? ", статика из " + STATIC : ""}${DEV ? ", режим разработки" : ""}`));

module.exports = { rooms, handle, createRoom };
