//! Establishes authenticated IMAP sessions. TLS is always negotiated before
//! credentials are sent (implicit TLS on 993, or mandatory STARTTLS);
//! certificates and hostnames are validated by the Windows TLS stack and
//! there is no option to disable verification.

use std::time::Duration;

use async_imap::types::Capabilities;
use async_imap::Client;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_native_tls::{TlsConnector, TlsStream};
use zeroize::Zeroizing;

use crate::database::accounts::Account;
use crate::error::{AppError, AppResult};

pub type ImapStream = TlsStream<TcpStream>;
pub type ImapSession = async_imap::Session<ImapStream>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Security {
    Tls,
    StartTls,
}

impl Security {
    pub fn parse(s: &str) -> AppResult<Self> {
        match s {
            "tls" | "ssl" => Ok(Security::Tls),
            "starttls" => Ok(Security::StartTls),
            other => Err(AppError::InvalidInput(format!(
                "Unsupported connection security '{other}'. Unencrypted connections are not allowed."
            ))),
        }
    }
}

pub struct ImapParams {
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub username: String,
    pub password: Zeroizing<String>,
}

impl ImapParams {
    pub fn from_account(a: &Account, password: Zeroizing<String>) -> AppResult<Self> {
        Ok(Self {
            host: a.imap_host.trim().to_string(),
            port: u16::try_from(a.imap_port).map_err(|_| AppError::InvalidInput("Invalid IMAP port".into()))?,
            security: Security::parse(&a.imap_security)?,
            username: a.imap_username.clone(),
            password,
        })
    }
}

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caps {
    pub idle: bool,
    pub r#move: bool,
    pub uidplus: bool,
    pub condstore: bool,
    pub qresync: bool,
    pub special_use: bool,
    /// Non-synchronizing literals (RFC 7888): lets 8-bit search text be sent safely.
    pub literal_plus: bool,
}

impl Caps {
    pub fn from(c: &Capabilities) -> Self {
        Caps {
            idle: c.has_str("IDLE"),
            r#move: c.has_str("MOVE"),
            uidplus: c.has_str("UIDPLUS"),
            condstore: c.has_str("CONDSTORE") || c.has_str("QRESYNC"),
            qresync: c.has_str("QRESYNC"),
            special_use: c.has_str("SPECIAL-USE"),
            literal_plus: c.has_str("LITERAL+") || c.has_str("LITERAL-"),
        }
    }
}

fn tls_connector() -> AppResult<TlsConnector> {
    let inner = native_tls::TlsConnector::builder()
        .min_protocol_version(Some(native_tls::Protocol::Tlsv12))
        .build()?;
    Ok(TlsConnector::from(inner))
}

async fn tcp(host: &str, port: u16) -> AppResult<TcpStream> {
    let stream = timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port)))
        .await?
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound || e.to_string().contains("No such host") {
                AppError::Network(format!("Could not resolve '{host}'. Check the server name."))
            } else {
                AppError::Network(format!("Could not connect to {host}:{port}: {e}"))
            }
        })?;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

async fn read_greeting<T>(client: &mut Client<T>) -> AppResult<()>
where
    T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + std::fmt::Debug + Send,
{
    match timeout(CONNECT_TIMEOUT, client.read_response()).await? {
        Some(Ok(_)) => Ok(()),
        Some(Err(e)) => Err(AppError::Network(format!("Invalid server greeting: {e}"))),
        None => Err(AppError::Network("Server closed the connection".into())),
    }
}

/// Connect, secure and authenticate. Returns the session and its capabilities.
pub async fn connect(p: &ImapParams) -> AppResult<(ImapSession, Caps)> {
    let tls = tls_connector()?;
    let stream = tcp(&p.host, p.port).await?;

    let client = match p.security {
        Security::Tls => {
            let tls_stream = timeout(CONNECT_TIMEOUT, tls.connect(&p.host, stream)).await??;
            let mut client = Client::new(tls_stream);
            read_greeting(&mut client).await?;
            client
        }
        Security::StartTls => {
            let mut plain = Client::new(stream);
            read_greeting(&mut plain).await?;
            timeout(COMMAND_TIMEOUT, plain.run_command_and_check_ok("STARTTLS", None))
                .await?
                .map_err(|e| AppError::Tls(format!("Server refused STARTTLS ({e}); refusing to continue unencrypted")))?;
            let raw = plain.into_inner();
            let tls_stream = timeout(CONNECT_TIMEOUT, tls.connect(&p.host, raw)).await??;
            Client::new(tls_stream)
        }
    };

    let mut session = match timeout(COMMAND_TIMEOUT, client.login(&p.username, p.password.as_str())).await? {
        Ok(s) => s,
        Err((e, _)) => {
            return Err(match e {
                async_imap::error::Error::No(msg) | async_imap::error::Error::Bad(msg) => AppError::Auth(format!(
                    "The server rejected the username or password ({}).",
                    msg.trim()
                )),
                other => other.into(),
            })
        }
    };

    let caps = timeout(COMMAND_TIMEOUT, session.capabilities()).await??;
    Ok((session, Caps::from(&caps)))
}

/// Applies a timeout to an IMAP future and converts errors.
pub async fn with_timeout<T, F>(fut: F) -> AppResult<T>
where
    F: std::future::Future<Output = Result<T, async_imap::error::Error>>,
{
    Ok(timeout(COMMAND_TIMEOUT, fut).await??)
}

/// Like `with_timeout`, with a caller-chosen limit (slow server-side searches).
pub async fn with_timeout_for<T, F>(limit: Duration, fut: F) -> AppResult<T>
where
    F: std::future::Future<Output = Result<T, async_imap::error::Error>>,
{
    match timeout(limit, fut).await {
        Ok(r) => Ok(r?),
        Err(_) => Err(AppError::Imap("The server took too long to search".into())),
    }
}

/// Quote a mailbox name for commands where async-imap does not quote for us.
pub fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\""))
}
