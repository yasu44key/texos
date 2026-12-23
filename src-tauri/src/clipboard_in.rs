#![allow(unused_imports)]
use crate::*;
use base64::Engine;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

// ---------------------------------------------------------------------------
// Clipboard paste (v1.3-④)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct ClipboardPaste {
    /// "image" (object was created) | "files" (paths to import) |
    /// "text" (frontend decides note/URL) | "empty"
    pub kind: String,
    pub text: Option<String>,
    /// id of the created object (image paste) — 作成UNDOの記録用 (v1.3.2)
    pub id: Option<String>,
    /// v1.5.12: CF_HDROP のパス一覧（kind="files"）。フロントが D&D と同一経路で取り込む。
    pub paths: Option<Vec<String>>,
    /// kind="text" のとき、中身から選んだ拡張子（種類を選ぶ画面で最初に選んでおく）。
    pub ext: Option<String>,
}

/// Paste the OS clipboard at (x, y). An image becomes a new 仮身 backed by a
/// PNG real body in the CAS; text is returned so the frontend can create a
/// comment (note) or URL card. MIME types can be added here over time.
#[tauri::command]
pub(crate) fn paste_clipboard(x: f64, y: f64, state: State<AppState>) -> Result<ClipboardPaste, String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;

    if let Ok(img) = cb.get_image() {
        let (w, h) = (img.width as u32, img.height as u32);
        let rgba = image::RgbaImage::from_raw(w, h, img.bytes.into_owned())
            .ok_or("クリップボード画像の変換に失敗しました")?;
        let mut png: Vec<u8> = Vec::new();
        image::DynamicImage::ImageRgba8(rgba)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;

        let guard = state.current.lock().unwrap();
        let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
        let hash = cas::store_bytes(&p.cas_root, &png).map_err(|e| e.to_string())?;
        db::insert_real_body(&p.conn, &hash, "image/png", png.len() as u64, Some("png"))
            .map_err(|e| e.to_string())?;
        let vid = uuid();
        db::insert_virtual_body(&p.conn, &vid, &hash, "貼り付け画像", x, y, None, None)
            .map_err(|e| e.to_string())?;
        return Ok(ClipboardPaste {
            kind: "image".into(),
            text: None,
            id: Some(vid),
            paths: None,
            ext: None,
        });
    }

    // v1.5.12: ファイルのペースト＝ドラッグインと同一動作へ改定（設計合意 2026-07-10）。
    // v1.3.4 は「実身のコピーは実身/キャンバス=仮身の場」の概念衝突を理由に案内止まりに
    // したが、その後の基盤で理由が失効した: ①D&Dの実体は CAS スナップショット=コピー
    // ②CAS内容アドレスで自己往復は実身共有に落ちる ③Ctrl+C は未コミットをコミットして
    // 実パスを出す→in_project 分岐が内部窓（window_of）を作る=正しいカード複製の意味。
    // パス一覧を返し、フロントが D&D と同一経路（handleDropFiles）で取り込む。
    // テキストより先に判定する: 両形式を併せ持つアプリからのコピーで、パス文字列の
    // テキストカードができる誤動作を避ける（ファイルが本命）。
    #[cfg(windows)]
    if let Some(paths) = clipboard_out::get_clipboard_files() {
        return Ok(ClipboardPaste {
            kind: "files".into(),
            text: None,
            id: None,
            paths: Some(paths),
            ext: None,
        });
    }

    if let Ok(text) = cb.get_text() {
        if !text.trim().is_empty() {
            return Ok(ClipboardPaste {
                kind: "text".into(),
                ext: Some(text_kind::guess_ext(&text).into()),
                text: Some(text),
                id: None,
                paths: None,
            });
        }
    }
    Ok(ClipboardPaste {
        kind: "empty".into(),
        ext: None,
        text: None,
        id: None,
        paths: None,
    })
}

/// v1.3.1: pasted text becomes a REGULAR object — a .txt real body in the CAS
/// with a 仮身 card (画像貼り付けと同格). コミットでファイル化、矢印リンク可。
/// ext・label は貼り付けで選んだ種類と名前（label は拡張子つき）。無ければ .txt・最初の行。
#[tauri::command]
pub(crate) fn create_text_object(
    text: String,
    x: f64,
    y: f64,
    ext: Option<String>,
    label: Option<String>,
    state: State<AppState>,
) -> Result<String, String> {
    let ext = check_ext(ext.as_deref().unwrap_or("txt"))?;
    let mime = util::mime_for_ext(&ext).unwrap_or("text/plain");
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let bytes = text.as_bytes();
    let hash = cas::store_bytes(&p.cas_root, bytes).map_err(|e| e.to_string())?;
    db::insert_real_body(&p.conn, &hash, mime, bytes.len() as u64, Some(&ext))
        .map_err(|e| e.to_string())?;
    // Label from the first non-empty line.
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let label: String = if let Some(l) = label.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
        l.into()
    } else if first.is_empty() {
        "貼り付けテキスト".into()
    } else {
        first.chars().take(24).collect()
    };
    let vid = uuid();
    // 同じ中身を別の種類で貼っても潰れないよう、ext/MIME は仮身側に持つ（create_empty_object と同じ）。
    p.conn
        .execute(
            "INSERT INTO virtual_bodies
                (id, real_id, label, pos_x, pos_y, created_at, ext, mime_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![vid, hash, label, x, y, db::now_ms(), ext, mime],
        )
        .map_err(|e| e.to_string())?;
    Ok(vid)
}

/// 人が選んだ拡張子を整える（点なし・小文字・英数字だけ）。
fn check_ext(ext: &str) -> Result<String, String> {
    let ext = ext.trim().trim_start_matches('.').to_lowercase();
    if ext.is_empty() || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("拡張子は英数字で指定してください（例: md, py, csv）".into());
    }
    Ok(ext)
}

/// メニュー再編（2026-07-12）: 「新規ファイルを作成」= 型（拡張子）を選んで空の仮身カード
/// を作る（Windows の新規作成メニュー方式・テキストカード統合）。経路は create_text_object
/// と同じ CAS 実身。label に拡張子を含めて実ファイル名を予約する（commit_object の
/// ensure_ext は label に同じ拡張子があれば二重付与しない）。
/// 空バイト列は全型で同一 CAS 実身を共有するため、ext/MIME は必ず仮身側に持つ
/// （v1.3.6 と同じ理由 — 実身側だけだと先に作られた型に潰れる）。
/// label はフロントが名前入力ダイアログから組み立てて渡す（空/None なら「新規.拡張子」）。
#[tauri::command]
pub(crate) fn create_empty_object(
    ext: String,
    label: Option<String>,
    x: f64,
    y: f64,
    state: State<AppState>,
) -> Result<String, String> {
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let ext = check_ext(&ext)?;
    let mime = util::mime_for_ext(&ext).unwrap_or("text/plain");
    let hash = cas::store_bytes(&p.cas_root, b"").map_err(|e| e.to_string())?;
    db::insert_real_body(&p.conn, &hash, mime, 0, Some(&ext)).map_err(|e| e.to_string())?;
    let vid = uuid();
    let label = match label.as_deref().map(str::trim) {
        Some(l) if !l.is_empty() => l.to_string(),
        _ => format!("新規.{ext}"),
    };
    p.conn
        .execute(
            "INSERT INTO virtual_bodies
                (id, real_id, label, pos_x, pos_y, created_at, ext, mime_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![vid, hash, label, x, y, db::now_ms(), ext, mime],
        )
        .map_err(|e| e.to_string())?;
    Ok(vid)
}

