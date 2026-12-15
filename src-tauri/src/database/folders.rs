use serde::Serialize;

use super::{now, Db};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub account_id: String,
    pub name: String,
    pub display_name: String,
    pub path_display: String,
    pub delimiter: Option<String>,
    pub role: Option<String>,
    pub selectable: bool,
    pub subscribed: bool,
    pub uidvalidity: Option<i64>,
    pub uidnext: Option<i64>,
    pub highest_modseq: Option<i64>,
    pub notify_watermark: Option<i64>,
    pub unread_count: i64,
    pub total_count: i64,
    pub last_sync_at: Option<i64>,
}

/// Folder description discovered from the server via LIST.
pub struct DiscoveredFolder {
    pub name: String,
    pub display_name: String,
    pub path_display: String,
    pub delimiter: Option<String>,
    pub role: Option<String>,
    pub selectable: bool,
    pub subscribed: bool,
}

pub async fn list_for_account(db: &Db, account_id: &str) -> AppResult<Vec<Folder>> {
    Ok(sqlx::query_as::<_, Folder>("SELECT * FROM folders WHERE account_id = ? ORDER BY path_display COLLATE NOCASE")
        .bind(account_id)
        .fetch_all(db)
        .await?)
}

pub async fn list_all(db: &Db) -> AppResult<Vec<Folder>> {
    Ok(sqlx::query_as::<_, Folder>("SELECT * FROM folders ORDER BY account_id, path_display COLLATE NOCASE")
        .fetch_all(db)
        .await?)
}

pub async fn get(db: &Db, id: i64) -> AppResult<Folder> {
    sqlx::query_as::<_, Folder>("SELECT * FROM folders WHERE id = ?")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder not found".into()))
}

pub async fn get_by_name(db: &Db, account_id: &str, name: &str) -> AppResult<Option<Folder>> {
    Ok(sqlx::query_as::<_, Folder>("SELECT * FROM folders WHERE account_id = ? AND name = ?")
        .bind(account_id)
        .bind(name)
        .fetch_optional(db)
        .await?)
}

pub async fn get_by_role(db: &Db, account_id: &str, role: &str) -> AppResult<Option<Folder>> {
    Ok(sqlx::query_as::<_, Folder>("SELECT * FROM folders WHERE account_id = ? AND role = ? LIMIT 1")
        .bind(account_id)
        .bind(role)
        .fetch_optional(db)
        .await?)
}

/// Replace the account's folder list with what the server reports, keeping
/// sync state for folders that still exist (matched by raw name).
pub async fn reconcile(db: &Db, account_id: &str, discovered: &[DiscoveredFolder]) -> AppResult<()> {
    let mut tx = db.begin().await?;
    let existing: Vec<(i64, String)> = sqlx::query_as("SELECT id, name FROM folders WHERE account_id = ?")
        .bind(account_id)
        .fetch_all(&mut *tx)
        .await?;

    for (id, name) in &existing {
        if !discovered.iter().any(|d| &d.name == name) {
            sqlx::query("DELETE FROM folders WHERE id = ?").bind(id).execute(&mut *tx).await?;
        }
    }

    for d in discovered {
        sqlx::query(
            "INSERT INTO folders (account_id, name, display_name, path_display, delimiter, role, selectable, subscribed)
             VALUES (?,?,?,?,?,?,?,?)
             ON CONFLICT(account_id, name) DO UPDATE SET
               display_name = excluded.display_name, path_display = excluded.path_display,
               delimiter = excluded.delimiter, role = excluded.role,
               selectable = excluded.selectable, subscribed = excluded.subscribed",
        )
        .bind(account_id)
        .bind(&d.name)
        .bind(&d.display_name)
        .bind(&d.path_display)
        .bind(&d.delimiter)
        .bind(&d.role)
        .bind(d.selectable)
        .bind(d.subscribed)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub struct FolderSyncState {
    pub uidvalidity: i64,
    pub uidnext: Option<i64>,
    pub highest_modseq: Option<i64>,
    pub notify_watermark: Option<i64>,
    pub unread_count: i64,
    pub total_count: i64,
}

pub async fn save_sync_state(db: &Db, folder_id: i64, s: &FolderSyncState) -> AppResult<()> {
    sqlx::query(
        "UPDATE folders SET uidvalidity=?, uidnext=?, highest_modseq=?, notify_watermark=?,
            unread_count=?, total_count=?, last_sync_at=? WHERE id=?",
    )
    .bind(s.uidvalidity)
    .bind(s.uidnext)
    .bind(s.highest_modseq)
    .bind(s.notify_watermark)
    .bind(s.unread_count)
    .bind(s.total_count)
    .bind(now())
    .bind(folder_id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn adjust_unread(db: &Db, folder_id: i64, delta: i64) -> AppResult<()> {
    sqlx::query("UPDATE folders SET unread_count = MAX(0, unread_count + ?) WHERE id = ?")
        .bind(delta)
        .bind(folder_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn set_role(db: &Db, account_id: &str, name: &str, role: Option<&str>) -> AppResult<()> {
    if let Some(r) = role {
        sqlx::query("UPDATE folders SET role = NULL WHERE account_id = ? AND role = ?")
            .bind(account_id)
            .bind(r)
            .execute(db)
            .await?;
    }
    sqlx::query("UPDATE folders SET role = ? WHERE account_id = ? AND name = ?")
        .bind(role)
        .bind(account_id)
        .bind(name)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn total_inbox_unread(db: &Db) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT COALESCE(SUM(unread_count), 0) FROM folders WHERE role = 'inbox'")
        .fetch_one(db)
        .await?)
}
