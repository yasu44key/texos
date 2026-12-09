// 文書を見せるための中身を読む部分（パネルや部品の見た目からは切り離す）。段階3.5。
// - カードのプレビュー（DocPreview・MediaPreview）: カードの id から読む。
// - 図形の中の文書の部品: CAS のハッシュから読む（get_shape_doc_page・get_shape_doc_file）。
// 見せ方は2つ:
// - PDF（Office は LibreOffice で PDF にしたもの）: ふだんはページの絵、中を見る時だけ本物のビューア。
// - docx・表計算: mammoth・SheetJS で HTML にする（ページは無い）。
import { useEffect, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";

/** HTML にして見せる形式（DocPreview の第1階層と同じ）。 */
export const DOC_HTML_EXTS = ["docx", "xlsx", "xls", "ods", "csv", "tsv"];
/** LibreOffice で PDF にしてから見せる形式。 */
export const DOC_OFFICE_EXTS = ["pptx", "ppt", "odp", "doc", "odt", "rtf"];
/** 図形の中に文書の部品として入れられる形式。 */
export const DOC_EXTS = ["pdf", ...DOC_HTML_EXTS, ...DOC_OFFICE_EXTS];

export function extOf(path: string): string {
  const m = /\.([^.\\/]+)$/.exec(path);
  return m ? m[1].toLowerCase() : "";
}

/** docx → mammoth、表計算 → SheetJS（先頭のシート）で HTML にする。重いので使う時に読み込む。 */
export async function officeToHtml(buf: ArrayBuffer, ext: string): Promise<string> {
  if (ext === "docx") {
    const mammoth = (await import("mammoth")).default;
    const res = await mammoth.convertToHtml({ arrayBuffer: buf });
    return res.value || "<p>（空のドキュメント）</p>";
  }
  const XLSX = await import("xlsx");
  const wb = XLSX.read(new Uint8Array(buf), { type: "array" });
  const first = wb.SheetNames[0];
  return first ? XLSX.utils.sheet_to_html(wb.Sheets[first]) : "<p>（シートがありません）</p>";
}

// --- カードのプレビュー用（カードの中身は変わりうるので覚えない） --------------------

/** カードの中身を HTML にする（docx・表計算）。 */
export async function loadCardDocHtml(objId: string, ext: string): Promise<string> {
  const dataUrl = await invoke<string>("get_media_data_url", { id: objId });
  const buf = await (await fetch(dataUrl)).arrayBuffer();
  return officeToHtml(buf, ext);
}

/** カードの PDF・映像を asset プロトコルで見せる URL（materialize_view）。 */
export function useCardViewSrc(objId: string): { src: string | null; failed: boolean } {
  const [st, setSt] = useState<{ id: string; src: string | null; failed: boolean }>({ id: "", src: null, failed: false });
  useEffect(() => {
    let alive = true;
    invoke<string>("materialize_view", { id: objId }).then(
      (path) => alive && setSt({ id: objId, src: convertFileSrc(path), failed: false }),
      (e) => {
        console.error("materialize_view failed", objId, e);
        if (alive) setSt({ id: objId, src: null, failed: true });
      }
    );
    return () => {
      alive = false;
    };
  }, [objId]);
  return st.id === objId ? st : { src: null, failed: false };
}

// --- 図形の中の文書の部品用（中身はハッシュで決まるので、覚えておく） ----------------

export interface DocPageInfo {
  /** 絵の URL（asset プロトコル）。 */
  src: string;
  /** ページの大きさ（px）と、全部のページ数。 */
  w: number;
  h: number;
  pages: number;
}

const pageCache = new Map<string, Promise<DocPageInfo>>();
const htmlCache = new Map<string, Promise<string>>();
const fileCache = new Map<string, Promise<string>>();

function remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key);
  if (!p) {
    p = load();
    p.catch(() => cache.delete(key)); // 失敗は覚えない（次に見た時にもう一度読む）
    cache.set(key, p);
  }
  return p;
}

/** 絵の幅（DIP）を 400 刻みにそろえる（Rust 側と同じ。拡大縮小のたびに作り直さない）。 */
export function pageWidthBucket(shownW: number): number {
  const w = Math.min(3200, Math.max(400, Math.round(shownW * 1.5)));
  return Math.ceil(w / 400) * 400;
}

/** page ページ目の絵（wd は pageWidthBucket でそろえた幅）。 */
export function loadDocPage(blob: string, ext: string, page: number, wd = 1200): Promise<DocPageInfo> {
  return remember(pageCache, `${blob}|${ext}|${page}|${wd}`, async () => {
    const r = await invoke<{ path: string; w: number; h: number; pages: number }>("get_shape_doc_page", {
      blob,
      ext,
      page,
      width: wd,
    });
    return { src: convertFileSrc(r.path), w: r.w, h: r.h, pages: r.pages };
  });
}

/** 中を見る時の本物の表示（PDF）か、HTML にする元のファイルのパス。 */
export function loadDocFile(blob: string, ext: string): Promise<string> {
  return remember(fileCache, `${blob}|${ext}`, () => invoke<string>("get_shape_doc_file", { blob, ext }));
}

export function loadDocHtml(blob: string, ext: string): Promise<string> {
  return remember(htmlCache, `${blob}|${ext}`, async () => {
    const path = await loadDocFile(blob, ext);
    const buf = await (await fetch(convertFileSrc(path))).arrayBuffer();
    return officeToHtml(buf, ext);
  });
}

/**
 * 読み込みを待つ。key が変わっても、次が届くまでは前の値を見せる（ページの絵の大きさが
 * 変わるたびに「読み込み中」へちらつかない）。
 */
function useLoaded<T>(key: string | null, load: () => Promise<T>): { value: T | null; failed: string | null } {
  const [st, setSt] = useState<{ key: string | null; value: T | null; failed: string | null }>({
    key: null,
    value: null,
    failed: null,
  });
  useEffect(() => {
    if (!key) return;
    let alive = true;
    load().then(
      (value) => alive && setSt({ key, value, failed: null }),
      (e) => alive && setSt({ key, value: null, failed: String(e) })
    );
    return () => {
      alive = false;
    };
    // load は key で決まる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return key ? st : { value: null, failed: null };
}

/** 文書の部品のページの絵。width は見せる幅の目安（px）。 */
export function useDocPage(blob: string, ext: string, page: number, width: number) {
  const wd = pageWidthBucket(width);
  const key = blob ? `${blob}|${ext}|${page}|${wd}` : null;
  return useLoaded(key, () => loadDocPage(blob, ext, page, wd));
}

/** 文書の部品を HTML にしたもの（docx・表計算）。 */
export function useDocHtml(blob: string, ext: string, enabled = true) {
  return useLoaded(enabled && blob ? `${blob}|${ext}` : null, () => loadDocHtml(blob, ext));
}

/** 文書の部品の本物の表示の URL（PDF）。enabled の時だけ読む。 */
export function useDocFileSrc(blob: string, ext: string, enabled: boolean) {
  const r = useLoaded(enabled && blob ? `${blob}|${ext}` : null, () =>
    loadDocFile(blob, ext).then((p) => convertFileSrc(p))
  );
  return r;
}
