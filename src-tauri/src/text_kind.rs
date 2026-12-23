// 文章やソースコードの中身を見て、ふさわしい拡張子を選ぶ。
// 使う所: コードブロック抽出（言語名の無いブロック）と、クリップボードからの貼り付け（最初に選んでおく種類）。
// 外れても困らないよう、はっきりした特徴があるときだけ決め、迷ったら txt にする。

use regex::Regex;

/// 特徴の行（正規表現・行頭は ^ で書く）と点数。合計が 2 点以上で、いちばん高いものを採る。
const MARKS: &[(&str, &[(&str, u32)])] = &[
    ("cs", &[(r"^\s*using System(\.\w+)*;", 3), (r"^\s*namespace [\w.]+\s*[;{]?\s*$", 1), (r"\bConsole\.(Write|Read)", 2)]),
    ("java", &[(r"^\s*import (static )?javax?\.", 3), (r"\bpublic static void main\s*\(\s*(final )?String", 3), (r"\bSystem\.(out|err)\.print", 3), (r"^\s*public (final |abstract )?(class|interface|enum) \w+", 2)]),
    ("cpp", &[(r"^\s*#\s*include\s*<(iostream|vector|string|map|memory|algorithm|fstream|sstream|thread|array|set|utility|functional)>", 4), (r"\bstd::", 3), (r"^\s*using namespace \w+;", 3), (r"^\s*template\s*<", 3), (r"^\s*#\s*include\s*[<\x22]", 1)]),
    ("c", &[(r"^\s*#\s*include\s*[<\x22]", 3), (r"^\s*(int|void) main\s*\(", 2), (r"^\s*#\s*(define|ifdef|ifndef|pragma)\b", 1), (r"\bprintf\s*\(", 1)]),
    ("rs", &[(r"^\s*(pub(\(\w+\))? )?(async )?fn \w+.*(\{|->)", 2), (r"\blet mut \w", 2), (r"\bprintln!\s*\(", 2), (r"^\s*use (std|crate|super)::", 3), (r"^\s*#\[\w+", 1), (r"^\s*impl(<.*>)? \w", 2)]),
    ("go", &[(r"^package \w+\s*$", 3), (r"^func (\(\w+ \*?\w+\) )?\w+\(", 2), (r"\bfmt\.\w+\(", 2), (r":=", 1)]),
    ("kt", &[(r"^\s*(\w+ )*fun \w+\s*\(.*(\{|=)", 3), (r"^\s*va[lr] \w+(\s*:\s*\w+)?\s*=", 1), (r"^\s*data class ", 3)]),
    ("swift", &[(r"^import (Foundation|SwiftUI|UIKit)\s*$", 4), (r"^\s*func \w+\(.*\)\s*(->\s*\w+\s*)?\{", 2), (r"\bguard let\b|\bif let\b", 1)]),
    ("py", &[(r"^\s*(async )?def \w+\s*\(.*\).*:\s*(#.*)?$", 3), (r"^\s*class \w+(\(.*\))?:\s*$", 3), (r"^\s*from [\w.]+ import [\w*(]", 3), (r"^import \w[\w.]*( as \w+)?(, *\w[\w.]*)*\s*$", 2), (r"^if __name__ ==", 4), (r"^\s*(if|elif|for|while|with|try|except|else)\b.*:\s*$", 1), (r"^\s*print\s*\(.*\)\s*$", 2)]),
    ("rb", &[(r"^\s*def [\w.?!]+(\(.*\)|\s+\w.*)?\s*$", 1), (r"^\s*end\s*$", 1), (r"^require(_relative)? ['\x22]", 3), (r"^\s*puts\b", 2), (r"\bdo \|\w", 2)]),
    ("lua", &[(r"^\s*local (function )?\w+", 3), (r"^\s*(function|if|for)\b.*(\)|then|do)\s*$", 1), (r"^\s*end\)?\s*$", 1)]),
    ("ts", &[(r"^\s*(export )?interface \w+.*\{", 3), (r"^\s*(export )?type \w+(<.*>)?\s*=", 3), (r"[\w)]\??:\s*(string|number|boolean|void|any|unknown)\b(\[\])?\s*[,;)={]", 3), (r"^\s*import type ", 3), (r"^\s*(export )?(const|let|function|class) ", 1)]),
    ("js", &[(r"^\s*(export )?(default )?(async )?function\b.*\{", 2), (r"^\s*(export )?(const|let|var) [\w{\[].*=", 2), (r"\bconsole\.\w+\(", 2), (r"^\s*import .* from ['\x22]", 3), (r"\brequire\(['\x22]", 2), (r"=>", 1), (r"\bdocument\.\w+", 2)]),
    ("ps1", &[(r"\b(Get|Set|New|Remove|Write|Start|Stop|Test|Import|Export|Select|Where|ForEach|Invoke|Add|Out|Copy|Move)-[A-Z]\w+", 2), (r"^\s*\$\w+(:\w+)?\s*=", 1), (r"^\s*param\s*\(", 2)]),
    ("bat", &[(r"(?i)^\s*@echo (off|on)\s*$", 4), (r"(?i)^\s*rem\s", 1), (r"(?i)^\s*set (/a |/p )?\x22?\w+=", 2), (r"(?i)^\s*(goto|setlocal|pause)\b", 1), (r"%~?\w+%?", 1)]),
    ("sql", &[(r"(?i)^\s*create (or replace )?(temp(orary)? )?(table|view|index|function|database)\b", 3), (r"(?i)^\s*select\b.+", 1), (r"(?i)(^|\s)from\s+[\w.\x22`\[]+(\s+(as\s+)?\w+)?\s*(;|$|where|join|order|group|limit|inner|left)", 1), (r"(?i)^\s*insert into\b", 3), (r"(?i)^\s*update \S+ set\b", 3), (r"(?i)^\s*delete from\b", 3), (r"(?i)^\s*(where|group by|order by|(left |inner )?join)\b", 1)]),
    ("css", &[(r"^\s*[.#@:*\w][^{}();=]*\{\s*$", 1), (r"^\s*[\w-]+\s*:\s*[^;{}]+;\s*$", 1), (r"^\s*[.#:*\w][^{}();=]*\{\s*[\w-]+\s*:[^{}]+\}\s*$", 2), (r"^\s*@(media|import|font-face|keyframes)\b", 3)]),
    ("sh", &[(r"^\s*(\$ )?(sudo|apt|apt-get|npm|npx|pip3?|git|curl|wget|chmod|mkdir|docker|brew|cargo|echo|export|source|cd) [\w./~$\x22'-]", 2), (r"^\s*(if|while) \[\[? ", 3), (r"^\s*(fi|done|esac)\s*$", 2), (r"^\s*for \w+ in .*; *do", 3), (r"^[A-Z_]+=\S*$", 1)]),
];

/// 中身から拡張子（点なし）を選ぶ。分からなければ "txt"。
pub(crate) fn guess_ext(text: &str) -> &'static str {
    let t = text.trim_start_matches('\u{feff}').trim();
    if t.is_empty() {
        return "txt";
    }
    let first = t.lines().next().unwrap_or("").trim();
    if first.starts_with("#!") {
        for (k, e) in [("python", "py"), ("node", "js"), ("ruby", "rb"), ("perl", "pl"), ("php", "php"), ("pwsh", "ps1"), ("lua", "lua"), ("sh", "sh")] {
            if first.contains(k) {
                return e;
            }
        }
    }
    // 長い貼り付けでも待たせないよう、頭の部分だけを見る（JSON は全体で確かめる）。
    let lines: Vec<&str> = t.lines().filter(|l| !l.trim().is_empty()).take(300).collect();
    let low: String = t.chars().take(2000).collect::<String>().to_lowercase();
    if low.starts_with("<?php") {
        return "php";
    }
    if low.starts_with("<svg") || (low.starts_with("<?xml") && low.contains("<svg")) {
        return "svg";
    }
    if low.starts_with("<?xml") {
        return "xml";
    }
    if low.starts_with("<!doctype html") || low.starts_with("<html") {
        return "html";
    }
    if low.starts_with('<') && t.ends_with('>') && low.contains("</") {
        let html = Regex::new(r"^<(!--|head|body|div|p|h[1-6]|table|ul|ol|span|a|section|main|form|style|script|nav|header|footer|button|article)\b").unwrap();
        return if html.is_match(&low) || low.starts_with("<!--") { "html" } else { "xml" };
    }
    if t.starts_with(['{', '[']) && serde_json::from_str::<serde::de::IgnoredAny>(t).is_ok() {
        return "json";
    }
    if first.starts_with("diff --git ") || (first.starts_with("--- ") && t.lines().nth(1).is_some_and(|l| l.starts_with("+++ "))) {
        return "diff";
    }
    // Markdown の囲い（```）があるなら、中のコードではなく文書として扱う。
    if lines.iter().any(|l| l.trim_start().starts_with("```")) {
        return "md";
    }
    let mut best = ("txt", 0);
    for (ext, marks) in MARKS {
        let n: u32 = marks
            .iter()
            .filter_map(|(re, n)| {
                let re = Regex::new(re).ok()?;
                // 同じ特徴は2回まで数える（1行だけの偶然と、繰り返しを区別する）。
                Some(n * lines.iter().filter(|l| re.is_match(l)).take(2).count() as u32)
            })
            .sum();
        if n > best.1 {
            best = (ext, n);
        }
    }
    if best.1 >= 2 {
        return best.0;
    }
    if let Some(e) = table(&lines) {
        return e;
    }
    let hits = |re: &str| {
        let re = Regex::new(re).unwrap();
        lines.iter().filter(|l| re.is_match(l)).count()
    };
    let (heads, rows) = (hits(r"^#{1,6} \S"), hits(r"^\s*\|?\s*:?-{3,}:?\s*\|"));
    if hits(r"^\s*\[\[?[\w.\x22 -]+\]\]?\s*$") > 0 && hits(r"^\s*[\w.\x22-]+\s*=") > 0 {
        // 値の書き方で見分ける: TOML の文字列は必ず引用符が付く。
        let bare = hits(r"^\s*[\w.-]+\s*=\s*([^\s\x22'\[{\dtf+-]|[tf]\w*[^\w\s])");
        return if bare == 0 { "toml" } else { "ini" };
    }
    if rows > 0 || heads >= 2 || (heads == 1 && lines[0].starts_with('#')) || hits(r"\[[^\]]+\]\(https?://") > 0 || hits(r"\*\*[^*\s][^*]*\*\*") > 0 {
        return "md";
    }
    let keys = hits(r"^\s*(- )?[A-Za-z_][\w.-]*:(\s|$)");
    if keys >= 2 && keys + hits(r"^\s*(- |#|---)") >= lines.len() {
        return "yaml";
    }
    if lines.len() >= 2 && hits(r"^\s*([-*+] |\d+\. )") * 2 > lines.len() {
        return "md";
    }
    "txt"
}

/// 表（どの行も区切りの数が同じ）なら csv / tsv。
fn table(lines: &[&str]) -> Option<&'static str> {
    if lines.len() < 2 {
        return None;
    }
    for (sep, ext) in [('\t', "tsv"), (',', "csv")] {
        let count = |l: &str| {
            let mut quoted = false;
            l.chars()
                .filter(|c| {
                    if *c == '"' {
                        quoted = !quoted;
                    }
                    *c == sep && !quoted
                })
                .count()
        };
        let n = count(lines[0]);
        // 「, 」で続き、句点で終わる英文は表にしない。
        let prose = sep == ',' && lines.iter().any(|l| l.contains(", ")) && lines.iter().any(|l| l.trim_end().ends_with(['.', '!', '?']));
        if n > 0 && !prose && lines.iter().all(|l| count(l) == n) {
            return Some(ext);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::guess_ext;

    #[test]
    fn guesses_from_contents() {
        for (want, text) in [
            ("py", "import os\n\nfor f in os.listdir('.'):\n    print(f)"),
            ("py", "print(\"hello\")"),
            ("py", "# 合計を出す\ndef add(a, b):\n    return a + b"),
            ("py", "#!/usr/bin/env python3\nx = 1"),
            ("c", "#include <stdio.h>\nint main(void) {\n  printf(\"hi\\n\");\n  return 0;\n}"),
            ("cpp", "#include <iostream>\nint main() { std::cout << 1; }"),
            ("java", "public class Main {\n  public static void main(String[] args) {\n    System.out.println(1);\n  }\n}"),
            ("cs", "using System;\nclass P { static void Main() { Console.WriteLine(1); } }"),
            ("rs", "fn main() {\n    let mut x = 1;\n    println!(\"{x}\");\n}"),
            ("go", "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(1)\n}"),
            ("kt", "fun main() {\n    val x = 1\n    println(x)\n}"),
            ("js", "const a = [1, 2];\na.forEach((x) => console.log(x));"),
            ("ts", "interface User {\n  name: string;\n}\nconst u: User = { name: 'a' };"),
            ("rb", "def hi(name)\n  puts \"hi #{name}\"\nend"),
            ("ps1", "$files = Get-ChildItem -Path C:\\\nWrite-Host $files.Count"),
            ("bat", "@echo off\nset X=1\necho %X%"),
            ("sh", "#!/bin/bash\necho hi"),
            ("sh", "npm install\nnpm run dev"),
            ("sql", "SELECT name, age\nFROM users\nWHERE age > 20;"),
            ("css", "body {\n  margin: 0;\n  color: red;\n}"),
            ("html", "<!DOCTYPE html>\n<html><body></body></html>"),
            ("html", "<div class=\"a\">\n  <p>x</p>\n</div>"),
            ("xml", "<?xml version=\"1.0\"?>\n<a><b/></a>"),
            ("svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"><path/></svg>"),
            ("json", "{\n  \"a\": [1, 2]\n}"),
            ("toml", "[package]\nname = \"x\"\nversion = \"1\""),
            ("ini", "[main]\nname = taro\npath = C:\\x"),
            ("yaml", "name: test\non:\n  push:\n    branches: main"),
            ("diff", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b"),
            ("csv", "品名,在庫\nペン,12\nノート,64"),
            ("csv", "name, age\ntaro, 20"),
            ("tsv", "a\tb\n1\t2"),
            ("md", "# 見出し\n\n本文です。"),
            ("md", "| a | b |\n|---|---|\n| 1 | 2 |"),
            ("md", "- りんご\n- みかん\n- ぶどう"),
            ("md", "次のコードです。\n```python\nprint(1)\n```"),
        ] {
            assert_eq!(guess_ext(text), want, "{text}");
        }
    }

    /// ふつうの文章を、コードや表と取り違えない。
    #[test]
    fn plain_text_stays_txt() {
        for text in [
            "",
            "  \n ",
            "明日の打ち合わせは10時からです。\n資料を持ってきてください。",
            "Dear Sam,\nThank you for the update, I will reply soon.",
            "I went to the shop, then home.\nIt was cold, but fine.",
            "Select a file from the list and press OK.",
            "To: 田中\n件名の話ですが、来週でお願いします。",
            "時刻 10:30\n場所 会議室A",
            "{これは JSON ではない}",
            "C:\\Users\\a\\b.txt",
            "Let me know if you are free: I am.",
        ] {
            assert_eq!(guess_ext(text), "txt", "{text}");
        }
    }
}
