use super::*;

#[derive(Debug, Deserialize, Default)]
pub(super) struct CreateTerminalInput {
    #[serde(default)]
    shell: Option<String>,
}

pub(super) async fn create_terminal(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(project_id): Path<String>,
    Json(input): Json<CreateTerminalInput>,
) -> AppResult<Response> {
    let project = state.store.project(&project_id).await?;
    let _ = auth;
    let session = state.terminals.create(
        &project_id,
        FsPath::new(&project.root),
        input.shell.as_deref(),
    )?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": session.id, "projectId": project_id, "shell": session.shell })),
    )
        .into_response())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SetActiveTerminalInput {
    terminal_id: String,
}

pub(super) async fn set_active_terminal(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
    Json(input): Json<SetActiveTerminalInput>,
) -> AppResult<Json<Value>> {
    state.store.project(&project_id).await?;
    state
        .terminals
        .set_active(&project_id, input.terminal_id.trim())?;
    Ok(Json(json!({ "ok": true })))
}

/// The terminal the agent drives. Created on demand so the UI can attach its
/// WebSocket before the first command is sent.
pub(super) async fn agent_terminal_info(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
) -> AppResult<Json<Value>> {
    let project = state.store.project(&project_id).await?;
    let session = state
        .terminals
        .agent_session(&project_id, FsPath::new(&project.root))?;
    Ok(Json(json!({
        "id": session.id,
        "projectId": project_id,
        "shell": session.shell,
    })))
}

pub(super) async fn list_terminals(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
) -> Json<Value> {
    Json(json!({
        "terminals": state.terminals.list_project(&project_id),
        "activeId": state.terminals.active_id(&project_id),
    }))
}

pub(super) async fn terminal_shells() -> Json<Value> {
    Json(json!({ "shells": crate::terminal::available_shells() }))
}

pub(super) async fn close_terminal(
    State(state): State<Arc<AppState>>,
    Path(terminal_id): Path<String>,
) -> AppResult<Json<Value>> {
    let closed = state.terminals.close_session(&terminal_id);
    Ok(Json(json!({ "ok": true, "closed": closed })))
}

pub(super) async fn close_terminals(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
) -> Json<Value> {
    let closed = state.terminals.close_project(&project_id);
    Json(json!({ "ok": true, "closed": closed }))
}

pub(super) async fn close_project(
    State(state): State<Arc<AppState>>,
    Path(project_id): Path<String>,
) -> AppResult<Json<Value>> {
    let project = state.store.project(&project_id).await?;
    state.agents.cancel_project(None, &project_id, None).await?;
    let terminals = state.terminals.close_project(&project_id);
    state.browser.close_project(&project_id).await;
    let root = project.root.clone();
    let cleanup = tokio::task::spawn_blocking(move || {
        crate::processes::terminate_project_processes(FsPath::new(&root))
    })
    .await
    .map_err(|error| crate::errors::internal(error.to_string()))?;
    Ok(Json(json!({
        "ok": true,
        "terminals": terminals,
        "processes": cleanup.terminated,
        "failed": cleanup.failed,
    })))
}

pub(super) async fn terminal_ws(
    State(state): State<Arc<AppState>>,
    Path(terminal_id): Path<String>,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(session) = state.terminals.get(&terminal_id) else {
        return AppError::NotFound.into_response();
    };
    ws.on_upgrade(move |socket| terminal_socket(socket, session))
}

pub(super) async fn terminal_socket(
    mut socket: WebSocket,
    session: Arc<crate::terminal::TerminalSession>,
) {
    let Ok((initial, mut output, closed)) = session.subscribe() else {
        return;
    };
    if !initial.is_empty() && socket.send(Message::Binary(initial.into())).await.is_err() {
        return;
    }
    let mut heartbeat = tokio::time::interval(Duration::from_secs(2));
    let mut last_client = tokio::time::Instant::now();
    loop {
        tokio::select! {
            incoming = socket.recv() => {
                last_client = tokio::time::Instant::now();
                match incoming {
                    Some(Ok(Message::Binary(data))) => {
                        session.user_input(&data);
                        if session.write(&data).is_err() { break; }
                    }
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(value) = serde_json::from_str::<Value>(&text) {
                            match value.get("type").and_then(Value::as_str) {
                                Some("resize") => {
                                    let cols = value.get("cols").and_then(Value::as_u64).unwrap_or(0) as u16;
                                    let rows = value.get("rows").and_then(Value::as_u64).unwrap_or(0) as u16;
                                    let _ = session.resize(cols, rows);
                                }
                                // Liveness probe from the browser: a socket that
                                // goes silent (backgrounded tab, network switch)
                                // is detected client-side once pongs stop.
                                Some("ping") => {
                                    if socket.send(Message::Text(r#"{"type":"pong"}"#.into())).await.is_err() {
                                        break;
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
            data = output.recv() => {
                match data {
                    Ok(data) => {
                        if socket.send(Message::Binary(data.into())).await.is_err() { break; }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = heartbeat.tick() => {
                if closed.load(std::sync::atomic::Ordering::SeqCst)
                    || last_client.elapsed() > Duration::from_secs(90)
                {
                    break;
                }
            }
        }
    }
}
