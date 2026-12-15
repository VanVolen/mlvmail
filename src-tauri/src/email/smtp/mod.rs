//! SMTP submission via lettre. TLS is mandatory (implicit TLS on 465 or
//! required STARTTLS on 587); certificates are verified.

use std::time::Duration;

use lettre::address::Envelope;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Tokio1Executor};
use zeroize::Zeroizing;

use crate::database::accounts::Account;
use crate::email::imap::Security;
use crate::error::{AppError, AppResult};

pub type Transport = AsyncSmtpTransport<Tokio1Executor>;

pub fn transport(a: &Account, password: Zeroizing<String>) -> AppResult<Transport> {
    let host = a.smtp_host.trim();
    let port = u16::try_from(a.smtp_port).map_err(|_| AppError::InvalidInput("Invalid SMTP port".into()))?;
    let builder = match Security::parse(&a.smtp_security)? {
        Security::Tls => Transport::relay(host),
        Security::StartTls => Transport::starttls_relay(host),
    }
    .map_err(|e| AppError::Smtp(format!("Invalid SMTP configuration: {e}")))?;
    Ok(builder
        .port(port)
        .credentials(Credentials::new(a.smtp_username.clone(), password.to_string()))
        .timeout(Some(Duration::from_secs(60)))
        .build())
}

/// Connects, negotiates TLS and authenticates without sending anything.
pub async fn test(t: &Transport) -> AppResult<()> {
    match t.test_connection().await {
        Ok(true) => Ok(()),
        Ok(false) => Err(AppError::Smtp("The SMTP server did not accept the connection".into())),
        Err(e) => Err(classify_connect_error(e)),
    }
}

fn classify_connect_error(e: lettre::transport::smtp::Error) -> AppError {
    let msg = e.to_string();
    let lower = msg.to_lowercase();
    if lower.contains("authentication") || lower.contains("535") || lower.contains("credentials") {
        AppError::Auth(format!("SMTP login failed: {msg}"))
    } else if e.is_tls() || lower.contains("certificate") {
        AppError::Tls(msg)
    } else if e.is_permanent() || e.is_transient() {
        AppError::Smtp(msg)
    } else {
        AppError::Network(format!("Could not reach the SMTP server: {msg}"))
    }
}

pub enum SendOutcome {
    /// Server returned 250 for the message data.
    Accepted,
    /// Server explicitly rejected the message, or we never got as far as
    /// transmitting it. Safe to fix and retry.
    Rejected(String),
    /// The connection failed while the transaction may have been in progress.
    /// Never retried automatically, to avoid duplicates.
    Unknown(String),
}

pub async fn send_raw(t: &Transport, envelope: &Envelope, raw: &[u8]) -> SendOutcome {
    // Establish (and authenticate) first, so failures here are known to be pre-transmission.
    if let Err(e) = t.test_connection().await {
        return SendOutcome::Rejected(classify_connect_error(e).to_string());
    }
    match t.send_raw(envelope, raw).await {
        Ok(_) => SendOutcome::Accepted,
        Err(e) if e.is_permanent() || e.is_transient() => SendOutcome::Rejected(format!("The server rejected the message: {e}")),
        Err(e) if e.is_tls() => SendOutcome::Rejected(format!("Secure connection failed: {e}")),
        Err(e) => SendOutcome::Unknown(format!(
            "The connection failed during sending ({e}). The message may or may not have been delivered."
        )),
    }
}
