"use strict";

/*
 * Пульт для агентов-игроков «Ближе всех»: игра из командной строки, по одной команде за вызов.
 *   node play.js <base> <code> <name> join             — сесть за стол (имя — как в игре)
 *   node play.js <base> <code> <name> state            — что сейчас на экране у этого игрока
 *   node play.js <base> <code> <name> wait [сек]       — ждать смены фазы/вопроса (по умолчанию до 120 с), потом state
 *   node play.js <base> <code> <name> guess <число>    — первая догадка (окончательно)
 *   node play.js <base> <code> <name> keep             — «Оставить» в пересмотре / в Последнем слове
 *   node play.js <base> <code> <name> revise <число>   — «Передумать» на новое число
 *   node play.js <base> <code> <name> card <карта> [арг] — allin | bluff <число> | twin <число> | peek | freeze <имя> | mirror | last
 *   node play.js <base> <code> <name> leave            — выйти из комнаты по-честному
 *   node play.js <base> <code> <name> raw '<json>'     — отправить любое сообщение (проверка устойчивости)
 *   node play.js <base> <code> host <hostToken> start|end|lobby|short on|off|lang ru|en|el|kick <имя>
 * Токен игрока хранится в state/play-<code>-<name>.json. Комнаты для агентов создают с speed < 1 (только dev):
 * сроки фаз растягиваются, и у агента есть время подумать. Протокол — docs/closest-spec.md §9.1.
 */

const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");

const [base, code, name, cmd, ...rest] = process.argv.slice(2);
if (!base || !code || !name || !cmd) { console.log("usage: node play.js <base> <code> <name> <cmd> [...]"); process.exit(2); }
const wsUrl = base.replace(/^http/, "ws") + "/closest/ws?r=" + encodeURIComponent(code);
const tokFile = path.join(__dirname, "state", `play-${code}-${name.replace(/[^\p{L}\p{N}]/gu, "_")}.json`);

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const inbox = [];
    let waiter = null;
    ws.on("message", (raw) => { const m = JSON.parse(raw); inbox.push(m); if (waiter) { const w = waiter; waiter = null; w(); } });
    ws.on("open", () => resolve({ ws, next: (ms) => new Promise((r) => { if (inbox.length) return r(inbox.shift()); const t = setTimeout(() => { waiter = null; r(null); }, ms); waiter = () => { clearTimeout(t); r(inbox.shift()); }; }), send: (m) => ws.send(JSON.stringify(m)) }));
    ws.on("error", reject);
    ws.on("unexpected-response", (_req, res) => reject(new Error("комната недоступна: HTTP " + res.statusCode)));
  });
}

async function session() {
  const c = await connect();
  let state = null, me = null;
  for (;;) { const m = await c.next(5000); if (!m) break; if (m.type === "hello") { state = m.state; break; } }
  if (name === "host") {
    c.send({ type: "host", token: cmd });
    return { c, state, me: null };
  }
  let token = null;
  try { token = JSON.parse(fs.readFileSync(tokFile, "utf8")).token; } catch {}
  if (cmd === "join" && !token) c.send({ type: "join", name });
  else if (token) c.send({ type: "join", token });
  else { console.log("сначала: join"); process.exit(1); }
  for (;;) {
    const m = await c.next(5000);
    if (!m) break;
    if (m.type === "joined") {
      me = m.playerId;
      fs.mkdirSync(path.dirname(tokFile), { recursive: true });
      fs.writeFileSync(tokFile, JSON.stringify({ token: m.token || token }));
      if (m.name && m.name !== name) console.log(`(сервер посадил тебя под именем «${m.name}»)`);
    }
    if (m.type === "state") state = m.state;
    if (m.type === "error" || m.type === "rejected") { console.log("ОТКАЗ ПРИ ВХОДЕ: " + (m.reason || m.error)); if (!me) { console.log(describe(state || {})); process.exit(1); } }
    if (me && state && state.me) break;
  }
  return { c, state, me };
}

const fmt = (v) => (v == null ? "—" : Number(v).toLocaleString("ru-RU", { maximumFractionDigits: 6 }));

function describe(s) {
  if (!s || !s.phase) return "нет состояния";
  const P = (id) => (s.players.find((p) => p.id === id) || { name: "?" }).name;
  const out = [];
  const left = s.phaseEnd ? Math.max(0, Math.round((s.phaseEnd - s.serverNow) / 1000)) : null;
  const r = s.round;
  const inGame = s.phase !== "lobby" && s.phase !== "finished";
  out.push(`ФАЗА: ${s.phase}${inGame && r && r.num ? ` · вопрос ${r.num}/${s.total}` : ""}${r && r.kind === "decider" ? " · РЕШАЮЩИЙ" : ""}${r && r.mult > 1 ? ` ×${r.mult}` : ""}${inGame && left != null ? ` · осталось ~${left} игровых с` : ""}`);
  const my = s.me;
  if (s.phase === "lobby") out.push(`В лобби: ${s.players.filter((p) => !p.left).map((p) => p.name + (p.online ? "" : " (офлайн)")).join(", ")}. Ждём, пока ведущий начнёт.`);
  if (r) {
    out.push(`ВОПРОС: «${r.q.q}», в ${r.q.unit}. Шкала ${fmt(r.q.lo)} … ${fmt(r.q.hi)} (${r.q.scale === "log" ? "логарифмическая" : "линейная"})`);
    if (r.only) out.push(`Решающий: играют только ${r.only.map(P).join(", ")}`);
  }
  if (my && r) {
    out.push(`ТВОИ КАРТЫ: ${my.cards.length ? my.cards.join(", ") : "нет"}${my.played ? ` · в этом вопросе сыграна: ${my.played}` : ""}`);
    if (!my.inRound && inGame) out.push("Ты не участвуешь в этом вопросе (вошёл позже или решающий не твой).");
  }
  if (s.phase === "guess" && r && my) {
    out.push(my.ready1 ? `Твоя догадка: ${fmt(my.first)}${my.bluff != null ? ` (на шкале покажут блеф ${fmt(my.bluff)})` : ""}. Ждём остальных.` : "ЗАДАЧА: напиши число → guess <число>. Можно сыграть allin, bluff <число> или twin <число>.");
  }
  if ((s.phase === "guess" || s.phase === "scale") && r) out.push(`Решили: ${(r.ready || []).map(P).join(", ") || "никто"} (${(r.ready || []).length}/${(r.voters || []).length})`);
  if ((s.phase === "scale" || s.phase === "last") && r) {
    out.push("ШКАЛА (числа всех, без имён): " + (r.flags || []).slice().sort((a, b) => a.v - b.v).map((f) => `${fmt(f.v)}${f.mine ? " ← ТВОЁ" + (f.shown != null ? ` (другим показан блеф ${fmt(f.shown)})` : "") : ""}${f.pid ? ` [${P(f.pid)}]` : ""}`).join(", "));
    if (r.frozen && r.frozen.length) out.push("Заморозка: " + r.frozen.map((f) => `${P(f.by)} → ${P(f.target)}`).join(", "));
    if (r.lastWord) out.push(`Последнее слово берёт: ${P(r.lastWord)}`);
    if (s.phase === "scale" && my) {
      const early = r.viewUntil && s.serverNow < r.viewUntil;
      if (my.frozen) out.push("ТЕБЯ ЗАМОРОЗИЛИ: передумать нельзя.");
      else if (my.ready2) out.push(`Ты решил${my.revised != null ? `: передумал на ${fmt(my.revised)}` : ": оставить"}. Ждём остальных.`);
      else out.push(`${early ? "Первые секунды — только смотреть. " : ""}ЗАДАЧА: держаться своего (keep) или передумать (revise <число>). Карты здесь: peek, freeze <имя>, mirror, last.`);
    }
  }
  if (s.phase === "last" && my) {
    if (my.lastFlags) out.push("ТВОЁ ПОСЛЕДНЕЕ СЛОВО. Новые числа остальных: " + my.lastFlags.map((f) => fmt(f.v)).join(", ") + " → keep или revise <число>");
    else out.push("Ждём, пока игрок с Последним словом решит.");
  }
  if ((s.phase === "reveal" || s.phase === "scores") && r && r.result) {
    out.push(`ОТВЕТ: ${fmt(r.q.answer)} ${r.q.unit}${r.q.fact ? ` — ${r.q.fact}` : ""}`);
    for (const e of r.entries || []) {
      const row = r.result.rows[e.pid] || {};
      out.push(`  ${P(e.pid)}: сначала ${fmt(e.first)}${e.bluff != null ? ` (блеф ${fmt(e.bluff)})` : ""} → итог ${fmt(e.final)}${e.card ? ` [${e.card}]` : ""}${e.frozen ? " [заморожен]" : ""} = ${row.total >= 0 ? "+" : ""}${row.total}`);
    }
    if (my && my.row) out.push(`Твои очки за вопрос: ${my.row.total >= 0 ? "+" : ""}${my.row.total}`);
  }
  if (s.phase === "scores" || s.phase === "finished" || s.phase === "reveal") {
    out.push("СЧЁТ: " + s.players.filter((p) => !p.left).sort((a, b) => b.score - a.score).map((p) => `${p.name} ${p.score}`).join(", "));
  }
  if (s.phase === "pause") out.push("ПАУЗА: ждём игроков (меньше 3 на связи).");
  if (s.phase === "finished") out.push("ИГРА ОКОНЧЕНА." + (s.finishedReason && s.finishedReason !== "done" ? ` (${s.finishedReason})` : ""));
  return out.join("\n");
}

(async () => {
  const { c, state: first } = await session();
  let state = first;
  const act = async (msg) => {
    await new Promise((r) => setTimeout(r, 200));
    for (let m; (m = await c.next(50));) if (m.type === "state") state = m.state;
    c.send(msg);
    const until = Date.now() + 700;
    while (Date.now() < until) {
      const m = await c.next(until - Date.now());
      if (!m) break;
      if (m.type === "rejected") { console.log("ОТКАЗ: " + m.reason); break; }
      if (m.type === "error") { console.log("ОШИБКА: " + m.error); break; }
      if (m.type === "state") state = m.state;
    }
  };
  const idByName = (n) => { const p = (state.players || []).find((x) => !x.left && x.name.toLowerCase() === String(n || "").toLowerCase()); return p ? p.id : n; };
  if (name === "host") {
    await new Promise((r) => setTimeout(r, 300));
    const [a, b] = rest;
    if (a === "start") await act({ type: "start" });
    if (a === "end") await act({ type: "end" });
    if (a === "lobby") await act({ type: "lobby" });
    if (a === "short") await act({ type: "settings", settings: { short: b !== "off" } });
    if (a === "lang") await act({ type: "settings", settings: { lang: b } });
    if (a === "kick") await act({ type: "kick", playerId: idByName(b) });
    console.log(describe(state));
    process.exit(0);
  }
  const sig = (s) => s.phase + ":" + (s.round ? s.round.num + s.round.kind : "");
  if (cmd === "guess") await act({ type: "guess", value: rest.join(" ") });
  if (cmd === "keep") await act({ type: "revise", value: null });
  if (cmd === "revise") await act({ type: "revise", value: rest.join(" ") });
  if (cmd === "card") {
    const [card, ...arg] = rest;
    const a = card === "freeze" ? idByName(arg.join(" ")) : card === "bluff" || card === "twin" ? arg.join(" ") : undefined;
    await act({ type: "card", card, arg: a });
  }
  if (cmd === "leave") { await act({ type: "leave" }); try { fs.unlinkSync(tokFile); } catch {} }
  if (cmd === "raw") { let m; try { m = JSON.parse(rest.join(" ")); } catch { console.log("не JSON"); process.exit(1); } await act(m); }
  if (cmd === "wait") {
    const start = sig(state);
    const until = Date.now() + 1000 * Number(rest[0] || 120);
    while (Date.now() < until && sig(state) === start) {
      const m = await c.next(until - Date.now());
      if (m && m.type === "state") state = m.state;
    }
  }
  console.log(describe(state));
  c.ws.close();
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
