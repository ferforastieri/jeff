import { useCallback, useEffect, useState } from "react";
import {
  Avatar,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  Menu,
  MenuItem,
  Select,
  Textarea,
} from "faang-ui";
import { api, type Invite, type User } from "../../../shared/api";
import { channelsApi, roomsApi, type Principal, type Room } from "../../rooms/api";
import { useApp } from "../../../app/store";
import { faceOf } from "../../workspace/face";
import { formatDate } from "../../../shared/time";
import { EditAgentDialog, EditPersonDialog, InviteUserDialog } from "../../workspace/TeamDialogs";
import { modelSelectOptions, useAI } from "../../providers/store";

interface NewBot {
  name: string;
  handle: string;
  title: string;
  persona: string;
  engine: string;
  model: string;
  effort: string;
}

const emptyBot: NewBot = { name: "", handle: "", title: "", persona: "", engine: "opencode", model: "", effort: "" };

/** The team page: people, bots and invites in one place, reachable from Settings. */
export default function TeamsSettings({ workspaceName }: { workspaceName?: string }) {
  const me = useApp((state) => state.user);
  const notify = useApp((state) => state.notify);
  const models = useAI((state) => state.models);
  const loadModels = useAI((state) => state.loadModels);
  const isAdmin = me?.role === "admin";

  const [users, setUsers] = useState<User[]>([]);
  const [bots, setBots] = useState<Principal[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"members" | "invites">("members");
  const [roleFilter, setRoleFilter] = useState<"all" | "admin" | "member">("all");

  const [inviteOpen, setInviteOpen] = useState(false);
  const [personEdit, setPersonEdit] = useState<User | null>(null);
  const [agentEdit, setAgentEdit] = useState<Principal | null>(null);
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [draft, setDraft] = useState<NewBot>(emptyBot);

  const load = useCallback(async () => {
    try {
      const [team, principals, channelList, inviteList] = await Promise.all([
        api.team(),
        roomsApi.principals(),
        channelsApi.list(),
        isAdmin ? api.invites() : Promise.resolve({ invites: [] as Invite[] }),
      ]);
      setUsers(team.users);
      setBots(principals.bots);
      setRooms(channelList.rooms);
      setInvites(inviteList.invites);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar a equipe.");
    }
  }, [isAdmin]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadModels(); }, [loadModels]);

  async function createBot() {
    if (!draft.name.trim()) {
      setError("Dê um nome ao bot.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await roomsApi.createBot({
        name: draft.name.trim(),
        handle: draft.handle.trim(),
        title: draft.title.trim(),
        persona: draft.persona.trim(),
        engine: draft.engine,
        model: draft.model.trim(),
        effort: draft.effort,
      });
      setDraft(emptyBot);
      setNewBotOpen(false);
      await load();
      notify("success", "Bot criado.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar o bot.");
    } finally {
      setBusy(false);
    }
  }

  async function removeBot(bot: Principal) {
    if (!window.confirm(`Remover ${bot.name} da equipe? As mensagens dele nos canais também saem.`)) return;
    setBusy(true);
    setError("");
    try {
      await roomsApi.deleteBot(bot.id);
      await load();
      notify("success", `${bot.name} removido.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível remover o bot.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeInvite(invite: Invite) {
    try {
      await api.revokeInvite(invite.id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível revogar o convite.");
    }
  }

  const modelOptions = modelSelectOptions(models);
  if (draft.model && !modelOptions.some((option) => option.value === draft.model)) {
    modelOptions.unshift({ value: draft.model, label: draft.model });
  }

  const workspaceLabel = workspaceName?.trim();
  const membership = workspaceLabel ? `da ${workspaceLabel}` : "do workspace";
  const peopleWord = users.length === 1 ? "pessoa" : "pessoas";
  const agentWord = bots.length === 1 ? "agente" : "agentes";
  const visibleUsers = users.filter((user) =>
    roleFilter === "all" ? true : roleFilter === "admin" ? user.role === "admin" : user.role !== "admin",
  );

  return (
    <div className="team-page">
      <div className="team-tabs" role="tablist" aria-label="Equipes">
        <button type="button" role="tab" aria-selected={tab === "members"} className={`team-tab${tab === "members" ? " is-active" : ""}`} onClick={() => setTab("members")}>Membros</button>
        {isAdmin ? <button type="button" role="tab" aria-selected={tab === "invites"} className={`team-tab${tab === "invites" ? " is-active" : ""}`} onClick={() => setTab("invites")}>Convites</button> : null}
      </div>

      {error ? <p className="ws-error" role="alert">{error}</p> : null}

      {tab === "members" ? (
        <>
          <div className="team-page__head">
            <div className="team-page__copy">
              <h2>Membros</h2>
              <p>Quem faz parte {membership}: {users.length} {peopleWord} e {bots.length} {agentWord}.</p>
            </div>
            {isAdmin ? <Button variant="default" icon="personAdd" onClick={() => setInviteOpen(true)}>Convidar pessoas</Button> : null}
          </div>

          <section className="team-section">
            <div className="team-section__head">
              <h3>Pessoas</h3>
              <Menu
                align="start"
                label="Filtrar por cargo"
                trigger={<Button variant="default" size="sm" icon="members">Cargo</Button>}
              >
                <MenuItem icon={roleFilter === "all" ? "check" : undefined} onSelect={() => setRoleFilter("all")}>Todos</MenuItem>
                <MenuItem icon={roleFilter === "admin" ? "check" : undefined} onSelect={() => setRoleFilter("admin")}>Dono</MenuItem>
                <MenuItem icon={roleFilter === "member" ? "check" : undefined} onSelect={() => setRoleFilter("member")}>Membro</MenuItem>
              </Menu>
            </div>
            <div className="team-list">
              {visibleUsers.map((user) => {
                const self = user.id === me?.id;
                const admin = user.role === "admin";
                return (
                  <div className="team-row" key={user.id}>
                    <Avatar name={user.displayName || user.username} size="md" />
                    <span className="team-row__copy">
                      <strong>{user.displayName || user.username}{self ? " (você)" : ""}</strong>
                      <span>@{user.username}</span>
                      <span className="team-role"><Icon name={admin ? "crown" : "person"} size={14} />{admin ? "Dono" : "Membro"}</span>
                    </span>
                    {self ? <span className="team-status"><i aria-hidden="true" />Ativo agora</span> : null}
                    {isAdmin ? (
                      <Menu
                        align="end"
                        label={`Ações de ${user.username}`}
                        trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={`Ações de ${user.username}`} />}
                      >
                        <MenuItem icon="edit" onSelect={() => setPersonEdit(user)}>Editar pessoa</MenuItem>
                      </Menu>
                    ) : null}
                  </div>
                );
              })}
              {visibleUsers.length === 0 ? <p className="team-empty">Ninguém com este cargo.</p> : null}
            </div>
          </section>

          <section className="team-section">
            <div className="team-section__head">
              <h3>Agentes</h3>
              {isAdmin ? <button type="button" className="team-link" onClick={() => { setDraft(emptyBot); setNewBotOpen(true); }}>Criar agente</button> : null}
            </div>
            <div className="team-list">
              {bots.map((bot) => (
                <div className="team-row" key={bot.id}>
                  <button type="button" className="team-agent" onClick={() => setAgentEdit(bot)}>
                    <span className="team-row__face">{faceOf(bot, 36)}</span>
                    <span className="team-row__copy">
                      <strong>{bot.name}</strong>
                      <span>{bot.bot?.title || `@${bot.handle}`}</span>
                    </span>
                    <Icon name="chevronRight" size={14} className="team-chevron" />
                  </button>
                  {isAdmin ? (
                    <Menu
                      align="end"
                      label={`Ações de ${bot.name}`}
                      trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={`Ações de ${bot.name}`} />}
                    >
                      <MenuItem icon="edit" onSelect={() => setAgentEdit(bot)}>Editar agente</MenuItem>
                      <MenuItem icon="trash" onSelect={() => void removeBot(bot)}>Remover</MenuItem>
                    </Menu>
                  ) : null}
                </div>
              ))}
              {bots.length === 0 ? <p className="team-empty">Nenhum agente ainda.</p> : null}
            </div>
          </section>
        </>
      ) : (
        <>
          <div className="team-page__head">
            <div className="team-page__copy">
              <h2>Convites</h2>
              <p>Links abertos para novas pessoas entrarem no workspace.</p>
            </div>
            <Button variant="default" icon="personAdd" onClick={() => setInviteOpen(true)}>Convidar pessoas</Button>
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
                  <Menu
                    align="end"
                    label="Ações do convite"
                    trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label="Ações do convite" />}
                  >
                    <MenuItem icon="trash" onSelect={() => void revokeInvite(invite)}>Revogar convite</MenuItem>
                  </Menu>
                ) : null}
              </div>
            ))}
            {invites.length === 0 ? <p className="team-empty">Nenhum convite aberto.</p> : null}
          </div>
        </>
      )}

      <InviteUserDialog open={inviteOpen} onOpenChange={setInviteOpen} onCreated={() => void load()} />
      <EditPersonDialog
        user={personEdit}
        channels={rooms}
        currentUserId={me?.id ?? null}
        onClose={() => setPersonEdit(null)}
        onChanged={() => void load()}
      />
      <EditAgentDialog
        agent={agentEdit}
        channels={rooms}
        models={models}
        onConnect={() => window.dispatchEvent(new CustomEvent("jeff:open-settings", { detail: { section: "harness" } }))}
        onClose={() => setAgentEdit(null)}
        onSaved={() => void load()}
      />

      <Dialog open={newBotOpen} onOpenChange={setNewBotOpen} title="Novo bot" description="Nome, instruções e modelo do novo membro do time." closeLabel="Fechar" width={560}>
        <DialogBody className="ws-form">
          <div className="ws-form-grid">
            <Field label="Nome">
              <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} autoFocus />
            </Field>
            <Field label="Handle">
              <Input value={draft.handle} onChange={(event) => setDraft({ ...draft, handle: event.target.value })} placeholder={draft.name.toLowerCase().replace(/\s+/g, "-")} />
            </Field>
          </div>
          <Field label="O que ele faz">
            <Input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          </Field>
          <Field label="Instruções">
            <Textarea value={draft.persona} onChange={(event) => setDraft({ ...draft, persona: event.target.value })} rows={4} />
          </Field>
          <div className="ws-form-grid">
            <Field label="Engine">
              <Select value={draft.engine} onValueChange={(value) => setDraft({ ...draft, engine: value })} options={[
                { value: "opencode", label: "OpenCode" },
                { value: "claude", label: "Claude Code" },
                { value: "codex", label: "Codex" },
              ]} />
            </Field>
            <Field label="Esforço">
              <Select value={draft.effort} onValueChange={(value) => setDraft({ ...draft, effort: value })} placeholder="Padrão" options={[
                { value: "", label: "Padrão" },
                { value: "low", label: "Baixo" },
                { value: "medium", label: "Médio" },
                { value: "high", label: "Alto" },
              ]} />
            </Field>
          </div>
          <Field label="Modelo">
            <Select
              value={draft.model}
              onValueChange={(value) => {
                setDraft({ ...draft, model: value });
                const found = models.find((item) => item.id === value);
                if (found?.engine) setDraft((current) => ({ ...current, engine: found.engine ?? current.engine }));
              }}
              placeholder="Escolha um modelo"
              options={modelOptions}
            />
          </Field>
          {error ? <p className="ws-error">{error}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="default" onClick={() => setNewBotOpen(false)}>Cancelar</Button>
          <Button variant="primary" loading={busy} onClick={() => void createBot()}>Criar bot</Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
