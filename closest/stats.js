"use strict";

/*
 * Анонимные счётчики по вопросам для правки банка (closest-spec.md §6): сколько первых догадок, сколько из них близко
 * (≤ 5 % шкалы), сколько передумали и скольким это помогло. Идентификаторов игроков нет. Берём только вопросы с ≥ 3 догадками
 * (отфильтровывает движок), не больше 3 раз одного вопроса от одной комнаты за 24 ч.
 * Файл лежит в томе (STATS_FILE, по умолчанию state/qstats.json); если он недоступен, игра не падает.
 */

const fs = require("fs");
const path = require("path");

const FILE = process.env.STATS_FILE || path.join(__dirname, "state", "qstats.json");
const ROOM_CAP = 3; // раундов одного вопроса от одной комнаты…
const ROOM_WINDOW_MS = 24 * 60 * 60 * 1000; // …за 24 ч (§6)
const MAX_IDS = 20000; // потолок записей: чужой id из подделанного события не раздувает файл

let data = {}; // id → {rounds, n, firstHit, changed, better}
let dirty = false;
const perRoom = new Map(); // "код|id" → {n: сколько раз учтено, since: когда началось окно}

function load() {
  try {
    if (fs.existsSync(FILE)) data = JSON.parse(fs.readFileSync(FILE, "utf8")) || {};
  } catch (err) {
    console.warn("[closest] статистика не прочиталась:", err.message);
    data = {};
  }
}

function record(room, e) {
  if (!e || typeof e.id !== "string" || e.id.length > 40) return;
  const key = room + "|" + e.id;
  const t = Date.now();
  let have = perRoom.get(key);
  if (!have || t - have.since > ROOM_WINDOW_MS) have = { n: 0, since: t };
  if (have.n >= ROOM_CAP) return;
  if (!data[e.id] && Object.keys(data).length >= MAX_IDS) return;
  if (perRoom.size > 50000) {
    for (const [k, v] of perRoom) if (t - v.since > ROOM_WINDOW_MS) perRoom.delete(k);
    if (perRoom.size > 50000) perRoom.clear();
  }
  have.n++;
  perRoom.set(key, have);
  const d = data[e.id] || (data[e.id] = { rounds: 0, n: 0, firstHit: 0, changed: 0, better: 0 });
  d.rounds++; d.n += e.n | 0; d.firstHit += e.firstHit | 0; d.changed += e.changed | 0; d.better += e.better | 0;
  dirty = true;
}

function flush() {
  if (!dirty) return;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE + ".tmp", JSON.stringify(data));
    fs.renameSync(FILE + ".tmp", FILE);
    dirty = false;
  } catch (err) {
    console.warn("[closest] статистика не записалась:", err.message);
  }
}

module.exports = { load, record, flush, get: () => data, _resetRoomWindow: () => perRoom.clear(), _perRoom: perRoom };
