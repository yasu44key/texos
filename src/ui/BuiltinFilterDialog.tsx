import { IconText } from "./icons";
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CATALOG, OP_CARDS } from "../catalog";
import { McpServerField, serverOf, type McpServer, type McpUse } from "./McpServerField";

// v1.4.29 ⑤: ビルトインフィルタの設定ダイアログ。
// 従来の JSON 直編集（小さなプロンプト窓）を廃し、builtin 種別ごとのパラメータスキーマから
// フォームを自動生成する。backend の run_builtin（flow.rs）が読むキーと一致させること。
// 既存カードの JSON は「元の spec を土台に、既知フィールドだけ上書き」で後方互換を保つ
// （builtin / accept_mime 等は落とさず、知らないキーもそのまま残す）。

// v1.8.3: "dir" = フォルダ欄（テキスト＋「参照」ボタン）。プロジェクト内を選んだら
// **相対パスとして保存**する（絶対パスを DB に焼き込まない＝プロジェクトの可搬性）。
// V2.4: "textarea" = 複数行の文章（スキルカードの使い方など）。
// "mcp_server" = MCP サーバーの起動方法。道具ごとの使い方（mcp_use）も一緒に扱う。
type FieldType = "text" | "number" | "select" | "dir" | "textarea" | "mcp_server";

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
  /** V2.4: この項目がこの値のときだけ出す（出ていない欄のキーは保存しない）。 */
  showIf?: { key: string; value: string | string[] };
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
  /** 出力名の札の欄を出さない（結果のファイルを「元の名前_札」で作らないもの）。 */
  noTag?: boolean;
}

// 対象は run_builtin の match アームと一致する内蔵フィルタ（ai / t2i は各専用ダイアログ）。
// V2.4 段階0b: 項目の定義は台帳（src/catalog/builtins.json の dialog・op_cards）へ移した。
// 新しい内蔵カードの設定画面は、台帳の dialog に書けばここから自動で出る。
export const BUILTIN_SCHEMAS: Record<string, BuiltinSchema> = Object.fromEntries([
  ...CATALOG.filter((b) => b.dialog).map((b) => [b.name, b.dialog as BuiltinSchema]),
  ...OP_CARDS.map((o) => [o.name, o.dialog as BuiltinSchema]),
]);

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
    else if (f.type === "mcp_server") {
      v[f.key] = JSON.stringify(cur ?? { command: "" });
      v.mcp_use = JSON.stringify(base.mcp_use ?? {});
    }
    else if (f.default !== undefined) v[f.key] = String(f.default);
    else v[f.key] = "";
  }
  return v;
}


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
  // 出力名の札の欄を出さないカード（結果のファイルを「元の名前_札」で作らないもの）は台帳の noTag。
  const showTag = !schema.opCard && !schema.noTag;

  const setVal = (k: string, val: string) => setVals((prev) => ({ ...prev, [k]: val }));

  const shown = (f: FieldSchema) => !f.showIf || [f.showIf.value].flat().includes(vals[f.showIf.key]);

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
      if (!shown(f)) {
        delete spec[f.key];
        if (f.type === "mcp_server") delete spec.mcp_use;
      } else if (f.type === "mcp_server") {
        spec[f.key] = serverOf(JSON.parse(raw) as McpServer, vals.skill_source === "mcp_http");
        spec.mcp_use = JSON.parse(vals.mcp_use);
      } else if (f.asList) {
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
            <div style={{ marginTop: 6, lineHeight: 1.6, whiteSpace: "pre-line" }}>{schema.note}</div>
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
          schema.fields.filter(shown).map((f) => (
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
                ) : f.type === "mcp_server" ? (
                  <McpServerField
                    key={vals.skill_source}
                    byUrl={vals.skill_source === "mcp_http"}
                    server={JSON.parse(vals[f.key]) as McpServer}
                    use={JSON.parse(vals.mcp_use) as McpUse}
                    onServer={(s) => setVal(f.key, JSON.stringify(s))}
                    onUse={(u) => setVal("mcp_use", JSON.stringify(u))}
                  />
                ) : f.type === "textarea" ? (
                  <textarea
                    style={{ ...inputStyle(), minHeight: 84, resize: "vertical", lineHeight: 1.5, fontFamily: "inherit" }}
                    value={vals[f.key] ?? ""}
                    onChange={(e) => setVal(f.key, e.target.value)}
                    placeholder={f.placeholder}
                  />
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
                ),
                f.type === "mcp_server"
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

function row(label: string, field: React.ReactNode, top = false) {
  return (
    <div style={{ display: "flex", alignItems: top ? "flex-start" : "center", gap: 10, marginBottom: 10 }}>
      <div style={{ width: 82, flex: "none", textAlign: "right", paddingTop: top ? 7 : 0, color: "var(--panel-muted, #aeb8cc)", fontSize: 12 }}>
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
