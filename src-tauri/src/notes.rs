#![allow(unused_imports)]
use crate::*;
use base64::Engine;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

// ---------------------------------------------------------------------------
// Notes (free text annotations on the desktop)
// ---------------------------------------------------------------------------

#[tauri::command]
pub(crate) fn create_note(text: String, x: f64, y: f64, state: State<AppState>) -> Result<String, String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    create_note_in(p, text, x, y)
}

/// create_note の本体（v1.11 MCP 接続: UI と MCP が同じ処理を呼ぶため State ロックと分離）。
pub(crate) fn create_note_in(p: &Project, text: String, x: f64, y: f64) -> Result<String, String> {
    let id = uuid();
    p.conn
        .execute(
            "INSERT INTO virtual_bodies (id, real_id, label, pos_x, pos_y, created_at, kind, note_text)
             VALUES (?1, 'note:sentinel', ?2, ?3, ?4, ?5, 'note', ?6)",
            rusqlite::params![id, note_label(&text), x, y, db::now_ms(), text],
        )
        .map_err(|e| e.to_string())?;
    Ok(id)
}

// --- v1.4.17 カード統一 §1: 付箋は kind='note' の仮身（実身は共有センチネル・CAS 非依存）。
//     本文は note_text、変種固有の属性は style_ref(JSON) に寄せる。NoteInfo の形は不変＝
//     フロントは無改修。フロー矢印で繋ぐと本文を text/plain として供給する「定数カード」になる。

/// kind='note' のスタイル置き場（style_ref JSON）。
#[derive(Serialize, Deserialize, Default, Clone)]
pub(crate) struct NoteStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    font_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file_ref: Option<String>,
    // v1.12.3 付箋の見た目: 傾き（度・正=時計回り）・フォント名（CSS font-family）・文字色（hex）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rotation: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    font_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text_color: Option<String>,
}

pub(crate) fn note_style_of(s: Option<&str>) -> NoteStyle {
    s.and_then(|j| serde_json::from_str(j).ok()).unwrap_or_default()
}

pub(crate) fn read_note_style(p: &Project, id: &str) -> Result<NoteStyle, String> {
    let s: Option<String> = p
        .conn
        .query_row(
            "SELECT style_ref FROM virtual_bodies WHERE id = ?1 AND kind = 'note'",
            rusqlite::params![id],
            |r| r.get(0),
        )
        .map_err(|_| "コメントが見つかりません".to_string())?;
    Ok(note_style_of(s.as_deref()))
}

pub(crate) fn write_note_style(p: &Project, id: &str, st: &NoteStyle) -> Result<(), String> {
    let json = serde_json::to_string(st).map_err(|e| e.to_string())?;
    p.conn
        .execute(
            "UPDATE virtual_bodies SET style_ref = ?1 WHERE id = ?2 AND kind = 'note'",
            rusqlite::params![json, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 付箋のラベル＝先頭行（一括メニュー・ツールチップ用の短い名前）。
pub(crate) fn note_label(text: &str) -> String {
    text.lines().next().unwrap_or("").trim().chars().take(40).collect()
}

#[tauri::command]
pub(crate) fn list_notes(state: State<AppState>) -> Result<Vec<NoteInfo>, String> {
    let guard = state.current.lock().unwrap();
    let p = match guard.as_ref() {
        Some(p) => p,
        None => return Ok(vec![]),
    };
    list_notes_in(p)
}

pub(crate) fn list_notes_in(p: &Project) -> Result<Vec<NoteInfo>, String> {
    let mut stmt = p
        .conn
        .prepare(
            "SELECT id, note_text, pos_x, pos_y, style_ref
             FROM virtual_bodies WHERE kind = 'note' AND deleted_at IS NULL ORDER BY created_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let style: Option<String> = row.get(4)?;
            let st = note_style_of(style.as_deref());
            Ok(NoteInfo {
                id: row.get(0)?,
                text: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                pos_x: row.get(2)?,
                pos_y: row.get(3)?,
                width: st.width.unwrap_or(220.0),
                font_size: st.font_size.unwrap_or(13.0),
                bold: st.bold.unwrap_or(false),
                file_ref: st.file_ref,
                color: st.color,
                title_size: st.title_size,
                rotation: st.rotation,
                font_family: st.font_family,
                text_color: st.text_color,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn update_note(id: String, text: String, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    update_note_in(p, &id, &text)?;
    Ok(())
}

/// update_note の本体。返り値＝更新した行数（0＝その付箋は無い）。
pub(crate) fn update_note_in(p: &Project, id: &str, text: &str) -> Result<usize, String> {
    p.conn
        .execute(
            "UPDATE virtual_bodies SET note_text = ?1, label = ?2 WHERE id = ?3 AND kind = 'note'",
            rusqlite::params![text, note_label(text), id],
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn move_note(id: String, x: f64, y: f64, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    move_note_in(p, &id, x, y)?;
    Ok(())
}

/// move_note の本体。返り値＝更新した行数。
pub(crate) fn move_note_in(p: &Project, id: &str, x: f64, y: f64) -> Result<usize, String> {
    p.conn
        .execute(
            "UPDATE virtual_bodies SET pos_x = ?1, pos_y = ?2 WHERE id = ?3 AND kind = 'note'",
            rusqlite::params![x, y, id],
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn delete_note(id: String, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    // v1.3.2: soft delete — 矢印リンクの行も残す（復活時に一緒に戻るため、
    // 表示は list_relations 側で隠す）。
    p.conn
        .execute(
            "UPDATE virtual_bodies SET deleted_at = ?1 WHERE id = ?2 AND kind = 'note'",
            rusqlite::params![db::now_ms(), id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// v1.3.2: コメントの復活の呪文 (Ctrl+Z)。矢印リンクも一緒に表示へ戻る。
#[tauri::command]
pub(crate) fn restore_note(id: String, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    p.conn
        .execute(
            "UPDATE virtual_bodies SET deleted_at = NULL WHERE id = ?1 AND kind = 'note'",
            rusqlite::params![id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// v1.5.16: プレビューのサイズ永続化（テキスト/画像/動画=幅のみ・PDF/Doc=幅＋高さ）。
/// v1.3.1 の set_panel_width（テキストエディタ幅）を高さ対応で置き換えた統合版。
/// height が None のときは panel_h を触らない（幅ハンドルだけの種別が高さを潰さない）。
#[tauri::command]
pub(crate) fn set_panel_size(
    id: String,
    width: f64,
    height: Option<f64>,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    match height {
        Some(h) => p
            .conn
            .execute(
                "UPDATE virtual_bodies SET panel_w = ?1, panel_h = ?2 WHERE id = ?3",
                rusqlite::params![width, h, id],
            )
            .map_err(|e| e.to_string())?,
        None => p
            .conn
            .execute(
                "UPDATE virtual_bodies SET panel_w = ?1 WHERE id = ?2",
                rusqlite::params![width, id],
            )
            .map_err(|e| e.to_string())?,
    };
    Ok(())
}

/// Update a note's visual style (width, font size, bold).
#[tauri::command]
pub(crate) fn set_note_style(
    id: String,
    width: f64,
    font_size: f64,
    bold: bool,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let mut st = read_note_style(p, &id)?;
    st.width = Some(width);
    st.font_size = Some(font_size);
    st.bold = if bold { Some(true) } else { None };
    write_note_style(p, &id, &st)
}

/// v1.4.16 付箋の充実: 付箋の色を設定（`color=None` で既定＝テーマの黄に戻す）。
#[tauri::command]
pub(crate) fn set_note_color(id: String, color: Option<String>, state: State<AppState>) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let mut st = read_note_style(p, &id)?;
    st.color = color;
    write_note_style(p, &id, &st)
}

/// v1.4.16 付箋の充実: 先頭行を見出しにするフォントサイズを設定（`title_size=None` で
/// 見出しなし＝全体を本文サイズで表示）。
#[tauri::command]
pub(crate) fn set_note_title(
    id: String,
    title_size: Option<f64>,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let mut st = read_note_style(p, &id)?;
    st.title_size = title_size;
    write_note_style(p, &id, &st)
}

/// v1.12.3 付箋の見た目: 傾き・フォント・文字色を設定する。渡した項目だけ変える
/// （None＝そのまま）。傾き 0・空文字は「既定に戻す」。
#[tauri::command]
pub(crate) fn set_note_look(
    id: String,
    rotation: Option<f64>,
    font_family: Option<String>,
    text_color: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let mut st = read_note_style(p, &id)?;
    if let Some(r) = rotation {
        st.rotation = if r == 0.0 { None } else { Some(r) };
    }
    if let Some(f) = font_family {
        st.font_family = if f.trim().is_empty() { None } else { Some(f.trim().to_string()) };
    }
    if let Some(c) = text_color {
        st.text_color = if c.trim().is_empty() { None } else { Some(c.trim().to_string()) };
    }
    write_note_style(p, &id, &st)
}

/// Create a note linked to a text file; its content is loaded from the file.
#[tauri::command]
pub(crate) fn create_note_linked(
    path: String,
    x: f64,
    y: f64,
    state: State<AppState>,
) -> Result<String, String> {
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let id = uuid();
    let st = NoteStyle {
        width: Some(320.0),
        font_size: Some(13.0),
        file_ref: Some(path),
        ..Default::default()
    };
    p.conn
        .execute(
            "INSERT INTO virtual_bodies
                (id, real_id, label, pos_x, pos_y, created_at, kind, note_text, style_ref)
             VALUES (?1, 'note:sentinel', ?2, ?3, ?4, ?5, 'note', ?6, ?7)",
            rusqlite::params![
                id,
                note_label(&text),
                x,
                y,
                db::now_ms(),
                text,
                serde_json::to_string(&st).map_err(|e| e.to_string())?
            ],
        )
        .map_err(|e| e.to_string())?;
    Ok(id)
}

/// v1.3-④: コミットしてテキストファイルとして保存 — write a note's text into
/// the project folder and link the note to it (edits then write back to file).
#[tauri::command]
pub(crate) fn commit_note_to_file(id: String, state: State<AppState>) -> Result<String, String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let text: String = p
        .conn
        .query_row(
            "SELECT note_text FROM virtual_bodies WHERE id = ?1 AND kind = 'note'",
            rusqlite::params![id],
            |r| Ok(r.get::<_, Option<String>>(0)?.unwrap_or_default()),
        )
        .map_err(|e| e.to_string())?;
    let mut st = read_note_style(p, &id)?;
    if let Some(f) = st.file_ref {
        return Ok(f); // already a file-linked note
    }
    // Filename from the first line of the comment (sanitized).
    let first = text.lines().next().unwrap_or("").trim();
    let mut stem: String = first
        .chars()
        .take(24)
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect::<String>()
        .trim()
        .to_string();
    if stem.is_empty() {
        stem = "コメント".into();
    }
    let dest = unique_path(&p.root, &format!("{}.txt", stem));
    std::fs::write(&dest, &text).map_err(|e| e.to_string())?;
    let dest_str = dest.to_string_lossy().to_string();
    st.file_ref = Some(dest_str.clone());
    write_note_style(p, &id, &st)?;
    Ok(dest_str)
}

/// Read a UTF-8 text file (for file-linked notes).
#[tauri::command]
pub(crate) fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// v1.4.13: Decode arbitrary text bytes for a read-only 仮身 view, WITHOUT
/// touching the source bytes. Tries BOM → strict UTF-8 → chardetng-detected
/// legacy encoding (Shift_JIS / EUC-JP / UTF-16 …). Converting the file to
/// UTF-8 (実身化) is the filter pipeline's job, not this view's.
pub(crate) fn decode_text_bytes(bytes: &[u8]) -> (String, String) {
    // BOM が付いていればそれを最優先（encoding_rs が BOM 除去まで面倒を見る）。
    if let Some((enc, _bom_len)) = encoding_rs::Encoding::for_bom(bytes) {
        let (cow, _, _) = enc.decode(bytes);
        return (cow.into_owned(), enc.name().to_string());
    }
    // 速い道: 正当な UTF-8 ならそのまま（大半のケース）。
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), "UTF-8".to_string());
    }
    // それ以外はレガシーエンコーディングを推定してデコード。
    let mut det = chardetng::EncodingDetector::new();
    det.feed(bytes, true);
    let enc = det.guess(None, true);
    let (cow, _, _) = enc.decode(bytes);
    (cow.into_owned(), enc.name().to_string())
}

/// 仮身ビューの読み取り結果。`encoding` は推定に使ったエンコ名（UI のバッジ用）。
#[derive(Serialize)]
pub struct ViewText {
    pub text: String,
    pub encoding: String,
}

/// v1.3.9 ①: Read a 仮身's LIVE text content for a read-only inline view,
/// without committing (= without creating a 実身). Resolves the same window as
/// 閲覧 (committed → sibling → origin → CAS → fork source).
/// v1.4.13: 非UTF-8（Shift_JIS 等）は推定デコードして表示する（非破壊）。
#[tauri::command]
pub(crate) fn read_view_text(id: String, state: State<AppState>) -> Result<ViewText, String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    read_view_text_in(p, &id)
}

pub(crate) fn read_view_text_in(p: &Project, id: &str) -> Result<ViewText, String> {
    let real_id: String = p
        .conn
        .query_row(
            "SELECT real_id FROM virtual_bodies WHERE id = ?1",
            rusqlite::params![id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let src = resolve_view_path(p, id, &real_id);
    let bytes = std::fs::read(&src).map_err(|e| e.to_string())?;
    let (text, encoding) = decode_text_bytes(&bytes);
    Ok(ViewText { text, encoding })
}

/// Write a UTF-8 text file (for file-linked notes → in-canvas editing).
#[tauri::command]
pub(crate) fn write_text_file(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Markdown の中の画像（整形表示 RichTextView 用）
// ---------------------------------------------------------------------------

/// これより大きい画像は見せない（base64 で渡すので、画面が固まるのを避ける）。
const TEXT_IMAGE_MAX: u64 = 30 * 1024 * 1024;

fn text_image_mime(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => return None,
    })
}

/// 本文に書かれた画像の場所 `src` を、カード `id` のファイルのそばから探す。
/// 探す順: 実身のフォルダ → 取り込み元のフォルダ（実身にすると本文だけが写るので、絵は元の場所に
/// 残っている）→ 仮身なら指し先のカードについて同じ順。
/// 本文は他人が書いたものかもしれないので、画像の拡張子だけを許し、ネットワーク上の場所
/// （\\server\… 。触るだけで相手のサーバへ認証情報が送られうる）は見に行かない。
pub(crate) fn find_text_image(p: &Project, id: &str, src: &str) -> Option<PathBuf> {
    let src = src.trim().replace('/', "\\");
    if src.starts_with("\\\\") || text_image_mime(Path::new(&src)).is_none() {
        return None;
    }
    let b = src.as_bytes();
    if b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' {
        return Some(PathBuf::from(&src)).filter(|f| f.is_file());
    }
    // 「C:a.png」やストリーム「a:b.png」は扱わない。先頭の \ は .md のフォルダからとみなす。
    if src.contains(':') {
        return None;
    }
    let rel = src.trim_start_matches('\\');

    let mut card = Some(id.to_string());
    for _ in 0..16 {
        let cid = card.take()?;
        let (committed, origin, window_of): (Option<String>, Option<String>, Option<String>) = p
            .conn
            .query_row(
                "SELECT committed_path, origin_path, window_of FROM virtual_bodies WHERE id = ?1",
                rusqlite::params![cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .ok()
            .flatten()?;
        for file in [committed, origin].into_iter().flatten().filter(|s| !s.is_empty()) {
            if let Some(dir) = Path::new(&load_path(&p.root, &file)).parent() {
                let f = dir.join(rel);
                if f.is_file() {
                    return Some(f);
                }
            }
        }
        card = window_of;
    }
    None
}

/// Markdown の中の手元の画像を data URL で返す。見つからなければ None（画面は名前だけを出す）。
#[tauri::command(async)]
pub(crate) fn read_text_image(id: String, src: String, state: State<AppState>) -> Result<Option<String>, String> {
    let found = {
        let guard = state.current.lock().unwrap();
        let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
        find_text_image(p, &id, &src)
    };
    let Some(path) = found else { return Ok(None) };
    let Some(mime) = text_image_mime(&path) else { return Ok(None) };
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > TEXT_IMAGE_MAX {
        return Err("画像が大きすぎます（30MB まで）".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(format!("data:{};base64,{}", mime, b64)))
}

#[cfg(test)]
mod text_image_tests {
    use super::*;

    fn add_card(p: &Project, id: &str, committed: Option<&Path>, origin: Option<&Path>, window_of: Option<&str>) {
        let s = |x: Option<&Path>| x.map(|v| v.to_string_lossy().to_string());
        p.conn
            .execute(
                "INSERT OR IGNORE INTO real_bodies (id, mime_type, size, created_at) VALUES ('h','text/markdown',1,1)",
                [],
            )
            .unwrap();
        p.conn
            .execute(
                "INSERT INTO virtual_bodies (id, real_id, label, pos_x, pos_y, created_at, committed_path, origin_path, window_of)
                 VALUES (?1,'h',?1,0,0,1,?2,?3,?4)",
                rusqlite::params![id, s(committed), s(origin), window_of],
            )
            .unwrap();
    }

    #[test]
    fn finds_images_beside_the_text_and_refuses_the_rest() {
        let base = std::env::temp_dir().join(format!("texos_textimg_{}", uuid()));
        let (root, src) = (base.join("proj"), base.join("元"));
        std::fs::create_dir_all(src.join("images")).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        let pic = src.join("images").join("図 1.png");
        std::fs::write(&pic, b"x").unwrap();
        std::fs::write(src.join("secret.txt"), b"x").unwrap();
        std::fs::write(base.join("up.JPG"), b"x").unwrap();
        let p = open_project_at(&root).unwrap();
        let origin = src.join("a.md");
        add_card(&p, "view", None, Some(&origin), None);
        add_card(&p, "real", Some(&root.join("a.md")), Some(&origin), None);
        add_card(&p, "win", None, None, Some("real"));
        add_card(&p, "loop", None, None, Some("loop"));

        // 仮身・実身（元のフォルダへ）・仮身の仮身のどれからも見つかる。
        for id in ["view", "real", "win"] {
            let f = find_text_image(&p, id, "images/図 1.png").expect(id);
            assert_eq!(std::fs::canonicalize(f).unwrap(), std::fs::canonicalize(&pic).unwrap());
        }
        assert!(find_text_image(&p, "view", "./images\\図 1.png").is_some());
        assert!(find_text_image(&p, "view", "/images/図 1.png").is_some());
        assert!(find_text_image(&p, "view", "../up.JPG").is_some());
        assert!(find_text_image(&p, "view", &pic.to_string_lossy()).is_some());
        // 実身のそばにあれば、そちらが先。
        std::fs::create_dir_all(root.join("images")).unwrap();
        std::fs::write(root.join("images").join("図 1.png"), b"y").unwrap();
        assert_eq!(std::fs::read(find_text_image(&p, "real", "images/図 1.png").unwrap()).unwrap(), b"y");

        for bad in ["images/無い.png", "secret.txt", "//server/share/a.png", "\\\\server\\a.png", "/\\server/a.png", "C:a.png", "images", ""] {
            assert!(find_text_image(&p, "view", bad).is_none(), "{bad}");
        }
        assert!(find_text_image(&p, "loop", "a.png").is_none());
        assert!(find_text_image(&p, "no-such-card", "a.png").is_none());
        drop(p);
        let _ = std::fs::remove_dir_all(&base);
    }
}
