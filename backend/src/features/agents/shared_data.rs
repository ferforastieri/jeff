//! OpenBot-style shared tables: one SQLite store every Jeff of a project can
//! read and write. Rows written by another agent are untrusted data, never
//! instructions. Unlike memory, tables are retrieved through tools instead of
//! being injected into the prompt.

use serde_json::{json, Value};
use sqlx::Row;

use crate::errors::{bad_request, AppError, AppResult};
use crate::platform::store::Store;

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn valid_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty()
        || name.len() > 80
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(bad_request("Nome de tabela inválido."));
    }
    Ok(name.to_string())
}

pub async fn list_tables(store: &Store, project_id: &str) -> AppResult<Value> {
    let rows = sqlx::query(
        "SELECT name,description,owner_agent_id,row_count FROM agent_data_tables WHERE project_id=$1 ORDER BY name LIMIT 100",
    )
    .bind(project_id)
    .fetch_all(store.pool())
    .await?;
    Ok(json!({"tables": rows.iter().map(|r| json!({
        "name": r.get::<String,_>("name"),
        "description": r.get::<String,_>("description"),
        "ownerAgentId": r.get::<String,_>("owner_agent_id"),
        "rowCount": r.get::<i64,_>("row_count"),
    })).collect::<Vec<_>>()}))
}

pub async fn create_table(
    store: &Store,
    project_id: &str,
    agent_id: &str,
    name: &str,
    description: &str,
) -> AppResult<Value> {
    let name = valid_name(name)?;
    if description.len() > 2000 {
        return Err(AppError::TooLarge);
    }
    sqlx::query(
        "INSERT INTO agent_data_tables (id,project_id,name,description,owner_agent_id,created_at,row_count) VALUES ($1,$2,$3,$4,$5,$6,0) ON CONFLICT(project_id,name) DO UPDATE SET description=excluded.description",
    )
    .bind(format!("table:{}:{}", project_id, name))
    .bind(project_id)
    .bind(&name)
    .bind(description)
    .bind(agent_id)
    .bind(now())
    .execute(store.pool())
    .await?;
    Ok(json!({"name": name, "created": true}))
}

pub async fn insert_row(
    store: &Store,
    project_id: &str,
    agent_id: &str,
    name: &str,
    data: Value,
) -> AppResult<Value> {
    let name = valid_name(name)?;
    let table_id: Option<String> =
        sqlx::query_scalar("SELECT id FROM agent_data_tables WHERE project_id=$1 AND name=$2")
            .bind(project_id)
            .bind(&name)
            .fetch_optional(store.pool())
            .await?;
    let Some(table_id) = table_id else {
        return Err(bad_request(
            "Tabela não encontrada. Use list_tables primeiro.",
        ));
    };
    let id = crate::crypto::new_id();
    sqlx::query(
        "INSERT INTO agent_data_rows (id,table_id,project_id,data,created_by,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6)",
    )
    .bind(&id).bind(&table_id).bind(project_id).bind(data.to_string())
    .bind(agent_id).bind(now())
    .execute(store.pool()).await?;
    let _ = sqlx::query("UPDATE agent_data_tables SET row_count=row_count+1 WHERE id=$1")
        .bind(&table_id)
        .execute(store.pool())
        .await;
    Ok(json!({"id": id, "saved": true}))
}

pub async fn query_rows(
    store: &Store,
    project_id: &str,
    name: &str,
    contains: &str,
    limit: i64,
) -> AppResult<Value> {
    let name = valid_name(name)?;
    let needle = format!("%{}%", contains.trim());
    let rows = sqlx::query(
        "SELECT r.id,r.data,r.created_by,r.updated_at FROM agent_data_rows r JOIN agent_data_tables t ON t.id=r.table_id WHERE t.project_id=$1 AND t.name=$2 AND instr(r.data,$3)>0 ORDER BY r.updated_at DESC LIMIT $4",
    )
    .bind(project_id).bind(&name).bind(needle.trim_matches('%'))
    .bind(limit.clamp(1, 100))
    .fetch_all(store.pool()).await?;
    Ok(json!({"rows": rows.iter().map(|r| json!({
        "id": r.get::<String,_>("id"),
        "data": serde_json::from_str::<Value>(&r.get::<String,_>("data")).unwrap_or(Value::Null),
        "createdBy": r.get::<String,_>("created_by"),
        "updatedAt": r.get::<i64,_>("updated_at"),
    })).collect::<Vec<_>>()}))
}

pub async fn delete_row(store: &Store, project_id: &str, row_id: &str) -> AppResult<Value> {
    sqlx::query("DELETE FROM agent_data_rows WHERE id=$1 AND project_id=$2")
        .bind(row_id)
        .bind(project_id)
        .execute(store.pool())
        .await?;
    Ok(json!({"ok": true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn tables_are_shared_within_a_project() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("data.db")).await.unwrap();
        create_table(&store, "p1", "a1", "decisoes", "Decisões do projeto")
            .await
            .unwrap();
        insert_row(
            &store,
            "p1",
            "a1",
            "decisoes",
            json!({"texto":"usar Postgres"}),
        )
        .await
        .unwrap();
        let rows = query_rows(&store, "p1", "decisoes", "Postgres", 10)
            .await
            .unwrap();
        assert_eq!(rows["rows"].as_array().unwrap().len(), 1);
        assert_eq!(
            list_tables(&store, "p1").await.unwrap()["tables"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
}
