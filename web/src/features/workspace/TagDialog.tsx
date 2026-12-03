import { useEffect, useState } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
} from "faang-ui";
import { tagsApi, type ChannelCategory, type Room, type Tag } from "../rooms/api";
import ChannelAccessPicker from "./ChannelAccessPicker";
import TagIconPicker from "./TagIconPicker";
import { useConfirm } from "../../shared/ui/confirm";

interface Props {
  tag: Tag | null;
  channels: Room[];
  categories?: ChannelCategory[];
  onClose: () => void;
  onSaved: () => void;
}

/** A tag is a named set of channels; every person with it sees that set. */
export default function TagDialog({ tag, channels, categories, onClose, onSaved }: Props) {
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("");
  const [allChannels, setAllChannels] = useState(false);
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setName(tag?.name ?? "");
    setIcon(tag?.icon?.startsWith("data:image/") ? "" : tag?.icon ?? "");
    setAllChannels(tag?.allChannels ?? false);
    setChannelIds(tag?.channelIds ?? []);
    setError("");
  }, [tag]);

  function toggleChannel(roomId: string, checked: boolean) {
    setChannelIds((current) =>
      checked ? [...new Set([...current, roomId])] : current.filter((id) => id !== roomId),
    );
  }

  async function save() {
    const value = name.trim();
    if (value.length < 2) {
      setError("Dê um nome à tag.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const body = {
        name: value,
        allChannels,
        icon,
        channelIds: allChannels ? [] : channelIds,
      };
      if (tag) await tagsApi.update(tag.id, body);
      else await tagsApi.create(body);
      onSaved();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar a tag.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!tag) return;
    const ok = await confirm({
      title: `Excluir a tag ${tag.name}?`,
      message: "Os membros com ela perdem esses canais.",
      confirmLabel: "Excluir",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      await tagsApi.remove(tag.id);
      onSaved();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível excluir a tag.");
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
      title={tag ? "Editar tag" : "Nova tag"}
      description="Os canais desta tag definem o que os membros com ela podem ver."
      closeLabel="Fechar"
      width={620}
    >
      <DialogBody className="ws-form">
        <Field label="Nome da tag">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Marketing" autoFocus />
        </Field>
        <Field label="Ícone da tag">
          <TagIconPicker value={icon} onChange={setIcon} />
        </Field>
        <label className="ws-picker-row">
          <Checkbox checked={allChannels} onCheckedChange={(value) => setAllChannels(value === true)} />
          <span className="ws-picker-copy">
            <strong>Todos os canais</strong>
            <small>Esta tag libera todos os canais do workspace.</small>
          </span>
        </label>
        <Field label="Canais desta tag">
          <ChannelAccessPicker
            channels={channels}
            categories={categories}
            selected={allChannels ? channels.map((room) => room.id) : channelIds}
            onToggle={toggleChannel}
            disabled={allChannels}
          />
        </Field>
        {error ? <p className="ws-error">{error}</p> : null}
      </DialogBody>
      <DialogFooter
        note={
          tag ? (
            <Button variant="ghost" size="sm" icon="trash" loading={busy} onClick={() => void remove()}>
              Excluir tag
            </Button>
          ) : undefined
        }
      >
        <Button variant="default" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" loading={busy} onClick={() => void save()}>
          Salvar
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
