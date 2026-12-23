# -*- coding: utf-8 -*-
"""内蔵カードの台帳（src/catalog/builtins.json）と、まだ台帳へ移していない所の食い違いを調べる。

docs/V2.4_スキルカードと台帳_構想_2026-12-23.md §3.2。設定画面の項目は段階0b で台帳へ移した。
段階0c でメニューと指南も台帳から作るようになったら、この検査は役目を終える。

    python scripts/check_catalog.py      # 食い違いがあれば一覧を出して終了コード 1

Rust 側（run_builtin と台帳の突き合わせ）は `cargo test --lib catalog::` が見る。
"""
from __future__ import annotations

import io
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 専用の設定画面を持つので台帳に dialog が無くてよいもの。
OWN_DIALOG = {"ai", "t2i", "agent", "construct"}
# コンストラクタに組ませない（指南に出さない）もの。
NOT_IN_GUIDE = {"ai", "t2i", "t23d", "agent", "construct", "select", "voice_send", "import_new",
                "tap", "ask", "loop", "text_concat"}


def read(rel: str) -> str:
    return io.open(os.path.join(REPO, rel), encoding="utf-8").read()


def main() -> int:
    data = json.loads(read("src/catalog/builtins.json"))
    cat = {b["name"] for b in data["builtins"]}
    problems: list[str] = []

    # 設定画面の項目（段階0b で台帳の dialog へ移した）。専用画面のカード以外は dialog を持つ。
    with_dialog = {b["name"] for b in data["builtins"] if b.get("dialog")}
    for n in sorted(cat - with_dialog - OWN_DIALOG):
        problems.append(f"台帳の {n} に設定画面の項目（dialog）がありません（専用画面なら OWN_DIALOG へ）")
    for n in sorted(with_dialog & OWN_DIALOG):
        problems.append(f"台帳の {n} は専用画面（OWN_DIALOG）なのに dialog があります")
    for o in data["op_cards"]:
        if not o["name"].startswith("op_"):
            problems.append(f"op_cards の {o['name']} は op_ で始まりません")

    # コンストラクタの指南（construct_guide.md の「builtin の name」の節）。
    guide = read("python/construct_guide.md")
    sec = guide[guide.index("### builtin の name"):]
    sec = sec[:sec.index("\n### ", 1)]
    named = set(re.findall(r"`([a-z][a-z0-9_]+)`", sec)) & ({n for n in re.findall(r"[a-z0-9_]+", sec)})
    named = {n for n in named if "_" in n or n in cat}
    for n in sorted(named - cat):
        if n in {"pattern", "replacement", "lines", "delimiter", "fields", "lang", "output_ext",
                 "index", "path", "width", "format"}:
            continue  # 設定キー
        problems.append(f"指南（construct_guide.md）にあって台帳に無い: {n}")
    for n in sorted(cat - named - NOT_IN_GUIDE):
        problems.append(f"台帳にあって指南（construct_guide.md）に無い: {n}（組ませないなら NOT_IN_GUIDE へ）")

    if problems:
        print("\n".join(problems))
        return 1
    print(f"台帳 {len(cat)} 件: 設定画面の項目・指南と食い違いなし")
    return 0


if __name__ == "__main__":
    sys.exit(main())
