#!/usr/bin/env python3
"""TexoS MCP サーバー（stdio）— 起動中の TexoS を AI エージェントから操作する口。

    Claude Code などの MCP クライアント ──stdio(JSON-RPC)──▶ このスクリプト
        ──名前付きパイプ（Windows）/ Unix ソケット＋トークン──▶ 起動中の TexoS

* 標準ライブラリだけで動く（pip 不要）。標準出力は MCP 通信専用、ログは標準エラーへ。
* TexoS 側で「キャンバス右クリック → 表示・設定 → AIエージェント接続（MCP）を受け付ける」を
  オンにしておくこと（既定オフ）。オンにすると app_data に mcp.json（口の名前とトークン）ができ、
  このスクリプトはそれを読んで接続する。
* 操作はすべて TexoS 本体の処理（UI と同じ関数）で行われ、画面にその場で反映される。
  SQLite へ直接は書かない。

引数（どれも省略可。省略すれば全部の道具をそのまま出す）:
  --simple       小さいモデル（LM Studio など）向け。よく使う道具だけにして、project などの引数を隠し、
                 run_card は終わるまで待って結果を返す
  --level L      read＝見るだけ / write＝見る・直す / all＝実行も（既定）
  --tools a,b    出す道具を名前で絞る（--simple の一覧の代わりになる）

使い方は docs/MCP接続.md。
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import sys
import time
from pathlib import Path

SERVER_NAME = "texos"
SERVER_VERSION = "1.0.0"
SUPPORTED_PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")
APP_ID = "com.yoshi.texos"


def _parse_args() -> argparse.Namespace:
    # 知らない引数は無視する（今までの設定ファイルで動かなくなるのを防ぐ）。
    ap = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--simple", action="store_true")
    ap.add_argument("--level", choices=("read", "write", "all"), default="all")
    ap.add_argument("--tools", default="")
    return ap.parse_known_args()[0]


OPTS = _parse_args()
VERBOSE = OPTS.verbose or os.environ.get("TEXOS_MCP_VERBOSE") == "1"

# --simple で出す道具（--tools で変えられる）。
SIMPLE_TOOLS = ("list_cards", "get_card", "read_card_text", "list_ai_models", "create_note", "update_note",
                "create_card", "update_card", "move_card", "connect", "disconnect", "run_card", "get_job")
# --simple で AI に見せない引数（このスクリプトが補う）。
SIMPLE_HIDDEN = ("project", "request_id", "wait_seconds")
# --simple で実行の終わりを待つ秒数。クライアントの側の待ち時間（60 秒が多い）より短くする。
SIMPLE_WAIT = 50.0


def log(*a) -> None:
    if VERBOSE:
        print("[texos-mcp]", *a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# TexoS との接続
# ---------------------------------------------------------------------------

def discovery_candidates() -> list[Path]:
    env = os.environ.get("TEXOS_MCP_DISCOVERY")
    if env:
        return [Path(env)]
    home = Path.home()
    if sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", home / "AppData" / "Roaming"))
        return [base / APP_ID / "mcp.json"]
    if sys.platform == "darwin":
        return [home / "Library" / "Application Support" / APP_ID / "mcp.json"]
    xdg_data = Path(os.environ.get("XDG_DATA_HOME", home / ".local" / "share"))
    xdg_conf = Path(os.environ.get("XDG_CONFIG_HOME", home / ".config"))
    return [xdg_data / APP_ID / "mcp.json", xdg_conf / APP_ID / "mcp.json"]


class Unavailable(Exception):
    """TexoS に繋がらない（起動していない・MCP 接続がオフ）。"""


class TexosConnection:
    def __init__(self) -> None:
        self.info: dict | None = None
        self.raw = None      # Windows: パイプのファイル
        self.sock = None     # Unix: ソケット
        self.buf = b""
        self.next_id = 1

    def _load(self) -> dict:
        for p in discovery_candidates():
            if p.is_file():
                try:
                    return json.loads(p.read_text(encoding="utf-8"))
                except (OSError, ValueError) as e:
                    raise Unavailable(f"{p} を読めません: {e}")
        raise Unavailable(
            "TexoS の MCP 接続が見つかりません。TexoS を起動し、キャンバス右クリック →"
            "「表示・設定」→「AIエージェント接続（MCP）を受け付ける」をオンにしてください。"
        )

    def close(self) -> None:
        for h in (self.raw, self.sock):
            try:
                if h:
                    h.close()
            except OSError:
                pass
        self.raw = self.sock = None
        self.buf = b""

    def _connect(self) -> None:
        self.close()
        self.info = self._load()
        ep = self.info.get("endpoint", "")
        if sys.platform == "win32":
            deadline = time.time() + 5
            while True:
                try:
                    self.raw = open(ep, "r+b", buffering=0)
                    break
                except FileNotFoundError:
                    raise Unavailable(
                        "TexoS が応答しません（起動していないか、MCP 接続がオフです）。"
                    )
                except OSError as e:
                    # ERROR_PIPE_BUSY（231）: 空きインスタンス待ち。
                    if getattr(e, "winerror", None) == 231 and time.time() < deadline:
                        time.sleep(0.1)
                        continue
                    raise Unavailable(f"TexoS に接続できません: {e}")
        else:
            s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                s.connect(ep)
            except OSError as e:
                raise Unavailable(f"TexoS に接続できません: {e}")
            self.sock = s
        log("connected", ep)

    def _send(self, data: bytes) -> None:
        if self.raw is not None:
            self.raw.write(data)
        else:
            self.sock.sendall(data)

    def _recv_line(self) -> bytes:
        while b"\n" not in self.buf:
            chunk = self.raw.read(65536) if self.raw is not None else self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("TexoS が接続を閉じました")
            self.buf += chunk
        line, _, self.buf = self.buf.partition(b"\n")
        return line

    def call(self, method: str, params: dict) -> dict:
        """1要求を送り、応答（{ok, result|error}）を返す。切れていたら1回だけ繋ぎ直す。"""
        last: Exception | None = None
        for attempt in range(2):
            try:
                if self.raw is None and self.sock is None:
                    self._connect()
                rid = self.next_id
                self.next_id += 1
                req = {"token": self.info.get("token", ""), "id": rid,
                       "method": method, "params": params}
                self._send((json.dumps(req, ensure_ascii=False) + "\n").encode("utf-8"))
                resp = json.loads(self._recv_line().decode("utf-8"))
                if (not resp.get("ok") and attempt == 0
                        and resp.get("error", {}).get("code") == "unauthorized"):
                    # TexoS 側でトークンが作り直された（再起動・MCP の入れ直し）。読み直して再送。
                    self.close()
                    continue
                return resp
            except Unavailable:
                raise
            except (OSError, ValueError, ConnectionError) as e:
                last = e
                log("connection error", e)
                self.close()
        raise Unavailable(f"TexoS との通信に失敗しました: {last}")


# ---------------------------------------------------------------------------
# ツール定義
# ---------------------------------------------------------------------------

# V2.4 段階0d: 道具の定義（名前・説明・引数の形）と instructions は台帳 src/catalog/texos_tools.json に置く。
# TexoS 本体（src-tauri/src/catalog.rs）も同じ台帳を読み、mcp_bridge.rs の dispatch と突き合わせるテストがある。
# 説明文の {mcp_builtins} は内蔵カードの台帳（builtins.json の mcp.creatable）の名前で埋める。
# 隣に texos_tools.json / texos_catalog.json があればそれを、無ければリポジトリの src/catalog/ を読む。
def _load_json(near: str, repo: str) -> dict:
    here = Path(__file__).resolve().parent
    for p in (here / near, here.parent / "src" / "catalog" / repo):
        if p.is_file():
            return json.loads(p.read_text(encoding="utf-8"))
    raise SystemExit(f"台帳が見つかりません: {near} / src/catalog/{repo}")


def _load_tools() -> tuple[list[dict], str]:
    tools_cat = _load_json("texos_tools.json", "texos_tools.json")
    builtins = _load_json("texos_catalog.json", "builtins.json")["builtins"]
    names = ", ".join(b["name"] for b in builtins if (b.get("mcp") or {}).get("creatable"))
    tools = []
    only = [n.strip() for n in OPTS.tools.split(",") if n.strip()]
    known = {t["name"] for t in tools_cat["tools"]}
    for n in only:
        if n not in known:
            print(f"[texos-mcp] --tools の {n} は知らない道具です", file=sys.stderr, flush=True)
    if OPTS.simple and not only:
        only = list(SIMPLE_TOOLS)
    allowed = {"read": ("read",), "write": ("read", "write"), "all": ("read", "write", "run")}[OPTS.level]
    for t in tools_cat["tools"]:
        if (only and t["name"] not in only) or t["_texos"]["effect"] not in allowed:
            continue
        # _texos（作用の区分など）は TexoS だけが使う欄。MCP には送らない。
        t = {k: v for k, v in t.items() if not k.startswith("_")}
        t["description"] = t["description"].replace("{mcp_builtins}", names)
        if OPTS.simple:
            sc = t["inputSchema"] = json.loads(json.dumps(t["inputSchema"]))
            for k in SIMPLE_HIDDEN:
                sc.get("properties", {}).pop(k, None)
            if "required" in sc:
                sc["required"] = [k for k in sc["required"] if k not in SIMPLE_HIDDEN]
            if t["name"] == "run_card":
                t["description"] += f" この接続では、終わるまで最大 {SIMPLE_WAIT:.0f} 秒待って get_job と同じ結果を返す。"
        tools.append(t)
    if OPTS.simple:
        # TexoS の中の AI カード向けの決まりを使う。最初の1行（中で動いている、という前提）だけ差し替える。
        rules = tools_cat["inside_instructions"].strip().split("\n", 1)[1]
        return tools, "TexoS（カードと矢印で処理を組むツール）の、いま開いているプロジェクトを操作する道具です。\n" + rules
    return tools, tools_cat["instructions"]


TOOLS, INSTRUCTIONS = _load_tools()
TOOL_NAMES = {t["name"] for t in TOOLS}
# project が必須の道具（--simple では定義から隠すので、台帳の元の定義で見る）。
PROJECT_REQUIRED = {t["name"] for t in _load_json("texos_tools.json", "texos_tools.json")["tools"]
                    if "project" in t["inputSchema"].get("required", [])}


# ---------------------------------------------------------------------------
# MCP（JSON-RPC over stdio）
# ---------------------------------------------------------------------------

CONN = TexosConnection()


# --simple: 最後に読んだプロジェクト。変更はこれに対して行う（人が別のプロジェクトへ切り替えたあと、
# 読み直さずに書こうとすれば project_mismatch で止まる）。
PINNED: str | None = None


def tool_result(payload: dict, is_error: bool = False) -> dict:
    if OPTS.simple:
        # 文脈の短いモデル向けに、同じ内容を2通り送らず、詰めて書く。
        p = payload.get("project")
        if isinstance(p, dict):
            payload = {**payload, "project": p.get("name")}
        return {"content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}], "isError": is_error}
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False, indent=1)}],
        "structuredContent": payload,
        "isError": is_error,
    }


def call_simple(name: str, args: dict) -> dict:
    """--simple の呼び出し: 隠した引数を補う。"""
    global PINNED
    args = {k: v for k, v in args.items() if k not in SIMPLE_HIDDEN}
    if name in PROJECT_REQUIRED:
        if PINNED is None:
            r = CONN.call("get_project", {})
            if not r.get("ok"):
                return r
            PINNED = r["result"]["project"]["path"]
        args["project"] = PINNED
    resp = CONN.call(name, args)
    if resp.get("ok"):
        p = resp["result"].get("project")
        if name not in PROJECT_REQUIRED and name != "get_job" and isinstance(p, dict) and p.get("path"):
            PINNED = p["path"]
    elif resp.get("error", {}).get("code") == "project_mismatch":
        resp["error"]["message"] = ("TexoS で別のプロジェクトに切り替わっています。list_cards で読み直してから、"
                                    "続けてよいかを人に確かめてください")
    if name in ("run_card", "get_job") and resp.get("ok"):
        job = {"job_id": resp["result"].get("job_id", args.get("job_id")), "include_nodes": False}
        deadline = time.time() + SIMPLE_WAIT
        if name == "run_card":
            resp = CONN.call("get_job", job)
        while (resp.get("ok") and resp["result"].get("status") in ("running", "cancelling")
               and time.time() < deadline):
            time.sleep(0.5)
            resp = CONN.call("get_job", job)
    return resp


def call_tool(name: str, args: dict) -> dict:
    if name not in TOOL_NAMES:
        return tool_result({"error": {"code": "unknown_tool", "message": f"未知のツール: {name}"}}, True)
    if OPTS.simple:
        try:
            resp = call_simple(name, args)
        except Unavailable as e:
            return tool_result({"error": {"code": "texos_unavailable", "message": str(e)}}, True)
        if resp.get("ok"):
            return tool_result(resp.get("result") or {})
        return tool_result({"error": resp.get("error") or {"code": "unknown", "message": "不明なエラー"}}, True)
    wait = 0.0
    if name == "get_job":
        args = dict(args)
        try:
            wait = max(0.0, min(60.0, float(args.pop("wait_seconds", 0) or 0)))
        except (TypeError, ValueError):
            wait = 0.0
    try:
        deadline = time.time() + wait
        while True:
            resp = CONN.call(name, args)
            if (name == "get_job" and resp.get("ok")
                    and resp["result"].get("status") in ("running", "cancelling")
                    and time.time() < deadline):
                time.sleep(min(1.0, max(0.1, deadline - time.time())))
                continue
            break
    except Unavailable as e:
        return tool_result({"error": {"code": "texos_unavailable", "message": str(e)}}, True)
    if resp.get("ok"):
        return tool_result(resp.get("result") or {})
    return tool_result({"error": resp.get("error") or {"code": "unknown", "message": "不明なエラー"}}, True)


def handle(msg: dict) -> dict | None:
    method = msg.get("method")
    mid = msg.get("id")
    if mid is None:  # 通知（initialized / cancelled 等）は返事をしない
        return None
    if method == "initialize":
        requested = (msg.get("params") or {}).get("protocolVersion")
        version = requested if requested in SUPPORTED_PROTOCOLS else SUPPORTED_PROTOCOLS[0]
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            "instructions": INSTRUCTIONS,
        }}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
    if method == "tools/call":
        p = msg.get("params") or {}
        args = p.get("arguments") or {}
        if not isinstance(args, dict):
            return {"jsonrpc": "2.0", "id": mid,
                    "error": {"code": -32602, "message": "arguments must be an object"}}
        return {"jsonrpc": "2.0", "id": mid, "result": call_tool(p.get("name", ""), args)}
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Method not found: {method}"}}


def main() -> None:
    # 標準入出力は UTF-8 固定（Windows の既定コードページに左右されない）。
    stdin = open(sys.stdin.fileno(), "r", encoding="utf-8", newline="\n", closefd=False)
    stdout = open(sys.stdout.fileno(), "w", encoding="utf-8", newline="\n", closefd=False)
    log("started")
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            out = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        else:
            try:
                out = handle(msg) if isinstance(msg, dict) else {
                    "jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}}
            except Exception as e:  # 想定外でもサーバーを落とさない
                log("internal error", repr(e))
                out = {"jsonrpc": "2.0", "id": msg.get("id") if isinstance(msg, dict) else None,
                       "error": {"code": -32603, "message": f"Internal error: {e}"}}
        if out is not None:
            stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
            stdout.flush()
    CONN.close()


if __name__ == "__main__":
    main()
