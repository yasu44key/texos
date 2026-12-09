// ドラッグ中だけの「仮の位置と大きさ」。図形の移動・リサイズ・まとめて編集の間、
// 保存する前の形をここに置き、図形（ShapeCard）と線（ShapeLineLayer）が同じ値で描く。
// React の状態にしないのは、App 全体を描き直さずに、変わった図形と線だけを描き直すため。
import { useSyncExternalStore } from "react";

export interface LiveRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const rects = new Map<string, LiveRect>();
// 線の仮の形（端をドラッグ中・宙の端をまとめて動かす間）。値は geom JSON と同じ形。
const lines = new Map<string, unknown>();
let draft: unknown = null; // 新しく引いている途中の線
let version = 0;
const listeners = new Set<() => void>();

function emit() {
  version++;
  listeners.forEach((f) => f());
}

function subscribe(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

/** 図形の仮の矩形を置く（null で消す）。 */
export function setLiveRects(entries: [string, LiveRect | null][]) {
  if (!entries.length) return;
  for (const [id, r] of entries) {
    if (r) rects.set(id, r);
    else rects.delete(id);
  }
  emit();
}

export function setLiveLines(entries: [string, unknown | null][]) {
  if (!entries.length) return;
  for (const [id, g] of entries) {
    if (g) lines.set(id, g);
    else lines.delete(id);
  }
  emit();
}

export function setDraftLine(g: unknown) {
  draft = g;
  emit();
}

/** ドラッグが終わって保存したあと、仮の値をまとめて消す。 */
export function clearLive() {
  if (!rects.size && !lines.size && !draft) return;
  rects.clear();
  lines.clear();
  draft = null;
  emit();
}

export function getLiveRect(id: string): LiveRect | undefined {
  return rects.get(id);
}
export function getLiveLine(id: string): unknown | undefined {
  return lines.get(id);
}
export function getDraftLine(): unknown {
  return draft;
}

/** この図形の仮の矩形（無ければ undefined）。変わった図形だけが描き直る。 */
export function useLiveRect(id: string): LiveRect | undefined {
  return useSyncExternalStore(subscribe, () => rects.get(id));
}

/** 何かが変わるたびに増える番号（線の層はこれで描き直す）。 */
export function useLiveVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}
