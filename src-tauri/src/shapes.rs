#![allow(unused_imports)]
use crate::*;
use base64::Engine;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

// ---------------------------------------------------------------------------
// Shapes (v1.3-②③: 図形描画＋図形による思考グループ)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct ShapeInfo {
    pub id: String,
    pub kind: String,
    pub pos_x: f64,
    pub pos_y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub fill: String,
    pub opacity: f64,
    pub z_order: i64,
    pub label: String,
    /// v1.5.6 WS-M M1（§8.1）: メンバーをロック（アウト不可・削除不可・イン警告・🔒表示）。
    pub locked: bool,
    /// v1.5.6 実機FB: ロック時のメンバースナップショット（カード id）。幾何ではなく所属＝
    /// 図形をリサイズ/Shift移動してもメンバーシップは変わらない。非ロック時は空。
    pub members: Vec<String>,
    /// 図形の表現力 段階1 §1.1: 線 JSON（NULL=塗りの色から自動）。
    pub stroke: Option<String>,
    /// 中身ツリー JSON（NULL=中身なし）。
    pub content: Option<String>,
    /// 当たり判定の多角形 JSON {key,pts}（フロントが書き込む。MCP の判定用）。
    pub hit: Option<String>,
    /// 図形どうしをつなぐ線（kind="line"）の端と矢尻 JSON。ほかの形では未使用（NULL）。
    pub geom: Option<String>,
}

#[tauri::command]
pub(crate) fn create_shape(
    kind: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    content: Option<String>,
    geom: Option<String>,
    state: State<AppState>,
) -> Result<String, String> {
    if let Some(c) = content.as_deref() {
        check_content(c)?;
    }
    if let Some(g) = geom.as_deref() {
        check_line_geom(g)?;
    }
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let id = uuid();
    p.conn
        .execute(
            "INSERT INTO shapes (id, kind, pos_x, pos_y, width, height, created_at, content, geom)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![id, kind, x, y, width, height, db::now_ms(), content, geom],
        )
        .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub(crate) fn list_shapes(state: State<AppState>) -> Result<Vec<ShapeInfo>, String> {
    let guard = state.current.lock().unwrap();
    let p = match guard.as_ref() {
        Some(p) => p,
        None => return Ok(vec![]),
    };
    let mut stmt = p
        .conn
        .prepare(
            "SELECT id, kind, pos_x, pos_y, width, height, rotation, fill, opacity, z_order, label, locked, members, stroke, content, hit, geom
             FROM shapes WHERE deleted_at IS NULL ORDER BY z_order, created_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(ShapeInfo {
                id: r.get(0)?,
                kind: r.get(1)?,
                pos_x: r.get(2)?,
                pos_y: r.get(3)?,
                width: r.get(4)?,
                height: r.get(5)?,
                rotation: r.get(6)?,
                fill: r.get(7)?,
                opacity: r.get(8)?,
                z_order: r.get(9)?,
                label: r.get(10)?,
                locked: r.get::<_, i64>(11)? != 0,
                members: r
                    .get::<_, Option<String>>(12)?
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default(),
                stroke: r.get(13)?,
                content: r.get(14)?,
                hit: r.get(15)?,
                geom: r.get(16)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// v1.5.6 WS-M M1（§8.1）: 図形「メンバーをロック」トグル。
/// ロック ON = その瞬間に乗っていたカード id をスナップショット（member_ids はフロントの
/// cardsOnShape が計算）。以後のメンバーシップは**所属**であって幾何ではない＝図形の
/// リサイズや Shift 移動では変わらない（実機FB 2026-07-08）。ロック OFF = メンバー消去
///（ゆるいグループ＝動的包含へ戻る）。
#[tauri::command]
pub(crate) fn set_shape_locked(
    id: String,
    locked: bool,
    member_ids: Option<Vec<String>>,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let members: Option<String> = if locked {
        Some(serde_json::to_string(&member_ids.unwrap_or_default()).map_err(|e| e.to_string())?)
    } else {
        None
    };
    p.conn
        .execute(
            "UPDATE shapes SET locked=?1, members=?2 WHERE id=?3",
            rusqlite::params![locked as i64, members, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// v1.5.6: ロック中図形へのドラッグイン（§8.1 警告付きで可）＝メンバーへ追加。
#[tauri::command]
pub(crate) fn add_shape_member(
    shape_id: String,
    card_id: String,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let cur: Option<String> = p
        .conn
        .query_row(
            "SELECT members FROM shapes WHERE id=?1 AND locked=1 AND deleted_at IS NULL",
            rusqlite::params![shape_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let mut members: Vec<String> = cur
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    if !members.contains(&card_id) {
        members.push(card_id);
        p.conn
            .execute(
                "UPDATE shapes SET members=?1 WHERE id=?2",
                rusqlite::params![serde_json::to_string(&members).map_err(|e| e.to_string())?, shape_id],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Move/resize/rotate a shape.
#[tauri::command]
pub(crate) fn update_shape_geom(
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    rotation: f64,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET pos_x=?1, pos_y=?2, width=?3, height=?4, rotation=?5 WHERE id=?6",
            rusqlite::params![x, y, width, height, rotation, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn set_shape_style(
    id: String,
    fill: String,
    opacity: f64,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET fill=?1, opacity=?2 WHERE id=?3",
            rusqlite::params![fill, opacity, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn set_shape_label(id: String, label: String, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET label=?1 WHERE id=?2",
            rusqlite::params![label, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn set_shape_z(id: String, z: i64, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET z_order=?1 WHERE id=?2",
            rusqlite::params![z, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn delete_shape(id: String, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    // v1.3.2: soft delete（restore_shape で復活）。
    p.conn
        .execute(
            "UPDATE shapes SET deleted_at = ?1 WHERE id = ?2",
            rusqlite::params![db::now_ms(), id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// v1.3.2: 図形の復活の呪文 (Ctrl+Z)。
#[tauri::command]
pub(crate) fn restore_shape(id: String, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET deleted_at = NULL WHERE id = ?1",
            rusqlite::params![id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}


// ---------------------------------------------------------------------------
// 図形の表現力 段階1（docs/図形の表現力_段階1設計_2026-12-09.md §6）
// ---------------------------------------------------------------------------

/// 中身ツリーの最低限の確かめ: `v`（版番号）があり、`children` が配列であること。
/// 部品の型までは見ない（知らない型を消さないため・構想書 §3.2）。
pub(crate) fn check_content(json: &str) -> Result<(), String> {
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("図形の中身が JSON ではありません: {e}"))?;
    if !v.get("v").map(|x| x.is_number()).unwrap_or(false) {
        return Err("図形の中身に版番号 v がありません".into());
    }
    if !v.get("children").map(|x| x.is_array()).unwrap_or(false) {
        return Err("図形の中身に children の配列がありません".into());
    }
    Ok(())
}

/// 形と線を変える（段階1 §6.1）。stroke=None で「塗りの色から自動」に戻る。
#[tauri::command]
pub(crate) fn set_shape_form(
    id: String,
    kind: String,
    stroke: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    if let Some(s) = stroke.as_deref() {
        serde_json::from_str::<serde_json::Value>(s).map_err(|e| format!("線の設定が JSON ではありません: {e}"))?;
    }
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET kind=?1, stroke=?2 WHERE id=?3",
            rusqlite::params![kind, stroke, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 中身ツリーを丸ごと書き換える（段階1 §6.1）。None で中身なしに戻る。
#[tauri::command]
pub(crate) fn set_shape_content(
    id: String,
    content: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    if let Some(c) = content.as_deref() {
        check_content(c)?;
    }
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET content=?1 WHERE id=?2",
            rusqlite::params![content, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 当たり判定の多角形を保存する（段階1 §6.4）。形の計算はフロント（presets.ts）にしか
/// ないので、フロントが {key:"kind|w|h|rot", pts:[[x,y],…]} を書き込む。
#[tauri::command]
pub(crate) fn set_shape_hit(id: String, hit: String, state: State<AppState>) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&hit).map_err(|e| e.to_string())?;
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute("UPDATE shapes SET hit=?1 WHERE id=?2", rusqlite::params![hit, id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 中身ツリーのプレーンテキスト（段階1 §6.1）。部品の木を読む順番（children の並び・
/// 入れ子は深さ優先）でたどり、文字の部品の plain を空行でつなぐ。
pub(crate) fn shape_plain_text(content: Option<&str>) -> String {
    let mut out: Vec<String> = Vec::new();
    if let Some(c) = content {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(c) {
            collect_plain(&v, &mut out);
        }
    }
    out.join("\n\n")
}

fn collect_plain(node: &serde_json::Value, out: &mut Vec<String>) {
    let kids = node
        .get("children")
        .or_else(|| node.get("data").and_then(|d| d.get("children")))
        .and_then(|c| c.as_array());
    if let Some(kids) = kids {
        for el in kids {
            if el.get("type").and_then(|t| t.as_str()) == Some("text") {
                if let Some(t) = el.get("data").and_then(|d| d.get("plain")).and_then(|t| t.as_str()) {
                    let t = t.trim();
                    if !t.is_empty() {
                        out.push(t.to_string());
                    }
                }
            }
            collect_plain(el, out);
        }
    }
}

/// MCP get_shape の部品1つ分。name は画像・文書のファイル名、page・pages は文書の見せているページ。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ElementSummary {
    pub id: String,
    pub ty: String,
    pub plain: String,
    pub name: Option<String>,
    pub page: Option<u64>,
    pub pages: Option<u64>,
}

/// 読む順番での部品の一覧（MCP get_shape 用）。
pub(crate) fn shape_elements(content: Option<&str>) -> Vec<ElementSummary> {
    fn walk(node: &serde_json::Value, out: &mut Vec<ElementSummary>) {
        let kids = node
            .get("children")
            .or_else(|| node.get("data").and_then(|d| d.get("children")))
            .and_then(|c| c.as_array());
        if let Some(kids) = kids {
            for el in kids {
                let s = |k: &str| el.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
                let data = el.get("data");
                let ds = |k: &str| data.and_then(|d| d.get(k)).and_then(|v| v.as_str()).map(|v| v.to_string());
                let dn = |k: &str| data.and_then(|d| d.get(k)).and_then(|v| v.as_u64());
                let ty = s("type");
                let is_doc = ty == "doc";
                out.push(ElementSummary {
                    id: s("id"),
                    plain: ds("plain").unwrap_or_default(),
                    name: ds("name").filter(|n| !n.is_empty()),
                    page: if is_doc { dn("page") } else { None },
                    pages: if is_doc { dn("pages") } else { None },
                    ty,
                });
                walk(el, out);
            }
        }
    }
    let mut out = Vec::new();
    if let Some(c) = content {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(c) {
            walk(&v, &mut out);
        }
    }
    out
}

/// 点が図形の中にあるか（MCP 用）。hit の key が今の形・大きさ・向きと合っていればその
/// 多角形で、合っていなければ外枠の四角で判定する。
pub(crate) fn point_in_shape_row(
    kind: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rot: f64,
    hit: Option<&str>,
    px: f64,
    py: f64,
) -> bool {
    let lx = px - x;
    let ly = py - y;
    if lx < 0.0 || ly < 0.0 || lx > w || ly > h {
        return false;
    }
    let key = format!("{}|{}|{}|{}", kind, w.round() as i64, h.round() as i64, fmt_rot(rot));
    let pts: Option<Vec<(f64, f64)>> = hit
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .filter(|v| v.get("key").and_then(|k| k.as_str()) == Some(key.as_str()))
        .and_then(|v| v.get("pts").cloned())
        .and_then(|p| serde_json::from_value::<Vec<(f64, f64)>>(p).ok());
    match pts {
        Some(pts) if pts.len() >= 3 => {
            let mut inside = false;
            let n = pts.len();
            let mut j = n - 1;
            for i in 0..n {
                let (xi, yi) = pts[i];
                let (xj, yj) = pts[j];
                if (yi > ly) != (yj > ly) && lx < (xj - xi) * (ly - yi) / (yj - yi) + xi {
                    inside = !inside;
                }
                j = i;
            }
            inside
        }
        _ => true,
    }
}

/// JS の `${rot}` と同じ書き方（整数なら小数点なし）。
fn fmt_rot(rot: f64) -> String {
    if rot.fract() == 0.0 {
        format!("{}", rot as i64)
    } else {
        format!("{}", rot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_check_keeps_unknown_types() {
        assert!(check_content(r#"{"v":1,"children":[{"id":"a","type":"hologram","data":{}}]}"#).is_ok());
        assert!(check_content(r#"{"children":[]}"#).is_err());
        assert!(check_content(r#"{"v":1}"#).is_err());
        assert!(check_content("not json").is_err());
    }

    #[test]
    fn plain_text_in_reading_order_depth_first() {
        let c = r#"{"v":1,"children":[
            {"id":"a","type":"text","data":{"plain":"はじめ"}},
            {"id":"b","type":"container","data":{"children":[
                {"id":"c","type":"text","data":{"plain":"中の文字"}}]}},
            {"id":"d","type":"image","data":{"name":"写真.png"}},
            {"id":"f","type":"doc","data":{"name":"資料.pdf","page":2,"pages":5}},
            {"id":"e","type":"text","data":{"plain":"おわり"}}]}"#;
        assert_eq!(shape_plain_text(Some(c)), "はじめ\n\n中の文字\n\nおわり");
        let els = shape_elements(Some(c));
        let ids: Vec<&str> = els.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "b", "c", "d", "f", "e"]);
        assert_eq!(els[3].name.as_deref(), Some("写真.png"));
        assert_eq!(els[3].page, None);
        assert_eq!((els[4].ty.as_str(), els[4].page, els[4].pages), ("doc", Some(2), Some(5)));
    }

    #[test]
    fn hit_polygon_used_only_when_key_matches() {
        // ひし形 100x100: 角 (5,5) は外、中心は中。
        let hit = r#"{"key":"diamond|100|100|0","pts":[[50,0],[100,50],[50,100],[0,50]]}"#;
        assert!(!point_in_shape_row("diamond", 0.0, 0.0, 100.0, 100.0, 0.0, Some(hit), 5.0, 5.0));
        assert!(point_in_shape_row("diamond", 0.0, 0.0, 100.0, 100.0, 0.0, Some(hit), 50.0, 50.0));
        // 大きさが変わって key が古い → 外枠の四角で判定。
        assert!(point_in_shape_row("diamond", 0.0, 0.0, 120.0, 100.0, 0.0, Some(hit), 5.0, 5.0));
    }
}


// ---------------------------------------------------------------------------
// 図形どうしをつなぐ線（kind="line"）。カードの矢印（relations）とは別物で、フローの
// 実行には使わない。端は {shape, side} で図形につなぐか、{x, y} で宙に置く。
// ---------------------------------------------------------------------------

/// 線の geom JSON の最低限の確かめ: 端 a・b がオブジェクトであること。
pub(crate) fn check_line_geom(json: &str) -> Result<(), String> {
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("線のデータが JSON ではありません: {e}"))?;
    for k in ["a", "b"] {
        if !v.get(k).map(|x| x.is_object()).unwrap_or(false) {
            return Err(format!("線のデータに端 {k} がありません"));
        }
    }
    Ok(())
}

/// 線の端・矢尻・線の見た目・文字をまとめて変える。
#[tauri::command]
pub(crate) fn set_shape_line(
    id: String,
    geom: String,
    stroke: Option<String>,
    label: String,
    state: State<AppState>,
) -> Result<(), String> {
    check_line_geom(&geom)?;
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE shapes SET geom = ?1, stroke = ?2, label = ?3 WHERE id = ?4 AND kind = 'line'",
            rusqlite::params![geom, stroke, label, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// MCP 用: 線の端が指す図形 id（宙に置いた端は None）と矢尻。
pub(crate) fn line_ends(geom: Option<&str>) -> (Option<String>, Option<String>, String) {
    let v: serde_json::Value = geom.and_then(|g| serde_json::from_str(g).ok()).unwrap_or_default();
    let end = |k: &str| v.get(k).and_then(|e| e.get("shape")).and_then(|x| x.as_str()).map(String::from);
    let head = v.get("head").and_then(|x| x.as_str()).unwrap_or("end").to_string();
    (end("a"), end("b"), head)
}

#[cfg(test)]
mod line_tests {
    use super::*;

    #[test]
    fn line_geom_needs_both_ends() {
        assert!(check_line_geom(r#"{"a":{"shape":"s1","side":"auto"},"b":{"x":1,"y":2}}"#).is_ok());
        assert!(check_line_geom(r#"{"a":{"x":0,"y":0}}"#).is_err());
        assert!(check_line_geom("not json").is_err());
    }

    #[test]
    fn line_ends_reads_shapes_and_head() {
        let (a, b, h) = line_ends(Some(r#"{"a":{"shape":"s1"},"b":{"x":3,"y":4},"head":"start"}"#));
        assert_eq!(a.as_deref(), Some("s1"));
        assert_eq!(b, None);
        assert_eq!(h, "start");
        assert_eq!(line_ends(None).2, "end");
    }
}

// ---------------------------------------------------------------------------
// 図形のまとめて複製（コピー＆ペースト・Ctrl+ドラッグ）。
// 図形・線・付箋を dx, dy ずらして写す。線の端は写した図形へ付け替え、写さなかった図形に
// つながっていた端は宙の端にする。カードはフロントが duplicate_virtual で先に写し、
// 旧→新の対応（card_map）を渡す。カード・付箋どうしの矢印（relations）も写す。
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct DuplicateResult {
    /// 旧 id → 新 id（図形と線）。
    pub shapes: std::collections::HashMap<String, String>,
    /// 旧 id → 新 id（付箋）。
    pub notes: std::collections::HashMap<String, String>,
    /// 新しく作った矢印の id。
    pub relations: Vec<i64>,
}

/// 線の geom を写し先に合わせる: 写した図形の端は新しい id へ、そうでない端は宙の端へ。
pub(crate) fn remap_line_geom(
    geom: &str,
    map: &std::collections::HashMap<String, String>,
    dx: f64,
    dy: f64,
) -> String {
    let mut v: serde_json::Value = match serde_json::from_str(geom) {
        Ok(v) => v,
        Err(_) => return geom.to_string(),
    };
    for k in ["a", "b"] {
        if let Some(end) = v.get_mut(k).and_then(|e| e.as_object_mut()) {
            for c in ["x", "y"] {
                let d = if c == "x" { dx } else { dy };
                if let Some(n) = end.get(c).and_then(|x| x.as_f64()) {
                    end.insert(c.into(), serde_json::json!(n + d));
                }
            }
            let new_shape = end
                .get("shape")
                .and_then(|s| s.as_str())
                .map(|s| map.get(s).cloned());
            match new_shape {
                Some(Some(n)) => {
                    end.insert("shape".into(), serde_json::json!(n));
                }
                Some(None) => {
                    end.remove("shape");
                    end.remove("side");
                }
                None => {}
            }
        }
    }
    v.to_string()
}

#[tauri::command]
pub(crate) fn duplicate_shape_group(
    shapes: Vec<String>,
    notes: Vec<String>,
    card_map: std::collections::HashMap<String, String>,
    dx: f64,
    dy: f64,
    state: State<AppState>,
) -> Result<DuplicateResult, String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let now = db::now_ms();
    let mut shape_map = std::collections::HashMap::new();
    for id in &shapes {
        shape_map.insert(id.clone(), uuid());
    }
    let tx = p.conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for (old, new) in &shape_map {
        // ロックと名簿は写さない（写しは新しいゆるいグループとして始まる）。
        tx.execute(
            "INSERT INTO shapes
               (id,kind,pos_x,pos_y,width,height,rotation,fill,opacity,z_order,label,created_at,
                locked,members,geom,stroke,content,io,hit)
             SELECT ?1,kind,pos_x+?3,pos_y+?4,width,height,rotation,fill,opacity,z_order,label,?5,
                0,NULL,geom,stroke,content,io,hit
             FROM shapes WHERE id = ?2 AND deleted_at IS NULL",
            rusqlite::params![new, old, dx, dy, now],
        )
        .map_err(|e| e.to_string())?;
    }
    // 線の端を付け替える。
    for new in shape_map.values() {
        let row: Option<(String, Option<String>)> = tx
            .query_row(
                "SELECT kind, geom FROM shapes WHERE id = ?1",
                rusqlite::params![new],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((kind, Some(g))) = row {
            if kind == "line" {
                tx.execute(
                    "UPDATE shapes SET geom = ?1 WHERE id = ?2",
                    rusqlite::params![remap_line_geom(&g, &shape_map, dx, dy), new],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }
    // 付箋: 本文と見た目を写す。ファイルへの書き出し先（file_ref）は写さない（同じファイルを
    // 2枚が書き換えないように）。
    let mut note_map = std::collections::HashMap::new();
    for old in &notes {
        let row: Option<(String, Option<String>)> = tx
            .query_row(
                "SELECT note_text, style_ref FROM virtual_bodies WHERE id = ?1 AND kind = 'note' AND deleted_at IS NULL",
                rusqlite::params![old],
                |r| Ok((r.get::<_, Option<String>>(0)?.unwrap_or_default(), r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((text, style)) = row else { continue };
        let style = style.map(|s| match serde_json::from_str::<serde_json::Value>(&s) {
            Ok(mut v) => {
                if let Some(o) = v.as_object_mut() {
                    o.remove("file_ref");
                }
                v.to_string()
            }
            Err(_) => s,
        });
        let new = uuid();
        tx.execute(
            "INSERT INTO virtual_bodies (id, real_id, label, pos_x, pos_y, created_at, kind, note_text, style_ref)
             SELECT ?1, real_id, label, pos_x + ?3, pos_y + ?4, ?5, 'note', ?6, ?7
             FROM virtual_bodies WHERE id = ?2",
            rusqlite::params![new, old, dx, dy, now, text, style],
        )
        .map_err(|e| e.to_string())?;
        note_map.insert(old.clone(), new);
    }
    // カード・付箋どうしの矢印（両端とも写したもの）を写す。
    let mut nodes = card_map.clone();
    nodes.extend(note_map.clone());
    let rels: Vec<(String, String, String, Option<String>)> = {
        let mut stmt = tx
            .prepare("SELECT from_id, to_id, kind, attrs FROM relations WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
    };
    let mut relations = vec![];
    for (f, t, kind, attrs) in rels {
        if let (Some(nf), Some(nt)) = (nodes.get(&f), nodes.get(&t)) {
            tx.execute(
                "INSERT INTO relations (from_id,to_id,kind,attrs,created_at) VALUES (?1,?2,?3,?4,?5)",
                rusqlite::params![nf, nt, kind, attrs, now],
            )
            .map_err(|e| e.to_string())?;
            relations.push(tx.last_insert_rowid());
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(DuplicateResult { shapes: shape_map, notes: note_map, relations })
}

#[cfg(test)]
mod duplicate_tests {
    use super::*;

    #[test]
    fn remap_moves_copied_ends_and_frees_others() {
        let mut m = std::collections::HashMap::new();
        m.insert("s1".to_string(), "n1".to_string());
        let g = r#"{"v":1,"a":{"shape":"s1","side":"r","x":10,"y":20},"b":{"shape":"s2","side":"l","x":100,"y":20},"head":"end"}"#;
        let out: serde_json::Value = serde_json::from_str(&remap_line_geom(g, &m, 5.0, 7.0)).unwrap();
        assert_eq!(out["a"]["shape"], "n1");
        assert_eq!(out["a"]["side"], "r");
        assert_eq!(out["a"]["x"], 15.0);
        assert!(out["b"].get("shape").is_none());
        assert!(out["b"].get("side").is_none());
        assert_eq!(out["b"]["y"], 27.0);
        assert_eq!(out["head"], "end");
    }
}
