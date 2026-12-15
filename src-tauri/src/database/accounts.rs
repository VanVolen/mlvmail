use serde::{Deserialize, Serialize};

use super::{now, Db};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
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
    pub smtp_separate_password: bool,
    pub color: String,
    pub reply_to: Option<String>,
    pub notify_enabled: bool,
    pub sync_enabled: bool,
    pub save_sent_copy: bool,
    pub sent_folder: Option<String>,
    pub drafts_folder: Option<String>,
    pub trash_folder: Option<String>,
    pub junk_folder: Option<String>,
    pub archive_folder: Option<String>,
    pub sort_order: i64,
    pub created_at: i64,
}

impl Account {
    /// Folder name for a role from the account's mapping.
    pub fn folder_for_role(&self, role: &str) -> Option<&str> {
        match role {
            "sent" => self.sent_folder.as_deref(),
            "drafts" => self.drafts_folder.as_deref(),
            "trash" => self.trash_folder.as_deref(),
            "junk" => self.junk_folder.as_deref(),
            "archive" => self.archive_folder.as_deref(),
            "inbox" => Some("INBOX"),
            _ => None,
        }
    }
}

pub async fn list(db: &Db) -> AppResult<Vec<Account>> {
    Ok(sqlx::query_as::<_, Account>("SELECT * FROM accounts ORDER BY sort_order, created_at")
        .fetch_all(db)
        .await?)
}

pub async fn get(db: &Db, id: &str) -> AppResult<Account> {
    sqlx::query_as::<_, Account>("SELECT * FROM accounts WHERE id = ?")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| AppError::NotFound("Account not found".into()))
}

pub async fn insert(db: &Db, a: &Account) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO accounts (id, email, display_name, imap_host, imap_port, imap_security, imap_username,
            smtp_host, smtp_port, smtp_security, smtp_username, smtp_separate_password, color, reply_to,
            notify_enabled, sync_enabled, save_sent_copy, sent_folder, drafts_folder, trash_folder,
            junk_folder, archive_folder, sort_order, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(&a.id)
    .bind(&a.email)
    .bind(&a.display_name)
    .bind(&a.imap_host)
    .bind(a.imap_port)
    .bind(&a.imap_security)
    .bind(&a.imap_username)
    .bind(&a.smtp_host)
    .bind(a.smtp_port)
    .bind(&a.smtp_security)
    .bind(&a.smtp_username)
    .bind(a.smtp_separate_password)
    .bind(&a.color)
    .bind(&a.reply_to)
    .bind(a.notify_enabled)
    .bind(a.sync_enabled)
    .bind(a.save_sent_copy)
    .bind(&a.sent_folder)
    .bind(&a.drafts_folder)
    .bind(&a.trash_folder)
    .bind(&a.junk_folder)
    .bind(&a.archive_folder)
    .bind(a.sort_order)
    .bind(if a.created_at > 0 { a.created_at } else { now() })
    .execute(db)
    .await?;
    Ok(())
}

pub async fn update(db: &Db, a: &Account) -> AppResult<()> {
    sqlx::query(
        "UPDATE accounts SET email=?, display_name=?, imap_host=?, imap_port=?, imap_security=?, imap_username=?,
            smtp_host=?, smtp_port=?, smtp_security=?, smtp_username=?, smtp_separate_password=?, color=?,
            reply_to=?, notify_enabled=?, sync_enabled=?, save_sent_copy=?, sent_folder=?, drafts_folder=?,
            trash_folder=?, junk_folder=?, archive_folder=?, sort_order=?
         WHERE id=?",
    )
    .bind(&a.email)
    .bind(&a.display_name)
    .bind(&a.imap_host)
    .bind(a.imap_port)
    .bind(&a.imap_security)
    .bind(&a.imap_username)
    .bind(&a.smtp_host)
    .bind(a.smtp_port)
    .bind(&a.smtp_security)
    .bind(&a.smtp_username)
    .bind(a.smtp_separate_password)
    .bind(&a.color)
    .bind(&a.reply_to)
    .bind(a.notify_enabled)
    .bind(a.sync_enabled)
    .bind(a.save_sent_copy)
    .bind(&a.sent_folder)
    .bind(&a.drafts_folder)
    .bind(&a.trash_folder)
    .bind(&a.junk_folder)
    .bind(&a.archive_folder)
    .bind(a.sort_order)
    .bind(&a.id)
    .execute(db)
    .await?;
    Ok(())
}

/// Fill in folder-role mapping only where the user has not set one.
pub async fn set_role_folder_if_empty(db: &Db, account_id: &str, role: &str, name: &str) -> AppResult<()> {
    let column = match role {
        "sent" => "sent_folder",
        "drafts" => "drafts_folder",
        "trash" => "trash_folder",
        "junk" => "junk_folder",
        "archive" => "archive_folder",
        _ => return Ok(()),
    };
    let sql = format!("UPDATE accounts SET {column} = ? WHERE id = ? AND ({column} IS NULL OR {column} = '')");
    sqlx::query(&sql).bind(name).bind(account_id).execute(db).await?;
    Ok(())
}

pub async fn delete(db: &Db, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM notification_log WHERE account_id = ?").bind(id).execute(db).await?;
    sqlx::query("DELETE FROM drafts WHERE account_id = ?").bind(id).execute(db).await?;
    sqlx::query("DELETE FROM accounts WHERE id = ?").bind(id).execute(db).await?;
    Ok(())
}
