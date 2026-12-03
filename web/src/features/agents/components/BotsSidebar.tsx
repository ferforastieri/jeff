import { useEffect, useMemo, useState, type ReactNode } from "react";
import { MessageSquarePlus } from "@jeff/icons";
import type { Project } from "../../../shared/api";
import { useChats } from "../../conversations/store";
import { chatTabId, openChatTab } from "../../conversations/navigation";
import { chatSessionTitle } from "../../conversations/store";
import { projectSessions } from "../../conversations/sessions";
import { ensureChatSubjects } from "../../conversations/subjects";
import { Button } from "@jeff/ui/app";
import { PixelSpinner } from "@jeff/ui";
import SidebarHeader from "../../../app/components/SidebarHeader";
import { useApp } from "../../../app/store";
import { currentJeff } from "../default-jeff";
import { useActiveSessionIds } from "../useActiveSessionIds";
import SessionRow from "../../conversations/components/SessionRow";
import { agentApi, type HarnessSession } from "../api";
import { useConfirm } from "../../../shared/ui/confirm";
import BrandGlyph from "../../../shared/ui/BrandGlyph";

interface Props {
  project: Project;
  headerControl?: ReactNode;
  /** Extra controls after the header's new-task action (close, collapse). */
  headerActions?: ReactNode;
  onSelectChat?: () => void;
  /** Render the chat in place instead of opening a workbench tab. */
  onOpenChat?: (chatId: string) => void;
  title?: string;
}

/** The project's one Jeff: every task is a session here, the newest first. */
export default function BotsSidebar({ project, headerControl, headerActions, onSelectChat, onOpenChat, title = "Mensagens" }: Props) {
  const chats = useChats((state) => state.byProject[project.id]);
  const ensure = useChats((state) => state.ensure);
  const createConversation = useChats((state) => state.createConversation);
  const notifications = useApp((state) => state.notifications);
  const notify = useApp((state) => state.notify);
  const confirm = useConfirm();

  async function removeConversation(chatId: string, title: string) {
    const ok = await confirm({
      title: "Apagar conversa?",
      message: `“${title}” sai deste repo. O harness decide se a sessão também é apagada.`,
      confirmLabel: "Apagar conversa",
      danger: true,
    });
    if (!ok) return;
    try {
      await agentApi.deleteChat(project.id, chatId);
      useChats.getState().deleteConversation(project.id, chatId);
      useApp.getState().closeTab(chatTabId(project.id, chatId));
    } catch {
      notify("error", "O harness não deixou apagar esta conversa.");
    }
  }

  useEffect(() => {
    ensure(project.id);
  }, [ensure, project.id]);

  useEffect(() => {
    if (chats?.hydrated) void ensureChatSubjects(project.id, chats.chats);
  }, [chats?.hydrated, chats?.chats, project.id]);

  const jeff = chats?.jeffs[0] ?? null;
  const activeSessions = useActiveSessionIds(project.id);
  // The live harness sessions: the list shows what the installed CLI knows, not chats of our own.
  const [harness, setHarness] = useState<HarnessSession[] | null>(null);
  const sessionCount = chats?.chats.length ?? 0;
  useEffect(() => {
    let cancelled = false;
    void agentApi
      .harnessSessions(project.id)
      .then((items) => {
        if (!cancelled) setHarness(items);
      })
      .catch(() => {
        if (!cancelled) setHarness(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, sessionCount, activeSessions]);
  const allSessions = useMemo(
    () => projectSessions(chats, notifications, project.id, activeSessions),
    [activeSessions, chats, notifications, project.id],
  );
  // The harness owns the session list and the title it generates. Local chats
  // the harness does not know are drafts, not sessions, so they stay out.
  const sessions = useMemo(() => {
    // In the in-place conversation view, drafts are real sessions too.
    if (onOpenChat || !harness) return allSessions;
    const byChat = new Map(allSessions.map((session) => [session.chat.id, session]));
    return harness.flatMap((item) => {
      const base = byChat.get(item.chatId);
      if (!base) return [];
      return [{
        ...base,
        title: item.title || base.title,
        activityAt: item.updatedAt || base.activityAt,
      }];
    });
  }, [allSessions, harness, onOpenChat]);

  function openTask(chatId: string) {
    const current = useChats.getState().byProject[project.id];
    const chat = current?.chats.find((item) => item.id === chatId);
    if (!chat) return;
    useApp.getState().markChatNotificationsRead(chatId);
    useChats.getState().setActiveChat(project.id, chatId);
    useChats.getState().touchConversation(project.id, chatId);
    if (onOpenChat) {
      onOpenChat(chatId);
      return;
    }
    openChatTab(project.id, chatId, chatSessionTitle(chats, chat));
    onSelectChat?.();
  }

  function newTask() {
    const active = currentJeff(project.id);
    if (!active) {
      useApp.getState().notify("info", "Crie um agente antes de abrir uma tarefa.");
      return;
    }
    const created = createConversation(project.id, [active.id]);
    if (created) openTask(created.id);
  }

  return (
    <div className="ws-team-surface flex h-full min-h-0 flex-col bg-background-primary-default">
      <SidebarHeader
        control={headerControl}
        icon={<BrandGlyph size={16} className="text-accent-500" />}
        title={title}
        count={
          sessions.length > 0 ? (
            <span
              className="rounded-full bg-background-tertiary-default px-1.5 text-caption-2-regular text-text-tertiary"
              title={sessions.length === 1 ? "1 thread" : `${sessions.length} threads`}
            >
              {sessions.length}
            </span>
          ) : undefined
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              leadingIcon={MessageSquarePlus}
              aria-label="Nova tarefa"
              title="Começar nova tarefa"
              disabled={!chats?.hydrated}
              onClick={newTask}
            />
            {headerActions}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5 pt-1">
        {!chats?.hydrated ? (
          <div className="flex items-center justify-center gap-2 py-8 text-caption-1-regular text-text-tertiary">
            <PixelSpinner size={14} />
            Carregando...
          </div>
        ) : null}
        {chats?.hydrated && jeff && sessions.length === 0 ? (
          <button
            type="button"
            onClick={newTask}
            className="mt-1 flex w-full flex-col items-start gap-2 rounded-2xl border border-dashed border-border-button-default px-3 py-4 text-start transition-colors hover:bg-background-primary-hover"
          >
            <span className="flex size-9 items-center justify-center rounded-full bg-background-secondary-default text-accent-500"><MessageSquarePlus size={16} /></span>
            <span className="text-caption-1-semibold text-text-primary">Começar a primeira tarefa</span>
            <span className="text-caption-2-regular text-text-tertiary">A conversa abre uma sessão nova para você.</span>
          </button>
        ) : null}
        {sessions.length > 0 ? (
          <ul className="flex flex-col gap-0.5" aria-label="Threads">
            {sessions.map((session) => (
              <li key={session.chat.id}>
                <SessionRow
                  title={session.title}
                  activityAt={session.activityAt}
                  running={session.running}
                  unread={session.unread}
                  selected={session.chat.id === chats?.activeChatId}
                  onOpen={() => openTask(session.chat.id)}
                  onDelete={() => void removeConversation(session.chat.id, session.title)}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
