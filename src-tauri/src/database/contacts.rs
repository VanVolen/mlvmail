use serde::{Deserialize, Serialize};

use super::{now, Db};
use crate::error::AppResult;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub emails_json: String,
    pub organization: Option<String>,
    pub phone: Option<String>,
    pub notes: Option<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

impl Contact {
    pub fn emails(&self) -> Vec<String> {
        serde_json::from_str(&self.emails_json).unwrap_or_default()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressSuggestion {
    pub name: Option<String>,
    pub email: String,
    pub source: &'static str,
}

pub async fn list(db: &Db, query: Option<&str>) -> AppResult<Vec<Contact>> {
    match query.filter(|q| !q.trim().is_empty()) {
        Some(q) => {
            let p = format!("%{}%", q.trim());
            Ok(sqlx::query_as::<_, Contact>(
                "SELECT * FROM contacts WHERE name LIKE ? OR emails_json LIKE ? OR organization LIKE ?
                 ORDER BY name COLLATE NOCASE",
            )
            .bind(&p)
            .bind(&p)
            .bind(&p)
            .fetch_all(db)
            .await?)
        }
        None => Ok(sqlx::query_as::<_, Contact>("SELECT * FROM contacts ORDER BY name COLLATE NOCASE")
            .fetch_all(db)
            .await?),
    }
}

pub async fn upsert(db: &Db, c: &Contact) -> AppResult<Contact> {
    let mut c = c.clone();
    let ts = now();
    if c.id.is_empty() {
        c.id = uuid::Uuid::new_v4().to_string();
        c.created_at = ts;
    }
    c.updated_at = ts;
    sqlx::query(
        "INSERT INTO contacts (id, name, emails_json, organization, phone, notes, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, emails_json=excluded.emails_json,
            organization=excluded.organization, phone=excluded.phone, notes=excluded.notes,
            updated_at=excluded.updated_at",
    )
    .bind(&c.id)
    .bind(&c.name)
    .bind(&c.emails_json)
    .bind(&c.organization)
    .bind(&c.phone)
    .bind(&c.notes)
    .bind(c.created_at)
    .bind(c.updated_at)
    .execute(db)
    .await?;
    Ok(c)
}

pub async fn delete(db: &Db, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM contacts WHERE id = ?").bind(id).execute(db).await?;
    Ok(())
}

pub async fn record_recipient(db: &Db, email: &str, name: Option<&str>) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO recent_addresses (email, name, last_used, use_count) VALUES (?,?,?,1)
         ON CONFLICT(email) DO UPDATE SET last_used = excluded.last_used, use_count = use_count + 1,
            name = COALESCE(excluded.name, recent_addresses.name)",
    )
    .bind(email)
    .bind(name)
    .bind(now())
    .execute(db)
    .await?;
    Ok(())
}

/// Autocomplete: contacts first, then recently used addresses, then senders seen in mail.
pub async fn suggest(db: &Db, query: &str, limit: usize) -> AppResult<Vec<AddressSuggestion>> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let p = format!("%{q}%");
    let mut out: Vec<AddressSuggestion> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for c in list(db, Some(&q)).await? {
        for e in c.emails() {
            if seen.insert(e.to_lowercase()) {
                out.push(AddressSuggestion { name: Some(c.name.clone()).filter(|n| !n.is_empty()), email: e, source: "contact" });
            }
        }
    }

    let recent: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT email, name FROM recent_addresses WHERE email LIKE ? OR name LIKE ?
         ORDER BY use_count DESC, last_used DESC LIMIT 20",
    )
    .bind(&p)
    .bind(&p)
    .fetch_all(db)
    .await?;
    for (email, name) in recent {
        if seen.insert(email.to_lowercase()) {
            out.push(AddressSuggestion { name, email, source: "recent" });
        }
    }

    let senders: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT from_email, MAX(from_name) FROM messages
         WHERE from_email IS NOT NULL AND (from_email LIKE ? OR from_name LIKE ?)
         GROUP BY from_email COLLATE NOCASE ORDER BY MAX(date) DESC LIMIT 20",
    )
    .bind(&p)
    .bind(&p)
    .fetch_all(db)
    .await?;
    for (email, name) in senders {
        if seen.insert(email.to_lowercase()) {
            out.push(AddressSuggestion { name, email, source: "history" });
        }
    }
    out.truncate(limit);
    Ok(out)
}
