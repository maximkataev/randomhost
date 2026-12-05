"use strict";

// Тесты движка «Ближе всех» (docs/closest-spec.md §3, §3.1, §9). Запуск: node --test test-game.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { Game, T, scoreQuestion, distance, cleanNumber, RANDOM_CARDS } = require("./game");

const LIN = { id: "lin", q: "Высота", answer: 330, unit: "м", lo: 0, hi: 1000, scale: "lin", cat: "здания", fact: "f" };
const LOG = { id: "log", q: "Население", answer: 1e6, unit: "чел.", lo: 1e3, hi: 1e9, scale: "log", cat: "люди", fact: "f" };
const bank = (n = 20) => Array.from({ length: n }, (_, i) => ({ ...LIN, id: "q" + i, cat: i % 2 ? "a" : "b" }));

// предсказуемый rnd: всегда 0 (карты — «allin» + первая из RANDOM_CARDS, вопросы — первые свободные)
function setup({ players = 4, content = { ru: bank() }, rnd = () => 0 } = {}) {
  const g = Game.create({ settings: { lang: "ru" }, code: "TEST", rnd, content });
  const ids = [];
  for (let i = 0; i < players; i++) { const r = g.addPlayer({ id: "p" + i, name: "Игрок" + i, now: 0 }); ids.push(r.player.id); }
  return { g, ids };
}
function started(opts) {
  const x = setup(opts);
  const r = x.g.start(1000);
  assert.ok(r.ok);
  return x;
}
// довести вопрос до шкалы: все пишут числа
function toScale(g, ids, nums, now = 1000) {
  ids.forEach((id, i) => { if (nums[i] != null) assert.ok(g.guess(id, nums[i], now).ok); });
  if (g.s.phase === "guess") g.tick(g.s.phaseEnd);
  assert.equal(g.s.phase, "scale");
  return g.s.phaseStart + T.view;
}

test("близость: линейная — доля шкалы, логарифмическая — во сколько раз", () => {
  assert.equal(distance(330, LIN), 0);
  assert.equal(distance(430, LIN), 0.1);
  assert.ok(Math.abs(distance(1e7, LOG) - distance(1e5, LOG)) < 1e-12, "×10 и ÷10 одинаково далеко");
  assert.ok(distance(3e5, LOG) < distance(1e8, LOG));
});

test("числа: запятая, пробелы, мусор, ноль на лог-шкале", () => {
  assert.equal(cleanNumber("1 234,5", LIN), 1234.5);
  assert.equal(cleanNumber("abc", LIN), null);
  assert.equal(cleanNumber(Infinity, LIN), null);
  assert.equal(cleanNumber(1e16, LIN), null);
  assert.equal(cleanNumber(0, LOG), null);
  assert.equal(cleanNumber(-5, LIN), -5);
});

test("очки (05.12): ближе всех сначала +50, в итоге +100, держался ×2; за пересмотр ни плюса, ни минуса", () => {
  const ids = ["petya", "olya", "dima", "anya"];
  const first = { petya: 300, olya: 500, dima: 150, anya: 400 };
  const final = { petya: 300, olya: 380, dima: 250, anya: 600 };
  const { rows } = scoreQuestion({ q: LIN, ids, first, final });
  assert.equal(rows.petya.first, 50);
  assert.equal(rows.petya.final, 200);
  assert.ok(rows.petya.held);
  assert.equal(rows.petya.total, 250);
  assert.equal(rows.olya.total, 0);
  assert.equal(rows.anya.total, 0);
});

test("передумал и стал ближе всех — +100 без удвоения", () => {
  const { rows } = scoreQuestion({ q: LIN, ids: ["a", "b"], first: { a: 600, b: 100 }, final: { a: 320, b: 100 } });
  assert.equal(rows.a.final, 100);
  assert.equal(rows.a.total, 100);
  assert.equal(rows.b.first, 50, "сначала ближе был b");
});

test("ничьи не делятся: все ближайшие получают полностью", () => {
  const r2 = scoreQuestion({ q: LIN, ids: ["a", "b", "c"], first: { a: 300, b: 300, c: 900 }, final: { a: 300, b: 300, c: 900 } }).rows;
  assert.equal(r2.a.first, 50);
  assert.equal(r2.b.final, 200);
});

test("пропуски: только второе число — без удвоения; ничего — нет строки", () => {
  const { rows } = scoreQuestion({ q: LIN, ids: ["a", "b", "c"], first: { b: 900 }, final: { a: 330, b: 900 } });
  assert.equal(rows.a.final, 100);
  assert.equal(rows.a.held, false);
  assert.equal(rows.c, undefined);
});

test("Ва-банк: ×2, а без очков за вопрос — −50", () => {
  const q = { q: LIN, ids: ["a", "b"], first: { a: 330, b: 500 }, final: { a: 330, b: 700 } };
  assert.equal(scoreQuestion({ ...q, cards: { a: "allin" } }).rows.a.total, 500);
  assert.equal(scoreQuestion({ ...q, cards: { b: "allin" } }).rows.b.total, -50);
});

test("Второй леденец: считается лучшее из двух чисел", () => {
  const q = { q: LIN, ids: ["a", "b", "c"], first: { a: 900, b: 500, c: 100 }, final: { a: 900, b: 500, c: 100 } };
  const r = scoreQuestion({ ...q, twin: { a: 335 } }).rows;
  assert.equal(r.a.total, 250, "второе число ближе всех, первое не менял — держался");
});

test("финал ×2 на всё; в решающем очки только у лидеров", () => {
  const q = { q: LIN, ids: ["a", "b"], first: { a: 330, b: 500 }, final: { a: 330, b: 400 } };
  assert.equal(scoreQuestion({ ...q, mult: 2 }).rows.a.total, 500);
  assert.equal(scoreQuestion({ ...q, only: ["b"] }).rows.a.total, 0);
});

test("ход вопроса: догадка → шкала (4 с только смотреть) → пересмотр → раскрытие → счёт", () => {
  const { g, ids } = started();
  assert.equal(g.s.phase, "guess");
  const open = toScale(g, ids, [300, 500, 150, 400]);
  assert.equal(g.revise(ids[1], 350, open - 1).reason, "too_early");
  assert.ok(g.revise(ids[0], null, open).ok);
  assert.ok(g.revise(ids[1], 380, open).ok);
  assert.ok(g.revise(ids[2], 250, open).ok);
  assert.equal(g.revise(ids[2], 300, open).reason, "confirmed", "решение одно");
  g.revise(ids[3], 600, open);
  assert.equal(g.s.phase, "reveal", "все решили — досрочно");
  const pts = Object.fromEntries(g.present().map((p) => [p.id, p.score]));
  assert.deepEqual(pts, { p0: 250, p1: 0, p2: 0, p3: 0 });
  g.tick(g.s.phaseEnd);
  assert.equal(g.s.phase, "scores");
  g.tick(g.s.phaseEnd);
  assert.equal(g.s.phase, "guess");
  assert.equal(g.s.n, 1);
});

test("вписать то же число = «Оставить» (держался)", () => {
  const { g, ids } = started();
  const open = toScale(g, ids, [330, 500, 150, 400]);
  g.revise(ids[0], 330, open);
  ids.slice(1).forEach((id) => g.revise(id, null, open));
  assert.equal(g.s.round.result.rows.p0.final, 200);
});

test("тайны: до шкалы чужих чисел нет; на шкале без имён; ответ только на раскрытии", () => {
  const { g, ids } = started();
  g.guess(ids[0], 300, 1000);
  const s0 = JSON.stringify(g.snapshot(1000, ids[1]));
  assert.ok(!s0.includes("300"), "чужое число до шкалы");
  assert.ok(!s0.includes('"answer"'), "ответ до раскрытия");
  const open = toScale(g, ids, [null, 500, 150, 400]);
  const snap = g.snapshot(open, ids[1]);
  assert.equal(snap.round.flags.length, 4);
  assert.ok(snap.round.flags.every((f) => f.pid === undefined), "имён нет");
  assert.equal(snap.round.flags.filter((f) => f.mine).length, 1);
  assert.equal(g.snapshot(open, "board").round.flags.filter((f) => f.mine).length, 0);
  g.revise(ids[1], 350, open);
  const after = JSON.stringify(g.snapshot(open, ids[2]));
  assert.ok(!after.includes("350"), "новое число до раскрытия");
  assert.ok(!JSON.stringify(g.snapshot(open, "board")).includes('"answer"'));
});

test("карты: раздача — Ва-банк + одна из пяти", () => {
  let k = 0;
  const { g } = started({ rnd: (n) => (k++) % n });
  for (const p of g.present()) {
    assert.equal(p.cards[0], "allin");
    assert.ok(RANDOM_CARDS.includes(p.cards[1]));
  }
});

function withCard(g, id, card) { g.player(id).cards = ["allin", card]; }

test("Блеф: на шкале ложное число, у себя — настоящее, на раскрытии правда", () => {
  const { g, ids } = started();
  withCard(g, ids[0], "bluff");
  assert.ok(g.play(ids[0], "bluff", 800, 1000).ok);
  const open = toScale(g, ids, [300, 500, 150, 400]);
  const other = g.snapshot(open, ids[1]).round.flags.map((f) => f.v);
  assert.ok(other.includes(800) && !other.includes(300));
  const mine = g.snapshot(open, ids[0]).round.flags.find((f) => f.mine);
  assert.equal(mine.v, 300);
  assert.equal(mine.shown, 800);
  ids.forEach((id) => g.revise(id, null, open));
  assert.equal(g.s.round.result.rows.p0.final, 200, "очки по настоящему");
  const e = g.snapshot(g.s.phaseStart, "board").round.entries.find((x) => x.pid === ids[0]);
  assert.equal(e.bluff, 800);
  assert.equal(e.first, 300);
});

test("Подглядеть: имена у флажков только у сыгравшего; Блеф его тоже обманывает", () => {
  const { g, ids } = started();
  withCard(g, ids[0], "bluff");
  withCard(g, ids[1], "peek");
  g.play(ids[0], "bluff", 800, 1000);
  const open = toScale(g, ids, [300, 500, 150, 400]);
  assert.equal(g.play(ids[1], "peek", null, open - 1).reason, "too_early");
  assert.ok(g.play(ids[1], "peek", null, open).ok);
  const fl = g.snapshot(open, ids[1]).round.flags;
  assert.ok(fl.every((f) => f.pid));
  assert.equal(fl.find((f) => f.pid === ids[0]).v, 800);
  assert.ok(g.snapshot(open, ids[2]).round.flags.every((f) => !f.pid));
  assert.ok(!JSON.stringify(g.snapshot(open, ids[2])).includes('"peek":true'), "что подглядели — не видно");
  assert.ok(!JSON.stringify(g.snapshot(open, "board")).includes(ids[1] + '":"peek'), "сыгранная скрытая карта не видна");
});

test("Заморозка: цель не может передумать, уже поданное число отменяется, видно всем", () => {
  const { g, ids } = started();
  withCard(g, ids[0], "freeze");
  const open = toScale(g, ids, [300, 500, 150, 400]);
  g.revise(ids[1], 340, open);
  assert.ok(g.play(ids[0], "freeze", ids[1], open).ok);
  assert.deepEqual(g.snapshot(open, ids[2]).round.frozen, [{ target: ids[1], by: ids[0] }]);
  assert.equal(g.play(ids[0], "freeze", ids[2], open).reason, "no_card");
  g.revise(ids[0], null, open); g.revise(ids[2], null, open); g.revise(ids[3], null, open);
  assert.equal(g.s.round.final[ids[1]], 500, "передуманное отменено");
});

test("Заморозка: на себя и на чужого нельзя", () => {
  const { g, ids } = started();
  withCard(g, ids[0], "freeze");
  const open = toScale(g, ids, [300, 500, 150, 400]);
  assert.equal(g.play(ids[0], "freeze", ids[0], open).reason, "bad_target");
  assert.equal(g.play(ids[0], "freeze", "nobody", open).reason, "bad_target");
});

test("Последнее слово: отдельная фаза, видит новые числа остальных без имён, решает последним", () => {
  const { g, ids } = started();
  withCard(g, ids[3], "last");
  const open = toScale(g, ids, [300, 500, 150, 900]);
  assert.ok(g.play(ids[3], "last", null, open).ok);
  assert.equal(g.snapshot(open, ids[0]).round.lastWord, ids[3]);
  g.revise(ids[0], null, open); g.revise(ids[1], 360, open); g.revise(ids[2], null, open);
  assert.equal(g.s.phase, "last");
  const me = g.snapshot(g.s.phaseStart, ids[3]).me;
  assert.deepEqual(me.lastFlags.map((f) => f.v).sort((a, b) => a - b), [150, 300, 360]);
  assert.ok(me.lastFlags.every((f) => !f.pid));
  assert.equal(g.snapshot(g.s.phaseStart, ids[0]).me.lastFlags, null);
  assert.equal(g.revise(ids[0], 1, g.s.phaseStart).reason, "not_yours");
  assert.ok(g.revise(ids[3], 330, g.s.phaseStart).ok);
  assert.equal(g.s.phase, "reveal");
  assert.equal(g.s.round.result.rows[ids[3]].final, 100);
});

test("Последнее слово не видит настоящее число державшегося блефующего (Б8)", () => {
  const { g, ids } = started();
  withCard(g, ids[0], "bluff"); withCard(g, ids[1], "bluff"); withCard(g, ids[3], "last");
  assert.ok(g.play(ids[0], "bluff", 800, 1000).ok);
  assert.ok(g.play(ids[1], "bluff", 700, 1000).ok);
  const open = toScale(g, ids, [300, 500, 150, 900]);
  assert.ok(g.play(ids[3], "last", null, open).ok);
  g.revise(ids[0], null, open); g.revise(ids[1], 450, open); g.revise(ids[2], null, open);
  const seen = g.snapshot(g.s.phaseStart, ids[3]).me.lastFlags.map((f) => f.v).sort((a, b) => a - b);
  assert.deepEqual(seen, [150, 450, 800], "державшийся — ложным 800, не 300; передумавший — новым 450");
});

test("Последнее слово — одно на вопрос, второй оставляет карту; Заморозка его бьёт", () => {
  const { g, ids } = started();
  withCard(g, ids[2], "last"); withCard(g, ids[3], "last"); withCard(g, ids[0], "freeze");
  const open = toScale(g, ids, [300, 500, 150, 900]);
  assert.ok(g.play(ids[2], "last", null, open).ok);
  assert.equal(g.play(ids[3], "last", null, open).reason, "last_taken");
  assert.ok(g.player(ids[3]).cards.includes("last"));
  assert.ok(g.play(ids[0], "freeze", ids[2], open).ok);
  assert.equal(g.s.round.lastWord, null);
  g.revise(ids[0], null, open); g.revise(ids[1], null, open); g.revise(ids[3], null, open);
  assert.equal(g.s.phase, "reveal", "фазы «last» нет");
});

test("Последнее слово: игрок пропал — фаза закрывается по таймеру", () => {
  const { g, ids } = started();
  withCard(g, ids[3], "last");
  const open = toScale(g, ids, [300, 500, 150, 900]);
  g.play(ids[3], "last", null, open);
  [0, 1, 2].forEach((i) => g.revise(ids[i], null, open));
  assert.equal(g.s.phase, "last");
  g.tick(g.s.phaseEnd);
  assert.equal(g.s.phase, "reveal");
  assert.equal(g.s.round.final[ids[3]], 900);
});

test("карты: одна за вопрос, фазы, Ва-банк недоступен в финале", () => {
  const { g, ids } = started();
  withCard(g, ids[0], "mirror");
  assert.equal(g.play(ids[0], "mirror", null, 1000).reason, "wrong_phase");
  assert.ok(g.play(ids[0], "allin", null, 1000).ok);
  const open = toScale(g, ids, [300, 500, 150, 400]);
  assert.equal(g.play(ids[0], "mirror", null, open).reason, "one_per_question");
  g.s.round.kind = "final";
  withCard(g, ids[1], "bluff");
  // в финале Ва-банк отклоняется даже в своей фазе
  g.s.phase = "guess";
  assert.equal(g.play(ids[1], "allin", null, open).reason, "no_allin_here");
});

test("Зеркало: Заморозка отскакивает в того, кто её сыграл", () => {
  const { g, ids } = started();
  withCard(g, ids[0], "mirror");
  withCard(g, ids[1], "freeze");
  const open = toScale(g, ids, [300, 500, 150, 400]);
  assert.ok(g.play(ids[0], "mirror", null, open).ok);
  const res = g.play(ids[1], "freeze", ids[0], open);
  assert.ok(res.ok);
  assert.equal(g.s.round.frozen[ids[1]], ids[0], "заморожен тот, кто морозил");
  assert.equal(g.s.round.frozen[ids[0]], undefined);
  assert.ok(res.events.some((e) => e.type === "mirror"));
});

test("раздача: Ва-банк и две разные случайные карты", () => {
  const { g, ids } = started();
  const c = g.player(ids[0]).cards;
  assert.equal(c[0], "allin");
  assert.equal(c.length, 3);
  assert.notEqual(c[1], c[2]);
});

test("партия: 7 вопросов, последний — финал ×2, ничья лидеров → решающий только между ними", () => {
  const { g, ids } = started();
  let guard = 0;
  while (g.s.phase !== "finished" && guard++ < 500) {
    if (g.s.phase === "guess") {
      // все пишут одно и то же: все ничьи, счёт равный → решающий вопрос
      ids.forEach((id) => g.guess(id, 330, g.s.phaseStart));
    } else g.tick(g.s.phaseEnd);
    if (g.s.round && g.s.round.kind === "final") assert.equal(g.mult(), 2);
  }
  assert.equal(g.s.phase, "finished");
  assert.equal(g.s.n, 7);
  assert.ok(g.s.deciderDone, "был решающий");
});

test("пауза при < 3 на связи и выход из неё", () => {
  const { g, ids } = started();
  g.setOnline(ids[0], false, 1000);
  g.setOnline(ids[1], false, 1000);
  ids.slice(2).forEach((id) => g.guess(id, 1, 1000));
  g.tick(g.s.phaseEnd);
  const open = g.s.phaseStart + T.view;
  ids.slice(2).forEach((id) => g.revise(id, null, open));
  g.tick(g.s.phaseEnd); g.tick(g.s.phaseEnd); g.tick(g.s.phaseEnd);
  assert.equal(g.s.phase, "pause");
  g.setOnline(ids[0], true, g.s.phaseStart + 10);
  assert.equal(g.s.phase, "guess");
});

test("два вопроса подряд без чисел — партия останавливается", () => {
  const { g } = started();
  for (let i = 0; i < 20 && g.s.phase !== "finished"; i++) g.tick(g.s.phaseEnd);
  assert.equal(g.s.phase, "finished");
  assert.equal(g.s.finishedReason, "idle");
});

test("вошедший посреди партии: без очков, карты — если осталось ≥ 3 вопросов", () => {
  const { g } = started();
  const r = g.addPlayer({ id: "late", name: "Поздний", now: 5000 });
  assert.equal(r.player.cards.length, 3);
  assert.equal(g.guess("late", 1, 5000).reason, "late", "в текущем вопросе не играет");
  g.s.n = 8;
  assert.equal(g.addPlayer({ id: "late2", name: "Совсем", now: 6000 }).player.cards.length, 0);
});

test("дамп: состояние сериализуется и поднимается", () => {
  const { g, ids } = started();
  toScale(g, ids, [300, 500, 150, 400]);
  const g2 = Game.from(JSON.parse(JSON.stringify(g.s)), () => 0, { ru: bank() });
  assert.equal(g2.snapshot(g.s.phaseStart, ids[0]).round.flags.length, 4);
});
