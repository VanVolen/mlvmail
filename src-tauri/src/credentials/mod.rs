//! Password storage in Windows Credential Manager (generic credentials,
//! protected by DPAPI under the signed-in Windows user). Secrets are only
//! ever read by the Rust backend and never sent to the renderer.

use keyring::Entry;
use zeroize::Zeroizing;

use crate::error::AppResult;

const SERVICE: &str = "MLV Mail";

#[derive(Debug, Clone, Copy)]
pub enum Kind {
    Imap,
    Smtp,
}

fn entry(account_id: &str, kind: Kind) -> AppResult<Entry> {
    let user = match kind {
        Kind::Imap => format!("imap:{account_id}"),
        Kind::Smtp => format!("smtp:{account_id}"),
    };
    Ok(Entry::new(SERVICE, &user)?)
}

pub fn store(account_id: &str, kind: Kind, secret: &str) -> AppResult<()> {
    entry(account_id, kind)?.set_password(secret)?;
    Ok(())
}

pub fn load(account_id: &str, kind: Kind) -> AppResult<Zeroizing<String>> {
    Ok(Zeroizing::new(entry(account_id, kind)?.get_password()?))
}

/// SMTP password, falling back to the IMAP password when the account uses one password.
pub fn load_smtp(account_id: &str, separate: bool) -> AppResult<Zeroizing<String>> {
    if separate {
        load(account_id, Kind::Smtp)
    } else {
        load(account_id, Kind::Imap)
    }
}

pub fn remove_all(account_id: &str) {
    for kind in [Kind::Imap, Kind::Smtp] {
        if let Ok(e) = entry(account_id, kind) {
            match e.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(err) => tracing::warn!(error = %err, "could not delete stored credential"),
            }
        }
    }
}
