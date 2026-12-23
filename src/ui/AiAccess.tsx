import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Icon, IconText } from "./icons";
import type { Server } from "../aiServers";

// V2.4 段階5b: AI の接続先へ送ってよいか（外のサーバーの許可）と、API キーの入力（ai_access.rs）。
// 設定画面の欄（AiAccessField）と、実行が止まったときの確認（AiAccessAsk）で共用する。
// キーは渡したらすぐ欄から消す。画面側には「入っている／いない」しか戻ってこない。

interface Access {
  endpoint: string;
  host: string;
  outside: boolean;
  plain: boolean;
  allowed: boolean;
  send_tool_results: boolean;
  auth: boolean;
  must_key: boolean;
  has_key: boolean;
}

const muted: React.CSSProperties = { fontSize: 11, color: "var(--panel-muted, #8a93a8)", lineHeight: 1.5 };
const warn: React.CSSProperties = { ...muted, color: "#e0a35c" };
const btn: React.CSSProperties = {
  padding: "5px 10px",
  background: "var(--panel-btn-bg, #2a3346)",
  color: "var(--panel-text, #aeb8cc)",
  border: "1px solid var(--panel-border, #38445e)",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: 12,
  flex: "none",
};

interface Props {
  provider: Server;
  endpoint: string;
  /** 音声カードは外の AI に対応していない（設計 §4.6）。 */
  voice?: boolean;
  /** 許可やキーが変わった（一覧の取り直しに使う）。 */
  onChanged?: () => void;
  /** 送れる状態か（読めないうちは null）。 */
  onReady?: (ready: boolean | null) => void;
}

export function AiAccessField({ provider, endpoint, voice, onChanged, onReady }: Props) {
  const [acc, setAcc] = useState<Access | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState("");
  // 接続先を替えたあとに届いた、前の接続先の答えは捨てる。
  const turn = useRef(0);

  const take = useCallback(async (p: Promise<Access>, changed: boolean) => {
    const t = ++turn.current;
    try {
      const a = await p;
      if (t !== turn.current) return;
      setAcc(a);
      setErr(null);
      if (changed) onChanged?.();
    } catch (e) {
      if (t !== turn.current) return;
      if (!changed) setAcc(null);
      setErr(String(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onChanged]);

  useEffect(() => {
    // 前の接続先に向けて打ちかけたキーを、別の接続先へ入れない。
    setKey("");
    setAcc(null);
    setErr(null);
    turn.current++;
    const h = window.setTimeout(() => void take(invoke<Access>("ai_access", { provider, endpoint }), false), 200);
    return () => window.clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, endpoint]);

  useEffect(() => {
    onReady?.(acc ? (!acc.outside || acc.allowed) && (!acc.auth || acc.has_key) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acc]);

  const allow = (yes: boolean) => void take(invoke<Access>("ai_access_allow", { provider, endpoint, allow: yes }), true);
  const sendKey = (k: string) => {
    setKey("");
    void take(invoke<Access>("ai_access_key", { provider, endpoint, key: k }), true);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {acc?.outside && !acc.allowed && (
        <div style={{ border: "1px solid #b08a3a", borderRadius: 6, padding: 8, fontSize: 12, lineHeight: 1.6 }}>
          <IconText icon="globe" gap={4}>この AI は PC の外にあります</IconText>
          <div style={{ fontFamily: "Consolas, monospace", wordBreak: "break-all", margin: "4px 0" }}>{acc.endpoint}</div>
          <div>カードの入力・つないだ文書・会話が、このサーバーへ送られます。サービスによっては料金がかかります。</div>
          {acc.plain && <div style={{ ...warn, fontSize: 12 }}>http:// なので暗号化されず、途中で読まれるおそれがあります。</div>}
          {voice && <div style={{ ...warn, fontSize: 12 }}>音声カードは、外の AI サービスには対応していません（家の中のサーバー向けです）。</div>}
          <button style={{ ...btn, marginTop: 6 }} onClick={() => allow(true)}>
            この PC で許可する
          </button>
        </div>
      )}
      {acc?.outside && acc.allowed && (
        <div style={muted}>
          <Icon name="globe" style={{ marginRight: 4 }} />
          PC の外（{acc.host}）へ送ることを許可しています。{" "}
          <button style={{ ...btn, padding: "1px 6px", fontSize: 11 }} onClick={() => allow(false)}>
            取り消す
          </button>
          {!voice && (
            <label style={{ display: "flex", gap: 6, alignItems: "flex-start", marginTop: 4, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={acc.send_tool_results}
                onChange={(e) => void take(invoke<Access>("ai_access_tools", { provider, endpoint, allow: e.target.checked }), true)}
              />
              <span>
                道具の結果も送る — スキルカードの道具や、エージェントの調べものを使えるようにします。道具が読んだカード・ファイル・ほかのアプリの中身も、このサーバーへ送られます。切のときは、道具を渡しません。
              </span>
            </label>
          )}
        </div>
      )}
      {acc?.has_key ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
          <span>
            <Icon name="key" style={{ marginRight: 4 }} />
            キーが入っています
          </span>
          <button style={btn} onClick={() => sendKey("")}>
            キーを消す
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 6 }}>
          <input
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={key}
            disabled={!acc || acc.plain}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && key.trim()) sendKey(key);
            }}
            placeholder={acc?.plain ? "http:// の接続先にはキーを送れません" : "要るサーバーだけ（空欄なら送りません）"}
            style={{
              flex: 1,
              minWidth: 0,
              padding: "6px 8px",
              background: "var(--panel-input-bg, #0e121c)",
              border: "1px solid var(--panel-border, #38445e)",
              borderRadius: 6,
              color: "var(--panel-text, #eef2f9)",
              fontSize: 13,
              outline: "none",
            }}
          />
          <button style={btn} disabled={!acc || !key.trim()} onClick={() => sendKey(key)}>
            キーを入れる
          </button>
        </div>
      )}
      {key.trim() && <div style={warn}>まだ入っていません。「キーを入れる」を押してください。</div>}
      {acc?.auth && !acc.has_key && !key.trim() && (
        <div style={warn}>
          この接続先はキーが要ります。入れるまで実行できません。{" "}
          {!acc.must_key && (
            <button style={{ ...btn, padding: "1px 6px", fontSize: 11 }} onClick={() => sendKey("")}>
              キーなしで使う
            </button>
          )}
        </div>
      )}
      {err && <div style={warn}>{err}</div>}
      <div style={muted}>キーは保存しません。同じ接続先のカードで共有し、TexoS を閉じると消えます。</div>
    </div>
  );
}

/** 実行が「許可がない」「キーがない」で止まったときに出す確認。アプリに1つ置く。 */
export function AiAccessAsk() {
  const [queue, setQueue] = useState<{ endpoint: string; why: string }[]>([]);
  const [changed, setChanged] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  // 「閉じる」を選んだ接続先は、この起動中はもう出さない（タイマーの実行などで何度も出るのを防ぐ）。
  const closed = useRef(new Set<string>());
  useEffect(() => {
    const un = listen<{ endpoint: string; why: string }>("ai-connection-ask", (e) => {
      const p = e.payload;
      if (!closed.current.has(p.endpoint)) setQueue((q) => (q.some((x) => x.endpoint === p.endpoint) ? q : [...q, p]));
    });
    return () => {
      void un.then((u) => u());
    };
  }, []);
  if (!queue.length) return null;
  const { endpoint: ep, why } = queue[0];
  return (
    <div style={{ position: "fixed", inset: 0, background: "#00000066", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 2100 }}>
      <div
        style={{
          background: "var(--panel-bg, #1c2130)",
          border: "1px solid var(--panel-border, #38445e)",
          borderRadius: 10,
          padding: 20,
          width: 460,
          boxShadow: "0 8px 32px #000000aa",
          fontFamily: "sans-serif",
          color: "var(--panel-text, #d6dded)",
          fontSize: 13,
        }}
      >
        <div style={{ fontSize: 15, marginBottom: 6 }}>AI の接続先の確認</div>
        <div style={{ fontSize: 12, marginBottom: 10, wordBreak: "break-all", lineHeight: 1.6 }}>
          {ep} を使おうとして止まりました。
          {!changed && <div style={{ ...warn, fontSize: 12 }}>{why}</div>}
        </div>
        <AiAccessField key={ep} provider="openai" endpoint={ep} onReady={setReady} onChanged={() => setChanged(true)} />
        <div style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "flex-end", marginTop: 14 }}>
          {ready && changed && <span style={{ fontSize: 12 }}>閉じて、もう一度実行してください。</span>}
          <button
            style={btn}
            onClick={() => {
              if (!(ready && changed)) closed.current.add(ep);
              setReady(null);
              setChanged(false);
              setQueue((q) => q.slice(1));
            }}
          >
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
