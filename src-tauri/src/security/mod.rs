//! Validation for anything that leaves the app: external links.

use crate::error::{AppError, AppResult};

/// Only web and mail links may be opened externally. `file:`, custom
/// protocols, `javascript:` etc. are refused.
pub fn validate_external_url(url: &str) -> AppResult<String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    let allowed = lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:");
    if !allowed || trimmed.len() > 8192 || trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::InvalidInput("This link type cannot be opened from MLV Mail".into()));
    }
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_web_and_mail() {
        assert!(validate_external_url("https://studiomlv.me").is_ok());
        assert!(validate_external_url("mailto:info@studiomlv.me").is_ok());
        assert!(validate_external_url("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("ms-settings:privacy").is_err());
        assert!(validate_external_url("\\\\server\\share").is_err());
    }
}
