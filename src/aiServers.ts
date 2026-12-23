// AI の接続先の台帳（src/catalog/ai_servers.json）のフロント側の読み口。Rust 側は src-tauri/src/ai_servers.rs。
import raw from "./catalog/ai_servers.json";

export type Server = "ollama" | "lmstudio" | "openai";

export interface AiServer {
  /** カードの設定 provider に入る名前。 */
  name: Server;
  label: string;
  /** 話し方（ollama: /api/chat、openai: /v1/chat/completions）。 */
  wire: "ollama" | "openai";
  /** 空欄のときの接続先。 */
  endpoint: string;
  default_model?: string;
  tip: string[];
  list_error: string;
  setup?: { title: string; lines: string[] };
}

interface Preset {
  name: string;
  provider: Server;
  endpoint: string;
  default_model?: string;
  setup?: AiServer["setup"];
}

const CAT = raw as unknown as { servers: AiServer[]; presets: Preset[]; new_cards: Record<string, string> };
export const AI_SERVERS = CAT.servers;

/** 知らない名前・未指定は先頭（Ollama）として扱う（Rust の ai_servers::server と同じ規則）。 */
export function aiServer(name: unknown): AiServer {
  return AI_SERVERS.find((s) => s.name === name) ?? AI_SERVERS[0];
}

/** この URL が台帳のプリセット（Strata・Claude など）なら、それ。 */
export function presetAt(endpoint: string): Preset | undefined {
  const e = endpoint.trim().replace(/\/+$/, "").toLowerCase();
  return CAT.presets.find((p) => p.endpoint === e);
}

/** サーバーの説明（ツールチップ）。 */
export function serverTip(name: Server): string {
  const s = aiServer(name);
  return s.tip.join("\n").replace("{endpoint}", s.endpoint);
}

/** モデル欄の既定（Ollama のモデル名）。 */
export const DEFAULT_MODEL = AI_SERVERS[0].default_model ?? "";

/** 新しいカードの接続先の初期値。種類そのもの（endpoint は空欄＝既定）か、プリセット。 */
export function newCardAi(card: "ai" | "construct" | "agent"): { provider: Server; model: string; endpoint?: string } {
  const name = CAT.new_cards[card];
  const p = CAT.presets.find((x) => x.name === name);
  if (p) return { provider: p.provider, model: p.default_model ?? "", endpoint: p.endpoint };
  const s = aiServer(name);
  return { provider: s.name, model: s.default_model ?? "" };
}
