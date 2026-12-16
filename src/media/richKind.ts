// 整形して見せられるテキストかどうか（判定だけ。重い中身は richText.ts）。

/** 拡張子 → highlight.js の言語名。 */
const CODE_LANG = new Map(Object.entries({
  py: "python", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", tsx: "typescript", rs: "rust",
  c: "c", h: "cpp", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", cs: "csharp",
  java: "java", kt: "kotlin", kts: "kotlin", go: "go", rb: "ruby", php: "php", swift: "swift",
  lua: "lua", pl: "perl", r: "r", hs: "haskell", sql: "sql",
  sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", psm1: "powershell", bat: "dos", cmd: "dos",
  html: "xml", htm: "xml", xml: "xml", css: "css", json: "json",
  yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", tex: "latex", diff: "diff", patch: "diff",
}));

export type RichKind = { kind: "markdown" } | { kind: "code"; lang: string };

/** null = 整形表示なし（ただのテキスト）。 */
export function richKindOf(mime: string, ext?: string | null): RichKind | null {
  const e = (ext ?? "").toLowerCase();
  if (e === "md" || e === "markdown" || (!e && mime === "text/markdown")) return { kind: "markdown" };
  const lang = CODE_LANG.get(e);
  return lang ? { kind: "code", lang } : null;
}
