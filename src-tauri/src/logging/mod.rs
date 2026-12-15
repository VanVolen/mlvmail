//! Structured logging to a daily-rotated file in the app's log directory.
//! Log statements in this codebase never include passwords, message bodies
//! or full addresses beyond what is needed to diagnose connection problems.

use std::path::Path;

use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::{fmt, prelude::*, EnvFilter};

pub fn init(log_dir: &Path, debug: bool) -> Option<WorkerGuard> {
    if std::fs::create_dir_all(log_dir).is_err() {
        return None;
    }
    let file_appender = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix("mlv-mail")
        .filename_suffix("log")
        .max_log_files(7)
        .build(log_dir)
        .ok()?;
    let (writer, guard) = tracing_appender::non_blocking(file_appender);
    let default_level = if debug { "debug" } else { "info" };
    let filter = EnvFilter::try_from_env("MLV_MAIL_LOG")
        .unwrap_or_else(|_| EnvFilter::new(format!("mlv_mail_lib={default_level},warn")));

    let registry = tracing_subscriber::registry()
        .with(filter)
        .with(fmt::layer().with_writer(writer).with_ansi(false).with_target(true));

    #[cfg(debug_assertions)]
    let registry = registry.with(fmt::layer().with_writer(std::io::stderr));

    let _ = registry.try_init();
    Some(guard)
}
