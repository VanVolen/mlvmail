//! Main-window hide/minimize choreography for the logo animation.
//!
//! When a window is minimized or hidden, Windows keeps its last frame and
//! shows it again on restore. To restore straight into the splash animation
//! (instead of flashing the inbox first), the UI is asked to draw the splash
//! cover *before* the window goes away: "window-will-hide" is emitted, and
//! the actual minimize/hide happens a moment later.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

/// Time the UI gets to paint the cover before the window disappears.
const COVER_DELAY: Duration = Duration::from_millis(150);

static APP: OnceLock<AppHandle> = OnceLock::new();
static MINIMIZE_PENDING: AtomicBool = AtomicBool::new(false);

fn announce(app: &AppHandle) {
    let _ = app.emit_to("main", "window-will-hide", ());
}

/// Hides the main window to the tray after the UI has drawn its cover.
pub fn hide_to_tray(app: &AppHandle) {
    announce(app);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(COVER_DELAY);
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
    });
}

/// Intercepts minimize requests (taskbar click, title-bar menu, Win+Down)
/// so they can be delayed until the cover is drawn.
#[cfg(windows)]
pub fn install(app: &AppHandle) {
    use windows_sys::Win32::UI::Shell::SetWindowSubclass;

    let _ = APP.set(app.clone());
    let Some(window) = app.get_webview_window("main") else { return };
    let Ok(hwnd) = window.hwnd() else { return };
    // SAFETY: the HWND belongs to our live main window; the subclass is
    // removed automatically by comctl32 when the window is destroyed.
    unsafe {
        SetWindowSubclass(hwnd.0 as _, Some(subclass_proc), 0x4D4C56, 0);
    }
}

#[cfg(not(windows))]
pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

#[cfg(windows)]
unsafe extern "system" fn subclass_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: usize,
    lparam: isize,
    _id: usize,
    _data: usize,
) -> isize {
    use windows_sys::Win32::UI::Shell::DefSubclassProc;
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SC_MINIMIZE, SW_MINIMIZE, WM_SYSCOMMAND};

    if msg == WM_SYSCOMMAND && (wparam as u32 & 0xFFF0) == SC_MINIMIZE {
        if let Some(app) = APP.get() {
            if !MINIMIZE_PENDING.swap(true, Ordering::SeqCst) {
                announce(app);
                let raw = hwnd as isize;
                std::thread::spawn(move || {
                    std::thread::sleep(COVER_DELAY);
                    // ShowWindow does not send WM_SYSCOMMAND, so this does not loop.
                    unsafe {
                        ShowWindow(raw as _, SW_MINIMIZE);
                    }
                    MINIMIZE_PENDING.store(false, Ordering::SeqCst);
                });
            }
            return 0;
        }
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}
