//! Reduces an email's text to what the sender actually wrote, for chat bubbles.
//! It errs on the side of showing too much: when the layout is not a plain
//! "reply above quoted original", the text is left as it is.

/// Returns the text and whether quoted history or a signature was left out.
pub fn visible_text(text: &str) -> (String, bool) {
    let text = text.replace("\r\n", "\n").replace('\u{a0}', " ");
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = cut_point(&lines);
    let body = tidy(&lines[..end]);
    if body.is_empty() {
        return (tidy(&lines), false);
    }
    let trimmed = lines[end..].iter().any(|l| !l.trim().is_empty());
    (body, trimmed)
}

fn cut_point(lines: &[&str]) -> usize {
    for i in 0..lines.len() {
        let l = lines[i].trim();
        if l.is_empty() {
            continue;
        }
        // A forwarded message is the content itself, not history.
        if is_forward_marker(l) {
            return lines.len();
        }
        if l == "--" {
            return i;
        }
        if is_original_marker(l) || is_header_block(&lines[i..]) {
            return i;
        }
        if let Some(n) = attribution_len(&lines[i..]) {
            return if answers_inline(&lines[i + n..]) { lines.len() } else { i };
        }
        if l.starts_with('>') && lines[i..].iter().all(|x| x.trim().is_empty() || x.trim().starts_with('>')) {
            return i;
        }
    }
    lines.len()
}

fn is_forward_marker(l: &str) -> bool {
    let l = l.to_lowercase();
    l.starts_with("--") && (l.contains("forwarded message") || l.contains("proslije") || l.contains("prosleđ"))
        || l.starts_with("begin forwarded message")
}

fn is_original_marker(l: &str) -> bool {
    let low = l.to_lowercase();
    l.starts_with("---")
        && ["original message", "original appointment", "izvorna poruka", "originalna poruka", "ursprüngliche nachricht"]
            .iter()
            .any(|m| low.contains(m))
}

fn header_key(l: &str) -> Option<&'static str> {
    let low = l.trim().trim_start_matches('*').to_lowercase();
    const KEYS: [(&str, &str); 17] = [
        ("from:", "from"),
        ("od:", "from"),
        ("von:", "from"),
        ("šalje:", "from"),
        ("sent:", "date"),
        ("date:", "date"),
        ("poslato:", "date"),
        ("poslano:", "date"),
        ("datum:", "date"),
        ("gesendet:", "date"),
        ("to:", "to"),
        ("za:", "to"),
        ("prima:", "to"),
        ("an:", "to"),
        ("subject:", "subject"),
        ("predmet:", "subject"),
        ("betreff:", "subject"),
    ];
    KEYS.iter().find(|(k, _)| low.starts_with(k)).map(|(_, v)| *v)
}

/// Outlook style: "From: … / Sent: … / To: … / Subject: …".
fn is_header_block(lines: &[&str]) -> bool {
    if lines.first().and_then(|l| header_key(l)) != Some("from") {
        return false;
    }
    let mut kinds: Vec<&str> = lines.iter().take(8).filter_map(|l| header_key(l)).collect();
    kinds.sort_unstable();
    kinds.dedup();
    kinds.len() >= 3
}

/// "On <date>, <someone> wrote:", possibly wrapped over a few lines.
/// Returns the number of lines it takes.
fn attribution_len(lines: &[&str]) -> Option<usize> {
    const VERBS: [&str; 12] = [
        "wrote:", "writes:", "napisao:", "napisala:", "napisao je:", "napisala je:", "napisao/la:", "je napisao/la:",
        "piše:", "schrieb:", "a écrit :", "ha scritto:",
    ];
    let mut joined = String::new();
    for (n, l) in lines.iter().take(4).enumerate() {
        let l = l.trim();
        if l.is_empty() || joined.len() > 300 {
            return None;
        }
        joined.push_str(&l.to_lowercase());
        joined.push(' ');
        let j = joined.trim_end();
        if VERBS.iter().any(|v| j.ends_with(v)) {
            // A real attribution carries a date or an address.
            return (j.contains('@') || j.chars().any(|c| c.is_ascii_digit())).then_some(n + 1);
        }
        if j.ends_with(':') {
            return None;
        }
    }
    None
}

/// Answers written between the quoted lines.
fn answers_inline(rest: &[&str]) -> bool {
    let Some(first_quote) = rest.iter().position(|l| l.trim().starts_with('>')) else { return false };
    rest[first_quote..].iter().any(|l| {
        let l = l.trim();
        !l.is_empty() && !l.starts_with('>')
    })
}

fn tidy(lines: &[&str]) -> String {
    let mut out = String::new();
    let mut blank = 0;
    for l in lines {
        if l.trim().is_empty() {
            blank += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank > 0 { "\n\n" } else { "\n" });
        }
        blank = 0;
        out.push_str(l);
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::visible_text;

    fn check(input: &str, want: &str, trimmed: bool) {
        assert_eq!(visible_text(input), (want.to_string(), trimmed));
    }

    #[test]
    fn plain_text_is_kept() {
        check("Hi,\r\n\r\n\r\nsee you at 5.\r\n", "Hi,\n\nsee you at 5.", false);
        check("He wrote: call me", "He wrote: call me", false);
        check("From: the roof\nyou can see the sea", "From: the roof\nyou can see the sea", false);
    }

    #[test]
    fn quoted_history_is_left_out() {
        check("OK!\n\nOn Mon, 3 Feb 2025 at 10:00, Mark <m@x.me> wrote:\n> old\n> text", "OK!", true);
        check("Može.\n\nDana pon, 3. feb 2025. u 10:00 Mark\n<m@x.me> je napisao/la:\nstaro", "Može.", true);
        check("Yes\n\n-----Original Message-----\nFrom: A", "Yes", true);
        check("Yes\n\nOd: Ana\nPoslato: 3.2.2025\nZa: Mark\nPredmet: X\n\nstaro", "Yes", true);
        check("Fine\n> old", "Fine", true);
    }

    #[test]
    fn signature_is_left_out() {
        check("Thanks\n-- \nMark\nStudio", "Thanks", true);
    }

    #[test]
    fn nothing_meaningful_is_hidden() {
        let inline = "On 3 Feb 2025 Mark wrote:\n> price?\n100 EUR\n> date?\nMonday";
        check(inline, inline, false);
        let fwd = "FYI\n\n---------- Forwarded message ----------\nFrom: A\nDate: 1\nSubject: S\nTo: B\n\nbody";
        check(fwd, fwd, false);
        // Only a quote: show it rather than an empty bubble.
        check("> just a quote", "> just a quote", false);
    }
}
