use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Sqlite};

use super::Db;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct MessageSummary {
    pub id: i64,
    pub account_id: String,
    pub folder_id: i64,
    pub uidvalidity: i64,
    pub uid: i64,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references_ids: Option<String>,
    pub thread_id: Option<String>,
    pub subject: String,
    pub from_name: Option<String>,
    pub from_email: Option<String>,
    pub to_json: String,
    pub cc_json: String,
    pub date: i64,
    pub size: i64,
    pub preview: String,
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub draft: bool,
    pub has_attachments: bool,
    pub attachment_names: String,
    pub body_cached: bool,
}

pub(super) const SUMMARY_COLUMNS: &str = "id, account_id, folder_id, uidvalidity, uid, message_id, in_reply_to, references_ids,
    thread_id, subject, from_name, from_email, to_json, cc_json, date, size, preview, seen, flagged, answered,
    draft, has_attachments, attachment_names, body_cached";

#[derive(Debug, Clone)]
pub struct NewMessage {
    pub account_id: String,
    pub folder_id: i64,
    pub uidvalidity: i64,
    pub uid: i64,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub subject: String,
    pub from_name: Option<String>,
    pub from_email: Option<String>,
    pub to_json: String,
    pub cc_json: String,
    pub bcc_json: String,
    pub date: i64,
    pub size: i64,
    pub preview: String,
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub draft: bool,
    pub has_attachments: bool,
    pub attachment_names: String,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Flags {
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub draft: bool,
}

/// Inserts headers fetched during sync. Thread assignment follows
/// References/In-Reply-To only; subjects are never used for grouping.
pub async fn insert_many(db: &Db, items: &[NewMessage]) -> AppResult<()> {
    let mut tx = db.begin().await?;
    for m in items {
        let mut related: Vec<&str> = m.references.iter().map(String::as_str).collect();
        if let Some(irt) = m.in_reply_to.as_deref() {
            related.push(irt);
        }
        let mut thread_id: Option<String> = None;
        if !related.is_empty() {
            let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
                "SELECT thread_id FROM messages WHERE thread_id IS NOT NULL AND account_id = ",
            );
            qb.push_bind(&m.account_id);
            qb.push(" AND message_id IN (");
            let mut sep = qb.separated(", ");
            for r in &related {
                sep.push_bind(*r);
            }
            qb.push(") LIMIT 1");
            thread_id = qb.build_query_scalar::<String>().fetch_optional(&mut *tx).await?;
        }
        let thread_id = thread_id
            .or_else(|| m.references.first().cloned())
            .or_else(|| m.in_reply_to.clone())
            .or_else(|| m.message_id.clone())
            .unwrap_or_else(|| format!("local-{}-{}-{}", m.folder_id, m.uidvalidity, m.uid));

        sqlx::query(
            "INSERT INTO messages (account_id, folder_id, uidvalidity, uid, message_id, in_reply_to, references_ids,
                thread_id, subject, from_name, from_email, to_json, cc_json, bcc_json, date, size, preview, seen, flagged,
                answered, draft, has_attachments, attachment_names)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(folder_id, uidvalidity, uid) DO UPDATE SET
                seen = excluded.seen, flagged = excluded.flagged, answered = excluded.answered, draft = excluded.draft",
        )
        .bind(&m.account_id)
        .bind(m.folder_id)
        .bind(m.uidvalidity)
        .bind(m.uid)
        .bind(&m.message_id)
        .bind(&m.in_reply_to)
        .bind(if m.references.is_empty() { None } else { Some(m.references.join(" ")) })
        .bind(&thread_id)
        .bind(&m.subject)
        .bind(&m.from_name)
        .bind(&m.from_email)
        .bind(&m.to_json)
        .bind(&m.cc_json)
        .bind(&m.bcc_json)
        .bind(m.date)
        .bind(m.size)
        .bind(&m.preview)
        .bind(m.seen)
        .bind(m.flagged)
        .bind(m.answered)
        .bind(m.draft)
        .bind(m.has_attachments)
        .bind(&m.attachment_names)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn local_uids(db: &Db, folder_id: i64, uidvalidity: i64) -> AppResult<Vec<i64>> {
    Ok(sqlx::query_scalar("SELECT uid FROM messages WHERE folder_id = ? AND uidvalidity = ?")
        .bind(folder_id)
        .bind(uidvalidity)
        .fetch_all(db)
        .await?)
}

/// Messages cached before Bcc was recorded (newest first).
pub async fn uids_without_bcc(db: &Db, folder_id: i64, uidvalidity: i64, limit: i64) -> AppResult<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT uid FROM messages WHERE folder_id = ? AND uidvalidity = ? AND bcc_json IS NULL ORDER BY uid DESC LIMIT ?",
    )
    .bind(folder_id)
    .bind(uidvalidity)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

pub async fn set_bcc(db: &Db, folder_id: i64, uidvalidity: i64, items: &[(i64, String)]) -> AppResult<()> {
    let mut tx = db.begin().await?;
    for (uid, json) in items {
        sqlx::query("UPDATE messages SET bcc_json = ? WHERE folder_id = ? AND uidvalidity = ? AND uid = ?")
            .bind(json)
            .bind(folder_id)
            .bind(uidvalidity)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn delete_uids(db: &Db, folder_id: i64, uids: &[i64]) -> AppResult<()> {
    let mut tx = db.begin().await?;
    for chunk in uids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> =
            QueryBuilder::new("DELETE FROM messages WHERE folder_id = ");
        qb.push_bind(folder_id);
        qb.push(" AND uid IN (");
        let mut sep = qb.separated(", ");
        for u in chunk {
            sep.push_bind(*u);
        }
        qb.push(")");
        qb.build().execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn delete_folder_messages(db: &Db, folder_id: i64) -> AppResult<()> {
    sqlx::query("DELETE FROM messages WHERE folder_id = ?").bind(folder_id).execute(db).await?;
    Ok(())
}

pub async fn update_flags_many(db: &Db, folder_id: i64, uidvalidity: i64, items: &[(i64, Flags)]) -> AppResult<u64> {
    let mut tx = db.begin().await?;
    let mut changed = 0;
    for (uid, f) in items {
        let r = sqlx::query(
            "UPDATE messages SET seen=?, flagged=?, answered=?, draft=?
             WHERE folder_id=? AND uidvalidity=? AND uid=?
               AND (seen<>? OR flagged<>? OR answered<>? OR draft<>?)",
        )
        .bind(f.seen)
        .bind(f.flagged)
        .bind(f.answered)
        .bind(f.draft)
        .bind(folder_id)
        .bind(uidvalidity)
        .bind(uid)
        .bind(f.seen)
        .bind(f.flagged)
        .bind(f.answered)
        .bind(f.draft)
        .execute(&mut *tx)
        .await?;
        changed += r.rows_affected();
    }
    tx.commit().await?;
    Ok(changed)
}

pub async fn get(db: &Db, id: i64) -> AppResult<MessageSummary> {
    let sql = format!("SELECT {SUMMARY_COLUMNS} FROM messages WHERE id = ?");
    sqlx::query_as::<_, MessageSummary>(&sql)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| AppError::NotFound("Message not found in local cache".into()))
}

pub async fn get_many(db: &Db, ids: &[i64]) -> AppResult<Vec<MessageSummary>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(format!("SELECT {SUMMARY_COLUMNS} FROM messages WHERE id IN ("));
    let mut sep = qb.separated(", ");
    for id in ids {
        sep.push_bind(*id);
    }
    qb.push(")");
    Ok(qb.build_query_as::<MessageSummary>().fetch_all(db).await?)
}

pub async fn set_flag(db: &Db, id: i64, column: &str, value: bool) -> AppResult<()> {
    let column = match column {
        "seen" | "flagged" | "answered" => column,
        _ => return Err(AppError::InvalidInput("Unknown flag".into())),
    };
    sqlx::query(&format!("UPDATE messages SET {column} = ? WHERE id = ?"))
        .bind(value)
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn delete_ids(db: &Db, ids: &[i64]) -> AppResult<()> {
    for id in ids {
        sqlx::query("DELETE FROM messages WHERE id = ?").bind(id).execute(db).await?;
    }
    Ok(())
}

pub async fn set_body_cached(db: &Db, id: i64, body_text: &str) -> AppResult<()> {
    sqlx::query("UPDATE messages SET body_cached = 1, body_text = ? WHERE id = ?")
        .bind(body_text)
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn clear_body_cache(db: &Db, account_id: Option<&str>) -> AppResult<()> {
    match account_id {
        Some(a) => sqlx::query("UPDATE messages SET body_cached = 0, body_text = NULL WHERE account_id = ?")
            .bind(a)
            .execute(db)
            .await?,
        None => sqlx::query("UPDATE messages SET body_cached = 0, body_text = NULL").execute(db).await?,
    };
    Ok(())
}

pub async fn thread(db: &Db, account_id: &str, thread_id: &str) -> AppResult<Vec<MessageSummary>> {
    let sql = format!(
        "SELECT {SUMMARY_COLUMNS} FROM messages WHERE account_id = ? AND thread_id = ? ORDER BY date ASC LIMIT 200"
    );
    Ok(sqlx::query_as::<_, MessageSummary>(&sql)
        .bind(account_id)
        .bind(thread_id)
        .fetch_all(db)
        .await?)
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ListQuery {
    pub account_id: Option<String>,
    pub folder_id: Option<i64>,
    /// When no folder is given, list all folders with this role (unified inbox).
    pub role: Option<String>,
    pub filter: Option<String>,
    pub sort: Option<String>,
    pub offset: i64,
    pub limit: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagePage {
    pub items: Vec<MessageSummary>,
    pub total: i64,
}

fn push_filters(qb: &mut QueryBuilder<Sqlite>, q: &ListQuery) {
    qb.push(" WHERE 1=1");
    if let Some(fid) = q.folder_id {
        qb.push(" AND folder_id = ").push_bind(fid);
    } else if let Some(role) = &q.role {
        qb.push(" AND folder_id IN (SELECT id FROM folders WHERE role = ").push_bind(role.clone());
        if let Some(acc) = &q.account_id {
            qb.push(" AND account_id = ").push_bind(acc.clone());
        }
        qb.push(")");
    }
    if let Some(acc) = &q.account_id {
        qb.push(" AND account_id = ").push_bind(acc.clone());
    }
    match q.filter.as_deref() {
        Some("unread") => {
            qb.push(" AND seen = 0");
        }
        Some("flagged") => {
            qb.push(" AND flagged = 1");
        }
        Some("attachments") => {
            qb.push(" AND has_attachments = 1");
        }
        _ => {}
    }
}

pub async fn list(db: &Db, q: &ListQuery) -> AppResult<MessagePage> {
    let mut count: QueryBuilder<Sqlite> = QueryBuilder::new("SELECT COUNT(*) FROM messages");
    push_filters(&mut count, q);
    let total: i64 = count.build_query_scalar().fetch_one(db).await?;

    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(format!("SELECT {SUMMARY_COLUMNS} FROM messages"));
    push_filters(&mut qb, q);
    qb.push(match q.sort.as_deref() {
        Some("date_asc") => " ORDER BY date ASC",
        Some("from") => " ORDER BY COALESCE(from_name, from_email) COLLATE NOCASE ASC, date DESC",
        Some("subject") => " ORDER BY subject COLLATE NOCASE ASC, date DESC",
        _ => " ORDER BY date DESC",
    });
    let limit = if q.limit <= 0 { 200 } else { q.limit.min(1000) };
    qb.push(" LIMIT ").push_bind(limit).push(" OFFSET ").push_bind(q.offset.max(0));
    let items = qb.build_query_as::<MessageSummary>().fetch_all(db).await?;
    Ok(MessagePage { items, total })
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchQuery {
    pub text: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub subject: Option<String>,
    pub account_id: Option<String>,
    pub folder_id: Option<i64>,
    /// Restrict to folders with this role (e.g. "inbox" for All inboxes).
    pub role: Option<String>,
    pub date_from: Option<i64>,
    pub date_to: Option<i64>,
    pub has_attachment: bool,
    pub unread: bool,
    pub flagged: bool,
    pub server: bool,
    /// Server text search pass: "headers" (sender/recipient/subject, fast),
    /// "body" (message text, slow) or empty for both.
    pub text_pass: Option<String>,
}

pub(super) fn like(s: &str) -> String {
    let escaped = s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    format!("%{escaped}%")
}

pub async fn search_local(db: &Db, q: &SearchQuery, limit: i64) -> AppResult<Vec<MessageSummary>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(format!("SELECT {SUMMARY_COLUMNS} FROM messages WHERE 1=1"));
    if let Some(t) = q.text.as_deref().filter(|t| !t.trim().is_empty()) {
        let p = like(t.trim());
        qb.push(" AND (subject LIKE ").push_bind(p.clone()).push(" ESCAPE '\\'");
        qb.push(" OR from_name LIKE ").push_bind(p.clone()).push(" ESCAPE '\\'");
        qb.push(" OR from_email LIKE ").push_bind(p.clone()).push(" ESCAPE '\\'");
        qb.push(" OR to_json LIKE ").push_bind(p.clone()).push(" ESCAPE '\\'");
        qb.push(" OR preview LIKE ").push_bind(p.clone()).push(" ESCAPE '\\'");
        qb.push(" OR attachment_names LIKE ").push_bind(p.clone()).push(" ESCAPE '\\'");
        qb.push(" OR body_text LIKE ").push_bind(p).push(" ESCAPE '\\')");
    }
    if let Some(f) = q.from.as_deref().filter(|t| !t.trim().is_empty()) {
        let p = like(f.trim());
        qb.push(" AND (from_name LIKE ").push_bind(p.clone()).push(" ESCAPE '\\' OR from_email LIKE ");
        qb.push_bind(p).push(" ESCAPE '\\')");
    }
    if let Some(t) = q.to.as_deref().filter(|t| !t.trim().is_empty()) {
        let p = like(t.trim());
        qb.push(" AND (to_json LIKE ").push_bind(p.clone()).push(" ESCAPE '\\' OR cc_json LIKE ");
        qb.push_bind(p).push(" ESCAPE '\\')");
    }
    if let Some(s) = q.subject.as_deref().filter(|t| !t.trim().is_empty()) {
        qb.push(" AND subject LIKE ").push_bind(like(s.trim())).push(" ESCAPE '\\'");
    }
    if let Some(a) = &q.account_id {
        qb.push(" AND account_id = ").push_bind(a.clone());
    }
    if let Some(f) = q.folder_id {
        qb.push(" AND folder_id = ").push_bind(f);
    } else if let Some(role) = &q.role {
        qb.push(" AND folder_id IN (SELECT id FROM folders WHERE role = ").push_bind(role.clone()).push(")");
    }
    if let Some(d) = q.date_from {
        qb.push(" AND date >= ").push_bind(d);
    }
    if let Some(d) = q.date_to {
        qb.push(" AND date <= ").push_bind(d);
    }
    if q.has_attachment {
        qb.push(" AND has_attachments = 1");
    }
    if q.unread {
        qb.push(" AND seen = 0");
    }
    if q.flagged {
        qb.push(" AND flagged = 1");
    }
    qb.push(" ORDER BY date DESC LIMIT ").push_bind(limit);
    Ok(qb.build_query_as::<MessageSummary>().fetch_all(db).await?)
}

pub async fn find_by_uid(db: &Db, folder_id: i64, uidvalidity: i64, uid: i64) -> AppResult<Option<MessageSummary>> {
    let sql = format!("SELECT {SUMMARY_COLUMNS} FROM messages WHERE folder_id = ? AND uidvalidity = ? AND uid = ?");
    Ok(sqlx::query_as::<_, MessageSummary>(&sql)
        .bind(folder_id)
        .bind(uidvalidity)
        .bind(uid)
        .fetch_optional(db)
        .await?)
}
