use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use crate::database::folders::{self, Folder};
use crate::database::messages::{self, ListQuery, MessagePage, MessageSummary, SearchQuery};
use crate::database::chats::{self, ChatMessagePage, ChatPage, ChatQuery};
use crate::database::{accounts, misc};
use crate::email::{actions, search};
use crate::email::mime::{self, ParsedMessage};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

type S<'a> = State<'a, Arc<AppState>>;

#[tauri::command]
pub async fn list_folders(state: S<'_>, account_id: Option<String>) -> AppResult<Vec<Folder>> {
    match account_id {
        Some(a) => folders::list_for_account(&state.db, &a).await,
        None => folders::list_all(&state.db).await,
    }
}

#[tauri::command]
pub async fn list_messages(state: S<'_>, query: ListQuery) -> AppResult<MessagePage> {
    messages::list(&state.db, &query).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDetail {
    pub summary: MessageSummary,
    pub parsed: ParsedMessage,
    pub remote_allowed: bool,
    pub sender_trusted: bool,
    pub folder_role: Option<String>,
    pub account_email: String,
}

#[tauri::command]
pub async fn get_message(state: S<'_>, id: i64, load_remote: bool, op_id: Option<String>) -> AppResult<MessageDetail> {
    let summary = messages::get(&state.db, id).await?;
    let token = op_id.as_deref().map(|o| state.begin_operation(o));
    let raw = actions::fetch_raw(&state.sync, &summary, op_id.as_deref(), token.as_ref()).await;
    if let Some(o) = &op_id {
        state.end_operation(o);
    }
    let raw = raw?;

    let sender_trusted = match &summary.from_email {
        Some(e) => misc::is_trusted_sender(&state.db, e).await?,
        None => false,
    };
    let allow = load_remote || sender_trusted || state.settings().privacy.remote_images == "always";
    let parsed = tauri::async_runtime::spawn_blocking(move || mime::parse_full(&raw, allow))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
        .ok_or_else(|| AppError::Other("This message could not be read (malformed MIME)".into()))?;
    let folder = folders::get(&state.db, summary.folder_id).await?;
    let account = accounts::get(&state.db, &summary.account_id).await?;
    let summary = messages::get(&state.db, id).await?;
    Ok(MessageDetail {
        summary,
        parsed,
        remote_allowed: allow,
        sender_trusted,
        folder_role: folder.role,
        account_email: account.email,
    })
}

#[tauri::command]
pub async fn get_thread(state: S<'_>, id: i64) -> AppResult<Vec<MessageSummary>> {
    let m = messages::get(&state.db, id).await?;
    match &m.thread_id {
        Some(t) => messages::thread(&state.db, &m.account_id, t).await,
        None => Ok(vec![m]),
    }
}

#[tauri::command]
pub async fn list_chats(state: S<'_>, query: ChatQuery) -> AppResult<ChatPage> {
    chats::list(&state.db, &query).await
}

#[tauri::command]
pub async fn list_chat_messages(
    state: S<'_>,
    peer: String,
    account_id: Option<String>,
    offset: i64,
    limit: i64,
) -> AppResult<ChatMessagePage> {
    chats::messages_with(&state.db, &peer, account_id.as_deref(), offset, limit).await
}

#[tauri::command]
pub async fn unread_in_chat(state: S<'_>, peer: String, account_id: Option<String>) -> AppResult<Vec<MessageSummary>> {
    chats::unread_in(&state.db, &peer, account_id.as_deref()).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatBody {
    /// What the sender wrote, without quoted history or signature.
    pub text: String,
    /// Something was left out; the full mail shows it.
    pub trimmed: bool,
    /// Where replies should go, when different from the sender.
    pub reply_to: Vec<mime::EmailAddress>,
    pub attachments: Vec<mime::AttachmentInfo>,
}

/// Text of one message for a chat bubble. Never returns HTML.
#[tauri::command]
pub async fn get_chat_body(state: S<'_>, id: i64) -> AppResult<ChatBody> {
    const MAX_CHARS: usize = 8000;
    let summary = messages::get(&state.db, id).await?;
    let raw = actions::fetch_raw(&state.sync, &summary, None, None).await?;
    let parsed = tauri::async_runtime::spawn_blocking(move || mime::parse_full(&raw, false))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
        .ok_or_else(|| AppError::Other("This message could not be read (malformed MIME)".into()))?;
    let text = parsed.text.unwrap_or_else(|| parsed.html.as_deref().map(mime::html_to_text).unwrap_or_default());
    let (mut text, mut trimmed) = mime::chat::visible_text(&text);
    if let Some((cut, _)) = text.char_indices().nth(MAX_CHARS) {
        text.truncate(cut);
        text.push('…');
        trimmed = true;
    }
    Ok(ChatBody { text, trimmed, reply_to: parsed.reply_to, attachments: parsed.attachments })
}

#[tauri::command]
pub async fn set_message_flag(state: S<'_>, ids: Vec<i64>, flag: String, value: bool) -> AppResult<()> {
    actions::set_flag(&state.sync, &ids, &flag, value).await
}

#[tauri::command]
pub async fn move_messages(state: S<'_>, ids: Vec<i64>, target_folder_id: i64) -> AppResult<()> {
    actions::move_messages(&state.sync, &ids, target_folder_id).await
}

#[tauri::command]
pub async fn delete_messages(state: S<'_>, ids: Vec<i64>) -> AppResult<()> {
    actions::delete_messages(&state.sync, &ids).await
}

#[tauri::command]
pub async fn create_folder(state: S<'_>, account_id: String, parent: Option<String>, name: String) -> AppResult<()> {
    actions::create_folder(&state.sync, &account_id, parent.as_deref(), &name).await
}

#[tauri::command]
pub async fn rename_folder(state: S<'_>, folder_id: i64, name: String) -> AppResult<()> {
    actions::rename_folder(&state.sync, folder_id, &name).await
}

#[tauri::command]
pub async fn delete_folder(state: S<'_>, folder_id: i64) -> AppResult<()> {
    actions::delete_folder(&state.sync, folder_id).await
}

#[tauri::command]
pub async fn set_folder_subscribed(state: S<'_>, folder_id: i64, subscribed: bool) -> AppResult<()> {
    actions::set_subscribed(&state.sync, folder_id, subscribed).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub items: Vec<MessageSummary>,
    /// True when only the local cache was searched.
    pub local_only: bool,
    /// Set when the server could not be searched at all.
    pub server_error: Option<String>,
    /// Set when parts of the server search were incomplete (e.g. a slow folder).
    pub warning: Option<String>,
}

#[tauri::command]
pub async fn search_messages(state: S<'_>, query: SearchQuery, op_id: String) -> AppResult<SearchResult> {
    if !query.server {
        let items = messages::search_local(&state.db, &query, 500).await?;
        return Ok(SearchResult { items, local_only: true, server_error: None, warning: None });
    }
    let token = state.begin_operation(&op_id);
    let res = tokio::select! {
        r = search::server_search(&state.sync, &query, &op_id, &token) => r,
        _ = token.cancelled() => Err(AppError::Cancelled),
    };
    state.end_operation(&op_id);
    match res {
        Ok(outcome) => {
            // Also include matches found in downloaded message bodies, in case a
            // slow server-side text search had to be cut short.
            let mut items = outcome.items;
            let mut seen: std::collections::HashSet<i64> = items.iter().map(|m| m.id).collect();
            for m in messages::search_local(&state.db, &query, 500).await? {
                if seen.insert(m.id) {
                    items.push(m);
                }
            }
            items.sort_by(|a, b| b.date.cmp(&a.date));
            let warning = if outcome.notes.is_empty() { None } else { Some(outcome.notes.join(". ")) };
            Ok(SearchResult { items, local_only: false, server_error: None, warning })
        }
        Err(AppError::Cancelled) => Err(AppError::Cancelled),
        Err(e) => {
            // Fall back to the cache, but say so explicitly.
            let items = messages::search_local(&state.db, &query, 500).await?;
            Ok(SearchResult { items, local_only: true, server_error: Some(e.to_string()), warning: None })
        }
    }
}

#[tauri::command]
pub fn cancel_operation(state: S<'_>, op_id: String) {
    state.cancel_operation(&op_id);
}

#[tauri::command]
pub async fn set_sender_trusted(state: S<'_>, email: String, trusted: bool) -> AppResult<()> {
    misc::set_trusted_sender(&state.db, email.trim(), trusted).await
}

#[tauri::command]
pub async fn list_trusted_senders(state: S<'_>) -> AppResult<Vec<String>> {
    misc::list_trusted_senders(&state.db).await
}

/// Raw source (headers + body) for the "view source" panel; limited to 2 MB of text.
#[tauri::command]
pub async fn get_message_source(state: S<'_>, id: i64) -> AppResult<String> {
    let summary = messages::get(&state.db, id).await?;
    let raw = actions::fetch_raw(&state.sync, &summary, None, None).await?;
    let slice = &raw[..raw.len().min(2 * 1024 * 1024)];
    Ok(String::from_utf8_lossy(slice).into_owned())
}
