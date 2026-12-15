use std::sync::Arc;

use serde::Serialize;
use tauri::{Emitter, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

use crate::database::messages;
use crate::error::{AppError, AppResult};
use crate::notifications::NavigateTarget;
use crate::settings::{self, AppSettings};
use crate::state::AppState;

type S<'a> = State<'a, Arc<AppState>>;

#[tauri::command]
pub fn get_settings(state: S<'_>) -> AppSettings {
    state.settings()
}

#[tauri::command]
pub async fn update_settings(state: S<'_>, settings: AppSettings) -> AppResult<AppSettings> {
    let previous = state.settings();
    settings::save(&state.db, &settings).await?;
    *state.settings.write().unwrap() = settings.clone();
    if !previous.privacy.hide_mail_details && settings.privacy.hide_mail_details {
        crate::notifications::popup::redact_all(&state.app);
    }
    if previous.notifications.enabled != settings.notifications.enabled {
        crate::tray::sync_menu(&state.app, settings.notifications.enabled);
    }
    if previous.sync.poll_interval_secs != settings.sync.poll_interval_secs {
        state.sync.check_all(false);
    }
    let _ = state.app.emit("settings-changed", settings.clone());
    Ok(settings)
}

#[tauri::command]
pub fn get_autostart(app: tauri::AppHandle) -> AppResult<bool> {
    app.autolaunch().is_enabled().map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
pub fn set_autostart(app: tauri::AppHandle, enabled: bool) -> AppResult<bool> {
    let al = app.autolaunch();
    let r = if enabled { al.enable() } else { al.disable() };
    r.map_err(|e| AppError::Other(format!("Could not change startup setting: {e}")))?;
    al.is_enabled().map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
pub fn test_notification(state: S<'_>) {
    crate::notifications::test_notification(&state.app, &state.settings());
}

#[tauri::command]
pub fn list_popups() -> Vec<crate::notifications::popup::PopupItem> {
    crate::notifications::popup::list()
}

#[tauri::command]
pub fn dismiss_popup(app: tauri::AppHandle, id: u64) {
    crate::notifications::popup::dismiss(&app, id);
}

#[tauri::command]
pub fn dismiss_all_popups(app: tauri::AppHandle) {
    crate::notifications::popup::dismiss_all(&app);
}

#[tauri::command]
pub fn open_popup(app: tauri::AppHandle, id: u64) {
    crate::notifications::popup::open(&app, id);
}

#[tauri::command]
pub fn open_external_url(state: S<'_>, url: String) -> AppResult<()> {
    let url = crate::security::validate_external_url(&url)?;
    state.app.opener().open_url(url, None::<&str>).map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
pub fn take_pending_navigation(state: S<'_>) -> Option<NavigateTarget> {
    state.pending_navigation.lock().unwrap().take()
}

#[tauri::command]
pub async fn clear_cache(state: S<'_>, account_id: Option<String>) -> AppResult<()> {
    messages::clear_body_cache(&state.db, account_id.as_deref()).await?;
    let dir = match &account_id {
        Some(a) => state.cache_dir.join(crate::email::attachments::sanitize_filename(a)),
        None => state.cache_dir.clone(),
    };
    let _ = tokio::fs::remove_dir_all(&dir).await;
    let _ = tokio::fs::create_dir_all(&state.cache_dir).await;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub log_dir: String,
    pub cache_bytes: u64,
    pub updater_configured: bool,
}

fn dir_size(path: &std::path::Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(path) else { return 0 };
    rd.flatten()
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => dir_size(&e.path()),
            Ok(m) => m.len(),
            Err(_) => 0,
        })
        .sum()
}

#[tauri::command]
pub async fn app_info(state: S<'_>) -> AppResult<AppInfo> {
    let cache = state.cache_dir.clone();
    let cache_bytes = tauri::async_runtime::spawn_blocking(move || dir_size(&cache)).await.unwrap_or(0);
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        log_dir: state.log_dir.to_string_lossy().into_owned(),
        cache_bytes,
        updater_configured: cfg!(feature = "updater"),
    })
}

#[tauri::command]
pub fn open_log_folder(state: S<'_>) -> AppResult<()> {
    state
        .app
        .opener()
        .open_path(state.log_dir.to_string_lossy(), None::<&str>)
        .map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    crate::tray::quit(&app);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub configured: bool,
    pub available: bool,
    pub version: Option<String>,
    pub notes: Option<String>,
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn check_for_updates(app: tauri::AppHandle) -> AppResult<UpdateInfo> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| AppError::Other(e.to_string()))?;
    let update = updater.check().await.map_err(|e| AppError::Network(e.to_string()))?;
    Ok(match update {
        Some(u) => UpdateInfo { configured: true, available: true, version: Some(u.version.clone()), notes: u.body.clone() },
        None => UpdateInfo { configured: true, available: false, version: None, notes: None },
    })
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn check_for_updates() -> AppResult<UpdateInfo> {
    Ok(UpdateInfo { configured: false, available: false, version: None, notes: None })
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> AppResult<()> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| AppError::Other(e.to_string()))?;
    if let Some(u) = updater.check().await.map_err(|e| AppError::Network(e.to_string()))? {
        u.download_and_install(|_, _| {}, || {}).await.map_err(|e| AppError::Other(e.to_string()))?;
        app.restart();
    }
    Ok(())
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn install_update() -> AppResult<()> {
    Err(AppError::Other("Automatic updates are not configured for this build".into()))
}
