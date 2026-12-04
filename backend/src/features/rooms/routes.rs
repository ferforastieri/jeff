use std::collections::HashSet;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use async_stream::stream;
use axum::extract::{Extension, Path, Query, State};
use axum::response::sse::{Event, Sse};
use axum::Json;
use futures_util::Stream;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

use super::{AppState, AuthContext};
use crate::errors::{bad_request, AppError, AppResult};
use crate::features::rooms::models::{
    CreateBotInput, CreateCardInput, CreateRoomInput, QueueInput, Room, SendMessageInput,
    UpdateCardInput,
};
use crate::model::Project;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RoomMessagesQuery {
    #[serde(default)]
    full: bool,
    revision: Option<String>,
    after: Option<i64>,
    before: Option<i64>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AddMemberInput {
    principal_id: String,
}

pub(super) async fn list_principals(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let bots = state.store.list_bots().await?;
    let me_tags = crate::features::rooms::tags::tags_for_principal(&state.store, &me.id).await?;
    let me = crate::features::rooms::tags::json_for_principal(&me, &me_tags);
    let mut bots_json = Vec::with_capacity(bots.len());
    for bot in bots {
        let tags = crate::features::rooms::tags::tags_for_principal(&state.store, &bot.id).await?;
        bots_json.push(crate::features::rooms::tags::json_for_principal(
            &bot, &tags,
        ));
    }
    Ok(Json(json!({ "me": me, "bots": bots_json })))
}

pub(super) async fn create_bot(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<CreateBotInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let bot = state.store.create_bot(input).await?;
    let tags = crate::features::rooms::tags::tags_for_principal(&state.store, &bot.id).await?;
    Ok(Json(crate::features::rooms::tags::json_for_principal(
        &bot, &tags,
    )))
}

pub(super) async fn update_bot(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
    Json(input): Json<CreateBotInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let bot = state.store.update_bot(&id, input).await?;
    let tags = crate::features::rooms::tags::tags_for_principal(&state.store, &bot.id).await?;
    Ok(Json(crate::features::rooms::tags::json_for_principal(
        &bot, &tags,
    )))
}

pub(super) async fn delete_bot(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    state.store.delete_bot(&id).await?;
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn agent_activity(
    State(state): State<Arc<AppState>>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    Ok(Json(
        json!({ "agents": state.store.active_agent_rooms().await? }),
    ))
}

pub(super) async fn list_rooms(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let rooms = state.store.list_rooms(&project).await?;
    let visible = rooms
        .into_iter()
        .filter(|room| room.members.iter().any(|member| member.id == me.id))
        .collect::<Vec<_>>();
    let mut rooms = Vec::with_capacity(visible.len());
    for room in visible {
        rooms.push(room_with_member_tags(&state.store, room).await?);
    }
    Ok(Json(json!({ "rooms": rooms })))
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RoomReposInput {
    #[serde(default)]
    pub repos: Vec<String>,
}

pub(super) async fn set_room_repos(
    State(state): State<Arc<AppState>>,
    Path((project, room)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<RoomReposInput>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let room = state
        .store
        .set_room_repos(&project, &room, input.repos)
        .await?;
    Ok(Json(json!(room)))
}

pub(super) async fn create_room(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<CreateRoomInput>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let room = state.store.create_room(&project, &me, input).await?;
    let _ = state
        .store
        .log_room_event(
            &project,
            Some(&room.id),
            None,
            Some(&me.id),
            "room.created",
            &room.name,
        )
        .await;
    Ok(Json(json!(room)))
}

pub(super) async fn get_room(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let room = state.store.room(&project, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    Ok(Json(json!(room)))
}

pub(super) async fn delete_room(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let room = state.store.room(&project, &room_id).await?;
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let _ = state
        .store
        .log_room_event(
            &project,
            Some(&room.id),
            None,
            Some(&me.id),
            "room.deleted",
            &room.name,
        )
        .await;
    for member in room.members.iter().filter(|member| member.kind == "bot") {
        state.rooms.cancel(&member.id, &room.id);
    }
    state.store.delete_room(&project, &room_id).await?;
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn list_messages(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Query(query): Query<RoomMessagesQuery>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    list_messages_impl(&state, &project, &room_id, &auth, query).await
}

async fn list_messages_impl(
    state: &Arc<AppState>,
    project: &str,
    room_id: &str,
    auth: &AuthContext,
    query: RoomMessagesQuery,
) -> AppResult<Json<Value>> {
    let room = state.store.room(project, room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if room.kind == "dm" && !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    if room.kind != "dm"
        && !auth.user.is_admin()
        && !room.members.iter().any(|member| member.id == me.id)
    {
        return Err(AppError::Forbidden);
    }
    if query.full {
        let (count, last, author_update): (i64, i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COALESCE(MAX(m.seq),0), COALESCE(MAX(p.updated_at),0)
             FROM room_messages m JOIN principals p ON p.id=m.author_id WHERE m.room_id=$1",
        )
        .bind(&room.id)
        .fetch_one(state.store.pool())
        .await?;
        let revision = format!("{count}-{last}-{author_update}");
        if query.revision.as_ref() == Some(&revision) {
            return Ok(Json(json!({"revision": revision})));
        }
        let messages = state.store.read_room_messages(&room.id, None, -1).await?;
        return Ok(Json(json!({"revision": revision, "messages": messages})));
    }
    let limit = query.limit.unwrap_or(80).clamp(1, 200);
    let messages = state
        .store
        .room_message_page(&room.id, query.before, query.after, limit)
        .await?;
    let pending = sqlx::query("SELECT id,author_id,text FROM room_messages WHERE room_id=$1 AND kind='browser_request'")
        .bind(&room.id).fetch_all(state.store.pool()).await?.into_iter().map(|row| json!({
            "id":row.get::<String,_>("id"),"agentId":row.get::<String,_>("author_id"),"reason":row.get::<String,_>("text")
        })).collect::<Vec<_>>();
    let active = sqlx::query("SELECT id,recipient_id,status FROM room_deliveries WHERE room_id=$1 AND status IN ('queued','starting','running') ORDER BY position,created_at,id")
        .bind(&room.id).fetch_all(state.store.pool()).await?.into_iter().map(|row| json!({
            "deliveryId":row.get::<String,_>("id"),"agentId":row.get::<String,_>("recipient_id"),"status":row.get::<String,_>("status")
        })).collect::<Vec<_>>();
    Ok(Json(
        json!({ "messages": messages, "pending":pending, "active":active }),
    ))
}

pub(super) async fn send_message(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<SendMessageInput>,
) -> AppResult<Json<Value>> {
    send_message_impl(&state, &project, &room_id, &auth, input).await
}

async fn send_message_impl(
    state: &Arc<AppState>,
    project: &str,
    room_id: &str,
    auth: &AuthContext,
    input: SendMessageInput,
) -> AppResult<Json<Value>> {
    let room = state.store.room(project, room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !can_see_room(&room, &me.id) {
        return Err(AppError::Forbidden);
    }
    let project_row = state.store.project(project).await?;
    let text = input.text.trim();
    if text.is_empty() {
        return Err(bad_request("A mensagem está vazia."));
    }
    if text.chars().count() > 100_000 {
        return Err(AppError::TooLarge);
    }
    let message = state
        .store
        .append_room_message(&room.id, &me.id, text, "message", input.reply_to.as_deref())
        .await?;

    let bots: Vec<_> = room
        .members
        .iter()
        .filter(|member| member.kind == "bot")
        .cloned()
        .collect();

    // An explicit mention wins; then an explicit recipient list; then the
    // lead; then every bot in the room. Mentions use the display name, which
    // may contain spaces; the legacy handle still matches older messages.
    let lowered = text.to_lowercase();
    let mentioned: Vec<String> = bots
        .iter()
        .filter(|bot| {
            lowered.contains(&format!("@{}", bot.name.to_lowercase()))
                || lowered.split_whitespace().any(|word| {
                    word.starts_with('@')
                        && word
                            .trim_start_matches('@')
                            .trim_end_matches(|c: char| {
                                !c.is_alphanumeric() && c != '-' && c != '_'
                            })
                            .eq_ignore_ascii_case(&bot.handle)
                })
        })
        .map(|bot| bot.id.clone())
        .collect();

    let recipients: Vec<String> = if !input.recipient_ids.is_empty() {
        input
            .recipient_ids
            .iter()
            .filter(|id| bots.iter().any(|bot| &bot.id == *id))
            .cloned()
            .collect()
    } else if !mentioned.is_empty() {
        mentioned
    } else if let Some(lead) = room
        .lead_id
        .as_ref()
        .filter(|lead| bots.iter().any(|bot| &bot.id == *lead))
    {
        let history = state
            .store
            .room_messages(&room.id, None, 24)
            .await
            .unwrap_or_default();
        match crate::features::rooms::routing::route(&state.ai, &room, &bots, &message, &history)
            .await
        {
            Some(decision) if !decision.recipients.is_empty() => {
                tracing::debug!(reason = %decision.reason, room = %room.id, "room routing");
                decision.recipients
            }
            _ => vec![lead.clone()],
        }
    } else {
        bots.iter().map(|bot| bot.id.clone()).collect()
    };

    let deliveries = state
        .store
        .enqueue_room_deliveries(&room.id, &message, &recipients)
        .await?;
    for delivery in &deliveries {
        state.rooms.schedule(delivery.recipient_id.clone());
    }

    let preview: String = text.chars().take(140).collect();
    let body = format!("{}: {}", me.name, preview);
    for member in room
        .members
        .iter()
        .filter(|member| member.kind == "human" && member.id != me.id)
    {
        let mentioned = lowered.contains(&format!("@{}", member.name.to_lowercase()))
            || lowered.contains(&format!("@{}", member.handle.to_lowercase()));
        if room.kind != "dm" && !mentioned {
            continue;
        }
        if let Some(user_id) = member.user_id {
            let title = if room.kind == "dm" {
                format!("{} em {}", me.name, room.name)
            } else {
                format!("#{}", room.name)
            };
            state
                .emit_room_notification(
                    user_id,
                    title,
                    body.clone(),
                    project.to_string(),
                    project_row.name.clone(),
                    room.id.clone(),
                )
                .await;
        }
    }
    Ok(Json(json!({
        "message": message,
        "deliveries": deliveries.len(),
    })))
}

pub(super) async fn get_queue(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let room = state.store.room(&project, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    let mut bots = Vec::new();
    for member in room.members.iter().filter(|member| member.kind == "bot") {
        bots.push(json!({
            "principalId": member.id,
            "paused": state.store.room_queue_paused(&member.id).await?,
        }));
    }
    Ok(Json(json!({ "bots": bots })))
}

pub(super) async fn set_queue(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<QueueInput>,
) -> AppResult<Json<Value>> {
    let room = state.store.room(&project, &room_id).await?;
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    for member in room.members.iter().filter(|member| member.kind == "bot") {
        state
            .store
            .set_room_queue_paused(&member.id, input.paused)
            .await?;
        if input.paused {
            state.rooms.cancel(&member.id, &room.id);
        } else {
            state.rooms.schedule(member.id.clone());
        }
    }
    Ok(Json(json!({ "ok": true, "paused": input.paused })))
}

pub(super) async fn cancel_delivery(
    State(state): State<Arc<AppState>>,
    Path((project, room_id, delivery_id)): Path<(String, String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let room = state.store.room(&project, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    let delivery = state.store.room_delivery(&delivery_id).await?;
    if delivery.room_id != room.id {
        return Err(AppError::NotFound);
    }
    match state
        .store
        .cancel_room_delivery(&delivery.recipient_id, &delivery.id)
        .await
    {
        Ok(()) => {}
        Err(AppError::Conflict)
            if state
                .rooms
                .interrupt_delivery(&delivery.recipient_id, &delivery.id) => {}
        Err(error) => return Err(error),
    }
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn add_member(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<AddMemberInput>,
) -> AppResult<Json<Value>> {
    let room = state.store.room(&project, &room_id).await?;
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    state
        .store
        .add_room_member(&room.id, &input.principal_id)
        .await?;
    let member = state.store.principal(&input.principal_id).await?;
    let _ = state
        .store
        .log_room_event(
            &project,
            Some(&room.id),
            None,
            Some(&me.id),
            "member.added",
            &member.name,
        )
        .await;
    Ok(Json(json!(member)))
}

fn can_see_room(room: &Room, me_id: &str) -> bool {
    room.members.iter().any(|member| member.id == me_id)
}

/// A channel's members carry their tag chips in the same payload the sidebar
/// already reads, so every screen can show them beside the member's name.
async fn room_with_member_tags(
    store: &crate::platform::store::Store,
    room: Room,
) -> AppResult<Value> {
    let mut value = serde_json::to_value(&room)?;
    let mut members = Vec::with_capacity(room.members.len());
    for member in &room.members {
        let tags = crate::features::rooms::tags::tags_for_principal(store, &member.id).await?;
        members.push(crate::features::rooms::tags::json_for_principal(
            member, &tags,
        ));
    }
    if let Some(object) = value.as_object_mut() {
        object.insert("members".into(), Value::Array(members));
    }
    Ok(value)
}

/// Channels are top-level: the workspace project that stores them never
/// appears in the API.
pub(super) async fn list_channels(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    crate::features::rooms::tags::ensure_defaults(&state.store).await?;
    let project = state.store.workspace_project().await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    crate::features::rooms::tags::ensure_principal_default(
        &state.store,
        &me.id,
        auth.user.is_admin(),
    )
    .await?;
    let rooms = state.store.list_rooms(&project.id).await?;
    let visible = rooms
        .into_iter()
        .filter(|room| can_see_room(room, &me.id))
        .collect::<Vec<_>>();
    let mut rooms = Vec::with_capacity(visible.len());
    for room in visible {
        rooms.push(room_with_member_tags(&state.store, room).await?);
    }
    Ok(Json(json!({ "rooms": rooms })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OpenDmInput {
    bot_id: String,
}

/// A member's direct conversation with an agent, created on first click.
pub(super) async fn close_dm(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let project = state.store.workspace_project().await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let room = state.store.room(&project.id, &room_id).await?;
    if room.kind != "dm" {
        return Err(AppError::BadRequest(
            "Só mensagens diretas podem ser fechadas.".into(),
        ));
    }
    if !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    for member in room.members.iter().filter(|member| member.kind == "bot") {
        state.rooms.cancel(&member.id, &room.id);
    }
    state.store.delete_room(&project.id, &room_id).await?;
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn open_dm(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<OpenDmInput>,
) -> AppResult<Json<Value>> {
    let project = state.store.workspace_project().await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let bot = state.store.principal(&input.bot_id).await?;
    if bot.kind != "bot" {
        return Err(AppError::BadRequest("Escolha um agente.".into()));
    }
    let rooms = state.store.list_rooms(&project.id).await?;
    if let Some(room) = rooms.into_iter().find(|room| {
        room.kind == "dm"
            && room.members.len() == 2
            && room.members.iter().any(|member| member.id == me.id)
            && room.members.iter().any(|member| member.id == bot.id)
    }) {
        return Ok(Json(json!(room)));
    }
    let room = state
        .store
        .create_dm_room(&project.id, &bot.name, &[me.id.clone(), bot.id.clone()])
        .await?;
    Ok(Json(json!(room)))
}

pub(super) async fn create_channel(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<CreateRoomInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let project = state.store.workspace_project().await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let room = state.store.create_room(&project.id, &me, input).await?;
    let _ = state
        .store
        .log_room_event(
            &project.id,
            Some(&room.id),
            None,
            Some(&me.id),
            "room.created",
            &room.name,
        )
        .await;
    Ok(Json(json!(room)))
}

pub(super) async fn get_channel(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !can_see_room(&room, &me.id) {
        return Err(AppError::Forbidden);
    }
    Ok(Json(json!(room)))
}

pub(super) async fn delete_channel(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    if room.kind != "room" {
        return Err(AppError::BadRequest(
            "Só canais podem ser removidos.".into(),
        ));
    }
    for member in room.members.iter().filter(|member| member.kind == "bot") {
        state.rooms.cancel(&member.id, &room.id);
    }
    state.store.delete_room(&project.id, &room_id).await?;
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn list_channel_messages(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Query(query): Query<RoomMessagesQuery>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let project = state.store.workspace_project().await?;
    list_messages_impl(&state, &project.id, &room_id, &auth, query).await
}

#[derive(Deserialize)]
pub(super) struct BrowserReply {
    completed: bool,
}

pub(super) async fn reply_browser_request(
    State(state): State<Arc<AppState>>,
    Path((room_id, request)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<BrowserReply>,
) -> AppResult<Json<Value>> {
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !can_see_room(&room, &me.id) {
        return Err(AppError::Forbidden);
    }
    let message = state.store.room_message(&request).await?;
    if message.room_id != room_id || message.kind != "browser_request" {
        return Err(bad_request("Pedido encerrado."));
    }
    let bot = state
        .store
        .resolve_browser_help(&room_id, &request, &me.id, input.completed)
        .await?;
    if let Some(session) = state.browser.get(&format!("bot-{bot}")) {
        session.set_takeover(false);
    }
    state.rooms.schedule(bot);
    Ok(Json(json!({"ok":true})))
}

pub(super) async fn send_channel_message(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<SendMessageInput>,
) -> AppResult<Json<Value>> {
    let project = state.store.workspace_project().await?;
    send_message_impl(&state, &project.id, &room_id, &auth, input).await
}

/// What the channel generated, regardless of which Jeff ran the tool. The
/// paths come from the file events emitted by the room queue and gateway.
pub(super) async fn list_channel_files(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if room.kind == "dm" && !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    if room.kind != "dm"
        && !auth.user.is_admin()
        && !room.members.iter().any(|member| member.id == me.id)
    {
        return Err(AppError::Forbidden);
    }
    let rows = sqlx::query(
        "SELECT detail AS path, MAX(created_at) AS created_at
         FROM room_events
         WHERE project_id=$1 AND room_id=$2 AND kind='file.generated' AND detail <> ''
         GROUP BY detail
         ORDER BY created_at DESC
         LIMIT 300",
    )
    .bind(&project.id)
    .bind(&room_id)
    .fetch_all(state.store.pool())
    .await?;
    let files: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "path": row.get::<String,_>("path"),
                "source": "generated",
                "createdAt": row.get::<i64,_>("created_at"),
            })
        })
        .collect();
    Ok(Json(json!({ "files": files })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UpdateChannelInput {
    lead_id: Option<String>,
    name: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    instructions: String,
    #[serde(default)]
    visibility: String,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    category_id: Option<String>,
    #[serde(default)]
    member_ids: Vec<String>,
    #[serde(default)]
    agent_ids: Vec<String>,
    #[serde(default)]
    repos: Vec<String>,
}

pub(super) async fn update_channel(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<UpdateChannelInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let name = input.name.trim();
    if name.is_empty() {
        return Err(bad_request("Dê um nome ao canal."));
    }
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    if room.kind != "room" {
        return Err(AppError::BadRequest("Só canais podem ser editados.".into()));
    }
    let category_id = input
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(category_id) = category_id {
        state
            .store
            .list_channel_categories()
            .await?
            .into_iter()
            .find(|category| category.id == category_id)
            .ok_or(AppError::NotFound)?;
    }
    let room = state
        .store
        .update_room(
            &project.id,
            &room_id,
            name,
            &input.title,
            &input.instructions,
            if input.visibility == "public" {
                "public"
            } else {
                "private"
            },
            &input.icon,
            category_id,
            &input.repos,
            &input.member_ids,
            &input.agent_ids,
            input.lead_id.as_deref(),
        )
        .await?;
    Ok(Json(json!(room)))
}

pub(super) async fn set_channel_repos(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<RoomReposInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    if room.kind != "room" {
        return Err(AppError::BadRequest("Repos valem para canais.".into()));
    }
    let room = state
        .store
        .set_room_repos(&project.id, &room_id, input.repos)
        .await?;
    Ok(Json(json!(room)))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChannelRepoInput {
    #[serde(default)]
    repo: String,
}

/// The project behind one of a channel's repositories. Repo tools are
/// channel-scoped, so the channel decides the repo and the server hands back an
/// accessible project (creating it on first use).
pub(super) async fn channel_repo_project(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<ChannelRepoInput>,
) -> AppResult<Json<Value>> {
    let workspace = state.store.workspace_project().await?;
    let room = state.store.room(&workspace.id, &room_id).await?;
    if room.kind != "room" {
        return Err(AppError::BadRequest(
            "Ferramentas de repositório valem para canais.".into(),
        ));
    }
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !can_see_room(&room, &me.id) {
        return Err(AppError::Forbidden);
    }
    let requested = input.repo.trim();
    let repo = if requested.is_empty() {
        room.repos
            .first()
            .cloned()
            .ok_or_else(|| bad_request("O canal não tem repositório."))?
    } else {
        room.repos
            .iter()
            .find(|path| path.as_str() == requested)
            .cloned()
            .ok_or_else(|| bad_request("Este repositório não pertence ao canal."))?
    };
    let root = state.workspace.validate_root(std::path::Path::new(&repo))?;
    let root_string = root.to_string_lossy().to_string();
    let project = match state.store.project_by_root(&root_string).await {
        Ok(project) => project,
        Err(AppError::NotFound) => {
            let name = root
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "repo".into());
            let created = state
                .store
                .create_project(Project {
                    id: crate::crypto::new_id(),
                    name,
                    root: root_string.clone(),
                    color: "#0063D1".into(),
                    created_at: String::new(),
                    updated_at: String::new(),
                })
                .await;
            match created {
                Ok(project) => {
                    state.watch_project(&project.id, &root).await?;
                    project
                }
                // A parallel open created it first: reuse that project.
                Err(AppError::Conflict) => state.store.project_by_root(&root_string).await?,
                Err(error) => return Err(error),
            }
        }
        Err(error) => return Err(error),
    };
    if project.id == workspace.id {
        return Err(AppError::BadRequest(
            "O repositório do canal não pode ser o workspace inteiro.".into(),
        ));
    }
    state
        .store
        .add_project_member(&project.id, auth.user.id)
        .await?;
    Ok(Json(json!({ "project": project })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChannelAgentsInput {
    #[serde(default)]
    agent_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChannelAgentInput {
    agent_id: String,
}

pub(super) async fn add_channel_agent(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<ChannelAgentInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    if room.kind != "room" {
        return Err(AppError::BadRequest("Agentes valem para canais.".into()));
    }
    let agent = state.store.principal(&input.agent_id).await?;
    if agent.kind != "bot" {
        return Err(AppError::BadRequest("Escolha um agente.".into()));
    }
    state.store.add_room_member(&room.id, &agent.id).await?;
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn set_channel_agents(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<ChannelAgentsInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let project = state.store.workspace_project().await?;
    let room = state.store.room(&project.id, &room_id).await?;
    if room.kind != "room" {
        return Err(AppError::BadRequest("Agentes valem para canais.".into()));
    }
    let room = state
        .store
        .set_room_agents(&project.id, &room_id, &input.agent_ids)
        .await?;
    Ok(Json(json!(room)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CategoryInput {
    name: String,
    #[serde(default)]
    icon: String,
}

pub(super) async fn list_channel_categories(
    State(state): State<Arc<AppState>>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    Ok(Json(json!({
        "categories": state.store.list_channel_categories().await?,
    })))
}

pub(super) async fn create_channel_category(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<CategoryInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let icon = crate::features::rooms::icons::clean_icon(&input.icon)?;
    Ok(Json(json!(
        state
            .store
            .create_channel_category(&input.name, &icon)
            .await?
    )))
}

pub(super) async fn rename_channel_category(
    State(state): State<Arc<AppState>>,
    Path(category_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<CategoryInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let icon = crate::features::rooms::icons::clean_icon(&input.icon)?;
    Ok(Json(json!(
        state
            .store
            .rename_channel_category(&category_id, &input.name, &icon)
            .await?
    )))
}

pub(super) async fn delete_channel_category(
    State(state): State<Arc<AppState>>,
    Path(category_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    state.store.delete_channel_category(&category_id).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrderInput {
    ids: Vec<String>,
}

pub(super) async fn reorder_channel_categories(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<OrderInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    state.store.reorder_channel_categories(&input.ids).await?;
    Ok(Json(json!({ "ok": true })))
}

pub(super) async fn reorder_channels(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<OrderInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let project = state.store.workspace_project().await?;
    state.store.reorder_rooms(&project.id, &input.ids).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChannelCategoryInput {
    category_id: Option<String>,
}

pub(super) async fn set_channel_category(
    State(state): State<Arc<AppState>>,
    Path(room_id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<ChannelCategoryInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let project = state.store.workspace_project().await?;
    if let Some(category_id) = &input.category_id {
        state
            .store
            .list_channel_categories()
            .await?
            .into_iter()
            .find(|category| &category.id == category_id)
            .ok_or(AppError::NotFound)?;
    }
    let room = state
        .store
        .set_room_category(&project.id, &room_id, input.category_id.as_deref())
        .await?;
    Ok(Json(json!(room)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MoveCardInput {
    column: String,
}

pub(super) async fn list_cards(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(
        json!({ "cards": state.store.list_cards(&project).await? }),
    ))
}

pub(super) async fn create_card(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<CreateCardInput>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    Ok(Json(json!(
        state.store.create_card(&project, input, &me.id).await?
    )))
}

pub(super) async fn update_card(
    State(state): State<Arc<AppState>>,
    Path((project, card_id)): Path<(String, String)>,
    Json(input): Json<UpdateCardInput>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    let card = state.store.update_card(&project, &card_id, input).await?;
    let _ = state
        .store
        .log_room_event(
            &project,
            card.room_id.as_deref(),
            Some(&card.id),
            None,
            "card.updated",
            &card.title,
        )
        .await;
    Ok(Json(json!(card)))
}

pub(super) async fn move_card(
    State(state): State<Arc<AppState>>,
    Path((project, card_id)): Path<(String, String)>,
    Json(input): Json<MoveCardInput>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        state
            .store
            .move_card(&project, &card_id, &input.column)
            .await?
    )))
}

pub(super) async fn delete_card(
    State(state): State<Arc<AppState>>,
    Path((project, card_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    state.store.delete_card(&project, &card_id).await?;
    let _ = state
        .store
        .log_room_event(&project, None, Some(&card_id), None, "card.deleted", "")
        .await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RoomSearchQuery {
    q: String,
    limit: Option<i64>,
}

pub(super) async fn room_search(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Query(query): Query<RoomSearchQuery>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let project_row = state.store.project(&project).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    let visible = state
        .store
        .list_rooms(&project)
        .await?
        .into_iter()
        .filter(|room| room.members.iter().any(|member| member.id == me.id))
        .map(|room| room.id)
        .collect::<std::collections::HashSet<_>>();
    let limit = query.limit.unwrap_or(20).clamp(1, 50);
    let term = query.q.trim();
    if term.is_empty() {
        return Ok(Json(json!({ "messages": [], "cards": [], "rooms": [] })));
    }

    let fts = term
        .split_whitespace()
        .take(8)
        .map(|word| format!("\"{}\"", word.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR ");
    let message_rows = sqlx::query(
        "SELECT m.id,m.room_id,r.name AS room_name,m.text,m.created_at,
                p.handle AS author_handle,p.name AS author_name
         FROM room_message_fts f
         JOIN room_messages m ON m.seq = f.rowid
         JOIN rooms r ON r.id = m.room_id
         JOIN principals p ON p.id = m.author_id
         WHERE room_message_fts MATCH ? AND r.project_id = ?
         ORDER BY bm25(room_message_fts) LIMIT ?",
    )
    .bind(&fts)
    .bind(&project)
    .bind(limit)
    .fetch_all(&state.store.pool)
    .await
    .unwrap_or_default();
    let messages = message_rows
        .iter()
        .filter(|row| {
            row.try_get::<String, _>("room_id")
                .map(|id| visible.contains(&id))
                .unwrap_or(false)
        })
        .map(|row| {
            json!({
                "id": row.try_get::<String,_>("id").unwrap_or_default(),
                "roomId": row.try_get::<String,_>("room_id").unwrap_or_default(),
                "roomName": row.try_get::<String,_>("room_name").unwrap_or_default(),
                "text": row.try_get::<String,_>("text").unwrap_or_default().chars().take(400).collect::<String>(),
                "createdAt": row.try_get::<i64,_>("created_at").unwrap_or_default(),
                "author": row.try_get::<String,_>("author_handle").unwrap_or_default(),
            })
        })
        .collect::<Vec<_>>();

    let card_rows = sqlx::query(
        "SELECT id,title,description,column_name,room_id FROM cards
         WHERE project_id = $1 AND instr(lower(title || ' ' || description), lower($2)) > 0
         ORDER BY updated_at DESC LIMIT $3",
    )
    .bind(&project)
    .bind(term)
    .bind(limit)
    .fetch_all(&state.store.pool)
    .await
    .unwrap_or_default();
    let cards = card_rows
        .iter()
        .map(|row| {
            json!({
                "id": row.try_get::<String,_>("id").unwrap_or_default(),
                "title": row.try_get::<String,_>("title").unwrap_or_default(),
                "description": row.try_get::<String,_>("description").unwrap_or_default().chars().take(240).collect::<String>(),
                "column": row.try_get::<String,_>("column_name").unwrap_or_default(),
                "roomId": row.try_get::<Option<String>,_>("room_id").unwrap_or_default(),
            })
        })
        .collect::<Vec<_>>();

    let room_rows = sqlx::query(
        "SELECT id,name,title FROM rooms
         WHERE project_id = $1 AND archived = 0
           AND (instr(lower(name), lower($2)) > 0 OR instr(lower(title), lower($3)) > 0)
         LIMIT $4",
    )
    .bind(&project)
    .bind(term)
    .bind(term)
    .bind(limit)
    .fetch_all(&state.store.pool)
    .await
    .unwrap_or_default();
    let rooms = room_rows
        .iter()
        .filter(|row| {
            row.try_get::<String, _>("id")
                .map(|id| visible.contains(&id))
                .unwrap_or(false)
        })
        .map(|row| {
            json!({
                "id": row.try_get::<String,_>("id").unwrap_or_default(),
                "name": row.try_get::<String,_>("name").unwrap_or_default(),
                "title": row.try_get::<String,_>("title").unwrap_or_default(),
            })
        })
        .collect::<Vec<_>>();

    let _ = project_row;
    Ok(Json(json!({
        "messages": messages,
        "cards": cards,
        "rooms": rooms,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EventsQuery {
    limit: Option<i64>,
}

pub(super) async fn room_events(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Query(query): Query<EventsQuery>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let room = state.store.room(&project, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    Ok(Json(json!({
        "events": state.store.room_events(&room.id, query.limit.unwrap_or(50)).await?,
    })))
}

/// Server-sent room events: the turn lifecycle and each tool/text delta.
pub(super) async fn room_event_stream(
    State(state): State<Arc<AppState>>,
    Path((project, room_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Sse<Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>>>> {
    let room = state.store.room(&project, &room_id).await?;
    let me = state.store.ensure_human_principal(auth.user.id).await?;
    if !room.members.iter().any(|member| member.id == me.id) {
        return Err(AppError::Forbidden);
    }
    let store = state.store.clone();
    let watched = room.id.clone();
    let stream = stream! {
        let mut seen = HashSet::new();
        loop {
            if let Ok(events) = store.room_events(&watched, 200).await {
                for event in events.into_iter().rev() {
                    if seen.insert(event.id.clone()) {
                        let data = serde_json::to_string(&event).unwrap_or_default();
                        yield Ok(Event::default().event("room").data(data));
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    };
    Ok(Sse::new(Box::pin(stream)))
}

pub(super) async fn card_events(
    State(state): State<Arc<AppState>>,
    Path((project, card_id)): Path<(String, String)>,
    Query(query): Query<EventsQuery>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    state.store.card(&project, &card_id).await?;
    Ok(Json(json!({
        "events": state.store.card_events(&card_id, query.limit.unwrap_or(50)).await?,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TagInput {
    name: String,
    #[serde(default)]
    all_channels: bool,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    channel_ids: Vec<String>,
}

pub(super) async fn list_tags(
    State(state): State<Arc<AppState>>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    crate::features::rooms::tags::ensure_defaults(&state.store).await?;
    Ok(Json(json!({
        "tags": crate::features::rooms::tags::list(&state.store).await?,
    })))
}

pub(super) async fn create_tag(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<TagInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    crate::features::rooms::tags::ensure_defaults(&state.store).await?;
    let tag = crate::features::rooms::tags::create(
        &state.store,
        &input.name,
        input.all_channels,
        &input.icon,
        &input.channel_ids,
    )
    .await?;
    Ok(Json(json!({ "tag": tag })))
}

pub(super) async fn update_tag(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(tag_id): Path<String>,
    Json(input): Json<TagInput>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let tag = crate::features::rooms::tags::update(
        &state.store,
        &tag_id,
        &input.name,
        input.all_channels,
        &input.icon,
        &input.channel_ids,
    )
    .await?;
    Ok(Json(json!({ "tag": tag })))
}

pub(super) async fn delete_tag(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(tag_id): Path<String>,
) -> AppResult<Json<Value>> {
    if !auth.user.is_admin() {
        return Err(AppError::Forbidden);
    }
    crate::features::rooms::tags::delete(&state.store, &tag_id).await?;
    Ok(Json(json!({ "ok": true })))
}
