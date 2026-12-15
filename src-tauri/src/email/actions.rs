//! User-initiated mailbox operations. Every change is applied on the IMAP
//! server first and only then reflected in the local cache, so all clients
//! (other PCs, Roundcube) see the same state. Nothing is faked locally.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures::TryStreamExt;
use serde::Serialize;
use tauri::Emitter;
use tokio_util::sync::CancellationToken;

use super::imap::{self, connect::quote, utf7, with_timeout};
use super::synchronization::{engine, OpsGuard, SyncManager};
use crate::database::accounts::{self, Account};
use crate::database::folders;
use crate::database::messages::{self, MessageSummary};
use crate::email::attachments::raw_cache_path;
use crate::email::mime;
use crate::error::{AppError, AppResult};

const CHUNK: usize = 1024 * 1024;
const DIRECT_FETCH_LIMIT: i64 = 2 * 1024 * 1024;

fn uid_list(msgs: &[&MessageSummary]) -> String {
    msgs.iter().map(|m| m.uid.to_string()).collect::<Vec<_>>().join(",")
}

/// Groups messages by (folder, uidvalidity).
fn by_folder(msgs: &[MessageSummary]) -> BTreeMap<(i64, i64), Vec<&MessageSummary>> {
    let mut map: BTreeMap<(i64, i64), Vec<&MessageSummary>> = BTreeMap::new();
    for m in msgs {
        map.entry((m.folder_id, m.uidvalidity)).or_default().push(m);
    }
    map
}

fn ensure_single_account(msgs: &[MessageSummary]) -> AppResult<String> {
    let first = msgs.first().ok_or_else(|| AppError::InvalidInput("No messages selected".into()))?;
    if msgs.iter().any(|m| m.account_id != first.account_id) {
        return Err(AppError::InvalidInput("Messages belong to different accounts".into()));
    }
    Ok(first.account_id.clone())
}

async fn after_change(mgr: &Arc<SyncManager>, ops: &mut OpsGuard, account: &Account, folder_ids: &[i64]) {
    let max = mgr.settings().sync.max_headers_per_folder as usize;
    for fid in folder_ids {
        if let Ok(f) = folders::get(&mgr.db, *fid).await {
            if let Err(e) = engine::sync_folder(mgr, ops, account, &f, max).await {
                tracing::warn!(folder = %f.name, error = %e, "post-action sync failed");
            }
        }
    }
    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Changed {
        account_id: String,
        folder_ids: Vec<i64>,
    }
    let _ = mgr.app.emit("mailbox-changed", Changed { account_id: account.id.clone(), folder_ids: folder_ids.to_vec() });
    crate::notifications::update_tray_unread(&mgr.app, &mgr.db).await;
}

pub async fn set_flag(mgr: &Arc<SyncManager>, ids: &[i64], flag: &str, value: bool) -> AppResult<()> {
    let (imap_flag, column) = match flag {
        "seen" => ("\\Seen", "seen"),
        "flagged" => ("\\Flagged", "flagged"),
        "answered" => ("\\Answered", "answered"),
        _ => return Err(AppError::InvalidInput("Unknown flag".into())),
    };
    let msgs = messages::get_many(&mgr.db, ids).await?;
    let account_id = ensure_single_account(&msgs)?;
    let mut ops = mgr.ops(&account_id).await?;
    let op = if value { "+FLAGS.SILENT" } else { "-FLAGS.SILENT" };

    for ((folder_id, uidvalidity), group) in by_folder(&msgs) {
        let folder = folders::get(&mgr.db, folder_id).await?;
        ops.select_checked(&folder.name, uidvalidity).await?;
        let set = uid_list(&group);
        let query = format!("{op} ({imap_flag})");
        let r = with_timeout(async { ops.session().uid_store(&set, &query).await?.try_collect::<Vec<_>>().await }).await;
        ops.check(r)?;
        let mut delta = 0i64;
        for m in &group {
            if column == "seen" && m.seen != value {
                delta += if value { -1 } else { 1 };
            }
            messages::set_flag(&mgr.db, m.id, column, value).await?;
        }
        if delta != 0 {
            folders::adjust_unread(&mgr.db, folder_id, delta).await?;
        }
    }
    ops.touch();
    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Changed {
        account_id: String,
        folder_ids: Vec<i64>,
    }
    let fids: Vec<i64> = by_folder(&msgs).keys().map(|(f, _)| *f).collect();
    let _ = mgr.app.emit("mailbox-changed", Changed { account_id, folder_ids: fids });
    crate::notifications::update_tray_unread(&mgr.app, &mgr.db).await;
    Ok(())
}

async fn expunge_uids(ops: &mut OpsGuard, set: &str) -> AppResult<()> {
    let r = with_timeout(async {
        ops.session().uid_store(set, "+FLAGS.SILENT (\\Deleted)").await?.try_collect::<Vec<_>>().await
    })
    .await;
    ops.check(r)?;
    if ops.caps().uidplus {
        let r = with_timeout(async { ops.session().uid_expunge(set).await?.try_collect::<Vec<_>>().await }).await;
        ops.check(r)?;
    } else {
        // Without UIDPLUS a plain EXPUNGE also removes other \Deleted messages
        // in this folder (as Roundcube's "compact" would).
        let r = with_timeout(async { ops.session().expunge().await?.try_collect::<Vec<_>>().await }).await;
        ops.check(r)?;
    }
    Ok(())
}

pub async fn move_messages(mgr: &Arc<SyncManager>, ids: &[i64], target_folder_id: i64) -> AppResult<()> {
    let msgs = messages::get_many(&mgr.db, ids).await?;
    let account_id = ensure_single_account(&msgs)?;
    let account = accounts::get(&mgr.db, &account_id).await?;
    let target = folders::get(&mgr.db, target_folder_id).await?;
    if target.account_id != account_id {
        return Err(AppError::InvalidInput("Moving between accounts is not supported".into()));
    }
    let mut ops = mgr.ops(&account_id).await?;
    let mut touched = vec![target.id];

    for ((folder_id, uidvalidity), group) in by_folder(&msgs) {
        if folder_id == target.id {
            continue;
        }
        let folder = folders::get(&mgr.db, folder_id).await?;
        ops.select_checked(&folder.name, uidvalidity).await?;
        let set = uid_list(&group);
        if ops.caps().r#move {
            let r = with_timeout(ops.session().uid_mv(&set, &target.name)).await;
            ops.check(r)?;
        } else {
            let r = with_timeout(ops.session().uid_copy(&set, quote(&target.name))).await;
            ops.check(r)?;
            expunge_uids(&mut ops, &set).await?;
        }
        let local_ids: Vec<i64> = group.iter().map(|m| m.id).collect();
        messages::delete_ids(&mgr.db, &local_ids).await?;
        touched.push(folder_id);
    }
    after_change(mgr, &mut ops, &account, &touched).await;
    Ok(())
}

/// Moves to Trash, or permanently deletes when already in Trash/Junk
/// (the UI asks for confirmation before calling with such messages).
pub async fn delete_messages(mgr: &Arc<SyncManager>, ids: &[i64]) -> AppResult<()> {
    let msgs = messages::get_many(&mgr.db, ids).await?;
    let account_id = ensure_single_account(&msgs)?;
    let account = accounts::get(&mgr.db, &account_id).await?;
    let trash = match account.trash_folder.as_deref() {
        Some(name) => folders::get_by_name(&mgr.db, &account_id, name).await?,
        None => folders::get_by_role(&mgr.db, &account_id, "trash").await?,
    };

    let mut permanent = Vec::new();
    let mut to_trash = Vec::new();
    for m in msgs {
        let f = folders::get(&mgr.db, m.folder_id).await?;
        let in_trash = trash.as_ref().map(|t| t.id == f.id).unwrap_or(false);
        if trash.is_none() || in_trash || f.role.as_deref() == Some("junk") {
            permanent.push(m);
        } else {
            to_trash.push(m.id);
        }
    }

    if let Some(t) = &trash {
        if !to_trash.is_empty() {
            move_messages(mgr, &to_trash, t.id).await?;
        }
    }
    if !permanent.is_empty() {
        let mut ops = mgr.ops(&account_id).await?;
        let mut touched = Vec::new();
        for ((folder_id, uidvalidity), group) in by_folder(&permanent) {
            let folder = folders::get(&mgr.db, folder_id).await?;
            ops.select_checked(&folder.name, uidvalidity).await?;
            expunge_uids(&mut ops, &uid_list(&group)).await?;
            messages::delete_ids(&mgr.db, &group.iter().map(|m| m.id).collect::<Vec<_>>()).await?;
            touched.push(folder_id);
        }
        after_change(mgr, &mut ops, &account, &touched).await;
    }
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub id: String,
    pub received: u64,
    pub total: u64,
}

/// Returns the raw RFC 822 bytes of a message, from cache or the server.
/// Large messages are fetched in 1 MiB partial chunks with progress events
/// and cancellation; the bytes stay in the Rust process.
pub async fn fetch_raw(
    mgr: &Arc<SyncManager>,
    msg: &MessageSummary,
    progress_id: Option<&str>,
    cancel: Option<&CancellationToken>,
) -> AppResult<Vec<u8>> {
    let cache_path = raw_cache_path(&mgr.cache_dir, &msg.account_id, msg.folder_id, msg.uidvalidity, msg.uid);
    if let Ok(bytes) = tokio::fs::read(&cache_path).await {
        return Ok(bytes);
    }
    let folder = folders::get(&mgr.db, msg.folder_id).await?;
    let mut ops = mgr.ops(&msg.account_id).await?;
    ops.select_checked(&folder.name, msg.uidvalidity).await?;

    let mut raw: Vec<u8> = Vec::with_capacity(msg.size.max(0) as usize);
    if msg.size <= DIRECT_FETCH_LIMIT {
        let r = with_timeout(async {
            ops.session().uid_fetch(msg.uid.to_string(), "BODY.PEEK[]").await?.try_collect::<Vec<_>>().await
        })
        .await;
        let fetches = ops.check(r)?;
        match fetches.iter().find(|f| f.uid == Some(msg.uid as u32)).and_then(|f| f.body()) {
            Some(b) => raw.extend_from_slice(b),
            None => {
                messages::delete_ids(&mgr.db, &[msg.id]).await?;
                return Err(AppError::NotFound("This message no longer exists on the server (it may have been moved or deleted by another client)".into()));
            }
        }
    } else {
        let total = msg.size.max(0) as u64;
        loop {
            if cancel.map(|c| c.is_cancelled()).unwrap_or(false) {
                return Err(AppError::Cancelled);
            }
            let query = format!("BODY.PEEK[]<{}.{}>", raw.len(), CHUNK);
            let r = with_timeout(async {
                ops.session().uid_fetch(msg.uid.to_string(), &query).await?.try_collect::<Vec<_>>().await
            })
            .await;
            let fetches = ops.check(r)?;
            let chunk = fetches.iter().find(|f| f.uid == Some(msg.uid as u32)).and_then(|f| f.body());
            let Some(chunk) = chunk else {
                if raw.is_empty() {
                    messages::delete_ids(&mgr.db, &[msg.id]).await?;
                    return Err(AppError::NotFound("This message no longer exists on the server".into()));
                }
                break;
            };
            raw.extend_from_slice(chunk);
            if let Some(id) = progress_id {
                let _ = mgr.app.emit(
                    "download-progress",
                    DownloadProgress { id: id.to_string(), received: raw.len() as u64, total },
                );
            }
            if chunk.len() < CHUNK {
                break;
            }
        }
    }
    ops.touch();
    drop(ops);

    let limit = i64::from(mgr.settings().sync.body_cache_max_mb) * 1024 * 1024;
    if (raw.len() as i64) <= limit {
        if let Some(dir) = cache_path.parent() {
            let _ = tokio::fs::create_dir_all(dir).await;
        }
        if let Err(e) = tokio::fs::write(&cache_path, &raw).await {
            tracing::warn!(error = %e, "could not write body cache");
        } else if let Some(parsed) = mime::parse_full(&raw, false) {
            let _ = messages::set_body_cached(&mgr.db, msg.id, &mime::searchable_text(&parsed)).await;
            let names: Vec<&str> =
                parsed.attachments.iter().filter(|a| !a.inline).map(|a| a.filename.as_str()).collect();
            let _ = sqlx::query("UPDATE messages SET has_attachments = ?, attachment_names = ? WHERE id = ?")
                .bind(!names.is_empty())
                .bind(names.join(", "))
                .bind(msg.id)
                .execute(&mgr.db)
                .await;
        }
    }
    Ok(raw)
}

/// APPENDs a message to a folder by role, returning the folder name used.
pub async fn append_to_role(
    mgr: &Arc<SyncManager>,
    account: &Account,
    role: &str,
    raw: &[u8],
    flags: &str,
) -> AppResult<String> {
    let name = match account.folder_for_role(role) {
        Some(n) => n.to_string(),
        None => folders::get_by_role(&mgr.db, &account.id, role)
            .await?
            .map(|f| f.name)
            .ok_or_else(|| AppError::NotFound(format!("No {role} folder is configured for this account")))?,
    };
    let mut ops = mgr.ops(&account.id).await?;
    let r = with_timeout(ops.session().append(&name, Some(flags), None, raw)).await;
    ops.check(r)?;
    ops.touch();
    if let Ok(Some(f)) = folders::get_by_name(&mgr.db, &account.id, &name).await {
        after_change(mgr, &mut ops, account, &[f.id]).await;
    }
    Ok(name)
}

/// Saves a draft to the server Drafts folder and removes older versions of
/// the same draft (identified by the X-MLV-Draft-Id header).
pub async fn save_draft(mgr: &Arc<SyncManager>, account: &Account, draft_id: &str, raw: &[u8]) -> AppResult<()> {
    let name = append_to_role(mgr, account, "drafts", raw, "(\\Draft \\Seen)").await?;
    remove_draft_versions(mgr, account, &name, draft_id, true).await
}

pub async fn discard_draft(mgr: &Arc<SyncManager>, account: &Account, draft_id: &str) -> AppResult<()> {
    let name = match account.folder_for_role("drafts") {
        Some(n) => n.to_string(),
        None => match folders::get_by_role(&mgr.db, &account.id, "drafts").await? {
            Some(f) => f.name,
            None => return Ok(()),
        },
    };
    remove_draft_versions(mgr, account, &name, draft_id, false).await
}

async fn remove_draft_versions(
    mgr: &Arc<SyncManager>,
    account: &Account,
    folder_name: &str,
    draft_id: &str,
    keep_newest: bool,
) -> AppResult<()> {
    if !draft_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::InvalidInput("Invalid draft id".into()));
    }
    let mut ops = mgr.ops(&account.id).await?;
    ops.select(folder_name).await?;
    let r = with_timeout(ops.session().uid_search(format!("HEADER X-MLV-Draft-Id \"{draft_id}\""))).await;
    let mut uids: Vec<u32> = ops.check(r)?.into_iter().collect();
    uids.sort_unstable();
    if keep_newest {
        uids.pop();
    }
    if !uids.is_empty() {
        let set = uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
        expunge_uids(&mut ops, &set).await?;
    }
    if let Ok(Some(f)) = folders::get_by_name(&mgr.db, &account.id, folder_name).await {
        after_change(mgr, &mut ops, account, &[f.id]).await;
    }
    Ok(())
}

// ---------- folders ----------

pub async fn create_folder(mgr: &Arc<SyncManager>, account_id: &str, parent: Option<&str>, name: &str) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::InvalidInput("Folder name is required".into()));
    }
    let account = accounts::get(&mgr.db, account_id).await?;
    let all = folders::list_for_account(&mgr.db, account_id).await?;
    let delimiter = all.iter().find_map(|f| f.delimiter.clone()).unwrap_or_else(|| "/".into());
    if name.contains(delimiter.as_str()) {
        return Err(AppError::InvalidInput(format!("Folder names cannot contain '{delimiter}'")));
    }
    let full = match parent {
        Some(p) => format!("{p}{delimiter}{}", utf7::encode(name)),
        None => {
            // cPanel/Dovecot setups often require new folders under INBOX.
            let inbox_namespace = delimiter == "." && all.iter().any(|f| f.name.starts_with("INBOX."));
            if inbox_namespace {
                format!("INBOX.{}", utf7::encode(name))
            } else {
                utf7::encode(name)
            }
        }
    };
    if all.iter().any(|f| f.name.eq_ignore_ascii_case(&full)) {
        return Err(AppError::InvalidInput("A folder with this name already exists".into()));
    }
    let mut ops = mgr.ops(account_id).await?;
    let r = with_timeout(ops.session().create(&full)).await;
    ops.check(r)?;
    let _ = with_timeout(ops.session().subscribe(&full)).await;
    drop(ops);
    refresh_folders(mgr, &account).await
}

pub async fn rename_folder(mgr: &Arc<SyncManager>, folder_id: i64, new_name: &str) -> AppResult<()> {
    let folder = folders::get(&mgr.db, folder_id).await?;
    if folder.role.is_some() {
        return Err(AppError::InvalidInput("System folders cannot be renamed".into()));
    }
    let account = accounts::get(&mgr.db, &folder.account_id).await?;
    let new_name = new_name.trim();
    let delim = folder.delimiter.clone().unwrap_or_default();
    if new_name.is_empty() || (!delim.is_empty() && new_name.contains(delim.as_str())) {
        return Err(AppError::InvalidInput("Invalid folder name".into()));
    }
    let target = match folder.name.rfind(delim.as_str()).filter(|_| !delim.is_empty()) {
        Some(pos) => format!("{}{}", &folder.name[..pos + delim.len()], utf7::encode(new_name)),
        None => utf7::encode(new_name),
    };
    let mut ops = mgr.ops(&folder.account_id).await?;
    let r = with_timeout(ops.session().rename(&folder.name, &target)).await;
    ops.check(r)?;
    let _ = with_timeout(ops.session().subscribe(&target)).await;
    drop(ops);
    refresh_folders(mgr, &account).await
}

pub async fn delete_folder(mgr: &Arc<SyncManager>, folder_id: i64) -> AppResult<()> {
    let folder = folders::get(&mgr.db, folder_id).await?;
    if folder.role.is_some() {
        return Err(AppError::InvalidInput("System folders cannot be deleted".into()));
    }
    let account = accounts::get(&mgr.db, &folder.account_id).await?;
    let mut ops = mgr.ops(&folder.account_id).await?;
    let _ = with_timeout(ops.session().unsubscribe(&folder.name)).await;
    let r = with_timeout(ops.session().delete(&folder.name)).await;
    ops.check(r)?;
    drop(ops);
    refresh_folders(mgr, &account).await
}

pub async fn set_subscribed(mgr: &Arc<SyncManager>, folder_id: i64, subscribed: bool) -> AppResult<()> {
    let folder = folders::get(&mgr.db, folder_id).await?;
    let account = accounts::get(&mgr.db, &folder.account_id).await?;
    let mut ops = mgr.ops(&folder.account_id).await?;
    let r = if subscribed {
        with_timeout(ops.session().subscribe(&folder.name)).await
    } else {
        with_timeout(ops.session().unsubscribe(&folder.name)).await
    };
    ops.check(r)?;
    drop(ops);
    refresh_folders(mgr, &account).await
}

async fn refresh_folders(mgr: &Arc<SyncManager>, account: &Account) -> AppResult<()> {
    let mut ops = mgr.ops(&account.id).await?;
    let r = imap::discover_folders(ops.session()).await;
    let discovered = ops.check(r)?;
    folders::reconcile(&mgr.db, &account.id, &discovered).await?;
    let _ = mgr.app.emit("folders-changed", &account.id);
    Ok(())
}
