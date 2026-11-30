import { useState } from "react";
import { Avatar } from "faang-ui";
import { Check, Copy } from "@jeff/icons";
import { cx } from "@jeff/ui";
import type { Principal, RoomMessage } from "./api";
import { formatTime } from "../../shared/time";
import { faceOf } from "../workspace/face";
import ChatMarkdown from "../conversations/components/ChatMarkdown";

interface Props {
  messages: RoomMessage[];
  people: Principal[];
  me: Principal | null;
  projectId?: string;
  projectRoot?: string;
}

/** The same face the right sidebar uses: Jeff mark for bots, kit avatar for people. */
function messageFace(person: Principal | undefined, name: string) {
  if (person?.kind === "bot") return faceOf(person, 36);
  return <Avatar name={name} size="md" />;
}

function Row({
  message,
  person,
  mine,
  grouped,
  reply,
  replyAuthor,
  projectId,
  projectRoot,
}: {
  message: RoomMessage;
  person: Principal | undefined;
  mine: boolean;
  grouped: boolean;
  reply: RoomMessage | null;
  replyAuthor: string;
  projectId?: string;
  projectRoot?: string;
}) {
  const [copied, setCopied] = useState(false);
  const system = message.kind !== "message";
  const model = person?.kind === "bot" ? person.bot?.model?.trim() : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard can be blocked in an insecure context */
    }
  }

  return (
    <div className={cx("discord-row", grouped && "is-grouped", mine && "is-mine", system && "is-system")}>
      <div className="discord-avatar" data-kind={person?.kind ?? "human"} aria-hidden={grouped}>
        {grouped ? null : messageFace(person, message.author.name)}
      </div>
      <div className="discord-body">
        {reply ? (
          <div className="discord-reply">
            <span className="discord-reply-author">{replyAuthor}</span>
            <span className="discord-reply-text">{reply.text.slice(0, 160)}</span>
          </div>
        ) : null}
        <div className="discord-meta">
          {mine ? null : (
            <>
              <span className={cx("discord-name", person?.kind === "bot" && "is-bot")}>{message.author.name}</span>
              {model ? <span className="discord-model" title={`Modelo: ${model}`}>{model.split("/").pop()}</span> : null}
              <time>{formatTime(message.createdAt)}</time>
            </>
          )}
          <button
            type="button"
            className="discord-copy"
            aria-label={copied ? "Mensagem copiada" : "Copiar mensagem"}
            title={copied ? "Copiada" : "Copiar mensagem"}
            onClick={() => void copy()}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
        <div className="discord-text">
          <ChatMarkdown text={message.text} projectId={projectId} projectRoot={projectRoot} />
        </div>
      </div>
    </div>
  );
}

/** Discord-style transcript: people left, me right, same faces as the team sidebar. */
export default function DiscordMessages({ messages, people, me, projectId, projectRoot }: Props) {
  const byId = new Map(people.map((person) => [person.id, person]));
  const quoted = new Map(messages.map((message) => [message.id, message]));
  let lastAuthor = "";

  return (
    <div className="discord-transcript">
      {messages.map((message) => {
        const grouped = message.author.id === lastAuthor && message.kind === "message";
        lastAuthor = message.author.id;
        const person = byId.get(message.author.id);
        const reply = message.replyTo ? quoted.get(message.replyTo) ?? null : null;
        const replyAuthor = reply ? byId.get(reply.author.id)?.name ?? reply.author.name : "";
        return (
          <Row
            key={message.id}
            message={message}
            person={person}
            mine={message.author.id === me?.id}
            grouped={grouped}
            reply={reply}
            replyAuthor={replyAuthor}
            projectId={projectId}
            projectRoot={projectRoot}
          />
        );
      })}
    </div>
  );
}
