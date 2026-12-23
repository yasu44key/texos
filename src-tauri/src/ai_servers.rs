// --- AI の接続先の台帳（src/catalog/ai_servers.json）---------------------------------------
// docs/V2.4_スキルカードと台帳_構想_2026-12-23.md §3。
// 接続先の「事実」（名前・話し方・既定の URL・既定のモデル・つながらないときの案内）を1か所から読む。
// 実際の話し方（リクエストの組み立て・到達確認）はコードのまま。
// 画面（src/aiServers.ts）と Python（texos_dryrun.py）も同じ JSON を読む。

use serde::Deserialize;
use std::sync::OnceLock;

const JSON: &str = include_str!("../../src/catalog/ai_servers.json");

#[derive(Debug, Deserialize)]
pub(crate) struct Server {
    /// カードの設定 provider に入る名前。
    pub name: String,
    /// "ollama"（/api/chat）/ "openai"（/v1/chat/completions）。
    pub wire: String,
    /// 接続先が空欄のときの URL。
    pub endpoint: String,
    #[serde(default)]
    pub default_model: String,
    /// つながらないときの案内。
    pub connect_hint: String,
    label: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Preset {
    name: String,
    label: String,
    provider: String,
    endpoint: String,
    /// キーが必ず要る。
    #[serde(default)]
    pub auth: bool,
    /// モデル一覧の URL に足す部分（1回で全部もらうため）。
    #[serde(default)]
    pub list_query: String,
    /// 一緒に送る見出し。
    #[serde(default)]
    pub headers: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Deserialize)]
struct Catalog {
    servers: Vec<Server>,
    presets: Vec<Preset>,
}

fn catalog() -> &'static Catalog {
    static C: OnceLock<Catalog> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(JSON).expect("src/catalog/ai_servers.json を読めません"))
}

pub(crate) fn known(provider: &str) -> bool {
    catalog().servers.iter().any(|s| s.name == provider)
}

/// 「ollama / lmstudio / openai」（エラー文用）。
pub(crate) fn names() -> String {
    catalog().servers.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join(" / ")
}

/// 知らない名前は先頭（Ollama）として扱う。
pub(crate) fn server(provider: &str) -> &'static Server {
    let all = &catalog().servers;
    all.iter().find(|s| s.name == provider).unwrap_or(&all[0])
}

/// 実際に使う接続先: 空欄なら既定。貼り付けた完全な URL は、足す前の形へ戻す（tidy）。
pub(crate) fn endpoint_or_default(provider: &str, endpoint: Option<&str>) -> String {
    let e = endpoint.map(str::trim).filter(|e| !e.is_empty()).unwrap_or(&server(provider).endpoint);
    tidy(&server(provider).wire, e)
}

/// 末尾の / と、TexoS が自分で足す部分（/chat/completions など）を落とす。独自の接頭辞は残す。
fn tidy(wire: &str, url: &str) -> String {
    let tails: &[&str] = match wire {
        "ollama" => &["/api/chat", "/api/tags", "/api/generate", "/api/embed"],
        _ => &["/chat/completions", "/models", "/embeddings"],
    };
    let mut e = url.trim_end_matches('/');
    while let Some(r) = tails.iter().find_map(|t| e.strip_suffix(t)) {
        e = r.trim_end_matches('/');
    }
    e.to_string()
}

/// この URL（ai_access::id_of で整えたもの）が台帳のプリセットなら、それ。
pub(crate) fn preset_at(id: &str) -> Option<&'static Preset> {
    catalog().presets.iter().find(|p| p.endpoint == id)
}

/// 接続先の一覧に最初から出す候補（名前・種類・URL）。汎用の openai は URL を人が決めるので出さない。
pub(crate) fn candidates() -> impl Iterator<Item = (&'static str, &'static str, &'static str)> {
    let c = catalog();
    let own = c.servers.iter().filter(|s| s.name != "openai").map(|s| (s.label.as_str(), s.name.as_str(), s.endpoint.as_str()));
    own.chain(c.presets.iter().map(|p| (p.label.as_str(), p.provider.as_str(), p.endpoint.as_str())))
}

/// モデルが空欄のときの既定（Ollama のモデル名）。
pub(crate) fn default_model() -> &'static str {
    &catalog().servers[0].default_model
}

/// /v1 を含まないアドレス（思考役の設定の流儀）。思考役は前から 127.0.0.1 で呼んでいるので、そろえる。
pub(crate) fn root_of(name: &str) -> String {
    let c = catalog();
    let e = c.presets.iter().find(|p| p.name == name).map(|p| &p.endpoint).unwrap_or(&server(name).endpoint);
    e.trim_end_matches("/v1").replace("localhost", "127.0.0.1")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// 移す前にコードに書いてあった値と同じ。
    #[test]
    fn defaults_are_unchanged() {
        assert_eq!(server("ollama").endpoint, "http://localhost:11434");
        assert_eq!(server("lmstudio").endpoint, "http://localhost:1234/v1");
        assert_eq!(server("openai").endpoint, "http://localhost:1234/v1");
        assert_eq!((root_of("strata").as_str(), root_of("lmstudio").as_str()), ("http://127.0.0.1:8080", "http://127.0.0.1:1234"));
        assert_eq!(default_model(), "gemma3:latest");
        assert_eq!(names(), "ollama / lmstudio / openai");
        assert_eq!(server("知らない").name, "ollama");
        assert!(!known("anthropic"));
        assert_eq!(endpoint_or_default("ollama", Some(" http://h:1/ ")), "http://h:1");
        assert_eq!(endpoint_or_default("openai", Some("  ")), "http://localhost:1234/v1");
        // 完全な URL を貼っても二重にならない。独自の接頭辞と、似た名前は残す。
        for u in ["http://h/v1/chat/completions", "http://h/v1/models/", "http://h/v1//", "http://h/v1/embeddings"] {
            assert_eq!(endpoint_or_default("openai", Some(u)), "http://h/v1");
        }
        assert_eq!(endpoint_or_default("lmstudio", Some("https://h/proxy/v1/models")), "https://h/proxy/v1");
        assert_eq!(endpoint_or_default("openai", Some("https://h/v1beta/openai/")), "https://h/v1beta/openai");
        assert_eq!(endpoint_or_default("openai", Some("http://h/mymodels")), "http://h/mymodels");
        assert_eq!(endpoint_or_default("ollama", Some("http://h:1/api/chat")), "http://h:1");
        for s in &catalog().servers {
            assert!(matches!(s.wire.as_str(), "ollama" | "openai"), "{}", s.name);
        }
    }

    /// new_cards は、あるサーバーかプリセットを指す。プリセットの provider もある名前。
    #[test]
    fn references_resolve() {
        let v: Value = serde_json::from_str(JSON).unwrap();
        for p in v["presets"].as_array().unwrap() {
            assert!(known(p["provider"].as_str().unwrap()));
            // 整えた形で書いてあること（違うと preset_at で見つからない）。
            let e = p["endpoint"].as_str().unwrap();
            assert_eq!(crate::ai_access::id_of(&endpoint_or_default("openai", Some(e))).unwrap().0, e);
            assert_eq!(preset_at(e).unwrap().auth, e.starts_with("https://"));
        }
        for (card, n) in v["new_cards"].as_object().unwrap() {
            let n = n.as_str().unwrap();
            assert!(known(n) || catalog().presets.iter().any(|p| p.name == n), "{card}: {n}");
        }
    }

    /// 他の台帳の JSON は参照を持てないので、書き写した選択肢と URL がずれていないかをここで見る。
    #[test]
    fn other_catalogs_agree() {
        fn walk(v: &Value, f: &mut dyn FnMut(&serde_json::Map<String, Value>)) {
            match v {
                Value::Object(m) => {
                    f(m);
                    m.values().for_each(|x| walk(x, f));
                }
                Value::Array(a) => a.iter().for_each(|x| walk(x, f)),
                _ => {}
            }
        }
        let mut seen = 0;
        let want: Vec<&str> = catalog().servers.iter().map(|s| s.name.as_str()).collect();
        let urls = ["http://localhost:11434".to_string(), server("lmstudio").endpoint.clone(), root_of("strata"), root_of("lmstudio")];
        assert_eq!(urls[0], server("ollama").endpoint);
        let builtins: Value = serde_json::from_str(crate::catalog::BUILTINS_JSON).unwrap();
        walk(&builtins, &mut |m| {
            if m.get("key").and_then(Value::as_str) == Some("provider") {
                let got: Vec<&str> = m["options"].as_array().unwrap().iter().filter_map(|o| o["value"].as_str()).collect();
                assert_eq!(got, want);
                seen += 1;
            }
            if let Some(p) = m.get("placeholder").and_then(Value::as_str).filter(|p| p.contains("空欄=") && p.contains("http")) {
                for u in p.split(|c: char| !c.is_ascii()).filter_map(|s| s.find("http").map(|i| s[i..].trim().to_string())) {
                    assert!(urls.contains(&u), "{p}");
                    seen += 1;
                }
            }
        });
        let tools: Value = serde_json::from_str(include_str!("../../src/catalog/texos_tools.json")).unwrap();
        walk(&tools, &mut |m| {
            if let Some(e) = m.get("provider").and_then(|p| p["enum"].as_array()) {
                assert_eq!(e.iter().filter_map(Value::as_str).collect::<Vec<_>>(), want);
                seen += 1;
            }
        });
        assert!(seen >= 9, "{seen}");
    }
}
