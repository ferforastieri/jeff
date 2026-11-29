import { GitBranch, Plus } from "@jeff/icons";
import { cx } from "@jeff/ui";
import { Button } from "@jeff/ui/app";
import { useApp } from "../../../app/store";
import { ensureJeff } from "../../agents/default-jeff";
import { useActiveSessionIds } from "../../agents/useActiveSessionIds";
import { useChats } from "../store";
import { projectSessions, sessionWhen } from "../sessions";
import { chatSessionTitle } from "../store";

interface Props {
  projectId: string;
  /** `null` means the channel (main thread). */
  selectedChatId?: string | null;
  onSelect: (chatId: string | null) => void;
  className?: string;
}

/** The conversation's thread switcher: one main thread plus private threads. */
export default function ThreadStrip({ projectId, selectedChatId = null, onSelect, className }: Props) {
  const chats = useChats((state) => state.byProject[projectId]);
  const notifications = useApp((state) => state.notifications);
  const active = useActiveSessionIds(projectId);
  const sessions = projectSessions(chats, notifications, projectId, active);

  function newThread() {
    const jeff = ensureJeff(projectId);
    if (!jeff) return;
    const created = useChats.getState().createConversation(projectId, [jeff.id]);
    if (created) {
      useChats.getState().setActiveChat(projectId, created.id);
      onSelect(created.id);
    }
  }

  function branchHere() {
    if (!selectedChatId) return;
    const state = useChats.getState();
    const project = state.byProject[projectId];
    const chat = project?.chats.find((item) => item.id === selectedChatId);
    if (!chat || !project) return;
    const created = state.createConversation(projectId, chat.participantIds, {
      name: `${chatSessionTitle(project, chat)} (branch)`,
      description: chat.description,
    });
    if (!created) return;
    const messages = project.messages
      .filter((message) => message.chatId === selectedChatId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    for (const message of messages) {
      state.addMessage(projectId, {
        ...message,
        id: `branch-${created.id}-${message.id}`,
        chatId: created.id,
        pending: false,
      });
    }
    state.setActiveChat(projectId, created.id);
    state.touchConversation(projectId, created.id);
    onSelect(created.id);
  }

  return (
    <div className={cx("ws-thread-strip", className)} role="tablist" aria-label="Threads da conversa">
      <button
        type="button"
        role="tab"
        aria-selected={selectedChatId === null}
        className={cx("ws-thread-strip__tab", selectedChatId === null && "is-active")}
        onClick={() => onSelect(null)}
      >
        Canal
      </button>
      {sessions.map((session) => (
        <button
          type="button"
          role="tab"
          key={session.chat.id}
          aria-selected={selectedChatId === session.chat.id}
          title={`${session.title} · ${sessionWhen(session.activityAt)}`}
          className={cx(
            "ws-thread-strip__tab",
            selectedChatId === session.chat.id && "is-active",
            session.unread && "is-unread",
          )}
          onClick={() => onSelect(session.chat.id)}
        >
          <span className="ws-thread-strip__title">{session.title}</span>
          {session.running ? <span className="ws-thread-strip__running" aria-label="Em andamento" /> : null}
          {session.unread ? <span className="ws-thread-strip__unread" aria-label="Não lida" /> : null}
        </button>
      ))}
      {selectedChatId ? (
        <Button
          variant="ghost"
          size="xs"
          iconOnly
          leadingIcon={GitBranch}
          aria-label="Branch daqui"
          title="Branch daqui: cria uma nova thread com o histórico até aqui"
          onClick={branchHere}
        />
      ) : null}
      <Button
        variant="ghost"
        size="xs"
        iconOnly
        leadingIcon={Plus}
        aria-label="Nova thread"
        title="Nova thread"
        onClick={newThread}
        className="ws-thread-strip__new"
      />
    </div>
  );
}
