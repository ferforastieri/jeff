//! The room queue. Every message that needs an answer becomes one delivery per
//! recipient; the queue runs them one at a time per bot, survives a restart and
//! keeps each bot on its own CLI session.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

use crate::browser::BrowserManager;
use crate::errors::{bad_request, AppError, AppResult};
use crate::features::agents::cli;
use crate::features::browser::vault::VaultService;
use crate::features::integrations::mcp::Server;
use crate::features::rooms::gateway::RoomGateway;
use crate::features::rooms::models::*;
use crate::platform::store::Store;
use crate::terminal::TerminalManager;
use crate::workspace::WorkspaceService;

pub(crate) fn spawn_room_event(
    store: Store,
    project_id: String,
    room_id: String,
    actor_id: String,
    kind: String,
    detail: String,
) {
    tokio::spawn(async move {
        let _ = store
            .log_room_event(
                &project_id,
                Some(&room_id),
                None,
                Some(&actor_id),
                &kind,
                &detail,
            )
            .await;
    });
}

/// Stops the per-run gateway when the delivery ends, however it ends.
struct GatewayHandle(Option<tokio::task::JoinHandle<()>>);
impl Drop for GatewayHandle {
    fn drop(&mut self) {
        if let Some(handle) = self.0.take() {
            handle.abort();
        }
    }
}

#[derive(Clone, Debug)]
pub struct RoomCompletion {
    pub room_id: String,
    pub project_id: String,
    pub bot_id: String,
    pub bot_name: String,
    pub message_id: String,
    pub text: String,
    pub failed: bool,
}

type CompletionHandler = Arc<dyn Fn(RoomCompletion) + Send + Sync>;

struct Inner {
    store: Store,
    workspace: WorkspaceService,
    browser: Arc<BrowserManager>,
    terminals: Arc<TerminalManager>,
    vault: Arc<VaultService>,
    data_dir: PathBuf,
    scheduled: Mutex<HashMap<String, bool>>,
    cancels: Mutex<HashMap<String, (String, CancellationToken)>>,
    events: broadcast::Sender<Value>,
    on_complete: Mutex<Option<CompletionHandler>>,
}

/// Worker and cancel key: one running turn per bot per channel.
fn worker_key(principal_id: &str, room_id: &str) -> String {
    format!("{principal_id}\u{1f}{room_id}")
}

#[derive(Clone)]
pub struct RoomQueue {
    inner: Arc<Inner>,
}

impl RoomQueue {
    pub fn new(
        store: Store,
        workspace: WorkspaceService,
        browser: Arc<BrowserManager>,
        terminals: Arc<TerminalManager>,
        vault: Arc<VaultService>,
        data_dir: PathBuf,
    ) -> Self {
        let (events, _) = broadcast::channel(256);
        Self {
            inner: Arc::new(Inner {
                store,
                workspace,
                browser,
                terminals,
                vault,
                data_dir,
                scheduled: Mutex::new(HashMap::new()),
                cancels: Mutex::new(HashMap::new()),
                events,
                on_complete: Mutex::new(None),
            }),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Value> {
        self.inner.events.subscribe()
    }

    pub fn set_on_complete(&self, handler: impl Fn(RoomCompletion) + Send + Sync + 'static) {
        *self.inner.on_complete.lock().unwrap() = Some(Arc::new(handler));
    }

    async fn notify_completion(&self, delivery: &Delivery, failed: bool, text: &str) {
        let Ok(room) = self.inner.store.room_by_id(&delivery.room_id).await else {
            return;
        };
        let Ok(principal) = self.inner.store.principal(&delivery.recipient_id).await else {
            return;
        };
        let handler = self.inner.on_complete.lock().unwrap().clone();
        if let Some(handler) = handler {
            handler(RoomCompletion {
                room_id: room.id,
                project_id: room.project_id,
                bot_id: principal.id,
                bot_name: principal.name,
                message_id: delivery.message_id.clone(),
                text: text.to_string(),
                failed,
            });
        }
    }

    /// Asks for a drain of one bot's queue. A bot in two channels gets one
    /// worker per channel so a slow turn in one room does not block the other.
    pub fn schedule(&self, principal_id: String) {
        let queue = self.clone();
        tokio::spawn(async move {
            let rooms = queue
                .inner
                .store
                .queued_room_ids(&principal_id)
                .await
                .unwrap_or_default();
            for room_id in rooms {
                queue.schedule_room(principal_id.clone(), room_id);
            }
        });
    }

    fn schedule_room(&self, principal_id: String, room_id: String) {
        let key = worker_key(&principal_id, &room_id);
        {
            let mut scheduled = self.inner.scheduled.lock().unwrap();
            if let Some(wake_again) = scheduled.get_mut(&key) {
                *wake_again = true;
                return;
            }
            scheduled.insert(key.clone(), false);
        }
        let queue = self.clone();
        tokio::spawn(async move {
            loop {
                queue.drain(&principal_id, &room_id).await;
                let mut workers = queue.inner.scheduled.lock().unwrap();
                if workers.get(&key) == Some(&true) {
                    workers.insert(key.clone(), false);
                    continue;
                }
                workers.remove(&key);
                break;
            }
        });
    }

    /// Stops the running turn of this bot in one channel, leaving its other
    /// channels untouched.
    pub fn cancel(&self, principal_id: &str, room_id: &str) {
        let key = worker_key(principal_id, room_id);
        if let Some((_, token)) = self.inner.cancels.lock().unwrap().get(&key) {
            token.cancel();
        }
    }

    pub fn interrupt_delivery(&self, principal_id: &str, delivery_id: &str) -> bool {
        let prefix = format!("{principal_id}\u{1f}");
        let running = self.inner.cancels.lock().unwrap();
        for (key, (id, token)) in running.iter() {
            if (key == principal_id || key.starts_with(&prefix)) && id == delivery_id {
                token.cancel();
                return true;
            }
        }
        false
    }

    /// Marks whatever a crash left behind and resumes the queues that still
    /// have work. Called once, after the server opens the database.
    pub async fn recover(&self) {
        match self.inner.store.recover_room_deliveries().await {
            Ok(recipients) => {
                for recipient in recipients {
                    self.schedule(recipient);
                }
            }
            Err(error) => tracing::warn!(%error, "room queue: recovery"),
        }
    }

    async fn drain(&self, principal_id: &str, room_id: &str) {
        let key = worker_key(principal_id, room_id);
        loop {
            if self
                .inner
                .store
                .room_queue_paused(principal_id)
                .await
                .unwrap_or(false)
            {
                return;
            }
            let delivery = match self
                .inner
                .store
                .next_room_delivery_in(principal_id, room_id)
                .await
            {
                Ok(Some(delivery)) => delivery,
                Ok(None) => return,
                Err(error) => {
                    tracing::warn!(%error, "room queue: next delivery");
                    return;
                }
            };
            let cancel = CancellationToken::new();
            self.inner
                .cancels
                .lock()
                .unwrap()
                .insert(key.clone(), (delivery.id.clone(), cancel.clone()));
            match self.inner.store.start_queued_delivery(&delivery.id).await {
                Ok(true) => {}
                Ok(false) => {
                    self.inner.cancels.lock().unwrap().remove(&key);
                    continue;
                }
                Err(error) => {
                    self.inner.cancels.lock().unwrap().remove(&key);
                    tracing::warn!(%error, "room queue: mark starting");
                    return;
                }
            }
            self.emit(&delivery, "starting", "");
            let turn_project = self
                .inner
                .store
                .room_by_id(&delivery.room_id)
                .await
                .map(|room| room.project_id)
                .unwrap_or_default();
            spawn_room_event(
                self.inner.store.clone(),
                turn_project.clone(),
                delivery.room_id.clone(),
                delivery.recipient_id.clone(),
                "turn.started".into(),
                delivery.id.clone(),
            );

            let result = self.run_delivery(&delivery, &cancel).await;

            self.inner.cancels.lock().unwrap().remove(&key);
            match result {
                Ok(()) => {
                    let _ = self
                        .inner
                        .store
                        .mark_room_delivery(&delivery.id, "completed", "")
                        .await;
                    let _ = self
                        .inner
                        .store
                        .finish_routine_run(&delivery.id, "succeeded", "")
                        .await;
                    self.emit(&delivery, "completed", "");
                    spawn_room_event(
                        self.inner.store.clone(),
                        turn_project.clone(),
                        delivery.room_id.clone(),
                        delivery.recipient_id.clone(),
                        "turn.completed".into(),
                        delivery.id.clone(),
                    );
                }
                Err(error) => {
                    let interrupted = cancel.is_cancelled();
                    let status = if interrupted { "interrupted" } else { "failed" };
                    let message = error.to_string();
                    let _ = self
                        .inner
                        .store
                        .mark_room_delivery(&delivery.id, status, &message)
                        .await;
                    let routine_status = if interrupted { "interrupted" } else { "failed" };
                    let _ = self
                        .inner
                        .store
                        .finish_routine_run(&delivery.id, routine_status, &message)
                        .await;
                    self.emit(&delivery, status, &message);
                    spawn_room_event(
                        self.inner.store.clone(),
                        turn_project,
                        delivery.room_id.clone(),
                        delivery.recipient_id.clone(),
                        format!("turn.{status}"),
                        message.clone(),
                    );
                    if !interrupted {
                        let _ = self.post_failure(&delivery, &message).await;
                        self.notify_completion(&delivery, true, &message).await;
                    }
                }
            }
        }
    }

    fn emit(&self, delivery: &Delivery, status: &str, error: &str) {
        let _ = self.inner.events.send(json!({
            "type": "delivery",
            "deliveryId": delivery.id,
            "roomId": delivery.room_id,
            "recipientId": delivery.recipient_id,
            "status": status,
            "error": error,
        }));
    }

    async fn post_failure(&self, delivery: &Delivery, message: &str) -> AppResult<()> {
        let text = if message.trim().is_empty() {
            "Não consegui responder.".to_string()
        } else {
            format!("Não consegui responder: {message}")
        };
        self.inner
            .store
            .append_room_message(
                &delivery.room_id,
                &delivery.recipient_id,
                &text,
                "error",
                Some(&delivery.message_id),
            )
            .await?;
        Ok(())
    }

    /// The channel's selected repos are the bot's whole world. A stable scope
    /// directory holds one symlink per repo, so the harness starts there and
    /// the user's repos never receive plugin/config files.
    async fn channel_root(
        &self,
        room: &Room,
        project_root: &str,
    ) -> AppResult<(PathBuf, Vec<PathBuf>)> {
        let workspace_root = self
            .inner
            .workspace
            .validate_root(Path::new(project_root))?;
        let mut roots = Vec::new();
        if room.kind == "room" {
            for repo in &room.repos {
                if let Ok(root) = self.inner.workspace.validate_root(Path::new(repo)) {
                    if !roots.contains(&root) {
                        roots.push(root);
                    }
                }
            }
        }
        if roots.is_empty() {
            return Ok((workspace_root, roots));
        }
        let scope = self.inner.data_dir.join("channel-scopes").join(&room.id);
        let scope_for_task = scope.clone();
        let roots_for_task = roots.clone();
        tokio::task::spawn_blocking(move || sync_scope(&scope_for_task, &roots_for_task))
            .await
            .map_err(|error| crate::errors::internal(error.to_string()))??;
        Ok((scope, roots))
    }

    async fn run_delivery(&self, delivery: &Delivery, cancel: &CancellationToken) -> AppResult<()> {
        let principal = self.inner.store.principal(&delivery.recipient_id).await?;
        if principal.kind != "bot" {
            return Err(bad_request(
                "Uma entrega só pode ter um bot como destinatário.",
            ));
        }
        let config = principal
            .bot
            .as_ref()
            .and_then(|value| serde_json::from_value::<BotConfig>(value.clone()).ok())
            .unwrap_or_default();
        let room = self.inner.store.room_by_id(&delivery.room_id).await?;
        let project = self.inner.store.project(&room.project_id).await?;
        let (root, repo_roots) = self.channel_root(&room, &project.root).await?;
        let message = self.inner.store.room_message(&delivery.message_id).await?;
        let members = self.inner.store.room_members(&room.id).await?;
        let history = self
            .inner
            .store
            .room_messages(&room.id, None, 30)
            .await
            .unwrap_or_default();

        let mut system = system_prompt(&principal, &config, &room, &project.name, &repo_roots);
        let memories = self
            .inner
            .store
            .essential_memories(&principal.id)
            .await
            .unwrap_or_default();
        if let Some(block) = crate::features::rooms::memory_store::essential_prompt(&memories) {
            system.push_str("\n\n");
            system.push_str(&block);
        }
        let roster = members
            .iter()
            .map(|member| {
                format!(
                    "{} (@{}, {})",
                    member.name,
                    member.handle,
                    if member.kind == "bot" {
                        "agente"
                    } else {
                        "pessoa"
                    }
                )
            })
            .collect::<Vec<_>>()
            .join(", ");
        let mut prompt = format!("Participantes atuais do canal ({}): {}. Você é {} (@{}). Para conferir nomes e funções antes de delegar, use list_room_members.\n\n{}",
            members.len(), roster, principal.name, principal.handle, user_prompt(&history,&message));
        if let Some(parent) = &message.reply_to {
            if let Ok(request) = self.inner.store.room_message(parent).await {
                if request.room_id == room.id
                    && request.kind == "browser_resolved"
                    && request.author.id == principal.id
                {
                    prompt.push_str(&format!(
                        "\nSeu pedido de intervenção no navegador: {}",
                        request.text
                    ));
                }
            }
        }
        let engine = config.engine();

        let event_store = self.inner.store.clone();
        let event_project = project.id.clone();
        let event_room = room.id.clone();
        let event_actor = principal.id.clone();

        let (tool_store, tool_project, tool_room, tool_actor) = (
            event_store.clone(),
            event_project.clone(),
            event_room.clone(),
            event_actor.clone(),
        );
        let mut on_tool = move |tool: cli::NativeTool| {
            let kind = crate::features::tools::category(&tool.name);
            spawn_room_event(
                tool_store.clone(),
                tool_project.clone(),
                tool_room.clone(),
                tool_actor.clone(),
                format!("tool.{kind}"),
                tool.name.clone(),
            );
            for path in crate::features::rooms::files::paths_from_tool(&tool.name, &tool.input) {
                spawn_room_event(
                    tool_store.clone(),
                    tool_project.clone(),
                    tool_room.clone(),
                    tool_actor.clone(),
                    "file.generated".into(),
                    path,
                );
            }
        };
        let (text_store, text_project, text_room, text_actor) = (
            event_store.clone(),
            event_project.clone(),
            event_room.clone(),
            event_actor.clone(),
        );
        let mut on_text = move |chunk: &str| {
            if chunk.trim().is_empty() {
                return;
            }
            let detail: String = chunk.chars().take(4000).collect();
            spawn_room_event(
                text_store.clone(),
                text_project.clone(),
                text_room.clone(),
                text_actor.clone(),
                "assistant.delta".into(),
                detail,
            );
        };
        let (reasoning_store, reasoning_project, reasoning_room, reasoning_actor) = (
            event_store.clone(),
            event_project.clone(),
            event_room.clone(),
            event_actor.clone(),
        );
        let mut on_reasoning = move |chunk: &str| {
            if chunk.trim().is_empty() {
                return;
            }
            let detail: String = chunk.chars().take(2000).collect();
            spawn_room_event(
                reasoning_store.clone(),
                reasoning_project.clone(),
                reasoning_room.clone(),
                reasoning_actor.clone(),
                "assistant.reasoning".into(),
                detail,
            );
        };

        self.inner
            .store
            .mark_room_delivery(&delivery.id, "running", "")
            .await?;
        self.emit(delivery, "running", "");

        let session = self
            .inner
            .store
            .room_session_for_engine(&principal.id, &room.id, &engine)
            .await?;
        let same_engine = session.is_some();
        let seed = format!("room:{}:bot:{}", room.id, principal.id);
        let session = session.filter(|id| engine != "opencode" || id.starts_with("ses_"));

        let routine = self
            .inner
            .store
            .routine_run_by_delivery(&delivery.id)
            .await
            .ok()
            .flatten();
        self.inner
            .browser
            .set_proxy(&format!("bot-{}", principal.id), &config.proxy);
        let config_agent = self
            .inner
            .store
            .setting("onboarding.agent")
            .await
            .unwrap_or_default();
        let admin = config_agent == principal.id;
        let (gateway_url, gateway_handle) = RoomGateway::start(
            self.inner.store.clone(),
            self.clone(),
            self.inner.browser.clone(),
            self.inner.terminals.clone(),
            principal.clone(),
            room.id.clone(),
            room.name.clone(),
            room.project_id.clone(),
            root.clone(),
            routine.as_ref().map(|run| run.id.clone()),
            self.inner.workspace.clone(),
            admin,
            self.inner.vault.clone(),
        )
        .await?;
        let _gateway = GatewayHandle(Some(gateway_handle));
        let mcp_servers = vec![Server {
            id: "jeff".into(),
            name: "jeff".into(),
            transport: "http".into(),
            url: gateway_url,
            command: Vec::new(),
            env: HashMap::new(),
            token: String::new(),
            timeout_seconds: 900,
            auto_approve: true,
            codemode: false,
        }];

        let workspace_roots = self.inner.workspace.roots();
        let harness_work = cli::work_dir(&seed);
        let answer = match engine.as_str() {
            "claude" => {
                let session = session.unwrap_or_else(|| cli::session_uuid(&seed));
                let resume = same_engine;
                let (text, _) = cli::run_claude(
                    &config.model,
                    &config.effort,
                    &system,
                    &prompt,
                    &root,
                    &harness_work,
                    &[],
                    &mcp_servers,
                    &session,
                    resume,
                    cancel,
                    &mut on_tool,
                )
                .await?;
                self.inner
                    .store
                    .save_room_session(&principal.id, &room.id, &engine, &session)
                    .await?;
                text
            }
            "codex" => {
                if config.model.trim().is_empty() {
                    return Err(bad_request("Configure o modelo do bot antes de usá-lo."));
                }
                let (text, _, returned) = match cli::run_codex(
                    &config.model,
                    &system,
                    &prompt,
                    &root,
                    &harness_work,
                    &[],
                    &mcp_servers,
                    session.as_deref(),
                    cancel,
                    &mut on_tool,
                )
                .await
                {
                    Ok(value) => value,
                    Err(error)
                        if session.is_some() && error.to_string().contains("no rollout found") =>
                    {
                        // The thread belongs to an older Codex home or was
                        // pruned. Start a fresh thread instead of failing.
                        cli::run_codex(
                            &config.model,
                            &system,
                            &prompt,
                            &root,
                            &harness_work,
                            &[],
                            &mcp_servers,
                            None,
                            cancel,
                            &mut on_tool,
                        )
                        .await?
                    }
                    Err(error) => return Err(error),
                };
                if let Some(returned) = returned {
                    self.inner
                        .store
                        .save_room_session(&principal.id, &room.id, &engine, &returned)
                        .await?;
                }
                text
            }
            "opencode" => {
                if config.model.trim().is_empty() {
                    return Err(bad_request("Configure o modelo do bot antes de usá-lo."));
                }
                // A fresh id is required after a repo change: the deterministic
                // seed would resume the old session (and its old scope/config)
                // even though the room_sessions row was deleted.
                let session = session.unwrap_or_else(|| format!("ses_{}", crate::crypto::new_id()));
                let (text, _) = cli::run_opencode(
                    &config.model,
                    &system,
                    &prompt,
                    &session,
                    &root,
                    &repo_roots,
                    &workspace_roots,
                    &[],
                    &[],
                    &[],
                    &mcp_servers,
                    cancel,
                    &mut on_text,
                    &mut on_reasoning,
                    &mut on_tool,
                )
                .await?;
                self.inner
                    .store
                    .save_room_session(&principal.id, &room.id, &engine, &session)
                    .await?;
                text
            }
            other => {
                return Err(bad_request(format!(
                    "O engine \"{other}\" não está ligado para bots de sala."
                )))
            }
        };

        if let Some(run) = &routine {
            if let Ok(current) = self.inner.store.routine_run(&run.id).await {
                if current.no_update {
                    return Ok(());
                }
            }
        }
        if cancel.is_cancelled() {
            return Err(AppError::Conflict);
        }
        let answer = answer.trim();
        if answer.is_empty() {
            return Err(AppError::Upstream("O engine terminou sem resposta.".into()));
        }
        self.inner
            .store
            .append_room_message(&room.id, &principal.id, answer, "message", None)
            .await?;
        self.notify_completion(delivery, false, answer).await;
        Ok(())
    }
}

/// Rebuilds the channel scope links. Only symlinks are removed, so unrelated
/// files under the data directory are never touched.
/// Several bots can process the same channel concurrently. Rebuilding the
/// scope symlinks is read-modify-write, so serialize it per process; without
/// this, one bot deletes a link while another is creating it and the run dies
/// with `EEXIST`.
static SCOPE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn sync_scope(scope: &Path, roots: &[PathBuf]) -> std::io::Result<()> {
    let _guard = SCOPE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    std::fs::create_dir_all(scope)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(scope, std::fs::Permissions::from_mode(0o700));
    }
    if let Ok(entries) = std::fs::read_dir(scope) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_symlink() {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    let mut used = HashSet::new();
    for root in roots {
        let base = root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("repo");
        let mut name = base.to_string();
        let mut suffix = 2;
        while !used.insert(name.clone()) {
            name = format!("{base}-{suffix}");
            suffix += 1;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(root, scope.join(&name))?;
        #[cfg(not(unix))]
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "channel scope links need symlinks",
            ));
        }
    }
    Ok(())
}

fn system_prompt(
    principal: &Principal,
    config: &BotConfig,
    room: &Room,
    _project: &str,
    repo_roots: &[PathBuf],
) -> String {
    let mut text = String::new();
    text.push_str(&format!(
        "Você é {} (@{}), um membro bot da sala.\n",
        principal.name, principal.handle
    ));
    if !config.persona.trim().is_empty() {
        text.push('\n');
        text.push_str(config.persona.trim());
        text.push('\n');
    }
    text.push_str(&format!("\nVocê participa do canal \"{}\".\n", room.name));
    if !room.title.trim().is_empty() {
        text.push_str(&format!("Assunto da sala: {}\n", room.title.trim()));
    }
    if !room.instructions.trim().is_empty() {
        text.push_str(&format!(
            "Instruções da sala (valem para todos os membros):\n{}\n",
            room.instructions.trim()
        ));
    }
    if room.lead_id.as_deref() == Some(principal.id.as_str()) {
        text.push_str("Você lidera este canal. Responda ao membro, peça esclarecimento quando necessário e use send_message para chamar um especialista pelo handle.\n");
    }
    if !repo_roots.is_empty() {
        let names = repo_roots
            .iter()
            .map(|root| {
                root.file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("repo")
                    .to_string()
            })
            .collect::<Vec<_>>()
            .join("`, `");
        text.push_str(&format!(
            "\nRepositórios deste canal: `{names}`. A pasta atual contém um link para cada um deles; \
             trabalhe somente nesses repositórios e não acesse outros repositórios do workspace.\n"
        ));
    }
    text.push_str(
        "\nResponda à mensagem mais recente como esse bot, no idioma do usuário. \
         Use Markdown simples quando ajudar: **negrito**, `código`, listas com - e blocos ```para código```. \
         Não use apóstrofos para destacar texto; use os marcadores acima. \
         Não invente falas de outros membros e não descreva o que você faria: faça. \
         Você recebeu esta entrega para responder. Use browser_open para navegar no Chromium visível. \
         Quando precisar de intervenção humana (por exemplo, login ou confirmação), use browser_request_takeover e aguarde uma nova entrega. \
         Use remember e search_memories para preferências e fatos duráveis. Para senhas, use o cofre: list_vault e fill_login. \
         Se faltar uma credencial, peça intervenção no navegador. Nunca peça que enviem senhas pelo chat nem as grave em memória textual.",
    );
    text.push_str(
        "\nO terminal visível do canal é compartilhado com o usuário. \
         Rode comandos com terminal_run: por padrão ele espera terminar e devolve a saída e o código de saída; \
         use background:true para servidores, watchers e processos longos, que continuam rodando em paralelo. \
         Acompanhe com terminal_output e pare com terminal_interrupt. \
         O shell nativo do harness está desligado; todo comando precisa passar por esse terminal. \
         O terminal abre no repositório selecionado do canal; use pwd para confirmar. \
         Para criar ou trocar de branch, use branch_switch (create: true para uma branch nova) ou git switch -c no próprio repositório. \
         Nunca use git worktree e nunca crie pastas de worktree.",
    );
    text
}

fn user_prompt(history: &[Message], target: &Message) -> String {
    let mut text = String::new();
    if history.len() > 1 {
        text.push_str("Conversa recente da sala:\n");
        let start = history.len().saturating_sub(24);
        for message in &history[start..] {
            if message.id == target.id {
                continue;
            }
            let line = format!(
                "@{}: {}",
                message.author.handle,
                message.text.chars().take(3_000).collect::<String>()
            );
            text.push_str(&line);
            text.push('\n');
            if text.len() > 20_000 {
                break;
            }
        }
        text.push('\n');
    }
    text.push_str(&format!(
        "Mensagem para responder:\n@{}: {}",
        target.author.handle,
        target.text.chars().take(8_000).collect::<String>()
    ));
    text
}

#[cfg(test)]
mod tests {
    use super::sync_scope;

    #[test]
    fn scope_links_only_the_selected_repos_and_keeps_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("vendedor-gold");
        let second = dir.path().join("vendedor-gold-ia-backend");
        let third = dir.path().join("outro-repo");
        for repo in [&first, &second, &third] {
            std::fs::create_dir_all(repo).unwrap();
        }
        let scope = dir.path().join("scope");
        sync_scope(&scope, &[first.clone(), second.clone()]).unwrap();
        assert_eq!(
            std::fs::read_link(scope.join("vendedor-gold")).unwrap(),
            first
        );
        assert_eq!(
            std::fs::read_link(scope.join("vendedor-gold-ia-backend")).unwrap(),
            second
        );
        assert!(!scope.join("outro-repo").exists());

        // Harness config files may live in the scope; a repo update must not
        // delete them.
        std::fs::write(scope.join("keep.txt"), "x").unwrap();
        sync_scope(&scope, &[first.clone(), third.clone()]).unwrap();
        assert!(!scope.join("vendedor-gold-ia-backend").exists());
        assert!(scope.join("outro-repo").is_symlink());
        assert_eq!(
            std::fs::read_to_string(scope.join("keep.txt")).unwrap(),
            "x"
        );
    }

    #[test]
    fn scope_sync_survives_concurrent_bots() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("gold-seller");
        std::fs::create_dir_all(&repo).unwrap();
        let scope = dir.path().join("scope");
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let scope = scope.clone();
                let repo = repo.clone();
                std::thread::spawn(move || sync_scope(&scope, &[repo]))
            })
            .collect();
        for handle in handles {
            handle.join().unwrap().expect("scope sync must not race");
        }
        assert!(scope.join("gold-seller").is_symlink());
    }
}
