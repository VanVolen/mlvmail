//! SQLite local cache. Opening performs migrations and an integrity check;
//! a corrupted database is quarantined and rebuilt (account definitions are
//! restored from a JSON backup that never contains secrets).

pub mod accounts;
pub mod chats;
pub mod contacts;
pub mod folders;
pub mod messages;
pub mod misc;
pub mod outbox;

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::SqlitePool;

use crate::error::AppResult;

pub type Db = SqlitePool;

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

async fn connect(path: &Path) -> AppResult<Db> {
    let url = format!("sqlite://{}", path.to_string_lossy().replace('\\', "/"));
    let opts = SqliteConnectOptions::from_str(&url)
        .map_err(|e| crate::error::AppError::Database(e.to_string()))?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(10));
    let pool = SqlitePoolOptions::new()
        .max_connections(6)
        .connect_with(opts)
        .await?;
    Ok(pool)
}

async fn check_integrity(pool: &Db) -> bool {
    match sqlx::query_scalar::<_, String>("PRAGMA quick_check").fetch_one(pool).await {
        Ok(result) => result == "ok",
        Err(_) => false,
    }
}

static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// sqlx checksums each migration's raw bytes. A build made from a checkout
/// with different line endings (CRLF vs LF) embeds the same SQL with a
/// different checksum and would refuse to open an existing database. When the
/// stored checksum matches the same migration with only its line endings
/// changed, record the current checksum instead. Real content changes are
/// still rejected by the migrator.
async fn repair_line_ending_checksums(pool: &Db) -> AppResult<()> {
    use sha2::{Digest, Sha384};

    let has_table: Option<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .fetch_optional(pool)
    .await?;
    if has_table.is_none() {
        return Ok(());
    }

    let applied: Vec<(i64, Vec<u8>)> =
        sqlx::query_as("SELECT version, checksum FROM _sqlx_migrations")
            .fetch_all(pool)
            .await?;
    for (version, stored) in applied {
        let Some(migration) = MIGRATOR.iter().find(|m| m.version == version) else {
            continue;
        };
        if stored.as_slice() == migration.checksum.as_ref() {
            continue;
        }
        let lf = migration.sql.replace("\r\n", "\n");
        let crlf = lf.replace('\n', "\r\n");
        let same_sql = [lf, crlf]
            .iter()
            .any(|sql| Sha384::digest(sql.as_bytes()).as_slice() == stored.as_slice());
        if same_sql {
            tracing::info!(version, "migration checksum differed only by line endings; updating");
            sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = ?")
                .bind(migration.checksum.as_ref())
                .bind(version)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}

/// Opens the database, running migrations. Returns the pool and whether the
/// database had to be recreated (caller restores accounts from backup).
pub async fn open(path: &Path) -> AppResult<(Db, bool)> {
    let pool = connect(path).await?;
    let attempt = async {
        if !check_integrity(&pool).await {
            return Err(crate::error::AppError::Database("integrity check failed".into()));
        }
        repair_line_ending_checksums(&pool).await?;
        MIGRATOR.run(&pool).await?;
        Ok::<_, crate::error::AppError>(())
    }
    .await;

    match attempt {
        Ok(()) => Ok((pool, false)),
        Err(e) => {
            tracing::error!(error = %e, "local database unusable; quarantining and rebuilding");
            // The pool must be closed first: Windows cannot rename a file
            // that is still open.
            pool.close().await;
            quarantine(path);
            let pool = connect(path).await?;
            MIGRATOR.run(&pool).await?;
            Ok((pool, true))
        }
    }
}

fn quarantine(path: &Path) {
    let stamp = chrono::Utc::now().format("%Y%m%d%H%M%S");
    for suffix in ["", "-wal", "-shm"] {
        let src = PathBuf::from(format!("{}{}", path.display(), suffix));
        if src.exists() {
            let dst = PathBuf::from(format!("{}.corrupt-{}{}", path.display(), stamp, suffix));
            if let Err(e) = std::fs::rename(&src, &dst) {
                tracing::warn!(error = %e, "could not move corrupted database file");
                let _ = std::fs::remove_file(&src);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha384};

    #[tokio::test]
    async fn opens_database_migrated_by_build_with_other_line_endings() {
        let dir = std::env::temp_dir().join(format!("mlv-db-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.db");

        let (pool, rebuilt) = open(&path).await.unwrap();
        assert!(!rebuilt);
        sqlx::query("INSERT INTO settings (key, value) VALUES ('probe', '1')")
            .execute(&pool)
            .await
            .unwrap();

        // Pretend migration 1 was recorded by a build with the other line endings.
        let first = MIGRATOR.iter().next().unwrap();
        let other = if first.sql.contains("\r\n") {
            first.sql.replace("\r\n", "\n")
        } else {
            first.sql.replace('\n', "\r\n")
        };
        sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = ?")
            .bind(Sha384::digest(other.as_bytes()).to_vec())
            .bind(first.version)
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let (pool, rebuilt) = open(&path).await.unwrap();
        assert!(!rebuilt, "database must be kept, not rebuilt");
        let probe: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key = 'probe'")
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(probe.as_deref(), Some("1"));
        pool.close().await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
