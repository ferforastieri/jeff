use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use portable_pty::{CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tokio::sync::broadcast;

use crate::crypto::new_id;
use crate::errors::{AppError, AppResult};

const RING_SIZE: usize = 128 * 1024;
const CAPTURE_LIMIT: usize = 512 * 1024;
const MARKER_PREFIX: &[u8] = b"\x1b]633;";
const MARKER_END: u8 = 0x07;

pub struct TerminalManager {
    sessions: Mutex<HashMap<String, Arc<TerminalSession>>>,
    /// The terminal the user last focused, shared by the agent and the user.
    active: Mutex<HashMap<String, Arc<TerminalSession>>>,
    /// Most recently focused session across all projects, used when a channel
    /// has several repos and the bot must pick the dock the user is watching.
    last_active: Mutex<Option<String>>,
    /// Serializes "find or create the agent terminal" so a concurrent panel
    /// mount and tool call cannot end up with two different PTYs.
    agent_lock: Mutex<()>,
    shell: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub project_id: String,
    pub shell: String,
}

pub struct TerminalSession {
    pub id: String,
    pub project_id: String,
    pub shell: String,
    /// Initial working directory, used to match a channel's repo.
    pub cwd: PathBuf,
    /// Per-terminal scratch directory the shell hook reads commands from.
    dir: PathBuf,
    /// True when the shell has the Jeff hook (bash/zsh). Other shells keep the
    /// old fire-and-forget behaviour instead of pretending to be synchronous.
    protocol: bool,
    setup_done: AtomicBool,
    ready: AtomicBool,
    busy: AtomicBool,
    /// One foreground command at a time in the shared PTY.
    command_lock: tokio::sync::Mutex<()>,
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    buffer: Mutex<Vec<u8>>,
    output: broadcast::Sender<Vec<u8>>,
    closed: Arc<AtomicBool>,
}

impl TerminalManager {
    pub fn new(shell: Option<String>) -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            active: Mutex::new(HashMap::new()),
            last_active: Mutex::new(None),
            agent_lock: Mutex::new(()),
            shell: shell.unwrap_or_else(default_shell),
        }
    }

    pub fn create(
        &self,
        project_id: &str,
        cwd: &Path,
        shell: Option<&str>,
    ) -> AppResult<Arc<TerminalSession>> {
        let shell = shell
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| self.shell.clone());
        if shell.contains('/') && !Path::new(&shell).exists() {
            return Err(crate::errors::bad_request("shell not found"));
        }
        let id = new_id();
        let dir = std::env::temp_dir().join(format!("jeff-terminal-{id}"));
        std::fs::create_dir_all(&dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        let kind = shell_kind(&shell);
        let protocol = matches!(kind, "bash" | "zsh");
        let pty_system = portable_pty::native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| AppError::Internal(error.into()))?;
        let mut command = CommandBuilder::new(&shell);
        #[cfg(unix)]
        command.arg("-l");
        if let Some(parent) = cwd.parent() {
            let _ = parent;
        }
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("JEFF_TERMINAL_DIR", dir.as_os_str());
        command.env("JEFF_TERMINAL_ID", &id);
        // Bash only lists ambiguous completions on the second Tab by default.
        // A tiny inputrc makes the first Tab show the options, which is what
        // people expect from a terminal in an IDE.
        let inputrc = std::env::temp_dir().join("jeff-inputrc");
        if !inputrc.exists() {
            let user_inputrc = std::env::var_os("HOME")
                .map(PathBuf::from)
                .map(|home| home.join(".inputrc"))
                .filter(|path| path.exists());
            let include = user_inputrc
                .map(|path| format!("$include {}\n", path.display()))
                .unwrap_or_default();
            let _ = std::fs::write(
                &inputrc,
                format!("{include}set show-all-if-ambiguous on\nset completion-ignore-case on\nset page-completions off\n"),
            );
        }
        command.env("INPUTRC", inputrc.as_os_str());
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| AppError::Internal(error.into()))?;
        drop(pair.slave);
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| AppError::Internal(error.into()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| AppError::Internal(error.into()))?;
        let (output, _) = broadcast::channel(256);
        let session = Arc::new(TerminalSession {
            id,
            project_id: project_id.to_string(),
            shell: shell.clone(),
            cwd: cwd.to_path_buf(),
            dir: dir.clone(),
            protocol,
            setup_done: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            busy: AtomicBool::new(false),
            command_lock: tokio::sync::Mutex::new(()),
            writer: Mutex::new(writer),
            master: Mutex::new(pair.master),
            child: Mutex::new(child),
            buffer: Mutex::new(Vec::new()),
            output,
            closed: Arc::new(AtomicBool::new(false)),
        });
        spawn_reader(session.clone(), reader);
        if protocol {
            let setup = dir.join("setup");
            std::fs::write(&setup, setup_script(kind))?;
            // The shell buffers this until its startup files are done. The
            // script clears the screen, so the hook never becomes user noise.
            let _ = session.write(format!("source {}\n", shell_quote(&setup)).as_bytes());
        }
        self.sessions
            .lock()
            .map_err(|_| crate::errors::internal("terminal lock"))?
            .insert(session.id.clone(), session.clone());
        Ok(session)
    }

    pub fn get(&self, id: &str) -> Option<Arc<TerminalSession>> {
        self.sessions.lock().ok()?.get(id).cloned()
    }

    /// The terminal the user last focused, so the agent runs where they are looking.
    pub fn active_id(&self, project_id: &str) -> Option<String> {
        let mut active = self.active.lock().ok()?;
        let session = active.get(project_id)?.clone();
        if session.closed.load(Ordering::SeqCst) {
            active.remove(project_id);
            None
        } else {
            Some(session.id.clone())
        }
    }

    /// Marks one of the project's terminals as the one the agent drives.
    pub fn set_active(&self, project_id: &str, terminal_id: &str) -> AppResult<()> {
        let session = self.get(terminal_id).ok_or_else(|| AppError::NotFound)?;
        if session.project_id != project_id || session.closed.load(Ordering::SeqCst) {
            return Err(crate::errors::bad_request(
                "Terminal não pertence a este projeto.",
            ));
        }
        self.active
            .lock()
            .map_err(|_| crate::errors::internal("terminal active lock"))?
            .insert(project_id.to_string(), session);
        if let Ok(mut last) = self.last_active.lock() {
            *last = Some(terminal_id.to_string());
        }
        Ok(())
    }

    /// The user may have switched the dock to another repo of the same
    /// channel. Prefer that live terminal over creating a second one.
    pub fn active_for_cwds(&self, roots: &[PathBuf]) -> Option<Arc<TerminalSession>> {
        let active = self.active.lock().ok()?;
        let matches = |session: &&Arc<TerminalSession>| {
            !session.closed.load(Ordering::SeqCst)
                && roots.iter().any(|root| session.cwd.starts_with(root))
        };
        if let Some(last) = self.last_active.lock().ok().and_then(|last| last.clone()) {
            if let Some(session) = active.values().find(|session| session.id == last) {
                if matches(&session) {
                    return Some(session.clone());
                }
            }
        }
        active.values().find(matches).cloned()
    }

    fn first_project_session(&self, project_id: &str) -> Option<Arc<TerminalSession>> {
        self.sessions
            .lock()
            .ok()?
            .values()
            .find(|session| {
                session.project_id == project_id && !session.closed.load(Ordering::SeqCst)
            })
            .cloned()
    }

    /// Returns the terminal the user is watching, creating one on first use.
    /// The user attaches a WebSocket to the same session, so every command the
    /// agent runs and all of its output are visible live.
    pub fn agent_session(&self, project_id: &str, cwd: &Path) -> AppResult<Arc<TerminalSession>> {
        let _guard = self
            .agent_lock
            .lock()
            .map_err(|_| crate::errors::internal("terminal agent lock"))?;
        // Take the guard out of the `if let` scrutinee: in edition 2021 its
        // temporary would live through the body and deadlock the cleanup below.
        let active = self
            .active
            .lock()
            .map_err(|_| crate::errors::internal("terminal active lock"))?
            .get(project_id)
            .cloned();
        if let Some(session) = active {
            if !session.closed.load(Ordering::SeqCst) {
                return Ok(session);
            }
            self.active
                .lock()
                .map_err(|_| crate::errors::internal("terminal active lock"))?
                .remove(project_id);
        }
        if let Some(session) = self.first_project_session(project_id) {
            self.set_active(project_id, &session.id)?;
            return Ok(session);
        }
        let session = self.create(project_id, cwd, None)?;
        self.set_active(project_id, &session.id)?;
        Ok(session)
    }

    /// Runs a command in the visible terminal. Foreground calls wait for the
    /// shell hook to report the exit code; background calls start a detached
    /// job and return immediately. Both share the same PTY the user sees.
    pub async fn agent_run(
        &self,
        project_id: &str,
        cwd: &Path,
        command: &str,
        background: bool,
        timeout_ms: Option<u64>,
    ) -> AppResult<serde_json::Value> {
        let session = self.agent_session(project_id, cwd)?;
        if !session.protocol {
            return self.legacy_run(&session, command, background);
        }
        let _guard = session.command_lock.lock().await;
        if session.busy.load(Ordering::SeqCst)
            && !wait_idle(&session, Duration::from_millis(1_500)).await
        {
            return Ok(serde_json::json!({
                "ok": false,
                "busy": true,
                "terminalId": session.id,
                "error": "O terminal está ocupado com um comando em andamento. Use terminal_output para ver a saída ou aguarde.",
                "output": clean_output(&session.output_tail(8_000)),
            }));
        }
        if !wait_ready(&session, Duration::from_secs(10)).await {
            return Err(crate::errors::internal(
                "O terminal não ficou pronto; tente novamente.",
            ));
        }
        let token = new_id();
        let dir = &session.dir;
        // Write `cmd` last: the hook treats its presence as "everything ready".
        std::fs::write(dir.join("token"), token.as_bytes())?;
        std::fs::write(
            dir.join("mode"),
            if background {
                b"background"
            } else {
                b"foreground"
            },
        )?;
        std::fs::write(dir.join("cmd"), command.as_bytes())?;
        let mut rx = session.output.subscribe();
        session.busy.store(true, Ordering::SeqCst);
        // Ctrl-X Ctrl-J is bound to __jeff_exec by the shell hook. Readline
        // consumes it, so the user never sees a wrapper line.
        session.write(b"\x18\x0a")?;
        let started = std::time::Instant::now();
        let timeout = Duration::from_millis(timeout_ms.unwrap_or(120_000).clamp(1_000, 600_000));
        let mut capture: Vec<u8> = Vec::new();
        let mut begin: Option<usize> = None;
        let mut truncated = false;
        let begin_marker = format!("\x1b]633;JEFF_BEGIN:{token}\x07");
        let end_prefix = format!("\x1b]633;JEFF_END:{token}:");
        loop {
            let remaining = if background {
                Duration::from_secs(5).saturating_sub(started.elapsed())
            } else {
                timeout.saturating_sub(started.elapsed())
            };
            if remaining.is_zero() {
                if background {
                    return Ok(serde_json::json!({
                        "ok": true,
                        "background": true,
                        "terminalId": session.id,
                        "note": "Comando enviado; confirme a saída com terminal_output.",
                    }));
                }
                let partial = begin.map(|start| &capture[start..]).unwrap_or(&capture);
                return Ok(serde_json::json!({
                    "ok": false,
                    "timedOut": true,
                    "terminalId": session.id,
                    "output": clean_output(tail_bytes(partial, RING_SIZE)),
                    "note": "O comando continua rodando no terminal. Use terminal_output para acompanhar ou terminal_interrupt para parar.",
                }));
            }
            match tokio::time::timeout(remaining, rx.recv()).await {
                Ok(Ok(chunk)) => {
                    capture.extend_from_slice(&chunk);
                    if begin.is_none() {
                        if let Some(pos) = find_subslice(&capture, begin_marker.as_bytes()) {
                            begin = Some(pos + begin_marker.len());
                        }
                    }
                    if let Some(start) = begin {
                        if let Some(rel) = find_subslice(&capture[start..], end_prefix.as_bytes()) {
                            let after = start + rel + end_prefix.len();
                            if let Some(bel) =
                                capture[after..].iter().position(|b| *b == MARKER_END)
                            {
                                let code = String::from_utf8_lossy(&capture[after..after + bel])
                                    .trim()
                                    .parse::<i32>()
                                    .unwrap_or(-1);
                                let raw = &capture[start..start + rel];
                                let output = clean_output(tail_bytes(raw, RING_SIZE));
                                return Ok(serde_json::json!({
                                    "ok": true,
                                    "background": background,
                                    "terminalId": session.id,
                                    "exitCode": code,
                                    "output": output,
                                    "truncated": truncated || raw.len() > RING_SIZE,
                                }));
                            }
                        }
                    }
                    if capture.len() > CAPTURE_LIMIT {
                        truncated = true;
                        let drain = capture.len() - CAPTURE_LIMIT / 2;
                        capture.drain(..drain);
                        if let Some(start) = begin {
                            begin = Some(start.saturating_sub(drain));
                        }
                    }
                }
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
                Ok(Err(broadcast::error::RecvError::Closed)) => break,
                Err(_) => {
                    if background {
                        return Ok(serde_json::json!({
                            "ok": true,
                            "background": true,
                            "terminalId": session.id,
                            "note": "Comando enviado; confirme a saída com terminal_output.",
                        }));
                    }
                    let partial = begin.map(|start| &capture[start..]).unwrap_or(&capture);
                    return Ok(serde_json::json!({
                        "ok": false,
                        "timedOut": true,
                        "terminalId": session.id,
                        "output": clean_output(tail_bytes(partial, RING_SIZE)),
                        "note": "O comando continua rodando no terminal. Use terminal_output para acompanhar ou terminal_interrupt para parar.",
                    }));
                }
            }
        }
        Err(crate::errors::internal("terminal encerrado"))
    }

    /// Old shells without a prompt hook keep working, but without the
    /// synchronous return. The agent reads the output with terminal_output.
    fn legacy_run(
        &self,
        session: &Arc<TerminalSession>,
        command: &str,
        background: bool,
    ) -> AppResult<serde_json::Value> {
        let line = if background {
            format!("{{ {command}; }} </dev/null &\n")
        } else {
            format!("{command}\n")
        };
        session.write(line.as_bytes())?;
        Ok(serde_json::json!({
            "ok": true,
            "background": background,
            "terminalId": session.id,
            "note": "Este shell não tem o gancho de retorno síncrono; use terminal_output para ler a saída.",
        }))
    }

    pub fn agent_output(&self, project_id: &str, tail: usize) -> AppResult<String> {
        let session = self
            .active
            .lock()
            .map_err(|_| crate::errors::internal("terminal active lock"))?
            .get(project_id)
            .cloned()
            .filter(|session| !session.closed.load(Ordering::SeqCst))
            .or_else(|| self.first_project_session(project_id))
            .ok_or_else(|| crate::errors::bad_request("Terminal do agente não iniciado"))?;
        Ok(clean_output(&session.output_tail(tail)))
    }

    /// Sends Ctrl+C to the shared terminal. The prompt hook clears the busy
    /// flag when the shell comes back.
    pub fn agent_interrupt(&self, project_id: &str) -> AppResult<serde_json::Value> {
        let session = self
            .active
            .lock()
            .map_err(|_| crate::errors::internal("terminal active lock"))?
            .get(project_id)
            .cloned()
            .filter(|session| !session.closed.load(Ordering::SeqCst))
            .or_else(|| self.first_project_session(project_id))
            .ok_or_else(|| crate::errors::bad_request("Terminal do agente não iniciado"))?;
        session.write(b"\x03")?;
        Ok(serde_json::json!({"ok": true, "terminalId": session.id}))
    }

    pub fn list_project(&self, project_id: &str) -> Vec<TerminalInfo> {
        let Ok(sessions) = self.sessions.lock() else {
            return Vec::new();
        };
        let mut items = sessions
            .values()
            .filter(|session| session.project_id == project_id)
            .filter(|session| !session.closed.load(Ordering::SeqCst))
            .map(|session| TerminalInfo {
                id: session.id.clone(),
                project_id: session.project_id.clone(),
                shell: session.shell.clone(),
            })
            .collect::<Vec<_>>();
        items.sort_by(|left, right| left.id.cmp(&right.id));
        items
    }

    pub fn close_session(&self, id: &str) -> bool {
        let session = self
            .sessions
            .lock()
            .ok()
            .and_then(|mut sessions| sessions.remove(id));
        if self
            .active
            .lock()
            .map(|mut active| active.retain(|_, item| item.id != id))
            .is_err()
        {
            // The session is still closed below; a poisoned map only means the
            // terminal cannot be reused.
        }
        if let Some(session) = session {
            session.close();
            if let Ok(mut last) = self.last_active.lock() {
                if last.as_deref() == Some(id) {
                    *last = None;
                }
            }
            true
        } else {
            false
        }
    }

    pub fn close_project(&self, project_id: &str) -> usize {
        let sessions: Vec<Arc<TerminalSession>> = self
            .sessions
            .lock()
            .map(|sessions| {
                sessions
                    .values()
                    .filter(|session| session.project_id == project_id)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        for session in &sessions {
            session.close();
        }
        if let Ok(mut map) = self.sessions.lock() {
            map.retain(|_, session| session.project_id != project_id);
        }
        if let Ok(mut map) = self.active.lock() {
            map.remove(project_id);
        }
        if let Ok(mut last) = self.last_active.lock() {
            if last
                .as_deref()
                .is_some_and(|id| sessions.iter().any(|session| session.id == id))
            {
                *last = None;
            }
        }
        sessions.len()
    }

    pub fn close_all(&self) {
        let sessions: Vec<Arc<TerminalSession>> = self
            .sessions
            .lock()
            .map(|sessions| sessions.values().cloned().collect())
            .unwrap_or_default();
        for session in sessions {
            session.close();
        }
        if let Ok(mut map) = self.sessions.lock() {
            map.clear();
        }
        if let Ok(mut map) = self.active.lock() {
            map.clear();
        }
        if let Ok(mut last) = self.last_active.lock() {
            *last = None;
        }
    }
}

impl TerminalSession {
    pub fn write(&self, data: &[u8]) -> AppResult<()> {
        if data.is_empty() {
            return Ok(());
        }
        self.writer
            .lock()
            .map_err(|_| crate::errors::internal("terminal writer"))?
            .write_all(data)?;
        Ok(())
    }

    /// The user is typing in the same PTY. An Enter means a foreground command
    /// may be running, so the agent must wait for the next prompt.
    pub fn user_input(&self, data: &[u8]) {
        if data.iter().any(|byte| *byte == b'\r' || *byte == b'\n') {
            self.busy.store(true, Ordering::SeqCst);
        }
    }

    pub fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        if cols == 0 || rows == 0 {
            return Ok(());
        }
        self.master
            .lock()
            .map_err(|_| crate::errors::internal("terminal master"))?
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| AppError::Internal(error.into()))?;
        Ok(())
    }

    pub fn output_tail(&self, max: usize) -> Vec<u8> {
        let Ok(buffer) = self.buffer.lock() else {
            return Vec::new();
        };
        let start = buffer.len().saturating_sub(max);
        buffer[start..].to_vec()
    }

    pub fn subscribe(&self) -> AppResult<(Vec<u8>, broadcast::Receiver<Vec<u8>>, Arc<AtomicBool>)> {
        let initial = self
            .buffer
            .lock()
            .map_err(|_| crate::errors::internal("terminal buffer"))?
            .clone();
        Ok((initial, self.output.subscribe(), self.closed.clone()))
    }

    pub fn close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Ok(mut child) = self.child.lock() {
            if let Some(pid) = child.process_id() {
                #[cfg(unix)]
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
                #[cfg(windows)]
                {
                    let _ = std::process::Command::new("taskkill")
                        .args(["/T", "/F", "/PID", &pid.to_string()])
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .status();
                }
            }
            let _ = child.kill();
        }
        let _ = self.writer.lock().map(|_| ());
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn spawn_reader(session: Arc<TerminalSession>, mut reader: Box<dyn Read + Send>) {
    thread::spawn(move || {
        let mut buffer = [0u8; 32 * 1024];
        let mut carry = Vec::new();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    let chunk = buffer[..count].to_vec();
                    let markers = scan_markers(&chunk, &mut carry);
                    let mut setup_done = false;
                    let mut prompt = false;
                    for marker in markers {
                        match marker {
                            Marker::Ready => setup_done = true,
                            Marker::Prompt => {
                                prompt = true;
                                session.busy.store(false, Ordering::SeqCst);
                            }
                            Marker::End => session.busy.store(false, Ordering::SeqCst),
                            Marker::Begin => {}
                        }
                    }
                    if setup_done {
                        session.setup_done.store(true, Ordering::SeqCst);
                        // Drop the setup output from the replay buffer but keep
                        // this chunk: it contains the first real prompt.
                        if let Ok(mut stored) = session.buffer.lock() {
                            stored.clear();
                        }
                    }
                    if let Ok(mut stored) = session.buffer.lock() {
                        stored.extend_from_slice(&chunk);
                        if stored.len() > RING_SIZE {
                            let excess = stored.len() - RING_SIZE;
                            stored.drain(..excess);
                        }
                    }
                    if prompt && session.setup_done.load(Ordering::SeqCst) {
                        session.ready.store(true, Ordering::SeqCst);
                    }
                    let _ = session.output.send(chunk);
                }
                Err(_) => break,
            }
        }
        session.closed.store(true, Ordering::SeqCst);
    });
}

#[derive(Debug, PartialEq, Eq)]
enum Marker {
    Ready,
    Prompt,
    Begin,
    End,
}

/// Pulls the invisible OSC 633 markers out of the PTY stream. Markers can be
/// split across reads, so `carry` keeps the unfinished tail.
fn scan_markers(chunk: &[u8], carry: &mut Vec<u8>) -> Vec<Marker> {
    carry.extend_from_slice(chunk);
    let mut markers = Vec::new();
    loop {
        let Some(start) = find_subslice(carry, MARKER_PREFIX) else {
            let keep = MARKER_PREFIX.len().saturating_sub(1);
            if carry.len() > keep {
                let drain = carry.len() - keep;
                carry.drain(..drain);
            }
            break;
        };
        let after = start + MARKER_PREFIX.len();
        let Some(rel_end) = carry[after..].iter().position(|byte| *byte == MARKER_END) else {
            if start > 0 {
                carry.drain(..start);
            }
            break;
        };
        let end = after + rel_end;
        let payload = String::from_utf8_lossy(&carry[after..end]);
        if payload == "JEFF_READY" {
            markers.push(Marker::Ready);
        } else if payload == "JEFF_PROMPT" || payload.starts_with("JEFF_PROMPT:") {
            markers.push(Marker::Prompt);
        } else if payload.starts_with("JEFF_BEGIN:") {
            markers.push(Marker::Begin);
        } else if payload.starts_with("JEFF_END:") {
            markers.push(Marker::End);
        }
        carry.drain(..=end);
    }
    markers
}

async fn wait_ready(session: &TerminalSession, limit: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + limit;
    while !session.ready.load(Ordering::SeqCst) {
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    true
}

/// The user may have just pressed Enter at an empty prompt. Give the shell a
/// moment to print the next prompt before declaring the terminal busy.
async fn wait_idle(session: &TerminalSession, limit: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + limit;
    while session.busy.load(Ordering::SeqCst) {
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    true
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn tail_bytes(bytes: &[u8], max: usize) -> &[u8] {
    let start = bytes.len().saturating_sub(max);
    &bytes[start..]
}

/// Strips ANSI/OSC sequences and keeps the last update of `\r` progress lines,
/// so the model reads plain text instead of terminal control bytes.
fn clean_output(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut out = String::with_capacity(text.len());
    let mut line = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\x1b' => match chars.next() {
                Some('[') => {
                    for code in chars.by_ref() {
                        if ('@'..='~').contains(&code) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    let mut previous = '\0';
                    for code in chars.by_ref() {
                        if code == '\x07' || (previous == '\x1b' && code == '\\') {
                            break;
                        }
                        previous = code;
                    }
                }
                Some(_) | None => {}
            },
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    line.clear();
                }
            }
            '\n' => {
                out.push_str(&line);
                out.push('\n');
                line.clear();
            }
            '\x08' => {
                line.pop();
            }
            '\t' => line.push('\t'),
            control if (control as u32) < 0x20 => {}
            printable => line.push(printable),
        }
    }
    out.push_str(&line);
    out.trim_end().to_string()
}

fn shell_kind(shell: &str) -> &'static str {
    let name = Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    match name {
        "bash" => "bash",
        "zsh" => "zsh",
        "fish" => "fish",
        _ => "other",
    }
}

fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

fn setup_script(kind: &str) -> &'static str {
    if kind == "zsh" {
        ZSH_SETUP
    } else {
        BASH_SETUP
    }
}

const BASH_SETUP: &str = r#"__jeff_prompt() {
  local __jeff_status=$?
  printf '\033]633;JEFF_PROMPT:%s\007' "$__jeff_status"
  return $__jeff_status
}
if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
  PROMPT_COMMAND=(__jeff_prompt "${PROMPT_COMMAND[@]}")
elif [[ -n "${PROMPT_COMMAND:-}" ]]; then
  PROMPT_COMMAND="__jeff_prompt; $PROMPT_COMMAND"
else
  PROMPT_COMMAND="__jeff_prompt"
fi
__jeff_exec() {
  local -x GIT_PAGER=cat PAGER=cat SYSTEMD_PAGER=cat GH_PAGER=cat
  local __jeff_dir="$JEFF_TERMINAL_DIR"
  local __jeff_cmd __jeff_token __jeff_mode __jeff_status
  [[ -f "$__jeff_dir/cmd" ]] || return 0
  __jeff_cmd=$(cat "$__jeff_dir/cmd") || return 0
  __jeff_token=$(cat "$__jeff_dir/token" 2>/dev/null)
  __jeff_mode=$(cat "$__jeff_dir/mode" 2>/dev/null)
  rm -f "$__jeff_dir/cmd" "$__jeff_dir/token" "$__jeff_dir/mode"
  if [[ "$__jeff_mode" == "background" ]]; then
    printf '\n\033[36mjeff $\033[0m %s &\n' "$__jeff_cmd"
    printf '\033]633;JEFF_BEGIN:%s\007' "$__jeff_token"
    { eval "$__jeff_cmd"; } </dev/null &
    printf '\033]633;JEFF_END:%s:0\007' "$__jeff_token"
    return 0
  fi
  printf '\n\033[36mjeff $\033[0m %s\n' "$__jeff_cmd"
  printf '\033]633;JEFF_BEGIN:%s\007' "$__jeff_token"
  eval "$__jeff_cmd"
  __jeff_status=$?
  printf '\033]633;JEFF_END:%s:%s\007' "$__jeff_token" "$__jeff_status"
  return $__jeff_status
}
for __jeff_mode in emacs vi-insert vi-command; do
  bind -m "$__jeff_mode" -x '"\C-x\C-j":__jeff_exec' 2>/dev/null
done
unset __jeff_mode
printf '\033[2J\033[3J\033[H'
printf '\033]633;JEFF_READY\007'
"#;

const ZSH_SETUP: &str = r#"__jeff_prompt() {
  local __jeff_status=$?
  printf '\033]633;JEFF_PROMPT:%s\007' "$__jeff_status"
  return $__jeff_status
}
precmd_functions+=(__jeff_prompt)
__jeff_exec() {
  local -x GIT_PAGER=cat PAGER=cat SYSTEMD_PAGER=cat GH_PAGER=cat
  local __jeff_dir="$JEFF_TERMINAL_DIR"
  local __jeff_cmd __jeff_token __jeff_mode __jeff_status
  [[ -f "$__jeff_dir/cmd" ]] || return 0
  __jeff_cmd=$(cat "$__jeff_dir/cmd") || return 0
  __jeff_token=$(cat "$__jeff_dir/token" 2>/dev/null)
  __jeff_mode=$(cat "$__jeff_dir/mode" 2>/dev/null)
  rm -f "$__jeff_dir/cmd" "$__jeff_dir/token" "$__jeff_dir/mode"
  if [[ "$__jeff_mode" == "background" ]]; then
    printf '\n\033[36mjeff $\033[0m %s &\n' "$__jeff_cmd"
    printf '\033]633;JEFF_BEGIN:%s\007' "$__jeff_token"
    { eval "$__jeff_cmd"; } </dev/null &
    printf '\033]633;JEFF_END:%s:0\007' "$__jeff_token"
    return 0
  fi
  printf '\n\033[36mjeff $\033[0m %s\n' "$__jeff_cmd"
  printf '\033]633;JEFF_BEGIN:%s\007' "$__jeff_token"
  eval "$__jeff_cmd"
  __jeff_status=$?
  printf '\033]633;JEFF_END:%s:%s\007' "$__jeff_token" "$__jeff_status"
  return $__jeff_status
}
__jeff_widget() {
  __jeff_exec
  zle reset-prompt
}
zle -N __jeff_widget
bindkey -M emacs '^X^J' __jeff_widget
bindkey -M viins '^X^J' __jeff_widget
bindkey -M vicmd '^X^J' __jeff_widget
printf '\033[2J\033[3J\033[H'
printf '\033]633;JEFF_READY\007'
"#;

fn default_shell() -> String {
    #[cfg(windows)]
    {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        return format!(r"{root}\System32\cmd.exe");
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        // dash (and a bare /bin/sh) has no interactive completion at all.
        if (shell.ends_with("/sh") || shell.ends_with("/dash")) && Path::new("/bin/bash").exists() {
            return "/bin/bash".into();
        }
        if Path::new(&shell).exists() {
            shell
        } else {
            "/bin/sh".into()
        }
    }
}

pub fn available_shells() -> Vec<String> {
    let mut shells = Vec::new();
    for shell in [
        "/bin/bash",
        "/bin/sh",
        "/bin/zsh",
        "/usr/bin/fish",
        "/bin/fish",
    ] {
        if Path::new(shell).exists() {
            let name = Path::new(shell)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(shell)
                .to_string();
            if !shells.contains(&name) {
                shells.push(name);
            }
        }
    }
    if shells.is_empty() {
        shells.push("sh".to_string());
    }
    shells
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bash_manager() -> TerminalManager {
        TerminalManager::new(Some("/bin/bash".into()))
    }

    #[test]
    fn agent_session_replaces_a_closed_terminal() {
        if !cfg!(unix) || !Path::new("/bin/bash").exists() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let manager = bash_manager();
        let first = manager.agent_session("project", dir.path()).unwrap();
        let id = first.id.clone();
        first.close();
        let second = manager.agent_session("project", dir.path()).unwrap();
        assert_ne!(second.id, id);
        assert_eq!(manager.active_id("project"), Some(second.id.clone()));
        manager.close_project("project");
    }

    #[test]
    fn active_for_cwds_finds_the_terminal_open_in_the_channel_repo() {
        if !cfg!(unix) || !Path::new("/bin/bash").exists() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        let other = dir.path().join("other");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let manager = bash_manager();
        let session = manager.create("project", &repo, None).unwrap();
        manager.set_active("project", &session.id).unwrap();
        assert_eq!(
            manager
                .active_for_cwds(std::slice::from_ref(&repo))
                .map(|item| item.id.clone()),
            Some(session.id.clone())
        );
        assert!(manager.active_for_cwds(&[other.clone()]).is_none());
        let second = manager.create("other", &other, None).unwrap();
        manager.set_active("other", &second.id).unwrap();
        assert_eq!(
            manager
                .active_for_cwds(&[repo, other])
                .map(|item| item.id.clone()),
            Some(second.id.clone()),
            "the most recently focused terminal wins"
        );
        manager.close_project("project");
        manager.close_project("other");
    }

    #[tokio::test]
    async fn agent_run_returns_output_and_exit_code() {
        if !cfg!(unix) || !Path::new("/bin/bash").exists() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let manager = bash_manager();
        let result = manager
            .agent_run(
                "project",
                dir.path(),
                "test \"$GIT_PAGER\" = cat && echo terminal-sync-ok; sh -c 'exit 3'",
                false,
                Some(15_000),
            )
            .await
            .unwrap();
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["exitCode"], 3, "{result}");
        assert!(
            result["output"]
                .as_str()
                .unwrap()
                .contains("terminal-sync-ok"),
            "{result}"
        );
        manager.close_project("project");
    }

    #[tokio::test]
    async fn agent_run_background_keeps_running() {
        if !cfg!(unix) || !Path::new("/bin/bash").exists() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let manager = bash_manager();
        let first = manager
            .agent_run(
                "project",
                dir.path(),
                "sleep 0.2; echo background-a",
                true,
                None,
            )
            .await
            .unwrap();
        assert_eq!(first["background"], true, "{first}");
        let second = manager
            .agent_run(
                "project",
                dir.path(),
                "sleep 0.2; echo background-b",
                true,
                None,
            )
            .await
            .unwrap();
        assert_eq!(second["background"], true, "{second}");
        tokio::time::sleep(Duration::from_millis(900)).await;
        let output = manager.agent_output("project", 32_000).unwrap();
        assert!(output.contains("background-a"), "{output}");
        assert!(output.contains("background-b"), "{output}");
        manager.close_project("project");
    }

    #[tokio::test]
    async fn agent_run_background_jobs_run_in_parallel() {
        if !cfg!(unix) || !Path::new("/bin/bash").exists() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let manager = bash_manager();
        let started = std::time::Instant::now();
        for command in [
            "sleep 0.6; echo parallel-a",
            "sleep 0.2; echo parallel-b",
            "sleep 0.4; echo parallel-c",
        ] {
            let result = manager
                .agent_run("project", dir.path(), command, true, None)
                .await
                .unwrap();
            assert_eq!(result["background"], true, "{result}");
        }
        // Starting three jobs must not wait for any of them to finish.
        assert!(
            started.elapsed() < Duration::from_millis(2_500),
            "background launch took {:?}",
            started.elapsed()
        );
        tokio::time::sleep(Duration::from_millis(900)).await;
        let output = manager.agent_output("project", 32_000).unwrap();
        let position = |needle: &str| {
            output
                .rfind(needle)
                .unwrap_or_else(|| panic!("{needle} missing: {output}"))
        };
        assert!(position("parallel-b") < position("parallel-c"));
        assert!(position("parallel-c") < position("parallel-a"));
        manager.close_project("project");
    }

    #[tokio::test]
    async fn agent_run_times_out_without_blocking_forever() {
        if !cfg!(unix) || !Path::new("/bin/bash").exists() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let manager = bash_manager();
        let result = manager
            .agent_run("project", dir.path(), "sleep 5", false, Some(300))
            .await
            .unwrap();
        assert_eq!(result["timedOut"], true, "{result}");
        manager.agent_interrupt("project").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        manager.close_project("project");
    }
}
