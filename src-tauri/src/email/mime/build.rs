//! Builds MIME-compliant outgoing messages with lettre.
//! Structure: mixed[ related[ alternative[text, html], inline images ], attachments ]

use base64::Engine;
use lettre::message::header::{ContentType, Header, HeaderName, HeaderValue};
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::Message;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipient {
    pub name: Option<String>,
    pub email: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ComposeAttachment {
    /// A file the user picked; `token` is issued by the backend file picker.
    #[serde(rename_all = "camelCase")]
    File { token: String, name: String, size: u64 },
    /// An attachment of an existing (cached) message, for forwarding.
    #[serde(rename_all = "camelCase")]
    Forwarded { message_id: i64, index: usize, name: String, size: u64 },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ComposeRequest {
    pub account_id: String,
    pub draft_id: Option<String>,
    pub to: Vec<Recipient>,
    pub cc: Vec<Recipient>,
    pub bcc: Vec<Recipient>,
    pub subject: String,
    pub html: String,
    pub text: String,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub attachments: Vec<ComposeAttachment>,
    /// Local id of the message being replied to (marked \Answered after send).
    pub reply_to_message: Option<i64>,
}

/// Resolved attachment payload.
pub struct AttachmentData {
    pub name: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone)]
struct DraftIdHeader(String);

impl Header for DraftIdHeader {
    fn name() -> HeaderName {
        HeaderName::new_from_ascii_str("X-MLV-Draft-Id")
    }
    fn parse(s: &str) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Self(s.to_string()))
    }
    fn display(&self) -> HeaderValue {
        HeaderValue::new(Self::name(), self.0.clone())
    }
}

pub fn mailbox(name: Option<&str>, email: &str) -> AppResult<Mailbox> {
    let addr = email.trim().parse()?;
    Ok(Mailbox::new(name.map(str::trim).filter(|n| !n.is_empty()).map(str::to_string), addr))
}

fn bracket(id: &str) -> String {
    let id = id.trim();
    if id.starts_with('<') {
        id.to_string()
    } else {
        format!("<{id}>")
    }
}

/// Moves `data:image/...;base64,` images out of the HTML into inline parts.
fn extract_inline_images(html: &str, domain: &str) -> (String, Vec<(String, String, Vec<u8>)>) {
    let mut out = String::with_capacity(html.len());
    let mut images = Vec::new();
    let mut rest = html;
    while let Some(pos) = rest.find("src=\"data:image/") {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 5..];
        let Some(end) = after.find('"') else {
            out.push_str(&rest[pos..]);
            rest = "";
            break;
        };
        let uri = &after[..end];
        let parsed = uri
            .strip_prefix("data:")
            .and_then(|r| r.split_once(";base64,"))
            .and_then(|(ct, data)| base64::engine::general_purpose::STANDARD.decode(data.trim()).ok().map(|b| (ct.to_string(), b)));
        match parsed {
            Some((ct, bytes)) => {
                let cid = format!("img{}.{}@{}", images.len() + 1, uuid::Uuid::new_v4().simple(), domain);
                out.push_str(&format!("src=\"cid:{cid}\""));
                images.push((cid, ct, bytes));
            }
            None => out.push_str(&rest[pos..pos + 5 + end + 1]),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    (out, images)
}

fn wrap_html(body: &str) -> String {
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body style=\"font-family: Segoe UI, Arial, sans-serif; font-size: 14px; color: #20242B;\">{body}</body></html>"
    )
}

/// Builds the message. `keep_bcc` should only be true for the copy saved to Sent/Drafts.
pub fn build_message(
    req: &ComposeRequest,
    from: Mailbox,
    reply_to: Option<&str>,
    attachments: &[AttachmentData],
    keep_bcc: bool,
    message_id: &str,
) -> AppResult<Message> {
    let domain = from.email.domain().to_string();
    let mut b = Message::builder()
        .from(from.clone())
        .subject(req.subject.trim())
        .message_id(Some(message_id.to_string()))
        .date_now()
        .user_agent(format!("MLV Mail {}", env!("CARGO_PKG_VERSION")));

    for r in &req.to {
        b = b.to(mailbox(r.name.as_deref(), &r.email)?);
    }
    for r in &req.cc {
        b = b.cc(mailbox(r.name.as_deref(), &r.email)?);
    }
    for r in &req.bcc {
        b = b.bcc(mailbox(r.name.as_deref(), &r.email)?);
    }
    if let Some(rt) = reply_to.map(str::trim).filter(|s| !s.is_empty()) {
        b = b.reply_to(mailbox(None, rt)?);
    }
    if let Some(irt) = req.in_reply_to.as_deref().filter(|s| !s.trim().is_empty()) {
        b = b.in_reply_to(bracket(irt));
    }
    if !req.references.is_empty() {
        b = b.references(req.references.iter().map(|r| bracket(r)).collect::<Vec<_>>().join(" "));
    }
    if let Some(d) = &req.draft_id {
        b = b.header(DraftIdHeader(d.clone()));
    }
    if keep_bcc {
        b = b.keep_bcc();
    }

    let (html, inline) = extract_inline_images(&req.html, &domain);
    let text = if req.text.trim().is_empty() { super::html_to_text(&html) } else { req.text.clone() };
    let alternative = MultiPart::alternative()
        .singlepart(SinglePart::plain(text))
        .singlepart(SinglePart::html(wrap_html(&html)));

    let body = if inline.is_empty() {
        alternative
    } else {
        let mut related = MultiPart::related().multipart(alternative);
        for (cid, ct, bytes) in inline {
            let ct = ContentType::parse(&ct).unwrap_or(ContentType::parse("application/octet-stream").unwrap());
            related = related.singlepart(Attachment::new_inline(cid).body(bytes, ct));
        }
        related
    };

    let root = if attachments.is_empty() {
        body
    } else {
        let mut mixed = MultiPart::mixed().multipart(body);
        for a in attachments {
            let ct = ContentType::parse(&a.content_type)
                .unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap());
            mixed = mixed.singlepart(Attachment::new(a.name.clone()).body(a.bytes.clone(), ct));
        }
        mixed
    };

    b.multipart(root).map_err(AppError::from)
}

pub fn new_message_id(from_email: &str) -> String {
    let domain = from_email.rsplit('@').next().filter(|d| !d.is_empty()).unwrap_or("mlv.local");
    format!("<{}@{}>", uuid::Uuid::new_v4(), domain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_resized_image_width() {
        let html = r#"<p>Plan:</p><img src="data:image/png;base64,iVBORw0KGgo=" width="240" style="width:240px;max-width:100%;height:auto;">"#;
        let (out, images) = extract_inline_images(html, "studiomlv.me");
        assert_eq!(images.len(), 1);
        assert!(out.contains("src=\"cid:"));
        assert!(out.contains("width=\"240\""));
        assert!(out.contains("width:240px"));
    }

    #[test]
    fn builds_unicode_message_with_attachment() {
        let req = ComposeRequest {
            account_id: "a".into(),
            to: vec![Recipient { name: Some("Marko Petrović".into()), email: "marko@example.com".into() }],
            subject: "Revidirani crteži — faza 2".into(),
            html: "<p>Zdravo <b>svima</b></p><img src=\"data:image/png;base64,iVBORw0KGgo=\">".into(),
            text: "Zdravo svima".into(),
            in_reply_to: Some("abc@example.com".into()),
            references: vec!["root@example.com".into(), "abc@example.com".into()],
            ..Default::default()
        };
        let from = mailbox(Some("Studio MLV"), "info@studiomlv.me").unwrap();
        let atts = vec![AttachmentData { name: "plan.dwg".into(), content_type: "application/acad".into(), bytes: b"ABC".to_vec() }];
        let msg = build_message(&req, from, Some("office@studiomlv.me"), &atts, false, &new_message_id("info@studiomlv.me")).unwrap();
        let raw = String::from_utf8(msg.formatted()).unwrap();
        assert!(raw.contains("In-Reply-To: <abc@example.com>"));
        assert!(raw.contains("multipart/related"));
        assert!(raw.contains("plan.dwg"));
        let parsed = crate::email::mime::parse_full(raw.as_bytes(), false).unwrap();
        assert_eq!(parsed.subject, "Revidirani crteži — faza 2");
        assert_eq!(parsed.to[0].name.as_deref(), Some("Marko Petrović"));
        assert_eq!(parsed.attachments.iter().filter(|a| !a.inline).count(), 1);
    }
}
