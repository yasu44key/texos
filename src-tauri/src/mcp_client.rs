// --- MCP サーバーを使う側（V2.4 段階2・5e）-------------------------------------------------
// docs/V2.4_スキルカードと台帳_構想_2026-12-23.md §5.4・§8.7。
// スキルカード（skill_source:"mcp"）に書かれたプログラムを子プロセスとして起動し、標準入出力で
// 1行1 JSON-RPC をやり取りする。URL で書かれたもの（skill_source:"mcp_http"）は mcp_http.rs が話す。TexoS を外から動かす口（mcp_bridge.rs）とは向きが逆。
//
// 決まり:
// - 起動してよいかは「この PC で人が許したか」で決める（app_data/mcp_trust.json に起動方法の
//   ハッシュを持つ）。カードには書かない＝人から貰ったプロジェクトが勝手に起動することはない。
// - キーの本体はカードに保存させない（check）。環境変数の名前 ${NAME} で書いてもらう。
// - サーバーは使うときに起動し、しばらく使わなければ止める。TexoS が終われば一緒に終わる。

use crate::mcp_http::{self, Fail, Http};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const PROTOCOL: &str = "2025-06-18";
/// 起動と最初のやり取り。uvx / npx は初回に取り寄せるので長めに待つ。
const START_TIMEOUT: Duration = Duration::from_secs(120);
const LIST_TIMEOUT: Duration = Duration::from_secs(30);
/// 道具1回の上限（中断はいつでも効く）。
const CALL_TIMEOUT: Duration = Duration::from_secs(600);
/// これだけ使わなければ止める。
const IDLE: Duration = Duration::from_secs(600);
const STDERR_TAIL: usize = 1500;

/// サーバーの起動方法か URL。LM Studio・Claude の mcp.json の1件と同じ形。
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct McpServer {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub command: String,
    /// URL のサーバー。書いてあれば、起動はせずここへつなぐ。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
    /// URL のサーバーに API キーが要る（キーの本体は書かない）。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auth: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
}

impl McpServer {
    /// 起動方法が同じかを見分ける印。どこか1つでも変われば別物（＝もう一度許しが要る）。
    fn key(&self) -> String {
        let s = match self.is_url() {
            true => json!(["url", mcp_http::tidy(&self.url).map(String::from).unwrap_or_default(), self.auth]),
            false => json!([self.command, self.args, self.env]),
        };
        let s = s.to_string();
        Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
    }

    pub(crate) fn is_url(&self) -> bool {
        !self.url.trim().is_empty()
    }

    /// 人に見せる起動の1行（URL のサーバーなら、つなぐ先）。
    pub(crate) fn line(&self) -> String {
        if self.is_url() {
            return mcp_http::tidy(&self.url).map(String::from).unwrap_or_default();
        }
        let q = |s: &String| if s.is_empty() || s.contains(' ') { format!("\"{s}\"") } else { s.clone() };
        std::iter::once(&self.command).chain(&self.args).map(q).collect::<Vec<_>>().join(" ")
    }

    /// 保存・起動の前の検査。
    pub(crate) fn check(&self) -> Result<(), String> {
        let c = self.command.trim();
        if self.is_url() {
            if !c.is_empty() || !self.args.is_empty() || !self.env.is_empty() {
                return Err("MCP サーバーは、URL か起動するプログラムのどちらか一方だけを書いてください".into());
            }
            return mcp_http::tidy(&self.url).map(|_| ());
        }
        if c.is_empty() {
            return Err("起動するプログラム（command）を書いてください".into());
        }
        // 相対パスはプロジェクトの中のプログラムを指しうる（中身が入れ替わっても気づけない）ので使わない。
        if !Path::new(c).is_absolute() && c.contains(['/', '\\']) {
            return Err(format!("プログラムは名前だけ（例: uvx）か、フルパスで書いてください: {c}"));
        }
        if self.args.iter().any(|a| a.replace('\\', "/").ends_with("texos_mcp.py")) {
            return Err("TexoS 自身を使うときは、「道具の出どころ」で TexoS を選んでください".into());
        }
        for (k, v) in &self.env {
            if secret_name(k) && !v.is_empty() && env_ref(v).is_none() {
                return Err(format!(
                    "環境変数 {k} はキーのようなので、カードには保存できません。Windows の環境変数に入れて、ここには ${{{k}}} と書いてください"
                ));
            }
        }
        for (i, a) in self.args.iter().enumerate() {
            let (name, value) = match a.split_once('=') {
                Some((n, v)) => (n, v),
                None => (a.as_str(), self.args.get(i + 1).map(String::as_str).unwrap_or("")),
            };
            if name.starts_with('-') && secret_name(name) && !value.is_empty() && !value.starts_with('-') {
                return Err(format!(
                    "引数 {name} はキーのようなので、カードには保存できません。環境変数で渡せるサーバーなら、環境変数の欄に ${{名前}} の形で書いてください"
                ));
            }
        }
        Ok(())
    }
}

/// キー・合言葉らしい名前か。
fn secret_name(k: &str) -> bool {
    let k = k.to_ascii_uppercase().replace('-', "_");
    k.split('_').any(|w| matches!(w, "KEY" | "APIKEY" | "TOKEN" | "SECRET" | "PASSWORD" | "PASSWD" | "PASS" | "PAT" | "AUTH" | "CREDENTIAL" | "CREDENTIALS"))
        || k.ends_with("KEY") || k.ends_with("TOKEN") || k.ends_with("SECRET") || k.ends_with("PASSWORD")
}

/// `${NAME}` なら NAME。
fn env_ref(v: &str) -> Option<&str> {
    v.trim().strip_prefix("${")?.strip_suffix('}').filter(|n| !n.is_empty())
}

/// サーバーが持つ道具1つ。
#[derive(Serialize, Clone, Debug)]
pub struct McpTool {
    pub name: String,
    pub description: String,
    #[serde(skip)]
    pub schema: Value,
    /// サーバーの自己申告（表示だけに使う。許しの判断には使わない）。
    pub read_only: bool,
}

// --- 許し ---------------------------------------------------------------------------------------

static APP_DATA: OnceLock<PathBuf> = OnceLock::new();
static TRUST_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn init(app_data: &Path) {
    let _ = APP_DATA.set(app_data.to_path_buf());
}

fn read_trust(dir: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(dir.join("mcp_trust.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn is_trusted_in(dir: &Path, s: &McpServer) -> bool {
    read_trust(dir).contains_key(&s.key())
}

fn trust_in(dir: &Path, s: &McpServer) -> Result<(), String> {
    let _g = TRUST_LOCK.lock().unwrap();
    let mut m = read_trust(dir);
    // 値は人が読むための起動の1行。
    m.insert(s.key(), s.line());
    let t = serde_json::to_string_pretty(&m).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("mcp_trust.json"), t).map_err(|e| format!("許可を記録できません: {e}"))
}

fn is_trusted(s: &McpServer) -> bool {
    APP_DATA.get().is_some_and(|d| is_trusted_in(d, s))
}

// --- 子プロセスとのやり取り ------------------------------------------------------------------------

type Waiting = Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>;

/// 起動した子プロセス。
struct Proc {
    child: Mutex<Child>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    waiting: Waiting,
    dead: Arc<AtomicBool>,
    stderr: Arc<Mutex<String>>,
    next: AtomicU64,
}

enum Link {
    Proc(Proc),
    Http(Box<Http>),
}

pub struct Conn {
    link: Link,
    /// いま待っている呼び出しの数（使っている最中に止めない）。
    busy: AtomicUsize,
    last: Mutex<Instant>,
    pub instructions: String,
    pub tools: Vec<McpTool>,
}

fn send_line(stdin: &Mutex<Option<ChildStdin>>, v: &Value) -> Result<(), String> {
    let mut g = stdin.lock().unwrap();
    let w = g.as_mut().ok_or("サーバーは止まっています")?;
    w.write_all(format!("{v}\n").as_bytes())
        .and_then(|_| w.flush())
        .map_err(|e| format!("サーバーへ送れません: {e}"))
}

/// 名前だけのプログラムを PATH から探す（npx は npx.cmd なので、Command だけでは見つからない）。
#[cfg(windows)]
fn resolve(command: &str) -> PathBuf {
    let c = Path::new(command);
    if c.is_absolute() {
        return c.to_path_buf();
    }
    let exts = ["", ".exe", ".cmd", ".bat"];
    let has_ext = c.extension().is_some();
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .filter(|d| d.is_absolute())
        .flat_map(|d| exts.iter().map(move |e| (e.is_empty(), d.join(format!("{command}{e}")))))
        // 拡張子なしの同名ファイル（npx のシェル用など）は Windows では起動できない。
        .find(|(bare, p)| (!*bare || has_ext) && p.is_file())
        .map(|(_, p)| p)
        .unwrap_or_else(|| c.to_path_buf())
}
#[cfg(not(windows))]
fn resolve(command: &str) -> PathBuf {
    PathBuf::from(command)
}

impl Proc {
    fn start(s: &McpServer) -> Result<Proc, String> {
        let mut c = Command::new(resolve(s.command.trim()));
        c.args(&s.args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Some(h) = dirs::home_dir() {
            c.current_dir(h);
        }
        for (k, v) in &s.env {
            match env_ref(v) {
                Some(n) => {
                    let val = std::env::var(n)
                        .map_err(|_| format!("環境変数 {n} が見つかりません（設定したあとは TexoS を起動し直してください）"))?;
                    c.env(k, val);
                }
                None => {
                    c.env(k, v);
                }
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = c.spawn().map_err(|e| format!("起動できません（{}）: {e}", s.command))?;
        crate::runtime::searxng::bind_to_texos_lifetime(&child);
        let stdin = Arc::new(Mutex::new(child.stdin.take()));
        let stdout = child.stdout.take().ok_or("標準出力を開けません")?;
        let errout = child.stderr.take().ok_or("標準エラーを開けません")?;
        let waiting: Waiting = Default::default();
        let dead = Arc::new(AtomicBool::new(false));
        let stderr = Arc::new(Mutex::new(String::new()));

        {
            let (waiting, dead, stdin) = (waiting.clone(), dead.clone(), stdin.clone());
            std::thread::spawn(move || {
                let mut r = BufReader::new(stdout);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match r.read_until(b'\n', &mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                    // JSON でない行（起動の案内など）は読み飛ばす。
                    let Ok(v) = serde_json::from_slice::<Value>(&buf) else { continue };
                    if v.get("method").is_some() {
                        // サーバーからの頼み。ping にだけ答え、ほかは「無い」と返す（待たせない）。
                        let Some(id) = v.get("id").filter(|i| !i.is_null()) else { continue };
                        let reply = if v["method"] == "ping" {
                            json!({ "jsonrpc": "2.0", "id": id, "result": {} })
                        } else {
                            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } })
                        };
                        let _ = send_line(&stdin, &reply);
                    } else if let Some(tx) = v["id"].as_u64().and_then(|id| waiting.lock().unwrap().remove(&id)) {
                        let _ = tx.send(v);
                    }
                }
                dead.store(true, Ordering::SeqCst);
                waiting.lock().unwrap().clear(); // 待っている側は切断として気づく
            });
        }
        {
            // 標準エラーは読み続ける（読まないと相手が詰まる）。末尾だけ、起動に失敗したときの説明に使う。
            let stderr = stderr.clone();
            std::thread::spawn(move || {
                let mut r = errout;
                let mut buf = [0u8; 4096];
                while let Ok(n) = r.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let mut g = stderr.lock().unwrap();
                    g.push_str(&String::from_utf8_lossy(&buf[..n]));
                    let over = g.chars().count().saturating_sub(STDERR_TAIL);
                    if over > 0 {
                        *g = g.chars().skip(over).collect();
                    }
                }
            });
        }

        Ok(Proc { child: Mutex::new(child), stdin, waiting, dead, stderr, next: AtomicU64::new(1) })
    }

    /// 始めの挨拶。返すのはサーバー自身の説明。
    fn hello(&self, cancel: &AtomicBool) -> Result<String, String> {
        let init = self.request(
            "initialize",
            json!({ "protocolVersion": PROTOCOL, "capabilities": {},
                    "clientInfo": { "name": "TexoS", "version": env!("CARGO_PKG_VERSION") } }),
            START_TIMEOUT,
            cancel,
        )?;
        send_line(&self.stdin, &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))?;
        Ok(init["instructions"].as_str().unwrap_or_default().trim().to_string())
    }

    fn alive(&self) -> bool {
        !self.dead.load(Ordering::SeqCst)
    }

    fn request(&self, method: &str, params: Value, timeout: Duration, cancel: &AtomicBool) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.waiting.lock().unwrap().insert(id, tx);
        if !self.alive() {
            self.waiting.lock().unwrap().remove(&id);
            return Err("MCP サーバーが終了しました".into());
        }
        let give_up = |why: &str| {
            self.waiting.lock().unwrap().remove(&id);
            if method != "initialize" {
                let _ = send_line(&self.stdin, &json!({ "jsonrpc": "2.0", "method": "notifications/cancelled",
                    "params": { "requestId": id, "reason": why } }));
            }
        };
        if let Err(e) = send_line(&self.stdin, &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })) {
            self.waiting.lock().unwrap().remove(&id);
            return Err(e);
        }
        let started = Instant::now();
        loop {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(v) => {
                    if let Some(e) = v.get("error").filter(|e| !e.is_null()) {
                        return Err(e["message"].as_str().map(String::from).unwrap_or_else(|| e.to_string()));
                    }
                    return Ok(v["result"].clone());
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err("MCP サーバーが終了しました".into()),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            if cancel.load(Ordering::Relaxed) {
                give_up("cancelled by user");
                return Err("中断されました".into());
            }
            if started.elapsed() > timeout {
                give_up("timeout");
                return Err(format!("{} 秒待っても返事がありません（{method}）", timeout.as_secs()));
            }
        }
    }

    /// 失敗の説明に、標準エラーの末尾を添える。
    fn explain(&self, e: String) -> String {
        let tail = self.stderr.lock().unwrap().trim().to_string();
        if tail.is_empty() { e } else { format!("{e}\n（サーバーの出力の末尾）\n{tail}") }
    }
}

impl Conn {
    fn start(s: &McpServer, cancel: &AtomicBool) -> Result<Conn, String> {
        s.check()?;
        let (link, instructions) = if s.is_url() {
            let (h, i) = Http::open(&s.url, s.auth, LIST_TIMEOUT, cancel)?;
            (Link::Http(Box::new(h)), i)
        } else {
            // 失敗したら Drop が子プロセスを止める。
            let p = Proc::start(s)?;
            let i = p.hello(cancel).map_err(|e| p.explain(e))?;
            (Link::Proc(p), i)
        };
        let mut conn = Conn { link, busy: AtomicUsize::new(0), last: Mutex::new(Instant::now()), instructions, tools: vec![] };
        conn.read_tools(cancel).map_err(|e| match &conn.link {
            Link::Proc(p) => p.explain(e),
            Link::Http(_) => e,
        })?;
        Ok(conn)
    }

    fn read_tools(&mut self, cancel: &AtomicBool) -> Result<(), String> {
        let mut cursor: Option<String> = None;
        for _ in 0..50 {
            let p = cursor.take().map(|c| json!({ "cursor": c })).unwrap_or(json!({}));
            let r = self.request("tools/list", p, LIST_TIMEOUT, cancel).map_err(Fail::text)?;
            for t in r["tools"].as_array().into_iter().flatten() {
                let Some(name) = t["name"].as_str().filter(|n| !n.is_empty()) else { continue };
                if let Link::Http(h) = &mut self.link {
                    if !h.learn(name, &t["inputSchema"]) {
                        continue;
                    }
                }
                self.tools.push(McpTool {
                    name: name.into(),
                    description: t["description"].as_str().or(t["title"].as_str()).unwrap_or_default().trim().into(),
                    schema: normal_schema(&t["inputSchema"]),
                    read_only: t["annotations"]["readOnlyHint"].as_bool().unwrap_or(false),
                });
            }
            cursor = r["nextCursor"].as_str().filter(|c| !c.is_empty()).map(String::from);
            if cursor.is_none() {
                break;
            }
        }
        Ok(())
    }

    fn alive(&self) -> bool {
        match &self.link {
            Link::Proc(p) => p.alive(),
            Link::Http(h) => h.alive(),
        }
    }

    fn request(&self, method: &str, params: Value, timeout: Duration, cancel: &AtomicBool) -> Result<Value, Fail> {
        self.busy.fetch_add(1, Ordering::SeqCst);
        let r = match &self.link {
            Link::Proc(p) => p.request(method, params, timeout, cancel).map_err(Fail::Other),
            Link::Http(h) => h.request(method, params, timeout, cancel),
        };
        *self.last.lock().unwrap() = Instant::now();
        self.busy.fetch_sub(1, Ordering::SeqCst);
        r
    }

    pub(crate) fn call(&self, tool: &str, args: &Value, cancel: &AtomicBool) -> Result<String, Fail> {
        let r = self.request("tools/call", json!({ "name": tool, "arguments": args }), CALL_TIMEOUT, cancel)?;
        let text = result_text(&r);
        if r["isError"].as_bool().unwrap_or(false) {
            return Err(Fail::Other(if text.is_empty() { "道具が失敗しました".into() } else { text }));
        }
        Ok(if text.is_empty() { "（成功。返された内容はありません）".into() } else { text })
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        // 作法どおり標準入力を閉じて待ち、終わらなければ木ごと止める。
        *self.stdin.lock().unwrap() = None;
        let mut c = self.child.lock().unwrap();
        for _ in 0..15 {
            if matches!(c.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        crate::flow::kill_tree(&mut c);
    }
}

/// AI へ渡せる形の引数の定義にする（type が無い・null の required を断るサーバーがある）。
fn normal_schema(s: &Value) -> Value {
    let mut m = s.as_object().cloned().unwrap_or_default();
    m.remove("$schema");
    m.insert("type".into(), json!("object"));
    if !m.get("properties").is_some_and(Value::is_object) {
        m.insert("properties".into(), json!({}));
    }
    if !m.get("required").is_none_or(Value::is_array) {
        m.remove("required");
    }
    Value::Object(m)
}

/// 結果を文章にする。画像・音声は AI へ渡せないので、あったことだけを書く。
fn result_text(r: &Value) -> String {
    let parts: Vec<String> = r["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| match c["type"].as_str()? {
            "text" => c["text"].as_str().map(String::from),
            k @ ("image" | "audio") => Some(format!(
                "（{} {} が返されましたが、中身はここでは見られません）",
                if k == "image" { "画像" } else { "音声" },
                c["mimeType"].as_str().unwrap_or("")
            )),
            "resource" => c["resource"]["text"].as_str().or(c["resource"]["uri"].as_str()).map(String::from),
            "resource_link" => c["uri"].as_str().map(String::from),
            _ => None,
        })
        .collect();
    if parts.is_empty() {
        return r.get("structuredContent").filter(|v| !v.is_null()).map(Value::to_string).unwrap_or_default();
    }
    parts.join("\n").trim().to_string()
}

// --- 起動中のサーバー ----------------------------------------------------------------------------

type Slot = Arc<Mutex<Option<Arc<Conn>>>>;
/// 起動方法ごとに1つ。枠ごとに鍵を分ける＝1つの起動を待つ間も、ほかのサーバーは使える。
static SLOTS: Mutex<BTreeMap<String, Slot>> = Mutex::new(BTreeMap::new());

pub(crate) fn open(s: &McpServer, cancel: &AtomicBool) -> Result<Arc<Conn>, String> {
    let slot = SLOTS.lock().unwrap().entry(s.key()).or_default().clone();
    let mut g = slot.lock().unwrap();
    if let Some(c) = g.as_ref().filter(|c| c.alive()) {
        *c.last.lock().unwrap() = Instant::now();
        return Ok(c.clone());
    }
    *g = None;
    let c = Arc::new(Conn::start(s, cancel)?);
    *g = Some(c.clone());
    drop(g);
    static REAPER: std::sync::Once = std::sync::Once::new();
    REAPER.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(30));
            stop_where(|c| !c.alive() || (c.busy.load(Ordering::SeqCst) == 0 && c.last.lock().unwrap().elapsed() > IDLE));
        });
    });
    Ok(c)
}

fn stop_where(f: impl Fn(&Conn) -> bool) {
    let slots: Vec<Slot> = SLOTS.lock().unwrap().values().cloned().collect();
    let mut gone = Vec::new();
    for s in slots {
        // 起動中・使い始めの枠は飛ばす（次の回で見る）。
        if let Ok(mut g) = s.try_lock() {
            if g.as_ref().is_some_and(|c| f(c)) {
                gone.extend(g.take());
            }
        }
    }
    drop(gone); // 止めるのに待つことがあるので、鍵の外で
}

/// TexoS を閉じるとき。
pub(crate) fn stop_all() {
    stop_where(|_| true);
}

/// 許しのあるサーバーを起動して（起動済みならそのまま）返す。
pub(crate) fn connect(s: &McpServer, cancel: &AtomicBool) -> Result<Arc<Conn>, String> {
    s.check()?;
    if !is_trusted(s) {
        if s.is_url() {
            return Err(format!(
                "この MCP サーバーへつなぐことは、この PC でまだ許可されていないので、何も送っていません: {}\nスキルカードの設定を開き、「道具を取得」を押して許可してください",
                s.line()
            ));
        }
        return Err(format!(
            "このプログラムの起動は、この PC でまだ許可されていません: {}\nスキルカードの設定を開き、「道具を取得」を押して許可してください",
            s.line()
        ));
    }
    open(s, cancel)
}

pub(crate) fn call(s: &McpServer, tool: &str, args: &Value, cancel: &AtomicBool) -> Result<String, String> {
    match connect(s, cancel)?.call(tool, args, cancel) {
        // セッションが切れていた。まだ実行されていないので、つなぎ直して1回だけやり直す。
        Err(Fail::Stale(_)) => connect(s, cancel)?.call(tool, args, cancel).map_err(Fail::text),
        r => r.map_err(Fail::text),
    }
}

// --- 設定画面 -----------------------------------------------------------------------------------

#[derive(Serialize)]
pub(crate) struct Probe {
    /// まだ許しが無い（道具は空）。画面で line を見せて尋ねる。
    needs_trust: bool,
    line: String,
    /// URL のサーバーが PC・家の外にある。
    outside: bool,
    tools: Vec<McpTool>,
}

/// 「道具を取得」。allow は、起動の1行を見せたうえで人が許したときだけ true。
#[tauri::command]
pub(crate) async fn mcp_server_probe(server: McpServer, allow: bool) -> Result<Probe, String> {
    tauri::async_runtime::spawn_blocking(move || {
        server.check()?;
        let line = server.line();
        let outside = server.is_url() && !crate::ai_access::inside(&mcp_http::tidy(&server.url)?);
        if !is_trusted(&server) {
            if !allow {
                return Ok(Probe { needs_trust: true, line, outside, tools: vec![] });
            }
            trust_in(APP_DATA.get().ok_or("TexoS の準備ができていません")?, &server)?;
        }
        let c = open(&server, &AtomicBool::new(false))?;
        Ok(Probe { needs_trust: false, line, outside, tools: c.tools.clone() })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Debug)]
pub(crate) struct Preset {
    from: String,
    name: String,
    server: McpServer,
    /// 写さなかったものがあるときの説明。
    note: Option<String>,
}

/// mcp.json の形（{"mcpServers":{…}}・その中身だけ・1件だけ）を読む。キーらしい値は写さず、
/// 環境変数の名前に置き換える。URL のサーバーは、キーの見出しがあれば「キーが要る」の印だけを写す。
fn parse_servers(from: &str, v: &Value) -> Vec<Preset> {
    let one = |name: &str, v: &Value| -> Option<Preset> {
        // 古い方式（HTTP+SSE）は使えない。
        if v["type"] == "sse" {
            return None;
        }
        if let Some(url) = v["url"].as_str() {
            let heads: Vec<&String> = v["headers"].as_object().into_iter().flatten().map(|(k, _)| k).collect();
            let auth = heads.iter().any(|k| k.eq_ignore_ascii_case("authorization"));
            let rest: Vec<&str> = heads.iter().filter(|k| !k.eq_ignore_ascii_case("authorization")).map(|k| k.as_str()).collect();
            let mut note = Vec::new();
            if auth {
                note.push("キーは写していません。「API キー」の欄に入れてください".to_string());
            }
            if !rest.is_empty() {
                note.push(format!("ヘッダー（{}）には対応していないので、写していません", rest.join("・")));
            }
            let server = McpServer { url: url.trim().into(), auth, ..Default::default() };
            server.check().ok()?;
            return Some(Preset { from: from.into(), name: name.into(), server, note: (!note.is_empty()).then(|| note.join("。")) });
        }
        let mut server: McpServer = serde_json::from_value(v.clone()).ok()?;
        for (k, val) in server.env.iter_mut() {
            if secret_name(k) && env_ref(val).is_none() {
                *val = format!("${{{k}}}");
            }
        }
        // 引数にキーがあるものは出さない（画面にも写さない）。
        server.check().ok()?;
        Some(Preset { from: from.into(), name: name.into(), server, note: None })
    };
    if v["command"].is_string() || v["url"].is_string() {
        return one("", v).into_iter().collect();
    }
    let m = v.get("mcpServers").or(v.get("servers")).unwrap_or(v);
    m.as_object().into_iter().flatten().filter_map(|(k, v)| one(k, v)).collect()
}

/// この PC の他のアプリに登録済みの MCP サーバー（読むだけ）。
#[tauri::command]
pub(crate) fn mcp_server_presets() -> Vec<Preset> {
    let mut files: Vec<(&str, PathBuf)> = Vec::new();
    if let Some(h) = dirs::home_dir() {
        files.push(("LM Studio", h.join(".lmstudio").join("mcp.json")));
        files.push(("Claude Code", h.join(".claude.json")));
        files.push(("Cursor", h.join(".cursor").join("mcp.json")));
    }
    if let Some(c) = dirs::config_dir() {
        files.push(("Claude Desktop", c.join("Claude").join("claude_desktop_config.json")));
    }
    let mut out: Vec<Preset> = Vec::new();
    for (from, f) in files {
        let Some(v) = std::fs::read_to_string(f).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()) else { continue };
        // これらのファイルには他の設定も入っている（.claude.json など）ので、mcpServers だけを見る。
        let Some(m) = v.get("mcpServers") else { continue };
        for p in parse_servers(from, &json!({ "mcpServers": m })) {
            if !out.iter().any(|x| x.server == p.server) {
                out.push(p);
            }
        }
    }
    out
}

/// 貼り付けた JSON を読む。
#[tauri::command]
pub(crate) fn mcp_server_parse(text: String) -> Result<Vec<Preset>, String> {
    let t = text.trim();
    // mcp.json から1件だけ写すと `"blender": {…}` の形になる。
    let v: Value = serde_json::from_str(t)
        .or_else(|e| serde_json::from_str(&format!("{{{}}}", t.trim_end_matches(','))).map_err(|_| e))
        .map_err(|e| format!("JSON を読めません: {e}"))?;
    let got = parse_servers("貼り付け", &v);
    if got.is_empty() {
        return Err("使えるサーバーが見つかりません（古い方式の URL（sse）と、引数や URL にキーを書く形は使えません）".into());
    }
    Ok(got)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn py() -> String {
        std::env::var("TEXOS_TEST_PYTHON").unwrap_or_else(|_| "python".into())
    }

    /// 検査用の小さな MCP サーバー。JSON でない行を先に出し、一覧は2ページに分け、途中で ping を送る。
    pub(crate) const FAKE: &str = r#"
import sys, json, time
def out(v): sys.stdout.write(json.dumps(v) + "\n"); sys.stdout.flush()
print("starting...", flush=True)
sys.stderr.write("hello from stderr\n"); sys.stderr.flush()
for line in sys.stdin:
    m = json.loads(line); i = m.get("id"); k = m.get("method"); p = m.get("params") or {}
    if k == "initialize": out({"jsonrpc":"2.0","id":i,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"1"},"instructions":"fake rules"}})
    elif k == "tools/list":
        out({"jsonrpc":"2.0","id":"s1","method":"ping"})
        if not p.get("cursor"): out({"jsonrpc":"2.0","id":i,"result":{"tools":[{"name":"echo.text","description":"d","inputSchema":{"type":"object","properties":{"t":{"type":"string"}},"required":["t"]},"annotations":{"readOnlyHint":True}}],"nextCursor":"2"}})
        else: out({"jsonrpc":"2.0","id":i,"result":{"tools":[{"name":"list_cards","inputSchema":{"required":None}},{"name":"slow"},{"name":"die"}]}})
    elif k == "tools/call":
        n = p["name"]
        if n == "echo.text": out({"jsonrpc":"2.0","id":i,"result":{"content":[{"type":"text","text":"echo "+p["arguments"].get("t","")},{"type":"image","mimeType":"image/png","data":"AA"}]}})
        elif n == "die": sys.exit(3)
        elif n == "slow": pass
        else: out({"jsonrpc":"2.0","id":i,"result":{"isError":True,"content":[{"type":"text","text":"bad"}]}})
"#;

    pub(crate) fn fake() -> McpServer {
        McpServer { command: py(), args: vec!["-c".into(), FAKE.into()], ..Default::default() }
    }

    #[test]
    fn talks_to_a_server_and_survives_its_death() {
        let no = AtomicBool::new(false);
        let mut s = fake();
        s.env.insert("X".into(), "1".into()); // ほかのテストと枠を分ける
        let c = open(&s, &no).unwrap();
        assert_eq!(c.instructions, "fake rules");
        assert_eq!(c.tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["echo.text", "list_cards", "slow", "die"]);
        assert!(c.tools[0].read_only && !c.tools[1].read_only);
        assert!(c.tools[1].schema.get("required").is_none() && c.tools[1].schema["properties"].is_object());
        let r = c.call("echo.text", &json!({ "t": "あ" }), &no).unwrap();
        assert!(r.starts_with("echo あ") && r.contains("画像"), "{r}");
        assert_eq!(c.call("list_cards", &json!({}), &no).unwrap_err().text(), "bad");
        // 中断はすぐ効き、サーバーは使い続けられる。
        let t = Instant::now();
        let stop = Arc::new(AtomicBool::new(false));
        let s2 = stop.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            s2.store(true, Ordering::Relaxed);
        });
        assert!(c.call("slow", &json!({}), &stop).unwrap_err().text().contains("中断"));
        assert!(t.elapsed() < Duration::from_secs(3));
        assert!(Arc::ptr_eq(&c, &open(&s, &no).unwrap()), "起動済みを使い回す");
        // 落ちたら気づき、次は起動し直す。
        assert!(c.call("die", &json!({}), &no).unwrap_err().text().contains("終了"));
        let c2 = open(&s, &no).unwrap();
        assert!(!Arc::ptr_eq(&c, &c2) && c2.call("echo.text", &json!({ "t": "b" }), &no).is_ok());
    }

    #[test]
    fn start_failure_explains_itself() {
        let no = AtomicBool::new(false);
        let s = McpServer { command: "texos-no-such-program".into(), ..Default::default() };
        assert!(open(&s, &no).err().unwrap().contains("起動できません"));
        let s = McpServer { command: py(), args: vec!["-c".into(), "import sys; sys.exit('port is busy')".into()], ..Default::default() };
        let e = open(&s, &no).err().unwrap();
        assert!(e.contains("終了") && e.contains("port is busy"), "{e}");
        let mut s = fake();
        s.env.insert("A".into(), "${TEXOS_NO_SUCH_ENV}".into());
        assert!(open(&s, &no).err().unwrap().contains("TEXOS_NO_SUCH_ENV"));
    }

    #[test]
    fn secrets_and_relative_programs_are_refused() {
        let mk = |c: &str, a: &[&str], e: &[(&str, &str)]| McpServer {
            command: c.into(),
            args: a.iter().map(|s| s.to_string()).collect(),
            env: e.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            ..Default::default()
        };
        assert!(mk("uvx", &["blender-mcp"], &[("BLENDER_PORT", "9876")]).check().is_ok());
        assert!(mk("npx", &["x"], &[("GITHUB_TOKEN", "${GITHUB_TOKEN}")]).check().is_ok());
        let e = mk("npx", &["x"], &[("GITHUB_TOKEN", "ghp_secret")]).check().unwrap_err();
        assert!(e.contains("GITHUB_TOKEN") && !e.contains("ghp_secret"), "値を文に出さない: {e}");
        for a in [vec!["--api-key", "sk-1"], vec!["--api-key=sk-1"], vec!["--token", "t"]] {
            let e = mk("npx", &a, &[]).check().unwrap_err();
            assert!(!e.contains("sk-1"), "{e}");
        }
        assert!(mk("npx", &["-y", "monkey-server", "--keyboard", "jp"], &[]).check().is_ok());
        assert!(mk("tools/run.exe", &[], &[]).check().is_err());
        assert!(mk("python", &["C:\\x\\texos_mcp.py"], &[]).check().unwrap_err().contains("TexoS 自身"));
    }

    #[test]
    fn trust_is_per_exact_command() {
        let d = std::env::temp_dir().join(format!("texos_trust_{}", crate::db::now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        let s = McpServer { command: "uvx".into(), args: vec!["a".into()], ..Default::default() };
        assert!(!is_trusted_in(&d, &s));
        trust_in(&d, &s).unwrap();
        assert!(is_trusted_in(&d, &s));
        let mut t = s.clone();
        t.args.push("--more".into());
        assert!(!is_trusted_in(&d, &t), "引数が変われば許し直し");
        t = s.clone();
        t.env.insert("PATH".into(), "x".into());
        assert!(!is_trusted_in(&d, &t), "環境変数が変われば許し直し");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn pasted_json_in_every_shape() {
        let n = |t: &str| -> Vec<String> {
            mcp_server_parse(t.into()).unwrap().into_iter().map(|p| format!("{}:{}", p.name, p.server.line())).collect()
        };
        assert_eq!(n(r#"{"mcpServers":{"b":{"command":"uvx","args":["blender-mcp"]},"u":{"url":"https://x"}}}"#), ["b:uvx blender-mcp", "u:https://x/"]);
        assert_eq!(n(r#"{"command":"uvx","args":["a b"]}"#), [":uvx \"a b\""]);
        assert_eq!(n(r#""b": {"command":"uvx"},"#), ["b:uvx"]);
        assert!(mcp_server_parse("{".into()).is_err());
        assert!(mcp_server_parse(r#"{"u":{"type":"sse","url":"https://x/sse"}}"#.into()).is_err());
        assert!(mcp_server_parse(r#"{"u":{"url":"https://x/mcp?api_key=zzz"}}"#.into()).is_err());
        let p = mcp_server_parse(r#"{"url":"https://x/mcp","headers":{"Authorization":"Bearer hide-me","X-Team":"a"}}"#.into()).unwrap();
        assert!(p[0].server.auth && p[0].note.as_ref().unwrap().contains("X-Team"));
        assert!(!serde_json::to_string(&p).unwrap().contains("hide-me"));
        let p = mcp_server_parse(r#"{"g":{"command":"npx","env":{"GITHUB_TOKEN":"ghp_secret","A":"1"}}}"#.into()).unwrap();
        assert_eq!(p[0].server.env["GITHUB_TOKEN"], "${GITHUB_TOKEN}");
        assert_eq!(p[0].server.env["A"], "1");
    }
}
