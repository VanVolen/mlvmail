//! System tray icon and menu. The tray keeps MLV Mail reachable while the
//! main window is hidden (close-to-tray), and shows an unread indicator.

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::notifications::{activate, NavigateTarget};
use crate::state::AppState;

const TRAY_ID: &str = "main";
static ICON: &[u8] = include_bytes!("../../icons/tray.png");
static ICON_UNREAD: &[u8] = include_bytes!("../../icons/tray-unread.png");
static OVERLAY: &[u8] = include_bytes!("../../icons/overlay-unread.png");

pub struct TrayMenuState {
    pub notifications: CheckMenuItem<Wry>,
}

pub fn create(app: &AppHandle, notifications_enabled: bool) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open MLV Mail", true, None::<&str>)?;
    let compose = MenuItem::with_id(app, "compose", "Compose New Email", true, None::<&str>)?;
    let check = MenuItem::with_id(app, "check", "Check Mail Now", true, None::<&str>)?;
    let notifications =
        CheckMenuItem::with_id(app, "notifications", "Notifications Enabled", true, notifications_enabled, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit MLV Mail", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &compose, &check, &sep1, &notifications, &settings, &sep2, &quit_item])?;

    app.manage(TrayMenuState { notifications: notifications.clone() });

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::from_bytes(ICON)?)
        .tooltip("MLV Mail")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => activate(app, None),
            "compose" => activate(app, Some(target("compose"))),
            "settings" => activate(app, Some(target("settings"))),
            "check" => {
                if let Some(state) = app.try_state::<std::sync::Arc<AppState>>() {
                    state.sync.check_all(false);
                }
            }
            "notifications" => toggle_notifications(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                activate(tray.app_handle(), None);
            }
        })
        .build(app)?;
    Ok(())
}

fn target(kind: &str) -> NavigateTarget {
    NavigateTarget { kind: kind.into(), account_id: None, folder_id: None, message_id: None }
}

fn toggle_notifications(app: &AppHandle) {
    let Some(state) = app.try_state::<std::sync::Arc<AppState>>() else { return };
    let enabled = {
        let mut s = state.settings.write().unwrap();
        s.notifications.enabled = !s.notifications.enabled;
        s.notifications.enabled
    };
    sync_menu(app, enabled);
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let snapshot = state.settings.read().unwrap().clone();
        if let Err(e) = crate::settings::save(&state.db, &snapshot).await {
            tracing::warn!(error = %e, "could not save settings");
        }
        let _ = tauri::Emitter::emit(&state.app, "settings-changed", snapshot);
    });
}

pub fn sync_menu(app: &AppHandle, notifications_enabled: bool) {
    if let Some(m) = app.try_state::<TrayMenuState>() {
        let _ = m.notifications.set_checked(notifications_enabled);
    }
}

pub fn quit(app: &AppHandle) {
    if let Some(state) = app.try_state::<std::sync::Arc<AppState>>() {
        state.quitting.store(true, std::sync::atomic::Ordering::Relaxed);
        state.sync.stop_all();
    }
    app.exit(0);
}

pub fn set_unread(app: &AppHandle, unread: i64) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tooltip = match unread {
            0 => "MLV Mail".to_string(),
            1 => "MLV Mail — 1 unread message".to_string(),
            n => format!("MLV Mail — {n} unread messages"),
        };
        let _ = tray.set_tooltip(Some(tooltip));
        let icon = if unread > 0 { ICON_UNREAD } else { ICON };
        if let Ok(img) = Image::from_bytes(icon) {
            let _ = tray.set_icon(Some(img));
        }
    }
    if let Some(w) = app.get_webview_window("main") {
        let overlay = if unread > 0 { Image::from_bytes(OVERLAY).ok() } else { None };
        let _ = w.set_overlay_icon(overlay);
    }
}
