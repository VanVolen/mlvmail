use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};

use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

use crate::database::Db;
use crate::email::attachments::PickedFiles;
use crate::email::synchronization::SyncManager;
use crate::notifications::NavigateTarget;
use crate::settings::AppSettings;

pub struct AppState {
    pub app: AppHandle,
    pub db: Db,
    pub settings: Arc<RwLock<AppSettings>>,
    pub sync: Arc<SyncManager>,
    pub picked: PickedFiles,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub log_dir: PathBuf,
    pub quitting: AtomicBool,
    pub pending_navigation: Mutex<Option<NavigateTarget>>,
    pub operations: Mutex<HashMap<String, CancellationToken>>,
}

impl AppState {
    pub fn settings(&self) -> AppSettings {
        self.settings.read().unwrap().clone()
    }

    pub fn begin_operation(&self, id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        self.operations.lock().unwrap().insert(id.to_string(), token.clone());
        token
    }

    pub fn end_operation(&self, id: &str) {
        self.operations.lock().unwrap().remove(id);
    }

    pub fn cancel_operation(&self, id: &str) {
        if let Some(t) = self.operations.lock().unwrap().remove(id) {
            t.cancel();
        }
    }
}
