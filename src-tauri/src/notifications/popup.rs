//! MLV Mail's own new-mail popup: a small always-on-top window in the
//! bottom-right corner (accent red, white text) that stays until the user
//! closes it. It never takes keyboard focus away from the current app.
//! When Windows reports that the user is presenting, in a full-screen app or
//! in quiet time, the native toast is used instead so the OS can apply its
//! Focus/Do Not Disturb rules.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

use super::NavigateTarget;

pub const LABEL: &str = "notify";
const WIDTH: f64 = 380.0;
const CARD: f64 = 118.0;
const MAX_VISIBLE: usize = 4;
const MAX_KEPT: usize = 50;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupItem {
    pub id: u64,
    pub title: String,
    pub subject: String,
    pub body: Option<String>,
    pub target: NavigateTarget,
    pub created_at: i64,
}

static ITEMS: Mutex<Vec<PopupItem>> = Mutex::new(Vec::new());
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn items() -> std::sync::MutexGuard<'static, Vec<PopupItem>> {
    ITEMS.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn list() -> Vec<PopupItem> {
    items().clone()
}

pub fn push(app: &AppHandle, title: String, subject: String, body: Option<String>, target: NavigateTarget) {
    {
        let mut items = items();
        items.insert(
            0,
            PopupItem {
                id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
                title,
                subject,
                body,
                target,
                created_at: chrono::Utc::now().timestamp(),
            },
        );
        items.truncate(MAX_KEPT);
    }
    refresh(app);
}

pub fn dismiss(app: &AppHandle, id: u64) {
    items().retain(|i| i.id != id);
    refresh(app);
}

pub fn dismiss_all(app: &AppHandle) {
    items().clear();
    refresh(app);
}

/// Opens the message for a popup and removes the popup.
pub fn open(app: &AppHandle, id: u64) {
    let target = items().iter().find(|i| i.id == id).map(|i| i.target.clone());
    dismiss(app, id);
    super::activate(app, target);
}

/// Privacy mode was switched on: hide sender and content of popups that are
/// already on screen.
pub fn redact_all(app: &AppHandle) {
    {
        let mut items = items();
        if items.is_empty() {
            return;
        }
        for i in items.iter_mut() {
            i.title = "New email".into();
            i.subject = "Sender and content hidden (privacy mode)".into();
            i.body = None;
        }
    }
    refresh(app);
}

/// Called when the popup window itself was asked to close (Alt+F4 etc.):
/// it is kept alive and simply hidden with an empty queue.
pub fn close_requested(app: &AppHandle) {
    dismiss_all(app);
}

fn window_height(count: usize) -> f64 {
    let visible = count.min(MAX_VISIBLE) as f64;
    let header = if count > 1 { 34.0 } else { 0.0 };
    visible * CARD + header + 16.0
}

/// Serialises window updates so a dismiss and a new mail arriving at the
/// same moment cannot interleave half-finished resizes.
static REFRESH: Mutex<()> = Mutex::new(());

/// Brings the popup window in line with the queue.
///
/// This always runs on a worker thread. The popup's own buttons call in here
/// through synchronous commands, which run on the UI thread inside the
/// webview's message handler; creating, closing or resizing that same
/// webview from there could wedge it on Windows (window stuck on screen,
/// half drawn, no longer reacting to clicks). The window is also never
/// destroyed: it is created once and then only hidden and shown.
fn refresh(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = REFRESH.lock().unwrap_or_else(|e| e.into_inner());
        apply(&app);
    });
}

fn apply(app: &AppHandle) {
    let items = list();
    let count = items.len();
    let window = match app.get_webview_window(LABEL) {
        Some(w) => w,
        None if count == 0 => return,
        None => {
            let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("notify.html".into()))
                .title("MLV Mail notification")
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .inner_size(WIDTH, window_height(count))
                .build();
            match built {
                Ok(w) => w,
                Err(e) => {
                    tracing::warn!(error = %e, "could not create notification popup");
                    return;
                }
            }
        }
    };

    if count == 0 {
        let _ = app.emit_to(LABEL, "popups-changed", &items);
        let _ = window.hide();
        return;
    }

    // Shrinking: let the cards update first, then make the window smaller,
    // so the remaining cards are never cut off. Growing: the other way round.
    let shrinking = window
        .inner_size()
        .ok()
        .zip(window.scale_factor().ok())
        .map(|(s, f)| s.height as f64 / f > window_height(count) + 1.0)
        .unwrap_or(false);
    if shrinking {
        let _ = app.emit_to(LABEL, "popups-changed", &items);
        std::thread::sleep(std::time::Duration::from_millis(60));
        place(&window, count);
    } else {
        place(&window, count);
        let _ = app.emit_to(LABEL, "popups-changed", &items);
    }
    if !window.is_visible().unwrap_or(false) {
        let _ = window.show();
    }
    let _ = window.set_always_on_top(true);
}

/// Sizes the window and pins it to the bottom-right corner of the primary
/// monitor's work area in one step (no frame where it has the new size at
/// the old position).
fn place(window: &tauri::WebviewWindow, count: usize) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        let _ = window.set_size(LogicalSize::new(WIDTH, window_height(count)));
        return;
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let w = (WIDTH * scale).round() as i32;
    let h = (window_height(count) * scale).round() as i32;
    let margin = (12.0 * scale).round() as i32;
    let x = area.position.x + area.size.width as i32 - w - margin;
    let y = area.position.y + area.size.height as i32 - h - margin;
    set_bounds(window, x, y, w, h);
}

#[cfg(windows)]
fn set_bounds(window: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOOWNERZORDER};
    let Ok(hwnd) = window.hwnd() else {
        let _ = window.set_size(tauri::PhysicalSize::new(w as u32, h as u32));
        let _ = window.set_position(PhysicalPosition::new(x, y));
        return;
    };
    let raw = hwnd.0 as isize;
    // Run on the UI thread that owns the window.
    let _ = window.run_on_main_thread(move || {
        // SAFETY: the HWND belongs to our live popup window.
        unsafe {
            SetWindowPos(raw as _, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_NOOWNERZORDER);
        }
    });
}

#[cfg(not(windows))]
fn set_bounds(window: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
    let _ = window.set_size(tauri::PhysicalSize::new(w as u32, h as u32));
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

/// False when Windows says notifications should not interrupt the user
/// (presentation mode, full-screen app, quiet time, busy).
#[cfg(windows)]
pub fn user_accepts_popups() -> bool {
    use windows_sys::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_ACCEPTS_NOTIFICATIONS};
    let mut state = 0;
    // SAFETY: plain out-parameter call into shell32.
    let hr = unsafe { SHQueryUserNotificationState(&mut state) };
    hr != 0 || state == QUNS_ACCEPTS_NOTIFICATIONS
}

#[cfg(not(windows))]
pub fn user_accepts_popups() -> bool {
    true
}

/// Plays a Windows system sound for the popup (the popup itself is silent).
#[cfg(windows)]
pub fn play_sound(choice: &str) {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC, SND_NODEFAULT};
    let alias = match choice {
        "Default" | "Reminder" => "SystemNotification",
        "IM" | "SMS" => "SystemAsterisk",
        _ => "MailBeep",
    };
    let wide: Vec<u16> = alias.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: null-terminated UTF-16 alias; async playback copies what it needs.
    unsafe {
        PlaySoundW(wide.as_ptr(), std::ptr::null_mut(), SND_ALIAS | SND_ASYNC | SND_NODEFAULT);
    }
}

#[cfg(not(windows))]
pub fn play_sound(_choice: &str) {}
