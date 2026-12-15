-- MLV Mail local cache schema, version 1.
-- The IMAP server is authoritative; everything here except accounts,
-- settings, contacts, signatures and local drafts can be rebuilt by resync.
-- Passwords are NEVER stored here (see Windows Credential Manager).

CREATE TABLE accounts (
    id                     TEXT PRIMARY KEY,
    email                  TEXT NOT NULL,
    display_name           TEXT NOT NULL,
    imap_host              TEXT NOT NULL,
    imap_port              INTEGER NOT NULL,
    imap_security          TEXT NOT NULL,
    imap_username          TEXT NOT NULL,
    smtp_host              TEXT NOT NULL,
    smtp_port              INTEGER NOT NULL,
    smtp_security          TEXT NOT NULL,
    smtp_username          TEXT NOT NULL,
    smtp_separate_password INTEGER NOT NULL DEFAULT 0,
    color                  TEXT NOT NULL DEFAULT '#A52C38',
    reply_to               TEXT,
    notify_enabled         INTEGER NOT NULL DEFAULT 1,
    sync_enabled           INTEGER NOT NULL DEFAULT 1,
    save_sent_copy         INTEGER NOT NULL DEFAULT 1,
    sent_folder            TEXT,
    drafts_folder          TEXT,
    trash_folder           TEXT,
    junk_folder            TEXT,
    archive_folder         TEXT,
    sort_order             INTEGER NOT NULL DEFAULT 0,
    created_at             INTEGER NOT NULL
);

CREATE TABLE folders (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,          -- raw IMAP mailbox name (modified UTF-7)
    display_name      TEXT NOT NULL,          -- decoded last path segment
    path_display      TEXT NOT NULL,          -- decoded full path
    delimiter         TEXT,
    role              TEXT,                   -- inbox | sent | drafts | trash | junk | archive
    selectable        INTEGER NOT NULL DEFAULT 1,
    subscribed        INTEGER NOT NULL DEFAULT 1,
    uidvalidity       INTEGER,
    uidnext           INTEGER,
    highest_modseq    INTEGER,
    notify_watermark  INTEGER,                -- UIDs below this are historical (no notification)
    unread_count      INTEGER NOT NULL DEFAULT 0,
    total_count       INTEGER NOT NULL DEFAULT 0,
    last_sync_at      INTEGER,
    UNIQUE(account_id, name)
);

CREATE TABLE messages (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    folder_id         INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    uidvalidity       INTEGER NOT NULL,
    uid               INTEGER NOT NULL,
    message_id        TEXT,
    in_reply_to       TEXT,
    references_ids    TEXT,
    thread_id         TEXT,
    subject           TEXT NOT NULL DEFAULT '',
    from_name         TEXT,
    from_email        TEXT,
    to_json           TEXT NOT NULL DEFAULT '[]',
    cc_json           TEXT NOT NULL DEFAULT '[]',
    date              INTEGER NOT NULL,
    size              INTEGER NOT NULL DEFAULT 0,
    preview           TEXT NOT NULL DEFAULT '',
    seen              INTEGER NOT NULL DEFAULT 0,
    flagged           INTEGER NOT NULL DEFAULT 0,
    answered          INTEGER NOT NULL DEFAULT 0,
    draft             INTEGER NOT NULL DEFAULT 0,
    has_attachments   INTEGER NOT NULL DEFAULT 0,
    attachment_names  TEXT NOT NULL DEFAULT '',
    body_cached       INTEGER NOT NULL DEFAULT 0,
    body_text         TEXT,
    UNIQUE(folder_id, uidvalidity, uid)
);

CREATE INDEX idx_messages_folder_date ON messages(folder_id, date DESC);
CREATE INDEX idx_messages_account_date ON messages(account_id, date DESC);
CREATE INDEX idx_messages_thread ON messages(account_id, thread_id);
CREATE INDEX idx_messages_msgid ON messages(account_id, message_id);
CREATE INDEX idx_messages_unseen ON messages(folder_id, seen);

-- Notification de-duplication. Keyed on server identity, not local row ids,
-- so cache rebuilds never cause repeat notifications.
CREATE TABLE notification_log (
    account_id   TEXT NOT NULL,
    folder_name  TEXT NOT NULL,
    uidvalidity  INTEGER NOT NULL,
    uid          INTEGER NOT NULL,
    notified_at  INTEGER NOT NULL,
    PRIMARY KEY (account_id, folder_name, uidvalidity, uid)
);

CREATE TABLE outbox (
    id               TEXT PRIMARY KEY,
    account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    status           TEXT NOT NULL,   -- queued | sending | accepted | failed | unknown
    subject          TEXT NOT NULL DEFAULT '',
    recipients       TEXT NOT NULL DEFAULT '',
    raw              BLOB NOT NULL,
    envelope_json    TEXT NOT NULL,
    error            TEXT,
    sent_copy_status TEXT,            -- saved | skipped | failed
    attempts         INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
);

CREATE TABLE drafts (
    id              TEXT PRIMARY KEY,
    account_id      TEXT,
    data_json       TEXT NOT NULL,
    server_saved_at INTEGER,
    updated_at      INTEGER NOT NULL
);

CREATE TABLE contacts (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL DEFAULT '',
    emails_json  TEXT NOT NULL DEFAULT '[]',
    organization TEXT,
    phone        TEXT,
    notes        TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);

CREATE TABLE recent_addresses (
    email      TEXT PRIMARY KEY COLLATE NOCASE,
    name       TEXT,
    last_used  INTEGER NOT NULL,
    use_count  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE signatures (
    id               TEXT PRIMARY KEY,
    account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name             TEXT NOT NULL,
    html             TEXT NOT NULL,
    is_default_new   INTEGER NOT NULL DEFAULT 0,
    is_default_reply INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL
);

CREATE TABLE trusted_senders (
    email      TEXT PRIMARY KEY COLLATE NOCASE,
    created_at INTEGER NOT NULL
);

CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
