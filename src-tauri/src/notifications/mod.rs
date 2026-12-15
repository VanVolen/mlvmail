//! Native Windows toast notifications for new mail.
//!
//! De-duplication uses (account, folder name, UIDVALIDITY, UID) persisted in
//! SQLite, on top of each folder's notification watermark, so restarts,
//! reconnects and cache rebuilds never repeat a notification. Large catch-up
//! batches produce a single summary toast. Windows Focus Assist / Do Not
//! Disturb and per-app notification settings are respected by the OS.

pub mod popup;

use std::sync::atomic::{AtomicI64, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::database::accounts::Account;
use crate::database::folders::{self, Folder};
use crate::database::messages::NewMessage;
use crate::database::{misc, Db};
use crate::settings::AppSettings;

static LAST_SOUND_MS: AtomicI64 = AtomicI64::new(0);
const SOUND_GAP_MS: i64 = 4000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NavigateTarget {
    pub kind: String,
    pub account_id: Option<String>,
    pub folder_id: Option<i64>,
    pub message_id: Option<i64>,
}

#[derive(Clone)]
pub struct Toast {
    pub title: String,
    pub line1: String,
    pub line2: Option<String>,
    pub sound: Option<String>,
    pub target: NavigateTarget,
}

fn should_play_sound() -> bool {
    let now = chrono::Utc::now().timestamp_millis();
    let last = LAST_SOUND_MS.load(Ordering::Relaxed);
    if now - last >= SOUND_GAP_MS {
        LAST_SOUND_MS.store(now, Ordering::Relaxed);
        true
    } else {
        false
    }
}

/// Brings the main window to the front and navigates the UI.
pub fn activate(app: &AppHandle, target: Option<NavigateTarget>) {
    if let Some(w) = app.get_webview_window("main") {
        let was_hidden = !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        if was_hidden {
            // Lets the UI replay the logo animation when coming back from the tray.
            let _ = app.emit_to("main", "window-restored", ());
        }
    }
    if let Some(t) = target {
        if let Some(state) = app.try_state::<std::sync::Arc<crate::state::AppState>>() {
            *state.pending_navigation.lock().unwrap() = Some(t.clone());
        }
        let _ = app.emit("navigate", t);
    }
}

#[cfg(windows)]
fn show_native(app: &AppHandle, toast: Toast) {
    use tauri_winrt_notification::{Sound, Toast as WinToast};

    let app_id = if cfg!(debug_assertions) {
        WinToast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    };
    let sound = match toast.sound.as_deref() {
        None => None,
        Some("IM") => Some(Sound::IM),
        Some("Reminder") => Some(Sound::Reminder),
        Some("SMS") => Some(Sound::SMS),
        Some("Default") => Some(Sound::Default),
        Some(_) => Some(Sound::Mail),
    };
    let handle = app.clone();
    let target = toast.target.clone();
    let mut t = WinToast::new(&app_id).title(&toast.title).text1(&toast.line1).sound(sound);
    if let Some(l2) = &toast.line2 {
        t = t.text2(l2);
    }
    let t = t.on_activated(move |_| {
        activate(&handle, Some(target.clone()));
        Ok(())
    });
    if let Err(e) = t.show() {
        tracing::warn!(error = %e, "failed to show Windows notification; falling back to plugin");
        fallback(app, &toast);
    }
}

#[cfg(not(windows))]
fn show_native(app: &AppHandle, toast: Toast) {
    fallback(app, &toast);
}

/// Shows a notification in the chosen style: MLV Mail's persistent red
/// popup (default), the native Windows toast, or both.
pub fn show(app: &AppHandle, toast: Toast) {
    let style = app
        .try_state::<std::sync::Arc<crate::state::AppState>>()
        .map(|s| s.settings().notifications.style)
        .unwrap_or_else(|| "popup".into());
    if style == "native" || !popup::user_accepts_popups() {
        show_native(app, toast);
        return;
    }
    if style == "both" {
        show_native(app, toast.clone());
    } else if let Some(sound) = &toast.sound {
        popup::play_sound(sound);
    }
    popup::push(app, toast.title, toast.line1, toast.line2, toast.target);
}

fn fallback(app: &AppHandle, toast: &Toast) {
    use tauri_plugin_notification::NotificationExt;
    let body = match &toast.line2 {
        Some(l2) => format!("{}\n{}", toast.line1, l2),
        None => toast.line1.clone(),
    };
    let _ = app.notification().builder().title(&toast.title).body(body).show();
}

fn sender_label(m: &NewMessage) -> String {
    m.from_name.clone().filter(|n| !n.trim().is_empty()).or_else(|| m.from_email.clone()).unwrap_or_else(|| "Unknown sender".into())
}

pub async fn notify_new_mail(
    app: &AppHandle,
    db: &Db,
    settings: &AppSettings,
    account: &Account,
    folder: &Folder,
    msgs: &[NewMessage],
) {
    let n = &settings.notifications;
    if !n.enabled || !account.notify_enabled {
        return;
    }
    if n.inbox_only && folder.role.as_deref() != Some("inbox") {
        return;
    }
    if n.quiet_hours.is_active(chrono::Local::now().time()) {
        // Still record them so they are not announced later.
        for m in msgs {
            let _ = misc::claim_notification(db, &account.id, &folder.name, m.uidvalidity, m.uid).await;
        }
        return;
    }

    let mut fresh = Vec::new();
    for m in msgs {
        if !n.sender_filter.is_empty() {
            let from = m.from_email.clone().unwrap_or_default().to_lowercase();
            if !n.sender_filter.iter().any(|f| !f.trim().is_empty() && from.contains(&f.trim().to_lowercase())) {
                continue;
            }
        }
        match misc::claim_notification(db, &account.id, &folder.name, m.uidvalidity, m.uid).await {
            Ok(true) => fresh.push(m),
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "notification log write failed"),
        }
    }
    if fresh.is_empty() {
        return;
    }

    let multi_account = crate::database::accounts::list(db).await.map(|l| l.len() > 1).unwrap_or(false);
    let sound = if n.sound && should_play_sound() { Some(n.sound_choice.clone()) } else { None };
    let threshold = n.catch_up_threshold.max(1) as usize;

    // Privacy mode: say only that mail arrived, never who sent it or what it says.
    if settings.privacy.hide_mail_details {
        let count = fresh.len();
        show(
            app,
            Toast {
                title: if count == 1 { "New email".into() } else { format!("{count} new emails") },
                line1: "Sender and content hidden (privacy mode)".into(),
                line2: Some(account.email.clone()),
                sound,
                target: NavigateTarget {
                    kind: "folder".into(),
                    account_id: Some(account.id.clone()),
                    folder_id: Some(folder.id),
                    message_id: None,
                },
            },
        );
        return;
    }

    if fresh.len() > threshold {
        let senders: Vec<String> = {
            let mut s: Vec<String> = fresh.iter().map(|m| sender_label(m)).collect();
            s.dedup();
            s.into_iter().take(3).collect()
        };
        show(
            app,
            Toast {
                title: format!("{} new messages", fresh.len()),
                line1: format!("From {}", senders.join(", ")),
                line2: Some(account.email.clone()),
                sound,
                target: NavigateTarget {
                    kind: "folder".into(),
                    account_id: Some(account.id.clone()),
                    folder_id: Some(folder.id),
                    message_id: None,
                },
            },
        );
        return;
    }

    for (i, m) in fresh.iter().enumerate() {
        let local_id = crate::database::messages::find_by_uid(db, folder.id, m.uidvalidity, m.uid)
            .await
            .ok()
            .flatten()
            .map(|s| s.id);
        let subject = if m.subject.trim().is_empty() { "(no subject)".to_string() } else { m.subject.clone() };
        let mut line2 = Vec::new();
        if n.show_preview && !m.preview.is_empty() {
            line2.push(crate::email::mime::collapse_whitespace(&m.preview, 120));
        }
        if multi_account {
            line2.push(account.email.clone());
        }
        show(
            app,
            Toast {
                title: format!("New email from {}", sender_label(m)),
                line1: subject,
                line2: if line2.is_empty() { None } else { Some(line2.join("\n")) },
                sound: if i == 0 { sound.clone() } else { None },
                target: NavigateTarget {
                    kind: "message".into(),
                    account_id: Some(account.id.clone()),
                    folder_id: Some(folder.id),
                    message_id: local_id,
                },
            },
        );
    }
}

pub fn test_notification(app: &AppHandle, settings: &AppSettings) {
    let n = &settings.notifications;
    show(
        app,
        Toast {
            title: "MLV Mail".into(),
            line1: "Notifications are working.".into(),
            line2: Some("New email will appear like this.".into()),
            sound: if n.sound { Some(n.sound_choice.clone()) } else { None },
            target: NavigateTarget { kind: "app".into(), account_id: None, folder_id: None, message_id: None },
        },
    );
}

/// Updates the tray tooltip/icon and taskbar overlay with the unread count.
pub async fn update_tray_unread(app: &AppHandle, db: &Db) {
    let unread = folders::total_inbox_unread(db).await.unwrap_or(0);
    crate::tray::set_unread(app, unread);
}
