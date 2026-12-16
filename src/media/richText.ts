// テキストを整形して見せるための中身を作る部分（見た目は src/objects/RichTextView.tsx）。
// - Markdown: markdown-it（見出し・表・箇条書き・チェックリスト・コード）＋ KaTeX（数式）＋ highlight.js（色分け）。
// - プログラム: highlight.js で色分け。
// 重いので、整形表示を開いた時だけ読み込む（RichTextView ごと lazy）。
//
// 安全: できた HTML はアプリの画面に直接入り、そこからは Tauri のコマンドを呼べてしまう。
// そのため本文中の生の HTML は通さない（html: false ＝文字として見せる。<br> だけ改行にする）。
// KaTeX も trust: false（\href や \htmlClass などを使わせない）。
import createMarkdownIt, { type MarkdownIt } from "markdown-it";
import cjkFriendly from "markdown-it-cjk-friendly";
import katex from "katex";
import hljs from "highlight.js/lib/common";
import dos from "highlight.js/lib/languages/dos";
import haskell from "highlight.js/lib/languages/haskell";
import latex from "highlight.js/lib/languages/latex";
import powershell from "highlight.js/lib/languages/powershell";

hljs.registerLanguage("dos", dos);
hljs.registerLanguage("haskell", haskell);
hljs.registerLanguage("latex", latex);
hljs.registerLanguage("powershell", powershell);

/** これより長いコードは色分けしない（開くのに時間がかかるため。文字はそのまま見せる）。 */
const HIGHLIGHT_MAX = 300_000;

const md: MarkdownIt = createMarkdownIt({
  html: false,
  linkify: true,
  // AI の答えやメモは1行ごとの改行に意味があることが多いので、改行をそのまま見せる。
  breaks: true,
});
// 「**「重要」**です」のように、太字の記号が日本語の括弧や句読点に接していても効くようにする。
md.use(cjkFriendly);
// 「README.md」のようなファイル名を、URL と取り違えてリンクにしない（https:// 付きだけ）。
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

const esc = md.utils.escapeHtml;

// --- コード ------------------------------------------------------------------

/** 色分けした HTML。知らない言語・長すぎるものは、文字のまま（エスケープして）返す。 */
export function highlightCode(code: string, lang: string): string {
  if (lang && code.length <= HIGHLIGHT_MAX && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch (e) {
      console.error("highlight failed", lang, e);
    }
  }
  return esc(code);
}

const codeBlock = (code: string, lang: string) =>
  `<div class="tx-code">${lang ? `<span class="tx-code-lang">${esc(lang)}</span>` : ""}` +
  `<pre><code>${highlightCode(code, lang.toLowerCase())}</code></pre></div>\n`;

md.renderer.rules.fence = (tokens, i) => {
  const t = tokens[i];
  const lang = md.utils.unescapeAll(t.info).trim().split(/[\s{:]/)[0];
  return lang.toLowerCase() === "math" ? mathHtml(t.content, true) : codeBlock(t.content, lang);
};
md.renderer.rules.code_block = (tokens, i) => codeBlock(tokens[i].content, "");

// --- 数式 --------------------------------------------------------------------
// $…$ と \(…\) は文中、$$…$$ と \[…\] と ```math は別行立て。

function mathHtml(tex: string, display: boolean): string {
  let html: string;
  try {
    // 書き間違いは例外にせず、元の式を赤字で見せる。
    html = katex.renderToString(tex.trim(), {
      displayMode: display,
      throwOnError: false,
      trust: false,
      strict: "ignore",
      maxSize: 50,
    });
  } catch (e) {
    html = `<code title="${esc(String(e))}">${esc(tex)}</code>`;
  }
  // 段落の中にも入るので、div ではなく span（CSS で別行立てにする）。
  return display ? `<span class="tx-math">${html}</span>\n` : html;
}

md.inline.ruler.before("escape", "math_inline", (state, silent) => {
  const { src, pos } = state;
  let open: string;
  let close: string;
  if (src.startsWith("$$", pos)) open = close = "$$";
  else if (src[pos] === "$") open = close = "$";
  else if (src.startsWith("\\(", pos)) (open = "\\("), (close = "\\)");
  else if (src.startsWith("\\[", pos)) (open = "\\["), (close = "\\]");
  else return false;

  const from = pos + open.length;
  let end = src.indexOf(close, from);
  // 閉じの前の \ が奇数個なら、閉じではなく「\$」という文字。
  while (end > 0 && close[0] === "$" && /(^|[^\\])(\\\\)*\\$/.test(src.slice(from, end))) end = src.indexOf(close, end + 1);
  if (end < 0 || end + close.length > state.posMax) return false;
  const tex = src.slice(from, end);
  if (!tex.trim()) return false;
  // 「$5 と $10」のような金額を数式にしない（pandoc と同じ決まり）:
  // 開きの直後・閉じの直前は空白でなく、閉じの直後は数字でない。
  if (open === "$" && (/^\s|\s$/.test(tex) || /^\d/.test(src.slice(end + 1)))) return false;
  if (!silent) {
    const t = state.push("math", "", 0);
    t.content = tex;
    t.meta = { display: open === "$$" || open === "\\[" };
  }
  state.pos = end + close.length;
  return true;
});

md.block.ruler.before(
  "fence",
  "math_block",
  (state, startLine, endLine, silent) => {
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const lineAt = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]).trimEnd();
    const first = lineAt(startLine);
    const open = first.slice(0, 2);
    if (open !== "$$" && open !== "\\[") return false;
    const close = open === "$$" ? "$$" : "\\]";

    const body: string[] = [];
    let line = startLine;
    let text = first.slice(2);
    for (;;) {
      const at = text.indexOf(close);
      if (at >= 0) {
        // 閉じの後ろに文が続くものは、文中の式として読む。
        if (text.slice(at + 2).trim()) return false;
        body.push(text.slice(0, at));
        break;
      }
      body.push(text);
      line++;
      // 閉じが無いまま終わる・引用や箇条書きの外へ出るものは、数式ではない。
      if (line >= endLine || (state.sCount[line] < state.blkIndent && !state.isEmpty(line))) return false;
      text = lineAt(line);
    }
    if (!body.join("").trim()) return false;
    if (silent) return true;
    const t = state.push("math", "", 0);
    t.block = true;
    t.content = body.join("\n");
    t.meta = { display: true };
    t.map = [startLine, line + 1];
    state.line = line + 1;
    return true;
  },
  { alt: ["paragraph", "blockquote", "list"] }
);
md.renderer.rules.math = (tokens, i) => mathHtml(tokens[i].content, !!tokens[i].meta?.display);

// --- 細かい見せ方 -------------------------------------------------------------

// 表のマスの中の改行によく使われる <br> だけは効かせる（ほかの HTML は文字のまま）。
md.inline.ruler.before("autolink", "br_tag", (state, silent) => {
  const m = /^<br\s*\/?>/i.exec(state.src.slice(state.pos, state.pos + 12));
  if (!m) return false;
  if (!silent) state.push("hardbreak", "br", 0);
  state.pos += m[0].length;
  return true;
});

// 横に長い表は、表だけを横スクロールできるようにする。
md.renderer.rules.table_open = () => `<div class="tx-table"><table>\n`;
md.renderer.rules.table_close = () => `</table></div>\n`;

// 「![図](画像 (2).png)」のように、空白の入ったファイル名を < > で囲まずに書いたものも画像として読む。
// Markdown の決まりでは画像にならない書き方なので、標準の読み方（image）で読めなかった時だけ試す。
// 後ろの文まで飲み込まないよう、画像の拡張子で終わり、かっこの対が合うものに限る。
const LOOSE_IMAGE =
  /!\[([^\]\n]*)\]\([ \t]*((?:[^()<>\n]|\([^()<>\n]*\))+?\.(?:png|jpe?g|gif|webp|bmp|svg|avif))(?:[ \t]+"([^"\n]*)")?[ \t]*\)/iy;
md.inline.ruler.after("image", "loose_image", (state, silent) => {
  if (state.src[state.pos] !== "!") return false;
  LOOSE_IMAGE.lastIndex = state.pos;
  const m = LOOSE_IMAGE.exec(state.src);
  if (!m || state.pos + m[0].length > state.posMax || /^(https?|data|file):/i.test(m[2])) return false;
  if (!silent) {
    const t = state.push("image", "img", 0);
    // 書かれたままの名前なので、あとで場所として解釈される文字（# と、単独の %）は守っておく。
    t.attrs = [["src", m[2].replace(/%(?![0-9a-f]{2})/gi, "%25").replace(/#/g, "%23")], ["alt", ""]];
    t.content = m[1];
    const alt = new state.Token("text", "", 0);
    alt.content = m[1];
    t.children = [alt];
  }
  state.pos += m[0].length;
  return true;
});

// 画像: ウェブの絵と埋め込み（data:）だけ見せる。手元のファイルは、まず名前だけ出しておき、
// RichTextView が data-local の場所から読んで絵に差し替える（見つからなければ名前のまま）。
md.renderer.rules.image = (tokens, i, options, env, self) => {
  const t = tokens[i];
  const src = String(t.attrGet("src") ?? "");
  const alt = self.renderInlineAsText(t.children ?? [], options, env);
  if (/^(https?:|data:image\/)/i.test(src))
    return `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer">`;
  let local = src.replace(/[?#].*$/, "");
  try {
    local = decodeURIComponent(local);
  } catch {
    /* 「100%.png」のような名前はそのまま使う */
  }
  return `<span class="tx-img-missing" data-local="${esc(local)}" title="${esc(local)}">［画像: ${esc(alt || local)}］</span>`;
};

/** 見出しへのリンク（目次）の名前。GitHub と同じ作り方（小文字・記号を除く・空白は -）。 */
const slugOf = (s: string) =>
  s.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "").replace(/ /g, "-");

md.core.ruler.push("texos_marks", (state) => {
  const used = new Map<string, number>();
  const ts = state.tokens;
  ts.forEach((t, i) => {
    // id はキャンバスに並ぶほかのカードとぶつかるので、data 属性に入れてカードの中だけで探す。
    if (t.type === "heading_open") {
      const text = (ts[i + 1].children ?? []).map((c) => (c.type === "text" || c.type === "code_inline" ? c.content : "")).join("");
      const slug = slugOf(text);
      const n = used.get(slug) ?? 0;
      used.set(slug, n + 1);
      t.attrSet("data-anchor", n ? `${slug}-${n}` : slug);
    }
    // チェックリスト「- [ ] 」「- [x] 」。
    if (t.type === "inline" && ts[i - 2]?.type === "list_item_open") {
      const head = t.children?.[0];
      const m = head?.type === "text" ? /^\[([ xX])\]\s+/.exec(head.content) : null;
      if (head && m) {
        head.content = head.content.slice(m[0].length);
        const box = new state.Token("task_box", "", 0);
        box.meta = { done: m[1] !== " " };
        t.children!.unshift(box);
        ts[i - 2].attrJoin("class", "tx-task");
      }
    }
  });
});
md.renderer.rules.task_box = (tokens, i) =>
  `<input type="checkbox" disabled${tokens[i].meta?.done ? " checked" : ""}> `;

/** Markdown を HTML にする。 */
export function markdownToHtml(src: string): string {
  // 先頭の「--- … ---」（題名やタグなどの付帯情報）は、罫線や見出しと取り違えるので分けて見せる。
  const front = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (front && /^[\w-]+[ \t]*:/m.test(front[1]))
    return codeBlock(front[1], "yaml") + md.render(src.slice(front[0].length));
  return md.render(src);
}
