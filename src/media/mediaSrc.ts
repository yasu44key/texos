// 段階4: 映像・音声を再生するための URL を読む部分（部品の見た目からは切り離す）。
// 中身は CAS のハッシュで決まるので、覚えておく。カードの映像は docSrc.ts の useCardViewSrc。
import { useEffect, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";

/** 図形の中に映像・音声の部品として入れられる形式（Rust の VIDEO_EXTS・AUDIO_EXTS と同じ）。 */
export const VIDEO_EXTS = ["mp4", "m4v", "webm", "mov", "ogv"];
export const AUDIO_EXTS = ["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus", "weba"];
export const MEDIA_EXTS = [...VIDEO_EXTS, ...AUDIO_EXTS];

const fileCache = new Map<string, Promise<string>>();

/** 再生用のファイルの URL（asset プロトコル）。 */
export function loadMediaSrc(blob: string, ext: string): Promise<string> {
  const key = `${blob}|${ext}`;
  let p = fileCache.get(key);
  if (!p) {
    p = invoke<string>("get_shape_media_file", { blob, ext }).then((path) => convertFileSrc(path));
    p.catch(() => fileCache.delete(key));
    fileCache.set(key, p);
  }
  return p;
}

export function useMediaSrc(blob: string, ext: string): { src: string | null; failed: string | null } {
  const key = blob ? `${blob}|${ext}` : null;
  const [st, setSt] = useState<{ key: string | null; src: string | null; failed: string | null }>({
    key: null,
    src: null,
    failed: null,
  });
  useEffect(() => {
    if (!key) return;
    let alive = true;
    loadMediaSrc(blob, ext).then(
      (src) => alive && setSt({ key, src, failed: null }),
      (e) => alive && setSt({ key, src: null, failed: String(e) })
    );
    return () => {
      alive = false;
    };
  }, [key, blob, ext]);
  return st.key === key ? st : { src: null, failed: null };
}

/**
 * 映像の大きさを読む（入れる時の枠の縦横比に使う）。WebView で再生できない形式なら失敗する。
 * 長く待たない（8 秒）。
 */
export function probeVideoSize(src: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const done = (f: () => void) => {
      window.clearTimeout(timer);
      v.removeAttribute("src");
      v.load();
      f();
    };
    const timer = window.setTimeout(() => done(() => reject(new Error("映像の情報を読めませんでした"))), 8000);
    v.onloadedmetadata = () =>
      done(() =>
        v.videoWidth > 0 && v.videoHeight > 0
          ? resolve({ w: v.videoWidth, h: v.videoHeight })
          : reject(new Error("映像の大きさが分かりません"))
      );
    v.onerror = () => done(() => reject(new Error("この映像は再生できない形式です")));
    v.src = src;
  });
}
