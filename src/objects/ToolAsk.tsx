import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IconText } from "../ui/icons";

// V2.4: AI が道具を使う前の、人への確認（skill.rs ask_person）。AI 対話カードとエージェントで共用。

export interface Asking {
  seq: number;
  name: string;
  args: string;
  /** 相手のカードの名前。 */
  target?: string | null;
  /** MCP サーバーの道具なら、そのスキルカードの名前。 */
  from?: string | null;
}

/** backend の "ai-chat-tool" イベント。 */
export interface ToolEvent extends Asking {
  id: string;
  state: "confirm" | "run" | "done" | "error";
}

/** 待っている確認と、その答え方。パネルを開き直したときは backend から取り直す。 */
export function useToolAsk(id: string) {
  const [asking, setAsking] = useState<Asking | null>(null);
  useEffect(() => {
    invoke<Asking | null>("ai_tool_pending", { id })
      .then((p) => {
        if (p) setAsking(p);
      })
      .catch(() => {});
  }, [id]);
  const answer = useCallback(
    (allow: boolean) => {
      if (asking) invoke("ai_tool_answer", { seq: asking.seq, allow }).catch(() => {});
      setAsking(null);
    },
    [asking]
  );
  return { asking, setAsking, answer };
}

const btn: React.CSSProperties = {
  fontSize: 12,
  padding: "3px 12px",
  borderRadius: 4,
  border: "1px solid var(--panel-border, #38445e)",
  background: "#2a3346",
  color: "#e6ecf6",
  cursor: "pointer",
};

export function ToolAskBox({ asking, answer }: { asking: Asking; answer: (allow: boolean) => void }) {
  return (
    <div style={{ border: "1px solid #b08a3a", borderRadius: 6, padding: 8, fontSize: 12, color: "var(--panel-text, #d6e8dd)" }}>
      <div style={{ marginBottom: 4 }}>
        <IconText icon="puzzle" gap={4}>
          {asking.from
            ? `AI が「${asking.from}」の道具を使おうとしています: ${asking.name}`
            : asking.name === "run_card"
              ? `AI がカードを実行しようとしています: ${asking.target ?? "（見つからないカード）"}`
              : `AI がこの道具を使おうとしています: ${asking.name}${asking.target ? `（${asking.target}）` : ""}`}
        </IconText>
      </div>
      <div style={{ fontFamily: "Consolas, monospace", fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-all", maxHeight: 120, overflowY: "auto", marginBottom: 6 }}>
        {asking.args}
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button onClick={() => answer(true)} style={btn}>使う</button>
        <button onClick={() => answer(false)} style={btn}>使わない</button>
      </div>
    </div>
  );
}
