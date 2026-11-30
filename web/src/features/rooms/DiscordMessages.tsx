import { useState } from "react";
import { Avatar } from "faang-ui";
import { Check, Copy, Send } from "@jeff/icons";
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

/** The same face the right sidebar uses: Jeff mark for bots, kit avatar for people. */
function messageFace(person: Principal | undefined, name: string) {
  if (person?.kind === "bot") return faceOf(person, 36);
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

/** The image's transcript: my compact green balloon on the right, everyone
    else's card on the left, both with the avatar from the team sidebar. */
export default function DiscordMessages({ messages, people, me, projectId, projectRoot }: Props) {
  const byId = new Map(people.map((person) => [person.id, person]));
  const quoted = new Map(messages.map((message) => [message.id, message]));
  let lastAuthor = "";

  return (
    <div className="discord-transcript">
      {messages.length > 0 ? <div className="discord-day"><span>Hoje</span></div> : null}
      {messages.map((message) => {
        const grouped = message.author.id === lastAuthor && message.kind === "message";
        lastAuthor = message.author.id;
        const person = byId.get(message.author.id);
        const mine = message.author.id === me?.id;
        const reply = message.replyTo ? quoted.get(message.replyTo) ?? null : null;
        const replyAuthor = reply ? byId.get(reply.author.id)?.name ?? reply.author.name : "";
        const model = person?.kind === "bot" ? person.bot?.model?.trim() : "";
        const system = message.kind !== "message";

        if (mine) {
          return (
            <div
              key={message.id}
              className={cx("discord-row", "is-mine", grouped && "is-grouped", system && "is-system")}
            >
              <div className="discord-mine">
                <div className="discord-pill">
                  <div className="discord-pill__text">
                    <ChatMarkdown text={message.text} projectId={projectId} projectRoot={projectRoot} />
                  </div>
                  <time>{formatTime(message.createdAt)}</time>
                </div>
                <div className="discord-pill-meta">
                  <span className="discord-sent"><Send size={12} /> Enviada</span>
                  <CopyButton text={message.text} />
                </div>
              </div>
              {grouped ? null : (
                <div className="discord-avatar" aria-hidden="true">
                  {messageFace(me, message.author.name)}
                </div>
              )}
            </div>
          );
        }

        return (
          <div
            key={message.id}
            className={cx("discord-row", grouped && "is-grouped", system && "is-system")}
          >
            {grouped ? null : (
              <div className="discord-avatar" aria-hidden="true">
                {messageFace(person, message.author.name)}
              </div>
            )}
            <div className="discord-body">
              {!grouped || reply ? (
                <div className="discord-card__head">
                  <strong>{message.author.name}</strong>
                  {model ? (
                    <span className="discord-model" title={`Modelo: ${model}`}>
                      <ProviderIcon provider={model} className="discord-model__icon" />
                      {model.split("/").pop()}
                    </span>
                  ) : null}
                  <time>{formatTime(message.createdAt)}</time>
                </div>
              ) : null}
              {reply ? (
                <div className="discord-reply">
                  <span className="discord-reply-author">{replyAuthor}</span>
                  <span className="discord-reply-text">{reply.text.slice(0, 160)}</span>
                </div>
              ) : null}
              <div className="discord-text">
                <ChatMarkdown text={message.text} projectId={projectId} projectRoot={projectRoot} />
              </div>
              <div className="discord-card__foot">
                <CopyButton text={message.text} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
