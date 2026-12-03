import { useEffect, useState } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  Segmented,
  Select,
  Textarea,
} from "faang-ui";
import { api, type AIModel, type User } from "../../shared/api";
import { channelsApi, roomsApi, tagsApi, type Principal, type Room, type Tag } from "../rooms/api";
import { TagGlyph } from "./WorkspaceGlyph";
import AgentAppearancePicker from "./AgentAppearancePicker";
import { formatDate } from "../../shared/time";
import { modelSelectOptions } from "../providers/store";
import { PersonFace } from "../onboarding/PersonFace";
import { ProfileAvatarDialog } from "../onboarding/ProfileAvatarDialog";
import { ProfilePhotoDialog } from "../onboarding/ProfilePhotoDialog";
import type { PersonRecipe } from "faang-ui";
import { isBotAvatar, type BotAvatar as BotAvatarName } from "../agents/avatars";

/** The invite that makes a person's account, with the cargo and how long it works. */
export function InviteUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [role, setRole] = useState<"member" | "admin">("member");
  const [days, setDays] = useState("30");
  const [link, setLink] = useState("");
  const [expires, setExpires] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setRole("member");
    setDays("30");
    setLink("");
    setExpires("");
    setCopied(false);
    setError("");
  }, [open]);

  async function create() {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const invite = await api.createInvite(role, Number(days));
      setLink(`${window.location.origin}/app/?invite=${encodeURIComponent(invite.token)}`);
      setExpires(invite.expiresAt);
      onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar o convite.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard?.writeText(link);
      setCopied(true);
    } catch {
      setError("Não foi possível copiar. Selecione o link e copie à mão.");
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Novo usuário"
      description="O convite cria a conta do membro já com o cargo escolhido."
      closeLabel="Fechar"
      width={520}
    >
      <DialogBody className="ws-form">
        <Field label="Cargo">
          <Segmented
            block
            label="Cargo"
            value={role}
            onValueChange={(value) => {
              setRole(value);
              setLink("");
              setCopied(false);
            }}
            options={[
              { value: "member", label: "Membro" },
              { value: "admin", label: "Admin" },
            ]}
          />
        </Field>
        <p className="ws-invite-hint">
          {role === "admin"
            ? "Admin vê tudo: membros, canais e configurações."
            : "Membro fica nas conversas e nos canais liberados para o membro."}
        </p>
        <Field label="O link vale por">
          <Select
            value={days}
            onValueChange={(value) => {
              setDays(value);
              setLink("");
              setCopied(false);
            }}
            options={[
              { value: "7", label: "7 dias" },
              { value: "30", label: "30 dias" },
              { value: "90", label: "90 dias" },
            ]}
          />
        </Field>
        {link ? (
          <div className="ws-invite-made">
            <div className="ws-invite-made__row">
              <Input readOnly value={link} aria-label="Link do convite" onFocus={(event) => event.currentTarget.select()} />
              <Button variant="primary" icon={copied ? "check" : "copy"} onClick={() => void copy()}>
                {copied ? "Copiado" : "Copiar"}
              </Button>
            </div>
            <p className="ws-invite-made__note">
              <Icon name="clock" size={14} />
              Vale até {formatDate(expires)}. Quem abrir cria a própria conta.
            </p>
          </div>
        ) : null}
        {error ? <p className="ws-error">{error}</p> : null}
      </DialogBody>
      <DialogFooter note={link ? "Um convite por membro." : undefined}>
        <Button variant="default" onClick={() => onOpenChange(false)}>
          Fechar
        </Button>
        {link ? null : (
          <Button variant="primary" loading={busy} onClick={() => void create()}>
            Criar convite
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}

/** A person's cargo and the channels they may see. Changes apply at once. */
export function EditPersonDialog({
  user,
  avatar,
  tagIds,
  currentUserId,
  onClose,
  onChanged,
}: {
  user: User | null;
  avatar?: Record<string, unknown>;
  tagIds?: string[];
  currentUserId: number | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [profileKind, setProfileKind] = useState<"initials" | "person" | "photo">("initials");
  const [profileRecipe, setProfileRecipe] = useState<PersonRecipe | null>(null);
  const [profilePhoto, setProfilePhoto] = useState<string | null>(null);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [savingProfile, setSavingProfile] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    setDisplayName(user.displayName || user.username);
    const info = (avatar ?? {}) as { kind?: string; recipe?: PersonRecipe; url?: string };
    if (info.kind === "photo" && info.url) {
      setProfileKind("photo");
      setProfilePhoto(info.url);
      setProfileRecipe(null);
    } else if (info.kind === "person" && info.recipe) {
      setProfileKind("person");
      setProfileRecipe(info.recipe);
      setProfilePhoto(null);
    } else {
      setProfileKind("initials");
      setProfileRecipe(null);
      setProfilePhoto(null);
    }
    setSelectedTags(tagIds ?? []);
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, tagIds]);

  useEffect(() => {
    let cancelled = false;
    void tagsApi
      .list()
      .then((result) => {
        if (!cancelled) setTags(result.tags);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!user) return null;
  const self = currentUserId === user.id;
  const initial = (displayName || user.username).trim().charAt(0).toUpperCase() || "?";

  function toggleTag(tagId: string, checked: boolean) {
    setSelectedTags((current) =>
      checked ? [...new Set([...current, tagId])] : current.filter((id) => id !== tagId),
    );
  }

  async function saveProfile() {
    if (!user) return;
    const name = displayName.trim();
    if (name.length < 2) {
      setError("O nome precisa ter pelo menos 2 caracteres.");
      return;
    }
    setSavingProfile(true);
    setError("");
    try {
      const avatarPayload =
        profileKind === "photo" && profilePhoto
          ? { kind: "photo", url: profilePhoto }
          : profileKind === "person" && profileRecipe
            ? { kind: "person", recipe: profileRecipe }
            : {};
      await api.updateTeamMember(user.id, {
        displayName: name,
        avatar: avatarPayload,
        tagIds: selectedTags,
      });
      onChanged();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar o membro.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function remove() {
    if (!user) return;
    if (!window.confirm(`Remover ${user.displayName || user.username} do workspace?`)) return;
    setBusy("remove");
    setError("");
    try {
      await api.removeUser(user.id);
      onChanged();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível remover.");
    } finally {
      setBusy("");
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={user.displayName || user.username}
      description={user.activity || "Membro do workspace"}
      closeLabel="Fechar"
      width={520}
    >
      <DialogBody className="ws-form">
        <Field label="Nome">
          <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoFocus />
        </Field>
        <div className="jeff-profile-choice">
          <span className="jeff-profile-choice__preview">
            {profileKind === "photo" && profilePhoto ? (
              <img src={profilePhoto} alt="" draggable={false} />
            ) : profileKind === "person" && profileRecipe ? (
              <span className="jeff-profile-portrait">
                <PersonFace recipe={profileRecipe} crop="full" />
              </span>
            ) : (
              <span className="jeff-profile-choice__initials">{initial}</span>
            )}
          </span>
          <div className="jeff-profile-choice__copy">
            <strong>Foto do perfil</strong>
            <p>Crie um avatar ou envie uma foto. Você pode trocar depois.</p>
            <div className="jeff-profile-choice__actions">
              <Button variant="default" size="sm" icon="smile" onClick={() => setAvatarOpen(true)}>
                Criar avatar
              </Button>
              <Button variant="default" size="sm" icon="image" onClick={() => setPhotoOpen(true)}>
                Enviar foto
              </Button>
              {profileKind !== "initials" ? (
                <Button variant="default" size="sm" onClick={() => setProfileKind("initials")}>
                  Usar iniciais
                </Button>
              ) : null}
            </div>
          </div>
        </div>
        <Field label="Tags">
          <div className="ws-member-picker">
            {tags.map((tag) => (
              <label className="ws-picker-row" key={tag.id}>
                <Checkbox
                  checked={selectedTags.includes(tag.id)}
                  onCheckedChange={(value) => toggleTag(tag.id, value === true)}
                />
                <TagGlyph tag={tag} size={16} />
                <span className="ws-picker-copy">
                  <strong>{tag.name}</strong>
                  <small>{tag.allChannels ? "Todos os canais" : `${tag.channelIds.length} canais`}</small>
                </span>
              </label>
            ))}
            {tags.length === 0 ? <p className="ws-muted">Nenhuma tag criada ainda.</p> : null}
          </div>
        </Field>
        <p className="ws-invite-hint">
          Os canais que o membro vê vêm das tags. Edite os canais de cada tag na seção Tags de Equipes.
        </p>
        {error ? <p className="ws-error">{error}</p> : null}
        <ProfileAvatarDialog
          open={avatarOpen}
          current={profileRecipe}
          onClose={() => setAvatarOpen(false)}
          onPhoto={() => {
            setAvatarOpen(false);
            setPhotoOpen(true);
          }}
          onSave={(recipe) => {
            setProfileKind("person");
            setProfileRecipe(recipe);
            setAvatarOpen(false);
          }}
        />
        <ProfilePhotoDialog
          open={photoOpen}
          photo={profilePhoto}
          initial={initial}
          onClose={() => setPhotoOpen(false)}
          onSave={(photo) => {
            setProfileKind("photo");
            setProfilePhoto(photo);
            setPhotoOpen(false);
          }}
        />
      </DialogBody>
      <DialogFooter
        note={
          self ? (
            <span className="ws-muted">Você não pode remover a própria conta.</span>
          ) : (
            <Button variant="ghost" size="sm" icon="trash" loading={busy === "remove"} onClick={() => void remove()}>
              Remover do workspace
            </Button>
          )
        }
      >
        <Button variant="default" onClick={onClose}>
          Fechar
        </Button>
        <Button variant="primary" loading={savingProfile} onClick={() => void saveProfile()}>
          Salvar
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** An agent's name, face words, how it thinks and the channels it works in. */
export function EditAgentDialog({
  agent,
  channels,
  models,
  onConnect,
  onClose,
  onRemove,
  onSaved,
}: {
  agent: Principal | null;
  channels: Room[];
  models: AIModel[];
  onConnect: () => void;
  onClose: () => void;
  onRemove?: () => void;
  onSaved: (bot: Principal) => void;
}) {
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState<BotAvatarName>("jeff-logo");
  const [color, setColor] = useState("#5AA8FF");
  const [title, setTitle] = useState("");
  const [persona, setPersona] = useState("");
  const [engine, setEngine] = useState("opencode");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!agent) return;
    setName(agent.name);
    const look = (agent.avatar ?? {}) as { kind?: string; avatar?: string; color?: string };
    setAvatar(look.kind === "agent" && isBotAvatar(look.avatar) ? look.avatar : "jeff-logo");
    setColor(look.kind === "agent" && look.color ? look.color : "#5AA8FF");
    setTitle(agent.bot?.title ?? "");
    setPersona(agent.bot?.persona ?? "");
    setEngine(agent.bot?.engine || "opencode");
    setModel(agent.bot?.model ?? "");
    setEffort(agent.bot?.effort ?? "");
    setPicked(
      channels
        .filter((room) => room.members.some((member) => member.id === agent.id))
        .map((room) => room.id),
    );
    setSelectedTags(agent.tagIds ?? []);
    setError("");
    // The dialog opens with the agent's current channels; a background refresh must not reset the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent?.id]);

  useEffect(() => {
    let cancelled = false;
    void tagsApi
      .list()
      .then((result) => {
        if (!cancelled) setTags(result.tags);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!agent) return null;

  const modelOptions = modelSelectOptions(models);
  if (model && !modelOptions.some((option) => option.value === model)) {
    modelOptions.unshift({ value: model, label: model });
  }

  async function save() {
    if (!agent) return;
    if (!name.trim()) {
      setError("Dê um nome ao agente.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const updated = await roomsApi.updateBot(agent.id, {
        name: name.trim(),
        title: title.trim(),
        persona: persona.trim(),
        engine,
        model: model.trim(),
        effort,
        avatar,
        color,
        tagIds: selectedTags,
      });
      for (const room of channels) {
        const was = room.members.some((member) => member.id === agent.id);
        const now = picked.includes(room.id);
        if (was === now) continue;
        const bots = room.members.filter((member) => member.kind === "bot").map((member) => member.id);
        const next = now ? [...new Set([...bots, agent.id])] : bots.filter((id) => id !== agent.id);
        await channelsApi.setAgents(room.id, next);
      }
      onSaved(updated);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar o agente.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Editar agente"
      description="Nome, papel, instruções e onde ele trabalha."
      closeLabel="Fechar"
      width={560}
    >
      <DialogBody className="ws-form">
        <Field label="Nome">
          <Input value={name} onChange={(event) => setName(event.target.value)} autoFocus />
        </Field>
        <section className="ws-agent-sec">
          <span className="ws-agent-label">Aparência</span>
          <AgentAppearancePicker
            avatar={avatar}
            color={color}
            name={name || "Jeff"}
            onAvatarChange={setAvatar}
            onColorChange={setColor}
          />
        </section>
        <Field label="O que ele faz">
          <Input value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label="Instruções">
          <Textarea value={persona} onChange={(event) => setPersona(event.target.value)} rows={4} />
        </Field>
        <div className="ws-form-grid">
          <Field label="Engine">
            <Select
              value={engine}
              onValueChange={setEngine}
              options={[
                { value: "opencode", label: "OpenCode" },
                { value: "claude", label: "Claude Code" },
                { value: "codex", label: "Codex" },
              ]}
            />
          </Field>
          <Field label="Esforço">
            <Select
              value={effort}
              onValueChange={setEffort}
              placeholder="Padrão"
              options={[
                { value: "", label: "Padrão" },
                { value: "low", label: "Baixo" },
                { value: "medium", label: "Médio" },
                { value: "high", label: "Alto" },
              ]}
            />
          </Field>
        </div>
        <Field label="Modelo">
          {models.length > 0 ? (
            <Select
              value={model}
              onValueChange={(value) => {
                setModel(value);
                const found = models.find((item) => item.id === value);
                if (found?.engine) setEngine(found.engine);
              }}
              placeholder="Escolha um modelo"
              options={modelOptions}
            />
          ) : (
            <Button type="button" variant="default" size="sm" onClick={onConnect}>
              Conectar IA
            </Button>
          )}
        </Field>
        <Field label="Tags">
          <div className="ws-member-picker">
            {tags.map((tag) => (
              <label className="ws-picker-row" key={tag.id}>
                <Checkbox
                  checked={selectedTags.includes(tag.id)}
                  onCheckedChange={(value) =>
                    setSelectedTags((current) =>
                      value === true
                        ? [...new Set([...current, tag.id])]
                        : current.filter((id) => id !== tag.id),
                    )
                  }
                />
                <TagGlyph tag={tag} size={16} />
                <span className="ws-picker-copy">
                  <strong>{tag.name}</strong>
                  <small>{tag.allChannels ? "Todos os canais" : `${tag.channelIds.length} canais`}</small>
                </span>
              </label>
            ))}
            {tags.length === 0 ? <p className="ws-muted">Nenhuma tag criada ainda.</p> : null}
          </div>
        </Field>
        <Field label="Canais">
          <div className="ws-member-picker">
            {channels.map((room) => (
              <label className="ws-picker-row" key={room.id}>
                <Checkbox
                  checked={picked.includes(room.id)}
                  onCheckedChange={() =>
                    setPicked((current) =>
                      current.includes(room.id)
                        ? current.filter((id) => id !== room.id)
                        : [...current, room.id],
                    )
                  }
                />
                <Icon name="channel" size={16} />
                <span className="ws-picker-copy">
                  <strong>{room.name}</strong>
                </span>
              </label>
            ))}
            {channels.length === 0 ? <p className="ws-muted">Nenhum canal ainda.</p> : null}
          </div>
        </Field>
        {error ? <p className="ws-error">{error}</p> : null}
      </DialogBody>
      <DialogFooter
        note={
          onRemove ? (
            <Button variant="ghost" size="sm" icon="trash" onClick={onRemove}>
              Remover agente
            </Button>
          ) : undefined
        }
      >
        <Button variant="default" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" loading={busy} onClick={() => void save()}>
          Salvar agente
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
