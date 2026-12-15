//! Attachment file handling: safe filenames, dangerous-type detection,
//! non-clobbering writes, and a registry of user-picked files so the
//! renderer never supplies arbitrary filesystem paths.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

/// Extensions Windows will execute or that commonly carry malware.
const DANGEROUS: &[&str] = &[
    "exe", "com", "bat", "cmd", "scr", "pif", "msi", "msp", "msix", "appx", "vbs", "vbe", "js", "jse", "wsf",
    "wsh", "ps1", "psm1", "hta", "cpl", "jar", "lnk", "reg", "dll", "sys", "inf", "scf", "url", "iso", "img",
    "vhd", "vhdx", "chm", "application", "gadget", "msc", "docm", "xlsm", "pptm", "xlam", "dotm", "appref-ms",
    "settingcontent-ms", "xll", "one", "diagcab", "library-ms", "search-ms", "appinstaller", "ade", "adp",
    "mde", "accde", "xbap", "cab", "ps1xml", "psc1", "pyw", "vb", "ws",
];

/// Invisible Unicode direction/format characters. A right-to-left override
/// can make "invoice\u{202E}fdp.exe" display as "invoiceexe.pdf".
fn is_format_char(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

pub fn extension(name: &str) -> String {
    Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

pub fn is_dangerous_filename(name: &str) -> bool {
    let check = |n: &str| DANGEROUS.contains(&extension(n.trim_end_matches(['.', ' '])).as_str());
    // Check both the name as sent and the name it is saved under.
    check(name) || check(&sanitize_filename(name))
}

const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1",
    "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Produces a safe Windows file name: no separators, no traversal, no
/// reserved device names, no control characters, bounded length.
pub fn sanitize_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let mut cleaned: String = base
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            c if c.is_control() || is_format_char(c) => '_',
            c => c,
        })
        .collect();
    cleaned = cleaned.trim().trim_end_matches(['.', ' ']).trim_start_matches('.').to_string();
    if cleaned.is_empty() {
        cleaned = "attachment".into();
    }
    let stem = cleaned.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        cleaned = format!("_{cleaned}");
    }
    if cleaned.chars().count() > 180 {
        let ext = extension(&cleaned);
        let stem: String = cleaned.chars().take(160).collect();
        cleaned = if ext.is_empty() { stem } else { format!("{stem}.{ext}") };
    }
    cleaned
}

/// Picks a non-existing path in `dir` for `name`, appending " (n)".
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let name = sanitize_filename(name);
    let candidate = dir.join(&name);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(&name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("attachment");
    let ext = p.extension().and_then(|s| s.to_str());
    for n in 1..10_000 {
        let file = match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        };
        let c = dir.join(file);
        if !c.exists() {
            return c;
        }
    }
    dir.join(format!("{}-{}", uuid::Uuid::new_v4().simple(), name))
}

/// Writes bytes atomically (temp file + rename) in 1 MiB chunks.
pub async fn write_file(path: &Path, bytes: &[u8], overwrite: bool) -> AppResult<()> {
    use tokio::io::AsyncWriteExt;
    if path.exists() && !overwrite {
        return Err(AppError::InvalidInput(format!("{} already exists", path.display())));
    }
    let tmp = path.with_extension(format!("{}.part", extension(&path.to_string_lossy())));
    {
        let mut f = tokio::fs::File::create(&tmp).await?;
        for chunk in bytes.chunks(1024 * 1024) {
            f.write_all(chunk).await?;
        }
        f.flush().await?;
        f.sync_all().await?;
    }
    if overwrite && path.exists() {
        tokio::fs::remove_file(path).await?;
    }
    tokio::fs::rename(&tmp, path).await?;
    Ok(())
}

/// Registry mapping opaque tokens to files the user explicitly chose.
#[derive(Default)]
pub struct PickedFiles {
    inner: Mutex<HashMap<String, PathBuf>>,
}

impl PickedFiles {
    pub fn register(&self, path: PathBuf) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        self.inner.lock().unwrap().insert(token.clone(), path);
        token
    }

    pub fn resolve(&self, token: &str) -> AppResult<PathBuf> {
        self.inner
            .lock()
            .unwrap()
            .get(token)
            .cloned()
            .ok_or_else(|| AppError::InvalidInput("Attachment is no longer available; please attach it again".into()))
    }
}

/// Cache location for a message's raw RFC 822 source.
pub fn raw_cache_path(cache_dir: &Path, account_id: &str, folder_id: i64, uidvalidity: i64, uid: i64) -> PathBuf {
    cache_dir
        .join(sanitize_filename(account_id))
        .join(folder_id.to_string())
        .join(format!("{uidvalidity}_{uid}.eml"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_traversal_and_reserved() {
        assert_eq!(sanitize_filename("../../Windows/system32/evil.dll"), "evil.dll");
        assert_eq!(sanitize_filename("..\\..\\boot.ini"), "boot.ini");
        assert_eq!(sanitize_filename("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_filename("plan: v2?.dwg"), "plan_ v2_.dwg");
        assert_eq!(sanitize_filename("  "), "attachment");
        assert_eq!(sanitize_filename("report.pdf. . "), "report.pdf");
    }

    #[test]
    fn detects_dangerous() {
        assert!(is_dangerous_filename("invoice.pdf.exe"));
        assert!(is_dangerous_filename("macro.DOCM"));
        assert!(is_dangerous_filename("invoice\u{202E}fdp.exe"));
        assert_eq!(sanitize_filename("invoice\u{202E}fdp.exe"), "invoice_fdp.exe");
        assert!(is_dangerous_filename("x.exe. "));
        assert!(!is_dangerous_filename("plan.dwg"));
        assert!(!is_dangerous_filename("model.ifc"));
    }
}
