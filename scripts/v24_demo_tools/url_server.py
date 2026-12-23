# V2.4 デモの道具（2）: URL でつなぐ MCP サーバー（新しい版 2026-07-28 の話し方）。Python の標準機能だけで動く。
# この PC の中からだけつながる（127.0.0.1）。/nouki は誰でも、/uriage はキーが要る。
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, KEY, VERSION = 18765, "demo-key-1234", "2026-07-28"
NOUKI = {
    "ボールペン 黒": (90, 2, 50), "ノート A5": (180, 3, 20), "付箋 75mm": (240, 5, 30),
    "コピー用紙 A4": (520, 1, 10), "消しゴム": (60, 2, 40), "クリアファイル": (45, 7, 100),
}
URIAGE = {
    "2026-10": {"合計": 412000, "上位": ["ノート A5", "ボールペン 黒", "クリアファイル"]},
    "2026-11": {"合計": 455000, "上位": ["コピー用紙 A4", "ノート A5", "付箋 75mm"]},
    "2026-12": {"合計": 538000, "上位": ["コピー用紙 A4", "ボールペン 黒", "付箋 75mm"]},
}
SITES = {
    "/nouki": [{"name": "get_lead_time", "description": "仕入先に、品物の単価（円）・納期（営業日）・注文の最小単位を尋ねる。",
                "annotations": {"readOnlyHint": True},
                "inputSchema": {"type": "object", "required": ["item"], "properties": {
                    "item": {"type": "string", "description": "品名。例: " + "、".join(NOUKI)}}}}],
    "/uriage": [{"name": "get_sales", "description": "月ごとの売上の合計（円）と、よく売れた品の上位3つを返す。全部の月をまとめて返す。",
                 "annotations": {"readOnlyHint": True}, "inputSchema": {"type": "object", "properties": {}}}],
}


def call(name, a):
    if name == "get_sales":
        return json.dumps(URIAGE, ensure_ascii=False)
    item = str(a.get("item", "")).strip()
    if item not in NOUKI:
        raise ValueError(f"「{item}」は扱っていません。扱っている品: {'、'.join(NOUKI)}")
    price, days, lot = NOUKI[item]
    return json.dumps({"品名": item, "単価": price, "納期（営業日）": days, "最小単位": lot}, ensure_ascii=False)


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def out(self, code, v=None, heads=()):
        b = b"" if v is None else json.dumps(v, ensure_ascii=False).encode()
        self.send_response(code)
        for k, x in heads:
            self.send_header(k, x)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        self.out(405)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        # ブラウザで開いた別のページからは使わせない。
        if self.headers.get("Origin"):
            return self.out(403)
        tools = SITES.get(self.path)
        if tools is None:
            return self.out(404)
        if self.path == "/uriage" and self.headers.get("Authorization") != "Bearer " + KEY:
            print(f"{self.path}  キーが無いか違うので断りました", flush=True)
            return self.out(401, None, [("WWW-Authenticate", "Bearer")])
        m = json.loads(raw)
        k, p = m.get("method"), m.get("params") or {}
        ok = lambda r: self.out(200, {"jsonrpc": "2.0", "id": m.get("id"), "result": {"resultType": "complete", **r}})
        err = lambda s, c, t, d=None: self.out(s, {"jsonrpc": "2.0", "id": m.get("id"), "error": {"code": c, "message": t, "data": d}})
        ver = (p.get("_meta") or {}).get("io.modelcontextprotocol/protocolVersion")
        if ver != VERSION:
            return err(400, -32022, "Unsupported protocol version", {"supported": [VERSION]})
        if self.headers.get("MCP-Protocol-Version") != ver or self.headers.get("Mcp-Method") != k:
            return err(400, -32020, "Header mismatch")
        if k == "server/discover":
            return ok({"supportedVersions": [VERSION], "capabilities": {"tools": {}}})
        if k == "tools/list":
            return ok({"tools": tools})
        if k == "tools/call" and any(t["name"] == p.get("name") for t in tools):
            print(f"{self.path}  {p['name']} {json.dumps(p.get('arguments') or {}, ensure_ascii=False)}", flush=True)
            try:
                return ok({"content": [{"type": "text", "text": call(p["name"], p.get("arguments") or {})}]})
            except Exception as e:
                return ok({"isError": True, "content": [{"type": "text", "text": str(e)}]})
        return err(404, -32601, "Method not found")


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # 二重に起動したとき、黙って重ならないように


try:
    s = Server(("127.0.0.1", PORT), H)
except OSError:
    sys.exit(f"ポート {PORT} は使用中です。デモのサーバーは、もう動いているようです。")
print(f"デモのサーバーが動いています（http://127.0.0.1:{PORT}）。AI が道具を使うと、ここに出ます。")
print("終わるときは、この窓を閉じてください。", flush=True)
try:
    s.serve_forever()
except KeyboardInterrupt:
    pass
