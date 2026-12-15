//! INBOX monitoring with IMAP IDLE (RFC 2177) on a dedicated connection,
//! re-issued every 20 minutes (servers may drop IDLE after 30). Falls back
//! to interval polling when the server does not advertise IDLE.

use std::sync::Arc;
use std::time::Duration;

use async_imap::extensions::idle::IdleResponse;

use super::{AccountRuntime, Backoff, SyncManager};
use crate::database::accounts;
use crate::email::imap;
use crate::error::{AppError, AppResult};

const IDLE_REFRESH: Duration = Duration::from_secs(20 * 60);

enum Exit {
    Stop,
    Restart,
}

pub async fn run_idle(mgr: Arc<SyncManager>, rt: Arc<AccountRuntime>) {
    let mut backoff = Backoff::new();
    // Let the first sync pass establish folders and credentials first.
    tokio::select! {
        _ = rt.cancel.cancelled() => return,
        _ = tokio::time::sleep(Duration::from_secs(3)) => {}
    }
    loop {
        match idle_session(&mgr, &rt, &mut backoff).await {
            Ok(Exit::Stop) => break,
            Ok(Exit::Restart) => continue,
            Err(e) => {
                mgr.set_idle_flag(&rt, false);
                let delay = match e {
                    AppError::Auth(_) | AppError::Credentials(_) => Duration::from_secs(1800),
                    _ => backoff.next_delay(),
                };
                tracing::info!(account = %rt.account_id, error = %e, retry_in = ?delay, "idle connection failed");
                tokio::select! {
                    _ = rt.cancel.cancelled() => break,
                    _ = rt.idle_restart.notified() => {}
                    _ = tokio::time::sleep(delay) => {}
                }
            }
        }
    }
    mgr.set_idle_flag(&rt, false);
    tracing::debug!(account = %rt.account_id, "idle task stopped");
}

async fn idle_session(mgr: &Arc<SyncManager>, rt: &Arc<AccountRuntime>, backoff: &mut Backoff) -> AppResult<Exit> {
    let account = accounts::get(&mgr.db, &rt.account_id).await?;
    let params = mgr.params(&account).await?;
    let (mut session, caps) = imap::connect(&params).await?;

    if !caps.idle {
        mgr.set_idle_flag(rt, false);
        let _ = imap::with_timeout(session.logout()).await;
        loop {
            let interval = Duration::from_secs(mgr.settings().sync.poll_interval_secs.clamp(30, 3600));
            tokio::select! {
                _ = rt.cancel.cancelled() => return Ok(Exit::Stop),
                _ = rt.idle_restart.notified() => return Ok(Exit::Restart),
                _ = tokio::time::sleep(interval) => rt.trigger.notify_one(),
            }
        }
    }

    imap::with_timeout(session.select("INBOX")).await?;
    mgr.set_idle_flag(rt, true);
    backoff.reset();

    loop {
        let mut handle = session.idle();
        imap::with_timeout(handle.init()).await?;

        let outcome = {
            let (wait, _stop) = handle.wait_with_timeout(IDLE_REFRESH);
            tokio::select! {
                r = wait => Some(r),
                _ = rt.cancel.cancelled() => None,
                _ = rt.idle_restart.notified() => {
                    return Ok(Exit::Restart);
                }
            }
        };
        let Some(result) = outcome else {
            return Ok(Exit::Stop);
        };

        match result? {
            IdleResponse::NewData(_) => {
                tracing::debug!(account = %rt.account_id, "IDLE: mailbox changed");
                rt.trigger.notify_one();
            }
            IdleResponse::Timeout | IdleResponse::ManualInterrupt => {}
        }
        session = imap::with_timeout(handle.done()).await?;
        // Drain unsolicited responses so the bounded channel never fills.
        while session.unsolicited_responses.try_recv().is_ok() {}
    }
}
