# Architecture

## Overview

```
┌──────────────────────── MLV Mail process (per Windows user) ────────────────────────┐
│  WebView2 renderer (React)            │  Rust core (Tokio)                           │
│  ─ three-pane UI, composer, settings  │  ─ SyncManager: per-account runtime           │
│  ─ calls typed Tauri commands ────────┼─▶   ├─ ops connection (mutex)  sync + actions│
│  ─ listens to events ◀────────────────┼──   └─ idle connection        INBOX IDLE     │
│  ─ email HTML in sandboxed iframe     │  ─ SQLite cache (sqlx, WAL)                  │
│                                       │  ─ raw .eml body cache (files)               │
│                                       │  ─ SMTP (lettre) + outbox                    │
│                                       │  ─ Windows toasts, tray, autostart           │
│                                       │  ─ Windows Credential Manager (keyring)      │
└───────────────────────────────────────┴──────────────────────────────────────────────┘
                     │ IMAPS 993 / SMTPS 465 / STARTTLS 587 (TLS ≥ 1.2, verified)
                     ▼
            Existing cPanel (Dovecot/Exim) mail server — authoritative
```

There is no MLV server and no PC-to-PC traffic. The IMAP server is the single
source of truth; the local database is a cache that can always be rebuilt.

## Message identity

Messages are keyed by `(account, folder, UIDVALIDITY, UID)`. Sequence numbers
are never stored. `Message-ID` is used only for threading. When a folder's
UIDVALIDITY changes, its cached rows and body files are discarded and the
folder is re-downloaded; all messages present at that moment are treated as
historical for notifications.

## Synchronization (`src-tauri/src/email/synchronization`)

Each account has a **worker** and an **IDLE task**, so at most two IMAP
connections per account (cPanel/Dovecot typically allows 10–20 per user/IP).

Folder sync (`engine::sync_folder`):

1. `SELECT` (with `CONDSTORE` when advertised) → UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ.
2. If CONDSTORE reports nothing changed, stop (fast path).
3. `UID SEARCH ALL` → server UID set. Local rows missing on the server are
   deleted (expunged/moved by another client). This full UID reconciliation
   runs on every pass, so the cache cannot drift permanently.
4. Headers for new UIDs (newest first, batches of 50):
   `UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.3072>`
   — enough for subject, addresses, threading headers and a preview. If a
   batch fails to parse, messages are fetched one by one and malformed ones
   skipped.
5. Flags for cached messages: `UID FETCH 1:* (FLAGS) (CHANGEDSINCE n)` with
   CONDSTORE, otherwise a FLAGS fetch over the cached UID range.
6. Unread count via `UID SEARCH UNSEEN`.

Only the newest *N* messages per folder are cached (default 5,000;
configurable). Bodies are downloaded on demand when opened, in 1 MiB partial
fetches for large messages (progress + cancel), and cached as `.eml` files up
to a configurable size.

Schedule: INBOX syncs whenever IDLE reports a change (coalesced), other
subscribed folders every 10 minutes (configurable), everything on "Check mail
now" / F5. Failures use bounded exponential backoff with jitter (2 s → 5 min).
Authentication failures stop retrying until the user updates the password.

### IDLE

The IDLE task selects INBOX and issues `IDLE`, re-issuing it every 20 minutes
(RFC 2177 recommends < 29). Any untagged response triggers an INBOX sync on
the ops connection. If the server lacks IDLE, it polls at the configured
interval instead.

### Sleep/resume and network changes

A watcher compares wall-clock and monotonic time every 15 s. A jump (system
sleep) marks the ops connection stale and restarts IDLE, then triggers a sync.
Dead connections otherwise surface as timeouts (60 s per command) and are
re-established with backoff.

## Mailbox actions (`email/actions.rs`)

All actions go to the server first, then update the cache:

- Read/flag: `UID STORE ±FLAGS.SILENT`.
- Move: `UID MOVE` when supported, otherwise `UID COPY` + `\Deleted` +
  `UID EXPUNGE` (UIDPLUS) or `EXPUNGE`.
- Delete: move to the mapped Trash folder; permanent delete only inside Trash/Spam (with confirmation).
- Folder create/rename/delete/subscribe with modified-UTF-7 names; on cPanel
  (`.` delimiter, `INBOX.` namespace) new folders are created under `INBOX.`.

Concurrent changes from several PCs: the server's state wins; the next sync on
each PC picks it up (immediately for INBOX via IDLE).

## Server search (`email/search.rs`)

Runs on a separate short-lived IMAP connection per account (folders opened
read-only with EXAMINE), so it never waits for or disturbs background sync.
A text query runs two passes per folder: `FROM/TO/CC/SUBJECT` (fast, indexed)
and then `BODY` (may scan every message; 5-minute limit per folder). Results
are streamed to the UI with `search-progress` events. 8-bit text (č, ć, š, đ, ž)
is sent as a LITERAL+ literal with `CHARSET UTF-8`. A folder that times out
keeps its header matches and the UI notes that results may be incomplete.
Headers of matches outside the local cache are downloaded so they can be shown.

## Sending (`commands/compose.rs`, `email/smtp`)

1. The message is built once with lettre (multipart/alternative text+HTML,
   inline images as `multipart/related`, attachments as `multipart/mixed`,
   RFC 2047 encoded headers, `Message-ID`, `In-Reply-To`, `References`).
2. An outbox row is written (`sending`) with the exact bytes and envelope.
3. SMTP: connect + authenticate first (failure ⇒ `failed`, nothing was
   transmitted). Then submission: `250` ⇒ `accepted`; an SMTP error reply ⇒
   `failed`; a broken connection during the transaction ⇒ `unknown`.
   **`unknown` is never retried automatically** — the user is told to check
   before resending. "Sent" is only shown after `accepted`, and the UI says
   this means accepted for delivery, not delivered.
4. After acceptance, a copy (including Bcc) is `APPEND`ed to the mapped Sent
   folder with `\Seen`. cPanel does not save submitted mail itself; a per-account
   switch disables this for providers that do. Append failures are reported
   separately and never cause a resend.
5. If the app is closed mid-send, the row is marked `unknown` on next start.

Offline queueing is opt-in; queued items are submitted when a connection is back.

### Drafts

Drafts are saved locally every few seconds of editing (crash recovery) and to
the server's Drafts folder at most every 30 s and on close. Each draft carries
`X-MLV-Draft-Id`; after each `APPEND` older versions with the same id are
expunged, so the server keeps one copy.

## Notifications (`src-tauri/src/notifications`)

- Raised by the Rust sync worker — independent of the window, so they work
  when minimized, hidden or closed to the tray. Not when the process has exited.
- **Style** (Settings → Notifications): by default MLV Mail shows its own
  popup (`notifications/popup.rs`): a transparent, always-on-top, non-focusing
  window in the bottom-right corner with red cards that stay until closed
  with ✕ (or "Dismiss all"); clicking a card opens the message. A Windows
  system sound is played for it. If `SHQueryUserNotificationState` reports
  presentation mode, a full-screen app or quiet time, the native toast is used
  instead so Windows applies Focus/Do Not Disturb. "Windows notification" and
  "Both" styles are also available.
- Native notifications use Windows toasts (`tauri-winrt-notification`) with the app's
  AppUserModelID (set by the installer's Start-menu shortcut). In `tauri dev`
  builds toasts appear under "Windows PowerShell".
- Each folder stores a **notification watermark** (UIDNEXT at last sync).
  Only unseen messages with UID ≥ watermark qualify, and each is recorded in
  `notification_log(account, folder, UIDVALIDITY, UID)` before showing, so
  restarts, reconnects, re-IDLE, cache rebuilds or account switches never repeat one.
- On first setup and on UIDVALIDITY change the watermark is set to UIDNEXT:
  existing mail is historical.
- More new messages than the catch-up threshold (default 5) after one sync ⇒
  one summary toast.
- Sound plays at most once per 4 s; Windows system sounds are used (no
  third-party audio assets).
- Quiet hours suppress (and record) notifications; Windows Focus Assist/Do Not
  Disturb is applied by Windows itself.
- **Click action:** clicking a toast while MLV Mail is running restores the
  window and opens the message (or folder for summaries). Activation from the
  Action Center after the toast has expired may only bring the app forward,
  depending on Windows; the target is also kept as a "pending navigation" that
  the UI consumes when it next becomes visible.

## Frontend

- React Query caches command results; backend events (`mailbox-changed`,
  `folders-changed`, `sync-status`, `outbox-changed`, `navigate`,
  `download-progress`, `files-dropped`) invalidate or update them.
- Zustand stores UI state (current view, selection, composer).
- Message list is virtualized (`@tanstack/react-virtual`) and paged (300 rows per page).
- TipTap is the rich-text editor; outgoing HTML is generated from its document.
- Files dropped on the window are received natively by Rust and handed to the
  UI as opaque tokens (the renderer never supplies file paths for upload).

## Chat view (`database/chats.rs`, `src/components/chat`)

- `message_addresses` has one row per message and address (from/to/cc/bcc).
  SQLite triggers fill it, so every way of caching a message is covered.
- A message we sent belongs to the chat of every To/Cc/Bcc recipient; a message
  we received belongs to its sender's chat. "We" is the address of the account
  the message is stored in. Copies with the same Message-ID in one account are
  shown once, preferring the Sent copy because only it keeps Bcc.
- `messages.bcc_json` is NULL for mail cached before v2 of the schema; syncing
  the Sent folder fills it in, at most 1000 messages per pass.
- Bubble text comes from `get_chat_body` (plain text, `email/mime/chat.rs` drops
  quoted history and signatures). It is loaded only for bubbles near the screen,
  and mails over 1.5 MB only on request.
- **Downgrading:** a build older than migration 0002 cannot open the upgraded
  database; it sets it aside and rebuilds, losing local contacts, signatures and
  settings.

## Known limitations (v1.0)

- **Not yet verified against the production cPanel server.** All protocol code
  is unit-tested offline and compiled, but an end-to-end run with the real
  studiomlv.me mailboxes still needs to be done (see the checklist in TROUBLESHOOTING.md).
- **Performance targets have not been measured** on office hardware yet.
- Local cache (message bodies, headers) is **not encrypted** by MLV Mail; it
  relies on Windows profile permissions / BitLocker. Passwords are encrypted
  (Credential Manager).
- Large message downloads hold the account's ops connection, so other actions
  on that account wait until the download finishes or is cancelled.
- Attachments are extracted from the full message in Rust memory (never in the
  renderer). Very large messages (hundreds of MB) need corresponding RAM.
- Conversation view groups by Message-ID/References only and lists related
  messages; it does not merge bodies into one page.
- Messages cannot be dragged onto folders (WebView2 disables HTML drag-and-drop
  when native file drop is enabled); use the Move menu or right-click.
- Only password authentication (no OAuth2) — sufficient for cPanel.
- Roundcube contacts and signatures are not imported automatically (vCard
  import is provided; CardDAV is a possible future addition).
- UI language: English only.
