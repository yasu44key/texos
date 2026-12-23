// --- 内蔵カードの台帳（src/catalog/builtins.json）------------------------------------------
// docs/V2.4_スキルカードと台帳_構想_2026-12-23.md §3。
// 内蔵カードの「事実」（出力の種類・集約するか・出力なしか・MCP で作れるか・記録での表示名）を
// 1か所から読む。振る舞い（run_builtin・execute_node）はコードのまま。
// フロント（src/catalog.ts）と Python（texos_flow.py・texos_dryrun.py）も同じ JSON を読む。

use serde::Deserialize;
use std::sync::OnceLock;

/// 台帳の本体（ビルド時に埋め込む）。construct.rs がコンストラクタの作業場へ書き出すのにも使う。
pub(crate) const BUILTINS_JSON: &str = include_str!("../../src/catalog/builtins.json");

#[derive(Debug, Deserialize)]
pub(crate) struct Output {
    /// 出力の MIME。`null`＝静的には不明（下流の型チェックをしない）。
    #[serde(default)]
    pub mime: Option<String>,
    /// 実体の拡張子（目安。実際の拡張子は実行時に振る舞いが決める）。
    #[serde(default)]
    #[allow(dead_code)]
    pub ext: Option<String>,
    /// 設定のキーで出力が変わる（`"format"`＝img_convert）。ルールは output_mime に置く。
    #[serde(default)]
    pub by: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct Mcp {
    /// MCP の create_card / update_card で扱えるか（副作用がプロジェクト内に閉じるものだけ）。
    #[serde(default)]
    pub creatable: bool,
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
pub(crate) struct Builtin {
    pub name: String,
    pub title: String,
    /// 実行の記録（trace）での表示名。無ければ「内蔵:<name>」。
    #[serde(default)]
    pub trace_name: Option<String>,
    pub group: String,
    /// 作用の区分: pure / project / web / local_ai / generate / device。
    pub effect: String,
    pub output: Output,
    /// 全入力を集めて1回で実行する（text_concat など）。
    #[serde(default)]
    pub aggregate: bool,
    /// 成功しても出力カードを作らない（読み上げ・会話へ送る・新規カードを登録）。
    #[serde(default)]
    pub no_output: bool,
    #[serde(default)]
    pub mcp: Mcp,
    /// 設定画面の項目（BuiltinFilterDialog.tsx が読む。専用画面のカードには無い）。
    #[serde(default)]
    pub dialog: Option<serde_json::Value>,
    /// コンストラクタの指南の1行分。無いカードはコンストラクタに組ませない。
    #[serde(default)]
    pub guide: Option<Guide>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Guide {
    /// guide_groups の name。
    pub group: String,
    /// 指南に書く説明（`name`（設定キー・ひとこと））。無ければ他のカードの行で一緒に説明済み。
    #[serde(default)]
    pub text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GuideGroup {
    name: String,
    /// 分類の行の後ろに足す注意（使い方の組み合わせなど）。
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Catalog {
    builtins: Vec<Builtin>,
    #[serde(default)]
    guide_groups: Vec<GuideGroup>,
}

fn catalog() -> &'static Catalog {
    static C: OnceLock<Catalog> = OnceLock::new();
    // 埋め込みの JSON が壊れていたらビルドの直後のテストで落ちる（catalog_parses）。
    C.get_or_init(|| serde_json::from_str(BUILTINS_JSON).expect("src/catalog/builtins.json を読めません"))
}

pub(crate) fn all() -> &'static [Builtin] {
    &catalog().builtins
}

pub(crate) fn get(name: &str) -> Option<&'static Builtin> {
    all().iter().find(|b| b.name == name)
}

/// 全入力を集めて1回で実行する builtin か。
pub(crate) fn is_aggregate(name: &str) -> bool {
    get(name).is_some_and(|b| b.aggregate)
}

/// 成功しても出力カードを作らない builtin か。
pub(crate) fn is_no_output(name: &str) -> bool {
    get(name).is_some_and(|b| b.no_output)
}

/// MCP から作れる・設定を変えられる builtin か。
pub(crate) fn mcp_creatable(name: &str) -> bool {
    get(name).is_some_and(|b| b.mcp.creatable)
}

/// MCP から作れる builtin の名前（台帳の順）。
pub(crate) fn mcp_creatable_names() -> Vec<&'static str> {
    all().iter().filter(|b| b.mcp.creatable).map(|b| b.name.as_str()).collect()
}

/// 出力の MIME を静的に推定する（front の src/catalog.ts filterOutputMime と同じ規則）。
/// `format` は spec.format（img_convert の出力形式）。
pub(crate) fn output_mime(name: &str, format: Option<&str>) -> Option<String> {
    let b = get(name)?;
    match b.output.by.as_deref() {
        Some("format") => {
            let f = format.unwrap_or("png").to_lowercase();
            Some(if f == "jpg" || f == "jpeg" { "image/jpeg".into() } else { format!("image/{f}") })
        }
        _ => b.output.mime.clone(),
    }
}

// --- TexoS 自身の道具（src/catalog/texos_tools.json・V2.4 段階0d）-------------------------------

/// 道具の台帳の本体。MCP の口（scripts/texos_mcp.py）も同じファイルを読む。
pub(crate) const TOOLS_JSON: &str = include_str!("../../src/catalog/texos_tools.json");

fn tools_catalog() -> &'static serde_json::Value {
    static T: OnceLock<serde_json::Value> = OnceLock::new();
    T.get_or_init(|| {
        let mut v: serde_json::Value =
            serde_json::from_str(TOOLS_JSON).expect("src/catalog/texos_tools.json を読めません");
        // 説明文の {mcp_builtins} を、内蔵カードの台帳の mcp.creatable の名前で埋める。
        let names = mcp_creatable_names().join(", ");
        for t in v["tools"].as_array_mut().into_iter().flatten() {
            if let Some(d) = t["description"].as_str().filter(|d| d.contains("{mcp_builtins}")) {
                t["description"] = d.replace("{mcp_builtins}", &names).into();
            }
        }
        v
    })
}

/// 道具の一覧（MCP の tools/list と同じ形＋TexoS だけが使う `_texos`）。
pub(crate) fn texos_tools() -> &'static [serde_json::Value] {
    tools_catalog()["tools"].as_array().map(|a| a.as_slice()).unwrap_or(&[])
}

/// TexoS の中の AI（スキルカードをつないだ AI カード）へ渡す前提の文。
pub(crate) fn inside_instructions() -> &'static str {
    tools_catalog()["inside_instructions"].as_str().unwrap_or("")
}

/// 道具の作用: read（読むだけ）/ write（プロジェクトを変える）/ run（実行する）。知らない道具は None。
pub(crate) fn tool_effect(name: &str) -> Option<&'static str> {
    texos_tools().iter().find(|t| t["name"] == name).and_then(|t| t["_texos"]["effect"].as_str())
}

/// コンストラクタの指南（python/construct_guide.md）で、内蔵カードの一覧を差し込む印。
pub(crate) const GUIDE_PLACEHOLDER: &str =
    "<!-- texos:builtin-guide 台帳 src/catalog/builtins.json の guide から TexoS が差し込む（construct.rs） -->";

/// 指南の「builtin の name」の節の中身（分類ごとに1行・説明は「・」でつなぐ）。
pub(crate) fn guide_md() -> String {
    let mut lines = Vec::new();
    for g in &catalog().guide_groups {
        let items: Vec<&str> = all()
            .iter()
            .filter_map(|b| b.guide.as_ref().filter(|x| x.group == g.name).and_then(|x| x.text.as_deref()))
            .collect();
        if items.is_empty() {
            continue;
        }
        let mut line = format!("- {}: {}", g.name, items.join("・"));
        if let Some(n) = &g.note {
            line.push_str("。\n  ");
            line.push_str(n);
        }
        lines.push(line);
    }
    lines.join("\n")
}

/// 指南の印を台帳から作った一覧に差し替える。
pub(crate) fn fill_guide(guide: &str) -> String {
    guide.replace(GUIDE_PLACEHOLDER, &guide_md())
}

/// 実行の記録での表示名（台帳に無ければ None）。
pub(crate) fn trace_name(name: &str) -> Option<&'static str> {
    get(name).and_then(|b| b.trace_name.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn catalog_parses_and_names_are_unique() {
        let mut seen = HashSet::new();
        for b in all() {
            assert!(seen.insert(b.name.as_str()), "台帳に同じ名前が2つ: {}", b.name);
            assert!(!b.title.is_empty(), "{}: title が空", b.name);
            assert!(
                ["pure", "project", "web", "local_ai", "generate", "device"].contains(&b.effect.as_str()),
                "{}: 知らない effect {}",
                b.name,
                b.effect
            );
        }
    }

    /// 台帳へ移す前に preflight.rs・model.ts に書いてあった出力の種類（2026-12-23 の値）。
    #[test]
    fn output_mime_matches_previous_tables() {
        let cases: &[(&str, Option<&str>, Option<&str>)] = &[
            ("text_grep", None, Some("text/plain")),
            ("text_replace", None, Some("text/plain")),
            ("md_codeblock", None, Some("text/plain")),
            ("text_head", None, Some("text/plain")),
            ("text_tail", None, Some("text/plain")),
            ("text_sort", None, Some("text/plain")),
            ("text_count", None, Some("text/plain")),
            ("text_cut", None, Some("text/plain")),
            ("text_convert", None, Some("text/plain")),
            ("text_concat", None, Some("text/plain")),
            ("text_diff", None, Some("text/plain")),
            ("text_paste", None, Some("text/plain")),
            ("ai", None, Some("text/markdown")),
            ("t2i", None, Some("image/png")),
            ("img_resize", None, Some("image/png")),
            ("t23d", None, Some("model/gltf-binary")),
            ("web_fetch", None, None),
            ("web_feed", None, Some("text/markdown")),
            ("web_search", None, Some("text/markdown")),
            ("rag_index", None, Some("text/markdown")),
            ("rag_search", None, Some("text/markdown")),
            ("web_capture", None, Some("image/png")),
            ("to_url", None, Some("text/plain")),
            ("img_convert", None, Some("image/png")),
            ("img_convert", Some("JPG"), Some("image/jpeg")),
            ("img_convert", Some("webp"), Some("image/webp")),
            ("speak", None, None),
            ("tap", None, None),
            ("select", None, None),
            ("agent", None, None),
            ("no_such_builtin", None, None),
        ];
        for (name, fmt, want) in cases {
            assert_eq!(output_mime(name, *fmt).as_deref(), *want, "{name} {fmt:?}");
        }
    }

    #[test]
    fn flags_match_previous_lists() {
        let agg: HashSet<_> = all().iter().filter(|b| b.aggregate).map(|b| b.name.as_str()).collect();
        assert_eq!(agg, HashSet::from(["text_concat", "text_diff", "text_paste"]));
        let none: HashSet<_> = all().iter().filter(|b| b.no_output).map(|b| b.name.as_str()).collect();
        assert_eq!(none, HashSet::from(["speak", "import_new", "voice_send", "skill"]));
        // mcp_bridge.rs の BUILTINS にあった並び（MCP の案内に出る順）。
        let mut mcp = mcp_creatable_names();
        mcp.sort();
        let mut old = vec![
            "text_concat", "text_diff", "text_paste", "text_grep", "text_replace", "text_head", "text_tail",
            "text_sort", "text_count", "text_cut", "text_convert", "md_codeblock", "tap",
        ];
        old.sort();
        assert_eq!(mcp, old);
    }

    /// 台帳の名前が、コードのどこかで振る舞いとして扱われているか（書き忘れの検出）。
    /// 振る舞いのある所: flow.rs（run_builtin / run_builtin_agg / node_kind）・flow_run.rs（execute_node と
    /// eval_filter の手前の分岐）。名前を文字列として含んでいるかで見る。
    #[test]
    fn every_catalog_name_has_behavior_in_code() {
        let src = [include_str!("flow.rs"), include_str!("flow_run.rs")].concat();
        for b in all() {
            let lit = format!("\"{}\"", b.name);
            assert!(src.contains(&lit), "台帳の {} に振る舞いが見つかりません（flow.rs・flow_run.rs）", b.name);
        }
    }

    /// 設定画面の項目（dialog.fields のキーと dialog.fixed のキー）が、FilterSpec の項目か
    /// ＝画面で入れた値を実行の側が読むか（V2.4 段階0b。前は TSX のコメントで「一致させること」と頼むだけだった）。
    #[test]
    fn dialog_keys_are_filter_spec_fields() {
        let src = include_str!("flow.rs");
        let start = src.find("pub struct FilterSpec {").unwrap();
        let body = &src[start..start + src[start..].find("\n}\n").unwrap()];
        let fields: HashSet<&str> = body
            .lines()
            .filter_map(|l| l.trim_start().strip_prefix("pub "))
            .filter_map(|l| l.split_once(':').map(|(k, _)| k.trim().trim_start_matches("r#")))
            .collect();
        assert!(fields.len() > 50, "FilterSpec の項目を {} 件しか読めませんでした", fields.len());
        let mut checked = 0;
        for b in all() {
            let Some(d) = &b.dialog else { continue };
            let mut keys: Vec<&str> = d["fields"]
                .as_array()
                .unwrap_or_else(|| panic!("{}: dialog.fields がありません", b.name))
                .iter()
                .map(|f| f["key"].as_str().unwrap_or_else(|| panic!("{}: key の無い項目", b.name)))
                .collect();
            if let Some(fx) = d["fixed"].as_object() {
                keys.extend(fx.keys().map(|k| k.as_str()));
            }
            for k in keys {
                assert!(fields.contains(k), "台帳の {} の設定画面の {k} を FilterSpec が読みません", b.name);
                checked += 1;
            }
        }
        assert!(checked > 50, "設定画面の項目を {checked} 件しか見ていません");
    }

    /// 指南: 印がちょうど1つあり、差し込んだあとに印が残らず、どのカードの説明も入っていて、
    /// 分類の名前が guide_groups にあるか。
    #[test]
    fn guide_is_filled_from_catalog() {
        let raw = include_str!("../../python/construct_guide.md");
        assert_eq!(raw.matches(GUIDE_PLACEHOLDER).count(), 1, "construct_guide.md に差し込みの印がちょうど1つ要ります");
        let filled = fill_guide(raw);
        assert!(!filled.contains("texos:builtin-guide"));
        let groups: HashSet<&str> = catalog().guide_groups.iter().map(|g| g.name.as_str()).collect();
        let mut n = 0;
        for b in all() {
            let Some(g) = &b.guide else { continue };
            assert!(groups.contains(g.group.as_str()), "{}: 指南の分類 {} が guide_groups にありません", b.name, g.group);
            // text の無いものも、どこかの行で名前が出ていること。
            assert!(filled.contains(&format!("`{}`", b.name)), "指南に {} が出ていません", b.name);
            n += 1;
        }
        assert!(n >= 20, "指南に載せるカードが {n} 件しかありません");
    }

    /// 専用の設定画面を持つカード以外は、台帳に設定画面の項目（dialog）がある。
    #[test]
    fn dialog_exists_unless_own_dialog() {
        const OWN_DIALOG: &[&str] = &["ai", "t2i", "agent", "construct"];
        for b in all() {
            assert_eq!(
                b.dialog.is_some(),
                !OWN_DIALOG.contains(&b.name.as_str()),
                "{}: dialog の有無が違います（専用画面なら OWN_DIALOG へ）",
                b.name
            );
        }
    }

    /// 道具の台帳の名前が mcp_bridge.rs の dispatch のメソッドと1対1か、作用の区分が読み取り専用の印と合うか。
    #[test]
    fn tools_match_mcp_dispatch() {
        let src = include_str!("mcp_bridge.rs");
        let start = src.find("fn dispatch(").unwrap();
        let body = &src[start..];
        let body = &body[body.find("match method {").unwrap()..body.find("        _ => Err(").unwrap()];
        let methods: HashSet<&str> = body
            .lines()
            .filter_map(|l| l.trim_start().strip_prefix('"'))
            .filter_map(|l| l.split_once("\" =>").map(|(n, _)| n))
            .collect();
        let tools: HashSet<&str> = texos_tools().iter().map(|t| t["name"].as_str().unwrap()).collect();
        // ping は MCP の口（texos_mcp.py）が接続を確かめる内部用。道具としては見せない。
        let methods: HashSet<&str> = methods.into_iter().filter(|m| *m != "ping").collect();
        assert!(methods.len() >= 20, "dispatch のメソッドを {} 件しか読めませんでした", methods.len());
        assert_eq!(tools, methods, "道具の台帳と dispatch のメソッドが違います");
        for t in texos_tools() {
            let name = t["name"].as_str().unwrap();
            let effect = t["_texos"]["effect"].as_str().unwrap_or_else(|| panic!("{name}: _texos.effect がありません"));
            assert!(["read", "write", "run"].contains(&effect), "{name}: 知らない effect {effect}");
            let ro = t["annotations"]["readOnlyHint"].as_bool().unwrap_or(false);
            assert_eq!(ro, effect == "read", "{name}: readOnlyHint と effect が合いません");
            assert!(t["inputSchema"]["type"] == "object", "{name}: inputSchema がありません");
            assert!(!t["description"].as_str().unwrap().contains('{'), "{name}: 説明に埋め残しがあります");
        }
        assert_eq!(tool_effect("run_card"), Some("run"));
        assert_eq!(tool_effect("no_such_tool"), None);
    }

    /// 逆向き: run_builtin が知っている名前が台帳にあるか。
    #[test]
    fn every_run_builtin_arm_is_in_catalog() {
        let src = include_str!("flow.rs");
        let mut seen = 0;
        for f in ["pub fn run_builtin(", "pub fn run_builtin_agg("] {
            let start = src.find(f).expect(f);
            let body = &src[start..];
            let body = &body[..body.find("\n}\n").unwrap()];
            for line in body.lines() {
                let t = line.trim_start();
                // 関数の直下の match アーム（8 桁下げ）だけを見る。
                if line.starts_with("        \"") && !line.starts_with("         ") && t.contains("\" =>") {
                    let name = &t[1..t[1..].find('"').unwrap() + 1];
                    assert!(get(name).is_some(), "run_builtin の {name} が台帳にありません");
                    seen += 1;
                }
            }
        }
        // 読み方が崩れて1件も拾えないまま通るのを防ぐ（2026-12-23 時点で 14 アーム）。
        assert!(seen >= 14, "run_builtin のアームを {seen} 件しか読めませんでした");
    }
}
