// 段階3.5: 図形の中の文書の部品（PDF・Word・Excel・PowerPoint など）。
// - ふだん: 止まった絵で見せる（PDF はページの絵、docx・表計算は HTML を紙の大きさに描いたもの）。
//   枠・はめ方・トリミングは画像の部品と同じ計算（imagePlacement）。
// - 中を見る（live）: 本物の表示にする。PDF は WebView の PDF ビューア、HTML はスクロールできる紙。
//   キャンバスの拡大縮小の中で PDF ビューアをいつも動かすと重いので、選んで「中を見る」にした時だけ。
import { useEffect, useRef, useState } from "react";
import { imagePlacement, type DocData } from "./content";
import { useDocFileSrc, useDocHtml, useDocPage } from "../media/docSrc";

type Rect = { x: number; y: number; w: number; h: number };

const paperStyle: React.CSSProperties = {
  background: "#fff",
  color: "#111",
  fontFamily: "sans-serif",
  fontSize: 13,
  lineHeight: 1.5,
};

/**
 * キャンバスの倍率（--canvas-scale）を 2 倍刻みで返す（1 未満は 1）。寄って見た時に、ページの絵を
 * 細かく作り直すため。刻みが変わった時だけ描き直す。
 */
function useCanvasZoomStep(ref: React.RefObject<HTMLElement | null>): number {
  const [step, setStep] = useState(1);
  useEffect(() => {
    const layer = ref.current?.closest<HTMLElement>("[data-canvas-layer]");
    if (!layer) return;
    const read = () => {
      const v = parseFloat(layer.style.getPropertyValue("--canvas-scale")) || 1;
      setStep(v <= 1 ? 1 : 2 ** Math.ceil(Math.log2(v)));
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(layer, { attributes: true, attributeFilter: ["style"] });
    return () => mo.disconnect();
  }, [ref]);
  return step;
}

/** 文書のページ全体を rect（枠の左上から）に描く。トリミングの外側の薄い絵にも使う。 */
export function DocPicture({ d, rect }: { d: DocData; rect: Rect }) {
  const isPdf = d.view === "pdf";
  const boxRef = useRef<HTMLDivElement>(null);
  const zoom = useCanvasZoomStep(boxRef);
  const pg = useDocPage(isPdf ? d.blob : "", d.ext, d.page, rect.w * zoom);
  const html = useDocHtml(d.blob, d.ext, !isPdf);
  const box: React.CSSProperties = {
    position: "absolute",
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
    pointerEvents: "none",
    userSelect: "none",
  };
  // 倍率を読むための目印（キャンバスの層を探す起点）。
  const marker = <div ref={boxRef} style={{ display: "none" }} />;
  return (
    <>
      {marker}
      <DocPictureBody d={d} box={box} rect={rect} pg={pg} html={html} />
    </>
  );
}

function DocPictureBody({
  d, box, rect, pg, html,
}: {
  d: DocData;
  box: React.CSSProperties;
  rect: Rect;
  pg: ReturnType<typeof useDocPage>;
  html: ReturnType<typeof useDocHtml>;
}) {
  const isPdf = d.view === "pdf";
  const failed = isPdf ? pg.failed : html.failed;
  if (failed) return <Placeholder style={box} text="文書を見せられません" title={failed} />;
  if (isPdf) {
    return pg.value ? (
      <img src={pg.value.src} alt={d.name} draggable={false} style={{ ...box, maxWidth: "none", background: "#fff" }} />
    ) : (
      <Placeholder style={box} text={d.ext === "pdf" ? "読み込み中…" : "変換中…"} />
    );
  }
  if (html.value == null) return <Placeholder style={box} text="読み込み中…" />;
  // HTML は iw×ih の紙に描いてから、枠の大きさへ縮める（縦横の倍率は別々に効く）。
  return (
    <div style={{ ...box, overflow: "hidden" }}>
      <div
        style={{
          ...paperStyle,
          width: d.iw,
          height: d.ih,
          padding: 14,
          boxSizing: "border-box",
          overflow: "hidden",
          transform: `scale(${rect.w / d.iw}, ${rect.h / d.ih})`,
          transformOrigin: "0 0",
        }}
        dangerouslySetInnerHTML={{ __html: html.value }}
      />
    </div>
  );
}

function Placeholder({ style, text, title }: { style: React.CSSProperties; text: string; title?: string }) {
  return (
    <div
      title={title}
      style={{
        ...style,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 11,
        color: "var(--card-text, #d0d8e8)",
        opacity: 0.6,
        border: "1px dashed currentColor",
        boxSizing: "border-box",
      }}
    >
      {text}
    </div>
  );
}

/** 枠（w×h）の中に文書を描く。live なら本物の表示（枠いっぱい・トリミングは効かない）。 */
export function DocBody({ d, w, h, live = false, showPage = false }: { d: DocData; w: number; h: number; live?: boolean; showPage?: boolean }) {
  if (live) return <DocLive d={d} w={w} h={h} />;
  const p = imagePlacement(d, w, h);
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <DocPicture d={d} rect={p.img} />
      {showPage && d.view === "pdf" && d.pages > 1 && (
        <div
          style={{
            position: "absolute",
            right: 4,
            bottom: 4,
            padding: "1px 6px",
            borderRadius: 4,
            background: "rgba(0,0,0,0.55)",
            color: "#fff",
            fontSize: 10,
            fontFamily: "sans-serif",
            pointerEvents: "none",
          }}
        >
          {d.page} / {d.pages}
        </div>
      )}
    </div>
  );
}

function DocLive({ d, w, h }: { d: DocData; w: number; h: number }) {
  const isPdf = d.view === "pdf";
  const file = useDocFileSrc(d.blob, d.ext, isPdf);
  const html = useDocHtml(d.blob, d.ext, !isPdf);
  // キャンバスはホイールで拡大縮小する。中のスクロールはキャンバスへ流さない。
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const stop = (e: WheelEvent) => e.stopPropagation();
    el.addEventListener("wheel", stop, { passive: true });
    return () => el.removeEventListener("wheel", stop);
  }, [html.value]);
  const box: React.CSSProperties = { position: "absolute", left: 0, top: 0, width: w, height: h };
  const failed = isPdf ? file.failed : html.failed;
  if (failed) return <Placeholder style={box} text="文書を見せられません" title={failed} />;
  if (isPdf) {
    return file.value ? (
      <iframe
        src={`${file.value}#page=${d.page}`}
        title={d.name}
        style={{ ...box, border: "none", background: "#fff", pointerEvents: "auto" }}
      />
    ) : (
      <Placeholder style={box} text="読み込み中…" />
    );
  }
  if (html.value == null) return <Placeholder style={box} text="読み込み中…" />;
  return (
    <div
      ref={scrollRef}
      onMouseDown={(e) => e.stopPropagation()}
      style={{ ...box, ...paperStyle, overflow: "auto", pointerEvents: "auto", cursor: "auto", userSelect: "text" }}
    >
      {/* 紙の幅（iw）を枠の幅に合わせて縮める。 */}
      <div style={{ width: d.iw, padding: 14, boxSizing: "border-box", zoom: w / d.iw }} dangerouslySetInnerHTML={{ __html: html.value }} />
    </div>
  );
}
