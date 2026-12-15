//! Per-account connection management and background synchronization.
//!
//! Each account uses at most two IMAP connections:
//!  * an "ops" connection (behind a mutex) shared by sync passes and user
//!    actions such as marking read, moving, fetching bodies, appending;
//!  * an "idle" connection that keeps INBOX selected in IDLE (or polls when
//!    the server lacks IDLE) and wakes the sync worker on changes.
//! Other folders are synchronized on a schedule over the ops connection.

pub mod engine;
pub mod idle;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::{Mutex, Notify, OwnedMutexGuard};
use tokio_util::sync::CancellationToken;

use crate::credentials;
use crate::database::accounts::{self, Account};
use crate::database::Db;
use crate::email::imap::{self, Caps, ImapParams, ImapSession};
use crate::error::{AppError, AppResult};
use crate::settings::AppSettings;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ConnState {
    Connecting,
    Connected,
    Syncing,
    Offline,
    Reconnecting,
    AuthRequired,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusInfo {
    pub account_id: String,
    pub state: ConnState,
    pub message: Option<String>,
    pub last_sync: Option<i64>,
    pub idle: bool,
}

struct OpsConn {
    session: ImapSession,
    selected: Option<String>,
    last_used: Instant,
}

pub struct AccountRuntime {
    pub account_id: String,
    conn: Arc<Mutex<Option<OpsConn>>>,
    caps: RwLock<Caps>,
    status: RwLock<StatusInfo>,
    /// Wakes the worker for an Inbox sync (from IDLE, poll timer, or user).
    pub trigger: Notify,
    /// Requests a full sync of all folders.
    pub full_trigger: Notify,
    /// Asks the IDLE task to drop its connection and reconnect.
    pub idle_restart: Notify,
    /// Set after sleep/resume: the ops connection must be re-established.
    stale: AtomicBool,
    pub cancel: CancellationToken,
}

impl AccountRuntime {
    fn new(account_id: &str) -> Self {
        Self {
            account_id: account_id.to_string(),
            conn: Arc::new(Mutex::new(None)),
            caps: RwLock::new(Caps::default()),
            status: RwLock::new(StatusInfo {
                account_id: account_id.to_string(),
                state: ConnState::Connecting,
                message: None,
                last_sync: None,
                idle: false,
            }),
            trigger: Notify::new(),
            full_trigger: Notify::new(),
            idle_restart: Notify::new(),
            stale: AtomicBool::new(false),
            cancel: CancellationToken::new(),
        }
    }

    pub fn caps(&self) -> Caps {
        self.caps.read().unwrap().clone()
    }

    pub fn status(&self) -> StatusInfo {
        self.status.read().unwrap().clone()
    }
}

/// Exclusive access to an account's ops connection.
pub struct OpsGuard {
    guard: OwnedMutexGuard<Option<OpsConn>>,
    pub rt: Arc<AccountRuntime>,
    mgr: Arc<SyncManager>,
}

#[derive(Debug, Clone)]
pub struct SelectedInfo {
    pub uidvalidity: i64,
    pub uidnext: Option<i64>,
    pub highest_modseq: Option<i64>,
    pub exists: u32,
}

impl OpsGuard {
    pub fn session(&mut self) -> &mut ImapSession {
        &mut self.guard.as_mut().expect("ops connection present").session
    }

    pub fn caps(&self) -> Caps {
        self.rt.caps()
    }

    /// Drops the connection; the next `ops()` call reconnects.
    pub fn invalidate(&mut self) {
        *self.guard = None;
    }

    /// Converts a result, discarding the connection on transport failures.
    pub fn check<T>(&mut self, r: AppResult<T>) -> AppResult<T> {
        if let Err(e) = &r {
            if e.is_connection_error() {
                self.invalidate();
                self.mgr.set_status(&self.rt, ConnState::Reconnecting, Some(e.to_string()));
            }
        }
        r
    }

    /// SELECT (always issues the command to get fresh mailbox state).
    pub async fn select(&mut self, name: &str) -> AppResult<SelectedInfo> {
        let condstore = self.caps().condstore;
        let session = self.session();
        let r = if condstore {
            imap::with_timeout(session.select_condstore(name)).await
        } else {
            imap::with_timeout(session.select(name)).await
        };
        let r = self.check(r);
        let mbox = r?;
        if let Some(c) = self.guard.as_mut() {
            c.selected = Some(name.to_string());
            c.last_used = Instant::now();
        }
        Ok(SelectedInfo {
            uidvalidity: mbox.uid_validity.unwrap_or(0) as i64,
            uidnext: mbox.uid_next.map(|u| u as i64),
            highest_modseq: mbox.highest_modseq.map(|m| m as i64),
            exists: mbox.exists,
        })
    }

    /// Verifies the selected mailbox still has the expected UIDVALIDITY.
    pub async fn select_checked(&mut self, name: &str, uidvalidity: i64) -> AppResult<()> {
        let info = self.select(name).await?;
        if info.uidvalidity != uidvalidity {
            self.rt.full_trigger.notify_one();
            return Err(AppError::Imap(
                "This folder was reset on the server. MLV Mail is resynchronizing it; please try again in a moment.".into(),
            ));
        }
        Ok(())
    }

    pub fn touch(&mut self) {
        if let Some(c) = self.guard.as_mut() {
            c.last_used = Instant::now();
        }
    }
}

pub struct SyncManager {
    pub db: Db,
    pub app: AppHandle,
    pub settings: Arc<RwLock<AppSettings>>,
    pub cache_dir: PathBuf,
    runtimes: RwLock<HashMap<String, Arc<AccountRuntime>>>,
    online: AtomicBool,
}

impl SyncManager {
    pub fn new(db: Db, app: AppHandle, settings: Arc<RwLock<AppSettings>>, cache_dir: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            db,
            app,
            settings,
            cache_dir,
            runtimes: RwLock::new(HashMap::new()),
            online: AtomicBool::new(true),
        })
    }

    pub fn settings(&self) -> AppSettings {
        self.settings.read().unwrap().clone()
    }

    pub fn is_online(&self) -> bool {
        self.online.load(Ordering::Relaxed)
    }

    pub fn runtime(&self, account_id: &str) -> AppResult<Arc<AccountRuntime>> {
        self.runtimes
            .read()
            .unwrap()
            .get(account_id)
            .cloned()
            .ok_or_else(|| AppError::Offline("Synchronization is disabled for this account".into()))
    }

    pub fn statuses(&self) -> Vec<StatusInfo> {
        self.runtimes.read().unwrap().values().map(|r| r.status()).collect()
    }

    pub fn set_status(&self, rt: &AccountRuntime, state: ConnState, message: Option<String>) {
        let info = {
            let mut s = rt.status.write().unwrap();
            if state == ConnState::Connected {
                s.last_sync = Some(chrono::Utc::now().timestamp());
            }
            s.state = state.clone();
            s.message = message;
            s.clone()
        };
        let online = self
            .runtimes
            .read()
            .unwrap()
            .values()
            .any(|r| matches!(r.status.read().unwrap().state, ConnState::Connected | ConnState::Syncing));
        self.online.store(online || state == ConnState::Connected, Ordering::Relaxed);
        let _ = self.app.emit("sync-status", info);
    }

    pub fn set_idle_flag(&self, rt: &AccountRuntime, idle: bool) {
        let info = {
            let mut s = rt.status.write().unwrap();
            s.idle = idle;
            s.clone()
        };
        let _ = self.app.emit("sync-status", info);
    }

    pub async fn start_all(self: &Arc<Self>) -> AppResult<()> {
        for a in accounts::list(&self.db).await? {
            if a.sync_enabled {
                self.start(&a.id);
            }
        }
        self.spawn_resume_watcher();
        Ok(())
    }

    pub fn start(self: &Arc<Self>, account_id: &str) {
        if self.runtimes.read().unwrap().contains_key(account_id) {
            return;
        }
        let rt = Arc::new(AccountRuntime::new(account_id));
        self.runtimes.write().unwrap().insert(account_id.to_string(), rt.clone());
        tauri::async_runtime::spawn(engine::run_worker(self.clone(), rt.clone()));
        tauri::async_runtime::spawn(idle::run_idle(self.clone(), rt));
    }

    pub fn stop(&self, account_id: &str) {
        if let Some(rt) = self.runtimes.write().unwrap().remove(account_id) {
            rt.cancel.cancel();
        }
    }

    pub fn restart(self: &Arc<Self>, account_id: &str) {
        self.stop(account_id);
        self.start(account_id);
    }

    pub fn stop_all(&self) {
        for (_, rt) in self.runtimes.write().unwrap().drain() {
            rt.cancel.cancel();
        }
    }

    /// Wakes every account for an immediate check (tray "Check Mail Now").
    pub fn check_all(&self, full: bool) {
        for rt in self.runtimes.read().unwrap().values() {
            if full {
                rt.full_trigger.notify_one();
            } else {
                rt.trigger.notify_one();
            }
            rt.idle_restart.notify_one();
        }
    }

    pub async fn params(&self, account: &Account) -> AppResult<ImapParams> {
        let password = credentials::load(&account.id, credentials::Kind::Imap)?;
        ImapParams::from_account(account, password)
    }

    /// Acquires the account's ops connection, connecting if necessary.
    pub async fn ops(self: &Arc<Self>, account_id: &str) -> AppResult<OpsGuard> {
        let rt = self.runtime(account_id)?;
        let mut guard = rt.conn.clone().lock_owned().await;

        if rt.stale.swap(false, Ordering::Relaxed) {
            *guard = None;
        }
        // Long-unused connections may have been dropped by the server.
        let needs_check = guard.as_ref().map(|c| c.last_used.elapsed() > Duration::from_secs(240)).unwrap_or(false);
        if needs_check {
            let alive = match guard.as_mut() {
                Some(c) => imap::with_timeout(c.session.noop()).await.is_ok(),
                None => false,
            };
            if !alive {
                *guard = None;
            } else if let Some(c) = guard.as_mut() {
                c.last_used = Instant::now();
            }
        }

        if guard.is_none() {
            let account = accounts::get(&self.db, account_id).await?;
            let params = self.params(&account).await?;
            let (session, caps) = imap::connect(&params).await?;
            *rt.caps.write().unwrap() = caps;
            *guard = Some(OpsConn { session, selected: None, last_used: Instant::now() });
        }
        Ok(OpsGuard { guard, rt, mgr: self.clone() })
    }

    /// Detects system sleep/resume via wall-clock jumps and forces reconnects.
    fn spawn_resume_watcher(self: &Arc<Self>) {
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            let tick = Duration::from_secs(15);
            let mut last_wall = SystemTime::now();
            loop {
                tokio::time::sleep(tick).await;
                let now = SystemTime::now();
                let elapsed = now.duration_since(last_wall).unwrap_or_default();
                last_wall = now;
                if elapsed > tick + Duration::from_secs(45) {
                    tracing::info!(gap_secs = elapsed.as_secs(), "resume from sleep detected; reconnecting");
                    for rt in me.runtimes.read().unwrap().values() {
                        rt.stale.store(true, Ordering::Relaxed);
                        rt.idle_restart.notify_one();
                        rt.trigger.notify_one();
                    }
                }
            }
        });
    }
}

/// Bounded exponential backoff with jitter.
pub struct Backoff {
    attempt: u32,
}

impl Backoff {
    pub fn new() -> Self {
        Self { attempt: 0 }
    }
    pub fn reset(&mut self) {
        self.attempt = 0;
    }
    pub fn next_delay(&mut self) -> Duration {
        use rand::Rng;
        let base = 2u64.saturating_pow(self.attempt.min(8)).min(300);
        self.attempt = self.attempt.saturating_add(1);
        let jitter = rand::thread_rng().gen_range(0..=base.max(1) * 250);
        Duration::from_secs(base.max(2)) + Duration::from_millis(jitter)
    }
}
