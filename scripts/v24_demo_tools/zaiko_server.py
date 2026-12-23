# V2.4 デモの道具（1）: 在庫帳。TexoS が起動する MCP サーバー（標準入出力）。Python の標準機能だけで動く。
# 読む物は、プロジェクト直下の「在庫.csv」。表を書き換えると、AI の答えも変わる。
import csv, datetime, json, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))
STOCK, ORDERS = os.path.join(ROOT, "在庫.csv"), os.path.join(ROOT, "発注記録.csv")

TOOLS = [
    {"name": "list_stock", "description": "文房具店の在庫の一覧を返す。品名・在庫の数・発注点（在庫がこれを下回ったら発注する）・要発注かどうか。",
     "annotations": {"readOnlyHint": True}, "inputSchema": {"type": "object", "properties": {}}},
    {"name": "record_order", "description": "発注を「発注記録.csv」に1行書き足す。",
     "inputSchema": {"type": "object", "required": ["item", "count"], "properties": {
         "item": {"type": "string", "description": "品名（在庫の一覧にある名前）"},
         "count": {"type": "integer", "description": "発注する数", "minimum": 1}}}},
]


def stock():
    with open(STOCK, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    for r in rows:
        r["在庫"], r["発注点"] = int(r["在庫"]), int(r["発注点"])
        r["要発注"] = "はい" if r["在庫"] < r["発注点"] else "いいえ"
    return rows


def call(name, a):
    if name == "list_stock":
        return json.dumps(stock(), ensure_ascii=False)
    if name == "record_order":
        item, n = str(a.get("item", "")).strip(), int(a.get("count", 0))
        names = [r["品名"] for r in stock()]
        if item not in names:
            raise ValueError(f"「{item}」は在庫の一覧にありません。ある品名: {'、'.join(names)}")
        if n < 1:
            raise ValueError("数は1以上にしてください")
        with open(ORDERS, "a", encoding="utf-8", newline="") as f:
            csv.writer(f).writerow([datetime.datetime.now().strftime("%Y-%m-%d %H:%M"), item, n])
        return f"記録しました: {item} を {n}"
    raise ValueError("その道具はありません")


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        m = json.loads(line)
        if "id" not in m:
            continue
        k, p, out = m.get("method"), m.get("params") or {}, {}
        if k == "initialize":
            out["result"] = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                             "serverInfo": {"name": "demo-zaiko", "version": "1"}}
        elif k == "tools/list":
            out["result"] = {"tools": TOOLS}
        elif k == "tools/call":
            try:
                out["result"] = {"content": [{"type": "text", "text": call(p.get("name"), p.get("arguments") or {})}]}
            except Exception as e:
                out["result"] = {"isError": True, "content": [{"type": "text", "text": str(e)}]}
        elif k == "ping":
            out["result"] = {}
        else:
            out["error"] = {"code": -32601, "message": "Method not found"}
        print(json.dumps({"jsonrpc": "2.0", "id": m["id"], **out}, ensure_ascii=False), flush=True)


main()
