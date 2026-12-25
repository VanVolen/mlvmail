//! MLV Mail — Windows desktop email client (Tauri 2 backend).

mod accounts;
mod commands;
mod credentials;
mod database;
mod email;
mod error;
mod logging;
mod notifications;
mod security;
mod settings;
mod state;
mod tray;
mod windowing;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use tauri::{DragDropEvent, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_window_state::StateFlags;

use crate::database::accounts::Account;
use crate::state::AppState;

struct LogGuard(#[allow(dead_code)] Option<tracing_appender::non_blocking::WorkerGuard>);

const ACCOUNTS_BACKUP: &str = "accounts-backup.json";

/// Writes account definitions (no secrets) next to the database so they can
/// be restored if the cache database is ever corrupted and rebuilt.
pub(crate) async fn backup_accounts(state: &AppState) {
    if let Ok(list) = database::accounts::list(&state.db).await {
        if let Ok(json) = serde_json::to_vec_pretty(&list) {
            let _ = tokio::fs::write(state.data_dir.join(ACCOUNTS_BACKUP), json).await;
        }
    }
}

async fn restore_accounts(db: &database::Db, data_dir: &std::path::Path) {
    let Ok(bytes) = tokio::fs::read(data_dir.join(ACCOUNTS_BACKUP)).await else { return };
    let Ok(list) = serde_json::from_slice::<Vec<Account>>(&bytes) else { return };
    for a in list {
        if let Err(e) = database::accounts::insert(db, &a).await {
            tracing::warn!(error = %e, "could not restore account");
        }
    }
    tracing::info!("accounts restored from backup after database rebuild");
}

fn clean_opened_attachments() {
    let root = std::env::temp_dir().join("MLV Mail");
    let Ok(entries) = std::fs::read_dir(&root) else { return };
    let max_age = Duration::from_secs(24 * 60 * 60);
    for e in entries.flatten() {
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > max_age);
        if old && e.path().is_dir() {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let paths = app.path();
    let data_dir = paths.app_local_data_dir()?;
    let cache_dir = data_dir.join("cache");
    let log_dir = paths.app_log_dir()?;
    std::fs::create_dir_all(&cache_dir)?;

    let (db, recreated) = tauri::async_runtime::block_on(database::open(&data_dir.join("mlv-mail.db")))?;
    let loaded = tauri::async_runtime::block_on(settings::load(&db))?;
    let guard = logging::init(&log_dir, loaded.privacy.debug_logging);
    app.manage(LogGuard(guard));
    tracing::info!(version = env!("CARGO_PKG_VERSION"), "MLV Mail starting");
    if recreated {
        tauri::async_runtime::block_on(restore_accounts(&db, &data_dir));
    }

    let settings = Arc::new(RwLock::new(loaded.clone()));
    let sync = email::synchronization::SyncManager::new(db.clone(), handle.clone(), settings.clone(), cache_dir.clone());
    let state = Arc::new(AppState {
        app: handle.clone(),
        db: db.clone(),
        settings,
        sync: sync.clone(),
        picked: Default::default(),
        data_dir,
        cache_dir,
        log_dir,
        quitting: AtomicBool::new(false),
        pending_navigation: Mutex::new(None),
        operations: Mutex::new(HashMap::new()),
    });
    app.manage(state.clone());

    tauri::async_runtime::block_on(async {
        let _ = database::outbox::mark_interrupted(&db).await;
        let _ = database::outbox::prune(&db).await;
        let _ = database::misc::prune_notification_log(&db).await;
    });

    // Attachments opened with "Open" are copied to %TEMP%\MLV Mail\<id>\.
    // Remove copies older than a day (the viewer app has long finished with them).
    std::thread::spawn(clean_opened_attachments);

    tray::create(&handle, loaded.notifications.enabled)?;
    windowing::install(&handle);

    let launched_minimized = std::env::args().any(|a| a == "--minimized");
    if let Some(window) = app.get_webview_window("main") {
        if !(launched_minimized && loaded.start_minimized) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }

    tauri::async_runtime::spawn(async move {
        if let Ok(list) = database::accounts::list(&state.db).await {
            for a in list {
                if let Err(e) = database::misc::ensure_builtin_signature(&state.db, &a.id).await {
                    tracing::warn!(error = %e, "could not add the built-in signature");
                }
            }
        }
        if let Err(e) = sync.start_all().await {
            tracing::error!(error = %e, "could not start synchronization");
        }
        notifications::update_tray_unread(&state.app, &state.db).await;
        // Offline queue: submit queued messages when connectivity returns.
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            commands::compose::process_queue(&state).await;
        }
    });
    Ok(())
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            notifications::activate(app, None);
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                // The popup sizes and places itself; a remembered size
                // would bring back a stale, clipped window.
                .with_denylist(&[notifications::popup::LABEL])
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ));

    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    let app = builder
        .setup(setup)
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                let app = window.app_handle();
                if let Some(state) = app.try_state::<Arc<AppState>>() {
                    if !state.quitting.load(Ordering::Relaxed) && state.settings().close_to_tray {
                        api.prevent_close();
                        windowing::hide_to_tray(app);
                        return;
                    }
                }
                tray::quit(app);
            }
            WindowEvent::CloseRequested { api, .. } if window.label() == notifications::popup::LABEL => {
                api.prevent_close();
                notifications::popup::close_requested(window.app_handle());
            }
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                let app = window.app_handle();
                if let Some(state) = app.try_state::<Arc<AppState>>() {
                    let files = commands::attachments::register_paths(&state, paths.clone());
                    if !files.is_empty() {
                        let _ = app.emit("files-dropped", files);
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::accounts::list_accounts,
            commands::accounts::discover_settings,
            commands::accounts::test_account,
            commands::accounts::save_account,
            commands::accounts::delete_account,
            commands::accounts::reorder_accounts,
            commands::accounts::set_folder_role,
            commands::accounts::sync_status,
            commands::accounts::sync_now,
            commands::accounts::resync_account,
            commands::accounts::send_test_email,
            commands::accounts::unread_total,
            commands::accounts::account_message_count,
            commands::mail::list_folders,
            commands::mail::list_messages,
            commands::mail::get_message,
            commands::mail::get_thread,
            commands::mail::list_chats,
            commands::mail::list_chat_messages,
            commands::mail::unread_in_chat,
            commands::mail::get_chat_body,
            commands::mail::set_message_flag,
            commands::mail::move_messages,
            commands::mail::delete_messages,
            commands::mail::create_folder,
            commands::mail::rename_folder,
            commands::mail::delete_folder,
            commands::mail::set_folder_subscribed,
            commands::mail::search_messages,
            commands::mail::cancel_operation,
            commands::mail::set_sender_trusted,
            commands::mail::list_trusted_senders,
            commands::mail::get_message_source,
            commands::attachments::save_attachment,
            commands::attachments::save_all_attachments,
            commands::attachments::open_attachment,
            commands::attachments::reveal_path,
            commands::attachments::pick_attachments,
            commands::attachments::pick_image_data_uri,
            commands::compose::send_message,
            commands::compose::retry_outbox,
            commands::compose::list_outbox,
            commands::compose::delete_outbox,
            commands::compose::save_draft,
            commands::compose::list_local_drafts,
            commands::compose::discard_draft,
            commands::compose::suggest_addresses,
            commands::compose::list_signatures,
            commands::compose::save_signature,
            commands::compose::delete_signature,
            commands::contacts::list_contacts,
            commands::contacts::save_contact,
            commands::contacts::delete_contact,
            commands::contacts::import_contacts,
            commands::contacts::export_contacts,
            commands::app::get_settings,
            commands::app::update_settings,
            commands::app::get_autostart,
            commands::app::set_autostart,
            commands::app::test_notification,
            commands::app::list_popups,
            commands::app::dismiss_popup,
            commands::app::dismiss_all_popups,
            commands::app::open_popup,
            commands::app::open_external_url,
            commands::app::take_pending_navigation,
            commands::app::clear_cache,
            commands::app::app_info,
            commands::app::open_log_folder,
            commands::app::quit_app,
            commands::app::check_for_updates,
            commands::app::install_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building MLV Mail");

    app.run(|app, event| {
        if let RunEvent::ExitRequested { code, api, .. } = event {
            // Keep running in the tray unless an explicit quit was requested.
            let quitting = app.try_state::<Arc<AppState>>().map(|s| s.quitting.load(Ordering::Relaxed)).unwrap_or(true);
            if code.is_none() && !quitting {
                api.prevent_exit();
            }
        }
    });
}
