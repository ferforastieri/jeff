import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Button,
  Chip,
  Dialog,
  DialogBody,
  GroupHeading,
  ListRow,
  Menu,
  MenuCheckboxItem,
  Message,
  MessageLookContext,
  MessageText,
  SearchField,
} from "faang-ui";
import { Info, Search, SlidersHorizontal, Users } from "@jeff/icons";
import { ChannelGlyph } from "../WorkspaceGlyph";
import type { User } from "../../../shared/api";
import type { Principal, Room, RoomMessage } from "../../rooms/api";
import { AgentComposer, type AgentAttachment } from "../../conversations/components/AgentComposer";
import ChatMarkdown from "../../conversations/components/ChatMarkdown";
import MobileIconButton from "../../../app/layouts/mobile/components/MobileIconButton";
import MobileScreenHeader from "../../../app/layouts/mobile/components/MobileScreenHeader";
import NotificationBell from "../../notifications/components/NotificationBell";
import type { AppNotification } from "../../../app/store";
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
  draft: string;
  welcome: ReactNode;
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
  draft,
  welcome,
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
            {room.kind === "room" ? (
              <MobileIconButton icon={Users} label="Escolher os Jeffs do canal" onClick={onOpenChannelAgents} />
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
        <MessageLookContext.Provider value={{ style: "left", tone: "strong", mine: "var(--agent)", names: true, faces: true }}>
        <div className="m-chatlist">
          {messages.length === 0 && agent ? (
            <Message
              className="m-arrival"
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
          {messages.length === 0 ? welcome : null}
          {visible.map((message, index, list) => {
            const author = people.get(message.author.id) ?? {
              id: message.author.id,
              name: message.author.name,
              handle: message.author.handle,
              kind: message.author.kind,
              avatar: {},
            } as Principal;
            const previous = list[index - 1];
            return (
              <Message
                key={message.id}
                avatar={renderFace(author, 28)}
                author={message.author.name}
                time={formatTime(message.createdAt)}
                own={message.author.id === me?.id}
                agent={message.author.kind === "bot"}
                grouped={previous?.author.id === message.author.id}
              >
                <MessageText>
                  <ChatMarkdown text={message.text} />
                </MessageText>
              </Message>
            );
          })}
          {visible.length === 0 && query ? (
            <p className="m-chatempty">Nenhuma mensagem encontrada.</p>
          ) : null}
          <div ref={end} />
        </div>
        </MessageLookContext.Provider>
      </div>

      <footer className="m-composer">
        <AgentComposer
          value={draft}
          onChange={onDraft}
          onSend={(text, files) => onSend(text, files)}
          busy={false}
          placeholder={`Mensagem para ${title} · nada muda sem você`}
          allowAttachments
          history={messages.filter((message) => message.author.kind === "human").map((message) => message.text)}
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
            <GroupHeading title="Membros" />
            <div className="m-details__members">
              {room.members.map((member) => (
                <ListRow
                  key={member.id}
                  lead={renderFace(member, 28)}
                  title={member.name}
                  meta={member.kind === "bot" ? "agente" : "membro"}
                  onClick={() => {
                    if (member.kind === "bot") onOpenAgent(member);
                    else if (member.userId) onOpenMember({ id: member.userId, username: member.handle } as User);
                  }}
                />
              ))}
            </div>
          </section>
        </DialogBody>
      </Dialog>
    </div>
  );
}
