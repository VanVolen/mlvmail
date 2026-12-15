# Security model

MLV Mail handles company correspondence, client documents and mailbox
passwords. This document states what is protected and how — and what is not.

## Credentials

- Stored in **Windows Credential Manager** (generic credentials, target
  `imap:<account-id>.MLV Mail` / `smtp:<account-id>.MLV Mail`) via the
  `keyring` crate. Windows protects them with DPAPI, bound to the signed-in
  Windows user; other users of the PC cannot read them.
- This allows unattended reconnection after Windows login without prompting.
  Trade-off: any program running *as the same Windows user* could read them —
  the same model as Outlook/Thunderbird with saved passwords.
- Passwords are only sent from the renderer when the user types them in the
  setup wizard; they are never returned to the renderer, never written to
  SQLite, JSON, logs or crash output, and are zeroized in memory after use where practical.
- No default or hard-coded credentials exist.

## Transport

- IMAP: implicit TLS (993) or STARTTLS (143) — STARTTLS is mandatory; if the
  server refuses it, the connection is aborted before `LOGIN`.
- SMTP: implicit TLS (465) or required STARTTLS (587).
- Plain-text configurations are rejected in the UI, in the backend and in
  autoconfig parsing.
- TLS ≥ 1.2 via the Windows TLS stack (SChannel) — certificate chain and host
  name are always verified; there is **no option to disable verification**.
  A certificate error is shown to the user as a connection failure.
- Auto-discovery only fetches HTTPS URLs (certificate-validated) and only
  proposes hosts presenting a valid certificate; the user confirms the result.

## Untrusted email content

Defence in depth:

1. **Sanitization in Rust** with `ammonia` (html5ever parser, allow-list):
   scripts, event handlers, forms, iframes, objects, `javascript:`/`data:`
   links and dangerous CSS (`expression`, `behavior`) are removed. Only
   `http`, `https`, `mailto`, `tel` links survive.
2. **Remote content blocked by default**: remote `<img>`, `background` and CSS
   `url()` / `@import` are stripped unless the user loads images for that
   message or trusts the sender. `cid:` inline images are embedded as data URIs.
3. **Isolation**: the sanitized HTML is rendered in an `<iframe sandbox>`
   *without* `allow-scripts`, `allow-forms`, `allow-popups` or
   `allow-top-navigation`, with its own CSP (`default-src 'none'`, images only
   from `data:` unless allowed). Email CSS cannot affect the app UI, and email
   content cannot reach the Tauri IPC.
4. **Links** are intercepted; the real destination is shown before opening
   (with a warning when the visible text names a different site) and only
   `http(s)`/`mailto` URLs are passed to the OS by a validating Rust command.
5. The app window itself has a strict CSP (`script-src 'self'`, no remote
   scripts, `object-src 'none'`).

## Attachments

- Filenames are sanitized (no path separators/traversal, reserved device names,
  control characters), and saving never overwrites without the native Save
  dialog's confirmation; "Save all" picks non-conflicting names.
- Executable/script/macro types (`.exe`, `.js`, `.ps1`, `.lnk`, `.docm`, …) are
  flagged and **never opened** from MLV Mail; they can only be saved explicitly.
- Attachments are never executed automatically. Files opened with their
  default app are first written to a unique temp folder.
- Files to attach are chosen in a native dialog run by Rust; the renderer
  only receives opaque tokens, never arbitrary path access.

## Tauri hardening

- Capabilities (`src-tauri/capabilities/default.json`) grant the window only
  core events and window controls. Dialogs, opener, notifications, autostart
  and credential access are not exposed to JavaScript; they run inside audited
  Rust commands with input validation.
- No shell execution plugin, no localhost HTTP server, no remote URLs loaded in the app window.
- Single-instance per Windows user.

## Local data

| Data | Location | Protection |
| --- | --- | --- |
| Passwords | Windows Credential Manager | DPAPI (per user) |
| Settings, accounts (no secrets), headers, previews, search text | `%LOCALAPPDATA%\me.studiomlv.mail\mlv-mail.db` | Windows profile ACLs |
| Cached message bodies (`.eml`) | `%LOCALAPPDATA%\me.studiomlv.mail\cache\` | Windows profile ACLs |
| Logs (7 days) | `%LOCALAPPDATA%\me.studiomlv.mail\logs\` | No passwords or message content |

**The cache is not encrypted by MLV Mail.** Use BitLocker (or another
full-disk encryption) on office PCs. Cached bodies can be deleted in
Settings → Privacy & security; removing an account deletes its cache and
saved passwords.

## Reporting

Report suspected security problems to the Studio MLV IT contact; include the
version (Settings → Updates & about) and, if relevant, logs.
