import { useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { highlightCode, markdownToHtml } from "../media/richText";
import type { RichKind } from "../media/richKind";
import "katex/dist/katex.min.css";
import "./richText.css";

/** Markdown・プログラムの整形表示（読み取り専用）。白い紙に描く＝Word のプレビューと同じ見た目。 */
export function RichTextView({ text, kind, objId }: { text: string; kind: RichKind; objId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const lang = kind.kind === "code" ? kind.lang : null;
  const html = useMemo(
    () => (lang == null ? markdownToHtml(text) : highlightCode(text, lang)),
    [text, lang]
  );
  // React は、このオブジェクトが毎回新しいと、中身が同じでも HTML を入れ直す。そうなると下で差し替えた
  // 画像も、選んでいた文字も消える（カードを動かす・大きさを変えるだけで起きる）ので、使い回す。
  const inner = useMemo(() => ({ __html: html }), [html]);
  const lineNos = useMemo(
    () => (lang == null ? "" : text.replace(/\n$/, "").split("\n").map((_, i) => i + 1).join("\n")),
    [text, lang]
  );

  // 手元の画像: 名前だけの仮の表示を、読めたものから絵に差し替える。
  useEffect(() => {
    if (!objId) return;
    let alive = true;
    ref.current?.querySelectorAll<HTMLElement>("[data-local]").forEach((el) => {
      const src = el.dataset.local!;
      invoke<string | null>("read_text_image", { id: objId, src }).then(
        (url) => {
          if (!alive) return;
          if (!url) {
            el.title = `画像が見つかりません: ${src}`;
            return;
          }
          const img = document.createElement("img");
          img.alt = el.textContent ?? "";
          img.title = src;
          img.src = url;
          el.replaceWith(img);
        },
        (e) => {
          if (alive) el.title = `画像を見せられません: ${src}\n${e}`;
        }
      );
    });
    return () => {
      alive = false;
    };
  }, [html, objId]);

  // キャンバスはホイールで拡大縮小する。中をスクロールできる時だけ、ホイールをこちらで使う。
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) e.stopPropagation();
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // リンクはアプリの画面を移動させない: 見出しへは中でスクロール、ウェブは既定のブラウザで開く。
  const onLink = (e: React.MouseEvent) => {
    const href = (e.target as HTMLElement).closest("a")?.getAttribute("href");
    if (href == null) return;
    e.preventDefault();
    if (e.type !== "click") return;
    if (href.startsWith("#")) {
      let name = href.slice(1);
      try {
        name = decodeURIComponent(name);
      } catch {
        /* そのままの名前で探す */
      }
      const to = Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-anchor]") ?? []).find(
        (h) => h.dataset.anchor === name
      );
      if (to) ref.current!.scrollTop = to.offsetTop - 8;
    } else if (/^(https?|mailto):/i.test(href)) {
      openUrl(href).catch((err) => console.error("openUrl failed", href, err));
    }
  };

  return (
    <div
      ref={ref}
      data-panel-nodrag
      className={`tx-rich ${lang == null ? "tx-md" : "tx-source"}`}
      onClick={onLink}
      onAuxClick={onLink}
    >
      {lang == null ? (
        <div dangerouslySetInnerHTML={inner} />
      ) : (
        <>
          <pre className="tx-lines" aria-hidden>{lineNos}</pre>
          <pre><code dangerouslySetInnerHTML={inner} /></pre>
        </>
      )}
    </div>
  );
}
