use serde_json::json;
use sqlx::Row;

use crate::errors::{bad_request, AppError, AppResult};
use crate::features::rooms::models::*;
use crate::platform::store::Store;

fn session_id_from_row(stored_engine: &str, stored: &str, wanted_engine: &str) -> Option<String> {
    if stored.trim_start().starts_with('{') {
        let map: std::collections::HashMap<String, String> =
            serde_json::from_str(stored).unwrap_or_default();
        return map.get(wanted_engine).cloned().filter(|id| !id.is_empty());
    }
    if stored_engine.eq_ignore_ascii_case(wanted_engine) && !stored.is_empty() {
        return Some(stored.to_string());
    }
    None
}

async fn replace_channel_bots(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    room: &str,
    agents: &[String],
) -> AppResult<()> {
    let ids = serde_json::to_string(agents)?;
    let invalid: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM json_each($1) a
        WHERE NOT EXISTS (SELECT 1 FROM principals p WHERE p.id=a.value AND p.kind='bot'))",
    )
    .bind(&ids)
    .fetch_one(&mut **tx)
    .await?;
    if invalid {
        return Err(bad_request("Agente desconhecido."));
    }
    sqlx::query("DELETE FROM room_members WHERE room_id=$1 AND principal_id IN
        (SELECT id FROM principals WHERE kind='bot') AND principal_id NOT IN (SELECT value FROM json_each($2))")
        .bind(room).bind(&ids).execute(&mut **tx).await?;
    // Saving an unrelated channel setting must not turn an inherited grant into a permanent one.
    sqlx::query(
        "INSERT OR IGNORE INTO room_members(room_id,principal_id,joined_at)
        SELECT $1,value,$3 FROM json_each($2) a WHERE NOT EXISTS
        (SELECT 1 FROM tag_bot_members t WHERE t.room_id=$1 AND t.principal_id=a.value)",
    )
    .bind(room)
    .bind(ids)
    .bind(now_ms())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// A harness session keeps the directory and MCP catalog it was created with.
/// When a channel's repos change, the cached session must be dropped so the
/// next turn starts in the new channel scope and receives terminal tools.
async fn reset_room_sessions(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    room_id: &str,
) -> AppResult<()> {
    sqlx::query("DELETE FROM room_sessions WHERE room_id = $1")
        .bind(room_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

fn principal_from_row(row: &sqlx::sqlite::SqliteRow) -> AppResult<Principal> {
    let avatar: String = row.try_get("avatar")?;
    let bot: Option<String> = row.try_get("bot")?;
    Ok(Principal {
        id: row.try_get("id")?,
        kind: row.try_get("kind")?,
        user_id: row.try_get("user_id")?,
        name: row.try_get("name")?,
        handle: row.try_get("handle")?,
        avatar: serde_json::from_str(&avatar).unwrap_or_else(|_| json!({})),
        bot: bot
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .map(|mut value| {
                // `title` is no longer an agent field; drop the legacy value
                // from stored configs instead of exposing it again.
                if let Some(object) = value.as_object_mut() {
                    object.remove("title");
                }
                value
            }),
        created_at: row.try_get("created_at")?,
    })
}

const PRINCIPAL_COLUMNS: &str = "id, kind, user_id, name, handle, avatar, bot, created_at";

fn author_of(principal: &Principal) -> Author {
    Author {
        id: principal.id.clone(),
        name: principal.name.clone(),
        handle: principal.handle.clone(),
        kind: principal.kind.clone(),
    }
}

fn clean_bot_avatar(value: &str) -> String {
    let avatar = value.trim();
    if avatar.starts_with("jeff-")
        && avatar.len() <= 40
        && avatar
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        avatar.to_string()
    } else {
        "jeff-logo".into()
    }
}

fn clean_bot_color(value: &str) -> String {
    let color = value.trim();
    if color.len() == 7
        && color.starts_with('#')
        && color[1..].chars().all(|c| c.is_ascii_hexdigit())
    {
        color.to_ascii_lowercase()
    } else {
        "#5aa8ff".into()
    }
}

fn bot_avatar_json(avatar: &str, color: &str) -> serde_json::Value {
    json!({
        "kind": "agent",
        "avatar": clean_bot_avatar(avatar),
        "color": clean_bot_color(color),
    })
}

impl Store {
    /// The participant row that represents a person. Created on first use so
    /// every existing install gets one without a migration step.
    /// Stores the human's chosen profile picture (a photo or a drawn portrait).
    pub async fn set_principal_avatar(
        &self,
        id: &str,
        avatar: &serde_json::Value,
    ) -> AppResult<()> {
        sqlx::query("UPDATE principals SET avatar = $1, updated_at = $2 WHERE id = $3")
            .bind(serde_json::to_string(avatar)?)
            .bind(now_ms())
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn ensure_human_principal(&self, user_id: i64) -> AppResult<Principal> {
        if let Some(row) = sqlx::query(&format!(
            "SELECT {PRINCIPAL_COLUMNS} FROM principals WHERE user_id = $1"
        ))
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?
        {
            return principal_from_row(&row);
        }
        // People are known by their display name, not by the login name.
        // The username ("admin" on first-run installs) is only a handle.
        let username: String = sqlx::query_scalar(
            "SELECT COALESCE(NULLIF(display_name, ''), username) FROM users WHERE id = $1",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        let mut handle = normalize_handle(&username);
        let taken: i64 = sqlx::query_scalar("SELECT count(*) FROM principals WHERE handle = $1")
            .bind(&handle)
            .fetch_one(&self.pool)
            .await?;
        if taken > 0 {
            handle = format!("{handle}-{user_id}");
        }
        let id = crate::crypto::new_id();
        let now = now_ms();
        sqlx::query(
            "INSERT INTO principals(id,kind,user_id,name,handle,avatar,bot,created_at,updated_at)
             VALUES($1, 'human', $2, $3, $4, '{}', NULL, $5, $6)",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&username)
        .bind(&handle)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await?;
        self.principal(&id).await
    }

    pub async fn principal(&self, id: &str) -> AppResult<Principal> {
        let row = sqlx::query(&format!(
            "SELECT {PRINCIPAL_COLUMNS} FROM principals WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        principal_from_row(&row)
    }

    pub async fn list_bots(&self) -> AppResult<Vec<Principal>> {
        let rows = sqlx::query(&format!(
            "SELECT {PRINCIPAL_COLUMNS} FROM principals WHERE kind = 'bot' ORDER BY name"
        ))
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(principal_from_row).collect()
    }

    pub async fn create_bot(&self, input: CreateBotInput) -> AppResult<Principal> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(bad_request("O bot precisa de um nome."));
        }
        let wanted = normalize_handle(name);
        let taken: i64 = sqlx::query_scalar("SELECT count(*) FROM principals WHERE handle = $1")
            .bind(&wanted)
            .fetch_one(&self.pool)
            .await?;
        if taken > 0 {
            return Err(AppError::Conflict);
        }
        let avatar = bot_avatar_json(&input.avatar, &input.color);
        let config = BotConfig {
            engine: input.engine,
            model: input.model,
            effort: input.effort,
            persona: input.persona,
            folders: Vec::new(),
            proxy: input.proxy,
        };
        let id = crate::crypto::new_id();
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO principals(id,kind,user_id,name,handle,avatar,bot,created_at,updated_at)
             VALUES($1, 'bot', NULL, $2, $3, $4, $5, $6, $7)",
        )
        .bind(&id)
        .bind(name)
        .bind(&wanted)
        .bind(serde_json::to_string(&avatar)?)
        .bind(serde_json::to_string(&config)?)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        if let Some(tag_ids) = input.tag_ids.as_ref() {
            crate::features::rooms::tags::replace_principal_tags(&mut tx, &id, tag_ids).await?;
        }
        tx.commit().await?;
        self.principal(&id).await
    }

    /// The bot's name and handle, and the rest of its configuration: the same fields
    /// it is created with. Its folders and proxy stay when the form leaves them out.
    pub async fn update_bot(&self, id: &str, input: CreateBotInput) -> AppResult<Principal> {
        let current = self.principal(id).await?;
        if current.kind != "bot" {
            return Err(AppError::NotFound);
        }
        let name = input.name.trim();
        if name.is_empty() {
            return Err(bad_request("O bot precisa de um nome."));
        }
        let wanted = normalize_handle(name);
        let taken: i64 =
            sqlx::query_scalar("SELECT count(*) FROM principals WHERE handle = $1 AND id <> $2")
                .bind(&wanted)
                .bind(id)
                .fetch_one(&self.pool)
                .await?;
        if taken > 0 {
            return Err(AppError::Conflict);
        }
        let existing_avatar = current.avatar.as_object().cloned().unwrap_or_default();
        let avatar = if input.avatar.trim().is_empty() && input.color.trim().is_empty() {
            current.avatar.clone()
        } else {
            let next_avatar = if input.avatar.trim().is_empty() {
                existing_avatar
                    .get("avatar")
                    .and_then(|value| value.as_str())
                    .unwrap_or("jeff-logo")
            } else {
                &input.avatar
            };
            let next_color = if input.color.trim().is_empty() {
                existing_avatar
                    .get("color")
                    .and_then(|value| value.as_str())
                    .unwrap_or("#5aa8ff")
            } else {
                &input.color
            };
            bot_avatar_json(next_avatar, next_color)
        };
        let mut config: BotConfig = current
            .bot
            .and_then(|value| serde_json::from_value(value).ok())
            .unwrap_or_default();
        config.engine = input.engine;
        config.model = input.model;
        config.effort = input.effort;
        config.persona = input.persona;
        if !input.proxy.trim().is_empty() {
            config.proxy = input.proxy;
        }
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "UPDATE principals SET name = $1, handle = $2, avatar = $3, bot = $4, updated_at = $5 WHERE id = $6",
        )
        .bind(name)
        .bind(&wanted)
        .bind(serde_json::to_string(&avatar)?)
        .bind(serde_json::to_string(&config)?)
        .bind(now)
        .bind(id)
        .execute(&mut *tx)
        .await?;
        if let Some(tag_ids) = input.tag_ids.as_ref() {
            crate::features::rooms::tags::replace_principal_tags(&mut tx, id, tag_ids).await?;
        }
        tx.commit().await?;
        self.principal(id).await
    }

    /// Removes a bot and everything that belongs to it. Room messages are
    /// removed first because their author references the principal without a
    /// cascade; all other references are owned by this database.
    pub async fn delete_bot(&self, id: &str) -> AppResult<()> {
        let current = self.principal(id).await?;
        if current.kind != "bot" {
            return Err(AppError::NotFound);
        }
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM room_messages WHERE author_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM principals WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn create_room(
        &self,
        project_id: &str,
        creator: &Principal,
        input: CreateRoomInput,
    ) -> AppResult<Room> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(bad_request("A sala precisa de um nome."));
        }
        let icon = crate::features::rooms::icons::clean_icon(&input.icon)?;
        let id = crate::crypto::new_id();
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        let position: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM rooms WHERE project_id = $1",
        )
        .bind(project_id)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO rooms(id,project_id,kind,name,title,instructions,lead_id,isolated,archived,category_id,visibility,icon,repos,position,created_at,updated_at)
             VALUES($1, $2, 'room', $3, $4, $5, $6, 0, 0, $7, $8, $9, $10, $11, $12, $13)",
        )
        .bind(&id)
        .bind(project_id)
        .bind(name)
        .bind(input.title.trim())
        .bind(input.instructions.trim())
        .bind(input.lead_id.as_deref())
        .bind(input.category_id.as_deref())
        .bind(if input.visibility == "public" { "public" } else { "private" })
        .bind(&icon)
        .bind(serde_json::to_string(&input.repos)?)
        .bind(position)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO room_members(room_id,principal_id,joined_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        )
        .bind(&id)
        .bind(&creator.id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        for member in &input.member_ids {
            if member == &creator.id {
                continue;
            }
            let exists: i64 = sqlx::query_scalar("SELECT count(*) FROM principals WHERE id = $1")
                .bind(member)
                .fetch_one(&mut *tx)
                .await?;
            if exists == 0 {
                return Err(bad_request("Membro desconhecido."));
            }
            sqlx::query(
                "INSERT INTO room_members(room_id,principal_id,joined_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            )
            .bind(&id)
            .bind(member)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
        if let Some(lead) = &input.lead_id {
            sqlx::query(
                "INSERT INTO room_members(room_id,principal_id,joined_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            )
            .bind(&id)
            .bind(lead)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
        // Channels appear for every person whose tags grant all channels.
        sqlx::query(
            "INSERT OR IGNORE INTO room_members(room_id,principal_id,joined_at)
             SELECT $1, pt.principal_id, $2
             FROM principal_tags pt JOIN tags t ON t.id = pt.tag_id
             WHERE t.all_channels = 1 AND pt.principal_id IN (SELECT id FROM principals WHERE kind='human')",
        )
        .bind(&id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        self.room(project_id, &id).await
    }

    /// A direct conversation: two participants, no lead, no title.
    pub async fn create_dm_room(
        &self,
        project_id: &str,
        name: &str,
        member_ids: &[String],
    ) -> AppResult<Room> {
        let id = crate::crypto::new_id();
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO rooms(id,project_id,kind,name,title,instructions,lead_id,isolated,archived,visibility,created_at,updated_at)
             VALUES($1,$2,'dm',$3,'','',NULL,0,0,'private',$4,$5)",
        )
        .bind(&id)
        .bind(project_id)
        .bind(name)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        for member in member_ids {
            sqlx::query(
                "INSERT INTO room_members(room_id,principal_id,joined_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            )
            .bind(&id)
            .bind(member)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        self.room(project_id, &id).await
    }

    pub async fn list_rooms(&self, project_id: &str) -> AppResult<Vec<Room>> {
        let rows = sqlx::query(
            "SELECT id,project_id,kind,name,title,instructions,lead_id,isolated,archived,repos,category_id,visibility,icon,position,created_at,updated_at
             FROM rooms WHERE project_id = $1 AND archived = 0 ORDER BY position, updated_at DESC",
        )
        .bind(project_id)
        .fetch_all(&self.pool)
        .await?;
        let mut rooms = Vec::with_capacity(rows.len());
        for row in rows {
            let mut room = self.room_from_row(&row)?;
            room.members = self.room_members(&room.id).await?;
            rooms.push(room);
        }
        Ok(rooms)
    }

    fn room_from_row(&self, row: &sqlx::sqlite::SqliteRow) -> AppResult<Room> {
        let repos: String = row.try_get("repos").unwrap_or_else(|_| "[]".into());
        Ok(Room {
            id: row.try_get("id")?,
            project_id: row.try_get("project_id")?,
            kind: row.try_get("kind")?,
            name: row.try_get("name")?,
            title: row.try_get("title")?,
            instructions: row.try_get("instructions")?,
            lead_id: row.try_get("lead_id")?,
            isolated: row.try_get::<i64, _>("isolated")? != 0,
            archived: row.try_get::<i64, _>("archived")? != 0,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
            position: row.try_get("position").unwrap_or(0),
            members: Vec::new(),
            repos: serde_json::from_str(&repos).unwrap_or_default(),
            category_id: row.try_get("category_id").unwrap_or_default(),
            visibility: row
                .try_get::<String, _>("visibility")
                .unwrap_or_else(|_| "private".into()),
            icon: row.try_get("icon").unwrap_or_default(),
        })
    }

    pub async fn active_agent_rooms(&self) -> AppResult<Vec<serde_json::Value>> {
        let rows = sqlx::query(
            "SELECT d.recipient_id AS agent_id, p.name AS agent_name, d.room_id, r.name AS room_name, d.status
             FROM room_deliveries d
             JOIN principals p ON p.id = d.recipient_id
             JOIN rooms r ON r.id = d.room_id
             WHERE d.status = 'running'
             ORDER BY d.updated_at DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|row| {
                serde_json::json!({
                    "agentId": row.try_get::<String, _>("agent_id").unwrap_or_default(),
                    "agentName": row.try_get::<String, _>("agent_name").unwrap_or_default(),
                    "roomId": row.try_get::<String, _>("room_id").unwrap_or_default(),
                    "roomName": row.try_get::<String, _>("room_name").unwrap_or_default(),
                    "status": row.try_get::<String, _>("status").unwrap_or_default(),
                })
            })
            .collect())
    }

    pub async fn set_room_repos(
        &self,
        project_id: &str,
        room_id: &str,
        repos: Vec<String>,
    ) -> AppResult<Room> {
        let existing = self.room(project_id, room_id).await?;
        let repos_changed = existing.repos != repos;
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        let affected = sqlx::query(
            "UPDATE rooms SET repos = $1, updated_at = $2 WHERE id = $3 AND project_id = $4",
        )
        .bind(serde_json::to_string(&repos)?)
        .bind(now)
        .bind(room_id)
        .bind(project_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        if repos_changed {
            reset_room_sessions(&mut tx, room_id).await?;
        }
        tx.commit().await?;
        self.room(project_id, room_id).await
    }

    /// Rewrites a channel's editable fields and membership in one transaction.
    #[allow(clippy::too_many_arguments)]
    pub async fn update_room(
        &self,
        project_id: &str,
        room_id: &str,
        name: &str,
        title: &str,
        instructions: &str,
        visibility: &str,
        icon: &str,
        category_id: Option<&str>,
        repos: &[String],
        _member_ids: &[String],
        agent_ids: &[String],
        requested_lead: Option<&str>,
    ) -> AppResult<Room> {
        let icon = crate::features::rooms::icons::clean_icon(icon)?;
        let existing = self.room(project_id, room_id).await?;
        if let Some(id) = requested_lead.filter(|id| !id.is_empty()) {
            if !agent_ids.iter().any(|candidate| candidate == id) {
                return Err(bad_request("O líder precisa ser um agente do canal."));
            }
        }
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        let affected = sqlx::query(
            "UPDATE rooms
             SET name = $1, title = $2, instructions = $3, visibility = $4,
                 icon = $5, category_id = $6, repos = $7, lead_id = $8, updated_at = $9
             WHERE id = $10 AND project_id = $11",
        )
        .bind(name.trim())
        .bind(title.trim())
        .bind(instructions.trim())
        .bind(if visibility == "public" {
            "public"
        } else {
            "private"
        })
        .bind(&icon)
        .bind(category_id)
        .bind(serde_json::to_string(repos)?)
        .bind(
            requested_lead
                .or(existing.lead_id.as_deref())
                .filter(|lead| agent_ids.iter().any(|id| id == lead)),
        )
        .bind(now)
        .bind(room_id)
        .bind(project_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        // People join channels through their tags; editing a channel only
        // changes its agents. Human memberships stay untouched.
        replace_channel_bots(&mut tx, room_id, agent_ids).await?;
        if existing.repos != repos {
            reset_room_sessions(&mut tx, room_id).await?;
        }
        tx.commit().await?;
        self.room(project_id, room_id).await
    }

    pub async fn room(&self, project_id: &str, room_id: &str) -> AppResult<Room> {
        let row = sqlx::query(
            "SELECT id,project_id,kind,name,title,instructions,lead_id,isolated,archived,repos,category_id,visibility,icon,position,created_at,updated_at
             FROM rooms WHERE id = $1 AND project_id = $2",
        )
        .bind(room_id)
        .bind(project_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        let mut room = self.room_from_row(&row)?;
        room.members = self.room_members(room_id).await?;
        Ok(room)
    }

    /// The queue only knows the room id, so it loads the room without the
    /// project check the HTTP route already did.
    pub async fn room_by_id(&self, room_id: &str) -> AppResult<Room> {
        let row = sqlx::query(
            "SELECT id,project_id,kind,name,title,instructions,lead_id,isolated,archived,repos,category_id,visibility,icon,position,created_at,updated_at
             FROM rooms WHERE id = $1",
        )
        .bind(room_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        let mut room = self.room_from_row(&row)?;
        room.members = self.room_members(room_id).await?;
        Ok(room)
    }

    pub async fn room_message(&self, id: &str) -> AppResult<Message> {
        let row = sqlx::query(
            "SELECT m.seq,m.id,m.room_id,m.author_id,m.text,m.kind,m.reply_to,m.task_id,m.created_at,
                    p.name AS author_name,p.handle AS author_handle,p.kind AS author_kind
             FROM room_messages m JOIN principals p ON p.id = m.author_id
             WHERE m.id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        Ok(Message {
            seq: row.try_get("seq")?,
            id: row.try_get("id")?,
            room_id: row.try_get("room_id")?,
            author: Author {
                id: row.try_get("author_id")?,
                name: row.try_get("author_name")?,
                handle: row.try_get("author_handle")?,
                kind: row.try_get("author_kind")?,
            },
            text: row.try_get("text")?,
            kind: row.try_get("kind")?,
            reply_to: row.try_get("reply_to")?,
            task_id: row.try_get("task_id")?,
            created_at: row.try_get("created_at")?,
        })
    }

    pub async fn room_members(&self, room_id: &str) -> AppResult<Vec<Principal>> {
        let rows = sqlx::query(&format!(
            "SELECT p.id,p.kind,p.user_id,p.name,p.handle,p.avatar,p.bot,p.created_at
             FROM principals p WHERE p.id IN (SELECT principal_id FROM room_members WHERE room_id=$1 UNION ALL SELECT principal_id FROM tag_bot_members WHERE room_id=$1) ORDER BY p.kind DESC, p.name"
        ))
        .bind(room_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(principal_from_row).collect()
    }

    pub async fn is_room_member(&self, room_id: &str, principal_id: &str) -> AppResult<bool> {
        let count: i64 = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM room_members WHERE room_id=$1 AND principal_id=$2 UNION ALL SELECT 1 FROM tag_bot_members WHERE room_id=$1 AND principal_id=$2)",
        )
        .bind(room_id)
        .bind(principal_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(count > 0)
    }

    pub async fn add_room_member(&self, room_id: &str, principal_id: &str) -> AppResult<()> {
        sqlx::query(
            "INSERT INTO room_members(room_id,principal_id,joined_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        )
        .bind(room_id)
        .bind(principal_id)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn remove_room_member(&self, room_id: &str, principal_id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM room_members WHERE room_id = $1 AND principal_id = $2")
            .bind(room_id)
            .bind(principal_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Replaces the agents allocated to a channel. Human visibility lives in
    /// the same table but is untouched here.
    pub async fn set_room_agents(
        &self,
        project_id: &str,
        room_id: &str,
        agent_ids: &[String],
    ) -> AppResult<Room> {
        self.room(project_id, room_id).await?;
        let mut tx = self.pool.begin().await?;
        replace_channel_bots(&mut tx, room_id, agent_ids).await?;
        sqlx::query(
            "UPDATE rooms SET lead_id=NULL WHERE id=$1 AND NOT EXISTS
            (SELECT 1 FROM room_members WHERE room_id=$1 AND principal_id=rooms.lead_id UNION ALL SELECT 1 FROM tag_bot_members WHERE room_id=$1 AND principal_id=rooms.lead_id)",
        )
        .bind(room_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        self.room(project_id, room_id).await
    }

    pub async fn list_channel_categories(&self) -> AppResult<Vec<ChannelCategory>> {
        Ok(sqlx::query_as::<_, ChannelCategory>(
            "SELECT id,name,icon,position,created_at,updated_at FROM channel_categories ORDER BY position, name",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn create_channel_category(
        &self,
        name: &str,
        icon: &str,
    ) -> AppResult<ChannelCategory> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 40 {
            return Err(bad_request(
                "A categoria precisa de um nome de até 40 caracteres.",
            ));
        }
        let taken: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM channel_categories WHERE lower(name) = lower($1)",
        )
        .bind(name)
        .fetch_one(&self.pool)
        .await?;
        if taken > 0 {
            return Err(AppError::Conflict);
        }
        let id = crate::crypto::new_id();
        let now = now_ms();
        let position: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(position), -1) + 1 FROM channel_categories")
                .fetch_one(&self.pool)
                .await?;
        sqlx::query(
            "INSERT INTO channel_categories(id,name,icon,position,created_at,updated_at)
             VALUES($1,$2,$3,$4,$5,$6)",
        )
        .bind(&id)
        .bind(name)
        .bind(icon.trim())
        .bind(position)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await?;
        Ok(ChannelCategory {
            id,
            name: name.to_string(),
            icon: icon.trim().to_string(),
            position,
            created_at: now,
            updated_at: now,
        })
    }

    pub async fn rename_channel_category(
        &self,
        id: &str,
        name: &str,
        icon: &str,
    ) -> AppResult<ChannelCategory> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 40 {
            return Err(bad_request(
                "A categoria precisa de um nome de até 40 caracteres.",
            ));
        }
        let taken: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM channel_categories WHERE lower(name) = lower($1) AND id <> $2",
        )
        .bind(name)
        .bind(id)
        .fetch_one(&self.pool)
        .await?;
        if taken > 0 {
            return Err(AppError::Conflict);
        }
        let now = now_ms();
        let affected = sqlx::query(
            "UPDATE channel_categories SET name = $1, icon = $2, updated_at = $3 WHERE id = $4",
        )
        .bind(name)
        .bind(icon.trim())
        .bind(now)
        .bind(id)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        sqlx::query_as::<_, ChannelCategory>(
            "SELECT id,name,icon,position,created_at,updated_at FROM channel_categories WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&self.pool)
        .await
        .map_err(Into::into)
    }

    pub async fn delete_channel_category(&self, id: &str) -> AppResult<()> {
        let affected = sqlx::query("DELETE FROM channel_categories WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await?
            .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        Ok(())
    }

    /// Persists the sidebar order. The list is the whole category list in the
    /// order the sidebar shows it; positions are rewritten as 0..n.
    pub async fn reorder_channel_categories(&self, ids: &[String]) -> AppResult<()> {
        let mut tx = self.pool.begin().await?;
        let now = now_ms();
        for (position, id) in ids.iter().enumerate() {
            let affected = sqlx::query(
                "UPDATE channel_categories SET position = $1, updated_at = $2 WHERE id = $3",
            )
            .bind(position as i64)
            .bind(now)
            .bind(id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if affected == 0 {
                return Err(AppError::NotFound);
            }
        }
        tx.commit().await?;
        Ok(())
    }

    /// Rewrites the channel order for one project. Only `room` rows move;
    /// DMs are not part of the sidebar's channel list.
    pub async fn reorder_rooms(&self, project_id: &str, ids: &[String]) -> AppResult<()> {
        let mut tx = self.pool.begin().await?;
        let now = now_ms();
        for (position, id) in ids.iter().enumerate() {
            let affected = sqlx::query(
                "UPDATE rooms SET position = $1, updated_at = $2
                 WHERE id = $3 AND project_id = $4 AND kind = 'room'",
            )
            .bind(position as i64)
            .bind(now)
            .bind(id)
            .bind(project_id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if affected == 0 {
                return Err(AppError::NotFound);
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn set_room_category(
        &self,
        project_id: &str,
        room_id: &str,
        category_id: Option<&str>,
    ) -> AppResult<Room> {
        let now = now_ms();
        let affected = sqlx::query(
            "UPDATE rooms SET category_id = $1, updated_at = $2 WHERE id = $3 AND project_id = $4",
        )
        .bind(category_id)
        .bind(now)
        .bind(room_id)
        .bind(project_id)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        self.room(project_id, room_id).await
    }

    pub async fn delete_room(&self, project_id: &str, room_id: &str) -> AppResult<()> {
        let affected = sqlx::query("DELETE FROM rooms WHERE id = $1 AND project_id = $2")
            .bind(room_id)
            .bind(project_id)
            .execute(&self.pool)
            .await?
            .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        Ok(())
    }

    pub async fn room_messages(
        &self,
        room_id: &str,
        before_seq: Option<i64>,
        limit: i64,
    ) -> AppResult<Vec<Message>> {
        self.read_room_messages(room_id, before_seq, limit.clamp(1, 200))
            .await
    }

    pub(crate) async fn read_room_messages(
        &self,
        room_id: &str,
        before_seq: Option<i64>,
        limit: i64,
    ) -> AppResult<Vec<Message>> {
        self.room_message_page(room_id, before_seq, None, limit)
            .await
    }

    pub(crate) async fn room_message_page(
        &self,
        room_id: &str,
        before: Option<i64>,
        after: Option<i64>,
        limit: i64,
    ) -> AppResult<Vec<Message>> {
        use futures_util::TryStreamExt;
        let order = if after.is_some() { "ASC" } else { "DESC" };
        let query = format!("SELECT m.seq,m.id,m.room_id,m.author_id,m.text,m.kind,m.reply_to,m.task_id,m.created_at,
                    p.name AS author_name,p.handle AS author_handle,p.kind AS author_kind
             FROM room_messages m JOIN principals p ON p.id = m.author_id
             WHERE m.room_id = $1 AND m.seq < $2 AND m.seq > $4
             ORDER BY m.seq {order} LIMIT $3");
        let mut rows = sqlx::query(&query)
            .bind(room_id)
            .bind(before.unwrap_or(i64::MAX))
            .bind(limit)
            .bind(after.unwrap_or(0))
            .fetch(&self.pool);
        let mut messages = Vec::new();
        while let Some(row) = rows.try_next().await? {
            messages.push(Message {
                seq: row.try_get("seq")?,
                id: row.try_get("id")?,
                room_id: row.try_get("room_id")?,
                author: Author {
                    id: row.try_get("author_id")?,
                    name: row.try_get("author_name")?,
                    handle: row.try_get("author_handle")?,
                    kind: row.try_get("author_kind")?,
                },
                text: row.try_get("text")?,
                kind: row.try_get("kind")?,
                reply_to: row.try_get("reply_to")?,
                task_id: row.try_get("task_id")?,
                created_at: row.try_get("created_at")?,
            });
        }
        if after.is_none() {
            messages.reverse();
        }
        Ok(messages)
    }

    pub async fn request_browser_help(&self, room: &str, bot: &str, reason: &str) -> AppResult<()> {
        // One Chromium profile is shared by this bot across its rooms.
        let inserted = sqlx::query(
            "INSERT INTO room_messages(id,room_id,author_id,text,kind,created_at)
            SELECT $1,$2,$3,$4,'browser_request',$5 WHERE NOT EXISTS
            (SELECT 1 FROM room_messages WHERE author_id=$3 AND kind='browser_request')",
        )
        .bind(crate::crypto::new_id())
        .bind(room)
        .bind(bot)
        .bind(reason)
        .bind(now_ms())
        .execute(&self.pool)
        .await?
        .rows_affected();
        if inserted == 0 {
            return Err(bad_request(
                "Já há um pedido de controle aguardando resposta.",
            ));
        }
        Ok(())
    }

    pub async fn browser_help_pending(&self, bot: &str) -> AppResult<bool> {
        Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM room_messages WHERE author_id=$1 AND kind='browser_request')")
            .bind(bot).fetch_one(&self.pool).await?)
    }

    pub async fn resolve_browser_help(
        &self,
        room: &str,
        request: &str,
        human: &str,
        completed: bool,
    ) -> AppResult<String> {
        let mut tx = self.pool.begin().await?;
        let bot: String = sqlx::query_scalar(
            "UPDATE room_messages SET kind='browser_resolved'
            WHERE id=$1 AND room_id=$2 AND kind='browser_request' RETURNING author_id",
        )
        .bind(request)
        .bind(room)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| bad_request("Este pedido já foi encerrado ou não existe."))?;
        let id = crate::crypto::new_id();
        let now = now_ms();
        let text = if completed {
            "Concluí a etapa no navegador. Pode continuar."
        } else {
            "Cancelei o pedido de controle. Pare esta ação."
        };
        sqlx::query(
            "INSERT INTO room_messages(id,room_id,author_id,text,kind,reply_to,created_at)
            VALUES($1,$2,$3,$4,'message',$5,$6)",
        )
        .bind(&id)
        .bind(room)
        .bind(human)
        .bind(text)
        .bind(request)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        sqlx::query("INSERT INTO room_deliveries(id,room_id,message_id,recipient_id,sender_kind,sender_id,reply_to,idempotency_key,status,position,error,created_at,updated_at)
            SELECT $1,$2,$3,$4,'human',$5,$6,$7,'queued',COALESCE(MAX(position),0)+1,'',$8,$8 FROM room_deliveries WHERE recipient_id=$4 AND status='queued'")
            .bind(crate::crypto::new_id()).bind(room).bind(&id).bind(&bot).bind(human).bind(request)
            .bind(format!("message:{id}")).bind(now).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(bot)
    }

    pub async fn append_room_message(
        &self,
        room_id: &str,
        author_id: &str,
        text: &str,
        kind: &str,
        reply_to: Option<&str>,
    ) -> AppResult<Message> {
        let author = self.principal(author_id).await?;
        let id = crate::crypto::new_id();
        let now = now_ms();
        sqlx::query(
            "INSERT INTO room_messages(id,room_id,author_id,text,kind,reply_to,task_id,created_at)
             VALUES($1,$2,$3,$4,$5,$6,NULL,$7)",
        )
        .bind(&id)
        .bind(room_id)
        .bind(author_id)
        .bind(text)
        .bind(kind)
        .bind(reply_to)
        .bind(now)
        .execute(&self.pool)
        .await?;
        sqlx::query("UPDATE rooms SET updated_at = $1 WHERE id = $2")
            .bind(now)
            .bind(room_id)
            .execute(&self.pool)
            .await?;
        let seq: i64 = sqlx::query_scalar("SELECT seq FROM room_messages WHERE id = $1")
            .bind(&id)
            .fetch_one(&self.pool)
            .await?;
        Ok(Message {
            seq,
            id,
            room_id: room_id.into(),
            author: author_of(&author),
            text: text.into(),
            kind: kind.into(),
            reply_to: reply_to.map(str::to_owned),
            task_id: None,
            created_at: now,
        })
    }

    /// Creates one delivery per recipient. The idempotency key makes a retried
    /// send of the same message a no-op instead of a second turn.
    pub async fn enqueue_room_deliveries(
        &self,
        room_id: &str,
        message: &Message,
        recipients: &[String],
    ) -> AppResult<Vec<Delivery>> {
        let mut created = Vec::new();
        for recipient in recipients {
            let next: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(position), 0) + 1 FROM room_deliveries
                 WHERE recipient_id = $1 AND status = 'queued'",
            )
            .bind(recipient)
            .fetch_one(&self.pool)
            .await?;
            let id = crate::crypto::new_id();
            let affected = sqlx::query(
                "INSERT INTO room_deliveries
                 (id,room_id,message_id,recipient_id,sender_kind,sender_id,reply_to,idempotency_key,status,position,turn_id,error,created_at,updated_at)
                 VALUES($1,$2,$3,$4,$5,$6,$7,$8, 'queued', $9, NULL, '', $10, $11) ON CONFLICT DO NOTHING",
            )
            .bind(&id)
            .bind(room_id)
            .bind(&message.id)
            .bind(recipient)
            .bind(&message.author.kind)
            .bind(&message.author.id)
            .bind(message.reply_to.as_deref())
            .bind(format!("message:{}", message.id))
            .bind(next)
            .bind(now_ms())
            .bind(now_ms())
            .execute(&self.pool)
            .await?
            .rows_affected();
            if affected == 0 {
                continue;
            }
            created.push(Delivery {
                id,
                room_id: room_id.into(),
                message_id: message.id.clone(),
                recipient_id: recipient.clone(),
                sender_kind: message.author.kind.clone(),
                sender_id: Some(message.author.id.clone()),
                reply_to: message.reply_to.clone(),
                status: "queued".into(),
                position: next,
                created_at: now_ms(),
            });
        }
        Ok(created)
    }

    pub async fn room_delivery(&self, id: &str) -> AppResult<Delivery> {
        let row = sqlx::query(
            "SELECT id,room_id,message_id,recipient_id,sender_kind,sender_id,reply_to,status,position,created_at
             FROM room_deliveries WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        Ok(Delivery {
            id: row.try_get("id")?,
            room_id: row.try_get("room_id")?,
            message_id: row.try_get("message_id")?,
            recipient_id: row.try_get("recipient_id")?,
            sender_kind: row.try_get("sender_kind")?,
            sender_id: row.try_get("sender_id")?,
            reply_to: row.try_get("reply_to")?,
            status: row.try_get("status")?,
            position: row.try_get("position")?,
            created_at: row.try_get("created_at")?,
        })
    }

    /// Rooms with pending work for this bot. One worker per room lets a bot
    /// answer two channels at the same time instead of queueing them together.
    pub async fn queued_room_ids(&self, recipient_id: &str) -> AppResult<Vec<String>> {
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT room_id FROM room_deliveries
             WHERE recipient_id = $1 AND status = 'queued'
             GROUP BY room_id ORDER BY MIN(position), MIN(created_at)",
        )
        .bind(recipient_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn next_room_delivery(&self, recipient_id: &str) -> AppResult<Option<Delivery>> {
        let row = sqlx::query(
            "SELECT id,room_id,message_id,recipient_id,sender_kind,sender_id,reply_to,status,position,created_at
             FROM room_deliveries
             WHERE recipient_id = $1 AND status = 'queued'
             ORDER BY position, created_at LIMIT 1",
        )
        .bind(recipient_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else { return Ok(None) };
        Ok(Some(Delivery {
            id: row.try_get("id")?,
            room_id: row.try_get("room_id")?,
            message_id: row.try_get("message_id")?,
            recipient_id: row.try_get("recipient_id")?,
            sender_kind: row.try_get("sender_kind")?,
            sender_id: row.try_get("sender_id")?,
            reply_to: row.try_get("reply_to")?,
            status: row.try_get("status")?,
            position: row.try_get("position")?,
            created_at: row.try_get("created_at")?,
        }))
    }

    /// Next queued delivery for one bot inside one room. Two rooms can drain
    /// independently; deliveries in the same room stay ordered.
    pub async fn next_room_delivery_in(
        &self,
        recipient_id: &str,
        room_id: &str,
    ) -> AppResult<Option<Delivery>> {
        let row = sqlx::query(
            "SELECT id,room_id,message_id,recipient_id,sender_kind,sender_id,reply_to,status,position,created_at
             FROM room_deliveries
             WHERE recipient_id = $1 AND room_id = $2 AND status = 'queued'
             ORDER BY position, created_at LIMIT 1",
        )
        .bind(recipient_id)
        .bind(room_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else { return Ok(None) };
        Ok(Some(Delivery {
            id: row.try_get("id")?,
            room_id: row.try_get("room_id")?,
            message_id: row.try_get("message_id")?,
            recipient_id: row.try_get("recipient_id")?,
            sender_kind: row.try_get("sender_kind")?,
            sender_id: row.try_get("sender_id")?,
            reply_to: row.try_get("reply_to")?,
            status: row.try_get("status")?,
            position: row.try_get("position")?,
            created_at: row.try_get("created_at")?,
        }))
    }

    pub async fn start_queued_delivery(&self, id: &str) -> AppResult<bool> {
        Ok(sqlx::query("UPDATE room_deliveries SET status='starting', updated_at=$1 WHERE id=$2 AND status='queued'")
            .bind(now_ms()).bind(id).execute(&self.pool).await?.rows_affected() == 1)
    }

    pub async fn mark_room_delivery(&self, id: &str, status: &str, error: &str) -> AppResult<()> {
        sqlx::query(
            "UPDATE room_deliveries SET status = $1, error = $2, updated_at = $3 WHERE id = $4",
        )
        .bind(status)
        .bind(error)
        .bind(now_ms())
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn cancel_room_delivery(
        &self,
        recipient_id: &str,
        delivery_id: &str,
    ) -> AppResult<()> {
        let affected = sqlx::query(
            "UPDATE room_deliveries SET status = 'cancelled', updated_at = $1
             WHERE id = $2 AND recipient_id = $3 AND status = 'queued'",
        )
        .bind(now_ms())
        .bind(delivery_id)
        .bind(recipient_id)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if affected == 0 {
            return Err(AppError::Conflict);
        }
        let _ = self.cancel_routine_runs_for_delivery(delivery_id).await;
        Ok(())
    }

    pub async fn room_queue_paused(&self, principal_id: &str) -> AppResult<bool> {
        let paused: Option<i64> =
            sqlx::query_scalar("SELECT paused FROM room_queue_state WHERE principal_id = $1")
                .bind(principal_id)
                .fetch_optional(&self.pool)
                .await?;
        Ok(paused.unwrap_or(0) != 0)
    }

    pub async fn set_room_queue_paused(&self, principal_id: &str, paused: bool) -> AppResult<()> {
        sqlx::query(
            "INSERT INTO room_queue_state(principal_id,paused,hold,updated_at) VALUES($1,$2,NULL,$3)
             ON CONFLICT(principal_id) DO UPDATE SET paused = excluded.paused, updated_at = excluded.updated_at",
        )
        .bind(principal_id)
        .bind(if paused { 1 } else { 0 })
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn room_session(
        &self,
        principal_id: &str,
        room_id: &str,
    ) -> AppResult<Option<(String, String)>> {
        let row = sqlx::query(
            "SELECT engine, session_id FROM room_sessions WHERE principal_id = $1 AND room_id = $2",
        )
        .bind(principal_id)
        .bind(room_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else { return Ok(None) };
        let engine: String = row.try_get("engine")?;
        let session_id: String = row.try_get("session_id")?;
        let id = session_id_from_row(&engine, &session_id, &engine).unwrap_or(session_id);
        Ok(Some((engine, id)))
    }

    /// A bot keeps one session per harness. Switching engines resumes the
    /// session of the new engine instead of discarding the conversation.
    pub async fn room_session_for_engine(
        &self,
        principal_id: &str,
        room_id: &str,
        engine: &str,
    ) -> AppResult<Option<String>> {
        let row = sqlx::query(
            "SELECT engine, session_id FROM room_sessions WHERE principal_id = $1 AND room_id = $2",
        )
        .bind(principal_id)
        .bind(room_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else { return Ok(None) };
        let stored_engine: String = row.try_get("engine")?;
        let session_id: String = row.try_get("session_id")?;
        Ok(session_id_from_row(&stored_engine, &session_id, engine))
    }

    pub async fn save_room_session(
        &self,
        principal_id: &str,
        room_id: &str,
        engine: &str,
        session_id: &str,
    ) -> AppResult<()> {
        let previous = self.room_session_map(principal_id, room_id).await?;
        let mut sessions = previous;
        sessions.insert(engine.to_string(), session_id.to_string());
        let value = serde_json::to_string(&sessions).unwrap_or_else(|_| "{}".into());
        sqlx::query(
            "INSERT INTO room_sessions(principal_id,room_id,engine,session_id,updated_at) VALUES($1,$2,$3,$4,$5)
             ON CONFLICT(principal_id,room_id) DO UPDATE SET engine = excluded.engine, session_id = excluded.session_id, updated_at = excluded.updated_at",
        )
        .bind(principal_id)
        .bind(room_id)
        .bind(engine)
        .bind(value)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn room_session_map(
        &self,
        principal_id: &str,
        room_id: &str,
    ) -> AppResult<std::collections::HashMap<String, String>> {
        let raw: Option<String> = sqlx::query_scalar(
            "SELECT session_id FROM room_sessions WHERE principal_id = $1 AND room_id = $2",
        )
        .bind(principal_id)
        .bind(room_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(raw) = raw else {
            return Ok(Default::default());
        };
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    /// Bots that are members of the room, capped so a room cannot fan out to
    /// an unbounded number of CLI turns per message.
    pub async fn room_bot_members(&self, room_id: &str) -> AppResult<Vec<Principal>> {
        let mut members = self.room_members(room_id).await?;
        members.retain(|principal| principal.kind == "bot");
        members.truncate(8);
        Ok(members)
    }

    /// A restart cannot know whether a running CLI finished its side effects,
    /// so those deliveries become interrupted. Queued ones are safe to resume.
    pub async fn recover_room_deliveries(&self) -> AppResult<Vec<String>> {
        sqlx::query(
            "UPDATE room_deliveries
             SET status = 'interrupted', error = 'O servidor reiniciou durante a execução.', updated_at = $1
             WHERE status IN ('starting','running')",
        )
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        sqlx::query(
            "UPDATE routine_runs
             SET status = 'interrupted', error = 'O servidor reiniciou durante a execução.', updated_at = $1
             WHERE status IN ('queued','running') AND delivery_id IN
               (SELECT id FROM room_deliveries WHERE status = 'interrupted')",
        )
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        let recipients = sqlx::query_scalar::<_, String>(
            "SELECT DISTINCT recipient_id FROM room_deliveries WHERE status = 'queued'",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(recipients)
    }
    fn card_from_row(&self, row: &sqlx::sqlite::SqliteRow) -> AppResult<Card> {
        let owner_id: Option<String> = row.try_get("owner_id")?;
        let owner = match &owner_id {
            Some(_) => row
                .try_get::<Option<String>, _>("owner_name")?
                .map(|name| Author {
                    id: owner_id.clone().unwrap_or_default(),
                    name,
                    handle: row
                        .try_get::<Option<String>, _>("owner_handle")
                        .unwrap_or_default()
                        .unwrap_or_default(),
                    kind: row
                        .try_get::<Option<String>, _>("owner_kind")
                        .unwrap_or_default()
                        .unwrap_or_else(|| "bot".into()),
                }),
            None => None,
        };
        let attachments: String = row.try_get("attachments")?;
        Ok(Card {
            id: row.try_get("id")?,
            project_id: row.try_get("project_id")?,
            room_id: row.try_get("room_id")?,
            message_id: row.try_get("message_id")?,
            task_id: row.try_get("task_id")?,
            title: row.try_get("title")?,
            description: row.try_get("description")?,
            owner_id,
            owner,
            due_at: row.try_get("due_at")?,
            priority: row.try_get("priority")?,
            attachments: serde_json::from_str(&attachments).unwrap_or_else(|_| json!([])),
            column: row.try_get("column_name")?,
            created_by: row.try_get("created_by")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
        })
    }

    pub async fn create_card(
        &self,
        project_id: &str,
        input: CreateCardInput,
        created_by: &str,
    ) -> AppResult<Card> {
        let title = input.title.trim();
        if title.is_empty() {
            return Err(bad_request("O card precisa de um título."));
        }
        let priority = input.priority.unwrap_or_else(|| "normal".into());
        if !["low", "normal", "high", "urgent"].contains(&priority.as_str()) {
            return Err(bad_request("Prioridade inválida."));
        }
        if let Some(owner) = &input.owner_id {
            let exists: i64 = sqlx::query_scalar("SELECT count(*) FROM principals WHERE id = $1")
                .bind(owner)
                .fetch_one(&self.pool)
                .await?;
            if exists == 0 {
                return Err(bad_request("Responsável desconhecido."));
            }
        }
        let id = crate::crypto::new_id();
        let now = now_ms();
        sqlx::query(
            "INSERT INTO cards
             (id,project_id,room_id,message_id,task_id,title,description,owner_id,due_at,priority,attachments,column_name,created_by,created_at,updated_at)
             VALUES($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9,$10,'todo',$11,$12,$13)",
        )
        .bind(&id)
        .bind(project_id)
        .bind(&input.room_id)
        .bind(&input.message_id)
        .bind(title)
        .bind(input.description.trim())
        .bind(&input.owner_id)
        .bind(input.due_at)
        .bind(&priority)
        .bind("[]")
        .bind(created_by)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(|error| {
            if crate::platform::store::is_unique(&error) {
                AppError::Conflict
            } else {
                AppError::Database(error)
            }
        })?;
        self.card(project_id, &id).await
    }

    /// A work request in a room opens one card per bot that was asked. The
    /// unique index on (message, owner) makes a retried send harmless.
    pub async fn create_card_from_message(
        &self,
        room: &Room,
        message: &Message,
        owner_id: &str,
    ) -> AppResult<Option<Card>> {
        let title = message
            .text
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("Pedido na sala")
            .trim()
            .chars()
            .take(120)
            .collect::<String>();
        let id = crate::crypto::new_id();
        let now = now_ms();
        let inserted = sqlx::query(
            "INSERT INTO cards
             (id,project_id,room_id,message_id,task_id,title,description,owner_id,due_at,priority,attachments,column_name,created_by,created_at,updated_at)
             VALUES($1,$2,$3,$4,NULL,$5,$6,$7,NULL,'normal','[]','todo',$8,$9,$10) ON CONFLICT DO NOTHING",
        )
        .bind(&id)
        .bind(&room.project_id)
        .bind(&room.id)
        .bind(&message.id)
        .bind(&title)
        .bind(&message.text)
        .bind(owner_id)
        .bind(&message.author.id)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if inserted > 0 {
            return Ok(Some(self.card(&room.project_id, &id).await?));
        }
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT id FROM cards WHERE message_id = $1 AND owner_id = $2 LIMIT 1",
        )
        .bind(&message.id)
        .bind(owner_id)
        .fetch_optional(&self.pool)
        .await?;
        match existing {
            Some(existing) => Ok(Some(self.card(&room.project_id, &existing).await?)),
            None => Ok(None),
        }
    }

    pub async fn list_cards(&self, project_id: &str) -> AppResult<Vec<Card>> {
        let rows = sqlx::query(
            "SELECT c.id,c.project_id,c.room_id,c.message_id,c.task_id,c.title,c.description,c.owner_id,
                    c.due_at,c.priority,c.attachments,c.column_name,c.created_by,c.created_at,c.updated_at,
                    o.name AS owner_name,o.handle AS owner_handle,o.kind AS owner_kind
             FROM cards c LEFT JOIN principals o ON o.id = c.owner_id
             WHERE c.project_id = $1 ORDER BY c.updated_at DESC",
        )
        .bind(project_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|row| self.card_from_row(row)).collect()
    }

    pub async fn card(&self, project_id: &str, id: &str) -> AppResult<Card> {
        let row = sqlx::query(
            "SELECT c.id,c.project_id,c.room_id,c.message_id,c.task_id,c.title,c.description,c.owner_id,
                    c.due_at,c.priority,c.attachments,c.column_name,c.created_by,c.created_at,c.updated_at,
                    o.name AS owner_name,o.handle AS owner_handle,o.kind AS owner_kind
             FROM cards c LEFT JOIN principals o ON o.id = c.owner_id
             WHERE c.id = $1 AND c.project_id = $2",
        )
        .bind(id)
        .bind(project_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        self.card_from_row(&row)
    }

    pub async fn update_card(
        &self,
        project_id: &str,
        id: &str,
        input: UpdateCardInput,
    ) -> AppResult<Card> {
        let current = self.card(project_id, id).await?;
        let title = match input.title {
            Some(title) => {
                let title = title.trim().to_string();
                if title.is_empty() {
                    return Err(bad_request("O card precisa de um título."));
                }
                title
            }
            None => current.title,
        };
        let description = input.description.unwrap_or(current.description);
        let owner_id = match input.owner_id {
            Some(owner) if owner.trim().is_empty() => None,
            Some(owner) => Some(owner),
            None => current.owner_id,
        };
        let due_at = match input.due_at {
            Some(0) => None,
            Some(due) => Some(due),
            None => current.due_at,
        };
        let priority = input.priority.unwrap_or(current.priority);
        if !["low", "normal", "high", "urgent"].contains(&priority.as_str()) {
            return Err(bad_request("Prioridade inválida."));
        }
        let column = input.column.unwrap_or(current.column);
        if !valid_column(&column) {
            return Err(bad_request("Coluna inválida."));
        }
        sqlx::query(
            "UPDATE cards SET title = $1, description = $2, owner_id = $3, due_at = $4, priority = $5,
                    column_name = $6, updated_at = $7 WHERE id = $8 AND project_id = $9",
        )
        .bind(&title)
        .bind(&description)
        .bind(&owner_id)
        .bind(due_at)
        .bind(&priority)
        .bind(&column)
        .bind(now_ms())
        .bind(id)
        .bind(project_id)
        .execute(&self.pool)
        .await?;
        self.card(project_id, id).await
    }

    pub async fn move_card(&self, project_id: &str, id: &str, column: &str) -> AppResult<Card> {
        if !valid_column(column) {
            return Err(bad_request("Coluna inválida."));
        }
        let affected = sqlx::query(
            "UPDATE cards SET column_name = $1, updated_at = $2 WHERE id = $3 AND project_id = $4",
        )
        .bind(column)
        .bind(now_ms())
        .bind(id)
        .bind(project_id)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        self.card(project_id, id).await
    }

    pub async fn delete_card(&self, project_id: &str, id: &str) -> AppResult<()> {
        let affected = sqlx::query("DELETE FROM cards WHERE id = $1 AND project_id = $2")
            .bind(id)
            .bind(project_id)
            .execute(&self.pool)
            .await?
            .rows_affected();
        if affected == 0 {
            return Err(AppError::NotFound);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::rooms::models::{CreateBotInput, CreateRoomInput};

    async fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("jeff.db")).await.unwrap();
        sqlx::query(
            "INSERT INTO users(id,username,password_hash,created_at) VALUES(1,'fer','x','now')",
        )
        .execute(&store.pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO projects(id,name,root,color,created_at,updated_at) VALUES('p1','P','/tmp/jeff-room-test','#000','0','0')",
        )
        .execute(&store.pool)
        .await
        .unwrap();
        (dir, store)
    }

    fn bot(name: &str) -> CreateBotInput {
        CreateBotInput {
            name: name.into(),
            handle: name.to_ascii_lowercase(),
            persona: String::new(),
            engine: "claude".into(),
            model: String::new(),
            effort: String::new(),
            proxy: String::new(),
            avatar: String::new(),
            color: String::new(),

            tag_ids: None,
        }
    }

    #[tokio::test]
    async fn bot_tags_follow_channel_grants_without_changing_direct_memberships() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let direct = store.create_bot(bot("dev")).await.unwrap();
        let input = CreateRoomInput {
            name: "Build".into(),
            title: String::new(),
            instructions: String::new(),
            lead_id: Some(direct.id.clone()),
            member_ids: vec![],
            category_id: None,
            visibility: "private".into(),
            icon: String::new(),
            repos: vec![],
        };
        let room = store.create_room("p1", &me, input).await.unwrap();
        let dm = store
            .create_dm_room("p1", "dm", &[me.id.clone(), direct.id.clone()])
            .await
            .unwrap();
        let tag =
            crate::features::rooms::tags::create(&store, "Quality", false, "", &[room.id.clone()])
                .await
                .unwrap();
        let mut qa = bot("qa");
        qa.tag_ids = Some(vec![tag.id.clone()]);
        let qa = store.create_bot(qa).await.unwrap();
        assert!(store.is_room_member(&room.id, &qa.id).await.unwrap());
        assert!(!store.is_room_member(&dm.id, &qa.id).await.unwrap());
        store
            .set_room_agents("p1", &room.id, &[direct.id.clone(), qa.id.clone()])
            .await
            .unwrap();
        crate::features::rooms::tags::delete(&store, &tag.id)
            .await
            .unwrap();
        assert!(!store.is_room_member(&room.id, &qa.id).await.unwrap());
        assert!(store.is_room_member(&room.id, &direct.id).await.unwrap());
    }

    #[tokio::test]
    async fn human_principal_is_created_once() {
        let (_dir, store) = store().await;
        let first = store.ensure_human_principal(1).await.unwrap();
        let second = store.ensure_human_principal(1).await.unwrap();
        assert_eq!(first.id, second.id);
        assert_eq!(first.kind, "human");
    }

    #[tokio::test]
    async fn browser_reply_is_durable_and_pages_do_not_overlap() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let ana = store.create_bot(bot("ana")).await.unwrap();
        let room = store
            .create_room(
                "p1",
                &me,
                CreateRoomInput {
                    name: "Geral".into(),
                    title: String::new(),
                    instructions: String::new(),
                    lead_id: Some(ana.id.clone()),
                    member_ids: Vec::new(),
                    category_id: None,
                    visibility: "private".into(),
                    icon: String::new(),
                    repos: Vec::new(),
                },
            )
            .await
            .unwrap();
        store
            .request_browser_help(&room.id, &ana.id, "Faça login")
            .await
            .unwrap();
        assert!(store
            .request_browser_help(&room.id, &ana.id, "repita")
            .await
            .is_err());
        let request = store
            .room_messages(&room.id, None, 1)
            .await
            .unwrap()
            .pop()
            .unwrap();
        let bot = store
            .resolve_browser_help(&room.id, &request.id, &me.id, true)
            .await
            .unwrap();
        assert_eq!(bot, ana.id);
        assert!(!store.browser_help_pending(&ana.id).await.unwrap());
        assert!(store
            .resolve_browser_help(&room.id, &request.id, &me.id, false)
            .await
            .is_err());
        let reply = store
            .room_message_page(&room.id, None, Some(request.seq), 1)
            .await
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(reply.reply_to.as_deref(), Some(request.id.as_str()));
        assert_eq!(
            store
                .next_room_delivery(&ana.id)
                .await
                .unwrap()
                .unwrap()
                .message_id,
            reply.id
        );
        assert_eq!(
            store
                .room_messages(&room.id, Some(reply.seq), 1)
                .await
                .unwrap()[0]
                .id,
            request.id
        );
    }

    #[tokio::test]
    async fn room_message_fans_out_once() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let ana = store.create_bot(bot("ana")).await.unwrap();
        let room = store
            .create_room(
                "p1",
                &me,
                CreateRoomInput {
                    name: "Geral".into(),
                    title: String::new(),
                    instructions: String::new(),
                    lead_id: Some(ana.id.clone()),
                    member_ids: Vec::new(),
                    category_id: None,
                    visibility: "private".into(),
                    icon: String::new(),
                    repos: Vec::new(),
                },
            )
            .await
            .unwrap();
        assert_eq!(room.members.len(), 2);
        assert_eq!(room.lead_id.as_deref(), Some(ana.id.as_str()));

        let message = store
            .append_room_message(&room.id, &me.id, "olá", "message", None)
            .await
            .unwrap();
        let first = store
            .enqueue_room_deliveries(&room.id, &message, &[ana.id.clone()])
            .await
            .unwrap();
        assert_eq!(first.len(), 1);
        let retry = store
            .enqueue_room_deliveries(&room.id, &message, &[ana.id.clone()])
            .await
            .unwrap();
        assert!(retry.is_empty(), "a repeated send must not queue twice");

        let next = store.next_room_delivery(&ana.id).await.unwrap().unwrap();
        assert_eq!(next.message_id, message.id);
        store
            .mark_room_delivery(&next.id, "completed", "")
            .await
            .unwrap();
        assert!(store.next_room_delivery(&ana.id).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn queued_delivery_can_be_cancelled() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let ana = store.create_bot(bot("ana")).await.unwrap();
        let room = store
            .create_room(
                "p1",
                &me,
                CreateRoomInput {
                    name: "Geral".into(),
                    title: String::new(),
                    instructions: String::new(),
                    lead_id: None,
                    member_ids: vec![ana.id.clone()],
                    category_id: None,
                    visibility: "private".into(),
                    icon: String::new(),
                    repos: Vec::new(),
                },
            )
            .await
            .unwrap();
        let message = store
            .append_room_message(&room.id, &me.id, "tarefa", "message", None)
            .await
            .unwrap();
        let deliveries = store
            .enqueue_room_deliveries(&room.id, &message, &[ana.id.clone()])
            .await
            .unwrap();
        store
            .cancel_room_delivery(&ana.id, &deliveries[0].id)
            .await
            .unwrap();
        assert!(!store
            .start_queued_delivery(&deliveries[0].id)
            .await
            .unwrap());
        assert!(store.next_room_delivery(&ana.id).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn work_request_opens_one_card_per_bot() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let ana = store.create_bot(bot("ana")).await.unwrap();
        let beto = store.create_bot(bot("beto")).await.unwrap();
        let room = store
            .create_room(
                "p1",
                &me,
                CreateRoomInput {
                    name: "Geral".into(),
                    title: String::new(),
                    instructions: String::new(),
                    lead_id: Some(ana.id.clone()),
                    member_ids: vec![ana.id.clone(), beto.id.clone()],
                    category_id: None,
                    visibility: "private".into(),
                    icon: String::new(),
                    repos: Vec::new(),
                },
            )
            .await
            .unwrap();
        let message = store
            .append_room_message(
                &room.id,
                &me.id,
                "revise o diff\ncom urgência",
                "message",
                None,
            )
            .await
            .unwrap();
        for owner in [&ana.id, &beto.id] {
            let card = store
                .create_card_from_message(&room, &message, owner)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(card.column, "todo");
            assert_eq!(card.title, "revise o diff");
            assert_eq!(card.owner_id.as_deref(), Some(owner.as_str()));
        }
        let again = store
            .create_card_from_message(&room, &message, &ana.id)
            .await
            .unwrap()
            .unwrap();
        let cards = store.list_cards("p1").await.unwrap();
        assert_eq!(cards.len(), 2, "a retried send must not duplicate the card");
        assert!(cards.iter().any(|card| card.id == again.id));
    }

    #[tokio::test]
    async fn card_moves_and_clears_its_owner() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let ana = store.create_bot(bot("ana")).await.unwrap();
        let card = store
            .create_card(
                "p1",
                CreateCardInput {
                    title: "Revisar".into(),
                    description: String::new(),
                    owner_id: Some(ana.id.clone()),
                    due_at: None,
                    priority: None,
                    room_id: None,
                    message_id: None,
                },
                &me.id,
            )
            .await
            .unwrap();
        let moved = store.move_card("p1", &card.id, "review").await.unwrap();
        assert_eq!(moved.column, "review");
        let cleared = store
            .update_card(
                "p1",
                &card.id,
                UpdateCardInput {
                    title: None,
                    description: None,
                    owner_id: Some(String::new()),
                    due_at: None,
                    priority: Some("high".into()),
                    column: None,
                },
            )
            .await
            .unwrap();
        assert!(cleared.owner_id.is_none());
        assert!(cleared.owner.is_none());
        assert_eq!(cleared.priority, "high");
        assert!(store.move_card("p1", &card.id, "nope").await.is_err());
    }

    #[tokio::test]
    async fn one_bot_queues_independently_per_channel() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let ana = store.create_bot(bot("ana")).await.unwrap();
        let mut rooms = Vec::new();
        for name in ["Canal A", "Canal B"] {
            rooms.push(
                store
                    .create_room(
                        "p1",
                        &me,
                        CreateRoomInput {
                            name: name.into(),
                            title: String::new(),
                            instructions: String::new(),
                            lead_id: None,
                            member_ids: vec![ana.id.clone()],
                            category_id: None,
                            visibility: "private".into(),
                            icon: String::new(),
                            repos: Vec::new(),
                        },
                    )
                    .await
                    .unwrap(),
            );
        }
        for room in &rooms {
            let message = store
                .append_room_message(&room.id, &me.id, "oi", "message", None)
                .await
                .unwrap();
            store
                .enqueue_room_deliveries(&room.id, &message, &[ana.id.clone()])
                .await
                .unwrap();
        }
        let queued = store.queued_room_ids(&ana.id).await.unwrap();
        assert_eq!(queued.len(), 2, "{queued:?}");
        let first = store
            .next_room_delivery_in(&ana.id, &rooms[0].id)
            .await
            .unwrap()
            .expect("canal A has its own delivery");
        let second = store
            .next_room_delivery_in(&ana.id, &rooms[1].id)
            .await
            .unwrap()
            .expect("canal B has its own delivery");
        assert_eq!(first.room_id, rooms[0].id);
        assert_eq!(second.room_id, rooms[1].id);
    }

    #[tokio::test]
    async fn changing_channel_repos_resets_cached_bot_sessions() {
        let (_dir, store) = store().await;
        let me = store.ensure_human_principal(1).await.unwrap();
        let ana = store.create_bot(bot("ana")).await.unwrap();
        let room = store
            .create_room(
                "p1",
                &me,
                CreateRoomInput {
                    name: "Gold Seller".into(),
                    title: String::new(),
                    instructions: String::new(),
                    lead_id: Some(ana.id.clone()),
                    member_ids: vec![ana.id.clone()],
                    category_id: None,
                    visibility: "private".into(),
                    icon: String::new(),
                    repos: Vec::new(),
                },
            )
            .await
            .unwrap();
        let cache = "INSERT INTO room_sessions(principal_id,room_id,engine,session_id,updated_at)
                     VALUES($1,$2,'opencode','ses_old',0)";
        sqlx::query(cache)
            .bind(&ana.id)
            .bind(&room.id)
            .execute(&store.pool)
            .await
            .unwrap();
        store
            .set_room_repos("p1", &room.id, vec!["/work/repos/smart/gold-seller".into()])
            .await
            .unwrap();
        let after_change: i64 =
            sqlx::query_scalar("SELECT count(*) FROM room_sessions WHERE room_id = $1")
                .bind(&room.id)
                .fetch_one(&store.pool)
                .await
                .unwrap();
        assert_eq!(
            after_change, 0,
            "a repo change must drop the old harness session"
        );

        sqlx::query(cache)
            .bind(&ana.id)
            .bind(&room.id)
            .execute(&store.pool)
            .await
            .unwrap();
        store
            .set_room_repos("p1", &room.id, vec!["/work/repos/smart/gold-seller".into()])
            .await
            .unwrap();
        let unchanged: i64 =
            sqlx::query_scalar("SELECT count(*) FROM room_sessions WHERE room_id = $1")
                .bind(&room.id)
                .fetch_one(&store.pool)
                .await
                .unwrap();
        assert_eq!(
            unchanged, 1,
            "saving the same repos keeps the working session"
        );
    }
}

impl Store {
    /// Audit trail for work that is not itself a message (cards, rooms,
    /// routines). Messages already have the transcript and the FTS index.
    pub async fn log_room_event(
        &self,
        project_id: &str,
        room_id: Option<&str>,
        card_id: Option<&str>,
        actor_id: Option<&str>,
        kind: &str,
        detail: &str,
    ) -> AppResult<()> {
        sqlx::query(
            "INSERT INTO room_events(id,project_id,room_id,card_id,actor_id,kind,detail,created_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        )
        .bind(crate::crypto::new_id())
        .bind(project_id)
        .bind(room_id)
        .bind(card_id)
        .bind(actor_id)
        .bind(kind)
        .bind(detail)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn room_events(&self, room_id: &str, limit: i64) -> AppResult<Vec<RoomEvent>> {
        self.events(
            "WHERE e.room_id = ? ORDER BY e.created_at DESC LIMIT ?",
            Some(room_id),
            limit,
        )
        .await
    }

    pub async fn card_events(&self, card_id: &str, limit: i64) -> AppResult<Vec<RoomEvent>> {
        self.events(
            "WHERE e.card_id = ? ORDER BY e.created_at DESC LIMIT ?",
            Some(card_id),
            limit,
        )
        .await
    }

    async fn events(
        &self,
        clause: &str,
        key: Option<&str>,
        limit: i64,
    ) -> AppResult<Vec<RoomEvent>> {
        let rows = sqlx::query(&format!(
            "SELECT e.id,e.room_id,e.card_id,e.actor_id,e.kind,e.detail,e.created_at,
                    p.name AS actor_name,p.handle AS actor_handle
             FROM room_events e LEFT JOIN principals p ON p.id = e.actor_id {clause}"
        ))
        .bind(key)
        .bind(limit.clamp(1, 200))
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|row| {
                Ok(RoomEvent {
                    id: row.try_get("id")?,
                    room_id: row.try_get("room_id")?,
                    card_id: row.try_get("card_id")?,
                    actor_id: row.try_get("actor_id")?,
                    actor_name: row.try_get("actor_name")?,
                    actor_handle: row.try_get("actor_handle")?,
                    kind: row.try_get("kind")?,
                    detail: row.try_get("detail")?,
                    created_at: row.try_get("created_at")?,
                })
            })
            .collect()
    }
}
