// 段階3: 図形の中の画像の部品。
// - ImageBody: 枠の大きさの中に、トリミング・はめ方どおりに画像を描く（枠の外は切る）。
// - ImageEditOverlay: 編集中に選んだ画像の取っ手（移動・拡大縮小・回転・トリミング）。
//   形の切り抜きの外に置くので、取っ手やトリミング中の元の画像が図形の外にはみ出しても見える。
import { useBlobImage } from "../media/imageSrc";
import { imagePlacement, type ImageData } from "./content";
import {
  cropEdge,
  cropPan,
  resizeFrame,
  rotationAt,
  type ImgFrame,
  type ImgHandle,
} from "./imageEdit";

export function ImageBody({ d, w, h }: { d: ImageData; w: number; h: number }) {
  const { src, failed } = useBlobImage(d.blob || null);
  const p = imagePlacement(d, w, h);
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      {src ? (
        <img
          src={src}
          alt={d.name}
          draggable={false}
          style={{
            position: "absolute",
            left: p.img.x,
            top: p.img.y,
            width: p.img.w,
            height: p.img.h,
            maxWidth: "none",
            pointerEvents: "none",
            userSelect: "none",
          }}
        />
      ) : (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 11,
            color: "var(--card-text, #d0d8e8)",
            opacity: 0.6,
            border: "1px dashed currentColor",
          }}
        >
          {failed ? "画像が見つかりません" : "読み込み中…"}
        </div>
      )}
    </div>
  );
}

/** 枠を回転つきで置く箱。 */
export function frameBoxStyle(f: ImgFrame): React.CSSProperties {
  return {
    position: "absolute",
    left: f.x,
    top: f.y,
    width: f.w,
    height: f.h,
    transform: f.rot ? `rotate(${f.rot}deg)` : undefined,
    transformOrigin: "50% 50%",
  };
}

export type ImageDragKind = "move" | "rotate" | ImgHandle;

/** マウスのドラッグ量を、キャンバスの倍率で割った図形の座標で返す。 */
export function startCanvasDrag(
  e: React.MouseEvent,
  onMove: (dx: number, dy: number, ev: MouseEvent) => void,
  onEnd: (moved: boolean) => void
) {
  const layer = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-canvas-layer]");
  const sc = parseFloat(layer?.style.getPropertyValue("--canvas-scale") || "1") || 1;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let moved = false;
  const mv = (ev: MouseEvent) => {
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 2) return;
    moved = true;
    onMove((ev.clientX - x0) / sc, (ev.clientY - y0) / sc, ev);
  };
  const up = () => {
    window.removeEventListener("mousemove", mv);
    window.removeEventListener("mouseup", up);
    onEnd(moved);
  };
  window.addEventListener("mousemove", mv);
  window.addEventListener("mouseup", up);
}

const HANDLES: [ImgHandle, number, number, string][] = [
  ["nw", 0, 0, "nwse-resize"],
  ["n", 0.5, 0, "ns-resize"],
  ["ne", 1, 0, "nesw-resize"],
  ["e", 1, 0.5, "ew-resize"],
  ["se", 1, 1, "nwse-resize"],
  ["s", 0.5, 1, "ns-resize"],
  ["sw", 0, 1, "nesw-resize"],
  ["w", 0, 0.5, "ew-resize"],
];

interface OverlayProps {
  frame: ImgFrame;
  d: ImageData;
  crop: boolean;
  /** 動かしている間の仮の枠とデータ。done=true で確定。 */
  onChange: (frame: ImgFrame, d: ImageData, done: boolean) => void;
  /** 段階3.5: トリミング中に元の全体を描く部品（文書の部品はページの絵）。無ければ画像。 */
  picture?: (rect: { x: number; y: number; w: number; h: number }) => React.ReactNode;
}

/**
 * 選んだ画像の取っ手。ふつうは 8 つの取っ手（角は縦横比を保つ・Shift で保たない）と回転の取っ手。
 * トリミング中は、元の画像全体を薄く見せ、取っ手で見せる範囲を、中のドラッグで画像の位置を変える。
 */
export function ImageEditOverlay({ frame, d, crop, onChange, picture }: OverlayProps) {
  const { src } = useBlobImage(picture ? null : d.blob || null);
  const begin = (e: React.MouseEvent, kind: ImageDragKind) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const f0 = frame;
    const d0 = d;
    let last: { f: ImgFrame; d: ImageData } = { f: f0, d: d0 };
    // 回転はマウスの位置（図形の座標）が要る。押した点＝回転の取っ手の位置から足していく。
    const r0 = rad(f0.rot);
    const hx = f0.x + f0.w / 2 + Math.sin(r0) * (f0.h / 2 + 24);
    const hy = f0.y + f0.h / 2 - Math.cos(r0) * (f0.h / 2 + 24);
    startCanvasDrag(
      e,
      (dx, dy, ev) => {
        if (kind === "move") {
          last = crop
            ? { f: f0, d: cropPan(f0, d0, dx, dy) }
            : { f: { ...f0, x: f0.x + dx, y: f0.y + dy }, d: d0 };
        } else if (kind === "rotate") {
          last = { f: { ...f0, rot: rotationAt(f0, hx + dx, hy + dy, ev.shiftKey) }, d: d0 };
        } else if (crop) {
          const r = cropEdge(f0, d0, kind, dx, dy);
          last = { f: r.frame, d: r.data };
        } else {
          last = { f: resizeFrame(f0, kind, dx, dy, ev.shiftKey), d: d0 };
        }
        onChange(last.f, last.d, false);
      },
      (moved) => {
        if (moved) onChange(last.f, last.d, true);
      }
    );
  };

  // トリミング中: 元の画像全体の位置（枠の左上から）。
  const full = crop
    ? (() => {
        const p = imagePlacement(d, frame.w, frame.h);
        return p.img;
      })()
    : null;
  const accent = "var(--accent, #4a90d9)";

  return (
    <div style={{ ...frameBoxStyle(frame), pointerEvents: "none" }}>
      {full && src && (
        <img
          src={src}
          alt=""
          draggable={false}
          style={{
            position: "absolute",
            left: full.x,
            top: full.y,
            width: full.w,
            height: full.h,
            maxWidth: "none",
            opacity: 0.35,
            pointerEvents: "none",
            outline: "1px dashed var(--card-text, #d0d8e8)",
          }}
        />
      )}
      {full && src && (
        // 見せる範囲は濃く（切り抜きの外の薄い画像の上に、もう一度ふつうに描く）。
        <div style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}>
          <img
            src={src}
            alt=""
            draggable={false}
            style={{ position: "absolute", left: full.x, top: full.y, width: full.w, height: full.h, maxWidth: "none" }}
          />
        </div>
      )}
      {full && picture && (
        <>
          <div style={{ position: "absolute", inset: 0, opacity: 0.35, pointerEvents: "none" }}>{picture(full)}</div>
          <div
            style={{
              position: "absolute",
              left: full.x,
              top: full.y,
              width: full.w,
              height: full.h,
              outline: "1px dashed var(--card-text, #d0d8e8)",
              pointerEvents: "none",
            }}
          />
          <div style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}>{picture(full)}</div>
        </>
      )}
      {/* 中: 移動（トリミング中は画像をずらす） */}
      <div
        onMouseDown={(e) => begin(e, "move")}
        title={crop ? "ドラッグで画像の位置をずらす" : "ドラッグで動かす"}
        style={{
          position: "absolute",
          inset: 0,
          outline: `1.5px ${crop ? "dashed" : "solid"} ${accent}`,
          cursor: crop ? "grab" : "move",
          pointerEvents: "auto",
        }}
      />
      {HANDLES.map(([h, fx, fy, cursor]) => (
        <div
          key={h}
          onMouseDown={(e) => begin(e, h)}
          title={crop ? "見せる範囲を変える" : h.length === 2 ? "大きさを変える（Shift で縦横比を自由に）" : "幅か高さを変える"}
          style={{
            position: "absolute",
            left: fx * frame.w - (crop ? 7 : 5),
            top: fy * frame.h - (crop ? 7 : 5),
            width: crop ? 14 : 10,
            height: crop ? 14 : 10,
            background: crop ? "#111" : "#fff",
            border: `1.5px solid ${crop ? "#fff" : accent}`,
            borderRadius: crop ? 1 : 2,
            cursor,
            pointerEvents: "auto",
            boxSizing: "border-box",
          }}
        />
      ))}
      {!crop && (
        <>
          <div
            style={{
              position: "absolute",
              left: frame.w / 2 - 0.75,
              top: -24,
              width: 1.5,
              height: 24,
              background: accent,
              pointerEvents: "none",
            }}
          />
          <div
            onMouseDown={(e) => begin(e, "rotate")}
            title="回転（Shift で 15 度ずつ）"
            style={{
              position: "absolute",
              left: frame.w / 2 - 6,
              top: -30,
              width: 12,
              height: 12,
              borderRadius: "50%",
              background: "#fff",
              border: `1.5px solid ${accent}`,
              cursor: "grab",
              pointerEvents: "auto",
              boxSizing: "border-box",
            }}
          />
        </>
      )}
    </div>
  );
}

const rad = (d: number) => (d * Math.PI) / 180;
