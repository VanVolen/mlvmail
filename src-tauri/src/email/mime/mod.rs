//! MIME parsing (mail-parser) and message construction (lettre).

pub mod build;
pub mod chat;
pub mod sanitize;

use std::collections::HashMap;

use base64::Engine;
use mail_parser::{Address, MessageParser, MimeHeaders};
use serde::{Deserialize, Serialize};

use crate::email::attachments::is_dangerous_filename;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmailAddress {
    pub name: Option<String>,
    pub email: String,
}

pub fn addresses(a: Option<&Address<'_>>) -> Vec<EmailAddress> {
    let Some(a) = a else { return vec![] };
    a.iter()
        .filter_map(|addr| {
            let email = addr.address()?.trim().to_string();
            if email.is_empty() {
                return None;
            }
            let name = addr.name().map(|n| n.trim().to_string()).filter(|n| !n.is_empty() && n != &email);
            Some(EmailAddress { name, email })
        })
        .collect()
}

fn header_ids(v: &mail_parser::HeaderValue<'_>) -> Vec<String> {
    match v.as_text_list() {
        Some(list) => list.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
        None => v.as_text().map(|s| vec![s.trim().to_string()]).unwrap_or_default(),
    }
}

/// Header-level data extracted during sync.
pub struct HeaderInfo {
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub subject: String,
    pub from: Option<EmailAddress>,
    pub to: Vec<EmailAddress>,
    pub cc: Vec<EmailAddress>,
    pub bcc: Vec<EmailAddress>,
    pub date: Option<i64>,
    pub preview: String,
}

/// Parses headers plus (optionally truncated) body text fetched during sync.
pub fn parse_summary(header: &[u8], text: Option<&[u8]>) -> HeaderInfo {
    let mut buf = Vec::with_capacity(header.len() + text.map_or(0, <[u8]>::len) + 2);
    buf.extend_from_slice(header);
    if let Some(t) = text {
        if !header.ends_with(b"\r\n\r\n") && !header.ends_with(b"\n\n") {
            buf.extend_from_slice(b"\r\n");
        }
        buf.extend_from_slice(t);
    }
    let Some(msg) = MessageParser::default().parse(&buf) else {
        return HeaderInfo {
            message_id: None,
            in_reply_to: None,
            references: vec![],
            subject: String::new(),
            from: None,
            to: vec![],
            cc: vec![],
            bcc: vec![],
            date: None,
            preview: String::new(),
        };
    };
    let preview = if text.is_some() {
        msg.body_preview(400).map(|p| collapse_whitespace(&p, 220)).unwrap_or_default()
    } else {
        String::new()
    };
    HeaderInfo {
        message_id: msg.message_id().map(str::to_string),
        in_reply_to: header_ids(msg.in_reply_to()).into_iter().next(),
        references: header_ids(msg.references()),
        subject: msg.subject().unwrap_or("").trim().to_string(),
        from: addresses(msg.from()).into_iter().next(),
        to: addresses(msg.to()),
        cc: addresses(msg.cc()),
        bcc: addresses(msg.bcc()),
        date: msg.date().map(|d| d.to_timestamp()),
        preview,
    }
}

pub fn collapse_whitespace(s: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(s.len().min(max_chars * 4));
    let mut last_space = true;
    let mut n = 0;
    for ch in s.chars() {
        if n >= max_chars {
            break;
        }
        if ch.is_whitespace() || ch == '\u{200c}' || ch == '\u{a0}' {
            if !last_space {
                out.push(' ');
                n += 1;
                last_space = true;
            }
        } else if !ch.is_control() {
            out.push(ch);
            n += 1;
            last_space = false;
        }
    }
    out.trim().to_string()
}

/// Decodes RFC 2047 encoded words in attachment names from BODYSTRUCTURE.
pub fn decode_mime_words(s: &str) -> String {
    if !s.contains("=?") {
        return s.to_string();
    }
    let fake = format!("Subject: {s}\r\n\r\n");
    MessageParser::default()
        .parse(fake.as_bytes())
        .and_then(|m| m.subject().map(str::to_string))
        .unwrap_or_else(|| s.to_string())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo {
    pub index: usize,
    pub filename: String,
    pub content_type: String,
    pub size: usize,
    pub content_id: Option<String>,
    pub inline: bool,
    pub dangerous: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedMessage {
    pub subject: String,
    pub from: Vec<EmailAddress>,
    pub to: Vec<EmailAddress>,
    pub cc: Vec<EmailAddress>,
    pub bcc: Vec<EmailAddress>,
    pub reply_to: Vec<EmailAddress>,
    pub date: Option<i64>,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub html: Option<String>,
    pub text: Option<String>,
    pub has_remote_content: bool,
    pub attachments: Vec<AttachmentInfo>,
    pub headers: Vec<(String, String)>,
}

const MAX_INLINE_IMAGE: usize = 8 * 1024 * 1024;

/// Fully parses a raw message for display. HTML is sanitized here.
pub fn parse_full(raw: &[u8], allow_remote: bool) -> Option<ParsedMessage> {
    let msg = MessageParser::default().parse(raw)?;

    // Inline parts referenced by Content-ID become data: URIs.
    let mut cid_map = HashMap::new();
    let mut attachments = Vec::new();
    let html_raw = msg.body_html(0).map(|h| h.into_owned());
    let html_lower = html_raw.as_deref().map(str::to_ascii_lowercase).unwrap_or_default();

    for (index, part) in msg.attachments().enumerate() {
        let content_type = part
            .content_type()
            .map(|ct| match ct.subtype() {
                Some(sub) => format!("{}/{}", ct.ctype(), sub),
                None => ct.ctype().to_string(),
            })
            .unwrap_or_else(|| "application/octet-stream".into())
            .to_ascii_lowercase();
        let content_id = part.content_id().map(|c| c.trim_matches(|ch| ch == '<' || ch == '>').to_string());
        let is_message = part.is_message();
        let filename = part
            .attachment_name()
            .map(str::to_string)
            .or_else(|| {
                if is_message {
                    part.message().and_then(|m| m.subject()).map(|s| format!("{s}.eml"))
                } else {
                    None
                }
            })
            .unwrap_or_else(|| default_name(&content_type, index));
        let bytes = part.contents();
        let referenced = content_id
            .as_ref()
            .map(|cid| html_lower.contains(&format!("cid:{}", cid.to_ascii_lowercase())))
            .unwrap_or(false);
        let inline = referenced && content_type.starts_with("image/");
        if inline && bytes.len() <= MAX_INLINE_IMAGE {
            if let Some(cid) = &content_id {
                let data = base64::engine::general_purpose::STANDARD.encode(bytes);
                cid_map.insert(cid.clone(), format!("data:{content_type};base64,{data}"));
            }
        }
        attachments.push(AttachmentInfo {
            index,
            dangerous: is_dangerous_filename(&filename),
            // Show the name it will be saved under (no hidden direction
            // characters that could disguise the real extension).
            filename: crate::email::attachments::sanitize_filename(&filename),
            content_type,
            size: if is_message { part.raw_len() } else { bytes.len() },
            content_id,
            inline,
        });
    }

    let (html, has_remote_content) = match &html_raw {
        Some(h) => {
            let s = sanitize::sanitize_email_html(h, &cid_map, allow_remote);
            (Some(s.html), s.has_remote_content)
        }
        None => (None, false),
    };

    let text = msg.body_text(0).map(|t| t.into_owned());

    let headers = msg
        .headers_raw()
        .map(|(k, v)| (k.to_string(), v.trim().to_string()))
        .take(200)
        .collect();

    Some(ParsedMessage {
        subject: msg.subject().unwrap_or("").to_string(),
        from: addresses(msg.from()),
        to: addresses(msg.to()),
        cc: addresses(msg.cc()),
        bcc: addresses(msg.bcc()),
        reply_to: addresses(msg.reply_to()),
        date: msg.date().map(|d| d.to_timestamp()),
        message_id: msg.message_id().map(str::to_string),
        in_reply_to: header_ids(msg.in_reply_to()).into_iter().next(),
        references: header_ids(msg.references()),
        html,
        text,
        has_remote_content,
        attachments,
        headers,
    })
}

/// Returns (filename, content_type, bytes) for an attachment by index.
pub fn extract_attachment(raw: &[u8], index: usize) -> Option<(String, String, Vec<u8>)> {
    let msg = MessageParser::default().parse(raw)?;
    let part = msg.attachments().nth(index)?;
    let content_type = part
        .content_type()
        .map(|ct| match ct.subtype() {
            Some(sub) => format!("{}/{}", ct.ctype(), sub),
            None => ct.ctype().to_string(),
        })
        .unwrap_or_else(|| "application/octet-stream".into());
    let name = part.attachment_name().map(str::to_string).unwrap_or_else(|| default_name(&content_type, index));
    let bytes = if part.is_message() {
        raw.get(part.raw_body_offset()..part.raw_end_offset()).map(<[u8]>::to_vec).unwrap_or_else(|| part.contents().to_vec())
    } else {
        part.contents().to_vec()
    };
    Some((name, content_type, bytes))
}

/// Plain text used for local full-text search of cached bodies.
pub fn searchable_text(p: &ParsedMessage) -> String {
    let base = p.text.clone().unwrap_or_else(|| p.html.as_deref().map(html_to_text).unwrap_or_default());
    collapse_whitespace(&base, 20_000)
}

pub fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut in_tag = false;
    let mut tag = String::new();
    let mut skip_depth = 0usize;
    for ch in html.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let t = tag.trim().to_ascii_lowercase();
                let name: String = t.trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
                if matches!(name.as_str(), "style" | "script" | "head") {
                    if t.starts_with('/') {
                        skip_depth = skip_depth.saturating_sub(1);
                    } else {
                        skip_depth += 1;
                    }
                }
                if matches!(name.as_str(), "br" | "p" | "div" | "tr" | "li" | "h1" | "h2" | "h3" | "blockquote") {
                    out.push('\n');
                }
                tag.clear();
            } else {
                tag.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
        } else if skip_depth == 0 {
            out.push(ch);
        }
    }
    out.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

fn default_name(content_type: &str, index: usize) -> String {
    let ext = match content_type {
        "application/pdf" => "pdf",
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "text/plain" => "txt",
        "text/calendar" => "ics",
        "message/rfc822" => "eml",
        _ => "bin",
    };
    format!("attachment-{}.{}", index + 1, ext)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "From: =?UTF-8?Q?Marko_Petrovi=C4=87?= <marko@example.com>\r\n\
To: info@studiomlv.me\r\n\
Subject: =?UTF-8?Q?Revidirani_crte=C5=BEi?=\r\n\
Message-ID: <abc@example.com>\r\n\
References: <root@example.com> <mid@example.com>\r\n\
In-Reply-To: <mid@example.com>\r\n\
Date: Mon, 2 Nov 2026 10:00:00 +0100\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/mixed; boundary=\"b1\"\r\n\
\r\n\
--b1\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
Content-Transfer-Encoding: quoted-printable\r\n\
\r\n\
Hello, attached is the updated documentation.\r\n\
--b1\r\n\
Content-Type: application/acad; name=\"plan.dwg\"\r\n\
Content-Disposition: attachment; filename=\"plan.dwg\"\r\n\
Content-Transfer-Encoding: base64\r\n\
\r\n\
QUJD\r\n\
--b1--\r\n";

    #[test]
    fn parses_full_message() {
        let p = parse_full(SAMPLE.as_bytes(), false).unwrap();
        assert_eq!(p.subject, "Revidirani crteži");
        assert_eq!(p.from[0].name.as_deref(), Some("Marko Petrović"));
        assert_eq!(p.references, vec!["root@example.com", "mid@example.com"]);
        assert_eq!(p.attachments.len(), 1);
        assert_eq!(p.attachments[0].filename, "plan.dwg");
        assert_eq!(p.attachments[0].size, 3);
        let (name, _, bytes) = extract_attachment(SAMPLE.as_bytes(), 0).unwrap();
        assert_eq!(name, "plan.dwg");
        assert_eq!(bytes, b"ABC");
    }

    #[test]
    fn parses_summary_with_preview() {
        let (h, t) = SAMPLE.split_once("\r\n\r\n").unwrap();
        let info = parse_summary(format!("{h}\r\n\r\n").as_bytes(), Some(t.as_bytes()));
        assert_eq!(info.message_id.as_deref(), Some("abc@example.com"));
        assert_eq!(info.in_reply_to.as_deref(), Some("mid@example.com"));
        assert!(info.preview.starts_with("Hello, attached"));
    }

    #[test]
    fn decodes_encoded_words() {
        assert_eq!(decode_mime_words("=?UTF-8?B?xI1hc2EucGRm?="), "časa.pdf");
        assert_eq!(decode_mime_words("plain.pdf"), "plain.pdf");
    }
}
