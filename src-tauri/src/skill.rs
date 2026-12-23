// --- スキルカード（builtin:"skill"）と、AI カードの道具の往復（V2.4 段階1）---------------------
// docs/V2.4_スキルカードと台帳_構想_2026-12-23.md §5。
// スキルカードは「どの道具を、どう使わせるか」だけを持ち、自分では何も作らない。AI カードへ
// 矢印（role:"skill"）でつなぐと、その AI が道具を使えるようになる。
// 道具の出どころは2つ: TexoS 自身（台帳 texos_tools.json → mcp_bridge::call_tool）と、
// 同じ PC の MCP サーバー（mcp_client.rs・段階2）。

use crate::flow::{self, FilterSpec};
use crate::mcp_client::{self, McpServer};
use crate::Project;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};

/// 道具を使う回数（往復）の既定と上限。
const STEPS_DEFAULT: u32 = 8;
const STEPS_MAX: u32 = 50;
/// AI へ返す結果の長さの上限（文字）。長い結果で文脈をあふれさせない。
const RESULT_MAX: usize = 8000;
/// 記録に残す引数・結果の長さ（文字）。
const LOG_MAX: usize = 400;
/// MCP サーバー自身の説明（instructions）を AI の指示に足す長さの上限（文字）。
const SERVER_NOTE_MAX: usize = 2000;
/// 文章でのやり取り（道具に非対応のモデル）で、呼び出しの行の頭に付ける印。
pub(crate) const TEXT_MARK: &str = "【道具】";

/// 道具の出どころ。
#[derive(Clone, Debug, PartialEq)]
pub enum Origin {
    Texos,
    /// エージェントカードが自分で持つ「調べる」道具（agent.rs が動かす）。
    Agent,
    /// `card` は画面に出すスキルカードの名前、`name` はサーバーでの本当の名前。
    Mcp { server: Arc<McpServer>, card: String, name: String },
}

/// AI に渡す道具1つ。
#[derive(Clone, Debug)]
pub struct Tool {
    /// AI から見える名前（TexoS の道具では台帳の名前と同じ）。
    pub name: String,
    pub origin: Origin,
    /// 人の確認が要るか。
    pub confirm: bool,
    pub description: String,
    /// 引数の JSON Schema。
    pub parameters: Value,
}

/// つながっているスキルカード全部をまとめたもの。
#[derive(Clone, Debug, Default)]
pub struct ToolSet {
    pub tools: Vec<Tool>,
    /// AI の指示に足す文（道具の前提と、各カードの使い方のメモ）。
    pub usage: String,
    pub max_steps: u32,
    /// AI へ返す結果の長さの上限（文字）。0 なら既定。
    pub result_max: usize,
    /// 使った道具の記録を、出力の末尾に書くか。
    pub log: bool,
    /// 実行の記録に残す注記（知らない道具の名前など）。
    pub notes: Vec<String>,
}

/// AI が頼んできた呼び出し1つ。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// 引数の JSON（文字列のまま。読めなければ、その旨を AI へ返す）。
    pub args: String,
    /// サーバーが呼び出しに付けてきた、ほかの項目。そのまま返す（Gemini は署名が無いと次の回を断る）。
    pub rest: serde_json::Map<String, Value>,
}

/// 使った道具の記録（実行の記録・会話の履歴・出力の末尾に出す）。
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ToolLog {
    pub name: String,
    pub args: String,
    pub ok: bool,
    pub result: String,
}

impl ToolLog {
    pub(crate) fn line(&self) -> String {
        let r = self.result.replace(['\r', '\n'], " ");
        format!("`{}` {} → {}: {}", self.name, self.args, if self.ok { "成功" } else { "失敗" }, r)
    }
}

/// AI の1回分の返事。
#[derive(Default, Debug)]
pub struct Turn {
    pub cancelled: bool,
    /// 本文（思考は除いてある）。
    pub text: String,
    pub thinking: String,
    pub calls: Vec<ToolCall>,
}

/// 道具を実際に動かす側。Err の文は、そのまま AI へ返す。
pub type ToolExec<'a> = dyn FnMut(&Tool, &Value) -> Result<String, String> + Send + 'a;

pub(crate) fn clip(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…（長いため以下略）", &s[..i]),
        None => s.to_string(),
    }
}

// --- 組み立て ---------------------------------------------------------------------------------

fn builtin_of(p: &Project, id: &str) -> Option<String> {
    let s: Option<String> = p
        .conn
        .query_row(
            "SELECT filter_ref FROM virtual_bodies WHERE id = ?1 AND kind = 'filter' AND deleted_at IS NULL",
            rusqlite::params![id],
            |r| r.get(0),
        )
        .ok()?;
    let v: Value = serde_json::from_str(&s?).ok()?;
    v["builtin"].as_str().map(String::from)
}

pub(crate) fn is_skill_card(p: &Project, id: &str) -> bool {
    builtin_of(p, id).as_deref() == Some("skill")
}

/// スキルカード → AI カード・エージェントカードの矢印か（役割 skill を自動で付ける相手）。
pub(crate) fn is_skill_link(p: &Project, from: &str, to: &str) -> bool {
    is_skill_card(p, from) && matches!(builtin_of(p, to).as_deref(), Some("ai" | "agent"))
}

/// このカードにつながっているスキルカード（つないだ順）。
pub(crate) fn connected(p: &Project, id: &str) -> Vec<(String, FilterSpec)> {
    let Ok(mut st) = p.conn.prepare(
        "SELECT v.label, v.filter_ref FROM relations rel
         JOIN virtual_bodies v ON v.id = rel.from_id AND v.deleted_at IS NULL
         WHERE rel.to_id = ?1 AND rel.kind = 'flow' AND rel.deleted_at IS NULL AND v.kind = 'filter'
         ORDER BY rel.created_at",
    ) else {
        return vec![];
    };
    let rows: Vec<(String, Option<String>)> = st
        .query_map(rusqlite::params![id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default();
    rows.into_iter()
        .filter_map(|(l, s)| Some((l, flow::parse_spec(&s?).ok()?)))
        .filter(|(_, s)| s.builtin.as_deref() == Some("skill"))
        .collect()
}

/// TexoS が自動で付ける・中からは要らない引数を、AI に見せる定義から外す。
fn inside_schema(schema: &Value) -> Value {
    const HIDDEN: &[&str] = &["project", "request_id", "wait_seconds"];
    let mut s = schema.clone();
    // get_mut で見る（s["required"] と書くと、無いキーが null で足されて LM Studio が断る）。
    if let Some(m) = s.get_mut("properties").and_then(Value::as_object_mut) {
        m.retain(|k, _| !HIDDEN.contains(&k.as_str()));
    }
    if let Some(a) = s.get_mut("required").and_then(Value::as_array_mut) {
        a.retain(|k| !HIDDEN.contains(&k.as_str().unwrap_or("")));
    }
    s
}

/// AI から見える名前にする。API が受けるのは英数字・_・- の 64 文字まで（MCP の名前には . や / がある）。
/// ほかの道具とぶつかったら、番号を付けて分ける。
fn free_name(real: &str, used: &[Tool]) -> String {
    let base: String = real
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .take(60)
        .collect();
    let mut name = base.clone();
    let mut i = 2;
    while used.iter().any(|t| t.name == name) {
        name = format!("{base}_{i}");
        i += 1;
    }
    name
}

/// MCP サーバーのスキルカード1枚分の道具を足す。返すのは、AI の指示に足すサーバー自身の説明。
fn add_mcp(set: &mut ToolSet, label: &str, spec: &FilterSpec, tools: &[mcp_client::McpTool]) {
    let Some(server) = spec.mcp_server.clone().map(Arc::new) else { return };
    let how = |n: &str| spec.mcp_use.as_ref().and_then(|m| m.get(n)).map(String::as_str);
    for n in spec.mcp_use.iter().flatten().map(|(n, _)| n) {
        if !tools.iter().any(|t| &t.name == n) {
            set.notes.push(format!("スキルカード「{label}」の道具「{n}」は、今のサーバーにはありません"));
        }
    }
    for t in tools {
        // 既定は「毎回確認」。知らない値も確認にする（安全な側）。
        let confirm = match how(&t.name) {
            Some("off") => continue,
            Some("auto") => false,
            _ => true,
        };
        // 2枚のカードが同じサーバーの同じ道具を出したら1つにまとめ、厳しい方を採る。
        if let Some(x) = set.tools.iter_mut().find(
            |x| matches!(&x.origin, Origin::Mcp { server: s, name, .. } if *s == server && *name == t.name),
        ) {
            x.confirm |= confirm;
            continue;
        }
        let name = free_name(&t.name, &set.tools);
        set.tools.push(Tool {
            name,
            origin: Origin::Mcp { server: server.clone(), card: label.to_string(), name: t.name.clone() },
            confirm,
            description: format!("[{label}] {}", t.description),
            parameters: t.schema.clone(),
        });
    }
}

/// 道具を1つ動かす（人の確認は済んでいるものとする）。
pub(crate) fn call(root: &std::path::Path, t: &Tool, args: &Value, cancel: &AtomicBool) -> Result<String, String> {
    match &t.origin {
        Origin::Texos => crate::mcp_bridge::call_tool(root, &t.name, args),
        Origin::Agent => Err("この道具はエージェントカードでだけ使えます".into()),
        Origin::Mcp { server, name, .. } => mcp_client::call(server, name, args, cancel),
    }
}

/// スキルカードの設定から、AI に渡す道具一式を作る。MCP サーバーはここで起動する。
/// 起動できない・許しが無いときは Err（道具の無い AI に、できたふりをさせない）。
pub(crate) fn build(cards: &[(String, FilterSpec)], cancel: &AtomicBool) -> Result<ToolSet, String> {
    build_on(ToolSet::default(), cards, cancel)
}

/// `set`（カード自身が持つ道具）に、スキルカードの道具を足す。
pub(crate) fn build_on(mut set: ToolSet, cards: &[(String, FilterSpec)], cancel: &AtomicBool) -> Result<ToolSet, String> {
    let mut memos = Vec::new();
    let list = |o: &Option<Vec<String>>| -> Vec<String> {
        o.iter().flatten().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
    };
    // TexoS の道具の名前は台帳どおりに保つため、先に入れる（ぶつかったら MCP の側に番号が付く）。
    let is_mcp = |s: &FilterSpec| matches!(s.skill_source.as_deref(), Some("mcp" | "mcp_http"));
    for (label, spec) in cards.iter().filter(|(_, s)| !is_mcp(s)) {
        if let Some(other) = spec.skill_source.as_deref().filter(|s| *s != "texos") {
            return Err(format!("スキルカード「{label}」の道具の出どころ「{other}」は、この TexoS では使えません"));
        }
        let only = list(&spec.skill_tools);
        let ask = list(&spec.skill_confirm);
        for n in only.iter().chain(&ask) {
            if crate::catalog::tool_effect(n).is_none() {
                set.notes.push(format!("スキルカード「{label}」の道具「{n}」は知らない名前なので使えません"));
            }
        }
        for t in crate::catalog::texos_tools() {
            let name = t["name"].as_str().unwrap_or_default();
            let effect = crate::catalog::tool_effect(name).unwrap_or("run");
            let allowed = match spec.skill_level.as_deref() {
                Some("read") => effect == "read",
                Some("all") => true,
                // 未指定・知らない値は既定（見る・直す）。実行は含めない。
                _ => effect != "run",
            };
            if !allowed || (!only.is_empty() && !only.iter().any(|n| n == name)) {
                continue;
            }
            // 実行する道具は必ず確認する。
            let confirm = effect == "run" || ask.iter().any(|n| n == name);
            // 2枚のカードが同じ道具を出したら1つにまとめ、厳しい方（確認する）を採る。
            if let Some(x) = set.tools.iter_mut().find(|x| x.name == name) {
                x.confirm |= confirm;
                continue;
            }
            set.tools.push(Tool {
                name: name.to_string(),
                origin: Origin::Texos,
                confirm,
                description: t["description"].as_str().unwrap_or_default().to_string(),
                parameters: inside_schema(&t["inputSchema"]),
            });
        }
    }
    if set.has_texos() {
        memos.push(crate::catalog::inside_instructions().trim().to_string());
    }
    for (label, spec) in cards {
        let mut memo = Vec::new();
        if is_mcp(spec) {
            let server = spec
                .mcp_server
                .as_ref()
                .ok_or_else(|| format!("スキルカード「{label}」に、MCP サーバーの起動方法か URL が書かれていません"))?;
            let c = mcp_client::connect(server, cancel).map_err(|e| format!("スキルカード「{label}」: {e}"))?;
            add_mcp(&mut set, label, spec, &c.tools);
            if !c.instructions.is_empty() {
                memo.push(clip(&c.instructions, SERVER_NOTE_MAX));
            }
        }
        if let Some(u) = spec.skill_usage.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            memo.push(u.to_string());
        }
        if !memo.is_empty() {
            memos.push(format!("【{label}】\n{}", memo.join("\n")));
        }
        set.max_steps = set.max_steps.max(spec.max_tool_steps.unwrap_or(STEPS_DEFAULT).clamp(1, STEPS_MAX));
        // 1枚でも「書く」なら書く（既定は書く）。
        set.log |= spec.skill_log.as_deref() != Some("off");
    }
    if !set.tools.is_empty() {
        set.usage = memos.join("\n\n");
    }
    Ok(set)
}

impl ToolSet {
    /// TexoS を操作する道具があるか。
    pub(crate) fn has_texos(&self) -> bool {
        self.tools.iter().any(|t| t.origin == Origin::Texos)
    }

    /// 道具を渡さないとき（外の AI で、許しが無い）の代わり。できたふりをさせないよう、AI にも伝える。
    pub(crate) fn withheld(why: String) -> Self {
        ToolSet {
            usage: "（いまは道具を使えない設定です。カードやファイル、ほかのアプリを見たり操作したりはできません。道具が要る頼みには、使ったふりをせず、使えないと伝えてください）".into(),
            notes: vec![why],
            ..Default::default()
        }
    }

    /// 人がいない実行（フローの中）用: 確認が要る道具を外し、理由を注記に残す。
    pub(crate) fn unattended(mut self) -> Self {
        let gone: Vec<String> = self.tools.iter().filter(|t| t.confirm).map(|t| t.name.clone()).collect();
        if !gone.is_empty() {
            self.tools.retain(|t| !t.confirm);
            self.notes.push(format!(
                "確認が要る道具（{}）は、確認する人がいないフローの中では AI に渡していません（AI 対話カードなら使えます）",
                gone.join("・")
            ));
        }
        self
    }

    /// API へ渡す形（Ollama・OpenAI 互換で共通）。
    pub(crate) fn defs(&self) -> Vec<Value> {
        self.tools
            .iter()
            .map(|t| json!({ "type": "function", "function": {
                "name": t.name, "description": t.description, "parameters": t.parameters } }))
            .collect()
    }

    /// 道具に非対応のモデルへ、文章で渡す説明。
    fn text_guide(&self) -> String {
        let mut s = format!(
            "道具を使うときは、次の形の1行だけを書いて止まってください（1回に1つ）。結果は次の発言で届きます。\n\
             {TEXT_MARK}{{\"name\":\"道具の名前\",\"arguments\":{{\"引数\":\"値\"}}}}\n\
             道具が要らないとき・結果がそろったときは、この印を書かずにふつうに答えてください。\n\n使える道具:\n"
        );
        for t in &self.tools {
            let req: Vec<&str> =
                t.parameters["required"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let args: Vec<String> = t.parameters["properties"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(k, v)| {
                    let opt = if req.contains(&k.as_str()) { "" } else { "?" };
                    format!("{k}{opt}: {}", v["type"].as_str().unwrap_or("any"))
                })
                .collect();
            s.push_str(&format!("- {}({}) — {}\n", t.name, args.join(", "), clip(&t.description, 200)));
            // 必須の引数に例があれば、呼び出しの形をそのまま見せる（小さいモデルは形をまねる）。
            let ex: Option<serde_json::Map<String, Value>> = req
                .iter()
                .map(|k| t.parameters["properties"][*k]["examples"].get(0).map(|v| (k.to_string(), v.clone())))
                .collect();
            if let Some(ex) = ex.filter(|e| !e.is_empty()) {
                s.push_str(&format!("  例: {TEXT_MARK}{{\"name\":\"{}\",\"arguments\":{}}}\n", t.name, Value::Object(ex)));
            }
        }
        s
    }

    /// 道具の前提と使い方を、先頭の system に足す（無ければ作る）。
    pub(crate) fn add_to_system(&self, messages: &mut Vec<Value>, native: bool) {
        let mut add = self.usage.clone();
        if !native {
            add.push_str("\n\n");
            add.push_str(&self.text_guide());
        }
        match messages.first_mut().filter(|m| m["role"] == "system") {
            Some(m) => {
                let cur = m["content"].as_str().unwrap_or_default().to_string();
                m["content"] = json!(format!("{cur}\n\n{add}"));
            }
            None => messages.insert(0, json!({ "role": "system", "content": add })),
        }
    }
}

// --- 往復 -------------------------------------------------------------------------------------

/// 文章の中の【道具】{…} を読む（最初の1つ）。印はあるが JSON が崩れているときも、呼び出しとして
/// 返す（AI に書き直させるため）。
fn parse_text_call(text: &str) -> Option<ToolCall> {
    let rest = text[text.find(TEXT_MARK)? + TEXT_MARK.len()..].trim_start();
    let first = serde_json::Deserializer::from_str(rest).into_iter::<Value>().next();
    Some(match first {
        Some(Ok(v)) if v["name"].is_string() => ToolCall {
            id: String::new(),
            name: v["name"].as_str().unwrap_or_default().to_string(),
            args: match &v["arguments"] {
                Value::Null => "{}".into(),
                Value::String(s) => s.clone(),
                a => a.to_string(),
            },
            ..Default::default()
        },
        _ => ToolCall { args: rest.lines().next().unwrap_or("").to_string(), ..Default::default() },
    })
}

/// `【道具の名前】{引数}` と書くモデルがある（gemma3 で実機）。知っている名前なら呼び出しとして読む。
fn parse_named_call(set: &ToolSet, text: &str) -> Option<ToolCall> {
    set.tools.iter().find_map(|t| {
        let mark = format!("【{}】", t.name);
        let rest = text[text.find(&mark)? + mark.len()..].trim_start();
        let v = serde_json::Deserializer::from_str(rest).into_iter::<Value>().next()?.ok()?;
        v.is_object().then(|| ToolCall { name: t.name.clone(), args: v.to_string(), ..Default::default() })
    })
}

fn run_one(set: &ToolSet, c: &ToolCall, exec: &mut ToolExec) -> Result<String, String> {
    let names = || set.tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>().join(", ");
    let args: Value = if c.args.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(&c.args).map_err(|e| format!("引数の JSON を読めませんでした: {e}"))?
    };
    if !args.is_object() {
        return Err("引数は JSON のオブジェクト（{…}）で書いてください".into());
    }
    let t = set
        .tools
        .iter()
        .find(|t| t.name == c.name)
        .ok_or_else(|| format!("「{}」という道具はありません。使えるのは {}", c.name, names()))?;
    exec(t, &args)
}

/// 道具を使いながら答えを作る。`send` は「messages（と道具の定義）を送って1回分の返事を受ける」。
/// 返すのは最後の返事（途中の返事の本文は含めない）。
pub(crate) fn run_loop(
    set: &ToolSet,
    native: bool,
    ollama: bool,
    messages: &mut Vec<Value>,
    cancel: &AtomicBool,
    send: &mut dyn FnMut(&[Value], Option<&[Value]>) -> Result<Turn, String>,
    exec: &mut ToolExec,
    log: &mut Vec<ToolLog>,
) -> Result<Turn, String> {
    // 文章でのやり取りでは、結果を受けた小さいモデルが元の頼みを見失うので、結果に添える。
    let asked = messages
        .iter()
        .rev()
        .find(|m| m["role"] == "user")
        .and_then(|m| m["content"].as_str())
        .map(|t| clip(t, 1000))
        .unwrap_or_default();
    set.add_to_system(messages, native);
    let defs = set.defs();
    for step in 0..=set.max_steps {
        let last = step == set.max_steps;
        if last {
            messages.push(json!({ "role": "user", "content":
                "道具を使える回数の上限に達しました。道具はもう使わず、ここまでに分かったことだけで答えてください。" }));
        }
        let mut turn = send(messages, (native && !last).then_some(defs.as_slice()))?;
        if turn.cancelled {
            return Ok(turn);
        }
        let mut calls = std::mem::take(&mut turn.calls);
        if !native {
            calls = parse_text_call(&turn.text).or_else(|| parse_named_call(set, &turn.text)).into_iter().collect();
        }
        if last {
            if !calls.is_empty() || turn.text.trim().is_empty() {
                turn.text = format!(
                    "道具を使える回数の上限（{} 回）に達したため、答えをまとめられませんでした。",
                    set.max_steps
                );
            }
            return Ok(turn);
        }
        if calls.is_empty() {
            return Ok(turn);
        }
        for (i, c) in calls.iter_mut().enumerate() {
            if c.id.is_empty() {
                c.id = format!("call_{step}_{i}");
            }
        }
        messages.push(assistant_message(&turn, &calls, native, ollama));
        for c in &calls {
            if cancel.load(Ordering::Relaxed) {
                return Ok(Turn { cancelled: true, ..Default::default() });
            }
            let r = run_one(set, c, exec);
            if cancel.load(Ordering::Relaxed) {
                return Ok(Turn { cancelled: true, ..Default::default() });
            }
            let ok = r.is_ok();
            let body = clip(&r.unwrap_or_else(|e| format!("エラー: {e}")), if set.result_max > 0 { set.result_max } else { RESULT_MAX });
            log.push(ToolLog {
                name: c.name.clone(),
                args: clip(&c.args, LOG_MAX),
                ok,
                result: clip(&body, LOG_MAX),
            });
            messages.push(match (native, ollama) {
                (false, _) => json!({ "role": "user", "content": format!(
                    "【道具の結果】{}\n{body}\n\n（これは TexoS が返した結果です。足りなければ次の道具の1行を、足りていれば次の頼みへの答えを書いてください）\n【頼み】{asked}",
                    c.name
                ) }),
                (true, true) => json!({ "role": "tool", "tool_name": c.name, "tool_call_id": c.id, "content": body }),
                (true, false) => json!({ "role": "tool", "tool_call_id": c.id, "content": body }),
            });
        }
    }
    unreachable!("最後の回で必ず返る")
}

pub(crate) fn assistant_message(turn: &Turn, calls: &[ToolCall], native: bool, ollama: bool) -> Value {
    let mut m = json!({ "role": "assistant", "content": turn.text });
    if !native {
        return m;
    }
    m["tool_calls"] = calls
        .iter()
        .map(|c| {
            // Ollama は引数を JSON のまま、OpenAI 互換は文字列で受ける。
            let args = if ollama {
                serde_json::from_str::<Value>(&c.args).ok().filter(Value::is_object).unwrap_or(json!({}))
            } else {
                json!(c.args)
            };
            let mut v = json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": args } });
            for (k, x) in &c.rest {
                v[k] = x.clone();
            }
            v
        })
        .collect();
    // 道具の途中の思考は、続きを考えるのに要る（gpt-oss など）。会話の履歴には残さない。
    if ollama && !turn.thinking.is_empty() {
        m["thinking"] = json!(turn.thinking);
    }
    m
}

/// 出力の Markdown の末尾に足す、使った道具の記録。
pub(crate) fn log_md(log: &[ToolLog]) -> String {
    let mut s = String::from("\n\n---\n\n## 使った道具\n\n");
    for (i, l) in log.iter().enumerate() {
        s.push_str(&format!("{}. {}\n", i + 1, l.line()));
    }
    s
}

// --- 人の確認（AI 対話カードのパネル）------------------------------------------------------------

#[derive(Serialize, Clone)]
pub(crate) struct PendingView {
    pub seq: u64,
    pub card: String,
    pub name: String,
    pub args: String,
    /// 相手のカードの名前（ID だけでは人が判断できないため）。
    pub target: Option<String>,
    /// MCP サーバーの道具なら、そのスキルカードの名前。
    pub from: Option<String>,
}

static PENDING: Mutex<Vec<(PendingView, mpsc::Sender<bool>)>> = Mutex::new(Vec::new());
static SEQ: AtomicU64 = AtomicU64::new(1);

/// 人の返事を待つ。`show` で画面へ知らせる。中断されたら false。
pub(crate) fn ask_person(
    card: &str,
    tool: &str,
    args: &Value,
    target: Option<String>,
    from: Option<String>,
    cancel: &AtomicBool,
    show: impl FnOnce(&PendingView),
) -> bool {
    let (tx, rx) = mpsc::channel();
    let view = PendingView {
        seq: SEQ.fetch_add(1, Ordering::Relaxed),
        card: card.to_string(),
        name: tool.to_string(),
        args: args.to_string(),
        target,
        from,
    };
    PENDING.lock().unwrap().push((view.clone(), tx));
    show(&view);
    let ok = loop {
        match rx.recv_timeout(std::time::Duration::from_millis(200)) {
            Ok(v) => break v,
            Err(mpsc::RecvTimeoutError::Disconnected) => break false,
            Err(mpsc::RecvTimeoutError::Timeout) if cancel.load(Ordering::Relaxed) => break false,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    };
    PENDING.lock().unwrap().retain(|(v, _)| v.seq != view.seq);
    ok
}

/// パネルの「使う／使わない」。
#[tauri::command]
pub(crate) fn ai_tool_answer(seq: u64, allow: bool) {
    if let Some((_, tx)) = PENDING.lock().unwrap().iter().find(|(v, _)| v.seq == seq) {
        let _ = tx.send(allow);
    }
}

/// パネルを開き直したときに、待っている確認を出し直すため。
#[tauri::command]
pub(crate) fn ai_tool_pending(id: String) -> Option<PendingView> {
    PENDING.lock().unwrap().iter().find(|(v, _)| v.card == id).map(|(v, _)| v.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(s: &str) -> (String, FilterSpec) {
        ("道具箱".into(), flow::parse_spec(s).unwrap())
    }
    fn ready(c: &[(String, FilterSpec)]) -> ToolSet {
        build(c, &AtomicBool::new(false)).unwrap()
    }
    fn names(s: &ToolSet) -> Vec<&str> {
        s.tools.iter().map(|t| t.name.as_str()).collect()
    }

    #[test]
    fn level_decides_tools_and_run_always_asks() {
        let read = ready(&[card(r#"{"builtin":"skill","skill_level":"read"}"#)]);
        assert!(names(&read).contains(&"list_cards") && !names(&read).contains(&"create_note"));
        let def = ready(&[card(r#"{"builtin":"skill"}"#)]);
        assert!(names(&def).contains(&"create_note") && !names(&def).contains(&"run_card"));
        assert!(def.tools.iter().all(|t| !t.confirm));
        assert_eq!(def.max_steps, STEPS_DEFAULT);
        let all = ready(&[card(r#"{"builtin":"skill","skill_level":"all"}"#)]);
        assert!(all.tools.iter().find(|t| t.name == "run_card").unwrap().confirm);
        // 人がいない実行では、確認が要る道具だけが外れて理由が残る。
        let un = all.unattended();
        assert!(!names(&un).contains(&"run_card") && names(&un).contains(&"create_note"));
        assert!(un.notes.iter().any(|n| n.contains("run_card")));
    }

    #[test]
    fn narrowing_confirm_and_two_cards() {
        let a = card(r#"{"builtin":"skill","skill_tools":["list_cards","nope"],"skill_usage":"先に一覧を見る"}"#);
        let s = ready(&[a.clone()]);
        assert_eq!(names(&s), ["list_cards"]);
        assert!(s.notes.iter().any(|n| n.contains("nope")));
        assert!(s.usage.contains("先に一覧を見る"));
        let b = card(r#"{"builtin":"skill","skill_tools":["list_cards","create_note"],"skill_confirm":["list_cards"],"max_tool_steps":3}"#);
        let s = ready(&[a, b]);
        assert_eq!(names(&s), ["list_cards", "create_note"]);
        assert!(s.tools[0].confirm, "厳しい方を採る");
        assert_eq!(s.max_steps, STEPS_DEFAULT);
    }

    #[test]
    fn project_is_hidden_from_the_model() {
        let s = ready(&[card(r#"{"builtin":"skill","skill_level":"all"}"#)]);
        for t in &s.tools {
            // null が入ると LM Studio が 400 で断る（2026-12-23 実機）。
            assert!(t.parameters.get("required").is_none_or(Value::is_array), "{}: {}", t.name, t.parameters);
            assert!(t.parameters["properties"].is_object(), "{}: {}", t.name, t.parameters);
            for k in ["project", "request_id", "wait_seconds"] {
                assert!(t.parameters["properties"].get(k).is_none(), "{}: {k}", t.name);
                assert!(!t.parameters["required"].to_string().contains(&format!("\"{k}\"")), "{}: {k}", t.name);
            }
        }
    }

    #[test]
    fn text_calls_are_parsed() {
        let c = parse_text_call("調べます。\n【道具】{\"name\":\"get_card\",\"arguments\":{\"card_id\":\"a}b\"}}\nつづき").unwrap();
        assert_eq!((c.name.as_str(), c.args.as_str()), ("get_card", r#"{"card_id":"a}b"}"#));
        assert_eq!(parse_text_call("【道具】{\"name\":\"status\"}").unwrap().args, "{}");
        assert!(parse_text_call("道具は使いません").is_none());
        // 崩れた JSON も呼び出しとして拾う（エラーを返して書き直させる）。
        assert_eq!(parse_text_call("【道具】{name: x").unwrap().name, "");
    }

    #[test]
    fn named_calls_and_examples() {
        let s = ready(&[card(r#"{"builtin":"skill","skill_tools":["list_cards"]}"#)]);
        let c = parse_named_call(&s, "【list_cards】{\"limit\":3}").unwrap();
        assert_eq!((c.name.as_str(), c.args.as_str()), ("list_cards", r#"{"limit":3}"#));
        assert!(parse_named_call(&s, "【注意】{\"a\":1}").is_none() && parse_named_call(&s, "【list_cards】のこと").is_none());
        let mut s = s;
        assert!(!s.text_guide().contains("例:"));
        s.tools[0].parameters = json!({ "properties": { "q": { "type": "string", "examples": ["期限"] } }, "required": ["q"] });
        assert!(s.text_guide().contains(r#"例: 【道具】{"name":"list_cards","arguments":{"q":"期限"}}"#), "{}", s.text_guide());
    }

    fn drive(native: bool, ollama: bool, turns: Vec<Turn>, max: u32) -> (Turn, Vec<Value>, Vec<ToolLog>, Vec<bool>) {
        let mut set = ready(&[card(r#"{"builtin":"skill"}"#)]);
        set.max_steps = max;
        let mut msgs = vec![json!({ "role": "user", "content": "q" })];
        let (mut log, mut with_tools) = (vec![], vec![]);
        let mut it = turns.into_iter();
        let t = run_loop(
            &set, native, ollama, &mut msgs, &AtomicBool::new(false),
            &mut |_, tools| {
                with_tools.push(tools.is_some());
                Ok(it.next().expect("送りすぎ"))
            },
            &mut |t, a| if t.name == "list_cards" { Ok(format!("ok {a}")) } else { Err("だめ".into()) },
            &mut log,
        )
        .unwrap();
        (t, msgs, log, with_tools)
    }
    fn call(name: &str, args: &str) -> Turn {
        Turn { calls: vec![ToolCall { id: "c1".into(), name: name.into(), args: args.into(), ..Default::default() }], ..Default::default() }
    }
    fn say(s: &str) -> Turn {
        Turn { text: s.into(), ..Default::default() }
    }

    #[test]
    fn loop_native_runs_tools_and_reports_errors_to_the_model() {
        let turns = vec![call("list_cards", r#"{"limit":3}"#), call("no_such", "{}"), call("list_cards", "{壊"), say("答え")];
        let (t, msgs, log, tools) = drive(true, false, turns, 8);
        assert_eq!(t.text, "答え");
        assert_eq!(log.iter().map(|l| l.ok).collect::<Vec<_>>(), [true, false, false]);
        assert_eq!(tools, [true; 4]);
        assert_eq!(msgs[0]["role"], "system");
        // OpenAI 互換: 引数は文字列、結果は tool_call_id で結ぶ。
        assert_eq!(msgs[2]["tool_calls"][0]["function"]["arguments"], json!(r#"{"limit":3}"#));
        assert_eq!((&msgs[3]["role"], &msgs[3]["tool_call_id"]), (&json!("tool"), &json!("c1")));
        assert!(msgs[5]["content"].as_str().unwrap().contains("という道具はありません"));
        assert!(msgs[7]["content"].as_str().unwrap().contains("JSON を読めません"));
        // Ollama: 引数はオブジェクト。
        let (_, msgs, _, _) = drive(true, true, vec![call("list_cards", r#"{"limit":3}"#), say("x")], 8);
        assert_eq!(msgs[2]["tool_calls"][0]["function"]["arguments"], json!({ "limit": 3 }));
        assert_eq!(msgs[3]["tool_name"], "list_cards");
    }

    #[test]
    fn loop_text_and_step_limit() {
        let t1 = say("【道具】{\"name\":\"list_cards\",\"arguments\":{}}");
        let (t, msgs, log, tools) = drive(false, true, vec![t1, say("答え")], 8);
        assert_eq!((t.text.as_str(), log.len()), ("答え", 1));
        assert_eq!(tools, [false, false], "道具に非対応のモデルへ tools を送らない");
        assert!(msgs[0]["content"].as_str().unwrap().contains(TEXT_MARK));
        assert_eq!(msgs[3]["role"], "user");
        // 上限: 最後の1回は道具なしで答えさせる。
        let (t, _, log, tools) = drive(true, false, vec![call("list_cards", ""), call("list_cards", ""), say("まとめ")], 2);
        assert_eq!((t.text.as_str(), log.len()), ("まとめ", 2));
        assert_eq!(tools, [true, true, false]);
    }

    #[test]
    fn person_can_allow_refuse_or_cancel() {
        for allow in [true, false] {
            let got = ask_person("c", "run_card", &json!({}), Some("集計".into()), None, &AtomicBool::new(false), |v| {
                let p = ai_tool_pending("c".into()).unwrap();
                assert_eq!((p.seq, p.target.as_deref()), (v.seq, Some("集計")));
                ai_tool_answer(v.seq, allow);
            });
            assert_eq!(got, allow);
        }
        assert!(!ask_person("c2", "run_card", &json!({}), None, None, &AtomicBool::new(true), |_| {}));
        assert!(ai_tool_pending("c2".into()).is_none());
    }

    /// MCP の道具: 既定は確認・名前の衝突は番号・TexoS の名前は変えない・同じ道具は厳しい方。
    #[test]
    fn mcp_tools_join_the_set() {
        let tool = |n: &str| mcp_client::McpTool {
            name: n.into(), description: "d".into(), schema: json!({ "type": "object", "properties": {} }), read_only: true,
        };
        let tools = [tool("list_cards"), tool("scene.get"), tool("scene/get"), tool("skip")];
        let mk = |u: &str| {
            card(&format!(r#"{{"builtin":"skill","skill_source":"mcp","mcp_server":{{"command":"x"}},"mcp_use":{u}}}"#)).1
        };
        let mut s = ready(&[card(r#"{"builtin":"skill","skill_tools":["list_cards"]}"#)]);
        add_mcp(&mut s, "箱", &mk(r#"{"scene.get":"auto","skip":"off","gone":"auto","scene/get":"へん"}"#), &tools);
        assert_eq!(names(&s), ["list_cards", "list_cards_2", "scene_get", "scene_get_2"]);
        assert_eq!(s.tools.iter().map(|t| t.confirm).collect::<Vec<_>>(), [false, true, false, true]);
        assert!(matches!(&s.tools[3].origin, Origin::Mcp { name, card, .. } if name == "scene/get" && card == "箱"));
        assert!(s.notes.iter().any(|n| n.contains("gone")));
        add_mcp(&mut s, "箱2", &mk("{}"), &tools);
        assert_eq!(names(&s), ["list_cards", "list_cards_2", "scene_get", "scene_get_2", "skip"]);
        assert!(s.tools[2].confirm, "2枚目が確認なら確認");
        assert!(names(&s.unattended()) == ["list_cards"]);
    }

    #[test]
    fn unknown_source_and_untrusted_server_stop_the_run() {
        let e = |s: &str| build(&[card(s)], &AtomicBool::new(false)).unwrap_err();
        assert!(e(r#"{"builtin":"skill","skill_source":"http"}"#).contains("使えません"));
        assert!(e(r#"{"builtin":"skill","skill_source":"mcp"}"#).contains("起動方法"));
        let m = e(r#"{"builtin":"skill","skill_source":"mcp","mcp_server":{"command":"uvx","args":["zzz"]}}"#);
        assert!(m.contains("許可されていません") && m.contains("uvx zzz") && m.contains("道具箱"), "{m}");
        assert!(flow::check_before_save(r#"{"builtin":"skill","mcp_server":{"command":"x","env":{"API_KEY":"abc"}}}"#).is_err());
    }

    /// 矢印: スキル → AI には役割 skill が付き、AI は道具として集める。AI 以外へはふつうの矢印のまま。
    #[test]
    fn skill_link_gets_role_and_is_collected() {
        let dir = std::env::temp_dir().join(format!("texos_skill_{}", crate::db::now_ms()));
        std::fs::create_dir_all(dir.join(".texos")).unwrap();
        let conn = crate::db::open(&dir.join(".texos").join("texos.db")).unwrap();
        let p = Project { conn, root: dir.clone(), cas_root: dir.join(".texos").join("cas") };
        let mk = |label: &str, spec: &str| {
            crate::filters::create_filter_in(&p, label.into(), spec.into(), 0.0, 0.0).unwrap()
        };
        let sk = mk("道具箱", r#"{"builtin":"skill","skill_level":"read"}"#);
        let ai = mk("AI", r#"{"builtin":"ai","model":"x"}"#);
        let grep = mk("grep", r#"{"builtin":"text_grep","pattern":"a"}"#);
        let link = |a: &str, b: &str| crate::objects::create_relation_in(&p, a.into(), b.into(), None).unwrap().unwrap();
        let role = |id: i64| -> Option<String> {
            let a: Option<String> =
                p.conn.query_row("SELECT attrs FROM relations WHERE id = ?1", [id], |r| r.get(0)).unwrap();
            flow::parse_edge_attrs(a.as_deref()).role
        };
        assert_eq!(role(link(&sk, &ai)).as_deref(), Some("skill"));
        assert_eq!(role(link(&grep, &ai)), None);
        assert_eq!(role(link(&sk, &grep)), None);
        let got = connected(&p, &ai);
        assert_eq!(got.iter().map(|(l, _)| l.as_str()).collect::<Vec<_>>(), ["道具箱"]);
        assert!(is_skill_link(&p, &sk, &ai) && !is_skill_link(&p, &ai, &sk));
        drop(p);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 実機: 道具を2回使わないと答えられない問いを、実際のモデルに解かせる（道具の結果は偽物）。
    /// SKILL_LIVE="provider|model" を指定して 1 モデルずつ（例: ollama|gemma3:latest）。
    #[test]
    #[ignore = "実機: Ollama か LM Studio が必要"]
    fn live_model_uses_tools() {
        let v = std::env::var("SKILL_LIVE").expect("SKILL_LIVE=provider|model");
        let (provider, model) = v.split_once('|').unwrap();
        let mut spec = flow::parse_spec(
            &json!({ "builtin": "ai", "provider": provider, "model": model, "temperature": 0.0 }).to_string(),
        )
        .unwrap();
        let level = std::env::var("SKILL_LEVEL").unwrap_or_else(|_| "write".into());
        spec.toolset = Some(std::sync::Arc::new(ready(&[card(
            &json!({ "builtin": "skill", "skill_level": level }).to_string(),
        )])));
        let mut rec = None;
        let started = std::time::Instant::now();
        let r = flow::run_ai_tools(
            &spec,
            "「買い物メモ」というカードを読んで、牛乳を何本買うのか教えてください。".as_bytes(),
            &AtomicBool::new(false),
            &mut rec,
            &mut |t, a| match (t.name.as_str(), a["card_id"].as_str()) {
                ("list_cards", _) => Ok(r#"{"cards":[{"card_id":"n-81","type":"note","label":"日記"},{"card_id":"n-42","type":"note","label":"買い物メモ"}],"total":2}"#.into()),
                ("read_card_text" | "get_card", Some("n-42")) => Ok(r#"{"card_id":"n-42","text":"牛乳 7本\nパン 1斤"}"#.into()),
                ("read_card_text" | "get_card", _) => Err("not_found: カードが見つかりません".into()),
                _ => Ok("{}".into()),
            },
        );
        let rec = rec.unwrap();
        for (k, v) in rec.lines() {
            println!("{k}: {v}");
        }
        println!("{:?}", started.elapsed());
        let text = String::from_utf8(r.unwrap().0).unwrap();
        println!("----\n{text}");
        assert!(rec.tool_calls.iter().any(|t| t.ok && t.args.contains("n-42")), "カードを読んでいない");
        assert!(text.split("## 使った道具").next().unwrap().contains('7'), "答えが違う");
    }
}
