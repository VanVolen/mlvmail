//! User preferences, persisted as one JSON document in the `settings` table.
//! Unknown/missing fields fall back to defaults so older files keep working.

use serde::{Deserialize, Serialize};

use crate::database::{misc, Db};
use crate::error::AppResult;

const KEY: &str = "app_settings";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QuietHours {
    pub enabled: bool,
    /// "HH:MM" local time
    pub start: String,
    pub end: String,
}

impl Default for QuietHours {
    fn default() -> Self {
        Self { enabled: false, start: "20:00".into(), end: "07:00".into() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationSettings {
    pub enabled: bool,
    /// "popup" (MLV Mail window that stays until closed), "native" (Windows toast) or "both".
    pub style: String,
    pub sound: bool,
    /// Windows toast sound: Default | Mail | IM | Reminder | SMS
    pub sound_choice: String,
    pub show_preview: bool,
    pub inbox_only: bool,
    pub quiet_hours: QuietHours,
    /// More new messages than this after a sync produce one summary toast.
    pub catch_up_threshold: u32,
    /// Only notify when the sender address contains one of these (empty = all).
    pub sender_filter: Vec<String>,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            style: "popup".into(),
            sound: true,
            sound_choice: "Mail".into(),
            show_preview: true,
            inbox_only: true,
            quiet_hours: QuietHours::default(),
            catch_up_threshold: 5,
            sender_filter: vec![],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncSettings {
    /// Poll interval when the server lacks IDLE.
    pub poll_interval_secs: u64,
    /// How often non-Inbox folders are refreshed.
    pub folder_sync_interval_secs: u64,
    /// Newest N message headers kept per folder.
    pub max_headers_per_folder: u32,
    /// Messages larger than this are not stored in the body cache.
    pub body_cache_max_mb: u32,
    /// Queue messages composed offline and submit them when back online.
    pub offline_queue: bool,
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self {
            poll_interval_secs: 120,
            folder_sync_interval_secs: 600,
            max_headers_per_folder: 5000,
            body_cache_max_mb: 25,
            offline_queue: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrivacySettings {
    /// "block" (ask per message) or "always"
    pub remote_images: String,
    pub confirm_external_links: bool,
    pub debug_logging: bool,
    /// Privacy mode: notifications omit sender and content, and the message
    /// list hides senders, subjects and previews until pointed at.
    pub hide_mail_details: bool,
}

impl Default for PrivacySettings {
    fn default() -> Self {
        Self { remote_images: "block".into(), confirm_external_links: true, debug_logging: false, hide_mail_details: false }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LayoutSettings {
    pub sidebar_width: u32,
    pub list_width: u32,
    pub reading_pane: String,
    pub density: String,
    /// How the Inbox is shown: "classic" (message list) or "chat" (grouped by person).
    pub mail_view: String,
}

impl Default for LayoutSettings {
    fn default() -> Self {
        Self { sidebar_width: 248, list_width: 390, reading_pane: "right".into(), density: "comfortable".into(), mail_view: "classic".into() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: String,
    pub language: String,
    pub close_to_tray: bool,
    pub start_minimized: bool,
    pub onboarding_done: bool,
    pub default_view: String,
    pub confirm_send: bool,
    /// Quick search scope: "folder" (the open folder only) or "all" (every folder).
    pub search_scope: String,
    pub shortcuts: std::collections::BTreeMap<String, String>,
    pub notifications: NotificationSettings,
    pub sync: SyncSettings,
    pub privacy: PrivacySettings,
    pub layout: LayoutSettings,
    pub update_channel: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            language: "en".into(),
            close_to_tray: true,
            start_minimized: false,
            onboarding_done: false,
            default_view: "unified".into(),
            confirm_send: false,
            search_scope: "folder".into(),
            shortcuts: Default::default(),
            notifications: Default::default(),
            sync: Default::default(),
            privacy: Default::default(),
            layout: Default::default(),
            update_channel: "stable".into(),
        }
    }
}

pub async fn load(db: &Db) -> AppResult<AppSettings> {
    match misc::get_setting(db, KEY).await? {
        Some(json) => Ok(serde_json::from_str(&json).unwrap_or_else(|e| {
            tracing::warn!(error = %e, "settings unreadable; using defaults");
            AppSettings::default()
        })),
        None => Ok(AppSettings::default()),
    }
}

pub async fn save(db: &Db, s: &AppSettings) -> AppResult<()> {
    misc::put_setting(db, KEY, &serde_json::to_string(s)?).await
}

impl QuietHours {
    /// Whether `now` (local) falls within quiet hours; supports ranges spanning midnight.
    pub fn is_active(&self, now: chrono::NaiveTime) -> bool {
        if !self.enabled {
            return false;
        }
        let parse = |s: &str| chrono::NaiveTime::parse_from_str(s, "%H:%M").ok();
        let (Some(start), Some(end)) = (parse(&self.start), parse(&self.end)) else {
            return false;
        };
        if start <= end {
            now >= start && now < end
        } else {
            now >= start || now < end
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveTime;

    #[test]
    fn quiet_hours_overnight() {
        let q = QuietHours { enabled: true, start: "20:00".into(), end: "07:00".into() };
        assert!(q.is_active(NaiveTime::from_hms_opt(23, 0, 0).unwrap()));
        assert!(q.is_active(NaiveTime::from_hms_opt(6, 59, 0).unwrap()));
        assert!(!q.is_active(NaiveTime::from_hms_opt(12, 0, 0).unwrap()));
    }

    #[test]
    fn quiet_hours_same_day() {
        let q = QuietHours { enabled: true, start: "12:00".into(), end: "13:00".into() };
        assert!(q.is_active(NaiveTime::from_hms_opt(12, 30, 0).unwrap()));
        assert!(!q.is_active(NaiveTime::from_hms_opt(13, 0, 0).unwrap()));
    }

    #[test]
    fn settings_tolerate_missing_fields() {
        let s: AppSettings = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(s.theme, "dark");
        assert!(s.close_to_tray);
        assert_eq!(s.notifications.catch_up_threshold, 5);
        let s: AppSettings = serde_json::from_str(r#"{"layout":{"density":"compact"}}"#).unwrap();
        assert_eq!((s.layout.density.as_str(), s.layout.mail_view.as_str()), ("compact", "classic"));
    }
}
