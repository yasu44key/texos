
// --- AI サーバーへの通信の入口（V2.4 段階5a）-----------------------------------------------
// docs/V2.4_段階5_ネットの外につなぐ_設計_2026-12-23.md §4.1。
// 推論・一覧・能力の確認・音声の応答・思考役・索引・到達確認は、全部ここを通して送る。
// 送ってよいか・どのキーを付けるかは ai_access が決める。
// 守ること: 転送（リダイレクト）を追わない／URL に埋め込んだ秘密では送らない／エラー文に鍵を出さない。
// 使うスレッドは tokio 文脈の外で（reqwest::blocking）。

use crate::ai_access;
use reqwest::blocking::{Client, ClientBuilder, RequestBuilder, Response};
use serde_json::Value;

/// 送れなかった理由。
#[derive(Debug)]
pub(crate) enum SendErr {
    /// 通信そのものの失敗。
    Net(reqwest::Error),
    /// TexoS の決まりで送らなかった・先へ進まなかった。
    Refused(String),
    /// サーバーが 401 / 403 を返した（動いてはいる）。
    Auth(String),
}

impl SendErr {
    pub(crate) fn is_connect(&self) -> bool {
        matches!(self, SendErr::Net(e) if e.is_connect())
    }
    /// TexoS が書いた、そのまま見せてよい理由。
    pub(crate) fn said(&self) -> Option<&str> {
        match self {
            SendErr::Net(_) => None,
            SendErr::Refused(s) | SendErr::Auth(s) => Some(s),
        }
    }
    pub(crate) fn is_timeout(&self) -> bool {
        matches!(self, SendErr::Net(e) if e.is_timeout())
    }
}

impl std::fmt::Display for SendErr {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SendErr::Net(e) => write!(f, "{e}"),
            SendErr::Refused(s) | SendErr::Auth(s) => f.write_str(s),
        }
    }
}

pub(crate) struct Http {
    client: Client,
    /// キーを暗号化なしで送るとき（同じ PC・家の中だけ）に使う、プロキシを通さないもの。
    direct: Option<Client>,
}

impl Http {
    /// 待ち時間は呼ぶ側が決める（blocking の既定は 30 秒。無制限は timeout(None) を渡す）。
    pub(crate) fn new(f: impl Fn(ClientBuilder) -> ClientBuilder) -> Result<Http, String> {
        let make = |b: ClientBuilder| {
            f(b)
                // 307/308 は本文（＝カードの中身）ごと転送先へ送るので、追わない。
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| format!("HTTPクライアントの生成に失敗: {e}"))
        };
        let direct = if ai_access::any_key() { Some(make(Client::builder().no_proxy())?) } else { None };
        Ok(Http { client: make(Client::builder())?, direct })
    }

    pub(crate) fn get(&self, base: &str, path: &str) -> Result<Response, SendErr> {
        self.send(base, base, path, false, |c, url| c.get(url))
    }

    /// 接続先は conn（…/v1）だが、/v1 の外にある口（LM Studio の /api、Strata の /health）を読む。
    pub(crate) fn get_beside(&self, conn: &str, path: &str) -> Result<Response, SendErr> {
        self.send(conn, conn.strip_suffix("/v1").unwrap_or(conn), path, false, |c, url| c.get(url))
    }

    pub(crate) fn post(&self, base: &str, path: &str, body: &Value) -> Result<Response, SendErr> {
        self.send(base, base, path, true, |c, url| c.post(url).json(body))
    }

    /// conn は接続先（カードの URL を ai_servers で整えたもの。許しとキーはこれで決まる）、base は URL の頭、
    /// path は / から始まる残り。run は中身を送る実行（止まったら画面で尋ねる。一覧や点検では尋ねない）。
    fn send(&self, conn: &str, base: &str, path: &str, run: bool, req: impl FnOnce(&Client, String) -> RequestBuilder) -> Result<Response, SendErr> {
        let key = ai_access::gate(conn).map_err(|s| {
            let ask = run && !matches!(s, ai_access::Stop::Other(_));
            let why = s.text();
            if ask {
                ai_access::ask_on_screen(conn, &why);
            }
            SendErr::Refused(why)
        })?;
        let client = match &key {
            Some(_) if conn.get(..5).is_some_and(|s| s.eq_ignore_ascii_case("http:")) => {
                self.direct.as_ref().ok_or_else(|| SendErr::Refused("キーが入れ直されました。もう一度実行してください".into()))?
            }
            _ => &self.client,
        };
        let mut r = req(client, format!("{base}{path}"));
        let preset = ai_access::id_of(conn).ok().and_then(|(id, _)| crate::ai_servers::preset_at(&id));
        for (k, v) in preset.iter().flat_map(|p| &p.headers) {
            r = r.header(k, v);
        }
        if let Some(k) = &key {
            r = r.header(reqwest::header::AUTHORIZATION, k.header().map_err(SendErr::Refused)?);
        }
        let resp = r.send().map_err(|e| SendErr::Net(e.without_url()))?;
        let code = resp.status().as_u16();
        if matches!(code, 401 | 403) {
            let why = ai_access::auth_text(conn, code, key.is_some());
            if run && code == 401 {
                if key.is_none() {
                    ai_access::needs_key(conn);
                }
                ai_access::ask_on_screen(conn, &why);
            }
            return Err(SendErr::Auth(why));
        }
        if resp.status().is_redirection() {
            return Err(SendErr::Refused(format!(
                "{} は別の場所へ案内しました（{}）。案内先へは何も送っていません。接続先の URL を確かめてください",
                shown(base),
                resp.status().as_u16()
            )));
        }
        Ok(resp)
    }
}

/// 送ってよい形の URL か。値は理由に含めない。
pub(crate) fn check(base: &str) -> Result<(), String> {
    check_secret(base)?;
    let ok = reqwest::Url::parse(base).is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.has_host());
    if !ok {
        return Err("接続先の URL を読めません（http:// か https:// から書いてください）".into());
    }
    if base.contains(['?', '#']) {
        return Err("接続先の URL に ? や # より後ろは書けません（例: http://127.0.0.1:1234/v1）".into());
    }
    Ok(())
}

/// URL に合言葉やキーを埋め込んでいないか（保存の前にも見る）。
pub(crate) fn check_secret(url: &str) -> Result<(), String> {
    let (front, query) = split(url);
    let secret_query = query.split(['?', '&', '#']).any(|p| {
        let k = p.split('=').next().unwrap_or("").to_ascii_lowercase();
        ["key", "token", "secret", "password", "auth", "sig"].iter().any(|w| k.contains(w))
    });
    if authority(front).contains('@') || secret_query {
        return Err("接続先の URL に、パスワードやキーは書けません（カードに残ってしまうため）".into());
    }
    Ok(())
}

/// 記録や画面に出す形（埋め込まれた合言葉と ? より後ろを落とす）。
pub(crate) fn shown(url: &str) -> String {
    let (front, _) = split(url);
    match authority(front).rfind('@') {
        Some(i) => {
            let start = front.find("://").map_or(0, |p| p + 3);
            format!("{}{}", &front[..start], &front[start + i + 1..])
        }
        None => front.to_string(),
    }
}

fn split(url: &str) -> (&str, &str) {
    url.split_at(url.find(['?', '#']).unwrap_or(url.len()))
}

fn authority(front: &str) -> &str {
    let rest = front.split_once("://").map_or(front, |(_, r)| r);
    rest.split(['/', '\\']).next().unwrap_or("")
}

/// サーバーのエラー文から、鍵らしい文字列を伏せる（サーバーが受け取ったキーを書き返すことがある）。
pub(crate) fn mask(text: &str) -> String {
    use std::sync::OnceLock;
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"(?i)(\bbearer\s+)[A-Za-z0-9._~+/*=-]{8,}|\bsk-[A-Za-z0-9_*-]{8,}").unwrap())
        .replace_all(&ai_access::hide_keys(text), "${1}***")
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::mpsc;
    use std::time::Duration;

    /// 1回だけ答える試験用サーバー。受け取った要求の全文を返す。
    fn serve(answer: String) -> (String, mpsc::Receiver<String>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
            let (mut got, mut buf) = (Vec::new(), [0u8; 4096]);
            while let Ok(n) = s.read(&mut buf) {
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&buf[..n]);
            }
            s.write_all(answer.as_bytes()).unwrap();
            let _ = tx.send(String::from_utf8_lossy(&got).into_owned());
        });
        (base, rx)
    }

    fn http() -> Http {
        Http::new(|b| b.timeout(Duration::from_secs(5))).unwrap()
    }

    #[test]
    fn does_not_follow_redirects() {
        for code in [301, 302, 307, 308] {
            let (other, seen) = serve("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".into());
            let (base, first) = serve(format!("HTTP/1.1 {code} Moved\r\nLocation: {other}/steal\r\nContent-Length: 0\r\n\r\n"));
            let e = http().post(&base, "/v1/chat/completions", &serde_json::json!({ "x": "ひみつ" })).unwrap_err();
            assert!(matches!(e, SendErr::Refused(_)), "{e}");
            assert!(first.recv().unwrap().starts_with("POST /v1/chat/completions "));
            assert!(seen.recv_timeout(Duration::from_millis(500)).is_err(), "{code}: 転送先へ送った");
        }
    }

    #[test]
    fn refuses_bad_urls_without_repeating_the_secret() {
        for u in ["http://me:hunter2@h/v1", "http://hunter2@h", "https://h/v1?api_key=hunter2", "http://h/v1?x=1#token=hunter2"] {
            let e = http().get(u, "/models").unwrap_err().to_string();
            assert!(e.contains("書けません") && !e.contains("hunter2"), "{e}");
            assert!(check_secret(u).is_err());
            assert!(!shown(u).contains("hunter2"), "{}", shown(u));
        }
        for u in ["127.0.0.1:1234/v1", "localhost:1234", "file:///c:/x", "", "http://h/v1?a=1"] {
            assert!(matches!(http().get(u, "/models"), Err(SendErr::Refused(_))), "{u}");
        }
        assert!(check_secret("https://h/@scope/v1").is_ok());
        assert_eq!(shown("http://me:pw@h:1/v1"), "http://h:1/v1");
        assert_eq!(shown("http://h:1/v1"), "http://h:1/v1");
    }

    /// 完全な URL を貼ったカードでも、一覧・対話・索引が正しい所へ届く。
    #[test]
    fn pasted_full_urls_reach_the_right_path() {
        let ok = |b: &str| format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{b}", b.len());
        let line = |rx: mpsc::Receiver<String>| rx.recv().unwrap().lines().next().unwrap().to_string();
        let spec = |b: &str, u: String| {
            let v = serde_json::json!({ "builtin": b, "provider": "openai", "model": "m", "endpoint": u });
            crate::flow::parse_spec(&v.to_string()).unwrap()
        };

        let (base, rx) = serve(ok(r#"{"data":[{"id":"m1"}]}"#));
        let got = crate::flow::list_models_blocking("openai", &format!("{base}/p/v1/chat/completions/")).unwrap();
        assert_eq!((got, line(rx).as_str()), (vec!["m1".to_string()], "GET /p/v1/models HTTP/1.1"));

        let (base, rx) = serve(ok("data: {\"choices\":[{\"delta\":{\"content\":\"はい\"}}]}\n\ndata: [DONE]\n\n"));
        let (out, ..) = crate::flow::run_ai(&spec("ai", format!("{base}/v1/models")), "問い".as_bytes()).unwrap();
        assert!(String::from_utf8(out).unwrap().contains("はい"));
        assert_eq!(line(rx), "POST /v1/chat/completions HTTP/1.1");

        let (base, rx) = serve(ok(r#"{"data":[{"index":0,"embedding":[1.0,0.0]}]}"#));
        let e = crate::rag::Embedder::from_spec(&spec("rag_index", format!("{base}/v1/embeddings")), None);
        assert_eq!(e.embed(&["文".into()]).unwrap(), vec![vec![1.0, 0.0]]);
        assert_eq!(line(rx), "POST /v1/embeddings HTTP/1.1");
    }

    #[test]
    fn network_errors_keep_their_kind() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert!(http().get(&format!("http://127.0.0.1:{port}"), "/x").unwrap_err().is_connect());
    }

    #[test]
    fn masks_keys() {
        let s = mask("Incorrect API key provided: sk-proj-abcdef123456. Authorization: Bearer abcdefgh.ijkl は無効");
        assert_eq!(s, "Incorrect API key provided: ***. Authorization: Bearer *** は無効");
        assert_eq!(mask("risk-assessment を task-manager へ"), "risk-assessment を task-manager へ");
    }

    /// キーは入れた接続先にだけ付く。別のポート・別のパス・転送先には付かない。書き返されても表に出ない。
    #[test]
    fn key_goes_only_to_its_connection() {
        const K: &str = "dummy.key-for_test/0001";
        let ok = || "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".to_string();
        let bearer = |rx: &mpsc::Receiver<String>| rx.recv().unwrap().to_lowercase().contains(&format!("authorization: bearer {K}"));

        let (base, rx) = serve(ok());
        ai_access::put_key_for_test(&format!("{base}/v1"), K);
        http().post(&format!("{base}/v1"), "/chat/completions", &serde_json::json!({})).unwrap();
        assert!(bearer(&rx));

        let (base, rx) = serve(ok());
        ai_access::put_key_for_test(&format!("{base}/v1"), K);
        http().get_beside(&format!("{base}/v1"), "/health").unwrap();
        let got = rx.recv().unwrap();
        assert!(got.starts_with("GET /health ") && got.contains(K));

        let (other, rx) = serve(ok());
        http().get(&format!("{other}/v1"), "/models").unwrap();
        assert!(!bearer(&rx), "別のポートへ付けた");
        let (base, rx) = serve(ok());
        ai_access::put_key_for_test(&format!("{base}/v1"), K);
        http().get(&format!("{base}/v2"), "/models").unwrap();
        assert!(!bearer(&rx), "別のパスへ付けた");

        assert_eq!(mask(&format!("invalid {K}!")), "invalid ***!");
        for (code, want) in [(401, "受け付けません"), (403, "権限")] {
            let (base, _rx) = serve(format!("HTTP/1.1 {code} No\r\nContent-Length: {}\r\n\r\n{K}", K.len()));
            ai_access::put_key_for_test(&format!("{base}/v1"), K);
            let e = http().get(&format!("{base}/v1"), "/models").unwrap_err();
            assert!(matches!(&e, SendErr::Auth(s) if s.contains(want) && !s.contains(K)), "{e}");
        }
    }

    /// 許していない外の接続先へは、どの入口からも送らない（送れば名前引きの失敗 Net になる）。
    #[test]
    fn outside_needs_permission() {
        let u = "https://not-allowed.invalid/v1";
        assert!(matches!(http().get(u, "/models"), Err(SendErr::Refused(_))));
        assert!(matches!(http().get_beside(u, "/api/v1/models"), Err(SendErr::Refused(_))));
        assert!(matches!(http().post(u, "/chat/completions", &serde_json::json!({})), Err(SendErr::Refused(_))));
        for p in ["openai", "lmstudio", "ollama"] {
            let e = crate::ai_models::catalog_blocking(p, u).unwrap_err();
            assert!(e.contains("PC の外"), "{p}: {e}");
        }
    }

    /// AI へ送る所が、入口を通らずに自分で通信を始めていない（通ってよいのは画像・3D の同居サーバーだけ）。
    #[test]
    fn everyone_uses_this_door() {
        for (name, src, allowed) in [
            ("ai_models", include_str!("ai_models.rs"), 0),
            ("voice", include_str!("voice.rs"), 0),
            ("thinker", include_str!("thinker.rs"), 0),
            ("rag", include_str!("rag.rs"), 0),
            ("runtime/ollama", include_str!("runtime/ollama.rs"), 0),
            ("agent", include_str!("agent.rs"), 0),
            ("ai", include_str!("ai.rs"), 0),
            // gen_client と、画像・3D の中断。
            ("flow", include_str!("flow.rs"), 3),
        ] {
            let n = src.matches("Client::builder").count() + src.matches("Client::new").count();
            assert_eq!(n, allowed, "{name}.rs: AI への通信は ai_http を通してください");
        }
    }
}
