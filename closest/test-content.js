"use strict";

// Проверка банков «Ближе всех» (docs/closest-spec.md §6). Запуск: node --test test-content.js
const test = require("node:test");
const assert = require("node:assert/strict");
const CONTENT = require("./content");

const tOf = (q) => q.scale === "log"
  ? (Math.log(q.answer) - Math.log(q.lo)) / (Math.log(q.hi) - Math.log(q.lo))
  : (q.answer - q.lo) / (q.hi - q.lo);

for (const lang of CONTENT.LANGS) {
  const bank = CONTENT[lang];
  if (!bank.length) continue;
  test(`${lang}: формат карточек`, () => {
    const ids = new Set();
    for (const q of bank) {
      const at = `${lang}/${q.id}`;
      assert.match(q.id, /^[a-z0-9-]{2,40}$/, at);
      assert.ok(!ids.has(q.id), "дубль id " + at);
      ids.add(q.id);
      assert.ok(typeof q.q === "string" && q.q.length >= 8 && q.q.length <= 140, "текст " + at);
      assert.ok(typeof q.unit === "string" && q.unit.length <= 12, "единица " + at);
      assert.ok(["lin", "log"].includes(q.scale), "шкала " + at);
      for (const k of ["answer", "lo", "hi"]) assert.ok(Number.isFinite(q[k]), k + " " + at);
      assert.ok(q.lo < q.answer && q.answer < q.hi, "lo < answer < hi " + at);
      if (q.scale === "log") assert.ok(q.lo > 0, "лог-шкала с lo > 0 " + at);
      assert.ok(CONTENT.CATS.includes(q.cat), "категория " + at + ": " + q.cat);
      assert.ok(typeof q.fact === "string" && q.fact.length <= 160, "fact " + at);
      assert.ok(Array.isArray(q.src) && q.src.length >= 2 && q.src.every((u) => /^https?:\/\//.test(u)), "два источника " + at);
    }
  });
  test(`${lang}: ответ не у края шкалы и не всегда в середине`, () => {
    const edge = bank.filter((q) => { const t = tOf(q); return t < 0.08 || t > 0.92; }).map((q) => q.id);
    assert.deepEqual(edge, [], "ответ у края");
    const mid = bank.filter((q) => { const t = tOf(q); return t >= 0.4 && t <= 0.6; }).length;
    assert.ok(mid / bank.length <= 0.25, `в середине ${mid} из ${bank.length}`);
  });
  test(`${lang}: одинаковых вопросов нет`, () => {
    const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const seen = new Map();
    for (const q of bank) {
      const k = norm(q.q);
      assert.ok(!seen.has(k), `повтор: ${q.id} и ${seen.get(k)}`);
      seen.set(k, q.id);
    }
  });
}
