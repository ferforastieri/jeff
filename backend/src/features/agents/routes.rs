use super::*;
use crate::errors::bad_request;
use crate::features::agents::models::RunInput;
use sqlx::Row;

pub(super) async fn engine_list() -> Json<Value> {
    Json(json!(crate::features::agents::engines::list().await))
}

pub(super) async fn test_engine(Path(id): Path<String>) -> AppResult<Json<Value>> {
    Ok(Json(crate::features::agents::engines::test(&id).await?))
}

pub(super) async fn install_engine(Path(id): Path<String>) -> AppResult<Json<Value>> {
    Ok(Json(crate::features::agents::engines::install(&id).await?))
}

pub(super) async fn update_engine(Path(id): Path<String>) -> AppResult<Json<Value>> {
    Ok(Json(crate::features::agents::engines::update(&id).await?))
}

pub(super) async fn engine_limits(Path(id): Path<String>) -> AppResult<Json<Value>> {
    Ok(Json(crate::features::agents::engines::limits(&id).await?))
}

/// Every model from every installed harness. Each entry carries the engine
/// that owns it, so the single composer picker can choose the model and the
/// engine follows without a separate selector.
pub(super) async fn harness_models() -> Json<Value> {
    let mut models: Vec<Value> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let add = |items: Vec<Value>,
               engine: &str,
               models: &mut Vec<Value>,
               seen: &mut std::collections::HashSet<String>| {
        for mut item in items {
            let id = item["id"].as_str().unwrap_or("").to_string();
            if id.is_empty() || !seen.insert(format!("{engine}::{id}")) {
                continue;
            }
            item["engine"] = json!(engine);
            models.push(item);
        }
    };
    let mut opencode = crate::features::agents::harness::models()
        .await
        .unwrap_or_default();
    if opencode.is_empty() {
        opencode = crate::features::agents::engines::models().await["models"]
            .as_array()
            .cloned()
            .unwrap_or_default();
    }
    add(opencode, "opencode", &mut models, &mut seen);
    for engine in ["gemini", "antigravity", "codex", "claude"] {
        if !crate::features::agents::engines::is_connected(engine).await {
            continue;
        }
        let listed = crate::features::agents::engines::models_for(engine).await;
        let items = listed["models"].as_array().cloned().unwrap_or_default();
        add(items, engine, &mut models, &mut seen);
    }
    Json(json!({ "models": models }))
}

pub(super) async fn start_agent(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<RunInput>,
) -> AppResult<Json<Value>> {
    Ok(Json(json!(
        state.agents.start(auth.user.id, &project, input).await?
    )))
}
pub(super) async fn agent_active_runs(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        state.agents.active_runs(auth.user.id, &project).await?
    )))
}
pub(super) async fn agent_pending_questions(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        state
            .agents
            .pending_questions(auth.user.id, &project)
            .await?
    )))
}
pub(super) async fn cancel_agent(
    State(state): State<Arc<AppState>>,
    Path((project, run)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.agents.cancel(auth.user.id, &project, &run).await?;
    Ok(Json(json!({"ok":true})))
}
pub(super) async fn cancel_project_agents(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<Value>,
) -> AppResult<Json<Value>> {
    state
        .agents
        .cancel_project(Some(auth.user.id), &project, input["agentId"].as_str())
        .await?;
    Ok(Json(json!({"ok":true})))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SnapshotQuery {
    chat_id: String,
    before: Option<i64>,
    #[serde(default)]
    full: bool,
}
pub(super) async fn agent_snapshot(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Query(query): Query<SnapshotQuery>,
) -> AppResult<Json<Value>> {
    Ok(Json(
        state
            .agents
            .snapshot(
                auth.user.id,
                &project,
                &query.chat_id,
                query.before,
                query.full,
            )
            .await?,
    ))
}
#[derive(Deserialize)]
pub(super) struct SearchQuery {
    q: String,
}
pub(super) async fn agent_search(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Query(query): Query<SearchQuery>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    let text = query.q.trim();
    if text.is_empty() || text.chars().count() > 200 {
        return Ok(Json(json!([])));
    }
    Ok(Json(json!(
        state
            .agents
            .repository()
            .search_messages(auth.user.id, &project, text, 30)
            .await?
    )))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SessionQuery {
    agent_id: String,
    chat_id: String,
}
pub(super) async fn harness_sessions(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let stored = state.store.project(&project).await?;
    let sessions = state
        .agents
        .repository()
        .harness_sessions(auth.user.id, &project)
        .await?;
    // The harness owns the titles and the last move of each session; its list
    // is read once and joined by session id.
    let titles = crate::features::agents::harness::session_titles()
        .await
        .unwrap_or_default();
    let by_id: std::collections::HashMap<&str, &Value> = titles
        .iter()
        .filter_map(|item| item.get("id").and_then(Value::as_str).map(|id| (id, item)))
        .collect();
    let directory = stored.root.clone();
    let rows = sessions
        .into_iter()
        .map(|session| {
            // The engine names its session `ses_<id>`, where <id> is our row's id.
            let engine_id = format!("ses_{}", session.id);
            let engine = by_id.get(engine_id.as_str());
            let title = engine
                .and_then(|item| item.get("title"))
                .and_then(Value::as_str)
                .filter(|title| !title.trim().is_empty())
                .unwrap_or(&session.title);
            let updated = engine
                .and_then(|item| item.get("updatedAt"))
                .and_then(Value::as_i64)
                .filter(|value| *value > 0)
                .unwrap_or(session.updated_at);
            json!({
                "id": session.id,
                "chatId": session.chat_id,
                "agentId": session.agent_id,
                "title": title,
                "archived": session.archived != 0,
                "createdAt": session.created_at,
                "updatedAt": updated,
                "directory": directory,
            })
        })
        .collect::<Vec<_>>();
    Ok(Json(json!(rows)))
}

pub(super) async fn agent_sessions(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Query(query): Query<SessionQuery>,
) -> AppResult<Json<Value>> {
    Ok(Json(json!(
        state
            .agents
            .repository()
            .sessions(auth.user.id, &project, &query.agent_id, &query.chat_id)
            .await?
    )))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SessionSwitch {
    agent_id: String,
    session_id: Option<String>,
    chat_id: String,
}
pub(super) async fn switch_agent_session(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<SessionSwitch>,
) -> AppResult<Json<Value>> {
    state
        .agents
        .repository()
        .switch_session(
            auth.user.id,
            &project,
            &input.agent_id,
            &input.chat_id,
            input.session_id.as_deref(),
        )
        .await?;
    Ok(Json(json!({"ok":true})))
}
pub(super) async fn delete_chat(
    State(state): State<Arc<AppState>>,
    Path((project, chat)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    state
        .agents
        .delete_chat(auth.user.id, &project, &chat)
        .await?;
    Ok(Json(json!({"ok":true})))
}
pub(super) async fn delete_jeff(
    State(state): State<Arc<AppState>>,
    Path((project, jeff)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    state
        .agents
        .delete_jeff(auth.user.id, &project, &jeff)
        .await?;
    Ok(Json(json!({"ok":true})))
}

pub(super) async fn approve_agent(
    State(state): State<Arc<AppState>>,
    Path((project, call)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<Value>,
) -> AppResult<Json<Value>> {
    state
        .agents
        .approve(auth.user.id, &project, &call, input)
        .await?;
    Ok(Json(json!({"ok":true})))
}
pub(super) async fn agent_usage(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Query(query): Query<UsageQuery>,
) -> AppResult<Json<Value>> {
    Ok(Json(
        state
            .agents
            .repository()
            .usage(auth.user.id, &project, query.chat_id.as_deref())
            .await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UsageQuery {
    chat_id: Option<String>,
}
pub(super) async fn agent_artifact(
    State(state): State<Arc<AppState>>,
    Path((project, id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Response> {
    let (mime, data, _) = state
        .agents
        .tools()
        .artifact_bytes(auth.user.id, &project, &id)
        .await?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, no-store".into()),
        ],
        data,
    )
        .into_response())
}
pub(super) async fn agent_events(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<impl IntoResponse> {
    state.store.project(&project).await?;
    let mut receiver = state.agents.subscribe();
    let stream = async_stream::stream! {
        yield Ok::<_,std::convert::Infallible>(Event::default().event("resync").data("{}"));
        loop{match receiver.recv().await{
            Ok(event) if event.user_id==auth.user.id&&event.project_id==project=>{
                if let Ok(event)=Event::default().event("agent").json_data(event){yield Ok(event);}
            },
            Ok(_)=>{},
            Err(broadcast::error::RecvError::Lagged(_))=>yield Ok(Event::default().event("resync").data("{}")),
            Err(broadcast::error::RecvError::Closed)=>break,
        }}
    };
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}
pub(super) async fn ai_connections(State(state): State<Arc<AppState>>) -> AppResult<Json<Value>> {
    Ok(Json(state.ai.public_connections().await?))
}
pub(super) async fn save_ai_connection(
    State(state): State<Arc<AppState>>,
    Json(input): Json<crate::features::providers::connections::ConnectionInput>,
) -> AppResult<Json<Value>> {
    state.ai.save_connection(input).await?;
    Ok(Json(json!({"ok":true})))
}
pub(super) async fn delete_ai_connection(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    state.ai.delete_connection(&id).await?;
    Ok(Json(json!({"ok":true})))
}
pub(super) async fn mcp_servers(State(state): State<Arc<AppState>>) -> AppResult<Json<Value>> {
    Ok(Json(state.mcp.list().await?))
}
pub(super) async fn skills_list(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(state.agents.skills().list().await?)))
}
pub(super) async fn save_skill(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(_auth): Extension<AuthContext>,
    Json(input): Json<crate::features::agents::skill_service::ManagedSkillInput>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        state.agents.skills().save(&project, input).await?
    )))
}
#[derive(Deserialize)]
pub(super) struct SkillDecision {
    approve: bool,
}
pub(super) async fn decide_skill(
    State(state): State<Arc<AppState>>,
    Path((project, skill)): Path<(String, String)>,
    Extension(_auth): Extension<AuthContext>,
    Json(input): Json<SkillDecision>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        state.agents.skills().decide(&skill, input.approve).await?
    )))
}
#[derive(Deserialize)]
pub(super) struct SkillArchive {
    archived: bool,
}
pub(super) async fn archive_skill(
    State(state): State<Arc<AppState>>,
    Path((project, skill)): Path<(String, String)>,
    Extension(_auth): Extension<AuthContext>,
    Json(input): Json<SkillArchive>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        state
            .agents
            .skills()
            .archive(&skill, input.archived)
            .await?
    )))
}
pub(super) async fn remove_skill(
    State(state): State<Arc<AppState>>,
    Path((project, skill)): Path<(String, String)>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    state.agents.skills().remove(&skill).await?;
    Ok(Json(json!({"ok":true})))
}
pub(super) async fn skill_versions(
    State(state): State<Arc<AppState>>,
    Path((project, skill)): Path<(String, String)>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(state.agents.skills().versions(&skill).await?)))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SkillRestore {
    version_id: i64,
}
pub(super) async fn restore_skill(
    State(state): State<Arc<AppState>>,
    Path((project, skill)): Path<(String, String)>,
    Extension(_auth): Extension<AuthContext>,
    Json(input): Json<SkillRestore>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        state
            .agents
            .skills()
            .restore(&skill, input.version_id)
            .await?
    )))
}
pub(super) async fn local_skills(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    let root = state.store.project(&project).await?.root;
    Ok(Json(json!(crate::features::agents::skills::local(
        std::path::Path::new(&root)
    ))))
}
pub(super) async fn suggested_skills(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(_auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    state.store.project(&project).await?;
    Ok(Json(json!(
        crate::features::agents::skill_catalog::suggested_skills()
    )))
}
#[derive(Deserialize)]
pub(super) struct SkillLink {
    source: String,
    #[serde(default)]
    agents: Vec<String>,
}
pub(super) async fn link_skill(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Extension(_auth): Extension<AuthContext>,
    Json(input): Json<SkillLink>,
) -> AppResult<Json<Value>> {
    let root = state.store.project(&project).await?.root;
    Ok(Json(json!(
        state
            .agents
            .skills()
            .link(
                &project,
                std::path::Path::new(&root),
                &input.source,
                input.agents
            )
            .await?
    )))
}
pub(super) async fn save_mcp_server(
    State(state): State<Arc<AppState>>,
    Json(input): Json<crate::features::integrations::mcp::Server>,
) -> AppResult<Json<Value>> {
    let server = state.mcp.save(input).await?;
    Ok(Json(json!({"ok":true,"id":server.id})))
}
pub(super) async fn test_mcp_server(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    Ok(Json(state.mcp.test(&id).await?))
}
pub(super) async fn delete_mcp_server(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    state.mcp.delete(&id).await?;
    Ok(Json(json!({"ok":true})))
}

pub(super) async fn agent_memories(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<Value>> {
    let agent_id = query
        .get("agentId")
        .map(String::as_str)
        .ok_or_else(|| bad_request("agentId is required"))?;
    let memories =
        crate::features::agents::memory::list(&state.store, auth.user.id, &project_id, agent_id)
            .await?;
    Ok(Json(json!({ "memories": memories.iter().map(|m| json!({
        "id": m.id,
        "text": m.text,
        "origin": m.origin,
        "inclusion": m.inclusion,
        "userControlled": m.user_controlled,
        "updatedAt": m.updated_at,
    })).collect::<Vec<_>>() })))
}

#[derive(Deserialize)]
pub(super) struct MemoryInclusionInput {
    inclusion: String,
}

pub(super) async fn set_agent_memory_inclusion(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path((project_id, memory_id)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
    Json(input): Json<MemoryInclusionInput>,
) -> AppResult<Json<Value>> {
    let agent_id = query
        .get("agentId")
        .map(String::as_str)
        .ok_or_else(|| bad_request("agentId is required"))?;
    crate::features::agents::memory::set_user_inclusion(
        &state.store,
        auth.user.id,
        &project_id,
        agent_id,
        &memory_id,
        &input.inclusion,
    )
    .await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub(super) struct PinInput {
    chat_id: String,
    pinned: bool,
}

pub(super) async fn set_message_pin(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path((project_id, message_id)): Path<(String, String)>,
    Json(input): Json<PinInput>,
) -> AppResult<Json<Value>> {
    if input.pinned {
        crate::features::agents::thread_state::pin_message(
            &state.store,
            auth.user.id,
            &project_id,
            &input.chat_id,
            &message_id,
            "user",
        )
        .await?;
    } else {
        crate::features::agents::thread_state::unpin_message(
            &state.store,
            auth.user.id,
            &project_id,
            &input.chat_id,
            &message_id,
            "user",
        )
        .await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// Files actually created, edited or produced by one agent or one conversation.
/// Derived from recorded tool calls and agent artifacts, not a global file list.
pub(super) async fn scoped_files(
    State(state): State<Arc<AppState>>,
    Path(project): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> AppResult<Json<Value>> {
    let agent_id = query.get("agentId").map(String::as_str).unwrap_or("");
    let chat_id = query.get("chatId").map(String::as_str).unwrap_or("");
    if agent_id.is_empty() && chat_id.is_empty() {
        return Err(bad_request("agentId or chatId is required"));
    }
    let rows = sqlx::query(
        "SELECT json_extract(t.arguments,'$.path') AS path, t.name AS action, t.created_at AS created_at          FROM agent_tool_calls t JOIN agent_runs r ON r.id=t.run_id          WHERE r.project_id=$1 AND t.name IN ('write_file','edit_file','delete_file')            AND ($2='' OR r.agent_id=$2) AND ($3='' OR r.chat_id=$3)          ORDER BY t.created_at DESC LIMIT 300",
    )
    .bind(&project).bind(agent_id).bind(chat_id)
    .fetch_all(state.store.pool()).await?;
    let mut files: Vec<Value> = rows
        .iter()
        .filter_map(|row| {
            let path: String = row.get::<String, _>("path");
            if path.is_empty() {
                return None;
            }
            Some(json!({
                "path": path,
                "source": row.get::<String,_>("action"),
                "createdAt": row.get::<i64,_>("created_at"),
            }))
        })
        .collect();
    let artifacts = sqlx::query(
        "SELECT a.name,a.path,a.created_at FROM agent_artifacts a JOIN agent_runs r ON r.id=a.run_id          WHERE a.project_id=$1 AND ($2='' OR r.agent_id=$2) AND ($3='' OR r.chat_id=$3)          ORDER BY a.created_at DESC LIMIT 300",
    )
    .bind(&project).bind(agent_id).bind(chat_id)
    .fetch_all(state.store.pool()).await?;
    for row in artifacts.iter() {
        files.push(json!({
            "path": row.get::<String,_>("path"),
            "source": "artifact:".to_owned() + &row.get::<String,_>("name"),
            "createdAt": row.get::<i64,_>("created_at"),
        }));
    }
    files.sort_by(|a, b| {
        b["createdAt"]
            .as_i64()
            .unwrap_or(0)
            .cmp(&a["createdAt"].as_i64().unwrap_or(0))
    });
    Ok(Json(json!({"files": files})))
}

#[derive(Deserialize)]
pub(super) struct SkillAgentInput {
    agent_id: String,
    enabled: bool,
}

pub(super) async fn set_skill_agent(
    State(state): State<Arc<AppState>>,
    Path((project, skill)): Path<(String, String)>,
    Json(input): Json<SkillAgentInput>,
) -> AppResult<Json<Value>> {
    let _ = project;
    let updated = state
        .agents
        .skills()
        .set_agent(&skill, &input.agent_id, input.enabled)
        .await?;
    Ok(Json(json!({"id": updated.id, "agents": updated.agents})))
}
