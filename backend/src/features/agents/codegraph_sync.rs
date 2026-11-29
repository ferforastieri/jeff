//! Incremental CodeGraph sync driven by Jeff's file watcher. A project is
//! marked dirty on `files`/`sync` events; the next `codebase_*` tool call runs
//! `codegraph sync` only when needed, so the index is fresh without paying for
//! a sync on every question.

use crate::platform::store::Store;

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn spawn(
    store: Store,
    mut receiver: tokio::sync::broadcast::Receiver<crate::events::ProjectEvent>,
) {
    tokio::spawn(async move {
        while let Ok(event) = receiver.recv().await {
            if event.event_type != "files" && event.event_type != "sync" {
                continue;
            }
            if event.project_id.is_empty() {
                continue;
            }
            let _ = sqlx::query(
                "INSERT INTO codegraph_sync_state (project_id,dirty,last_event) VALUES ($1,1,$2) \
                 ON CONFLICT(project_id) DO UPDATE SET dirty=1, last_event=excluded.last_event",
            )
            .bind(&event.project_id)
            .bind(now())
            .execute(store.pool())
            .await;
        }
    });
}

pub async fn is_dirty(store: &Store, project_id: &str) -> bool {
    let dirty: Option<i64> =
        sqlx::query_scalar("SELECT dirty FROM codegraph_sync_state WHERE project_id=$1")
            .bind(project_id)
            .fetch_optional(store.pool())
            .await
            .ok()
            .flatten();
    dirty.unwrap_or(1) != 0
}

pub async fn clear(store: &Store, project_id: &str) {
    let _ = sqlx::query(
        "INSERT INTO codegraph_sync_state (project_id,dirty,last_sync) VALUES ($1,0,$2) \
         ON CONFLICT(project_id) DO UPDATE SET dirty=0, last_sync=excluded.last_sync",
    )
    .bind(project_id)
    .bind(now())
    .execute(store.pool())
    .await;
}

/// Runs a sync only if the watcher reported changes since the last index.
pub async fn sync_if_needed(store: &Store, root: &std::path::Path, project_id: &str) -> bool {
    if !is_dirty(store, project_id).await {
        return false;
    }
    if !root.join(".codegraph").exists() {
        return false;
    }
    match super::tools::codegraph_sync_cli(root).await {
        Ok(_) => {
            clear(store, project_id).await;
            true
        }
        Err(error) => {
            tracing::warn!(%error, "codegraph incremental sync failed");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dirty_flag_starts_true_and_is_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("sync.db")).await.unwrap();
        assert!(is_dirty(&store, "p1").await);
        clear(&store, "p1").await;
        assert!(!is_dirty(&store, "p1").await);
    }
}
