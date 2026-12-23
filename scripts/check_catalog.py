# -*- coding: utf-8 -*-
"""内蔵カードの台帳（src/catalog/builtins.json）と、まだ台帳へ移していない所の食い違いを調べる。

docs/V2.4_スキルカードと台帳_構想_2026-12-23.md §3.2。段階0b・0c で設定画面とメニューと指南を
台帳から作るようになったら、この検査は役目を終える。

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

# 専用の設定画面を持つので BUILTIN_SCHEMAS に無くてよいもの。
OWN_DIALOG = {"ai", "t2i", "agent", "construct"}
# コンストラクタに組ませない（指南に出さない）もの。
NOT_IN_GUIDE = {"ai", "t2i", "t23d", "agent", "construct", "select", "voice_send", "import_new",
                "tap", "ask", "loop", "text_concat"}


def read(rel: str) -> str:
    return io.open(os.path.join(REPO, rel), encoding="utf-8").read()


def main() -> int:
    cat = {b["name"] for b in json.loads(read("src/catalog/builtins.json"))["builtins"]}
    problems: list[str] = []

    # 設定画面の項目（BuiltinFilterDialog.tsx の BUILTIN_SCHEMAS）。op_* はオペレーションカードで builtin ではない。
    dlg = read("src/ui/BuiltinFilterDialog.tsx")
    body = dlg[dlg.index("export const BUILTIN_SCHEMAS"):]
    body = body[:body.index("\n};\n")]
    schemas = {m for m in re.findall(r"^  ([a-z0-9_]+): \{", body, re.M) if not m.startswith("op_")}
    for n in sorted(schemas - cat):
        problems.append(f"設定画面（BUILTIN_SCHEMAS）にあって台帳に無い: {n}")
    for n in sorted(cat - schemas - OWN_DIALOG):
        problems.append(f"台帳にあって設定画面（BUILTIN_SCHEMAS）に無い: {n}（専用画面なら OWN_DIALOG へ）")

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
    print(f"台帳 {len(cat)} 件: 設定画面・指南と食い違いなし")
    return 0


if __name__ == "__main__":
    sys.exit(main())
