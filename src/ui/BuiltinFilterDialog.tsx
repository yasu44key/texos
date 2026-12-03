import { IconText } from "./icons";
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

// v1.4.29 ⑤: ビルトインフィルタの設定ダイアログ。
// 従来の JSON 直編集（小さなプロンプト窓）を廃し、builtin 種別ごとのパラメータスキーマから
// フォームを自動生成する。backend の run_builtin（flow.rs）が読むキーと一致させること。
// 既存カードの JSON は「元の spec を土台に、既知フィールドだけ上書き」で後方互換を保つ
// （builtin / accept_mime 等は落とさず、知らないキーもそのまま残す）。

// v1.8.3: "dir" = フォルダ欄（テキスト＋「参照」ボタン）。プロジェクト内を選んだら
// **相対パスとして保存**する（絶対パスを DB に焼き込まない＝プロジェクトの可搬性）。
type FieldType = "text" | "number" | "select" | "dir";

interface FieldSchema {
  key: string;
  label: string;
  type: FieldType;
  /** number の既定値／text・select の初期候補。 */
  default?: string | number;
  placeholder?: string;
  hint?: string;
  /** 空欄を許す（保存時にキーごと省く）。既定は必須（空でも空文字で保存）。 */
  optional?: boolean;
  /** select の選択肢。 */
  options?: { value: string; label: string }[];
  /** number の最小値。 */
  min?: number;
  /** number の最大値（バックエンドが丸める上限はここに書く＝黙って値が変わるのを防ぐ）。 */
  max?: number;
  /** v2.0 t23d: number を小数として保存する（例 guidance 5.5。既定は整数）。 */
  float?: boolean;
  /** v1.5.4 WS-P2: カンマ区切りの値を文字列配列として保存する（例 events）。 */
  asList?: boolean;
}

interface BuiltinSchema {
  /** 人間向けの種別名（ダイアログ見出し）。 */
  title: string;
  /** この builtin が常に持つ固定キー（accept_mime 等）。保存時に必ず付与する。 */
  fixed: Record<string, unknown>;
  fields: FieldSchema[];
  /** v1.5.4 WS-P2: op カード（kind='op'）のスキーマ。spec に builtin キーを入れない。 */
  opCard?: boolean;
  /** ダイアログ上部に出す説明（op カードの使い方案内）。 */
  note?: string;
}

// 対象は run_builtin の match アームと一致する内蔵フィルタ（ai / t2i は各専用ダイアログ）。
export const BUILTIN_SCHEMAS: Record<string, BuiltinSchema> = {
  text_grep: {
    title: "grep（正規表現で行を抽出）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "pattern",
        label: "正規表現",
        type: "text",
        placeholder: "抽出する行にマッチする正規表現（例: ^ERROR）",
        hint: "この正規表現にマッチした行だけを残します（Rust の regex 構文）。",
      },
    ],
  },
  text_replace: {
    title: "置換（正規表現）",
    fixed: { accept_mime: "text/*" },
    fields: [
      { key: "pattern", label: "検索", type: "text", placeholder: "置換対象の正規表現（例: \\s+）" },
      {
        key: "replacement",
        label: "置換後",
        type: "text",
        optional: true,
        placeholder: "置き換える文字列（空欄=削除・$1 で後方参照）",
        hint: "マッチ部分をこの文字列に置き換えます。$1, $2 で正規表現のグループを参照できます。",
      },
    ],
  },
  // ── v1.5.12 P1: Unix標準テキストフィルタ（標準フィルタ充実検討 §3）。
  text_head: {
    title: "先頭N行（head）",
    fixed: { accept_mime: "text/*" },
    fields: [
      { key: "lines", label: "行数", type: "number", default: 10, min: 1, hint: "先頭からこの行数だけを残します。" },
    ],
  },
  text_tail: {
    title: "末尾N行（tail）",
    fixed: { accept_mime: "text/*" },
    fields: [
      { key: "lines", label: "行数", type: "number", default: 10, min: 1, hint: "末尾からこの行数だけを残します。" },
    ],
  },
  text_sort: {
    title: "行の並べ替え（sort）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "order",
        label: "順序",
        type: "select",
        default: "asc",
        options: [
          { value: "asc", label: "昇順" },
          { value: "desc", label: "降順" },
        ],
      },
      {
        key: "compare",
        label: "比較",
        type: "select",
        default: "text",
        options: [
          { value: "text", label: "文字列（辞書順）" },
          { value: "number", label: "数値（行頭の数値で比較・sort -n）" },
        ],
      },
      {
        key: "unique",
        label: "重複行",
        type: "select",
        default: "keep",
        options: [
          { value: "keep", label: "残す" },
          { value: "remove", label: "除去する（sort -u）" },
        ],
      },
    ],
  },
  text_count: {
    title: "行数・単語数・文字数（wc）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "mode",
        label: "数えるもの",
        type: "select",
        default: "all",
        options: [
          { value: "all", label: "全部（行数・単語数・文字数）" },
          { value: "lines", label: "行数だけ" },
          { value: "words", label: "単語数だけ" },
          { value: "chars", label: "文字数だけ" },
        ],
        hint: "「〜だけ」は数値のみを出力します（後段の計算・比較に使えます）。",
      },
    ],
  },
  text_cut: {
    title: "列の取り出し（cut）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "delimiter",
        label: "区切り",
        type: "select",
        default: "tab",
        options: [
          { value: "tab", label: "タブ（TSV）" },
          { value: "comma", label: "カンマ（CSV）" },
          { value: "space", label: "空白（連続空白をまとめる）" },
        ],
        hint: "その他の区切り文字は「JSONで編集」から delimiter に直接指定できます。",
      },
      {
        key: "fields",
        label: "取り出す列",
        type: "text",
        placeholder: "例: 1,3-5 / 2-（2列目から末尾）",
        hint: "1始まり。カンマ区切りで複数、-で範囲。出力は指定した順に並びます。",
      },
    ],
  },
  // --- v1.5.17 P2: 集約系（複数入力を1回で受ける。入力順=矢印の接続順）---
  text_concat: {
    title: "連結（cat）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "separator",
        label: "入力の間",
        type: "select",
        default: "newline",
        options: [
          { value: "newline", label: "改行で区切る（行の融合を防ぐ）" },
          { value: "none", label: "そのまま連結（純粋な cat）" },
          { value: "blank", label: "空行を挟む" },
          { value: "rule", label: "区切り線 --- を挟む（Markdown）" },
        ],
      },
    ],
    note: "接続したすべてのテキスト入力を順に連結します。順序は矢印の接続順です。",
  },
  text_diff: {
    title: "差分（diff）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "lines",
        label: "前後の文脈行数",
        type: "number",
        default: 3,
        min: 0,
        hint: "unified diff（diff -u 相当）で、変更行の前後に見せる行数。",
      },
    ],
    note: "入力はちょうど2つ。接続順が 入力1=旧・入力2=新 になります。同一なら出力は空です。",
  },
  text_paste: {
    title: "行の横結合（paste）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "delimiter",
        label: "区切り",
        type: "select",
        default: "tab",
        options: [
          { value: "tab", label: "タブ（TSV）" },
          { value: "comma", label: "カンマ（CSV）" },
          { value: "space", label: "空白" },
        ],
        hint: "その他の区切り文字は「JSONで編集」から delimiter に直接指定できます。",
      },
    ],
    note: "各入力の同じ行番号を横に並べて結合します（列の組み立て）。順序は矢印の接続順、行数が違う入力は空欄で埋めます。",
  },
  // v1.10 会話へ送る（voice.rs voice_inject）: 入力テキストを稼働中の会話コマンドへ。
  voice_send: {
    title: "会話へ送る（テキストを会話コマンドへ）",
    fixed: { accept_mime: "text/*" },
    fields: [],
    note:
      "流れてきたテキストを、話しかけたのと同じ扱いで稼働中の会話コマンド（音声カード）へ渡します。" +
      "AI が会話履歴ごと受け取り、返事を読み上げ、頼まれた分岐を実行します。" +
      "音声ファイル → 文字起こし → ここ、のように前段で変換すれば、マイク以外の入力も同じ脳で扱えます。" +
      "渡すだけで出力カードは作りません。会話コマンドが稼働していないとエラーになります。",
  },
  speak: {
    // v1.5.15 L2 OSアダプタ・ビルトイン第1弾（標準フィルタ充実検討 §4）。
    title: "読み上げ（speak）",
    fixed: { accept_mime: "text/*" },
    fields: [],
    note: "テキストを OS の音声合成で読み上げます（Windows=SAPI / macOS=say / Linux=espeak）。読み上げるだけで完結し、出力カードは作りません。",
  },
  import_new: {
    // v1.6: フォルダの未登録ファイルをカードとして登録（ウォッチャとの対で「随時登録」）。
    title: "新規カードを登録",
    fixed: {},
    fields: [
      {
        key: "path",
        label: "対象フォルダ",
        type: "dir",
        optional: true,
        placeholder: "空欄=プロジェクトフォルダ（相対パスはプロジェクト基準）",
        hint: "プロジェクト内のファイルは実身、外部フォルダのファイルは窓（仮身）として登録します。ウォッチャの監視パスと同じにすると観測→登録が繋がります。",
      },
    ],
    note: "フォルダ直下の未登録ファイルをカードとして登録します（登録済み・一時ファイルはスキップ・このカードの下に並びます）。ウォッチャのリクエスト矢印の先に置くと、新しいファイルが現れるたびに自動で取り込みます。出力カードは作りません。",
  },
  web_fetch: {
    // v1.7 P1（情報収集経路計画 §3）: URL → 本文 Markdown 実身（Webの実身化）。
    title: "Webページ取得（web_fetch）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "url",
        label: "URL",
        type: "text",
        optional: true,
        placeholder: "https://…（テキスト/URLカードを接続するときは空欄）",
        hint: "このURLの本文を取得します。テキストカード（1行目=URL）またはURLカードを入力に接続したときは、そちらが優先されます。",
      },
    ],
    note: "ページの本文を抽出して Markdown 実身にします（タイトル=カード名・出典URLはメタに記録）。HTML 以外の直リンク（画像・CSV・JSON など）はそのままの形式で実身化します。URLカードを接続して実行すると取得系譜が残り、右クリック「更新を確認」が使えるようになります。取得は実行したときだけ（タイムアウト30秒・上限20MB）。",
  },
  web_feed: {
    // v1.7 P3（情報収集経路計画 §3）: RSS/Atom → 記事カード群（差分 pull・§7-2 の2段構え）。
    title: "フィード取得（web_feed）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "url",
        label: "フィードURL",
        type: "text",
        optional: true,
        placeholder: "https://…/feed.xml（テキスト/URLカードを接続するときは空欄）",
        hint: "RSS/Atom フィードのURL。テキストカード（1行目=URL）またはURLカードを入力に接続したときは、そちらが優先されます。",
      },
      {
        key: "limit",
        label: "最大件数",
        type: "number",
        default: 10,
        min: 0,
        hint: "新しい方からこの件数だけ取り込みます。0 = 全件。",
      },
    ],
    note: "フィードの記事ごとに「タイトル＋概要＋記事リンク」の Markdown 実身を作ります（1記事=1カード・記事URLはメタに記録）。再実行すると取り込み済みの記事は増やさず、新着だけをカード化します（読んで消した記事も再取り込みしません）。本文まで読みたい記事は、そのURLを web_fetch で取得してください。",
  },
  web_search: {
    // Web検索 P2（docs/Web検索_SearXNG計画.md §3）: 検索語 → SearXNG → 結果一覧 Markdown。
    title: "Web検索（web_search）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "query",
        label: "検索語",
        type: "text",
        optional: true,
        placeholder: "例: 最新 ガジェット（テキスト/AIの出力を接続するときは空欄）",
        hint: "この語で検索します。入力を接続したときは入力が優先され、空でない1行が1つの検索語になります（行頭の「- 」「1. 」や引用符、「…：」で終わる前置きの行は自動で取り除きます）。",
      },
      {
        key: "categories",
        label: "分類",
        type: "select",
        default: "general",
        options: [
          { value: "general", label: "一般" },
          { value: "news", label: "ニュース" },
          { value: "it", label: "IT" },
          { value: "science", label: "科学" },
        ],
        hint: "ニュース等を選ぶと、その分類向けの検索元（bing news など）を SearXNG が選びます。下の「検索元」を指定したときは、分類ではなく指定した検索元が使われます。",
      },
      {
        key: "engines",
        label: "検索元",
        type: "text",
        optional: true,
        placeholder: "空欄=一般は google,bing,wikipedia／他の分類は SearXNG の既定",
        hint: "SearXNG のエンジン名をカンマ区切りで（例: google,bing,duckduckgo ／ ニュースなら bing news,google news）。brave や duckduckgo は連続して使うと一時的に休止されることがあります。",
      },
      {
        key: "language",
        label: "言語",
        type: "select",
        default: "ja",
        options: [
          { value: "ja", label: "日本語" },
          { value: "en", label: "英語" },
          { value: "all", label: "指定しない" },
        ],
      },
      {
        key: "time_range",
        label: "期間",
        type: "select",
        default: "none",
        options: [
          { value: "none", label: "指定しない" },
          { value: "day", label: "1日以内" },
          { value: "week", label: "1週間以内" },
          { value: "month", label: "1か月以内" },
          { value: "year", label: "1年以内" },
        ],
        hint: "「最新の…」を調べるときは 1週間以内 などに絞ると効きます（対応していない検索元もあります）。",
      },
      {
        key: "limit",
        label: "件数（1検索語あたり）",
        type: "number",
        default: 10,
        min: 1,
        max: 50,
      },
      {
        key: "max_queries",
        label: "検索語の上限（1回の実行）",
        type: "number",
        default: 3,
        min: 1,
        max: 10,
        hint: "AI が検索語を大量に出しても、この数までしか検索しません（残りは結果の末尾に注記）。検索元に休止されないための歯止めです。",
      },
    ],
    note: "検索結果を「タイトル・URL・抜粋・出典」の一覧 Markdown 1枚にします（URL は1行ずつ書くので、URLカード化に繋げばリンク集、web_fetch に繋げば本文取得へ進めます）。検索エンジンは PC 内で動く SearXNG（初回に導入・検索時に自動起動）。結果が0件のときは下流を止めます（no-data）。",
  },
  rag_index: {
    // V1.13 P1 RAG（docs/V1.13_エージェントカード計画.md §5）: 文書 → 切り分け → 埋め込み → 索引。
    title: "文書の索引（rag_index）",
    // PDF・Word のカードもつなげるように全部受ける（文書でないものは索引側で読み飛ばす）。
    fixed: { accept_mime: "*/*" },
    fields: [
      {
        key: "index",
        label: "索引の名前",
        type: "text",
        default: "索引",
        hint: "検索カードと同じ名前にすると、その索引から探します（矢印で索引カードを検索カードにつないでも同じ）。保存先は .texos/rag/<名前>.sqlite。",
      },
      {
        key: "path",
        label: "対象フォルダ",
        type: "dir",
        optional: true,
        placeholder: "空欄=カードをつないでいればそのカードだけ／何もつないでいなければプロジェクトフォルダ",
        hint: "下の階層まで読みます（. で始まるフォルダ・node_modules などは除く）。相対パスはプロジェクト基準。",
      },
      {
        key: "exts",
        label: "読む拡張子",
        type: "text",
        optional: true,
        placeholder: "空欄=txt,md,markdown,csv,log,pdf,docx",
        hint: "PDF と Word（docx）は本文を取り出して読みます。スキャン画像だけの PDF は文字が無いので読めません（索引レポートの注意に出ます）。",
      },
      {
        key: "model",
        label: "埋め込みモデル",
        type: "text",
        default: "bge-m3",
        hint: "日本語なら bge-m3（約1.2GB・`ollama pull bge-m3`）。軽くしたいなら nomic-embed-text など。モデルを変えると索引は全部作り直します。",
      },
      {
        key: "provider",
        label: "サーバー",
        type: "select",
        default: "ollama",
        options: [
          { value: "ollama", label: "Ollama" },
          { value: "lmstudio", label: "LM Studio" },
          { value: "openai", label: "OpenAI 互換" },
        ],
      },
      {
        key: "endpoint",
        label: "接続先",
        type: "text",
        optional: true,
        placeholder: "空欄=Ollama は http://localhost:11434／LM Studio は http://localhost:1234/v1",
      },
      {
        key: "chunk_chars",
        label: "1チャンクの文字数",
        type: "number",
        default: 500,
        min: 100,
        max: 4000,
        hint: "長くすると文脈が多く入り、短くすると狙いが鋭くなります。変えると索引は全部作り直します。",
      },
    ],
    note: "文書を段落と文の切れ目で切り分けて埋め込み、索引にします。2回目からは変わった文書だけ作り直し、消えた文書は索引からも消します。出力は索引レポート（Markdown）で、これを文書検索カードにつなぐと「この索引から探す」になります。",
  },
  rag_search: {
    // V1.13 P1 RAG: 問い → 埋め込み → 近いチャンクの上位 k 件（出典つき Markdown）。
    title: "文書検索（rag_search）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "query",
        label: "問い",
        type: "text",
        optional: true,
        placeholder: "例: 出張の宿泊費の上限は？（問いのカードをつなぐときは空欄）",
        hint: "つないだテキスト（索引レポート以外）があれば、そちらが問いになります。",
      },
      {
        key: "index",
        label: "索引の名前",
        type: "text",
        default: "索引",
        hint: "索引カードを矢印でつないだときは、そちらの名前が優先されます。",
      },
      {
        key: "limit",
        label: "取り出す件数",
        type: "number",
        default: 6,
        min: 1,
        max: 30,
      },
      {
        key: "provider",
        label: "サーバー",
        type: "select",
        default: "ollama",
        options: [
          { value: "ollama", label: "Ollama" },
          { value: "lmstudio", label: "LM Studio" },
          { value: "openai", label: "OpenAI 互換" },
        ],
        hint: "埋め込みモデルは索引を作ったときのものを自動で使います（違うモデルでは比べられないため）。",
      },
      {
        key: "endpoint",
        label: "接続先",
        type: "text",
        optional: true,
        placeholder: "空欄=Ollama は http://localhost:11434／LM Studio は http://localhost:1234/v1",
      },
    ],
    note: "問いに近い箇所を、出典（ファイル名・行）と類似度つきで Markdown 1枚にまとめます。AI カードにつなげば、手元の資料に基づいて答えさせられます（役割の付箋に「資料にないことは推測しないで」と書くと効きます）。",
  },
  web_capture: {
    // v1.7 P4（情報収集経路計画 §3）: ページのスクリーンショット実身（L2 OSアダプタ）。
    title: "ページキャプチャ（web_capture）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "url",
        label: "URL",
        type: "text",
        optional: true,
        placeholder: "https://…（テキスト/URLカードを接続するときは空欄）",
        hint: "このページの見た目を撮ります。テキストカード（1行目=URL）またはURLカードを入力に接続したときは、そちらが優先されます。",
      },
      {
        key: "width",
        label: "幅(px)",
        type: "number",
        default: 1280,
        min: 320,
        hint: "表示領域の幅。",
      },
      {
        key: "height",
        label: "高さ(px)",
        type: "number",
        default: 1600,
        min: 320,
        hint: "表示領域の高さ。縦長にするとページの下の方まで写ります（ページ全体の自動計測はしません）。",
      },
    ],
    note: "ページの見た目をそのまま PNG 実身にします（OS の Edge/Chrome をヘッドレスで使用・ブラウザは同梱しません）。web_fetch の本文 Markdown と対で「テキストと見た目」の両方を保存できます。マニュアル素材・デザイン参考・文字にならないページの保存に。取得は実行したときだけ（タイムアウト30秒）。",
  },
  to_url: {
    // v1.7 P5(b): テキスト走査 → URLカード群（1 URL = 1リンクカード）。
    // 実機FB: 種類フィルタ（全部拾うととんでもない枚数）とタイトル取得（全カード同名対策）。
    title: "URLカード化（to_url）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "links",
        label: "対象リンク",
        type: "select",
        default: "all",
        options: [
          { value: "all", label: "すべて" },
          { value: "page", label: "ページ（HTML）" },
          { value: "image", label: "画像" },
          { value: "media", label: "音声・動画・ファイル（PDF など）" },
        ],
        hint: "拡張子で分かる URL は即判定します。拡張子のない URL（CDN の画像・記事ページなど）は、リンク先の種類（Content-Type）を軽く確認して振り分けます（先頭だけ・本文は取り込みません）。",
      },
      {
        key: "titles",
        label: "カード名",
        type: "select",
        default: "fetch",
        options: [
          { value: "fetch", label: "リンク先のタイトルを取得（ページのみ）" },
          { value: "none", label: "取得しない（URL のファイル名）" },
        ],
        hint: "取得はページ先頭の一部だけ読む軽量版です。同一サイトへは間隔を空けるため、件数が多いと時間がかかります（30件で1分ほど）。画像・ファイルは常に URL のファイル名を使います。",
      },
    ],
    note: "入力テキストの中の URL（http/https）を拾って、1つにつき1枚の URL リンクカードにします。重複と、このフィルタが過去に出したリンク（削除済み含む）は増やしません。フィード取得と組み合わせると記事のリンク集が作れます（例: フィード取得 → 抽出 text_grep「^記事: 」 → URLカード化）。下流にフィルタを繋いだ場合は URL 文字列（テキスト）として流れます。",
  },
  text_convert: {
    title: "文字コード変換（→ UTF-8）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "encoding",
        label: "入力の文字コード",
        type: "select",
        default: "auto",
        options: [
          { value: "auto", label: "自動判定" },
          { value: "shift_jis", label: "Shift_JIS（CP932）" },
          { value: "euc-jp", label: "EUC-JP" },
          { value: "iso-2022-jp", label: "JIS（ISO-2022-JP）" },
          { value: "utf-16le", label: "UTF-16LE" },
          { value: "utf-16be", label: "UTF-16BE" },
        ],
        hint: "出力は常に UTF-8。nkf 相当（外部プログラム不要）。",
      },
    ],
  },
  img_resize: {
    title: "画像リサイズ（幅指定）",
    fixed: { accept_mime: "image/*" },
    fields: [
      {
        key: "width",
        label: "幅 (px)",
        type: "number",
        default: 800,
        min: 1,
        hint: "指定した幅に合わせ、高さはアスペクト比を保って自動。出力は PNG。",
      },
    ],
  },
  img_convert: {
    title: "画像 形式変換",
    fixed: { accept_mime: "image/*" },
    fields: [
      {
        key: "format",
        label: "出力形式",
        type: "select",
        default: "png",
        options: [
          { value: "png", label: "PNG" },
          { value: "jpeg", label: "JPEG" },
          { value: "webp", label: "WebP" },
          { value: "bmp", label: "BMP" },
          { value: "gif", label: "GIF" },
        ],
      },
    ],
  },
  md_codeblock: {
    title: "コードブロック抽出（Markdown → ソース）",
    fixed: { accept_mime: "text/*" },
    fields: [
      {
        key: "lang",
        label: "言語",
        type: "text",
        optional: true,
        placeholder: "空欄=最初のブロック（例: c / py / rust）",
        hint: "指定した言語のコードフェンス(```lang)を取り出します。空欄なら最初のブロック。",
      },
      {
        key: "output_ext",
        label: "出力拡張子",
        type: "text",
        optional: true,
        placeholder: "空欄=言語から自動推定（c→.c 等）",
        hint: "出力ファイルの拡張子を明示します。空欄なら言語トークンから推定。",
      },
    ],
  },
  // v1.5.7 セレクタ設定パネル: 下流に送る情報（出力名・エラー時メッセージ）を宣言できる。
  // flow_run.rs のセレクタ分岐（NodeKind::Select）が prefix / fail_text を読む。
  select: {
    title: "セレクタ（最初の有データ枝を採用）",
    fixed: { accept_mime: "*/*" },
    note: "複数の入力枝のうち「最初にデータを返した枝」を採用して下流へ流します（実行はしません）。枝の順序は右クリック「入力の順序」で変えられます。",
    fields: [
      {
        key: "prefix",
        label: "出力名",
        type: "text",
        optional: true,
        placeholder: "空欄=入力の名前をそのまま通す（例: fibo.exe）",
        hint: "採用したデータをこの名前で下流へ送ります（拡張子付きも可）。このカード自身を▶実行すると、この名前の固定ファイルとして毎回上書きされます。後段に別の終端を置く場合は、その終端の命名規則が最後に適用されます。",
      },
      {
        key: "fail_text",
        label: "エラー時メッセージ",
        type: "text",
        optional: true,
        placeholder: "空欄=枝が運ぶエラーテキストをそのまま流す",
        hint: "失敗時矢印の枝を採用したとき、コンパイラ等のエラーテキストの代わりにこの文を下流へ送ります。",
      },
    ],
  },
  // ── v1.8 記法カード（V1.8_記法カード計画.md）。どちらも素通し系＝入力は何本でもよく、
  //    ファンアウトしない。制御の仲間なのでセレクタの隣に置く。
  tap: {
    title: "記録（途中を残す・素通し）",
    fixed: { accept_mime: "*/*" },
    note:
      "矢印の途中に置きます。データはそのまま下流へ通しながら、通った中身をファイルに" +
      "書き出してカードにします（同じ名前で毎回上書き＝カードは増えません）。" +
      "入力が複数のときは2本目以降に _2, _3 が付きます。" +
      "反復カードが繰り返す範囲の中に置くと、各周_1・各周_2 … と周ごとに残ります。",
    fields: [
      {
        key: "prefix",
        label: "記録の名前",
        type: "text",
        optional: true,
        placeholder: "空欄=このカードの名前を使う（例: 途中_判定）",
        hint: "この名前で毎回上書き保存します。拡張子は通ったデータに合わせて決まります。",
      },
      {
        key: "out_dir",
        label: "出力先フォルダ",
        type: "dir",
        optional: true,
        placeholder: "空欄=プロジェクトフォルダ（相対パスはプロジェクト基準）",
        hint: "指定するとそこへ書き出します（プロジェクト外なら窓＝仮身として登録されます）。試走の記録をまとめて置きたいときに。",
      },
    ],
  },
  ask: {
    title: "問い合わせ（途中で人に聞く）",
    fixed: { accept_mime: "*/*" },
    note:
      "このカードには矢印を2種類つなぎます。\n" +
      "① ふつうの矢印＝何について聞くか（材料）。答えの付箋にその控えが引用で入ります。\n" +
      "② 「役割＝答え」の矢印＝答えを書く付箋。付箋を自分で用意してこの矢印で繋いでおけば、" +
      "そこが答え欄になります（用意していなければ、実行したときに自動で作られます）。\n" +
      "実行がここまで来ると、答えが書かれているかを見ます。空のままなら先へは進みません" +
      "（エラーではありません）。付箋に書いて、もう一度 ▶ を押してください。\n" +
      "付箋の中の「>」で始まる行は質問と材料の控えで、答えには含まれません。" +
      "答えは下流へ text/plain で流れます。材料も一緒に渡したいときは連結カードで束ねてください。",
    fields: [
      {
        key: "question",
        label: "聞くこと",
        type: "text",
        optional: true,
        placeholder: "空欄=このカードの名前を質問として使う（例: この案で進めてよいですか？）",
        hint: "答えの付箋の頭に「>」付きで書き込まれるので、後から見ても何を聞かれたのか分かります。",
      },
      {
        key: "skip_upstream",
        label: "答えが入ったら",
        type: "select",
        optional: true,
        default: "",
        options: [
          { value: "", label: "上流をもう一度動かす（既定）" },
          { value: "on", label: "上流を動かさない（聞いたときのまま）" },
        ],
        hint:
          "AI に原案を書かせてから聞く形では、既定のままだと2回目の実行で原案が作り直され、" +
          "人が読んだ案と別物になります。「動かさない」にすると、答えが入っている限り" +
          "上流を評価せず答えだけを流します（AI も呼ばれません）。" +
          "答えを消せばまた上流から動きます。",
      },
      {
        key: "prefix",
        label: "出力名",
        type: "text",
        optional: true,
        placeholder: "空欄=このカードの名前",
        hint: "答えをこの名前で下流へ送ります。このカードが終端なら、この名前でファイルになります。",
      },
    ],
  },
  loop: {
    title: "反復（納得するまで繰り返す）",
    fixed: { accept_mime: "*/*" },
    note:
      "入力につないだ流れを、条件を満たすまで何度もたどり直します。" +
      "前周の結果を戻すには、このカードから戻したい上流のカードへ矢印を引き、" +
      "その矢印を右クリックして「役割＝前周の結果」にしてください（1周目だけは空が流れます）。" +
      "戻し先は連結カードにするのが定石です（AIカードへ直接戻すと入力が2本になり、" +
      "入力ごとに別々に実行されてしまいます）。途中の周を読みたいときは、" +
      "繰り返す範囲の中に記録カードを置いてください。",
    fields: [
      {
        key: "max_rounds",
        label: "最大周回数",
        type: "number",
        default: 3,
        min: 1,
        max: 50,
        hint: "暴走止めです。停止条件を満たさなくても、必ずこの回数で止まります（上限50周）。",
      },
      {
        key: "until",
        label: "停止条件",
        type: "select",
        optional: true,
        default: "",
        options: [
          { value: "", label: "回数だけで止める" },
          { value: "contains", label: "その周の出力に語が現れたら止める" },
          { value: "not_contains", label: "その周の出力から語が消えたら止める" },
          { value: "regex", label: "正規表現に一致したら止める" },
          { value: "not_regex", label: "正規表現に一致しなくなったら止める" },
          { value: "empty", label: "出力が空になったら止める" },
          { value: "not_empty", label: "出力が空でなくなったら止める" },
        ],
        hint: "その周の出力テキスト全体を見て判定します（入力が複数なら連結してから判定）。",
      },
      {
        key: "pattern",
        label: "語・正規表現",
        type: "text",
        optional: true,
        placeholder: "例: 合格（停止条件が「空」系のときは不要）",
        hint: "停止条件が「語」なら含まれるかどうか、「正規表現」なら Rust の regex 構文で判定します。書き間違えると反復はエラーで止まります（黙って回り続けないようにしてあります）。",
      },
      {
        key: "prefix",
        label: "出力名",
        type: "text",
        optional: true,
        placeholder: "空欄=入力の名前をそのまま通す（例: 結論）",
        hint: "最後の周の結果をこの名前で下流へ送ります。このカードが終端なら、この名前でファイルになります。",
      },
    ],
  },
  // ── v1.5.4 WS-P2 オペレーション（op カード・kind='op'）。builtin ではないが、
  //    「スキーマからフォームを自動生成して update_filter/create_filter で保存」という
  //    仕組みは同じなのでここに同居させる（キーは "op_<種別>"）。
  op_trigger: {
    title: "トリガ（設置型▶・一括発行）",
    opCard: true,
    fixed: { op: "trigger" },
    note: "▶を押すと、このカードから引いたリクエスト矢印（破線）の先のフィルタを実行します。複数につなげば一括発行。設定項目はありません（名前だけ変えられます）。",
    fields: [],
  },
  // v1.5.6 WS-M M1（§9）: IN/OUT バーチャルカード（設定項目なし・名前だけ変えられる）。
  op_in: {
    title: "IN（モジュールの入口）",
    opCard: true,
    fixed: { op: "in" },
    note: "データの入口（素通し）。外から来るフロー矢印をここに受け、中のフィルタへ流します。モジュールの差し替え可能な口です。設定項目はありません。",
    fields: [],
  },
  op_out: {
    title: "OUT（モジュールの出口・▶実行）",
    opCard: true,
    fixed: { op: "out" },
    note: "データの出口。▶で上流をさかのぼって実行し、結果カードが横に生まれます（何度でも押せる口）。設定項目はありません。",
    fields: [],
  },
  op_timer: {
    title: "タイマ（周期・時刻で発行）",
    opCard: true,
    fixed: { op: "timer" },
    note: "リクエスト矢印の先のフィルタを、周期または時刻で自動実行します。every か at のどちらかを設定してください。作成直後は一時停止の状態です — 配線が終わったらカードの「▶ 稼働開始」で動かします。",
    fields: [
      {
        key: "every",
        label: "周期（秒）",
        type: "number",
        optional: true,
        min: 1,
        placeholder: "例: 300（5分ごと）",
        hint: "この秒数ごとに発行します。時刻指定（at）だけを使う場合は空欄に。",
      },
      {
        key: "at",
        label: "時刻 (HH:MM)",
        type: "text",
        optional: true,
        placeholder: "例: 07:30（毎日その時刻に1回）",
        hint: "ローカル時刻。1日1回発行します。周期（every）と併用も可能。",
      },
      {
        key: "min_interval",
        label: "発火間隔の下限（秒）",
        type: "number",
        default: 5,
        min: 0,
        hint: "ヒューズ: これより短い間隔では発火しません。",
      },
      {
        key: "max_fires",
        label: "累計発火数の上限",
        type: "number",
        default: 100,
        min: 0,
        hint: "ヒューズ: 累計がこの回数に達したら止まります（0=無制限。無制限は明示設定のみ）。",
      },
    ],
  },
  op_watch: {
    title: "ウォッチャ（ファイル監視で発行）",
    opCard: true,
    fixed: { op: "watch" },
    note: "パスを監視し、変化が止まって静穏時間が経ったらリクエスト矢印の先のフィルタを実行します（ポーリング方式）。作成直後は一時停止の状態です — 配線が終わったらカードの「▶ 稼働開始」で動かします（再開時は今の状態を基準に監視します）。",
    fields: [
      {
        key: "path",
        label: "監視パス",
        type: "dir",
        optional: true,
        placeholder: "空欄=プロジェクトフォルダ",
        hint:
          "フォルダを指定すると直下のファイルの作成・更新を監視します。" +
          "相対パス（例: 受信箱）はプロジェクトフォルダ基準＝プロジェクトごと移動・配布しても壊れません。",
      },
      {
        key: "events",
        label: "反応するイベント",
        type: "select",
        asList: true,
        default: "create,modify",
        options: [
          { value: "create,modify", label: "作成・更新の両方" },
          { value: "create", label: "作成のみ（新しいファイルが現れたら）" },
          { value: "modify", label: "更新のみ（中身が変わったら）" },
        ],
      },
      {
        key: "debounce",
        label: "静穏時間（秒）",
        type: "number",
        default: 2,
        min: 0,
        hint: "変化が止まってからこの秒数待って発火します（書き込み途中のファイルを掴まない）。",
      },
      {
        key: "min_interval",
        label: "発火間隔の下限（秒）",
        type: "number",
        default: 5,
        min: 0,
        hint: "ヒューズ: これより短い間隔では発火しません（自己発火ループ対策）。",
      },
      {
        key: "max_fires",
        label: "累計発火数の上限",
        type: "number",
        default: 100,
        min: 0,
        hint: "ヒューズ: 累計がこの回数に達したら止まります（0=無制限。無制限は明示設定のみ）。",
      },
    ],
  },
  // v1.10 音声反射カード（docs/V1.10_音声反射カード計画.md）。バックエンドは voice.rs が読む
  // （say_out / hush_words / cancel_words / ack / report / whisper_model / device / threshold /
  //  interrupt_threshold / silence / min_interval / max_fires）。
  op_voice: {
    title: "音声（話しかけて発行・声で報告）",
    opCard: true,
    fixed: { op: "voice" },
    note:
      "稼働中はマイクで聞き取り、リクエスト矢印の先のフローを実行して、完了・失敗を声で報告します。" +
      "発話の中身は実行の直前に書き出し先のファイル（右隣の受け皿カード）へ入ります — フロー側はそのカードを入力にしてください。" +
      "作成直後は一時停止の状態です。配線が終わったらカードの「▶ 稼働開始」で聞き取りを始めます（マイクは1つなので稼働できる音声カードは1枚）。",
    fields: [
      {
        key: "mode",
        label: "発火のしかた",
        type: "select",
        default: "command",
        options: [
          { value: "command", label: "コマンド（カード名＝言い回しを含む発話で、そのカードだけ）" },
          { value: "dictation", label: "口述（発話のたびに矢印の先を全部・全文を渡す）" },
        ],
        hint:
          "コマンド: 「メモして 牛乳を買う」→「メモして」カードに「牛乳を買う」を渡して実行。" +
          "口述: 話し終えるたびに全文を書き出し先へ入れ、つないだカードを全部実行（AI 整形・フィルタ処理を自動で）。",
      },
      {
        key: "classifier",
        label: "コマンドの判定",
        type: "select",
        default: "ai",
        options: [
          { value: "ai", label: "AI と会話（履歴を踏まえて返事し、頼まれたらカードを実行）" },
          { value: "phrase", label: "文字で照合（カード名を含むか・速いが聞き違いに弱い）" },
        ],
        hint:
          "AI: VoiceAssistantAgent と同じく発話のたびに会話履歴ごと渡して返事を読み上げ、矢印の先のカード名（＋カードのコメント）から" +
          "頼まれたものを実行します。「メモして」→ 話す →「以上」のような区切りも会話の流れで判断します（「リセット」で会話を消去）。" +
          "AI が応答しないときは文字照合で続けます。口述モードでは使いません。",
      },
      // v1.12 思考役（docs/V1.12_声の窓口と思考役計画.md）。voice.rs thinker_conf が読む。
      {
        key: "think_backend",
        label: "思考役（じっくり考える問いの回し先）",
        type: "select",
        default: "auto",
        options: [
          { value: "auto", label: "自動（Strata → 止まっていれば LM Studio）" },
          { value: "strata", label: "Strata だけ" },
          { value: "lmstudio", label: "LM Studio だけ" },
          { value: "off", label: "使わない（その場の返事だけ）" },
        ],
        hint:
          "重い問いは窓口が「考えておきます」と返して思考役へ回し、答えの要約を後から声で報告します（全文は発話ログの隣の 思考.md）。" +
          "考えている間も会話は続けられます。Claude へは自動では回しません。",
      },
      {
        key: "think_words",
        label: "思考役へ回す合図の言葉",
        type: "text",
        asList: true,
        default: "よく考えて,じっくり,詳しく,比べて,比較して,調べて,検討して",
        hint: "AI がその場で答えようとしても、これらを含む発話は思考役へ回します（応答用の軽いモデルは自分で答えがちなため）。カンマ区切り。",
      },
      {
        key: "think_effort",
        label: "Strata の思考の深さ",
        type: "select",
        default: "medium",
        options: [
          { value: "low", label: "浅い（速い）" },
          { value: "medium", label: "ふつう" },
          { value: "high", label: "深い（遅い）" },
        ],
      },
      {
        key: "lmstudio_model",
        label: "LM Studio で使うモデル",
        type: "text",
        optional: true,
        placeholder: "空欄=読み込み済みの最初のモデル",
        hint: "読み込み済みのモデルだけを使います（未読み込みのモデルを勝手に載せることはしません）。",
      },
      {
        key: "strata_endpoint",
        label: "Strata のアドレス",
        type: "text",
        optional: true,
        placeholder: "空欄=http://127.0.0.1:8080",
      },
      {
        key: "lmstudio_endpoint",
        label: "LM Studio のアドレス",
        type: "text",
        optional: true,
        placeholder: "空欄=http://127.0.0.1:1234",
      },
      {
        key: "say_out",
        label: "発話の書き出し先",
        type: "text",
        default: "音声/発話.txt",
        hint: "プロジェクトフォルダからの相対パス。発火のたびに中身で上書きします（固定名）。",
      },
      {
        key: "hush_words",
        label: "読み上げを止める言葉",
        type: "text",
        asList: true,
        default: "止めて,ストップ,静かに",
        hint: "スーパーバイザー語（矢印なしで常に効く・発話全体が一致したとき）。カンマ区切り。",
      },
      {
        key: "reset_words",
        label: "会話をリセットする言葉",
        type: "text",
        asList: true,
        default: "リセット,会話をリセット,話題をリセット,最初からやり直して",
        hint: "AI との会話履歴を消します（AI を通さず即時）。カンマ区切り。",
      },
      {
        key: "cancel_words",
        label: "実行を中止する言葉",
        type: "text",
        asList: true,
        default: "全部止めて,中止して",
        hint: "音声から起動した実行中のフローを中断し、読み上げも止めます。カンマ区切り。",
      },
      {
        key: "ack",
        label: "受け付けの返事",
        type: "select",
        default: "auto",
        options: [
          { value: "auto", label: "自動（コマンドは返事・口述は黙る）" },
          { value: "on", label: "返事をする（「○○、始めます」）" },
          { value: "off", label: "返事をしない" },
        ],
      },
      {
        key: "report",
        label: "結果の報告",
        type: "select",
        default: "fired",
        options: [
          { value: "fired", label: "音声で起動したフローの完了・失敗を報告" },
          { value: "none", label: "報告しない" },
        ],
      },
      {
        key: "whisper_model",
        label: "音声認識モデル",
        type: "select",
        default: "base",
        options: [
          { value: "tiny", label: "tiny（最速・精度低め）" },
          { value: "base", label: "base（標準）" },
          { value: "small", label: "small（精度高め・やや遅い）" },
          { value: "medium", label: "medium（高精度・遅い）" },
        ],
        hint: "初回の稼働開始時に自動でダウンロードします（ネット接続が必要）。",
      },
      {
        key: "device",
        label: "入力デバイス",
        type: "text",
        optional: true,
        placeholder: "空欄=既定のマイク（番号または名前の一部）",
      },
      {
        key: "threshold",
        label: "聞き取りの音量しきい値",
        type: "number",
        float: true,
        default: 0.012,
        min: 0.001,
        hint: "これを超えたら発話とみなします（RMS・dB ではありません）。雑音を拾うなら上げます。",
      },
      {
        key: "interrupt_threshold",
        label: "読み上げ中の割り込みしきい値",
        type: "number",
        float: true,
        default: 0.04,
        min: 0.001,
        hint: "読み上げ中はスピーカーの声を拾わないよう高めにします。割り込めないなら下げます。",
      },
      {
        key: "silence",
        label: "発話の終わり（無音秒）",
        type: "number",
        float: true,
        default: 1.2,
        min: 0.2,
        hint: "この秒数静かになったら1発話の終わりとみなします。",
      },
      {
        key: "min_interval",
        label: "発火間隔の下限（秒）",
        type: "number",
        default: 1,
        min: 0,
        hint: "ヒューズ: これより短い間隔では発火しません。",
      },
      {
        key: "max_fires",
        label: "累計発火数の上限",
        type: "number",
        default: 0,
        min: 0,
        hint: "0=無制限（音声カードの既定）。",
      },
    ],
  },
  // ── v2.0 t23d: Image-To-3D（Hunyuan3D-2。V2.0_t23d設計.md）。バックエンドは
  // flow.rs run_t23d が読む（model/steps/guidance/octree/seed）。
  t23d: {
    title: "3D生成 Image-To-3D（画像→3Dモデル）",
    fixed: { accept_mime: "image/*", output_ext: "glb" },
    fields: [
      {
        key: "model",
        label: "モデル",
        type: "select",
        default: "hunyuan3d-2",
        options: [
          { value: "hunyuan3d-2", label: "Hunyuan3D-2 標準（品質重視）" },
          { value: "hunyuan3d-2-turbo", label: "Hunyuan3D-2 Turbo（蒸留版・高速）" },
        ],
      },
      {
        key: "texture",
        label: "テクスチャ",
        type: "select",
        default: "off",
        options: [
          { value: "off", label: "形状のみ（白メッシュ・速い）" },
          { value: "on", label: "テクスチャ付き（きれい・時間と VRAM を食う）" },
        ],
        hint: "テクスチャ付きは光影除去＋6視点生成＋ベイクが加わります（VRAM 合計 ~16GB・数分）。",
      },
      {
        key: "steps",
        label: "ステップ数",
        type: "number",
        default: 30,
        min: 1,
        hint: "多いほど形状が安定しますが時間がかかります（Turbo は少なめでも可）。",
      },
      {
        key: "guidance",
        label: "ガイダンス",
        type: "number",
        float: true,
        default: 5.5,
        min: 0,
        hint: "入力画像への忠実度（CFG）。大きいほど画像に忠実・小さいほど自由。",
      },
      {
        key: "octree",
        label: "メッシュ解像度",
        type: "number",
        default: 256,
        min: 64,
        hint: "octree 解像度（256/384/512 目安）。大きいほど細部が出ますが重くなります。",
      },
      {
        key: "seed",
        label: "シード",
        type: "number",
        optional: true,
        placeholder: "空欄=毎回ランダム",
        hint: "再現したいとき数値で固定します。",
      },
      {
        key: "timeout_secs",
        label: "制限時間(秒)",
        type: "number",
        optional: true,
        min: 0,
        placeholder: "空欄=無制限",
        hint: "生成がこれを超えたら中断します（空欄／0=無制限＝中断ボタンで停止）。テクスチャ付きは数分〜十数分かかります。",
      },
    ],
    note:
      "接続した画像カード（t2i の出力など）から 3D モデル（.glb）を生成します。" +
      "テクスチャ時の面数上限（face_count・既定 40000）は「JSONで編集」から。" +
      "エンジン: Hunyuan3D-2（ローカル実行・商用可 / EU・英国・韓国は使用不可）。",
  },
};

/** この builtin がダイアログ対応か（未対応なら呼び出し側で従来の JSON 編集へフォールバック）。 */
export function hasBuiltinSchema(builtin: string): boolean {
  return builtin in BUILTIN_SCHEMAS;
}

interface Props {
  builtin: string;
  /** 編集時はカードの現在の表示名、作成時は既定名。 */
  initialLabel?: string;
  /** 編集時は filter_ref の JSON、作成時は undefined。 */
  initialSpec?: string;
  onSave: (label: string, specJson: string) => void;
  onCancel: () => void;
  /** v1.8.3: 開いているプロジェクトのフルパス。"dir" 欄の相対化に使う（無ければ絶対のまま）。 */
  projectRoot?: string | null;
  /** v1.12: 音声カードの「応答 AI の設定…」（AI カードと同じ設定画面を開く）。編集時だけ渡される。 */
  onOpenAi?: () => void;
}

/** スキーマ＋spec から各フィールドの初期文字列値を作る（JSON⇄フォーム往復でも共用）。 */
function initVals(schema: BuiltinSchema | undefined, base: Record<string, unknown>): Record<string, string> {
  const v: Record<string, string> = {};
  for (const f of schema?.fields ?? []) {
    const cur = base[f.key];
    if (typeof cur === "string" || typeof cur === "number") v[f.key] = String(cur);
    // v1.5.4 WS-P2: 配列値（events 等）はカンマ区切りへ（asList の往復）。
    else if (Array.isArray(cur)) v[f.key] = cur.join(",");
    else if (f.default !== undefined) v[f.key] = String(f.default);
    else v[f.key] = "";
  }
  return v;
}

// 出力名の札の欄を出さないカード（結果のファイルを「元の名前_札」で作らないもの）。
const NO_TAG_BUILTINS = new Set(["speak", "voice_send", "import_new", "tap", "to_url"]);

export function BuiltinFilterDialog({ builtin, initialLabel, initialSpec, onSave, onCancel, projectRoot, onOpenAi }: Props) {
  const schema = BUILTIN_SCHEMAS[builtin];

  const parseSpec = (s?: string): Record<string, unknown> => {
    try {
      return s ? (JSON.parse(s) as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  const [title, setTitle] = useState(initialLabel ?? "");
  // 元 spec を土台に保持（未知キーの後方互換）。JSON編集で書き換わり得るので state。
  const [base, setBase] = useState<Record<string, unknown>>(() => parseSpec(initialSpec));
  const [vals, setVals] = useState<Record<string, string>>(() => initVals(schema, parseSpec(initialSpec)));
  // v1.4.29 ⑤+: 「JSONで編集」モード。フォームでは届かない機微な設定を生JSONで直接編集できる。
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonErr, setJsonErr] = useState<string | null>(null);
  // v2.0 出力名の札: 既定の出力名「元の名前_札」の札。空欄ならカード名が札になる。
  const tagOf = (o: Record<string, unknown>) => (typeof o.tag === "string" ? o.tag : "");
  const [tag, setTag] = useState(() => tagOf(parseSpec(initialSpec)));

  if (!schema) return null;
  // ファイルの結果カードを作らないカード（発行系・読み上げ・記録など）には札の欄を出さない。
  const showTag = !schema.opCard && !NO_TAG_BUILTINS.has(builtin);

  const setVal = (k: string, val: string) => setVals((prev) => ({ ...prev, [k]: val }));

  // v1.8.3: フォルダ参照。プロジェクト配下を選んだときは相対パスに畳んで保存する
  // （＝プロジェクトごと移動・配布しても壊れない。プロジェクト自身なら空欄＝既定）。
  const pickDir = async (k: string) => {
    const dir = await open({ directory: true, title: "フォルダを選択" });
    if (typeof dir !== "string") return;
    setVal(k, relativizeToProject(dir, projectRoot));
  };

  // 元 spec を土台に、builtin・固定キー・既知フィールドを上書き（未知キーは温存）。
  // v1.5.4 WS-P2: op カードは builtin キーを持たない（op キーが種別・fixed が付与する）。
  const buildSpec = (): Record<string, unknown> => {
    const spec: Record<string, unknown> = schema.opCard
      ? { ...base, ...schema.fixed }
      : { ...base, builtin, ...schema.fixed };
    for (const f of schema.fields) {
      const raw = (vals[f.key] ?? "").trim();
      if (f.asList) {
        // カンマ区切り → 文字列配列（events 等）。空欄はキーごと省く。
        const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
        if (list.length) spec[f.key] = list;
        else delete spec[f.key];
      } else if (f.type === "number") {
        const n = f.float ? parseFloat(raw) : parseInt(raw, 10);
        if (Number.isFinite(n))
          spec[f.key] = Math.min(f.max ?? Number.MAX_SAFE_INTEGER, Math.max(f.min ?? 0, n));
        else if (f.default !== undefined) spec[f.key] = f.default;
        else delete spec[f.key];
      } else if (f.optional && raw === "") {
        delete spec[f.key]; // 空欄は「未指定」＝キーごと省く
      } else {
        spec[f.key] = raw;
      }
    }
    if (showTag) {
      if (tag.trim()) spec.tag = tag.trim();
      else delete spec.tag;
    }
    return spec;
  };

  // フォーム → JSON。現在のフォーム値を整形JSONにして編集モードへ。
  const enterJson = () => {
    setJsonText(JSON.stringify(buildSpec(), null, 2));
    setJsonErr(null);
    setJsonMode(true);
  };

  // JSON → フォーム。パースできたら base とフォーム値へ取り込む（未知キーも base に残る）。
  const exitJson = () => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(jsonText) as Record<string, unknown>;
    } catch (e) {
      setJsonErr(jsonMessage(e));
      return;
    }
    setBase(parsed);
    setVals(initVals(schema, parsed));
    setTag(tagOf(parsed));
    setJsonErr(null);
    setJsonMode(false);
  };

  const onJsonChange = (t: string) => {
    setJsonText(t);
    try {
      JSON.parse(t);
      setJsonErr(null);
    } catch (e) {
      setJsonErr(jsonMessage(e));
    }
  };

  const save = () => {
    const label = title.trim() || initialLabel || schema.title;
    if (jsonMode) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(jsonText) as Record<string, unknown>;
      } catch (e) {
        setJsonErr(jsonMessage(e));
        return;
      }
      onSave(label, JSON.stringify(parsed));
      return;
    }
    onSave(label, JSON.stringify(buildSpec()));
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "#00000066",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 2000,
      }}
      onMouseDown={onCancel}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          background: "var(--panel-bg, #1c2130)",
          border: "1px solid var(--panel-border, #38445e)",
          borderRadius: 10,
          padding: 20,
          width: 480,
          maxHeight: "85vh",
          overflowY: "auto",
          boxShadow: "0 8px 32px #000000aa",
          fontFamily: "sans-serif",
          color: "var(--panel-text, #d6dded)",
          fontSize: 13,
        }}
      >
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 4 }}>
          <div style={{ fontSize: 15 }}>{schema.opCard ? "オペレーションカードの設定" : "ビルトインフィルタの設定"}</div>
          {onOpenAi && (
            <button
              style={{ ...smallBtn(), fontSize: 11, marginLeft: "auto", marginRight: 6 }}
              title="応答 AI（サーバー・モデル・思考・温度）を AI カードと同じ画面で設定します。この画面の変更は保存されません"
              onClick={onOpenAi}
            >
              <IconText icon="agent">応答 AI の設定…</IconText>
            </button>
          )}
          {/* v1.4.29 ⑤+: フォーム⇄JSON の切替。JSON は機微な設定（フォーム外のキー）用。 */}
          <button
            style={{ ...smallBtn(), fontSize: 11 }}
            title={jsonMode ? "編集内容をフォームに取り込みます（不正な JSON のときは戻れません）" : "現在の設定を生 JSON で直接編集します（フォームにない項目も設定できます）"}
            onClick={jsonMode ? exitJson : enterJson}
          >
            {jsonMode ? "フォームに戻す ⤴" : "JSONで編集 ⤵"}
          </button>
        </div>
        <div style={{ fontSize: 12, marginBottom: 16, color: "var(--panel-muted, #8a93a8)" }}>
          {schema.title}
          {schema.note && (
            <div style={{ marginTop: 6, lineHeight: 1.6 }}>{schema.note}</div>
          )}
        </div>

        {row(
          "カード名",
          <input
            style={inputStyle()}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={schema.title}
          />
        )}

        {showTag && !jsonMode && (
          <div>
            {row(
              "出力名の札",
              <input
                style={inputStyle()}
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                placeholder="空欄=カード名"
              />
            )}
            <div style={{ fontSize: 11, margin: "-6px 2px 10px 0", color: "var(--panel-muted, #8a93a8)", lineHeight: 1.5 }}>
              結果のファイル名は「元の名前_札」になります（例: 報告書_{tag.trim() || title.trim() || schema.title}）。短い札にすると名前が長くなりません。
            </div>
          </div>
        )}

        {jsonMode ? (
          <div>
            <textarea
              style={{
                ...inputStyle(),
                width: "100%",
                minHeight: 160,
                resize: "vertical",
                fontFamily: "Consolas, monospace",
                lineHeight: 1.5,
                whiteSpace: "pre",
                overflowWrap: "normal",
              }}
              spellCheck={false}
              value={jsonText}
              onChange={(e) => onJsonChange(e.target.value)}
            />
            <div style={{ fontSize: 11, margin: "4px 2px 0", color: jsonErr ? "#d96a6a" : "var(--panel-muted, #8a93a8)" }}>
              {jsonErr ? `✗ JSON エラー: ${jsonErr}` : "フォーム外のキーも設定できます（builtin キーは変更しないでください）。"}
            </div>
          </div>
        ) : (
          schema.fields.map((f) => (
            <div key={f.key}>
              {row(
                f.label,
                f.type === "select" ? (
                  <select style={inputStyle()} value={vals[f.key] ?? ""} onChange={(e) => setVal(f.key, e.target.value)}>
                    {f.options?.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : f.type === "dir" ? (
                  // v1.8.3: フォルダ欄＝手打ちの苦痛をなくす「参照」付き。
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      style={inputStyle()}
                      type="text"
                      value={vals[f.key] ?? ""}
                      onChange={(e) => setVal(f.key, e.target.value)}
                      placeholder={f.placeholder}
                    />
                    <button style={smallBtn()} onClick={() => void pickDir(f.key)} title="フォルダを選ぶ">
                      参照…
                    </button>
                  </div>
                ) : (
                  <input
                    style={f.type === "number" ? { ...inputStyle(), width: 120 } : inputStyle()}
                    type={f.type === "number" ? "number" : "text"}
                    step={f.float ? 0.1 : undefined}
                    min={f.min}
                    max={f.max}
                    value={vals[f.key] ?? ""}
                    onChange={(e) => setVal(f.key, e.target.value)}
                    placeholder={f.placeholder}
                  />
                )
              )}
              {f.hint && (
                <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)", margin: "-4px 0 10px 92px" }}>
                  {f.hint}
                </div>
              )}
            </div>
          ))
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button onClick={onCancel} style={btnStyle("#2a3346", "#aeb8cc")}>
            キャンセル
          </button>
          <button
            onClick={save}
            disabled={jsonMode && !!jsonErr}
            style={btnStyle(jsonMode && jsonErr ? "#2a3346" : "#3a6fb0", "#ffffff")}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * v1.8.3: 選んだフォルダをプロジェクト基準へ畳む（可搬性）。
 * プロジェクトそのもの → 空欄（＝既定の「プロジェクトフォルダ」）。
 * プロジェクト配下 → 相対パス。外 → 絶対パスのまま（別ドライブ参照は正当な機能）。
 * バックエンドの resolve_project_path（util.rs）と対の規約。
 */
export function relativizeToProject(dir: string, root?: string | null): string {
  if (!root) return dir;
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/[\/]+$/, "").toLowerCase();
  const d = norm(dir);
  const r = norm(root);
  if (d === r) return ""; // プロジェクトそのもの＝既定（空欄）
  // 境界付きで判定（"C:/proj" が "C:/project2" を配下と誤認しないように）。
  if (!r || !d.startsWith(r + "/")) return dir;
  const rest = dir.slice(root.length).replace(/^[\\/]+/, "");
  return rest || "";
}

function row(label: string, field: React.ReactNode) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
      <div style={{ width: 82, flex: "none", textAlign: "right", color: "var(--panel-muted, #aeb8cc)", fontSize: 12 }}>
        {label}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>{field}</div>
    </div>
  );
}

function inputStyle(): React.CSSProperties {
  return {
    width: "100%",
    padding: "6px 8px",
    background: "var(--panel-input-bg, #0e121c)",
    border: "1px solid var(--panel-border, #38445e)",
    borderRadius: 6,
    color: "var(--panel-text, #eef2f9)",
    fontSize: 13,
    outline: "none",
    boxSizing: "border-box",
  };
}

function smallBtn(): React.CSSProperties {
  return {
    padding: "5px 10px",
    background: "var(--panel-btn-bg, #2a3346)",
    color: "var(--panel-text, #aeb8cc)",
    border: "1px solid var(--panel-border, #38445e)",
    borderRadius: 6,
    cursor: "pointer",
    fontSize: 12,
    fontFamily: "sans-serif",
    flex: "none",
  };
}

/** JSON.parse の例外を短い日本語向けメッセージに（SyntaxError の message をそのまま出す）。 */
function jsonMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function btnStyle(bg: string, color: string): React.CSSProperties {
  return {
    padding: "7px 16px",
    background: bg,
    color,
    border: "none",
    borderRadius: 6,
    cursor: "pointer",
    fontSize: 13,
    fontFamily: "sans-serif",
  };
}
