//! 図形の表現力 段階3: 図形の中の画像の部品。
//!
//! 画像の部品は、ファイルの中身をプロジェクトの CAS（`.texos/cas`）に入れ、そのハッシュを
//! 部品のデータ（`data.blob`）で指す。カード（virtual_bodies）は作らない。
//! - 孤立 CAS の掃除（scan_orphan_cas）は、図形の中身から指されているハッシュも生きているとみなす。
//! - プロジェクトの複製（フォーク）は、指されているブロブを子の CAS へ写す。
use crate::*;
use base64::Engine;
use serde::Serialize;
use tauri::State;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ShapeImage {
    /// CAS のハッシュ。
    pub blob: String,
    /// 元のファイル名（貼り付けは「貼り付け画像」）。
    pub name: String,
    /// 向きを直した後の、元の画像の大きさ（px）。
    pub w: u32,
    pub h: u32,
}

/// CAS のハッシュとして正しい形か（パスを作る前に必ず確かめる）。
pub(crate) fn is_blob_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// 中身ツリー JSON から、画像などの部品が指しているブロブを集める（入れ子も辿る）。
pub(crate) fn content_blobs(content: &str) -> Vec<String> {
    fn walk(v: &serde_json::Value, out: &mut Vec<String>) {
        if let Some(arr) = v.get("children").and_then(|c| c.as_array()) {
            for el in arr {
                if let Some(b) = el.get("data").and_then(|d| d.get("blob")).and_then(|b| b.as_str()) {
                    if is_blob_hash(b) && !out.iter().any(|x| x == b) {
                        out.push(b.to_string());
                    }
                }
                walk(el, out);
                if let Some(d) = el.get("data") {
                    walk(d, out);
                }
            }
        }
    }
    let mut out = vec![];
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(content) {
        walk(&v, &mut out);
    }
    out
}

/// プロジェクトのすべての図形（削除済みも。復活できるため）が指しているブロブ。
pub(crate) fn all_shape_blobs(conn: &rusqlite::Connection) -> Vec<String> {
    let mut out = vec![];
    let Ok(mut stmt) = conn.prepare("SELECT content FROM shapes WHERE content IS NOT NULL") else {
        return out;
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
        return out;
    };
    for c in rows.flatten() {
        for b in content_blobs(&c) {
            if !out.contains(&b) {
                out.push(b);
            }
        }
    }
    out
}

fn image_info(bytes: &[u8]) -> Result<(u32, u32), String> {
    let img = decode_oriented(bytes).map_err(|_| "画像として読めないファイルです".to_string())?;
    Ok((img.width(), img.height()))
}

fn store_image_bytes(p: &Project, bytes: &[u8], name: String) -> Result<ShapeImage, String> {
    let (w, h) = image_info(bytes)?;
    let blob = cas::store_bytes(&p.cas_root, bytes).map_err(|e| e.to_string())?;
    Ok(ShapeImage { blob, name, w, h })
}

/// ファイルを画像の部品用に取り込む（CAS に入れるだけ。部品は呼び出し側が中身ツリーへ足す）。
#[tauri::command]
pub(crate) fn import_shape_image(path: String, state: State<AppState>) -> Result<ShapeImage, String> {
    let src = std::path::Path::new(&path);
    if !src.is_file() {
        return Err("ファイルが見つかりません".into());
    }
    let bytes = std::fs::read(src).map_err(|e| e.to_string())?;
    let name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("画像")
        .to_string();
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    store_image_bytes(p, &bytes, name)
}

/// クリップボードの画像を、画像の部品用に取り込む（画像が無ければ None）。
#[tauri::command]
pub(crate) fn import_shape_image_clipboard(state: State<AppState>) -> Result<Option<ShapeImage>, String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let Ok(img) = cb.get_image() else { return Ok(None) };
    let (w, h) = (img.width as u32, img.height as u32);
    let rgba = image::RgbaImage::from_raw(w, h, img.bytes.into_owned())
        .ok_or("クリップボード画像の変換に失敗しました")?;
    let mut png: Vec<u8> = Vec::new();
    image::DynamicImage::ImageRgba8(rgba)
        .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    store_image_bytes(p, &png, "貼り付け画像".into()).map(Some)
}

/// 画像の部品を描くための data URL（長い辺を max px までに縮める。透明があれば PNG、無ければ JPEG）。
#[tauri::command]
pub(crate) fn get_shape_image(blob: String, max: Option<u32>, state: State<AppState>) -> Result<String, String> {
    if !is_blob_hash(&blob) {
        return Err("画像の指し先が正しくありません".into());
    }
    let path = {
        let guard = state.current.lock().unwrap();
        let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
        cas::object_path(&p.cas_root, &blob)
    };
    let bytes = std::fs::read(&path).map_err(|_| "画像のファイルが見つかりません".to_string())?;
    let img = decode_oriented(&bytes)?;
    let m = max.unwrap_or(2048).clamp(64, 8192);
    let img = if img.width() > m || img.height() > m { img.thumbnail(m, m) } else { img };
    let mut buf: Vec<u8> = Vec::new();
    let mime = if img.color().has_alpha() {
        img.write_to(&mut std::io::Cursor::new(&mut buf), image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        "image/png"
    } else {
        image::DynamicImage::ImageRgb8(img.to_rgb8())
            .write_to(&mut std::io::Cursor::new(&mut buf), image::ImageFormat::Jpeg)
            .map_err(|e| e.to_string())?;
        "image/jpeg"
    };
    Ok(format!(
        "data:{};base64,{}",
        mime,
        base64::engine::general_purpose::STANDARD.encode(&buf)
    ))
}

// --- 段階3.5: 文書の部品（PDF・Word・Excel・PowerPoint など） ---------------------------
//
// 中身は画像と同じく CAS に入れ、部品のデータ（data.blob・data.ext）で指す。
// 見せ方は2つ（data.view）:
// - "pdf": PDF のページを絵にして見せる。PDF はそのまま、Office（pptx・doc・odt など）は
//   LibreOffice で PDF にしてから。中を見る時は WebView の PDF ビューアで本物を見せる。
// - "html": docx・xlsx・csv などは、カードのプレビューと同じく HTML にして見せる（フロントで変換）。
// 絵や変換した PDF は temp_view_dir/shape_doc に置く（中身のハッシュで名前を付けるので、
// 同じものは作り直さない。asset プロトコルの範囲の中）。

/// HTML にして見せる形式（フロントの mammoth・SheetJS）。
const DOC_HTML_EXTS: &[&str] = &["docx", "xlsx", "xls", "ods", "csv", "tsv"];
/// LibreOffice で PDF にしてから見せる形式。
const DOC_OFFICE_EXTS: &[&str] = &["pptx", "ppt", "odp", "doc", "odt", "rtf"];

/// 文書の部品として入れられる拡張子か。見せ方（"pdf" | "html"）を返す。
pub(crate) fn doc_view_of(ext: &str) -> Option<&'static str> {
    if ext == "pdf" || DOC_OFFICE_EXTS.contains(&ext) {
        Some("pdf")
    } else if DOC_HTML_EXTS.contains(&ext) {
        Some("html")
    } else {
        None
    }
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ShapeDoc {
    pub blob: String,
    pub name: String,
    /// 小文字の拡張子（形式の見分けに使う）。
    pub ext: String,
    /// "pdf" | "html"
    pub view: String,
    /// ページ数（html は 1）。
    pub pages: u32,
    /// 最初のページの大きさ（px）。html は A4 縦（表は横）の大きさ。
    pub w: f32,
    pub h: f32,
}

fn doc_dir() -> Result<std::path::PathBuf, String> {
    let d = temp_view_dir().join("shape_doc");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn clean_ext(ext: &str) -> Result<String, String> {
    let e = ext.to_ascii_lowercase();
    if doc_view_of(&e).is_none() {
        return Err("文書として入れられない形式です".into());
    }
    Ok(e)
}

fn blob_path(blob: &str, state: &State<AppState>) -> Result<std::path::PathBuf, String> {
    if !is_blob_hash(blob) {
        return Err("文書の指し先が正しくありません".into());
    }
    let guard = state.current.lock().unwrap();
    let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
    let path = cas::object_path(&p.cas_root, blob);
    if !path.is_file() {
        return Err("文書のファイルが見つかりません".into());
    }
    Ok(path)
}

/// 中身のファイルを、正しい拡張子つきで temp に置く（ビューア・フロントの変換・LibreOffice 用）。
fn doc_file(src: &std::path::Path, blob: &str, ext: &str) -> Result<std::path::PathBuf, String> {
    let dest = doc_dir()?.join(format!("{blob}.{ext}"));
    if !dest.is_file() {
        std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
    }
    Ok(dest)
}

/// 見せるための PDF（PDF はそのまま、Office は LibreOffice で変換したもの）。
fn doc_pdf(src: &std::path::Path, blob: &str, ext: &str) -> Result<std::path::PathBuf, String> {
    if ext == "pdf" {
        return doc_file(src, blob, ext);
    }
    let dir = doc_dir()?;
    let pdf = dir.join(format!("{blob}.pdf"));
    if pdf.is_file() {
        return Ok(pdf);
    }
    let input = doc_file(src, blob, ext)?;
    // 変換は同じフォルダへ <blob>.pdf を出す。
    soffice_to_pdf(&input, &dir)
}

/// ファイルを文書の部品用に取り込む（CAS に入れるだけ。部品は呼び出し側が中身ツリーへ足す）。
/// Office の変換は時間がかかるので async。
#[tauri::command(async)]
pub(crate) fn import_shape_doc(path: String, state: State<AppState>) -> Result<ShapeDoc, String> {
    let src = std::path::Path::new(&path);
    if !src.is_file() {
        return Err("ファイルが見つかりません".into());
    }
    let ext = clean_ext(src.extension().and_then(|e| e.to_str()).unwrap_or(""))?;
    let view = doc_view_of(&ext).unwrap_or("pdf");
    if view == "pdf" && ext != "pdf" && find_soffice().is_none() {
        return Err("この形式を見せるには LibreOffice が要ります（PDF・Word・Excel は無くても入れられます）".into());
    }
    let name = src.file_name().and_then(|s| s.to_str()).unwrap_or("文書").to_string();
    let blob = {
        let guard = state.current.lock().unwrap();
        let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
        cas::store_file(&p.cas_root, src).map_err(|e| e.to_string())?
    };
    if view == "html" {
        // 表は横長、文章は A4 縦。大きさは後から枠で変えられる。
        let (w, h) = if ext == "docx" { (794.0, 1123.0) } else { (1123.0, 794.0) };
        return Ok(ShapeDoc { blob, name, ext, view: view.into(), pages: 1, w, h });
    }
    let cas_path = blob_path(&blob, &state)?;
    let pdf = doc_pdf(&cas_path, &blob, &ext)?;
    let sizes = pdf_info(&pdf)?;
    let first = sizes.first().ok_or("ページがありません")?;
    Ok(ShapeDoc { blob, name, ext, view: view.into(), pages: sizes.len() as u32, w: first.w, h: first.h })
}

#[derive(Serialize, Debug, Clone)]
pub struct ShapeDocPage {
    /// 絵のファイル（asset プロトコルで読む）。
    pub path: String,
    /// ページの大きさ（px）と、全部のページ数。
    pub w: f32,
    pub h: f32,
    pub pages: u32,
}

/// 文書の部品の page ページ目（1 始まり）を、幅 width px の絵にする。
#[tauri::command(async)]
pub(crate) fn get_shape_doc_page(
    blob: String,
    ext: String,
    page: u32,
    width: Option<u32>,
    state: State<AppState>,
) -> Result<ShapeDocPage, String> {
    let ext = clean_ext(&ext)?;
    let src = blob_path(&blob, &state)?;
    let pdf = doc_pdf(&src, &blob, &ext)?;
    let sizes = pdf_info(&pdf)?;
    let n = sizes.len() as u32;
    let page = page.clamp(1, n.max(1));
    let size = *sizes.get(page as usize - 1).ok_or("ページがありません")?;
    // 幅は 400px 刻みにそろえる（拡大縮小のたびに作り直さない）。
    let wd = (width.unwrap_or(1200).clamp(400, 3200) + 399) / 400 * 400;
    let out = doc_dir()?.join(format!("{blob}-p{page}-w{wd}.png"));
    if !out.is_file() {
        let png = render_pdf_page(&pdf, page - 1, wd)?;
        std::fs::write(&out, png).map_err(|e| e.to_string())?;
    }
    Ok(ShapeDocPage { path: out.to_string_lossy().to_string(), w: size.w, h: size.h, pages: n })
}

/// 中を見る時の本物の表示用: PDF（Office は変換したもの）か、HTML にする元のファイルのパス。
#[tauri::command(async)]
pub(crate) fn get_shape_doc_file(blob: String, ext: String, state: State<AppState>) -> Result<String, String> {
    let ext = clean_ext(&ext)?;
    let src = blob_path(&blob, &state)?;
    let out = if doc_view_of(&ext) == Some("html") { doc_file(&src, &blob, &ext)? } else { doc_pdf(&src, &blob, &ext)? };
    Ok(out.to_string_lossy().to_string())
}

/// ファイル名に使えない文字を外す。空なら fallback。
fn safe_file_name(name: &str, fallback: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let s = s.trim().trim_matches('.').to_string();
    if s.is_empty() { fallback.to_string() } else { s }
}

/// 部品の中身を、元のファイル名で temp に写す（CAS は書き換えない）。拡張子が無ければ中身から足す
/// （貼り付けた画像は「貼り付け画像」という名前しか持たないため）。
fn materialize_named(src: &std::path::Path, blob: &str, name: &str) -> Result<std::path::PathBuf, String> {
    let mut file = safe_file_name(name, "部品");
    let has_ext = std::path::Path::new(&file).extension().is_some_and(|e| !e.is_empty() && e.len() <= 5);
    if !has_ext {
        let head = {
            use std::io::Read;
            let mut b = vec![0u8; 64];
            let n = std::fs::File::open(src).and_then(|mut f| f.read(&mut b)).unwrap_or(0);
            b.truncate(n);
            b
        };
        if let Ok(fmt) = image::guess_format(&head) {
            if let Some(e) = fmt.extensions_str().first() {
                file = format!("{file}.{e}");
            }
        } else if head.starts_with(b"%PDF") {
            file = format!("{file}.pdf");
        }
    }
    // 同じ名前の別の中身とぶつからないよう、ハッシュのフォルダに置く。
    let dir = doc_dir()?.join(&blob[..12]);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(file);
    if !dest.is_file() {
        std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
    }
    Ok(dest)
}

/// 文書を既定のアプリで開く（元のファイル名で temp に置いてから。CAS は書き換えない）。
#[tauri::command]
pub(crate) fn open_shape_doc(blob: String, name: String, state: State<AppState>) -> Result<(), String> {
    let src = blob_path(&blob, &state)?;
    let dest = materialize_named(&src, &blob, &name)?;
    os_open(&dest.to_string_lossy())
}

/// 図形の中の画像・文書の部品を、ファイルとしてクリップボードに置く（Ctrl+C・Ctrl+X）。
/// カードの Ctrl+C と同じ形（ファイルの一覧）なので、キャンバスへ貼るとカードに、別の図形の中へ
/// 貼ると部品に、エクスプローラーへ貼るとファイルになる。
#[tauri::command]
pub(crate) fn copy_shape_parts(parts: Vec<(String, String)>, state: State<AppState>) -> Result<(), String> {
    let mut paths = vec![];
    for (blob, name) in parts {
        let src = blob_path(&blob, &state)?;
        paths.push(materialize_named(&src, &blob, &name)?.to_string_lossy().to_string());
    }
    #[cfg(windows)]
    {
        clipboard_out::set_clipboard_files(&paths)
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Err("この OS ではまだ使えません".into())
    }
}

/// クリップボードのファイルの一覧（無ければ空）。図形の中の Ctrl+V で、画像・文書の部品として入れる。
#[tauri::command]
pub(crate) fn shape_clipboard_files() -> Vec<String> {
    #[cfg(windows)]
    {
        clipboard_out::get_clipboard_files().unwrap_or_default()
    }
    #[cfg(not(windows))]
    {
        vec![]
    }
}

// --- 段階4: 映像・音声の部品 --------------------------------------------------
//
// 中身は CAS に入れ、部品のデータ（data.blob・data.ext）で指す。再生は WebView の <video>・<audio>
// に asset プロトコルで渡す（ffmpeg は使わない。映像の大きさや最初のコマもフロントが読む）。

/// 映像として入れられる形式（WebView2 で再生できるもの）。
const VIDEO_EXTS: &[&str] = &["mp4", "m4v", "webm", "mov", "ogv"];
/// 音声として入れられる形式。
const AUDIO_EXTS: &[&str] = &["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus", "weba"];

/// 映像・音声として入れられる拡張子か。"video" | "audio" を返す。
pub(crate) fn media_kind_of(ext: &str) -> Option<&'static str> {
    if VIDEO_EXTS.contains(&ext) {
        Some("video")
    } else if AUDIO_EXTS.contains(&ext) {
        Some("audio")
    } else {
        None
    }
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ShapeMedia {
    pub blob: String,
    pub name: String,
    pub ext: String,
    /// "video" | "audio"
    pub kind: String,
}

fn clean_media_ext(ext: &str) -> Result<String, String> {
    let e = ext.to_ascii_lowercase();
    if media_kind_of(&e).is_none() {
        return Err("映像・音声として入れられない形式です（mp4・webm・mov・mp3・wav・m4a など）".into());
    }
    Ok(e)
}

/// ファイルを映像・音声の部品用に取り込む（CAS に入れるだけ。大きいファイルもあるので async）。
#[tauri::command(async)]
pub(crate) fn import_shape_media(path: String, state: State<AppState>) -> Result<ShapeMedia, String> {
    let src = std::path::Path::new(&path);
    if !src.is_file() {
        return Err("ファイルが見つかりません".into());
    }
    let ext = clean_media_ext(src.extension().and_then(|e| e.to_str()).unwrap_or(""))?;
    let kind = media_kind_of(&ext).unwrap_or("video").to_string();
    let name = src.file_name().and_then(|s| s.to_str()).unwrap_or("映像").to_string();
    let blob = {
        let guard = state.current.lock().unwrap();
        let p = guard.as_ref().ok_or("プロジェクトが開かれていません")?;
        cas::store_file(&p.cas_root, src).map_err(|e| e.to_string())?
    };
    Ok(ShapeMedia { blob, name, ext, kind })
}

/// 再生するためのファイル（正しい拡張子つきで temp に置いたもの）のパス。asset プロトコルで読む。
#[tauri::command(async)]
pub(crate) fn get_shape_media_file(blob: String, ext: String, state: State<AppState>) -> Result<String, String> {
    let ext = clean_media_ext(&ext)?;
    let src = blob_path(&blob, &state)?;
    Ok(doc_file(&src, &blob, &ext)?.to_string_lossy().to_string())
}

/// フォーク: 図形の中身が指しているブロブを、親の CAS から子の CAS へ写す。
pub(crate) fn copy_shape_blobs(src_conn: &rusqlite::Connection, src_cas: &std::path::Path, dst_cas: &std::path::Path) {
    for b in all_shape_blobs(src_conn) {
        let from = cas::object_path(src_cas, &b);
        if from.is_file() && !cas::exists(dst_cas, &b) {
            let _ = cas::store_file(dst_cas, &from);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blobs_are_collected_from_nested_content() {
        let h1 = "a".repeat(64);
        let h2 = "b".repeat(64);
        let c = format!(
            r#"{{"v":1,"children":[{{"id":"e1","type":"image","data":{{"blob":"{h1}"}}}},
                {{"id":"e2","type":"container","data":{{}},"children":[{{"id":"e3","type":"image","data":{{"blob":"{h2}"}}}}]}},
                {{"id":"e4","type":"image","data":{{"blob":"../../etc"}}}},
                {{"id":"e5","type":"image","data":{{"blob":"{h1}"}}}}]}}"#
        );
        assert_eq!(content_blobs(&c), vec![h1, h2]);
    }

    #[test]
    fn doc_views_by_ext() {
        assert_eq!(doc_view_of("pdf"), Some("pdf"));
        assert_eq!(doc_view_of("pptx"), Some("pdf"));
        assert_eq!(doc_view_of("docx"), Some("html"));
        assert_eq!(doc_view_of("xlsx"), Some("html"));
        assert_eq!(doc_view_of("exe"), None);
        assert!(clean_ext("PDF").is_ok());
        assert!(clean_ext("../x").is_err());
    }

    #[test]
    fn named_copy_gets_an_extension_from_content() {
        let dir = std::env::temp_dir().join(format!("texos_named_{}", crate::uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("blob");
        let mut png = Vec::new();
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        std::fs::write(&src, &png).unwrap();
        let blob = "c".repeat(64);
        let out = materialize_named(&src, &blob, "貼り付け画像").unwrap();
        assert_eq!(out.file_name().unwrap().to_string_lossy(), "貼り付け画像.png");
        let out2 = materialize_named(&src, &blob, "a/b:c.png").unwrap();
        assert_eq!(out2.file_name().unwrap().to_string_lossy(), "a_b_c.png");
        assert_eq!(safe_file_name("  ..  ", "部品"), "部品");
    }

    #[test]
    fn media_kinds_by_ext() {
        assert_eq!(media_kind_of("mp4"), Some("video"));
        assert_eq!(media_kind_of("webm"), Some("video"));
        assert_eq!(media_kind_of("mp3"), Some("audio"));
        assert_eq!(media_kind_of("pdf"), None);
        assert!(clean_media_ext("MP4").is_ok());
        assert!(clean_media_ext("exe").is_err());
    }

    #[test]
    fn hash_check_rejects_paths() {
        assert!(is_blob_hash(&"0f".repeat(32)));
        assert!(!is_blob_hash("../x"));
        assert!(!is_blob_hash(&"0F".repeat(32)));
        assert!(!is_blob_hash(&"0f".repeat(31)));
    }
}
