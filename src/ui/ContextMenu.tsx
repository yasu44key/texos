import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./icons";

export interface MenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  // v1.3.4: ホバー時の丁寧な説明（showHints が false なら出さない）。
  hint?: string;
  // v1.3.4: 区切り線（label/onClick は無視される）。
  divider?: boolean;
  // v1.3.7: 対応するショートカット（"Ctrl+C" 等）。ラベル右に淡色で併記。
  shortcut?: string;
  // v1.4.16: 付箋の色メニュー等でラベル左に出す色スウォッチ（hex）。
  swatch?: string;
  // 図形の表現力 段階1 §7: 形の項目に添える、その形の線画（SVG パス。22x16 の枠に描いたもの）。
  // アイコンの決まりの「意味がわかるものは個別」に当たる（形そのものが意味）。
  shapePath?: string;
  // v1.4.16: クリックしてもメニューを閉じない（連続で試す用。OK項目で閉じる）。
  keepOpen?: boolean;
  // v1.5.12 メニュー再編: 項目の右クリック＝別動作（ユーザーのカード/モジュールの
  // 「名前の編集（カテゴリ移動）」）。未設定の項目では右クリックは何もしない。
  onAltClick?: () => void;
  // 2026-12 アイコン統一: ラベル左の線画アイコン（文字と同じ色）。絵文字はラベルに入れない。
  // ルール: アイコンは「分類（その先にもう1段ある案内）」にだけ付ける。操作・具体項目には付けない。
  icon?: IconName;
  // 2026-12: サブメニュー先頭の小見出し（いまどの分類にいるか）。クリック不可・淡色。
  header?: boolean;
}

// ── 2026-12 メニュー統一: サブメニューの履歴と、自動で付ける小見出し・戻る ──
export interface MenuLevel {
  items: MenuItem[];
  /** このメニューを開いた項目の名前（先頭の小見出し）。トップは無し。 */
  title?: string;
  icon?: IconName;
}
export interface MenuState extends MenuLevel {
  x: number;
  y: number;
  /** 親メニューの列（最後が直近の親）。空ならトップ。 */
  trail: MenuLevel[];
}

export const MENU_BACK_LABEL = "← 戻る";

/** 「カードを置く ...」→「カードを置く」（小見出し用に末尾の … を落とす）。 */
export function menuTitle(label: string): string {
  return label.replace(/\s*(\.\.\.|…)\s*$/, "").trim();
}

/** ✓ の付け替えだけの開き直しを同じメニューとみなすための署名。 */
export function menuSig(items: MenuItem[]): string {
  return items.map((i) => (i.divider ? "-" : i.label.replace(/^(✓ |　)/, ""))).join("\n");
}

/** サブメニューなら先頭に小見出し、最下段に「← 戻る」を足す。トップはそのまま。 */
export function withMenuChrome(m: MenuState, back: () => void): MenuItem[] {
  if (m.trail.length === 0) return m.items;
  const head: MenuItem[] = m.title ? [{ label: m.title, icon: m.icon, header: true, onClick: () => {} }] : [];
  return [
    ...head,
    ...m.items,
    { label: "", divider: true, onClick: () => {} },
    { label: MENU_BACK_LABEL, keepOpen: true, onClick: back },
  ];
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
  /** 項目が選ばれた（onClick の直前）。App がサブメニューの親を覚えるのに使う。 */
  onPick?: (item: MenuItem) => void;
  // v1.3.4: メニュー項目の説明ツールチップを出すか（設定で切替）。
  showHints?: boolean;
}

export function ContextMenu({ x, y, items, onClose, onPick, showHints = true }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  // ホバー中の項目の説明と表示位置（自前ツールチップ）。
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  // v1.3.7 memo①: 画面内に収まるよう、表示後に実寸を測って位置を補正する。
  // 右端/下端で見切れて操作できない問題を解消（サブメニューで高さが変わっても再補正）。
  const [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const PAD = 8;
    let nx = x;
    let ny = y;
    if (x + r.width > window.innerWidth - PAD) nx = Math.max(PAD, window.innerWidth - r.width - PAD);
    if (y + r.height > window.innerHeight - PAD) ny = Math.max(PAD, window.innerHeight - r.height - PAD);
    setPos({ x: nx, y: ny });
  }, [x, y, items]);

  useEffect(() => {
    const onDown = (e: globalThis.MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // capture so it closes before other handlers act
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <>
      <div
        ref={ref}
        style={{
          position: "fixed",
          left: pos.x,
          top: pos.y,
          minWidth: 180,
          background: "var(--menu-bg, #1c2130)",
          border: "1px solid var(--menu-border, #38445e)",
          borderRadius: 8,
          boxShadow: "0 6px 24px #000000aa",
          padding: 4,
          zIndex: 1000,
          fontFamily: "sans-serif",
          fontSize: 13,
          userSelect: "none",
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map((item, i) =>
          item.divider ? (
            <div
              key={i}
              style={{
                height: 1,
                background: "var(--menu-border, #38445e)",
                margin: "4px 8px",
              }}
            />
          ) : item.header ? (
            <div
              key={i}
              style={{
                padding: "5px 12px 3px",
                fontSize: 11,
                color: "var(--menu-dim, #5a6378)",
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              {item.icon && <Icon name={item.icon} size={13} />}
              {item.label}
            </div>
          ) : (
            <div
              key={i}
              onClick={() => {
                if (item.disabled) return;
                if (item.label !== MENU_BACK_LABEL) onPick?.(item);
                item.onClick();
                if (!item.keepOpen) onClose();
              }}
              onContextMenu={(e) => {
                // v1.5.12: 右クリック別動作（onAltClick）。サブメニューを開き直す項目が
                // 多いので、通常クリックと同じく「閉じてから setTimeout で開き直す」流儀。
                e.preventDefault();
                e.stopPropagation();
                if (item.disabled || !item.onAltClick) return;
                item.onAltClick();
                onClose();
              }}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 16,
                padding: "7px 12px",
                borderRadius: 5,
                color: item.disabled
                  ? "var(--menu-dim, #5a6378)"
                  : item.danger
                  ? "var(--menu-danger, #ff7b7b)"
                  : "var(--menu-text, #d6dded)",
                cursor: item.disabled ? "default" : "pointer",
              }}
              onMouseEnter={(e) => {
                if (!item.disabled)
                  (e.currentTarget as HTMLElement).style.background = item.danger
                    ? "var(--menu-danger-bg, #3a2030)"
                    : "var(--menu-hover, #2a3346)";
                if (showHints && item.hint) {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  // 既定はメニューの右側。右端に収まらなければ左側へ。
                  const toRight = r.right + 276 < window.innerWidth;
                  setTip({
                    text: item.hint,
                    x: toRight ? r.right + 8 : Math.max(8, r.left - 268),
                    y: r.top,
                  });
                }
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.background = "transparent";
                setTip(null);
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {item.swatch && (
                  <span
                    style={{
                      width: 13,
                      height: 13,
                      borderRadius: 3,
                      background: item.swatch,
                      border: "1px solid #ffffff40",
                      flex: "0 0 auto",
                    }}
                  />
                )}
                {item.shapePath && (
                  <svg width={22} height={16} viewBox="-1 -1 24 18" style={{ flex: "0 0 auto" }}>
                    <path d={item.shapePath} fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinejoin="round" />
                  </svg>
                )}
                {item.icon && <Icon name={item.icon} size={15} style={{ verticalAlign: "unset" }} />}
                {item.label}
              </span>
              {item.shortcut && (
                <span style={{ color: "var(--menu-dim, #5a6378)", fontSize: 11, whiteSpace: "nowrap" }}>
                  {item.shortcut}
                </span>
              )}
            </div>
          )
        )}
      </div>
      {tip && (
        <div
          style={{
            position: "fixed",
            left: tip.x,
            top: tip.y,
            maxWidth: 260,
            background: "var(--tip-bg, #11151f)",
            border: "1px solid var(--menu-border, #38445e)",
            borderRadius: 6,
            boxShadow: "0 4px 16px #000000aa",
            padding: "7px 10px",
            zIndex: 1001,
            fontFamily: "sans-serif",
            fontSize: 12,
            lineHeight: 1.5,
            color: "var(--tip-text, #aeb8cc)",
            pointerEvents: "none",
          }}
        >
          {tip.text}
        </div>
      )}
    </>
  );
}
