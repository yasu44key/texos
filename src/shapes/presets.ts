// 図形の表現力 段階1（docs/図形の表現力_段階1設計_2026-12-09.md §2）: 形のプリセット。
// shapes.kind = プリセットの id。形は px で作る（0..100 を伸ばす方式だと角丸や円柱の楕円が
// 縦横比で歪むため）。同じ定義から「描くパス」と「当たり判定の多角形」を一緒に作る。

export type Pt = [number, number];
export interface Rect { x: number; y: number; w: number; h: number }

export interface ShapeGeometry {
  /** 塗りと輪郭のパス（閉じた1本）。 */
  d: string;
  /** 線だけの飾り（定義済み処理の縦線・円柱の上の楕円など）。無ければ空。 */
  decor: string;
  /** 当たり判定の多角形（曲線は折れ線にしたもの）。図形の左上からの px。 */
  outline: Pt[];
}

export interface ShapePreset {
  id: string;
  name: string;
  category: "basic" | "flow";
  /** 「向きを変更」を出すか（太矢印）。 */
  rotatable?: boolean;
  defaultSize: [number, number];
  /** 置いた時に中央の文字の部品を最初から入れておくか（フローチャートの部品）。 */
  withText?: boolean;
  /** 中を編集で最初に作る文字を左上から書く（入れ物として使う形）。ほかの形は中央から。 */
  textTopLeft?: boolean;
  /** 線の既定の太さ。 */
  strokeWidth?: number;
  build: (w: number, h: number, rot: number) => ShapeGeometry;
  /** 文字を置ける内側の範囲。 */
  inset: (w: number, h: number) => Rect;
}

// --- パスの組み立て（SVG の d と、当たり判定の点列を同時に作る） ---------------------

const f = (n: number) => (Math.round(n * 100) / 100).toString();

class PathBuilder {
  private parts: string[] = [];
  pts: Pt[] = [];
  private cur: Pt | null = null;
  private sampling: boolean;
  constructor(sampling = true) {
    this.sampling = sampling;
  }
  M(x: number, y: number) {
    this.parts.push(`M${f(x)} ${f(y)}`);
    if (this.sampling) this.pts.push([x, y]);
    this.cur = [x, y];
    return this;
  }
  L(x: number, y: number) {
    if (!this.cur) return this.M(x, y);
    this.parts.push(`L${f(x)} ${f(y)}`);
    if (this.sampling) this.pts.push([x, y]);
    this.cur = [x, y];
    return this;
  }
  C(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
    const [x0, y0] = this.cur ?? [x1, y1];
    this.parts.push(`C${f(x1)} ${f(y1)} ${f(x2)} ${f(y2)} ${f(x)} ${f(y)}`);
    if (this.sampling) {
      const N = 16;
      for (let i = 1; i <= N; i++) {
        const t = i / N, u = 1 - t;
        this.pts.push([
          u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
          u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
        ]);
      }
    }
    this.cur = [x, y];
    return this;
  }
  /** 楕円弧: 中心 (cx,cy)・半径 (rx,ry)・角度 a0→a1（ラジアン。y 下向きなので増える向き＝時計回り）。 */
  E(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number) {
    const sx = cx + rx * Math.cos(a0), sy = cy + ry * Math.sin(a0);
    if (!this.cur) this.M(sx, sy);
    else if (Math.abs(this.cur[0] - sx) > 0.01 || Math.abs(this.cur[1] - sy) > 0.01) this.L(sx, sy);
    // 90° ずつに割って出す（大弧フラグの曖昧さを避ける）。
    const segs = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2) - 1e-9));
    const sweep = a1 > a0 ? 1 : 0;
    for (let i = 1; i <= segs; i++) {
      const a = a0 + ((a1 - a0) * i) / segs;
      this.parts.push(`A${f(rx)} ${f(ry)} 0 0 ${sweep} ${f(cx + rx * Math.cos(a))} ${f(cy + ry * Math.sin(a))}`);
    }
    if (this.sampling) {
      const N = Math.max(4, Math.ceil((Math.abs(a1 - a0) / (Math.PI * 2)) * 64));
      for (let i = 1; i <= N; i++) {
        const a = a0 + ((a1 - a0) * i) / N;
        this.pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
      }
    }
    this.cur = [cx + rx * Math.cos(a1), cy + ry * Math.sin(a1)];
    return this;
  }
  Z() {
    this.parts.push("Z");
    this.cur = null;
    return this;
  }
  get d() {
    return this.parts.join(" ");
  }
}

function poly(points: Pt[]): ShapeGeometry {
  const b = new PathBuilder();
  points.forEach(([x, y], i) => (i === 0 ? b.M(x, y) : b.L(x, y)));
  b.Z();
  return { d: b.d, decor: "", outline: b.pts };
}

function geom(b: PathBuilder, decor = ""): ShapeGeometry {
  return { d: b.d, decor, outline: b.pts };
}

/** 正多角形（星は inner を渡す）を外接枠いっぱいに伸ばす。 */
function regular(w: number, h: number, n: number, startDeg: number, inner?: number): Pt[] {
  const raw: Pt[] = [];
  const count = inner ? n * 2 : n;
  for (let i = 0; i < count; i++) {
    const a = ((startDeg + (360 / count) * i) * Math.PI) / 180;
    const r = inner && i % 2 === 1 ? inner : 1;
    raw.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  const xs = raw.map((p) => p[0]), ys = raw.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  return raw.map(([x, y]) => [((x - minX) / (maxX - minX)) * w, ((y - minY) / (maxY - minY)) * h]);
}

function roundRect(w: number, h: number, r0: number): PathBuilder {
  const r = Math.max(0, Math.min(r0, w / 2, h / 2));
  const b = new PathBuilder();
  const P = Math.PI;
  b.M(r, 0).L(w - r, 0);
  if (r > 0) b.E(w - r, r, r, r, -P / 2, 0);
  b.L(w, h - r);
  if (r > 0) b.E(w - r, h - r, r, r, 0, P / 2);
  b.L(r, h);
  if (r > 0) b.E(r, h - r, r, r, P / 2, P);
  b.L(0, r);
  if (r > 0) b.E(r, r, r, r, P, (3 * P) / 2);
  return b.Z();
}

const pad = (w: number, h: number, px: number, py: number): Rect => ({
  x: w * px,
  y: h * py,
  w: w * (1 - 2 * px),
  h: h * (1 - 2 * py),
});

// --- プリセット ----------------------------------------------------------------

const PI = Math.PI;

export const SHAPE_PRESETS: ShapePreset[] = [
  // 基本の形
  {
    id: "rect",
    textTopLeft: true,
    name: "角丸四角",
    category: "basic",
    defaultSize: [360, 250],
    build: (w, h) => geom(roundRect(w, h, 18)),
    inset: (w, h) => ({ x: 10, y: 8, w: w - 20, h: h - 16 }),
  },
  {
    id: "rect-sharp",
    textTopLeft: true,
    name: "四角",
    category: "basic",
    defaultSize: [360, 250],
    build: (w, h) => poly([[0, 0], [w, 0], [w, h], [0, h]]),
    inset: (w, h) => ({ x: 8, y: 6, w: w - 16, h: h - 12 }),
  },
  {
    id: "ellipse",
    textTopLeft: true,
    name: "楕円",
    category: "basic",
    defaultSize: [360, 250],
    build: (w, h) => geom(new PathBuilder().E(w / 2, h / 2, w / 2, h / 2, 0, 2 * PI).Z()),
    inset: (w, h) => pad(w, h, 0.146, 0.146),
  },
  {
    id: "triangle",
    name: "三角",
    category: "basic",
    defaultSize: [300, 250],
    build: (w, h) => poly([[w / 2, 0], [w, h], [0, h]]),
    inset: (w, h) => ({ x: w * 0.25, y: h * 0.48, w: w * 0.5, h: h * 0.47 }),
  },
  {
    id: "diamond",
    name: "ひし形",
    category: "basic",
    defaultSize: [300, 220],
    build: (w, h) => poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
    inset: (w, h) => pad(w, h, 0.25, 0.25),
  },
  {
    id: "pentagon",
    name: "五角形",
    category: "basic",
    defaultSize: [280, 260],
    build: (w, h) => poly(regular(w, h, 5, -90)),
    inset: (w, h) => pad(w, h, 0.2, 0.22),
  },
  {
    id: "hexagon",
    name: "六角形",
    category: "basic",
    defaultSize: [300, 260],
    build: (w, h) => poly(regular(w, h, 6, 0)),
    inset: (w, h) => pad(w, h, 0.2, 0.12),
  },
  {
    id: "octagon",
    name: "八角形",
    category: "basic",
    defaultSize: [280, 280],
    build: (w, h) => poly(regular(w, h, 8, 22.5)),
    inset: (w, h) => pad(w, h, 0.12, 0.12),
  },
  {
    id: "star",
    name: "星",
    category: "basic",
    defaultSize: [280, 270],
    build: (w, h) => poly(regular(w, h, 5, -90, 0.382)),
    inset: (w, h) => pad(w, h, 0.32, 0.36),
  },
  {
    id: "parallelogram",
    name: "平行四辺形",
    category: "basic",
    defaultSize: [340, 200],
    build: (w, h) => {
      const s = Math.min(w * 0.2, h * 0.6);
      return poly([[s, 0], [w, 0], [w - s, h], [0, h]]);
    },
    inset: (w, h) => {
      const s = Math.min(w * 0.2, h * 0.6);
      return { x: s, y: h * 0.08, w: w - 2 * s, h: h * 0.84 };
    },
  },
  {
    id: "trapezoid",
    name: "台形",
    category: "basic",
    defaultSize: [340, 220],
    build: (w, h) => poly([[w * 0.2, 0], [w * 0.8, 0], [w, h], [0, h]]),
    inset: (w, h) => pad(w, h, 0.2, 0.08),
  },
  {
    id: "arrow",
    name: "太矢印",
    category: "basic",
    rotatable: true,
    defaultSize: [280, 110],
    strokeWidth: 1,
    // v1.4.29 ④ と同じ見た目: 0..100 の矢印を中心 (50,50) で回してから枠へ伸ばす。
    build: (w, h, rot) => {
      const a = (rot * PI) / 180, c = Math.cos(a), s = Math.sin(a);
      const base: Pt[] = [[0, 28], [62, 28], [62, 6], [100, 50], [62, 94], [62, 72], [0, 72]];
      return poly(
        base.map(([x, y]) => {
          const dx = x - 50, dy = y - 50;
          return [((50 + dx * c - dy * s) / 100) * w, ((50 + dx * s + dy * c) / 100) * h];
        })
      );
    },
    inset: (w, h) => pad(w, h, 0.08, 0.3),
  },
  {
    id: "callout",
    name: "吹き出し",
    category: "basic",
    defaultSize: [320, 220],
    build: (w, h) => {
      const bh = h * 0.8;
      const r = Math.min(18, w / 2, bh / 2);
      const b = new PathBuilder();
      b.M(r, 0).L(w - r, 0).E(w - r, r, r, r, -PI / 2, 0).L(w, bh - r).E(w - r, bh - r, r, r, 0, PI / 2);
      b.L(w * 0.36, bh).L(w * 0.14, h).L(w * 0.22, bh);
      b.L(r, bh).E(r, bh - r, r, r, PI / 2, PI).L(0, r).E(r, r, r, r, PI, (3 * PI) / 2).Z();
      return geom(b);
    },
    inset: (w, h) => ({ x: 10, y: 8, w: w - 20, h: h * 0.8 - 16 }),
  },

  // フローチャート（JIS X 0121 / ISO 5807 の名前）
  {
    id: "fc-process",
    name: "処理",
    category: "flow",
    withText: true,
    defaultSize: [200, 100],
    build: (w, h) => poly([[0, 0], [w, 0], [w, h], [0, h]]),
    inset: (w, h) => ({ x: 8, y: 6, w: w - 16, h: h - 12 }),
  },
  {
    id: "fc-decision",
    name: "判断",
    category: "flow",
    withText: true,
    defaultSize: [220, 140],
    build: (w, h) => poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
    inset: (w, h) => pad(w, h, 0.22, 0.22),
  },
  {
    id: "fc-terminal",
    name: "端子",
    category: "flow",
    withText: true,
    defaultSize: [200, 80],
    build: (w, h) => {
      const r = Math.min(h / 2, w / 2);
      const b = new PathBuilder();
      b.M(r, 0).L(w - r, 0).E(w - r, h / 2, r, h / 2, -PI / 2, PI / 2).L(r, h).E(r, h / 2, r, h / 2, PI / 2, (3 * PI) / 2).Z();
      return geom(b);
    },
    inset: (w, h) => {
      const r = Math.min(h / 2, w / 2);
      return { x: r * 0.6, y: h * 0.1, w: w - r * 1.2, h: h * 0.8 };
    },
  },
  {
    id: "fc-data",
    name: "データ",
    category: "flow",
    withText: true,
    defaultSize: [220, 100],
    build: (w, h) => {
      const s = Math.min(w * 0.18, h * 0.6);
      return poly([[s, 0], [w, 0], [w - s, h], [0, h]]);
    },
    inset: (w, h) => {
      const s = Math.min(w * 0.18, h * 0.6);
      return { x: s, y: 6, w: w - 2 * s, h: h - 12 };
    },
  },
  {
    id: "fc-predefined",
    name: "定義済み処理",
    category: "flow",
    withText: true,
    defaultSize: [220, 100],
    build: (w, h) => {
      const g = poly([[0, 0], [w, 0], [w, h], [0, h]]);
      const s = Math.min(w * 0.1, 24);
      g.decor = `M${f(s)} 0 L${f(s)} ${f(h)} M${f(w - s)} 0 L${f(w - s)} ${f(h)}`;
      return g;
    },
    inset: (w, h) => {
      const s = Math.min(w * 0.1, 24);
      return { x: s + 6, y: 6, w: w - 2 * s - 12, h: h - 12 };
    },
  },
  {
    id: "fc-document",
    name: "書類",
    category: "flow",
    withText: true,
    defaultSize: [200, 120],
    build: (w, h) => {
      const y = h * 0.84;
      const b = new PathBuilder();
      b.M(0, 0).L(w, 0).L(w, y).C(w * 0.75, h * 0.66, w * 0.25, h * 1.02, 0, y).Z();
      return geom(b);
    },
    inset: (w, h) => ({ x: 8, y: 6, w: w - 16, h: h * 0.76 - 6 }),
  },
  {
    id: "fc-manual-input",
    name: "手操作入力",
    category: "flow",
    withText: true,
    defaultSize: [200, 110],
    build: (w, h) => poly([[0, h * 0.28], [w, 0], [w, h], [0, h]]),
    inset: (w, h) => ({ x: 8, y: h * 0.3, w: w - 16, h: h * 0.66 }),
  },
  {
    id: "fc-preparation",
    name: "準備",
    category: "flow",
    withText: true,
    defaultSize: [220, 100],
    build: (w, h) => {
      const s = Math.min(w * 0.15, h / 2);
      return poly([[s, 0], [w - s, 0], [w, h / 2], [w - s, h], [s, h], [0, h / 2]]);
    },
    inset: (w, h) => {
      const s = Math.min(w * 0.15, h / 2);
      return { x: s, y: 6, w: w - 2 * s, h: h - 12 };
    },
  },
  {
    id: "fc-database",
    name: "データベース",
    category: "flow",
    withText: true,
    defaultSize: [160, 140],
    build: (w, h) => {
      const ry = Math.min(h * 0.14, w * 0.25);
      const b = new PathBuilder();
      b.M(0, ry).E(w / 2, ry, w / 2, ry, PI, 2 * PI).L(w, h - ry).E(w / 2, h - ry, w / 2, ry, 0, PI).Z();
      const dec = new PathBuilder(false).M(0, ry).E(w / 2, ry, w / 2, ry, PI, 0);
      return geom(b, dec.d);
    },
    inset: (w, h) => {
      const ry = Math.min(h * 0.14, w * 0.25);
      return { x: 8, y: ry * 2 + 2, w: w - 16, h: h - ry * 3 - 4 };
    },
  },
  {
    id: "fc-connector",
    name: "結合子",
    category: "flow",
    withText: true,
    defaultSize: [80, 80],
    build: (w, h) => geom(new PathBuilder().E(w / 2, h / 2, w / 2, h / 2, 0, 2 * PI).Z()),
    inset: (w, h) => pad(w, h, 0.146, 0.146),
  },
  {
    id: "fc-offpage",
    name: "ページ外結合子",
    category: "flow",
    withText: true,
    defaultSize: [100, 110],
    build: (w, h) => poly([[0, 0], [w, 0], [w, h * 0.68], [w / 2, h], [0, h * 0.68]]),
    inset: (w, h) => ({ x: 6, y: 6, w: w - 12, h: h * 0.62 }),
  },
  {
    id: "fc-delay",
    name: "待ち",
    category: "flow",
    withText: true,
    defaultSize: [180, 100],
    build: (w, h) => {
      const rx = Math.min(h / 2, w / 2);
      const b = new PathBuilder();
      b.M(0, 0).L(w - rx, 0).E(w - rx, h / 2, rx, h / 2, -PI / 2, PI / 2).L(0, h).Z();
      return geom(b);
    },
    inset: (w, h) => ({ x: 8, y: 6, w: w - Math.min(h / 2, w / 2) * 0.6 - 12, h: h - 12 }),
  },
  {
    id: "fc-display",
    name: "表示",
    category: "flow",
    withText: true,
    defaultSize: [220, 100],
    build: (w, h) => {
      const s = Math.min(w * 0.16, h * 0.6);
      const rx = Math.min(w * 0.16, h / 2);
      const b = new PathBuilder();
      b.M(0, h / 2).L(s, 0).L(w - rx, 0).E(w - rx, h / 2, rx, h / 2, -PI / 2, PI / 2).L(s, h).Z();
      return geom(b);
    },
    inset: (w, h) => {
      const s = Math.min(w * 0.16, h * 0.6);
      return { x: s, y: 6, w: w - s * 1.6, h: h - 12 };
    },
  },
  {
    id: "fc-manual",
    name: "手作業",
    category: "flow",
    withText: true,
    defaultSize: [200, 100],
    build: (w, h) => poly([[0, 0], [w, 0], [w * 0.8, h], [w * 0.2, h]]),
    inset: (w, h) => pad(w, h, 0.18, 0.08),
  },
  {
    id: "fc-loop-start",
    name: "ループ始端",
    category: "flow",
    withText: true,
    defaultSize: [200, 90],
    build: (w, h) => {
      const c = Math.min(w, h) * 0.25;
      return poly([[c, 0], [w - c, 0], [w, c], [w, h], [0, h], [0, c]]);
    },
    inset: (w, h) => ({ x: 8, y: 6, w: w - 16, h: h - 12 }),
  },
  {
    id: "fc-loop-end",
    name: "ループ終端",
    category: "flow",
    withText: true,
    defaultSize: [200, 90],
    build: (w, h) => {
      const c = Math.min(w, h) * 0.25;
      return poly([[0, 0], [w, 0], [w, h - c], [w - c, h], [c, h], [0, h - c]]);
    },
    inset: (w, h) => ({ x: 8, y: 6, w: w - 16, h: h - 12 }),
  },
];

const BY_ID = new Map(SHAPE_PRESETS.map((p) => [p.id, p]));

/** 知らない kind（新しい版で作った形など）は角丸四角として扱う。 */
export function presetOf(kind: string): ShapePreset {
  return BY_ID.get(kind) ?? BY_ID.get("rect")!;
}

export function isKnownPreset(kind: string): boolean {
  return BY_ID.has(kind);
}

// 同じ形・大きさ・向きの計算を繰り返さない（パン・ドラッグ中に何度も呼ばれる）。
const geomCache = new Map<string, ShapeGeometry>();
export function shapeGeometry(kind: string, w: number, h: number, rot: number): ShapeGeometry {
  const key = `${kind}|${Math.round(w)}|${Math.round(h)}|${rot}`;
  let g = geomCache.get(key);
  if (!g) {
    g = presetOf(kind).build(Math.max(1, w), Math.max(1, h), rot);
    if (geomCache.size > 2000) geomCache.clear();
    geomCache.set(key, g);
  }
  return g;
}
