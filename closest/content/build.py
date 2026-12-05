#!/usr/bin/env python3
"""Собирает content/part-*.json в content/ru.json (банк «Ближе всех», closest-spec.md §6). Запуск: python3 content/build.py"""
import glob, json, os
here = os.path.dirname(os.path.abspath(__file__))
qs = []
for f in sorted(glob.glob(os.path.join(here, "part-*.json"))):
    qs += json.load(open(f, encoding="utf-8"))
json.dump({"questions": qs}, open(os.path.join(here, "ru.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(len(qs), "вопросов →", "ru.json")
