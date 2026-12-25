//! Chat view: mail grouped by person instead of by folder.
//!
//! Which chats does a message belong to?
//!  - Mail we sent is in the chat of every recipient (To, Cc and Bcc).
//!  - Mail we received is in the chat of its sender only.
//!  - Mail we sent only to ourselves is in a chat with our own address.
//!
//! "We" is the account the message is stored in, so mail between two of the
//! user's own accounts still reads as a conversation. Drafts, Trash and Spam
//! are left out. Copies of one message in several folders count once.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Sqlite};

use super::messages::{self, like, MessageSummary, SUMMARY_COLUMNS};
use super::{contacts, Db};
use crate::error::AppResult;

/// One row per (message copy, chat it belongs to).
const PAIRS: &str = "
    SELECT m.id AS mid, m.account_id AS acc, m.date AS mdate, m.seen AS mseen, f.role AS frole,
           m.account_id || '|' || COALESCE(NULLIF(m.message_id, ''), '#' || m.id) AS mkey,
           (a.role <> 'from') AS outgoing, a.email AS peer
    FROM message_addresses a
    JOIN messages m ON m.id = a.message_id
    JOIN folders f ON f.id = m.folder_id
    JOIN accounts ac ON ac.id = m.account_id
    WHERE COALESCE(f.role, '') NOT IN ('drafts', 'trash', 'junk')
      AND (CASE WHEN f.role = 'sent' OR lower(COALESCE(m.from_email, '')) = lower(ac.email)
           THEN a.role <> 'from'
                AND (a.email <> lower(ac.email)
                     OR NOT EXISTS (SELECT 1 FROM message_addresses o
                                    WHERE o.message_id = m.id AND o.role <> 'from' AND o.email <> lower(ac.email)))
           ELSE a.role = 'from' END)";

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatQuery {
    pub account_id: Option<String>,
    pub text: Option<String>,
    pub unread: bool,
    pub offset: i64,
    pub limit: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    /// Lower-case address identifying the chat ('' = sender unknown).
    pub peer: String,
    pub name: Option<String>,
    pub total: i64,
    pub unread: i64,
    pub last_outgoing: bool,
    pub last: MessageSummary,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPage {
    pub items: Vec<Chat>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    #[sqlx(flatten)]
    #[serde(flatten)]
    pub summary: MessageSummary,
    pub bcc_json: Option<String>,
    pub outgoing: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessagePage {
    /// Newest first.
    pub items: Vec<ChatMessage>,
    pub has_more: bool,
}

fn push_account(qb: &mut QueryBuilder<'_, Sqlite>, account_id: Option<&str>) {
    if let Some(a) = account_id {
        qb.push(" AND m.account_id = ").push_bind(a.to_string());
    }
}

pub async fn list(db: &Db, q: &ChatQuery) -> AppResult<ChatPage> {
    let limit = if q.limit <= 0 { 100 } else { q.limit.min(500) };
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(PAIRS_CTE_HEAD);
    qb.push(PAIRS);
    push_account(&mut qb, q.account_id.as_deref());
    if let Some(t) = q.text.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        let p = like(t);
        qb.push(" AND (a.email LIKE ").push_bind(p.clone()).push(" ESCAPE '\\'");
        qb.push(" OR a.email IN (SELECT email FROM message_addresses WHERE name LIKE ").push_bind(p.clone());
        qb.push(" ESCAPE '\\') OR a.email IN (SELECT lower(j.value) FROM contacts c, ");
        qb.push("json_each(CASE WHEN json_valid(c.emails_json) THEN c.emails_json ELSE '[]' END) j WHERE c.name LIKE ");
        qb.push_bind(p).push(" ESCAPE '\\'))");
    }
    // With a single MAX(), SQLite takes the bare columns from that same row.
    qb.push(
        ") SELECT peer, mid, outgoing, COUNT(DISTINCT mkey) AS total,
              COUNT(DISTINCT CASE WHEN mseen = 0 THEN mkey END) AS unread, MAX(mdate) AS last_date
         FROM pairs GROUP BY peer",
    );
    if q.unread {
        qb.push(" HAVING unread > 0");
    }
    qb.push(" ORDER BY last_date DESC, peer LIMIT ").push_bind(limit + 1);
    qb.push(" OFFSET ").push_bind(q.offset.max(0));
    let mut rows: Vec<(String, i64, bool, i64, i64, i64)> = qb.build_query_as().fetch_all(db).await?;
    let has_more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);

    let ids: Vec<i64> = rows.iter().map(|r| r.1).collect();
    let mut last: HashMap<i64, MessageSummary> =
        messages::get_many(db, &ids).await?.into_iter().map(|m| (m.id, m)).collect();
    // One message can be the newest in several chats, so clone rather than remove.
    let peers: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    let mut names = names_for(db, &peers).await?;
    let items = rows
        .iter()
        .filter_map(|(peer, mid, outgoing, total, unread, _)| {
            Some(Chat {
                peer: peer.clone(),
                name: names.remove(peer),
                total: *total,
                unread: *unread,
                last_outgoing: *outgoing,
                last: last.get_mut(mid)?.clone(),
            })
        })
        .collect();
    Ok(ChatPage { items, has_more })
}

const PAIRS_CTE_HEAD: &str = "WITH pairs AS (";

/// Best name per address: the contact, else the name that person last used
/// for themselves, else the name others addressed them with.
pub async fn names_for(db: &Db, peers: &[&str]) -> AppResult<HashMap<String, String>> {
    let mut out = HashMap::new();
    if peers.is_empty() {
        return Ok(out);
    }
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT email, name, MAX(message_id + CASE role WHEN 'from' THEN 1099511627776 ELSE 0 END)
         FROM message_addresses WHERE name IS NOT NULL AND email IN (",
    );
    let mut sep = qb.separated(", ");
    for p in peers {
        sep.push_bind(p.to_string());
    }
    qb.push(") GROUP BY email");
    let rows: Vec<(String, String, i64)> = qb.build_query_as().fetch_all(db).await?;
    out.extend(rows.into_iter().map(|(email, name, _)| (email, name)));

    let wanted: std::collections::HashSet<&str> = peers.iter().copied().collect();
    for c in contacts::list(db, None).await? {
        let name = c.name.trim();
        if name.is_empty() {
            continue;
        }
        for e in c.emails() {
            let e = e.trim().to_ascii_lowercase();
            if wanted.contains(e.as_str()) {
                out.insert(e, name.to_string());
            }
        }
    }
    Ok(out)
}

pub async fn messages_with(
    db: &Db,
    peer: &str,
    account_id: Option<&str>,
    offset: i64,
    limit: i64,
) -> AppResult<ChatMessagePage> {
    let limit = if limit <= 0 { 40 } else { limit.min(200) };
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(PAIRS_CTE_HEAD);
    qb.push(PAIRS).push(" AND a.email = ").push_bind(peer.to_ascii_lowercase());
    push_account(&mut qb, account_id);
    // Of several copies prefer the one in Sent (it alone keeps Bcc), then the Inbox.
    qb.push(
        "), ranked AS (
            SELECT mid, outgoing, ROW_NUMBER() OVER (PARTITION BY mkey
                ORDER BY (frole IS 'sent') DESC, (frole IS 'inbox') DESC, mid DESC) AS rn
            FROM pairs)
         SELECT ",
    );
    qb.push(SUMMARY_COLUMNS);
    qb.push(", bcc_json, outgoing FROM ranked JOIN messages ON messages.id = ranked.mid WHERE rn = 1 ORDER BY date DESC, id DESC LIMIT ");
    qb.push_bind(limit + 1).push(" OFFSET ").push_bind(offset.max(0));
    let mut items = qb.build_query_as::<ChatMessage>().fetch_all(db).await?;
    let has_more = items.len() as i64 > limit;
    items.truncate(limit as usize);
    Ok(ChatMessagePage { items, has_more })
}

/// Unread messages in a chat, every copy included, so that reading the chat
/// also clears the unread mark of duplicates in other folders.
pub async fn unread_in(db: &Db, peer: &str, account_id: Option<&str>) -> AppResult<Vec<MessageSummary>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new("SELECT DISTINCT mid FROM (");
    qb.push(PAIRS).push(" AND m.seen = 0 AND a.email = ").push_bind(peer.to_ascii_lowercase());
    push_account(&mut qb, account_id);
    qb.push(")");
    let ids: Vec<i64> = qb.build_query_scalar().fetch_all(db).await?;
    messages::get_many(db, &ids).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::messages::NewMessage;

    const ME: &str = "Info@studio.me";

    struct Fixture {
        db: Db,
        dir: std::path::PathBuf,
        uid: std::cell::Cell<i64>,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    async fn account(db: &Db, id: &str, email: &str, first_folder: i64) {
        sqlx::query(
            "INSERT INTO accounts (id, email, display_name, imap_host, imap_port, imap_security, imap_username,
                smtp_host, smtp_port, smtp_security, smtp_username, created_at)
             VALUES (?, ?, 'Me', 'h', 993, 'tls', 'u', 'h', 465, 'tls', 'u', 0)",
        )
        .bind(id)
        .bind(email)
        .execute(db)
        .await
        .unwrap();
        for (i, role) in [Some("inbox"), Some("sent"), Some("trash"), Some("drafts"), None].iter().enumerate() {
            sqlx::query("INSERT INTO folders (id, account_id, name, display_name, path_display, role) VALUES (?,?,?,'f','f',?)")
                .bind(first_folder + i as i64)
                .bind(id)
                .bind(format!("f{i}"))
                .bind(*role)
                .execute(db)
                .await
                .unwrap();
        }
    }

    const INBOX: i64 = 1;
    const SENT: i64 = 2;
    const TRASH: i64 = 3;
    const DRAFTS: i64 = 4;
    const PROJECT: i64 = 5;

    async fn fixture() -> Fixture {
        let dir = std::env::temp_dir().join(format!("mlv-chat-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let (db, _) = crate::database::open(&dir.join("t.db")).await.unwrap();
        account(&db, "a", ME, 1).await;
        Fixture { db, dir, uid: std::cell::Cell::new(0) }
    }

    fn addrs(list: &[&str]) -> String {
        serde_json::to_string(&list.iter().map(|e| serde_json::json!({ "name": null, "email": e })).collect::<Vec<_>>()).unwrap()
    }

    impl Fixture {
        #[allow(clippy::too_many_arguments)]
        async fn add(&self, folder: i64, mid: &str, from: &str, to: &[&str], cc: &[&str], bcc: &[&str], date: i64, seen: bool) {
            self.uid.set(self.uid.get() + 1);
            let m = NewMessage {
                account_id: if folder > 5 { "b".into() } else { "a".into() },
                folder_id: folder,
                uidvalidity: 1,
                uid: self.uid.get(),
                message_id: Some(mid.into()),
                in_reply_to: None,
                references: vec![],
                subject: mid.into(),
                from_name: Some(format!("Name {from}")),
                from_email: Some(from.into()),
                to_json: addrs(to),
                cc_json: addrs(cc),
                bcc_json: addrs(bcc),
                date,
                size: 1,
                preview: String::new(),
                seen,
                flagged: false,
                answered: false,
                draft: false,
                has_attachments: false,
                attachment_names: String::new(),
            };
            messages::insert_many(&self.db, &[m]).await.unwrap();
        }

        async fn peers(&self) -> Vec<String> {
            list(&self.db, &ChatQuery::default()).await.unwrap().items.into_iter().map(|c| c.peer).collect()
        }

        async fn ids(&self, peer: &str) -> Vec<String> {
            let p = messages_with(&self.db, peer, None, 0, 0).await.unwrap();
            p.items.into_iter().map(|m| m.summary.subject).collect()
        }
    }

    #[tokio::test]
    async fn sent_mail_is_in_every_recipients_chat() {
        let f = fixture().await;
        f.add(SENT, "s1", ME, &["Mark@x.me", "peter@x.me"], &["cc@x.me"], &["hidden@x.me"], 10, true).await;
        let mut peers = f.peers().await;
        peers.sort();
        assert_eq!(peers, ["cc@x.me", "hidden@x.me", "mark@x.me", "peter@x.me"]);
        let page = messages_with(&f.db, "MARK@x.me", None, 0, 0).await.unwrap();
        assert!(page.items[0].outgoing);
        assert!(page.items[0].bcc_json.as_deref().unwrap().contains("hidden@x.me"));
    }

    #[tokio::test]
    async fn received_mail_is_only_in_the_senders_chat() {
        let f = fixture().await;
        f.add(INBOX, "r1", "mark@x.me", &[ME, "peter@x.me"], &["ana@x.me"], &[], 10, false).await;
        assert_eq!(f.peers().await, ["mark@x.me"]);
        let page = messages_with(&f.db, "mark@x.me", None, 0, 0).await.unwrap();
        assert!(!page.items[0].outgoing);
    }

    #[tokio::test]
    async fn history_mixes_folders_and_skips_trash_and_drafts() {
        let f = fixture().await;
        f.add(INBOX, "r1", "mark@x.me", &[ME], &[], &[], 10, true).await;
        f.add(SENT, "s1", ME, &["mark@x.me"], &[], &[], 20, true).await;
        f.add(PROJECT, "r2", "mark@x.me", &[ME], &[], &[], 30, false).await;
        f.add(TRASH, "t1", "mark@x.me", &[ME], &[], &[], 40, false).await;
        f.add(DRAFTS, "d1", ME, &["mark@x.me"], &[], &[], 50, true).await;
        assert_eq!(f.ids("mark@x.me").await, ["r2", "s1", "r1"]);
        let chat = &list(&f.db, &ChatQuery::default()).await.unwrap().items[0];
        assert_eq!((chat.total, chat.unread, chat.last_outgoing), (3, 1, false));
        assert_eq!(chat.last.subject, "r2");
        assert_eq!(chat.name.as_deref(), Some("Name mark@x.me"));
    }

    #[tokio::test]
    async fn copies_of_one_message_show_once_and_are_read_together() {
        let f = fixture().await;
        // We put ourselves in Cc: one copy in Sent, one unread in the Inbox.
        f.add(INBOX, "s1", ME, &["mark@x.me"], &[ME], &[], 10, false).await;
        f.add(SENT, "s1", ME, &["mark@x.me"], &[ME], &["hidden@x.me"], 10, true).await;
        assert_eq!(f.ids("mark@x.me").await, ["s1"]);
        let page = messages_with(&f.db, "mark@x.me", None, 0, 0).await.unwrap();
        assert_eq!(page.items[0].summary.folder_id, SENT);
        let unread = unread_in(&f.db, "mark@x.me", None).await.unwrap();
        assert_eq!(unread.iter().map(|m| m.folder_id).collect::<Vec<_>>(), [INBOX]);
        assert!(!f.peers().await.contains(&ME.to_ascii_lowercase()));
    }

    #[tokio::test]
    async fn mail_to_self_and_between_own_accounts() {
        let f = fixture().await;
        account(&f.db, "b", "petar@studio.me", 11).await;
        f.add(SENT, "note", ME, &[ME], &[], &[], 10, true).await;
        assert_eq!(f.peers().await, [ME.to_ascii_lowercase()]);
        f.add(SENT, "x", ME, &["petar@studio.me"], &[], &[], 20, true).await;
        f.add(11, "x", ME, &["petar@studio.me"], &[], &[], 20, false).await;
        let q = |a: &str| ChatQuery { account_id: Some(a.into()), ..Default::default() };
        let b = list(&f.db, &q("b")).await.unwrap().items;
        assert_eq!((b[0].peer.as_str(), b[0].last_outgoing), ("info@studio.me", false));
        let a = list(&f.db, &q("a")).await.unwrap().items;
        assert_eq!((a[0].peer.as_str(), a[0].last_outgoing), ("petar@studio.me", true));
    }

    #[tokio::test]
    async fn filters_and_paging() {
        let f = fixture().await;
        for i in 0..5 {
            f.add(INBOX, &format!("r{i}"), &format!("p{i}@x.me"), &[ME], &[], &[], i, i != 2).await;
        }
        let q = ChatQuery { limit: 2, ..Default::default() };
        let p = list(&f.db, &q).await.unwrap();
        assert!(p.has_more);
        assert_eq!(p.items[0].peer, "p4@x.me");
        let p = list(&f.db, &ChatQuery { offset: 4, ..q }).await.unwrap();
        assert_eq!((p.items.len(), p.has_more), (1, false));
        let p = list(&f.db, &ChatQuery { unread: true, ..Default::default() }).await.unwrap();
        assert_eq!(p.items.iter().map(|c| c.peer.as_str()).collect::<Vec<_>>(), ["p2@x.me"]);
        let p = list(&f.db, &ChatQuery { text: Some("name P3".into()), ..Default::default() }).await.unwrap();
        assert_eq!(p.items.len(), 1);
    }

    #[tokio::test]
    async fn bcc_learned_later_adds_the_chat() {
        let f = fixture().await;
        f.add(SENT, "s1", ME, &["mark@x.me"], &[], &[], 10, true).await;
        sqlx::query("UPDATE messages SET bcc_json = NULL").execute(&f.db).await.unwrap();
        assert_eq!(messages::uids_without_bcc(&f.db, SENT, 1, 10).await.unwrap(), [1]);
        messages::set_bcc(&f.db, SENT, 1, &[(1, addrs(&["hidden@x.me"]))]).await.unwrap();
        assert!(messages::uids_without_bcc(&f.db, SENT, 1, 10).await.unwrap().is_empty());
        assert_eq!(f.ids("hidden@x.me").await, ["s1"]);
    }

    #[tokio::test]
    async fn upgrade_indexes_mail_that_is_already_cached() {
        let dir = std::env::temp_dir().join(format!("mlv-chat-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let url = format!("sqlite://{}/old.db?mode=rwc", dir.to_string_lossy().replace('\\', "/"));
        let db = sqlx::SqlitePool::connect(&url).await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql")).execute(&db).await.unwrap();
        account(&db, "a", ME, 1).await;
        for (uid, to) in [(1, addrs(&["Mark@x.me"])), (2, "not json".to_string())] {
            sqlx::query("INSERT INTO messages (account_id, folder_id, uidvalidity, uid, from_email, to_json, date) VALUES ('a', 2, 1, ?, ?, ?, 5)")
                .bind(uid)
                .bind(ME)
                .bind(to)
                .execute(&db)
                .await
                .unwrap();
        }
        sqlx::raw_sql(include_str!("../../migrations/0002_chat_view.sql")).execute(&db).await.unwrap();
        let chats = list(&db, &ChatQuery::default()).await.unwrap().items;
        assert_eq!(chats.iter().map(|c| c.peer.as_str()).collect::<Vec<_>>(), ["mark@x.me"]);
        db.close().await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
