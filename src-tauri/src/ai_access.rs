
// --- AI の接続先へ送ってよいか・キーの置き場（V2.4 段階5b）---------------------------------
// docs/V2.4_段階5_ネットの外につなぐ_設計_2026-12-23.md §4.3・§4.4。
// - PC・家の中の外にあるサーバーへは、この PC で人が許すまで何も送らない（カードには書かない）。
// - キーの本体は、起動中のメモリだけに置く。画面へ返すコマンドは作らない。
//   ファイル（app_data/ai_connections.json）に残すのは「許した」「キーが要る」の印だけ。
// - キーは、整えた URL が完全に同じ接続先にだけ付ける。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

/// API キー。うっかり記録や JSON に出さないよう、Debug は伏せ、Serialize は付けない。
#[derive(Clone)]
pub(crate) struct Key(String);

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Key(***)")
    }
}

impl Key {
    fn parse(text: &str) -> Result<Key, String> {
        let t = text.trim();
        let t = if t.get(..7).is_some_and(|h| h.eq_ignore_ascii_case("bearer ")) { t[7..].trim() } else { t };
        if t.is_empty() {
            return Err("キーが空です".into());
        }
        if t.len() > 8192 || !t.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("キーに使えない文字（空白・改行・全角など）が入っています。貼り付けた内容を確かめてください".into());
        }
        Ok(Key(t.into()))
    }

    pub(crate) fn header(&self) -> Result<reqwest::header::HeaderValue, String> {
        let mut h = reqwest::header::HeaderValue::from_str(&format!("Bearer {}", self.0)).map_err(|_| "キーを送れる形にできません".to_string())?;
        h.set_sensitive(true);
        Ok(h)
    }
}

static KEYS: Mutex<BTreeMap<String, Key>> = Mutex::new(BTreeMap::new());

pub(crate) fn key_of(id: &str) -> Option<Key> {
    KEYS.lock().unwrap().get(id).cloned()
}

/// MCP の URL のキー用（id は mcp_http::key_id。AI の接続先とは名前で分かれる）。
pub(crate) fn put_key(id: &str, text: &str) -> Result<(), String> {
    let k = Key::parse(text)?;
    KEYS.lock().unwrap().insert(id.into(), k);
    Ok(())
}

pub(crate) fn drop_key(id: &str) {
    KEYS.lock().unwrap().remove(id);
}

pub(crate) fn any_key() -> bool {
    !KEYS.lock().unwrap().is_empty()
}

/// 入れてあるキーの文字列を伏せる（サーバーがエラー文に書き返したとき）。
pub(crate) fn hide_keys(text: &str) -> String {
    KEYS.lock().unwrap().values().fold(text.to_string(), |s, k| s.replace(&k.0, "***"))
}

// --- 印のファイル -----------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct Mark {
    pub(crate) endpoint: String,
    /// 外のサーバーへ送ることを、人が許した。
    #[serde(default)]
    allowed: bool,
    /// キーが要る（入っていなければ、送る前に止める）。
    #[serde(default)]
    auth: bool,
    /// 道具の結果（カードの中身・ほかのアプリの情報）も、外のサーバーへ送ってよい。
    #[serde(default)]
    send_tool_results: bool,
    /// あとの版が足した項目を消さない。
    #[serde(flatten)]
    rest: serde_json::Map<String, serde_json::Value>,
}

/// つながった・足した接続先（ai_conns.rs）。許しは URL だけで決まるが、こちらは種類と URL の組で1件。
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct Saved {
    pub provider: String,
    pub endpoint: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub last_ok: String,
    #[serde(default)]
    pub last_model: String,
    #[serde(flatten)]
    pub rest: serde_json::Map<String, serde_json::Value>,
}

#[derive(Serialize, Deserialize, Default)]
pub(crate) struct Marks {
    #[serde(default)]
    pub(crate) connections: Vec<Mark>,
    #[serde(default)]
    pub(crate) saved: Vec<Saved>,
    #[serde(flatten)]
    pub(crate) rest: serde_json::Map<String, serde_json::Value>,
}

static APP: OnceLock<(tauri::AppHandle, PathBuf)> = OnceLock::new();
static FILE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn init(app: tauri::AppHandle, app_data: &Path) {
    let _ = APP.set((app, app_data.to_path_buf()));
}

pub(crate) fn read(dir: &Path) -> Result<Marks, String> {
    match std::fs::read_to_string(dir.join("ai_connections.json")) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("接続先の記録（ai_connections.json）を読めません: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Marks::default()),
        Err(e) => Err(format!("接続先の記録（ai_connections.json）を読めません: {e}")),
    }
}

fn find(all: &Marks, id: &str) -> Mark {
    let mut m = all.connections.iter().find(|m| m.endpoint == id).cloned().unwrap_or_default();
    // キーが必ず要るサービスは、キーなしでは尋ねもしない（キーが無いと 404 を返すものがあり、理由が分からなくなる）。
    m.auth |= crate::ai_servers::preset_at(id).is_some_and(|p| p.auth);
    m
}

fn mark_in(dir: &Path, id: &str) -> Mark {
    // 読めないときは「許していない」に倒す。
    find(&read(dir).unwrap_or_default(), id)
}

/// 読んで、直して、書く。f が Err なら書かない。
pub(crate) fn update(dir: &Path, f: impl FnOnce(&mut Marks) -> Result<(), String>) -> Result<(), String> {
    let _g = FILE_LOCK.lock().unwrap();
    let mut all = read(dir)?;
    f(&mut all)?;
    let t = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
    // 途中で落ちても空のファイルが残らないよう、書いてから入れ替える。
    let tmp = dir.join("ai_connections.json.tmp");
    std::fs::write(&tmp, t)
        .and_then(|_| std::fs::rename(&tmp, dir.join("ai_connections.json")))
        .map_err(|e| format!("接続先の記録を書けません: {e}"))
}

fn set_mark_in(dir: &Path, id: &str, f: impl FnOnce(&mut Mark)) -> Result<(), String> {
    update(dir, |all| {
        let i = all.connections.iter().position(|m| m.endpoint == id).unwrap_or_else(|| {
            all.connections.push(Mark { endpoint: id.into(), ..Mark::default() });
            all.connections.len() - 1
        });
        f(&mut all.connections[i]);
        let m = &all.connections[i];
        if !m.allowed && !m.auth && !m.send_tool_results && m.rest.is_empty() {
            all.connections.remove(i);
        }
        Ok(())
    })
}

pub(crate) fn dir() -> Option<&'static Path> {
    APP.get().map(|(_, d)| d.as_path())
}

fn mark(id: &str) -> Mark {
    dir().map(|d| mark_in(d, id)).unwrap_or_default()
}

fn set_mark(id: &str, f: impl FnOnce(&mut Mark)) -> Result<(), String> {
    set_mark_in(dir().ok_or("TexoS の準備ができていません")?, id, f)
}

// --- 判断 -------------------------------------------------------------------------------------

/// 接続先の見分け方（ホスト名の大小・既定のポート・末尾の / をそろえた URL）。
pub(crate) fn id_of(conn: &str) -> Result<(String, reqwest::Url), String> {
    crate::ai_http::check(conn)?;
    let u = reqwest::Url::parse(conn).map_err(|_| "接続先の URL を読めません")?;
    Ok((u.as_str().trim_end_matches('/').to_string(), u))
}

/// この PC・家の中のサーバーか。名前で書いたものは localhost だけを内とみなす（名前からは分からない）。
pub(crate) fn inside(u: &reqwest::Url) -> bool {
    match u.host() {
        Some(url::Host::Ipv4(ip)) => crate::web::ip_is_private(&ip.into()),
        Some(url::Host::Ipv6(ip)) => crate::web::ip_is_private(&ip.into()),
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.');
            d == "localhost" || d.ends_with(".localhost")
        }
        None => false,
    }
}

/// PC・家の外の接続先か（読めない URL も外とみなす）。
pub(crate) fn outside(conn: &str) -> bool {
    !id_of(conn).is_ok_and(|(_, u)| inside(&u))
}

/// 送れない理由。
pub(crate) enum Stop {
    /// 人の許しが要る。
    Allow(String),
    /// キーを入れてもらう。
    Key(String),
    Other(String),
}

impl Stop {
    pub(crate) fn text(self) -> String {
        match self {
            Stop::Allow(s) | Stop::Key(s) | Stop::Other(s) => s,
        }
    }
}

const NO_KEY: &str = "API キーが入っていません（キーは保存しないので、TexoS を開き直したら入れ直します）。カードの設定の「API キー」に入れてください";

/// 送る直前の判断。付けるキーを返す。
pub(crate) fn gate(conn: &str) -> Result<Option<Key>, Stop> {
    let (id, u) = id_of(conn).map_err(Stop::Other)?;
    decide(&u, &mark(&id), key_of(&id))
}

fn decide(u: &reqwest::Url, m: &Mark, key: Option<Key>) -> Result<Option<Key>, Stop> {
    let inside = inside(u);
    let host = u.host_str().unwrap_or("");
    if !inside && !m.allowed {
        return Err(Stop::Allow(format!(
            "{host} は PC の外にあります。この PC でまだ許可していないので、何も送っていません。カードの設定を開いて許可してください"
        )));
    }
    match key {
        Some(_) if !inside && u.scheme() != "https" => {
            Err(Stop::Other(format!("{host} へは暗号化されない http:// でつなぐ設定なので、API キーを送りません。https:// の URL にしてください")))
        }
        None if m.auth => Err(Stop::Key(format!("{host}: {NO_KEY}"))),
        k => Ok(k),
    }
}

/// この接続先の AI に道具を渡さない理由（渡してよければ None）。道具の結果も AI へ送られるので、
/// 外のサーバーには、送ることの許しとは別に許しが要る。
pub(crate) fn tools_blocked(conn: &str) -> Option<String> {
    match id_of(conn) {
        Ok((id, u)) => no_tools(&u, &mark(&id)),
        Err(e) => Some(e),
    }
}

fn no_tools(u: &reqwest::Url, m: &Mark) -> Option<String> {
    (!inside(u) && !(m.allowed && m.send_tool_results)).then(|| {
        format!(
            "{} は PC の外の AI なので、道具を渡していません（道具の結果＝カードの中身やほかのアプリの情報も送られるため）。使うには、カードの設定の「API キー」の欄で「道具の結果も送る」を入れてください",
            u.host_str().unwrap_or("")
        )
    })
}

/// キーが要ると分かっているのに、入っていない。
pub(crate) fn lacks_key(conn: &str) -> bool {
    matches!(gate(conn), Err(Stop::Key(_)))
}

/// 一覧に出す事実。
pub(crate) struct Facts {
    pub host_port: String,
    pub outside: bool,
    pub allowed: bool,
    pub send_tool_results: bool,
    pub auth: bool,
    pub has_key: bool,
}

pub(crate) fn facts(all: &Marks, id: &str) -> Facts {
    let u = reqwest::Url::parse(id).ok();
    let m = find(all, id);
    Facts {
        host_port: u.as_ref().and_then(|u| Some((u.host_str()?, u.port()))).map(|(h, p)| p.map_or(h.to_string(), |p| format!("{h}:{p}"))).unwrap_or_else(|| id.into()),
        outside: !u.as_ref().is_some_and(inside),
        allowed: m.allowed,
        send_tool_results: m.send_tool_results,
        auth: m.auth,
        has_key: key_of(id).is_some(),
    }
}

/// 実行の前の点検用: 送らずに分かる、送れない理由。
pub(crate) fn blocked(conn: &str) -> Option<String> {
    gate(conn).err().map(Stop::text)
}

/// 実行しようとして止まったことを画面へ知らせる（許可やキーの入力を尋ねる）。
pub(crate) fn ask_on_screen(conn: &str, why: &str) {
    if let Some((app, _)) = APP.get() {
        let _ = app.emit("ai-connection-ask", serde_json::json!({ "endpoint": crate::ai_http::shown(conn), "why": why }));
    }
}

/// 実行してみたら、サーバーがキーを求めた。次からは送る前に止める。
pub(crate) fn needs_key(conn: &str) {
    if let Ok((id, _)) = id_of(conn) {
        if let Err(e) = set_mark(&id, |m| m.auth = true) {
            eprintln!("[ai] {e}");
        }
    }
}

/// 401 / 403 の案内。サーバーの本文は出さない。
pub(crate) fn auth_text(conn: &str, status: u16, had_key: bool) -> String {
    let host = id_of(conn).ok().and_then(|(_, u)| u.host_str().map(String::from)).unwrap_or_default();
    match (status, had_key) {
        (401, false) => format!("{host} は API キーを求めています（401）。カードの設定の「API キー」に入れてください"),
        (401, true) => format!("{host} が API キーを受け付けませんでした（401）。キーが正しいか、期限が切れていないか確かめてください"),
        (_, true) => format!("{host} に断られました（{status}）。キーの権限や、このモデルを使えるかを確かめてください"),
        (_, false) => format!("{host} に断られました（{status}）。API キーが要るか、サーバー側の許可の設定を確かめてください"),
    }
}

// --- 追加パラメータ ---------------------------------------------------------------------------

/// 追加パラメータにキーを書いていないか（カードに残るため。入れ子の中も見る）。
/// prompt_cache_key や eos_token のような、秘密でない名前は通す。
pub(crate) fn check_no_key(v: &serde_json::Value) -> Result<(), String> {
    use serde_json::Value;
    match v {
        Value::Object(m) => m.iter().try_for_each(|(k, x)| {
            let n: String = k.to_lowercase().chars().filter(|c| !matches!(c, '-' | '_' | ' ')).collect();
            let named = ["apikey", "apitoken", "accesskey", "accesstoken", "authtoken", "secret", "password", "passwd", "authorization", "bearer", "credential"]
                .iter()
                .any(|w| n.contains(w))
                || matches!(n.as_str(), "key" | "token" | "auth" | "pass");
            if named && x.as_str().is_some_and(|s| !s.trim().is_empty()) {
                return Err(format!("追加パラメータの「{k}」はキーのようなので、カードには保存できません。「API キー」の欄に入れてください"));
            }
            check_no_key(x)
        }),
        Value::Array(a) => a.iter().try_for_each(check_no_key),
        Value::String(s) if crate::ai_http::mask(s) != *s => {
            Err("追加パラメータの中にキーのような文字列があるので、カードには保存できません。「API キー」の欄に入れてください".into())
        }
        _ => Ok(()),
    }
}

// --- 画面 -------------------------------------------------------------------------------------

#[derive(Serialize)]
pub(crate) struct AccessView {
    /// 整えた URL。
    endpoint: String,
    host: String,
    outside: bool,
    /// 外で、暗号化されない（キーは送らない）。
    plain: bool,
    allowed: bool,
    send_tool_results: bool,
    auth: bool,
    /// キーなしでは使えないと決まっている（台帳）。
    must_key: bool,
    /// 入っているかどうかだけ。中身は返さない。
    has_key: bool,
}

fn view(provider: &str, endpoint: &str) -> Result<AccessView, String> {
    let (id, u) = id_of(&crate::ai_servers::endpoint_or_default(provider, Some(endpoint)))?;
    let m = mark(&id);
    let outside = !inside(&u);
    Ok(AccessView {
        host: u.host_str().unwrap_or("").into(),
        outside,
        plain: outside && u.scheme() != "https",
        allowed: m.allowed,
        send_tool_results: m.send_tool_results,
        auth: m.auth,
        must_key: crate::ai_servers::preset_at(&id).is_some_and(|p| p.auth),
        has_key: key_of(&id).is_some(),
        endpoint: id,
    })
}

#[tauri::command]
pub(crate) fn ai_access(provider: String, endpoint: String) -> Result<AccessView, String> {
    view(&provider, &endpoint)
}

/// 人が画面で行き先を見て押したときだけ呼ぶ。
#[tauri::command]
pub(crate) fn ai_access_allow(provider: String, endpoint: String, allow: bool) -> Result<AccessView, String> {
    set_mark(&view(&provider, &endpoint)?.endpoint, |m| {
        m.allowed = allow;
        // 取り消したら、道具の許しも消す（次に許したときに、黙って戻らないように）。
        m.send_tool_results &= allow;
    })?;
    view(&provider, &endpoint)
}

/// 道具の結果も送ってよいか。人が画面で押したときだけ呼ぶ。
#[tauri::command]
pub(crate) fn ai_access_tools(provider: String, endpoint: String, allow: bool) -> Result<AccessView, String> {
    let v = view(&provider, &endpoint)?;
    if allow && !(v.outside && v.allowed) {
        return Err("先に、この接続先へ送ることを許可してください".into());
    }
    set_mark(&v.endpoint, |m| m.send_tool_results = allow)?;
    view(&provider, &endpoint)
}

/// key が空なら消す。
#[tauri::command]
pub(crate) fn ai_access_key(provider: String, endpoint: String, key: String) -> Result<AccessView, String> {
    let v = view(&provider, &endpoint)?;
    if key.trim().is_empty() {
        KEYS.lock().unwrap().remove(&v.endpoint);
        set_mark(&v.endpoint, |m| m.auth = false)?;
    } else {
        if v.plain {
            return Err("暗号化されない http:// の接続先なので、キーは送れません。https:// の URL にしてください".into());
        }
        let k = Key::parse(&key)?;
        set_mark(&v.endpoint, |m| m.auth = true)?;
        KEYS.lock().unwrap().insert(v.endpoint, k);
    }
    view(&provider, &endpoint)
}

#[cfg(test)]
pub(crate) fn put_key_for_test(conn: &str, key: &str) {
    KEYS.lock().unwrap().insert(id_of(conn).unwrap().0, Key::parse(key).unwrap());
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn url(s: &str) -> reqwest::Url {
        reqwest::Url::parse(s).unwrap()
    }

    #[test]
    fn inside_and_outside() {
        for u in ["http://localhost:1/v1", "http://LOCALHOST./v1", "http://127.0.0.1", "http://2130706433/", "http://192.168.1.5:8080/v1", "http://10.0.0.2", "http://[::1]:80/", "http://[::ffff:127.0.0.1]/"] {
            assert!(inside(&url(u)), "{u}");
        }
        for u in ["https://api.example.com/v1", "http://8.8.8.8/", "http://localhost.example.com/", "http://127.0.0.1.example.com/", "http://mypc:8080/", "http://[2001:db8::1]/", "http://notlocalhost/"] {
            assert!(!inside(&url(u)), "{u}");
        }
    }

    #[test]
    fn decisions() {
        let k = || Some(Key::parse("dummy-key").unwrap());
        let (none, ok) = (Mark::default(), Mark { allowed: true, ..Mark::default() });
        let auth = Mark { auth: true, allowed: true, ..Mark::default() };
        let (home, out, plain) = (url("http://127.0.0.1:1/v1"), url("https://h.example/v1"), url("http://h.example/v1"));
        assert!(matches!(decide(&home, &none, None), Ok(None)));
        assert!(matches!(decide(&home, &none, k()), Ok(Some(_))));
        assert!(matches!(decide(&home, &auth, None), Err(Stop::Key(_))));
        // キーがあっても、許すまでは送らない。
        assert!(matches!(decide(&out, &none, k()), Err(Stop::Allow(_))));
        assert!(matches!(decide(&out, &ok, None), Ok(None)));
        assert!(matches!(decide(&out, &ok, k()), Ok(Some(_))));
        assert!(matches!(decide(&plain, &ok, None), Ok(None)));
        assert!(matches!(decide(&plain, &ok, k()), Err(Stop::Other(_))));
    }

    #[test]
    fn tools_need_their_own_permission_outside() {
        let (home, out) = (url("http://192.168.0.2:1/v1"), url("https://h.example/v1"));
        let m = |allowed, send_tool_results| Mark { allowed, send_tool_results, ..Mark::default() };
        assert!(no_tools(&home, &m(false, false)).is_none());
        assert!(no_tools(&out, &m(true, false)).unwrap().contains("h.example"));
        assert!(no_tools(&out, &m(false, true)).is_some());
        assert!(no_tools(&out, &m(true, true)).is_none());
        assert!(tools_blocked("https://h.example/v1").is_some() && tools_blocked("http://127.0.0.1:1/v1").is_none());
        // キーが必ず要るサービスは、印が無くてもキーを求める。
        let c = find(&Marks::default(), "https://api.anthropic.com/v1");
        assert!(c.auth && !find(&Marks::default(), "https://api.anthropic.com/v2").auth);
        let c = Mark { allowed: true, ..c };
        assert!(matches!(decide(&url("https://api.anthropic.com/v1"), &c, None), Err(Stop::Key(_))));
    }

    #[test]
    fn same_connection_is_exact() {
        let id = |s: &str| id_of(s).unwrap().0;
        assert_eq!(id("HTTPS://API.Example.com:443/v1/"), "https://api.example.com/v1");
        for other in ["http://api.example.com/v1", "https://api.example.com:8443/v1", "https://api.example.com/V1", "https://api.example.com/v1/x", "https://api.example.com.evil.test/v1"] {
            assert_ne!(id(other), "https://api.example.com/v1");
        }
        assert_ne!(id("http://localhost:1/v1"), id("http://127.0.0.1:1/v1"));
    }

    #[test]
    fn marks_are_kept_without_the_key() {
        let d = std::env::temp_dir().join(format!("texos_access_{}", crate::uuid()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("ai_connections.json");
        set_mark_in(&d, "https://a/v1", |m| m.allowed = true).unwrap();
        set_mark_in(&d, "https://a/v1", |m| m.auth = true).unwrap();
        assert!(mark_in(&d, "https://a/v1").allowed && mark_in(&d, "https://a/v1").auth);
        assert_eq!(mark_in(&d, "https://a/v1x"), Mark::default());
        // 知らない項目は残す。印が無くなった行は消す。
        std::fs::write(&f, r#"{"connections":[{"endpoint":"u","allowed":true,"label":"名"},{"endpoint":"v","allowed":true}]}"#).unwrap();
        set_mark_in(&d, "u", |m| m.allowed = false).unwrap();
        set_mark_in(&d, "v", |m| m.allowed = false).unwrap();
        let s = std::fs::read_to_string(&f).unwrap();
        assert!(s.contains("名") && !s.contains("\"v\""), "{s}");
        // 壊れたファイルは「許していない」とみなし、上書きもしない。
        std::fs::write(&f, "{").unwrap();
        assert!(!mark_in(&d, "u").allowed);
        assert!(set_mark_in(&d, "u", |m| m.allowed = true).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn keys_are_cleaned_and_hidden() {
        assert_eq!(Key::parse(" Bearer abc-123 \n").unwrap().0, "abc-123");
        for bad in ["", "  ", "a b", "あいう", "a\nb"] {
            assert!(Key::parse(bad).is_err(), "{bad:?}");
        }
        let k = Key::parse("abc-123").unwrap();
        assert_eq!(format!("{k:?} {:?}", k.header().unwrap()), "Key(***) Sensitive");
    }

    #[test]
    fn extra_params_refuse_keys() {
        for bad in [json!({"api_key":"x"}), json!({"API-Key":"x"}), json!({"a":{"b":[{"access_token":"x"}]}}), json!({"token":"x"}), json!({"h":"Bearer abcdefghijk"}), json!({"x":"sk-abcdefghijkl"})] {
            assert!(check_no_key(&bad).is_err(), "{bad}");
        }
        for ok in [json!({"max_tokens":10}), json!({"prompt_cache_key":"a"}), json!({"eos_token":"</s>"}), json!({"api_key":""}), json!({"stop":["a"],"chat_template_kwargs":{"enable_thinking":false}})] {
            assert!(check_no_key(&ok).is_ok(), "{ok}");
        }
    }
}
