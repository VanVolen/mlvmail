use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tauri::State;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::database::messages;
use crate::email::actions;
use crate::email::attachments::{extension, is_dangerous_filename, sanitize_filename, unique_path, write_file};
use crate::email::mime;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

type S<'a> = State<'a, Arc<AppState>>;

async fn load(state: &AppState, message_id: i64, op_id: Option<&str>) -> AppResult<Vec<u8>> {
    let summary = messages::get(&state.db, message_id).await?;
    let token = op_id.map(|o| state.begin_operation(o));
    let res = actions::fetch_raw(&state.sync, &summary, op_id, token.as_ref()).await;
    if let Some(o) = op_id {
        state.end_operation(o);
    }
    res
}

fn extract(raw: &[u8], index: usize) -> AppResult<(String, String, Vec<u8>)> {
    mime::extract_attachment(raw, index).ok_or_else(|| AppError::NotFound("Attachment not found".into()))
}

async fn pick_save_path(state: &AppState, name: &str) -> Option<PathBuf> {
    let app = state.app.clone();
    let name = sanitize_filename(name);
    let ext = extension(&name);
    tauri::async_runtime::spawn_blocking(move || {
        let mut d = app.dialog().file().set_title("Save attachment").set_file_name(&name);
        if !ext.is_empty() {
            d = d.add_filter(ext.to_uppercase(), &[ext.as_str()]);
        }
        d.blocking_save_file().and_then(|p| p.into_path().ok())
    })
    .await
    .ok()
    .flatten()
}

/// Save As. The native dialog handles overwrite confirmation.
#[tauri::command]
pub async fn save_attachment(state: S<'_>, message_id: i64, index: usize, op_id: Option<String>) -> AppResult<Option<String>> {
    let raw = load(&state, message_id, op_id.as_deref()).await?;
    let (name, _, bytes) = extract(&raw, index)?;
    let Some(path) = pick_save_path(&state, &name).await else { return Ok(None) };
    write_file(&path, &bytes, true).await?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAllResult {
    pub folder: String,
    pub files: Vec<String>,
}

/// Saves all (non-inline) attachments into a chosen folder without overwriting.
#[tauri::command]
pub async fn save_all_attachments(state: S<'_>, message_ids: Vec<i64>, op_id: Option<String>) -> AppResult<Option<SaveAllResult>> {
    let app = state.app.clone();
    let dir = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title("Save attachments to folder").blocking_pick_folder().and_then(|p| p.into_path().ok())
    })
    .await
    .ok()
    .flatten();
    let Some(dir) = dir else { return Ok(None) };

    let mut files = Vec::new();
    for id in message_ids {
        let raw = load(&state, id, op_id.as_deref()).await?;
        let Some(parsed) = mime::parse_full(&raw, false) else { continue };
        for a in parsed.attachments.iter().filter(|a| !a.inline) {
            let (name, _, bytes) = extract(&raw, a.index)?;
            let path = unique_path(&dir, &name);
            write_file(&path, &bytes, false).await?;
            files.push(path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default());
        }
    }
    Ok(Some(SaveAllResult { folder: dir.to_string_lossy().into_owned(), files }))
}

/// Opens an attachment with its default Windows application. The file is
/// written to a private temp folder; executable/script types are refused.
#[tauri::command]
pub async fn open_attachment(state: S<'_>, message_id: i64, index: usize, op_id: Option<String>) -> AppResult<()> {
    let raw = load(&state, message_id, op_id.as_deref()).await?;
    let (name, _, bytes) = extract(&raw, index)?;
    if is_dangerous_filename(&name) {
        return Err(AppError::InvalidInput(format!(
            "\"{name}\" is a potentially dangerous file type and will not be opened automatically. Use Save As if you trust the sender."
        )));
    }
    let dir = std::env::temp_dir().join("MLV Mail").join(uuid::Uuid::new_v4().simple().to_string());
    tokio::fs::create_dir_all(&dir).await?;
    let path = dir.join(sanitize_filename(&name));
    write_file(&path, &bytes, false).await?;
    state
        .app
        .opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| AppError::Other(format!("Could not open the file: {e}")))?;
    Ok(())
}

#[tauri::command]
pub fn reveal_path(state: S<'_>, path: String) -> AppResult<()> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(AppError::NotFound("File no longer exists".into()));
    }
    state.app.opener().reveal_item_in_dir(p).map_err(|e| AppError::Other(e.to_string()))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    pub token: String,
    pub name: String,
    pub size: u64,
    pub dangerous: bool,
}

pub fn register_paths(state: &AppState, paths: Vec<PathBuf>) -> Vec<PickedFile> {
    paths
        .into_iter()
        .filter(|p| p.is_file())
        .map(|p| {
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
            let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            PickedFile { dangerous: is_dangerous_filename(&name), token: state.picked.register(p), name, size }
        })
        .collect()
}

#[tauri::command]
pub async fn pick_attachments(state: S<'_>) -> AppResult<Vec<PickedFile>> {
    let app = state.app.clone();
    let paths = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title("Attach files").blocking_pick_files().unwrap_or_default()
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?;
    let paths: Vec<PathBuf> = paths.into_iter().filter_map(|p| p.into_path().ok()).collect();
    Ok(register_paths(&state, paths))
}

/// Picks an image and returns it as a data URI, for signatures (default
/// limit 300 KB) or for embedding in a message (the composer asks for more).
#[tauri::command]
pub async fn pick_image_data_uri(state: S<'_>, max_kb: Option<u32>) -> AppResult<Option<String>> {
    use base64::Engine;
    let limit_kb = max_kb.unwrap_or(300).clamp(50, 8192) as usize;
    let app = state.app.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Insert image")
            .add_filter("Images", &["png", "jpg", "jpeg", "gif", "webp", "bmp"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?;
    let Some(path) = path.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let bytes = tokio::fs::read(&path).await?;
    if bytes.len() > limit_kb * 1024 {
        let limit = if limit_kb >= 1024 { format!("{} MB", limit_kb / 1024) } else { format!("{limit_kb} KB") };
        return Err(AppError::InvalidInput(format!(
            "Please choose an image smaller than {limit}. Larger files can be sent as attachments."
        )));
    }
    let mime = match extension(&path.to_string_lossy()).as_str() {
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => "image/jpeg",
    };
    Ok(Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))))
}
