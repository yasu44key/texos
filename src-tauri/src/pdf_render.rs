//! 図形の表現力 段階3.5: PDF のページを絵（PNG）にする。
//!
//! Windows 標準の PDF 描画（Windows.Data.Pdf）を使う。依存を増やさず、WebView の PDF ビューアを
//! キャンバスの中で動かさずに済む（ふだんはこの絵を見せ、操作したい時だけ本物のビューアにする）。
//! WinRT は COM の上で動くので、専用のスレッドで MTA に入ってから呼ぶ。
use std::path::Path;

/// ページの大きさ（PDF の DIP ＝ 1/96 インチ。CSS の px と同じ）。
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct PdfPageSize {
    pub w: f32,
    pub h: f32,
}

/// ページ数と、各ページの大きさ。
pub(crate) fn pdf_info(path: &Path) -> Result<Vec<PdfPageSize>, String> {
    let p = path.to_path_buf();
    on_com_thread(move || imp::info(&p))
}

/// page（0 始まり）を、幅 width px の PNG にする。
pub(crate) fn render_pdf_page(path: &Path, page: u32, width: u32) -> Result<Vec<u8>, String> {
    let p = path.to_path_buf();
    on_com_thread(move || imp::render(&p, page, width))
}

fn on_com_thread<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    std::thread::spawn(move || {
        #[cfg(windows)]
        unsafe {
            use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let r = f();
        #[cfg(windows)]
        unsafe {
            windows::Win32::System::Com::CoUninitialize();
        }
        r
    })
    .join()
    .map_err(|_| "PDF の描画で問題が起きました".to_string())?
}

#[cfg(windows)]
mod imp {
    use super::PdfPageSize;
    use std::path::Path;
    use windows::core::HSTRING;
    use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
    use windows::Storage::StorageFile;
    use windows::Storage::Streams::{DataReader, InMemoryRandomAccessStream};

    fn open(path: &Path) -> Result<PdfDocument, String> {
        let abs = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
        // canonicalize は \\?\ を付ける。StorageFile はそれを受け付けないので外す。
        let s = abs.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(s))
            .and_then(|op| op.get())
            .map_err(|e| format!("PDF を開けませんでした: {e}"))?;
        PdfDocument::LoadFromFileAsync(&file)
            .and_then(|op| op.get())
            .map_err(|e| format!("PDF として読めませんでした: {e}"))
    }

    pub fn info(path: &Path) -> Result<Vec<PdfPageSize>, String> {
        let doc = open(path)?;
        let n = doc.PageCount().map_err(|e| e.to_string())?;
        let mut out = Vec::with_capacity(n as usize);
        for i in 0..n {
            let sz = doc.GetPage(i).and_then(|p| p.Size()).map_err(|e| e.to_string())?;
            out.push(PdfPageSize { w: sz.Width, h: sz.Height });
        }
        Ok(out)
    }

    pub fn render(path: &Path, page: u32, width: u32) -> Result<Vec<u8>, String> {
        let doc = open(path)?;
        let n = doc.PageCount().map_err(|e| e.to_string())?;
        if page >= n {
            return Err(format!("{} ページ目はありません（全 {} ページ）", page + 1, n));
        }
        let pg = doc.GetPage(page).map_err(|e| e.to_string())?;
        let opts = PdfPageRenderOptions::new().map_err(|e| e.to_string())?;
        opts.SetDestinationWidth(width.clamp(16, 8192)).map_err(|e| e.to_string())?;
        let stream = InMemoryRandomAccessStream::new().map_err(|e| e.to_string())?;
        pg.RenderWithOptionsToStreamAsync(&stream, &opts)
            .and_then(|op| op.get())
            .map_err(|e| format!("ページを絵にできませんでした: {e}"))?;
        let size = stream.Size().map_err(|e| e.to_string())? as u32;
        let reader = stream
            .GetInputStreamAt(0)
            .and_then(|s| DataReader::CreateDataReader(&s))
            .map_err(|e| e.to_string())?;
        reader.LoadAsync(size).and_then(|op| op.get()).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; size as usize];
        reader.ReadBytes(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf)
    }
}

#[cfg(not(windows))]
mod imp {
    use super::PdfPageSize;
    use std::path::Path;
    pub fn info(_: &Path) -> Result<Vec<PdfPageSize>, String> {
        Err("PDF のページの絵は Windows でだけ作れます".into())
    }
    pub fn render(_: &Path, _: u32, _: u32) -> Result<Vec<u8>, String> {
        Err("PDF のページの絵は Windows でだけ作れます".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 手元の PDF で確かめる: TEXOS_TEST_PDF=<path> cargo test --lib pdf_render -- --ignored
    #[test]
    #[ignore]
    fn renders_a_real_pdf() {
        let Ok(p) = std::env::var("TEXOS_TEST_PDF") else { return };
        let path = std::path::PathBuf::from(p);
        let sizes = pdf_info(&path).unwrap();
        assert!(!sizes.is_empty());
        let png = render_pdf_page(&path, 0, 800).unwrap();
        let img = image::load_from_memory(&png).unwrap();
        // 幅は DIP で指定する。画面の拡大率（例: 140%）の分だけ大きく出る。
        assert!(img.width() >= 800, "width={}", img.width());
        let out = path.with_extension("p1.png");
        std::fs::write(&out, &png).unwrap();
        eprintln!("pages={} first={:?} -> {}", sizes.len(), sizes[0], out.display());
    }
}
