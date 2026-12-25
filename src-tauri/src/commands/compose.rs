use std::sync::Arc;

use lettre::address::Envelope;
use lettre::Address;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};

use crate::credentials;
use crate::database::outbox::{self, status, OutboxItem};
use crate::database::{accounts, contacts, misc};
use crate::email::actions;
use crate::email::mime::build::{self, AttachmentData, ComposeAttachment, ComposeRequest};
use crate::email::smtp::{self, SendOutcome};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

type S<'a> = State<'a, Arc<AppState>>;

const MAX_TOTAL_ATTACHMENTS: u64 = 100 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResult {
    pub outbox_id: String,
    /// accepted | failed | unknown | queued
    pub status: String,
    pub error: Option<String>,
    /// saved | skipped | failed
    pub sent_copy: Option<String>,
    pub sent_copy_error: Option<String>,
    /// Message-ID without brackets, to recognise the copy in Sent.
    pub message_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct EnvelopeJson {
    from: Option<String>,
    to: Vec<String>,
}

async fn resolve_attachments(state: &AppState, list: &[ComposeAttachment]) -> AppResult<Vec<AttachmentData>> {
    let mut out = Vec::new();
    let mut total = 0u64;
    for a in list {
        match a {
            ComposeAttachment::File { token, name, .. } => {
                let path = state.picked.resolve(token)?;
                let bytes = tokio::fs::read(&path)
                    .await
                    .map_err(|e| AppError::Io(format!("Could not read attachment {name}: {e}")))?;
                total += bytes.len() as u64;
                let ct = guess_content_type(name);
                out.push(AttachmentData { name: name.clone(), content_type: ct, bytes });
            }
            ComposeAttachment::Forwarded { message_id, index, .. } => {
                let summary = crate::database::messages::get(&state.db, *message_id).await?;
                let raw = actions::fetch_raw(&state.sync, &summary, None, None).await?;
                let (name, ct, bytes) = crate::email::mime::extract_attachment(&raw, *index)
                    .ok_or_else(|| AppError::NotFound("Forwarded attachment not found".into()))?;
                total += bytes.len() as u64;
                out.push(AttachmentData { name, content_type: ct, bytes });
            }
        }
        if total > MAX_TOTAL_ATTACHMENTS {
            return Err(AppError::InvalidInput(
                "Attachments exceed 100 MB. Most mail servers reject messages this large; consider a file transfer link.".into(),
            ));
        }
    }
    Ok(out)
}

fn guess_content_type(name: &str) -> String {
    match crate::email::attachments::extension(name).as_str() {
        "pdf" => "application/pdf",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "txt" => "text/plain",
        "zip" => "application/zip",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "dwg" => "image/vnd.dwg",
        "dxf" => "image/vnd.dxf",
        "ifc" => "application/x-step",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn validate(req: &ComposeRequest) -> AppResult<()> {
    if req.to.is_empty() && req.cc.is_empty() && req.bcc.is_empty() {
        return Err(AppError::InvalidInput("Add at least one recipient".into()));
    }
    for r in req.to.iter().chain(&req.cc).chain(&req.bcc) {
        r.email.trim().parse::<Address>().map_err(|_| AppError::InvalidInput(format!("Invalid address: {}", r.email)))?;
    }
    Ok(())
}

pub async fn send_internal(state: &AppState, req: ComposeRequest, allow_queue: bool) -> AppResult<SendResult> {
    validate(&req)?;
    let account = accounts::get(&state.db, &req.account_id).await?;
    let from = build::mailbox(Some(&account.display_name), &account.email)?;
    let attachments = resolve_attachments(state, &req.attachments).await?;
    let message_id = build::new_message_id(&account.email);
    let bare_id = Some(message_id.trim_matches(|c| c == '<' || c == '>').to_string());

    let smtp_msg = build::build_message(&req, from.clone(), account.reply_to.as_deref(), &attachments, false, &message_id)?;
    let copy_msg = build::build_message(&req, from, account.reply_to.as_deref(), &attachments, true, &message_id)?;
    let raw = smtp_msg.formatted();
    let copy_raw = copy_msg.formatted();
    let envelope = smtp_msg.envelope().clone();
    let env_json = serde_json::to_string(&EnvelopeJson {
        from: envelope.from().map(|a| a.to_string()),
        to: envelope.to().iter().map(|a| a.to_string()).collect(),
    })?;
    let recipients = req.to.iter().chain(&req.cc).chain(&req.bcc).map(|r| r.email.clone()).collect::<Vec<_>>().join(", ");

    let id = uuid::Uuid::new_v4().to_string();
    let queue_offline = allow_queue && state.settings().sync.offline_queue && !state.sync.is_online();
    let initial = if queue_offline { status::QUEUED } else { status::SENDING };
    outbox::insert(&state.db, &id, &account.id, initial, &req.subject, &recipients, &raw, &env_json).await?;
    let _ = state.app.emit("outbox-changed", ());

    if queue_offline {
        return Ok(SendResult { outbox_id: id, status: status::QUEUED.into(), error: None, sent_copy: None, sent_copy_error: None, message_id: bare_id });
    }

    outbox::set_status(&state.db, &id, status::SENDING, None).await?;
    let mut result = deliver(state, &id, &account, &envelope, &raw, &copy_raw).await?;

    result.message_id = bare_id;
    if result.status == status::ACCEPTED {
        for r in req.to.iter().chain(&req.cc).chain(&req.bcc) {
            let _ = contacts::record_recipient(&state.db, r.email.trim(), r.name.as_deref()).await;
        }
        if let Some(orig) = req.reply_to_message {
            let _ = actions::set_flag(&state.sync, &[orig], "answered", true).await;
        }
        if let Some(draft_id) = &req.draft_id {
            let _ = misc::delete_local_draft(&state.db, draft_id).await;
            if let Err(e) = actions::discard_draft(&state.sync, &account, draft_id).await {
                tracing::warn!(error = %e, "could not remove server draft after sending");
            }
        }
    } else if result.status == status::FAILED && result.error.is_none() {
        result.error = Some("Sending failed".into());
    }
    Ok(result)
}

/// Performs SMTP submission for an outbox row (already marked `sending` by
/// the caller) and the Sent copy append.
async fn deliver(
    state: &AppState,
    id: &str,
    account: &accounts::Account,
    envelope: &Envelope,
    raw: &[u8],
    copy_raw: &[u8],
) -> AppResult<SendResult> {
    let password = credentials::load_smtp(&account.id, account.smtp_separate_password)?;
    let transport = smtp::transport(account, password)?;
    let outcome = smtp::send_raw(&transport, envelope, raw).await;

    let mut result = SendResult { outbox_id: id.to_string(), status: String::new(), error: None, sent_copy: None, sent_copy_error: None, message_id: None };
    match outcome {
        SendOutcome::Accepted => {
            outbox::set_status(&state.db, id, status::ACCEPTED, None).await?;
            result.status = status::ACCEPTED.into();
            if account.save_sent_copy {
                match actions::append_to_role(&state.sync, account, "sent", copy_raw, "(\\Seen)").await {
                    Ok(_) => {
                        outbox::set_sent_copy(&state.db, id, "saved", None).await?;
                        result.sent_copy = Some("saved".into());
                    }
                    Err(e) => {
                        let msg = format!("Message was sent, but saving a copy to Sent failed: {e}");
                        outbox::set_sent_copy(&state.db, id, "failed", Some(&msg)).await?;
                        result.sent_copy = Some("failed".into());
                        result.sent_copy_error = Some(msg);
                    }
                }
            } else {
                outbox::set_sent_copy(&state.db, id, "skipped", None).await?;
                result.sent_copy = Some("skipped".into());
            }
        }
        SendOutcome::Rejected(e) => {
            outbox::set_status(&state.db, id, status::FAILED, Some(&e)).await?;
            result.status = status::FAILED.into();
            result.error = Some(e);
        }
        SendOutcome::Unknown(e) => {
            outbox::set_status(&state.db, id, status::UNKNOWN, Some(&e)).await?;
            result.status = status::UNKNOWN.into();
            result.error = Some(e);
        }
    }
    let _ = state.app.emit("outbox-changed", ());
    Ok(result)
}

#[tauri::command]
pub async fn send_message(state: S<'_>, request: ComposeRequest) -> AppResult<SendResult> {
    send_internal(&state, request, true).await
}

/// Retries an outbox item. Items with unknown status require `confirm_unknown`
/// because the recipient may already have received them.
#[tauri::command]
pub async fn retry_outbox(state: S<'_>, id: String, confirm_unknown: bool) -> AppResult<SendResult> {
    let item = outbox::get(&state.db, &id).await?;
    let allowed: &[&str] = match item.status.as_str() {
        status::FAILED | status::QUEUED => &[status::FAILED, status::QUEUED],
        status::UNKNOWN if confirm_unknown => &[status::UNKNOWN],
        status::UNKNOWN => {
            return Err(AppError::InvalidInput("Delivery status is unknown; confirm before resending".into()))
        }
        _ => return Err(AppError::InvalidInput("This message cannot be resent".into())),
    };
    if !outbox::claim(&state.db, &id, allowed).await? {
        return Err(AppError::InvalidInput("This message is already being sent".into()));
    }
    resend(&state, &item).await
}

/// Re-submits a stored outbox row. The caller must have claimed it first.
async fn resend(state: &AppState, item: &OutboxItem) -> AppResult<SendResult> {
    let account = accounts::get(&state.db, &item.account_id).await?;
    let stored = outbox::get_raw(&state.db, &item.id).await?;
    let env: EnvelopeJson = serde_json::from_str(&stored.envelope_json)?;
    let from = env.from.as_deref().map(str::parse::<Address>).transpose()?;
    let to = env.to.iter().map(|t| t.parse::<Address>()).collect::<Result<Vec<_>, _>>()?;
    let envelope = Envelope::new(from, to).map_err(|e| AppError::InvalidInput(e.to_string()))?;
    deliver(state, &item.id, &account, &envelope, &stored.raw, &stored.raw).await
}

/// Submits queued (offline) messages once a connection is available.
pub async fn process_queue(state: &AppState) {
    if !state.sync.is_online() {
        return;
    }
    let Ok(ids) = outbox::queued_ids(&state.db).await else { return };
    for id in ids {
        if !matches!(outbox::claim(&state.db, &id, &[status::QUEUED]).await, Ok(true)) {
            continue;
        }
        if let Ok(item) = outbox::get(&state.db, &id).await {
            if let Err(e) = resend(state, &item).await {
                tracing::warn!(error = %e, "queued message submission failed");
                let _ = outbox::set_status(&state.db, &id, status::FAILED, Some(&e.to_string())).await;
            }
        }
    }
}

#[tauri::command]
pub async fn list_outbox(state: S<'_>) -> AppResult<Vec<OutboxItem>> {
    outbox::list(&state.db).await
}

#[tauri::command]
pub async fn delete_outbox(state: S<'_>, id: String) -> AppResult<()> {
    outbox::delete(&state.db, &id).await?;
    let _ = state.app.emit("outbox-changed", ());
    Ok(())
}

/// Saves a draft both locally (crash recovery) and to the server Drafts folder.
#[tauri::command]
pub async fn save_draft(state: S<'_>, request: ComposeRequest, server: bool) -> AppResult<String> {
    let draft_id = request.draft_id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut req = request;
    req.draft_id = Some(draft_id.clone());
    misc::save_local_draft(&state.db, &draft_id, Some(&req.account_id), &serde_json::to_string(&req)?).await?;
    if server {
        let account = accounts::get(&state.db, &req.account_id).await?;
        let from = build::mailbox(Some(&account.display_name), &account.email)?;
        let attachments = resolve_attachments(&state, &req.attachments).await.unwrap_or_default();
        // Drafts may be incomplete; recipients are only validated at send time.
        let mut draft_req = req.clone();
        draft_req.to.retain(|r| r.email.trim().parse::<Address>().is_ok());
        draft_req.cc.retain(|r| r.email.trim().parse::<Address>().is_ok());
        draft_req.bcc.retain(|r| r.email.trim().parse::<Address>().is_ok());
        let msg = build::build_message(&draft_req, from, account.reply_to.as_deref(), &attachments, true, &build::new_message_id(&account.email))?;
        actions::save_draft(&state.sync, &account, &draft_id, &msg.formatted()).await?;
        misc::mark_draft_server_saved(&state.db, &draft_id).await?;
    }
    Ok(draft_id)
}

#[tauri::command]
pub async fn list_local_drafts(state: S<'_>) -> AppResult<Vec<misc::LocalDraft>> {
    misc::list_local_drafts(&state.db).await
}

#[tauri::command]
pub async fn discard_draft(state: S<'_>, account_id: Option<String>, draft_id: String) -> AppResult<()> {
    misc::delete_local_draft(&state.db, &draft_id).await?;
    if let Some(a) = account_id {
        let account = accounts::get(&state.db, &a).await?;
        actions::discard_draft(&state.sync, &account, &draft_id).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn suggest_addresses(state: S<'_>, query: String) -> AppResult<Vec<contacts::AddressSuggestion>> {
    contacts::suggest(&state.db, &query, 8).await
}

#[tauri::command]
pub async fn list_signatures(state: S<'_>, account_id: Option<String>) -> AppResult<Vec<misc::Signature>> {
    misc::list_signatures(&state.db, account_id.as_deref()).await
}

#[tauri::command]
pub async fn save_signature(state: S<'_>, signature: misc::Signature) -> AppResult<misc::Signature> {
    let mut s = signature;
    s.html = crate::email::mime::sanitize::sanitize_authored_html(&s.html);
    if s.name.trim().is_empty() {
        s.name = "Signature".into();
    }
    misc::upsert_signature(&state.db, &s).await
}

#[tauri::command]
pub async fn delete_signature(state: S<'_>, id: String) -> AppResult<()> {
    misc::delete_signature(&state.db, &id).await
}
