import { Icon } from "../ui/icons";
import { useRef, memo, useMemo, useState } from "react";
import { setLiveRects, useLiveRect } from "../shapes/liveGeom";
import { sidePoint } from "../shapes/lines";
import type { Editor } from "@tiptap/react";
import { AUDIO_SIZE, gridCells, isLiveElement, isPictureElement, parseContent, pictureDataOf, type DocData, type MediaData, type ImageData, type ShapeElement, type TextData } from "../shapes/content";
import { ImageBody, ImageEditOverlay, frameBoxStyle, startCanvasDrag } from "../shapes/ShapeImage";
import { DocBody, DocPicture } from "../shapes/ShapeDoc";
import { AudioBody, VideoBody, VideoPicture } from "../shapes/ShapeMedia";
import type { ImgFrame } from "../shapes/imageEdit";
import { docToHtml } from "../shapes/textExtensions";
import { ShapeTextEditor } from "../shapes/ShapeTextEditor";
import { presetOf, shapeGeometry } from "../shapes/presets";

// v1.3-②③: background shape (角丸四角 / 楕円 / 太矢印).
// Shapes sit BEHIND cards and work as visual thought-groups: dragging a shape
// moves the cards on it together; a plain click selects those cards.
export interface ShapeInfo {
  id: string;
  kind: string; // "rect" | "ellipse" | "arrow"
  pos_x: number;
  pos_y: number;
  width: number;
  height: number;
  rotation: number; // degrees
  fill: string; // hex like #4a90d9
  opacity: number; // 0..1 — 元から半透明（重なりは透ける）
  z_order: number;
  label: string;
  /// v1.5.6 WS-M M1（§8.1）: メンバーをロック（アウト不可・削除不可・イン警告・🔒表示）。
  locked: boolean;
  /// v1.5.6 実機FB: ロック時のメンバースナップショット（カード id・所属＝幾何ではない）。
  /// 図形のリサイズ/Shift移動では変わらない。非ロック時は空。
  members: string[];
  /// 図形の表現力 段階1（docs/図形の表現力_段階1設計_2026-12-09.md §1）。
  /// 線 JSON {color,width,dash}（null=塗りの色から自動）。
  stroke: string | null;
  /// 中身ツリー JSON（null=中身なし）。
  content: string | null;
  /// 当たり判定の多角形 JSON {key,pts}（Rust 側＝MCP の判定用。フロントが書き込む）。
  hit: string | null;
  /// 図形どうしをつなぐ線（kind="line"）の端と矢尻 JSON（src/shapes/lines.ts）。
  geom?: string | null;
}

export interface ShapeStroke {
  color: string | null;
  width: number | null;
  dash: "solid" | "dash" | "dot";
}

export function parseStroke(json: string | null | undefined): ShapeStroke {
  if (json) {
    try {
      const v = JSON.parse(json);
      return {
        color: typeof v.color === "string" ? v.color : null,
        width: typeof v.width === "number" ? v.width : null,
        dash: v.dash === "dash" || v.dash === "dot" ? v.dash : "solid",
      };
    } catch {
      /* 壊れた値は既定へ */
    }
  }
  return { color: null, width: null, dash: "solid" };
}

interface Props {
  shape: ShapeInfo;
  selected?: boolean;
  /** Drag finished: persist geometry. */
  onGeomEnd?: (id: string, x: number, y: number, w: number, h: number) => void;
  /** Plain click (no drag): select the cards on this shape. */
  onClickSelect?: (id: string) => void;
  /** Ctrl+click: toggle this shape in the multi-selection (v1.3.8 マウスモデル: 選択系=Ctrl)。 */
  onToggleSelect?: (id: string) => void;
  /** Live-move the cards riding on the shape. (id, dx, dy, done) */
  onDragCards?: (id: string, dx: number, dy: number, done: boolean) => void;
  /** v1.4.25 ⑤: グリッドスナップ格子(px)。指定時、移動・リサイズの対角がライブで吸着。 */
  snapGrid?: number;
  /** 図形の表現力 段階1 §3: この図形の中を編集中（文字の部品 id。部品選択中は null）。 */
  /** crop: 選んだ画像・文書をトリミング中。live: 選んだ文書を本物の表示で見ている（段階3.5）。 */
  editing?: { elementId: string | null; crop?: boolean; live?: boolean } | null;
  /** ダブルクリック: 中を編集に入る。 */
  onRequestEdit?: (id: string) => void;
  /** 文字の部品が書き換わった。 */
  onTextChange?: (id: string, elementId: string, doc: unknown, plain: string) => void;
  /** Esc: 文字の編集を終える。 */
  onExitText?: () => void;
  /** 編集タブへ TipTap の編集部品を渡す。 */
  onEditor?: (editor: Editor | null) => void;
  /** 段階2: 編集中に別の文字の部品をクリックした。 */
  onPickElement?: (elementId: string) => void;
  /** つなぎ口（上下左右の点）を出す。ここからドラッグすると図形どうしをつなぐ線を引く。 */
  connectable?: boolean;
  onStartConnect?: (id: string, side: "t" | "r" | "b" | "l", e: React.MouseEvent) => void;
  /** Ctrl+ドラッグ: 離した所に写しを作る（dx, dy はキャンバス上の移動量）。 */
  onCloneDrag?: (id: string, dx: number, dy: number, done: boolean) => void;
  /** 段階3: 画像の部品の枠・トリミングが変わった（ドラッグを離した時だけ呼ぶ）。 */
  onImageChange?: (id: string, elementId: string, frame: ImgFrame, d: ImageData) => void;
}

export function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function ShapeCardImpl({
  shape, selected = false, onGeomEnd, onClickSelect, onToggleSelect, onDragCards, snapGrid,
  editing = null, onRequestEdit, onTextChange, onExitText, onEditor, onPickElement,
  connectable = false, onStartConnect, onCloneDrag, onImageChange,
}: Props) {
  // ドラッグ中は仮の位置と大きさ（liveGeom）で描く。保存が済むと App が消す。
  const live = useLiveRect(shape.id);
  const s: ShapeInfo = live
    ? { ...shape, pos_x: live.x, pos_y: live.y, width: live.w, height: live.h }
    : shape;
  const ref = useRef<HTMLDivElement>(null);
  // リサイズ中: 始めた時の形（薄く残す）と、今の大きさの表示。
  const [resizeFrom, setResizeFrom] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // 段階3: 画像の部品を動かしている間の仮の枠とデータ（離したら App が保存して消す）。
  const [imgDraft, setImgDraft] = useState<{ id: string; frame: ImgFrame; d: ImageData } | null>(null);
  const imgFrameOf = (el: ShapeElement): ImgFrame =>
    imgDraft?.id === el.id
      ? imgDraft.frame
      : el.frame.mode === "abs"
        ? el.frame
        : { x: 0, y: 0, w: s.width, h: s.height, rot: 0 };
  const imgDataOf = (el: ShapeElement): ImageData => (imgDraft?.id === el.id ? imgDraft.d : pictureDataOf(el));
  // 段階3.5: 画像と文書は同じ枠で描く。文書は選んで「中を見る」にした時だけ本物の表示。
  const pictureBody = (el: ShapeElement, w: number, h: number) => {
    const d = imgDataOf(el);
    const live = !!editing?.live && editing.elementId === el.id;
    // 段階4: 映像・音声も同じ枠で描く。
    if (el.type === "video") return <VideoBody d={d as MediaData} w={w} h={h} live={live} />;
    if (el.type === "audio") return <AudioBody d={d as MediaData} w={w} h={h} live={live} />;
    if (el.type !== "doc") return <ImageBody d={d} w={w} h={h} />;
    return <DocBody d={d as DocData} w={w} h={h} live={live} showPage={!!editing} />;
  };
  const commitImage = (elId: string, frame: ImgFrame, d: ImageData) => {
    onImageChange?.(shape.id, elId, frame, d);
    setImgDraft(null);
  };
  // 編集中、選んでいない画像を押したら、選んでそのまま動かせる。
  const pickImage = (e: React.MouseEvent, el: ShapeElement, movable: boolean) => {
    if (!editing || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    onPickElement?.(el.id);
    if (!movable) return;
    const f0 = imgFrameOf(el);
    const d0 = imgDataOf(el);
    let last = f0;
    startCanvasDrag(
      e,
      (dx, dy) => {
        last = { ...f0, x: f0.x + dx, y: f0.y + dy };
        setImgDraft({ id: el.id, frame: last, d: d0 });
      },
      (moved) => {
        if (moved) commitImage(el.id, last, d0);
      }
    );
  };

  const startDrag = (e: React.MouseEvent<HTMLElement>, mode: "move" | "resize" | "resize-tl") => {
    if (e.button !== 0 || e.altKey) return;
    e.stopPropagation();
    e.preventDefault();
    // 段階1 §3.2: 中を編集している間は、図形の移動と仲間の選択を止める（リサイズは使える）。
    if (editing && mode === "move") return;
    // v1.3.8 マウスモデル: Ctrl/Meta+クリック = 図形を多重選択にトグル（選択系）。
    // Ctrl+ドラッグ = 離した所に写しを作る（カードの Ctrl+ドラッグと同じ。4px 動いたら写し）。
    if (mode === "move" && (e.ctrlKey || e.metaKey)) {
      const layer0 = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-canvas-layer]");
      const sc = parseFloat(layer0?.style.getPropertyValue("--canvas-scale") || "1") || 1;
      const x0 = e.clientX, y0 = e.clientY;
      let cloning = false;
      const mv = (me: globalThis.MouseEvent) => {
        const dx = (me.clientX - x0) / sc, dy = (me.clientY - y0) / sc;
        if (!cloning && Math.hypot(me.clientX - x0, me.clientY - y0) < 4) return;
        if (!onCloneDrag) return;
        cloning = true;
        onCloneDrag(shape.id, dx, dy, false);
      };
      const up = (me: globalThis.MouseEvent) => {
        window.removeEventListener("mousemove", mv);
        window.removeEventListener("mouseup", up);
        if (cloning) onCloneDrag?.(shape.id, (me.clientX - x0) / sc, (me.clientY - y0) / sc, true);
        else onToggleSelect?.(shape.id);
      };
      window.addEventListener("mousemove", mv);
      window.addEventListener("mouseup", up);
      return;
    }
    // Shift+ドラッグ = 図形だけ動かす（カードは置いていく）= 移動系（v1.3.8 で Shift に統一）。
    const solo = e.shiftKey;
    const layer = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-canvas-layer]");
    const scale = parseFloat(layer?.style.getPropertyValue("--canvas-scale") || "1") || 1;
    const startMouseX = e.clientX;
    const startMouseY = e.clientY;
    const start = { x: shape.pos_x, y: shape.pos_y, w: shape.width, h: shape.height };
    const id = shape.id;
    let dx = 0, dy = 0, curX = start.x, curY = start.y, curW = start.w, curH = start.h;
    let moved = false;

    const onMove = (me: globalThis.MouseEvent) => {
      const rawDx = (me.clientX - startMouseX) / scale;
      const rawDy = (me.clientY - startMouseY) / scale;
      // moved 判定は生の移動量で（スナップで dx=0 に丸まってもドラッグはドラッグ）。
      if (Math.abs(rawDx) > 2 || Math.abs(rawDy) > 2) moved = true;
      dx = rawDx;
      dy = rawDy;
      // v1.4.25 ⑤: スナップ中は対角（左上・右下）を格子へライブ吸着。移動は左上基準の
      // 絶対スナップ（元が格子から外れていても、動かせば格子に乗る）。
      const g = snapGrid;
      if (mode === "move") {
        if (g) {
          dx = Math.round((start.x + rawDx) / g) * g - start.x;
          dy = Math.round((start.y + rawDy) / g) * g - start.y;
        }
        if (!moved) return;
        setLiveRects([[id, { x: start.x + dx, y: start.y + dy, w: start.w, h: start.h }]]);
        if (!solo) onDragCards?.(id, dx, dy, false);
      } else if (mode === "resize-tl") {
        // 左上ハンドル: 右下角を固定したまま左上方向へ拡縮（pos と size を同時に動かす）。
        if (g) {
          const left = Math.round((start.x + rawDx) / g) * g;
          const top = Math.round((start.y + rawDy) / g) * g;
          curW = Math.max(60, start.x + start.w - left);
          curH = Math.max(40, start.y + start.h - top);
        } else {
          curW = Math.max(60, start.w - rawDx);
          curH = Math.max(40, start.h - rawDy);
        }
        curX = start.x + start.w - curW;
        curY = start.y + start.h - curH;
        setLiveRects([[id, { x: curX, y: curY, w: curW, h: curH }]]);
      } else {
        if (g) {
          curW = Math.max(60, Math.round((start.x + start.w + rawDx) / g) * g - start.x);
          curH = Math.max(40, Math.round((start.y + start.h + rawDy) / g) * g - start.y);
        } else {
          curW = Math.max(60, start.w + rawDx);
          curH = Math.max(40, start.h + rawDy);
        }
        setLiveRects([[id, { x: curX, y: curY, w: curW, h: curH }]]);
      }
    };
    if (mode !== "move") setResizeFrom(start);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setResizeFrom(null);
      if (!moved) {
        setLiveRects([[id, null]]);
        // 素クリックのみ図形グループを選択。Shift+クリック（動かさず）は何もしない（Shift=移動系）。
        if (mode === "move" && !solo) onClickSelect?.(id);
        return;
      }
      if (mode === "move") {
        if (!solo) onDragCards?.(id, dx, dy, true);
        onGeomEnd?.(id, start.x + dx, start.y + dy, start.w, start.h);
      } else if (mode === "resize-tl") {
        onGeomEnd?.(id, Math.round(curX), Math.round(curY), Math.round(curW), Math.round(curH));
      } else {
        onGeomEnd?.(id, start.x, start.y, Math.round(curW), Math.round(curH));
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const content = useMemo(() => parseContent(s.content), [s.content]);
  const bg = hexToRgba(s.fill, s.opacity);
  const preset = presetOf(s.kind);
  const st = parseStroke(s.stroke);
  const autoBorder = hexToRgba(s.fill, Math.min(s.opacity * 2 + 0.15, 0.9));
  const borderColor = st.color ?? autoBorder;
  const g = shapeGeometry(s.kind, s.width, s.height, s.rotation);
  const baseW = st.width ?? preset.strokeWidth ?? 1.5;
  const strokeW = selected ? Math.max(2, baseW) : baseW;
  const strokeC = selected ? "var(--accent, #4a90d9)" : borderColor;
  const dash = st.dash === "dash" ? `${baseW * 5} ${baseW * 3.5}` : st.dash === "dot" ? `${baseW * 0.1} ${baseW * 3}` : undefined;
  const lbl = s.kind === "ellipse" ? { left: "12%", top: "8%" } : s.kind === "rect" ? { left: 10, top: 8 } : (() => {
    const r = preset.inset(s.width, s.height);
    return { left: r.x, top: Math.max(4, r.y - 2) };
  })();

  return (
    <div
      ref={ref}
      data-shape-id={s.id}
      onMouseDown={(e) => startDrag(e, "move")}
      onDoubleClick={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onRequestEdit?.(s.id);
      }}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        // 外枠（＋リサイズハンドル）は常に軸並行（v1.4.29 ④）。回転は形のパスにだけ入る。
        transform: `translate(${s.pos_x}px, ${s.pos_y}px)`,
        width: s.width,
        height: s.height,
        zIndex: 0,
        cursor: "default", // ホバーは矢印のまま（G5）
        willChange: "transform",
        // 段階1 §2.4: 当たるのは塗りのパスとハンドルだけ。形の外の空白は下へ届く。
        pointerEvents: "none",
      }}
      title={s.label || undefined}
    >
      {/* 段階1 §2.3: どの形も px で作ったパス1本で描く（プリセットは src/shapes/presets.ts）。 */}
      <svg
        width={s.width}
        height={s.height}
        viewBox={`0 0 ${s.width} ${s.height}`}
        style={{ position: "absolute", left: 0, top: 0, display: "block", overflow: "visible" }}
      >
        <path
          d={g.d}
          fill={bg}
          stroke={strokeC}
          strokeWidth={strokeW}
          strokeDasharray={dash}
          strokeLinecap={st.dash === "dot" ? "round" : undefined}
          strokeLinejoin="round"
          style={{ pointerEvents: "visiblePainted" }}
        />
        {g.decor && (
          <path d={g.decor} fill="none" stroke={strokeC} strokeWidth={strokeW} strokeDasharray={dash} style={{ pointerEvents: "none" }} />
        )}
      </svg>

      {/* 段階1 §2.3: 中身。形のパスで切り抜く（はみ出さない）。ふだんは HTML を描くだけで、
          TipTap の編集部品は編集中の1つだけが作る。 */}
      {content && content.children.length > 0 && (() => {
        // 文字の部品1つ分（自由配置でも縦積みでも同じ描き方）。
        const textBody = (el: ShapeElement) => {
          const d = el.data as unknown as TextData;
          const live = editing?.elementId === el.id;
          return live ? (
            <ShapeTextEditor
              doc={d.doc}
              onChange={(doc, plain) => onTextChange?.(s.id, el.id, doc, plain)}
              onExit={() => onExitText?.()}
              onEditor={(ed) => onEditor?.(ed)}
            />
          ) : (
            <div
              className="shape-text"
              // 段階2: 編集中は、ほかの文字の部品をクリックするとそちらの編集へ移る。
              onMouseDown={editing ? (e) => { e.stopPropagation(); e.preventDefault(); onPickElement?.(el.id); } : undefined}
              style={editing ? { pointerEvents: "auto", cursor: "text", minHeight: "1.45em" } : undefined}
              dangerouslySetInnerHTML={{ __html: docToHtml(d.doc) }}
            />
          );
        };
        const lh = (el: ShapeElement) => (el.data as unknown as TextData).lineHeight ?? 1.45;
        const unknownBox = (el: ShapeElement, style: React.CSSProperties) => (
          // 知らない型（新しい版の部品）は消さずに目印だけ出す（構想書 §3.2）。
          <div
            key={el.id}
            style={{
              ...style,
              border: "1px dashed var(--card-text, #d0d8e8)", opacity: 0.5, fontSize: 11,
              color: "var(--card-text, #d0d8e8)", display: "flex", alignItems: "center", justifyContent: "center",
            }}
          >
            未対応の部品（{el.type}）
          </div>
        );
        const inset = preset.inset(s.width, s.height);
        return (
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: s.width,
              height: s.height,
              clipPath: `path("${g.d}")`,
              pointerEvents: "none",
            }}
          >
            {content.layout === "grid" ? (
              // グリッド: 中の範囲をマスに等分し、読む順番（children の並び）で左上から並べる。位置は持たない。
              (() => {
                const cells = gridCells(
                  content.children.length,
                  { x: inset.x, y: inset.y, w: Math.max(10, inset.w), h: Math.max(10, inset.h) },
                  content.cols
                );
                const dash = editing
                  ? "1px dashed color-mix(in srgb, var(--card-text, #d0d8e8) 30%, transparent)"
                  : undefined;
                return content.children.map((el, i) => {
                  const cell = cells[i];
                  // 音声の板は伸ばさず、元の高さでマスの上下の中央に置く。
                  const ah = Math.min(AUDIO_SIZE.h, cell.h);
                  const r = el.type === "audio" ? { ...cell, y: cell.y + (cell.h - ah) / 2, h: ah } : cell;
                  const box: React.CSSProperties = { position: "absolute", left: r.x, top: r.y, width: r.w, height: r.h };
                  if (el.type === "text") {
                    const d = el.data as unknown as TextData;
                    return (
                      <div
                        key={el.id}
                        className="shape-text-box"
                        style={{
                          ...box,
                          display: "flex",
                          flexDirection: "column",
                          justifyContent: d.valign === "middle" ? "center" : d.valign === "bottom" ? "flex-end" : "flex-start",
                          overflow: "hidden",
                          lineHeight: lh(el),
                          outline: dash,
                          outlineOffset: 2,
                        }}
                      >
                        {textBody(el)}
                      </div>
                    );
                  }
                  if (isPictureElement(el)) {
                    const sel = editing?.elementId === el.id;
                    return (
                      <div
                        key={el.id}
                        onMouseDown={editing ? (e) => pickImage(e, el, false) : undefined}
                        style={{
                          ...box,
                          pointerEvents: editing ? "auto" : "none",
                          cursor: editing ? "pointer" : undefined,
                          outline: sel ? "1.5px solid var(--accent, #4a90d9)" : dash,
                          outlineOffset: 2,
                        }}
                      >
                        {pictureBody(el, r.w, r.h)}
                      </div>
                    );
                  }
                  return unknownBox(el, box);
                });
              })()
            ) : content.layout === "stack" ? (
              // 段階2: 縦積み。部品を読む順番（children の並び）で上から並べる。位置は持たない。
              <div
                style={{
                  position: "absolute",
                  left: inset.x,
                  top: inset.y,
                  width: Math.max(10, inset.w),
                  height: Math.max(10, inset.h),
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  overflow: "hidden",
                }}
              >
                {content.children.map((el) =>
                  el.type === "text" ? (
                    <div
                      key={el.id}
                      className="shape-text-box"
                      style={{
                        lineHeight: lh(el),
                        flex: "0 0 auto",
                        outline: editing ? "1px dashed color-mix(in srgb, var(--card-text, #d0d8e8) 30%, transparent)" : undefined,
                        outlineOffset: 2,
                      }}
                    >
                      {textBody(el)}
                    </div>
                  ) : isPictureElement(el) ? (
                    (() => {
                      // 縦積みの画像: 幅いっぱい、高さは見せる範囲の縦横比（中の高さを超えない）。
                      const d = imgDataOf(el);
                      const w = Math.max(10, inset.w);
                      // 音声の板は幅いっぱい・高さは元のまま。
                      const h =
                        el.type === "audio"
                          ? Math.min(Math.max(10, inset.h), AUDIO_SIZE.h)
                          : Math.min(Math.max(10, inset.h), (w * d.ih * d.crop.h) / (d.iw * d.crop.w));
                      const sel = editing?.elementId === el.id;
                      return (
                        <div
                          key={el.id}
                          onMouseDown={editing ? (e) => pickImage(e, el, false) : undefined}
                          style={{
                            position: "relative",
                            flex: "0 0 auto",
                            width: w,
                            height: h,
                            pointerEvents: editing ? "auto" : "none",
                            cursor: editing ? "pointer" : undefined,
                            outline: sel ? "1.5px solid var(--accent, #4a90d9)" : undefined,
                            outlineOffset: 2,
                          }}
                        >
                          {pictureBody(el, w, h)}
                        </div>
                      );
                    })()
                  ) : (
                    unknownBox(el, { position: "relative", height: 40 })
                  )
                )}
              </div>
            ) : (
              content.children.map((el) => {
                if (isPictureElement(el)) {
                  const f = imgFrameOf(el);
                  return (
                    <div
                      key={el.id}
                      onMouseDown={editing ? (e) => pickImage(e, el, true) : undefined}
                      style={{
                        ...frameBoxStyle(f),
                        pointerEvents: editing ? "auto" : "none",
                        cursor: editing ? "move" : undefined,
                      }}
                    >
                      {pictureBody(el, f.w, f.h)}
                    </div>
                  );
                }
                if (el.type !== "text") {
                  return el.frame.mode === "abs"
                    ? unknownBox(el, { position: "absolute", left: el.frame.x, top: el.frame.y, width: el.frame.w, height: el.frame.h })
                    : null;
                }
                const d = el.data as unknown as TextData;
                const r = el.frame.mode === "abs"
                  ? { x: el.frame.x, y: el.frame.y, w: el.frame.w, h: el.frame.h }
                  : inset;
                return (
                  <div
                    key={el.id}
                    className="shape-text-box"
                    style={{
                      position: "absolute",
                      left: r.x,
                      top: r.y,
                      width: Math.max(10, r.w),
                      height: Math.max(10, r.h),
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: d.valign === "middle" ? "center" : d.valign === "bottom" ? "flex-end" : "flex-start",
                      overflow: "hidden",
                      lineHeight: lh(el),
                    }}
                  >
                    {textBody(el)}
                  </div>
                );
              })
            )}
          </div>
        );
      })()}

      {/* 段階1 §3.2: 編集中の目印（点線の枠）。 */}
      {editing && (
        <div
          style={{
            position: "absolute", left: -6, top: -6, right: -6, bottom: -6,
            border: "1.5px dashed var(--accent, #4a90d9)", borderRadius: 8, pointerEvents: "none",
          }}
        />
      )}

      {/* 段階3: 選んだ画像の取っ手（自由配置のときだけ。形の切り抜きの外に描く）。 */}
      {editing?.elementId && content?.layout === "free" && (() => {
        const el = content?.children.find((x) => x.id === editing.elementId && isPictureElement(x));
        if (!el) return null;
        const f = imgFrameOf(el);
        // 文書・映像・音声を本物の表示で操作している間は、取っ手を出さない（中の操作をさえぎらない）。
        if (editing.live && isLiveElement(el)) {
          return (
            <div
              style={{
                ...frameBoxStyle(f),
                outline: "2px solid var(--accent, #4a90d9)",
                outlineOffset: 1,
                pointerEvents: "none",
              }}
            />
          );
        }
        const d = imgDataOf(el);
        return (
          <ImageEditOverlay
            frame={f}
            d={d}
            crop={!!editing.crop}
            picture={
              el.type === "doc"
                ? (r) => <DocPicture d={d as DocData} rect={r} />
                : el.type === "video"
                  ? (r) => <VideoPicture d={d as MediaData} rect={r} />
                  : undefined
            }
            onChange={(f2, d2, done) => (done ? commitImage(el.id, f2, d2) : setImgDraft({ id: el.id, frame: f2, d: d2 }))}
          />
        );
      })()}

      {/* リサイズ中: 始めた時の形を薄く残し、今の大きさと変わった量を出す。 */}
      {resizeFrom && (
        <>
          <svg
            width={resizeFrom.w}
            height={resizeFrom.h}
            style={{
              position: "absolute",
              left: resizeFrom.x - s.pos_x,
              top: resizeFrom.y - s.pos_y,
              overflow: "visible",
              pointerEvents: "none",
            }}
          >
            <path
              d={shapeGeometry(s.kind, resizeFrom.w, resizeFrom.h, s.rotation).d}
              fill="none"
              stroke="var(--card-text, #d0d8e8)"
              strokeOpacity={0.45}
              strokeWidth={1.2}
              strokeDasharray="5 4"
            />
          </svg>
          <div
            style={{
              position: "absolute",
              left: s.width + 8,
              top: s.height + 8,
              padding: "2px 7px",
              borderRadius: 5,
              background: "var(--accent, #4a90d9)",
              color: "#fff",
              fontSize: 11,
              fontFamily: "sans-serif",
              whiteSpace: "nowrap",
              pointerEvents: "none",
              boxShadow: "0 2px 8px rgba(0,0,0,0.35)",
            }}
          >
            {Math.round(s.width)} × {Math.round(s.height)}
            <span style={{ opacity: 0.8, marginLeft: 6 }}>
              （{fmtDelta(s.width - resizeFrom.w)}, {fmtDelta(s.height - resizeFrom.h)}）
            </span>
          </div>
        </>
      )}

      {/* つなぎ口: ここからドラッグして、図形どうしをつなぐ線を引く。 */}
      {connectable && !editing && !resizeFrom &&
        (["t", "r", "b", "l"] as const).map((side) => {
          const p = sidePoint(
            { id: s.id, kind: s.kind, x: 0, y: 0, w: s.width, h: s.height, rot: s.rotation },
            side
          );
          return (
            <div
              key={side}
              className="shape-connect-dot"
              title="ドラッグして、ほかの図形へ線をつなぐ"
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                e.preventDefault();
                onStartConnect?.(s.id, side, e);
              }}
              style={{ left: p.x - 6, top: p.y - 6 }}
            />
          );
        })}

      {/* label (top-left, full opacity, not affected by shape alpha) */}
      {/* v1.5.6 WS-M M1: ロック中はラベルが無くても鍵の印を出す（モジュール境界の目印）。 */}
      {(s.label || s.locked) && (
        <div
          style={{
            position: "absolute",
            left: lbl.left,
            top: lbl.top,
            fontSize: 12,
            fontFamily: "sans-serif",
            color: "var(--card-text, #d0d8e8)",
            opacity: 0.85,
            pointerEvents: "none",
            maxWidth: "80%",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {s.locked ? <Icon name="lock" size="0.95em" style={{ marginRight: 3 }} /> : ""}
          {s.label}
        </div>
      )}

      {/* resize handle (top-left) — 右下角を固定して左上方向へ拡縮 */}
      <div
        onMouseDown={(e) => startDrag(e, "resize-tl")}
        title="サイズを変更（左上）"
        style={{
          position: "absolute",
          left: -2,
          top: -2,
          width: 14,
          height: 14,
          cursor: "nwse-resize",
          pointerEvents: "auto",
          borderLeft: `2px solid ${borderColor}`,
          borderTop: `2px solid ${borderColor}`,
          borderTopLeftRadius: 6,
        }}
      />

      {/* resize handle (bottom-right) */}
      <div
        onMouseDown={(e) => startDrag(e, "resize")}
        title="サイズを変更"
        style={{
          position: "absolute",
          right: -2,
          bottom: -2,
          width: 14,
          height: 14,
          cursor: "nwse-resize",
          pointerEvents: "auto",
          borderRight: `2px solid ${borderColor}`,
          borderBottom: `2px solid ${borderColor}`,
          borderBottomRightRadius: 6,
        }}
      />
    </div>
  );
}

function fmtDelta(n: number): string {
  const r = Math.round(n);
  return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : "±0";
}

// props が変わらない図形は作り直さない（App の再レンダーに巻き込まれないように）。
export const ShapeCard = memo(ShapeCardImpl);
