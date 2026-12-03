import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Terminal, type ILink } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Info,
  Keyboard,
  Maximize,
  Minimize,
  MoreHorizontal,
  Plus,
  RefreshCw,
  SplitVertical,
  TerminalSquare,
  Trash2,
  TriangleAlert,
  X,
} from "@jeff/icons";
import { api, type PortInfo, type Project } from "../../../shared/api";
import { useSettings } from "../../settings/store";
import { useApp } from "../../../app/store";
import { CODE_FONT_FAMILY } from "../../editor/codemirror";
import { Button } from "@jeff/ui/app";
import { Badge } from "@jeff/ui/app";
import { Dropdown, DropdownDivider, DropdownGroup, DropdownItem, DropdownPopover, DropdownTrigger } from "@jeff/ui/app";
import { PillTab, PillTabList } from "@jeff/ui/app";
import { Group, Panel, Separator } from "react-resizable-panels";
import ResizeHandle from "../../../shared/ui/resize";
import { cx } from "@jeff/ui";
import LoadingState from "../../../shared/ui/LoadingState";
import { usePrompt } from "../../../shared/ui/prompt";

interface Props {
  project: Project;
  onOpenFile: (path: string, line?: number) => void;
  sheet?: boolean;
  onClose?: () => void;
  initialCommand?: { text: string; nonce: number } | null;
  commandTarget?: string;
  /** A private terminal (login, onboarding) that is closed with its panel. */
  ephemeral?: boolean;
  /** Docked at the bottom of the workspace instead of floating as a sheet. */
  dock?: boolean;
  /** Bumped when the agent uses the terminal, so the panel reattaches live. */
  activityNonce?: number;
  onOutput?: (chunk: string) => void;
}

const terminalTabs = [
  { id: "problems", label: "Problemas" },
  { id: "output", label: "Saída" },
  { id: "terminal", label: "Terminal" },
  { id: "ports", label: "Portas" },
] as const;

type TerminalTab = (typeof terminalTabs)[number]["id"];
interface Session { id: string; shell: string; title: string; parentId?: string; }
interface Diagnostic { path: string; line: number; column: number; severity: number; message: string; source: string; }

function stripAnsi(value: string): string {
  return value
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export default function TerminalPanel({ project, onOpenFile, sheet = false, dock = false, onClose, initialCommand, commandTarget, ephemeral = false, activityNonce = 0, onOutput }: Props) {
  const prompt = usePrompt();
  const [tab, setTab] = useState<TerminalTab>("terminal");
  const [focusNonce, setFocusNonce] = useState(0);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState("");
  const [split, setSplit] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [shells, setShells] = useState(["bash"]);
  const [shell, setShell] = useState("bash");
  const [error, setError] = useState("");
  const [output, setOutput] = useState("");
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [portsLoading, setPortsLoading] = useState(false);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [clearNonce, setClearNonce] = useState(0);
  const [runRequest, setRunRequest] = useState<{ text: string; sessionId: string; nonce: number } | null>(null);
  const [sessionMenu, setSessionMenu] = useState<{ session: Session; x: number; y: number } | null>(null);
  const [shellMenuOpen, setShellMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const terminalHeight = useSettings((state) => state.terminalHeight);
  const updateSettings = useSettings((state) => state.update);
  const theme = useSettings((state) => state.theme);
  const setTerminalOpen = useApp((state) => state.setTerminalOpen);
  const initialized = useRef(false);
  const initialDone = useRef<number | null>(null);
  const outputRef = useRef("");
  const ownedSessions = useRef<string[]>([]);

  const appendOutput = useCallback((chunk: string) => {
    if (!chunk) return;
    outputRef.current = `${outputRef.current}${chunk}`.slice(-200_000);
    setOutput(outputRef.current);
  }, []);

  const handleOutput = useCallback((chunk: string) => {
    appendOutput(chunk);
    onOutput?.(chunk);
  }, [appendOutput, onOutput]);

  const createSession = useCallback(async (shellName: string, activate = true, parentId?: string) => {
    const created = await api.createTerminal(project.id, shellName);
    ownedSessions.current.push(created.id);
    const session = { id: created.id, shell: created.shell || shellName, title: created.shell || shellName, parentId };
    setSessions((current) => [...current, session]);
    if (activate) setActiveId(created.id);
    return session;
  }, [project.id]);

  // Login and other one-off terminals belong to the panel. Closing the panel
  // kills their server sessions too, so no orphan shell is left behind.
  useEffect(() => {
    if (!ephemeral) return;
    return () => {
      const ids = ownedSessions.current;
      ownedSessions.current = [];
      for (const id of ids) void api.closeTerminal(id).catch(() => undefined);
    };
  }, [ephemeral]);

  useEffect(() => {
    if (!sessionMenu) return;
    const close = () => setSessionMenu(null);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [sessionMenu]);

  useEffect(() => {
    let cancelled = false;
    api.terminalShells()
      .then((result) => {
        if (cancelled) return;
        if (result.shells.length > 0) {
          setShells(result.shells);
          setShell((current) => result.shells.includes(current) ? current : result.shells[0]);
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    let cancelled = false;
    void (async () => {
      try {
        if (ephemeral) {
          await createSession("bash");
          return;
        }
        const existing = await api.terminalSessions(project.id);
        if (cancelled) return;
        const restored = existing.terminals.map((item) => ({
          id: item.id,
          shell: item.shell,
          title: item.shell,
        }));
        if (restored.length > 0) {
          setSessions(restored);
          setActiveId(
            existing.activeId && restored.some((item) => item.id === existing.activeId)
              ? existing.activeId
              : restored[0].id,
          );
          return;
        }
        // No terminal yet: adopt the agent's terminal instead of creating a
        // second PTY, so the user watches exactly what the agent drives.
        const created = await api.agentTerminal(project.id);
        if (cancelled) return;
        setSessions([{ id: created.id, shell: created.shell, title: created.shell }]);
        setActiveId(created.id);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Não foi possível abrir o terminal.");
      }
    })();
    return () => {
      cancelled = true;
      initialized.current = false;
    };
  }, [createSession, ephemeral, project.id]);

  useEffect(() => {
    if (ephemeral || !activityNonce) return;
    let cancelled = false;
    void api.terminalSessions(project.id)
      .then((result) => {
        if (cancelled) return;
        const restored = result.terminals.map((item) => ({
          id: item.id,
          shell: item.shell,
          title: item.shell,
        }));
        setSessions((current) => {
          const byId = new Map(restored.map((item) => [item.id, item]));
          for (const item of current) {
            if (!byId.has(item.id)) byId.set(item.id, item);
          }
          return [...byId.values()];
        });
        if (result.activeId && result.terminals.some((item) => item.id === result.activeId)) {
          setActiveId(result.activeId);
        }
        setTab("terminal");
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [activityNonce, ephemeral, project.id]);

  useEffect(() => {
    if (ephemeral || !activeId) return;
    void api.setActiveTerminal(project.id, activeId).catch(() => undefined);
  }, [activeId, ephemeral, project.id]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ items?: Diagnostic[] }>).detail;
      if (detail?.items) setDiagnostics(detail.items);
    };
    window.addEventListener("jeff:diagnostics", handler);
    return () => window.removeEventListener("jeff:diagnostics", handler);
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (text) appendOutput(`${text}\n`);
    };
    window.addEventListener("jeff:output", handler);
    return () => window.removeEventListener("jeff:output", handler);
  }, [appendOutput]);

  useEffect(() => {
    if (tab !== "ports") return;
    void loadPorts();
  }, [tab]);

  async function loadPorts() {
    setPortsLoading(true);
    try { setPorts(await api.ports()); }
    catch (err) { setError(err instanceof Error ? err.message : "Não foi possível listar as portas."); }
    finally { setPortsLoading(false); }
  }

  async function newSession(shellName = shell) {
    setError("");
    try { await createSession(shellName); }
    catch (err) { setError(err instanceof Error ? err.message : "Não foi possível abrir o terminal."); }
  }

  async function splitSession(session: Session) {
    setError("");
    try {
      // Split creates a child terminal session. The parent stays active in the
      // list, and the child hangs below it with the connection line.
      await createSession(session.shell, false, session.id);
      setSplit(true);
      setActiveId(session.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível dividir o terminal.");
    }
  }

  async function splitTerminal() {
    if (activeSession) await splitSession(activeSession);
  }

  async function killSession(id = activeId) {
    if (!id) return;
    ownedSessions.current = ownedSessions.current.filter((sessionId) => sessionId !== id);
    await api.closeTerminal(id).catch(() => undefined);
    const remaining = sessions.filter((session) => session.id !== id);
    setSessions(remaining);
    if (remaining.length === 0) {
      setActiveId("");
      setSplit(false);
      if (!ephemeral) void createSession(shell).catch((err) => setError(err instanceof Error ? err.message : "Não foi possível abrir o terminal."));
    } else {
      setActiveId((current) => current === id ? remaining[0].id : current);
      if (remaining.length < 2) setSplit(false);
    }
  }

  async function killAll() {
    ownedSessions.current = [];
    await Promise.all(sessions.map((session) => api.closeTerminal(session.id).catch(() => undefined)));
    setSessions([]);
    setActiveId("");
    setSplit(false);
    if (!ephemeral) void createSession(shell).catch((err) => setError(err instanceof Error ? err.message : "Não foi possível abrir o terminal."));
  }

  const selectedSession = sessions.find((session) => session.id === activeId) ?? sessions[0];
  const activeSession = selectedSession?.parentId
    ? sessions.find((session) => session.id === selectedSession.parentId) ?? selectedSession
    : selectedSession;
  const splitChild = activeSession ? sessions.find((session) => session.parentId === activeSession.id) : undefined;
  const paneSessions = split && activeSession && splitChild ? [activeSession, splitChild] : activeSession ? [activeSession] : [];
  const groups = sessions
    .filter((session) => !session.parentId)
    .map((session) => [session, ...sessions.filter((child) => child.parentId === session.id)]);
  const activeGroup = groups.find((group) => group.some((session) => session.id === activeId || session.parentId === activeId));
  const orderedSessions = activeGroup
    ? [...activeGroup, ...groups.filter((group) => group !== activeGroup).flat()]
    : groups.flat();

  useEffect(() => {
    const handleCommand = (event: Event) => {
      const detail = (event as CustomEvent<{ command?: string; text?: string; target?: string }>).detail;
      if (detail?.target && detail.target !== commandTarget) return;
      const command = detail?.command;
      if (command === "new") void newSession();
      else if (command === "split") void splitTerminal();
      else if (command === "clear") setClearNonce((value) => value + 1);
      else if (command === "reconnect") setReconnectNonce((value) => value + 1);
      else if (command === "kill") void killSession();
      else if (command === "kill-all") void killAll();
      else if (command === "login" || command === "run") {
        const text = detail?.text;
        if (!text) return;
        const target = selectedSession ?? activeSession;
        if (target) {
          setRunRequest({ text, sessionId: target.id, nonce: Date.now() });
          setFocusNonce((value) => value + 1);
        } else {
          void createSession(shell).then((created) => {
            setActiveId(created.id);
            setRunRequest({ text, sessionId: created.id, nonce: Date.now() });
            setFocusNonce((value) => value + 1);
          }).catch((error) => setError(error instanceof Error ? error.message : "Não foi possível abrir o terminal."));
        }
      }
    };
    const handleTab = (event: Event) => {
      const next = (event as CustomEvent<{ tab?: string }>).detail?.tab;
      if (next && terminalTabs.some((item) => item.id === next)) setTab(next as TerminalTab);
    };
    window.addEventListener("jeff:terminal-command", handleCommand);
    window.addEventListener("jeff:terminal-tab", handleTab);
    return () => {
      window.removeEventListener("jeff:terminal-command", handleCommand);
      window.removeEventListener("jeff:terminal-tab", handleTab);
    };
  }, [activeSession?.id, commandTarget, createSession, selectedSession?.id, shell, sessions.length]);

  useEffect(() => {
    if (!initialCommand || sessions.length === 0) return;
    if (initialDone.current === initialCommand.nonce) return;
    initialDone.current = initialCommand.nonce;
    window.dispatchEvent(
      new CustomEvent("jeff:terminal-command", {
        detail: {
          command: "login",
          text: initialCommand.text,
          target: commandTarget,
        },
      }),
    );
  }, [initialCommand, sessions.length, commandTarget]);

  return (
    <section
      className={cx("flex w-full min-w-0 flex-col overflow-hidden", sheet ? "h-full min-h-0" : "min-h-[180px] shrink-0", dock && "terminal-dock")}
      style={sheet ? { height: "100%" } : { height: maximized && !dock ? "calc(100dvh - 120px)" : "var(--terminal-height)" }}
    >
      {!sheet && <ResizeHandle className="terminal-resize -mb-1" orientation="horizontal" value={terminalHeight} min={180} max={640} invert label="Resize terminal" onChange={(height) => document.documentElement.style.setProperty("--terminal-height", `${height}px`)} onCommit={(height) => updateSettings({ terminalHeight: height })} />}
      <div className="terminal-surface flex min-h-0 flex-1 flex-col overflow-hidden rounded-3xl border border-border-button-white bg-background-inner-default shadow-sidebar">
      <div className={cx("bg-background-tertiary-default flex h-9 shrink-0 items-center border-b border-border-button-default pe-2", sheet ? "justify-end" : "justify-between")}>
        {!sheet && <PillTabList className="h-full px-2" aria-label="Terminal panel">
          {terminalTabs.map((item) => (
            <PillTab key={item.id} variant="gray" isSelected={tab === item.id} onSelect={() => setTab(item.id)}>
              {item.label}
              {item.id === "problems" && diagnostics.length > 0 && <Badge color="neutral" className="ms-1 h-4 px-1 text-caption-2-regular">{diagnostics.length}</Badge>}
            </PillTab>
          ))}
        </PillTabList>}
        <div className="flex shrink-0 items-center gap-0.5">
          <Dropdown isOpen={shellMenuOpen} onOpenChange={setShellMenuOpen}>
            <DropdownTrigger aria-label="Selecionar shell" className="flex h-7 items-center gap-1 rounded-md px-1.5 text-caption-1-medium text-foreground-icon-primary hover:bg-background-primary-hover">
              <TerminalSquare size={14} /> {shell} <ChevronDown size={12} />
            </DropdownTrigger>
            <DropdownPopover aria-label="Shell" placement="bottom end">
              <DropdownGroup label="Shell">
                {shells.map((item) => <DropdownItem key={item} onSelect={() => { setShellMenuOpen(false); setShell(item); void newSession(item); }}>{item}</DropdownItem>)}
              </DropdownGroup>
              <DropdownDivider />
              <DropdownGroup>
                <DropdownItem onSelect={() => { setShellMenuOpen(false); void newSession(); }}>Novo terminal</DropdownItem>
              </DropdownGroup>
            </DropdownPopover>
          </Dropdown>
          <Button variant="ghost" size="xs" iconOnly leadingIcon={Plus} aria-label="Novo terminal" title="Novo terminal" onClick={() => void newSession()} />
          {sheet ? <Button variant="ghost" size="xs" iconOnly leadingIcon={Keyboard} aria-label="Abrir teclado do terminal" title="Abrir teclado" onClick={() => setFocusNonce((value) => value + 1)} /> : null}
          <Button variant="ghost" size="xs" iconOnly leadingIcon={SplitVertical} aria-label="Dividir terminal" title="Dividir terminal" onClick={() => void splitTerminal()} />
          <Button variant="ghost" size="xs" iconOnly leadingIcon={Trash2} aria-label="Encerrar terminal" title="Encerrar terminal" disabled={!activeSession} onClick={() => void killSession()} />
          <Dropdown isOpen={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
            <DropdownTrigger aria-label="Mais ações" className="flex size-6 items-center justify-center rounded-md text-foreground-icon-primary hover:bg-background-primary-hover">
              <MoreHorizontal size={14} />
            </DropdownTrigger>
            <DropdownPopover aria-label="Mais ações" placement="bottom end">
              <DropdownGroup>
                <DropdownItem onSelect={() => { setMoreMenuOpen(false); setClearNonce((value) => value + 1); }}>Limpar terminal</DropdownItem>
                <DropdownItem onSelect={() => { setMoreMenuOpen(false); setReconnectNonce((value) => value + 1); }}>Reconectar terminal</DropdownItem>
              </DropdownGroup>
              <DropdownDivider />
              <DropdownGroup>
                <DropdownItem className="text-text-error-primary" onSelect={() => { setMoreMenuOpen(false); void killAll(); }}>Encerrar todos</DropdownItem>
              </DropdownGroup>
            </DropdownPopover>
          </Dropdown>
          {!sheet && !dock && <Button variant="ghost" size="xs" iconOnly leadingIcon={maximized ? Minimize : Maximize} aria-label={maximized ? "Restaurar terminal" : "Maximizar terminal"} title={maximized ? "Restaurar" : "Maximizar"} onClick={() => setMaximized((value) => !value)} />}
          <Button variant="ghost" size="xs" iconOnly leadingIcon={X} aria-label="Fechar terminal" title="Fechar painel" onClick={onClose ?? (() => setTerminalOpen(false))} />
        </div>
      </div>

      {error && <div className="border-b border-status-rose-border bg-status-rose-background px-2 py-1 text-caption-1-regular text-status-rose-text">{error}</div>}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {tab === "terminal" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            {split && paneSessions.length >= 2 ? (
              <Group orientation="horizontal" className="min-h-0 flex-1">
                <Panel defaultSize="50" minSize="20">
                  <TerminalView key={`${paneSessions[0].id}:${reconnectNonce}`} session={paneSessions[0]} theme={theme} clearNonce={clearNonce} focusNonce={focusNonce} mobile={sheet} runRequest={runRequest?.sessionId === paneSessions[0].id ? runRequest : null} onOutput={handleOutput} onOpenFile={onOpenFile} />
                </Panel>
                <Separator className="relative w-px bg-separator-border after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2 focus-visible:ring-2 focus-visible:ring-border-focus-ring" />
                <Panel defaultSize="50" minSize="20">
                  <TerminalView key={`${paneSessions[1].id}:${reconnectNonce}`} session={paneSessions[1]} theme={theme} clearNonce={clearNonce} focusNonce={focusNonce} mobile={sheet} runRequest={runRequest?.sessionId === paneSessions[1].id ? runRequest : null} onOutput={handleOutput} onOpenFile={onOpenFile} />
                </Panel>
              </Group>
            ) : (
              <div className="min-h-0 flex-1">
                {paneSessions[0] ? <TerminalView key={`${paneSessions[0].id}:${reconnectNonce}`} session={paneSessions[0]} theme={theme} clearNonce={clearNonce} focusNonce={focusNonce} mobile={sheet} runRequest={runRequest?.sessionId === paneSessions[0].id ? runRequest : null} onOutput={handleOutput} onOpenFile={onOpenFile} /> : <div className="flex h-full items-center justify-center text-caption-1-regular text-text-secondary">Nenhum terminal aberto.</div>}
              </div>
            )}
            {sessions.length > 1 && (
              <aside className="bg-background-primary-default flex w-52 shrink-0 flex-col border-s" aria-label="Terminais abertos">
                {orderedSessions.map((session) => (
                  <div
                    key={session.id}
                    role="tab"
                    tabIndex={0}
                    aria-selected={session.id === activeId}
                    onClick={() => setActiveId(session.parentId ?? session.id)}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setActiveId(session.parentId ?? session.id); }}
                    onContextMenu={(event) => { event.preventDefault(); setSessionMenu({ session, x: Math.min(event.clientX, window.innerWidth - 280), y: Math.min(event.clientY, window.innerHeight - 420) }); }}
                    className={cx(
                      "group relative flex h-7 cursor-pointer items-center gap-2 px-2 text-caption-1-regular outline-none",
                      session.id === activeId ? "bg-background-secondary-hover text-text-primary" : "text-text-secondary hover:bg-background-secondary-hover/60 hover:text-text-primary",
                      session.parentId && "ps-6",
                    )}
                  >
                    {session.parentId && <span aria-hidden className="pointer-events-none absolute start-2 top-0 h-1/2 w-3 rounded-bl border-s border-b border-separator-border" />}
                    <TerminalSquare size={12} className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{session.title}</span>
                    <span className={cx("flex shrink-0 items-center", session.id === activeId ? "opacity-100" : "opacity-0 group-hover:opacity-100")}>
                      <Button variant="ghost" size="xs" iconOnly leadingIcon={SplitVertical} aria-label={`Dividir ${session.title}`} title="Dividir terminal" onClick={(event) => { event.stopPropagation(); void splitSession(session); }} />
                      <Button variant="ghost" size="xs" iconOnly leadingIcon={Trash2} aria-label={`Encerrar ${session.title}`} title="Encerrar terminal" onClick={(event) => { event.stopPropagation(); void killSession(session.id); }} />
                    </span>
                  </div>
                ))}
              </aside>
            )}
          </div>

        </div>
      )}

      {sessionMenu && createPortal(
        <div className="fixed inset-0 z-100" onMouseDown={() => setSessionMenu(null)}>
          <div
            className="bg-background-primary-default shadow-dropdown absolute w-64 rounded-lg border p-1.5"
            style={{ left: sessionMenu.x, top: sessionMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            <button type="button" className="flex w-full items-center gap-2 rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-primary hover:bg-dropdown-item-hover-background" onClick={() => { setSessionMenu(null); void splitSession(sessionMenu.session); }}>Split Terminal <span className="ms-auto text-caption-2-regular text-text-tertiary">Ctrl+Shift+5</span></button>
            <div className="my-1 h-px bg-separator-border" />
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Move Terminal into Editor Area</button>
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Move Terminal into New Window</button>
            <div className="my-1 h-px bg-separator-border" />
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Focus in Commit Graph</button>
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Open in Commit Graph</button>
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Open in New Window</button>
            <div className="my-1 h-px bg-separator-border" />
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Change Color...</button>
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Change Icon...</button>
            <button type="button" className="flex w-full items-center gap-2 rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-primary hover:bg-dropdown-item-hover-background" onClick={() => { const current = sessionMenu.session; setSessionMenu(null); void prompt({ title: "Nome do terminal", label: "Nome", defaultValue: current.title, confirmLabel: "Renomear" }).then((next) => { if (next?.trim()) setSessions((items) => items.map((item) => item.id === current.id ? { ...item, title: next.trim() } : item)); }); }}>Rename... <span className="ms-auto text-caption-2-regular text-text-tertiary">F2</span></button>
            <button type="button" disabled className="flex w-full cursor-not-allowed items-center rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-disabled">Toggle Size to Content Width <span className="ms-auto text-caption-2-regular">Alt+Z</span></button>
            <div className="my-1 h-px bg-separator-border" />
            <button type="button" className="flex w-full items-center gap-2 rounded-2lg px-2 py-1.5 text-start text-body-2-medium text-text-error-primary hover:bg-dropdown-item-hover-background" onClick={() => { const current = sessionMenu.session; setSessionMenu(null); void killSession(current.id); }}>Kill terminal <span className="ms-auto text-caption-2-regular text-text-tertiary">Del</span></button>
          </div>
        </div>,
        document.body,
      )}

      {tab === "problems" && (
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {diagnostics.length === 0 ? (
            <div className="bg-background-secondary-default m-1 flex flex-col items-center gap-2 rounded-lg border p-6 text-center">
              <span className="flex size-9 items-center justify-center rounded-full bg-background-tertiary-default text-status-lime-text"><CircleCheck size={20} /></span>
              <strong className="text-body-medium">Nenhum problema</strong>
              <p className="text-caption-1-regular text-text-secondary">O workspace não tem erros ou avisos.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {diagnostics.map((item, index) => {
                const Icon = item.severity >= 8 ? CircleAlert : item.severity >= 4 ? TriangleAlert : Info;
                return (
                  <button key={`${item.path}:${item.line}:${item.column}:${index}`} type="button" className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start hover:bg-background-primary-hover" onClick={() => onOpenFile(item.path, item.line)}>
                    <Icon size={14} className={item.severity >= 8 ? "text-text-error-primary" : item.severity >= 4 ? "text-status-yellow-text" : "text-foreground-icon-secondary"} />
                    <span className="flex min-w-0 flex-1 flex-col"><span className="text-caption-1-regular">{item.message}</span><span className="truncate text-caption-2-regular text-text-secondary">{item.path}:{item.line}:{item.column}{item.source ? ` · ${item.source}` : ""}</span></span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "output" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex h-8 shrink-0 items-center justify-end border-b px-2"><Button variant="ghost" size="xs" onClick={() => { outputRef.current = ""; setOutput(""); }}>Limpar</Button></div>
          <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-caption-1-regular text-text-secondary">{stripAnsi(output) || "Nenhuma saída ainda."}</pre>
        </div>
      )}

      {tab === "ports" && (
        <div className="min-h-0 flex-1 overflow-auto p-2">
          <div className="mb-2 flex items-center justify-between"><span className="text-caption-1-regular text-text-secondary">Portas TCP em escuta no servidor</span><Button variant="ghost" size="xs" leadingIcon={RefreshCw} onClick={() => void loadPorts()}>Atualizar</Button></div>
          {portsLoading && <LoadingState label="Carregando portas..." className="px-0 py-2" />}
          {!portsLoading && ports.length === 0 && (
            <div className="bg-background-secondary-default m-1 flex flex-col items-center gap-2 rounded-lg border p-6 text-center">
              <span className="flex size-9 items-center justify-center rounded-full bg-background-tertiary-default text-foreground-icon-secondary"><TerminalSquare size={20} /></span>
              <strong className="text-body-medium">Nenhuma porta</strong>
              <p className="text-caption-1-regular text-text-secondary">Nenhuma porta TCP em escuta foi encontrada.</p>
            </div>
          )}
          {ports.map((item) => {
            const host = item.address === "0.0.0.0" || item.address === "[::]" ? window.location.hostname : item.address;
            return (
              <div key={`${item.protocol}:${item.address}:${item.port}`} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-background-primary-hover">
                <Badge color="neutral" className="text-caption-2-regular uppercase">{item.protocol}</Badge>
                <span className="min-w-0 flex-1 truncate font-mono text-caption-1-regular">{item.address}:{item.port}</span>
                <a className="text-caption-1-medium text-accent-500 underline-offset-2 hover:underline" href={`http://${host}:${item.port}`} target="_blank" rel="noreferrer">Abrir</a>
              </div>
            );
          })}
        </div>
      )}
      </div>
      </div>
    </section>
  );
}

export interface TerminalSessionView {
  id: string;
  shell: string;
  title: string;
}

export function TerminalView({ session, theme, clearNonce, focusNonce, mobile, runRequest, onOutput, onOpenFile }: { session: TerminalSessionView; theme: "light" | "dark"; clearNonce: number; focusNonce: number; mobile: boolean; runRequest?: { text: string; sessionId: string; nonce: number } | null; onOutput: (text: string) => void; onOpenFile: (path: string, line?: number) => void; }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const sendRunRef = useRef<((text: string) => void) | null>(null);
  const pendingRunRef = useRef<string | null>(null);
  const outputCallback = useRef(onOutput);
  outputCallback.current = onOutput;
  const openFileCallback = useRef(onOpenFile);
  openFileCallback.current = onOpenFile;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let socket: WebSocket | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let fitFrame = 0;
    let reconnectTimer = 0;
    let heartbeatTimer = 0;
    let probeTimer = 0;
    let attempts = 0;
    let openedAt = 0;
    let lastSeen = 0;
    let sawPong = false;
    const term = new Terminal({
      convertEol: true,
      cursorBlink: true,
      cursorStyle: "block",
      drawBoldTextInBrightColors: true,
      fontFamily: CODE_FONT_FAMILY,
      fontSize: 12,
      fontWeight: "normal",
      fontWeightBold: "bold",
      letterSpacing: 0,
      lineHeight: 1,
      scrollback: 5000,
      theme: theme === "light" ? {
        background: "#F7F8F5", foreground: "#22251F", cursor: "#9D3BB5", selectionBackground: "#EBD4F2",
        black: "#22251F", red: "#B64B40", green: "#3E7A45", yellow: "#9A6A15", blue: "#2F6E76", magenta: "#7A4E8E", cyan: "#2F6E76", white: "#F7F8F5",
        brightBlack: "#7A8177", brightRed: "#D46355", brightGreen: "#4F914F", brightYellow: "#B8822A", brightBlue: "#4C8C94", brightMagenta: "#9568AA", brightCyan: "#4C8C94", brightWhite: "#11130F",
      } : {
        background: "#000000", foreground: "#C8C8C8", cursor: "#FF50FF", cursorAccent: "#000000", selectionBackground: "#96969659", selectionForeground: "#C8C8C8",
        black: "#000000", red: "#FF7878", green: "#AAE682", yellow: "#FFDC96", blue: "#00B1FF", magenta: "#FF50FF", cyan: "#00DCDC", white: "#C8C8C8",
        brightBlack: "#787878", brightRed: "#FF7878", brightGreen: "#AAE682", brightYellow: "#FFDC96", brightBlue: "#00B1FF", brightMagenta: "#FF50FF", brightCyan: "#00DCDC", brightWhite: "#FFFFFF",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    const linkDisposable = term.registerLinkProvider({
      provideLinks: (lineNumber, callback) => {
        // The link provider is 1-based; the buffer API is 0-based. Passing the
        // provider row straight through drew every link one line above itself.
        const line = term.buffer.active.getLine(lineNumber - 1)?.translateToString(true) ?? "";
        if (!line) {
          callback(undefined);
          return;
        }
        const links: ILink[] = [];
        const occupied: Array<[number, number]> = [];
        const overlaps = (start: number, end: number) => occupied.some(([left, right]) => start < right && end > left);
        const add = (start: number, end: number, text: string, activate: () => void) => {
          if (text.length === 0 || overlaps(start, end)) return;
          occupied.push([start, end]);
          links.push({
            text,
            range: {
              start: { x: start + 1, y: lineNumber },
              end: { x: end, y: lineNumber },
            },
            decorations: { underline: true, pointerCursor: true },
            activate,
          });
        };

        for (const match of line.matchAll(/https?:\/\/[^\s"'`<>()[\]{}]+/g)) {
          const text = match[0].replace(/[.,;:!?]+$/, "");
          if (!text || match.index === undefined) continue;
          add(match.index, match.index + text.length, text, () => {
            window.open(text, "_blank", "noopener,noreferrer");
          });
        }

        const filePattern = /(?:^|[\s([{"'`])((?:\.{0,2}\/|\/)?(?:[\w@.+-]+\/)*[\w@.+-]+\.(?:tsx?|jsx?|mjs|cjs|json|rs|go|py|rb|php|java|kt|kts|swift|c|h|cpp|hpp|cs|css|scss|sass|less|html?|vue|svelte|md|mdx|ya?ml|toml|ini|sql|sh|bash|zsh|fish|lua|dart|ex|exs|erl|hrl|scala|clj|cljs|r|jl|tf|proto|graphql|gql|txt|log|lock))(?::(\d+))?(?::(\d+))?/g;
        for (const match of line.matchAll(filePattern)) {
          const path = match[1];
          if (!path || match.index === undefined) continue;
          const raw = match[0];
          const offset = raw.indexOf(path);
          const start = match.index + Math.max(0, offset);
          const text = raw.slice(Math.max(0, offset));
          const targetLine = match[2] ? Number(match[2]) : undefined;
          add(start, start + text.length, text, () => openFileCallback.current(path, targetLine));
        }

        callback(links.length > 0 ? links : undefined);
      },
    });
    const repaint = () => { if (!disposed) term.refresh(0, Math.max(0, term.rows - 1)); };
    // Fitting while the panel is hidden or mid-animation resizes the PTY to a
    // tiny grid, which leaves the buffer full of wrapped fragments ("pixelado").
    const fitNow = () => {
      if (disposed) return;
      const rect = host.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      fit.fit();
    };
    const scheduleFit = (after?: () => void) => {
      if (disposed) return;
      if (fitFrame) cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(() => {
        fitFrame = 0;
        fitNow();
        after?.();
      });
    };
    const sendResize = (target: WebSocket) => {
      if (target.readyState !== WebSocket.OPEN) return;
      try { target.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows })); } catch { /* socket already closing */ }
    };
    const isControl = (data: string) => {
      if (!data.startsWith("{")) return false;
      try {
        if ((JSON.parse(data) as { type?: string } | null)?.type === "pong") {
          sawPong = true;
          return true;
        }
        return false;
      } catch { return false; }
    };
    let pendingRun = "";
    const encoder = new TextEncoder();
    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/terminals/${encodeURIComponent(session.id)}/ws`);
      socket = ws;
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        if (disposed) { ws.close(); return; }
        openedAt = Date.now();
        lastSeen = Date.now();
        // The server replays its output ring on every connection, so drop the
        // stale local state first to avoid duplicated or ghost lines.
        term.reset();
        scheduleFit(() => { sendResize(ws); term.scrollToBottom(); });
        if (pendingRun) {
          const text = pendingRun;
          pendingRun = "";
          ws.send(encoder.encode(`${text}\n`));
        }
      };
      ws.onmessage = (event) => {
        lastSeen = Date.now();
        if (typeof event.data === "string") {
          if (isControl(event.data)) return;
          term.write(event.data);
          outputCallback.current(event.data);
        } else {
          const bytes = new Uint8Array(event.data);
          term.write(bytes);
          outputCallback.current(new TextDecoder().decode(bytes));
        }
      };
      ws.onclose = () => {
        if (socket === ws) socket = null;
        if (disposed) return;
        // A connection that survived a few seconds is considered healthy, so a
        // later drop reconnects quickly instead of escalating the backoff.
        attempts = openedAt > 0 && Date.now() - openedAt < 3_000 ? attempts + 1 : 0;
        openedAt = 0;
        if (attempts > 5) {
          term.write("\r\n\x1b[2m[conexão com o terminal caiu. Use \"Reconectar terminal\".]\x1b[0m\r\n");
          return;
        }
        const delay = Math.min(15_000, 500 * 2 ** attempts);
        window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(connect, delay);
      };
      ws.onerror = () => { try { ws.close(); } catch { /* already closed */ } };
    };
    scheduleFit();
    if (!mobile) term.focus();
    connect();
    sendRunRef.current = (text) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(encoder.encode(`${text}\n`));
      else pendingRun = text;
    };
    if (pendingRunRef.current) {
      const pending = pendingRunRef.current;
      pendingRunRef.current = null;
      sendRunRef.current(pending);
    }
    term.onData((data) => { if (socket?.readyState === WebSocket.OPEN) socket.send(encoder.encode(data)); });
    term.onResize(({ cols, rows }) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "resize", cols, rows })); });
    heartbeatTimer = window.setInterval(() => {
      const ws = socket;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      // A half-open socket (backgrounded tab, network switch) never fires
      // "close"; probe it and force a reconnect when the server stops replying.
      if (document.visibilityState === "visible" && sawPong && lastSeen > 0 && Date.now() - lastSeen > 45_000) {
        try { ws.close(); } catch { /* ignore */ }
        return;
      }
      try { ws.send(JSON.stringify({ type: "ping" })); } catch { /* ignore */ }
    }, 15_000);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      scheduleFit(repaint);
      const ws = socket;
      if (!ws) {
        // A reconnect scheduled while the tab was hidden was throttled; run it now.
        if (reconnectTimer) { window.clearTimeout(reconnectTimer); reconnectTimer = 0; connect(); }
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      sendResize(ws);
      try { ws.send(JSON.stringify({ type: "ping" })); } catch { /* ignore */ }
      window.clearTimeout(probeTimer);
      probeTimer = window.setTimeout(() => {
        if (!disposed && sawPong && Date.now() - lastSeen > 5_000) { try { ws.close(); } catch { /* ignore */ } }
      }, 6_000);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("pageshow", onVisible);
    resizeObserver = new ResizeObserver(() => scheduleFit());
    resizeObserver.observe(host);
    // If the terminal was created before the webfont finished loading, the
    // cached cell metrics stay wrong and text renders blurred/blocky.
    if (typeof document.fonts?.ready?.then === "function") {
      void document.fonts.ready.then(() => scheduleFit(repaint)).catch(() => undefined);
    }
    return () => {
      disposed = true;
      linkDisposable.dispose();
      resizeObserver?.disconnect();
      if (fitFrame) cancelAnimationFrame(fitFrame);
      window.clearTimeout(reconnectTimer);
      window.clearTimeout(probeTimer);
      window.clearInterval(heartbeatTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("pageshow", onVisible);
      sendRunRef.current = null;
      socket?.close();
      term.dispose();
      termRef.current = null;
    };
  }, [session.id, theme]);

  useEffect(() => {
    if (clearNonce > 0) termRef.current?.clear();
  }, [clearNonce]);

  useEffect(() => {
    if (!runRequest) return;
    if (sendRunRef.current) sendRunRef.current(runRequest.text);
    else pendingRunRef.current = runRequest.text;
  }, [runRequest]);

  useEffect(() => {
    if (focusNonce > 0) termRef.current?.focus();
  }, [focusNonce]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !mobile) return;
    let start: { x: number; y: number } | null = null;
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      start = touch ? { x: touch.clientX, y: touch.clientY } : null;
    };
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!start || !touch) return;
      if (Math.abs(touch.clientX - start.x) > 12 || Math.abs(touch.clientY - start.y) > 18) {
        termRef.current?.blur();
      }
    };
    host.addEventListener("touchstart", onStart, { passive: true });
    host.addEventListener("touchmove", onMove, { passive: true });
    return () => {
      host.removeEventListener("touchstart", onStart);
      host.removeEventListener("touchmove", onMove);
    };
  }, [mobile]);

  return <div className="min-h-0 h-full w-full" ref={hostRef} />;
}
