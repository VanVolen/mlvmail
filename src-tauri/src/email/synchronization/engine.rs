//! UID-based incremental folder synchronization.
//!
//! Per folder: SELECT → compare UIDVALIDITY (reset cache if changed) →
//! UID SEARCH ALL to reconcile expunges → fetch headers of new UIDs in
//! batches → refresh flags (CONDSTORE CHANGEDSINCE when available, else
//! a FLAGS fetch over cached UIDs) → update counters. Every pass is a full
//! UID reconciliation, so the cache cannot permanently diverge.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::TryStreamExt;
use serde::Serialize;
use tauri::Emitter;

use super::{AccountRuntime, Backoff, ConnState, OpsGuard, SyncManager};
use crate::database::accounts::{self, Account};
use crate::database::folders::{self, Folder, FolderSyncState};
use crate::database::messages::{self, Flags, NewMessage};
use crate::email::imap::{self, with_timeout, ImapSession};
use crate::email::mime;
use crate::error::{AppError, AppResult};
use crate::notifications;

const FETCH_BATCH: usize = 50;
const HEADER_QUERY: &str = "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.3072>)";
const HEADER_QUERY_MIN: &str = "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER])";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MailboxChanged {
    account_id: String,
    folder_ids: Vec<i64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncProgress {
    account_id: String,
    folder_id: i64,
    fetched: usize,
    total: usize,
}

pub async fn run_worker(mgr: Arc<SyncManager>, rt: Arc<AccountRuntime>) {
    let mut backoff = Backoff::new();
    let mut force_full = true;
    let mut last_full: Option<Instant> = None;

    loop {
        if rt.cancel.is_cancelled() {
            break;
        }
        let settings = mgr.settings();
        let folder_interval = Duration::from_secs(settings.sync.folder_sync_interval_secs.max(60));
        let full = force_full || last_full.map_or(true, |t| t.elapsed() >= folder_interval);

        mgr.set_status(&rt, ConnState::Syncing, None);
        match sync_account(&mgr, &rt, full).await {
            Ok(()) => {
                backoff.reset();
                if full {
                    last_full = Some(Instant::now());
                    force_full = false;
                }
                mgr.set_status(&rt, ConnState::Connected, None);
                notifications::update_tray_unread(&mgr.app, &mgr.db).await;
            }
            Err(AppError::Auth(msg)) | Err(AppError::Credentials(msg)) => {
                tracing::warn!(account = %rt.account_id, "authentication required");
                mgr.set_status(&rt, ConnState::AuthRequired, Some(msg));
                // Wait for the user to fix credentials (restart) or ask to retry.
                tokio::select! {
                    _ = rt.cancel.cancelled() => break,
                    _ = rt.full_trigger.notified() => { force_full = true; continue; }
                    _ = tokio::time::sleep(Duration::from_secs(1800)) => continue,
                }
            }
            Err(e) => {
                let delay = backoff.next_delay();
                tracing::info!(account = %rt.account_id, error = %e, retry_in = ?delay, "sync failed");
                let state = if e.is_connection_error() { ConnState::Offline } else { ConnState::Error };
                mgr.set_status(&rt, state, Some(e.to_string()));
                tokio::select! {
                    _ = rt.cancel.cancelled() => break,
                    _ = tokio::time::sleep(delay) => {}
                    _ = rt.full_trigger.notified() => { force_full = true; }
                }
                mgr.set_status(&rt, ConnState::Reconnecting, None);
                continue;
            }
        }

        let until_full = last_full
            .map(|t| folder_interval.saturating_sub(t.elapsed()))
            .unwrap_or(Duration::ZERO)
            .max(Duration::from_secs(5));
        tokio::select! {
            _ = rt.cancel.cancelled() => break,
            _ = rt.trigger.notified() => {
                // Coalesce bursts of IDLE events.
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
            _ = rt.full_trigger.notified() => { force_full = true; }
            _ = tokio::time::sleep(until_full) => {}
        }
    }
    tracing::debug!(account = %rt.account_id, "sync worker stopped");
}

pub async fn sync_account(mgr: &Arc<SyncManager>, rt: &Arc<AccountRuntime>, full: bool) -> AppResult<()> {
    let account = accounts::get(&mgr.db, &rt.account_id).await?;
    let mut ops = mgr.ops(&rt.account_id).await?;

    if full {
        let discovered = {
            let r = imap::discover_folders(ops.session()).await;
            ops.check(r)?
        };
        folders::reconcile(&mgr.db, &account.id, &discovered).await?;
        for d in &discovered {
            if let Some(role) = &d.role {
                accounts::set_role_folder_if_empty(&mgr.db, &account.id, role, &d.name).await?;
            }
        }
        let _ = mgr.app.emit("folders-changed", &account.id);
    }

    let account = accounts::get(&mgr.db, &account.id).await?;
    let all = folders::list_for_account(&mgr.db, &account.id).await?;
    let settings = mgr.settings();

    let mut order: Vec<&Folder> = all.iter().filter(|f| f.selectable).collect();
    order.sort_by_key(|f| if f.role.as_deref() == Some("inbox") { 0 } else { 1 });

    let mut changed_ids = Vec::new();
    for folder in order {
        let is_inbox = folder.role.as_deref() == Some("inbox");
        if !is_inbox && !full {
            continue;
        }
        if !is_inbox && !folder.subscribed && folder.role.is_none() {
            continue;
        }
        let res = sync_folder(mgr, &mut ops, &account, folder, settings.sync.max_headers_per_folder as usize).await;
        match res {
            Ok(outcome) => {
                if outcome.changed {
                    changed_ids.push(folder.id);
                    let _ = mgr.app.emit(
                        "mailbox-changed",
                        MailboxChanged { account_id: account.id.clone(), folder_ids: vec![folder.id] },
                    );
                }
                if !outcome.new_for_notification.is_empty() {
                    let fresh = folders::get(&mgr.db, folder.id).await?;
                    notifications::notify_new_mail(&mgr.app, &mgr.db, &settings, &account, &fresh, &outcome.new_for_notification)
                        .await;
                }
            }
            Err(e) if e.is_connection_error() => return Err(e),
            Err(e) => {
                // A single broken folder must not stop the others.
                tracing::warn!(folder = %folder.name, error = %e, "folder sync failed");
            }
        }
    }
    Ok(())
}

pub struct FolderOutcome {
    pub changed: bool,
    pub new_for_notification: Vec<NewMessage>,
}

pub async fn sync_folder(
    mgr: &Arc<SyncManager>,
    ops: &mut OpsGuard,
    account: &Account,
    folder: &Folder,
    max_headers: usize,
) -> AppResult<FolderOutcome> {
    let db = &mgr.db;
    let info = ops.select(&folder.name).await?;
    let caps = ops.caps();
    let uidvalidity = info.uidvalidity;
    let mut changed = false;
    let mut watermark = folder.notify_watermark;
    let same_validity = folder.uidvalidity == Some(uidvalidity);

    if !same_validity {
        if folder.uidvalidity.is_some() {
            tracing::info!(folder = %folder.name, "UIDVALIDITY changed; rebuilding folder cache");
            messages::delete_folder_messages(db, folder.id).await?;
            let dir = mgr.cache_dir.join(crate::email::attachments::sanitize_filename(&account.id)).join(folder.id.to_string());
            let _ = tokio::fs::remove_dir_all(dir).await;
            changed = true;
        }
        // Everything already on the server is historical: no notifications.
        watermark = Some(info.uidnext.unwrap_or(0));
    }

    // Sent mail cached by a version that did not record Bcc yet.
    if same_validity && folder.role.as_deref() == Some("sent") {
        match backfill_bcc(db, ops, folder.id, uidvalidity).await {
            Ok(done) => changed |= done,
            Err(e) if e.is_connection_error() => return Err(e),
            Err(e) => tracing::warn!(folder = %folder.name, error = %e, "could not read Bcc of older sent mail"),
        }
    }

    // Fast path: nothing changed according to CONDSTORE.
    if same_validity
        && caps.condstore
        && info.highest_modseq.is_some()
        && info.highest_modseq == folder.highest_modseq
        && info.uidnext == folder.uidnext
        && i64::from(info.exists) == folder.total_count
    {
        folders::save_sync_state(
            db,
            folder.id,
            &FolderSyncState {
                uidvalidity,
                uidnext: info.uidnext,
                highest_modseq: info.highest_modseq,
                notify_watermark: watermark,
                unread_count: folder.unread_count,
                total_count: folder.total_count,
            },
        )
        .await?;
        return Ok(FolderOutcome { changed, new_for_notification: vec![] });
    }

    let mut server_uids: Vec<u32> = if info.exists == 0 {
        vec![]
    } else {
        let r = with_timeout(ops.session().uid_search("ALL")).await;
        ops.check(r)?.into_iter().collect()
    };
    server_uids.sort_unstable();
    let server_set: HashSet<i64> = server_uids.iter().map(|u| i64::from(*u)).collect();

    let local: HashSet<i64> = messages::local_uids(db, folder.id, uidvalidity).await?.into_iter().collect();

    // Bound the cache to the newest N messages.
    let window_start = server_uids.len().saturating_sub(max_headers.max(100));
    let min_kept = server_uids.get(window_start).copied().map(i64::from).unwrap_or(0);

    let removed: Vec<i64> = local.iter().filter(|u| !server_set.contains(u) || **u < min_kept).copied().collect();
    if !removed.is_empty() {
        messages::delete_uids(db, folder.id, &removed).await?;
        for uid in &removed {
            let p = crate::email::attachments::raw_cache_path(&mgr.cache_dir, &account.id, folder.id, uidvalidity, *uid);
            let _ = tokio::fs::remove_file(p).await;
        }
        changed = true;
    }

    let wanted: Vec<u32> = server_uids[window_start..]
        .iter()
        .rev()
        .filter(|u| !local.contains(&i64::from(**u)))
        .copied()
        .collect();

    let mut new_for_notification = Vec::new();
    let total_wanted = wanted.len();
    let mut fetched = 0usize;
    for chunk in wanted.chunks(FETCH_BATCH) {
        let items = fetch_headers(ops, account, folder.id, uidvalidity, chunk).await?;
        fetched += chunk.len();
        if !items.is_empty() {
            messages::insert_many(db, &items).await?;
            changed = true;
            for m in items {
                if !m.seen && watermark.map_or(false, |w| m.uid >= w) {
                    new_for_notification.push(m);
                }
            }
        }
        if total_wanted > FETCH_BATCH {
            let _ = mgr.app.emit(
                "sync-progress",
                SyncProgress { account_id: account.id.clone(), folder_id: folder.id, fetched, total: total_wanted },
            );
            let _ = mgr.app.emit(
                "mailbox-changed",
                MailboxChanged { account_id: account.id.clone(), folder_ids: vec![folder.id] },
            );
        }
    }

    // Flag changes for messages we already had.
    let existing: Vec<i64> = local.iter().filter(|u| server_set.contains(u) && **u >= min_kept).copied().collect();
    if !existing.is_empty() {
        let use_changedsince = caps.condstore && same_validity && folder.highest_modseq.is_some();
        let (set, query) = if use_changedsince {
            ("1:*".to_string(), format!("(UID FLAGS) (CHANGEDSINCE {})", folder.highest_modseq.unwrap_or(0)))
        } else {
            let min = existing.iter().min().copied().unwrap_or(1);
            let max = existing.iter().max().copied().unwrap_or(1);
            (format!("{min}:{max}"), "(UID FLAGS)".to_string())
        };
        let r = with_timeout(async { ops.session().uid_fetch(&set, &query).await?.try_collect::<Vec<_>>().await }).await;
        let fetches = ops.check(r)?;
        let updates: Vec<(i64, Flags)> = fetches
            .iter()
            .filter_map(|f| f.uid.map(|uid| (i64::from(uid), flags_of(f))))
            .filter(|(uid, _)| local.contains(uid))
            .collect();
        if messages::update_flags_many(db, folder.id, uidvalidity, &updates).await? > 0 {
            changed = true;
        }
    }

    let unread = if info.exists == 0 {
        0
    } else {
        let r = with_timeout(ops.session().uid_search("UNSEEN")).await;
        ops.check(r)?.len() as i64
    };
    if unread != folder.unread_count || i64::from(info.exists) != folder.total_count {
        changed = true;
    }

    let next_watermark = info
        .uidnext
        .or_else(|| server_uids.last().map(|u| i64::from(*u) + 1))
        .or(watermark);
    folders::save_sync_state(
        db,
        folder.id,
        &FolderSyncState {
            uidvalidity,
            uidnext: info.uidnext,
            highest_modseq: info.highest_modseq,
            notify_watermark: next_watermark.max(watermark),
            unread_count: unread,
            total_count: i64::from(info.exists),
        },
    )
    .await?;
    ops.touch();

    Ok(FolderOutcome { changed, new_for_notification })
}

/// Reads Bcc for already cached sent messages, a bounded number per pass.
/// The folder must be selected. Returns whether anything was updated.
async fn backfill_bcc(db: &crate::database::Db, ops: &mut OpsGuard, folder_id: i64, uidvalidity: i64) -> AppResult<bool> {
    const PER_PASS: i64 = 1000;
    let uids = messages::uids_without_bcc(db, folder_id, uidvalidity, PER_PASS).await?;
    for chunk in uids.chunks(200) {
        let set = chunk.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
        let r = with_timeout(async {
            ops.session().uid_fetch(&set, "(UID BODY.PEEK[HEADER.FIELDS (BCC)])").await?.try_collect::<Vec<_>>().await
        })
        .await;
        let fetches = ops.check(r)?;
        // Messages the server did not return count as "no Bcc" so they are not asked for again.
        let mut found: std::collections::HashMap<i64, String> = chunk.iter().map(|u| (*u, "[]".to_string())).collect();
        for f in &fetches {
            let (Some(uid), Some(header)) = (f.uid, f.header()) else { continue };
            let bcc = mime::parse_summary(header, None).bcc;
            if !bcc.is_empty() {
                found.insert(i64::from(uid), serde_json::to_string(&bcc)?);
            }
        }
        messages::set_bcc(db, folder_id, uidvalidity, &found.into_iter().collect::<Vec<_>>()).await?;
    }
    Ok(!uids.is_empty())
}

fn flags_of(f: &async_imap::types::Fetch) -> Flags {
    use async_imap::types::Flag;
    let mut out = Flags::default();
    for flag in f.flags() {
        match flag {
            Flag::Seen => out.seen = true,
            Flag::Flagged => out.flagged = true,
            Flag::Answered => out.answered = true,
            Flag::Draft => out.draft = true,
            _ => {}
        }
    }
    out
}

fn uid_set(uids: &[u32]) -> String {
    uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

pub async fn fetch_headers(
    ops: &mut OpsGuard,
    account: &Account,
    folder_id: i64,
    uidvalidity: i64,
    uids: &[u32],
) -> AppResult<Vec<NewMessage>> {
    let r = fetch_headers_on(ops.session(), account, folder_id, uidvalidity, uids).await;
    ops.check(r)
}

/// Header fetch on any session (the sync connection or a dedicated one).
pub async fn fetch_headers_on(
    session: &mut ImapSession,
    account: &Account,
    folder_id: i64,
    uidvalidity: i64,
    uids: &[u32],
) -> AppResult<Vec<NewMessage>> {
    let set = uid_set(uids);
    let r = with_timeout(async { session.uid_fetch(&set, HEADER_QUERY).await?.try_collect::<Vec<_>>().await }).await;
    let fetches = match r {
        Ok(f) => f,
        Err(e) if e.is_connection_error() => return Err(e),
        Err(e) => {
            // Some servers/messages produce responses the parser rejects; fall
            // back to fetching one at a time with fewer items, skipping failures.
            tracing::warn!(error = %e, "batch header fetch failed; retrying individually");
            let mut out = Vec::new();
            for uid in uids {
                let r = with_timeout(async {
                    session.uid_fetch(uid.to_string(), HEADER_QUERY_MIN).await?.try_collect::<Vec<_>>().await
                })
                .await;
                match r {
                    Ok(mut f) => out.append(&mut f),
                    Err(e) if e.is_connection_error() => return Err(e),
                    Err(e) => tracing::warn!(uid, error = %e, "skipping unreadable message"),
                }
            }
            out
        }
    };

    let mut items = Vec::with_capacity(fetches.len());
    for f in &fetches {
        let Some(uid) = f.uid else { continue };
        let header = f.header().unwrap_or(b"");
        let text = f.text();
        let info = mime::parse_summary(header, text);
        let flags = flags_of(f);
        let (has_attachments, attachment_names) = attachment_hint(header, text);
        let date = info
            .date
            .or_else(|| f.internal_date().map(|d| d.timestamp()))
            .unwrap_or_else(crate::database::now);
        items.push(NewMessage {
            account_id: account.id.clone(),
            folder_id,
            uidvalidity,
            uid: i64::from(uid),
            message_id: info.message_id,
            in_reply_to: info.in_reply_to,
            references: info.references,
            subject: info.subject,
            from_name: info.from.as_ref().and_then(|a| a.name.clone()),
            from_email: info.from.map(|a| a.email),
            to_json: serde_json::to_string(&info.to).unwrap_or_else(|_| "[]".into()),
            cc_json: serde_json::to_string(&info.cc).unwrap_or_else(|_| "[]".into()),
            bcc_json: serde_json::to_string(&info.bcc).unwrap_or_else(|_| "[]".into()),
            date,
            size: i64::from(f.size.unwrap_or(0)),
            preview: info.preview,
            seen: flags.seen,
            flagged: flags.flagged,
            answered: flags.answered,
            draft: flags.draft,
            has_attachments,
            attachment_names,
        });
    }
    Ok(items)
}

/// Heuristic attachment detection from headers and the first body bytes.
/// Refined with exact data once the full message is downloaded.
fn attachment_hint(header: &[u8], text: Option<&[u8]>) -> (bool, String) {
    let h = String::from_utf8_lossy(header).to_ascii_lowercase();
    let mixed = h.contains("multipart/mixed");
    let mut names = Vec::new();
    if let Some(t) = text {
        let body = String::from_utf8_lossy(t);
        for line in body.lines() {
            let l = line.to_ascii_lowercase();
            if let Some(pos) = l.find("filename=") {
                let raw = line[pos + 9..].trim().trim_matches(|c| c == '"' || c == ';' || c == '\'');
                if !raw.is_empty() {
                    names.push(mime::decode_mime_words(raw));
                }
            }
        }
    }
    (mixed || !names.is_empty(), names.join(", "))
}
