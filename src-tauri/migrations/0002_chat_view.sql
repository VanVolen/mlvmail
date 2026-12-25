-- Chat view: who took part in each message, one row per address, so mail can
-- be grouped by person quickly. Kept in step with `messages` by triggers.

-- NULL = not known yet (cached before this version; filled in by the next sync
-- of the Sent folder). Only copies of our own sent mail normally carry Bcc.
ALTER TABLE messages ADD COLUMN bcc_json TEXT;

CREATE TABLE message_addresses (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    role       TEXT NOT NULL,             -- from | to | cc | bcc
    email      TEXT NOT NULL,             -- lower case; '' when a sender is missing
    name       TEXT,
    PRIMARY KEY (message_id, role, email)
) WITHOUT ROWID;

CREATE INDEX idx_message_addresses_email ON message_addresses(email, message_id);

INSERT OR IGNORE INTO message_addresses (message_id, role, email, name)
SELECT id, 'from', lower(trim(COALESCE(from_email, ''))), NULLIF(trim(from_name), '') FROM messages;

INSERT OR IGNORE INTO message_addresses (message_id, role, email, name)
SELECT m.id, 'to', lower(trim(json_extract(j.value, '$.email'))), NULLIF(trim(json_extract(j.value, '$.name')), '')
FROM messages m, json_each(CASE WHEN json_valid(m.to_json) THEN m.to_json ELSE '[]' END) j
WHERE j.type = 'object' AND trim(COALESCE(json_extract(j.value, '$.email'), '')) <> '';

INSERT OR IGNORE INTO message_addresses (message_id, role, email, name)
SELECT m.id, 'cc', lower(trim(json_extract(j.value, '$.email'))), NULLIF(trim(json_extract(j.value, '$.name')), '')
FROM messages m, json_each(CASE WHEN json_valid(m.cc_json) THEN m.cc_json ELSE '[]' END) j
WHERE j.type = 'object' AND trim(COALESCE(json_extract(j.value, '$.email'), '')) <> '';

CREATE TRIGGER messages_addresses_insert AFTER INSERT ON messages
BEGIN
    INSERT OR IGNORE INTO message_addresses (message_id, role, email, name)
    VALUES (NEW.id, 'from', lower(trim(COALESCE(NEW.from_email, ''))), NULLIF(trim(NEW.from_name), ''));

    INSERT OR IGNORE INTO message_addresses (message_id, role, email, name)
    SELECT NEW.id, src.role, lower(trim(json_extract(j.value, '$.email'))), NULLIF(trim(json_extract(j.value, '$.name')), '')
    FROM (SELECT 'to' AS role, NEW.to_json AS list
          UNION ALL SELECT 'cc', NEW.cc_json
          UNION ALL SELECT 'bcc', NEW.bcc_json) src,
         json_each(CASE WHEN json_valid(src.list) THEN src.list ELSE '[]' END) j
    WHERE j.type = 'object' AND trim(COALESCE(json_extract(j.value, '$.email'), '')) <> '';
END;

CREATE TRIGGER messages_addresses_bcc AFTER UPDATE OF bcc_json ON messages
BEGIN
    DELETE FROM message_addresses WHERE message_id = NEW.id AND role = 'bcc';
    INSERT OR IGNORE INTO message_addresses (message_id, role, email, name)
    SELECT NEW.id, 'bcc', lower(trim(json_extract(j.value, '$.email'))), NULLIF(trim(json_extract(j.value, '$.name')), '')
    FROM json_each(CASE WHEN json_valid(NEW.bcc_json) THEN NEW.bcc_json ELSE '[]' END) j
    WHERE j.type = 'object' AND trim(COALESCE(json_extract(j.value, '$.email'), '')) <> '';
END;
