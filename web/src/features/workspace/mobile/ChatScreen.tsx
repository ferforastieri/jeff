import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Avatar,
  Button,
  Chip,
  Dialog,
  DialogBody,
  GroupHeading,
  Menu,
  MenuCheckboxItem,
  Message,
  MessageText,
  SearchField,
} from "faang-ui";
import { Info, Search, SlidersHorizontal } from "@jeff/icons";
import { ChannelGlyph, TagIconMark } from "../WorkspaceGlyph";
import type { User } from "../../../shared/api";
import type { Principal, Room, RoomMessage } from "../../rooms/api";
import { AgentComposer, type AgentAttachment } from "../../conversations/components/AgentComposer";
import DiscordMessages from "../../rooms/DiscordMessages";
import type { BotAvatar as BotAvatarName } from "../../agents/avatars";
import MobileIconButton from "../../../app/layouts/mobile/components/MobileIconButton";
import MobileScreenHeader from "../../../app/layouts/mobile/components/MobileScreenHeader";
import NotificationBell from "../../notifications/components/NotificationBell";
import type { AppNotification } from "../../../app/store";
import type { MobileTeamMember } from "./team";
import { formatTime } from "../../../shared/time";
import { basename } from "../../../shared/lib";


interface Props {
  room: Room;
  agent: Principal | null;
  me: Principal | null;
  people: Map<string, Principal>;
  messages: RoomMessage[];
  title: string;
  subtitle: string;
  projectId: string;
  projectRoot?: string;
  channelMembers: MobileTeamMember[];
  draft: string;
  onBack: () => void;
  onDraft: (value: string) => void;
  onSend: (text: string, attachments: AgentAttachment[]) => void;
  onOpenChannelAgents: () => void;
  onOpenChannelRepos: () => void;
  onEditChannel?: () => void;
  onOpenNotification?: (notification: AppNotification) => void;
  canManageChannel?: boolean;
  canManageRepos?: boolean;
  onOpenAgent: (agent: Principal) => void;
  onOpenMember: (user: User) => void;
  renderFace: (principal: Principal | null | undefined, size?: number) => ReactNode;
  /** The Canal/Threads and tool tabs under the channel name. */
  viewTabs?: ReactNode;
}

/** A room or DM as the phone's chat screen: flat messages, Discord's shape, and one composer. */
export default function ChatScreen({
  room,
  agent,
  me,
  people,
  messages,
  title,
  subtitle,
  projectId,
  projectRoot,
  channelMembers,
  draft,
  onBack,
  onDraft,
  onSend,
  onOpenChannelAgents,
  onOpenChannelRepos,
  onEditChannel,
  onOpenNotification,
  canManageChannel = false,
  canManageRepos = false,
  onOpenAgent,
  onOpenMember,
  renderFace,
  viewTabs,
}: Props) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [linkOnly, setLinkOnly] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return messages
      .filter((message) => message.text.trim())
      .filter((message) => !linkOnly || /https?:\/\/|!\[[^\]]*\]\(|\[[^\]]+\]\(/.test(message.text))
      .filter((message) => !needle || message.text.toLowerCase().includes(needle));
  }, [linkOnly, messages, query]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length, room.id]);

  const channelAgents = room.members.filter((member) => member.kind === "bot");
  const other = room.kind === "dm" ? room.members.find((member) => member.id !== me?.id) ?? agent : null;
  const composerMembers = useMemo(
    () =>
      room.members
        .filter((member) => member.id !== me?.id)
        .map((member) => {
          const look = (member.avatar ?? {}) as { kind?: string; avatar?: string; color?: string };
          return {
            id: member.id,
            name: member.name,
            role: member.kind === "bot" ? "Agente" : "Membro",
            kind: member.kind as "bot" | "human",
            avatar:
              member.kind === "bot"
                ? ((look.kind === "agent" && look.avatar ? look.avatar : "jeff-logo") as BotAvatarName)
                : undefined,
            color: look.color,
          };
        }),
    [me?.id, room.members],
  );

  return (
    <div className="m-screen m-screen--chat">
      <MobileScreenHeader
        onBack={onBack}
        backLabel="Voltar às conversas"
        icon={
          room.kind === "room" ? (
            <span className="m-chathead__icons">
              <ChannelGlyph room={room} size={18} />
            </span>
          ) : (
            renderFace(other, 24)
          )
        }
        title={title}
        subtitle={subtitle}
        actions={
          <>
            {room.kind === "room" ? (
              <NotificationBell
                roomId={room.id}
                hideWhenEmpty
                onOpenNotification={onOpenNotification}
              />
            ) : null}
            <MobileIconButton icon={Search} label="Buscar nesta conversa" active={searchOpen} onClick={() => setSearchOpen((value) => !value)} />
            <MobileIconButton icon={Info} label="Detalhes da conversa" onClick={() => setDetailsOpen(true)} />
          </>
        }
      >
        {viewTabs}
        {searchOpen ? (
          <div className="m-chatsearch">
            <SearchField
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar nesta conversa"
              size="sm"
              onClear={() => setQuery("")}
              clearLabel="Limpar busca"
            />
            <Menu
              align="end"
              label="Filtros"
              trigger={<MobileIconButton icon={SlidersHorizontal} label="Filtros da conversa" />}
            >
              <MenuCheckboxItem
                checked={linkOnly}
                onCheckedChange={setLinkOnly}
                icon="link"
                description="tem: link, arquivo, imagem ou cartão"
              >
                Com link, arquivo, imagem ou cartão
              </MenuCheckboxItem>
            </Menu>
          </div>
        ) : null}
      </MobileScreenHeader>

      <div className="m-chatscroll" ref={scroller}>
        <div className="m-chatlist">
          {messages.length === 0 && agent ? (
            <Message
              className="ws-arrival-message m-arrival"
              avatar={renderFace(agent, 28)}
              author={agent.name}
              time={formatTime(Date.now())}
              agent
            >
              <MessageText>
                Oi, eu sou {agent.name}. Monto o time com você. Crio os agentes, conecto os apps e
                convido os membros. Nada muda sem você pedir, e eu faço só o que você pode fazer.
              </MessageText>
            </Message>
          ) : null}
          <DiscordMessages
            messages={visible}
            people={people.size ? [...people.values()] : []}
            me={me}
            projectId={projectId}
            projectRoot={projectRoot}
          />
          {visible.length === 0 && query ? (
            <p className="m-chatempty">Nenhuma mensagem encontrada.</p>
          ) : null}
          <div ref={end} />
        </div>
      </div>

      <footer className="m-composer">
        <AgentComposer
          value={draft}
          onChange={onDraft}
          onSend={(text, files) => onSend(text, files)}
          busy={false}
          placeholder={room.kind === "dm" ? `Mensagem para ${title}` : `Mensagem em #${title}`}
          wide
          allowAttachments
          history={messages.filter((message) => message.author.kind === "human").map((message) => message.text)}
          members={composerMembers}
          ariaLabel={`Mensagem para ${title}`}
        />
      </footer>

      <Dialog
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        title={title}
        description={subtitle}
        closeLabel="Fechar"
      >
        <DialogBody className="m-details">
          <div className="m-details__hero">
            {room.kind === "room" ? (
              <span className="m-details__channel"><ChannelGlyph room={room} size={20} /></span>
            ) : (
              renderFace(other, 48)
            )}
            <div>
              <strong>{room.kind === "room" ? `# ${room.name}` : other?.name || title}</strong>
              <p>{room.kind === "room" ? room.title || `${room.members.length} membros` : "Conversa direta"}</p>
            </div>
          </div>

          {room.kind === "room" ? (
            <>
              {canManageChannel && onEditChannel ? (
                <div className="m-details__actions">
                  <Button
                    variant="default"
                    size="sm"
                    icon="cog"
                    onClick={() => {
                      setDetailsOpen(false);
                      onEditChannel();
                    }}
                  >
                    Configurações do canal
                  </Button>
                </div>
              ) : null}

              <section className="m-details__section">
                <GroupHeading title="Agentes do canal" />
                {channelAgents.length > 0 ? (
                  <div className="m-details__chips">
                    {channelAgents.map((member) => (
                      <Chip key={member.id} lead={renderFace(member, 18)}>{member.name}</Chip>
                    ))}
                  </div>
                ) : (
                  <p className="m-muted">Nenhum agente neste canal.</p>
                )}
                <Button
                  variant="default"
                  size="sm"
                  icon="members"
                  onClick={() => {
                    setDetailsOpen(false);
                    onOpenChannelAgents();
                  }}
                >
                  Escolher agentes
                </Button>
              </section>

              <section className="m-details__section">
                <GroupHeading title="Repos do canal" />
                {room.repos.length > 0 ? (
                  <div className="m-details__chips">
                    {room.repos.map((path) => (
                      <Chip key={path}>{basename(path)}</Chip>
                    ))}
                  </div>
                ) : (
                  <p className="m-muted">Nenhum repo escolhido.</p>
                )}
                {canManageRepos ? (
                  <Button variant="default" size="sm" icon="repo" onClick={() => { setDetailsOpen(false); onOpenChannelRepos(); }}>
                    Escolher repos
                  </Button>
                ) : null}
              </section>
            </>
          ) : null}

          <section className="m-details__section">
            <GroupHeading title="Participantes" />
            <div className="m-details__members">
              {channelMembers.map((member) => (
                <button
                  key={member.key}
                  type="button"
                  className="m-details__member"
                  onClick={() => {
                    if (member.bot) onOpenAgent(member.bot);
                    else if (member.user) onOpenMember(member.user);
                  }}
                >
                  <span className="m-details__memberface">
                    {member.principal
                      ? renderFace(member.principal, 32)
                      : <Avatar name={member.name} size="md" />}
                  </span>
                  <span className="m-details__membercopy">
                    <span className="m-details__memberline">
                      <strong>{member.name}</strong>
                      {(member.tags ?? []).slice(0, 2).map((tag) => (
                        <span className="m-details__tag" key={tag}>
                          <TagIconMark icon={member.tagIcons?.[tag]} size={12} />
                          {tag}
                        </span>
                      ))}
                    </span>
                    <span className="m-details__status" data-status={member.status}>
                      <span className="m-presence-dot" data-status={member.status} aria-hidden="true" />
                      {member.statusText}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        </DialogBody>
      </Dialog>
    </div>
  );
}
