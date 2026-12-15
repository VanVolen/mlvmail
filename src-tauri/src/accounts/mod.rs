//! Account setup helpers: safe automatic configuration discovery and
//! connection testing. Discovery only ever proposes TLS/STARTTLS settings,
//! only fetches configuration over HTTPS with certificate validation, and
//! the user always confirms the result in the setup wizard.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;
use tokio::time::timeout;
use zeroize::Zeroizing;

use crate::database::accounts::Account;
use crate::email::imap::{self, ImapParams, Security};
use crate::email::smtp;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    pub imap_host: String,
    pub imap_port: u16,
    pub imap_security: String,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_security: String,
    /// "email" when the username is the full address, "local" for the local part.
    pub username_style: String,
    /// autoconfig | ispdb | probe
    pub source: String,
}

fn domain_of(email: &str) -> AppResult<String> {
    let domain = email
        .trim()
        .rsplit_once('@')
        .map(|(_, d)| d.to_ascii_lowercase())
        .filter(|d| d.contains('.') && d.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-'))
        .ok_or_else(|| AppError::InvalidInput("Enter a valid email address".into()))?;
    Ok(domain)
}

pub async fn discover(email: &str) -> AppResult<Option<ServerConfig>> {
    let domain = domain_of(email)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|e| AppError::Network(e.to_string()))?;

    let urls = [
        (format!("https://autoconfig.{domain}/mail/config-v1.1.xml"), "autoconfig"),
        (format!("https://{domain}/.well-known/autoconfig/mail/config-v1.1.xml"), "autoconfig"),
        (format!("https://autoconfig.thunderbird.net/v1.1/{domain}"), "ispdb"),
    ];
    for (url, source) in urls {
        let Ok(resp) = client.get(&url).send().await else { continue };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = resp.text().await else { continue };
        if let Some(mut cfg) = parse_autoconfig(&body) {
            cfg.source = source.into();
            tracing::info!(source, "mail settings discovered");
            return Ok(Some(cfg));
        }
    }

    // Probe common hostnames; accept only those presenting a valid certificate.
    let imap_candidates = [format!("mail.{domain}"), format!("imap.{domain}"), domain.clone()];
    let smtp_candidates = [format!("mail.{domain}"), format!("smtp.{domain}"), domain.clone()];
    let mut imap_host = None;
    for h in &imap_candidates {
        if tls_ok(h, 993).await {
            imap_host = Some(h.clone());
            break;
        }
    }
    let Some(imap_host) = imap_host else { return Ok(None) };
    let mut smtp = None;
    for h in &smtp_candidates {
        if tls_ok(h, 465).await {
            smtp = Some((h.clone(), 465u16, "tls"));
            break;
        }
    }
    let (smtp_host, smtp_port, smtp_security) = smtp.unwrap_or((imap_host.clone(), 587, "starttls"));
    Ok(Some(ServerConfig {
        imap_host,
        imap_port: 993,
        imap_security: "tls".into(),
        smtp_host,
        smtp_port,
        smtp_security: smtp_security.into(),
        username_style: "email".into(),
        source: "probe".into(),
    }))
}

async fn tls_ok(host: &str, port: u16) -> bool {
    let attempt = async {
        let tcp = TcpStream::connect((host, port)).await.ok()?;
        let connector = tokio_native_tls::TlsConnector::from(native_tls::TlsConnector::new().ok()?);
        connector.connect(host, tcp).await.ok()
    };
    matches!(timeout(Duration::from_secs(6), attempt).await, Ok(Some(_)))
}

fn parse_autoconfig(xml: &str) -> Option<ServerConfig> {
    let doc = roxmltree::Document::parse(xml).ok()?;
    let text = |node: roxmltree::Node, tag: &str| {
        node.children().find(|c| c.has_tag_name(tag)).and_then(|c| c.text()).map(|t| t.trim().to_string())
    };
    let security = |s: Option<String>| match s.as_deref().map(str::to_ascii_uppercase).as_deref() {
        Some("SSL") | Some("TLS") => Some("tls"),
        Some("STARTTLS") => Some("starttls"),
        _ => None, // plain text is never accepted
    };

    let mut imap = None;
    let mut username_style = "email".to_string();
    for n in doc.descendants().filter(|n| n.has_tag_name("incomingServer") && n.attribute("type") == Some("imap")) {
        if let (Some(host), Some(port), Some(sec)) = (
            text(n, "hostname"),
            text(n, "port").and_then(|p| p.parse::<u16>().ok()),
            security(text(n, "socketType")),
        ) {
            if text(n, "username").as_deref() == Some("%EMAILLOCALPART%") {
                username_style = "local".into();
            }
            imap = Some((host, port, sec));
            if sec == "tls" {
                break;
            }
        }
    }
    let mut smtp = None;
    for n in doc.descendants().filter(|n| n.has_tag_name("outgoingServer") && n.attribute("type") == Some("smtp")) {
        if let (Some(host), Some(port), Some(sec)) = (
            text(n, "hostname"),
            text(n, "port").and_then(|p| p.parse::<u16>().ok()),
            security(text(n, "socketType")),
        ) {
            smtp = Some((host, port, sec));
            if sec == "tls" {
                break;
            }
        }
    }
    let (ih, ip, is) = imap?;
    let (sh, sp, ss) = smtp?;
    Some(ServerConfig {
        imap_host: ih,
        imap_port: ip,
        imap_security: is.into(),
        smtp_host: sh,
        smtp_port: sp,
        smtp_security: ss.into(),
        username_style,
        source: String::new(),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    pub imap_ok: bool,
    pub imap_error: Option<String>,
    pub imap_error_code: Option<String>,
    pub folder_count: usize,
    pub capabilities: Option<imap::Caps>,
    pub smtp_ok: bool,
    pub smtp_error: Option<String>,
    pub smtp_error_code: Option<String>,
}

/// Tests IMAP login + folder discovery and SMTP authentication. Sends no mail.
pub async fn test_connection(account: &Account, imap_password: Zeroizing<String>, smtp_password: Zeroizing<String>) -> ConnectionTest {
    let mut result = ConnectionTest {
        imap_ok: false,
        imap_error: None,
        imap_error_code: None,
        folder_count: 0,
        capabilities: None,
        smtp_ok: false,
        smtp_error: None,
        smtp_error_code: None,
    };

    let imap_res: AppResult<(usize, imap::Caps)> = async {
        Security::parse(&account.imap_security)?;
        let params = ImapParams::from_account(account, imap_password)?;
        let (mut session, caps) = imap::connect(&params).await?;
        let folders = imap::discover_folders(&mut session).await?;
        let _ = imap::with_timeout(session.logout()).await;
        Ok((folders.len(), caps))
    }
    .await;
    match imap_res {
        Ok((n, caps)) => {
            result.imap_ok = true;
            result.folder_count = n;
            result.capabilities = Some(caps);
        }
        Err(e) => {
            result.imap_error_code = Some(e.code().into());
            result.imap_error = Some(e.to_string());
        }
    }

    let smtp_res: AppResult<()> = async {
        let t = smtp::transport(account, smtp_password)?;
        smtp::test(&t).await
    }
    .await;
    match smtp_res {
        Ok(()) => result.smtp_ok = true,
        Err(e) => {
            result.smtp_error_code = Some(e.code().into());
            result.smtp_error = Some(e.to_string());
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cpanel_style_autoconfig() {
        let xml = r#"<?xml version="1.0"?>
<clientConfig version="1.1"><emailProvider id="studiomlv.me">
  <incomingServer type="imap"><hostname>mail.studiomlv.me</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username></incomingServer>
  <incomingServer type="pop3"><hostname>mail.studiomlv.me</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
  <outgoingServer type="smtp"><hostname>mail.studiomlv.me</hostname><port>465</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username></outgoingServer>
</emailProvider></clientConfig>"#;
        let c = parse_autoconfig(xml).unwrap();
        assert_eq!(c.imap_host, "mail.studiomlv.me");
        assert_eq!(c.imap_port, 993);
        assert_eq!(c.imap_security, "tls");
        assert_eq!(c.smtp_port, 465);
        assert_eq!(c.username_style, "email");
    }

    #[test]
    fn rejects_plaintext_only_config() {
        let xml = r#"<clientConfig><emailProvider>
  <incomingServer type="imap"><hostname>h</hostname><port>143</port><socketType>plain</socketType></incomingServer>
  <outgoingServer type="smtp"><hostname>h</hostname><port>25</port><socketType>plain</socketType></outgoingServer>
</emailProvider></clientConfig>"#;
        assert!(parse_autoconfig(xml).is_none());
    }
}
