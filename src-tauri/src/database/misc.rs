//! Small tables: key/value settings, signatures, local drafts, trusted
//! senders and the notification de-duplication log.

use serde::{Deserialize, Serialize};

use super::{now, Db};
use crate::error::AppResult;

pub async fn get_setting(db: &Db, key: &str) -> AppResult<Option<String>> {
    Ok(sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(db)
        .await?)
}

pub async fn put_setting(db: &Db, key: &str, value: &str) -> AppResult<()> {
    sqlx::query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(key)
        .bind(value)
        .execute(db)
        .await?;
    Ok(())
}

// ---------- signatures ----------

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    #[serde(default)]
    pub id: String,
    pub account_id: String,
    pub name: String,
    pub html: String,
    pub is_default_new: bool,
    pub is_default_reply: bool,
    #[serde(default)]
    pub created_at: i64,
}

pub async fn list_signatures(db: &Db, account_id: Option<&str>) -> AppResult<Vec<Signature>> {
    Ok(match account_id {
        Some(a) => sqlx::query_as::<_, Signature>("SELECT * FROM signatures WHERE account_id = ? ORDER BY created_at")
            .bind(a)
            .fetch_all(db)
            .await?,
        None => sqlx::query_as::<_, Signature>("SELECT * FROM signatures ORDER BY account_id, created_at")
            .fetch_all(db)
            .await?,
    })
}

pub async fn upsert_signature(db: &Db, s: &Signature) -> AppResult<Signature> {
    let mut s = s.clone();
    if s.id.is_empty() {
        s.id = uuid::Uuid::new_v4().to_string();
        s.created_at = now();
    }
    let mut tx = db.begin().await?;
    if s.is_default_new {
        sqlx::query("UPDATE signatures SET is_default_new = 0 WHERE account_id = ?")
            .bind(&s.account_id)
            .execute(&mut *tx)
            .await?;
    }
    if s.is_default_reply {
        sqlx::query("UPDATE signatures SET is_default_reply = 0 WHERE account_id = ?")
            .bind(&s.account_id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "INSERT INTO signatures (id, account_id, name, html, is_default_new, is_default_reply, created_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, html=excluded.html,
            is_default_new=excluded.is_default_new, is_default_reply=excluded.is_default_reply",
    )
    .bind(&s.id)
    .bind(&s.account_id)
    .bind(&s.name)
    .bind(&s.html)
    .bind(s.is_default_new)
    .bind(s.is_default_reply)
    .bind(s.created_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(s)
}

/// Studio MLV's built-in signature, added once to every account.
pub const STUDIO_MLV_SIGNATURE_NAME: &str = "Studio MLV";
pub const STUDIO_MLV_SIGNATURE_HTML: &str = r#"<p><img src="https://i.imgur.com/sXTDixF.jpeg" width="331" height="161" alt="Studio MLV"></p>
<p>Studio MLV DOO</p>
<p>Bulevar Veljka Vlahovića 54a, 81 000 Podgorica, Crna Gora</p>
<p>tel: + 382 69 47 00 75</p>
<p>email: <a href="mailto:info@studiomlv.me">info@studiomlv.me</a></p>
<p><span style="background: #303030; padding: 5px 20px;"><a style="color: white; text-decoration: none; text-transform: uppercase; font-weight: 900;" title="STUDIO MLV" href="http://www.studiomlv.me">Posjetite naš sajt ↗</a></span></p>"#;

/// Adds the built-in Studio MLV signature to an account the first time the
/// account is seen, and makes it the default for new mail and replies.
/// Runs once per account: if the user later edits, un-defaults or deletes
/// it, that choice is kept.
pub async fn ensure_builtin_signature(db: &Db, account_id: &str) -> AppResult<()> {
    let key = format!("signature.builtin_seeded.{account_id}");
    if get_setting(db, &key).await?.is_some() {
        return Ok(());
    }
    upsert_signature(
        db,
        &Signature {
            id: String::new(),
            account_id: account_id.to_string(),
            name: STUDIO_MLV_SIGNATURE_NAME.into(),
            html: crate::email::mime::sanitize::sanitize_authored_html(STUDIO_MLV_SIGNATURE_HTML),
            is_default_new: true,
            is_default_reply: true,
            created_at: 0,
        },
    )
    .await?;
    put_setting(db, &key, "1").await
}

pub async fn delete_signature(db: &Db, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM signatures WHERE id = ?").bind(id).execute(db).await?;
    Ok(())
}

// ---------- local drafts (crash recovery) ----------

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct LocalDraft {
    pub id: String,
    pub account_id: Option<String>,
    pub data_json: String,
    pub server_saved_at: Option<i64>,
    pub updated_at: i64,
}

pub async fn save_local_draft(db: &Db, id: &str, account_id: Option<&str>, data_json: &str) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO drafts (id, account_id, data_json, updated_at) VALUES (?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id, data_json=excluded.data_json,
            updated_at=excluded.updated_at",
    )
    .bind(id)
    .bind(account_id)
    .bind(data_json)
    .bind(now())
    .execute(db)
    .await?;
    Ok(())
}

pub async fn mark_draft_server_saved(db: &Db, id: &str) -> AppResult<()> {
    sqlx::query("UPDATE drafts SET server_saved_at = ? WHERE id = ?")
        .bind(now())
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn list_local_drafts(db: &Db) -> AppResult<Vec<LocalDraft>> {
    Ok(sqlx::query_as::<_, LocalDraft>("SELECT * FROM drafts ORDER BY updated_at DESC")
        .fetch_all(db)
        .await?)
}

pub async fn delete_local_draft(db: &Db, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM drafts WHERE id = ?").bind(id).execute(db).await?;
    Ok(())
}

// ---------- trusted senders (remote images) ----------

pub async fn is_trusted_sender(db: &Db, email: &str) -> AppResult<bool> {
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM trusted_senders WHERE email = ?")
        .bind(email)
        .fetch_one(db)
        .await?;
    Ok(n > 0)
}

pub async fn set_trusted_sender(db: &Db, email: &str, trusted: bool) -> AppResult<()> {
    if trusted {
        sqlx::query("INSERT OR IGNORE INTO trusted_senders (email, created_at) VALUES (?, ?)")
            .bind(email)
            .bind(now())
            .execute(db)
            .await?;
    } else {
        sqlx::query("DELETE FROM trusted_senders WHERE email = ?").bind(email).execute(db).await?;
    }
    Ok(())
}

pub async fn list_trusted_senders(db: &Db) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT email FROM trusted_senders ORDER BY email")
        .fetch_all(db)
        .await?)
}

// ---------- notification log ----------

/// Records the notification; returns false if it was already recorded.
pub async fn claim_notification(db: &Db, account_id: &str, folder_name: &str, uidvalidity: i64, uid: i64) -> AppResult<bool> {
    let r = sqlx::query(
        "INSERT OR IGNORE INTO notification_log (account_id, folder_name, uidvalidity, uid, notified_at)
         VALUES (?,?,?,?,?)",
    )
    .bind(account_id)
    .bind(folder_name)
    .bind(uidvalidity)
    .bind(uid)
    .bind(now())
    .execute(db)
    .await?;
    Ok(r.rows_affected() == 1)
}

pub async fn prune_notification_log(db: &Db) -> AppResult<()> {
    sqlx::query("DELETE FROM notification_log WHERE notified_at < ?")
        .bind(now() - 180 * 86400)
        .execute(db)
        .await?;
    Ok(())
}
