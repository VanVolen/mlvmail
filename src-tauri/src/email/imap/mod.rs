pub mod connect;
pub mod utf7;

use std::collections::HashSet;

use async_imap::types::NameAttribute;
use futures::TryStreamExt;

pub use connect::{connect, with_timeout, with_timeout_for, Caps, ImapParams, ImapSession, Security};

use crate::database::folders::DiscoveredFolder;
use crate::error::AppResult;

/// Lists all mailboxes, decoding names and detecting special-use roles.
pub async fn discover_folders(session: &mut ImapSession) -> AppResult<Vec<DiscoveredFolder>> {
    let names: Vec<_> = with_timeout(async { session.list(Some(""), Some("*")).await?.try_collect::<Vec<_>>().await }).await?;

    let subscribed: HashSet<String> = match with_timeout(async {
        session.lsub(Some(""), Some("*")).await?.try_collect::<Vec<_>>().await
    })
    .await
    {
        Ok(list) => list.iter().map(|n| n.name().to_string()).collect(),
        Err(_) => HashSet::new(),
    };
    let have_lsub = !subscribed.is_empty();

    let mut out = Vec::with_capacity(names.len());
    for n in &names {
        let raw = n.name().to_string();
        let delimiter = n.delimiter().map(str::to_string);
        let decoded = utf7::decode(&raw);
        let display_name = match &delimiter {
            Some(d) if !d.is_empty() => decoded.rsplit(d.as_str()).next().unwrap_or(&decoded).to_string(),
            _ => decoded.clone(),
        };
        let selectable = !n.attributes().iter().any(|a| matches!(a, NameAttribute::NoSelect));
        let role = role_from_attributes(n.attributes()).or_else(|| role_from_name(&raw, delimiter.as_deref()));
        out.push(DiscoveredFolder {
            subscribed: !have_lsub || subscribed.contains(&raw) || raw.eq_ignore_ascii_case("INBOX"),
            name: raw,
            display_name: if role.as_deref() == Some("inbox") { "Inbox".into() } else { display_name },
            path_display: decoded,
            delimiter,
            role,
            selectable,
        });
    }

    // Only one folder per role: prefer the one flagged by SPECIAL-USE, i.e. the first assigned.
    let mut taken = HashSet::new();
    for f in out.iter_mut() {
        if let Some(r) = f.role.clone() {
            if !taken.insert(r) {
                f.role = None;
            }
        }
    }
    Ok(out)
}

fn role_from_attributes(attrs: &[NameAttribute<'_>]) -> Option<String> {
    for a in attrs {
        let role = match a {
            NameAttribute::Sent => "sent",
            NameAttribute::Drafts => "drafts",
            NameAttribute::Trash => "trash",
            NameAttribute::Junk => "junk",
            NameAttribute::Archive => "archive",
            NameAttribute::Extension(ext) => match ext.to_ascii_lowercase().as_str() {
                "\\sent" => "sent",
                "\\drafts" => "drafts",
                "\\trash" => "trash",
                "\\junk" | "\\spam" => "junk",
                "\\archive" => "archive",
                _ => continue,
            },
            _ => continue,
        };
        return Some(role.to_string());
    }
    None
}

/// Heuristic mapping for servers without SPECIAL-USE (common on cPanel/Dovecot,
/// where folders are typically `INBOX.Sent`, `INBOX.Drafts`, ...).
pub fn role_from_name(raw: &str, delimiter: Option<&str>) -> Option<String> {
    if raw.eq_ignore_ascii_case("INBOX") {
        return Some("inbox".into());
    }
    let decoded = utf7::decode(raw);
    let leaf = match delimiter {
        Some(d) if !d.is_empty() => decoded.rsplit(d).next().unwrap_or(&decoded),
        _ => decoded.as_str(),
    };
    // Only top-level or direct INBOX children are considered special.
    let depth = match delimiter {
        Some(d) if !d.is_empty() => decoded.matches(d).count(),
        _ => 0,
    };
    let parent_is_inbox = decoded.to_ascii_uppercase().starts_with("INBOX");
    if depth > 1 || (depth == 1 && !parent_is_inbox) {
        return None;
    }
    let l = leaf.to_lowercase();
    let role = match l.as_str() {
        "sent" | "sent items" | "sent messages" | "sent mail" | "poslato" | "poslano" | "poslate" | "poslata pošta" => "sent",
        "drafts" | "draft" | "nacrti" | "skice" => "drafts",
        "trash" | "deleted" | "deleted items" | "deleted messages" | "bin" | "otpad" | "smeće" | "kanta" => "trash",
        "junk" | "spam" | "junk e-mail" | "junk email" | "bulk mail" | "neželjena pošta" => "junk",
        "archive" | "archives" | "arhiva" => "archive",
        _ => return None,
    };
    Some(role.into())
}

#[cfg(test)]
mod tests {
    use super::role_from_name;

    #[test]
    fn cpanel_style_names() {
        assert_eq!(role_from_name("INBOX", Some(".")).as_deref(), Some("inbox"));
        assert_eq!(role_from_name("INBOX.Sent", Some(".")).as_deref(), Some("sent"));
        assert_eq!(role_from_name("INBOX.Trash", Some(".")).as_deref(), Some("trash"));
        assert_eq!(role_from_name("INBOX.spam", Some(".")).as_deref(), Some("junk"));
        assert_eq!(role_from_name("Sent", Some("/")).as_deref(), Some("sent"));
        assert_eq!(role_from_name("INBOX.Projects.Sent", Some(".")), None);
        assert_eq!(role_from_name("Projects/Drafts", Some("/")), None);
    }
}
