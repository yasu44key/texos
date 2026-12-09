// 段階4: 図形の中の映像・音声の部品。
// - 映像: ふだんは止まった1コマ（#t=0.1）。枠・はめ方・トリミングは画像と同じ計算（imagePlacement）。
//   「自動で再生」を入れると、見えている間だけ音なしで繰り返し再生する。
// - 音声: 名前と再生の様子を出す板。
// - 操作（live）: 選んで「再生・操作」にした時だけ、本物の再生の操作（controls）を出す。
// - 見えているものだけ再生: 画面から外れたら止める（映像も音声も）。止まったものは自動では戻さない
//   （「自動で再生」の映像だけ、また見えたら再生する）。
// 再生の位置を保つため、<video>・<audio> は、止まった表示でも操作でも同じ要素を使い続ける。
import { useEffect, useRef, useState } from "react";
import { Music, Play } from "lucide-react";
import { imagePlacement, type MediaData } from "./content";
import { useMediaSrc } from "../media/mediaSrc";

type Rect = { x: number; y: number; w: number; h: number };

/** 要素が画面に見えているか（キャンバスの拡大縮小・移動も込み）。 */
function useVisible(ref: React.RefObject<HTMLElement | null>): boolean {
  const [vis, setVis] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => setVis(es.some((e) => e.isIntersecting)), { threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return vis;
}

/** 再生中か（再生・一時停止・終わりで変わる）。 */
function usePlaying(ref: React.RefObject<HTMLMediaElement | null>, src: string | null): boolean {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const m = ref.current;
    if (!m) return;
    const on = () => setPlaying(!m.paused && !m.ended);
    m.addEventListener("play", on);
    m.addEventListener("pause", on);
    m.addEventListener("ended", on);
    on();
    return () => {
      m.removeEventListener("play", on);
      m.removeEventListener("pause", on);
      m.removeEventListener("ended", on);
    };
  }, [ref, src]);
  return playing;
}

/** 見えている間だけ再生する（自動で再生は見えたら始める。外れたらどれも止める）。 */
function useVisiblePlayback(
  boxRef: React.RefObject<HTMLElement | null>,
  mediaRef: React.RefObject<HTMLMediaElement | null>,
  src: string | null,
  autoplay: boolean
) {
  const visible = useVisible(boxRef);
  useEffect(() => {
    const m = mediaRef.current;
    if (!m || !src) return;
    if (!visible) {
      if (!m.paused) m.pause();
    } else if (autoplay && m.paused) {
      m.muted = true;
      void m.play().catch(() => undefined);
    }
  }, [visible, autoplay, src, mediaRef]);
}

const badge: React.CSSProperties = {
  position: "absolute",
  left: 6,
  bottom: 6,
  width: 22,
  height: 22,
  borderRadius: "50%",
  background: "rgba(0,0,0,0.55)",
  color: "#fff",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  pointerEvents: "none",
};

function Missing({ text, title }: { text: string; title?: string }) {
  return (
    <div
      title={title}
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 11,
        color: "var(--card-text, #d0d8e8)",
        opacity: 0.6,
        border: "1px dashed currentColor",
        boxSizing: "border-box",
        textAlign: "center",
        padding: 4,
      }}
    >
      {text}
    </div>
  );
}

/** 枠（w×h）の中に映像を描く。live なら枠いっぱいに本物の再生の操作を出す（トリミングは効かない）。 */
export function VideoBody({ d, w, h, live = false }: { d: MediaData; w: number; h: number; live?: boolean }) {
  const { src, failed } = useMediaSrc(d.blob, d.ext);
  const boxRef = useRef<HTMLDivElement>(null);
  const vRef = useRef<HTMLVideoElement>(null);
  const [broken, setBroken] = useState(false);
  useVisiblePlayback(boxRef, vRef, src, d.autoplay && !live);
  const playing = usePlaying(vRef, src);
  // 自動で再生を切ったら止める（音なし・繰り返しも外す）。
  const prevAuto = useRef(d.autoplay);
  useEffect(() => {
    const v = vRef.current;
    if (prevAuto.current && !d.autoplay && v) {
      v.pause();
      v.loop = false;
      v.muted = false;
    }
    prevAuto.current = d.autoplay;
  }, [d.autoplay]);
  const p = imagePlacement(d, w, h);
  const r: Rect = live ? { x: 0, y: 0, w, h } : p.img;
  return (
    <div ref={boxRef} style={{ position: "absolute", inset: 0, overflow: "hidden", background: live ? "#000" : undefined }}>
      {failed || broken ? (
        <Missing text="この映像は再生できません" title={failed ?? d.name} />
      ) : src ? (
        <video
          ref={vRef}
          src={`${src}#t=0.1`}
          preload="metadata"
          playsInline
          loop={d.autoplay || undefined}
          muted={d.autoplay || undefined}
          controls={live}
          onError={() => setBroken(true)}
          onMouseDown={live ? (e) => e.stopPropagation() : undefined}
          style={{
            position: "absolute",
            left: r.x,
            top: r.y,
            width: r.w,
            height: r.h,
            maxWidth: "none",
            objectFit: live ? "contain" : "fill",
            background: "#000",
            pointerEvents: live ? "auto" : "none",
          }}
        />
      ) : (
        <Missing text="読み込み中…" />
      )}
      {!live && !playing && !failed && !broken && (
        <div style={badge}>
          <Play size={12} fill="currentColor" />
        </div>
      )}
    </div>
  );
}

/** トリミング中の元の全体（映像の1コマ）。 */
export function VideoPicture({ d, rect }: { d: MediaData; rect: Rect }) {
  const { src } = useMediaSrc(d.blob, d.ext);
  if (!src) return null;
  return (
    <video
      src={`${src}#t=0.1`}
      preload="metadata"
      muted
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        maxWidth: "none",
        objectFit: "fill",
        pointerEvents: "none",
      }}
    />
  );
}

const fmtTime = (t: number) => {
  if (!isFinite(t) || t < 0) return "";
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

/** 枠（w×h）の中に音声の板を描く。live なら本物の再生の操作を出す。 */
export function AudioBody({ d, h, live = false }: { d: MediaData; w: number; h: number; live?: boolean }) {
  const { src, failed } = useMediaSrc(d.blob, d.ext);
  const boxRef = useRef<HTMLDivElement>(null);
  const aRef = useRef<HTMLAudioElement>(null);
  const [broken, setBroken] = useState(false);
  const [time, setTime] = useState<{ cur: number; dur: number }>({ cur: 0, dur: NaN });
  useVisiblePlayback(boxRef, aRef, src, false);
  const playing = usePlaying(aRef, src);
  const small = h < 44;
  return (
    <div
      ref={boxRef}
      style={{
        position: "absolute",
        inset: 0,
        borderRadius: 8,
        background: "color-mix(in srgb, var(--card-bg, #1e2430) 85%, transparent)",
        border: "1px solid color-mix(in srgb, var(--card-text, #d0d8e8) 25%, transparent)",
        color: "var(--card-text, #d0d8e8)",
        fontFamily: "sans-serif",
        fontSize: 11,
        boxSizing: "border-box",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: small ? "0 8px" : "4px 8px",
        gap: 2,
      }}
    >
      {(!live || h >= 72) && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span style={{ flex: "0 0 auto", display: "flex", color: playing ? "var(--accent, #4a90d9)" : undefined }}>
            {playing ? <Play size={14} fill="currentColor" /> : <Music size={14} />}
          </span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: "1 1 auto" }} title={d.name}>
            {d.name || "音声"}
          </span>
          <span style={{ flex: "0 0 auto", opacity: 0.7 }}>
            {failed || broken ? "再生できません" : playing ? `${fmtTime(time.cur)} / ${fmtTime(time.dur)}` : fmtTime(time.dur)}
          </span>
        </div>
      )}
      {src && !failed && (
        <audio
          ref={aRef}
          src={src}
          preload="metadata"
          controls={live}
          onError={() => setBroken(true)}
          onLoadedMetadata={(e) => setTime({ cur: 0, dur: e.currentTarget.duration })}
          onTimeUpdate={(e) => setTime({ cur: e.currentTarget.currentTime, dur: e.currentTarget.duration })}
          onMouseDown={live ? (e) => e.stopPropagation() : undefined}
          style={{ width: "100%", height: Math.min(40, Math.max(24, h - (h >= 72 ? 26 : 8))), display: live ? "block" : "none", pointerEvents: "auto" }}
        />
      )}
    </div>
  );
}
