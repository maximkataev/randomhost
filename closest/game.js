"use strict";

/*
 * Движок «Ближе всех»: чистая логика без сети и таймеров (docs/closest-spec.md v1.1).
 * Всё состояние — plain-объект `this.s`: дампится в JSON и поднимается обратно.
 * Время приходит снаружи (`now`, мс): сервер зовёт tick(now) к ближайшему сроку и перед каждым действием.
 * Случайность тоже снаружи: rnd(n) → целое 0..n-1. Банк вопросов — снаружи (content[lang] = [{id, q, answer, unit, lo, hi, scale, fact, cat}]).
 *
 * Вопрос: [intro (финал/решающий)] → guess (вслепую) → scale (шкала без имён + пересмотр) → [last (Последнее слово)]
 *         → reveal → scores → следующий вопрос или finished.
 * Тайны (§9): до шкалы никому не уходят чужие числа; до раскрытия — имена у флажков (кроме «Подглядеть»), настоящее
 * число блефующего, новые числа и сам факт «передумал/оставил», скрытые карты и чужие руки; ответ — только на раскрытии.
 */

const presence = require("../lib/presence");

const T = {
  intro: 3000, // заставка финала / решающего
  guess: 45000, // 06.12 владелец: «продлим раунд до 45 секунд»
  scale: 20000,
  view: 4000, // первые секунды шкалы — только смотреть (пересмотр и карты закрыты)
  last: 10000, // «Последнее слово»
  reveal: 13000, // + REVEAL_STEP на каждого игрока (06.12: было 9 с — «экраны слишком быстро переключаются»)
  scores: 8000, // 06.12: было 5 с
  pause: 60000, // «Ждём игроков»: меньше 3 на связи
};
const REVEAL_STEP = 700;

const DEFAULTS = { short: false, lang: "ru" };

// очки (§3) — env, чтобы стенд и плейтест могли подкрутить без правки кода; читаются при каждом подсчёте
const envNum = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) ? v : d; };
const points = () => ({
  first: envNum("CLOSEST_FIRST", 50),
  final: envNum("CLOSEST_FINAL", 100),
  holdX: envNum("CLOSEST_HOLD_X", 2),
  allinMiss: envNum("CLOSEST_ALLIN_MISS", 50), // Ва-банк без очков за вопрос — минус
});

// 05.12 владелец: очки проще (без ±30 за пересмотр, ничьи не делятся), карт больше. «Страховка» ушла вместе с −30;
// новые: «Второй леденец» (два числа, считается лучшее), «Прилипала» (половина очков выбранного), «Зеркало» (Заморозка отскакивает)
const CARDS = ["allin", "bluff", "twin", "peek", "freeze", "mirror", "last"];
const RANDOM_CARDS = ["bluff", "twin", "peek", "freeze", "mirror", "last"]; // Ва-банк есть у всех (§3.1)
const CARD_PHASE = { allin: "guess", bluff: "guess", twin: "guess", peek: "scale", freeze: "scale", mirror: "scale", last: "scale" };
const DEAL_RANDOM = 2; // кроме Ва-банка — две разные случайные
const PUBLIC_CARDS = ["freeze", "last"]; // их розыгрыш видят все сразу

const MAX_PLAYERS = 8;
const MIN_PLAYERS = 3;
const TOTAL = { full: 7, short: 4 }; // решение владельца 05.12
const LATE_CARDS_MIN_LEFT = 3; // вошедший посреди партии получает карты, если до конца ≥ 3 вопросов
const NAME_MAX = 15;
const MAX_ABS = 1e15;
const EPS = 1e-9;
const IDLE_ROUNDS = 2; // столько вопросов подряд без единого числа — партия останавливается

const COLORS = ["#e0115f", "#1438e0", "#0a8a4a", "#e25a00", "#7b1fd6", "#008b9a", "#b8006e", "#6b4a00"];
const AVATARS = ["🐙", "🦊", "🐸", "🦉", "🦄", "🐧", "🦁", "🐼"];
const AVATAR_CHOICES = [...new Set(AVATARS.concat(["🐵", "🦖", "🐳", "🦩", "🐱", "🐶", "🐰", "🐻", "🐨", "🐯", "🐷", "🐮", "🦝", "🦥", "🦦", "🐲", "👽", "🤖", "👻", "🤡", "🥑", "🍕", "🌮", "🍩", "🧀", "🌵", "🍄", "🪩"]))];

function clampSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) input = {};
  const s = { ...DEFAULTS };
  if (typeof input.short === "boolean") s.short = input.short;
  if (["ru", "en", "el"].includes(input.lang)) s.lang = input.lang;
  return s;
}

// без управляющих и невидимых символов, без лишних пробелов (как в соседних играх)
const CTRL = /[\u0000-\u001f\u007f-\u009f­͏᠎​‌‎‏‪-‮⁠-⁤⁦-⁩﻿]/g;
const INVIS = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const ZWJ_OK = /(\p{Extended_Pictographic}️?)‍(?=\p{Extended_Pictographic})/gu;
function cleanText(text, max) {
  const t = String(text == null ? "" : text).replace(CTRL, "").replace(ZWJ_OK, "$1\u0001").replace(INVIS, "").replace(/\u0001/g, "‍");
  return Array.from(t.replace(/\s+/g, " ").trim()).slice(0, max).join("").trim();
}
const SKEL = { а: "a", в: "b", е: "e", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", ё: "e",
  і: "i", ї: "i", ј: "j", ѕ: "s", ԁ: "d", ԛ: "q", ԝ: "w", һ: "h", ӏ: "l", ѵ: "v", ѡ: "w",
  α: "a", β: "b", ε: "e", η: "h", ι: "i", κ: "k", μ: "m", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "y", χ: "x", ς: "c", ω: "w", γ: "y", ϲ: "c" };
const SKEL_RE = new RegExp("[" + Object.keys(SKEL).join("") + "]", "g");
const nameKey = (n) => String(n || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(SKEL_RE, (ch) => SKEL[ch]).replace(/[il1|]/g, "l").replace(/0/g, "o").replace(/[\s‍]+/g, "");
const cleanName = (name) => cleanText(name, NAME_MAX);

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// число от клиента: конечное, по модулю не больше MAX_ABS, на лог-шкале > 0; округление до 6 значащих цифр
function cleanNumber(v, q) {
  if (typeof v === "string") v = Number(v.replace(/\s/g, "").replace(",", "."));
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > MAX_ABS) return null;
  if (q && q.scale === "log" && v <= 0) return null;
  return Number(v.toPrecision(6));
}

// близость (§3): линейная шкала — доля ширины шкалы, логарифмическая — |ln x − ln a|
function distance(x, q) {
  if (q.scale === "log") return Math.abs(Math.log(x) - Math.log(q.answer));
  const span = q.hi - q.lo || 1;
  return Math.abs(x - q.answer) / span;
}

const round10 = (v) => Math.round(v / 10) * 10;

/*
 * Подсчёт вопроса (§3, §3.1). Вход — что подано: first[id], final[id] (оба могут отсутствовать), cards[id] (сыгранная карта).
 * Выход — по игроку: строки очков и итог, плюс победители. Чистая функция: её же гоняет стенд.
 */
function scoreQuestion({ q, ids, first, final, cards = {}, twin = {}, mult = 1, only = null, P = points() }) {
  const d0 = {}, d1 = {};
  const dd = (v, id) => Math.min(distance(v, q), twin[id] != null ? distance(twin[id], q) : Infinity); // «Второй леденец»: лучшее из двух
  for (const id of ids) {
    if (first[id] != null) d0[id] = dd(first[id], id);
    if (final[id] != null) d1[id] = dd(final[id], id);
  }
  const winners = (d) => {
    const ks = Object.keys(d);
    if (!ks.length) return [];
    const m = Math.min(...ks.map((k) => d[k]));
    return ks.filter((k) => d[k] - m <= EPS * Math.max(1, m));
  };
  const firstWin = winners(d0);
  const finalWin = winners(d1);
  const rows = {};
  // очки (§3, упрощено 05.12): ближе всех сначала +50, ближе всех в итоге +100, не передумывал — ×2 (+200).
  // Ничьи не делятся: все ближайшие получают полностью. За сам пересмотр ни плюса, ни минуса.
  for (const id of ids) {
    if (first[id] == null && final[id] == null) continue;
    const changed = first[id] != null && final[id] != null && final[id] !== first[id];
    const held = first[id] != null && !changed;
    const row = { first: 0, final: 0, held: false, allin: false, twin: twin[id] != null, total: 0, changed };
    if (firstWin.includes(id)) row.first = P.first;
    if (finalWin.includes(id)) { row.held = held; row.final = P.final * (held ? P.holdX : 1); }
    rows[id] = row;
  }
  for (const [id, row] of Object.entries(rows)) {
    let total = row.first + row.final;
    if (cards[id] === "allin") { row.allin = true; total = total > 0 ? total * 2 : -P.allinMiss; }
    row.total = total * mult;
    if (only && !only.includes(id)) row.total = 0;
  }
  return { rows, firstWin, finalWin, d0, d1 };
}

class Game {
  constructor(state, rnd, content) {
    this.s = state;
    this.rnd = rnd;
    this.content = content || {};
  }

  static create({ settings, code = "", rnd, content } = {}) {
    return new Game({
      code,
      settings: clampSettings(settings),
      phase: "lobby", // lobby | intro | guess | scale | last | reveal | scores | pause | finished
      players: [],
      game: 0,
      n: 0, // сыгранных основных вопросов
      deciderDone: false,
      idleRun: 0,
      partyIds: [],
      lastCat: null,
      phaseStart: null,
      phaseEnd: null,
      round: null,
      next: null,
      used: { ru: [], en: [], el: [] },
      awards: null,
      finishedReason: null,
    }, rnd, content);
  }

  static from(state, rnd, content) {
    return new Game(state, rnd, content);
  }

  // ---------- участники ----------

  player(id) { return this.s.players.find((p) => p.id === id); }
  present() { return this.s.players.filter((p) => !p.left); }
  onlineCount() { return this.present().filter((p) => p.online).length; }
  total() { return this.s.settings.short ? TOTAL.short : TOTAL.full; }
  freshStats() { return { firstWins: 0, finalWins: 0, holds: 0, cardsUsed: 0 }; }

  dealCards() {
    const pool = RANDOM_CARDS.slice(), out = ["allin"];
    for (let i = 0; i < DEAL_RANDOM && pool.length; i++) out.push(pool.splice(this.rnd(pool.length), 1)[0]);
    return out;
  }

  findLeft(name) {
    const key = nameKey(cleanName(name));
    if (!key) return null;
    return this.s.players.find((p) => p.left && nameKey(p.name) === key) || null;
  }

  compactPlayers() {
    const s = this.s;
    const r = s.round;
    const inRound = (id) => !!(r && (r.first[id] != null || r.final[id] != null || (r.only && r.only.includes(id))));
    s.players = s.players.filter((p) => !p.left || p.score !== 0 || inRound(p.id));
    while (s.players.length >= MAX_PLAYERS * 3) {
      const i = s.players.findIndex((p) => p.left);
      if (i < 0) break;
      s.players.splice(i, 1);
    }
  }

  evictGhost(now) {
    const s = this.s;
    if (now == null || (s.phase !== "lobby" && s.phase !== "finished")) return false;
    presence.ensureOffSince(this.present(), now);
    const id = presence.evictOldestGhost(this.present(), { now, stage: s.phase });
    if (!id) return false;
    s.players = s.players.filter((x) => x.id !== id);
    return true;
  }

  addPlayer({ id, name, now = null }) {
    const s = this.s;
    const have = this.player(id);
    if (have) return { ok: true, player: have };
    if (this.present().length >= MAX_PLAYERS) {
      if (!this.evictGhost(now)) return { ok: false, reason: "room_full" };
    }
    name = cleanName(name);
    if (!name) return { ok: false, reason: "bad_name" };
    const inGame = s.phase !== "lobby" && s.phase !== "finished";
    const used = new Set(this.present().map((p) => p.color));
    const back = inGame ? this.findLeft(name) : null;
    if (back) {
      back.left = false;
      back.online = true;
      if (used.has(back.color)) back.color = COLORS.find((c) => !used.has(c)) || back.color;
      return { ok: true, player: back, restored: true };
    }
    this.compactPlayers();
    const usedAv = new Set(this.present().map((p) => p.avatar));
    const left = Math.max(0, this.total() - s.n);
    const p = {
      id,
      name,
      color: COLORS.find((c) => !used.has(c)) || COLORS[s.players.length % COLORS.length],
      avatar: AVATARS.find((a) => !usedAv.has(a)) || AVATARS[s.players.length % AVATARS.length],
      online: true,
      left: false,
      score: 0,
      cards: inGame ? (left >= LATE_CARDS_MIN_LEFT ? this.dealCards() : []) : [],
      stats: this.freshStats(),
      joinedAt: now,
    };
    s.players.push(p);
    return { ok: true, player: p };
  }

  removePlayer(id, now) {
    const s = this.s;
    const p = this.player(id);
    if (!p) return [];
    if (s.phase === "lobby" || s.phase === "finished") {
      s.players = s.players.filter((x) => x !== p);
      return [{ type: "left", playerId: id }];
    }
    if (p.left) return [];
    p.left = true;
    const ev = [{ type: "left", playerId: id }];
    if (this.present().length < MIN_PLAYERS) return ev.concat(this.finish("few", now));
    return ev.concat(this.maybeAdvance(now));
  }

  setOnline(id, online, now) {
    const p = this.player(id);
    if (p) presence.setOnline(p, online, now);
    return this.maybeAdvance(now);
  }

  setAvatar(id, avatar) {
    const s = this.s;
    const p = this.player(id);
    if (!p || p.left) return { ok: false, reason: "not_player" };
    if (s.phase !== "lobby" && s.phase !== "finished") return { ok: false, reason: "game_started" };
    if (!AVATAR_CHOICES.includes(avatar)) return { ok: false, reason: "bad_avatar" };
    if (this.present().some((x) => x !== p && x.avatar === avatar)) return { ok: false, reason: "avatar_taken" };
    p.avatar = avatar;
    return { ok: true, events: [{ type: "avatar", playerId: id }] };
  }

  // ---------- банк вопросов ----------

  bank() {
    return this.content[this.s.settings.lang] || this.content.ru || [];
  }

  // без повторов в комнате (банк пройден — забываем сыгранное, кроме вопросов этой партии); одна категория не два раза подряд
  takeQuestion() {
    const s = this.s;
    const lang = s.settings.lang;
    const bank = this.bank();
    const used = s.used[lang] || (s.used[lang] = []);
    let free = bank.filter((q) => !used.includes(q.id) && !s.partyIds.includes(q.id));
    if (!free.length) {
      s.used[lang] = [];
      free = bank.filter((q) => !s.partyIds.includes(q.id));
    }
    if (!free.length) free = bank.slice();
    const other = free.filter((q) => q.cat !== s.lastCat);
    const pool = other.length ? other : free;
    const q = pool[this.rnd(pool.length)];
    s.used[lang].push(q.id);
    s.partyIds.push(q.id);
    s.lastCat = q.cat || null;
    return q;
  }

  // ---------- партия ----------

  start(now) {
    const s = this.s;
    if (s.phase !== "lobby" && s.phase !== "finished") return { ok: false, reason: "started" };
    const ps = this.present();
    if (ps.length < MIN_PLAYERS) return { ok: false, reason: "few_players" };
    if (this.bank().length < this.total() + 2) return { ok: false, reason: "no_content" };
    s.game++;
    s.n = 0;
    s.deciderDone = false;
    s.idleRun = 0;
    s.partyIds = [];
    s.lastCat = null;
    s.round = null;
    s.next = null;
    s.awards = null;
    s.finishedReason = null;
    s.players = ps;
    for (const p of ps) { p.score = 0; p.cards = this.dealCards(); p.stats = this.freshStats(); p.joinedAt = null; }
    return { ok: true, events: [{ type: "started", game: s.game }, ...this.startRound("normal", now)] };
  }

  // kind: normal | final | decider
  startRound(kind, now, only = null) {
    const s = this.s;
    if (kind === "normal" || kind === "final") kind = s.n >= this.total() - 1 ? "final" : "normal";
    const q = this.takeQuestion();
    s.round = {
      kind,
      num: kind === "decider" ? null : s.n + 1,
      q,
      seed: this.rnd(1 << 30),
      only,
      start: null,
      first: {}, // id → первая догадка
      ready1: {},
      bluff: {}, // id → число, которое показывается вместо настоящего
      twin: {}, // id → второе число («Второй леденец»)
      mirror: {}, // id → сыграл «Зеркало»
      played: {}, // id → карта, сыгранная в этом вопросе
      frozen: {}, // id замороженного → id того, кто заморозил
      peek: {},
      revised: {}, // id → новое число (только у передумавших)
      ready2: {},
      lastWord: null, // id игрока с «Последним словом»
      lastDone: false,
      final: {},
      result: null,
    };
    s.next = null;
    if (kind === "normal") return this.openGuess(now);
    s.phase = "intro";
    s.phaseStart = now;
    s.phaseEnd = now + T.intro;
    return [{ type: "intro", kind }];
  }

  openGuess(now) {
    const s = this.s;
    s.phase = "guess";
    s.phaseStart = now;
    s.phaseEnd = now + T.guess;
    s.round.start = now;
    return [{ type: "question", kind: s.round.kind }];
  }

  mult() {
    const k = this.s.round && this.s.round.kind;
    return k === "final" ? 2 : 1;
  }

  // кто играет вопрос: присутствующие, вошедшие не позже его начала; в решающем — только лидеры
  voters() {
    const r = this.s.round;
    return this.present().filter((p) => !(p.joinedAt != null && r && r.start != null && p.joinedAt > r.start)
      && !(r && r.only && !r.only.includes(p.id)));
  }

  canAct(id) {
    const p = this.player(id);
    if (!p || p.left) return { ok: false, reason: "not_player" };
    if (!this.voters().includes(p)) return { ok: false, reason: "late" };
    return null;
  }

  guess(id, value, now) {
    const s = this.s;
    if (s.phase !== "guess") return { ok: false, reason: "not_guess" };
    const bad = this.canAct(id);
    if (bad) return bad;
    const r = s.round;
    if (r.ready1[id]) return { ok: false, reason: "confirmed" };
    const v = cleanNumber(value, r.q);
    if (v == null) return { ok: false, reason: "bad_number" };
    r.first[id] = v;
    r.ready1[id] = true;
    return { ok: true, events: [{ type: "ready", playerId: id }, ...this.maybeAdvance(now)] };
  }

  // пересмотр (§3): value == null — «Оставить»; иначе новое число. Решение одно и окончательное.
  revise(id, value, now) {
    const s = this.s;
    const r = s.round;
    const bad = this.canAct(id);
    if (bad) return bad;
    if (s.phase === "last") {
      if (r.lastWord !== id || r.lastDone) return { ok: false, reason: "not_yours" };
    } else if (s.phase === "scale") {
      if (now < s.phaseStart + T.view) return { ok: false, reason: "too_early" };
      if (r.ready2[id]) return { ok: false, reason: "confirmed" };
    } else return { ok: false, reason: "not_scale" };
    if (r.frozen[id]) return { ok: false, reason: "frozen" };
    if (value != null) {
      const v = cleanNumber(value, r.q);
      if (v == null) return { ok: false, reason: "bad_number" };
      if (r.first[id] != null && v === r.first[id]) delete r.revised[id]; // то же число = «Оставить»
      else r.revised[id] = v;
    } else if (s.phase === "last") delete r.revised[id];
    if (s.phase === "last") { r.lastDone = true; return { ok: true, events: this.closeScale(now) }; }
    r.ready2[id] = true;
    return { ok: true, events: [{ type: "ready", playerId: id }, ...this.maybeAdvance(now)] };
  }

  /*
   * Карта (§3.1). arg: Блеф — число, Заморозка — id цели. Одна карта за вопрос.
   */
  play(id, card, arg, now) {
    const s = this.s;
    const r = s.round;
    if (!CARDS.includes(card)) return { ok: false, reason: "bad_card" };
    const bad = this.canAct(id);
    if (bad) return bad;
    const p = this.player(id);
    if (!p.cards || !p.cards.includes(card)) return { ok: false, reason: "no_card" };
    if (s.phase !== CARD_PHASE[card]) return { ok: false, reason: "wrong_phase" };
    if (r.played[id]) return { ok: false, reason: "one_per_question" };
    if (card === "allin" && r.kind !== "normal") return { ok: false, reason: "no_allin_here" };
    const ev = [];
    if (s.phase === "scale") {
      if (now < s.phaseStart + T.view) return { ok: false, reason: "too_early" };
      if (r.ready2[id] && !["peek", "mirror"].includes(card)) return { ok: false, reason: "confirmed" };
    }
    switch (card) {
      case "bluff": {
        const v = cleanNumber(arg, r.q);
        if (v == null) return { ok: false, reason: "bad_number" };
        r.bluff[id] = v;
        break;
      }
      case "twin": {
        const v = cleanNumber(arg, r.q);
        if (v == null) return { ok: false, reason: "bad_number" };
        r.twin[id] = v;
        break;
      }
      case "freeze": {
        const t = this.player(arg);
        if (!t || t.left || t.id === id || !this.voters().includes(t)) return { ok: false, reason: "bad_target" };
        if (r.frozen[t.id]) return { ok: false, reason: "already_frozen" };
        // «Зеркало» у цели: заморозка отскакивает в того, кто её сыграл
        const target = r.mirror[t.id] && !r.frozen[id] ? this.player(id) : t;
        r.frozen[target.id] = target.id === id ? t.id : id;
        delete r.revised[target.id]; // уже передумал — новое число отменяется (§3.1)
        r.ready2[target.id] = true;
        if (r.lastWord === target.id) r.lastWord = null; // Заморозка бьёт Последнее слово; карта у него не возвращается
        if (target.id === id) ev.push({ type: "mirror", by: t.id, target: id });
        else ev.push({ type: "freeze", by: id, target: t.id });
        break;
      }
      case "mirror": {
        if (r.frozen[id]) return { ok: false, reason: "frozen" };
        r.mirror[id] = true;
        break;
      }
      case "last": {
        if (r.lastWord) return { ok: false, reason: "last_taken" }; // второй сыгравший оставляет карту себе
        if (r.frozen[id]) return { ok: false, reason: "frozen" };
        r.lastWord = id;
        r.ready2[id] = true; // решает в своей фазе
        ev.push({ type: "lastword", playerId: id });
        break;
      }
      case "peek": r.peek[id] = true; break;
      default: break; // allin — только отметка
    }
    r.played[id] = card;
    p.cards.splice(p.cards.indexOf(card), 1);
    p.stats.cardsUsed++;
    return { ok: true, events: ev.concat(this.maybeAdvance(now)) };
  }

  readyToClose() {
    const s = this.s;
    const r = s.round;
    if (this.onlineCount() < MIN_PLAYERS) return false;
    const need = this.voters().filter((p) => p.online);
    if (!need.length) return false;
    if (s.phase === "guess") return need.every((p) => r.ready1[p.id]);
    if (s.phase === "scale") return need.every((p) => r.ready2[p.id]);
    if (s.phase === "last") {
      const lw = this.player(r.lastWord);
      return r.lastDone || !lw || !lw.online || lw.left;
    }
    return false;
  }

  maybeAdvance(now) {
    const s = this.s;
    if (s.phase === "pause") return this.onlineCount() >= MIN_PLAYERS ? this.resume(now) : [];
    if (!this.readyToClose()) return [];
    if (s.phase === "guess") return this.openScale(now);
    if (s.phase === "scale") return this.closeScale(now);
    if (s.phase === "last") { s.round.lastDone = true; return this.closeScale(now); }
    return [];
  }

  openScale(now) {
    const s = this.s;
    const r = s.round;
    s.phase = "scale";
    s.phaseStart = now;
    s.phaseEnd = now + T.scale;
    return [{ type: "scale" }];
  }

  // конец пересмотра: если есть Последнее слово — его фаза, иначе подсчёт и раскрытие
  closeScale(now) {
    const s = this.s;
    const r = s.round;
    if (s.phase === "scale" && r.lastWord && !r.lastDone) {
      const lw = this.player(r.lastWord);
      if (lw && !lw.left && lw.online) {
        s.phase = "last";
        s.phaseStart = now;
        s.phaseEnd = now + T.last;
        return [{ type: "last", playerId: r.lastWord }];
      }
    }
    return this.startReveal(now);
  }

  startReveal(now) {
    const s = this.s;
    const r = s.round;
    const ids = this.voters().map((p) => p.id);
    for (const id of ids) {
      if (r.frozen[id]) delete r.revised[id];
      const f = r.revised[id] != null ? r.revised[id] : r.first[id];
      if (f != null) r.final[id] = f;
    }
    const sc = scoreQuestion({ q: r.q, ids, first: r.first, final: r.final, cards: r.played, twin: r.twin, mult: this.mult(), only: r.only });
    const rand = mulberry32(r.seed + 7);
    const order = shuffled(Object.keys(sc.rows), rand);
    for (const [id, row] of Object.entries(sc.rows)) {
      const p = this.player(id);
      if (!p) continue;
      p.score += row.total;
      if (!r.only) {
        if (row.first) p.stats.firstWins++;
        if (row.final) p.stats.finalWins++;
        if (row.final && row.held) p.stats.holds++;
      }
    }
    r.result = {
      answer: r.q.answer,
      rows: sc.rows,
      firstWin: sc.firstWin,
      finalWin: sc.finalWin,
      order,
    };
    s.idleRun = Object.keys(sc.rows).length ? 0 : (s.idleRun || 0) + 1;
    s.phase = "reveal";
    s.phaseStart = now;
    s.phaseEnd = now + T.reveal + REVEAL_STEP * order.length;
    const events = [{ type: "reveal" }];
    const firsts = Object.values(r.first);
    if (!r.only && firsts.length >= 3) {
      const ch = Object.keys(sc.rows).filter((id) => sc.rows[id].changed);
      events.push({
        type: "qstat",
        id: r.q.id,
        n: firsts.length,
        firstHit: firsts.filter((v) => distance(v, r.q) < 0.05).length, // ≤ 5 % шкалы / ≈ 5 % по лог-шкале
        changed: ch.length,
        better: ch.filter((id) => sc.d1[id] < sc.d0[id] - EPS).length,
      });
    }
    return events;
  }

  afterRound(now) {
    const s = this.s;
    const r = s.round;
    if (r.kind !== "decider") s.n++;
    if ((s.idleRun || 0) >= IDLE_ROUNDS) return this.finish("idle", now);
    let next;
    if (r.kind === "normal") next = { to: "round" };
    else if (!s.deciderDone) {
      const ps = this.present();
      const top = Math.max(...ps.map((p) => p.score));
      const tied = ps.filter((p) => p.score === top).map((p) => p.id);
      next = tied.length >= 2 ? { to: "decider", only: tied } : { to: "finish" };
    } else next = { to: "finish" };
    if (next.to !== "finish" && this.onlineCount() < MIN_PLAYERS) return this.pause(next, now);
    return this.run(next, now);
  }

  run(plan, now) {
    const s = this.s;
    if (plan.to === "round") return this.startRound("normal", now);
    if (plan.to === "decider") { s.deciderDone = true; return this.startRound("decider", now, plan.only); }
    return this.finish("done", now);
  }

  pause(plan, now) {
    const s = this.s;
    s.next = plan;
    s.phase = "pause";
    s.phaseStart = now;
    s.phaseEnd = now + T.pause;
    return [{ type: "pause" }];
  }

  resume(now) {
    const s = this.s;
    const plan = s.next || { to: "round" };
    s.next = null;
    return this.run(plan, now);
  }

  nextDeadline() {
    const s = this.s;
    return s.phase === "lobby" || s.phase === "finished" ? null : s.phaseEnd;
  }

  tick(now) {
    const s = this.s;
    if (s.phaseEnd == null || now < s.phaseEnd) return [];
    switch (s.phase) {
      case "intro": return this.openGuess(now);
      case "guess": return this.openScale(now);
      case "scale": return this.closeScale(now);
      case "last": s.round.lastDone = true; return this.startReveal(now);
      case "reveal":
        s.phase = "scores";
        s.phaseStart = now;
        s.phaseEnd = now + T.scores;
        return [{ type: "scores" }];
      case "scores": return this.afterRound(now);
      case "pause": return this.onlineCount() >= MIN_PLAYERS ? this.resume(now) : this.finish("paused", now);
      default: return [];
    }
  }

  computeAwards() {
    const ps = this.present();
    const top = (val) => {
      const vals = ps.map((p) => ({ id: p.id, v: val(p) }));
      const max = Math.max(0, ...vals.map((x) => x.v));
      const ids = vals.filter((x) => x.v === max).map((x) => x.id);
      return max > 0 && ids.length <= 2 ? { ids, n: max } : null;
    };
    return {
      sniper: top((p) => p.stats.finalWins), // чаще всех ближе всех в итоге
      gut: top((p) => p.stats.firstWins), // чаще всех ближе всех сразу
      rock: top((p) => p.stats.holds), // чаще всех «Держался»
    };
  }

  finish(reason, now) {
    const s = this.s;
    s.phase = "finished";
    s.phaseStart = now;
    s.phaseEnd = null;
    s.finishedReason = reason;
    s.awards = this.computeAwards();
    return [{ type: "final", reason }];
  }

  toLobby(now) {
    const s = this.s;
    const ev = s.phase === "lobby" || s.phase === "finished" ? [] : this.finish("host", now);
    s.phase = "lobby";
    s.players = s.players.filter((p) => !p.left);
    s.round = null;
    s.next = null;
    return ev.concat([{ type: "lobby" }]);
  }

  abort(now) {
    const s = this.s;
    if (s.phase === "lobby" || s.phase === "finished") return [];
    return this.finish("host", now);
  }

  // ---------- снимок для клиентов ----------

  // флажки на шкале до раскрытия: первые числа (блеф — ложным), без имён, в порядке seed; «свой» помечен у владельца
  flags(view, withNames) {
    const r = this.s.round;
    const ids = shuffled(Object.keys(r.first), mulberry32(r.seed));
    const out = ids.map((id, i) => {
      const f = { k: i, v: r.bluff[id] != null ? r.bluff[id] : r.first[id] };
      if (id === view) { f.mine = true; f.v = r.first[id]; if (r.bluff[id] != null) f.shown = r.bluff[id]; }
      if (withNames) f.pid = id;
      return f;
    });
    // «Второй леденец» стоит на шкале как ещё одно число (чей — так же не видно)
    ids.filter((id) => r.twin[id] != null).forEach((id, j) => {
      const f = { k: ids.length + j, v: r.twin[id] };
      if (id === view) { f.mine = true; f.twin = true; }
      if (withNames) f.pid = id;
      out.push(f);
    });
    return out;
  }

  // для «Последнего слова»: итоговые числа остальных, без имён. Державшийся блефующий показан ложным числом,
  // как на шкале (§3.1: настоящее — «никогда до раскрытия»); передумавший — новым, его блеф уже не действует
  lastFlags(view) {
    const r = this.s.round;
    const ids = shuffled(this.voters().map((p) => p.id).filter((id) => id !== view), mulberry32(r.seed + 3));
    return ids.map((id) => (!r.frozen[id] && r.revised[id] != null ? r.revised[id] : r.bluff[id] != null ? r.bluff[id] : r.first[id])).filter((v) => v != null)
      .map((v, i) => ({ k: i, v }));
  }

  publicQ(q, open) {
    const out = { id: q.id, q: q.q, unit: q.unit, lo: q.lo, hi: q.hi, scale: q.scale || "lin", cat: q.cat };
    if (open) { out.answer = q.answer; out.fact = q.fact || ""; }
    return out;
  }

  snapshot(now, view) {
    const s = this.s;
    const board = view === "board";
    const me = board ? null : this.player(view);
    const r = s.round;
    const shown = s.phase === "reveal" || s.phase === "scores";
    const inRound = r && ["intro", "guess", "scale", "last", "reveal", "scores"].includes(s.phase);
    let round = null;
    if (inRound) {
      round = {
        kind: r.kind,
        num: r.num,
        q: this.publicQ(r.q, shown),
        mult: this.mult(),
        only: r.only,
        viewUntil: s.phase === "scale" ? s.phaseStart + T.view : null,
        frozen: Object.entries(r.frozen).map(([target, by]) => ({ target, by })),
        lastWord: r.lastWord,
      };
      if (s.phase === "guess") round.ready = Object.keys(r.ready1);
      if (s.phase === "scale") round.ready = Object.keys(r.ready2);
      if (s.phase === "guess" || s.phase === "scale" || s.phase === "last") {
        round.voters = this.voters().filter((p) => p.online).map((p) => p.id);
      }
      if (s.phase === "scale" || s.phase === "last") round.flags = this.flags(view, !!(me && r.peek[me.id]));
      if (shown) {
        round.result = r.result;
        // раскрытие: всё про каждого — первое, показанное (блеф), итоговое, сыгранные карты
        round.entries = r.result.order.map((id) => ({
          pid: id,
          first: r.first[id] ?? null,
          bluff: r.bluff[id] ?? null,
          twin: r.twin[id] ?? null,
          final: r.final[id] ?? null,
          card: r.played[id] || null,
          frozen: !!r.frozen[id],
        }));
      }
    }
    let mePart = null;
    if (me) {
      const live = r && inRound;
      mePart = {
        id: me.id,
        cards: me.cards || [],
        inRound: !!r && this.voters().includes(me),
        first: live ? r.first[me.id] ?? null : null,
        bluff: live ? r.bluff[me.id] ?? null : null,
        twin: live ? r.twin[me.id] ?? null : null,
        mirror: live ? !!r.mirror[me.id] : false,
        ready1: live ? !!r.ready1[me.id] : false,
        ready2: live ? !!r.ready2[me.id] : false,
        revised: live ? r.revised[me.id] ?? null : null,
        played: live ? r.played[me.id] || null : null,
        frozen: live ? !!r.frozen[me.id] : false,
        peek: live ? !!r.peek[me.id] : false,
        lastFlags: live && s.phase === "last" && r.lastWord === me.id ? this.lastFlags(me.id) : null,
        row: shown && r.result ? r.result.rows[me.id] || null : null,
      };
    }
    return {
      phase: s.phase,
      serverNow: now,
      code: s.code,
      settings: s.settings,
      game: s.game,
      n: s.n,
      total: this.total(),
      phaseStart: s.phaseStart,
      phaseEnd: s.phaseEnd,
      round,
      awards: s.phase === "finished" ? s.awards || null : null,
      finishedReason: s.phase === "finished" ? s.finishedReason : null,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      avatarChoices: s.phase === "lobby" || s.phase === "finished" ? AVATAR_CHOICES : null,
      me: mePart,
      players: s.players.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        avatar: p.avatar,
        online: p.online,
        left: p.left,
        score: p.score,
        stats: s.phase === "finished" ? p.stats : undefined,
      })),
    };
  }
}

module.exports = {
  Game, T, REVEAL_STEP, DEFAULTS, MAX_PLAYERS, MIN_PLAYERS, TOTAL, CARDS, RANDOM_CARDS, CARD_PHASE, PUBLIC_CARDS,
  COLORS, AVATARS, AVATAR_CHOICES, NAME_MAX, clampSettings, cleanName, cleanText, nameKey, cleanNumber, distance,
  scoreQuestion, points,
};
