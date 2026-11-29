import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Copy, X } from "@jeff/icons";
import { PixelSpinner } from "@jeff/ui";
import type { AiMessage } from "../../../app/store";
import type { Project } from "../../../shared/api";
import type { ChatJeff } from "../store";
import { agentApi, isActive, type AgentQuestionPrompt, type AgentRun, type NativeMessage } from "../../agents/api";
import { TranscriptMessage, toolLabel } from "./AgentTranscript";
import { stepDuration, toolError, toolStep } from "../steps";
import AgentQuestionCard from "./AgentQuestionCard";
import BotAvatar from "../../agents/components/BotAvatar";
import { Button } from "@jeff/ui/app";
import { cx } from "@jeff/ui";

/** The harnesses report a whole text part at the end of each step, so the
 * reveal is paced here: each new chunk types in instead of popping at once. */
const REVEAL_MS = 45;
const REVEAL_FACTOR = 0.16;

const transcriptCache = new WeakMap<NativeMessage, AiMessage>();
function messageOrder(a: NativeMessage, b: NativeMessage): number {
  if (a.seq != null && b.seq != null) return a.seq - b.seq;
  if (a.seq != null) return -1;
  if (b.seq != null) return 1;
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}
function toTranscriptMessage(message: NativeMessage): AiMessage {
  const cached = transcriptCache.get(message);
  if (cached) return cached;
  const result: AiMessage = {
    id: message.id,
    role: message.role === "system" || message.role === "activity" ? "assistant" : message.role,
    text: message.content,
    detail: message.detail,
    title: message.title,
    status: message.status,
    createdAt: message.createdAt,
  };
  transcriptCache.set(message, result);
  return result;
}

function short(value: string): string {
  const text = value.trim().replace(/\s+/g, " ");
  return text.length <= 80 ? text : `${text.slice(0, 79)}…`;
}

function fallbackActivity(message: NativeMessage): string {
  const name = (message.title ?? "").toLowerCase();
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(message.content ?? "{}");
    if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
  } catch {
    // Tool output is not always JSON; the label below is enough.
  }
  const path = typeof args.path === "string" ? short(args.path) : "";
  const query = typeof args.query === "string" ? short(args.query) : "";
  if (name === "read_file") return path ? `leu \`${path}\`` : "leu um arquivo";
  if (name === "edit_file" || name === "write_file") return path ? `editou \`${path}\`` : "editou um arquivo";
  if (name === "delete_file") return path ? `removeu \`${path}\`` : "removeu um arquivo";
  if (name === "search") return query ? `pesquisou por \`${query}\`` : "pesquisou no repo";
  if (name === "list_files") return "listou arquivos do repo";
  if (name === "shell") return "executou um comando no repo";
  if (name === "read_skill") return "consultou uma skill";
  if (name === "search_history") return "consultou o histórico";
  if (name === "search_memory") return "consultou a memória do repo";
  if (name === "remember") return "salvou uma memória do repo";
  if (name === "fetch_url") return "consultou um link";
  if (name === "read_artifact") return "leu um anexo";
  if (name === "ask_agent" || name === "delegate") return "passou uma tarefa para outro Jeff";
  if (name === "context_reset") return "iniciou um novo contexto";
  if (name === "pin_message" || name === "unpin_message") return "atualizou mensagens fixadas";
  if (name === "review_memories") return "revisou as memórias da conversa";
  if (name.startsWith("email_")) return "consultou o e-mail";
  if (name === "mcp_list") return "listou as ferramentas da integração";
  if (name === "mcp_call") return "usou uma integração";
  return "usou uma ferramenta";
}

interface Props {
  messages: NativeMessage[];
  jeffs: ChatJeff[];
  runs: AgentRun[];
  project: Project;
  mobile: boolean;
  compact?: boolean;
  questions?: AgentQuestionPrompt[];
  onAnswer?: (id: string, answer: string) => void | Promise<void>;
}

function Elapsed({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const seconds = Math.max(1, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return <span className="tabular-nums">{seconds}s</span>;
  return <span className="tabular-nums">{Math.floor(seconds / 60)}m {String(seconds % 60).padStart(2, "0")}s</span>;
}

function timeLabel(value: number): string {
  return new Date(value).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function useStreamedText(message: NativeMessage, mobile: boolean): string {
  // Only messages that just landed are typed out; history renders at once.
  const animate = useRef(Date.now() - message.createdAt < 15_000);
  const target = useRef(message.content.length);
  target.current = message.content.length;
  const [shown, setShown] = useState(() => (animate.current ? 0 : message.content.length));
  useEffect(() => {
    if (!animate.current) return;
    // Phones repaint Markdown slower; reveal in fewer, larger steps.
    const interval = mobile ? 120 : REVEAL_MS;
    const factor = mobile ? 0.45 : REVEAL_FACTOR;
    const timer = window.setInterval(() => {
      setShown((current) => {
        const goal = target.current;
        if (current >= goal) return current;
        return Math.min(goal, current + Math.max(1, Math.ceil((goal - current) * factor)));
      });
    }, interval);
    return () => window.clearInterval(timer);
  }, [mobile]);
  if (shown >= message.content.length) return message.content;
  let end = shown;
  // Never split a surrogate pair while typing.
  const code = message.content.charCodeAt(end - 1);
  if (end > 1 && code >= 0xd800 && code <= 0xdbff) end -= 1;
  return message.content.slice(0, end);
}

function StreamedTranscript({ message, project, mobile }: { message: NativeMessage; project: Project; mobile: boolean }) {
  const text = useStreamedText(message, mobile);
  const value = useMemo(() => ({ ...toTranscriptMessage(message), text }), [message, text]);
  return (
    <TranscriptMessage
      message={value}
      projectId={project.id}
      projectRoot={project.root}
    />
  );
}

function UserMessage({ message, project }: { message: NativeMessage; project: Project }) {
  return (
    <article data-testid="chat-user-message" className="jeff-msg-in group/msg flex min-w-0 flex-col items-end gap-1 py-1.5">
      <p className="max-w-[min(78%,620px)] rounded-[18px] rounded-br-[6px] bg-background-tertiary-default px-3.5 py-2 text-[14px] leading-[1.65] whitespace-pre-wrap break-words text-text-primary">
        {message.content}
      </p>
      <div className="flex items-center gap-1.5 text-[11px] text-text-tertiary">
        <span>{timeLabel(message.createdAt)}</span>
        <CopyMessageButton content={message.content} label="Copiar mensagem" />
        <PinMessageButton projectId={project.id} message={message} label="Fixar mensagem" />
      </div>
    </article>
  );
}

function AgentMessage({ message, jeff, project, grouped, mobile }: {
  message: NativeMessage;
  jeff: ChatJeff;
  project: Project;
  grouped: boolean;
  mobile: boolean;
}) {
  return (
    <article data-testid="chat-agent-message" className="jeff-msg-in group/msg flex min-w-0 gap-3 py-1.5">
      <div className="w-[40px] shrink-0">{grouped ? null : <BotAvatar bot={jeff} size={40} />}</div>
      <div className="min-w-0 flex-1">
        {grouped ? null : (
          <div className="mb-0.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <strong className="truncate text-[13.5px] font-semibold text-text-primary">{jeff.name}</strong>
            <span className="text-[11px] text-text-tertiary">{timeLabel(message.createdAt)}</span>
            <CopyMessageButton content={message.content} label="Copiar resposta" />
            <PinMessageButton projectId={project.id} message={message} label="Fixar resposta" />
          </div>
        )}
        <div className="md min-w-0 [&_p:first-child]:mt-0 [&_pre:first-child]:mt-0 [&_ul:first-child]:mt-0 [&_ol:first-child]:mt-0 [&_p:last-child]:mb-0 [&_pre:last-child]:mb-0 [&_ul:last-child]:mb-0 [&_ol:last-child]:mb-0">
          <StreamedTranscript message={message} project={project} mobile={mobile} />
        </div>
        {grouped ? (
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-text-tertiary">
            <span>{timeLabel(message.createdAt)}</span>
            <CopyMessageButton content={message.content} label="Copiar resposta" />
            <PinMessageButton projectId={project.id} message={message} label="Fixar resposta" />
          </div>
        ) : null}
      </div>
    </article>
  );
}

function CopyMessageButton({ content, label }: { content: string; label: string }) {
  const [copied, setCopied] = useState(false);
  function copy() {
    void navigator.clipboard?.writeText(content).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }
  return (
    <Button
      variant="ghost"
      size="xs"
      iconOnly
      aria-label={copied ? "Copiado" : label}
      title={copied ? "Copiado" : label}
      className="message-copy size-5 text-text-tertiary"
      onClick={copy}
    >
      <span className="relative inline-flex size-3.5 items-center justify-center" aria-hidden="true">
        <Copy className={cx("absolute transition-all duration-200", copied ? "scale-50 opacity-0" : "scale-100 opacity-100")} size={12} />
        <Check className={cx("absolute transition-all duration-200", copied ? "scale-100 opacity-100" : "scale-50 opacity-0")} size={12} />
      </span>
    </Button>
  );
}

function stepLabel(message: NativeMessage): string {
  return toolStep(message).label;
}

function StepItem({ message }: { message: NativeMessage }) {
  const view = toolStep(message);
  const error = view.error ?? toolError(message);
  const duration = stepDuration(message.durationMs);
  const running = message.status === "running";
  const failed = message.status === "error";
  const [allInput, setAllInput] = useState(false);
  const [whole, setWhole] = useState(false);
  return (
    <div
      data-testid="chat-step"
      className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 py-0.5 text-[12.5px] leading-relaxed text-text-secondary"
    >
      <span className={cx(
        "mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full",
        failed ? "bg-status-rose-background text-status-rose-text" : running ? "text-accent-500" : "bg-status-lime-background text-status-lime-text",
      )}>
        {running ? <PixelSpinner size={14} /> : failed ? <X size={12} /> : <Check size={12} />}
      </span>
      <span className={cx("shrink-0 font-medium", failed ? "text-status-rose-text" : "text-text-primary")}>{view.label}</span>
      {view.note ? null : view.detail ? <code className="min-w-0 max-w-full truncate text-[11.5px] text-text-tertiary" dir="ltr">{view.detail}</code> : null}
      {duration ? <span className="ms-auto shrink-0 tabular-nums text-[11px] text-text-tertiary">{duration}</span> : null}
      {view.note ? (
        <span
          className={cx("basis-full cursor-pointer whitespace-pre-wrap break-words ps-[26px] text-[12px] leading-relaxed text-text-secondary", whole && "cursor-text")}
          title={whole ? undefined : "Ver tudo"}
          onClick={() => setWhole((value) => !value)}
        >
          <span className={cx("block", !whole && "line-clamp-6")}>{view.note}</span>
        </span>
      ) : null}
      {view.input ? (
        <code
          className={cx("basis-full cursor-pointer whitespace-pre-wrap break-words rounded-md bg-background-secondary-default px-2 py-1 text-[11.5px] leading-relaxed text-text-secondary ms-[26px]", whole && "cursor-text")}
          title={allInput ? undefined : "Ver tudo"}
          onClick={() => setAllInput((value) => !value)}
          dir="ltr"
        >
          <span className={cx("block", !allInput && "line-clamp-2")}>{view.input}</span>
        </code>
      ) : null}
      {view.output ? <span className="basis-full ps-[26px] text-[12px] text-text-tertiary">→ {view.output}</span> : null}
      {error ? (
        <span
          className={cx("basis-full cursor-pointer whitespace-pre-wrap break-words ps-[26px] text-[12px] leading-relaxed text-status-rose-text", whole && "cursor-text")}
          title={whole ? undefined : "Ver tudo"}
          onClick={() => setWhole((value) => !value)}
        >
          <span className={cx("block", !whole && "line-clamp-3")}>{error}</span>
        </span>
      ) : null}
    </div>
  );
}

function ThoughtStep({ ms }: { ms: number }) {
  const duration = stepDuration(ms);
  return (
    <div data-testid="chat-thought" className="flex min-w-0 items-center gap-2 py-0.5 text-[12.5px] leading-relaxed text-text-secondary">
      <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-status-lime-background text-status-lime-text"><Check size={12} /></span>
      <span className="font-medium text-text-primary">Pensou</span>
      {duration ? <span className="ms-auto shrink-0 tabular-nums text-[11px] text-text-tertiary">{duration}</span> : null}
    </div>
  );
}

function RunSteps({ steps, working, defaultOpen = false, startedAt }: { steps: NativeMessage[]; working: boolean; defaultOpen?: boolean; startedAt?: number }) {
  const [open, setOpen] = useState(defaultOpen);
  if (steps.length === 0 && !working) return null;
  const labels = [...new Set(steps.map(stepLabel))];
  const current = [...steps].reverse().find((message) => message.status === "running");
  const failed = steps.some((message) => message.status === "error");
  const first = steps.reduce((value, message) => Math.min(value, message.createdAt), Number.POSITIVE_INFINITY);
  const last = steps.reduce((value, message) => Math.max(value, message.createdAt), 0);
  const elapsed = last > first ? Math.max(0, Math.round((last - first) / 1000)) : 0;
  const hasThought = steps.some((message) => message.role === "reasoning");
  const thoughtMs = !hasThought && startedAt && Number.isFinite(first) && first > startedAt ? first - startedAt : 0;
  const stepCount = steps.length + (thoughtMs > 0 ? 1 : 0);
  const summary = working
    ? current ? `${stepLabel(current)}…` : steps.length === 0 ? "Lendo o pedido…" : "Pensando…"
    : `${failed ? "" : "Pronto · "}${stepCount} ${stepCount === 1 ? "passo" : "passos"}${elapsed > 0 ? ` · ${elapsed < 60 ? `${elapsed}s` : `${Math.floor(elapsed / 60)}m ${String(elapsed % 60).padStart(2, "0")}s`}` : ""}`;
  return (
    <div className="my-0.5 max-w-[600px] text-[12.5px]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-ms-1 inline-flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-text-tertiary transition-colors hover:bg-background-primary-hover hover:text-text-secondary"
      >
        {working ? (
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-accent-500" />
        ) : (
          <ChevronDown className={cx("size-3 shrink-0 transition-transform duration-300", open ? "rotate-0" : "-rotate-90")} />
        )}
        <span className={cx("shrink-0", working && "jeff-steps-shimmer")}>{summary}</span>
        {working && labels.length > 0 ? <span className="min-w-0 truncate text-text-tertiary">{labels.slice(0, 3).join(", ")}</span> : null}
      </button>
      {open && steps.length === 0 && working ? (
        <p className="ms-1 mt-0.5 border-s-2 border-separator-border py-1 ps-3 text-[12.5px] text-text-tertiary">Ainda pensando…</p>
      ) : null}
      {open && steps.length > 0 ? (
        <div className="ms-1 mt-0.5 flex flex-col gap-0.5 border-s-2 border-separator-border py-1 ps-3">
          {thoughtMs > 0 ? <ThoughtStep ms={thoughtMs} /> : null}
          {steps.map((message) => <StepItem key={message.id} message={message} />)}
        </div>
      ) : null}
    </div>
  );
}

function StepGroup({ messages, jeff, showAvatar }: { messages: NativeMessage[]; jeff: ChatJeff; showAvatar: boolean }) {
  const working = messages.some((message) => message.status === "running");
  return (
    <div data-testid="chat-step-group" className="jeff-msg-in flex min-w-0 gap-3 py-0.5">
      <div className="flex w-[40px] shrink-0 justify-center">{showAvatar ? <BotAvatar bot={jeff} size={20} /> : null}</div>
      <div className="min-w-0 flex-1"><RunSteps steps={messages} working={working} /></div>
    </div>
  );
}

function ActivityStatus({ jeff, activity, startedAt }: { jeff: ChatJeff; activity: { label: string; detail?: string }; startedAt: number }) {
  return (
    <div className="jeff-msg-in flex min-w-0 gap-3 py-1">
      <div className="w-[40px] shrink-0"><BotAvatar bot={jeff} size={40} /></div>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[12.5px] text-text-secondary">
        <strong className="text-[13px] font-semibold text-text-primary">{jeff.name}</strong>
        <PixelSpinner size={14} className="shrink-0 text-accent-500" />
        <span className="shrink-0 text-accent-600">{activity.label}</span>
        {activity.detail ? <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-text-tertiary" dir="ltr">{activity.detail}</span> : <span className="min-w-0 flex-1" />}
        <Elapsed startedAt={startedAt} />
      </div>
    </div>
  );
}

export default function ChatMessages({
  messages,
  jeffs,
  runs,
  project,
  mobile = false,
  questions = [],
  onAnswer,
}: Props) {
  const ordered = useMemo(() => [...messages].sort(messageOrder), [messages]);
  const activeRuns = runs.filter(isActive);

  function currentActivity(jeff: ChatJeff, run: AgentRun): { label: string; detail?: string } {
    const own = ordered.filter((message) => message.jeffId === jeff.id && message.createdAt >= run.createdAt);
    const last = own[own.length - 1];
    if (!last) return { label: "Pensando" };
    if (last.role === "tool") {
      if (last.status === "running") return { label: toolLabel(toTranscriptMessage(last)), detail: last.activity || fallbackActivity(last) };
      return { label: "Pensando" };
    }
    if (last.role === "reasoning") return { label: last.status === "running" ? "Pensando" : "Processando" };
    if (last.role === "assistant") return { label: last.status === "running" && last.content ? "Respondendo" : "Pensando" };
    return { label: "Pensando" };
  }

  const rows: ReactNode[] = [];
  const groupWindow = 5 * 60 * 1000;
  let lastJeffId: string | null = null;
  let lastJeffAt = 0;
  let pendingSteps: NativeMessage[] = [];
  let pendingJeff: ChatJeff | null = null;
  let pendingShowAvatar = false;

  function flushSteps() {
    if (!pendingJeff || pendingSteps.length === 0) return;
    rows.push(<StepGroup key={`steps-${pendingSteps[0].id}`} messages={pendingSteps} jeff={pendingJeff} showAvatar={pendingShowAvatar} />);
    pendingSteps = [];
    pendingJeff = null;
  }

  for (const message of ordered) {
    if (message.role === "user") {
      flushSteps();
      lastJeffId = null;
      rows.push(<UserMessage key={message.id} message={message} project={project} />);
      continue;
    }
    if (message.role === "system") {
      flushSteps();
      lastJeffId = null;
      rows.push(<p key={message.id} className="py-1 text-center text-[11px] text-text-tertiary">{message.content}</p>);
      continue;
    }
    if (message.role === "error") {
      flushSteps();
      lastJeffId = null;
      rows.push(<p key={message.id} className="rounded-xl bg-status-rose-background px-3 py-2 text-[12px] text-status-rose-text">{message.content}</p>);
      continue;
    }

    const jeff = jeffs.find((item) => item.id === message.jeffId);
    if (!jeff) {
      flushSteps();
      const value = toTranscriptMessage(message);
      rows.push(
        <div key={message.id} className="jeff-msg-in min-w-0">
          <TranscriptMessage message={value} projectId={project.id} projectRoot={project.root} />
        </div>,
      );
      continue;
    }

    const grouped = lastJeffId === jeff.id && message.createdAt - lastJeffAt < groupWindow;
    if (message.role === "activity" || message.role === "tool" || message.role === "reasoning") {
      if (!pendingJeff || pendingJeff.id !== jeff.id) {
        flushSteps();
        pendingJeff = jeff;
        pendingShowAvatar = !grouped;
      }
      pendingSteps.push(message);
      lastJeffId = jeff.id;
      lastJeffAt = message.createdAt;
      continue;
    }
    if (message.role === "assistant") {
      if (!message.content && message.status !== "running") continue;
      flushSteps();
      rows.push(
        <AgentMessage
          key={message.id}
          message={message}
          jeff={jeff}
          project={project}
          grouped={grouped}
          mobile={mobile}
        />,
      );
      lastJeffId = jeff.id;
      lastJeffAt = message.createdAt;
    }
  }

  flushSteps();

  for (const run of activeRuns) {
    if (ordered.some((message) => message.runId === run.id && message.role === "assistant" && message.status === "running")) continue;
    const jeff = jeffs.find((item) => item.id === run.agentId);
    if (!jeff) continue;
    const activity = currentActivity(jeff, run);
    rows.push(
      <ActivityStatus
        key={`run-${run.id}`}
        jeff={jeff}
        activity={activity}
        startedAt={run.createdAt}
      />,
    );
  }

  for (const prompt of questions) {
    const jeff = jeffs.find((item) => item.id === prompt.agentId);
    rows.push(
      <section key={`question-${prompt.id}`} className="jeff-msg-in flex min-w-0 max-w-full items-start gap-2.5">
        <div className="w-[40px] shrink-0">{jeff ? <BotAvatar bot={jeff} size={40} /> : null}</div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {jeff ? <strong className="text-caption-1-semibold text-text-primary">{jeff.name}</strong> : null}
          <AgentQuestionCard
            questions={prompt.questions}
            onSubmit={onAnswer ? (answer) => onAnswer(prompt.id, answer) : undefined}
          />
        </div>
      </section>,
    );
  }

  return <div className="flex min-w-0 flex-col">{rows}</div>;
}

function PinMessageButton({ projectId, message, label }: { projectId: string; message: NativeMessage; label: string }) {
  const [busy, setBusy] = useState(false);
  if (!message.chatId || !message.id) return null;
  return (
    <button
      type="button"
      disabled={busy}
      aria-label={label}
      title={label}
      onClick={() => {
        setBusy(true);
        void agentApi.pinMessage(projectId, message.id, message.chatId ?? "", true)
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
      className="rounded-md p-1 text-text-tertiary transition-colors hover:bg-dropdown-item-hover-background hover:text-text-primary disabled:opacity-50"
    >
      <Check size={12} />
    </button>
  );
}
