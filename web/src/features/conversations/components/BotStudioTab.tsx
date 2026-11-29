import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, Bot, Globe2, Timer, X } from "@jeff/icons";
import { PixelSpinner } from "@jeff/ui";
import type { Project } from "../../../shared/api";
import { ApiError } from "../../../shared/api";
import { chatDisplayName, chatJeffs, chatSessionTitle, sessionSubject, useChats, type JeffChat } from "../store";
import { defaultModel, useAI } from "../../providers/store";
import { useApp } from "../../../app/store";
import { useJeffDrafts } from "../../agents/drafts";
import { agentApi, isActive, type NativeMessage } from "../../agents/api";
import { useAgentChat } from "../../agents/useAgentChat";
import { AgentComposer, type AgentAttachment } from "./AgentComposer";
import ChatMessages from "./ChatMessages";
import ChatModelUsage from "./ChatModelUsage";
import ConversationEffortPicker from "./ConversationEffortPicker";
import ApprovalCard from "./ApprovalCard";
import BotAvatar from "../../agents/components/BotAvatar";
import { unlockBotSound } from "../sound";
import { Button } from "@jeff/ui/app";
import { Dialog, DialogBody } from "faang-ui";
import { cx } from "@jeff/ui";
import AgentToolPicker from "./AgentToolPicker";
import ScopedFiles from "../../agents/components/ScopedFiles";
const BotBrowserPanel = lazy(() => import("../../rooms/BotBrowserPanel"));
const AgentTerminalPanel = lazy(() => import("./AgentTerminalPanel"));

interface Props {
  project: Project;
  conversationId: string;
  channelId?: string;
  mobile?: boolean;
  embedded?: boolean;
  compact?: boolean;
  headerControl?: ReactNode;
}

export default function BotStudioTab({ project, conversationId, channelId, mobile = false, embedded = false, compact = false, headerControl }: Props) {
  const stored = useChats((s) => s.byProject[project.id]);
  const [threadId, setThreadId] = useState(conversationId);
  const chat = stored?.chats.find((item) => item.id === threadId) ?? null;
  const jeffs = useMemo(() => chatJeffs(stored, conversationId), [stored?.jeffs, stored?.chats, conversationId]);
  const config = useAI((s) => s.config);
  const models = useAI((s) => s.models);
  const modelError = useAI((s) => s.error);
  const native = useAgentChat(project.id, chat?.id);
  const [sending, setSending] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [queued, setQueued] = useState<Array<{ text: string; attachments: AgentAttachment[] }>>([]);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  useEffect(() => {
    setThreadId(conversationId);
  }, [conversationId]);

  const draftKey = `${project.id}:dev:${chat?.id ?? "new"}`;
  const text = useJeffDrafts((s) => s.drafts[draftKey] ?? "");
  const setDraft = useJeffDrafts((s) => s.setDraft);
  const clearDraft = useJeffDrafts((s) => s.clearDraft);
  const busy = native.busy || sending;
  const scroller = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const previousChat = useRef<string | undefined>(undefined);
  const previousCount = useRef(0);
  const sendLock = useRef(false);
  const lastTop = useRef(0);
  const programmaticScroll = useRef(false);
  const settleTimer = useRef(0);
  const touchStartTop = useRef(0);
  const pendingScroll = useRef<{ height: number; top: number } | null>(null);
  const pendingRequest = useRef<{ text: string; id: string } | null>(null);
  const lastRun = native.runs.find((run) => !run.parentId);
  // Stopping is not a failure: never keep "Execution cancelled" pinned below
  // the conversation as a red banner.
  const lastRunError = lastRun && lastRun.state === "failed" ? lastRun.error : "";
  const lastError = /cancel|abort|interromp/i.test(lastRunError) ? "" : lastRunError;
  const bannerError = /cancel|abort|interromp/i.test(native.error) ? "" : native.error;
  const title = chatDisplayName(stored, chat);

  /** Pin to the end and ignore the scroll events this move generates. */
  function pinToBottom() {
    const element = scroller.current;
    if (!element) return;
    programmaticScroll.current = true;
    window.clearTimeout(settleTimer.current);
    element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
    settleTimer.current = window.setTimeout(() => {
      programmaticScroll.current = false;
    }, 150);
  }

  useEffect(() => {
    const refresh = () => { void native.refresh(true); };
    window.addEventListener("jeff:refresh-chat", refresh);
    return () => window.removeEventListener("jeff:refresh-chat", refresh);
  }, [native.refresh]);
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);
  useEffect(() => {
    follow.current = true;
    setAtBottom(true);
    setQueued([]);
    pendingScroll.current = null;
    lastTop.current = 0;
    programmaticScroll.current = false;
    window.clearTimeout(settleTimer.current);
    previousChat.current = chat?.id;
    previousCount.current = 0;
  }, [chat?.id]);
  // The markdown and step list can grow after the first paint. Keep the view
  // pinned to the end when the user has not scrolled up, and force it to the
  // end after a project/chat switch even if an intermediate scroll event fired.
  useEffect(() => {
    if (!scroller.current) return;
    const force = previousChat.current !== chat?.id || (previousCount.current === 0 && native.messages.length > 0);
    previousChat.current = chat?.id;
    previousCount.current = native.messages.length;
    if (!follow.current && !force) return;
    follow.current = true;
    // Force the pin even if a layout scroll event arrives before the frame.
    pinToBottom();
    const frame = requestAnimationFrame(() => {
      if (follow.current) pinToBottom();
    });
    return () => cancelAnimationFrame(frame);
  }, [chat?.id, native.messages, native.approvals, busy]);
  useEffect(() => {
    const content = contentRef.current;
    const element = scroller.current;
    if (!content || !element || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!follow.current) return;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (follow.current) pinToBottom();
      });
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [chat?.id]);
  useLayoutEffect(() => {
    if (pendingScroll.current && scroller.current) {
      scroller.current.scrollTop = pendingScroll.current.top + scroller.current.scrollHeight - pendingScroll.current.height;
      pendingScroll.current = null;
    }
  }, [native.messages.length]);

  const sendNowRef = useRef<(value: string, attachments: AgentAttachment[]) => Promise<void>>(async () => undefined);
  const [optimistic, setOptimistic] = useState<NativeMessage | null>(null);

  async function sendNow(value: string, attachments: AgentAttachment[]) {
    if (!chat || !jeffs.length || sendLock.current) return;
    if (value.trim() === "/clear") {
      await Promise.all(jeffs.map((jeff) => agentApi.switchSession(project.id, jeff.id, null, chat.id).catch(() => undefined)));
      clearDraft(draftKey);
      await native.refresh(true);
      return;
    }
    // The backend router chooses who answers; an @handle in the text wins.
    sendLock.current = true; setSending(true); native.setError(""); follow.current = true;
    const subject = sessionSubject(value);
    if (subject && !chat.subject?.trim()) useChats.getState().updateChat(project.id, chat.id, { subject });
    useChats.getState().touchConversation(project.id, chat.id);
    const identity = JSON.stringify([chat.id, "router", value, attachments, jeffs.map((jeff) => jeff.id)]);
    const requestId = pendingRequest.current?.text === identity ? pendingRequest.current.id : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    pendingRequest.current = { text: identity, id: requestId };
    setOptimistic({
      id: `optimistic-${requestId}`,
      chatId: chat.id,
      jeffId: jeffs[0]?.id,
      role: "user",
      content: value,
      status: "running",
      createdAt: Date.now(),
      seq: 9_000_000_000,
    });
    try {
      const settings = chat.jeffSettings ?? {};
      const fallbackModel = defaultModel(models, config);
      await agentApi.start(project.id, {
        requestId,
        chatId: chat.id,
          channelId,
        agentId: "router",
        text: value,
        agents: jeffs.map((jeff) => ({
          ...jeff,
          model: settings[jeff.id]?.model || jeff.model || fallbackModel,
          effort: settings[jeff.id]?.effort ?? jeff.effort,
          engine: settings[jeff.id]?.engine || jeff.engine || "opencode",
          chatId: chat.id,
          channelId,
        })),
        attachments,
      });
      pendingRequest.current = null; clearDraft(draftKey); await native.refresh();
    } catch (e) {
      native.setError(
        e instanceof ApiError && e.status === 413
          ? "O anexo é grande demais para o servidor. Remova alguma imagem e tente de novo."
          : e instanceof Error ? e.message : "Não foi possível iniciar a execução",
      );
    }
    finally { setOptimistic(null); sendLock.current = false; setSending(false); }
  }
  sendNowRef.current = sendNow;

  // A question blocks the run: bring it into view instead of leaving it below
  // the fold where it looks like nothing happened.
  useEffect(() => {
    if (native.questions.length === 0) return;
    follow.current = true;
    setAtBottom(true);
    const frame = requestAnimationFrame(() => pinToBottom());
    return () => cancelAnimationFrame(frame);
  }, [native.questions.length]);

  useEffect(() => {
    if (busy || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    void sendNowRef.current(next.text, next.attachments);
  }, [busy, queued]);

  async function send(value: string, attachments: AgentAttachment[]) {
    if (!chat || !jeffs.length) return;
    if (busy) {
      setQueued((current) => [...current, { text: value, attachments }]);
      clearDraft(draftKey);
      return;
    }
    await sendNowRef.current(value, attachments);
  }
  async function stop() {
    try {
      const active = native.runs.filter(isActive);
      if (active.length > 0) {
        await Promise.all(active.map((run) => agentApi.cancel(project.id, run.id)));
      } else if (native.busy) {
        // A run can be stuck in `waiting` with no live task token (for example
        // after an MCP question timed out). Cancel by project in that case.
        await agentApi.cancelProject(project.id);
      }
      native.setError("");
      await native.refresh(true);
    } catch (e) {
      native.setError(e instanceof Error ? e.message : "Falha ao cancelar");
    }
  }
  function older() {
    if (native.loading || !native.hasMore) return;
    follow.current = false;
    if (scroller.current) pendingScroll.current = { height: scroller.current.scrollHeight, top: scroller.current.scrollTop };
    void native.older();
  }

  if (!chat) {
    return (
      <div className="flex h-full min-h-0 w-full flex-1 items-center justify-center p-6">
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <span className="flex size-11 items-center justify-center rounded-2xl bg-background-secondary-default text-text-tertiary"><Bot size={20} /></span>
          <strong className="text-title-3-medium text-text-primary">Conversa não encontrada</strong>
          <p className="text-caption-1-regular text-text-secondary">Ela pode ter sido apagada. Escolha um Jeff na barra ao lado.</p>
        </div>
      </div>
    );
  }

  const browserToolMessage = [...native.messages].reverse().find((message) => /^browser_/.test(message.title ?? ""));
  const browserUsed = Boolean(browserToolMessage);
  const browserAgents = jeffs.map((jeff) => ({ id: jeff.id, name: jeff.name }));
  const browserAgentId = browserToolMessage?.jeffId ?? jeffs[0]?.id;
  const leadAgent = jeffs[0];
  const threads: JeffChat[] = leadAgent && stored
    ? stored.chats.filter((item) => item.participantIds?.includes(leadAgent.id))
    : [];

  function selectThread(id: string) {
    setThreadId(id);
    useChats.getState().setActiveChat(project.id, id);
    useChats.getState().touchConversation(project.id, id);
    useApp.getState().markChatNotificationsRead(id);
  }

  function newThread() {
    if (!leadAgent) return;
    const created = useChats.getState().createConversation(project.id, [leadAgent.id]);
    if (created) selectThread(created.id);
  }

  function branchHere() {
    if (!threadId || !stored || !leadAgent) return;
    const created = useChats.getState().createConversation(project.id, [leadAgent.id], {
      name: `${chatSessionTitle(stored, chat!)} (branch)`,
    });
    if (!created) return;
    const messages = stored.messages
      .filter((message) => message.chatId === threadId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    for (const message of messages) {
      useChats.getState().addMessage(project.id, {
        ...message,
        id: `branch-${created.id}-${message.id}`,
        chatId: created.id,
        pending: false,
      });
    }
    selectThread(created.id);
  }

  const framed = !embedded;
  const chatView = <div className={cx("flex h-full min-h-0 w-full flex-1 gap-0 overflow-hidden", mobile && "m-devchat")} onPointerDown={unlockBotSound}>
    <section className={cx(
      "relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background-full",
      framed && "max-[900px]:rounded-none max-[900px]:border-0 max-[900px]:shadow-none min-[901px]:rounded-3xl min-[901px]:border min-[901px]:border-border-button-white min-[901px]:shadow-sidebar",
    )}>
      {embedded && headerControl ? <div className="absolute end-2 top-2 z-20">{headerControl}</div> : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {threads.length > 0 || leadAgent ? (
          <div className="flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto border-b border-separator-border px-2 py-1.5" role="tablist" aria-label="Threads desta conversa">
            {threads.map((thread) => (
              <button
                type="button"
                role="tab"
                key={thread.id}
                aria-selected={thread.id === threadId}
                onClick={() => selectThread(thread.id)}
                className={cx(
                  "max-w-[180px] shrink-0 truncate rounded-full px-2.5 py-1 text-caption-1-regular",
                  thread.id === threadId ? "bg-accent-500/15 text-text-primary" : "text-text-secondary hover:bg-background-secondary-hover",
                )}
              >
                {chatSessionTitle(stored, thread)}
              </button>
            ))}
            <button type="button" onClick={newThread} aria-label="Nova thread" title="Nova thread" className="shrink-0 rounded-full px-2 text-text-secondary hover:text-text-primary">+</button>
            <button type="button" onClick={branchHere} aria-label="Branch daqui" title="Branch daqui" className="shrink-0 rounded-full px-2 text-text-secondary hover:text-text-primary">⑂</button>
          </div>
        ) : null}
        <div
          ref={scroller}
          data-jeff-scroller
          className={cx("min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-x-none", mobile && "m-devchat__scroll")}
          onScroll={(event) => {
            const el = event.currentTarget;
            if (programmaticScroll.current) { lastTop.current = el.scrollTop; return; }
            lastTop.current = el.scrollTop;
            // Only reaching the end turns following back on. Layout shifts and
            // scroll anchoring must never switch it off; the wheel/touch
            // handlers below detect a deliberate scroll up.
            const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            if (atEnd) follow.current = true;
            setAtBottom(atEnd);
          }}
          onWheel={(event) => {
            if (event.deltaY < 0 && event.currentTarget.scrollTop > 8) follow.current = false;
          }}
          onTouchStart={(event) => { touchStartTop.current = event.currentTarget.scrollTop; }}
          onTouchMove={(event) => {
            if (event.currentTarget.scrollTop < touchStartTop.current - 4) follow.current = false;
          }}
        >
          <div key={chat.id} ref={contentRef} className={cx("jeff-view-in mx-auto flex min-h-full w-full min-w-0 max-w-[860px] flex-col gap-2 overflow-x-hidden [&_img]:max-w-full [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto", mobile ? "px-3 pt-4 pb-3" : compact ? (embedded ? "px-4 pt-10 pb-2" : "px-4 pt-4 pb-2") : "px-7 pt-6 pb-3")}>
            {native.hasMore && <Button variant="ghost" size="small" disabled={native.loading} onClick={older}>{native.loading ? <><PixelSpinner size={14} /> Carregando mensagens antigas…</> : "Carregar mensagens anteriores"}</Button>}
            {!stored?.hydrated ? <div className="my-auto flex items-center justify-center gap-2 py-8 text-caption-1-regular text-text-tertiary"><PixelSpinner size={16} /> Carregando conversas…</div>
              : !jeffs.length ? <div className="my-auto flex flex-col items-center gap-3 px-6 py-10 text-center"><span className="flex size-12 items-center justify-center rounded-2xl bg-accent-500/10 text-accent-500"><Bot size={22} /></span><strong className="text-title-3-medium">Esta conversa ficou sem Jeffs.</strong><p className="max-w-sm text-caption-1-regular text-text-secondary">Adicione um Jeff nas configurações da conversa.</p></div>
              : !native.messages.length && !busy ? (
                  <div className="my-auto flex flex-col items-center gap-3 px-4 py-10 text-center"><div className="flex -space-x-2">{jeffs.slice(0, 4).map((jeff) => <BotAvatar key={jeff.id} bot={jeff} size={38} className="rounded-full bg-background-primary-default ring-2 ring-background-primary-default" />)}</div><strong className="text-title-3-medium">Escreva sua mensagem.</strong><p className="max-w-md text-caption-1-regular text-text-secondary">Pergunte, peça uma alteração ou anexe um arquivo. Cada conversa tem o próprio histórico.</p></div>) : null}
            <ChatMessages messages={optimistic ? [...native.messages, optimistic] : native.messages} jeffs={jeffs} runs={native.runs} project={project} mobile={mobile} compact={compact} questions={native.questions} onAnswer={(id, answer) => { void agentApi.answer(project.id, id, answer).catch((e) => native.setError(String(e))); }} />
            {native.approvals.map((approval) => <ApprovalCard key={approval.id} agentName={jeffs.find((a) => a.id === approval.agentId)?.name ?? "Jeff"} name={approval.name} arguments={approval.arguments} onApprove={() => void agentApi.approve(project.id, approval.id, true).catch((e) => native.setError(String(e)))} onReject={() => void agentApi.approve(project.id, approval.id, false).catch((e) => native.setError(String(e)))} />)}
            {native.compacting && <p role="status" className="text-center text-caption-2-regular text-text-tertiary">Compactando contexto; histórico preservado…</p>}
            {(bannerError || lastError) && <p role="alert" className="rounded-xl border border-red-500/30 p-3 text-sm text-red-500">{bannerError || `Última execução: ${lastError}`}</p>}
          </div>
        </div>
        {jeffs.length > 0 && !atBottom && <button type="button" onClick={() => { follow.current = true; setAtBottom(true); scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }} className="absolute bottom-3 left-1/2 z-10 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-border-button-default bg-background-secondary-default text-text-secondary shadow-sidebar" aria-label="Ir para o fim da conversa"><ArrowDown size={15} /></button>}
      </div>
      {browserUsed ? (
        <div className="mx-auto flex w-full max-w-[860px] items-center gap-2 px-3 pt-1.5">
          <button
            type="button"
            onClick={() => setBrowserOpen(true)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-border-button-default bg-background-secondary-default px-2.5 py-1.5 text-start text-caption-1-regular text-text-secondary transition-colors hover:bg-background-secondary-hover"
          >
            <Globe2 size={14} className="shrink-0 text-accent-500" />
            <span className="min-w-0 flex-1 truncate">O agente está usando o navegador</span>
            <span className="shrink-0 font-medium text-accent-600">Ver ao vivo</span>
          </button>
        </div>
      ) : null}
      {queued.length > 0 ? (
        <div className="mx-auto w-full max-w-[860px] px-3 pt-1.5">
          <div className="flex min-w-0 items-center gap-2 rounded-xl border border-border-button-default bg-background-secondary-default px-2.5 py-1.5 text-caption-2-regular text-text-secondary">
            <Timer size={13} className="shrink-0 text-accent-600" />
            <span className="min-w-0 flex-1 truncate">
              {queued.length} mensagem{queued.length === 1 ? "" : "s"} na fila — envio após a execução atual
              {queued[0]?.text ? `: ${queued[0].text}` : ""}
            </span>
            <button type="button" onClick={() => setQueued([])} className="shrink-0 text-caption-2-regular text-text-tertiary underline-offset-2 hover:text-text-primary hover:underline">Limpar</button>
          </div>
        </div>
      ) : null}
      {jeffs.length > 0 && <div className={cx("shrink-0", mobile && "m-session-composer")}>
        {modelError && <p role="alert" className="px-3 text-xs text-text-error-primary">{modelError}</p>}
        <AgentComposer value={text} onChange={(value) => setDraft(draftKey, value)} onSend={(value, files) => void send(value, files)} onStop={() => void stop()} busy={busy}
          placeholder="Pergunte ao Jeff…"
          history={native.messages.filter((m) => m.role === "user").map((m) => m.content)}
          leadingControls={<><ChatModelUsage projectId={project.id} chat={chat!} jeffs={jeffs} chatName={title} /><ConversationEffortPicker projectId={project.id} chat={chat!} jeffs={jeffs} /><AgentToolPicker tool="browser" onOpen={() => setBrowserOpen(true)} /><AgentToolPicker tool="terminal" onOpen={() => setTerminalOpen(true)} /><Button variant="ghost" size="small" onClick={() => setFilesOpen(true)}>Arquivos</Button></>}
          members={jeffs} />
      </div>}
      <Dialog open={filesOpen} onOpenChange={setFilesOpen} title="Arquivos desta conversa e do Jeff" closeLabel="Fechar" width={560}>
        <DialogBody className="flex flex-col gap-4 p-4">
          <div className="flex flex-col gap-2">
            <strong className="text-body-2-medium text-text-primary">Nesta conversa</strong>
            <ScopedFiles projectId={project.id} chatId={chat?.id} emptyLabel="Nenhum arquivo criado nesta conversa." />
          </div>
          {jeffs[0] ? (
            <div className="flex flex-col gap-2">
              <strong className="text-body-2-medium text-text-primary">Criados por {jeffs[0].name}</strong>
              <ScopedFiles projectId={project.id} agentId={jeffs[0].id} emptyLabel="Este Jeff ainda não criou arquivos." />
            </div>
          ) : null}
        </DialogBody>
      </Dialog>
    </section>
    {!mobile ? (
      <Dialog
        open={browserOpen}
        onOpenChange={setBrowserOpen}
        title="Navegador do agente"
        description="A mesma página que o agente vê. Assuma o controle para clicar e digitar você mesmo."
        closeLabel="Fechar"
        width={980}
      >
        <DialogBody className="p-0">
          <div className="ws-agent-tool-modal">
            <Suspense fallback={<div className="ws-tool-loading"><PixelSpinner size={16} /> Abrindo navegador…</div>}>
              <BotBrowserPanel
                project={project}
                bots={browserAgents}
                initialAgentId={browserAgentId}
              />
            </Suspense>
          </div>
        </DialogBody>
      </Dialog>
    ) : mobile && browserOpen ? (
      <div className="bot-browser-mobile" role="dialog" aria-modal="true" aria-label="Navegador do agente">
        <header className="bot-browser-mobile__head">
          <span className="min-w-0 flex-1">
            <strong>Navegador do agente</strong>
            <small>A mesma página que o agente vê; assuma o controle quando quiser.</small>
          </span>
          <button type="button" className="bot-browser-mobile__close" aria-label="Fechar navegador" onClick={() => setBrowserOpen(false)}>
            <X size={18} />
          </button>
        </header>
        <div className="bot-browser-mobile__body">
          <Suspense fallback={<div className="ws-tool-loading"><PixelSpinner size={16} /> Abrindo navegador…</div>}>
            <BotBrowserPanel
              project={project}
              bots={browserAgents}
              initialAgentId={browserAgentId}
            />
          </Suspense>
        </div>
      </div>
    ) : null}
    {!mobile ? (
      <Dialog
        open={terminalOpen}
        onOpenChange={setTerminalOpen}
        title="Terminal do agente"
        description="O terminal do projeto, no mesmo repo da conversa."
        closeLabel="Fechar"
        width={1000}
      >
        <DialogBody className="p-0">
          <div className="ws-agent-terminal-modal">
            <Suspense fallback={<div className="ws-tool-loading"><PixelSpinner size={16} /> Abrindo terminal…</div>}>
              <AgentTerminalPanel project={project} />
            </Suspense>
          </div>
        </DialogBody>
      </Dialog>
    ) : mobile && terminalOpen ? (
      <div className="bot-browser-mobile" role="dialog" aria-modal="true" aria-label="Terminal do agente">
        <header className="bot-browser-mobile__head">
          <span className="min-w-0 flex-1">
            <strong>Terminal do agente</strong>
            <small>O terminal do projeto, no mesmo repo da conversa.</small>
          </span>
          <button type="button" className="bot-browser-mobile__close" aria-label="Fechar terminal" onClick={() => setTerminalOpen(false)}>
            <X size={18} />
          </button>
        </header>
        <div className="bot-browser-mobile__body">
          <Suspense fallback={<div className="ws-tool-loading"><PixelSpinner size={16} /> Abrindo terminal…</div>}>
            <AgentTerminalPanel project={project} mobile />
          </Suspense>
        </div>
      </div>
    ) : null}
  </div>;
  return chatView;
}
