import { memo, useState } from "react";
import { Avatar } from "faang-ui";
import { Check, Copy } from "@jeff/icons";
import { cx } from "@jeff/ui";
import type { Principal, RoomMessage } from "./api";
import { formatTime } from "../../shared/time";
import { faceOf } from "../workspace/face";
import ProviderIcon from "../providers/components/ProviderIcon";
import ChatMarkdown from "../conversations/components/ChatMarkdown";

interface Props {
  messages: RoomMessage[];
  people: Principal[];
  me: Principal | null;
  projectId?: string;
  projectRoot?: string;
}

/** The same face the right sidebar uses, including a person's chosen photo. */
function messageFace(person: Principal | undefined, name: string) {
  if (person) return faceOf(person, 36);
  return <Avatar name={name} size="md" />;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard can be blocked in an insecure context */
    }
  }
  return (
    <button
      type="button"
      className="discord-copy"
      aria-label={copied ? "Mensagem copiada" : "Copiar mensagem"}
      title={copied ? "Copiada" : "Copiar mensagem"}
      onClick={() => void copy()}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

/** WhatsApp-like transcript: one neutral balloon for every message, the avatar
    touching its edge, and the time, sent check and copy below the balloon. */
function DiscordMessages({ messages, people, me, projectId, projectRoot }: Props) {
  const byId = new Map(people.map((person) => [person.id, person]));
  const quoted = new Map(messages.map((message) => [message.id, message]));

  return (
    <div className="discord-transcript">
      {messages.length > 0 ? <div className="discord-day"><span>Hoje</span></div> : null}
      {messages.map((message) => {
        const person = byId.get(message.author.id);
        const mine = message.author.id === me?.id;
        const reply = message.replyTo ? quoted.get(message.replyTo) ?? null : null;
        const replyAuthor = reply ? byId.get(reply.author.id)?.name ?? reply.author.name : "";
        const model = person?.kind === "bot" ? person.bot?.model?.trim() : "";
        const system = message.kind !== "message";

        return (
          <div
            key={message.id}
            data-seq={message.seq}
            className={cx("discord-row", mine && "is-mine", system && "is-system")}
          >
            {mine ? null : (
              <div className="discord-avatar" aria-hidden="true">
                {messageFace(person, message.author.name)}
              </div>
            )}
            <div className="discord-stack">
              <div className="discord-body">
                {mine ? null : (
                  <div className="discord-card__head">
                    <strong>{message.author.name}</strong>
                    {model ? (
                      <span className="discord-model" title={`Modelo: ${model}`}>
                        <ProviderIcon provider={model} className="discord-model__icon" />
                        {model.split("/").pop()}
                      </span>
                    ) : null}
                  </div>
                )}
                {reply ? (
                  <div className="discord-reply">
                    <span className="discord-reply-author">{replyAuthor}</span>
                    <span className="discord-reply-text">{reply.text.slice(0, 160)}</span>
                  </div>
                ) : null}
                <div className="discord-text">
                  <ChatMarkdown text={message.text} projectId={projectId} projectRoot={projectRoot} />
                </div>
              </div>
              <div className="discord-actions">
                <time>{formatTime(message.createdAt)}</time>
                {mine ? (
                  <span className="discord-sent" title="Enviada" aria-label="Enviada">
                    <Check size={14} style={{ width: 11, height: 11 }} />
                    Enviada
                  </span>
                ) : null}
                <CopyButton text={message.text} />
              </div>
            </div>
            {mine ? (
              <div className="discord-avatar" aria-hidden="true">
                {messageFace(me, message.author.name)}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export default memo(DiscordMessages);
