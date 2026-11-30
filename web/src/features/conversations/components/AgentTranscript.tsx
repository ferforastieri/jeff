import { memo, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, CircleAlert, Copy, Image, X } from "@jeff/icons";
import { PixelSpinner } from "@jeff/ui";
import type { AiMessage } from "../../../app/store";
import DiffView from "../../editor/components/DiffView";
import { extractAgentDiffs, extractAgentImages, parsedToolRecord, type AgentImageArtifact } from "../artifacts";
import ChatMarkdown, { resolveImageSource } from "./ChatMarkdown";
import { Button } from "@jeff/ui/app";
import { Chip } from "@jeff/ui/app";
import AgentQuestionCard, { parseAgentQuestions } from "./AgentQuestionCard";

interface Props {
  messages: AiMessage[];
  streaming: boolean;
  onPermission?: (messageId: string, permissionId: string, decision: "once" | "always" | "reject") => void;
  className?: string;
  toolsExpanded?: boolean;
  projectId?: string;
  projectRoot?: string;
  onQuestion?: (messageId: string, answer: string) => void | Promise<void>;
  /** Renders assistant text inside a speech bubble, like a chat reply. */
  bubble?: boolean;
}

interface MessageProps {
  message: AiMessage;
  onPermission?: (messageId: string, permissionId: string, decision: "once" | "always" | "reject") => void;
  toolsExpanded?: boolean;
  projectId?: string;
  projectRoot?: string;
  onQuestion?: (messageId: string, answer: string) => void | Promise<void>;
  bubble?: boolean;
}

export interface ResolvedAgentImage extends AgentImageArtifact {
  uri: string;
}

export function agentImagesForMessages(messages: AiMessage[], projectId?: string, projectRoot?: string): ResolvedAgentImage[] {
  return extractAgentImages(...messages.flatMap((message) => [message.text, message.detail]))
    .map((image) => ({ ...image, uri: resolveImageSource(image.source, projectId, projectRoot) }))
    .filter((image) => Boolean(image.uri));
}

function imageLabel(image: AgentImageArtifact): string {
  if (image.name) return image.name.split(/[\\/]/).pop() || "Imagem";
  if (/^data:/i.test(image.source)) return "Imagem gerada";
  return image.source.split(/[\\/]/).pop()?.split(/[?#]/)[0] || "Imagem";
}

function rawToolName(message: AiMessage): string {
  return (message.title ?? "").replace(/^Tool\s*·\s*/i, "").trim();
}

function toolKind(message: AiMessage): string {
  return rawToolName(message).toLowerCase();
}

/** Harnesses name it "question", "ask_user" or "AskUserQuestion". */
function isQuestionTool(name: string): boolean {
  return /question/.test(name) || /(^|[^a-z])ask([^a-z]|$)/.test(name);
}

/** Shell output often contains URLs and file names that are not artifacts.
 * Only inspect tools that actually produce files or images. */
function toolShowsImages(message: AiMessage): boolean {
  return !/shell|bash|command|terminal|grep|glob|webfetch|http/.test(toolKind(message));
}

export function toolLabel(message: AiMessage): string {
  const name = toolKind(message);
  if (/shell|bash|command|execute|terminal/.test(name)) return "Shell";
  if (/browser|navigate|screenshot|page/.test(name)) return "Browser";
  if (/read/.test(name)) return "Read";
  if (/write/.test(name)) return "Write";
  if (/edit|patch|apply/.test(name)) return "Edit";
  if (/grep|search/.test(name)) return "Search";
  if (/glob/.test(name)) return "Glob";
  if (/list/.test(name)) return "List";
  if (isQuestionTool(name)) return "Question";
  if (/task|agent/.test(name)) return "Task";
  const raw = rawToolName(message).replace(/[-_]+/g, " ");
  if (!raw) return "Tool";
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function toolSubtitle(message: AiMessage): string {
  const input = parsedToolRecord(message.text);
  const name = toolKind(message);
  if (/shell|bash|command|execute|terminal/.test(name)) {
    return String(input?.command ?? input?.cmd ?? input?.script ?? message.detail ?? "");
  }
  if (/browser|navigate|screenshot|page/.test(name)) {
    return String(input?.url ?? input?.target ?? input?.query ?? input?.title ?? "");
  }
  if (/read|write|edit|patch|apply/.test(name)) {
    const path = String(input?.filePath ?? input?.path ?? input?.file ?? input?.filename ?? "");
    return path.split("/").pop() || path;
  }
  if (/grep|search|glob/.test(name)) {
    return String(input?.pattern ?? input?.query ?? input?.glob ?? "");
  }
  if (isQuestionTool(name)) {
    return String(input?.question ?? input?.prompt ?? message.title ?? "");
  }
  if (/task|agent/.test(name)) {
    return String(input?.description ?? input?.prompt ?? "");
  }
  return String(input?.path ?? input?.query ?? input?.pattern ?? "");
}

function toolStatus(message: AiMessage) {
  const status = message.status ?? "complete";
  return status === "running" ? "working" : status === "error" ? "failed" : "";
}

function PermissionActions({ message, onPermission }: { message: AiMessage; onPermission?: MessageProps["onPermission"] }) {
  if (!message.permissionId || !onPermission) return null;
  return (
    <div className="flex flex-wrap gap-1.5 py-1.5 ps-3">
      <Button variant="secondary" size="xs" onClick={() => onPermission(message.id, message.permissionId!, "once")}>Permitir uma vez</Button>
      <Button variant="secondary" size="xs" leadingIcon={Check} onClick={() => onPermission(message.id, message.permissionId!, "always")}>Sempre</Button>
      <Button variant="danger" size="xs" leadingIcon={X} onClick={() => onPermission(message.id, message.permissionId!, "reject")}>Rejeitar</Button>
    </div>
  );
}

export function AgentImageGallery({ images, title }: { images: ResolvedAgentImage[]; title?: string }) {
  if (images.length === 0) return null;
  return (
    <section className="mt-2 min-w-0">
      {title ? <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-text-secondary"><Image size={13} /> {title}</div> : null}
      <div className="grid min-w-0 grid-cols-1 gap-2 2xl:grid-cols-2">
        {images.map((image, index) => (
          <figure key={`${image.source}-${index}`} className="min-w-0 max-w-full">
            <a href={image.uri} target="_blank" rel="noreferrer" className="block min-w-0 max-w-full overflow-hidden rounded-lg bg-background-full">
              <img src={image.uri} alt={imageLabel(image)} loading="lazy" onError={(event) => { const figure = event.currentTarget.closest("figure"); if (figure instanceof HTMLElement) figure.style.display = "none"; }} className="max-h-[440px] w-full max-w-full object-contain" />
            </a>
            <figcaption className="mt-1 flex items-center justify-between gap-2 text-[10px] text-text-tertiary">
              <span className="min-w-0 truncate">{imageLabel(image)}</span>
              <span className="shrink-0">{image.mime === "image/*" ? "IMAGEM" : image.mime.replace(/^image\//, "").toUpperCase()}</span>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

function ToolOutput({ message, images }: { message: AiMessage; images: ResolvedAgentImage[] }) {
  const name = toolKind(message);
  const input = parsedToolRecord(message.text);
  const diffs = extractAgentDiffs(rawToolName(message), message.text, message.detail);
  if (!message.detail && images.length === 0 && diffs.length === 0) return null;
  const command = /shell|bash|command|execute|terminal/.test(name)
    ? String(input?.command ?? input?.cmd ?? input?.script ?? "")
    : "";
  return (
    <div className="min-w-0">
      <AgentImageGallery images={images} />
      {diffs.map((diff, index) => <DiffView key={`${diff.title}-${index}`} diff={diff} />)}
      {message.detail && images.length === 0 && diffs.length === 0 ? (
        <div className="relative mt-2 overflow-hidden border-s-2 border-separator-border bg-background-secondary-default/45">
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            leadingIcon={Copy}
            aria-label="Copiar saída"
            title="Copiar saída"
            className="absolute right-1 top-1 z-10 size-6 text-text-tertiary"
            onClick={() => void navigator.clipboard.writeText(`${command ? `${command}\n` : ""}${message.detail ?? ""}`).catch(() => undefined)}
          />
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 pe-9 font-mono text-[11.5px] leading-relaxed text-text-secondary">{command ? <span className="block text-text-primary">{command}</span> : null}{message.detail}</pre>
        </div>
      ) : null}
    </div>
  );
}

export const ToolRow = memo(function ToolRow({ message, onPermission, onQuestion, defaultOpen = false, projectId, projectRoot }: { message: AiMessage; onPermission?: MessageProps["onPermission"]; onQuestion?: MessageProps["onQuestion"]; defaultOpen?: boolean; projectId?: string; projectRoot?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const questions = isQuestionTool(toolKind(message)) ? parseAgentQuestions(message.text) : [];
  const images = useMemo(
    () => toolShowsImages(message) ? agentImagesForMessages([message], projectId, projectRoot) : [],
    [message, projectId, projectRoot],
  );
  const hasImage = images.length > 0;
  const label = toolLabel(message);
  const subtitle = toolSubtitle(message);
  const status = toolStatus(message);
  const isRunning = message.status === "running";
  useEffect(() => {
    if (hasImage || defaultOpen) setOpen(true);
  }, [hasImage, defaultOpen]);
  if (questions.length > 0) {
    if (message.status === "complete" && message.detail && message.detail !== "{}") {
      return <div className="border-y border-separator-border bg-background-secondary-default/35 px-2 py-2 text-caption-1-regular whitespace-pre-wrap text-text-secondary">{message.detail}</div>;
    }
    if (message.status !== "running") {
      return <Chip color="rose" variant="subtle" className="justify-start whitespace-normal px-2 py-1.5">Esta pergunta foi encerrada antes de receber uma resposta.</Chip>;
    }
    return <AgentQuestionCard questions={questions} onSubmit={onQuestion ? (answer) => onQuestion(message.id, answer) : undefined} />;
  }
  return (
    <div className="py-0.5">
      <button
        type="button"
        className="jeff-tool-row group flex w-full min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-start text-[13.5px] text-text-secondary hover:bg-background-primary-hover hover:text-text-primary"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="shrink-0 font-medium text-text-primary">{label}</span>
        {subtitle ? <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-text-tertiary" dir="ltr">{subtitle}</span> : <span className="min-w-0 flex-1" />}
        {isRunning ? <PixelSpinner size={14} className="shrink-0 text-accent-500" /> : status ? <span className="shrink-0 text-[11px] text-status-rose-text">{status}</span> : null}
        <ChevronDown className={`size-3 shrink-0 text-text-tertiary transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${open ? "rotate-180" : "-rotate-90 opacity-0 group-hover:opacity-100"}`} />
      </button>
      {open ? (
        <div className="ps-2">
          <ToolOutput message={message} images={images} />
        </div>
      ) : null}
      <PermissionActions message={message} onPermission={onPermission} />
    </div>
  );
}, (prev, next) =>
  prev.message === next.message
  && prev.defaultOpen === next.defaultOpen
  && prev.projectId === next.projectId
  && prev.projectRoot === next.projectRoot);

export const ThoughtRow = memo(function ThoughtRow({ message, duration }: { message: AiMessage; duration?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="py-0.5">
      <button
        type="button"
        className="jeff-tool-row group flex w-full min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-start text-[13.5px] text-text-secondary hover:bg-background-primary-hover hover:text-text-primary"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="shrink-0 font-medium text-text-primary">Thought</span>
        {message.status === "running" ? <PixelSpinner size={14} className="shrink-0 text-accent-500" /> : message.durationMs ? <span className="text-[11px] text-text-tertiary">{Math.max(1, Math.round(message.durationMs / 1000))}s</span> : duration ? <span className="text-[11px] text-text-tertiary">{duration}</span> : null}
        <span className="min-w-0 flex-1" />
        <ChevronDown className={`size-3 shrink-0 text-text-tertiary transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${open ? "rotate-180" : "-rotate-90 opacity-0 group-hover:opacity-100"}`} />
      </button>
      {open && message.text ? <p className="ps-2 pt-1 text-[12px] leading-relaxed text-text-tertiary whitespace-pre-wrap break-words">{message.text}</p> : null}
    </div>
  );
}, (prev, next) => prev.message === next.message && prev.duration === next.duration);

function ToolGroup({ messages, onPermission, onQuestion, defaultOpen = false, projectId, projectRoot }: { messages: AiMessage[]; onPermission?: MessageProps["onPermission"]; onQuestion?: MessageProps["onQuestion"]; defaultOpen?: boolean; projectId?: string; projectRoot?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const tools = messages.filter((message) => message.role === "tool");
  const thoughts = messages.filter((message) => message.role === "reasoning");
  const imageKey = tools.map((message) => `${message.id}:${message.text.length}:${message.detail?.length ?? 0}`).join("|");
  const images = useMemo(
    () => agentImagesForMessages(tools.filter(toolShowsImages), projectId, projectRoot),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [imageKey, projectId, projectRoot],
  );
  const count = tools.length || thoughts.length;
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);
  const labels: string[] = [];
  for (const tool of tools) {
    const label = toolLabel(tool);
    if (!labels.includes(label)) labels.push(label);
  }
  if (labels.length === 0) labels.push("Thought");
  const rows = (
    <div className={defaultOpen ? "flex flex-col gap-1" : "mt-1 flex flex-col gap-0"}>
      {messages.map((message, index) => {
        if (message.role === "reasoning") {
          const next = messages[index + 1];
          const seconds = next ? Math.max(0, Math.round((next.createdAt - message.createdAt) / 1000)) : 0;
          return <ThoughtRow key={message.id} message={message} duration={seconds > 0 ? `${seconds}s` : undefined} />;
        }
        return <ToolRow key={message.id} message={message} onPermission={onPermission} onQuestion={onQuestion} defaultOpen={defaultOpen} projectId={projectId} projectRoot={projectRoot} />;
      })}
    </div>
  );
  if (defaultOpen) return rows;
  return (
    <div className="w-full">
      <button
        type="button"
        className="jeff-tool-row group flex w-full min-w-0 items-center gap-1.5 rounded-lg px-1 py-1 text-start text-[13px] text-text-tertiary hover:bg-background-primary-hover hover:text-text-secondary"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`Used ${count} ${labels.join(", ")}`}
      >
        <span>Used</span>
        <span className="tabular-nums">{count}</span>
        <span className="truncate">{labels.join(", ")}</span>
        <ChevronDown className={`size-3 shrink-0 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${open ? "rotate-180" : "-rotate-90"}`} />
      </button>
      {open ? rows : images.length > 0 ? <div className="ps-2 pt-1"><AgentImageGallery images={images} /></div> : null}
    </div>
  );
}

export const TranscriptMessage = memo(function TranscriptMessage({ message, onPermission, onQuestion, toolsExpanded, projectId, projectRoot, bubble }: MessageProps) {
  if (message.role === "error") {
    return <Chip color="rose" variant="subtle" className="justify-start gap-1.5 whitespace-normal px-2 py-1.5"><CircleAlert size={13} /> {message.text}</Chip>;
  }
  if (message.role === "user") {
    return (
      <div className="ms-auto flex min-w-0 max-w-[88%] flex-col items-end gap-1">
        <p className="min-w-0 max-w-full overflow-hidden rounded-2xl bg-accent-500 px-3.5 py-2 text-[14px] leading-[1.55] whitespace-pre-wrap break-words text-text-on-accent">
          {message.text}
        </p>
        <Button variant="ghost" size="xs" iconOnly leadingIcon={Copy} aria-label="Copiar mensagem" title="Copiar mensagem" onClick={() => void navigator.clipboard.writeText(message.text).catch(() => undefined)} className="size-6 text-text-tertiary" />
      </div>
    );
  }
  if (message.role === "reasoning") {
    return <ThoughtRow message={message} />;
  }
  if (message.role === "step") {
    return <p className="text-[12px] text-text-tertiary">{message.text}</p>;
  }
  if (message.role === "tool") {
    return <ToolRow message={message} onPermission={onPermission} onQuestion={onQuestion} defaultOpen={toolsExpanded} projectId={projectId} projectRoot={projectRoot} />;
  }
  const body = <ChatMarkdown text={message.text} projectId={projectId} projectRoot={projectRoot} />;
  if (bubble) {
    return (
      <div data-transcript-bubble className="w-fit min-w-0 max-w-full overflow-hidden rounded-2xl rounded-tl-md bg-background-secondary-default px-3.5 py-2 [&>ol:first-child]:mt-0 [&>p:first-child]:mt-0 [&>pre:first-child]:mt-0 [&>ul:first-child]:mt-0 [&>*:last-child]:mb-0">
        {body}
      </div>
    );
  }
  return <div className="min-w-0">{body}</div>;
}, (prev, next) => prev.message === next.message
  && prev.toolsExpanded === next.toolsExpanded
  && prev.projectId === next.projectId
  && prev.projectRoot === next.projectRoot
  && prev.bubble === next.bubble);

function AgentTranscript({ messages, onPermission, onQuestion, className, toolsExpanded = false, projectId, projectRoot, bubble = false }: Props) {
  const nodes: Array<{ kind: "message"; message: AiMessage } | { kind: "group"; messages: AiMessage[] }> = [];
  let group: AiMessage[] = [];
  const flush = () => {
    if (group.length) nodes.push({ kind: "group", messages: group });
    group = [];
  };
  for (const message of messages) {
    if (message.role === "tool" || message.role === "reasoning") {
      group.push(message);
    } else {
      flush();
      nodes.push({ kind: "message", message });
    }
  }
  flush();

  return (
    <div className={className ?? "flex flex-col gap-4 px-1 py-1"}>
      {nodes.map((node, index) => node.kind === "group" ? (
        <ToolGroup key={`group-${index}-${node.messages[0]?.id ?? ""}`} messages={node.messages} onPermission={onPermission} onQuestion={onQuestion} defaultOpen={toolsExpanded} projectId={projectId} projectRoot={projectRoot} />
      ) : (
        <TranscriptMessage
          key={node.message.id}
          message={node.message}
          onPermission={onPermission}
          onQuestion={onQuestion}
          toolsExpanded={toolsExpanded}
          projectId={projectId}
          projectRoot={projectRoot}
          bubble={bubble}
        />
      ))}
    </div>
  );
}

/**
 * The parent rebuilds the `messages` array on each render, but the individual
 * AiMessage objects are cached per ChatMessage. Comparing elements lets React
 * skip the whole transcript when only unrelated state changed.
 */
export default memo(AgentTranscript, (prev, next) =>
  prev.toolsExpanded === next.toolsExpanded
  && prev.projectId === next.projectId
  && prev.projectRoot === next.projectRoot
  && prev.bubble === next.bubble
  && prev.className === next.className
  && prev.messages.length === next.messages.length
  && prev.messages.every((message, index) => message === next.messages[index]));
