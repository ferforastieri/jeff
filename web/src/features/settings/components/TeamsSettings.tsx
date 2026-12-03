import { useCallback, useEffect, useState } from "react";
import { Avatar, Button, Icon } from "faang-ui";
import { api, type Invite, type User } from "../../../shared/api";
import { channelsApi, roomsApi, tagsApi, type ChannelCategory, type Principal, type Room, type Tag } from "../../rooms/api";
import { useApp } from "../../../app/store";
import { faceOf } from "../../workspace/face";
import { formatDate } from "../../../shared/time";
import { EditAgentDialog, EditPersonDialog, InviteUserDialog } from "../../workspace/TeamDialogs";
import TagDialog from "../../workspace/TagDialog";
import { TagGlyph, TagIconMark } from "../../workspace/WorkspaceGlyph";
import { useAI } from "../../providers/store";
import { PresenceLine } from "../../../shared/ui/PresenceLine";
import { useConfirm } from "../../../shared/ui/confirm";
import type { MemberStatus } from "../../../shared/ui/presence";

interface Props {
  workspaceName?: string;
  agents?: Principal[];
  userStatus?: MemberStatus;
  onCreateAgent?: () => void;
  onTeamChanged?: () => void;
}

/** The team page: people, agents and invites in one place, reachable from Settings. */
export default function TeamsSettings({ workspaceName, agents, userStatus = "online", onCreateAgent, onTeamChanged }: Props) {
  const me = useApp((state) => state.user);
  const notify = useApp((state) => state.notify);
  const confirm = useConfirm();
  const models = useAI((state) => state.models);
  const loadModels = useAI((state) => state.loadModels);
  const isAdmin = me?.role === "admin";

  const [users, setUsers] = useState<User[]>([]);
  const [bots, setBots] = useState<Principal[]>([]);
  const [teamPrincipals, setTeamPrincipals] = useState<Principal[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [categories, setCategories] = useState<ChannelCategory[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [tagEdit, setTagEdit] = useState<Tag | "new" | null>(null);
  const [error, setError] = useState("");

  const [inviteOpen, setInviteOpen] = useState(false);
  const [personEdit, setPersonEdit] = useState<User | null>(null);
  const [agentEdit, setAgentEdit] = useState<Principal | null>(null);

  const load = useCallback(async () => {
    try {
      const [team, principals, channelList, categoryList, inviteList, humanPrincipals, tagList] = await Promise.all([
        api.team(),
        roomsApi.principals(),
        channelsApi.list(),
        channelsApi.categories(),
        isAdmin ? api.invites() : Promise.resolve({ invites: [] as Invite[] }),
        isAdmin ? api.teamPrincipals() : Promise.resolve({ principals: [] as Principal[] }),
        tagsApi.list(),
      ]);
      setUsers(team.users);
      setBots(principals.bots);
      setRooms(channelList.rooms);
      setCategories(categoryList.categories);
      setInvites(inviteList.invites);
      setTags(tagList.tags);
      setTeamPrincipals(humanPrincipals.principals);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar a equipe.");
    }
  }, [isAdmin]);

  useEffect(() => {
    void load();
  }, [load, agents?.length]);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  async function removeBot(bot: Principal) {
    const ok = await confirm({
      title: `Remover ${bot.name}?`,
      message: "As mensagens dele nos canais também saem.",
      confirmLabel: "Remover",
      danger: true,
    });
    if (!ok) return;
    setError("");
    try {
      await roomsApi.deleteBot(bot.id);
      await load();
      onTeamChanged?.();
      setAgentEdit(null);
      notify("success", `${bot.name} removido.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível remover o bot.");
    }
  }

  async function revokeInvite(invite: Invite) {
    const ok = await confirm({
      title: "Revogar convite?",
      message: "O link deixa de funcionar.",
      confirmLabel: "Revogar",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.revokeInvite(invite.id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível revogar o convite.");
    }
  }

  const workspaceLabel = workspaceName?.trim();
  const membership = workspaceLabel ? `da ${workspaceLabel}` : "do workspace";
  const peopleWord = users.length === 1 ? "membro" : "membros";
  const agentWord = bots.length === 1 ? "agente" : "agentes";
  const personPrincipal = personEdit
    ? teamPrincipals.find((principal) => principal.userId === personEdit.id)
    : undefined;

  return (
    <div className="team-page">
      {error ? <p className="ws-error" role="alert">{error}</p> : null}

      <div className="team-page__head">
        <div className="team-page__copy">
          <h2>Equipe</h2>
          <p>Quem faz parte {membership}: {users.length} {peopleWord} e {bots.length} {agentWord}.</p>
        </div>
      </div>

      <section className="team-section">
        <div className="team-section__head">
          <h3>Membros</h3>
        </div>
        <div className="team-list">
          {users.map((user) => {
            const self = user.id === me?.id;
            const principal = teamPrincipals.find((item) => item.userId === user.id);
            return (
              <div className="team-row" key={user.id}>
                {principal ? faceOf(principal, 36) : <Avatar name={user.displayName || user.username} size="md" />}
                <span className="team-row__copy">
                  <span className="team-row__name">
                    <strong>{user.displayName || user.username}{self ? " (você)" : ""}</strong>
                    <span className="team-row__tags">
                      {(principal?.tags ?? []).map((tag) => {
                        const icon = principal?.tagIcons?.[tag];
                        return (
                          <span className="team-tag" key={tag}>
                            <TagIconMark icon={icon} size={14} />
                            {tag}
                          </span>
                        );
                      })}
                    </span>
                    {self ? <PresenceLine status={userStatus} className="team-status" /> : null}
                  </span>
                </span>
                {isAdmin ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    icon="cog"
                    aria-label={`Editar ${user.displayName || user.username}`}
                    title="Editar membro"
                    onClick={() => setPersonEdit(user)}
                  />
                ) : null}
              </div>
            );
          })}
          {users.length === 0 ? <p className="team-empty">Ninguém na equipe ainda.</p> : null}
        </div>
      </section>

      <section className="team-section">
        <div className="team-section__head">
          <h3>Agentes</h3>
          {isAdmin && onCreateAgent ? (
            <Button variant="default" size="sm" icon="plus" onClick={onCreateAgent}>
              Criar agente
            </Button>
          ) : null}
        </div>
        <div className="team-list">
          {bots.map((bot) => (
            <div className="team-row" key={bot.id}>
              <span className="team-row__face">{faceOf(bot, 36)}</span>
              <span className="team-row__copy">
                <span className="team-row__name">
                  <strong>{bot.name}</strong>
                  <span className="team-row__tags">
                    {(bot.tags ?? []).map((tag) => {
                      const icon = bot.tagIcons?.[tag];
                      return (
                        <span className="team-tag" key={tag}>
                          <TagIconMark icon={icon} size={14} />
                          {tag}
                        </span>
                      );
                    })}
                  </span>
                </span>
              </span>
              {isAdmin ? (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="cog"
                  aria-label={`Editar ${bot.name}`}
                  title="Editar agente"
                  onClick={() => setAgentEdit(bot)}
                />
              ) : null}
            </div>
          ))}
          {bots.length === 0 ? <p className="team-empty">Nenhum agente ainda.</p> : null}
        </div>
      </section>

      <section className="team-section">
        <div className="team-section__head">
          <h3>Tags</h3>
          {isAdmin ? (
            <Button variant="default" size="sm" icon="plus" onClick={() => setTagEdit("new")}>
              Nova tag
            </Button>
          ) : null}
        </div>
        <div className="team-list">
          {tags.map((tag) => (
            <div className="team-row" key={tag.id}>
              <span className="team-row__face"><TagGlyph tag={tag} size={16} /></span>
              <span className="team-row__copy">
                <strong>{tag.name}</strong>
                <span>{tag.allChannels ? "Todos os canais" : `${tag.channelIds.length} canais`}</span>
              </span>
              {isAdmin ? (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="cog"
                  aria-label={`Editar ${tag.name}`}
                  title="Editar tag"
                  onClick={() => setTagEdit(tag)}
                />
              ) : null}
            </div>
          ))}
          {tags.length === 0 ? <p className="team-empty">Nenhuma tag ainda.</p> : null}
        </div>
      </section>

      {isAdmin ? (
        <section className="team-section">
          <div className="team-section__head">
            <h3>Convites</h3>
            <Button variant="default" size="sm" icon="personAdd" onClick={() => setInviteOpen(true)}>
              Convidar membros
            </Button>
          </div>
          <div className="team-list">
            {invites.map((invite) => (
              <div className="team-row" key={invite.id}>
                <span className="team-row__face"><Icon name="link" size={16} /></span>
                <span className="team-row__copy">
                  <strong>{invite.role === "admin" ? "Admin" : "Membro"}</strong>
                  <span>Vale até {formatDate(invite.expiresAt)}{invite.usedAt ? " · usado" : ""}</span>
                </span>
                {!invite.usedAt ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    icon="trash"
                    aria-label="Revogar convite"
                    title="Revogar convite"
                    onClick={() => void revokeInvite(invite)}
                  />
                ) : null}
              </div>
            ))}
            {invites.length === 0 ? <p className="team-empty">Nenhum convite aberto.</p> : null}
          </div>
        </section>
      ) : null}

      {tagEdit ? (
        <TagDialog
          tag={tagEdit === "new" ? null : tagEdit}
          channels={rooms}
          categories={categories}
          onClose={() => setTagEdit(null)}
          onSaved={() => {
            void load();
            onTeamChanged?.();
          }}
        />
      ) : null}
      <InviteUserDialog open={inviteOpen} onOpenChange={setInviteOpen} onCreated={() => void load()} />
      <EditPersonDialog
        user={personEdit}
        avatar={personPrincipal?.avatar}
        tagIds={personPrincipal?.tagIds}
        currentUserId={me?.id ?? null}
        onClose={() => setPersonEdit(null)}
        onChanged={() => {
          void load();
          onTeamChanged?.();
        }}
      />
      <EditAgentDialog
        agent={agentEdit}
        channels={rooms}
        models={models}
        onConnect={() => window.dispatchEvent(new CustomEvent("jeff:open-settings", { detail: { section: "harness" } }))}
        onClose={() => setAgentEdit(null)}
        onRemove={agentEdit ? () => void removeBot(agentEdit) : undefined}
        onSaved={() => {
          void load();
          onTeamChanged?.();
        }}
      />
    </div>
  );
}
