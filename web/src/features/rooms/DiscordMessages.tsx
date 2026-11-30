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

function avatar(person: Principal | undefined, name: string) {
  if (person?.kind === "bot") return faceOf(person, 32);
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
  return <span>{initials || "?"}</span>;
}

/** Flat Discord-style transcript for DMs and text channels. */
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
        const reply = message.replyTo ? quoted.get(message.replyTo) : null;
        const replyAuthor = reply ? byId.get(reply.author.id)?.name ?? reply.author.name : "";
        const system = message.kind !== "message";
        return (
          <div key={message.id} className={cx("discord-row", grouped && "is-grouped", system && "is-system")}>
            <div className="discord-avatar">{grouped ? null : avatar(person, message.author.name)}</div>
            <div className="discord-body">
              {reply ? (
                <div className="discord-reply">
                  <span className="discord-reply-author">{replyAuthor}</span>
                  <span className="discord-reply-text">{reply.text.slice(0, 160)}</span>
                </div>
              ) : null}
              {!grouped || reply ? (
                <div className="discord-meta">
                  <span className={cx("discord-name", message.author.kind === "bot" && "is-bot", message.author.id === me?.id && "is-me")}>{message.author.name}</span>
                  <time>{formatTime(message.createdAt)}</time>
                </div>
              ) : null}
              <div className="discord-text">
                <ChatMarkdown text={message.text} projectId={projectId} projectRoot={projectRoot} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
