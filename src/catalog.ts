// 内蔵カードの台帳（src/catalog/builtins.json）のフロント側の読み口。
// docs/V2.4_スキルカードと台帳_構想_2026-12-23.md §3。Rust 側は src-tauri/src/catalog.rs。
import raw from "./catalog/builtins.json";

export interface CatalogBuiltin {
  name: string;
  title: string;
  trace_name?: string;
  group: string;
  /** 作用の区分: pure / project / web / local_ai / generate / device。 */
  effect: string;
  output: { mime?: string | null; ext?: string; by?: string };
  /** run_builtin_agg で動く（全入力を集めて1回）。 */
  aggregate?: boolean;
  /** each（既定）/ gather / pass。 */
  inputs?: string;
  no_output?: boolean;
  mcp?: { creatable?: boolean };
  dryrun?: { unsupported?: string };
  /** 設定画面の項目（BuiltinFilterDialog.tsx の BuiltinSchema の形）。専用画面のカードには無い。 */
  dialog?: unknown;
  menu?: CatalogMenu;
}

/** メニュー「カードを置く」の項目。section は分類（ai / gather / text / image / media / control / programs / mine）。 */
export interface CatalogMenu {
  section: string;
  label: string;
  hint?: string;
}

/** オペレーションカード（builtin ではない）の設定画面。 */
export interface CatalogOpCard {
  name: string;
  dialog: unknown;
  menu?: CatalogMenu;
}

const CAT = raw as unknown as { builtins: CatalogBuiltin[]; op_cards: CatalogOpCard[] };
export const CATALOG: CatalogBuiltin[] = CAT.builtins;
export const OP_CARDS: CatalogOpCard[] = CAT.op_cards;

const BY_NAME = new Map(CATALOG.map((b) => [b.name, b]));

export function catalogBuiltin(name: string | undefined | null): CatalogBuiltin | undefined {
  return name ? BY_NAME.get(name) : undefined;
}

/** 出力の MIME を静的に推定する（Rust の catalog::output_mime と同じ規則）。null＝不明。 */
export function builtinOutputMime(name: string | undefined | null, format?: unknown): string | null {
  const b = catalogBuiltin(name);
  if (!b) return null;
  if (b.output.by === "format") {
    const f = String(format ?? "png").toLowerCase();
    return f === "jpg" || f === "jpeg" ? "image/jpeg" : `image/${f}`;
  }
  return b.output.mime ?? null;
}

/** メニューの項目（内蔵カードとオペレーションカード）。 */
const MENU = new Map<string, CatalogMenu>(
  [...CATALOG, ...OP_CARDS].filter((b) => b.menu).map((b) => [b.name, b.menu!]),
);

export function catalogMenu(name: string): CatalogMenu | undefined {
  return MENU.get(name);
}

/** その分類に属するカードの名前（台帳の順）。 */
export function catalogMenuSection(section: string): string[] {
  return [...MENU].filter(([, m]) => m.section === section).map(([n]) => n);
}
