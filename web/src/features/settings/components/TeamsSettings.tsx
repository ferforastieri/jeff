import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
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

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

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
export default function TeamsSettings() {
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

  return (
    <div className="settings-team">
      {error ? <p className="ws-error" role="alert">{error}</p> : null}

      <Card>
        <CardHeader
          title="Pessoas"
          subtitle={`${users.length} ${users.length === 1 ? "pessoa" : "pessoas"} no workspace. Cada pessoa vê só os canais liberados para ela.`}
          action={isAdmin ? <Button size="sm" icon="personAdd" onClick={() => setInviteOpen(true)}>Convidar</Button> : undefined}
        />
        <div className="settings-team__list">
          {users.map((user) => (
            <div className="settings-team__row" key={user.id}>
              <span className="settings-team__face" aria-hidden="true">{initials(user.displayName || user.username)}</span>
              <span className="settings-team__copy">
                <strong>{user.displayName || user.username}</strong>
                <span>@{user.username} · {user.role === "admin" ? "admin" : "membro"}</span>
              </span>
              {isAdmin ? (
                <Button variant="ghost" size="sm" iconOnly icon="edit" aria-label={`Editar ${user.username}`} onClick={() => setPersonEdit(user)} />
              ) : null}
            </div>
          ))}
          {users.length === 0 ? <p className="ws-muted">Ninguém na equipe ainda.</p> : null}
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Bots"
          subtitle={`${bots.length} ${bots.length === 1 ? "bot" : "bots"} no workspace. Escolha em quais canais cada um trabalha.`}
          action={isAdmin ? <Button size="sm" icon="plus" onClick={() => { setDraft(emptyBot); setNewBotOpen(true); }}>Novo bot</Button> : undefined}
        />
        <div className="settings-team__list">
          {bots.map((bot) => (
            <div className="settings-team__row" key={bot.id}>
              <span className="settings-team__face" aria-hidden="true">{faceOf(bot, 32)}</span>
              <span className="settings-team__copy">
                <strong>{bot.name}</strong>
                <span>@{bot.handle}{bot.bot?.title ? ` · ${bot.bot.title}` : ""}</span>
              </span>
              {isAdmin ? (
                <>
                  <Button variant="ghost" size="sm" iconOnly icon="edit" aria-label={`Editar ${bot.name}`} onClick={() => setAgentEdit(bot)} />
                  <Button variant="ghost" size="sm" iconOnly icon="trash" aria-label={`Remover ${bot.name}`} disabled={busy} onClick={() => void removeBot(bot)} />
                </>
              ) : null}
            </div>
          ))}
          {bots.length === 0 ? <p className="ws-muted">Nenhum bot ainda.</p> : null}
        </div>
      </Card>

      {isAdmin ? (
        <Card>
          <CardHeader title="Convites" subtitle="Links abertos para novas pessoas entrarem." />
          <div className="settings-team__list">
            {invites.map((invite) => (
              <div className="settings-team__row" key={invite.id}>
                <span className="settings-team__face" aria-hidden="true"><Icon name="link" size={16} /></span>
                <span className="settings-team__copy">
                  <strong>{invite.role === "admin" ? "Admin" : "Membro"}</strong>
                  <span>Vale até {formatDate(invite.expiresAt)}{invite.usedAt ? " · usado" : ""}</span>
                </span>
                {!invite.usedAt ? (
                  <Button variant="ghost" size="sm" iconOnly icon="trash" aria-label="Revogar convite" onClick={() => void revokeInvite(invite)} />
                ) : null}
              </div>
            ))}
            {invites.length === 0 ? <p className="ws-muted">Nenhum convite aberto.</p> : null}
          </div>
        </Card>
      ) : null}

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
