// 画像を描くための URL を読み込む部分（パネルや部品の見た目からは切り離す）。
// - カードの画像: get_preview（カードの id から。カードのプレビュー用）
// - 図形の中の画像の部品: get_shape_image（CAS のハッシュから）
// 同じものを何度も読まないよう、読み込み中の約束ごと覚えておく。
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Src = { src: string | null; failed: boolean };

const blobCache = new Map<string, Promise<string>>();

export function loadBlobImage(blob: string): Promise<string> {
  let p = blobCache.get(blob);
  if (!p) {
    p = invoke<string>("get_shape_image", { blob, max: 2048 });
    p.catch(() => blobCache.delete(blob)); // 失敗は覚えない（次に開いた時にもう一度読む）
    blobCache.set(blob, p);
  }
  return p;
}

function usePromisedSrc(key: string | null, load: (k: string) => Promise<string>): Src {
  const [st, setSt] = useState<Src & { key: string | null }>({ key: null, src: null, failed: false });
  useEffect(() => {
    if (!key) return;
    let alive = true;
    load(key).then(
      (src) => alive && setSt({ key, src, failed: false }),
      () => alive && setSt({ key, src: null, failed: true })
    );
    return () => {
      alive = false;
    };
  }, [key, load]);
  return st.key === key ? st : { src: null, failed: false };
}

/** 図形の中の画像の部品（CAS のハッシュ）。 */
export function useBlobImage(blob: string | null): Src {
  return usePromisedSrc(blob, loadBlobImage);
}

const loadCardPreview = (id: string) => invoke<string>("get_preview", { id });

/** カードの画像（プレビュー用。カードの中身は変わりうるので覚えない）。 */
export function useCardImage(objId: string): Src {
  return usePromisedSrc(objId, loadCardPreview);
}
