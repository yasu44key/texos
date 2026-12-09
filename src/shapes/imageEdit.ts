// 段階3: 画像の部品の枠の計算（移動・拡大縮小・回転・トリミング）。画面に依存しない純粋な計算。
// 枠は図形の左上からの位置 {x, y, w, h, rot}。rot は枠の中心まわりの回転（度）。
// ドラッグ量は図形の座標（回転していない）で受け、枠の向きの座標（ローカル）へ直して使う。
import { imagePlacement, type ImageData } from "./content";

export interface ImgFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

export type ImgHandle = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

const MIN = 8;
const rad = (d: number) => (d * Math.PI) / 180;

function rotate(x: number, y: number, deg: number) {
  const c = Math.cos(rad(deg));
  const s = Math.sin(rad(deg));
  return { x: x * c - y * s, y: x * s + y * c };
}

/** 枠の向きの矩形（中心が原点）から、新しい枠を作る（中心のずれを回転して戻す）。 */
function fromLocal(f: ImgFrame, L: number, T: number, R: number, B: number): ImgFrame {
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  const off = rotate((L + R) / 2, (T + B) / 2, f.rot);
  const w = R - L;
  const h = B - T;
  return { x: cx + off.x - w / 2, y: cy + off.y - h / 2, w, h, rot: f.rot };
}

/** 図形の座標のドラッグ量を、枠の向きの座標へ。 */
export function toLocalDelta(f: ImgFrame, dx: number, dy: number) {
  return rotate(dx, dy, -f.rot);
}

/** ふつうの拡大縮小。角は縦横比を保つ（free=true で保たない）。辺は片方向だけ。 */
export function resizeFrame(f: ImgFrame, h: ImgHandle, dx: number, dy: number, free: boolean): ImgFrame {
  const d = toLocalDelta(f, dx, dy);
  let L = -f.w / 2, T = -f.h / 2, R = f.w / 2, B = f.h / 2;
  if (h.includes("w")) L = Math.min(R - MIN, L + d.x);
  if (h.includes("e")) R = Math.max(L + MIN, R + d.x);
  if (h.includes("n")) T = Math.min(B - MIN, T + d.y);
  if (h.includes("s")) B = Math.max(T + MIN, B + d.y);
  if (h.length === 2 && !free) {
    // 角: 大きく動いた方に合わせ、もう片方を縦横比で決める（向かいの角は止める）。
    const aspect = f.w / f.h;
    let w = R - L, hh = B - T;
    if (w / aspect >= hh) hh = w / aspect;
    else w = hh * aspect;
    if (h.includes("w")) L = R - w; else R = L + w;
    if (h.includes("n")) T = B - hh; else B = T + hh;
  }
  return fromLocal(f, L, T, R, B);
}

/** 回転: 枠の中心から見たマウスの向き（図形の座標）。Shift で 15 度ずつ。 */
export function rotationAt(f: ImgFrame, px: number, py: number, snap: boolean): number {
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  let a = (Math.atan2(py - cy, px - cx) * 180) / Math.PI + 90;
  if (snap) a = Math.round(a / 15) * 15;
  a = ((a % 360) + 360) % 360;
  return Math.abs(a) < 0.01 ? 0 : a;
}

/**
 * トリミングを始める前に、見えている部分に枠を合わせる（はめ方を「引き伸ばす」にして縦横の倍率を
 * 今の見え方のまま固定する）。収めるの余白・埋めるのはみ出しが、ここで無くなる。
 */
export function normalizeForCrop(f: ImgFrame, d: ImageData): { frame: ImgFrame; data: ImageData } {
  const p = imagePlacement(d, f.w, f.h);
  // 見えている部分＝トリミングした部分の矩形と、枠の重なり。
  const vx = Math.max(0, p.shown.x);
  const vy = Math.max(0, p.shown.y);
  const vr = Math.min(f.w, p.shown.x + p.shown.w);
  const vb = Math.min(f.h, p.shown.y + p.shown.h);
  const crop = {
    x: d.crop.x + (vx - p.shown.x) / (d.iw * p.sx),
    y: d.crop.y + (vy - p.shown.y) / (d.ih * p.sy),
    w: (vr - vx) / (d.iw * p.sx),
    h: (vb - vy) / (d.ih * p.sy),
  };
  const frame = fromLocal(f, vx - f.w / 2, vy - f.h / 2, vr - f.w / 2, vb - f.h / 2);
  return { frame, data: { ...d, fit: "fill", crop } };
}

/** 元の画像全体が、枠の向きの座標（中心が原点）でどこにあるか（data は normalizeForCrop 済み）。 */
function imageLocal(f: ImgFrame, d: ImageData) {
  const sx = f.w / (d.iw * d.crop.w);
  const sy = f.h / (d.ih * d.crop.h);
  const L = -f.w / 2 - d.crop.x * d.iw * sx;
  const T = -f.h / 2 - d.crop.y * d.ih * sy;
  return { L, T, R: L + d.iw * sx, B: T + d.ih * sy, sx, sy };
}

/** トリミングの取っ手: 画像は動かさず、枠の辺だけを画像の内側で動かす。 */
export function cropEdge(f: ImgFrame, d: ImageData, h: ImgHandle, dx: number, dy: number) {
  const im = imageLocal(f, d);
  const dl = toLocalDelta(f, dx, dy);
  let L = -f.w / 2, T = -f.h / 2, R = f.w / 2, B = f.h / 2;
  if (h.includes("w")) L = Math.min(R - MIN, Math.max(im.L, L + dl.x));
  if (h.includes("e")) R = Math.max(L + MIN, Math.min(im.R, R + dl.x));
  if (h.includes("n")) T = Math.min(B - MIN, Math.max(im.T, T + dl.y));
  if (h.includes("s")) B = Math.max(T + MIN, Math.min(im.B, B + dl.y));
  const iw = im.R - im.L;
  const ih = im.B - im.T;
  const crop = { x: (L - im.L) / iw, y: (T - im.T) / ih, w: (R - L) / iw, h: (B - T) / ih };
  return { frame: fromLocal(f, L, T, R, B), data: { ...d, crop } };
}

/** トリミング中に中をドラッグ: 枠は止めたまま、画像を枠の中でずらす（枠が画像からはみ出さない）。 */
export function cropPan(f: ImgFrame, d: ImageData, dx: number, dy: number): ImageData {
  const im = imageLocal(f, d);
  const dl = toLocalDelta(f, dx, dy);
  const iw = im.R - im.L;
  const ih = im.B - im.T;
  const L = Math.min(-f.w / 2, Math.max(f.w / 2 - iw, im.L + dl.x));
  const T = Math.min(-f.h / 2, Math.max(f.h / 2 - ih, im.T + dl.y));
  return { ...d, crop: { ...d.crop, x: (-f.w / 2 - L) / iw, y: (-f.h / 2 - T) / ih } };
}

/** 枠に、図形の中の領域へ収まる大きさで画像を置く（入れた時の大きさ）。 */
export function fitInto(
  iw: number,
  ih: number,
  area: { x: number; y: number; w: number; h: number },
  center: { x: number; y: number },
  share = 0.6
) {
  const k = Math.min((area.w * share) / iw, (area.h * share) / ih, 1);
  const w = Math.max(MIN, iw * k);
  const h = Math.max(MIN, ih * k);
  return { x: center.x - w / 2, y: center.y - h / 2, w, h };
}
