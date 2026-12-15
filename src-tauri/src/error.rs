//! Application-wide error type. Errors are serialized to the frontend as
//! `{ code, message }` so the UI can react to categories (auth, offline, ...)
//! without parsing strings. Messages never include credentials.

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Authentication failed: {0}")]
    Auth(String),
    #[error("Secure connection failed: {0}")]
    Tls(String),
    #[error("Network error: {0}")]
    Network(String),
    #[error("Mail server error: {0}")]
    Imap(String),
    #[error("SMTP error: {0}")]
    Smtp(String),
    #[error("Local database error: {0}")]
    Database(String),
    #[error("Credential store error: {0}")]
    Credentials(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    InvalidInput(String),
    #[error("Not available offline: {0}")]
    Offline(String),
    #[error("Operation cancelled")]
    Cancelled,
    #[error("File error: {0}")]
    Io(String),
    #[error("{0}")]
    Other(String),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Auth(_) => "auth",
            AppError::Tls(_) => "tls",
            AppError::Network(_) => "network",
            AppError::Imap(_) => "imap",
            AppError::Smtp(_) => "smtp",
            AppError::Database(_) => "database",
            AppError::Credentials(_) => "credentials",
            AppError::NotFound(_) => "not_found",
            AppError::InvalidInput(_) => "invalid_input",
            AppError::Offline(_) => "offline",
            AppError::Cancelled => "cancelled",
            AppError::Io(_) => "io",
            AppError::Other(_) => "other",
        }
    }

    /// True when the underlying connection should be discarded and re-established.
    pub fn is_connection_error(&self) -> bool {
        matches!(self, AppError::Network(_) | AppError::Tls(_) | AppError::Offline(_))
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("code", self.code())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        match e {
            sqlx::Error::RowNotFound => AppError::NotFound("Record not found".into()),
            other => AppError::Database(other.to_string()),
        }
    }
}

impl From<sqlx::migrate::MigrateError> for AppError {
    fn from(e: sqlx::migrate::MigrateError) -> Self {
        AppError::Database(e.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Io(e.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::Other(format!("Serialization error: {e}"))
    }
}

impl From<keyring::Error> for AppError {
    fn from(e: keyring::Error) -> Self {
        match e {
            keyring::Error::NoEntry => {
                AppError::Credentials("No saved password for this account. Please re-enter it.".into())
            }
            other => AppError::Credentials(other.to_string()),
        }
    }
}

impl From<native_tls::Error> for AppError {
    fn from(e: native_tls::Error) -> Self {
        AppError::Tls(format!(
            "{e}. The server certificate could not be verified; check the hostname matches the certificate."
        ))
    }
}

impl From<async_imap::error::Error> for AppError {
    fn from(e: async_imap::error::Error) -> Self {
        use async_imap::error::Error as E;
        match e {
            E::Io(io) => AppError::Network(io.to_string()),
            E::ConnectionLost => AppError::Network("Connection to the mail server was lost".into()),
            E::No(msg) => AppError::Imap(msg),
            E::Bad(msg) => AppError::Imap(format!("Server rejected command: {msg}")),
            other => AppError::Imap(other.to_string()),
        }
    }
}

impl From<lettre::transport::smtp::Error> for AppError {
    fn from(e: lettre::transport::smtp::Error) -> Self {
        AppError::Smtp(e.to_string())
    }
}

impl From<lettre::error::Error> for AppError {
    fn from(e: lettre::error::Error) -> Self {
        AppError::InvalidInput(format!("Could not build message: {e}"))
    }
}

impl From<lettre::address::AddressError> for AppError {
    fn from(e: lettre::address::AddressError) -> Self {
        AppError::InvalidInput(format!("Invalid email address: {e}"))
    }
}

impl From<tokio::time::error::Elapsed> for AppError {
    fn from(_: tokio::time::error::Elapsed) -> Self {
        AppError::Network("The server did not respond in time".into())
    }
}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        AppError::Other(e.to_string())
    }
}
