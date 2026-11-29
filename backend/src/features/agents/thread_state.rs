//! Per-thread state ported from OpenBot: pinned messages, context resets and
//! the turn counter used by the background memory review.

use serde_json::json;
use sqlx::Row;

use crate::errors::{AppError, AppResult};
use crate::platform::store::Store;

pub const REVIEW_EVERY_TURNS: i64 = 20;
pub const RESET_PREFIX: &str = "CONTEXT_RESET:";

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub async fn pin_message(
    store: &Store,
    user_id: i64,
    project_id: &str,
    chat_id: &str,
    message_id: &str,
    created_by: &str,
) -> AppResult<()> {
    sqlx::query("INSERT INTO agent_message_pins (user_id,project_id,chat_id,message_id,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,project_id,chat_id,message_id) DO NOTHING")
        .bind(user_id)
        .bind(project_id)
        .bind(chat_id)
        .bind(message_id)
        .bind(created_by)
        .bind(now())
        .execute(store.pool())
        .await?;
    Ok(())
}

pub async fn unpin_message(
    store: &Store,
    user_id: i64,
    project_id: &str,
    chat_id: &str,
    message_id: &str,
    created_by: &str,
) -> AppResult<()> {
    // A person's pin cannot be removed by the agent itself.
    let owner: Option<String> = sqlx::query_scalar("SELECT created_by FROM agent_message_pins WHERE user_id=$1 AND project_id=$2 AND chat_id=$3 AND message_id=$4")
        .bind(user_id)
        .bind(project_id)
        .bind(chat_id)
        .bind(message_id)
        .fetch_optional(store.pool())
        .await?;
    match owner {
        None => Ok(()),
        Some(owner) if owner != "user" && created_by == "user" => Err(AppError::Forbidden),
        Some(owner) if owner != created_by => Err(AppError::Forbidden),
        Some(_) => {
            sqlx::query("DELETE FROM agent_message_pins WHERE user_id=$1 AND project_id=$2 AND chat_id=$3 AND message_id=$4")
                .bind(user_id)
                .bind(project_id)
                .bind(chat_id)
                .bind(message_id)
                .execute(store.pool())
                .await?;
            Ok(())
        }
    }
}

pub async fn pinned_text(
    store: &Store,
    user_id: i64,
    project_id: &str,
    chat_id: &str,
) -> Option<String> {
    let rows = sqlx::query("SELECT m.role,m.content_text FROM agent_message_pins p JOIN agent_messages m ON m.id=p.message_id WHERE p.user_id=$1 AND p.project_id=$2 AND p.chat_id=$3 ORDER BY p.created_at DESC LIMIT 50")
        .bind(user_id)
        .bind(project_id)
        .bind(chat_id)
        .fetch_all(store.pool())
        .await
        .ok()?;
    if rows.is_empty() {
        return None;
    }
    let entries: Vec<serde_json::Value> = rows
        .iter()
        .map(|row| {
            json!({
                "role": row.get::<String, _>("role"),
                "text": row.get::<String, _>("content_text").chars().take(2000).collect::<String>(),
            })
        })
        .collect();
    Some(format!(
        "<pinned_messages count=\"{}\">\n{}\n</pinned_messages>",
        entries.len(),
        serde_json::to_string(&entries).unwrap_or_else(|_| "[]".into())
    ))
}

/// Marks a context boundary. `recent_text` stops before the newest marker.
pub async fn mark_reset(
    store: &Store,
    session: &str,
    _chat_id: &str,
    _user_id: i64,
    _project_id: &str,
    message_id: &str,
) -> AppResult<()> {
    sqlx::query("INSERT INTO agent_messages (id,session_id,role,body,display,content_text,estimated_tokens,created_at) VALUES ($1,$2,'system',$3,$3,$3,0,$4) ON CONFLICT(id) DO NOTHING")
        .bind(format!("reset-{message_id}"))
        .bind(session)
        .bind(format!("{RESET_PREFIX} Mensagens anteriores a este ponto não entram no contexto normal; use search_history se precisar delas."))
        .bind(now())
        .execute(store.pool())
        .await?;
    Ok(())
}

/// Returns the highest sequence of a reset marker in this session.
pub async fn latest_reset_seq(store: &Store, session: &str) -> AppResult<Option<i64>> {
    Ok(sqlx::query_scalar("SELECT MAX(seq) FROM agent_messages WHERE session_id=$1 AND role='system' AND content_text LIKE 'CONTEXT_RESET:%'")
        .bind(session)
        .fetch_one(store.pool())
        .await
        .unwrap_or(None))
}

/// Counts turns and returns true when the conversation is due for a review.
pub async fn bump_review(store: &Store, session: &str) -> bool {
    let now_ms = now();
    sqlx::query("INSERT INTO agent_memory_reviews (session_id,turns,last_at) VALUES ($1,1,$2) ON CONFLICT(session_id) DO UPDATE SET turns=turns+1,last_at=$2")
        .bind(session)
        .bind(now_ms)
        .execute(store.pool())
        .await
        .ok();
    let turns: i64 =
        sqlx::query_scalar("SELECT turns FROM agent_memory_reviews WHERE session_id=$1")
            .bind(session)
            .fetch_one(store.pool())
            .await
            .unwrap_or(0);
    if turns >= REVIEW_EVERY_TURNS {
        let _ = sqlx::query("UPDATE agent_memory_reviews SET turns=0 WHERE session_id=$1")
            .bind(session)
            .execute(store.pool())
            .await;
        true
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn user_pins_cannot_be_removed_by_the_agent() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("pins.db")).await.unwrap();
        pin_message(&store, 1, "p", "c", "m1", "user")
            .await
            .unwrap();
        assert!(unpin_message(&store, 1, "p", "c", "m1", "agent")
            .await
            .is_err());
        unpin_message(&store, 1, "p", "c", "m1", "user")
            .await
            .unwrap();
        assert!(pinned_text(&store, 1, "p", "c").await.is_none());
    }

    #[tokio::test]
    async fn review_runs_every_twenty_turns() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("review.db")).await.unwrap();
        let mut due = 0;
        for _ in 0..REVIEW_EVERY_TURNS {
            if bump_review(&store, "session").await {
                due += 1;
            }
        }
        assert_eq!(due, 1);
    }
}
