"use strict";

/*
 * Банк вопросов (closest-spec.md §6): content/{ru,en,el}.json → { questions: [{id, q, answer, unit, lo, hi, scale, fact, cat, src}] }.
 * Банки пишутся под каждый язык отдельно, не переводом; id уникален внутри языка — по нему комната помнит сыгранные вопросы.
 */

const fs = require("fs");
const path = require("path");

const LANGS = ["ru", "en", "el"];
const CATS = ["годы", "здания", "природа", "космос", "тело", "животные", "люди", "еда", "техника", "спорт", "быт", "история", "география", "деньги"];

function load(dir = path.join(__dirname, "content")) {
  const out = {};
  for (const lang of LANGS) {
    const file = path.join(dir, lang + ".json");
    out[lang] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).questions || [] : [];
  }
  return out;
}

module.exports = load(process.env.CONTENT_DIR || undefined);
module.exports.load = load;
module.exports.LANGS = LANGS;
module.exports.CATS = CATS;
