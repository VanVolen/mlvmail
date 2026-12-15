//! Tauri command handlers: thin wrappers that validate input and delegate
//! to the email, database and OS-integration modules.

pub mod accounts;
pub mod app;
pub mod attachments;
pub mod compose;
pub mod contacts;
pub mod mail;
