import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { cornerHandleStyle, panelMouseDown, usePanelResize, widthHandleStyle } from "./panelResize";
import type { RichKind } from "../media/richKind";
// 整形表示（markdown-it・KaTeX・highlight.js）は重いので、見せる時だけ読み込む。
const RichTextView = lazy(() => import("./RichTextView").then((m) => ({ default: m.RichTextView })));

/** 整形表示があるパネルの、はじめの大きさ（App.tsx の layoutSize も同じ値を使う）。 */
export const RICH_W = 520;
export const RICH_H = 480;

interface Props {
  /** committed file path to edit (edit mode). Omitted in read-only view mode. */
  path?: string | null;
  /** v1.3.9: 仮身 id — used to load LIVE content in read-only view mode. */
  objId?: string;
  /** v1.3.9: read-only 閲覧 mode (no commit, no save). Shows an 「編集」 button. */
  readOnly?: boolean;
  /** v1.3.9: invoked when the user presses 「編集」 in read-only mode (= commit→edit). */
  onRequestEdit?: () => void;
  /** vertical offset from the card origin (card height + gap) */
  top: number;
  /** panel width (v1.3.1, user-resizable; persisted by the parent) */
  width?: number | null;
  /** 整形表示があるもの（rich）だけ: 中身の高さ。ほかは従来どおり入力欄の下端で変える。 */
  height?: number | null;
  /** Markdown・プログラムなら「整形表示 / 編集」を切り替えられる。null = ただのテキスト。 */
  rich?: RichKind | null;
  /** 「キャンバスで編集」「編集」を選んだ回数。増えたら編集（原文）に切り替える。 */
  editNonce?: number;
  onResizeEnd?: (width: number, height?: number) => void;
  onClose: () => void;
  onSaved?: () => void;
}

/** A text panel anchored to its parent card (shares the card's origin, so it
 *  moves together when the card is dragged).
 *  v1.3.9: two modes —
 *    edit mode (path set): editable, 保存/保存して閉じる.
 *    read-only 閲覧 mode (readOnly + objId): loads LIVE content via read_view_text,
 *    no save; an 「編集」 button promotes to edit (commit→実身) via onRequestEdit. */
export function InlineTextEditor({
  path = null,
  objId,
  readOnly = false,
  onRequestEdit,
  top,
  width = null,
  height = null,
  rich = null,
  editNonce = 0,
  onResizeEnd,
  onClose,
  onSaved,
}: Props) {
  const [content, setContent] = useState("");
  const [loaded, setLoaded] = useState(false);
  // v1.4.13 仮身の閲覧で推定したエンコ名（UTF-8 以外のときだけバッジ表示）。
  const [encoding, setEncoding] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const { w: panelW, h: bodyH, panelRef, startWidthDrag, startCornerDrag } = usePanelResize({
    width: width ?? (rich ? RICH_W : 360),
    height: height ?? RICH_H,
    minW: 220,
    onEnd: onResizeEnd,
  });
  // Markdown と、読むだけのプログラムは整形表示で開く。編集できるプログラムは従来どおり原文で開く。
  const [formatted, setFormatted] = useState(
    !!rich && editNonce === 0 && (rich.kind === "markdown" || readOnly)
  );
  useEffect(() => {
    if (editNonce > 0) setFormatted(false);
  }, [editNonce]);

  useEffect(() => {
    // v1.3.9: read-only view loads LIVE content by id (no commit); edit loads the file.
    // v1.4.13: 閲覧は非UTF-8を推定デコードして {text, encoding} を返す（非破壊）。
    if (readOnly && objId) {
      invoke<{ text: string; encoding: string }>("read_view_text", { id: objId })
        .then((r) => {
          setContent(r.text);
          setEncoding(r.encoding);
          setLoaded(true);
        })
        .catch((e) => {
          setContent(`(読み込みに失敗: ${e})`);
          setLoaded(true);
        });
    } else {
      invoke<string>("read_text_file", { path })
        .then((t) => {
          setContent(t);
          setLoaded(true);
          if (!t.trim()) setFormatted(false); // 空の新しいファイルは、すぐ書けるように原文で開く
        })
        .catch((e) => {
          setContent(`(読み込みに失敗: ${e})`);
          setLoaded(true);
        });
    }
  }, [path, objId, readOnly]);

  const save = async () => {
    if (readOnly || !path) return;
    try {
      await invoke("write_text_file", { path, text: content });
      setDirty(false);
      onSaved?.();
    } catch (e) {
      console.error("write_text_file failed", e);
    }
  };

  const fileName = (path ?? "").split(/[\\/]/).pop();

  return (
    <div
      ref={panelRef}
      // Anchored to the card origin; do not start a card drag from inside.
      onMouseDown={panelMouseDown}
      onDoubleClick={(e) => e.stopPropagation()}
      style={{
        position: "absolute",
        left: 0,
        top,
        width: panelW,
        // 中身の高さ（整形表示と入力欄で共通）。右下をつまんでいる間は usePanelResize が直接書き換える。
        ...(rich ? { ["--preview-body-h" as string]: `${bodyH}px` } : {}),
        background: "var(--panel-bg, #101820)",
        border: `1px solid ${readOnly ? "var(--panel-border, #3a4658)" : "#2f6b5e"}`,
        borderRadius: 8,
        boxShadow: "0 4px 20px #000000aa",
        fontFamily: "sans-serif",
        overflow: "hidden",
        zIndex: 5,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "6px 8px",
          background: "var(--panel-header-bg, #16242a)",
          fontSize: 11,
          color: "var(--panel-header-text, #bfe0d6)",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {readOnly
            ? `閲覧（読み取り専用）${encoding && encoding !== "UTF-8" ? ` ・ ${encoding} 推定` : ""}`
            : `${fileName}${dirty ? " *" : ""}`}
        </span>
        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
          {rich && (
            <button
              onClick={() => setFormatted((v) => !v)}
              style={btn("#3a5a8a")}
              title={formatted ? (readOnly ? "書かれているままの文字を見せます" : "書かれているままの文字を編集します") : "見出し・表・数式・コードを整えて見せます（保存前の内容も見られます）"}
            >
              {!formatted ? "整形表示" : readOnly ? "原文" : "編集"}
            </button>
          )}
          {readOnly ? (
            <button
              onClick={() => onRequestEdit?.()}
              style={btn("#2f6b5e")}
              title="この内容を実身化して編集します"
            >
              編集
            </button>
          ) : (
            <>
              <button onClick={save} style={btn("#2f6b5e")}>保存</button>
              <button
                onClick={() => {
                  if (dirty) save();
                  onClose();
                }}
                style={btn("#3a4658")}
              >
                保存して閉じる
              </button>
            </>
          )}
          <button onClick={onClose} style={btn("#5a2f3a")} title={readOnly ? "閉じる" : "保存せず閉じる"}>✕</button>
        </div>
      </div>
      {rich && formatted &&
        (loaded ? (
          <Suspense fallback={<div style={bodyLoading}>読み込み中...</div>}>
            <RichTextView text={content} kind={rich} objId={objId} />
          </Suspense>
        ) : (
          <div style={bodyLoading}>読み込み中...</div>
        ))}
      {/* 整形表示の間も消さずに隠すだけ＝入力の「元に戻す」の履歴が残る。 */}
      <textarea
        ref={taRef}
        value={loaded ? content : "読み込み中..."}
        readOnly={!loaded || readOnly}
        onChange={(e) => {
          if (readOnly) return;
          setContent(e.target.value);
          setDirty(true);
        }}
        onKeyDown={(e) => {
          if (!readOnly && (e.ctrlKey || e.metaKey) && e.key === "s") {
            e.preventDefault();
            save();
          }
          e.stopPropagation();
        }}
        spellCheck={false}
        style={{
          display: rich && formatted ? "none" : "block",
          width: "100%",
          height: rich ? "var(--preview-body-h)" : 220,
          boxSizing: "border-box",
          resize: rich ? "none" : "vertical",
          background: "var(--panel-input-bg, #0b1116)",
          border: "none",
          outline: "none",
          color: "var(--panel-text, #e6eef2)",
          fontSize: 13,
          fontFamily: "ui-monospace, Consolas, monospace",
          lineHeight: 1.5,
          padding: "10px 12px",
        }}
      />
      {/* width-resize handle on the right edge (v1.3.1) */}
      {rich ? (
        // 右端の帯はスクロールバーに重なるので、整形表示があるものは右下の角だけ（Word・PDF と同じ）。
        <div onMouseDown={startCornerDrag} title="サイズを変更" style={cornerHandleStyle} />
      ) : (
        <div onMouseDown={startWidthDrag} title="横幅を変更" style={widthHandleStyle} />
      )}
    </div>
  );
}

const bodyLoading: React.CSSProperties = {
  height: "var(--preview-body-h)",
  boxSizing: "border-box",
  padding: 20,
  fontSize: 12,
  color: "var(--panel-muted, #7a8aa6)",
};

function btn(bg: string): React.CSSProperties {
  return {
    padding: "3px 10px",
    background: bg,
    color: "#fff",
    border: "none",
    borderRadius: 5,
    cursor: "pointer",
    fontSize: 11,
    fontFamily: "sans-serif",
  };
}
