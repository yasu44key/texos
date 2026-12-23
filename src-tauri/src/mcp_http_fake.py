# 検査用の MCP サーバー（URL の側）。使い方: python - <port> <modern|legacy|key|sse_only|moved>
# 受け取った要求は GET /log で見られる。
import json, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, MODE = int(sys.argv[1]), sys.argv[2]
LOG, SESS, STATE = [], set(), {"n": 0, "cut": None, "closed": 0}
TOOLS = [
    {"name": "echo.text", "description": "d", "annotations": {"readOnlyHint": True},
     "inputSchema": {"type": "object", "properties": {"t": {"type": "string", "x-mcp-header": "Text"}, "n": {"type": "integer"}}, "required": ["t"]}},
    {"name": "bad_header", "inputSchema": {"type": "object", "properties": {"a": {"type": "array", "items": {"type": "string", "x-mcp-header": "X"}}}}},
    {"name": "slow"}, {"name": "ask"}, {"name": "fail"}, {"name": "cut"},
]


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def out(self, code, v=None, heads=()):
        b = b"" if v is None else json.dumps(v).encode()
        self.send_response(code)
        for k, x in heads:
            self.send_header(k, x)
        if v is not None:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

    def event(self, v, extra=""):
        self.wfile.write((": keep\r\n" + extra + ("data: " + json.dumps(v, ensure_ascii=False) if v is not None else "data:") + "\r\n\r\n").encode())
        self.wfile.flush()

    def do_DELETE(self):
        LOG.append({"m": "DELETE", "session": self.headers.get("Mcp-Session-Id")})
        SESS.discard(self.headers.get("Mcp-Session-Id"))
        self.out(200)

    def do_GET(self):
        if self.path == "/log":
            return self.out(200, {"log": LOG, "closed": STATE["closed"]})
        if self.headers.get("Last-Event-ID") == "e1" and STATE["cut"] is not None:
            self.sse()
            return self.event({"jsonrpc": "2.0", "id": STATE["cut"], "result": {"content": [{"type": "text", "text": "resumed"}]}})
        self.out(405)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        m = json.loads(raw)
        h = {k.lower(): v for k, v in self.headers.items()}
        i, k, p = m.get("id"), m.get("method"), m.get("params") or {}
        LOG.append({"m": k, "h": h, "b": m})
        ok = lambda r, heads=(): self.out(200, {"jsonrpc": "2.0", "id": i, "result": r}, heads)
        err = lambda s, c, t, d=None: self.out(s, {"jsonrpc": "2.0", "id": i, "error": {"code": c, "message": t, "data": d}})
        if MODE == "moved":
            return self.out(307, None, [("Location", "http://127.0.0.1:%d/log" % PORT)])
        if MODE == "sse_only":
            return self.out(405)
        if MODE == "key" and h.get("authorization") != "Bearer dummy-mcp-key":
            return self.out(401, None, [("WWW-Authenticate", 'Bearer resource_metadata="http://x/.well-known/oauth-protected-resource"')])
        if k is None or i is None:
            return self.out(202)
        if MODE == "legacy":
            if k == "initialize":
                STATE["n"] += 1
                s = "s%d" % STATE["n"]
                SESS.add(s)
                return ok({"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "instructions": "old rules"}, [("Mcp-Session-Id", s)])
            if not h.get("mcp-session-id"):
                return self.out(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Missing session ID"}})
            if h["mcp-session-id"] not in SESS:
                return self.out(404)
        else:
            meta = p.get("_meta") or {}
            if meta.get("io.modelcontextprotocol/protocolVersion") != "2026-07-28" or h.get("mcp-protocol-version") != "2026-07-28" or h.get("mcp-method") != k:
                return err(400, -32020, "Header mismatch")
            if k == "server/discover":
                return ok({"resultType": "complete", "supportedVersions": ["2026-07-28"], "capabilities": {"tools": {}}, "instructions": "new rules"})
        if k == "tools/list":
            if not p.get("cursor"):
                return ok({"tools": TOOLS[:2], "nextCursor": "2"})
            return ok({"tools": TOOLS[2:]})
        if k != "tools/call":
            return err(404, -32601, "Method not found")
        n, a = p["name"], p.get("arguments") or {}
        if n == "echo.text":
            self.sse()
            if MODE == "legacy":
                self.event({"jsonrpc": "2.0", "id": "p1", "method": "ping"})
            self.event({"jsonrpc": "2.0", "method": "notifications/progress", "params": {}})
            return self.event({"jsonrpc": "2.0", "id": i, "result": {"content": [{"type": "text", "text": "echo " + a.get("t", "")}]}})
        if n == "slow":
            self.sse()
            try:
                for _ in range(100):
                    time.sleep(0.1)
                    self.wfile.write(b": wait\n\n")
                    self.wfile.flush()
            except OSError:
                STATE["closed"] += 1
            return
        if n == "ask":
            return ok({"resultType": "input_required", "inputRequests": {}})
        if n == "cut":
            STATE["cut"] = i
            self.sse()
            return self.event(None, "id: e1\r\nretry: 100\r\n")
        if n == "expire":
            SESS.clear()
        return ok({"isError": True, "content": [{"type": "text", "text": "bad"}]})


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
