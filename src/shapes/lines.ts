// 図形どうしをつなぐ線（shapes.kind = "line"）。カードの矢印（relations）とは別物で、
// フローの実行には使わない。見た目も分ける（実線・落ち着いた色・塗りの矢尻、カギ線）。
//
// 保存の形（shapes.geom）:
//   { v:1, a: LineEnd, b: LineEnd, head: "end"|"start"|"none", route: "elbow"|"straight" }
//   LineEnd = { shape?: 図形 id, side?: "t"|"r"|"b"|"l"|"auto", x, y }
//   shape があれば図形につながった端（x,y は保存した時の位置＝図形が消えた時の控え）。
//   shape が無ければ宙に置いた端（x,y がそのまま位置）。
import { shapeGeometry } from "./presets";

export type Side = "t" | "r" | "b" | "l" | "auto";
export type Head = "end" | "start" | "none";
export type Route = "elbow" | "straight";

export interface LineEnd {
  shape?: string;
  side?: Side;
  x: number;
  y: number;
}

export interface LineGeom {
  v: 1;
  a: LineEnd;
  b: LineEnd;
  head: Head;
  route: Route;
}

/** 線の計算に要る図形の形（ドラッグ中は仮の矩形を混ぜて渡す）。 */
export interface LineShape {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

export type P = { x: number; y: number };

export const LINE_KIND = "line";

export function parseLineGeom(json: string | null | undefined): LineGeom | null {
  if (!json) return null;
  try {
    const g = JSON.parse(json);
    if (!g || typeof g !== "object" || !g.a || !g.b) return null;
    return {
      v: 1,
      a: g.a,
      b: g.b,
      head: g.head === "start" || g.head === "none" ? g.head : "end",
      route: g.route === "straight" ? "straight" : "elbow",
    };
  } catch {
    return null;
  }
}

/** 新しい線（宙に置いた横向きの矢印）。 */
export function newFreeLine(x: number, y: number, len = 160): LineGeom {
  return { v: 1, a: { x, y }, b: { x: x + len, y }, head: "end", route: "elbow" };
}

const SIDE_DIR: Record<Exclude<Side, "auto">, P> = {
  t: { x: 0, y: -1 },
  r: { x: 1, y: 0 },
  b: { x: 0, y: 1 },
  l: { x: -1, y: 0 },
};

/** 図形の中心から dir の向きに伸ばした半直線が、形の輪郭と交わる一番遠い点（図形の左上基準）。 */
function rayHit(outline: [number, number][], c: P, dir: P): P | null {
  let best = -1;
  for (let i = 0; i < outline.length; i++) {
    const [x1, y1] = outline[i];
    const [x2, y2] = outline[(i + 1) % outline.length];
    const ex = x2 - x1, ey = y2 - y1;
    const den = dir.x * ey - dir.y * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((x1 - c.x) * ey - (y1 - c.y) * ex) / den; // 半直線の長さ
    const u = ((x1 - c.x) * dir.y - (y1 - c.y) * dir.x) / den; // 辺の上の位置
    if (t >= 0 && u >= -1e-6 && u <= 1 + 1e-6 && t > best) best = t;
  }
  return best < 0 ? null : { x: c.x + dir.x * best, y: c.y + dir.y * best };
}

/** つなぎ口（上下左右）の位置。形の輪郭の上に乗る（ひし形なら角、平行四辺形なら辺の上）。 */
export function sidePoint(s: LineShape, side: Exclude<Side, "auto">): P {
  const g = shapeGeometry(s.kind, s.w, s.h, s.rot);
  const c = { x: s.w / 2, y: s.h / 2 };
  const hit = rayHit(g.outline, c, SIDE_DIR[side]);
  const p = hit ?? { x: c.x + (SIDE_DIR[side].x * s.w) / 2, y: c.y + (SIDE_DIR[side].y * s.h) / 2 };
  return { x: s.x + p.x, y: s.y + p.y };
}

/** 相手の位置から、向き合う側を選ぶ（縦横比で割って比べる）。 */
function autoSide(s: LineShape, toward: P): Exclude<Side, "auto"> {
  const dx = (toward.x - (s.x + s.w / 2)) / Math.max(1, s.w / 2);
  const dy = (toward.y - (s.y + s.h / 2)) / Math.max(1, s.h / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "r" : "l";
  return dy >= 0 ? "b" : "t";
}

function center(s: LineShape): P {
  return { x: s.x + s.w / 2, y: s.y + s.h / 2 };
}

interface Resolved {
  p: P;
  /** 図形から外へ出る向き（宙の端は null）。 */
  d: P | null;
  shape: LineShape | null;
}

function resolveEnd(end: LineEnd, toward: P, route: Route, byId: Map<string, LineShape>): Resolved {
  const s = end.shape ? byId.get(end.shape) : undefined;
  if (!s) return { p: { x: end.x, y: end.y }, d: null, shape: null };
  if (route === "straight" && (!end.side || end.side === "auto")) {
    // 直線で向きが「自動」: 中心から相手へ向かう線が輪郭と交わる点。
    const c = center(s);
    const len = Math.hypot(toward.x - c.x, toward.y - c.y) || 1;
    const dir = { x: (toward.x - c.x) / len, y: (toward.y - c.y) / len };
    const g = shapeGeometry(s.kind, s.w, s.h, s.rot);
    const hit = rayHit(g.outline, { x: s.w / 2, y: s.h / 2 }, dir);
    return { p: hit ? { x: s.x + hit.x, y: s.y + hit.y } : c, d: null, shape: s };
  }
  const side = !end.side || end.side === "auto" ? autoSide(s, toward) : end.side;
  return { p: sidePoint(s, side), d: SIDE_DIR[side], shape: s };
}

/** 端の「相手」の目安の位置（つながっていれば図形の中心、宙なら点）。 */
function endHint(end: LineEnd, byId: Map<string, LineShape>): P {
  const s = end.shape ? byId.get(end.shape) : undefined;
  return s ? center(s) : { x: end.x, y: end.y };
}

const STUB = 18;

/** 同じ向きに並んだ点・重なった点を除く。 */
function simplify(pts: P[]): P[] {
  const out: P[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q.x - p.x) < 0.5 && Math.abs(q.y - p.y) < 0.5) continue;
    out.push(p);
    while (out.length >= 3) {
      const [a, b, c] = out.slice(-3);
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
      if (Math.abs(cross) < 0.5 && dot >= 0) out.splice(out.length - 2, 1);
      else break;
    }
  }
  return out;
}

/** 線の折れ線（始点 a → 終点 b）。 */
export function linePoints(g: LineGeom, byId: Map<string, LineShape>): P[] {
  const ha = endHint(g.a, byId);
  const hb = endHint(g.b, byId);
  const A = resolveEnd(g.a, hb, g.route, byId);
  const B = resolveEnd(g.b, ha, g.route, byId);
  if (g.route === "straight") return [A.p, B.p];

  // カギ線。宙の端は、相手から見て大きく離れている向きに入る。
  const freeDir = (from: P, to: P): P =>
    Math.abs(to.x - from.x) >= Math.abs(to.y - from.y)
      ? { x: Math.sign(from.x - to.x) || 1, y: 0 }
      : { x: 0, y: Math.sign(from.y - to.y) || 1 };
  const da = A.d ?? freeDir(A.p, B.p);
  const db = B.d ?? freeDir(B.p, A.p);
  const sa = A.d ? STUB : 0;
  const sb = B.d ? STUB : 0;
  const a = { x: A.p.x + da.x * sa, y: A.p.y + da.y * sa };
  const b = { x: B.p.x + db.x * sb, y: B.p.y + db.y * sb };
  const ha2 = da.x !== 0;
  const hb2 = db.x !== 0;
  let mid: P[];
  if (ha2 && hb2) {
    const mx = (a.x + b.x) / 2;
    mid = [{ x: mx, y: a.y }, { x: mx, y: b.y }];
  } else if (!ha2 && !hb2) {
    const my = (a.y + b.y) / 2;
    mid = [{ x: a.x, y: my }, { x: b.x, y: my }];
  } else if (ha2) {
    mid = [{ x: b.x, y: a.y }];
  } else {
    mid = [{ x: a.x, y: b.y }];
  }
  return simplify([A.p, a, ...mid, b, B.p]);
}

/** 折れ線を SVG のパスに（角は少し丸める）。 */
export function pointsToPath(pts: P[], radius = 6): string {
  if (pts.length < 2) return "";
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
    const l1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const l2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    if (r < 0.5) {
      d += ` L${p1.x} ${p1.y}`;
      continue;
    }
    const q1 = { x: p1.x - ((p1.x - p0.x) / l1) * r, y: p1.y - ((p1.y - p0.y) / l1) * r };
    const q2 = { x: p1.x + ((p2.x - p1.x) / l2) * r, y: p1.y + ((p2.y - p1.y) / l2) * r };
    d += ` L${q1.x} ${q1.y} Q${p1.x} ${p1.y} ${q2.x} ${q2.y}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${last.x} ${last.y}`;
}

/** 矢尻の三角形と、矢尻の分だけ短くした折れ線。 */
export function withHeads(pts: P[], head: Head, size: number): { pts: P[]; heads: string[] } {
  const out = pts.map((p) => ({ ...p }));
  const heads: string[] = [];
  const cut = (tipIdx: number, prevIdx: number) => {
    const tip = out[tipIdx], prev = out[prevIdx];
    const len = Math.hypot(tip.x - prev.x, tip.y - prev.y);
    if (len < 1) return;
    const ux = (tip.x - prev.x) / len, uy = (tip.y - prev.y) / len;
    const bx = tip.x - ux * size, by = tip.y - uy * size;
    const wx = -uy * size * 0.5, wy = ux * size * 0.5;
    heads.push(`M${tip.x} ${tip.y} L${bx + wx} ${by + wy} L${bx - wx} ${by - wy} Z`);
    out[tipIdx] = { x: tip.x - ux * Math.min(size * 0.8, len), y: tip.y - uy * Math.min(size * 0.8, len) };
  };
  if (out.length >= 2) {
    if (head === "end") cut(out.length - 1, out.length - 2);
    if (head === "start") cut(0, 1);
  }
  return { pts: out, heads };
}

/** 文字の置き場所: 一番長い区間の中ほどで、線から少し離した外側（線と重ならない）。 */
export function labelSpot(pts: P[]): { x: number; y: number; horizontal: boolean } | null {
  if (pts.length < 2) return null;
  let bi = 0, bl = -1;
  for (let i = 0; i < pts.length - 1; i++) {
    const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    if (l > bl) {
      bl = l;
      bi = i;
    }
  }
  const p = pts[bi], q = pts[bi + 1];
  return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, horizontal: Math.abs(q.x - p.x) >= Math.abs(q.y - p.y) };
}

/** 点から折れ線までの距離（線をクリックしたか・範囲選択の判定）。 */
export function distToPolyline(pts: P[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const vx = b.x - a.x, vy = b.y - a.y;
    const l2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / l2));
    best = Math.min(best, Math.hypot(a.x + vx * t - x, a.y + vy * t - y));
  }
  return best;
}

/** 線でつながった図形と線をたどって全部集める（2段目の選択）。 */
export function connectedSet(
  startShapes: string[],
  startLines: string[],
  lines: { id: string; g: LineGeom }[]
): { shapes: Set<string>; lines: Set<string> } {
  const shapes = new Set(startShapes);
  const ls = new Set(startLines);
  for (const id of startLines) {
    const l = lines.find((x) => x.id === id);
    if (l?.g.a.shape) shapes.add(l.g.a.shape);
    if (l?.g.b.shape) shapes.add(l.g.b.shape);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of lines) {
      const a = l.g.a.shape, b = l.g.b.shape;
      if ((a && shapes.has(a)) || (b && shapes.has(b))) {
        if (!ls.has(l.id)) {
          ls.add(l.id);
          grew = true;
        }
        for (const s of [a, b]) {
          if (s && !shapes.has(s)) {
            shapes.add(s);
            grew = true;
          }
        }
      }
    }
  }
  return { shapes, lines: ls };
}
