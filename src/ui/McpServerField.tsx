import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// V2.4 段階2: スキルカードの「MCP サーバー」欄（起動方法と、道具ごとの使い方）。
// 起動してよいかはこの PC の側に記録する（mcp_client.rs）。カードには書かない。

export interface McpServer {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}
/** 道具ごとの使い方。無い道具は「毎回確認」。 */
export type McpUse = Record<string, string>;

interface Preset {
  from: string;
  name: string;
  server: McpServer;
}
interface Tool {
  name: string;
  description: string;
  read_only: boolean;
}
interface Probe {
  needs_trust: boolean;
  line: string;
  tools: Tool[];
}

interface Props {
  server: McpServer;
  use: McpUse;
  onServer: (s: McpServer) => void;
  onUse: (u: McpUse) => void;
}

const muted: React.CSSProperties = { fontSize: 11, color: "var(--panel-muted, #8a93a8)", lineHeight: 1.5 };
const box: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  background: "var(--panel-input-bg, #0e121c)",
  color: "var(--panel-text, #d6dded)",
  border: "1px solid var(--panel-border, #38445e)",
  borderRadius: 6,
  padding: "6px 8px",
  fontSize: 12,
  outline: "none",
};
const mono: React.CSSProperties = { ...box, fontFamily: "Consolas, monospace", resize: "vertical", lineHeight: 1.5 };
const btn: React.CSSProperties = {
  background: "#2a3346",
  color: "#d6dded",
  border: "1px solid var(--panel-border, #38445e)",
  borderRadius: 6,
  padding: "4px 10px",
  fontSize: 12,
  whiteSpace: "nowrap",
  flex: "none",
  cursor: "pointer",
};

const lines = (t: string) => t.split("\n").map((l) => l.trim()).filter(Boolean);
const envText = (e?: Record<string, string>) =>
  Object.entries(e ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
const parseEnv = (t: string): Record<string, string> =>
  Object.fromEntries(
    lines(t).map((l) => {
      const i = l.indexOf("=");
      return i < 0 ? [l, ""] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    })
  );

export function McpServerField({ server, use, onServer, onUse }: Props) {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [paste, setPaste] = useState<string | null>(null);
  // 入力途中の文字（空行など）を保つため、欄の文字は別に持つ。
  const [argsText, setArgsText] = useState((server.args ?? []).join("\n"));
  const [env, setEnv] = useState(envText(server.env));
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 取得中に起動方法を変えたら、古い結果は捨てる。
  const turn = useRef(0);

  useEffect(() => {
    invoke<Preset[]>("mcp_server_presets").then(setPresets).catch(() => {});
  }, []);

  const change = (s: McpServer) => {
    turn.current++;
    setTools(null);
    setAsking(null);
    setErr(null);
    setBusy(false);
    onServer(s);
  };
  const choose = (p: Preset) => {
    setArgsText((p.server.args ?? []).join("\n"));
    setEnv(envText(p.server.env));
    onUse({});
    change(p.server);
  };

  const readPaste = async () => {
    try {
      const got = await invoke<Preset[]>("mcp_server_parse", { text: paste ?? "" });
      setPresets((cur) => [...got, ...cur.filter((c) => c.from !== "貼り付け")]);
      setPaste(null);
      choose(got[0]);
      if (got.length > 1) setErr(`${got.length} 件ありました。先頭を入れたので、ほかは上の一覧から選んでください（1枚のカードに1件です）`);
    } catch (e) {
      setErr(String(e));
    }
  };

  const probe = async (allow: boolean) => {
    const t = ++turn.current;
    setBusy(true);
    setErr(null);
    setAsking(null);
    try {
      const r = await invoke<Probe>("mcp_server_probe", { server, allow });
      if (t !== turn.current) return;
      if (r.needs_trust) setAsking(r.line);
      else setTools(r.tools);
    } catch (e) {
      if (t === turn.current) setErr(String(e));
    } finally {
      if (t === turn.current) setBusy(false);
    }
  };

  const setHow = (names: string[], how: string) => {
    const u = { ...use };
    for (const n of names) {
      if (how === "confirm") delete u[n];
      else u[n] = how;
    }
    onUse(u);
  };
  const count = (h: string) => Object.values(use).filter((v) => v === h).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 6 }}>
        <select
          style={box}
          value=""
          onChange={(e) => {
            const p = presets[Number(e.target.value)];
            if (p) choose(p);
          }}
        >
          <option value="">{presets.length ? "この PC に登録済みのものから選ぶ…" : "登録済みのものは見つかりません"}</option>
          {presets.map((p, i) => (
            <option key={i} value={i}>
              {p.name || p.server.command}（{p.from}）
            </option>
          ))}
        </select>
        <button style={btn} onClick={() => setPaste(paste === null ? "" : null)}>
          JSON を貼る
        </button>
      </div>
      {paste !== null && (
        <div>
          <textarea
            style={{ ...mono, minHeight: 80 }}
            spellCheck={false}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder={'{"mcpServers": {"blender": {"command": "uvx", "args": ["blender-mcp"]}}}'}
          />
          <button style={btn} onClick={() => void readPaste()} disabled={!paste.trim()}>
            読み込む
          </button>
        </div>
      )}
      <input
        style={{ ...box, fontFamily: "Consolas, monospace" }}
        spellCheck={false}
        value={server.command}
        onChange={(e) => change({ ...server, command: e.target.value })}
        placeholder="プログラム（例: uvx）"
      />
      <textarea
        style={{ ...mono, minHeight: 44 }}
        rows={2}
        spellCheck={false}
        value={argsText}
        onChange={(e) => {
          setArgsText(e.target.value);
          change({ ...server, args: lines(e.target.value) });
        }}
        placeholder="引数（1行に1つ。例: blender-mcp）"
      />
      <textarea
        style={{ ...mono, minHeight: 32 }}
        rows={1}
        spellCheck={false}
        value={env}
        onChange={(e) => {
          setEnv(e.target.value);
          change({ ...server, env: parseEnv(e.target.value) });
        }}
        placeholder="環境変数（1行に1つ。例: PORT=9876）"
      />
      <div style={muted}>キーはカードに保存できません。Windows の環境変数に入れて、{"API_KEY=${API_KEY}"} のように書いてください。</div>

      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button style={btn} disabled={busy || !server.command.trim()} onClick={() => void probe(false)}>
          {busy ? "取得しています…" : "道具を取得"}
        </button>
        <span style={muted}>
          {busy
            ? "初めてのサーバーは、準備に数分かかることがあります"
            : tools
              ? `${tools.length} 個の道具があります`
              : `今の設定: 自動 ${count("auto")} 個・使わない ${count("off")} 個・ほかは毎回確認`}
        </span>
      </div>

      {asking !== null && (
        <div style={{ border: "1px solid #b08a3a", borderRadius: 6, padding: 8, fontSize: 12, lineHeight: 1.6 }}>
          この PC で次のプログラムを起動します。中身を知っているものだけ許可してください。
          <div style={{ fontFamily: "Consolas, monospace", fontSize: 11, wordBreak: "break-all", whiteSpace: "pre-wrap", maxHeight: 120, overflowY: "auto", margin: "4px 0 6px" }}>
            {asking}
            {env.trim() && `\n${env.trim()}`}
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button style={btn} onClick={() => void probe(true)}>許可して起動</button>
            <button style={btn} onClick={() => setAsking(null)}>やめる</button>
          </div>
        </div>
      )}
      {err && <div style={{ fontSize: 11, color: "#e89a9a", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{err}</div>}

      {tools && tools.length > 0 && (
        <div style={{ border: "1px solid var(--panel-border, #38445e)", borderRadius: 6 }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", padding: 6, borderBottom: "1px solid var(--panel-border, #38445e)", ...muted }}>
            まとめて:
            <button style={{ ...btn, fontSize: 11, padding: "2px 8px" }} onClick={() => setHow(tools.map((t) => t.name), "confirm")}>毎回確認</button>
            <button style={{ ...btn, fontSize: 11, padding: "2px 8px" }} onClick={() => setHow(tools.map((t) => t.name), "off")}>使わない</button>
            <button
              style={{ ...btn, fontSize: 11, padding: "2px 8px" }}
              title="サーバーが「読むだけ」と申告している道具を、確認なしで使えるようにします"
              disabled={!tools.some((t) => t.read_only)}
              onClick={() => setHow(tools.filter((t) => t.read_only).map((t) => t.name), "auto")}
            >
              読むだけの道具は自動
            </button>
          </div>
          <div style={{ maxHeight: 220, overflowY: "auto" }}>
            {tools.map((t) => (
              <div key={t.name} style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 6px" }} title={t.description}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontFamily: "Consolas, monospace", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {t.name}
                    {t.read_only && <span style={{ ...muted, marginLeft: 6 }}>読むだけ</span>}
                  </div>
                  <div style={{ ...muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.description}</div>
                </div>
                <select
                  style={{ ...box, width: 104, flex: "none", padding: "3px 4px" }}
                  value={use[t.name] === "auto" || use[t.name] === "off" ? use[t.name] : "confirm"}
                  onChange={(e) => setHow([t.name], e.target.value)}
                >
                  <option value="confirm">毎回確認</option>
                  <option value="auto">自動で使う</option>
                  <option value="off">使わない</option>
                </select>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
