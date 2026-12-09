// 図形の表現力 段階1 §5.1: 図形の文字で使う TipTap の拡張の一覧。
// 編集部品（ShapeTextEditor）と表示（generateHTML）が必ず同じ一覧を使うこと。
// 違うと、保存した文章を正しく描けない。
import { generateHTML, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle, FontFamily, FontSize, Color } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";

export const SHAPE_TEXT_EXTENSIONS: Extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2] },
    // 段階1で使わないもの（§5.1）。
    codeBlock: false,
    code: false,
    horizontalRule: false,
    link: false,
    dropcursor: false,
  }),
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  // 段階2 §9: 文字単位の書式（フォント・大きさ・色・蛍光ペン）。
  TextStyle,
  FontFamily,
  FontSize,
  Color,
  Highlight.configure({ multicolor: true }),
];

// 段階2: 編集タブで選べる文字の大きさ（px）。
export const SHAPE_FONT_SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48];

// 段階2: 蛍光ペンの色（暗い図形の上でも文字が読める、半透明の色）。
export const SHAPE_HIGHLIGHTS: [string, string][] = [
  ["黄", "rgba(255, 224, 102, 0.45)"],
  ["緑", "rgba(105, 219, 124, 0.40)"],
  ["青", "rgba(116, 192, 252, 0.40)"],
  ["ピンク", "rgba(255, 138, 190, 0.40)"],
];

// 段階2: 行間（部品ごと）。
export const SHAPE_LINE_HEIGHTS: [string, number][] = [
  ["狭い", 1.2],
  ["ふつう", 1.45],
  ["広い", 1.8],
  ["とても広い", 2.2],
];

const htmlCache = new Map<string, string>();

/** 保存した文章 JSON を HTML にする（ふだんの表示。編集部品は作らない）。 */
export function docToHtml(doc: unknown): string {
  const key = JSON.stringify(doc);
  let html = htmlCache.get(key);
  if (html === undefined) {
    try {
      html = generateHTML(doc as Parameters<typeof generateHTML>[0], SHAPE_TEXT_EXTENSIONS);
    } catch {
      html = "";
    }
    if (htmlCache.size > 500) htmlCache.clear();
    htmlCache.set(key, html);
  }
  return html;
}
