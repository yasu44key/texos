// --- URL の MCP サーバーを使う側（V2.4 段階5e）-----------------------------------------------------
// docs/V2.4_段階5_ネットの外につなぐ_設計_2026-12-23.md §4.8。
// MCP の Streamable HTTP。版が2通りあるので両方話す:
// - 新しい版（2026-07-28）: 握手もセッションも無い。要求ごとに版と名乗りを付け、見出しにも写す。
// - 古い版（2025-03-26〜2025-11-25）: initialize で始め、Mcp-Session-Id を付け続ける。
// さらに古い HTTP+SSE（2024-11-05）と、ブラウザでログインする方式（OAuth）は作らない。
//
// 決まり（許しは mcp_client.rs が見る）:
// - 転送（リダイレクト）は追わない。キーは ai_access の置き場（メモリだけ）から、同じ URL にだけ付ける。
// - 中断できるよう、通信は小さな tokio の上で行い、やめるときは接続を閉じる。

use crate::ai_access;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

const MODERN: &str = "2026-07-28";
/// 古い版のうち話せるもの（先頭を名乗る）。
const LEGACY: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26"];
/// 返事の大きさの上限。
const BODY_MAX: usize = 32 * 1024 * 1024;

#[derive(Debug)]
pub(crate) enum Fail {
    /// つなぎ直せば通る見込みがある（セッション切れ・道具の定義が変わった）。中身は実行されていない。
    Stale(String),
    Other(String),
}

impl Fail {
    pub(crate) fn text(self) -> String {
        match self {
            Fail::Stale(s) | Fail::Other(s) => s,
        }
    }
}

/// 1回の POST（または続きを受ける GET）の結果。
struct Reply {
    status: u16,
    /// 頼みへの返事（JSON-RPC）。
    msg: Option<Value>,
    session: Option<String>,
    /// ログインの案内（WWW-Authenticate の resource_metadata）が付いていた。
    oauth: bool,
    /// 途中で切れた流れの、続きの受け取り方（古い版）。
    resume: Option<(String, u64)>,
}

pub(crate) struct Http {
    url: String,
    auth: bool,
    client: reqwest::Client,
    legacy: bool,
    version: String,
    session: Option<String>,
    next: AtomicU64,
    dead: AtomicBool,
    /// 道具ごとの、見出しにも写す引数（新しい版の x-mcp-header）。
    mirror: HashMap<String, Vec<(String, Vec<String>)>>,
}

/// 整えた URL。値は理由に含めない。
pub(crate) fn tidy(url: &str) -> Result<reqwest::Url, String> {
    crate::ai_http::check_secret(url).map_err(|_| "MCP サーバーの URL に、パスワードやキーは書けません（カードに残ってしまうため）。「API キー」の欄に入れてください".to_string())?;
    reqwest::Url::parse(url.trim())
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https") && u.has_host() && u.fragment().is_none())
        .ok_or_else(|| "MCP サーバーの URL を読めません（例: http://127.0.0.1:8000/mcp）".into())
}

/// キーの置き場での名前。AI の接続先とは混ぜない。
pub(crate) fn key_id(u: &reqwest::Url) -> String {
    format!("mcp {u}")
}

/// 送る直前の判断。付けるキーを返す。
fn key_for(u: &reqwest::Url, auth: bool) -> Result<Option<ai_access::Key>, String> {
    if !auth {
        return Ok(None);
    }
    let host = u.host_str().unwrap_or("");
    if !ai_access::inside(u) && u.scheme() != "https" {
        return Err(format!("{host} へは暗号化されない http:// でつなぐ設定なので、API キーを送りません。https:// の URL にしてください"));
    }
    ai_access::key_of(&key_id(u)).map(Some).ok_or_else(|| {
        format!("{host}: API キーが入っていません（キーは保存しないので、TexoS を開き直したら入れ直します）。スキルカードの設定の「API キー」に入れてください")
    })
}

/// 見出しに載せられる形（載せられない文字は、仕様の書き方で Base64 にする）。
fn header_value(s: &str) -> String {
    use base64::Engine;
    let plain = s.bytes().all(|b| (0x20..=0x7e).contains(&b) || b == b'\t') && s.trim() == s;
    if plain && !(s.starts_with("=?base64?") && s.ends_with("?=")) {
        s.to_string()
    } else {
        format!("=?base64?{}?=", base64::engine::general_purpose::STANDARD.encode(s))
    }
}

/// 道具の定義から、見出しに写す引数を集める。決まりに合わない印があれば Err（その道具は使わない）。
pub(crate) fn mirrored(schema: &Value) -> Result<Vec<(String, Vec<String>)>, String> {
    fn walk(s: &Value, path: &mut Vec<String>, out: &mut Vec<(String, Vec<String>)>) -> Result<(), String> {
        for (k, p) in s["properties"].as_object().into_iter().flatten() {
            path.push(k.clone());
            if let Some(h) = p.get("x-mcp-header") {
                let h = h.as_str().unwrap_or("");
                let ok = !h.is_empty() && HeaderName::from_bytes(h.as_bytes()).is_ok();
                if !ok || !matches!(p["type"].as_str(), Some("integer" | "string" | "boolean")) {
                    return Err(format!("引数 {k} の x-mcp-header が決まりに合いません"));
                }
                if out.iter().any(|(x, _)| x.eq_ignore_ascii_case(h)) {
                    return Err(format!("x-mcp-header の「{h}」が重なっています"));
                }
                out.push((h.to_string(), path.clone()));
            }
            walk(p, path, out)?;
            path.pop();
        }
        Ok(())
    }
    /// 印の付いた定義の数。properties の中の「名前」は印と取り違えない。
    fn count(s: &Value, names: bool) -> usize {
        match s {
            Value::Object(m) => {
                usize::from(!names && m.contains_key("x-mcp-header"))
                    + m.iter().map(|(k, v)| if !names && matches!(k.as_str(), "default" | "examples" | "enum" | "const") { 0 } else { count(v, !names && k == "properties") }).sum::<usize>()
            }
            Value::Array(a) => a.iter().map(|v| count(v, false)).sum(),
            _ => 0,
        }
    }
    let mut out = Vec::new();
    walk(schema, &mut Vec::new(), &mut out)?;
    if count(schema, false) != out.len() {
        return Err("x-mcp-header が、写せない場所に付いています".into());
    }
    Ok(out)
}

fn error_of(v: &Value) -> Option<(i64, String)> {
    let e = v.get("error").filter(|e| !e.is_null())?;
    let m = e["message"].as_str().map(String::from).unwrap_or_else(|| e.to_string());
    Some((e["code"].as_i64().unwrap_or(0), crate::ai_http::mask(&m).chars().take(1000).collect()))
}

/// SSE を1行ずつ読む。空行で1件がまとまる。
#[derive(Default)]
struct Sse {
    buf: Vec<u8>,
    data: String,
    last_id: Option<String>,
    retry: Option<u64>,
}

impl Sse {
    fn push(&mut self, chunk: &[u8]) -> Vec<Value> {
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        let mut at = 0;
        while let Some(n) = self.buf[at..].iter().position(|b| *b == b'\n') {
            let line = String::from_utf8_lossy(&self.buf[at..at + n]).trim_end_matches('\r').to_string();
            at += n + 1;
            if line.is_empty() {
                if let Ok(v) = serde_json::from_str(&std::mem::take(&mut self.data)) {
                    out.push(v);
                }
                continue;
            }
            let (k, v) = line.split_once(':').unwrap_or((&line, ""));
            let v = v.strip_prefix(' ').unwrap_or(v);
            match k {
                "data" => {
                    if !self.data.is_empty() {
                        self.data.push('\n');
                    }
                    self.data.push_str(v);
                }
                "id" => self.last_id = Some(v.to_string()),
                "retry" => self.retry = v.parse().ok(),
                _ => {}
            }
        }
        self.buf.drain(..at);
        out
    }
}

enum Stop {
    Cancelled,
    Timeout,
}

/// 通信を、中断と時間切れを見ながら最後まで進める。やめたら future を捨てる＝接続が閉じる。
fn drive<T: Send>(timeout: Duration, cancel: &AtomicBool, f: impl std::future::Future<Output = T> + Send) -> Result<T, Stop> {
    std::thread::scope(|s| {
        s.spawn(|| {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("tokio");
            rt.block_on(async {
                let started = Instant::now();
                let watch = async {
                    loop {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        if cancel.load(Ordering::Relaxed) {
                            return Stop::Cancelled;
                        }
                        if started.elapsed() > timeout {
                            return Stop::Timeout;
                        }
                    }
                };
                tokio::select! {
                    r = f => Ok(r),
                    s = watch => Err(s),
                }
            })
        })
        .join()
        .unwrap_or(Err(Stop::Cancelled))
    })
}

impl Http {
    /// つないで、どちらの版かを見分ける。返すのは接続と、サーバー自身の説明。
    pub(crate) fn open(url: &str, auth: bool, timeout: Duration, cancel: &AtomicBool) -> Result<(Http, String), String> {
        let u = tidy(url)?;
        let b = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(15));
        // 同じ PC・家の中へは、プロキシを通さない（キーや引数がそこで読めてしまう）。
        let b = if ai_access::inside(&u) { b.no_proxy() } else { b };
        let mut h = Http {
            url: u.to_string(),
            auth,
            client: b.build().map_err(|e| format!("HTTPクライアントの生成に失敗: {e}"))?,
            legacy: false,
            version: MODERN.into(),
            session: None,
            next: AtomicU64::new(1),
            dead: AtomicBool::new(false),
            mirror: HashMap::new(),
        };
        let r = h.exchange("server/discover", json!({}), &[], timeout, cancel).map_err(Fail::text)?;
        let speaks = |v: &Value| v.as_array().is_some_and(|a| a.iter().any(|x| x == MODERN));
        let knows_old = |v: &Value| v.as_array().is_some_and(|a| a.iter().filter_map(Value::as_str).any(|x| LEGACY.contains(&x)));
        let msg = r.msg.clone().unwrap_or_default();
        if r.status < 300 && speaks(&msg["result"]["supportedVersions"]) {
            return Ok((h, msg["result"]["instructions"].as_str().unwrap_or_default().trim().to_string()));
        }
        match error_of(&msg) {
            Some((-32022, _)) if !knows_old(&msg["error"]["data"]["supported"]) => {
                return Err(format!("このサーバーの MCP の版（{}）には対応していません", msg["error"]["data"]["supported"]));
            }
            Some((-32020 | -32021, m)) => return Err(format!("MCP サーバーに断られました: {m}")),
            _ => {}
        }
        // 新しい版を話さない → 古い版の始め方でやり直す。
        h.legacy = true;
        h.version.clear();
        let hello = json!({ "protocolVersion": LEGACY[0], "capabilities": {}, "clientInfo": client_info() });
        let r = h.exchange("initialize", hello, &[], timeout, cancel).map_err(Fail::text)?;
        let result = match (r.status, &r.msg) {
            (200..=299, Some(v)) if v.get("result").is_some_and(Value::is_object) => v["result"].clone(),
            (404 | 405, m) if m.as_ref().and_then(error_of).is_none() => {
                return Err(format!(
                    "この URL は MCP サーバーとして答えませんでした（{}）。URL の最後（/mcp など）を確かめてください。古い方式（HTTP+SSE。URL が /sse で終わるもの）には対応していません",
                    r.status
                ))
            }
            (s, m) => {
                let why = m.as_ref().and_then(error_of).map(|(_, m)| format!(": {m}")).unwrap_or_default();
                return Err(format!("MCP サーバーとして始められませんでした（{s}）{why}"));
            }
        };
        let v = result["protocolVersion"].as_str().unwrap_or("");
        if !LEGACY.contains(&v) {
            return Err(format!("このサーバーの MCP の版（{}）には対応していません", v.chars().take(40).collect::<String>()));
        }
        h.version = v.into();
        h.session = r.session;
        let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        match drive(timeout, cancel, h.post(&note, &[], None)) {
            Ok(r) => r.map_err(Fail::text)?,
            Err(s) => return Err(stop_text(s, timeout, "notifications/initialized")),
        };
        Ok((h, result["instructions"].as_str().unwrap_or_default().trim().to_string()))
    }

    /// 道具の定義を見て、見出しに写すものを覚える。false なら、その道具は使わない。
    pub(crate) fn learn(&mut self, tool: &str, schema: &Value) -> bool {
        if self.legacy {
            return true;
        }
        match mirrored(schema) {
            Ok(m) => {
                if !m.is_empty() {
                    self.mirror.insert(tool.into(), m);
                }
                true
            }
            Err(e) => {
                eprintln!("[mcp] 道具「{tool}」は使いません: {e}");
                false
            }
        }
    }

    pub(crate) fn alive(&self) -> bool {
        !self.dead.load(Ordering::SeqCst)
    }

    pub(crate) fn request(&self, method: &str, params: Value, timeout: Duration, cancel: &AtomicBool) -> Result<Value, Fail> {
        let mut extra = Vec::new();
        if method == "tools/call" && !self.legacy {
            let name = params["name"].as_str().unwrap_or_default();
            extra.push(("Mcp-Name".to_string(), header_value(name)));
            for (h, path) in self.mirror.get(name).into_iter().flatten() {
                let v = path.iter().fold(&params["arguments"], |v, k| &v[k.as_str()]);
                let v = match v {
                    Value::String(s) => s.clone(),
                    Value::Bool(b) => b.to_string(),
                    Value::Number(n) => n.to_string(),
                    _ => continue,
                };
                extra.push((format!("Mcp-Param-{h}"), header_value(&v)));
            }
        }
        let r = self.exchange(method, params, &extra, timeout, cancel)?;
        let gone = |f: Fail| {
            self.dead.store(true, Ordering::SeqCst);
            f
        };
        if self.legacy && self.session.is_some() && r.status == 404 {
            return Err(gone(Fail::Stale("MCP サーバーとの接続が切れました".into())));
        }
        match r.msg.as_ref().map(|v| (error_of(v), v)) {
            Some((Some((-32020, m)), _)) => Err(gone(Fail::Stale(m))),
            Some((Some((_, m)), _)) => {
                // 起動し直したサーバーは、前のセッションを 400 で断ることがある。次はつなぎ直す。
                if r.status >= 400 {
                    self.dead.store(true, Ordering::SeqCst);
                }
                Err(Fail::Other(m))
            }
            Some((None, v)) if r.status < 300 && v.get("result").is_some() => {
                match v["result"]["resultType"].as_str() {
                    None | Some("complete") => Ok(v["result"].clone()),
                    Some("input_required") => Err(Fail::Other("この道具は途中で追加の入力を求めました。TexoS は、その方式に対応していません".into())),
                    Some(_) => Err(Fail::Other("MCP サーバーの返事を読めません（知らない種類の結果）".into())),
                }
            }
            _ => Err(gone(Fail::Other(format!("MCP サーバーから、返事になる答えがありませんでした（{}）", r.status)))),
        }
    }

    /// 頼みを1つ送り、その返事を待つ。
    fn exchange(&self, method: &str, mut params: Value, extra: &[(String, String)], timeout: Duration, cancel: &AtomicBool) -> Result<Reply, Fail> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let mut heads = Vec::new();
        if !self.legacy {
            params["_meta"] = json!({
                "io.modelcontextprotocol/protocolVersion": self.version,
                "io.modelcontextprotocol/clientInfo": client_info(),
                "io.modelcontextprotocol/clientCapabilities": {},
            });
            heads.push(("Mcp-Method".to_string(), method.to_string()));
        }
        heads.extend_from_slice(extra);
        let body = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let work = async {
            let mut r = self.post(&body, &heads, Some(id)).await?;
            // 古い版: サーバーは途中で接続を切り、続きを取りに来させてよい。
            while let Some((last, wait)) = r.resume.take().filter(|_| self.legacy && r.msg.is_none()) {
                tokio::time::sleep(Duration::from_millis(wait.clamp(100, 30_000))).await;
                r = self.send(self.client.get(&self.url).header("Last-Event-ID", last), &[], Some(id)).await?;
            }
            Ok(r)
        };
        match drive(timeout, cancel, work) {
            Ok(r) => r,
            Err(s) => {
                // 新しい版は、接続を閉じたことが取り消しの合図。古い版は知らせる。
                if self.legacy && method != "initialize" {
                    let note = json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": id, "reason": "cancelled" } });
                    let _ = drive(Duration::from_secs(2), &AtomicBool::new(false), self.post(&note, &[], None));
                }
                Err(Fail::Other(stop_text(s, timeout, method)))
            }
        }
    }

    async fn post(&self, body: &Value, heads: &[(String, String)], id: Option<u64>) -> Result<Reply, Fail> {
        self.send(self.client.post(&self.url).json(body), heads, id).await
    }

    fn common(&self) -> Result<HeaderMap, Fail> {
        let u = tidy(&self.url).map_err(Fail::Other)?;
        let mut h = HeaderMap::new();
        h.insert(reqwest::header::ACCEPT, HeaderValue::from_static("application/json, text/event-stream"));
        // 古い版の initialize では、まだ版が決まっていないので付けない。
        if let Some(v) = HeaderValue::from_str(&self.version).ok().filter(|v| !v.is_empty()) {
            h.insert("MCP-Protocol-Version", v);
        }
        if let Some(v) = self.session.as_ref().and_then(|s| HeaderValue::from_str(s).ok()) {
            h.insert("Mcp-Session-Id", v);
        }
        if let Some(k) = key_for(&u, self.auth).map_err(Fail::Other)? {
            h.insert(reqwest::header::AUTHORIZATION, k.header().map_err(Fail::Other)?);
        }
        Ok(h)
    }

    /// 送って、id の返事が届くまで読む（id が None なら返事は待たない）。
    async fn send(&self, req: reqwest::RequestBuilder, heads: &[(String, String)], id: Option<u64>) -> Result<Reply, Fail> {
        let mut h = self.common()?;
        for (k, v) in heads {
            let k = HeaderName::from_bytes(k.as_bytes()).map_err(|_| Fail::Other("見出しにできない名前です".into()))?;
            h.insert(k, HeaderValue::from_str(v).map_err(|_| Fail::Other("見出しにできない値です".into()))?);
        }
        let net = |e: reqwest::Error| {
            self.dead.store(true, Ordering::SeqCst);
            let e = e.without_url();
            Fail::Other(if e.is_connect() { format!("MCP サーバーにつながりません（{}）。動いているか、URL が正しいか確かめてください", crate::ai_http::shown(&self.url)) } else { format!("MCP サーバーとの通信に失敗しました: {e}") })
        };
        let mut resp = req.headers(h).send().await.map_err(net)?;
        let status = resp.status().as_u16();
        let head = |k: &str| resp.headers().get(k).and_then(|v| v.to_str().ok()).map(String::from);
        let mut r = Reply {
            status,
            msg: None,
            session: head("mcp-session-id"),
            oauth: head("www-authenticate").is_some_and(|v| v.contains("resource_metadata")),
            resume: None,
        };
        if resp.status().is_redirection() {
            return Err(Fail::Other(format!("MCP サーバーは別の場所へ案内しました（{status}）。案内先へは何も送っていません。URL を確かめてください")));
        }
        if matches!(status, 401 | 403) {
            return Err(Fail::Other(self.refused(status, r.oauth)));
        }
        let Some(id) = id else { return Ok(r) };
        let sse = head("content-type").is_some_and(|t| t.to_ascii_lowercase().starts_with("text/event-stream"));
        let mut read = 0;
        let mut whole = Vec::new();
        let mut s = Sse::default();
        while let Some(c) = resp.chunk().await.map_err(net)? {
            read += c.len();
            if read > BODY_MAX {
                return Err(Fail::Other("MCP サーバーの返事が大きすぎます".into()));
            }
            if !sse {
                whole.extend_from_slice(&c);
                continue;
            }
            for v in s.push(&c) {
                if v.get("method").is_some() {
                    self.answer(&v).await;
                } else if v["id"] == id || (v["id"].is_null() && v.get("error").is_some()) {
                    r.msg = Some(v);
                    return Ok(r);
                }
            }
        }
        if sse {
            r.resume = s.last_id.map(|i| (i, s.retry.unwrap_or(1000)));
        } else {
            r.msg = serde_json::from_slice(&whole).ok().filter(Value::is_object);
        }
        Ok(r)
    }

    /// 古い版では、サーバーが流れの途中で頼みを送ってくる。ping にだけ答え、ほかは「無い」と返す。
    async fn answer(&self, v: &Value) {
        let Some(id) = v.get("id").filter(|i| self.legacy && !i.is_null()) else { return };
        let body = if v["method"] == "ping" {
            json!({ "jsonrpc": "2.0", "id": id, "result": {} })
        } else {
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } })
        };
        if let Ok(h) = self.common() {
            let _ = self.client.post(&self.url).headers(h).json(&body).send().await;
        }
    }

    fn refused(&self, status: u16, oauth: bool) -> String {
        let host = tidy(&self.url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
        let login = if oauth { "。ブラウザでログインする方式（OAuth）のサーバーのようです。TexoS はその方式に対応していないので、API キーを発行できる場合だけ使えます" } else { "" };
        match (status, self.auth) {
            (401, false) => format!("{host} は API キーを求めています（401）。スキルカードの設定の「API キー」に入れてください{login}"),
            (401, true) => format!("{host} が API キーを受け付けませんでした（401）。キーが正しいか、期限が切れていないか確かめてください{login}"),
            _ => format!("{host} に断られました（{status}）。キーの権限か、サーバー側の許可の設定を確かめてください{login}"),
        }
    }
}

impl Drop for Http {
    fn drop(&mut self) {
        // 古い版のセッションは、終わりを知らせる（受け付けないサーバーもあるので、結果は見ない）。
        if self.session.is_some() && self.alive() {
            if let Ok(h) = self.common() {
                let _ = drive(Duration::from_secs(2), &AtomicBool::new(false), self.client.delete(&self.url).headers(h).send());
            }
        }
    }
}

fn client_info() -> Value {
    json!({ "name": "TexoS", "version": env!("CARGO_PKG_VERSION") })
}

fn stop_text(s: Stop, timeout: Duration, method: &str) -> String {
    match s {
        Stop::Cancelled => "中断されました".into(),
        Stop::Timeout => format!("{} 秒待っても返事がありません（{method}）", timeout.as_secs()),
    }
}

// --- 設定画面 -----------------------------------------------------------------------------------

#[derive(serde::Serialize, Debug)]
pub(crate) struct UrlView {
    outside: bool,
    /// 外で、暗号化されない（キーは送らない）。
    plain: bool,
    /// 入っているかどうかだけ。中身は返さない。
    has_key: bool,
}

/// key: 無し＝様子を見るだけ、空＝消す。
#[tauri::command]
pub(crate) fn mcp_url_key(url: String, key: Option<String>) -> Result<UrlView, String> {
    let u = tidy(&url)?;
    let id = key_id(&u);
    let outside = !ai_access::inside(&u);
    let plain = outside && u.scheme() != "https";
    match key.as_deref().map(str::trim) {
        None => {}
        Some("") => ai_access::drop_key(&id),
        Some(_) if plain => return Err("暗号化されない http:// の接続先なので、キーは送れません。https:// の URL にしてください".into()),
        Some(k) => ai_access::put_key(&id, k)?,
    }
    Ok(UrlView { outside, plain, has_key: ai_access::key_of(&id).is_some() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_client::{self, McpServer};

    struct Fake(std::process::Child, u16);
    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = self.0.kill();
        }
    }
    impl Fake {
        fn new(mode: &str) -> Fake {
            let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
            let py = std::env::var("TEXOS_TEST_PYTHON").unwrap_or_else(|_| "python".into());
            let c = std::process::Command::new(py).args(["-c", include_str!("mcp_http_fake.py"), &port.to_string(), mode]).spawn().unwrap();
            for _ in 0..100 {
                if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Fake(c, port)
        }
        fn url(&self) -> String {
            format!("http://127.0.0.1:{}/mcp", self.1)
        }
        fn log(&self) -> Value {
            reqwest::blocking::get(format!("http://127.0.0.1:{}/log", self.1)).unwrap().json().unwrap()
        }
        fn server(&self, auth: bool) -> McpServer {
            McpServer { url: self.url(), auth, ..Default::default() }
        }
    }
    static NO: AtomicBool = AtomicBool::new(false);

    #[test]
    fn talks_to_a_modern_server() {
        let f = Fake::new("modern");
        let c = mcp_client::open(&f.server(false), &NO).unwrap();
        assert_eq!(c.instructions, "new rules");
        // 決まりに合わない印の付いた道具は使わない。
        assert_eq!(c.tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["echo.text", "slow", "ask", "fail", "cut"]);
        assert_eq!(c.call("echo.text", &json!({ "t": "あ", "n": 3 }), &NO).unwrap(), "echo あ");
        assert!(c.call("ask", &json!({}), &NO).unwrap_err().text().contains("追加の入力"));
        assert_eq!(c.call("fail", &json!({}), &NO).unwrap_err().text(), "bad");
        // 中断はすぐ効き、サーバーは接続が閉じたことに気づく。
        let t = Instant::now();
        let stop = AtomicBool::new(false);
        std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(300));
                stop.store(true, Ordering::Relaxed);
            });
            assert!(c.call("slow", &json!({}), &stop).unwrap_err().text().contains("中断"));
        });
        assert!(t.elapsed() < Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(600));
        let log = f.log();
        assert_eq!(log["closed"], 1);
        let all = log["log"].as_array().unwrap();
        assert!(all.iter().all(|x| x["m"] != "initialize" && x["m"] != "notifications/cancelled" && x["h"]["mcp-session-id"].is_null()));
        let call = all.iter().find(|x| x["m"] == "tools/call").unwrap();
        assert_eq!((&call["h"]["mcp-name"], &call["h"]["mcp-param-text"]), (&json!("echo.text"), &json!("=?base64?44GC?=")));
        assert!(call["h"]["authorization"].is_null());
    }

    #[test]
    fn talks_to_a_legacy_server() {
        let f = Fake::new("legacy");
        let s = f.server(false);
        let c = mcp_client::open(&s, &NO).unwrap();
        assert_eq!((c.instructions.as_str(), c.tools.len()), ("old rules", 6));
        assert_eq!(c.call("echo.text", &json!({ "t": "あ" }), &NO).unwrap(), "echo あ");
        // 途中で切れた流れの続きを取りに行く。
        assert_eq!(c.call("cut", &json!({}), &NO).unwrap(), "resumed");
        // セッションが切れたら、つなぎ直せば通る。
        assert_eq!(c.call("expire", &json!({}), &NO).unwrap_err().text(), "bad");
        assert!(matches!(c.call("echo.text", &json!({ "t": "b" }), &NO), Err(Fail::Stale(_))));
        let c2 = mcp_client::open(&s, &NO).unwrap();
        assert_eq!(c2.call("echo.text", &json!({ "t": "b" }), &NO).unwrap(), "echo b");
        let log = f.log();
        let all = log["log"].as_array().unwrap();
        let at = |m: &str| all.iter().find(|x| x["m"] == m).unwrap().clone();
        assert!(at("initialize")["h"]["mcp-protocol-version"].is_null());
        let l = at("tools/list");
        assert_eq!((&l["h"]["mcp-session-id"], &l["h"]["mcp-protocol-version"]), (&json!("s1"), &json!("2025-06-18")));
        assert!(l["b"]["params"]["_meta"].is_null());
        assert!(all.iter().any(|x| x["b"]["id"] == "p1" && x["b"]["result"].is_object()), "ping に答える");
    }

    #[test]
    fn keys_go_only_to_the_same_url() {
        let f = Fake::new("key");
        let open = |auth| mcp_client::open(&f.server(auth), &NO).err();
        let e = open(false).unwrap();
        assert!(e.contains("API キーを求めています") && e.contains("OAuth"), "{e}");
        assert!(open(true).unwrap().contains("入っていません"));
        let n = f.log()["log"].as_array().unwrap().len();
        assert_eq!(n, 1, "キーが無いのに送った");
        assert!(mcp_url_key(f.url(), Some("wrong-mcp-key".into())).unwrap().has_key);
        let e = open(true).unwrap();
        assert!(e.contains("受け付けません") && !e.contains("wrong-mcp-key"), "{e}");
        mcp_url_key(f.url(), Some("Bearer dummy-mcp-key".into())).unwrap();
        assert!(open(true).is_none());
        // 道が違えば別のもの。AI の接続先としても見えない。
        assert!(!mcp_url_key(format!("{}2", f.url()), None).unwrap().has_key);
        assert!(ai_access::key_of(&f.url()).is_none());
        assert!(!mcp_url_key(f.url(), Some("".into())).unwrap().has_key);
        assert!(mcp_url_key("http://h.example/mcp".into(), Some("k-123".into())).unwrap_err().contains("暗号化"));
        // カードに auth の印が無ければ、キーがあっても付けない。
        let u = tidy("https://h.example/mcp").unwrap();
        ai_access::put_key(&key_id(&u), "k-123").unwrap();
        assert!(key_for(&u, false).unwrap().is_none() && key_for(&u, true).unwrap().is_some());
        ai_access::drop_key(&key_id(&u));
    }

    #[test]
    fn refusals_explain_themselves() {
        let e = |m: &str| mcp_client::open(&Fake::new(m).server(false), &NO).err().unwrap();
        assert!(e("sse_only").contains("HTTP+SSE"));
        assert!(e("moved").contains("案内先へは何も送っていません"));
        let s = McpServer { url: "http://127.0.0.1:9/mcp".into(), ..Default::default() };
        assert!(mcp_client::open(&s, &NO).err().unwrap().contains("つながりません"));
        let e = mcp_client::connect(&McpServer { url: "https://h.example/mcp".into(), ..Default::default() }, &NO).err().unwrap();
        assert!(e.contains("まだ許可されていない") && e.contains("h.example"));
        for bad in ["http://me:hunter2@h/mcp", "https://h/mcp?api_key=hunter2", "ftp://h/x", "h/mcp", "https://h/mcp#x"] {
            let e = McpServer { url: bad.into(), ..Default::default() }.check().unwrap_err();
            assert!(!e.contains("hunter2"), "{e}");
        }
        assert!(McpServer { url: "https://h/mcp?profile=a".into(), ..Default::default() }.check().is_ok());
        assert!(McpServer { url: "https://h/mcp".into(), command: "x".into(), ..Default::default() }.check().is_err());
    }

    #[test]
    fn header_rules() {
        assert_eq!(header_value("us-west1"), "us-west1");
        assert_eq!(header_value(" padded "), "=?base64?IHBhZGRlZCA=?=");
        assert_eq!(header_value("line1\nline2"), "=?base64?bGluZTEKbGluZTI=?=");
        assert_eq!(header_value("=?base64?literal?="), "=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=");
        let p = |v: Value| mirrored(&json!({ "type": "object", "properties": v }));
        assert_eq!(p(json!({ "a": { "type": "object", "properties": { "b": { "type": "boolean", "x-mcp-header": "B" } } } })).unwrap(), [("B".to_string(), vec!["a".to_string(), "b".to_string()])]);
        // 「x-mcp-header」という名前の引数は、印ではない。
        assert!(p(json!({ "x-mcp-header": { "type": "string" } })).unwrap().is_empty());
        for bad in [
            json!({ "a": { "type": "number", "x-mcp-header": "A" } }),
            json!({ "a": { "type": "string", "x-mcp-header": "" } }),
            json!({ "a": { "type": "string", "x-mcp-header": "a b" } }),
            json!({ "a": { "type": "string", "x-mcp-header": "A" }, "b": { "type": "string", "x-mcp-header": "a" } }),
            json!({ "a": { "anyOf": [{ "type": "string", "x-mcp-header": "A" }] } }),
        ] {
            assert!(p(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn sse_survives_odd_chunks() {
        let text = "id: 7\nretry: 50\ndata: {\"a\":\ndata: \"あ\"}\n\n: c\r\ndata: {\"b\":1}\r\n\r\n".as_bytes();
        for n in [1, 3, 1000] {
            let mut s = Sse::default();
            let got: Vec<Value> = text.chunks(n).flat_map(|c| s.push(c)).collect();
            assert_eq!(got, [json!({ "a": "あ" }), json!({ "b": 1 })]);
            assert_eq!((s.last_id.as_deref(), s.retry), (Some("7"), Some(50)));
        }
    }
}
