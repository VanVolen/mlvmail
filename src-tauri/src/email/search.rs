//! Server-side IMAP search.
//!
//! Runs on its own short-lived connection per account, so it never waits
//! behind (or disturbs) the background sync connection. For a text query it
//! searches in two passes and reports results as they arrive:
//!   1. headers: FROM / TO / CC / SUBJECT — answered quickly from the server's index;
//!   2. message text: BODY — slower, because the server may have to read every
//!      message; it gets a longer time limit, and if a folder still takes too
//!      long the header matches are kept and the user is told.
//! Folders are opened read-only (EXAMINE), so searching never changes flags.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::Emitter;
use tokio_util::sync::CancellationToken;

use super::imap::{self, connect::quote, with_timeout, with_timeout_for, ImapSession};
use super::synchronization::{engine, SyncManager};
use crate::database::accounts::{self, Account};
use crate::database::folders::{self, Folder};
use crate::database::messages::{self, MessageSummary, SearchQuery};
use crate::error::{AppError, AppResult};

const HEADER_SEARCH_TIMEOUT: Duration = Duration::from_secs(90);
/// The message-text pass runs after results are already shown; it is capped
/// so it always finishes in reasonable time on large mailboxes.
const BODY_SEARCH_TIMEOUT: Duration = Duration::from_secs(45);
/// Newest matches per folder whose headers are downloaded and shown.
const MAX_HITS_PER_FOLDER: usize = 300;

pub struct SearchOutcome {
    pub items: Vec<MessageSummary>,
    /// Human-readable notes about incomplete parts (timeouts, failed accounts).
    pub notes: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchProgress<'a> {
    op_id: &'a str,
    items: &'a [MessageSummary],
    phase: &'a str,
}

/// A search string as an IMAP astring: quoted when ASCII; for 8-bit text a
/// non-synchronizing literal when the server allows it, otherwise quoted
/// UTF-8 (accepted by Dovecot, which cPanel uses).
fn search_string(s: &str, literal_plus: bool) -> String {
    let s = s.replace(['\r', '\n'], " ");
    if s.is_ascii() || !literal_plus {
        quote(&s)
    } else {
        format!("{{{}+}}\r\n{}", s.len(), s)
    }
}

fn non_empty(v: &Option<String>) -> Option<&str> {
    v.as_deref().map(str::trim).filter(|v| !v.is_empty())
}

/// Non-text filters shared by every pass (advanced-search fields, dates, flags).
fn filters(q: &SearchQuery, lp: bool) -> Vec<String> {
    let mut parts = Vec::new();
    if let Some(v) = non_empty(&q.from) {
        parts.push(format!("FROM {}", search_string(v, lp)));
    }
    if let Some(v) = non_empty(&q.to) {
        parts.push(format!("OR TO {s} CC {s}", s = search_string(v, lp)));
    }
    if let Some(v) = non_empty(&q.subject) {
        parts.push(format!("SUBJECT {}", search_string(v, lp)));
    }
    if let Some(d) = q.date_from.and_then(|t| chrono::DateTime::from_timestamp(t, 0)) {
        parts.push(format!("SINCE {}", d.format("%d-%b-%Y")));
    }
    if let Some(d) = q.date_to.and_then(|t| chrono::DateTime::from_timestamp(t + 86400, 0)) {
        parts.push(format!("BEFORE {}", d.format("%d-%b-%Y")));
    }
    if q.unread {
        parts.push("UNSEEN".into());
    }
    if q.flagged {
        parts.push("FLAGGED".into());
    }
    parts
}

struct Pass {
    name: &'static str,
    criteria: String,
    limit: Duration,
}

fn passes(q: &SearchQuery, lp: bool) -> Vec<Pass> {
    let base = filters(q, lp);
    let utf8 = [&q.text, &q.from, &q.to, &q.subject].iter().any(|v| non_empty(v).is_some_and(|s| !s.is_ascii()));
    let build = |extra: Option<String>| {
        let mut parts = base.clone();
        parts.extend(extra);
        if parts.is_empty() {
            parts.push("ALL".into());
        }
        let joined = parts.join(" ");
        if utf8 {
            format!("CHARSET UTF-8 {joined}")
        } else {
            joined
        }
    };
    match non_empty(&q.text) {
        Some(t) => {
            let s = search_string(t, lp);
            let mut list = vec![
                Pass {
                    name: "headers",
                    criteria: build(Some(format!("OR OR OR FROM {s} TO {s} CC {s} SUBJECT {s}"))),
                    limit: HEADER_SEARCH_TIMEOUT,
                },
                Pass { name: "body", criteria: build(Some(format!("BODY {s}"))), limit: BODY_SEARCH_TIMEOUT },
            ];
            match q.text_pass.as_deref() {
                Some("headers") => list.truncate(1),
                Some("body") => {
                    list.remove(0);
                }
                _ => {}
            }
            list
        }
        None => vec![Pass { name: "headers", criteria: build(None), limit: HEADER_SEARCH_TIMEOUT }],
    }
}

fn target_folders(all: Vec<Folder>, q: &SearchQuery) -> Vec<Folder> {
    match (q.folder_id, q.role.as_deref()) {
        (Some(fid), _) => all.into_iter().filter(|f| f.id == fid).collect(),
        (None, Some(role)) => all.into_iter().filter(|f| f.role.as_deref() == Some(role)).collect(),
        (None, None) => all
            .into_iter()
            .filter(|f| f.selectable && f.role.as_deref() != Some("junk") && f.role.as_deref() != Some("trash"))
            .collect(),
    }
}

pub async fn server_search(
    mgr: &Arc<SyncManager>,
    q: &SearchQuery,
    op_id: &str,
    cancel: &CancellationToken,
) -> AppResult<SearchOutcome> {
    let account_list: Vec<Account> = match &q.account_id {
        Some(a) => vec![accounts::get(&mgr.db, a).await?],
        None => accounts::list(&mgr.db).await?.into_iter().filter(|a| a.sync_enabled).collect(),
    };
    let mut found: HashMap<i64, MessageSummary> = HashMap::new();
    let mut notes = Vec::new();
    let mut failed_accounts = 0usize;

    for account in &account_list {
        let targets = target_folders(folders::list_for_account(&mgr.db, &account.id).await?, q);
        if targets.is_empty() {
            continue;
        }
        if let Err(e) = search_account(mgr, account, &targets, q, op_id, cancel, &mut found, &mut notes).await {
            if matches!(e, AppError::Cancelled) {
                return Err(e);
            }
            tracing::warn!(account = %account.id, error = %e, "server search failed for account");
            notes.push(format!("{}: {}", account.email, e));
            failed_accounts += 1;
        }
    }
    if failed_accounts > 0 && failed_accounts == account_list.len() && found.is_empty() {
        return Err(AppError::Imap(notes.join("; ")));
    }

    let mut items: Vec<MessageSummary> = found.into_values().collect();
    if q.has_attachment {
        items.retain(|m| m.has_attachments);
    }
    items.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(SearchOutcome { items, notes })
}

#[allow(clippy::too_many_arguments)]
async fn search_account(
    mgr: &Arc<SyncManager>,
    account: &Account,
    targets: &[Folder],
    q: &SearchQuery,
    op_id: &str,
    cancel: &CancellationToken,
    found: &mut HashMap<i64, MessageSummary>,
    notes: &mut Vec<String>,
) -> AppResult<()> {
    let params = mgr.params(account).await?;
    let (mut session, caps) = tokio::select! {
        r = imap::connect(&params) => r?,
        _ = cancel.cancelled() => return Err(AppError::Cancelled),
    };
    let plan = passes(q, caps.literal_plus);

    for pass in &plan {
        for folder in targets {
            if cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let outcome = search_folder(mgr, &mut session, account, folder, pass, cancel).await;
            match outcome {
                Ok(batch) => {
                    let fresh: Vec<MessageSummary> =
                        batch.into_iter().filter(|m| !found.contains_key(&m.id)).collect();
                    if !fresh.is_empty() {
                        let _ = mgr.app.emit("search-progress", SearchProgress { op_id, items: &fresh, phase: pass.name });
                        for m in fresh {
                            found.insert(m.id, m);
                        }
                    }
                }
                Err(AppError::Cancelled) => return Err(AppError::Cancelled),
                Err(e) => {
                    tracing::warn!(folder = %folder.name, pass = pass.name, error = %e, "folder search failed");
                    let label = if folder.role.as_deref() == Some("inbox") { "Inbox" } else { folder.display_name.as_str() };
                    notes.push(if pass.name == "body" {
                        format!("Message text in {label} could not be fully searched ({e}); sender and subject matches are shown")
                    } else {
                        format!("{label} could not be searched ({e})")
                    });
                    // A timed-out command leaves the connection unusable: start a fresh one.
                    let _ = imap::with_timeout(session.logout()).await;
                    session = imap::connect(&params).await?.0;
                }
            }
        }
    }
    let _ = with_timeout(session.logout()).await;
    Ok(())
}

async fn search_folder(
    mgr: &Arc<SyncManager>,
    session: &mut ImapSession,
    account: &Account,
    folder: &Folder,
    pass: &Pass,
    cancel: &CancellationToken,
) -> AppResult<Vec<MessageSummary>> {
    let mbox = with_timeout(session.examine(&folder.name)).await?;
    if mbox.exists == 0 {
        return Ok(vec![]);
    }
    let uidvalidity = i64::from(mbox.uid_validity.unwrap_or(0));
    let uids = tokio::select! {
        r = with_timeout_for(pass.limit, session.uid_search(&pass.criteria)) => r?,
        _ = cancel.cancelled() => return Err(AppError::Cancelled),
    };
    let mut uids: Vec<u32> = uids.into_iter().collect();
    uids.sort_unstable_by(|a, b| b.cmp(a));
    uids.truncate(MAX_HITS_PER_FOLDER);

    let mut results = Vec::with_capacity(uids.len());
    let mut missing = Vec::new();
    for uid in &uids {
        match messages::find_by_uid(&mgr.db, folder.id, uidvalidity, i64::from(*uid)).await? {
            Some(m) => results.push(m),
            None => missing.push(*uid),
        }
    }
    // Download headers for matches that are not in the local cache yet
    // (older than the cached window, or a folder not synced so far).
    let cache_consistent = folder.uidvalidity.map_or(true, |v| v == uidvalidity);
    if !missing.is_empty() && cache_consistent {
        for chunk in missing.chunks(50) {
            if cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let items = engine::fetch_headers_on(session, account, folder.id, uidvalidity, chunk).await?;
            messages::insert_many(&mgr.db, &items).await?;
        }
        for uid in missing {
            if let Some(m) = messages::find_by_uid(&mgr.db, folder.id, uidvalidity, i64::from(uid)).await? {
                results.push(m);
            }
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(text: &str) -> SearchQuery {
        SearchQuery { text: Some(text.into()), ..Default::default() }
    }

    #[test]
    fn two_passes_for_text() {
        let p = passes(&q("budva"), true);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].criteria, r#"OR OR OR FROM "budva" TO "budva" CC "budva" SUBJECT "budva""#);
        assert_eq!(p[1].criteria, r#"BODY "budva""#);
    }

    #[test]
    fn utf8_text_uses_literal_plus() {
        let p = passes(&q("Petrović"), true);
        assert!(p[0].criteria.starts_with("CHARSET UTF-8 OR OR OR FROM {9+}\r\nPetrović TO"));
        let quoted = passes(&q("Petrović"), false);
        assert!(quoted[1].criteria.ends_with("BODY \"Petrović\""));
    }

    #[test]
    fn single_pass_selection() {
        let headers = passes(&SearchQuery { text_pass: Some("headers".into()), ..q("x") }, true);
        assert_eq!(headers.len(), 1);
        assert_eq!(headers[0].name, "headers");
        let body = passes(&SearchQuery { text_pass: Some("body".into()), ..q("x") }, true);
        assert_eq!(body.len(), 1);
        assert_eq!(body[0].name, "body");
    }

    #[test]
    fn filters_without_text() {
        let query = SearchQuery { unread: true, from: Some("ana@".into()), ..Default::default() };
        let p = passes(&query, true);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].criteria, r#"FROM "ana@" UNSEEN"#);
        assert_eq!(passes(&SearchQuery::default(), true)[0].criteria, "ALL");
    }
}
