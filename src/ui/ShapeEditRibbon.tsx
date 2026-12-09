// 図形の表現力 段階1 §4: 中を編集している間だけ出る編集タブ（文字／段落／図形／挿入）。
// キャンバスの外に固定で出す（キャンバスと一緒に拡大縮小しない）。ボタンは押しても
// 文字の編集欄からフォーカスを奪わない（onMouseDown で preventDefault）。
import { useEffect, useReducer, useState, type CSSProperties, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import {
  Italic, Underline, Strikethrough, Heading1, Heading2, Pilcrow, List, ListOrdered, TextQuote,
  TextAlignStart, TextAlignCenter, TextAlignEnd,
  AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd,
  Type, Image, Film, Shapes, Undo2, Redo2, X, Highlighter, RemoveFormatting, ArrowUp, ArrowDown, Trash2,
  Crop, RotateCcw, RotateCw, ImageOff, FileText, LayoutGrid, Play, Repeat, ChevronLeft, ChevronRight, Eye, ExternalLink,
} from "lucide-react";
import { SHAPE_COLORS } from "../model";
import type { ShapeLayout } from "../shapes/content";
import { SHAPE_PRESETS, shapeGeometry } from "../shapes/presets";
import { parseStroke, type ShapeInfo } from "../objects/ShapeCard";
import { NOTE_FONTS, NOTE_TEXT_COLORS } from "./menuBuilder";
import { SHAPE_FONT_SIZES, SHAPE_HIGHLIGHTS, SHAPE_LINE_HEIGHTS } from "../shapes/textExtensions";

type Tab = "text" | "para" | "shape" | "insert" | "image";

interface Props {
  editor: Editor | null;
  shape: ShapeInfo;
  valign: "top" | "middle" | "bottom";
  lineHeight: number;
  layout: ShapeLayout;
  /** グリッドの列の数（null = 自動）。 */
  gridCols?: number | null;
  onGridCols?: (cols: number | null) => void;
  /** 図形の中の文字の部品の数。 */
  textCount: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onElement: (patch: { valign?: "top" | "middle" | "bottom"; lineHeight?: number }) => void;
  onLayout: (layout: ShapeLayout) => void;
  onAddText: () => void;
  onRemoveText: () => void;
  onMoveText: (dir: -1 | 1) => void;
  onForm: (patch: { kind?: string; stroke?: string | null }) => void;
  onStyle: (fill: string, opacity: number) => void;
  onClose: () => void;
  /** 段階3: 選んでいる部品が画像なら、その状態。 */
  image: { fit: "contain" | "cover" | "fill"; crop: boolean; name: string; rot: number } | null;
  /** 段階3.5: 選んでいる部品が文書なら、その状態（image も一緒に渡る。枠の操作は画像と同じ）。 */
  doc?: { page: number; pages: number; view: "pdf" | "html"; live: boolean; ext: string } | null;
  /** 段階4: 選んでいる部品が映像・音声なら、その状態（image も一緒に渡る）。 */
  media?: { kind: "video" | "audio"; live: boolean; autoplay: boolean } | null;
  onImage: (a: {
    fit?: "contain" | "cover" | "fill";
    rotate?: number;
    reset?: boolean;
    crop?: boolean;
    page?: number;
    live?: boolean;
    open?: boolean;
    autoplay?: boolean;
  }) => void;
  onAddImage: () => void;
  onAddDoc?: () => void;
  onAddMedia?: () => void;
  onRemoveElement: () => void;
}

const bar: CSSProperties = {
  position: "fixed",
  top: 56,
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 950,
  background: "var(--menu-bg, #1e222b)",
  border: "1px solid var(--menu-border, #3a4152)",
  borderRadius: 8,
  boxShadow: "0 6px 24px rgba(0,0,0,0.35)",
  color: "var(--menu-text, #d6dded)",
  fontFamily: "sans-serif",
  fontSize: 12,
  userSelect: "none",
  minWidth: 520,
};

function Btn({
  title, active, disabled, onClick, children,
}: { title: string; active?: boolean; disabled?: boolean; onClick?: () => void; children: ReactNode }) {
  return (
    <button
      title={title}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      style={{
        minWidth: 28,
        height: 28,
        padding: "0 6px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        borderRadius: 5,
        border: "1px solid transparent",
        background: active ? "var(--accent, #4a90d9)" : "transparent",
        color: active ? "#fff" : "inherit",
        opacity: disabled ? 0.35 : 1,
        cursor: disabled ? "default" : "pointer",
        fontSize: 12,
      }}
    >
      {children}
    </button>
  );
}

const selectStyle: CSSProperties = {
  height: 26,
  background: "var(--menu-bg, #1e222b)",
  color: "inherit",
  border: "1px solid var(--menu-border, #3a4152)",
  borderRadius: 5,
  fontSize: 12,
  padding: "0 4px",
};

const Sep = () => <span style={{ width: 1, height: 20, background: "var(--menu-border, #3a4152)", margin: "0 4px" }} />;

function ShapeThumb({ kind }: { kind: string }) {
  const p = SHAPE_PRESETS.find((x) => x.id === kind)!;
  const [dw, dh] = p.defaultSize;
  const k = Math.min(22 / dw, 16 / dh);
  const w = dw * k, h = dh * k;
  const g = shapeGeometry(kind, w, h, 0);
  return (
    <svg width={24} height={18} viewBox={`${-(24 - w) / 2} ${-(18 - h) / 2} 24 18`}>
      <path d={`${g.d} ${g.decor}`} fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinejoin="round" />
    </svg>
  );
}

export function ShapeEditRibbon({
  editor, shape, valign, lineHeight, layout, gridCols = null, onGridCols, textCount, canMoveUp, canMoveDown,
  onElement, onLayout, onAddText, onRemoveText, onMoveText, onForm, onStyle, onClose,
  image, doc = null, media = null, onImage, onAddImage, onAddDoc, onAddMedia, onRemoveElement,
}: Props) {
  const [tab, setTab] = useState<Tab>("text");
  // 段階3: 画像を選んだら画像のタブへ、文字へ戻ったら文字のタブへ。
  const isImage = !!image;
  useEffect(() => {
    setTab((t) => (isImage ? "image" : t === "image" ? "text" : t));
  }, [isImage]);
  // カーソルが動くたびにボタンの点き方を合わせる。
  const [, force] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", force);
    return () => {
      editor.off("transaction", force);
    };
  }, [editor]);

  const ed = editor;
  const on = (name: string, attrs?: Record<string, unknown>) => !!ed?.isActive(name, attrs);
  const run = (f: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => {
    if (ed) f(ed.chain().focus()).run();
  };
  const st = parseStroke(shape.stroke);
  const setStroke = (patch: Partial<typeof st>) => onForm({ stroke: JSON.stringify({ ...st, ...patch }) });
  const later = (n: number) => `段階${n}で使えるようになります`;
  const ts = (ed?.getAttributes("textStyle") ?? {}) as { fontFamily?: string; fontSize?: string; color?: string };
  const curSize = ts.fontSize ? parseInt(ts.fontSize, 10) : null;
  const curHl = (ed?.getAttributes("highlight") ?? {}) as { color?: string };
  const onValign = (v: "top" | "middle" | "bottom") => onElement({ valign: v });

  const tabs: [Tab, string][] = [
    ["text", "文字"],
    ["para", "段落"],
    ["shape", "図形"],
    ["insert", "挿入"],
    ...(image
      ? ([["image", doc ? "文書" : media ? (media.kind === "video" ? "映像" : "音声") : "画像"]] as [Tab, string][])
      : []),
  ];

  return (
    <div data-shape-ribbon style={bar} onMouseDown={(e) => e.stopPropagation()}>
      <div style={{ display: "flex", alignItems: "center", borderBottom: "1px solid var(--menu-border, #3a4152)", padding: "0 4px" }}>
        {tabs.map(([k, name]) => (
          <button
            key={k}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setTab(k)}
            style={{
              padding: "6px 12px",
              border: "none",
              borderBottom: `2px solid ${tab === k ? "var(--accent, #4a90d9)" : "transparent"}`,
              background: "transparent",
              color: "inherit",
              fontSize: 12,
              cursor: "pointer",
              fontWeight: tab === k ? 700 : 400,
            }}
          >
            {name}
          </button>
        ))}
        <span style={{ flex: 1, padding: "0 8px", opacity: 0.6, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {shape.label ? `図形「${shape.label}」の中を編集中` : "図形の中を編集中"}
        </span>
        <Btn title="元に戻す（Ctrl+Z）" disabled={!ed?.can().undo()} onClick={() => run((c) => c.undo())}>
          <Undo2 size={15} />
        </Btn>
        <Btn title="やり直す（Ctrl+Y）" disabled={!ed?.can().redo()} onClick={() => run((c) => c.redo())}>
          <Redo2 size={15} />
        </Btn>
        <Btn title="編集を終える（Esc）" onClick={onClose}>
          <X size={15} />
        </Btn>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 2, padding: 6, flexWrap: "wrap", minHeight: 30 }}>
        {tab === "text" && (
          <>
            <Btn title="太字（Ctrl+B）" active={on("bold")} onClick={() => run((c) => c.toggleBold())}>
              <b style={{ fontSize: 14, fontFamily: "serif" }}>B</b>
            </Btn>
            <Btn title="斜体（Ctrl+I）" active={on("italic")} onClick={() => run((c) => c.toggleItalic())}>
              <Italic size={15} />
            </Btn>
            <Btn title="下線（Ctrl+U）" active={on("underline")} onClick={() => run((c) => c.toggleUnderline())}>
              <Underline size={15} />
            </Btn>
            <Btn title="取り消し線" active={on("strike")} onClick={() => run((c) => c.toggleStrike())}>
              <Strikethrough size={15} />
            </Btn>
            <Sep />
            <select
              title="フォント"
              style={{ ...selectStyle, width: 130 }}
              value={ts.fontFamily ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                run((c) => (v ? c.setFontFamily(v) : c.unsetFontFamily()));
              }}
            >
              <option value="">標準</option>
              {NOTE_FONTS.map(([name, family]) => (
                <option key={family} value={family} style={{ fontFamily: family }}>{name}</option>
              ))}
            </select>
            <select
              title="文字の大きさ"
              style={{ ...selectStyle, width: 62, marginLeft: 4 }}
              value={curSize ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                run((c) => (v ? c.setFontSize(`${v}px`) : c.unsetFontSize()));
              }}
            >
              <option value="">標準</option>
              {SHAPE_FONT_SIZES.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
            <Sep />
            <span style={{ opacity: 0.6, margin: "0 2px" }}>色</span>
            <Btn title="文字の色: 標準" active={!ts.color} onClick={() => run((c) => c.unsetColor())}>
              <span style={{ fontWeight: 700, textDecoration: "underline", textDecorationThickness: 2 }}>A</span>
            </Btn>
            {NOTE_TEXT_COLORS.map(([name, hex]) => (
              <Btn key={hex} title={`文字の色: ${name}`} active={ts.color === hex} onClick={() => run((c) => c.setColor(hex))}>
                <span style={{ fontWeight: 700, color: hex, textDecoration: "underline", textDecorationThickness: 2 }}>A</span>
              </Btn>
            ))}
            <Sep />
            <Highlighter size={14} style={{ opacity: 0.6, margin: "0 2px" }} />
            <Btn title="蛍光ペン: なし" active={!on("highlight")} onClick={() => run((c) => c.unsetHighlight())}>
              <span style={{ width: 13, height: 13, borderRadius: 3, border: "1px dashed #ffffff70" }} />
            </Btn>
            {SHAPE_HIGHLIGHTS.map(([name, rgba]) => (
              <Btn key={rgba} title={`蛍光ペン: ${name}`} active={curHl.color === rgba} onClick={() => run((c) => c.setHighlight({ color: rgba }))}>
                <span style={{ width: 13, height: 13, borderRadius: 3, background: rgba }} />
              </Btn>
            ))}
            <Sep />
            <Btn title="書式を消す（選んだ文字の太字・色・大きさなどを外す）" onClick={() => run((c) => c.unsetAllMarks())}>
              <RemoveFormatting size={15} />
            </Btn>
          </>
        )}

        {tab === "para" && (
          <>
            <Btn title="見出し1" active={on("heading", { level: 1 })} onClick={() => run((c) => c.toggleHeading({ level: 1 }))}>
              <Heading1 size={16} />
            </Btn>
            <Btn title="見出し2" active={on("heading", { level: 2 })} onClick={() => run((c) => c.toggleHeading({ level: 2 }))}>
              <Heading2 size={16} />
            </Btn>
            <Btn title="本文" active={on("paragraph") && !on("bulletList") && !on("orderedList")} onClick={() => run((c) => c.setParagraph())}>
              <Pilcrow size={15} />
            </Btn>
            <Sep />
            <Btn title="箇条書き" active={on("bulletList")} onClick={() => run((c) => c.toggleBulletList())}>
              <List size={15} />
            </Btn>
            <Btn title="番号付き" active={on("orderedList")} onClick={() => run((c) => c.toggleOrderedList())}>
              <ListOrdered size={15} />
            </Btn>
            <Btn title="囲みブロック" active={on("blockquote")} onClick={() => run((c) => c.toggleBlockquote())}>
              <TextQuote size={15} />
            </Btn>
            <Sep />
            <Btn title="左揃え" active={on("paragraph", { textAlign: "left" }) || on("heading", { textAlign: "left" })} onClick={() => run((c) => c.setTextAlign("left"))}>
              <TextAlignStart size={15} />
            </Btn>
            <Btn title="中央揃え" active={on("paragraph", { textAlign: "center" }) || on("heading", { textAlign: "center" })} onClick={() => run((c) => c.setTextAlign("center"))}>
              <TextAlignCenter size={15} />
            </Btn>
            <Btn title="右揃え" active={on("paragraph", { textAlign: "right" }) || on("heading", { textAlign: "right" })} onClick={() => run((c) => c.setTextAlign("right"))}>
              <TextAlignEnd size={15} />
            </Btn>
            {layout !== "stack" && (
              <>
                <Sep />
                <Btn title="上に寄せる" active={valign === "top"} onClick={() => onValign("top")}>
                  <AlignVerticalJustifyStart size={15} />
                </Btn>
                <Btn title="上下の中央" active={valign === "middle"} onClick={() => onValign("middle")}>
                  <AlignVerticalJustifyCenter size={15} />
                </Btn>
                <Btn title="下に寄せる" active={valign === "bottom"} onClick={() => onValign("bottom")}>
                  <AlignVerticalJustifyEnd size={15} />
                </Btn>
              </>
            )}
            <Sep />
            <span style={{ opacity: 0.6, margin: "0 4px" }}>行間</span>
            {SHAPE_LINE_HEIGHTS.map(([name, v]) => (
              <Btn key={v} title={`行間: ${name}`} active={Math.abs(lineHeight - v) < 0.001} onClick={() => onElement({ lineHeight: v })}>
                {name}
              </Btn>
            ))}
          </>
        )}

        {tab === "shape" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {(["basic", "flow"] as const).map((cat) => (
              <div key={cat} style={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                <span style={{ width: 84, opacity: 0.6 }}>{cat === "basic" ? "基本の形" : "フローチャート"}</span>
                {SHAPE_PRESETS.filter((p) => p.category === cat).map((p) => (
                  <Btn key={p.id} title={p.name} active={shape.kind === p.id} onClick={() => onForm({ kind: p.id })}>
                    <ShapeThumb kind={p.id} />
                  </Btn>
                ))}
              </div>
            ))}
            <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
              <span style={{ width: 84, opacity: 0.6 }}>中の並べ方</span>
              <Btn title="自由配置: 文字は図形いっぱいに置き、縦位置を選べる" active={layout === "free"} onClick={() => onLayout("free")}>自由</Btn>
              <Btn title="縦積み: 文字ボックスを読む順番で上から並べる" active={layout === "stack"} onClick={() => onLayout("stack")}>縦積み</Btn>
              <Btn
                title="グリッド: 中をマスに等分し、文字・画像・文書を読む順番で左上から並べる（順番は「前へ・後ろへ」で入れ替える）"
                active={layout === "grid"}
                onClick={() => onLayout("grid")}
              >
                <LayoutGrid size={15} /> グリッド
              </Btn>
              {layout === "grid" && (
                <>
                  <Sep />
                  <span style={{ opacity: 0.6, margin: "0 4px" }}>列</span>
                  <Btn title="列の数を、部品の数と図形の縦横比から決める" active={gridCols == null} onClick={() => onGridCols?.(null)}>
                    自動
                  </Btn>
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <Btn key={n} title={`${n} 列`} active={gridCols === n} onClick={() => onGridCols?.(n)}>
                      {n}
                    </Btn>
                  ))}
                </>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
              <span style={{ width: 84, opacity: 0.6 }}>塗り</span>
              {SHAPE_COLORS.map(([name, hex]) => (
                <Btn key={hex} title={name} active={shape.fill === hex} onClick={() => onStyle(hex, shape.opacity)}>
                  <span style={{ width: 13, height: 13, borderRadius: 3, background: hex, border: "1px solid #ffffff40" }} />
                </Btn>
              ))}
              <Sep />
              {([["薄く", 0.12], ["標準", 0.2], ["濃く", 0.38], ["塗りつぶし", 0.85]] as [string, number][]).map(([name, op]) => (
                <Btn key={name} title={`濃さ: ${name}`} active={Math.abs(shape.opacity - op) < 0.001} onClick={() => onStyle(shape.fill, op)}>
                  {name}
                </Btn>
              ))}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
              <span style={{ width: 84, opacity: 0.6 }}>線</span>
              <Btn title="塗りの色に合わせる" active={st.color === null} onClick={() => setStroke({ color: null })}>自動</Btn>
              {[...SHAPE_COLORS, ["白", "#f2f4f8"], ["黒", "#1b1e24"]].map(([name, hex]) => (
                <Btn key={hex} title={name} active={st.color === hex} onClick={() => setStroke({ color: hex })}>
                  <span style={{ width: 13, height: 13, borderRadius: "50%", border: `2px solid ${hex}` }} />
                </Btn>
              ))}
              <Sep />
              {([["細", 1], ["中", 1.5], ["太", 3], ["極太", 5]] as [string, number][]).map(([name, wd]) => (
                <Btn key={name} title={`太さ: ${name}`} active={(st.width ?? 1.5) === wd} onClick={() => setStroke({ width: wd })}>
                  {name}
                </Btn>
              ))}
              <Sep />
              {([["実線", "solid"], ["破線", "dash"], ["点線", "dot"]] as [string, "solid" | "dash" | "dot"][]).map(([name, d]) => (
                <Btn key={d} title={name} active={st.dash === d} onClick={() => setStroke({ dash: d })}>
                  {name}
                </Btn>
              ))}
            </div>
          </div>
        )}

        {tab === "image" && image && (
          <>
            <span style={{ opacity: 0.6, margin: "0 4px", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={image.name}>
              {image.name || "画像"}
            </span>
            <Sep />
            {doc && (
              <>
                {doc.view === "pdf" && (
                  <>
                    <Btn title="前のページ" disabled={doc.page <= 1} onClick={() => onImage({ page: doc.page - 1 })}>
                      <ChevronLeft size={15} />
                    </Btn>
                    <span style={{ margin: "0 2px", minWidth: 44, textAlign: "center" }} title="見せているページ / 全部のページ">
                      {doc.page} / {doc.pages}
                    </span>
                    <Btn title="次のページ" disabled={doc.page >= doc.pages} onClick={() => onImage({ page: doc.page + 1 })}>
                      <ChevronRight size={15} />
                    </Btn>
                  </>
                )}
                <Btn
                  title={
                    doc.live
                      ? "止まった絵に戻す（Esc）"
                      : doc.view === "pdf"
                        ? "中を見る: 本物の PDF の表示にして、スクロール・拡大・ページ送りをする"
                        : "中を見る: スクロールして全体を読む"
                  }
                  active={doc.live}
                  onClick={() => onImage({ live: !doc.live })}
                >
                  <Eye size={15} /> 中を見る
                </Btn>
                <Btn title="既定のアプリで開く（元のファイルは書き換えません）" onClick={() => onImage({ open: true })}>
                  <ExternalLink size={15} />
                </Btn>
                <Sep />
              </>
            )}
            {media && (
              <>
                <Btn
                  title={media.live ? "止まった表示に戻す（Esc。再生は続きます）" : "再生・操作: 再生ボタン・シーク・音量を出す"}
                  active={media.live}
                  onClick={() => onImage({ live: !media.live })}
                >
                  <Play size={15} /> 再生・操作
                </Btn>
                {media.kind === "video" && (
                  <Btn
                    title="見えている間、音なしで繰り返し再生する（画面から外れると止まる）"
                    active={media.autoplay}
                    onClick={() => onImage({ autoplay: !media.autoplay })}
                  >
                    <Repeat size={15} /> 自動で再生
                  </Btn>
                )}
                <Btn title="既定のアプリで開く（元のファイルは書き換えません）" onClick={() => onImage({ open: true })}>
                  <ExternalLink size={15} />
                </Btn>
                <Sep />
              </>
            )}
            {media?.kind !== "audio" && <span style={{ opacity: 0.6, margin: "0 4px" }}>はめ方</span>}
            {([
              ["contain", "収める", "画像全体を枠に収める（余白が出ることがある）"],
              ["cover", "埋める", "枠いっぱいに広げる（はみ出した所は切る）"],
              ["fill", "引き伸ばす", "枠の形に合わせて縦横を伸ばす"],
            ] as const).filter(() => media?.kind !== "audio").map(([k, name, tip]) => (
              <Btn key={k} title={tip.replace("画像", doc ? "ページ" : "画像")} active={image.fit === k} disabled={image.crop} onClick={() => onImage({ fit: k })}>
                {name}
              </Btn>
            ))}
            <Sep />
            <Btn
              title={image.crop ? "トリミングを終える（Esc）" : "トリミング: 取っ手で見せる範囲を、中のドラッグで画像の位置を変える"}
              active={image.crop}
              disabled={layout !== "free" || !!doc?.live || !!media?.live || media?.kind === "audio"}
              onClick={() => onImage({ crop: !image.crop })}
            >
              <Crop size={15} /> トリミング
            </Btn>
            <Btn title="左へ90度回す" disabled={layout !== "free"} onClick={() => onImage({ rotate: -90 })}>
              <RotateCcw size={15} />
            </Btn>
            <Btn title="右へ90度回す" disabled={layout !== "free"} onClick={() => onImage({ rotate: 90 })}>
              <RotateCw size={15} />
            </Btn>
            <Btn title={`元の${doc ? "ページ" : media ? "大きさ" : "画像"}に戻す（トリミングと回転を外し、元の縦横比に）`} onClick={() => onImage({ reset: true })}>
              <ImageOff size={15} /> 元に戻す
            </Btn>
            <Sep />
            <Btn title="重なりを上へ（読む順番も1つ後ろへ）" disabled={!canMoveDown} onClick={() => onMoveText(1)}>
              <ArrowUp size={15} />
            </Btn>
            <Btn title="重なりを下へ（読む順番も1つ前へ）" disabled={!canMoveUp} onClick={() => onMoveText(-1)}>
              <ArrowDown size={15} />
            </Btn>
            <Btn title={`この${doc ? "文書" : media ? (media.kind === "video" ? "映像" : "音声") : "画像"}を消す（Delete。Ctrl+C でファイルとしてコピー）`} onClick={onRemoveElement}>
              <Trash2 size={15} />
            </Btn>
            {layout === "grid" && (
              <span style={{ opacity: 0.6, margin: "0 6px" }}>グリッドではマスに収めて並びます（はめ方は効きます。トリミング・回転は自由配置で）</span>
            )}
            {layout === "stack" && (
              <span style={{ opacity: 0.6, margin: "0 6px" }}>縦積みでは幅いっぱいに並びます（トリミング・回転は自由配置で）</span>
            )}
          </>
        )}

        {tab === "insert" && (
          <>
            <Btn title="文字ボックスを今の文字の下に足す（中の並べ方は縦積みになります）" onClick={onAddText}>
              <Type size={15} /> 文字ボックス
            </Btn>
            <Btn title="画像のファイルを選んで図形の中に入れる（エクスプローラーからこの図形へ落とす・Ctrl+V でも入れられます。選んだ画像は Ctrl+C でコピー、キャンバスへ貼るとカードになります）" onClick={onAddImage}>
              <Image size={15} /> 画像
            </Btn>
            <Btn
              title="文書のファイル（PDF・Word・Excel・PowerPoint など）を選んで図形の中に入れる（エクスプローラーからこの図形へ落とす・ファイルをコピーして Ctrl+V でも入れられます）。PowerPoint などには LibreOffice が要ります"
              disabled={!onAddDoc}
              onClick={() => onAddDoc?.()}
            >
              <FileText size={15} /> 文書
            </Btn>
            <Btn
              title="映像（mp4・webm・mov）・音声（mp3・wav・m4a など）のファイルを選んで図形の中に入れる（エクスプローラーからこの図形へ落とす・ファイルをコピーして Ctrl+V でも入れられます）。ふだんは止まって見え、「再生・操作」で再生します"
              disabled={!onAddMedia}
              onClick={() => onAddMedia?.()}
            >
              <Film size={15} /> 映像・音声
            </Btn>
            <Btn title={`図形の中の図形（${later(5)}）`} disabled>
              <Shapes size={15} /> 図形
            </Btn>
            {textCount > 1 && (
              <>
                <Sep />
                <span style={{ opacity: 0.6, margin: "0 4px" }}>この文字ボックス</span>
                <Btn title="前へ（読む順番を1つ上げる）" disabled={!canMoveUp} onClick={() => onMoveText(-1)}>
                  <ArrowUp size={15} />
                </Btn>
                <Btn title="後ろへ（読む順番を1つ下げる）" disabled={!canMoveDown} onClick={() => onMoveText(1)}>
                  <ArrowDown size={15} />
                </Btn>
                <Btn title="この文字ボックスを消す" onClick={onRemoveText}>
                  <Trash2 size={15} />
                </Btn>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
