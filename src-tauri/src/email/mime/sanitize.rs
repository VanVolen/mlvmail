//! HTML sanitization for untrusted email content, built on `ammonia`
//! (html5ever-based allow-list sanitizer). The output is additionally
//! rendered inside a sandboxed iframe with a restrictive CSP (see the
//! frontend `EmailFrame`), so this is one layer of defence, not the only one.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use std::borrow::Cow;

pub struct Sanitized {
    pub html: String,
    pub has_remote_content: bool,
}

const EXTRA_TAGS: &[&str] = &[
    "center", "font", "style", "section", "article", "header", "footer", "main", "figure", "figcaption",
    "caption", "colgroup", "col", "big", "small", "u", "s", "strike", "mark", "sub", "sup",
];

const GENERIC_ATTRS: &[&str] = &[
    "style", "class", "id", "align", "valign", "bgcolor", "width", "height", "border", "cellpadding",
    "cellspacing", "color", "face", "size", "dir", "title", "lang", "role", "colspan", "rowspan", "nowrap",
    "background",
];

fn is_remote(url: &str) -> bool {
    let u = url.trim_start().to_ascii_lowercase();
    u.starts_with("http:") || u.starts_with("https:") || u.starts_with("//")
}

/// Sanitize email HTML. `cid_map` maps Content-ID (without brackets) to a
/// `data:` URI for inline parts. Remote resources are dropped unless allowed.
pub fn sanitize_email_html(html: &str, cid_map: &HashMap<String, String>, allow_remote: bool) -> Sanitized {
    let has_remote = Arc::new(AtomicBool::new(false));
    let flag = has_remote.clone();
    let cid_map = cid_map.clone();

    let mut builder = ammonia::Builder::default();
    let tags: HashSet<&str> = EXTRA_TAGS.iter().copied().collect();
    builder
        .add_tags(tags)
        .rm_clean_content_tags(["style"])
        .add_generic_attributes(GENERIC_ATTRS.iter().copied())
        .add_tag_attributes("img", ["src", "alt", "width", "height"])
        .add_tag_attributes("a", ["href", "title"])
        .add_tag_attributes("td", ["width", "height"])
        .add_tag_attributes("table", ["summary"])
        .url_schemes(["http", "https", "mailto", "tel", "cid", "data"].into_iter().collect())
        .link_rel(Some("noopener noreferrer nofollow"))
        .strip_comments(true)
        .attribute_filter(move |element, attribute, value| -> Option<Cow<'_, str>> {
            match (element, attribute) {
                ("img", "src") | (_, "background") => {
                    let v = value.trim();
                    let lower = v.to_ascii_lowercase();
                    if let Some(cid) = lower.strip_prefix("cid:") {
                        let key = cid.trim_matches(|c| c == '<' || c == '>');
                        return cid_map
                            .iter()
                            .find(|(k, _)| k.eq_ignore_ascii_case(key))
                            .map(|(_, data)| Cow::Owned(data.clone()));
                    }
                    if lower.starts_with("data:image/") {
                        return Some(Cow::Owned(v.to_string()));
                    }
                    if is_remote(v) {
                        flag.store(true, Ordering::Relaxed);
                        return if allow_remote { Some(Cow::Owned(v.to_string())) } else { None };
                    }
                    None
                }
                ("a", "href") => {
                    let lower = value.trim().to_ascii_lowercase();
                    if lower.starts_with("http:") || lower.starts_with("https:") || lower.starts_with("mailto:") || lower.starts_with("tel:") || lower.starts_with('#') {
                        Some(Cow::Owned(value.to_string()))
                    } else {
                        None
                    }
                }
                (_, "style") => {
                    let lower = value.to_ascii_lowercase();
                    if lower.contains("url(") {
                        if lower.contains("http") || lower.contains("//") {
                            flag.store(true, Ordering::Relaxed);
                        }
                        if !allow_remote {
                            return Some(Cow::Owned(strip_css_urls(value)));
                        }
                    }
                    if lower.contains("expression(") || lower.contains("javascript:") || lower.contains("behavior:") {
                        return None;
                    }
                    Some(Cow::Owned(value.to_string()))
                }
                _ => Some(Cow::Owned(value.to_string())),
            }
        });

    let cleaned = builder.clean(html).to_string();
    let lower = cleaned.to_ascii_lowercase();
    if lower.contains("url(http") || lower.contains("url('http") || lower.contains("url(\"http") || lower.contains("@import") {
        has_remote.store(true, Ordering::Relaxed);
    }
    // Style attributes were already handled by the attribute filter; here only
    // <style> blocks are cleaned, so ordinary text that happens to contain
    // "@import" or "url(" is never altered.
    let html = if allow_remote { cleaned } else { strip_in_style_blocks(&cleaned) };
    Sanitized { html, has_remote_content: has_remote.load(Ordering::Relaxed) }
}

/// Applies [`strip_css_urls`] to the contents of `<style>` elements only.
fn strip_in_style_blocks(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut i = 0;
    while let Some(rel) = lower[i..].find("<style") {
        let open = i + rel;
        let Some(gt) = lower[open..].find('>') else { break };
        let body_start = open + gt + 1;
        let body_end = lower[body_start..].find("</style").map_or(html.len(), |e| body_start + e);
        out.push_str(&html[i..body_start]);
        out.push_str(&strip_css_urls(&html[body_start..body_end]));
        i = body_end;
    }
    out.push_str(&html[i..]);
    out
}

/// Replaces remote `url(...)` references and `@import` in CSS text.
fn strip_css_urls(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let lower = css.to_ascii_lowercase();
    let mut i = 0;
    while i < css.len() {
        if lower[i..].starts_with("url(") {
            if let Some(end) = lower[i..].find(')') {
                let inner = lower[i + 4..i + end].trim().trim_matches(|c| c == '"' || c == '\'');
                if inner.starts_with("data:image/") {
                    out.push_str(&css[i..i + end + 1]);
                } else {
                    out.push_str("none");
                }
                i += end + 1;
                continue;
            }
        }
        if lower[i..].starts_with("@import") {
            match lower[i..].find(';') {
                Some(end) => {
                    i += end + 1;
                    continue;
                }
                None => break,
            }
        }
        let ch = css[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Sanitize user-authored HTML (signatures, composed mail) with a narrower policy.
pub fn sanitize_authored_html(html: &str) -> String {
    let mut builder = ammonia::Builder::default();
    builder
        .add_generic_attributes(["style", "align", "width", "height"])
        .add_tag_attributes("img", ["src", "alt", "width", "height"])
        .url_schemes(["http", "https", "mailto", "tel", "data"].into_iter().collect())
        .link_rel(Some("noopener noreferrer"));
    builder.clean(html).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_scripts_and_handlers() {
        let out = sanitize_email_html(
            r#"<p onclick="evil()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a><iframe src="x"></iframe>"#,
            &HashMap::new(),
            false,
        );
        assert!(!out.html.contains("script"));
        assert!(!out.html.contains("onclick"));
        assert!(!out.html.contains("javascript"));
        assert!(!out.html.contains("iframe"));
        assert!(out.html.contains("Hi"));
    }

    #[test]
    fn blocks_remote_images_by_default() {
        let out = sanitize_email_html(r#"<img src="https://tracker.example/p.gif">"#, &HashMap::new(), false);
        assert!(out.has_remote_content);
        assert!(!out.html.contains("tracker.example"));
        let allowed = sanitize_email_html(r#"<img src="https://tracker.example/p.gif">"#, &HashMap::new(), true);
        assert!(allowed.html.contains("tracker.example"));
    }

    #[test]
    fn resolves_cid_images() {
        let mut map = HashMap::new();
        map.insert("logo@x".to_string(), "data:image/png;base64,AAAA".to_string());
        let out = sanitize_email_html(r#"<img src="cid:logo@x">"#, &map, false);
        assert!(out.html.contains("data:image/png;base64,AAAA"));
    }

    #[test]
    fn strips_css_remote_urls() {
        let out = sanitize_email_html(
            r#"<style>@import url(https://x.test/a.css); body { background: url('https://x.test/b.png') }</style><div style="background:url(https://x.test/c.png)">t</div>"#,
            &HashMap::new(),
            false,
        );
        assert!(out.has_remote_content);
        assert!(!out.html.contains("x.test"));
    }

    #[test]
    fn keeps_builtin_signature_styling() {
        let out = sanitize_authored_html(crate::database::misc::STUDIO_MLV_SIGNATURE_HTML);
        assert!(out.contains("background: #303030"));
        assert!(out.contains("font-weight: 900"));
        assert!(out.contains("https://i.imgur.com/sXTDixF.jpeg"));
        assert!(out.contains("Posjetite naš sajt"));
        assert!(out.contains("href=\"http://www.studiomlv.me\""));
    }

    #[test]
    fn text_mentioning_css_is_kept() {
        let out = sanitize_email_html(
            "<p>Use @import in your CSS and url(x) for images</p><p>Second paragraph</p>",
            &HashMap::new(),
            false,
        );
        assert!(out.html.contains("@import in your CSS"));
        assert!(out.html.contains("url(x)"));
        assert!(out.html.contains("Second paragraph"));
    }
}
