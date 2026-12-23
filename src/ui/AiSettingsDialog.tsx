import { AI_SERVERS, DEFAULT_MODEL, aiServer, serverTip, type Server, presetAt } from "../aiServers";
import { Icon, IconText } from "./icons";
import { AiAccessField } from "./AiAccess";
import { AiConnections, type Conn } from "./AiConnections";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SpecInfo } from "./T2iSetupDialog";

// v1.4.1 AIカード（builtin:"ai"）専用の設定ダイアログ。生JSON編集の置き換え。
// 既存 spec の未知フィールド（accept_mime/output_ext 等）は保持してマージする。

interface Props {
  initialLabel: string;
  initialSpec: string;
  onSave: (label: string, specJson: string) => void;
  onCancel: () => void;
  /** v1.12 ④: "construct" ＝コンストラクタカード（builtin:"construct"）を同じ画面で設定する
   * （モデルの入れ替え・調整を AI カードと同じ使い勝手に・2026-10-23 ユーザー）。 */
  variant?: "ai" | "construct" | "voice" | "agent";
}

// v1.7.3 サーバー選択を3択に。"lmstudio" と "openai" はワイヤ形式が同じ（バックエンドの
// is_openai_compat）で、違うのは既定エンドポイントと案内文、到達確認の可否だけ。
// ドキュメント戦略（ツールチップ＋エラーメッセージによる自己文書化）に従い、外部側で
// 何を設定すべきかは全部ここに書く — 別マニュアルを読ませない。
// 名前・既定の URL・案内文は台帳（src/catalog/ai_servers.json）にある。

// v1.8.9 モデル能力（バックエンド ai_models::ModelInfo の写し）。
// 能力は「機能の有無」であり、精度・品質は表さない（表示でも品質を示唆しない）。
export type Tri = "yes" | "no" | "unknown";
export interface ModelInfo {
  provider: string;
  endpoint: string;
  name: string;
  digest: string;
  parameter_size?: string;
  quantization?: string;
  /** 学習上限（実行時の num_ctx とは別物） */
  trained_context_length?: number;
  capabilities: { completion: Tri; tools: Tri; thinking: Tri; vision: Tri; embedding: Tri };
  raw_capabilities?: string[] | null;
  thinking_mode: { kind: "none" | "boolean" | "levels" | "boolean_or_levels" | "unknown"; levels?: string[] };
  /** 思考に出してよい値（off/on/low/medium/high の部分集合）。判定はバックエンドの1か所 */
  think_choices: string[];
  fetched_at: string;
}

const ALL_THINK = ["off", "on", "low", "medium", "high"];
const THINK_LABEL: Record<string, string> = {
  off: "使わない",
  on: "使う",
  low: "使う（浅く）",
  medium: "使う（中）",
  high: "使う（深く）",
};

const allUnknown = (m: ModelInfo) => Object.values(m.capabilities).every((t) => t === "unknown");

/// 候補▼の各行に添える能力の印（有るものだけ）。<option> は文字しか出せないので語で書く。
function capBadge(m: ModelInfo): string {
  if (allUnknown(m)) return "  （能力不明）";
  const c = m.capabilities;
  const b: string[] = [];
  if (c.thinking === "yes") b.push("思考");
  if (c.vision === "yes") b.push("画像");
  if (c.tools === "yes") b.push("ツール");
  return b.length ? `  ［${b.join("・")}］` : "";
}

/// Ollama は "gemma3" を "gemma3:latest" として扱う。
function findInfo(catalog: ModelInfo[], name: string): ModelInfo | undefined {
  const n = name.trim();
  if (!n) return undefined;
  return catalog.find((m) => m.name === n) ?? catalog.find((m) => m.name === `${n}:latest`);
}

/// v1.9.2 追加パラメータで上書きさせないキー。バックエンド flow.rs の AI_RESERVED_EXTRA_KEYS と揃える。
const RESERVED_EXTRA_KEYS = ["model", "messages", "stream", "temperature", "think", "reasoning_effort", "options"];

/// v1.9.2 追加パラメータ欄の検査。空欄は null（＝送らない）、不正なら error。
function parseExtra(text: string): { value: Record<string, unknown> | null; error: string | null } {
  if (!text.trim()) return { value: null, error: null };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return { value: null, error: `JSON として読めません: ${(e as Error).message}` };
  }
  if (typeof v !== "object" || v === null || Array.isArray(v))
    return { value: null, error: '{ "キー": 値 } の形（オブジェクト）で書いてください' };
  const bad = Object.keys(v).filter((k) => RESERVED_EXTRA_KEYS.includes(k));
  if (bad.length)
    return {
      value: null,
      error: `使えないキー: ${bad.join(", ")}（モデル・温度・思考などは専用の欄で指定してください）`,
    };
  // キーはカードに残せない（本体の ai_access::check_no_key と同じ考え。入れ子や値は保存のときに本体が見る）。
  const secret = Object.keys(v).find((k) => /api[-_]?key|secret|password|authorization|bearer|access[-_]?token|^(key|token)$/i.test(k));
  if (secret) return { value: null, error: `「${secret}」はカードに保存できません。キーは上の「API キー」の欄に入れてください` };
  return { value: v as Record<string, unknown>, error: null };
}

/// v1.9.2 システムプロンプトに API パラメータを書いてしまう誤解の検出（本文として送られるだけで効かない）。
const PARAM_LIKE =
  /\b(reasoning_[a-z_]+|max_tokens|max_completion_tokens|top_p|top_k|temperature|enable_thinking|chat_template_kwargs|num_ctx|num_predict)\b"?\s*[:=]/;

function parseServer(v: unknown): Server {
  return aiServer(v).name;
}

export function AiSettingsDialog({ initialLabel, initialSpec, onSave, onCancel, variant = "ai" }: Props) {
  // "agent" ＝エージェントカード（builtin:"agent"・声で壁打ち）。保存の形はコンストラクタと同じ枝を通るが、
  // 組む・並べる設定は持たない（組むのはコンストラクタ）。固有の欄は聞き取りと調べ方（agent.rs が読む）。
  const isAgent = variant === "agent";
  const isConstruct = variant === "construct" || isAgent;
  // v1.12: "voice" ＝音声カードの応答用 AI（設定キーは ai_ 接頭辞・voice.rs ai_conf が読む）。
  const isVoice = variant === "voice";
  const K = (n: string) => (isVoice ? `ai_${n}` : n);
  const base = useMemo<Record<string, unknown>>(() => {
    try {
      return JSON.parse(initialSpec || "{}");
    } catch {
      return {};
    }
  }, [initialSpec]);
  const s = (k: string, d = "") => (typeof base[k] === "string" ? (base[k] as string) : d);

  const [title, setTitle] = useState(initialLabel);
  const [provider, setProvider] = useState<Server>(parseServer(base[K("provider")]));
  const [endpoint, setEndpoint] = useState(s(K("endpoint")));

  // サーバーを替えたら、宛先も新しいサーバーの既定に切り替えて欄に見せる（2026-10-24 ユーザー:
  // Strata の 8080 を入れたまま Ollama に替えると宛先が残った）。この画面で一度使ったサーバーへ戻したときは、
  // そのサーバーで使っていた宛先（遠隔・別ポート）を戻す＝手で入れた宛先を失わない。
  // モデルも一緒に戻す（前のサーバーのモデル名を、別のサーバーへ持ち越さない）。
  const endpointMemo = useRef<Partial<Record<Server, { endpoint: string; model: string }>>>({});
  const changeServer = (next: Server) => {
    if (next === provider) return;
    endpointMemo.current[provider] = { endpoint, model };
    const was = endpointMemo.current[next];
    moveTo(next, was?.endpoint || aiServer(next).endpoint, was ? was.model : (aiServer(next).default_model ?? ""));
  };
  // 一覧から選んだ接続先へ。モデルは、そこで最後に使えたもの。
  const pickConn = (c: Conn) => {
    if (c.provider !== provider) endpointMemo.current[provider] = { endpoint, model };
    moveTo(c.provider, c.endpoint, c.last_model || (presetAt(c.endpoint)?.default_model ?? aiServer(c.provider).default_model ?? ""));
  };
  const moveTo = (p: Server, ep: string, m: string) => {
    setProvider(p);
    setEndpoint(ep);
    setModel(m);
    setCatalog([]);
    setThinkAdjusted(null);
    setMoved((n) => n + 1);
  };
  const [moved, setMoved] = useState(0);
  const [connTick, setConnTick] = useState(0);
  const [accessTick, setAccessTick] = useState(0);
  const [model, setModel] = useState(s(K("model"), DEFAULT_MODEL));
  const [system, setSystem] = useState(s("system"));
  const [temperature, setTemperature] = useState(
    typeof base[K("temperature")] === "number" ? String(base[K("temperature")]) : ""
  );
  // v1.4.12 制限時間（秒）。v1.7.4: 生成系共通契約に統一 — 空欄=0=無制限（変換も対話も）。
  const [timeoutSecs, setTimeoutSecs] = useState(
    typeof base.timeout_secs === "number" ? String(base.timeout_secs) : ""
  );
  const [mode, setMode] = useState<"chat" | "transform">(
    base.mode === "chat" ? "chat" : "transform"
  );
  const [logName, setLogName] = useState(s("log_name")); // v1.4.5 ログ保存名（chat）
  // v1.12 ④ コンストラクタ固有（construct.rs が読む）。
  const [cardModel, setCardModel] = useState(s("card_model"));
  const [apply, setApply] = useState<"place" | "draft">(base.apply === "draft" ? "draft" : "place");
  const [maxRetries, setMaxRetries] = useState(
    typeof base.max_retries === "number" ? String(base.max_retries) : "3"
  );
  const [prefix, setPrefix] = useState(s("prefix", isConstruct ? "構築レポート" : ""));
  // エージェント固有（agent.rs が読む）: 調べる回数・ウェブ検索・聞き取り。
  const [maxLookups, setMaxLookups] = useState(typeof base.max_lookups === "number" ? String(base.max_lookups) : "3");
  const [web, setWeb] = useState(base.web === true);
  const [sttModel, setSttModel] = useState(s("stt_model", "small"));
  const [silence, setSilence] = useState(typeof base.silence === "number" ? String(base.silence) : "");
  const [bargeIn, setBargeIn] = useState(base.barge_in !== false);
  const [micDevice, setMicDevice] = useState(s("mic_device"));
  // v1.8.6 GPU の使い方（Ollama のみ）。既定 "auto" = キーを書かない＝サーバ任せ
  // （＝VRAM に載る層は GPU。旧来の「VRAM が少ないから CPU」という既定は廃止）。
  const [gpu, setGpu] = useState<"auto" | "max" | "cpu">(
    base.gpu === "max" || base.gpu === "cpu" ? base.gpu : "auto"
  );
  // v1.8.6 Thinking（思考）モード。off / on / low / medium / high。
  const [think, setThink] = useState<string>(
    typeof base[K("think")] === "string" && base[K("think")] !== "" ? (base[K("think")] as string) : "off"
  );
  // v1.8.9 モデルに合わせて思考の値を直したときの説明（黙って変えない）。
  const [thinkAdjusted, setThinkAdjusted] = useState<string | null>(null);
  // v1.9.2 汎用 OpenAI互換へ思考の指定（reasoning_effort）を送るか。既定オフ。
  const [sendReasoning, setSendReasoning] = useState(base.send_reasoning === true);
  // v1.9.2 追加パラメータ（本体トップレベルへマージする JSON）。全サーバ共通。
  const [extraText, setExtraText] = useState(
    base[K("extra_params")] && typeof base[K("extra_params")] === "object" ? JSON.stringify(base[K("extra_params")]) : ""
  );
  const extra = useMemo(() => parseExtra(extraText), [extraText]);
  // v1.8.9 実行時のコンテキスト長（Ollama の num_ctx）。空欄＝サーバ既定。
  const [numCtx, setNumCtx] = useState(typeof base.num_ctx === "number" ? String(base.num_ctx) : "");

  // v1.4.28 WS3: PCスペック検出。モデルサイズ選択の根拠として表示する。
  const [spec, setSpec] = useState<SpecInfo | null>(null);
  useEffect(() => {
    invoke<SpecInfo>("detect_spec")
      .then(setSpec)
      .catch(() => setSpec(null));
  }, []);

  // v1.4.2 モデル候補（/api/tags 等から取得）。手入力も併用可（datalist）。
  // v1.8.9 能力つきの一覧（ai_model_catalog）。Ollama は digest が変わったモデルだけ
  // /api/show を呼び直す（キャッシュはマシン単位）。
  const [catalog, setCatalog] = useState<ModelInfo[]>([]);
  const models = useMemo(() => catalog.map((m) => m.name), [catalog]);
  const [modelsState, setModelsState] = useState<"idle" | "loading" | "error">("idle");
  const [listError, setListError] = useState<string | null>(null);
  const fetchTurn = useRef(0);
  const fetchModels = useCallback(() => {
    // 接続先を替えたあとに届いた、前の接続先の一覧は捨てる。
    const t = ++fetchTurn.current;
    setModelsState("loading");
    invoke<ModelInfo[]>("ai_model_catalog", { provider, endpoint: endpoint.trim() || null })
      .then((list) => {
        if (t !== fetchTurn.current) return;
        setCatalog(list);
        setModelsState("idle");
        setConnTick((n) => n + 1);
      })
      .catch((e) => {
        if (t !== fetchTurn.current) return;
        setCatalog([]);
        // 許可・キーが理由のときは、サーバー別の案内より本体の理由のほうが役に立つ。
        setListError(/PC の外|API キー|キーの権限|（40[13]）|接続先の URL/.test(String(e)) ? String(e) : null);
        setModelsState("error");
      });
  }, [provider, endpoint]);
  const info = useMemo(() => findInfo(catalog, model), [catalog, model]);
  const levelsOnly = info?.thinking_mode.kind === "levels";
  const thinkChoices = info?.think_choices ?? ALL_THINK;

  // v1.8.9 選んだモデルで選べない思考の値は、実行時と同じ規則で読み替えて知らせる
  // （思考非対応→使わない／gpt-oss の「使う」→中／深さ非対応→使う）。
  useEffect(() => {
    if (!info || thinkChoices.includes(think)) return;
    const next =
      think === "on" && levelsOnly ? "medium" : think !== "off" && thinkChoices.includes("on") ? "on" : "off";
    setThink(next);
    setThinkAdjusted(
      info.capabilities.thinking === "no"
        ? "このモデルは思考に非対応のため「使わない」にしました"
        : `このモデルでは「${THINK_LABEL[think] ?? think}」を選べないため「${
            levelsOnly && next === "off" ? "指定しない" : THINK_LABEL[next]
          }」にしました`
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info]);

  // 候補▼で選べない理由（無ければ null）。no は選択不可、unknown は選べる（⚠付き）。
  const unusable = (m: ModelInfo): string | null => {
    if (m.capabilities.completion === "no") return "埋め込み専用・対話不可";
    if (think !== "off" && m.capabilities.thinking === "no") return "思考非対応 — 思考を「使わない」にすると選べます";
    return null;
  };
  // 初回＋プロバイダ切替で自動取得（エンドポイント変更は「↻取得」で明示）。
  useEffect(() => {
    fetchModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, moved]);

  const endpointPlaceholder = `空欄 = ${aiServer(provider).endpoint}${
    provider === "openai" ? "（/v1 まで含むURLを指定）" : ""
  }`;

  // 手入力のモデル名が接続先の一覧に無い＝サーバー切替後の取り残しが最頻（Ollama の
  // 「gemma3:latest」は LM Studio には無い）。送信前にここで気づけるようにする。
  const modelUnknown =
    modelsState === "idle" && models.length > 0 && !!model.trim() && !models.includes(model.trim());

  const save = () => {
    if (extra.error) return;
    if (isVoice) {
      // 音声カードは op カード: 他の設定（言い回し・しきい値など）はそのまま、ai_* だけ差し替える。
      const v: Record<string, unknown> = { ...base, ai_provider: provider };
      v.ai_model = model.trim() || (aiServer(provider).default_model ?? models[0] ?? "");
      if (endpoint.trim()) v.ai_endpoint = endpoint.trim();
      else delete v.ai_endpoint;
      if (think !== "off") v.ai_think = think;
      else delete v.ai_think;
      const t = parseFloat(temperature);
      if (temperature.trim() !== "" && !Number.isNaN(t)) v.ai_temperature = t;
      else delete v.ai_temperature;
      if (extra.value && Object.keys(extra.value).length) v.ai_extra_params = extra.value;
      else delete v.ai_extra_params;
      onSave(title.trim() || "音声", JSON.stringify(v));
      return;
    }
    const spec: Record<string, unknown> = isConstruct
      ? { ...base, builtin: isAgent ? "agent" : "construct", provider }
      : { ...base, builtin: "ai", provider, mode };
    if (isConstruct) delete spec.mode;
    if (isConstruct && !isAgent) {
      if (cardModel.trim()) spec.card_model = cardModel.trim();
      else delete spec.card_model;
      const r = parseInt(maxRetries, 10);
      spec.max_retries = Number.isFinite(r) ? Math.min(6, Math.max(1, r)) : 3;
    }
    if (isConstruct && !isAgent) {
      if (apply === "draft") spec.apply = "draft";
      else delete spec.apply;
      if (prefix.trim()) spec.prefix = prefix.trim();
      else delete spec.prefix;
    }
    if (isAgent) {
      // 作り直す前の設定（組む・一手ずつ進める・ffmpeg のマイク名）は捨てる。
      delete spec.max_steps;
      delete spec.card_model;
      delete spec.max_retries;
      delete spec.mic;
      const n = parseInt(maxLookups, 10);
      spec.max_lookups = Number.isFinite(n) ? Math.min(8, Math.max(1, n)) : 3;
      if (web) spec.web = true;
      else delete spec.web;
      if (sttModel.trim() && sttModel.trim() !== "small") spec.stt_model = sttModel.trim();
      else delete spec.stt_model;
      const sl = parseFloat(silence);
      if (silence.trim() !== "" && Number.isFinite(sl) && sl > 0) spec.silence = Math.min(3, Math.max(0.3, sl));
      else delete spec.silence;
      if (!bargeIn) spec.barge_in = false;
      else delete spec.barge_in;
      if (micDevice.trim()) spec.mic_device = micDevice.trim();
      else delete spec.mic_device;
    }
    // 空欄時の既定: Ollama は導入案内が gemma3 を入れるのでそれに合わせる。
    // 他サーバーは既定名が存在しないので、取得済み一覧の先頭を使う。
    spec.model = model.trim() || (aiServer(provider).default_model ?? models[0] ?? "");
    if (endpoint.trim()) spec.endpoint = endpoint.trim();
    else delete spec.endpoint;
    if (system.trim()) spec.system = system;
    else delete spec.system;
    const t = parseFloat(temperature);
    if (temperature.trim() !== "" && !Number.isNaN(t)) spec.temperature = t;
    else delete spec.temperature;
    const to = parseInt(timeoutSecs, 10);
    if (timeoutSecs.trim() !== "" && !Number.isNaN(to) && to >= 0) spec.timeout_secs = to;
    else delete spec.timeout_secs;
    if (!isConstruct && mode === "chat" && logName.trim()) spec.log_name = logName.trim();
    else delete spec.log_name;
    // v1.8.6 既定値はキーごと落とす（spec を小さく保つ＝JSON編集でも読める）。
    if (gpu !== "auto" && provider === "ollama") spec.gpu = gpu;
    else delete spec.gpu;
    if (think !== "off") spec.think = think;
    else delete spec.think;
    // v1.9.2 送る設定は汎用 OpenAI互換のときだけ意味を持つ（他サーバでは落とす）。
    if (provider === "openai" && sendReasoning) spec.send_reasoning = true;
    else delete spec.send_reasoning;
    if (extra.value && Object.keys(extra.value).length) spec.extra_params = extra.value;
    else delete spec.extra_params;
    // v1.8.9 num_ctx は Ollama のみ（LM Studio はロード時に決まる）。
    const nc = parseInt(numCtx, 10);
    if (provider === "ollama" && numCtx.trim() !== "" && !Number.isNaN(nc) && nc > 0) spec.num_ctx = nc;
    else delete spec.num_ctx;
    // 接続時型チェック・出力の既定（未設定なら補う）。
    if (!spec.accept_mime) spec.accept_mime = !isConstruct && mode === "chat" ? "*/*" : "text/*";
    if (!spec.output_ext) spec.output_ext = "md";
    onSave(
      title.trim() || (isAgent ? "エージェント" : isConstruct ? "コンストラクタ" : `AI: ${spec.model}`),
      JSON.stringify(spec)
    );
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
          // 2026-07-06: テーマ追従（--panel-* 体系）。「設定中のアテンション＝暗色固定」の
          // 2026-06-26 決定は改訂 — シェル/外部プログラム設定と並んだときの不整合を解消。
          background: "var(--panel-bg, #1c2130)",
          border: "1px solid var(--panel-border, #38445e)",
          borderRadius: 10,
          padding: 20,
          width: 520,
          maxHeight: "85vh",
          overflowY: "auto",
          boxShadow: "0 8px 32px #000000aa",
          fontFamily: "sans-serif",
          color: "var(--panel-text, #d6dded)",
          fontSize: 13,
        }}
      >
        <div style={{ fontSize: 15, marginBottom: 14, textAlign: "center" }}>
          <IconText icon={isAgent ? "agent" : isConstruct ? "construct" : isVoice ? "mic" : "agent"} gap={6}>
            {isAgent
              ? "エージェントの設定"
              : isConstruct
                ? "コンストラクタの設定"
                : isVoice
                  ? "音声カードの応答 AI"
                  : "AIカードの設定"}
          </IconText>
        </div>
        {isAgent && (
          <div style={{ fontSize: 12, color: "var(--panel-muted, #8a93a8)", marginBottom: 12, lineHeight: 1.5 }}>
            声や文字で話しかけると、この AI がすぐ短く返す壁打ちの相手です。必要なときだけ手元の資料（索引・
            ファイルカード）やウェブを調べます。カードを並べたり実行したりはしません — 会話の「まとめ」をカードにして
            コンストラクタにつなぐと組めます。返事の速さが大事なので、軽いモデルで思考は「使わない」が向きます。
          </div>
        )}
        {isVoice && (
          <div style={{ fontSize: 12, color: "var(--panel-muted, #8a93a8)", marginBottom: 12, lineHeight: 1.5 }}>
            話しかけた内容を聞いて、返事をし、どのカードへ流すかを決める AI です。速さが大事なので軽いモデル向き
            （gemma3 は約 0.3 秒）。Strata など OpenAI 互換も選べますが、裏で考えている最中は順番待ちになります。
            返事は形を決めた JSON で受け取ります（Ollama は format、OpenAI 互換は response_format）。
          </div>
        )}
        {isConstruct && !isAgent && (
          <div style={{ fontSize: 12, color: "var(--panel-muted, #8a93a8)", marginBottom: 12, lineHeight: 1.5 }}>
            つないだ依頼（付箋・音声カードからの発話）を読み、AI がカードの設計図を書きます。配線の決まり
            （scripts/texos_flow.py の検査）で確かめ、違反は理由ごと AI に返して直させてから、いまのプロジェクトの
            いちばん下に枠で囲んで並べます。並べたカードは実行しません（▶ は人が押す）。
          </div>
        )}

        {row(
          "タイトル",
          <input style={inp()} value={title} onChange={(e) => setTitle(e.target.value)} />
        )}

        {!isConstruct && !isVoice && row(
          "モード",
          <div style={{ display: "flex", gap: 18 }}>
            {(
              [
                ["chat", "対話（チャットパネル）"],
                ["transform", "変換（一発・パイプライン）"],
              ] as ["chat" | "transform", string][]
            ).map(([m, label]) => (
              <label key={m} style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                <input type="radio" checked={mode === m} onChange={() => setMode(m)} />
                {label}
              </label>
            ))}
          </div>
        )}

        {row(
          "接続先",
          <AiConnections
            provider={provider}
            endpoint={endpoint}
            tick={connTick}
            voice={isVoice}
            onPick={pickConn}
            onEdited={() => setAccessTick((n) => n + 1)}
          />
        )}

        {row(
          "サーバー",
          <div>
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
              {AI_SERVERS.map((sv) => (
                <label
                  key={sv.name}
                  title={serverTip(sv.name)}
                  style={{ display: "flex", alignItems: "center", gap: 5, cursor: "help" }}
                >
                  <input
                    type="radio"
                    checked={provider === sv.name}
                    onChange={() => changeServer(sv.name)}
                    style={{ cursor: "pointer" }}
                  />
                  {sv.label}
                </label>
              ))}
            </div>
            <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)", marginTop: 3 }}>
              各項目にマウスを重ねると説明が出ます（同じPCで Ollama と LM Studio を併用可）
            </div>
          </div>
        )}

        {row(
          "エンドポイント",
          <input
            style={inp()}
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder={endpointPlaceholder}
            title={serverTip(provider)}
          />
        )}

        {row(
          "API キー",
          <AiAccessField
            key={accessTick}
            provider={provider}
            endpoint={endpoint}
            voice={isVoice}
            onChanged={() => {
              setConnTick((n) => n + 1);
              fetchModels();
            }}
          />
        )}

        {setupHint(provider, endpoint)}

        {row(
          "モデル",
          <div>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                style={{ ...inp(), flex: 1 }}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={aiServer(provider).default_model ?? (models[0] ? `空欄 = ${models[0]}` : "「候補▼」から選んでください")}
                title={
                  provider === "ollama"
                    ? "Ollama のモデルタグ（例: gemma3:latest / qwen2.5:3b）"
                    : "サーバーが公開しているモデルID（LM Studio なら My Models の識別子）。\n" +
                      "「↻ 取得」で接続先から実際の一覧を引けます。"
                }
              />
              {models.length > 0 && (
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      setModel(e.target.value);
                      setThinkAdjusted(null);
                    }
                  }}
                  style={{ ...inp(), width: 130, flex: "none" }}
                  title={
                    "取得したモデルから選ぶ。印は機能の有無（品質を示すものではありません）:\n" +
                    "［思考］思考できる　［画像］画像入力　［ツール］ツール呼び出し　（能力不明）サーバが返さない\n" +
                    "選べない行は、いまの設定では使えない機能のモデルです（理由を併記）。"
                  }
                >
                  <option value="">候補 ▼</option>
                  {catalog.map((m) => {
                    const why = unusable(m);
                    return (
                      <option key={m.name} value={m.name} disabled={!!why}>
                        {m.name}
                        {capBadge(m)}
                        {why ? `（${why}）` : ""}
                      </option>
                    );
                  })}
                </select>
              )}
              <button onClick={fetchModels} style={smallBtn()} title="接続先からモデル一覧を取得">
                ↻ 取得
              </button>
            </div>
            <div
              style={{
                fontSize: 11,
                marginTop: 3,
                color: modelsState === "error" || modelUnknown ? "#e0a35c" : "var(--panel-muted, #8a93a8)",
              }}
            >
              {modelsState === "loading"
                ? "取得中…"
                : modelsState === "error"
                ? // v1.7.3 サーバー別に「次に何をするか」まで言う（自己文書化の3本柱＝エラーメッセージ）
                  listError ?? aiServer(provider).list_error
                : modelUnknown
                ? `「${model.trim()}」はこのサーバーの一覧にありません — 「候補▼」から選び直してください`
                : models.length
                ? `${models.length}件取得 — 「候補▼」から選択・手入力も可`
                : "「↻取得」で候補を表示（手入力も可）"}
            </div>
          </div>
        )}

        {info && row("能力", capabilityView(info, mode))}

        {spec &&
          row(
            "この PC",
            <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)", lineHeight: 1.5 }}>
              {spec.gpu
                ? `GPU: ${spec.gpu.name}（VRAM ${(spec.gpu.vram_mb / 1024).toFixed(1)}GB）`
                : "対応 GPU 未検出（CPU 動作）"}
              {spec.ram_mb > 0 && ` ／ RAM: ${(spec.ram_mb / 1024).toFixed(1)}GB`}
              {provider === "ollama" && spec.ollama_hint && (
                <div style={{ color: "#8fb0ca", marginTop: 2 }}><Icon name="hint" style={{ marginRight: 4 }} />{spec.ollama_hint}</div>
              )}
            </div>
          )}

        {provider === "ollama" && !isVoice &&
          row(
            "GPU",
            <div>
              <select
                style={{ ...inp(), width: 220 }}
                value={gpu}
                onChange={(e) => setGpu(e.target.value as "auto" | "max" | "cpu")}
                title={
                  "自動: Ollama が VRAM に載る分だけ GPU に置き、溢れた層を CPU へ逃がします（推奨）。\n" +
                  "最大限: 全ての層を GPU に強制します（num_gpu=999）。載り切らないとロードに失敗します。\n" +
                  "CPU のみ: GPU を使いません（他の処理に VRAM を空けたいとき）。"
                }
              >
                <option value="auto">自動（載る分だけ GPU・推奨）</option>
                <option value="max">最大限 GPU（全層を強制）</option>
                <option value="cpu">CPU のみ</option>
              </select>
              <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)", marginTop: 3 }}>
                {gpu === "auto"
                  ? "VRAM 容量による CPU 転落はしません — 載る分は必ず GPU を使います"
                  : gpu === "max"
                  ? "VRAM に載り切らないモデルではロードに失敗します（そのときは自動へ戻してください）"
                  : "GPU を使わないため応答は遅くなります"}
              </div>
            </div>
          )}

        {row(
          "思考",
          <div>
            <select
              style={{ ...inp(), width: 220 }}
              value={think}
              disabled={thinkChoices.length <= 1 && think === "off"}
              onChange={(e) => {
                setThink(e.target.value);
                setThinkAdjusted(null);
              }}
              title={
                "思考（Thinking）対応モデルに、答える前の思考を出させます。\n" +
                "思考は本文と分けて折りたたみ表示するだけで、会話履歴にも MDログにも残りません。\n" +
                "Ollama は think パラメータで分離。LM Studio / OpenAI互換は、サーバが返す\n" +
                "reasoning と、本文に混ざる <think>…</think> の両方を拾って分離します。"
              }
            >
              {thinkChoices.map((c) => (
                <option key={c} value={c}>
                  {c === "off" && levelsOnly ? "指定しない（サーバ既定の深さ）" : THINK_LABEL[c] ?? c}
                </option>
              ))}
            </select>
            {provider === "openai" && !isVoice && (
              <label
                style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: 4 }}
                title={
                  "オンにすると、思考欄の値を OpenAI の reasoning_effort として送ります。\n" +
                  "使わない→none／浅く→low／中→medium／深く→high（使う→送らずサーバ既定）。\n" +
                  "未知のパラメータや値を 400 で拒否するサーバがあるため、既定はオフです。"
                }
              >
                <input type="checkbox" checked={sendReasoning} onChange={(e) => setSendReasoning(e.target.checked)} />
                思考の指定を送る（reasoning_effort）
              </label>
            )}
            {thinkAdjusted && <div style={{ fontSize: 11, color: "#e0a35c", marginTop: 3 }}>{thinkAdjusted}</div>}
            <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)", marginTop: 3 }}>
              {thinkHint(provider, think, info, sendReasoning)}
            </div>
          </div>
        )}

        {provider === "ollama" && !isVoice &&
          row(
            "コンテキスト長",
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  style={{ ...inp(), width: 100 }}
                  value={numCtx}
                  onChange={(e) => setNumCtx(e.target.value)}
                  placeholder="サーバ既定"
                  inputMode="numeric"
                  title={
                    "実行時に確保するコンテキスト長（Ollama の num_ctx・トークン数）。\n" +
                    "空欄なら Ollama の既定（モデルの学習上限よりずっと小さい）。\n" +
                    "長い資料をつなぐときに増やします。大きいほど VRAM を使います。"
                  }
                />
                <span style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
                  トークン（空欄=サーバ既定）
                </span>
              </div>
              {info?.trained_context_length != null && (
                <div
                  style={{
                    fontSize: 11,
                    marginTop: 3,
                    color:
                      parseInt(numCtx, 10) > info.trained_context_length ? "#e0a35c" : "var(--panel-muted, #8a93a8)",
                  }}
                >
                  このモデルの学習上限: {info.trained_context_length.toLocaleString()} トークン
                  {parseInt(numCtx, 10) > info.trained_context_length && " — 学習上限を超えています"}
                </div>
              )}
            </div>
          )}

        {!isVoice && row(
          isAgent ? "追加の\n指示" : isConstruct ? "追加の\n作法" : "システム\nプロンプト",
          <div>
            <textarea
              style={{ ...inp(), resize: "vertical", minHeight: 64, fontFamily: "inherit" }}
              value={system}
              rows={4}
              onChange={(e) => setSystem(e.target.value)}
              placeholder={
                isAgent
                  ? "（空欄可）口調・得意分野・いつも使ってほしい索引など。話し方と調べ方は組み込み済み"
                  : isConstruct
                  ? "（空欄可）設計の作法を足す。構築の要点は組み込み済み。役割の付箋をつないでも同じ"
                  : "（空欄可）AIの役割・口調・出力形式の指示"
              }
            />
            {PARAM_LIKE.test(system) && (
              <div style={{ fontSize: 11, color: "#e0a35c", marginTop: 3 }}>
                ここに書いた内容は本文として AI に送られるだけで、API のパラメータとしては効きません —
                パラメータは下の「追加パラメータ」欄へ
              </div>
            )}
          </div>
        )}

        {row(
          "温度",
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              style={{ ...inp(), width: 100 }}
              value={temperature}
              onChange={(e) => setTemperature(e.target.value)}
              placeholder="モデル既定"
              inputMode="decimal"
            />
            <span style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
              0=厳密 / 0.7=標準 / 高=多様（空欄=モデル既定）
            </span>
          </div>
        )}

        {!isVoice && row(
          "制限時間",
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              style={{ ...inp(), width: 100 }}
              value={timeoutSecs}
              onChange={(e) => setTimeoutSecs(e.target.value)}
              placeholder="空欄=無制限"
              inputMode="numeric"
            />
            <span style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
              秒で打ち切り（空欄・0=無制限＝中断ボタンで停止）。暴走が怖いときだけ秒数を入れる
            </span>
          </div>
        )}

        {row(
          "追加\nパラメータ",
          <div>
            <textarea
              style={{ ...inp(), resize: "vertical", minHeight: 32, fontFamily: "monospace", fontSize: 12 }}
              value={extraText}
              rows={2}
              onChange={(e) => setExtraText(e.target.value)}
              placeholder='（空欄可）例: {"reasoning_budget_tokens": 8000}'
              title={
                "リクエスト本体のトップレベルへそのまま加える JSON（サーバ独自の拡張を使うとき）。\n" +
                "例: Strata の思考上限 {\"reasoning_budget_tokens\": 8000}（0=上限なし）。\n" +
                "model・messages・stream・temperature・think・reasoning_effort・options は\n" +
                "専用の欄が管理するので書けません。サーバが知らないキーは 400 になることがあります。"
              }
            />
            <div
              style={{ fontSize: 11, marginTop: 3, color: extra.error ? "#e0a35c" : "var(--panel-muted, #8a93a8)" }}
            >
              {extra.error ?? "サーバ独自のパラメータをそのまま送ります（全サーバ共通・実行ログに残ります）"}
            </div>
          </div>
        )}

        {isAgent && (
          <>
            {row(
              "調べる\n回数の上限",
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  style={{ ...inp(), width: 100 }}
                  value={maxLookups}
                  onChange={(e) => setMaxLookups(e.target.value)}
                  inputMode="numeric"
                />
                <span style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
                  1回の返事までに資料やウェブを調べられる回数（1〜8）。ふつうの会話では調べません
                </span>
              </div>
            )}
            {row(
              "ウェブ検索",
              <label style={{ display: "flex", alignItems: "flex-start", gap: 6, cursor: "pointer" }}>
                <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} style={{ marginTop: 3 }} />
                <span style={{ fontSize: 12 }}>
                  必要なときにウェブも調べる
                  <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
                    この PC で動かす検索エンジン（SearXNG）を使います。外へ出るのは検索語だけで、使った検索語は会話の記録に
                    残ります。パネルの「ウェブ」ボタンでも切り替えられます
                  </div>
                </span>
              </label>
            )}
            {row(
              "聞き取りの\nモデル",
              <div>
                <select style={inp()} value={sttModel} onChange={(e) => setSttModel(e.target.value)}>
                  <option value="base">base（軽い・聞き違いは多め）</option>
                  <option value="small">small（既定・聞き違いが減る・約 0.5GB）</option>
                  <option value="medium">medium（さらに正確・約 1.5GB）</option>
                  <option value="large-v3-turbo">large-v3-turbo（GPU 向け・約 1.6GB）</option>
                  {!["base", "small", "medium", "large-v3-turbo"].includes(sttModel) && (
                    <option value={sttModel}>{sttModel}</option>
                  )}
                </select>
                <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)", marginTop: 3 }}>
                  声はこの PC の中だけで文字にします（GPU があれば GPU）。まだ手元に無いモデルは、最初の「おしゃべり」の
                  ときにダウンロードします
                </div>
              </div>
            )}
            {row(
              "区切りの\n無音",
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  style={{ ...inp(), width: 100 }}
                  value={silence}
                  onChange={(e) => setSilence(e.target.value)}
                  placeholder="1.0"
                  inputMode="decimal"
                />
                <span style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
                  秒。話し終えてこれだけ黙ると頼みます（0.3〜3）。短いほど速く返り、考えながら話すと途中で切れやすい
                </span>
              </div>
            )}
            {row(
              "割り込み",
              <label style={{ display: "flex", alignItems: "flex-start", gap: 6, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={bargeIn}
                  onChange={(e) => setBargeIn(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span style={{ fontSize: 12 }}>
                  読み上げ中に話しかけたら、読み上げを止めて聞く
                  <div style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
                    スピーカーの音をマイクが拾って勝手に止まるときは外します（読み上げ中は聞かなくなります）
                  </div>
                </span>
              </label>
            )}
            {row(
              "マイク",
              <input
                style={inp()}
                value={micDevice}
                onChange={(e) => setMicDevice(e.target.value)}
                placeholder="空欄＝Windows の既定のマイク（名前の一部か番号で指定）"
              />
            )}
          </>
        )}

        {isConstruct && !isAgent && (
          <>
            {row(
              "並べる AI\nカードの\nモデル",
              <div>
                <input
                  style={inp()}
                  value={cardModel}
                  onChange={(e) => setCardModel(e.target.value)}
                  list="construct-card-models"
                  placeholder="空欄=上と同じモデル（接続先・アドレスも同じ）"
                />
                <datalist id="construct-card-models">
                  {models.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
            )}
            {!isAgent && row(
              "実行したら",
              <select style={inp()} value={apply} onChange={(e) => setApply(e.target.value as "place" | "draft")}>
                <option value="place">カードを並べる（UNDO で一度に戻せる）</option>
                <option value="draft">案だけ出す（構築レポートに設計図と検査結果）</option>
              </select>
            )}
            {row(
              "差し戻す\n回数の上限",
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  style={{ ...inp(), width: 100 }}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(e.target.value)}
                  inputMode="numeric"
                />
                <span style={{ fontSize: 11, color: "var(--panel-muted, #8a93a8)" }}>
                  検査で違反が見つかったら AI に直させる回数（1〜6）
                </span>
              </div>
            )}
            {!isAgent &&
              row("レポートの\n名前", <input style={inp()} value={prefix} onChange={(e) => setPrefix(e.target.value)} />)}
          </>
        )}

        {!isConstruct && !isVoice && mode === "chat" &&
          row(
            "ログ保存名",
            <input
              style={inp()}
              value={logName}
              onChange={(e) => setLogName(e.target.value)}
              placeholder="空欄=「<タイトル>のログ.md」（カード毎に変えると衝突しない）"
            />
          )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button onClick={onCancel} style={btn("#2a3346", "#aeb8cc")}>
            キャンセル
          </button>
          <button
            onClick={save}
            disabled={!!extra.error}
            title={extra.error ? "追加パラメータを直すと保存できます" : undefined}
            style={{ ...btn("#3a6fb0", "#ffffff"), opacity: extra.error ? 0.5 : 1 }}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

/// v1.8.9 選んだモデルの能力（機能の有無）と学習上限。品質を示唆する表現は使わない。
function capabilityView(m: ModelInfo, mode: "chat" | "transform") {
  const mark = (t: Tri) => (t === "yes" ? "○" : t === "no" ? "×" : "？");
  const c = m.capabilities;
  const items: [string, Tri][] = [
    ["対話", c.completion],
    ["思考", c.thinking],
    ["画像入力", c.vision],
    ["ツール", c.tools],
    ["埋め込み", c.embedding],
  ];
  const facts = [
    m.trained_context_length != null && `学習上限 ${m.trained_context_length.toLocaleString()} トークン`,
    m.parameter_size,
    m.quantization,
  ].filter(Boolean);
  return (
    <div
      style={{ fontSize: 11, lineHeight: 1.6, color: "var(--panel-muted, #8a93a8)", paddingTop: 5 }}
      title={
        "モデルが持つ機能の有無です（サーバの申告による）。精度や品質を示すものではありません。\n" +
        "○ あり　× なし　？ 不明（サーバが能力を返さない）" +
        (m.digest ? `\n中身の識別子: ${m.digest.slice(0, 24)}…` : "")
      }
    >
      <div style={{ color: "var(--panel-text, #d6dded)" }}>{items.map(([k, t]) => `${k}${mark(t)}`).join("　")}</div>
      {facts.length > 0 && <div>{facts.join(" ／ ")}</div>}
      {allUnknown(m) && (
        <div style={{ color: "#e0a35c" }}>
          <Icon name="warn" style={{ marginRight: 4 }} />このサーバは能力を返しません。選べますが、非対応の指定はエラーになることがあります（自動では送り直しません）
        </div>
      )}
      {c.completion === "no" && (
        <div style={{ color: "#e0a35c" }}>埋め込み専用モデルです — 対話・変換には使えません</div>
      )}
      {mode === "chat" && c.vision === "no" && <div>画像カードをつないでも、このモデルには見えません</div>}
    </div>
  );
}

/// v1.8.9 思考欄の下の説明（実際に何を送るか）。判定の本体はバックエンドの plan_think。
function thinkHint(provider: Server, think: string, info: ModelInfo | undefined, sendReasoning: boolean): string {
  // v1.9.2 汎用 OpenAI互換は「思考の指定を送る」のときだけ reasoning_effort を送る。
  if (provider === "openai" && sendReasoning) {
    if (think === "off") return 'reasoning_effort="none" を送ります（思考を止める。非対応のサーバは 400 になります）';
    if (think === "on") return "深さはサーバ既定に任せます（reasoning_effort は送りません）";
    return `reasoning_effort="${think}" を送ります`;
  }
  if (think === "off") {
    if (info?.thinking_mode.kind === "levels")
      return "このモデル（gpt-oss 系）は思考を止められません。深さを指定しなければサーバ既定で思考します";
    return "思考型モデルが本文に混ぜてくる <think>…</think> は、この設定に関わらず常に取り除きます";
  }
  if (provider === "openai")
    return "このままでは送りません — 送るには上の「思考の指定を送る」をオンに。返ってきた思考は分離して表示します";
  if (provider === "lmstudio") {
    if (think === "on") return "思考の使う／使わないは LM Studio 側の設定に従います（API からは送りません）";
    return `深さは reasoning_effort="${think}" として送ります`;
  }
  if (!info || info.capabilities.thinking === "unknown")
    return "このモデルの能力は不明です。思考に非対応ならエラーになります（自動では送り直しません）";
  return think === "on" ? "think=true として送ります" : `深さは think="${think}" として送ります`;
}

/// v1.7.3 OpenAI互換サーバー側で何を設定すべきかの案内。ダイアログ内に常設する
/// （ツールチップは「重ねないと読めない」ので、初回に必ず要る手順はこちらへ出す）。
function setupHint(provider: Server, endpoint: string) {
  const setup = presetAt(endpoint)?.setup ?? aiServer(provider).setup;
  if (!setup) return null;
  return (
    <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
      <div style={{ width: 92, flex: "none" }} />
      <div
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 11,
          lineHeight: 1.7,
          color: "var(--panel-muted, #8a93a8)",
          background: "var(--panel-input-bg, #0e121c)",
          border: "1px solid var(--panel-border, #38445e)",
          borderRadius: 6,
          padding: "7px 10px",
        }}
      >
        <div style={{ color: "var(--panel-text, #d6dded)", marginBottom: 2 }}>
          <Icon name="hint" style={{ marginRight: 4 }} />{setup.title}
        </div>
        {setup.lines.map((l) => (
          <div key={l}>{l}</div>
        ))}
      </div>
    </div>
  );
}

function row(label: string, field: React.ReactNode) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 10 }}>
      <div
        style={{
          width: 92,
          flex: "none",
          textAlign: "right",
          color: "var(--panel-muted, #aeb8cc)",
          fontSize: 12,
          paddingTop: 7,
          whiteSpace: "pre-line",
        }}
      >
        {label}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>{field}</div>
    </div>
  );
}

function inp(): React.CSSProperties {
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
    padding: "6px 10px",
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

function btn(bg: string, color: string): React.CSSProperties {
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
