#!/usr/bin/env python3
"""Перераспределяет lo/hi в content/part-*.json так, чтобы позиция ответа t была примерно равномерной в [0.1, 0.9]
(closest-spec.md §6: ответ не должен угадываться по положению). Ширина шкалы сохраняется, границы округляются до «круглых».
Детерминированно (seed по id). Запуск: python3 content/rebound.py"""
import glob, json, math, os, random

def nice_step(w):
    e = 10 ** math.floor(math.log10(w / 10))
    for m in (1, 2, 5, 10):
        if w / (m * e) <= 12: return m * e
    return 10 * e

def nice_log(x, up):
    e = 10 ** math.floor(math.log10(x)); 
    cands = [m * e for m in (1, 2, 3, 5, 10)] + [m * e / 10 for m in (5,)]
    cands = sorted(set(cands + [e * 10 * m for m in (1, 2)]))
    return min([c for c in cands if c >= x], default=x) if up else max([c for c in cands if c <= x], default=x)

def tpos(q):
    if q["scale"] == "log": return (math.log(q["answer"]) - math.log(q["lo"])) / (math.log(q["hi"]) - math.log(q["lo"]))
    return (q["answer"] - q["lo"]) / (q["hi"] - q["lo"])

here = os.path.dirname(os.path.abspath(__file__))
for f in sorted(glob.glob(os.path.join(here, "part-*.json"))):
    qs = json.load(open(f, encoding="utf-8"))
    for q in qs:
        a = q["answer"]; rnd = random.Random(q["id"])
        for _ in range(60):
            t = rnd.uniform(0.4, 0.6) if rnd.random() < 0.18 else rnd.choice([rnd.uniform(0.1, 0.4), rnd.uniform(0.6, 0.9)])
            if q["scale"] == "log":
                L = min(math.log(q["hi"]) - math.log(q["lo"]), math.log(3000))  # не шире ×3000: иначе края шкалы нелепые
                lo = nice_log(math.exp(math.log(a) - t * L), False)
                if a >= 10 and lo < 1: continue  # «0,03 млрд нейронов» — не годится
                hi = nice_log(math.exp(math.log(lo) + L), True)
                cand = {**q, "lo": lo, "hi": hi}
            else:
                W = q["hi"] - q["lo"]; st = nice_step(W)
                lo = math.floor((a - t * W) / st) * st
                if q["lo"] >= 0 and a > 0 and q.get("unit") != "год" and lo < 0:
                    # положительная величина: низ шкалы — ноль, нужную позицию даёт верх
                    W = a / t; st = nice_step(W); lo = 0
                hi = lo + math.ceil(W / st) * st
                cand = {**q, "lo": int(lo) if float(lo).is_integer() else lo, "hi": int(hi) if float(hi).is_integer() else hi}
            mid = lambda x: 0.4 <= x <= 0.6
            if cand["lo"] < a < cand["hi"] and 0.08 <= tpos(cand) <= 0.92 and mid(tpos(cand)) == mid(t):
                cl = lambda v: int(v) if float(v).is_integer() else float(f"{v:.12g}")
                q.update(lo=cl(cand["lo"]), hi=cl(cand["hi"])); break
    json.dump(qs, open(f, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

allq = [q for f in sorted(glob.glob(os.path.join(here, "part-*.json"))) for q in json.load(open(f, encoding="utf-8"))]
ts = [tpos(q) for q in allq]
bins = [0] * 10
for t in ts: bins[min(9, int(t * 10))] += 1
print(len(allq), "вопросов; по десятым шкалы:", bins, "; в середине [0.4,0.6]:", sum(0.4 <= t <= 0.6 for t in ts))
