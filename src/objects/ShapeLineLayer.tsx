// 図形どうしをつなぐ線の層（図形の上・カードの下）。カードの矢印（LinkLayer）とは別物で、
// 見た目もはっきり分ける: 実線・落ち着いた色・塗りの三角の矢尻・角の丸いカギ線。
import { memo } from "react";
import type { ShapeInfo } from "./ShapeCard";
import { parseStroke } from "./ShapeCard";
import { getDraftLine, getLiveLine, getLiveRect, useLiveVersion } from "../shapes/liveGeom";
import {
  labelSpot, linePoints, parseLineGeom, pointsToPath, withHeads,
  type LineGeom, type LineShape, type P,
} from "../shapes/lines";

export const LINE_DEFAULT_COLOR = "#aeb9cf";

/** 線の計算に使う図形の一覧（ドラッグ中の仮の位置を混ぜる）。 */
export function lineShapeMap(shapes: ShapeInfo[]): Map<string, LineShape> {
  const m = new Map<string, LineShape>();
  for (const s of shapes) {
    const r = getLiveRect(s.id);
    m.set(s.id, {
      id: s.id,
      kind: s.kind,
      x: r ? r.x : s.pos_x,
      y: r ? r.y : s.pos_y,
      w: r ? r.w : s.width,
      h: r ? r.h : s.height,
      rot: s.rotation,
    });
  }
  return m;
}

/** 今の線の形（端をドラッグ中なら仮の形）。 */
export function currentLineGeom(l: ShapeInfo): LineGeom | null {
  return (getLiveLine(l.id) as LineGeom | undefined) ?? parseLineGeom(l.geom);
}

interface Props {
  lines: ShapeInfo[];
  shapes: ShapeInfo[];
  selected: Set<string>;
  readOnly?: boolean;
  onLineMouseDown: (id: string, e: React.MouseEvent) => void;
  onEndMouseDown: (id: string, end: "a" | "b", e: React.MouseEvent) => void;
  onLineDoubleClick: (id: string) => void;
}

function LineView({
  l, byId, selected, readOnly, onLineMouseDown, onEndMouseDown, onLineDoubleClick,
}: {
  l: ShapeInfo;
  byId: Map<string, LineShape>;
  selected: boolean;
  readOnly?: boolean;
  onLineMouseDown: Props["onLineMouseDown"];
  onEndMouseDown: Props["onEndMouseDown"];
  onLineDoubleClick: Props["onLineDoubleClick"];
}) {
  const g = currentLineGeom(l);
  if (!g) return null;
  const st = parseStroke(l.stroke);
  const w = st.width ?? 2;
  const color = selected ? "var(--accent, #4a90d9)" : st.color ?? LINE_DEFAULT_COLOR;
  const raw = linePoints(g, byId);
  const { pts, heads } = withHeads(raw, g.head, 7 + w * 2);
  const d = pointsToPath(pts);
  const dash = st.dash === "dash" ? `${w * 4} ${w * 3}` : st.dash === "dot" ? `${w * 0.1} ${w * 2.5}` : undefined;
  const spot = l.label ? labelSpot(raw) : null;
  const ends: [("a" | "b"), P, boolean][] = [
    ["a", raw[0], !!(g.a.shape && byId.has(g.a.shape))],
    ["b", raw[raw.length - 1], !!(g.b.shape && byId.has(g.b.shape))],
  ];
  return (
    <g data-line-id={l.id}>
      {/* 太い透明の線: クリックしやすくする当たり。 */}
      <path
        d={pointsToPath(raw)}
        fill="none"
        stroke="transparent"
        strokeWidth={Math.max(12, w + 10)}
        style={{ pointerEvents: "stroke", cursor: readOnly ? "default" : "pointer" }}
        onMouseDown={(e) => onLineMouseDown(l.id, e)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onLineDoubleClick(l.id);
        }}
      />
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={selected ? Math.max(w, 2.2) : w}
        strokeDasharray={dash}
        strokeLinecap={st.dash === "dot" ? "round" : "butt"}
        strokeLinejoin="round"
        style={{ pointerEvents: "none" }}
      />
      {heads.map((h, i) => (
        <path key={i} d={h} fill={color} stroke={color} strokeWidth={1} strokeLinejoin="round" style={{ pointerEvents: "none" }} />
      ))}
      {spot && (
        <foreignObject
          x={spot.horizontal ? spot.x - 150 : spot.x + 8}
          y={spot.horizontal ? spot.y - 6 - 200 : spot.y - 100}
          width={300}
          height={200}
          style={{ overflow: "visible", pointerEvents: "none" }}
        >
          <div
            style={{
              width: 300,
              height: 200,
              display: "flex",
              alignItems: spot.horizontal ? "flex-end" : "center",
              justifyContent: spot.horizontal ? "center" : "flex-start",
            }}
          >
            <span
              onMouseDown={(e) => onLineMouseDown(l.id, e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onLineDoubleClick(l.id);
              }}
              style={{
                pointerEvents: "auto",
                cursor: readOnly ? "default" : "pointer",
                fontSize: 12,
                lineHeight: 1.3,
                fontFamily: "sans-serif",
                color: selected ? "var(--accent, #4a90d9)" : "var(--card-text, #d0d8e8)",
                whiteSpace: "pre",
                textAlign: spot.horizontal ? "center" : "left",
                padding: "0 2px",
              }}
            >
              {l.label}
            </span>
          </div>
        </foreignObject>
      )}
      {selected && !readOnly &&
        ends.map(([k, p, attached]) => (
          <rect
            key={k}
            x={p.x - 5}
            y={p.y - 5}
            width={10}
            height={10}
            rx={2}
            fill={attached ? "var(--accent, #4a90d9)" : "var(--canvas-bg, #1a1c2a)"}
            stroke="var(--accent, #4a90d9)"
            strokeWidth={2}
            style={{ pointerEvents: "all", cursor: "move" }}
            onMouseDown={(e) => onEndMouseDown(l.id, k, e)}
          >
            <title>{attached ? "ドラッグして、つなぐ先を変える" : "ドラッグして、図形につなぐ"}</title>
          </rect>
        ))}
    </g>
  );
}

function ShapeLineLayerImpl({ lines, shapes, selected, readOnly, onLineMouseDown, onEndMouseDown, onLineDoubleClick }: Props) {
  useLiveVersion(); // ドラッグ中の仮の形が変わるたびに描き直す
  const byId = lineShapeMap(shapes);
  const draft = getDraftLine() as LineGeom | null;
  const draftPts = draft ? linePoints(draft, byId) : null;
  const draftDraw = draftPts ? withHeads(draftPts, draft!.head, 11) : null;
  if (!lines.length && !draft) return null;
  return (
    <svg
      width={1}
      height={1}
      style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none", zIndex: 0 }}
    >
      {lines.map((l) => (
        <LineView
          key={l.id}
          l={l}
          byId={byId}
          selected={selected.has(l.id)}
          readOnly={readOnly}
          onLineMouseDown={onLineMouseDown}
          onEndMouseDown={onEndMouseDown}
          onLineDoubleClick={onLineDoubleClick}
        />
      ))}
      {draftDraw && (
        <g style={{ pointerEvents: "none" }}>
          <path d={pointsToPath(draftDraw.pts)} fill="none" stroke="var(--accent, #4a90d9)" strokeWidth={2} strokeDasharray="6 4" />
          {draftDraw.heads.map((h, i) => (
            <path key={i} d={h} fill="var(--accent, #4a90d9)" />
          ))}
        </g>
      )}
    </svg>
  );
}

export const ShapeLineLayer = memo(ShapeLineLayerImpl);
