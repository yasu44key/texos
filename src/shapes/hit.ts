// 図形の表現力 段階1 §2.4: 乗っているか・当たっているかは、外枠の四角ではなく実際の形で決める
//（2026-12-09 ユーザー決定）。判定はここ1か所にまとめる。
import { shapeGeometry, type Pt } from "./presets";

export interface ShapeBox {
  kind: string;
  pos_x: number;
  pos_y: number;
  width: number;
  height: number;
  rotation: number;
}

export function pointInPolygon(pts: Pt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** キャンバス座標の点 (x,y) が図形の形の中にあるか。 */
export function pointInShape(s: ShapeBox, x: number, y: number): boolean {
  const lx = x - s.pos_x;
  const ly = y - s.pos_y;
  if (lx < 0 || ly < 0 || lx > s.width || ly > s.height) return false;
  const g = shapeGeometry(s.kind, s.width, s.height, s.rotation);
  return pointInPolygon(g.outline, lx, ly);
}

/** Rust 側の判定（MCP）用に保存する多角形。小数2桁に丸めて JSON にする。 */
export function hitPolygonJson(kind: string, w: number, h: number, rot: number): string {
  const g = shapeGeometry(kind, w, h, rot);
  return JSON.stringify(g.outline.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]));
}

/** Rust 側の point_in_shape_row と同じ key（"kind|w|h|rot"。w,h は四捨五入）。 */
export function shapeHitKey(s: ShapeBox): string {
  return `${s.kind}|${Math.round(s.width)}|${Math.round(s.height)}|${s.rotation}`;
}
