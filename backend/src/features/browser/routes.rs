use super::*;
use crate::browser::BrowserSession;

/// A pending handoff belongs to the channel where the bot requested it.
async fn check_handoff_access(state: &AppState, bot: &str, user: i64) -> AppResult<()> {
    let blocked: bool = sqlx::query_scalar(
        "SELECT EXISTS(
        SELECT 1 FROM room_messages m WHERE m.author_id=$1 AND m.kind='browser_request'
        AND NOT EXISTS (SELECT 1 FROM room_members rm JOIN principals p ON p.id=rm.principal_id
                        WHERE rm.room_id=m.room_id AND p.user_id=$2))",
    )
    .bind(bot)
    .bind(user)
    .fetch_one(state.store.pool())
    .await?;
    if blocked {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

/// The bot's own persistent browser, watched from the room.
pub(super) async fn bot_browser_info(
    State(state): State<Arc<AppState>>,
    Path((project_id, agent_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
) -> AppResult<Json<Value>> {
    check_handoff_access(&state, &agent_id, auth.user.id).await?;
    let key = format!("bot-{agent_id}");
    let session = browser_session(&state, &project_id, &key).await?;
    Ok(Json(session_info(
        &session,
        &project_id,
        &format!("/api/projects/{project_id}/bots/{agent_id}/browser/ws"),
    )))
}

pub(super) async fn bot_browser_ws(
    State(state): State<Arc<AppState>>,
    Path((project_id, agent_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    ws: WebSocketUpgrade,
) -> Response {
    let key = format!("bot-{agent_id}");
    let session = match browser_session(&state, &project_id, &key).await {
        Ok(session) => session,
        Err(error) => return error.into_response(),
    };
    let access = session.access_changed.subscribe();
    if let Err(error) = check_handoff_access(&state, &agent_id, auth.user.id).await {
        return error.into_response();
    }
    session
        .clients
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    ws.on_upgrade(move |socket| browser_socket(socket, session, access))
}

async fn browser_session(
    state: &Arc<AppState>,
    project_id: &str,
    key: &str,
) -> AppResult<Arc<BrowserSession>> {
    let project = state.store.project(project_id).await?;
    state.browser.session(key, FsPath::new(&project.root)).await
}

fn session_info(session: &BrowserSession, project_id: &str, ws_url: &str) -> Value {
    let info = session.info();
    json!({
        "id": info.id,
        "projectId": project_id,
        "pageUrl": info.page_url,
        "wsUrl": ws_url,
        "takeover": session.is_takeover(),
    })
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TakeoverInput {
    active: bool,
}

pub(super) async fn bot_browser_takeover(
    State(state): State<Arc<AppState>>,
    Path((project_id, agent_id)): Path<(String, String)>,
    Extension(auth): Extension<AuthContext>,
    Json(input): Json<TakeoverInput>,
) -> AppResult<Json<Value>> {
    check_handoff_access(&state, &agent_id, auth.user.id).await?;
    let key = format!("bot-{agent_id}");
    let session = browser_session(&state, &project_id, &key).await?;
    if state.store.browser_help_pending(&agent_id).await? {
        return Err(crate::errors::bad_request(
            "Responda ao pedido de controle no chat.",
        ));
    }
    session.set_takeover(input.active);
    Ok(Json(json!({ "active": input.active })))
}

async fn browser_socket(
    mut socket: WebSocket,
    session: Arc<BrowserSession>,
    mut access: tokio::sync::watch::Receiver<()>,
) {
    if let Err(error) = session.start_streaming().await {
        let message = json!({ "type": "error", "message": error }).to_string();
        let _ = socket.send(Message::Text(message.into())).await;
    }
    let mut frames = session.subscribe();
    frames.mark_changed();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(2));
    let mut last_client = Instant::now();
    loop {
        tokio::select! {
            _ = access.changed() => break,
            changed = frames.changed() => {
                if changed.is_err() {
                    break;
                }
                let frame = frames.borrow_and_update().clone();
                if let Some(frame) = frame {
                    let Ok(message) = serde_json::to_string(frame.as_ref()) else { break };
                    if socket.send(Message::Text(message.into())).await.is_err() {
                        break;
                    }
                }
            }
            incoming = socket.recv() => {
                last_client = Instant::now();
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if handle_client_message(&session, &text).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
            _ = heartbeat.tick() => {
                if last_client.elapsed() > Duration::from_secs(90) {
                    break;
                }
            }
        }
    }
    finish_client(&session).await;
}

async fn handle_client_message(session: &Arc<BrowserSession>, text: &str) -> Result<(), ()> {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return Ok(());
    };
    match value["type"].as_str().unwrap_or("") {
        "ping" => Ok(()),
        "mouse" => {
            let event = value["event"].as_str().unwrap_or("click");
            let x = value["x"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * 1280.0;
            let y = value["y"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * 800.0;
            let session = session.clone();
            let event = event.to_string();
            let delta_y = value["deltaY"].as_f64().unwrap_or(0.0);
            tokio::spawn(async move {
                let _ = match event.as_str() {
                    "move" => session.mouse_move(x, y).await,
                    "wheel" => session.scroll(x, y, delta_y).await,
                    _ => session.mouse_click(x, y).await,
                };
            });
            Ok(())
        }
        "text" => {
            let text = value["text"].as_str().unwrap_or("").to_string();
            if text.is_empty() {
                return Ok(());
            }
            let session = session.clone();
            tokio::spawn(async move {
                let _ = session.type_text(&text, None).await;
            });
            Ok(())
        }
        "key" => {
            let key = value["key"].as_str().unwrap_or("Enter").to_string();
            let session = session.clone();
            tokio::spawn(async move {
                let _ = session.press(&key).await;
            });
            Ok(())
        }
        "navigate" => {
            let url = value["url"].as_str().unwrap_or("").to_string();
            if url.is_empty() {
                return Ok(());
            }
            let session = session.clone();
            tokio::spawn(async move {
                let _ = session.open(&url).await;
            });
            Ok(())
        }
        "reload" => {
            let session = session.clone();
            tokio::spawn(async move {
                let _ = session.reload().await;
            });
            Ok(())
        }
        "back" | "forward" => {
            let direction = value["type"].as_str().unwrap_or("back").to_string();
            let session = session.clone();
            tokio::spawn(async move {
                let _ = session.history(&direction).await;
            });
            Ok(())
        }
        _ => Ok(()),
    }
}

async fn finish_client(session: &Arc<BrowserSession>) {
    let remaining = session
        .clients
        .fetch_sub(1, std::sync::atomic::Ordering::SeqCst)
        .saturating_sub(1);
    if remaining == 0 {
        session.stop_streaming().await;
    }
}
