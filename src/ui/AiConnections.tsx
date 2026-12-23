import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AI_SERVERS, aiServer, type Server } from "../aiServers";
import { Icon } from "./icons";

// V2.4 段階5c: AI の接続先の一覧（ai_conns.rs）。選ぶ・探す・足す・直す・消す。
// 選ぶとカードの「サーバー」と「エンドポイント」に写すだけで、カードは一覧を指さない（一覧から消してもカードは変わらない）。

export interface Conn {
  provider: Server;
  endpoint: string;
  label: string;
  builtin: boolean;
  last_ok: string;
  last_model: string;
  outside: boolean;
  allowed: boolean;
  send_tool_results: boolean;
  auth: boolean;
  has_key: boolean;
}

interface Found {
  provider: string;
  endpoint: string;
  state: "up" | "stopped" | "auth" | "wrong" | "outside";
  note: string;
}

const STATE: Record<Found["state"], [string, string]> = {
  up: ["使えます", "#7fc8a0"],
  stopped: ["停止中", "var(--panel-muted, #8a93a8)"],
  auth: ["キーが要ります", "#e0a35c"],
  wrong: ["URL か種類が違います", "#e0a35c"],
  outside: ["PC の外", "var(--panel-muted, #8a93a8)"],
};

const muted: React.CSSProperties = { fontSize: 11, color: "var(--panel-muted, #8a93a8)", lineHeight: 1.5 };
const box: React.CSSProperties = {
  width: "100%",
  minWidth: 0,
  padding: "6px 8px",
  background: "var(--panel-input-bg, #0e121c)",
  border: "1px solid var(--panel-border, #38445e)",
  borderRadius: 6,
  color: "var(--panel-text, #eef2f9)",
  fontSize: 13,
  outline: "none",
  boxSizing: "border-box",
};
const btn: React.CSSProperties = {
  padding: "6px 10px",
  background: "var(--panel-btn-bg, #2a3346)",
  color: "var(--panel-text, #aeb8cc)",
  border: "1px solid var(--panel-border, #38445e)",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: 12,
  flex: "none",
};
const small: React.CSSProperties = { ...btn, padding: "2px 8px", fontSize: 11 };

const idOf = (c: { provider: string; endpoint: string }) => `${c.provider}|${c.endpoint}`;
/** 欄の値を一覧の URL と比べる形にする（空欄は既定）。 */
const plain = (provider: Server, endpoint: string) =>
  (endpoint.trim() || aiServer(provider).endpoint).replace(/(\/+(chat\/completions|models|embeddings|api\/chat|api\/tags))*\/*$/, "").toLowerCase();
const when = (iso: string) => {
  const d = new Date(iso);
  return iso && !Number.isNaN(d.getTime()) ? d.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
};

interface Draft {
  /** 直している元（足すときは null）。 */
  old: Conn | null;
  provider: Server;
  endpoint: string;
  label: string;
}

interface Props {
  provider: Server;
  endpoint: string;
  /** 数が変わったら一覧を読み直す（モデル一覧が取れた＝記録が増えたかもしれないとき）。 */
  tick: number;
  /** 音声カードは外の AI サービスに対応していないので、最初からある候補を出さない。 */
  voice?: boolean;
  onPick: (c: Conn) => void;
  /** 一覧を直した（許しやキーが消えたかもしれない）。 */
  onEdited: () => void;
}

export function AiConnections({ provider, endpoint, tick, voice, onPick, onEdited }: Props) {
  const [all, setList] = useState<Conn[]>([]);
  const list = voice ? all.filter((c) => !(c.builtin && c.outside)) : all;
  const [found, setFound] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    invoke<Conn[]>("ai_conn_list")
      .then((l) => {
        if (alive.current) setList(l);
      })
      .catch((e) => {
        if (alive.current) setErr(String(e));
      });
  }, [tick]);

  const now = list.find((c) => c.provider === provider && c.endpoint.toLowerCase() === plain(provider, endpoint));
  const stateOf = (c: Conn) => found?.find((f) => f.provider === c.provider && f.endpoint === c.endpoint);

  const search = async () => {
    setBusy(true);
    setErr(null);
    setFound(null);
    try {
      const f = await invoke<Found[]>("ai_conn_search");
      if (!alive.current) return;
      setFound(f);
      setOpen(true);
    } catch (e) {
      if (alive.current) setErr(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const edit = async (p: Promise<Conn[]>) => {
    try {
      const l = await p;
      if (!alive.current) return;
      setList(l);
      setDraft(null);
      setAsking(null);
      setErr(null);
      setFound(null);
      onEdited();
    } catch (e) {
      if (alive.current) setErr(String(e));
    }
  };
  const saveDraft = (d: Draft) =>
    void edit(
      invoke<Conn[]>("ai_conn_save", {
        oldProvider: d.old?.provider ?? null,
        oldEndpoint: d.old?.endpoint ?? null,
        provider: d.provider,
        endpoint: d.endpoint,
        label: d.label,
      })
    );

  const form = (d: Draft) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 5, padding: 8, border: "1px solid var(--panel-border, #38445e)", borderRadius: 6 }}>
      <input style={box} value={d.label} placeholder="名前（空欄ならホスト名）" onChange={(e) => setDraft({ ...d, label: e.target.value })} />
      <select style={box} value={d.provider} onChange={(e) => setDraft({ ...d, provider: e.target.value as Server })}>
        {AI_SERVERS.map((s) => (
          <option key={s.name} value={s.name}>
            {s.label}
          </option>
        ))}
      </select>
      <input
        style={box}
        spellCheck={false}
        value={d.endpoint}
        placeholder={`例: ${aiServer(d.provider).endpoint}`}
        onChange={(e) => setDraft({ ...d, endpoint: e.target.value })}
      />
      {d.old && <div style={muted}>この URL を使っているカードの設定は変わりません。URL を替えると、入れてあるキーと許可は消えます。</div>}
      <div style={{ display: "flex", gap: 6 }}>
        <button style={small} disabled={!d.endpoint.trim()} onClick={() => saveDraft(d)}>
          {d.old ? "直す" : "足す"}
        </button>
        <button style={small} onClick={() => setDraft(null)}>
          やめる
        </button>
      </div>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 6 }}>
        <select
          style={{ ...box, flex: 1 }}
          value={now ? idOf(now) : ""}
          onChange={(e) => {
            const c = list.find((x) => idOf(x) === e.target.value);
            if (c) onPick(c);
          }}
          title="一度つながった接続先が並びます。選ぶと、下の「サーバー」と「エンドポイント」に入ります。"
        >
          {!now && <option value="">一覧に無い接続先（下の欄のとおり）</option>}
          {list.map((c) => (
            <option key={idOf(c)} value={idOf(c)}>
              {c.label} — {aiServer(c.provider).label}・{c.endpoint}
            </option>
          ))}
        </select>
        <button style={btn} disabled={busy} onClick={() => void search()} title="一覧にある接続先が動いているかを確かめます（PC の外へは送りません）">
          {busy ? "確認中…" : "探す"}
        </button>
        <button style={btn} onClick={() => setOpen(!open)}>
          {open ? "たたむ" : "一覧"}
        </button>
      </div>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {list.map((c) => {
            const f = stateOf(c);
            if (draft?.old && idOf(draft.old) === idOf(c)) return <div key={idOf(c)}>{form(draft)}</div>;
            return (
              <div key={idOf(c)} style={{ display: "flex", gap: 6, alignItems: "center", padding: "4px 6px", background: "var(--panel-input-bg, #0e121c)", borderRadius: 6 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12 }}>
                    {c.outside && <Icon name="globe" style={{ marginRight: 4 }} />}
                    {c.label}
                    {f && (
                      <span style={{ marginLeft: 8, fontSize: 11, color: STATE[f.state][1] }} title={f.note}>
                        {STATE[f.state][0]}
                        {f.state === "up" ? `（${f.note}）` : ""}
                      </span>
                    )}
                  </div>
                  <div style={{ ...muted, wordBreak: "break-all" }}>
                    {aiServer(c.provider).label}・{c.endpoint}
                    {c.last_ok && `・最後に使えたのは ${when(c.last_ok)}`}
                    {c.last_model && `・${c.last_model}`}
                    {c.has_key ? "・キーあり" : c.auth ? "・キーが要ります" : ""}
                    {c.outside && (c.allowed ? (c.send_tool_results ? "・許可済み（道具の結果も）" : "・許可済み") : "・未許可")}
                  </div>
                </div>
                {asking === idOf(c) ? (
                  <>
                    <span style={{ fontSize: 11 }}>キーと許可も消えます</span>
                    <button style={small} onClick={() => void edit(invoke<Conn[]>("ai_conn_delete", { provider: c.provider, endpoint: c.endpoint }))}>
                      消す
                    </button>
                    <button style={small} onClick={() => setAsking(null)}>
                      やめる
                    </button>
                  </>
                ) : (
                  !c.builtin && (
                    <>
                      <button style={small} onClick={() => setDraft({ old: c, provider: c.provider, endpoint: c.endpoint, label: c.label })}>
                        直す
                      </button>
                      <button style={small} title="一覧から消します。カードの設定は変わりません" onClick={() => setAsking(idOf(c))}>
                        <Icon name="trash" />
                      </button>
                    </>
                  )
                )}
              </div>
            );
          })}
          {draft && !draft.old ? (
            form(draft)
          ) : (
            <button
              style={{ ...small, alignSelf: "flex-start" }}
              onClick={() => setDraft({ old: null, provider: now ? "openai" : provider, endpoint: now ? "" : endpoint.trim(), label: "" })}
            >
              接続先を足す
            </button>
          )}
        </div>
      )}
      {err && <div style={{ ...muted, color: "#e0a35c" }}>{err}</div>}
    </div>
  );
}
