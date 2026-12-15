//! SQLite local cache. Opening performs migrations and an integrity check;
//! a corrupted database is quarantined and rebuilt (account definitions are
//! restored from a JSON backup that never contains secrets).

pub mod accounts;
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

/// Opens the database, running migrations. Returns the pool and whether the
/// database had to be recreated (caller restores accounts from backup).
pub async fn open(path: &Path) -> AppResult<(Db, bool)> {
    let attempt = async {
        let pool = connect(path).await?;
        if !check_integrity(&pool).await {
            pool.close().await;
            return Err(crate::error::AppError::Database("integrity check failed".into()));
        }
        sqlx::migrate!("./migrations").run(&pool).await?;
        Ok::<_, crate::error::AppError>(pool)
    }
    .await;

    match attempt {
        Ok(pool) => Ok((pool, false)),
        Err(e) => {
            tracing::error!(error = %e, "local database unusable; quarantining and rebuilding");
            quarantine(path);
            let pool = connect(path).await?;
            sqlx::migrate!("./migrations").run(&pool).await?;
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
