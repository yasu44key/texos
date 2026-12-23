
// --- AI の接続先の一覧（V2.4 段階5c）-------------------------------------------------------
// docs/V2.4_段階5_ネットの外につなぐ_設計_2026-12-23.md §4.5。
// 一覧 = 台帳の候補（ai_servers.json）+ この PC でつながった・足した接続先（ai_connections.json の saved）。
// カードは provider と endpoint を自分で持つので、一覧から消してもカードは変わらない。
// 記録が変わるのは、つながったときと、人が一覧を直したときだけ（失敗や「探す」では変えない）。

use crate::ai_access::{self, Marks, Saved};
use crate::ai_http::{Http, SendErr};
use serde::Serialize;
use std::path::Path;
use std::time::Duration;

/// 同じモデルでつながり続けている間は、この間隔でしか書かない。
const REWRITE_SECS: i64 = 600;

/// カードの URL を整えた形（一覧・許し・キーで共通）。
fn norm(provider: &str, endpoint: &str) -> Result<String, String> {
    if !crate::ai_servers::known(provider) {
        return Err(format!("サーバーの種類は {} のいずれかです", crate::ai_servers::names()));
    }
    Ok(ai_access::id_of(&crate::ai_servers::endpoint_or_default(provider, Some(endpoint)))?.0)
}

fn builtins() -> impl Iterator<Item = (&'static str, &'static str, String)> {
    crate::ai_servers::candidates().filter_map(|(label, provider, ep)| Some((label, provider, norm(provider, ep).ok()?)))
}

fn position(all: &Marks, provider: &str, id: &str) -> Option<usize> {
    all.saved.iter().position(|s| s.provider == provider && s.endpoint == id)
}

/// 一覧の取得か推論に成功した。
pub(crate) fn worked(provider: &str, endpoint: &str, model: Option<&str>) {
    if let (Some(d), Ok(id)) = (ai_access::dir(), norm(provider, endpoint)) {
        if let Err(e) = worked_in(d, provider, &id, model, chrono::Utc::now()) {
            eprintln!("[ai] {e}");
        }
    }
}

fn worked_in(dir: &Path, provider: &str, id: &str, model: Option<&str>, now: chrono::DateTime<chrono::Utc>) -> Result<(), String> {
    let model = model.map(str::trim).filter(|m| !m.is_empty());
    let fresh = |all: &Marks| {
        position(all, provider, id).is_some_and(|i| {
            let s = &all.saved[i];
            let recent = chrono::DateTime::parse_from_rfc3339(&s.last_ok).is_ok_and(|t| (0..REWRITE_SECS).contains(&(now - t.to_utc()).num_seconds()));
            recent && model.is_none_or(|m| m == s.last_model)
        })
    };
    if fresh(&ai_access::read(dir)?) {
        return Ok(());
    }
    ai_access::update(dir, |all| {
        let i = position(all, provider, id).unwrap_or_else(|| {
            all.saved.push(Saved { provider: provider.into(), endpoint: id.into(), ..Saved::default() });
            all.saved.len() - 1
        });
        let s = &mut all.saved[i];
        s.last_ok = now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        if let Some(m) = model {
            s.last_model = m.into();
        }
        Ok(())
    })
}

/// 一覧の1件を消す。ほかに同じ URL の接続先が無ければ、許しとキーも消す。
fn remove_in(dir: &Path, provider: &str, id: &str) -> Result<(), String> {
    ai_access::update(dir, |all| {
        all.saved.retain(|s| !(s.provider == provider && s.endpoint == id));
        forget_unused(all, id);
        Ok(())
    })
}

fn forget_unused(all: &mut Marks, id: &str) {
    if !all.saved.iter().any(|s| s.endpoint == id) && !builtins().any(|(_, _, e)| e == id) {
        all.connections.retain(|m| m.endpoint != id);
        ai_access::drop_key(id);
    }
}

/// 足す（old なし）・直す（old あり）。
fn save_in(dir: &Path, old: Option<(&str, &str)>, provider: &str, id: &str, label: &str) -> Result<(), String> {
    let mut label: String = label.trim().chars().take(60).collect();
    // 名前の代わりに見せている「ホスト:ポート」を、名前として残さない（URL を直すと食い違う）。
    let shown = |id: &str| ai_access::facts(&Marks::default(), id).host_port;
    if label == shown(id) || old.is_some_and(|(_, e)| label == shown(e)) {
        label.clear();
    }
    ai_access::update(dir, |all| {
        let there = position(all, provider, id);
        let from = match old {
            Some((p, e)) => Some(position(all, p, e).ok_or("その接続先は、もう一覧にありません")?),
            None => None,
        };
        match (from, there) {
            (Some(i), Some(j)) if i != j => return Err("その接続先は、もう一覧にあります".into()),
            (Some(i), _) => {
                let was = all.saved[i].endpoint.clone();
                let s = &mut all.saved[i];
                s.label = label;
                if was != id || s.provider != provider {
                    // 別の接続先になったので、前の実績は引き継がない。
                    s.provider = provider.into();
                    s.endpoint = id.into();
                    s.last_ok.clear();
                    s.last_model.clear();
                    forget_unused(all, &was);
                }
            }
            (None, Some(j)) => all.saved[j].label = label,
            (None, None) => all.saved.push(Saved { provider: provider.into(), endpoint: id.into(), label, ..Saved::default() }),
        }
        Ok(())
    })
}

#[derive(Serialize, Debug, Clone)]
pub(crate) struct ConnView {
    provider: String,
    endpoint: String,
    /// 付けた名前。無ければ台帳の名前か「ホスト:ポート」。
    label: String,
    /// 台帳の候補（消せない）。
    builtin: bool,
    last_ok: String,
    last_model: String,
    outside: bool,
    allowed: bool,
    send_tool_results: bool,
    auth: bool,
    has_key: bool,
}

fn list_in(all: &Marks) -> Vec<ConnView> {
    let make = |provider: &str, id: &str, builtin: Option<&str>| {
        let s = position(all, provider, id).map(|i| all.saved[i].clone()).unwrap_or_default();
        let a = ai_access::facts(all, id);
        let label = if s.label.is_empty() { builtin.map(String::from).unwrap_or(a.host_port) } else { s.label };
        ConnView {
            provider: provider.into(),
            endpoint: id.into(),
            label,
            builtin: builtin.is_some(),
            last_ok: s.last_ok,
            last_model: s.last_model,
            outside: a.outside,
            allowed: a.allowed,
            send_tool_results: a.send_tool_results,
            auth: a.auth,
            has_key: a.has_key,
        }
    };
    let mut out: Vec<ConnView> = builtins().map(|(label, p, e)| make(p, &e, Some(label))).collect();
    let mut mine: Vec<ConnView> = all
        .saved
        .iter()
        .filter(|s| !out.iter().any(|o| o.provider == s.provider && o.endpoint == s.endpoint))
        .map(|s| make(&s.provider, &s.endpoint, None))
        .collect();
    // 最近使えたものを上に。
    mine.sort_by(|a, b| b.last_ok.cmp(&a.last_ok));
    out.extend(mine);
    out
}

fn here() -> Result<&'static Path, String> {
    ai_access::dir().ok_or_else(|| "TexoS の準備ができていません".to_string())
}

#[tauri::command]
pub(crate) fn ai_conn_list() -> Result<Vec<ConnView>, String> {
    Ok(list_in(&ai_access::read(here()?)?))
}

#[tauri::command]
pub(crate) fn ai_conn_save(
    old_provider: Option<String>,
    old_endpoint: Option<String>,
    provider: String,
    endpoint: String,
    label: String,
) -> Result<Vec<ConnView>, String> {
    if endpoint.trim().is_empty() {
        return Err("接続先の URL を入れてください".into());
    }
    let id = norm(&provider, &endpoint)?;
    save_in(here()?, old_provider.as_deref().zip(old_endpoint.as_deref()), &provider, &id, &label)?;
    ai_conn_list()
}

#[tauri::command]
pub(crate) fn ai_conn_delete(provider: String, endpoint: String) -> Result<Vec<ConnView>, String> {
    remove_in(here()?, &provider, &endpoint)?;
    ai_conn_list()
}

// --- 探す -------------------------------------------------------------------------------------

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct Found {
    provider: String,
    endpoint: String,
    /// up / stopped / auth / wrong / outside
    state: &'static str,
    note: String,
}

fn probe(provider: &str, id: &str) -> (&'static str, String) {
    let ollama = !crate::flow::is_openai_compat(provider);
    let path = if ollama { "/api/tags" } else { "/models" };
    let r = Http::new(|b| b.connect_timeout(Duration::from_secs(2)).timeout(Duration::from_secs(3)))
        .map_err(SendErr::Refused)
        // キーが無くても一覧だけは尋ねてみる（中身は送らない）。要ると分かっていればそこで止まる。
        .and_then(|h| h.get(id, path));
    match r {
        Ok(r) if r.status().is_success() => {
            let v: serde_json::Value = r.json().unwrap_or_default();
            match v[if ollama { "models" } else { "data" }].as_array() {
                Some(a) => ("up", format!("モデル {} 個", a.len())),
                None => ("wrong", "モデル一覧の形の答えではありません。種類と URL を確かめてください".into()),
            }
        }
        Ok(r) => ("wrong", format!("モデル一覧がありません（{}）。種類と URL を確かめてください", r.status().as_u16())),
        Err(SendErr::Auth(why)) => ("auth", why),
        Err(e @ SendErr::Net(_)) => ("stopped", if e.is_timeout() { "返事がありません" } else { "つながりません" }.into()),
        Err(SendErr::Refused(why)) if ai_access::lacks_key(id) => ("auth", why),
        Err(SendErr::Refused(why)) => ("wrong", why),
    }
}

/// 一覧にある接続先だけを、同時に確かめる。記録は変えない。外のサーバーへは探すだけでは送らない。
fn search(list: Vec<ConnView>) -> Vec<Found> {
    std::thread::scope(|s| {
        let hs: Vec<_> = list
            .into_iter()
            .map(|c| {
                s.spawn(move || {
                    let (state, note) = if c.outside {
                        ("outside", "PC の外なので、探すだけでは確かめません".to_string())
                    } else {
                        probe(&c.provider, &c.endpoint)
                    };
                    Found { provider: c.provider, endpoint: c.endpoint, state, note }
                })
            })
            .collect();
        hs.into_iter().filter_map(|h| h.join().ok()).collect()
    })
}

#[tauri::command]
pub(crate) async fn ai_conn_search() -> Result<Vec<Found>, String> {
    let list = ai_conn_list()?;
    tauri::async_runtime::spawn_blocking(move || std::thread::spawn(move || search(list)).join().map_err(|_| "探している途中で止まりました".to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn tmp() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("texos_conns_{}", crate::uuid()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn at(s: &str) -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(s).unwrap().to_utc()
    }
    fn names(d: &Path) -> Vec<String> {
        list_in(&ai_access::read(d).unwrap()).into_iter().map(|c| c.label).collect()
    }

    #[test]
    fn success_is_remembered_once() {
        let d = tmp();
        let u = "http://10.0.0.9:8080/v1";
        let id = |s: &str| norm("openai", s).unwrap();
        assert_eq!(names(&d), ["Ollama", "LM Studio", "Strata", "Claude", "Gemini", "OpenAI", "OpenRouter"]);
        worked_in(&d, "openai", &id(u), None, at("2026-12-23T00:00:00Z")).unwrap();
        worked_in(&d, "openai", &id("HTTP://10.0.0.9:8080/v1/chat/completions"), Some("m1"), at("2026-12-23T00:00:05Z")).unwrap();
        let s = ai_access::read(&d).unwrap().saved;
        assert_eq!((s.len(), s[0].last_model.as_str(), s[0].last_ok.as_str()), (1, "m1", "2026-12-23T00:00:05Z"));
        // 一覧の取得では、最後のモデルを消さない。続けて使っている間は書き直さない。
        worked_in(&d, "openai", &id(u), None, at("2026-12-23T00:05:00Z")).unwrap();
        assert_eq!(ai_access::read(&d).unwrap().saved, s);
        worked_in(&d, "openai", &id(u), None, at("2026-12-23T01:00:00Z")).unwrap();
        let s = &ai_access::read(&d).unwrap().saved[0];
        assert_eq!((s.last_model.as_str(), s.last_ok.as_str()), ("m1", "2026-12-23T01:00:00Z"));
        // 同じ URL でも種類が違えば別。候補と同じものは候補の行にまとまる。
        worked_in(&d, "lmstudio", &id(u), None, at("2026-12-23T02:00:00Z")).unwrap();
        worked_in(&d, "ollama", &norm("ollama", "").unwrap(), Some("g"), at("2026-12-23T02:00:00Z")).unwrap();
        assert_eq!(names(&d), ["Ollama", "LM Studio", "Strata", "Claude", "Gemini", "OpenAI", "OpenRouter", "10.0.0.9:8080", "10.0.0.9:8080"]);
        assert_eq!(list_in(&ai_access::read(&d).unwrap())[0].last_model, "g");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn edit_and_delete_drop_permission_and_key() {
        let d = tmp();
        let (a, b) = ("https://a.example/v1", "https://b.example/v1");
        save_in(&d, None, "openai", a, " 会社の AI ").unwrap();
        ai_access::update(&d, |all| {
            for e in [a, b] {
                all.connections.push(serde_json::from_value(serde_json::json!({ "endpoint": e, "allowed": true })).unwrap());
            }
            Ok(())
        })
        .unwrap();
        ai_access::put_key_for_test(a, "conns-key-a");
        let fact = |e: &str| { let f = ai_access::facts(&ai_access::read(&d).unwrap(), e); (f.allowed, f.has_key) };
        // 名前だけなら、許しもキーもそのまま。
        save_in(&d, Some(("openai", a)), "openai", a, "名").unwrap();
        assert_eq!((names(&d)[7].as_str(), fact(a)), ("名", (true, true)));
        // 同じ URL を別の種類でも使っている間は残す。
        save_in(&d, None, "lmstudio", a, "").unwrap();
        remove_in(&d, "lmstudio", a).unwrap();
        assert_eq!(fact(a), (true, true));
        // URL を替えたら、前の URL の許しとキーは消え、新しい URL へは移らない。
        let c = "https://c.example/v1";
        save_in(&d, Some(("openai", a)), "openai", c, "名").unwrap();
        assert_eq!((fact(a), fact(c), fact(b)), ((false, false), (false, false), (true, false)));
        save_in(&d, None, "openai", a, "").unwrap();
        assert!(save_in(&d, Some(("openai", a)), "openai", c, "").is_err());
        assert!(save_in(&d, Some(("openai", "https://zzz/v1")), "openai", c, "").is_err());
        save_in(&d, Some(("openai", a)), "openai", "https://d.example/v1", "a.example").unwrap();
        assert!(names(&d).contains(&"d.example".to_string()), "{:?}", names(&d));
        remove_in(&d, "openai", c).unwrap();
        assert_eq!(names(&d).len(), 8);
        assert!(norm("openai", "http://me:pw@h/v1").is_err() && norm("claude", "http://h").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn search_tells_states_apart() {
        let serve = |code: u16, body: &'static str| {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let u = format!("http://{}/v1", l.local_addr().unwrap());
            std::thread::spawn(move || {
                let (mut s, _) = l.accept().unwrap();
                let _ = s.read(&mut [0u8; 4096]);
                let _ = write!(s, "HTTP/1.1 {code} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            });
            u
        };
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let down = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let urls = [
            serve(200, r#"{"data":[{"id":"a"},{"id":"b"}]}"#),
            serve(401, ""),
            serve(404, ""),
            serve(200, "<html>"),
            format!("http://{down}/v1"),
            format!("http://{}/v1", silent.local_addr().unwrap()),
            "https://outside.invalid/v1".into(),
        ];
        let all = Marks { saved: urls.iter().map(|u| Saved { provider: "openai".into(), endpoint: u.clone(), ..Saved::default() }).collect(), ..Marks::default() };
        let list: Vec<ConnView> = list_in(&all).into_iter().filter(|c| !c.builtin).collect();
        let t = std::time::Instant::now();
        let got: Vec<&str> = search(list).iter().map(|f| f.state).collect();
        assert_eq!(got, ["up", "auth", "wrong", "wrong", "stopped", "stopped", "outside"]);
        assert!(t.elapsed() < Duration::from_secs(8), "順番に待っている: {:?}", t.elapsed());
    }
}
