import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// V2.4 段階2・5e: スキルカードの「MCP サーバー」欄（起動方法か URL と、道具ごとの使い方）。
// 起動してよいかはこの PC の側に記録する（mcp_client.rs）。カードには書かない。

export interface McpServer {
  command?: string;
  /** URL のサーバー（command の代わり）。 */
  url?: string;
  /** API キーが要る（キーの本体は書かない）。 */
  auth?: boolean;
  args?: string[];
  env?: Record<string, string>;
}
/** 道具ごとの使い方。無い道具は「毎回確認」。 */
export type McpUse = Record<string, string>;

interface Preset {
  from: string;
  name: string;
  server: McpServer;
  note?: string | null;
}
interface UrlKey {
  outside: boolean;
  plain: boolean;
  has_key: boolean;
}
interface Tool {
  name: string;
  description: string;
  read_only: boolean;
}
interface Probe {
  needs_trust: boolean;
  line: string;
  outside: boolean;
  tools: Tool[];
}

/** 選んだ出どころのほうの項目だけにする（切り替える前の値を、カードに混ぜない）。 */
export function serverOf(s: McpServer, byUrl: boolean): McpServer {
  if (byUrl) return { url: (s.url ?? "").trim(), ...(s.auth ? { auth: true } : {}) };
  return { command: s.command ?? "", args: s.args, env: s.env };
}

interface Props {
  /** URL のサーバー（false なら、この PC で起動するプログラム）。 */
  byUrl: boolean;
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

export function McpServerField({ byUrl, server: raw, use, onServer: keep, onUse }: Props) {
  const server = serverOf(raw, byUrl);
  const onServer = (s: McpServer) => keep({ ...raw, ...s });
  const [allPresets, setPresets] = useState<Preset[]>([]);
  const [paste, setPaste] = useState<string | null>(null);
  const presets = allPresets.filter((p) => !!p.server.url === byUrl);
  const [urlKey, setUrlKey] = useState<UrlKey | null>(null);
  const [key, setKey] = useState("");
  const [outside, setOutside] = useState(false);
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

  const url = server.url ?? "";
  useEffect(() => {
    // 前の URL に向けて打ちかけたキーを、別の URL へ入れない。
    setKey("");
    setUrlKey(null);
    if (!byUrl || !url) return;
    let alive = true;
    const h = window.setTimeout(() => {
      invoke<UrlKey>("mcp_url_key", { url }).then((k) => alive && setUrlKey(k)).catch(() => {});
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(h);
    };
  }, [byUrl, url]);

  /** キーを入れる・消す（空）。カードには「キーが要る」の印だけが付く。 */
  const sendKey = async (k: string) => {
    setKey("");
    try {
      setUrlKey(await invoke<UrlKey>("mcp_url_key", { url, key: k }));
      change({ ...server, auth: k.trim() !== "" });
    } catch (e) {
      setErr(String(e));
    }
  };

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
    change(byUrl ? { url: p.server.url, auth: !!p.server.auth } : serverOf(p.server, false));
    if (p.note) setErr(p.note);
  };

  const readPaste = async () => {
    try {
      const got = await invoke<Preset[]>("mcp_server_parse", { text: paste ?? "" });
      setPresets((cur) => [...got, ...cur.filter((c) => c.from !== "貼り付け")]);
      setPaste(null);
      const fit = got.filter((p) => !!p.server.url === byUrl);
      if (!fit.length) {
        setErr(byUrl ? "起動するプログラムのサーバーでした。「道具の出どころ」で「この PC の他のアプリ」を選んでください" : "URL のサーバーでした。「道具の出どころ」で「URL の MCP サーバー」を選んでください");
        return;
      }
      choose(fit[0]);
      if (fit.length > 1) setErr(`${fit.length} 件ありました。先頭を入れたので、ほかは上の一覧から選んでください（1枚のカードに1件です）`);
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
      setOutside(r.outside);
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
              {p.name || p.server.url || p.server.command}（{p.from}）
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
            placeholder={byUrl ? '{"mcpServers": {"docs": {"url": "https://example.com/mcp"}}}' : '{"mcpServers": {"blender": {"command": "uvx", "args": ["blender-mcp"]}}}'}
          />
          <button style={btn} onClick={() => void readPaste()} disabled={!paste.trim()}>
            読み込む
          </button>
        </div>
      )}
      {byUrl && (
        <>
          <input
            style={{ ...box, fontFamily: "Consolas, monospace" }}
            spellCheck={false}
            value={raw.url ?? ""}
            onChange={(e) => change({ url: e.target.value, auth: false })}
            placeholder="URL（例: http://127.0.0.1:8000/mcp）"
          />
          {urlKey?.has_key && server.auth ? (
            <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
              <span>キーが入っています</span>
              <button style={btn} onClick={() => void sendKey("")}>
                キーを消す
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 6 }}>
              <input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                style={box}
                value={key}
                disabled={!urlKey || urlKey.plain}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && key.trim()) void sendKey(key);
                }}
                placeholder={urlKey?.plain ? "http:// の接続先にはキーを送れません" : "API キー（要るサーバーだけ）"}
              />
              <button style={btn} disabled={!urlKey || !key.trim()} onClick={() => void sendKey(key)}>
                キーを入れる
              </button>
            </div>
          )}
          {server.auth && urlKey && !urlKey.has_key && !key.trim() && (
            <div style={{ ...muted, color: "#e0a35c" }}>
              このサーバーはキーが要ります。入れるまで使えません。{" "}
              <button style={{ ...btn, padding: "1px 6px", fontSize: 11 }} onClick={() => void sendKey("")}>
                キーなしで使う
              </button>
            </div>
          )}
          <div style={muted}>キーは保存しません。同じ URL のカードで共有し、TexoS を閉じると消えます。URL 自体が合言葉になっているもの（長い英数字の入った URL）は、カードに残るので使わないでください。</div>
        </>
      )}
      {!byUrl && (<>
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
      </>)}

      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button style={btn} disabled={busy || !(byUrl ? url : (server.command ?? "").trim())} onClick={() => void probe(false)}>
          {busy ? "取得しています…" : "道具を取得"}
        </button>
        <span style={muted}>
          {busy
            ? byUrl ? "サーバーに尋ねています" : "初めてのサーバーは、準備に数分かかることがあります"
            : tools
              ? `${tools.length} 個の道具があります`
              : `今の設定: 自動 ${count("auto")} 個・使わない ${count("off")} 個・ほかは毎回確認`}
        </span>
      </div>

      {asking !== null && (
        <div style={{ border: "1px solid #b08a3a", borderRadius: 6, padding: 8, fontSize: 12, lineHeight: 1.6 }}>
          {byUrl
            ? `${outside ? "PC の外の" : ""}次のサーバーにつなぎます。AI が道具を使うと、引数に書いた内容（カードの文章など）がここへ送られ、返ってきた内容は AI に渡ります。知っているものだけ許可してください。`
            : "この PC で次のプログラムを起動します。中身を知っているものだけ許可してください。"}
          <div style={{ fontFamily: "Consolas, monospace", fontSize: 11, wordBreak: "break-all", whiteSpace: "pre-wrap", maxHeight: 120, overflowY: "auto", margin: "4px 0 6px" }}>
            {asking}
            {!byUrl && env.trim() && `\n${env.trim()}`}
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button style={btn} onClick={() => void probe(true)}>{byUrl ? "許可してつなぐ" : "許可して起動"}</button>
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
