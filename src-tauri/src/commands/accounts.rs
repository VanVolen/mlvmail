use std::sync::Arc;

use serde::Deserialize;
use tauri::State;
use zeroize::Zeroizing;

use crate::accounts::{self as setup, ConnectionTest, ServerConfig};
use crate::credentials::{self, Kind};
use crate::database::accounts::{self, Account};
use crate::database::{folders, messages};
use crate::email::synchronization::StatusInfo;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

type S<'a> = State<'a, Arc<AppState>>;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub id: Option<String>,
    pub email: String,
    pub display_name: String,
    pub imap_host: String,
    pub imap_port: i64,
    pub imap_security: String,
    pub imap_username: String,
    pub smtp_host: String,
    pub smtp_port: i64,
    pub smtp_security: String,
    pub smtp_username: String,
    #[serde(default)]
    pub smtp_separate_password: bool,
    /// Only sent when entering/changing the password; never returned.
    pub password: Option<String>,
    pub smtp_password: Option<String>,
    #[serde(default = "default_color")]
    pub color: String,
    pub reply_to: Option<String>,
    #[serde(default = "yes")]
    pub notify_enabled: bool,
    #[serde(default = "yes")]
    pub sync_enabled: bool,
    #[serde(default = "yes")]
    pub save_sent_copy: bool,
    pub sent_folder: Option<String>,
    pub drafts_folder: Option<String>,
    pub trash_folder: Option<String>,
    pub junk_folder: Option<String>,
    pub archive_folder: Option<String>,
}

fn default_color() -> String {
    "#A52C38".into()
}
fn yes() -> bool {
    true
}

fn validate(input: &AccountInput) -> AppResult<()> {
    let email = input.email.trim();
    if !email.contains('@') || email.len() < 3 {
        return Err(AppError::InvalidInput("Enter a valid email address".into()));
    }
    for (host, label) in [(&input.imap_host, "IMAP"), (&input.smtp_host, "SMTP")] {
        let h = host.trim();
        if h.is_empty() || h.contains(' ') || h.contains('/') {
            return Err(AppError::InvalidInput(format!("Enter a valid {label} server name")));
        }
    }
    for (port, label) in [(input.imap_port, "IMAP"), (input.smtp_port, "SMTP")] {
        if !(1..=65535).contains(&port) {
            return Err(AppError::InvalidInput(format!("Invalid {label} port")));
        }
    }
    crate::email::imap::Security::parse(&input.imap_security)?;
    crate::email::imap::Security::parse(&input.smtp_security)?;
    Ok(())
}

fn to_account(input: &AccountInput, id: String, existing: Option<&Account>) -> Account {
    let clean = |s: &Option<String>| s.as_ref().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    Account {
        id,
        email: input.email.trim().to_string(),
        display_name: input.display_name.trim().to_string(),
        imap_host: input.imap_host.trim().to_string(),
        imap_port: input.imap_port,
        imap_security: input.imap_security.clone(),
        imap_username: input.imap_username.trim().to_string(),
        smtp_host: input.smtp_host.trim().to_string(),
        smtp_port: input.smtp_port,
        smtp_security: input.smtp_security.clone(),
        smtp_username: input.smtp_username.trim().to_string(),
        smtp_separate_password: input.smtp_separate_password,
        color: input.color.clone(),
        reply_to: clean(&input.reply_to),
        notify_enabled: input.notify_enabled,
        sync_enabled: input.sync_enabled,
        save_sent_copy: input.save_sent_copy,
        sent_folder: clean(&input.sent_folder).or_else(|| existing.and_then(|e| e.sent_folder.clone())),
        drafts_folder: clean(&input.drafts_folder).or_else(|| existing.and_then(|e| e.drafts_folder.clone())),
        trash_folder: clean(&input.trash_folder).or_else(|| existing.and_then(|e| e.trash_folder.clone())),
        junk_folder: clean(&input.junk_folder).or_else(|| existing.and_then(|e| e.junk_folder.clone())),
        archive_folder: clean(&input.archive_folder).or_else(|| existing.and_then(|e| e.archive_folder.clone())),
        sort_order: existing.map(|e| e.sort_order).unwrap_or(0),
        created_at: existing.map(|e| e.created_at).unwrap_or(0),
    }
}

#[tauri::command]
pub async fn list_accounts(state: S<'_>) -> AppResult<Vec<Account>> {
    accounts::list(&state.db).await
}

#[tauri::command]
pub async fn discover_settings(email: String) -> AppResult<Option<ServerConfig>> {
    setup::discover(&email).await
}

/// Tests the given settings. For an existing account, missing passwords are
/// read from the credential store.
#[tauri::command]
pub async fn test_account(input: AccountInput) -> AppResult<ConnectionTest> {
    validate(&input)?;
    let id = input.id.clone().unwrap_or_default();
    let imap_pw = match &input.password {
        Some(p) if !p.is_empty() => Zeroizing::new(p.clone()),
        _ if !id.is_empty() => credentials::load(&id, Kind::Imap)?,
        _ => return Err(AppError::InvalidInput("Enter the password".into())),
    };
    let smtp_pw = if input.smtp_separate_password {
        match &input.smtp_password {
            Some(p) if !p.is_empty() => Zeroizing::new(p.clone()),
            _ if !id.is_empty() => credentials::load(&id, Kind::Smtp)?,
            _ => return Err(AppError::InvalidInput("Enter the SMTP password".into())),
        }
    } else {
        imap_pw.clone()
    };
    let account = to_account(&input, id, None);
    Ok(setup::test_connection(&account, imap_pw, smtp_pw).await)
}

#[tauri::command]
pub async fn save_account(state: S<'_>, input: AccountInput) -> AppResult<Account> {
    validate(&input)?;
    let existing = match &input.id {
        Some(id) if !id.is_empty() => Some(accounts::get(&state.db, id).await?),
        _ => None,
    };
    let id = existing.as_ref().map(|e| e.id.clone()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    if let Some(p) = input.password.as_deref().filter(|p| !p.is_empty()) {
        credentials::store(&id, Kind::Imap, p)?;
    } else if existing.is_none() {
        return Err(AppError::InvalidInput("Enter the password".into()));
    }
    if input.smtp_separate_password {
        if let Some(p) = input.smtp_password.as_deref().filter(|p| !p.is_empty()) {
            credentials::store(&id, Kind::Smtp, p)?;
        }
    }

    let account = to_account(&input, id.clone(), existing.as_ref());
    if existing.is_some() {
        accounts::update(&state.db, &account).await?;
    } else {
        let count = accounts::list(&state.db).await?.len() as i64;
        let mut a = account.clone();
        a.sort_order = count;
        accounts::insert(&state.db, &a).await?;
    }
    if let Err(e) = crate::database::misc::ensure_builtin_signature(&state.db, &id).await {
        tracing::warn!(error = %e, "could not add the built-in signature");
    }
    crate::backup_accounts(&state).await;

    if account.sync_enabled {
        state.sync.restart(&id);
    } else {
        state.sync.stop(&id);
    }
    accounts::get(&state.db, &id).await
}

#[tauri::command]
pub async fn delete_account(state: S<'_>, id: String) -> AppResult<()> {
    state.sync.stop(&id);
    accounts::delete(&state.db, &id).await?;
    credentials::remove_all(&id);
    let dir = state.cache_dir.join(crate::email::attachments::sanitize_filename(&id));
    let _ = tokio::fs::remove_dir_all(dir).await;
    crate::backup_accounts(&state).await;
    crate::notifications::update_tray_unread(&state.app, &state.db).await;
    Ok(())
}

#[tauri::command]
pub async fn reorder_accounts(state: S<'_>, ids: Vec<String>) -> AppResult<()> {
    for (i, id) in ids.iter().enumerate() {
        sqlx::query("UPDATE accounts SET sort_order = ? WHERE id = ?").bind(i as i64).bind(id).execute(&state.db).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn set_folder_role(state: S<'_>, account_id: String, folder_name: String, role: String) -> AppResult<()> {
    let column = match role.as_str() {
        "sent" | "drafts" | "trash" | "junk" | "archive" => format!("{role}_folder"),
        _ => return Err(AppError::InvalidInput("Unknown folder role".into())),
    };
    let value = if folder_name.is_empty() { None } else { Some(folder_name.clone()) };
    sqlx::query(&format!("UPDATE accounts SET {column} = ? WHERE id = ?"))
        .bind(&value)
        .bind(&account_id)
        .execute(&state.db)
        .await?;
    folders::set_role(&state.db, &account_id, &folder_name, value.as_ref().map(|_| role.as_str())).await?;
    crate::backup_accounts(&state).await;
    Ok(())
}

#[tauri::command]
pub fn sync_status(state: S<'_>) -> Vec<StatusInfo> {
    state.sync.statuses()
}

#[tauri::command]
pub fn sync_now(state: S<'_>, account_id: Option<String>, full: bool) -> AppResult<()> {
    match account_id {
        Some(id) => {
            let rt = state.sync.runtime(&id)?;
            if full {
                rt.full_trigger.notify_one();
            } else {
                rt.trigger.notify_one();
            }
        }
        None => state.sync.check_all(full),
    }
    Ok(())
}

/// Clears the account's cache and downloads everything again.
#[tauri::command]
pub async fn resync_account(state: S<'_>, id: String) -> AppResult<()> {
    state.sync.stop(&id);
    sqlx::query("DELETE FROM messages WHERE account_id = ?").bind(&id).execute(&state.db).await?;
    sqlx::query("UPDATE folders SET uidvalidity = NULL, uidnext = NULL, highest_modseq = NULL, unread_count = 0, total_count = 0 WHERE account_id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    let dir = state.cache_dir.join(crate::email::attachments::sanitize_filename(&id));
    let _ = tokio::fs::remove_dir_all(dir).await;
    let account = accounts::get(&state.db, &id).await?;
    if account.sync_enabled {
        state.sync.start(&id);
    }
    Ok(())
}

/// Sends a real test message from the account to itself (explicit user action).
#[tauri::command]
pub async fn send_test_email(state: S<'_>, account_id: String) -> AppResult<()> {
    let account = accounts::get(&state.db, &account_id).await?;
    let req = crate::email::mime::build::ComposeRequest {
        account_id: account.id.clone(),
        to: vec![crate::email::mime::build::Recipient { name: None, email: account.email.clone() }],
        subject: "MLV Mail test message".into(),
        html: "<p>This is a test message sent by MLV Mail to confirm outgoing mail works.</p>".into(),
        text: "This is a test message sent by MLV Mail to confirm outgoing mail works.".into(),
        ..Default::default()
    };
    let result = crate::commands::compose::send_internal(&state, req, false).await?;
    if result.status != "accepted" {
        return Err(AppError::Smtp(result.error.unwrap_or_else(|| "Sending failed".into())));
    }
    Ok(())
}

#[tauri::command]
pub async fn unread_total(state: S<'_>) -> AppResult<i64> {
    folders::total_inbox_unread(&state.db).await
}

#[tauri::command]
pub async fn account_message_count(state: S<'_>, id: String) -> AppResult<i64> {
    let page = messages::list(
        &state.db,
        &messages::ListQuery { account_id: Some(id), limit: 1, ..Default::default() },
    )
    .await?;
    Ok(page.total)
}
