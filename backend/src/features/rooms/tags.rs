use serde::Serialize;
use serde_json::json;
use sqlx::Row;

use crate::errors::{bad_request, AppError, AppResult};
use crate::platform::store::Store;

use super::models::now_ms;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub all_channels: bool,
    pub icon: String,
    pub channel_ids: Vec<String>,
}

const DEFAULT_OWNER: &str = "tag-dono";
const DEFAULT_MEMBER: &str = "tag-membro";

fn new_id() -> String {
    crate::crypto::new_id()
}

/// Tag icons are names from the web icon set, not uploaded files.
fn clean_tag_icon(value: &str) -> AppResult<String> {
    let icon = value.trim();
    if icon.is_empty() {
        return Ok(String::new());
    }
    let valid = icon.len() <= 40 && icon.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !valid {
        return Err(bad_request("Escolha um ícone válido."));
    }
    Ok(icon.to_string())
}

async fn channel_ids(store: &Store, tag_id: &str) -> AppResult<Vec<String>> {
    let rows = sqlx::query(
        "SELECT tc.room_id FROM tag_channels tc JOIN rooms r ON r.id = tc.room_id
         WHERE tc.tag_id = $1 AND r.kind = 'room' ORDER BY r.name",
    )
    .bind(tag_id)
    .fetch_all(store.pool())
    .await?;
    Ok(rows
        .iter()
        .map(|row| row.get::<String, _>("room_id"))
        .collect())
}

async fn tag_from_row(store: &Store, row: &sqlx::sqlite::SqliteRow) -> AppResult<Tag> {
    let id: String = row.try_get("id")?;
    Ok(Tag {
        channel_ids: channel_ids(store, &id).await?,
        id,
        name: row.try_get("name")?,
        all_channels: row.try_get::<i64, _>("all_channels")? != 0,
        icon: row.try_get("icon").unwrap_or_default(),
    })
}

pub async fn list(store: &Store) -> AppResult<Vec<Tag>> {
    let rows = sqlx::query("SELECT id,name,all_channels,icon FROM tags ORDER BY created_at, name")
        .fetch_all(store.pool())
        .await?;
    let mut tags = Vec::with_capacity(rows.len());
    for row in rows {
        tags.push(tag_from_row(store, &row).await?);
    }
    Ok(tags)
}

pub async fn find(store: &Store, id: &str) -> AppResult<Tag> {
    let row = sqlx::query("SELECT id,name,all_channels,icon FROM tags WHERE id = $1")
        .bind(id)
        .fetch_optional(store.pool())
        .await?
        .ok_or(AppError::NotFound)?;
    tag_from_row(store, &row).await
}

async fn name_taken(store: &Store, name: &str, except: Option<&str>) -> AppResult<bool> {
    let count: i64 = match except {
        Some(id) => {
            sqlx::query_scalar("SELECT count(*) FROM tags WHERE name = $1 AND id <> $2")
                .bind(name)
                .bind(id)
                .fetch_one(store.pool())
                .await?
        }
        None => {
            sqlx::query_scalar("SELECT count(*) FROM tags WHERE name = $1")
                .bind(name)
                .fetch_one(store.pool())
                .await?
        }
    };
    Ok(count > 0)
}

async fn replace_channels(
    store: &Store,
    tag_id: &str,
    all_channels: bool,
    channel_ids: &[String],
) -> AppResult<()> {
    sqlx::query("DELETE FROM tag_channels WHERE tag_id = $1")
        .bind(tag_id)
        .execute(store.pool())
        .await?;
    if all_channels {
        return Ok(());
    }
    for room_id in channel_ids {
        sqlx::query(
            "INSERT OR IGNORE INTO tag_channels(tag_id,room_id)
             SELECT $1, id FROM rooms WHERE id = $2 AND kind = 'room'",
        )
        .bind(tag_id)
        .bind(room_id)
        .execute(store.pool())
        .await?;
    }
    Ok(())
}

pub async fn create(
    store: &Store,
    name: &str,
    all_channels: bool,
    icon: &str,
    channel_ids: &[String],
) -> AppResult<Tag> {
    let name = name.trim();
    let icon = clean_tag_icon(icon)?;
    if name.len() < 2 || name.len() > 32 {
        return Err(bad_request("A tag precisa ter de 2 a 32 caracteres."));
    }
    if name_taken(store, name, None).await? {
        return Err(bad_request("Esta tag já existe."));
    }
    let id = new_id();
    let now = now_ms();
    sqlx::query(
        "INSERT INTO tags(id,name,all_channels,icon,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$5)",
    )
    .bind(&id)
    .bind(name)
    .bind(i64::from(all_channels))
    .bind(&icon)
    .bind(now)
    .execute(store.pool())
    .await?;
    replace_channels(store, &id, all_channels, channel_ids).await?;
    find(store, &id).await
}

pub async fn update(
    store: &Store,
    id: &str,
    name: &str,
    all_channels: bool,
    icon: &str,
    channel_ids: &[String],
) -> AppResult<Tag> {
    let name = name.trim();
    let icon = clean_tag_icon(icon)?;
    if name.len() < 2 || name.len() > 32 {
        return Err(bad_request("A tag precisa ter de 2 a 32 caracteres."));
    }
    if name_taken(store, name, Some(id)).await? {
        return Err(bad_request("Esta tag já existe."));
    }
    let affected =
        sqlx::query("UPDATE tags SET name=$1, all_channels=$2, icon=$3, updated_at=$4 WHERE id=$5")
            .bind(name)
            .bind(i64::from(all_channels))
            .bind(&icon)
            .bind(now_ms())
            .bind(id)
            .execute(store.pool())
            .await?
            .rows_affected();
    if affected == 0 {
        return Err(AppError::NotFound);
    }
    replace_channels(store, id, all_channels, channel_ids).await?;
    sync_tag(store, id).await?;
    find(store, id).await
}

pub async fn delete(store: &Store, id: &str) -> AppResult<()> {
    let principals = principals_with_tag(store, id).await?;
    let mut tx = store.pool().begin().await?;
    sqlx::query("DELETE FROM tag_channels WHERE tag_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM principal_tags WHERE tag_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let affected = sqlx::query("DELETE FROM tags WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    if affected == 0 {
        return Err(AppError::NotFound);
    }
    for principal in principals {
        sync_principal(store, &principal).await?;
    }
    Ok(())
}

pub async fn tags_for_principal(store: &Store, principal_id: &str) -> AppResult<Vec<Tag>> {
    let rows = sqlx::query(
        "SELECT t.id,t.name,t.all_channels,t.icon FROM tags t
         JOIN principal_tags pt ON pt.tag_id = t.id
         WHERE pt.principal_id = $1 ORDER BY t.name",
    )
    .bind(principal_id)
    .fetch_all(store.pool())
    .await?;
    let mut tags = Vec::with_capacity(rows.len());
    for row in rows {
        tags.push(tag_from_row(store, &row).await?);
    }
    Ok(tags)
}

async fn principals_with_tag(store: &Store, tag_id: &str) -> AppResult<Vec<String>> {
    let rows = sqlx::query("SELECT principal_id FROM principal_tags WHERE tag_id = $1")
        .bind(tag_id)
        .fetch_all(store.pool())
        .await?;
    Ok(rows
        .iter()
        .map(|row| row.get::<String, _>("principal_id"))
        .collect())
}

pub async fn set_principal_tags(
    store: &Store,
    principal_id: &str,
    tag_ids: &[String],
) -> AppResult<()> {
    let mut tx = store.pool().begin().await?;
    replace_principal_tags(&mut tx, principal_id, tag_ids).await?;
    tx.commit().await?;
    sync_principal(store, principal_id).await
}

pub(super) async fn replace_principal_tags(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    principal_id: &str,
    tag_ids: &[String],
) -> AppResult<()> {
    sqlx::query("DELETE FROM principal_tags WHERE principal_id = $1")
        .bind(principal_id)
        .execute(&mut **tx)
        .await?;
    for tag_id in tag_ids {
        let exists: i64 = sqlx::query_scalar("SELECT count(*) FROM tags WHERE id = $1")
            .bind(tag_id)
            .fetch_one(&mut **tx)
            .await?;
        if exists == 0 {
            return Err(bad_request("Tag inválida."));
        }
        sqlx::query("INSERT OR IGNORE INTO principal_tags(principal_id,tag_id) VALUES($1,$2)")
            .bind(principal_id)
            .bind(tag_id)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

pub async fn sync_tag(store: &Store, tag_id: &str) -> AppResult<()> {
    for principal in principals_with_tag(store, tag_id).await? {
        sync_principal(store, &principal).await?;
    }
    Ok(())
}

/// Recomputes a person's channel memberships from their tags. DMs are never
/// touched; only `room` channels are governed by tags.
pub async fn sync_principal(store: &Store, principal_id: &str) -> AppResult<()> {
    let kind: Option<String> = sqlx::query_scalar("SELECT kind FROM principals WHERE id = $1")
        .bind(principal_id)
        .fetch_optional(store.pool())
        .await?;
    if kind.as_deref() != Some("human") {
        return Ok(());
    }
    let all = sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM tags t JOIN principal_tags pt ON pt.tag_id = t.id
         WHERE pt.principal_id = $1 AND t.all_channels = 1",
    )
    .bind(principal_id)
    .fetch_one(store.pool())
    .await?
        > 0;

    let allowed: Vec<String> = if all {
        sqlx::query_scalar("SELECT id FROM rooms WHERE kind = 'room'")
            .fetch_all(store.pool())
            .await?
    } else {
        sqlx::query_scalar(
            "SELECT DISTINCT tc.room_id FROM tag_channels tc
             JOIN principal_tags pt ON pt.tag_id = tc.tag_id
             JOIN rooms r ON r.id = tc.room_id
             WHERE pt.principal_id = $1 AND r.kind = 'room'",
        )
        .bind(principal_id)
        .fetch_all(store.pool())
        .await?
    };
    let current: Vec<String> = sqlx::query_scalar(
        "SELECT rm.room_id FROM room_members rm JOIN rooms r ON r.id = rm.room_id
         WHERE rm.principal_id = $1 AND r.kind = 'room'",
    )
    .bind(principal_id)
    .fetch_all(store.pool())
    .await?;
    let allowed_set: std::collections::HashSet<&String> = allowed.iter().collect();
    let current_set: std::collections::HashSet<&String> = current.iter().collect();
    for room_id in &current {
        if !allowed_set.contains(room_id) {
            sqlx::query("DELETE FROM room_members WHERE room_id = $1 AND principal_id = $2")
                .bind(room_id)
                .bind(principal_id)
                .execute(store.pool())
                .await?;
        }
    }
    for room_id in &allowed {
        if !current_set.contains(room_id) {
            sqlx::query(
                "INSERT OR IGNORE INTO room_members(room_id,principal_id,joined_at) VALUES($1,$2,$3)",
            )
            .bind(room_id)
            .bind(principal_id)
            .bind(now_ms())
            .execute(store.pool())
            .await?;
        }
    }
    Ok(())
}

/// First-run tags: Dono sees every channel, Membro starts with every channel so
/// existing members do not lose access; the admin narrows each tag later.
pub async fn ensure_defaults(store: &Store) -> AppResult<()> {
    let seeded = store.setting("tags.seeded").await.unwrap_or_default();
    if seeded != "1" {
        let now = now_ms();
        let channels: Vec<String> = sqlx::query_scalar("SELECT id FROM rooms WHERE kind = 'room'")
            .fetch_all(store.pool())
            .await?;
        for (id, name, all) in [
            (DEFAULT_OWNER, "Dono", true),
            (DEFAULT_MEMBER, "Membro", false),
        ] {
            sqlx::query(
                "INSERT OR IGNORE INTO tags(id,name,all_channels,icon,created_at,updated_at) VALUES($1,$2,$3,'',$4,$4)",
            )
            .bind(id)
            .bind(name)
            .bind(i64::from(all))
            .bind(now)
            .execute(store.pool())
            .await?;
            if !all {
                for room_id in &channels {
                    sqlx::query("INSERT OR IGNORE INTO tag_channels(tag_id,room_id) VALUES($1,$2)")
                        .bind(id)
                        .bind(room_id)
                        .execute(store.pool())
                        .await?;
                }
            }
        }
        let humans = sqlx::query(
            "SELECT p.id,p.user_id,u.role FROM principals p JOIN users u ON u.id = p.user_id
             WHERE p.kind = 'human'",
        )
        .fetch_all(store.pool())
        .await?;
        for human in humans {
            let principal_id: String = human.try_get("id")?;
            let role: String = human.try_get("role")?;
            let tag = if role == "admin" {
                DEFAULT_OWNER
            } else {
                DEFAULT_MEMBER
            };
            sqlx::query("INSERT OR IGNORE INTO principal_tags(principal_id,tag_id) VALUES($1,$2)")
                .bind(principal_id)
                .bind(tag)
                .execute(store.pool())
                .await?;
        }
        store.set_setting("tags.seeded", "1").await?;
    }
    let reconciled = store
        .setting("tags.reconciled.v2")
        .await
        .unwrap_or_default();
    if reconciled != "1" {
        let humans =
            sqlx::query_scalar::<_, String>("SELECT id FROM principals WHERE kind = 'human'")
                .fetch_all(store.pool())
                .await?;
        for principal_id in humans {
            sync_principal(store, &principal_id).await?;
        }
        store.set_setting("tags.reconciled.v2", "1").await?;
    }
    Ok(())
}

/// The `tags`/`tagIds` fields added to the team principals JSON.
pub fn json_for_principal(
    principal: &crate::features::rooms::models::Principal,
    tags: &[Tag],
) -> serde_json::Value {
    let mut value = json!(principal);
    if let Some(object) = value.as_object_mut() {
        object.insert(
            "tags".into(),
            json!(tags.iter().map(|tag| tag.name.clone()).collect::<Vec<_>>()),
        );
        object.insert(
            "tagIds".into(),
            json!(tags.iter().map(|tag| tag.id.clone()).collect::<Vec<_>>()),
        );
        object.insert(
            "tagIcons".into(),
            json!(tags
                .iter()
                .map(|tag| (tag.name.clone(), tag.icon.clone()))
                .collect::<std::collections::HashMap<_, _>>()),
        );
    }
    value
}

/// A person created after the defaults were seeded still needs a tag. Admins
/// get Dono; everyone else starts on Membro (and the admin narrows it later).
pub async fn ensure_principal_default(
    store: &Store,
    principal_id: &str,
    admin: bool,
) -> AppResult<Vec<Tag>> {
    let current = tags_for_principal(store, principal_id).await?;
    if !current.is_empty() {
        sync_principal(store, principal_id).await?;
        return Ok(current);
    }
    let tag = if admin { DEFAULT_OWNER } else { DEFAULT_MEMBER };
    let exists: i64 = sqlx::query_scalar("SELECT count(*) FROM tags WHERE id = $1")
        .bind(tag)
        .fetch_one(store.pool())
        .await?;
    if exists == 0 {
        // The admin removed the default tag; leave the person untagged until
        // the team assigns one explicitly.
        return Ok(current);
    }
    sqlx::query("INSERT OR IGNORE INTO principal_tags(principal_id,tag_id) VALUES($1,$2)")
        .bind(principal_id)
        .bind(tag)
        .execute(store.pool())
        .await?;
    sync_principal(store, principal_id).await?;
    tags_for_principal(store, principal_id).await
}
