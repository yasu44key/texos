// 図形の表現力 段階1 §1.3: 図形の中身ツリー（shapes.content の JSON）。
// 部品は「型＋共通の枠＋型ごとのデータ」。children の並び順＝読む順番（AI へ順番どおり
// 渡すとき・MCP が返す順）。重なり順は z で別に持つ。知らない型は消さずにそのまま保存する。

export const CONTENT_VERSION = 1;

export type Frame =
  | { mode: "fill" }
  | { mode: "abs"; x: number; y: number; w: number; h: number; rot: number };

export interface ShapeElement {
  id: string;
  type: string; // "text" | 将来 "image" | "video" | "audio" | "container" | …
  frame: Frame;
  z: number;
  data: Record<string, unknown>;
}

export interface TextData {
  doc: unknown; // TipTap の JSON
  plain: string;
  valign: "top" | "middle" | "bottom";
  /** 段階2: 行間（未指定=1.45）。 */
  lineHeight?: number;
}

/** 段階3: 画像の部品のデータ。 */
export interface ImageData {
  /** CAS のハッシュ（プロジェクトの .texos/cas）。 */
  blob: string;
  /** 元のファイル名。 */
  name: string;
  /** 元の画像の大きさ（向きを直した後・px）。 */
  iw: number;
  ih: number;
  /** はめ方: 収める（余白あり）/ 埋める（はみ出しは切る）/ 引き伸ばす。 */
  fit: "contain" | "cover" | "fill";
  /** トリミング: 元の画像のどこを使うか（0〜1 の割合）。 */
  crop: { x: number; y: number; w: number; h: number };
}

/**
 * 段階3.5: 文書の部品のデータ。画像の部品と同じ枠・はめ方・トリミングを使う（iw・ih は今のページの大きさ）。
 * - view "pdf": PDF（Office は LibreOffice で PDF にしたもの）の page ページ目の絵を見せる。
 * - view "html": docx・xlsx などを HTML にして、iw×ih の紙に描いたものを見せる（ページは無い）。
 */
export interface DocData extends ImageData {
  /** 小文字の拡張子。 */
  ext: string;
  view: "pdf" | "html";
  /** 見せているページ（1 始まり）と、全部のページ数。 */
  page: number;
  pages: number;
}

/**
 * 段階4: 映像・音声の部品のデータ。枠・はめ方・トリミングは画像と同じ（音声は iw×ih の板として描き、
 * はめ方は「引き伸ばす」に固定）。
 */
export interface MediaData extends ImageData {
  /** 小文字の拡張子。 */
  ext: string;
  /** 見えている間、音なしで繰り返し再生する（映像だけ）。 */
  autoplay: boolean;
}

/** 画像のように枠の中へ描く部品（画像・文書・映像・音声）。 */
export function isPictureElement(el: ShapeElement | null | undefined): boolean {
  return el?.type === "image" || el?.type === "doc" || el?.type === "video" || el?.type === "audio";
}

/** 選んで「本物の表示（操作）」に切り替えられる部品（文書・映像・音声）。 */
export function isLiveElement(el: ShapeElement | null | undefined): boolean {
  return el?.type === "doc" || el?.type === "video" || el?.type === "audio";
}

export type ShapeLayout = "free" | "stack" | "grid";

export interface ShapeContent {
  v: number;
  /** 並べ方: 自由配置 / 縦積み / グリッド（読む順番でマスに並べる）。 */
  layout: ShapeLayout;
  /** グリッドの列の数（無い・null は自動）。 */
  cols?: number | null;
  pad: number;
  view: unknown;
  children: ShapeElement[];
}

export function emptyContent(): ShapeContent {
  return { v: CONTENT_VERSION, layout: "free", pad: 12, view: null, children: [] };
}

export function parseContent(json: string | null | undefined): ShapeContent | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json);
    if (typeof v?.v !== "number" || !Array.isArray(v.children)) return null;
    return {
      v: v.v,
      layout: v.layout === "stack" || v.layout === "grid" ? v.layout : "free",
      pad: typeof v.pad === "number" ? v.pad : 12,
      view: v.view ?? null,
      children: v.children,
      // 知らない欄も落とさない（新しい版で足された欄）。
      ...Object.fromEntries(Object.entries(v).filter(([k]) => !["v", "layout", "pad", "view", "children"].includes(k))),
    } as ShapeContent;
  } catch {
    return null;
  }
}

export function newElementId(): string {
  const r = crypto.getRandomValues(new Uint8Array(8));
  return "el_" + Array.from(r, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 中央揃えの文字の部品（fill）。フローチャートの部品の最初の中身・ダブルクリックで作る文字。 */
export function newTextElement(center: boolean, text = ""): ShapeElement {
  const para: Record<string, unknown> = { type: "paragraph" };
  if (center) para.attrs = { textAlign: "center" };
  if (text) para.content = [{ type: "text", text }];
  return {
    id: newElementId(),
    type: "text",
    frame: { mode: "fill" },
    z: 0,
    data: {
      doc: { type: "doc", content: [para] },
      plain: text,
      valign: center ? "middle" : "top",
    } satisfies TextData,
  };
}

export function contentWithText(center: boolean, text = ""): ShapeContent {
  const c = emptyContent();
  c.children.push(newTextElement(center, text));
  return c;
}

/** 最初の fill の文字の部品（段階1で編集する相手）。 */
export function firstFillText(c: ShapeContent | null): ShapeElement | null {
  return c?.children.find((e) => e.type === "text" && e.frame.mode === "fill") ?? null;
}

/** 段階3: 画像の部品。frame は図形の左上からの位置（縦積みでは使わない）。 */
export function newImageElement(
  img: { blob: string; name: string; w: number; h: number },
  frame: { x: number; y: number; w: number; h: number },
  z: number
): ShapeElement {
  return {
    id: newElementId(),
    type: "image",
    frame: { mode: "abs", ...frame, rot: 0 },
    z,
    data: {
      blob: img.blob,
      name: img.name,
      iw: img.w,
      ih: img.h,
      fit: "contain",
      crop: { x: 0, y: 0, w: 1, h: 1 },
    } satisfies ImageData,
  };
}

export function imageDataOf(el: ShapeElement): ImageData {
  const d = el.data as Partial<ImageData>;
  const c = d.crop;
  return {
    blob: String(d.blob ?? ""),
    name: String(d.name ?? ""),
    iw: Math.max(1, Number(d.iw) || 1),
    ih: Math.max(1, Number(d.ih) || 1),
    fit: d.fit === "cover" || d.fit === "fill" ? d.fit : "contain",
    crop:
      c && [c.x, c.y, c.w, c.h].every((n) => typeof n === "number")
        ? c
        : { x: 0, y: 0, w: 1, h: 1 },
  };
}

/**
 * 画像を枠の中に置く計算。元の画像（iw×ih）全体を置く矩形を、枠の左上からの位置で返す
 * （枠の外は切る）。shown はトリミングした部分が見えている矩形。
 */
export function imagePlacement(d: Pick<ImageData, "iw" | "ih" | "fit" | "crop">, fw: number, fh: number) {
  const cw = d.iw * d.crop.w;
  const ch = d.ih * d.crop.h;
  let sx: number, sy: number;
  if (d.fit === "fill") {
    sx = fw / cw;
    sy = fh / ch;
  } else {
    const k = d.fit === "contain" ? Math.min(fw / cw, fh / ch) : Math.max(fw / cw, fh / ch);
    sx = sy = k;
  }
  const shownW = cw * sx;
  const shownH = ch * sy;
  const ox = (fw - shownW) / 2;
  const oy = (fh - shownH) / 2;
  return {
    img: { x: ox - d.crop.x * d.iw * sx, y: oy - d.crop.y * d.ih * sy, w: d.iw * sx, h: d.ih * sy },
    shown: { x: ox, y: oy, w: shownW, h: shownH },
    sx,
    sy,
  };
}

/** 段階3.5: 文書の部品。 */
export function newDocElement(
  doc: { blob: string; name: string; ext: string; view: string; pages: number; w: number; h: number },
  frame: { x: number; y: number; w: number; h: number },
  z: number
): ShapeElement {
  return {
    id: newElementId(),
    type: "doc",
    frame: { mode: "abs", ...frame, rot: 0 },
    z,
    data: {
      blob: doc.blob,
      name: doc.name,
      ext: doc.ext,
      view: doc.view === "html" ? "html" : "pdf",
      page: 1,
      pages: Math.max(1, doc.pages),
      iw: doc.w,
      ih: doc.h,
      fit: "contain",
      crop: { x: 0, y: 0, w: 1, h: 1 },
    } satisfies DocData,
  };
}

export function docDataOf(el: ShapeElement): DocData {
  const d = el.data as Partial<DocData>;
  const pages = Math.max(1, Math.round(Number(d.pages) || 1));
  return {
    ...imageDataOf(el),
    ext: String(d.ext ?? "").toLowerCase(),
    view: d.view === "html" ? "html" : "pdf",
    page: Math.min(pages, Math.max(1, Math.round(Number(d.page) || 1))),
    pages,
  };
}

/** 段階4: 映像・音声の部品。音声は 280×56 の板。 */
export const AUDIO_SIZE = { w: 280, h: 56 };

export function newMediaElement(
  m: { blob: string; name: string; ext: string; kind: "video" | "audio"; w: number; h: number },
  frame: { x: number; y: number; w: number; h: number },
  z: number
): ShapeElement {
  return {
    id: newElementId(),
    type: m.kind,
    frame: { mode: "abs", ...frame, rot: 0 },
    z,
    data: {
      blob: m.blob,
      name: m.name,
      ext: m.ext,
      iw: m.w,
      ih: m.h,
      fit: m.kind === "audio" ? "fill" : "contain",
      crop: { x: 0, y: 0, w: 1, h: 1 },
      autoplay: false,
    } satisfies MediaData,
  };
}

export function mediaDataOf(el: ShapeElement): MediaData {
  const d = el.data as Partial<MediaData>;
  return {
    ...imageDataOf(el),
    ...(el.type === "audio" ? { fit: "fill" as const } : {}),
    ext: String(d.ext ?? "").toLowerCase(),
    autoplay: el.type === "video" && d.autoplay === true,
  };
}

/** 画像・文書・映像・音声の部品のデータ（文書は DocData、映像・音声は MediaData の欄も持つ）。 */
export function pictureDataOf(el: ShapeElement): ImageData | DocData | MediaData {
  if (el.type === "doc") return docDataOf(el);
  if (el.type === "video" || el.type === "audio") return mediaDataOf(el);
  return imageDataOf(el);
}

/** グリッドのマスの間（px）。 */
export const GRID_GAP = 8;

/** グリッドの列の数。cols が無ければ、部品の数と範囲の縦横比から決める（マスが正方形に近くなる数）。 */
export function gridCols(n: number, w: number, h: number, cols?: number | null): number {
  if (n <= 0) return 1;
  if (cols && cols > 0) return Math.min(Math.round(cols), n);
  const c = Math.round(Math.sqrt((n * Math.max(1, w)) / Math.max(1, h)));
  return Math.min(n, Math.max(1, c));
}

/** グリッドのマス（範囲の左上からではなく、area と同じ座標）。読む順番で左上から右へ、下の段へ。 */
export function gridCells(
  n: number,
  area: { x: number; y: number; w: number; h: number },
  cols?: number | null,
  gap = GRID_GAP
): { x: number; y: number; w: number; h: number }[] {
  const c = gridCols(n, area.w, area.h, cols);
  const r = Math.max(1, Math.ceil(n / c));
  const cw = Math.max(10, (area.w - gap * (c - 1)) / c);
  const ch = Math.max(10, (area.h - gap * (r - 1)) / r);
  return Array.from({ length: n }, (_, i) => ({
    x: area.x + (i % c) * (cw + gap),
    y: area.y + Math.floor(i / c) * (ch + gap),
    w: cw,
    h: ch,
  }));
}
