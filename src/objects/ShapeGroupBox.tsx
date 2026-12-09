// 図形を2つ以上選んだときの「まとめた四角形」。四隅をドラッグすると選んだ図形が
// 一緒に拡大縮小し、上の帯をドラッグすると一緒に動く。動かしている間は元の枠を薄く残し、
// 今の大きさと変わった割合を出す（どれだけ変えたかが分かるように）。
import { memo } from "react";
import type { ShapeInfo } from "./ShapeCard";
import { getLiveRect, useLiveRect, useLiveVersion } from "../shapes/liveGeom";

export type GroupHandle = "move" | "nw" | "ne" | "sw" | "se";

/** 選んだ図形を囲む矩形（ドラッグ中は仮の位置で）。 */
export function groupBounds(shapes: ShapeInfo[]): { x: number; y: number; w: number; h: number } | null {
  if (!shapes.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const s of shapes) {
    const r = getLiveRect(s.id);
    const x = r ? r.x : s.pos_x, y = r ? r.y : s.pos_y;
    const w = r ? r.w : s.width, h = r ? r.h : s.height;
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x + w);
    y2 = Math.max(y2, y + h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** ドラッグを始めた時の枠（App がドラッグ中だけ置く）。 */
export const GROUP_FROM_ID = "__group_from__";

const PAD = 10;

function ShapeGroupBoxImpl({ shapes, onHandleDown }: { shapes: ShapeInfo[]; onHandleDown: (h: GroupHandle, e: React.MouseEvent) => void }) {
  useLiveVersion();
  const b = groupBounds(shapes);
  if (!b) return null;
  const from = getLiveRect(GROUP_FROM_ID);
  const x = b.x - PAD, y = b.y - PAD, w = b.w + PAD * 2, h = b.h + PAD * 2;
  const handle = (k: Exclude<GroupHandle, "move">, left: number, top: number, cursor: string) => (
    <div
      key={k}
      title="ドラッグして、選んだ図形をまとめて拡大・縮小（Shift で縦横比を保つ）"
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        onHandleDown(k, e);
      }}
      style={{
        position: "absolute",
        left: left - 6,
        top: top - 6,
        width: 12,
        height: 12,
        boxSizing: "border-box",
        background: "var(--canvas-bg, #1a1c2a)",
        border: "2px solid var(--accent, #4a90d9)",
        borderRadius: 2,
        cursor,
        pointerEvents: "auto",
      }}
    />
  );
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <>
      {from && (
        <div
          style={{
            position: "absolute",
            left: from.x - PAD,
            top: from.y - PAD,
            width: from.w + PAD * 2,
            height: from.h + PAD * 2,
            border: "1px dashed var(--card-text, #d0d8e8)",
            opacity: 0.4,
            borderRadius: 6,
            pointerEvents: "none",
            zIndex: 900,
          }}
        />
      )}
      <div
        data-group-box
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          transform: `translate(${x}px, ${y}px)`,
          width: w,
          height: h,
          border: "1.5px dashed var(--accent, #4a90d9)",
          borderRadius: 6,
          pointerEvents: "none",
          zIndex: 900,
        }}
      >
        {/* 上の帯: まとめて動かす持ち手。 */}
        <div
          title="ドラッグして、選んだ図形をまとめて動かす"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            e.preventDefault();
            onHandleDown("move", e);
          }}
          style={{
            position: "absolute",
            left: "50%",
            top: -22,
            transform: "translateX(-50%)",
            padding: "1px 10px",
            borderRadius: 9,
            background: "var(--accent, #4a90d9)",
            color: "#fff",
            fontSize: 11,
            fontFamily: "sans-serif",
            whiteSpace: "nowrap",
            cursor: "move",
            pointerEvents: "auto",
            userSelect: "none",
          }}
        >
          {shapes.length} 個をまとめて編集
        </div>
        {handle("nw", 0, 0, "nwse-resize")}
        {handle("ne", w, 0, "nesw-resize")}
        {handle("sw", 0, h, "nesw-resize")}
        {handle("se", w, h, "nwse-resize")}
        {from && (
          <div
            style={{
              position: "absolute",
              left: w + 8,
              top: h + 8,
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
            {Math.round(b.w)} × {Math.round(b.h)}
            <span style={{ opacity: 0.85, marginLeft: 6 }}>
              （{pct(b.w / Math.max(1, from.w))} × {pct(b.h / Math.max(1, from.h))}）
            </span>
          </div>
        )}
      </div>
    </>
  );
}

export const ShapeGroupBox = memo(ShapeGroupBoxImpl);

/** Ctrl+ドラッグで写す範囲の枠（App がドラッグ中だけ置く）。 */
export const CLONE_GHOST_ID = "__clone__";

export function CloneGhost() {
  const r = useLiveRect(CLONE_GHOST_ID);
  if (!r) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        transform: `translate(${r.x - 6}px, ${r.y - 6}px)`,
        width: r.w + 12,
        height: r.h + 12,
        border: "2px dashed var(--accent, #4a90d9)",
        background: "color-mix(in srgb, var(--accent, #4a90d9) 10%, transparent)",
        borderRadius: 6,
        pointerEvents: "none",
        zIndex: 900,
      }}
    >
      <span
        style={{
          position: "absolute",
          left: 0,
          top: -22,
          padding: "1px 8px",
          borderRadius: 9,
          background: "var(--accent, #4a90d9)",
          color: "#fff",
          fontSize: 11,
          fontFamily: "sans-serif",
          whiteSpace: "nowrap",
        }}
      >
        ＋ ここに写す
      </span>
    </div>
  );
}
