//! Layered agent memory, ported from OpenBot: durable scoped notes, an
//! essential/searchable selection and a byte-capped prompt block. Facts, not a
//! log of work — the conversation transcript stays in `agent_messages`.

use serde_json::{json, Value};
use sqlx::Row;

use crate::errors::{bad_request, AppError, AppResult};
use crate::platform::store::Store;

/// OpenBot's budget for always-on memories. Everything else stays searchable.
pub const MEMORY_BUDGET_BYTES: usize = 8 * 1024;
const MEMORY_TEXT_LIMIT: usize = 2000;

pub fn normalize_text(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[derive(Debug, Clone)]
pub struct AgentMemory {
    pub id: String,
    pub text: String,
    pub origin: String,
    pub source_id: Option<String>,
    pub inclusion: String,
    pub user_controlled: bool,
    pub updated_at: i64,
}

/// Saves a note for one agent. Repeating an existing note only refreshes it;
/// it does not create a duplicate. The caller chooses the initial inclusion.
pub async fn remember(
    store: &Store,
    user_id: i64,
    project_id: &str,
    agent_id: &str,
    content: &str,
    source_id: Option<&str>,
    inclusion: &str,
) -> AppResult<String> {
    let text = content.trim();
    if text.is_empty() || text.chars().count() > MEMORY_TEXT_LIMIT {
        return Err(bad_request("A memória deve ter entre 1 e 2000 caracteres."));
    }
    if !["essential", "searchable"].contains(&inclusion) {
        return Err(bad_request("inclusion deve ser essential ou searchable."));
    }
    let normalized = normalize_text(text);
    let at = now();
    let id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM agent_memory_store WHERE user_id=$1 AND project_id=$2 AND agent_id=$3 AND normalized=$4",
    )
    .bind(user_id)
    .bind(project_id)
    .bind(agent_id)
    .bind(&normalized)
    .fetch_optional(store.pool())
    .await?;
    let id = if let Some(existing) = id {
        sqlx::query("UPDATE agent_memory_store SET text=$1, origin='agent', source_id=$2, updated_at=$3 WHERE id=$4")
            .bind(text)
            .bind(source_id)
            .bind(at)
            .bind(&existing)
            .execute(store.pool())
            .await?;
        existing
    } else {
        let id = crate::crypto::new_id();
        sqlx::query("INSERT INTO agent_memory_store (id,user_id,project_id,agent_id,text,normalized,origin,source_id,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,'agent',$7,$8,$8)")
            .bind(&id)
            .bind(user_id)
            .bind(project_id)
            .bind(agent_id)
            .bind(text)
            .bind(&normalized)
            .bind(source_id)
            .bind(at)
            .execute(store.pool())
            .await?;
        id
    };
    sqlx::query("INSERT INTO agent_memory_selections (user_id,project_id,agent_id,memory_id,inclusion,user_controlled,revision) VALUES ($1,$2,$3,$4,$5,0,1) ON CONFLICT(user_id,project_id,agent_id,memory_id) DO NOTHING")
        .bind(user_id)
        .bind(project_id)
        .bind(agent_id)
        .bind(&id)
        .bind(inclusion)
        .execute(store.pool())
        .await?;
    Ok(id)
}

const SELECT: &str = "SELECT m.id,m.text,m.origin,m.source_id,m.updated_at,
        COALESCE(s.inclusion,'searchable') AS inclusion,
        COALESCE(s.user_controlled,0) AS user_controlled
 FROM agent_memory_store m LEFT JOIN agent_memory_selections s
   ON s.memory_id=m.id AND s.user_id=m.user_id AND s.project_id=m.project_id AND s.agent_id=m.agent_id";

fn from_row(row: &sqlx::sqlite::SqliteRow) -> AppResult<AgentMemory> {
    Ok(AgentMemory {
        id: row.try_get("id")?,
        text: row.try_get("text")?,
        origin: row.try_get("origin")?,
        source_id: row.try_get("source_id")?,
        inclusion: row.try_get("inclusion")?,
        user_controlled: row.try_get::<i64, _>("user_controlled")? != 0,
        updated_at: row.try_get("updated_at")?,
    })
}

pub async fn list(
    store: &Store,
    user_id: i64,
    project_id: &str,
    agent_id: &str,
) -> AppResult<Vec<AgentMemory>> {
    let sql = format!("{SELECT} WHERE m.user_id=$1 AND m.project_id=$2 AND m.agent_id=$3 ORDER BY m.updated_at DESC LIMIT 200");
    let rows = sqlx::query(&sql)
        .bind(user_id)
        .bind(project_id)
        .bind(agent_id)
        .fetch_all(store.pool())
        .await?;
    rows.iter().map(from_row).collect()
}

pub async fn search(
    store: &Store,
    user_id: i64,
    project_id: &str,
    agent_id: &str,
    query: &str,
) -> AppResult<Vec<AgentMemory>> {
    let needle = normalize_text(query);
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!("{SELECT} WHERE m.user_id=$1 AND m.project_id=$2 AND m.agent_id=$3 AND instr(m.normalized,$4)>0 ORDER BY m.updated_at DESC LIMIT 20");
    let rows = sqlx::query(&sql)
        .bind(user_id)
        .bind(project_id)
        .bind(agent_id)
        .bind(needle)
        .fetch_all(store.pool())
        .await?;
    rows.iter().map(from_row).collect()
}

/// A user-owned selection cannot be changed by the agent itself.
pub async fn set_inclusion(
    store: &Store,
    user_id: i64,
    project_id: &str,
    agent_id: &str,
    memory_id: &str,
    inclusion: &str,
) -> AppResult<()> {
    if !["essential", "searchable"].contains(&inclusion) {
        return Err(bad_request("inclusion deve ser essential ou searchable."));
    }
    let controlled: Option<i64> = sqlx::query_scalar("SELECT user_controlled FROM agent_memory_selections WHERE user_id=$1 AND project_id=$2 AND agent_id=$3 AND memory_id=$4")
        .bind(user_id)
        .bind(project_id)
        .bind(agent_id)
        .bind(memory_id)
        .fetch_optional(store.pool())
        .await?;
    let Some(controlled) = controlled else {
        return Err(AppError::NotFound);
    };
    if controlled != 0 {
        return Err(AppError::Forbidden);
    }
    sqlx::query("UPDATE agent_memory_selections SET inclusion=$1, revision=revision+1 WHERE user_id=$2 AND project_id=$3 AND agent_id=$4 AND memory_id=$5")
        .bind(inclusion)
        .bind(user_id)
        .bind(project_id)
        .bind(agent_id)
        .bind(memory_id)
        .execute(store.pool())
        .await?;
    Ok(())
}

pub async fn essential(
    store: &Store,
    user_id: i64,
    project_id: &str,
    agent_id: &str,
) -> AppResult<Vec<AgentMemory>> {
    let all = list(store, user_id, project_id, agent_id).await?;
    let mut total = 0usize;
    let mut selected = Vec::new();
    for memory in all {
        if memory.inclusion != "essential" {
            continue;
        }
        let entry = json!({"id": memory.id, "text": memory.text, "origin": memory.origin});
        let size = entry.to_string().len() + 2;
        if total + size + 64 > MEMORY_BUDGET_BYTES {
            break;
        }
        total += size;
        selected.push(memory);
    }
    Ok(selected)
}

/// The block appended to the system prompt. Only essential facts go in; the
/// rest remain reachable through the `search_memories` tool.
pub fn essential_prompt(memories: &[AgentMemory]) -> Option<String> {
    if memories.is_empty() {
        return None;
    }
    let entries: Vec<Value> = memories
        .iter()
        .map(|memory| json!({"id": memory.id, "text": memory.text, "origin": memory.origin}))
        .collect();
    Some(format!(
        "<agent_memories count=\"{}\">\n{}\n</agent_memories>",
        entries.len(),
        serde_json::to_string(&entries).unwrap_or_else(|_| "[]".into())
    ))
}

/// A person can override any selection; the agent-owned path above cannot.
pub async fn set_user_inclusion(
    store: &Store,
    user_id: i64,
    project_id: &str,
    agent_id: &str,
    memory_id: &str,
    inclusion: &str,
) -> AppResult<()> {
    if !["essential", "searchable"].contains(&inclusion) {
        return Err(bad_request("inclusion deve ser essential ou searchable."));
    }
    let result = sqlx::query("UPDATE agent_memory_selections SET inclusion=$1, user_controlled=1, revision=revision+1 WHERE user_id=$2 AND project_id=$3 AND agent_id=$4 AND memory_id=$5")
        .bind(inclusion)
        .bind(user_id)
        .bind(project_id)
        .bind(agent_id)
        .bind(memory_id)
        .execute(store.pool())
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalization_collapses_case_and_spaces() {
        assert_eq!(
            normalize_text("  Prefere   RESPOSTAS curtas "),
            "prefere respostas curtas"
        );
    }

    #[test]
    fn essential_prompt_is_bounded_and_labels_count() {
        let one = AgentMemory {
            id: "m1".into(),
            text: "Prefere respostas curtas.".into(),
            origin: "agent".into(),
            source_id: None,
            inclusion: "essential".into(),
            user_controlled: false,
            updated_at: 1,
        };
        let block = essential_prompt(&[one]).unwrap();
        assert!(block.contains("<agent_memories count=\"1\">"));
        assert!(block.contains("Prefere respostas curtas."));
        assert!(block.len() < MEMORY_BUDGET_BYTES + 128);
    }

    #[tokio::test]
    async fn remembers_searches_and_changes_inclusion() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("memory.db")).await.unwrap();
        let id = remember(
            &store,
            1,
            "p",
            "agente",
            "Prefere respostas curtas",
            None,
            "essential",
        )
        .await
        .unwrap();
        // A repeated fact refreshes the same row.
        let again = remember(
            &store,
            1,
            "p",
            "agente",
            "Prefere respostas curtas",
            None,
            "essential",
        )
        .await
        .unwrap();
        assert_eq!(id, again);
        assert_eq!(list(&store, 1, "p", "agente").await.unwrap().len(), 1);
        assert_eq!(
            search(&store, 1, "p", "agente", "respostas")
                .await
                .unwrap()
                .len(),
            1
        );
        assert_eq!(essential(&store, 1, "p", "agente").await.unwrap().len(), 1);
        set_inclusion(&store, 1, "p", "agente", &id, "searchable")
            .await
            .unwrap();
        assert!(essential(&store, 1, "p", "agente")
            .await
            .unwrap()
            .is_empty());
    }
}
