use serde::Serialize;

use super::{now, Db};
use crate::error::{AppError, AppResult};

/// Outbox status values. `unknown` means the SMTP exchange was interrupted
/// after transmission may have started: it is never retried automatically.
pub mod status {
    pub const QUEUED: &str = "queued";
    pub const SENDING: &str = "sending";
    pub const ACCEPTED: &str = "accepted";
    pub const FAILED: &str = "failed";
    pub const UNKNOWN: &str = "unknown";
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub id: String,
    pub account_id: String,
    pub status: String,
    pub subject: String,
    pub recipients: String,
    pub error: Option<String>,
    pub sent_copy_status: Option<String>,
    pub attempts: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

pub struct OutboxRaw {
    pub raw: Vec<u8>,
    pub envelope_json: String,
}

pub async fn insert(
    db: &Db,
    id: &str,
    account_id: &str,
    status: &str,
    subject: &str,
    recipients: &str,
    raw: &[u8],
    envelope_json: &str,
) -> AppResult<()> {
    let ts = now();
    sqlx::query(
        "INSERT INTO outbox (id, account_id, status, subject, recipients, raw, envelope_json, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .bind(id)
    .bind(account_id)
    .bind(status)
    .bind(subject)
    .bind(recipients)
    .bind(raw)
    .bind(envelope_json)
    .bind(ts)
    .bind(ts)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn set_status(db: &Db, id: &str, status: &str, error: Option<&str>) -> AppResult<()> {
    sqlx::query("UPDATE outbox SET status = ?, error = ?, updated_at = ?, attempts = attempts + (CASE WHEN ? = 'sending' THEN 1 ELSE 0 END) WHERE id = ?")
        .bind(status)
        .bind(error)
        .bind(now())
        .bind(status)
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

/// Atomically moves a row to `sending` if it is currently in one of
/// `allowed`. Returns false when another task already took it (prevents the
/// offline queue and a manual retry from submitting the same message twice).
pub async fn claim(db: &Db, id: &str, allowed: &[&str]) -> AppResult<bool> {
    if allowed.is_empty() {
        return Ok(false);
    }
    let marks = vec!["?"; allowed.len()].join(",");
    let sql = format!(
        "UPDATE outbox SET status = 'sending', error = NULL, updated_at = ?, attempts = attempts + 1 WHERE id = ? AND status IN ({marks})"
    );
    let mut q = sqlx::query(&sql).bind(now()).bind(id);
    for a in allowed {
        q = q.bind(*a);
    }
    Ok(q.execute(db).await?.rows_affected() == 1)
}

pub async fn set_sent_copy(db: &Db, id: &str, copy_status: &str, error: Option<&str>) -> AppResult<()> {
    sqlx::query("UPDATE outbox SET sent_copy_status = ?, error = COALESCE(?, error), updated_at = ? WHERE id = ?")
        .bind(copy_status)
        .bind(error)
        .bind(now())
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn list(db: &Db) -> AppResult<Vec<OutboxItem>> {
    Ok(sqlx::query_as::<_, OutboxItem>(
        "SELECT id, account_id, status, subject, recipients, error, sent_copy_status, attempts, created_at, updated_at
         FROM outbox ORDER BY created_at DESC LIMIT 500",
    )
    .fetch_all(db)
    .await?)
}

pub async fn get(db: &Db, id: &str) -> AppResult<OutboxItem> {
    sqlx::query_as::<_, OutboxItem>(
        "SELECT id, account_id, status, subject, recipients, error, sent_copy_status, attempts, created_at, updated_at
         FROM outbox WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::NotFound("Outbox item not found".into()))
}

pub async fn get_raw(db: &Db, id: &str) -> AppResult<OutboxRaw> {
    let row: Option<(Vec<u8>, String)> = sqlx::query_as("SELECT raw, envelope_json FROM outbox WHERE id = ?")
        .bind(id)
        .fetch_optional(db)
        .await?;
    let (raw, envelope_json) = row.ok_or_else(|| AppError::NotFound("Outbox item not found".into()))?;
    Ok(OutboxRaw { raw, envelope_json })
}

pub async fn queued_ids(db: &Db) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT id FROM outbox WHERE status = 'queued' ORDER BY created_at")
        .fetch_all(db)
        .await?)
}

pub async fn delete(db: &Db, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM outbox WHERE id = ? AND status <> 'sending'").bind(id).execute(db).await?;
    Ok(())
}

/// On startup, a row still marked `sending` means the app stopped mid-send.
/// Its delivery state is genuinely unknown.
pub async fn mark_interrupted(db: &Db) -> AppResult<()> {
    sqlx::query(
        "UPDATE outbox SET status = 'unknown',
            error = 'MLV Mail stopped while this message was being sent. Check the recipient or your Sent folder before resending.'
         WHERE status = 'sending'",
    )
    .execute(db)
    .await?;
    Ok(())
}

/// Drop the stored message body for successfully submitted mail older than a week.
pub async fn prune(db: &Db) -> AppResult<()> {
    sqlx::query("DELETE FROM outbox WHERE status = 'accepted' AND updated_at < ?")
        .bind(now() - 7 * 86400)
        .execute(db)
        .await?;
    Ok(())
}
