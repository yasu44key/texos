// 図形の表現力 段階1 §5.2: 図形の中の文字を書く部品（TipTap）。編集中の1つだけが作られる。
import { useEffect, useRef } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { SHAPE_TEXT_EXTENSIONS } from "./textExtensions";

interface Props {
  doc: unknown;
  /** 打った内容の知らせ（800ms まとめて。日本語の変換中は待つ）。 */
  onChange: (doc: unknown, plain: string) => void;
  /** Esc: 文字の編集を終える。 */
  onExit: () => void;
  /** 編集タブ（ShapeEditRibbon）へ編集部品を渡す。外すときは null。 */
  onEditor: (editor: Editor | null) => void;
}

/** プレーンテキスト（AI・MCP 用）。箇条書きなどで重なる空行は1つにまとめる。 */
function plainOf(ed: Editor): string {
  return ed.getText({ blockSeparator: "\n" }).replace(/\n{2,}/g, "\n").trim();
}

export function ShapeTextEditor({ doc, onChange, onExit, onEditor }: Props) {
  const timer = useRef<number | null>(null);
  const cbs = useRef({ onChange, onExit, onEditor });
  cbs.current = { onChange, onExit, onEditor };

  const flush = (ed: Editor) => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    cbs.current.onChange(ed.getJSON(), plainOf(ed));
  };

  const editor = useEditor({
    extensions: SHAPE_TEXT_EXTENSIONS,
    content: doc as object,
    autofocus: "end",
    editorProps: {
      attributes: { class: "shape-text", spellcheck: "false" },
      handleKeyDown: (_view, e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cbs.current.onExit();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (timer.current) window.clearTimeout(timer.current);
      const tick = () => {
        // 日本語の変換中は保存しない（確定を待つ）。
        if (ed.view.composing) {
          timer.current = window.setTimeout(tick, 400);
          return;
        }
        timer.current = null;
        cbs.current.onChange(ed.getJSON(), plainOf(ed));
      };
      timer.current = window.setTimeout(tick, 800);
    },
  });

  useEffect(() => {
    if (!editor) return;
    cbs.current.onEditor(editor);
    return () => {
      // 外れる時（編集を出る・別の図形へ移る）は、待っている保存をすぐ出す。
      if (timer.current && !editor.isDestroyed) flush(editor);
      cbs.current.onEditor(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  return (
    <div
      data-shape-edit-root
      // 文字の中のクリック・ドラッグは図形の移動やキャンバスへ渡さない。
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      style={{ width: "100%", pointerEvents: "auto", cursor: "text" }}
    >
      <EditorContent editor={editor} />
    </div>
  );
}
