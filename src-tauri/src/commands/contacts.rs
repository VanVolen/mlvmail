//! Local address book with vCard 3/4 and CSV import/export. Roundcube
//! address books are not reachable over IMAP; export them from Roundcube as
//! vCard and import the file here (see docs/USER_GUIDE.md).

use std::sync::Arc;

use serde::Serialize;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use crate::database::contacts::{self, Contact};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

type S<'a> = State<'a, Arc<AppState>>;

#[tauri::command]
pub async fn list_contacts(state: S<'_>, query: Option<String>) -> AppResult<Vec<Contact>> {
    contacts::list(&state.db, query.as_deref()).await
}

#[tauri::command]
pub async fn save_contact(state: S<'_>, contact: Contact) -> AppResult<Contact> {
    let emails: Vec<String> = serde_json::from_str(&contact.emails_json)
        .map_err(|_| AppError::InvalidInput("Invalid email list".into()))?;
    if contact.name.trim().is_empty() && emails.is_empty() {
        return Err(AppError::InvalidInput("Enter a name or an email address".into()));
    }
    contacts::upsert(&state.db, &contact).await
}

#[tauri::command]
pub async fn delete_contact(state: S<'_>, id: String) -> AppResult<()> {
    contacts::delete(&state.db, &id).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported: usize,
    pub skipped: usize,
}

fn unescape_vcard(v: &str) -> String {
    v.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")
}

fn escape_vcard(v: &str) -> String {
    v.replace('\\', "\\\\").replace(',', "\\,").replace(';', "\\;").replace('\n', "\\n")
}

pub fn parse_vcards(text: &str) -> Vec<Contact> {
    // Unfold continuation lines first (RFC 6350 §3.2).
    let unfolded = text.replace("\r\n ", "").replace("\r\n\t", "").replace("\n ", "").replace("\n\t", "");
    let mut out = Vec::new();
    let mut cur: Option<(String, Vec<String>, Option<String>, Option<String>, Option<String>)> = None;
    for line in unfolded.lines() {
        let line = line.trim_end();
        let upper = line.to_ascii_uppercase();
        if upper == "BEGIN:VCARD" {
            cur = Some((String::new(), vec![], None, None, None));
            continue;
        }
        if upper == "END:VCARD" {
            if let Some((name, emails, org, phone, notes)) = cur.take() {
                out.push(Contact {
                    id: String::new(),
                    name,
                    emails_json: serde_json::to_string(&emails).unwrap_or_else(|_| "[]".into()),
                    organization: org,
                    phone,
                    notes,
                    created_at: 0,
                    updated_at: 0,
                });
            }
            continue;
        }
        let Some(c) = cur.as_mut() else { continue };
        let Some((key, value)) = line.split_once(':') else { continue };
        let prop = key.split(';').next().unwrap_or("").to_ascii_uppercase();
        let prop = prop.rsplit('.').next().unwrap_or("").to_string();
        let value = unescape_vcard(value.trim());
        match prop.as_str() {
            "FN" => c.0 = value,
            "N" if c.0.is_empty() => {
                let parts: Vec<&str> = value.split(';').collect();
                c.0 = format!("{} {}", parts.get(1).unwrap_or(&""), parts.first().unwrap_or(&"")).trim().to_string();
            }
            "EMAIL" if value.contains('@') => c.1.push(value),
            "ORG" => c.2 = Some(value.split(';').next().unwrap_or("").to_string()).filter(|s| !s.is_empty()),
            "TEL" if c.3.is_none() => c.3 = Some(value),
            "NOTE" => c.4 = Some(value),
            _ => {}
        }
    }
    out
}

fn split_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' if quoted && chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' | ';' if !quoted => fields.push(std::mem::take(&mut cur)),
            c => cur.push(c),
        }
    }
    fields.push(cur);
    fields.into_iter().map(|f| f.trim().to_string()).collect()
}

pub fn parse_csv(text: &str) -> Vec<Contact> {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let Some(header) = lines.next() else { return vec![] };
    let cols: Vec<String> = split_csv_line(header).into_iter().map(|c| c.to_lowercase()).collect();
    let find = |names: &[&str]| cols.iter().position(|c| names.iter().any(|n| c == n || c.contains(n)));
    let name_i = cols.iter().position(|c| matches!(c.as_str(), "name" | "display name" | "full name" | "ime"));
    let first_i = find(&["first name", "given"]);
    let last_i = find(&["last name", "surname", "family"]);
    let email_i = find(&["e-mail", "email"]);
    let org_i = find(&["organization", "company", "firma"]);
    let phone_i = find(&["phone", "mobile", "telefon"]);
    let mut out = Vec::new();
    for line in lines {
        let f = split_csv_line(line);
        let get = |i: Option<usize>| i.and_then(|i| f.get(i)).cloned().filter(|s| !s.is_empty());
        let email = get(email_i).filter(|e| e.contains('@'));
        let name = get(name_i).unwrap_or_else(|| {
            format!("{} {}", get(first_i).unwrap_or_default(), get(last_i).unwrap_or_default()).trim().to_string()
        });
        if email.is_none() && name.is_empty() {
            continue;
        }
        out.push(Contact {
            id: String::new(),
            name,
            emails_json: serde_json::to_string(&email.into_iter().collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into()),
            organization: get(org_i),
            phone: get(phone_i),
            notes: None,
            created_at: 0,
            updated_at: 0,
        });
    }
    out
}

#[tauri::command]
pub async fn import_contacts(state: S<'_>) -> AppResult<Option<ImportResult>> {
    let app = state.app.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().add_filter("Contacts", &["vcf", "vcard", "csv"]).blocking_pick_file()
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?;
    let Some(path) = path.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let bytes = tokio::fs::read(&path).await?;
    let text = String::from_utf8_lossy(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes)).into_owned();
    let is_csv = path.extension().map(|e| e.eq_ignore_ascii_case("csv")).unwrap_or(false);
    let parsed = if is_csv { parse_csv(&text) } else { parse_vcards(&text) };

    let existing: std::collections::HashSet<String> = contacts::list(&state.db, None)
        .await?
        .iter()
        .flat_map(|c| c.emails())
        .map(|e| e.to_lowercase())
        .collect();
    let (mut imported, mut skipped) = (0, 0);
    for c in parsed {
        let dup = c.emails().iter().any(|e| existing.contains(&e.to_lowercase()));
        if dup {
            skipped += 1;
            continue;
        }
        contacts::upsert(&state.db, &c).await?;
        imported += 1;
    }
    Ok(Some(ImportResult { imported, skipped }))
}

#[tauri::command]
pub async fn export_contacts(state: S<'_>, format: String) -> AppResult<Option<String>> {
    let list = contacts::list(&state.db, None).await?;
    let (content, ext) = if format == "csv" {
        let mut s = String::from("Name,Email,Organization,Phone\r\n");
        let q = |v: &str| format!("\"{}\"", v.replace('"', "\"\""));
        for c in &list {
            s.push_str(&format!(
                "{},{},{},{}\r\n",
                q(&c.name),
                q(&c.emails().join(" ")),
                q(c.organization.as_deref().unwrap_or("")),
                q(c.phone.as_deref().unwrap_or(""))
            ));
        }
        (s, "csv")
    } else {
        let mut s = String::new();
        for c in &list {
            s.push_str("BEGIN:VCARD\r\nVERSION:3.0\r\n");
            s.push_str(&format!("FN:{}\r\n", escape_vcard(&c.name)));
            for e in c.emails() {
                s.push_str(&format!("EMAIL;TYPE=INTERNET:{e}\r\n"));
            }
            if let Some(o) = &c.organization {
                s.push_str(&format!("ORG:{}\r\n", escape_vcard(o)));
            }
            if let Some(p) = &c.phone {
                s.push_str(&format!("TEL:{}\r\n", escape_vcard(p)));
            }
            if let Some(n) = &c.notes {
                s.push_str(&format!("NOTE:{}\r\n", escape_vcard(n)));
            }
            s.push_str("END:VCARD\r\n");
        }
        (s, "vcf")
    };
    let app = state.app.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_file_name(format!("MLV Mail contacts.{ext}"))
            .add_filter(ext.to_uppercase(), &[ext])
            .blocking_save_file()
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?;
    let Some(path) = path.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    tokio::fs::write(&path, content).await?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_roundcube_vcard_export() {
        let v = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Petrović;Marko;;;\r\nFN:Marko Petrović\r\nEMAIL;type=INTERNET;type=HOME:marko@example.com\r\nORG:Studio\\, MLV\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;Jane;;;\r\nEMAIL:jane@example.com\r\nEND:VCARD\r\n";
        let c = parse_vcards(v);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].name, "Marko Petrović");
        assert_eq!(c[0].organization.as_deref(), Some("Studio, MLV"));
        assert_eq!(c[1].name, "Jane Doe");
        assert_eq!(c[1].emails(), vec!["jane@example.com"]);
    }

    #[test]
    fn parses_csv() {
        let csv = "First Name,Last Name,E-mail Address,Company\r\nAna,Jović,ana@example.com,\"Biro, d.o.o.\"\r\n";
        let c = parse_csv(csv);
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].name, "Ana Jović");
        assert_eq!(c[0].organization.as_deref(), Some("Biro, d.o.o."));
    }
}
