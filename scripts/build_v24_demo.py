# V2.4 の新機能（スキルカード＝AI に道具を持たせる）のデモプロジェクトを組む。
# 使い方: python scripts/build_v24_demo.py <作る場所> [--model 名前] [--provider lmstudio|ollama] [--reset]
# 道具のサーバー（v24_demo_tools/）は .texos/filters/demo_tools/ に同梱する。起動の行に絶対パスが入るので、
# 場所を動かしたら組み直すこと。
import argparse, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from texos_flow import Project  # noqa: E402

a = argparse.ArgumentParser()
a.add_argument("root")
a.add_argument("--model", default="edama-petit-0.1-31b-a3b")
a.add_argument("--provider", default="lmstudio")
a.add_argument("--reset", action="store_true")
a = a.parse_args()

p = Project(a.root, model=a.model, provider=a.provider)
p.bundle(os.path.join(HERE, "v24_demo_tools"), "demo_tools")
TOOLS = os.path.join(p.root, ".texos", "filters", "demo_tools")
ZAIKO = {"command": "python", "args": [os.path.join(TOOLS, "zaiko_server.py")], "env": {}}
NOUKI = {"url": "http://127.0.0.1:18765/nouki"}
URIAGE = {"url": "http://127.0.0.1:18765/uriage", "auth": True}
W, H, GAP = 1120, 600, 70
BLUE, GREEN, ORANGE = "#4a90d9", "#4caf7a", "#d9924a"


def frame(col, row, title, about, color):
    x, y = col * (W + GAP), 400 + row * (H + GAP)
    p.shape(x, y, W, H, title, fill=color)
    p.note(about, x + 24, y + 56, width=300, title_size=17)
    return x, y


def zaiko(x, y, **use):
    return p.builtin("在庫帳", x, y, name="skill", skill_source="mcp", mcp_server=ZAIKO,
                     mcp_use={"list_stock": "auto", "record_order": "off", **use})


def nouki(x, y):
    return p.builtin("納期サービス", x, y, name="skill", skill_source="mcp_http", mcp_server=NOUKI,
                     mcp_use={"get_lead_time": "auto"})


# --- 見出しと準備 ---
p.note("V2.4 デモ：AI に道具を持たせる\n\n架空の文房具店「あおば文具」の仕事で、新しい「スキル」カードの使い方を見せます。\n"
       "スキルカードを AI カードへ矢印でつなぐと、その AI が道具を使えるようになります。\n"
       "1 から順に見ると、できることが少しずつ増えていきます。", 0, 0, width=520, font_size=15, title_size=24)
p.note("はじめの1回だけの準備\n\n"
       "① 右の「URL サーバーを起動」の「起動」を押す（3・4・5 で使う。黒い窓は開いたまま）\n"
       "② 1 の「在庫帳」カードの設定を開き「道具を取得」→「許可して起動」\n"
       "③ 3 の「納期サービス」も同じように「道具を取得」→「許可してつなぐ」\n"
       "④ 4 の「売上サービス」はキーを入れてから、同じように許可する\n\n"
       "同じ名前のカードは、1枚許可すれば全部で使えます。\n"
       "AI は一度に1つしか動きません。前の実行が終わってから、次を押してください。", 580, 0, width=520, font_size=14, title_size=20)
p.launcher("URL サーバーを起動", 1160, 20, name="demo_tools\\start_url_server.cmd")
p.file("在庫.csv", "品名,在庫,発注点\nボールペン 黒,12,30\nノート A5,64,40\n付箋 75mm,8,20\nコピー用紙 A4,3,10\n消しゴム,55,25\nクリアファイル,130,50\n",
       1400, 20, memo="「在庫帳」の道具が読む表。数を書き換えると AI の答えも変わる")
p.file("発注記録.csv", "日時,品名,数\n", 1620, 20, memo="6 で発注を許可すると、ここに1行増える")
p.note(f"使う AI\n\n{a.provider} の {a.model}\n\n別の AI で試すときは、AI カードの設定でモデルを変えてください。"
       "「ツール」に対応したモデルが向いています。", 1860, 0, width=330)

# --- 1 ---
x, y = frame(0, 0, "1. 道具なし と 道具あり", "1. 道具なし と 道具あり\n\n押す: 2枚の AI カードの ▶ を1つずつ\n\n"
             "見どころ: 質問は同じです。道具のない AI は在庫を知りようがありません。在庫帳をつないだ AI は、自分で表を調べて数字で答えます。\n\n"
             "結果の末尾の「使った道具」に、何を調べたかが残ります。", BLUE)
q = p.note("ボールペン 黒の在庫は何本ですか。発注は必要ですか。2文以内で答えてください。", x + 360, y + 200, width=230)
rule = "あなたは文房具店「あおば文具」の店員です。分からないことは推測せず、分からないと答えてください。"
a0 = p.ai("AI（道具なし）", x + 680, y + 60, system=rule, prefix="1_道具なし", temperature=0.2)
a1 = p.ai("AI（道具あり）", x + 680, y + 250, system=rule, prefix="1_道具あり", temperature=0.2)
s = zaiko(x + 680, y + 440)
p.flow(q, a0); p.flow(q, a1); p.flow(s, a1, role="skill")

# --- 2 ---
x, y = frame(1, 0, "2. AI がキャンバスに付箋を作る", "2. AI がキャンバスに付箋を作る\n\n押す: 「やることを付箋に」の ▶\n\n"
             "見どころ: 道具の出どころは TexoS 自身です。AI が会議メモを読み、やることを1つずつ付箋にして下に並べます。\n\n"
             "付箋は Ctrl+Z で消せます。もう一度押すと同じ場所に重なるので、先に消してください。", BLUE)
q = p.note("会議メモ（ここを書き換える）\n\n年末セールは 12/28 から。\n田中さんはチラシを 12/25 までに仕上げる。\n"
           "佐藤さんは棚の並べ替えを 27 日の夜に。\nレジの釣り銭は鈴木さんが当日の朝に用意する。", x + 360, y + 60, width=270)
c = p.ai("やることを付箋に", x + 700, y + 60, prefix="2_やること", temperature=0.2,
         system="会議メモから、担当の人がいる仕事を1つずつ取り出し、create_note で1件につき1枚の付箋を作ってください。"
                "付箋の本文は3行で「やること」「担当」「期限」。作り終えたら、作った枚数だけを1文で報告してください。")
s = p.builtin("TexoS に付箋を作る", x + 700, y + 230, name="skill", skill_source="texos", skill_level="write",
              skill_tools=["create_note"],
              skill_usage=f"付箋の位置: 1枚目は x={x + 360}, y={y + 400}。2枚目からは x を 240 ずつ増やし、y は同じにする。")
p.flow(q, c); p.flow(s, c, role="skill")

# --- 3 ---
x, y = frame(0, 1, "3. URL のサービスを使う", "3. URL のサービスを使う\n\n押す: 「納期を調べる」の ▶\n（先に「URL サーバーを起動」）\n\n"
             "見どころ: 道具が別のサービス（仕入先）にあり、URL でつながります。初めてつなぐ前には、必ず許可を聞きます。\n\n"
             "サーバーの黒い窓に、AI が尋ねた内容が出ます。", GREEN)
q = p.note("コピー用紙 A4 と 付箋 75mm の、単価と納期を表にしてください。", x + 360, y + 80, width=230)
c = p.ai("納期を調べる", x + 680, y + 60, prefix="3_納期", temperature=0.2,
         system="仕入先への問い合わせ係です。品物ごとに道具で調べ、結果だけを Markdown の表で答えてください。")
s = nouki(x + 680, y + 340)
p.flow(q, c); p.flow(s, c, role="skill")

# --- 4 ---
x, y = frame(1, 1, "4. キーの要るサービスを使う", "4. キーの要るサービスを使う\n\n押す: 「売上を調べる」の ▶\n\n"
             "見どころ: まずキーを入れずに押すと、何が足りないかを言って止まります。\n\n"
             "次に「売上サービス」の設定を開き、右の付箋のキーを入れて「道具を取得」→ 許可。もう一度押すと答えが出ます。\n\n"
             "キーはカードに残りません。TexoS を閉じると消えます。", GREEN)
q = p.note("この3か月の売上はどう動いていますか。いちばん売れた月と、その月の上位の品も教えてください。", x + 360, y + 80, width=230)
c = p.ai("売上を調べる", x + 680, y + 60, prefix="4_売上", temperature=0.2,
         system="店の売上を説明する係です。道具で調べた数字だけを使い、3文以内で答えてください。")
s = p.builtin("売上サービス", x + 680, y + 340, name="skill", skill_source="mcp_http", mcp_server=URIAGE,
              mcp_use={"get_sales": "auto"})
p.note("デモ用のキー（本物ではありません）\n\ndemo-key-1234", x + 900, y + 340, width=190)
p.flow(q, c); p.flow(s, c, role="skill")

# --- 5 ---
x, y = frame(0, 2, "5. 3つの道具を組み合わせる", "5. 3つの道具を組み合わせる\n\n押す: 「発注の計画を立てる」の ▶\n\n"
             "見どころ: スキルカードを3枚つなぎました。AI が在庫を調べ、足りない品だけ仕入先に納期を尋ね、結果を付箋にして下に並べます。\n\n"
             "どの順に何を使うかは、AI が自分で決めます。", ORANGE)
q = p.note("発注が必要な品をすべて調べて、発注の計画を立ててください。", x + 360, y + 80, width=210)
c = p.ai("発注の計画を立てる", x + 640, y + 60, prefix="5_発注計画", temperature=0.2,
         system="発注の計画係です。次の順に進めてください。(1) 在庫の一覧で「要発注」が「はい」の品を選ぶ。"
                "(2) その品すべての単価・納期・最小単位を仕入先に尋ねる。(3) 品ごとに create_note で付箋を1枚作る。"
                "付箋の本文は4行で、品名、「在庫 ○／発注点 ○」、「納期 ○営業日・単価 ○円」、「○個注文」。"
                "注文の数は最小単位と同じにする。(4) 最後に、納期の長い順に並べた表だけを答える。付箋の ID は書かない。")
s1 = zaiko(x + 640, y + 230)
s2 = nouki(x + 800, y + 230)
s3 = p.builtin("TexoS に付箋を作る", x + 960, y + 230, name="skill", skill_source="texos", skill_level="write",
               skill_tools=["create_note"], max_tool_steps=15,
               skill_usage=f"付箋の位置: 1枚目は x={x + 360}, y={y + 430}。2枚目からは x を 240 ずつ増やし、y は同じにする。")
for t in (s1, s2, s3):
    p.flow(t, c, role="skill")
p.flow(q, c)

# --- 6 ---
x, y = frame(1, 2, "6. 確認してから実行する", "6. 確認してから実行する\n\n押す: 「店の相談係」の「チャット」\n\n"
             "見どころ: この在庫帳は、見るのは自動、発注の記録は「毎回確認」にしてあります。\n\n"
             "発注を頼むと、AI が何をするつもりかが出て、あなたが許可するまで止まります。許可すると上の「発注記録.csv」に1行増えます。断ることもできます。", ORANGE)
c = p.builtin("店の相談係", x + 680, y + 60, name="ai", mode="chat", provider=a.provider, model=a.model, temperature=0.2,
              system="文房具店「あおば文具」の相談係です。短く答えます。発注を頼まれたら、聞き返さずに record_order を使ってください。")
s = zaiko(x + 680, y + 340, record_order="confirm")
p.note("話しかける例\n\n・足りない品はどれ？\n・コピー用紙 A4 を 10 発注して\n・さっき何を発注した？", x + 360, y + 80, width=250)
p.flow(s, c, role="skill")

# --- 7 ---
x, y = frame(0, 3, "7. エージェントに任せる", "7. エージェントに任せる\n\n押す: 「助手」の「話す」（文字でも話せます）\n\n"
             "見どころ: TexoS を見る・付箋を作る・カードを実行する道具を持たせました。話すだけで、ほかのデモのカードも動かします。\n\n"
             "実行だけは、毎回あなたに確認します。", ORANGE)
c = p.builtin("助手", x + 680, y + 60, name="agent", provider=a.provider, model=a.model)
s = p.builtin("TexoS を操作する", x + 680, y + 340, name="skill", skill_source="texos", skill_level="all", max_tool_steps=10,
              # 道具の説明とカードの一覧で文脈（既定の 8192）があふれないよう、要る物だけに絞る。
              skill_tools=["list_cards", "read_card_text", "create_note", "run_card", "get_job"],
              skill_usage='カードを探すときは list_cards を kinds=["filter"] で1回だけ呼ぶ。'
                          f"新しい付箋は x={x + W + GAP + 60}, y={y + 70} に置く。2枚目からは x を 240 ずつ増やす。")
p.note("話しかける例\n\n・AI に実行を頼めるカードは、どれとどれ？\n・「クリスマスの飾り付け」という付箋を作って\n・「AI（道具あり）」のカードを実行して", x + 360, y + 80, width=270)
p.flow(s, c, role="skill")
p.shape(x + W + GAP, y, W, H, "助手が使う空き地（7 で作ったカードがここに出ます）", fill="#888888", opacity=0.08)

p.view(40, 40, 0.42)
p.save(reset=a.reset)
